// ═══════════════════════════════════════════════════════════════════
// STOCK RADAR — Repricer France
//  · Interrupteur par compte, désactivé d'office : tant qu'il est coupé, rien n'est changé sur Amazon (simulation)
//  · Activé : le serveur applique les règles toutes les 30 minutes (spapi-plus ?action=repricer), jamais sous le plancher
//  · Le plancher et le maximum de chaque produit sont calculés ici (même calcul du bénéfice que le reste de Stock Radar)
//    et rangés dans repricer_produits, où le serveur les lit
//  · Règles créées par l'utilisateur : s'aligner sur la Buy Box ou passer X € en dessous,
//    minimum (ROI % ou profit €), maximum (ROI %, profit €, Buy Box moyenne 90 j ou prix fixe)
//  · Une règle par produit et par pays (sinon la règle par défaut)
//  · Prix proposé = Buy Box concurrente encadrée par le plancher et le plafond de la règle
// ═══════════════════════════════════════════════════════════════════

const REP_FR = 'A13V1IB3VIYZZH';
let repRegles = [], repProduits = new Map(), repFiltre = 'changer', repRecherche = '', repCoches = new Set(), repCharge = false;
let repBb90 = new Map();   // asin → { prix, source }
let repReglage = null, repJournal = [], repChargeUid = null;

async function loadRepricer() {
    const uid = typeof getUserFilter === 'function' ? getUserFilter() : null;
    let q1 = sb.from('repricer_regles').select('*').order('par_defaut', { ascending: false }).order('created_at');
    let q2 = sb.from('repricer_produits').select('*');
    if (uid) { q1 = q1.eq('user_id', uid); q2 = q2.eq('user_id', uid); }
    const uidEff = typeof getEffectiveUserId === 'function' ? getEffectiveUserId() : null;
    let q3 = sb.from('repricer_reglages').select('*'), q4 = sb.from('repricer_journal').select('*').order('created_at', { ascending: false }).limit(40);
    if (uidEff) { q3 = q3.eq('user_id', uidEff); q4 = q4.eq('user_id', uidEff); }
    const [r1, r2, r3, r4] = await Promise.all([q1, q2, q3, q4]);
    if (r1.error) { console.warn('Repricer :', r1.error.message); return; }
    repRegles = r1.data || [];
    repProduits = new Map((r2.data || []).map(x => [x.asin + '|' + x.marketplace, x]));
    repReglage = (r3.data || [])[0] || null;
    repJournal = r4.data || [];
    await chargerBb90();
    repCharge = true;
    repChargeUid = typeof getEffectiveUserId === 'function' ? getEffectiveUserId() : null;
    majBadgeRepricer();
}

// Buy Box moyenne 90 jours : Keepa quand il a été relevé, sinon notre propre historique des offres, sinon la Buy Box du moment
async function chargerBb90() {
    repBb90 = new Map();
    const uid = typeof getUserFilter === 'function' ? getUserFilter() : null;
    const depuis = new Date(Date.now() - 90 * 864e5).toISOString();
    const somme = new Map();
    for (let de = 0; de < 50000; de += 1000) {
        let q = sb.from('offres_historique').select('asin,buybox_prix').eq('marketplace', REP_FR).gte('releve_at', depuis).not('buybox_prix', 'is', null).range(de, de + 999);
        if (uid) q = q.eq('user_id', uid);
        const { data, error } = await q;
        if (error || !data) break;
        data.forEach(x => { const s = somme.get(x.asin) || { t: 0, n: 0 }; s.t += Number(x.buybox_prix) || 0; s.n++; somme.set(x.asin, s); });
        if (data.length < 1000) break;
    }
    somme.forEach((s, a) => { if (s.n) repBb90.set(a, { prix: s.t / s.n, source: s.n >= 20 ? 'historique' : 'historique court' }); });
    // Keepa (rapports_plus 'keepa_stock' : { asin: { bb90 } }), prioritaire quand il existe
    const k = typeof rapportsPlus !== 'undefined' ? rapportsPlus.keepa_stock?.donnees : null;
    if (k) Object.entries(k).forEach(([a, v]) => { if (v && v.bb90 > 0) repBb90.set(a, { prix: v.bb90, source: 'Keepa' }); });
}

const regleDefaut = () => repRegles.find(r => r.par_defaut) || repRegles[0] || null;
const regleDe = (asin) => { const x = repProduits.get(asin + '|' + REP_FR); return (x && repRegles.find(r => r.id === x.regle_id)) || regleDefaut(); };

