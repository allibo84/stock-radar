// ═══════════════════════════════════════════════════════════════════
// STOCK RADAR — Stock en fiches (nouvelle interface, façon SellerToolKit)
// Chaque produit est une fiche lisible d'un coup d'œil : image, rentabilité à l'unité au prix actuel,
// où est le stock et combien de jours il couvre, état de l'annonce (Buy Box), ancienneté.
// Le tableau compact reste disponible (bouton Fiches / Tableau, choix mémorisé sur l'appareil).
// ═══════════════════════════════════════════════════════════════════

function stockEnFiches() { try { return (localStorage.getItem('sr-stock-vue') || 'fiches') === 'fiches'; } catch (e) { return true; } }
function setStockVue(v) { try { localStorage.setItem('sr-stock-vue', v); } catch (e) {} displayStock(); }

// Ventes des 30 derniers jours par ASIN (ou par fiche sans ASIN), pour la couverture en jours
let cacheVentes30 = { cle: '', parAsin: new Map(), parId: new Map() };
function ventes30() {
    const cle = ventes.length + '|' + dateLocaleISO(new Date());
    if (cacheVentes30.cle === cle) return cacheVentes30;
    const depuis = dateLocaleISO(new Date(Date.now() - 30 * 86400000));
    const asinDe = new Map(products.map(p => [p.id, String(p.asin || '').toUpperCase()]));
    const parAsin = new Map(), parId = new Map(), perte = new Set();
    ventes.forEach(v => {
        if (String(v.date_vente || '') < depuis) return;
        const q = v.quantite || 1, a = asinDe.get(v.produit_id);
        if (a) parAsin.set(a, (parAsin.get(a) || 0) + q);
        if (v.produit_id) parId.set(v.produit_id, (parId.get(v.produit_id) || 0) + q);
        if (v.prix_achat_unitaire > 0 && (typeof beneficeNet === 'function' ? beneficeNet(v) : v.benefice) < 0 && a) perte.add(a);
    });
    cacheVentes30 = { cle, parAsin, parId, perte };
    return cacheVentes30;
}
function offreDe(asin, mp) { const l = typeof offresToutes !== 'undefined' ? offresToutes : []; const a = String(asin || '').toUpperCase(); const m = mp || 'A13V1IB3VIYZZH'; return l.find(o => o.asin === a && (o.marketplace || 'A13V1IB3VIYZZH') === m); }

// Filtres « À corriger » (s'ajoutent aux pastilles du stock)
function filtreACorriger(vue) {
    switch (vue) {
        case 'sans_cout': return p => (p.quantite || 0) > 0 && !(p.prix_achat > 0);
        case 'a_perte': return p => (p.quantite || 0) > 0 && ventes30().perte.has(String(p.asin || '').toUpperCase());
        case 'bb_perdue': return p => (p.qte_fba || 0) > 0 && (() => { const o = offreDe(p.asin); return o && o.buybox_prix != null && !o.buybox_moi; })();
        case 'rupture': return p => (p.quantite || 0) === 0 && !p.invendable;
        case 'ralentit': return p => (p.quantite || 0) > 0 && typeof ralentit === 'function' && ralentit(p.asin);
        case 'dormant': return p => (p.quantite || 0) > 0 && p.date_ajout && Date.now() - new Date(p.date_ajout).getTime() > 90 * 86400000;
        default: return null;
    }
}

// Dernière vente Amazon par ASIN (ou par fiche sans ASIN), calculée une fois par chargement des ventes
let derniereVenteCache = { ref: null, parAsin: new Map(), parId: new Map() };
function derniereVenteAmazon(p) {
    if (derniereVenteCache.ref !== ventes) {
        const asinDe = new Map(products.map(x => [x.id, String(x.asin || '').toUpperCase()]));
        const parAsin = new Map(), parId = new Map();
        ventes.forEach(v => {
            if (!(v.prix_total > 0) || !String(v.canal || '').startsWith('Amazon')) return;
            const d = String(v.date_vente || '');
            const a = asinDe.get(v.produit_id);
            if (a && !(parAsin.get(a) && String(parAsin.get(a).date_vente) >= d)) parAsin.set(a, v);
            if (!(parId.get(v.produit_id) && String(parId.get(v.produit_id).date_vente) >= d)) parId.set(v.produit_id, v);
        });
        derniereVenteCache = { ref: ventes, parAsin, parId };
    }
    const a = String(p.asin || '').toUpperCase();
    return (a && derniereVenteCache.parAsin.get(a)) || derniereVenteCache.parId.get(p.id) || null;
}

