// ═══════════════════════════════════════════════════════════════════
// STOCK RADAR — Rentabilité réelle (TVA à reverser, décomposition par produit, écoulement)
//  · TVA à reverser sur chaque vente, comme SellerToolKit : TVA collectée au taux du pays de
//    livraison (prix TTC × taux / (1 + taux)) moins la TVA récupérable sur l'achat (coût TTC × 20/120).
//    Le bénéfice affiché devient « après TVA ». Réglages › Rentabilité permet de revenir à l'ancien calcul.
//  · Hors UE (Royaume-Uni, Arabie saoudite, Émirats) : Amazon collecte la TVA lui-même, rien n'est déduit.
// ═══════════════════════════════════════════════════════════════════

const TVA_ACHAT_DEFAUT = 20;
function reglageRenta(cle, defaut) { try { const v = localStorage.getItem('sr-renta-' + cle); return v === null ? defaut : v; } catch (e) { return defaut; } }
function setReglageRenta(cle, v) { try { localStorage.setItem('sr-renta-' + cle, String(v)); } catch (e) {} sauverReglageCompte('sr-renta-' + cle, String(v)); if (typeof updateDashboard === 'function') updateDashboard(); }

// ───────── Réglages enregistrés sur le compte (les mêmes sur téléphone et ordinateur) ─────────
// Gardés aussi dans le navigateur pour un affichage immédiat ; le compte fait foi au chargement.
const estCleReglage = (k) => k === 'sr-tva-taux' || k === 'sr-scan-liste' || String(k).startsWith('sr-renta-');
function sauverReglageCompte(cle, valeur) {
    const uid = typeof getEffectiveUserId === 'function' && getEffectiveUserId();
    if (!uid || typeof sb === 'undefined') return;
    sb.from('reglages_compte').upsert({ user_id: uid, cle, valeur, maj: new Date().toISOString() }).then(({ error }) => { if (error) console.warn('Réglage non enregistré sur le compte :', error.message); });
}
async function chargerReglagesCompte() {
    const uid = typeof getEffectiveUserId === 'function' && getEffectiveUserId();
    if (!uid) return;
    const { data, error } = await sb.from('reglages_compte').select('cle,valeur').eq('user_id', uid);
    if (error) { console.warn('Réglages du compte :', error.message); return; }
    if (data && data.length) {
        // Le compte fait foi : ce qui n'y est pas reprend sa valeur par défaut
        try {
            Object.keys(localStorage).filter(estCleReglage).forEach(k => { if (!data.some(d => d.cle === k)) localStorage.removeItem(k); });
            data.forEach(d => { if (estCleReglage(d.cle)) localStorage.setItem(d.cle, d.valeur); });
        } catch (e) { /* stockage indisponible */ }
    } else {
        // Premier appareil : ses réglages deviennent ceux du compte
        let locaux = [];
        try { locaux = Object.keys(localStorage).filter(estCleReglage).map(k => ({ user_id: uid, cle: k, valeur: localStorage.getItem(k) })); } catch (e) { /* rien */ }
        if (locaux.length) await sb.from('reglages_compte').upsert(locaux);
    }
}
const tvaDansBenefice = () => reglageRenta('tva', '1') === '1';
const tauxTvaAchat = () => parseFloat(reglageRenta('tva-achat', String(TVA_ACHAT_DEFAUT))) || 0;

// Pays de livraison d'une vente (code TVA) : Amazon selon la place de marché, le reste en France
function paysTvaVente(v) {
    if (String(v.canal || '').startsWith('Amazon')) return (typeof paysDeMarketplace === 'function' && paysDeMarketplace(v.marketplace)) || 'FR';
    return 'FR';
}
const PAYS_SANS_TVA_VENDEUR = new Set(['UK', 'GB', 'SA', 'AE']);