// Bénéfice à un prix donné : profit(p) = a·p − b (mêmes frais et TVA que le reste de Stock Radar)
function modeleProfit(produit, asin) {
    const cout = produit ? (produit.prix_achat || 0) : 0;
    if (!(cout > 0)) return null;
    if (typeof calculerHistoFrais === 'function' && !estimFraisHisto) calculerHistoFrais();
    const h = produit && estimFraisHisto ? estimFraisHisto.get(produit.id) : null;
    let comm = 0.15, fbaU = 3.5;
    if (h && h.qteF > 0) ({ comm, fbaU } = modeleFrais(h));
    else { const e = estimFraisApi.get(String(asin).toUpperCase() + '|amazon.fr'); if (e && e.prix > 0) { comm = Math.max(0, e.total - e.fba) / e.prix; fbaU = e.fba; } else if (estimFraisGlobal) ({ comm, fbaU } = modeleFrais(estimFraisGlobal)); }
    const tvaOn = typeof tvaDansBenefice === 'function' && tvaDansBenefice();
    if (tvaOn && typeof tvaFraisRecuperable === 'function' && tvaFraisRecuperable()) { comm /= 1.2; fbaU /= 1.2; }
    const t = tvaOn ? (typeof tauxTva === 'function' ? tauxTva('FR') : 20) / 100 : 0, ta = tvaOn ? tauxTvaAchat() / 100 : 0;
    const a = 1 - comm - t / (1 + t), b = cout + fbaU - cout * ta / (1 + ta);
    if (a <= 0.05) return null;
    return { cout, a, b, profit: (p) => a * p - b, prixPour: (profit) => (profit + b) / a };
}

const arr2 = (x) => Math.round(x * 100) / 100;
function bornesRegle(regle, m, asin) {
    const val = Number(regle.min_val) || 0;
    const plancher = arr2(m.prixPour(regle.min_type === 'roi' ? m.cout * val / 100 : val));
    let plafond = null, source = '';
    const vmax = Number(regle.max_val);
    if (regle.max_type === 'roi' && vmax > 0) { plafond = m.prixPour(m.cout * vmax / 100); source = `ROI ${vmax} %`; }
    else if (regle.max_type === 'profit' && vmax > 0) { plafond = m.prixPour(vmax); source = `profit ${fmtEur(vmax)}`; }
    else if (regle.max_type === 'fixe') { const pm = repProduits.get(asin + '|' + REP_FR)?.prix_max || vmax; if (pm > 0) { plafond = pm; source = 'prix fixe'; } }
    else if (regle.max_type === 'bb90') { const b = repBb90.get(asin); if (b) { plafond = b.prix; source = `Buy Box moy. (${b.source})`; } }
    if (!(plafond > 0)) { plafond = null; source = source || 'pas de maximum connu'; }
    if (plafond != null && plafond < plancher) { plafond = plancher; source += ' · sous le plancher'; }
    return { plancher, plafond: plafond != null ? arr2(plafond) : null, source };
}

