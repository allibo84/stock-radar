// ═══════════════════════════════════════════════════════════════════
// STOCK RADAR — Suivi Buy Box en cartes : une carte par produit, un bloc par pays
//  · Recherche par nom, ASIN, SKU ou EAN ; tri ; filtres qui se combinent
//  · Règle, minimum, maximum et interrupteur se règlent dans la carte, pays par pays ou pour tous les pays d'un coup
//  · Rien n'est enregistré avant le bouton « Enregistrer » de la carte
//  · Minimum et maximum au choix : prix, profit, ROI ou marge (convertis en prix du pays, qui est ce que lit le serveur)
// Chargé après app-repricer.js, dont il remplace blocSuiviRepricer().
// ═══════════════════════════════════════════════════════════════════

const RS_VIDE = { bb: 'tous', conc: 'tous', rep: 'tous', prix: 'tous', vs: 'tous', force: 'tous', regle: '', pays: 'TOUS', q: '', tri: 'perdues', tousPays: true, parPage: 25, page: 1 };
let rs = { ...RS_VIDE };
const rsBrouillons = new Map();   // asin → { regle, actif, tous: {min, max}, pays: { FR: { min, max, actif } } }
let rsLignes = [], rsToutes = [];
const RS_BASES = [['', 'Suivre la règle'], ['prix', 'Prix'], ['profit', 'Profit €'], ['roi', 'ROI %'], ['marge', 'Marge %']];

const rsNombre = (v) => { const n = parseFloat(String(v ?? '').replace(/\s/g, '').replace(',', '.')); return isFinite(n) ? n : null; };
const rsBornes = (asin, pays) => repProduits.get(asin + '|' + REP_PAYS[pays][1]) || {};
const rsPx = (pays, v) => prixJ({ marketplace: REP_PAYS[pays][1] }, v == null ? null : Number(v));

// ───────── Profit par pays : profit(p) = a·p − b, en euros, avec p dans la monnaie du pays ─────────
function modeleProfitPays(produit, asin, pays) {
    if (pays === 'FR') { const m = modeleProfit(produit, asin); return m ? { ...m, k: 1 } : null; }
    const cout = produit ? (produit.prix_achat || 0) : 0;
    if (!(cout > 0)) return null;
    const M = REP_PAYS[pays][1], domaine = Object.keys(MARCHES_FRAIS).find(d => MARCHES_FRAIS[d] === M);
    const bar = domaine ? estimFraisApi.get(String(asin).toUpperCase() + '|' + domaine) : null;
    // Hors de France, seulement les frais donnés par Amazon il y a moins de 3 jours : pas d'estimation à partir d'un autre pays
    if (!bar || !baremeFrais(bar) || !(bar.prix > 0)) return null;
    const dev = { PL: 'PLN', SE: 'SEK', UK: 'GBP' }[pays] || 'EUR';
    const k = dev === 'EUR' ? 1 : unitesParEuro(dev, new Date().toISOString().slice(0, 10));
    if (!k) return null;
    let comm = Math.max(0, bar.total - bar.fba) / bar.prix, fbaU = bar.fba;
    const tvaOn = tvaDansBenefice();
    if (tvaOn && tvaFraisRecuperable()) { comm /= 1.2; fbaU /= 1.2; }
    // Même TVA que le plancher calculé par le serveur : la française si le compte n'a pas de guichet unique
    const tvaFr = !!(repReglage && repReglage.pays && repReglage.pays.tva_fr === true) && pays !== 'UK';
    const t = tvaOn ? tauxTva(tvaFr ? 'FR' : pays) / 100 : 0, ta = tvaOn ? tauxTvaAchat() / 100 : 0;
    const a = 1 - comm - t / (1 + t), b = cout + fbaU - cout * ta / (1 + ta);
    if (a <= 0.05) return null;
    return { cout, a, b, k, profit: (p) => a * p - b, prixPour: (profit) => (profit + b) / a };
}
// Borne saisie (prix, profit, ROI ou marge) → prix dans la monnaie du pays ; null si le calcul est impossible
function rsPrixDeBorne(m, base, val, sens, prixEnEuros) {
    const v = rsNombre(val);
    if (v == null || !base) return null;
    if (base === 'prix') { if (!(v > 0)) return null; return prixEnEuros ? (m ? arr2(v * m.k) : null) : arr2(v); }
    if (!m) return null;
    const p = prixPourObjectif(m, base, v);
    if (!(p > 0)) return null;
    const x = p * m.k * 100;
    return (sens === 'min' ? Math.ceil(x - 1e-6) : Math.floor(x + 1e-6)) / 100;
}