// TVA à reverser sur une vente (peut être négative si la vente est à perte)
function tvaVente(v) {
    if (!tvaDansBenefice() || !(v.prix_total > 0)) return 0;
    const code = paysTvaVente(v);
    const collectee = PAYS_SANS_TVA_VENDEUR.has(code) ? 0 : (() => { const t = (typeof tauxTva === 'function' ? tauxTva(code) : 20) / 100; return v.prix_total * t / (1 + t); })();
    const cout = (v.prix_achat_unitaire || 0) * (v.quantite || 1);
    const ta = tauxTvaAchat() / 100;
    const deductible = cout > 0 ? cout * ta / (1 + ta) : 0;
    return Math.round((collectee - deductible - tvaFraisAmazon(v)) * 100) / 100;
}
// TVA récupérable sur les frais Amazon : Amazon facture ses frais TVA française comprise (20 %),
// la SARL la récupère. Les frais enregistrés sur les ventes sont TTC (frais réels comme estimations).
const tvaFraisRecuperable = () => reglageRenta('tva-frais', '1') === '1';
function tvaFraisAmazon(v) {
    if (!tvaDansBenefice() || !tvaFraisRecuperable() || !String(v.canal || '').startsWith('Amazon') || !(v.frais > 0)) return 0;
    if (PAYS_SANS_TVA_VENDEUR.has(paysTvaVente(v))) return 0;
    return v.frais * 20 / 120;
}
// Bénéfice après TVA (inchangé quand le coût d'achat est inconnu : le bénéfice vaut alors 0)
function beneficeNet(v) {
    if (!(v.prix_achat_unitaire > 0)) return v.benefice || 0;
    return Math.round(((v.benefice || 0) - tvaVente(v)) * 100) / 100;
}

// Décomposition à l'unité des ventes d'un produit (n°2) : prix, coût, frais, TVA, versement, bénéfice
function decompositionProduit(produitIds, jours = 90) {
    const ids = new Set(produitIds);
    const depuis = dateLocaleISO(new Date(Date.now() - jours * 86400000));
    const vs = ventes.filter(v => ids.has(v.produit_id) && String(v.date_vente || '') >= depuis && v.prix_total > 0);
    if (!vs.length) return null;
    const q = vs.reduce((s, v) => s + (v.quantite || 1), 0);
    const somme = (f) => vs.reduce((s, v) => s + f(v), 0);
    const prix = somme(v => v.prix_total), cout = somme(v => (v.prix_achat_unitaire || 0) * (v.quantite || 1)), frais = somme(v => v.frais || 0), tva = somme(tvaVente);
    const benef = prix - cout - frais - tva;
    return {
        ventes: vs.length, unites: q, jours,
        prix: prix / q, cout: cout / q, frais: frais / q, tva: tva / q,
        versement: (prix - frais) / q,          // ce qu'Amazon vous verse par unité
        benefice: benef / q, roi: cout > 0 ? benef / cout : NaN, marge: prix > 0 ? benef / prix : NaN,
        fraisReels: vs.filter(v => String(v.notes || '').includes('frais réels')).length,
    };
}
function blocDecomposition(produitIds) {
    const d = decompositionProduit(produitIds);
    if (!d) return '';
    const L = (lib, v, cls) => `<div class="decomp-ligne${cls ? ' ' + cls : ''}"><span>${lib}</span><strong>${fmtEur(v)}</strong></div>`;
    const pc = (x) => isFinite(x) ? (x * 100).toFixed(1).replace('.', ',') + ' %' : '–';
    return `<div class="decomp">
        <div class="decomp-titre">Rentabilité par unité <span class="sous-prix">· ${d.unites} unité(s) vendue(s) sur ${d.jours} jours${d.fraisReels < d.ventes ? ` · frais réels sur ${d.fraisReels}/${d.ventes} ventes, le reste estimé` : ''}</span></div>
        ${L('Prix de vente moyen', d.prix)}
        ${L('Coût d\'achat', -d.cout)}
        ${L('Frais Amazon', -d.frais)}
        ${tvaDansBenefice() ? L('TVA à reverser', -d.tva) : ''}
        ${L('Bénéfice', d.benefice, d.benefice >= 0 ? 'pos total' : 'neg total')}
        <div class="decomp-kpis"><span>ROI <b>${pc(d.roi)}</b></span><span>Marge <b>${pc(d.marge)}</b></span><span>Versé par Amazon <b>${fmtEur(d.versement)}</b></span></div>
    </div>`;
}