// Rentabilité à l'unité en prévision : au prix de la Buy Box, frais Amazon réels du produit, TVA
function rentaUnitaire(p) {
    // Prix : la Buy Box relevée sur Amazon, sinon mon prix affiché, sinon la dernière vente, sinon la fiche
    const o = offreDe(p.asin);
    let prix = 0, origine = '', source = '';
    if (o && o.buybox_prix > 0) { prix = Number(o.buybox_prix); origine = 'au prix de la Buy Box' + (o.buybox_moi ? ' (la vôtre)' : ''); source = 'bb'; }
    else if (o && o.mon_prix > 0) { prix = Number(o.mon_prix); origine = 'au prix affiché sur Amazon (pas de Buy Box)'; source = 'moi'; }
    else {
        const der = derniereVenteAmazon(p);
        if (der) { prix = der.prix_total / (der.quantite || 1); origine = 'au prix de la dernière vente'; source = 'vente'; }
        else if (p.prix_revente > 0) { prix = p.prix_revente; origine = 'au prix de revente de la fiche'; source = 'fiche'; }
    }
    const cout = p.prix_achat || 0;
    if (!(prix > 0)) return { prix: 0 };
    const fba = (p.qte_fba || 0) > 0 || !!p.amazon_fba;
    const f = typeof estimerFraisVente === 'function' ? estimerFraisVente(p.id, p.asin, 'amazon.fr', prix, 1, 15, fba) : { frais: prix * 0.15, source: 'pourcentage' };
    const pseudo = { canal: fba ? 'Amazon FBA' : 'Amazon FBM', marketplace: 'amazon.fr', prix_total: prix, prix_achat_unitaire: cout, quantite: 1, frais: f.frais };
    const tva = typeof tvaVente === 'function' ? tvaVente(pseudo) : 0;
    const benef = prix - cout - f.frais - tva;
    return { prix, cout, frais: f.frais, source: f.source, tva, benef, roi: cout > 0 ? benef / cout : NaN, marge: benef / prix, origine, prixSource: source };
}