// Décision pour un produit : prix proposé et raison
function decisionRepricer(o, g) {
    const regle = regleDe(o.asin);
    const base = { asin: o.asin, o, g, regle, mon: Number(o.mon_prix) || null };
    if (!regle) return { ...base, etat: 'sans-regle', raison: 'aucune règle' };
    const m = modeleProfit(g.produit, o.asin);
    if (!m) return { ...base, etat: 'sans-cout', raison: "pas de prix d'achat" };
    if (!(g.stock > 0)) return { ...base, etat: 'sans-stock', raison: 'plus de stock' };
    const { plancher, plafond, source } = bornesRegle(regle, m, o.asin);
    const mon = base.mon, bb = Number(o.buybox_prix) || null;
    let cible = null, raison = '';
    const sousBb = (p) => regle.strategie === 'dessous' ? p - (Number(regle.ecart) || 0.01) : p;
    if (o.buybox_moi) {
        // J'ai la Buy Box : on remonte doucement vers le maximum
        if (plafond && mon && mon < plafond) { cible = Math.min(plafond, mon * (1 + (Number(regle.hausse_pas_pct) || 3) / 100)); raison = `vous avez la Buy Box : on remonte vers ${fmtEur(plafond)}`; }
        else { cible = mon; raison = 'vous avez la Buy Box au bon prix'; }
    } else if (bb && (o.buybox_fba !== false || !regle.ignorer_fbm)) {
        cible = sousBb(bb); raison = regle.strategie === 'dessous' ? `Buy Box concurrente ${fmtEur(bb)} − ${fmtEur(Number(regle.ecart) || 0.01)}` : `alignement sur la Buy Box ${fmtEur(bb)}`;
    } else if (o.prix_min_fba && (!mon || Math.abs(o.prix_min_fba - mon) > 0.005)) {
        cible = sousBb(Number(o.prix_min_fba)); raison = `Buy Box en FBM ignorée : FBA le moins cher ${fmtEur(o.prix_min_fba)}`;
    } else if (mon) {
        cible = plafond && mon < plafond ? Math.min(plafond, mon * (1 + (Number(regle.hausse_pas_pct) || 3) / 100)) : mon;
        raison = 'pas de concurrent FBA moins cher';
    } else return { ...base, etat: 'sans-prix', raison: 'prix inconnu', plancher, plafond, source, m };
    let prix = cible, etat = 'ok';
    if (prix < plancher) { prix = plancher; etat = 'plancher'; raison += ` · bloqué au plancher ${fmtEur(plancher)}`; }
    if (plafond && prix > plafond) { prix = plafond; raison += ' · limité au maximum'; }
    // Baisse limitée par passage
    const bmax = Number(regle.baisse_max_pct) || 10;
    if (mon && prix < mon * (1 - bmax / 100)) { prix = Math.max(plancher, mon * (1 - bmax / 100)); raison += ` · baisse limitée à ${bmax} % par passage`; }
    prix = arr2(prix);
    const change = mon ? arr2(prix - mon) : null;
    if (mon && Math.abs(prix - mon) < 0.01) etat = etat === 'plancher' ? 'plancher' : 'inchange';
    return { ...base, etat, prix, change, plancher, plafond, source, raison, profit: m.profit(prix), roi: m.profit(prix) / m.cout, m };
}

function lignesRepricer() {
    const parAsin = new Map();
    products.filter(p => !p.vendu && p.asin).forEach(p => {
        const a = String(p.asin).toUpperCase();
        const x = parAsin.get(a) || { asin: a, nom: p.nom, stock: 0, produit: p };
        x.stock += (p.qte_fba || 0) + (p.qte_fbm || 0);
        if ((p.prix_achat || 0) > (x.produit.prix_achat || 0)) x.produit = p;
        parAsin.set(a, x);
    });
    const fr = typeof offresFrance === 'function' ? offresFrance() : [];
    return fr.map(o => decisionRepricer(o, parAsin.get(o.asin) || { asin: o.asin, nom: '', stock: 0, produit: null }));
}