// Taux d'écoulement (n°3) : unités vendues sur la période / (unités vendues + stock actuel)
function ecoulementProduit(produitIds, stockActuel) {
    const ids = new Set(produitIds);
    const vendu = (j) => { const d = dateLocaleISO(new Date(Date.now() - j * 86400000)); return ventes.filter(v => ids.has(v.produit_id) && String(v.date_vente || '') >= d).reduce((s, v) => s + (v.quantite || 1), 0); };
    const r = {};
    for (const j of [30, 90, 180]) { const u = vendu(j); r['v' + j] = u; r['str' + j] = (u + stockActuel) > 0 ? u / (u + stockActuel) : NaN; }
    return r;
}
const fmtStr = (x) => isFinite(x) ? Math.round(x * 100) + ' %' : '–';

// Frais Amazon non liés à une vente (transport vers les entrepôts, abonnement, stockage…), lus dans le relevé quotidien d'Amazon.
// Seulement pour un compte sans fichier de transactions importé : sinon ces frais sont déjà dans amazonOps et compteraient deux fois.
// Le relevé couvre 35 jours et ne donne pas de date par frais. Une devise sans taux connu est signalée, jamais comptée à 0.
function fraisHorsVentesReleve() {
    const vide = { total: 0, detail: [], sansTaux: [] };
    if (typeof rapportPret !== 'function' || typeof amazonOps === 'undefined' || amazonOps.length || (typeof recupImports !== 'undefined' && recupImports.length)) return vide;
    const r = rapportPret('frais_services'), par = new Map(), sansTaux = new Set();
    (r?.donnees?.services || []).forEach(s => {
        const m = Number(s.montant) || 0, dev = s.devise || 'EUR';
        if (!m) return;
        const e = dev === 'EUR' ? m : (typeof versEur === 'function' ? versEur(m, dev, s.date || String(r.maj || '').slice(0, 10)) : null);
        if (e == null) { sansTaux.add(dev); return; }
        const k = /^FBAInboundTransportation/.test(s.type) ? 'Transport vers Amazon' : ((typeof LIB_FRAIS_SERVICE !== 'undefined' && LIB_FRAIS_SERVICE[s.type]) || s.type);
        par.set(k, (par.get(k) || 0) + e);
    });
    const detail = [...par.entries()].sort((a, b) => a[1] - b[1]);
    return { total: detail.reduce((t, x) => t + x[1], 0), detail, sansTaux: [...sansTaux] };
}