// ───────── Lignes et filtres ─────────
const rsAmazon = (d) => !!d.o.amazon_present || REP_AMAZON.has(String(d.o.buybox_vendeur || ''));
const rsAutres = (d) => (Array.isArray(d.o.offres_detail) ? d.o.offres_detail : []).filter(x => !x.m);
const rsNbAutres = (d) => Array.isArray(d.o.offres_detail) ? rsAutres(d).length : Math.max(0, (Number(d.o.nb_offres) || 1) - 1);
const rsProche = (a, b) => a != null && b != null && Math.abs(Number(a) - Number(b)) < 0.01;
const rsCoupe = (d) => rsBornes(d.asin, d.pays).actif === false || rsBornes(d.asin, 'FR').actif === false;
const rsForce = (d) => { const b = rsBornes(d.asin, d.pays); return Number(b.prix_min) > 0 || Number(b.prix_max) > 0; };
// Un vendeur qui expédie lui-même tient la Buy Box moins cher, et la règle l'ignore : le prix peut monter loin au-dessus
const rsFbmIgnore = (d) => !d.o.buybox_moi && d.o.buybox_fba === false && d.mon && Number(d.o.buybox_prix) < d.mon - 0.005 && !!d.regle && d.regle.face_fbm !== 'suivre';
const RS_FILTRES = {
    bb: ['Buy Box', [['tous', 'Toutes'], ['moi', 'Je l\'ai', d => d.o.buybox_moi], ['pas', 'Je ne l\'ai pas', d => !d.o.buybox_moi && d.o.buybox_prix], ['amazon', 'Amazon l\'a', d => REP_AMAZON.has(String(d.o.buybox_vendeur || ''))], ['aucune', 'Pas affichée', d => !d.o.buybox_prix]]],
    conc: ['Concurrence', [['tous', 'Toutes'], ['amazon', 'Amazon présent', rsAmazon], ['dispute', 'Disputée', d => rsNbAutres(d) > 0], ['seul', 'Seul vendeur', d => rsNbAutres(d) === 0], ['prime', 'Offre Prime en face', d => rsAutres(d).some(x => x.f)], ['fbm', 'Que des non Prime', d => rsAutres(d).length > 0 && rsAutres(d).every(x => !x.f)], ['ignore', '⚠ Buy Box non Prime ignorée', rsFbmIgnore]]],
    rep: ['Repricing', [['tous', 'Tous'], ['actif', 'Actif', d => !rsCoupe(d)], ['coupe', 'Coupé', rsCoupe]]],
    prix: ['Mon prix', [['tous', 'Tous'], ['min', 'Au minimum', d => rsProche(d.mon, d.plancher)], ['max', 'Au maximum', d => rsProche(d.mon, d.plafond)]]],
    vs: ['Face à la Buy Box', [['tous', 'Tous'], ['egal', 'Même prix', d => rsProche(d.mon, d.o.buybox_prix)], ['diff', 'Prix différent', d => d.o.buybox_prix && !rsProche(d.mon, d.o.buybox_prix)]]],
    force: ['Min / max', [['tous', 'Tous'], ['oui', 'Fixé par moi', rsForce], ['non', 'Selon la règle', d => !rsForce(d)]]],
};
const RS_TRIS = [['perdues', 'Buy Box perdue d\'abord'], ['nom', 'Nom'], ['vente', 'Dernière vente'], ['sansvente', 'Sans vente depuis longtemps'], ['part', 'Part de Buy Box, haute d\'abord'], ['partbas', 'Part de Buy Box, basse d\'abord'], ['ecart', 'Plus loin de la Buy Box'], ['stock', 'Stock'], ['maj', 'Relevé le plus récent']];
function rsSkus(asin) { return (typeof etiquettesFba !== 'undefined' && etiquettesFba ? etiquettesFba : []).filter(e => String(e.asin || '').toUpperCase() === asin); }
function rsTexte(d) {
    const p = d.g.produit || {};
    return [d.g.nom, d.asin, p.ean, ...rsSkus(d.asin).flatMap(e => [e.sku, e.fnsku])].filter(Boolean).join(' ').toLowerCase();
}
const rsSansAccent = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
function rsCartes() {
    const actifs = paysActifsRep();
    if (rs.pays !== 'TOUS' && !actifs.includes(rs.pays)) rs.pays = 'TOUS';
    rsLignes = [].concat(...actifs.map(c => lignesPaysRep(c, rsToutes)));
    const mots = rsSansAccent(rs.q).split(/\s+/).filter(Boolean);
    const cherche = (d) => { if (!mots.length) return true; const t = rsSansAccent(rsTexte(d)); return mots.every(m => t.includes(m)); };
    const garde = (d, sauf) => (rs.pays === 'TOUS' || d.pays === rs.pays) && (!rs.regle || (d.regle && String(d.regle.id) === String(rs.regle))) && cherche(d)
        && Object.entries(RS_FILTRES).every(([k, f]) => { if (k === sauf) return true; const x = f[1].find(y => y[0] === rs[k]); return !x || !x[2] || x[2](d); });
    const compte = (k, fn) => new Set(rsLignes.filter(d => garde(d, k) && fn(d)).map(d => d.asin)).size;
    const parAsin = new Map();
    rsLignes.forEach(d => { if (!garde(d)) return; const c = parAsin.get(d.asin) || { asin: d.asin, g: d.g, regle: d.regle, vues: [] }; c.vues.push(d); parAsin.set(d.asin, c); });
    if (rs.tousPays) parAsin.forEach(c => { c.vues = rsLignes.filter(d => d.asin === c.asin); });
    const cartes = [...parAsin.values()], vente = derniereVenteParAsin();
    const part = (c) => { const x = partBuyBox(c.asin); return isFinite(x) ? x : -1; };
    const tete = (c) => c.vues.find(d => d.pays === 'FR') || c.vues[0];
    const ecart = (c) => { const d = tete(c); return d.o.buybox_prix && d.mon ? Math.abs(d.mon - d.o.buybox_prix) / d.o.buybox_prix : 0; };
    const nom = (c) => c.g.nom || 'zzz' + c.asin, maj = (c) => Math.max(...c.vues.map(d => new Date(d.o.maj || 0).getTime()));
    const tris = {
        perdues: (a, b) => (tete(a).o.buybox_moi ? 1 : 0) - (tete(b).o.buybox_moi ? 1 : 0), vente: (a, b) => (vente.get(b.asin) || 0) - (vente.get(a.asin) || 0), sansvente: (a, b) => (vente.get(a.asin) || 0) - (vente.get(b.asin) || 0),
        part: (a, b) => part(b) - part(a), partbas: (a, b) => part(a) - part(b), ecart: (a, b) => ecart(b) - ecart(a), stock: (a, b) => (b.g.stock || 0) - (a.g.stock || 0), maj: (a, b) => maj(b) - maj(a), nom: () => 0,
    };
    const t = tris[rs.tri] || tris.nom;
    cartes.sort((a, b) => t(a, b) || nom(a).localeCompare(nom(b)));
    return { cartes, compte };
}