function ficheStockHtml(p) {
    const asin = String(p.asin || '').toUpperCase();
    const img = asin && typeof imageAsin === 'function' ? imageAsin(asin, 200) : '';
    const age = p.date_ajout ? Math.floor((Date.now() - new Date(p.date_ajout)) / 86400000) : null;
    const r = rentaUnitaire(p);
    const v30 = ventes30();
    const vendus = asin ? (v30.parAsin.get(asin) || 0) : (v30.parId.get(p.id) || 0);
    const couverture = vendus > 0 ? Math.round((p.quantite || 0) / (vendus / 30)) : null;
    const o = offreDe(asin);
    const e = (x) => escapeHtml(x);
    const pc = (x) => isFinite(x) ? Math.round(x * 100) + ' %' : '–';
    const etat = (p.invendable || p.etat_stock === 'rebut') ? ['Rebut', 'danger'] : p.etat_stock === 'occasion' ? ['Occasion', 'info'] : ['Neuf', 'ok'];
    let annonce;
    if (!asin) annonce = `<span class="fiche-statut neutre">Pas d'ASIN</span><div class="fiche-sous">ajoutez l'ASIN pour suivre l'annonce</div>`;
    else if (!o) annonce = `<span class="fiche-statut neutre">Pas encore relevée</span><div class="fiche-sous">relevé automatique quand le produit est en stock</div>`;
    else if (o.buybox_moi) annonce = `<span class="fiche-statut ok">Buy Box : vous</span><div class="fiche-sous">${o.nb_offres || '?'} vendeur(s) · ${o.mon_prix != null ? 'votre prix ' + fmtEur(o.mon_prix) : ''}</div>`;
    else if (o.buybox_prix != null) annonce = `<span class="fiche-statut danger">Buy Box perdue</span><div class="fiche-sous">gagnée à ${fmtEur(o.buybox_prix)}${o.mon_prix != null ? ' · vous ' + fmtEur(o.mon_prix) : ''}</div>`;
    else annonce = `<span class="fiche-statut neutre">Pas de Buy Box</span><div class="fiche-sous">${o.nb_offres || 0} offre(s)</div>`;
    return `<article class="fiche-stock" onclick="openProductModal(${p.id})">
        <div class="fiche-id">
            <label class="fiche-check" onclick="event.stopPropagation()"><input type="checkbox" class="stock-check" data-id="${p.id}" onchange="updateStockSelection()" aria-label="Sélectionner ${e(p.nom || '')}"></label>
            ${img ? `<img class="fiche-img" src="${e(img)}" alt="" loading="lazy" onclick="event.stopPropagation();agrandirImage('${e(asin)}')" onerror="this.outerHTML='<div class=&quot;fiche-img vide&quot;></div>'">` : '<div class="fiche-img vide" aria-hidden="true"></div>'}
            <div class="fiche-id-texte">
                <h3 class="fiche-nom">${e(p.nom || '')}</h3>
                <div class="fiche-codes" onclick="event.stopPropagation()">
                    ${asin ? `<span class="code-copiable">${boutonCopier(asin, 'ASIN')}<span class="code-lib">ASIN</span><span>${e(asin)}</span></span>` : ''}
                    ${p.ean ? `<span class="code-copiable">${boutonCopier(p.ean, 'EAN')}<span class="code-lib">EAN</span><span>${e(p.ean)}</span></span>` : ''}
                    <span class="fiche-etat ${etat[1]}">${etat[0]}</span>
                </div>
                <div class="fiche-sous">${p.categorie ? e(p.categorie) + ' · ' : ''}${age !== null ? `en stock depuis ${age} j` : ''}</div>
                ${typeof chipsRangement === 'function' ? chipsRangement(p.id) : ''}
            </div>
        </div>
        <div class="fiche-bloc fiche-renta">
            <div class="fiche-titre">Rentabilité prévue à l'unité</div>
            ${r.prix > 0 ? `<div class="fiche-gros"><div><span>Prix</span><strong>${fmtEur(r.prix)}</strong></div><div><span>Bénéfice</span><strong class="${r.benef >= 0 ? 'pos' : 'neg'}">${r.cout > 0 ? (r.benef >= 0 ? '+' : '') + fmtEur(r.benef) : '?'}</strong></div></div>
            <dl class="fiche-dl"><dt>Coût d'achat</dt><dd>${r.cout > 0 ? fmtEur(r.cout) : '<span class="neg">manquant</span>'}</dd><dt>Frais Amazon</dt><dd>${fmtEur(r.frais)}</dd>${typeof tvaDansBenefice === 'function' && tvaDansBenefice() ? `<dt>TVA à reverser</dt><dd>${fmtEur(r.tva)}</dd>` : ''}<dt>ROI · marge</dt><dd><strong>${pc(r.roi)} · ${pc(r.marge)}</strong></dd></dl>
            <div class="fiche-sous">${r.origine}</div>
            ${r.cout > 0 && (p.quantite || 0) > 0 ? `<div class="fiche-prevision">Prévision sur le stock (${p.quantite} u.) : <strong class="${r.benef >= 0 ? 'pos' : 'neg'}">${r.benef >= 0 ? '+' : ''}${fmtEur(r.benef * p.quantite)}</strong> pour ${fmtEur(r.prix * p.quantite)} de ventes</div>` : ''}`
            : '<div class="fiche-sous">Pas de prix de vente connu.</div>'}
        </div>
        <div class="fiche-bloc">
            <div class="fiche-titre">Où est le stock</div>
            <dl class="fiche-dl"><dt>Amazon FBA</dt><dd><strong>${p.qte_fba || 0}</strong></dd><dt>FBM</dt><dd>${p.qte_fbm || 0}</dd><dt>Entrepôt</dt><dd>${p.qte_entrepot || 0}</dd><dt>Total</dt><dd><strong>${p.quantite || 0}</strong></dd></dl>
            <div class="fiche-sous">${vendus ? `${vendus} vendu(s) en 30 j · couverture <strong>${couverture} j</strong>` : 'aucune vente en 30 jours'}</div>
            ${typeof infosAmazonFiche === 'function' ? infosAmazonFiche(p) : ''}
        </div>
        <div class="fiche-bloc">
            <div class="fiche-titre">Annonce</div>
            ${annonce}
        </div>
        <div class="fiche-actions" onclick="event.stopPropagation()">
            <button type="button" class="btn-recep" onclick="openVenteModal(${p.id})">Vendre</button>
            <button type="button" class="scan-button export" onclick="openProductModal(${p.id})">Fiche</button>
            ${asin ? `<button type="button" class="scan-button export" onclick="ouvrirEtiquettes(${p.id})">Étiquettes</button>` : ''}
            ${typeof liensProduit === 'function' ? `<div class="fiche-liens">${liensProduit(p.asin)}</div>` : ''}
        </div>
    </article>`;
}
function fichesStockHtml(liste) { return `<div class="fiches-stock">${liste.map(ficheStockHtml).join('')}</div>`; }