// Bilan sur 30 jours (n°5), façon « Profit - 30 Days » de STK
function bilan30Jours() {
    const debut = dateLocaleISO(new Date(Date.now() - 30 * 86400000));
    const vs = ventes.filter(v => String(v.date_vente || '') >= debut);
    const rs = retours.filter(r => String(r.date_retour || '') >= debut);
    const ops = (typeof amazonOps !== 'undefined' ? amazonOps : []).filter(o => String(o.date_op || '') >= debut);
    const ch = typeof chargesInternesPeriode === 'function' ? chargesInternesPeriode(debut, dateLocaleISO(new Date())) : { ponctuel: 0, abonnements: 0 };
    const somme = (l, f) => l.reduce((s, x) => s + (f(x) || 0), 0);
    const ventesTtc = somme(vs, v => v.prix_total), frais = somme(vs, v => v.frais), cout = somme(vs, v => (v.prix_achat_unitaire || 0) * (v.quantite || 1)), tva = somme(vs, tvaVente);
    const remb = somme(rs, r => Number(r.total) || 0);
    const rfba = somme(ops.filter(o => o.categorie === 'remboursement_fba'), o => Number(o.total));
    const fhv = fraisHorsVentesReleve();
    const autresFrais = somme(ops.filter(o => o.categorie !== 'remboursement_fba'), o => Number(o.total)) + fhv.total;
    const net = ventesTtc + remb - frais - cout - tva + rfba;
    const depenses = -autresFrais + (ch.ponctuel || 0) + (ch.abonnements || 0);
    const revendables = typeof retoursDevenirOk !== 'undefined' && retoursDevenirOk ? rs.filter(r => r.devenir === 'stock_amazon').length : null;
    return {
        fhv, ventes: ventesTtc, unites: somme(vs, v => v.quantite || 1), commandes: new Set(vs.map(v => String(v.amazon_order_id || v.id).split('|')[0])).size,
        rembNb: rs.length, remb, frais: -frais, cout: -cout, tva: -tva, rfba, net, depenses: -depenses, netApres: net - depenses,
        versement: ventesTtc - frais + remb + autresFrais + rfba,
        pctRemb: ventesTtc > 0 ? Math.abs(remb) / ventesTtc : NaN, pctRevendables: revendables !== null && rs.length ? revendables / rs.length : null,
        marge: ventesTtc > 0 ? net / ventesTtc : NaN, roi: cout > 0 ? net / cout : NaN, sansCout: vs.filter(v => !(v.prix_achat_unitaire > 0)).length,
    };
}
function afficherBilan30() {
    const z = document.getElementById('dash-bilan30');
    if (!z) return;
    const b = bilan30Jours();
    const L = (lib, v, aide, cls) => `<div class="resultat-ligne${cls ? ' ' + cls : ''}"><span>${lib}${aide ? `<small>${aide}</small>` : ''}</span><span class="${v < 0 ? 'neg' : v > 0 ? 'pos' : ''}">${fmtEur(v)}</span></div>`;
    const pc = (x) => x === null || !isFinite(x) ? '–' : (x * 100).toFixed(1).replace('.', ',') + ' %';
    z.innerHTML = `<h3>Bilan des 30 derniers jours</h3>
        ${L('Ventes', b.ventes, `${b.commandes.toLocaleString('fr-FR')} commandes · ${b.unites.toLocaleString('fr-FR')} unités`)}
        ${L('Remboursements clients', b.remb, `${b.rembNb} retour(s)`)}
        ${L('Frais Amazon', b.frais)}
        ${L('Coût d\'achat', b.cout, b.sansCout ? `${b.sansCout} vente(s) sans prix d'achat, non comptées` : '')}
        ${tvaDansBenefice() ? L('TVA à reverser', b.tva, 'collectée moins récupérable sur les achats') : ''}
        ${L('Remboursements FBA', b.rfba, 'stock perdu ou abîmé payé par Amazon')}
        ${L('Bénéfice net', b.net, '', 'total')}
        ${L('Dépenses', b.depenses, b.fhv.detail.length || b.fhv.sansTaux.length ? b.fhv.detail.map(([k, v]) => `${escapeHtml(k)} ${fmtEur(v)}`).join(' · ') + ' (relevé Amazon, 35 derniers jours)' + (b.fhv.sansTaux.length ? ` · frais en ${b.fhv.sansTaux.map(escapeHtml).join(', ')} non comptés, taux inconnu` : '') : 'frais Amazon hors ventes, fournitures, abonnements')}
        ${L('Bénéfice après dépenses', b.netApres, '', 'total')}
        ${L('Versement Amazon estimé', b.versement, 'ventes − frais − remboursements + indemnisations')}
        <div class="decomp-kpis"><span>Marge <b>${pc(b.marge)}</b></span><span>ROI <b>${pc(b.roi)}</b></span><span>Remboursés <b>${pc(b.pctRemb)}</b></span>${b.pctRevendables !== null ? `<span>Retours revendables <b>${pc(b.pctRevendables)}</b></span>` : ''}</div>`;
}

// Réglage dans Réglages › Rentabilité
function displayReglagesRenta() {
    const z = document.getElementById('reglages-renta');
    if (!z) return;
    z.innerHTML = `<label style="display:flex;gap:10px;align-items:flex-start;"><input type="checkbox" ${tvaDansBenefice() ? 'checked' : ''} onchange="setReglageRenta('tva', this.checked ? '1' : '0'); displayReglagesRenta();"> <span><strong>Déduire la TVA à reverser du bénéfice</strong><br><span class="sous-prix">TVA collectée au taux du pays de livraison (modifiable dans Ventes › TVA) moins la TVA récupérable sur le prix d'achat. Comme SellerToolKit.</span></span></label>
        <label style="display:flex;gap:10px;align-items:flex-start;margin-top:10px;"><input type="checkbox" ${tvaFraisRecuperable() ? 'checked' : ''} onchange="setReglageRenta('tva-frais', this.checked ? '1' : '0'); displayReglagesRenta();"> <span><strong>Récupérer la TVA sur les frais Amazon</strong><br><span class="sous-prix">Amazon facture ses frais TVA comprise (20 %) ; une société à la TVA la récupère. Les frais comptent alors hors TVA dans le bénéfice (hors Royaume-Uni, Arabie saoudite et Émirats).</span></span></label>
        <label style="display:flex;gap:10px;align-items:center;margin-top:10px;">Marge minimale pour le prix plancher <input type="number" class="search-input" style="width:80px;" min="0" max="200" step="1" value="${reglageRenta('marge-mini', '10')}" onchange="setReglageRenta('marge-mini', this.value)"> % du prix d'achat <span class="sous-prix">(Offres &amp; Buy Box : jamais de prix conseillé en dessous)</span></label>
        <label style="display:flex;gap:10px;align-items:center;margin-top:10px;">TVA comprise dans vos prix d'achat <input type="number" class="search-input" style="width:80px;" min="0" max="30" step="0.1" value="${tauxTvaAchat()}" onchange="setReglageRenta('tva-achat', this.value)"> % <span class="sous-prix">(0 si vos prix d'achat sont saisis hors taxes)</span></label>`;
}

// Sur la fiche produit : rentabilité par unité et écoulement, toutes fiches du même ASIN (ou EAN) confondues
function fichesSoeurs(p) {
    const a = String(p.asin || '').toUpperCase();
    return products.filter(x => x.id === p.id || (a && String(x.asin || '').toUpperCase() === a) || (!a && p.ean && x.ean === p.ean));
}
function blocRentaFiche(p) {
    try {
        const soeurs = fichesSoeurs(p);
        const ids = soeurs.map(x => x.id);
        const stock = soeurs.filter(x => !x.vendu).reduce((s, x) => s + (x.qte_fba || 0) + (x.qte_fbm || 0) + (x.qte_entrepot || 0), 0);
        const e = ecoulementProduit(ids, stock);
        const decomp = blocDecomposition(ids);
        const per = p.date_peremption ? new Date(p.date_peremption + 'T12:00:00').toLocaleDateString('fr-FR') : '';
        return `<div style="margin-bottom:15px;"><div style="margin-bottom:10px;"><button type="button" class="scan-button export" onclick="saisirPeremption(${p.id})">Péremption${per ? ' : ' + per : ''}</button></div>${decomp}
            <div class="decomp"><div class="decomp-titre">Écoulement <span class="sous-prix">· part du stock vendue (ventes ÷ (ventes + stock actuel de ${stock}))</span></div>
            <div class="decomp-kpis" style="margin-top:0;"><span>30 jours <b>${fmtStr(e.str30)}</b> (${e.v30} u.)</span><span>90 jours <b>${fmtStr(e.str90)}</b> (${e.v90} u.)</span><span>180 jours <b>${fmtStr(e.str180)}</b> (${e.v180} u.)</span></div></div></div>`;
    } catch (err) { console.warn('Rentabilité fiche:', err); return ''; }
}