// ───────── Brouillon d'une carte ─────────
function rsBrouillon(asin) {
    if (!rsBrouillons.has(asin)) rsBrouillons.set(asin, { tous: { min: null, max: null }, pays: {} });
    return rsBrouillons.get(asin);
}
function rsChampPays(asin, pays, sens) {
    const x = rsBrouillons.get(asin)?.pays[pays]?.[sens];
    if (x) return x;
    const v = rsBornes(asin, pays)[sens === 'min' ? 'prix_min' : 'prix_max'];
    return Number(v) > 0 ? { base: 'prix', val: String(v).replace('.', ',') } : { base: '', val: '' };
}
// Changements à enregistrer : [{ pays, champs, notes }], et ce qui bloque
function rsChangements(asin) {
    const b = rsBrouillons.get(asin), res = [], erreurs = [];
    if (!b) return { res, erreurs };
    const vues = rsLignes.filter(d => d.asin === asin), produit = vues[0]?.g.produit;
    for (const d of vues) {
        const ex = rsBornes(asin, d.pays), champs = {}, notes = [];
        if (d.pays === 'FR' && b.regle !== undefined && (b.regle ?? null) !== (ex.regle_id ?? null)) {
            const nomR = (i) => (repRegles.find(r => r.id === Number(i)) || {}).nom || 'règle par défaut';
            champs.regle_id = b.regle; notes.push(['Règle du produit', nomR(ex.regle_id), nomR(b.regle)]);
        }
        const actif = d.pays === 'FR' ? b.actif : b.pays[d.pays]?.actif;
        if (actif !== undefined && actif !== (ex.actif !== false)) { champs.actif = actif; notes.push(['Repricing ' + (actif ? 'réactivé' : 'coupé'), actif ? 'coupé' : 'actif', actif ? 'actif' : 'coupé']); }
        for (const sens of ['min', 'max']) {
            const x = b.pays[d.pays]?.[sens]; if (!x) continue;
            const col = sens === 'min' ? 'prix_min' : 'prix_max', avant = Number(ex[col]) > 0 ? Number(ex[col]) : null, lib = sens === 'min' ? 'minimum' : 'maximum';
            let apres = null;
            if (x.base) {
                apres = rsPrixDeBorne(modeleProfitPays(produit, asin, d.pays), x.base, x.val, sens, x.euros);
                if (apres == null) { erreurs.push(rsNombre(x.val) == null ? `${REP_PAYS[d.pays][0]} : indiquez la valeur du ${lib}` : `${REP_PAYS[d.pays][0]} : ${lib} impossible à calculer (coût ou frais Amazon inconnus)`); continue; }
            }
            if (apres !== avant) { champs[col] = apres; notes.push([sens === 'min' ? 'Minimum forcé' : 'Maximum forcé', avant, apres]); }
        }
        const mi = 'prix_min' in champs ? champs.prix_min : (Number(ex.prix_min) || null), ma = 'prix_max' in champs ? champs.prix_max : (Number(ex.prix_max) || null);
        if (mi && ma && mi > ma) erreurs.push(`${REP_PAYS[d.pays][0]} : le minimum est au-dessus du maximum`);
        if (Object.keys(champs).length) res.push({ pays: d.pays, champs, notes });
    }
    return { res, erreurs };
}
function rsSet(asin, pays, sens, cle, v) {
    const b = rsBrouillon(asin);
    if (pays === 'TOUS') {
        const x = b.tous[sens] || { base: '', val: '' }; x[cle] = v; b.tous[sens] = x;
        // « Appliquer à tous les pays » : recopié dans chaque pays dès que la valeur est complète
        if (!x.base || rsNombre(x.val) != null) rsLignes.filter(d => d.asin === asin).forEach(d => { (b.pays[d.pays] = b.pays[d.pays] || {})[sens] = { base: x.base, val: x.val, euros: x.base === 'prix' }; });
    } else {
        const x = { ...rsChampPays(asin, pays, sens), [cle]: v };
        if (cle === 'base' && v) x.val = rsConvertir(asin, pays, sens, v);
        if (cle === 'base') x.euros = false;
        (b.pays[pays] = b.pays[pays] || {})[sens] = x;
    }
    rsRendreCarte(asin);
}
// En changeant de base (prix → ROI…), la valeur est convertie au lieu d'être perdue
function rsConvertir(asin, pays, sens, base) {
    const d = rsLignes.find(x => x.asin === asin && x.pays === pays), m = d && modeleProfitPays(d.g.produit, asin, pays), av = rsChampPays(asin, pays, sens);
    const p = av.base ? rsPrixDeBorne(m, av.base, av.val, sens, av.euros) : (sens === 'min' ? d?.plancher : d?.plafond);
    if (!(p > 0)) return '';
    const f = (x, n = 2) => String(Math.round(x * 10 ** n) / 10 ** n).replace('.', ',');
    if (base === 'prix') return f(p);
    if (!m) return '';
    const e = p / m.k, g = m.profit(e);
    return base === 'profit' ? f(g) : f((base === 'roi' ? g / m.cout : g / e) * 100, 1);
}
function rsRegle(asin, v) { rsBrouillon(asin).regle = v ? Number(v) : null; rsRendreCarte(asin); }
function rsActif(asin, pays, on) { const b = rsBrouillon(asin); if (pays === 'FR') b.actif = on; else (b.pays[pays] = b.pays[pays] || {}).actif = on; rsRendreCarte(asin); }
function rsAnnuler(asin) { rsBrouillons.delete(asin); rsRendreCarte(asin); }
let rsEnCours = false;
async function rsEnregistrer(asin) {
    if (rsEnCours) return;
    const uid = getEffectiveUserId(); if (!uid) return;
    const { res, erreurs } = rsChangements(asin);
    if (erreurs.length) return toastError('Pas enregistré', erreurs[0]);
    if (!res.length) return rsAnnuler(asin);
    rsEnCours = true;
    try {
        for (const x of res) {
            const M = REP_PAYS[x.pays][1];
            const { data, error } = await sb.from('repricer_produits').upsert({ user_id: uid, asin, marketplace: M, ...x.champs, maj: new Date().toISOString() }, { onConflict: 'user_id,asin,marketplace' }).select().single();
            if (error) { toastError('Enregistrement arrêté', `${REP_PAYS[x.pays][0]} : ${error.message}`); displayRepricer(); return; }
            repProduits.set(asin + '|' + M, data);
            for (const n of x.notes) await noterReglageRep(n[0], asin + '|' + x.pays, n[1], n[2]);
        }
        rsBrouillons.delete(asin);
        toastSuccess('Réglages enregistrés', repricerActif() ? 'Appliqués au prochain passage du repricer (toutes les 30 minutes)' : 'Le repricer est coupé : aucun prix ne change');
        // Une règle changée déplace le plancher et le maximum que lit le serveur
        if (res.some(x => 'regle_id' in x.champs)) await sauverBornesRepricer(lignesRepricer());
        displayRepricer();
    } finally { rsEnCours = false; }
}