function boutonsVueStock() {
    const f = stockEnFiches();
    return `<div class="segments" role="group" aria-label="Affichage du stock"><button type="button" aria-pressed="${f}" onclick="setStockVue('fiches')">Fiches</button><button type="button" aria-pressed="${!f}" onclick="setStockVue('tableau')">Tableau</button></div>`;
}

// ───────── Frais Amazon des produits en stock jamais vendus avec leurs frais réels ─────────
// Sans historique, la prévision ne connaîtrait que la commission (15 %) et oublierait les frais FBA :
// on demande à Amazon son barème pour ces ASIN (gardé 7 jours dans ce navigateur), puis on réaffiche.
let fraisStockEnCours = false, fraisStockFaits = new Set();
const cleCacheFraisStock = () => 'sr-frais-stock-' + (typeof compteAmazon === 'function' ? compteAmazon() : '');
function restaurerFraisStock() {
    try {
        const c = JSON.parse(localStorage.getItem(cleCacheFraisStock()) || '{}');
        Object.entries(c).forEach(([cle, e]) => { if (e && Date.now() - (e.t || 0) < 7 * 86400000 && !estimFraisApi.has(cle)) estimFraisApi.set(cle, e); });
    } catch (e) { /* pas de cache */ }
}
async function completerFraisStock(liste) {
    if (fraisStockEnCours || typeof preparerEstimationsFrais !== 'function' || typeof estimFraisApi === 'undefined') return;
    restaurerFraisStock();
    // Barème Amazon relevé par le serveur : s'il vient d'arriver, la prévision est recalculée avec
    if (typeof chargerBaremeAmazon === 'function' && await chargerBaremeAmazon() > 0 && typeof displayStock === 'function') { try { displayStock(); } catch (e) { /* affichage différé */ } }
    if (typeof calculerHistoFrais === 'function') calculerHistoFrais();
    const lignes = [];
    liste.forEach(p => {
        const asin = String(p.asin || '').toUpperCase();
        if (!(p.quantite > 0) || !/^B0[A-Z0-9]{8}$/.test(asin) || fraisStockFaits.has(asin) || estimFraisApi.has(asin + '|amazon.fr')) return;
        const hp = estimFraisHistoPays ? estimFraisHistoPays.get(p.id + '|amazon.fr') : null;
        if (hp && hp.qteF > 0) return;
        const r = rentaUnitaire(p);
        if (!(r.prix > 0)) return;
        fraisStockFaits.add(asin);
        lignes.push({ asin, marketplace: 'amazon.fr', prixUnit: r.prix, produit: p });
    });
    if (!lignes.length) return;
    fraisStockEnCours = true;
    try {
        await preparerEstimationsFrais(lignes.slice(0, 300));
        const c = {};
        estimFraisApi.forEach((e, cle) => { if (cle.endsWith('|amazon.fr')) c[cle] = { ...e, t: e.t || Date.now() }; });
        try { localStorage.setItem(cleCacheFraisStock(), JSON.stringify(c)); } catch (e) { /* plein */ }
    } finally { fraisStockEnCours = false; }
    if (document.getElementById('stock')?.classList.contains('active')) displayStock();
}