// ───────── Affichage ─────────
async function displayRepricer() {
    const z = document.getElementById('repricer-container');
    if (!z) return;
    const uidVu = typeof getEffectiveUserId === 'function' ? getEffectiveUserId() : null;
    if (!repCharge || repChargeUid !== uidVu) { z.innerHTML = '<p class="kpi-sous">Chargement…</p>'; await loadRepricer(); }
    const toutes = lignesRepricer();
    const n = (f) => toutes.filter(f).length;
    const FILTRES = [
        ['changer', 'Prix à changer', d => d.etat === 'ok' && d.change != null && Math.abs(d.change) >= 0.01],
        ['plancher', 'Bloqués au plancher', d => d.etat === 'plancher'],
        ['inchange', 'Déjà au bon prix', d => d.etat === 'inchange'],
        ['probleme', 'À compléter', d => ['sans-cout', 'sans-prix', 'sans-regle'].includes(d.etat)],
        ['tous', 'Tous', d => d.etat !== 'sans-stock'],
    ];
    const f = FILTRES.find(x => x[0] === repFiltre) || FILTRES[0];
    const q = repRecherche.trim().toLowerCase();
    const liste = toutes.filter(f[2]).filter(d => !q || String(d.g.nom || '').toLowerCase().includes(q) || d.asin.toLowerCase().includes(q.toUpperCase().toLowerCase()))
        .sort((a, b) => Math.abs(b.change || 0) - Math.abs(a.change || 0));
    const gain = toutes.filter(FILTRES[0][2]).reduce((s, d) => s + d.change, 0);
    const optsRegle = (sel) => repRegles.map(r => `<option value="${r.id}"${r.id === sel ? ' selected' : ''}>${escapeHtml(r.nom)}${r.par_defaut ? ' (défaut)' : ''}</option>`).join('');
    z.innerHTML = `
        ${blocInterrupteurRepricer()}
        <div class="emp-panneau"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;"><h3 style="margin:0;">Mes règles</h3><button type="button" class="scan-button" onclick="editerRegle()">+ Nouvelle règle</button></div>
            <div class="rep-regles">${repRegles.map(r => carteRegle(r, toutes)).join('') || '<p class="kpi-sous">Aucune règle : créez-en une.</p>'}</div></div>
        <div class="emp-panneau">
            <h3 style="margin:0 0 8px;">${repricerActif() ? 'Prix France' : 'Simulation France'} <span class="kpi-sous">· ${toutes.filter(d => d.etat !== 'sans-stock').length} produits en stock avec une offre${gain ? ` · prix proposés : ${gain >= 0 ? '+' : ''}${fmtEur(gain)} au total` : ''}</span></h3>
            <div class="pastilles" role="group" aria-label="Filtre">${FILTRES.map(([k, lib, fn]) => `<button type="button" class="pastille-pays" aria-pressed="${repFiltre === k}" onclick="repFiltre='${k}';displayRepricer()">${lib} · ${n(fn)}</button>`).join('')}</div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;margin:10px 0;align-items:center;">
                <input type="search" class="search-input" style="max-width:260px;" placeholder="Rechercher un produit ou un ASIN" value="${escapeHtml(repRecherche)}" oninput="repRecherche=this.value;clearTimeout(window._repT);window._repT=setTimeout(displayRepricer,250)" aria-label="Rechercher">
                ${repCoches.size ? `<span class="kpi-sous">${repCoches.size} coché(s) →</span><select id="rep-regle-lot" aria-label="Règle à attribuer">${optsRegle(null)}</select><button type="button" class="scan-button" onclick="attribuerRegleLot()">Attribuer la règle</button><button type="button" class="scan-button export" onclick="repCoches.clear();displayRepricer()">Décocher</button>` : '<span class="kpi-sous">Cochez des produits pour leur attribuer une règle d\'un coup.</span>'}
            </div>
            <div class="products-table"><table class="achats-table rep-table"><thead><tr>
                <th><input type="checkbox" aria-label="Tout cocher" onchange="cocherTousRepricer(this.checked)" ${liste.length && liste.every(d => repCoches.has(d.asin)) ? 'checked' : ''}></th>
                <th>Produit</th><th class="num">Stock</th><th class="num">Mon prix</th><th class="num">Buy Box</th><th>Règle</th><th class="num">Plancher → max</th><th class="num">Prix proposé</th><th class="num">Profit · ROI</th><th>Pourquoi</th></tr></thead><tbody>
                ${liste.slice(0, 300).map(d => ligneRepricer(d, optsRegle)).join('') || '<tr><td colspan="10" class="kpi-sous" style="text-align:center;padding:20px;">Rien ici.</td></tr>'}
            </tbody></table></div>
            ${liste.length > 300 ? `<p class="kpi-sous">300 premiers produits affichés sur ${liste.length} : affinez avec la recherche.</p>` : ''}
            <p class="kpi-sous" style="margin-top:8px;">Les offres concurrentes sont relevées toutes les 30 minutes. Maximum « Buy Box moyenne 90 j » : Keepa, sinon l'historique relevé par Stock Radar depuis le 8 décembre.</p>
        </div>
        ${blocJournalRepricer()}`;
    sauverBornesRepricer(toutes).catch(e => console.warn('Repricer bornes :', e));
}
function carteRegle(r, toutes) {
    const nb = toutes.filter(d => d.regle && d.regle.id === r.id && d.etat !== 'sans-stock').length;
    const min = r.min_type === 'roi' ? `ROI ${r.min_val} %` : `profit ${fmtEur(r.min_val)}`;
    const max = { roi: `ROI ${r.max_val} %`, profit: `profit ${fmtEur(r.max_val || 0)}`, bb90: 'Buy Box moyenne 90 j', fixe: 'prix fixe par produit' }[r.max_type];
    return `<div class="rep-regle${r.par_defaut ? ' defaut' : ''}">
        <div class="rep-regle-tete"><strong>${escapeHtml(r.nom)}</strong>${r.par_defaut ? '<span class="fiche-statut ok">par défaut</span>' : ''}</div>
        <div class="kpi-sous">${r.strategie === 'aligner' ? "S'aligne sur la Buy Box" : `${fmtEur(r.ecart)} sous la Buy Box`}${r.ignorer_fbm ? ' · ignore le FBM' : ''}</div>
        <div class="kpi-sous">Min : <strong>${min}</strong> · Max : <strong>${max}</strong></div>
        <div class="kpi-sous">Baisse max ${r.baisse_max_pct} % · hausse ${r.hausse_pas_pct} % par passage · ${nb} produit(s)</div>
        <div class="rep-regle-actions"><button type="button" class="scan-button export" onclick="editerRegle(${r.id})">Modifier</button>${r.par_defaut ? '' : `<button type="button" class="scan-button export" onclick="regleParDefaut(${r.id})">Par défaut</button><button type="button" class="scan-button export" onclick="supprimerRegle(${r.id})">Supprimer</button>`}</div>
    </div>`;
}
function ligneRepricer(d, optsRegle) {
    const o = d.o, nom = d.g.nom || o.asin;
    const bb = o.buybox_prix ? `${fmtEur(o.buybox_prix)} <span class="kpi-sous">${o.buybox_moi ? 'vous' : o.buybox_fba === false ? 'FBM' : 'FBA'}</span>` : '—';
    const prix = d.prix != null ? `<strong>${fmtEur(d.prix)}</strong>${d.change ? ` <span class="${d.change > 0 ? 'pos' : 'neg'}" style="font-size:12px;">${d.change > 0 ? '▲' : '▼'} ${fmtEur(Math.abs(d.change))}</span>` : ''}` : '—';
    const affecte = repProduits.get(o.asin + '|' + REP_FR);
    const fixe = d.regle?.max_type === 'fixe' ? `<input type="number" step="0.01" min="0" class="rep-prixmax" value="${affecte?.prix_max ?? ''}" placeholder="max €" aria-label="Prix maximum" onchange="enregistrerPrixMax('${escapeHtml(o.asin)}', this.value)">` : '';
    return `<tr style="cursor:default;" class="rep-${d.etat}">
        <td><input type="checkbox" aria-label="Cocher ${escapeHtml(nom)}" ${repCoches.has(o.asin) ? 'checked' : ''} onchange="cocherRepricer('${escapeHtml(o.asin)}', this.checked)"></td>
        <td class="c-prod"><div class="achat-nom">${escapeHtml(nom)}</div><div class="sous-prix">${escapeHtml(o.asin)}</div></td>
        <td class="num">${d.g.stock || 0}</td>
        <td class="num">${d.mon ? fmtEur(d.mon) : '—'}</td>
        <td class="num">${bb}</td>
        <td><select aria-label="Règle de ${escapeHtml(nom)}" onchange="attribuerRegle('${escapeHtml(o.asin)}', this.value)"><option value="">${escapeHtml(regleDefaut()?.nom || '—')} (défaut)</option>${optsRegle(affecte?.regle_id ?? null)}</select>${fixe}</td>
        <td class="num">${d.plancher != null ? fmtEur(d.plancher) : '—'} → ${d.plafond != null ? fmtEur(d.plafond) : '?'}${d.source ? `<div class="sous-prix">${escapeHtml(d.source)}</div>` : ''}</td>
        <td class="num">${prix}</td>
        <td class="num">${d.profit != null ? `${fmtEur(d.profit)} · ${Math.round(d.roi * 100)} %` : '—'}</td>
        <td class="rep-raison">${escapeHtml(d.raison || '')}</td>
    </tr>`;
}
function cocherRepricer(asin, ok) { if (ok) repCoches.add(asin); else repCoches.delete(asin); displayRepricer(); }
function cocherTousRepricer(ok) {
    document.querySelectorAll('#repricer-container .rep-table tbody input[type=checkbox]').forEach(c => { const a = c.getAttribute('onchange').match(/'([^']+)'/)?.[1]; if (a) ok ? repCoches.add(a) : repCoches.delete(a); });
    displayRepricer();
}

// ───────── Interrupteur, journal et bornes pour le serveur ─────────
const repricerActif = () => !!(repReglage && repReglage.actif);
function majBadgeRepricer() {
    const b = document.getElementById('menu-badge-repricer');
    if (b) { b.textContent = repricerActif() ? 'ON' : ''; b.title = repricerActif() ? 'Repricer activé' : ''; }
    if (typeof majBadgesMenu === 'function') majBadgesMenu();
}
function blocInterrupteurRepricer() {
    const on = repricerActif();
    const passage = repReglage && repReglage.dernier_passage ? `Dernier passage ${new Date(repReglage.dernier_passage).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })} : ${escapeHtml(repReglage.dernier_resume || '')}` : 'Aucun passage pour l\'instant.';
    return `<div class="emp-panneau rep-mode${on ? ' rep-actif' : ''}">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
            <div><strong>Repricer automatique · France</strong><br>
                <span class="kpi-sous">${on
                    ? 'Activé : toutes les 30 minutes, Stock Radar change vos prix sur Amazon.fr selon vos règles, sans jamais passer sous le plancher.'
                    : 'Désactivé : rien n\'est changé sur Amazon. Le tableau montre les prix que Stock Radar mettrait.'}</span>
                ${on ? `<br><span class="kpi-sous">${passage}</span>` : ''}</div>
            <label class="rep-interrupteur"><input type="checkbox" role="switch" ${on ? 'checked' : ''} onchange="basculerRepricer(this.checked, this)" aria-label="Activer le repricer automatique en France"><span>${on ? 'Activé' : 'Désactivé'}</span></label>
        </div></div>`;
}
async function basculerRepricer(on, el) {
    const uid = typeof getEffectiveUserId === 'function' ? getEffectiveUserId() : null;
    if (!uid) { if (el) el.checked = !on; return; }
    if (on && !(await srConfirm('Activer le repricer automatique en France ?\n\nToutes les 30 minutes, Stock Radar changera vos prix sur Amazon.fr selon vos règles (plancher, maximum, baisse limitée par passage). Vous pouvez le couper à tout moment ici.', 'Repricer automatique', true))) { if (el) el.checked = false; return; }
    const { data, error } = await sb.from('repricer_reglages').upsert({ user_id: uid, actif: !!on, maj: new Date().toISOString() }, { onConflict: 'user_id' }).select().single();
    if (error) { toastError('Repricer', error.message); if (el) el.checked = !on; return; }
    repReglage = data;
    majBadgeRepricer();
    toastSuccess('Repricer', on ? 'Activé : premier passage dans les 30 minutes' : 'Désactivé : plus aucun prix ne sera changé');
    displayRepricer();
}
function blocJournalRepricer() {
    if (!repJournal.length) return repricerActif() ? '<div class="emp-panneau"><h3 style="margin:0 0 6px;">Prix changés</h3><p class="kpi-sous">Aucun prix changé pour l\'instant.</p></div>' : '';
    const nom = (a) => (products.find(p => String(p.asin || '').toUpperCase() === a) || {}).nom || a;
    return `<div class="emp-panneau"><h3 style="margin:0 0 8px;">Prix changés</h3>
        <div class="products-table"><table class="achats-table"><thead><tr><th>Quand</th><th>Produit</th><th class="num">Avant</th><th class="num">Après</th><th>Pourquoi</th><th>Amazon</th></tr></thead><tbody>
        ${repJournal.slice(0, 40).map(j => `<tr style="cursor:default;"><td>${new Date(j.created_at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}</td>
            <td class="c-prod"><div class="achat-nom">${escapeHtml(nom(j.asin))}</div><div class="sous-prix">${escapeHtml(j.asin)} · ${escapeHtml(j.sku || '')}</div></td>
            <td class="num">${j.ancien != null ? fmtEur(j.ancien) : '—'}</td><td class="num"><strong>${j.nouveau != null ? fmtEur(j.nouveau) : '—'}</strong></td>
            <td class="rep-raison">${escapeHtml(j.raison || '')}</td>
            <td><span class="fiche-statut ${j.statut === 'accepté' ? 'ok' : 'alerte'}">${escapeHtml(j.statut || '')}</span>${j.message ? `<div class="sous-prix">${escapeHtml(j.message)}</div>` : ''}</td></tr>`).join('')}
        </tbody></table></div></div>`;
}
// Range le plancher et le maximum de chaque produit en stock pour le serveur (seulement ce qui a changé ou date de plus de 12 h)
let repBornesEnCours = false;
async function sauverBornesRepricer(toutes) {
    if (repBornesEnCours) return;
    const uid = typeof getEffectiveUserId === 'function' ? getEffectiveUserId() : null;
    if (!uid) return;
    repBornesEnCours = true;
    try {
        const lignes = [];
        for (const d of toutes) {
            if (d.plancher == null || !(d.g.stock > 0)) continue;
            const ex = repProduits.get(d.asin + '|' + REP_FR);
            const plafond = d.plafond != null ? d.plafond : null;
            const recent = ex && ex.bornes_maj && Date.now() - new Date(ex.bornes_maj).getTime() < 12 * 36e5;
            if (ex && recent && Number(ex.plancher) === d.plancher && (ex.plafond == null ? null : Number(ex.plafond)) === plafond) continue;
            lignes.push({ user_id: uid, asin: d.asin, marketplace: REP_FR, regle_id: ex?.regle_id ?? null, prix_max: ex?.prix_max ?? null, plancher: d.plancher, plafond, bornes_maj: new Date().toISOString(), maj: new Date().toISOString() });
        }
        for (let i = 0; i < lignes.length; i += 200) {
            const { data, error } = await sb.from('repricer_produits').upsert(lignes.slice(i, i + 200), { onConflict: 'user_id,asin,marketplace' }).select();
            if (error) { console.warn('Repricer bornes :', error.message); break; }
            (data || []).forEach(x => repProduits.set(x.asin + '|' + x.marketplace, x));
        }
    } finally { repBornesEnCours = false; }
}
// Au chargement de Stock Radar : si le repricer est activé, on rafraîchit ses bornes sans ouvrir la page
async function repricerFond() {
    try {
        await loadRepricer();
        if (repricerActif()) await sauverBornesRepricer(lignesRepricer());
    } catch (e) { console.warn('Repricer :', e); }
}

// ───────── Enregistrements ─────────
async function sauverAffectation(asin, champs) {
    const ex = repProduits.get(asin + '|' + REP_FR);
    const ligne = { asin, marketplace: REP_FR, maj: new Date().toISOString(), regle_id: ex?.regle_id ?? null, prix_max: ex?.prix_max ?? null, ...champs };
    const uid = typeof getEffectiveUserId === 'function' ? getEffectiveUserId() : null;
    if (uid) ligne.user_id = uid;
    const { data, error } = await sb.from('repricer_produits').upsert(ligne, { onConflict: 'user_id,asin,marketplace' }).select().single();
    if (error) { toastError('Repricer', error.message); return false; }
    repProduits.set(asin + '|' + REP_FR, data);
    return true;
}
async function attribuerRegle(asin, id) { if (await sauverAffectation(asin, { regle_id: id ? Number(id) : null })) displayRepricer(); }
async function enregistrerPrixMax(asin, v) { const n = parseFloat(String(v).replace(',', '.')); if (await sauverAffectation(asin, { prix_max: n > 0 ? n : null })) displayRepricer(); }
async function attribuerRegleLot() {
    const id = Number(document.getElementById('rep-regle-lot')?.value);
    if (!id || !repCoches.size) return;
    let ok = 0;
    for (const a of [...repCoches]) if (await sauverAffectation(a, { regle_id: id })) ok++;
    toastSuccess('Règle attribuée', `${ok} produit(s)`);
    repCoches.clear(); displayRepricer();
}
async function regleParDefaut(id) {
    const ancienne = regleDefaut();
    if (ancienne) { const { error } = await sb.from('repricer_regles').update({ par_defaut: false }).eq('id', ancienne.id); if (error) return toastError('Repricer', error.message); }
    const { error } = await sb.from('repricer_regles').update({ par_defaut: true }).eq('id', id);
    if (error) return toastError('Repricer', error.message);
    await loadRepricer(); displayRepricer();
}
async function supprimerRegle(id) {
    const r = repRegles.find(x => x.id === id);
    if (!r || !(await srConfirm(`Supprimer la règle « ${r.nom} » ? Ses produits repasseront sur la règle par défaut.`))) return;
    const { error } = await sb.from('repricer_regles').delete().eq('id', id);
    if (error) return toastError('Repricer', error.message);
    await loadRepricer(); displayRepricer();
}

// ───────── Formulaire de règle ─────────
function editerRegle(id) {
    const r = repRegles.find(x => x.id === id) || { nom: '', strategie: 'aligner', ecart: 0.01, min_type: 'roi', min_val: 25, max_type: 'bb90', max_val: null, ignorer_fbm: true, baisse_max_pct: 10, hausse_pas_pct: 3 };
    let m = document.getElementById('rep-regle-modal');
    if (!m) { m = document.createElement('div'); m.id = 'rep-regle-modal'; m.className = 'modal'; m.addEventListener('click', e => { if (e.target === m) m.style.display = 'none'; }); document.body.appendChild(m); }
    const sel = (v, x) => v === x ? ' selected' : '';
    m.innerHTML = `<div class="modal-content" role="dialog" aria-labelledby="rep-titre" style="max-width:520px;">
        <span class="close-modal" onclick="document.getElementById('rep-regle-modal').style.display='none'" aria-label="Fermer">&times;</span>
        <h2 id="rep-titre">${id ? 'Modifier la règle' : 'Nouvelle règle'}</h2>
        <form id="rep-form" class="rep-form" onsubmit="event.preventDefault();enregistrerRegle(${id || 'null'})">
            <label>Nom<input type="text" name="nom" required maxlength="60" value="${escapeHtml(r.nom)}" placeholder="Ex. ROI 30 à 50 %"></label>
            <fieldset><legend>Face à un concurrent qui a la Buy Box</legend>
                <label class="rep-choix"><input type="radio" name="strategie" value="aligner"${r.strategie === 'aligner' ? ' checked' : ''}> S'aligner au même prix</label>
                <label class="rep-choix"><input type="radio" name="strategie" value="dessous"${r.strategie === 'dessous' ? ' checked' : ''}> Passer en dessous de <input type="number" name="ecart" step="0.01" min="0.01" max="5" value="${r.ecart}" style="width:80px;"> €</label>
                <label class="rep-choix"><input type="checkbox" name="ignorer_fbm"${r.ignorer_fbm ? ' checked' : ''}> Ignorer les vendeurs FBM (sans Prime)</label>
            </fieldset>
            <fieldset><legend>Ne jamais descendre sous</legend>
                <div class="rep-ligne"><select name="min_type"><option value="roi"${sel(r.min_type, 'roi')}>ROI minimum (%)</option><option value="profit"${sel(r.min_type, 'profit')}>Profit minimum (€ par unité)</option></select><input type="number" name="min_val" step="0.01" required value="${r.min_val}" style="width:100px;"></div>
            </fieldset>
            <fieldset><legend>Ne jamais monter au-dessus de</legend>
                <div class="rep-ligne"><select name="max_type" onchange="this.form.max_val.style.display=['roi','profit'].includes(this.value)?'':'none'"><option value="bb90"${sel(r.max_type, 'bb90')}>Buy Box moyenne 90 jours</option><option value="roi"${sel(r.max_type, 'roi')}>ROI maximum (%)</option><option value="profit"${sel(r.max_type, 'profit')}>Profit maximum (€ par unité)</option><option value="fixe"${sel(r.max_type, 'fixe')}>Prix fixe saisi par produit</option></select><input type="number" name="max_val" step="0.01" value="${r.max_val ?? ''}" style="width:100px;${['roi', 'profit'].includes(r.max_type) ? '' : 'display:none;'}"></div>
            </fieldset>
            <fieldset><legend>Vitesse</legend>
                <div class="rep-ligne"><label>Baisse max par passage <input type="number" name="baisse_max_pct" min="1" max="50" step="1" value="${r.baisse_max_pct}" style="width:70px;"> %</label><label>Hausse par passage <input type="number" name="hausse_pas_pct" min="1" max="20" step="1" value="${r.hausse_pas_pct}" style="width:70px;"> %</label></div>
            </fieldset>
            <div style="text-align:right;margin-top:12px;"><button type="submit" class="scan-button">Enregistrer</button></div>
        </form></div>`;
    m.style.display = 'flex';
    m.querySelector('input[name=nom]').focus();
}
async function enregistrerRegle(id) {
    const f = document.getElementById('rep-form'), v = (n) => f.elements[n];
    const num = (n) => { const x = parseFloat(String(v(n).value).replace(',', '.')); return isFinite(x) ? x : null; };
    const ligne = { nom: v('nom').value.trim(), strategie: f.querySelector('input[name=strategie]:checked')?.value || 'aligner', ecart: num('ecart') || 0.01, ignorer_fbm: v('ignorer_fbm').checked,
        min_type: v('min_type').value, min_val: num('min_val') ?? 0, max_type: v('max_type').value, max_val: ['roi', 'profit'].includes(v('max_type').value) ? num('max_val') : null,
        baisse_max_pct: num('baisse_max_pct') || 10, hausse_pas_pct: num('hausse_pas_pct') || 3 };
    if (['roi', 'profit'].includes(ligne.max_type) && !(ligne.max_val > ligne.min_val)) return toastError('Règle', 'Le maximum doit être plus grand que le minimum.');
    if (!id) { const uid = typeof getEffectiveUserId === 'function' ? getEffectiveUserId() : null; if (uid) ligne.user_id = uid; if (!repRegles.length) ligne.par_defaut = true; }
    const { error } = id ? await sb.from('repricer_regles').update(ligne).eq('id', id) : await sb.from('repricer_regles').insert(ligne);
    if (error) return toastError('Règle', error.message);
    document.getElementById('rep-regle-modal').style.display = 'none';
    toastSuccess('Règle enregistrée', ligne.nom);
    await loadRepricer(); displayRepricer();
}