// ───────── Affichage ─────────
function rsBorneHtml(asin, pays, sens, x, m, regleVal) {
    const p = x.base && x.base !== 'prix' || x.euros ? rsPrixDeBorne(m, x.base, x.val, sens, x.euros) : null;
    const lib = sens === 'min' ? 'Minimum' : 'Maximum', unite = x.base === 'prix' ? (pays === 'TOUS' || x.euros ? '€' : REP_PAYS[pays][2]) : x.base === 'profit' ? '€' : x.base ? '%' : '';
    return `<div class="rs-borne"><span class="rs-lib">${lib}</span>
        <select aria-label="${lib} : base" onchange="rsSet('${asin}','${pays}','${sens}','base',this.value)">${RS_BASES.map(b => `<option value="${b[0]}"${b[0] === x.base ? ' selected' : ''}>${b[1]}</option>`).join('')}</select>
        ${x.base ? `<span class="rs-saisie"><input type="text" inputmode="decimal" value="${escapeHtml(x.val)}" aria-label="${lib} : valeur" onchange="rsSet('${asin}','${pays}','${sens}','val',this.value)"><i>${unite}</i></span>` : ''}
        <small>${pays === 'TOUS' ? '' : p != null ? '= ' + rsPx(pays, p) : !x.base && regleVal != null ? 'règle : ' + rsPx(pays, regleVal) : ''}</small></div>`;
}
function rsPaysHtml(d, b) {
    const { asin, pays } = d, fr = pays === 'FR', ex = rsBornes(asin, pays), m = modeleProfitPays(d.g.produit, asin, pays);
    const autres = rsAutres(d), moins = autres.filter(x => Number(x.p) < d.mon - 0.005), connue = Array.isArray(d.o.offres_detail);
    const actif = fr ? (b?.actif ?? ex.actif !== false) : (b?.pays[pays]?.actif ?? ex.actif !== false), coupeProduit = (b?.actif ?? rsBornes(asin, 'FR').actif !== false) === false;
    const pe = m && d.mon ? d.mon / m.k : null, g = pe ? m.profit(pe) : null, cls = g == null ? '' : g >= 0 ? 'pos' : 'neg';
    const bb = d.o.buybox_moi ? ['ok', 'à vous'] : !d.o.buybox_prix ? ['neutre', 'pas affichée'] : REP_AMAZON.has(String(d.o.buybox_vendeur || '')) ? ['alerte', 'Amazon'] : ['alerte', d.o.buybox_fba === false ? 'non Prime' : 'Prime'];
    const borne = rsProche(d.mon, d.plancher) ? 'MIN' : rsProche(d.mon, d.plafond) ? 'MAX' : '';
    const C = (lib, val, c = '') => `<div class="rs-val ${c}"><span class="rs-lib">${lib}</span><b>${val}</b></div>`;
    const rMin = fr ? d.regleMin ?? d.plancher : ex.plancher, rMax = fr ? d.regleMax ?? d.plafond : ex.plafond;
    const part = fr ? partBuyBox(asin) : NaN;
    return `<div class="rs-pays${actif && !coupeProduit ? '' : ' coupe'}">
        <div class="rs-pays-tete"><strong>${DRAPEAUX_REP[pays] || ''} ${REP_PAYS[pays][0]}</strong>${isFinite(part) ? `<small>Buy Box à vous ${Math.round(part * 100)} % du temps sur 7 jours</small>` : ''}
            ${fr ? '' : `<label class="rep-mini-int"><input type="checkbox" role="switch" ${actif ? 'checked' : ''} ${coupeProduit ? 'disabled' : ''} onchange="rsActif('${asin}','${pays}',this.checked)" aria-label="Repricing ${REP_PAYS[pays][0]}"><span>${coupeProduit ? 'coupé (produit)' : actif ? 'actif' : 'coupé'}</span></label>`}</div>
        <div class="rs-vals">
            ${C('Mon prix', `${rsPx(pays, d.mon)}${borne ? ` <i class="rs-puce">${borne}</i>` : ''}`, 'fort')}
            ${C('Buy Box', `${rsPx(pays, d.o.buybox_prix)} <i class="fiche-statut ${bb[0] === 'ok' ? 'ok' : 'alerte'}">${bb[1]}</i>`)}
            ${C('Position', connue && d.mon ? `${moins.length + 1}<small> sur ${autres.length + 1}</small> · Prime ${moins.filter(x => x.f).length + 1}` : '—')}
            ${C('Profit', g == null ? '—' : fmtEur(g), cls)}${C('ROI', g == null ? '—' : Math.round(g / m.cout * 100) + ' %', cls)}${C('Marge', g == null ? '—' : Math.round(g / pe * 100) + ' %', cls)}
        </div>
        <div class="rs-bornes">${rsBorneHtml(asin, pays, 'min', rsChampPays(asin, pays, 'min'), m, rMin)}${rsBorneHtml(asin, pays, 'max', rsChampPays(asin, pays, 'max'), m, rMax)}</div>
        ${rsFbmIgnore(d) ? '<div class="rs-alerte">⚠ La Buy Box est tenue moins cher par un vendeur non Prime, que votre règle ignore. Suivez-le dans la règle, ou fixez un maximum.</div>' : ''}
        ${Number(ex.prix_max) > 0 && !(Number(ex.prix_min) > 0) && rMin != null && Number(ex.prix_max) < Number(rMin) - 0.005 ? `<div class="rs-alerte">⚠ Votre maximum (${rsPx(pays, ex.prix_max)}) est sous le minimum de la règle (${rsPx(pays, rMin)}) : le prix reste bloqué au minimum. Fixez aussi un minimum.</div>` : ''}
        ${fr && d.raison ? `<div class="kpi-sous">${d.prix != null && d.change ? `Prochain prix : <strong>${fmtEur(d.prix)}</strong> · ` : ''}${escapeHtml(d.raison)}</div>` : ''}
        ${m ? '' : '<div class="kpi-sous">Profit non calculé : coût d\'achat ou frais Amazon de ce pays pas encore connus.</div>'}
    </div>`;
}
function rsCarteHtml(c) {
    const { asin } = c, p = c.g.produit || {}, b = rsBrouillons.get(asin), ex = rsBornes(asin, 'FR'), { res, erreurs } = rsChangements(asin);
    const v = derniereVenteParAsin().get(asin), skus = [...new Set(rsSkus(asin).map(e => e.sku).filter(Boolean))], actif = b?.actif ?? ex.actif !== false;
    const cop = (x, l) => x ? `<span>${boutonCopier(x, l)}${escapeHtml(x)}</span>` : '', regleSel = b && b.regle !== undefined ? b.regle : (ex.regle_id ?? null), nbC = res.reduce((s, x) => s + x.notes.length, 0);
    const T = (s) => b?.tous[s] || { base: '', val: '' }, plusieurs = rsLignes.filter(d => d.asin === asin).length > 1;
    return `<div class="rs-tete">${typeof vignetteHtml === 'function' ? vignetteHtml(asin, 56) : ''}
            <div class="rs-titre"><strong>${escapeHtml(c.g.nom || asin)}</strong><div class="rs-codes">${cop(asin, 'ASIN')}${cop(skus[0], 'SKU')}${cop(p.ean, 'EAN')}<a href="#" onclick="openAmazon('${asin}');return false;">Amazon</a><a href="#" onclick="openKeepa('${asin}');return false;">Keepa</a></div></div>
            <div class="rs-stock"><div><span class="rs-lib">Stock Amazon</span><b>${c.g.stock || 0}</b></div><div><span class="rs-lib">Coût</span><b>${p.prix_achat ? fmtEur(p.prix_achat) : '—'}</b></div><div><span class="rs-lib">Dernière vente</span><b>${v ? new Date(v).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' }) : 'aucune'}</b></div></div></div>
        <div class="rs-produit"><div class="rs-borne"><span class="rs-lib">Règle${plusieurs ? ' (tous les pays)' : ''}</span><select onchange="rsRegle('${asin}',this.value)" aria-label="Règle du produit"><option value="">${escapeHtml(regleDefaut()?.nom || '—')} (par défaut)</option>${repRegles.map(r => `<option value="${r.id}"${r.id === regleSel ? ' selected' : ''}>${escapeHtml(r.nom)}</option>`).join('')}</select>${regleSel || regleDefaut() ? `<button type="button" class="rep-lien" onclick="editerRegle(${regleSel || regleDefaut().id})">Modifier la règle</button>` : ''}</div>
            <div class="rs-borne"><span class="rs-lib">Repricing${plusieurs ? ' (tous les pays)' : ''}</span><label class="rep-mini-int"><input type="checkbox" role="switch" ${actif ? 'checked' : ''} onchange="rsActif('${asin}','FR',this.checked)" aria-label="Repricing du produit"><span>${actif ? 'actif' : 'coupé'}</span></label></div>
            ${plusieurs ? `<details class="rs-tous"${b && (b.tous.min || b.tous.max) ? ' open' : ''}><summary>Même minimum ou maximum partout</summary><div class="rs-bornes">${rsBorneHtml(asin, 'TOUS', 'min', T('min'), null)}${rsBorneHtml(asin, 'TOUS', 'max', T('max'), null)}</div></details>` : ''}</div>
        ${b ? `<div class="rs-actions${nbC || erreurs.length ? '' : ' vide'}">${erreurs.length ? `<span class="rs-err">${escapeHtml(erreurs[0])}</span>` : `<span>${nbC ? `${nbC} changement${nbC > 1 ? 's' : ''} pas encore enregistré${nbC > 1 ? 's' : ''}` : 'Rien à enregistrer'}</span>`}<button type="button" class="scan-button export" onclick="rsAnnuler('${asin}')">Annuler</button><button type="button" class="scan-button" ${nbC && !erreurs.length ? '' : 'disabled'} onclick="rsEnregistrer('${asin}')">Enregistrer</button></div>` : ''}
        <div class="rs-liste-pays">${c.vues.map(d => rsPaysHtml(d, b)).join('')}</div>`;
}
let rsAffichees = new Map();
function rsRendreCarte(asin) { const z = document.getElementById('rs-' + asin), c = rsAffichees.get(asin); if (z && c) { z.innerHTML = rsCarteHtml(c); z.classList.toggle('modifie', rsBrouillons.has(asin)); } }
function rsMaj(k, v) { rs[k] = v; if (k !== 'page') rs.page = 1; rsRendre(k === 'q'); }
function rsRendre(garderBarre) {
    const { cartes, compte } = rsCartes(), pages = Math.max(1, Math.ceil(cartes.length / rs.parPage));
    if (rs.page > pages) rs.page = pages;
    const vue = cartes.slice((rs.page - 1) * rs.parPage, rs.page * rs.parPage);
    rsAffichees = new Map(vue.map(c => [c.asin, c]));
    const f = document.getElementById('rs-filtres'), l = document.getElementById('rs-liste');
    if (!f || !l) return;
    const nbF = Object.keys(RS_FILTRES).filter(k => rs[k] !== 'tous').length + (rs.regle ? 1 : 0);
    const ouvert = document.getElementById('rs-plus')?.open ?? (window.innerWidth > 700 || nbF > 0);
    const P = (k, v, lib, n) => `<button type="button" class="pastille-pays" aria-pressed="${rs[k] === v}" onclick="rsMaj('${k}',${typeof v === 'string' ? `'${v}'` : v})">${lib}${n != null ? ` <small>${n}</small>` : ''}</button>`;
    f.innerHTML = `<div class="pastilles-pays" role="group" aria-label="Pays">${P('pays', 'TOUS', 'Tous')}${paysActifsRep().map(c => P('pays', c, `${DRAPEAUX_REP[c] || ''} ${c}`)).join('')}</div>
        <details id="rs-plus"${ouvert ? ' open' : ''}><summary>Filtres${nbF ? ` · ${nbF} actif${nbF > 1 ? 's' : ''}` : ''}</summary>
        ${Object.entries(RS_FILTRES).map(([k, x]) => `<div class="rep-suivi-filtre"><span>${x[0]}</span>${x[1].map(y => P(k, y[0], y[1], y[2] ? compte(k, y[2]) : null)).join('')}</div>`).join('')}
        <div class="rep-suivi-filtre"><span>Règle</span><select onchange="rsMaj('regle',this.value)" aria-label="Règle"><option value="">Toutes</option>${repRegles.map(r => `<option value="${r.id}"${String(rs.regle) === String(r.id) ? ' selected' : ''}>${escapeHtml(r.nom)}</option>`).join('')}</select></div>
        <div class="rep-suivi-filtre"><span>Affichage</span>${P('tousPays', true, 'Tous les pays du produit')}${P('tousPays', false, 'Seulement les pays filtrés')}${nbF || rs.pays !== 'TOUS' ? '<button type="button" class="rep-lien" onclick="rsEffacer()">Effacer les filtres</button>' : ''}</div></details>`;
    if (!garderBarre) { const q = document.getElementById('rs-q'), t = document.getElementById('rs-tri'); if (q && q.value !== rs.q) q.value = rs.q; if (t) t.value = rs.tri; }
    const mots = rsSansAccent(rs.q).split(/\s+/).filter(Boolean);
    const sansOffre = !cartes.length && mots.length ? products.filter(p => !p.vendu && mots.every(m => rsSansAccent([p.nom, p.asin, p.ean].join(' ')).includes(m))).slice(0, 5) : [];
    const pagination = `<div class="rs-pages"><span>${cartes.length} produit${cartes.length > 1 ? 's' : ''}</span><select onchange="rsMaj('parPage',parseInt(this.value))" aria-label="Produits par page">${[10, 25, 50, 100].map(n => `<option value="${n}"${rs.parPage === n ? ' selected' : ''}>${n} par page</option>`).join('')}</select><button type="button" class="scan-button export" ${rs.page <= 1 ? 'disabled' : ''} onclick="rsMaj('page',${rs.page - 1})" aria-label="Page précédente">‹</button><span>${rs.page} / ${pages}</span><button type="button" class="scan-button export" ${rs.page >= pages ? 'disabled' : ''} onclick="rsMaj('page',${rs.page + 1})" aria-label="Page suivante">›</button></div>`;
    l.innerHTML = pagination + (vue.map(c => `<div class="rs-carte${rsBrouillons.has(c.asin) ? ' modifie' : ''}" id="rs-${escapeHtml(c.asin)}">${rsCarteHtml(c)}</div>`).join('')
        || `<div class="emp-panneau"><p class="kpi-sous">${sansOffre.length ? `Trouvé dans votre stock, mais sans offre à suivre sur Amazon (plus de stock chez Amazon ou pas encore envoyé) : ${sansOffre.map(p => escapeHtml(p.nom)).join(' · ')}` : 'Aucun produit ne correspond.'}</p></div>`) + (cartes.length > 5 ? pagination : '');
}
function rsEffacer() { rs = { ...RS_VIDE, q: rs.q, tri: rs.tri, parPage: rs.parPage, tousPays: rs.tousPays }; rsRendre(); }

blocSuiviRepricer = function (toutes) {
    rsToutes = toutes;
    setTimeout(() => {
        rsRendre();
        if (typeof chargerEtiquettes === 'function' && !etiquettesFba) chargerEtiquettes().then(() => rsRendre(true)).catch(() => null);   // SKU
    }, 0);
    return `<div class="emp-panneau rs-barre"><div class="rs-recherche"><input type="search" id="rs-q" class="search-input" placeholder="Nom, ASIN, SKU ou EAN" value="${escapeHtml(rs.q)}" oninput="clearTimeout(window._rsT);const v=this.value;window._rsT=setTimeout(()=>rsMaj('q',v),250)" aria-label="Rechercher un produit">
        <select id="rs-tri" onchange="rsMaj('tri',this.value)" aria-label="Trier">${RS_TRIS.map(t => `<option value="${t[0]}"${rs.tri === t[0] ? ' selected' : ''}>${t[1]}</option>`).join('')}</select></div>
        <div id="rs-filtres"></div><p class="kpi-sous" style="margin:8px 0 0;">${repricerActif() ? 'Repricer activé.' : 'Repricer coupé : simulation, aucun prix ne change.'}${majOffresRep(toutes)}</p></div><div id="rs-liste"></div>`;
};
