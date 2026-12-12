// ═══════════════════════════════════════════════════════════════════
// STOCK RADAR — Données Amazon complémentaires (fonction serveur spapi-plus)
//  · Grand livre FBA → pertes et dommages à réclamer, sans déposer de fichier
//  · Retours clients → raison du retour et état de l'article ; article revendable = retour réglé
//  · Frais de stockage réels par produit (mensuel) · virements Amazon · frais de services
//  · Promotions déduites du prix de vente · classement des ventes (BSR) · Buy Box DE/IT/ES
//  · Scan avant achat : Buy Box, classement, frais exacts, bénéfice, droit de vendre
// ═══════════════════════════════════════════════════════════════════

let rapportsPlus = {}, bsrHisto = new Map();       // type → ligne ; asin → [{jour, rang, categorie}] (récent d'abord)

async function loadAmazonPlus() {
    const uid = getUserFilter();
    let q = sb.from('rapports_plus').select('type,etat,erreur,maj,texte,donnees');
    if (uid) q = q.eq('user_id', uid);
    const { data, error } = await q;
    if (error) { console.warn('rapports_plus :', error.message); return; }
    rapportsPlus = Object.fromEntries((data || []).map(r => [r.type, r]));
    // Classement des ventes : 30 derniers jours
    const depuis = dateLocaleISO(new Date(Date.now() - 30 * 86400000));
    bsrHisto = new Map();
    for (let de = 0; de < 40000; de += 1000) {
        let b = sb.from('bsr_historique').select('asin,jour,rang,categorie').gte('jour', depuis).order('jour', { ascending: false }).range(de, de + 999);
        if (uid) b = b.eq('user_id', uid);
        const r = await b;
        if (r.error) break;
        (r.data || []).forEach(x => { if (!bsrHisto.has(x.asin)) bsrHisto.set(x.asin, []); bsrHisto.get(x.asin).push(x); });
        if (!r.data || r.data.length < 1000) break;
    }
    appliquerGrandLivreAuto();
    await appliquerRetoursClients().catch(e => console.warn('Retours clients :', e));
    await appliquerPromotions().catch(e => console.warn('Promotions :', e));
    if (typeof rafraichirPageActive === 'function') rafraichirPageActive();
    if (typeof updateDashboard === 'function') updateDashboard();
    const actif = document.querySelector('.tab-content.active')?.id;
    if (actif) afficherAmazonPlus(actif);
}
const rapportPret = (t) => rapportsPlus[t] && rapportsPlus[t].etat === 'pret' ? rapportsPlus[t] : null;
const dateRapport = (t) => rapportsPlus[t]?.maj ? new Date(rapportsPlus[t].maj).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';

// ───────── 1. Pertes et dommages : le grand livre arrive tout seul ─────────
function appliquerGrandLivreAuto() {
    const r = rapportPret('grand_livre');
    if (!r || !r.texte || typeof analyserGrandLivre !== 'function') return;
    const a = analyserGrandLivre(r.texte);
    if (a && !a.erreur) { grandLivre = a; grandLivre.auto = dateRapport('grand_livre'); }
}

// ───────── 2. Retours clients détaillés ─────────
const RAISONS_RETOUR = {
    DEFECTIVE: 'Défectueux', QUALITY_UNACCEPTABLE: 'Qualité insuffisante', NOT_AS_DESCRIBED: 'Ne correspond pas à la description', NOT_COMPATIBLE: 'Pas compatible',
    UNWANTED_ITEM: "N'en veut plus", NO_REASON_GIVEN: 'Sans raison', ORDERED_WRONG_ITEM: 'Erreur de commande', FOUND_BETTER_PRICE: 'Trouvé moins cher',
    DAMAGED_BY_CARRIER: 'Abîmé pendant le transport', DAMAGED_BY_FC: 'Abîmé par Amazon', MISSING_PARTS: 'Pièces manquantes', MISSED_ESTIMATED_DELIVERY: 'Livré en retard',
    UNAUTHORIZED_PURCHASE: 'Achat non autorisé', EXTRA_ITEM: 'Article en trop', SWITCHEROO: 'Article échangé', APPAREL_TOO_SMALL: 'Trop petit', APPAREL_TOO_LARGE: 'Trop grand',
    APPAREL_STYLE: 'Style', EXCESSIVE_INSTALLATION: 'Installation trop complexe', UNDELIVERABLE_REFUSED: 'Refusé à la livraison', UNDELIVERABLE_UNKNOWN: 'Non livrable', NEVER_ARRIVED: 'Jamais arrivé',
};
const ETATS_ARTICLE = { SELLABLE: 'Revendable', DEFECTIVE: 'Défectueux', CUSTOMER_DAMAGED: 'Abîmé par le client', CARRIER_DAMAGED: 'Abîmé par le transporteur', DAMAGED: 'Abîmé', EXPIRED: 'Périmé', DISTRIBUTOR_DAMAGED: 'Abîmé (distributeur)' };
const libRaisonApi = (c) => RAISONS_RETOUR[String(c || '').toUpperCase()] || String(c || '').replace(/_/g, ' ').toLowerCase() || '—';
const libEtat = (c) => ETATS_ARTICLE[String(c || '').toUpperCase()] || String(c || '').replace(/_/g, ' ').toLowerCase() || '—';
function lignesRetoursClients() {
    const r = rapportPret('retours');
    if (!r || !r.texte) return [];
    const L = r.texte.replace(/^﻿/, '').split(/\r?\n/).filter(l => l.trim());
    if (L.length < 2) return [];
    const h = L[0].split('\t').map(x => x.trim().toLowerCase());
    return L.slice(1).map(l => { const x = l.split('\t'); const o = {}; h.forEach((k, i) => o[k] = (x[i] || '').trim()); return o; });
}
async function appliquerRetoursClients() {
    const r = rapportPret('retours');
    if (!r || typeof retours === 'undefined' || !retours.length) return;
    const cle = 'sr-retours-api-' + r.maj;
    try { if (localStorage.getItem('sr-retours-api') === cle) return; } catch (e) {}
    const lignes = lignesRetoursClients();
    const maj = [];
    for (const o of lignes) {
        const oid = o['order-id']; if (!oid) continue;
        const cand = retours.filter(x => String(x.amazon_order_id || '').split('|')[0] === oid);
        if (!cand.length) continue;
        const sku = o['sku'], asin = String(o['asin'] || '').toUpperCase();
        const x = cand.find(c => c.sku && c.sku === sku) || cand.find(c => c.asin && String(c.asin).toUpperCase() === asin) || (cand.length === 1 ? cand[0] : null);
        if (!x) continue;
        const raison = o['reason'] || '', etat = o['detailed-disposition'] || '';
        const m = {};
        if (raison && x.raison_retour !== raison) m.raison_retour = raison;
        if (etat && x.etat_article !== etat) m.etat_article = etat;
        // Article revenu revendable chez Amazon : le retour est réglé (plus rien à réclamer)
        if (!x.devenir && /^SELLABLE$/i.test(etat)) { m.devenir = 'stock_amazon'; m.devenir_source = 'amazon_api'; m.date_devenir = String(o['return-date'] || '').slice(0, 10) || dateLocaleISO(new Date()); }
        if (Object.keys(m).length) maj.push([x, m]);
    }
    for (let i = 0; i < maj.length; i += 10) {
        await Promise.all(maj.slice(i, i + 10).map(async ([x, m]) => { const { error } = await sb.from('retours').update(m).eq('id', x.id); if (!error) Object.assign(x, m); }));
    }
    try { localStorage.setItem('sr-retours-api', cle); } catch (e) {}
    if (maj.length) console.info(`Retours clients : ${maj.length} retour(s) complété(s) par Amazon`);
}
// Bloc « Pourquoi les clients retournent » (page Retours)
function blocRaisonsRetours() {
    const L = lignesRetoursClients();
    if (!L.length) return rapportsPlus.retours ? `<div class="emp-panneau"><p class="kpi-sous">Retours détaillés : ${rapportsPlus.retours.etat === 'erreur' ? 'indisponibles (' + escapeHtml(rapportsPlus.retours.erreur) + ')' : 'en cours de récupération chez Amazon.'}</p></div>` : '';
    const parRaison = new Map(), parProduit = new Map(), parEtat = new Map();
    L.forEach(o => {
        const q = parseInt(o['quantity']) || 1, r = libRaisonApi(o['reason']), e = libEtat(o['detailed-disposition']);
        parRaison.set(r, (parRaison.get(r) || 0) + q); parEtat.set(e, (parEtat.get(e) || 0) + q);
        const a = String(o['asin'] || '').toUpperCase();
        const x = parProduit.get(a) || { asin: a, nom: o['product-name'] || a, n: 0, raisons: new Map() };
        x.n += q; x.raisons.set(r, (x.raisons.get(r) || 0) + q); parProduit.set(a, x);
    });
    const total = [...parRaison.values()].reduce((s, n) => s + n, 0);
    const barres = (m) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, n]) => `<div class="liste-ligne"><span class="lib">${escapeHtml(k)}<div class="canal-barre" style="width:${Math.max(2, n / total * 100)}%;"></div></span><span class="chiffre"><strong>${n}</strong> <span class="kpi-sous">${Math.round(n / total * 100)} %</span></span></div>`).join('');
    // Taux de retour par produit : retours ÷ unités vendues sur la même période (120 jours)
    const depuis = dateLocaleISO(new Date(Date.now() - 120 * 86400000)), vendu = new Map();
    const asinDe = new Map(products.map(p => [p.id, String(p.asin || '').toUpperCase()]));
    ventes.forEach(v => { if (String(v.date_vente || '') >= depuis) { const a = asinDe.get(v.produit_id); if (a) vendu.set(a, (vendu.get(a) || 0) + (v.quantite || 1)); } });
    const prods = [...parProduit.values()].map(x => ({ ...x, vendus: vendu.get(x.asin) || 0, taux: (vendu.get(x.asin) || 0) ? x.n / vendu.get(x.asin) : NaN })).filter(x => x.n >= 2).sort((a, b) => (b.taux || 0) - (a.taux || 0)).slice(0, 12);
    return `<div class="emp-panneau"><h3>Pourquoi les clients retournent <span class="kpi-sous">· ${total} unité(s) retournée(s) sur 120 jours · relevé Amazon du ${dateRapport('retours')}</span></h3>
        <div class="accueil-grille" style="margin-top:10px;"><div><div class="fiche-titre">Raisons</div>${barres(parRaison)}</div><div><div class="fiche-titre">État à l'arrivée chez Amazon</div>${barres(parEtat)}</div></div>
        ${prods.length ? `<div class="fiche-titre" style="margin-top:12px;">Produits les plus retournés</div><div class="products-table"><table class="achats-table"><thead><tr><th>Produit</th><th class="num">Retours</th><th class="num">Vendus</th><th class="num">Taux</th><th>Raison principale</th></tr></thead><tbody>
        ${prods.map(x => { const r = [...x.raisons.entries()].sort((a, b) => b[1] - a[1])[0]; return `<tr style="cursor:default;"><td class="c-prod"><div class="achat-nom">${escapeHtml(x.nom)}</div><div class="sous-prix">${escapeHtml(x.asin)}</div></td><td class="num">${x.n}</td><td class="num">${x.vendus}</td><td class="num" style="font-weight:700;color:${x.taux > 0.1 ? 'var(--danger)' : 'inherit'}">${isFinite(x.taux) ? Math.round(x.taux * 100) + ' %' : '–'}</td><td>${escapeHtml(r[0])}</td></tr>`; }).join('')}</tbody></table></div>` : ''}
    </div>`;
}

// ───────── 3. Frais de stockage réels (par ASIN, dernier mois facturé) ─────────
let cacheStockage = null;
function stockageApiParAsin() {
    if (cacheStockage && cacheStockage.maj === rapportsPlus.stockage?.maj) return cacheStockage.map;
    const map = new Map(), r = rapportPret('stockage');
    if (r && r.texte) {
        const L = r.texte.replace(/^﻿/, '').split(/\r?\n/).filter(l => l.trim());
        const h = (L[0] || '').split('\t').map(x => x.trim().toLowerCase());
        const i = (n) => h.indexOf(n);
        const iA = i('asin'), iM = i('month_of_charge'), iF = h.findIndex(x => /estimated_monthly_storage_fee/.test(x)), iD = i('currency'), iQ = i('average_quantity_on_hand');
        L.slice(1).forEach(l => {
            const c = l.split('\t'), a = String(c[iA] || '').toUpperCase(); if (!a) return;
            const mois = String(c[iM] || '').slice(0, 7), dev = c[iD] || 'EUR';
            let f = parseFloat(String(c[iF] || '0').replace(',', '.')) || 0;
            if (dev !== 'EUR' && typeof versEur === 'function') f = versEur(f, dev, mois + '-15') || 0;
            const x = map.get(a) || { mois: '', frais: 0, qte: 0 };
            if (mois > x.mois) { x.mois = mois; x.frais = 0; x.qte = 0; }
            if (mois === x.mois) { x.frais += f; x.qte += parseFloat(c[iQ]) || 0; }
            map.set(a, x);
        });
    }
    cacheStockage = { maj: rapportsPlus.stockage?.maj, map };
    return map;
}

// ───────── 4. Promotions : déduites du prix de vente (le rapport des commandes donne le prix plein) ─────────
async function appliquerPromotions() {
    const r = rapportPret('frais_services');
    const promos = r?.donnees?.promos || [];
    if (!promos.length) return;
    const parCmd = new Map();
    ventes.forEach(v => { const k = String(v.amazon_order_id || '').split('|')[0]; if (k) { if (!parCmd.has(k)) parCmd.set(k, []); parCmd.get(k).push(v); } });
    const skuVersAsin = new Map((typeof etiquettesFba !== 'undefined' && etiquettesFba ? etiquettesFba : []).map(e => [e.sku, e.asin]));
    const asinDe = new Map(products.map(p => [p.id, String(p.asin || '').toUpperCase()]));
    const maj = [];
    for (const pr of promos) {
        const vs = (parCmd.get(pr.oid) || []).filter(v => !String(v.notes || '').includes('promo déduite'));
        if (!vs.length) continue;
        const a = skuVersAsin.get(pr.sku);
        const v = vs.length === 1 ? vs[0] : (a ? vs.find(x => asinDe.get(x.produit_id) === a) : null);
        if (!v) continue;
        const dev = pr.devise || 'EUR';
        const m = dev === 'EUR' ? pr.montant : (typeof versEur === 'function' ? versEur(pr.montant, dev, v.date_vente) : null);
        if (m == null || m >= 0) continue;
        const prix = parseFloat(((v.prix_total || 0) + m).toFixed(2));
        if (prix < 0) continue;
        const benefice = (v.prix_achat_unitaire || 0) > 0 ? parseFloat((prix - v.prix_achat_unitaire * (v.quantite || 1) - (v.frais || 0)).toFixed(2)) : v.benefice;
        maj.push([v, { prix_total: prix, benefice, notes: (v.notes ? v.notes + ' · ' : '') + `promo déduite ${fmtEur(-m)}` }]);
    }
    for (let i = 0; i < maj.length; i += 10) await Promise.all(maj.slice(i, i + 10).map(async ([v, m]) => { const { error } = await sb.from('ventes').update(m).eq('id', v.id); if (!error) Object.assign(v, m); }));
    if (maj.length) console.info(`Promotions : ${maj.length} vente(s) corrigée(s)`);
}

// ───────── 5. Argent chez Amazon : virements et frais de services ─────────
const LIB_FRAIS_SERVICE = { FBAStorageFee: 'Stockage mensuel', FBALongTermStorageFee: 'Stockage longue durée', FBAInboundTransportationFee: 'Transport vers Amazon', FBAInboundTransportationProgramFee: 'Programme de transport entrant', Subscription: 'Abonnement vendeur', FBADisposalFee: 'Destruction de stock', FBARemovalFee: 'Retrait de stock', ReCommerceGradingAndListingFee: 'Reconditionnement (Amazon Resell)', 'FBAPerUnitFulfillmentFee-Correction': 'Correction frais FBA', 'FBAPerUnitFulfillmentFee-Reversal': 'Frais FBA annulés (remboursés)' };
function blocArgentAmazon() {
    const t = rapportPret('tresorerie'), f = rapportPret('frais_services');
    if (!t && !f) return '';
    const g = (t?.donnees || []).filter(x => x.devise);
    const eur = (m, d, dt) => d === 'EUR' ? m : (typeof versEur === 'function' ? versEur(m, d, String(dt || '').slice(0, 10)) || 0 : 0);
    const ouverts = g.filter(x => x.statut === 'Open');
    const enCours = ouverts.reduce((s, x) => s + eur(x.montant, x.devise, x.debut), 0);
    const verses = g.filter(x => x.statut === 'Closed' && x.date_virement).sort((a, b) => String(b.date_virement).localeCompare(String(a.date_virement)));
    const echecs = virementsEchoues().sort((a, b) => String(b.date_virement).localeCompare(String(a.date_virement)));
    const prochain = ouverts.map(x => x.debut).sort()[0];
    const dateF = (d) => d ? new Date(d).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' }) : '?';
    const serv = new Map();
    (f?.donnees?.services || []).forEach(s => { const k = LIB_FRAIS_SERVICE[s.type] || s.type; serv.set(k, (serv.get(k) || 0) + eur(s.montant, s.devise, s.date)); });
    const coupons = (f?.donnees?.coupons || []).reduce((s, c) => s + eur(c.montant, c.devise, c.date), 0), deals = (f?.donnees?.offres || []).reduce((s, c) => s + eur(c.montant, c.devise, c.date), 0);
    const promos = (f?.donnees?.promos || []).reduce((s, c) => s + eur(c.montant, c.devise, c.date), 0);
    return `<div class="emp-panneau"><h3>Chez Amazon <span class="kpi-sous">· relevé du ${dateRapport('tresorerie')}</span></h3>
        <div class="kpis-mini" style="margin-top:8px;">
            <div class="kpi-mini"><span>En cours (pas encore versé)</span><strong>${fmtEur(enCours)}</strong><span class="kpi-sous">${ouverts.length} période(s) ouverte(s) depuis le ${dateF(prochain)}</span></div>
            <div class="kpi-mini"><span>Dernier virement</span><strong>${verses[0] ? fmtEur(eur(verses[0].montant, verses[0].devise, verses[0].date_virement)) : '–'}</strong><span class="kpi-sous">${verses[0] ? dateF(verses[0].date_virement) + ' · ' + (/succe/i.test(verses[0].virement_statut) ? 'reçu' : escapeHtml(verses[0].virement_statut || '?')) : ''}</span></div>
            ${echecs.length ? `<div class="kpi-mini" style="border-color:var(--danger);"><span style="color:var(--danger);font-weight:700;">Virement échoué</span><strong style="color:var(--danger);">${fmtEur(echecs.reduce((s, x) => s + eur(x.montant, x.devise, x.date_virement), 0))}</strong><span class="kpi-sous">${echecs.map(x => `${x.montant.toLocaleString('fr-FR', { minimumFractionDigits: 2 })} ${escapeHtml(x.devise)} (${dateF(x.date_virement)})`).join(' · ')}<br>Amazon les reporte sur le prochain virement : vérifiez le compte bancaire de chaque place de marché dans Seller Central</span></div>` : ''}
        </div>
        ${verses.length ? `<details style="margin-top:8px;"><summary class="kpi-sous" style="cursor:pointer;">Derniers virements (${verses.length})</summary><div class="products-table"><table class="achats-table"><thead><tr><th>Date</th><th>Période</th><th class="num">Montant</th><th>Statut</th></tr></thead><tbody>
            ${verses.slice(0, 20).map(x => `<tr style="cursor:default;"><td>${dateF(x.date_virement)}</td><td>${dateF(x.debut)} → ${dateF(x.fin)}</td><td class="num">${x.montant.toLocaleString('fr-FR', { minimumFractionDigits: 2 })} ${escapeHtml(x.devise)}</td><td>${/succe/i.test(x.virement_statut) ? 'reçu' + (x.solde_debut > 0 ? ` <span class="kpi-sous">(dont ${x.solde_debut.toLocaleString('fr-FR', { minimumFractionDigits: 2 })} reportés)</span>` : '') : /fail/i.test(x.virement_statut) ? ({ regle: 'échoué, puis reversé', reporte: '<strong style="color:var(--danger)">échoué</strong> · reporté au prochain virement', echoue: '<strong style="color:var(--danger)">échoué deux fois</strong>' }[suiteEchec(x, g)] || '<strong style="color:var(--danger)">échoué</strong>') : escapeHtml(x.virement_statut || 'en cours')}</td></tr>`).join('')}</tbody></table></div></details>` : ''}
        ${f ? `<div class="fiche-titre" style="margin-top:14px;">Frais hors ventes et promotions · 35 derniers jours</div>
            ${[...serv.entries()].sort((a, b) => a[1] - b[1]).map(([k, v]) => `<div class="liste-ligne"><span class="lib">${escapeHtml(k)}</span><span class="chiffre"><strong style="color:${v < 0 ? 'var(--danger)' : 'var(--success)'}">${fmtEur(v)}</strong></span></div>`).join('')}
            <div class="liste-ligne"><span class="lib">Promotions accordées aux clients <span class="kpi-sous">(déduites du prix de chaque vente)</span></span><span class="chiffre"><strong>${fmtEur(promos)}</strong></span></div>
            ${coupons ? `<div class="liste-ligne"><span class="lib">Coupons</span><span class="chiffre"><strong>${fmtEur(coupons)}</strong></span></div>` : ''}
            ${deals ? `<div class="liste-ligne"><span class="lib">Offres éclair</span><span class="chiffre"><strong>${fmtEur(deals)}</strong></span></div>` : ''}` : ''}
    </div>`;
}

// ───────── 6. TVA selon Amazon (rapport TVA) ─────────
function blocTvaAmazon() {
    const r = rapportsPlus.tva;
    if (!r) return '';
    if (r.etat !== 'pret') return `<div class="emp-panneau"><h3>TVA selon Amazon</h3><p class="kpi-sous">${/403|forbidden|droits/i.test(r.erreur || '') ? "Amazon refuse l'accès au rapport TVA : il faut ajouter le rôle « Fiscalité » (Tax Invoicing / Tax Remittance) à l'application Stock Radar dans la console développeur Amazon, puis réautoriser l'application." : escapeHtml(r.erreur || 'rapport en cours de préparation')}</p></div>`;
    const d = (r.donnees || []).slice().sort((a, b) => String(b.mois).localeCompare(String(a.mois)) || String(a.pays).localeCompare(String(b.pays)));
    return `<div class="emp-panneau"><h3>TVA selon Amazon <span class="kpi-sous">· par mois et pays de livraison · relevé du ${dateRapport('tva')}</span></h3><div class="products-table"><table class="achats-table"><thead><tr><th>Mois</th><th>Pays</th><th class="num">Taux</th><th class="num">Ventes HT</th><th class="num">TVA</th><th>Devise</th></tr></thead><tbody>
        ${d.map(x => `<tr style="cursor:default;"><td>${escapeHtml(x.mois)}</td><td>${escapeHtml(x.pays)}${x.sens === 'remboursement' ? ' <span class="kpi-sous">(remb.)</span>' : ''}</td><td class="num">${x.taux} %</td><td class="num">${x.ht.toLocaleString('fr-FR', { minimumFractionDigits: 2 })}</td><td class="num">${x.tva.toLocaleString('fr-FR', { minimumFractionDigits: 2 })}</td><td>${escapeHtml(x.devise)}</td></tr>`).join('')}</tbody></table></div></div>`;
}

// ───────── 7. Classement des ventes (BSR) ─────────
function bsrResume(asin) {
    const l = bsrHisto.get(String(asin || '').toUpperCase());
    if (!l || !l.length || l[0].rang == null) return null;
    const actuel = l[0], ref = l.find(x => x.jour <= dateLocaleISO(new Date(Date.now() - 13 * 86400000))) || l[l.length - 1];
    const evo = ref && ref !== actuel && ref.rang ? (actuel.rang - ref.rang) / ref.rang : 0;      // > 0 : le classement se dégrade (ventes en baisse)
    return { rang: actuel.rang, categorie: actuel.categorie, evo, jours: l.length };
}
function ralentit(asin) { const b = bsrResume(asin); return !!b && b.jours >= 5 && b.evo > 0.5; }

// ───────── 8. Scan avant achat ─────────
let scanResultat = null;
async function lancerScanAchat() {
    const inp = document.getElementById('scan-achat-code');
    const code = String(inp?.value || '').trim();
    const z = document.getElementById('scan-achat-resultat');
    if (!code || !z) return;
    z.innerHTML = '<p class="kpi-sous">Recherche chez Amazon…</p>';
    const { data, error } = await sb.functions.invoke('spapi-plus?action=scan&compte=' + compteAmazon(), { body: { code } });
    let msg = data?.erreur || '';
    if (error && !msg) { try { msg = (await error.context?.json())?.erreur || error.message; } catch (e) { msg = error.message; } }
    if (/NOT_FOUND|not found/i.test(msg)) { scanResultat = { code, trouves: 0, produits: [] }; afficherScanAchat(); return; }
    if (error || data?.erreur) { z.innerHTML = `<p class="kpi-sous" style="color:var(--danger)">${escapeHtml(msg || 'Erreur')}</p>`; return; }
    scanResultat = data; scanPrixVente = {}; scanQte = {}; scanDernierVerdict = '';
    afficherScanAchat();
    noterScan(data);
    inp.select();
}
// ───── Fiche de scan façon SellerAmp : infos rapides, calcul (prix max, seuil, bénéfice, ROI), historique, pays ─────
const PAYS_SCAN_NOMS = { FR: 'France', DE: 'Allemagne', ES: 'Espagne', IT: 'Italie' };
const TAXE_NUM_SCAN = { FR: 1.03, IT: 1.03, ES: 1.03, DE: 1 };       // taxe sur les services numériques ajoutée aux frais
let scanPrixVente = {};                                                // prix de vente saisi à la main, par ASIN
const roiCibleScan = () => parseFloat(typeof reglageRenta === 'function' ? reglageRenta('scan-roi', '30') : '30') || 30;
let scanRemise = 0, scanLot = {};                                    // remise en % (gardée d'un scan à l'autre), lot de N par ASIN
const lotScan = (p) => (p && scanLot[p.asin]) || 1;
// Coût TTC d'une unité vendue sur Amazon : prix saisi, remise déduite, multiplié par la taille du lot
function coutScanTtc(p) {
    const v = parseFloat(String(document.getElementById('scan-achat-cout')?.value || '').replace(',', '.')) || 0;
    const ht = document.getElementById('scan-achat-cout-type')?.value === 'ht';
    const ta = (typeof tauxTvaAchat === 'function' ? tauxTvaAchat() : 20) / 100;
    return (ht ? v * (1 + ta) : v) * (1 - Math.min(95, Math.max(0, scanRemise)) / 100) * lotScan(p);
}
const portFbmScan = () => { const v = parseFloat(typeof reglageRenta === 'function' ? reglageRenta('scan-port-fbm', '5') : '5'); return isFinite(v) && v >= 0 ? v : 5; };
// Bénéfice au prix p dans un pays : frais du barème Amazon (part fixe FBA + commission proportionnelle au prix)
function calculScan(p, pays, prix, cout, fbm = false) {
    const d = (p.pays || {})[pays] || (pays === 'FR' ? { frais: p.frais, frais_fba: p.frais_fba, frais_prix: p.frais_prix } : null);
    if (!d || d.frais == null || !(d.frais_prix > 0) || !(prix > 0)) return null;
    // FBM : pas de frais d'expédition Amazon, mais votre port (TTC, ramené HT si la TVA est suivie)
    const taux = Math.max(0, (d.frais - (d.frais_fba || 0)) / d.frais_prix), fba = fbm ? 0 : (d.frais_fba || 0);
    const tvaOk = typeof tvaDansBenefice === 'function' && tvaDansBenefice();
    const ta = (typeof tauxTvaAchat === 'function' ? tauxTvaAchat() : 20) / 100;
    const tv = (typeof tauxTva === 'function' ? tauxTva(pays) : 20) / 100;
    const recup = typeof tvaFraisRecuperable === 'function' && tvaFraisRecuperable();
    const m = 1.2 * (TAXE_NUM_SCAN[pays] || 1);
    const port = fbm ? portFbmScan() / (tvaOk ? 1.2 : 1) : 0;
    const ben = (px, c) => {
        const frais = (fba + taux * px) * m + port;
        const tva = tvaOk ? px * tv / (1 + tv) - c * ta / (1 + ta) - (recup ? (fba + taux * px) * 0.2 : 0) : 0;
        return { frais, tva, benef: px - c - frais - tva };
    };
    const r = ben(prix, cout);
    // Prix d'achat maximum pour le ROI visé, et prix de vente au seuil de rentabilité (le bénéfice est linéaire)
    const k = tvaOk ? ta / (1 + ta) : 0, base = ben(prix, 0).benef;
    const roi = roiCibleScan() / 100;
    const coutMax = base > 0 ? base / (1 - k + roi) : 0;
    let seuil = null;
    if (cout > 0) { const b1 = ben(prix, cout).benef, b2 = ben(prix * 2, cout).benef, pente = (b2 - b1) / prix; if (pente > 0) seuil = prix - b1 / pente; }
    return { prix, ...r, roi: cout > 0 ? r.benef / cout : NaN, marge: r.benef / prix, coutMax, seuil };
}
function prixVenteScan(p) { return scanPrixVente[p.asin] || p.buybox || p.prix_min_fba || 0; }
let scanQte = {};
const receptionsScan = new Map();                                   // produit_id → dates de réception (triées)                                                   // quantité envisagée, par ASIN
const qteScan = (p) => scanQte[p.asin] || 1;

// ───── Ce que Stock Radar sait déjà de ce produit (stock, achats, ventes, retours) ─────
function detailChezVousScan(cv) {
    const eur = (n) => n == null || !isFinite(n) ? '—' : fmtEur(n);
    return [cv.joursStock != null ? `stock = <b>${cv.joursStock} j</b> à votre rythme` : '',
        cv.fraisMoy != null ? `frais réels moy. <b>${eur(cv.fraisMoy)}</b>/u` : '',
        cv.delaiMoy != null ? `vendu <b>${Math.round(cv.delaiMoy)} j</b> après réception <span title="Médiane, premier reçu = premier vendu">(${cv.delaiNb} u.)</span>` : '',
        cv.uRet ? `<b>${cv.uRet}</b> retour(s)${cv.rembRetours ? `, ${eur(cv.rembRetours)} remboursés` : ''}` : ''].filter(Boolean).join(' · ');
}
// Dates de réception des fiches du produit (lues à la demande : seuls les derniers mouvements sont chargés)
async function chargerReceptionsScan() {
    const d = scanResultat; if (!d || !d.produits) return;
    const ids = [...new Set(d.produits.flatMap(p => chezVousScan(p, d.code).fiches.map(x => x.id)))].filter(id => !receptionsScan.has(id));
    if (!ids.length) return;
    const { data, error } = await sb.from('mouvements').select('produit_id,created_at,quantite').eq('type', 'reception').in('produit_id', ids).order('created_at', { ascending: true }).limit(2000);
    if (error) return;
    ids.forEach(id => receptionsScan.set(id, []));
    (data || []).forEach(m => { if ((m.quantite || 0) > 0) receptionsScan.get(m.produit_id)?.push({ d: dateLocaleISO(new Date(m.created_at)), q: m.quantite }); });
    d.produits.forEach((p, i) => { const z = document.querySelector(`[data-detail="${i}"]`); if (z) z.innerHTML = detailChezVousScan(chezVousScan(p, d.code)); });
}
function chezVousScan(p, code) {
    const a = String(p.asin || '').toUpperCase(), ean = /^\d{8,14}$/.test(code) ? code : '';
    const fiches = products.filter(x => String(x.asin || '').toUpperCase() === a || (ean && x.ean === ean));
    const ids = new Set(fiches.map(x => x.id));
    const stock = { fba: 0, fbm: 0, ent: 0 };
    fiches.forEach(x => { stock.fba += x.qte_fba || 0; stock.fbm += x.qte_fbm || 0; stock.ent += x.qte_entrepot || 0; });
    const mesAchats = achats.filter(x => String(x.asin || '').toUpperCase() === a || (ean && x.ean === ean) || (x.produit_genere_id && ids.has(x.produit_genere_id)))
        .sort((x, y) => String(y.date_achat || '').localeCompare(String(x.date_achat || '')));
    const enRoute = mesAchats.reduce((t, x) => t + Math.max(0, (x.quantite || 0) - (x.recu ? (x.quantite_recue ?? x.quantite ?? 0) : (x.quantite_recue || 0))), 0);
    const d90 = dateLocaleISO(new Date(Date.now() - 90 * 864e5));
    const v = ventes.filter(x => ids.has(x.produit_id));
    const v90 = v.filter(x => String(x.date_vente || '') >= d90);
    const q = (l) => l.reduce((t, x) => t + (x.quantite || 1), 0);
    const u90 = q(v90), uTout = q(v);
    const prixMoy = uTout ? v.reduce((t, x) => t + (Number(x.prix_total) || 0), 0) / uTout : null;
    const benefMoy = uTout ? v.reduce((t, x) => t + ((Number(x.benefice) || 0) - (typeof tvaDansBenefice === 'function' && tvaDansBenefice() && typeof tvaVente === 'function' ? tvaVente(x) : 0)), 0) / uTout : null;
    const ret = retours.filter(x => (x.produit_id && ids.has(x.produit_id)) || String(x.asin || '').toUpperCase() === a);
    const uRet = q(ret);
    // Frais réels moyens, délai entre la mise en stock et la vente, coût des retours, stock en jours à votre rythme
    const fraisMoy = uTout ? v.reduce((t, x) => t + (Number(x.frais) || 0), 0) / uTout : null;
    // Délai avant vente, premier reçu = premier vendu : chaque unité vendue est rattachée au lot reçu chez vous
    // dont elle vient (réceptions dans l'ordre, ventes dans l'ordre). Les ventes d'un stock plus ancien que
    // les réceptions enregistrées sont laissées de côté. On garde la médiane (un lot oublié ne fausse pas tout).
    const delais = [];
    for (const f of fiches) {
        const lots = (receptionsScan.get(f.id) || []).map(r => ({ d: r.d, reste: r.q }));
        if (!lots.length) continue;
        const vf = v.filter(x => x.produit_id === f.id && x.date_vente).sort((x, y) => String(x.date_vente).localeCompare(String(y.date_vente)));
        // Unités vendues avant la première réception enregistrée : stock d'avant, pas de lot connu
        let k = 0;
        for (const x of vf) {
            let q = x.quantite || 1;
            if (String(x.date_vente) < lots[0].d) continue;
            while (q > 0 && k < lots.length) {
                if (lots[k].d > String(x.date_vente)) break;          // ce lot n'était pas encore arrivé
                const pris = Math.min(q, lots[k].reste);
                for (let n = 0; n < pris; n++) delais.push((new Date(x.date_vente) - new Date(lots[k].d)) / 864e5);
                lots[k].reste -= pris; q -= pris;
                if (lots[k].reste <= 0) k++;
            }
        }
    }
    delais.sort((a, b) => a - b);
    const delaiMoy = delais.length ? delais[Math.floor(delais.length / 2)] : null;
    const delaiNb = delais.length;
    const rembRetours = ret.reduce((t, x) => t + Math.abs(Number(x.total) || Number(x.montant_produit) || 0), 0);
    const total = stock.fba + stock.fbm + stock.ent;
    const joursStock = u90 > 0 && total > 0 ? Math.round(total / (u90 / 90)) : null;
    return { fiches, stock, total, enRoute, dernierAchat: mesAchats[0] || null, nbAchats: mesAchats.length,
        u90, uTout, prixMoy, benefMoy, uRet, tauxRetour: uTout ? uRet / uTout : null, fraisMoy, delaiMoy, delaiNb, rembRetours, joursStock };
}
// Ventes par mois que vous pouvez espérer : marché ÷ vendeurs FBA (+ vous)
function partMoisScan(p) {
    const k = p.keepa || {}, marche = k.mois || k.baisses30;
    if (marche == null) return null;
    const fba = (p.nb_fba || 0) + (p.deja_vendeur ? 0 : 1);
    return fba > 0 ? marche / fba : marche;
}
function tailleScan(c) {
    if (!c || !(c.l > 0)) return null;
    const d = [c.l, c.w, c.h].filter(x => x > 0).sort((x, y) => y - x);
    const kg = c.kg || 0;
    const cat = d[0] <= 33 && d[1] <= 23 && (d[2] || 0) <= 2.5 && kg <= 0.46 ? 'Petite enveloppe'
        : d[0] <= 45 && d[1] <= 34 && (d[2] || 0) <= 26 && kg <= 12 ? 'Standard' : 'Encombrant';
    const vol = d.length === 3 ? d[0] * d[1] * d[2] / 1e6 : null;            // m³
    return { dims: d.map(x => Math.round(x)).join(' × ') + ' cm', kg, cat, vol };
}
// Stockage FBA estimé par unité et par mois (tarif standard, plus cher d'octobre à décembre)
const stockageMoisScan = (vol) => vol ? vol * ([9, 10, 11].includes(new Date().getMonth()) ? 36 : 26) : null;

// ───── Mémo du scan : derniers scans (cet appareil) et liste « à acheter » (sur le compte) ─────
function lireMemoScan(cle) { try { return JSON.parse(localStorage.getItem(cle) || '[]'); } catch (e) { return []; } }
function ecrireMemoScan(cle, liste, compte) {
    try { localStorage.setItem(cle, JSON.stringify(liste)); } catch (e) { /* plein */ }
    if (compte && typeof sauverReglageCompte === 'function') sauverReglageCompte(cle, JSON.stringify(liste));
}
function noterScan(d) {
    if (!d || !d.trouves) return;
    const p = d.produits[0];
    const h = lireMemoScan('sr-scan-historique').filter(x => x.code !== d.code);
    h.unshift({ code: d.code, asin: p.asin, titre: p.titre.slice(0, 80), image: p.image, prix: p.buybox || p.prix_min_fba || null, t: Date.now() });
    ecrireMemoScan('sr-scan-historique', h.slice(0, 20));
    afficherMemoScan();
}
function garderScan(i) {
    const p = scanResultat?.produits?.[i]; if (!p) return;
    const l = lireMemoScan('sr-scan-liste');
    const c = calculScan(p, 'FR', prixVenteScan(p), coutScanTtc(p));
    const x = { code: scanResultat.code, asin: p.asin, titre: p.titre.slice(0, 80), image: p.image, cout: coutScanTtc(p) || null, qte: qteScan(p), prix: prixVenteScan(p) || null, benef: c && coutScanTtc(p) > 0 ? Math.round(c.benef * 100) / 100 : null, t: Date.now() };
    const k = l.findIndex(y => y.asin === p.asin);
    if (k >= 0) l.splice(k, 1); else l.unshift(x);
    ecrireMemoScan('sr-scan-liste', l.slice(0, 100), true);
    afficherMemoScan();
    const b = document.querySelector(`.scan-sa[data-i="${i}"] .garder`); if (b) b.textContent = k >= 0 ? '☆ Garder' : '★ Gardé';
    toastInfo('Liste à acheter', k >= 0 ? 'Retiré de la liste' : 'Ajouté à la liste');
}
// Fiche de scan avant achat dans un panneau à droite (on reste sur la page des résultats)
let scanPanneauOrigine = null;
function ouvrirScanPanneau(code, cout, tr) {
    let pn = document.getElementById('scan-panneau');
    if (!pn) {
        pn = document.createElement('aside'); pn.id = 'scan-panneau'; pn.className = 'scan-panneau';
        pn.innerHTML = '<div class="scan-panneau-tete"><strong>Scan avant achat</strong><button type="button" class="scan-panneau-x" onclick="fermerScanPanneau()" aria-label="Fermer">✕</button></div><div class="scan-panneau-corps"></div>';
        document.body.appendChild(pn);
    }
    const z = document.getElementById('scan-achat-resultat'), corps = pn.querySelector('.scan-panneau-corps');
    if (z && z.parentNode !== corps) { scanPanneauOrigine = { parent: z.parentNode, suivant: z.nextSibling }; corps.appendChild(z); z.style.maxWidth = 'none'; z.style.marginTop = '0'; }
    document.querySelectorAll('.scan-lot-table tr.sel').forEach(r => r.classList.remove('sel')); tr?.classList.add('sel');
    const inp = document.getElementById('scan-achat-code'), c = document.getElementById('scan-achat-cout'), t = document.getElementById('scan-achat-cout-type');
    if (inp) inp.value = code;
    scanRemise = 0; scanLot = {};
    if (t) t.value = 'ttc';
    if (c) { c.value = cout > 0 ? String(Math.round(cout * 100) / 100).replace('.', ',') : ''; c.dataset.auto = ''; }
    pn.classList.add('ouvert'); document.body.classList.add('scan-panneau-ouvert');
    return lancerScanAchat();
}
function fermerScanPanneau() {
    const pn = document.getElementById('scan-panneau'), z = document.getElementById('scan-achat-resultat');
    if (z && scanPanneauOrigine) { const { parent, suivant } = scanPanneauOrigine; if (suivant && suivant.parentNode === parent) parent.insertBefore(z, suivant); else parent.appendChild(z); z.style.maxWidth = '760px'; z.style.marginTop = '12px'; scanPanneauOrigine = null; }
    pn?.classList.remove('ouvert'); document.body.classList.remove('scan-panneau-ouvert');
    document.querySelectorAll('.scan-lot-table tr.sel').forEach(r => r.classList.remove('sel'));
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && document.getElementById('scan-panneau')?.classList.contains('ouvert')) fermerScanPanneau(); });
function rescannerMemo(code) { if (document.getElementById('scan-panneau')?.classList.contains('ouvert')) fermerScanPanneau(); if (!document.getElementById('scan-achat')?.classList.contains('active')) switchTab('scan-achat'); const inp = document.getElementById('scan-achat-code'); if (inp) { inp.value = code; lancerScanAchat().then(() => document.getElementById('scan-achat-resultat')?.scrollIntoView({ behavior: 'smooth', block: 'start' })); } }
function viderMemoScan(cle) { ecrireMemoScan(cle, [], cle === 'sr-scan-liste'); afficherMemoScan(); }
function afficherMemoScan() {
    const z = document.getElementById('scan-achat-memo'); if (!z) return;
    const h = lireMemoScan('sr-scan-historique'), l = lireMemoScan('sr-scan-liste');
    const puce = (x) => `<button type="button" class="scan-puce" onclick="rescannerMemo('${escapeHtml(x.code)}')" title="${escapeHtml(x.titre)}">${x.image ? `<img src="${escapeHtml(x.image.replace(/(\.[a-z]+)$/i, '._SL60_$1'))}" alt="">` : ''}<span>${escapeHtml(x.titre.slice(0, 26))}${x.titre.length > 26 ? '…' : ''}</span></button>`;
    const total = l.reduce((t, x) => t + (x.benef || 0) * (x.qte || 1), 0), cout = l.reduce((t, x) => t + (x.cout || 0) * (x.qte || 1), 0);
    z.innerHTML = (h.length ? `<div class="scan-memo"><b>Derniers scans</b><div class="scan-puces">${h.slice(0, 10).map(puce).join('')}</div></div>` : '')
        + (l.length ? `<details class="scan-memo"><summary><b>À acheter · ${l.length} produit(s)</b>${cout ? ` · ${fmtEur(cout)} d'achat` : ''}${total ? ` · bénéfice prévu <strong style="color:var(--success)">+${fmtEur(total)}</strong>` : ''}</summary>
            <table class="scan-sa-table"><tbody>${l.map(x => `<tr><th><a href="#" onclick="event.preventDefault();rescannerMemo('${escapeHtml(x.code)}')">${escapeHtml(x.titre.slice(0, 40))}</a></th><td>${x.qte || 1} u.</td><td>${x.cout ? fmtEur(x.cout) : '—'}</td><td>${x.benef != null ? (x.benef >= 0 ? '+' : '') + fmtEur(x.benef) + '/u' : '—'}</td></tr>`).join('')}</tbody></table>
            <button type="button" class="scan-lien" onclick="viderMemoScan('sr-scan-liste')">Vider la liste</button></details>` : '');
}

// ───── Fiche ─────
function afficherScanAchat() {
    const z = document.getElementById('scan-achat-resultat'), d = scanResultat;
    afficherMemoScan();
    if (!z || !d) return;
    if (!d.trouves) { z.innerHTML = `<div class="emp-panneau"><strong>Aucun produit Amazon pour ${escapeHtml(d.code)}</strong><p class="kpi-sous">Vérifiez le code, ou cherchez-le avec l'ASIN.</p></div>`; return; }
    const nf = (n) => n == null ? '—' : Number(n).toLocaleString('fr-FR');
    const eur = (n) => n == null || !isFinite(n) ? '—' : fmtEur(n);
    const liste = lireMemoScan('sr-scan-liste');
    z.innerHTML = d.produits.map((p, i) => {
        const k = p.keepa || {};
        const elig = p.vente === 'autorise' ? ['ok', 'Oui'] : p.vente === 'restreint' ? ['ko', 'Autorisation'] : ['neutre', 'Inconnu'];
        const alertes = (p.alertes || []).concat(k.amazon_vend && !(p.alertes || []).some(a => a.code === 'amazon') ? [{ code: 'amazon', texte: 'Amazon vend ce produit (Keepa)' }] : []);
        const lettres = { dangereux: 'D', piles: 'P', variation: 'V', amazon: 'A' };
        const ventesM = k.mois || k.baisses30;
        const h = k.histo || null;
        const ligneHisto = (lib, serie, fmt) => serie && serie.some(v => v != null) ? `<tr><th>${lib}</th>${serie.map(v => `<td>${v == null ? '—' : fmt(v)}</td>`).join('')}</tr>` : '';
        const fr = (p.pays || {}).FR || {};
        const offres = (fr.offres || []).map(o => `<span class="scan-offre${o.bb ? ' bb' : ''}${o.m ? ' moi' : ''}" title="${o.bb ? 'Buy Box · ' : ''}${o.a ? 'Amazon · ' : ''}${o.m ? 'vous · ' : ''}${o.f ? 'FBA' : 'FBM'}">${eur(o.p)} <small>${o.a ? 'AMZ' : o.f ? 'FBA' : 'FBM'}</small></span>`).join('');
        const cv = chezVousScan(p, d.code), ta = tailleScan(p.colis);
        const garde = liste.some(x => x.asin === p.asin);
        const tuile = (lib, val, sous, cls = '') => `<div class="${cls}"><b>${lib}</b><span>${val}</span>${sous ? `<small>${sous}</small>` : ''}</div>`;
        const da = cv.dernierAchat;
        const chezVous = cv.fiches.length || cv.nbAchats ? `<div class="scan-chezvous">
            ${tuile('En stock', nf(cv.total), cv.total ? [cv.stock.fba ? cv.stock.fba + ' FBA' : '', cv.stock.fbm ? cv.stock.fbm + ' FBM' : '', cv.stock.ent ? cv.stock.ent + ' entrepôt' : ''].filter(Boolean).join(' · ') : 'aucun', cv.total ? 'info' : '')}
            ${tuile('En route', nf(cv.enRoute), cv.enRoute ? 'achat(s) pas encore reçus' : 'rien', cv.enRoute ? 'alerte' : '')}
            ${tuile('Dernier achat', da ? eur(Number(da.prix_ttc) || Number(da.prix_ht) * 1.2) : '—', da ? `${escapeHtml(da.fournisseur_nom || 'fournisseur ?')} · ${new Date(da.date_achat).toLocaleDateString('fr-FR')}` : 'jamais acheté')}
            ${tuile('Mes ventes', nf(cv.u90) + ' en 90 j', cv.uTout ? `moy. ${eur(cv.prixMoy)} · ${cv.benefMoy >= 0 ? '+' : ''}${eur(cv.benefMoy)}/u${cv.tauxRetour ? ` · retours ${Math.round(cv.tauxRetour * 100)} %` : ''}` : 'jamais vendu', cv.tauxRetour > 0.1 ? 'alerte' : '')}
        </div><div class="scan-chezvous-detail" data-detail="${i}">${detailChezVousScan(cv)}</div>` : '';
        return `<article class="scan-sa" data-i="${i}">
            <header class="scan-sa-tete">
                ${p.image ? `<img src="${escapeHtml(p.image.replace(/(\.[a-z]+)$/i, '._SL200_$1'))}" alt="">` : '<div class="fiche-img vide"></div>'}
                <div><h3>${escapeHtml(p.titre)}</h3>
                    <div class="kpi-sous">${p.marque ? escapeHtml(p.marque) + ' · ' : ''}${escapeHtml(p.categorie || '')}${ta ? ` · ${ta.cat}` : ''}</div>
                    <div class="fiche-codes"><span class="code-copiable">${boutonCopier(p.asin, 'ASIN')}<span class="code-lib">ASIN</span><span>${escapeHtml(p.asin)}</span></span>${(() => { const e = /^\d{8,14}$/.test(d.code) ? d.code : (p.ean || ''); return e ? `<span class="code-copiable">${boutonCopier(e, 'EAN')}<span class="code-lib">EAN</span><span>${escapeHtml(e)}</span></span>` : ''; })()}</div>
                    <div class="scan-sa-liens"><button type="button" onclick="openAmazon('${escapeHtml(p.asin)}')">Amazon</button><button type="button" onclick="openKeepa('${escapeHtml(p.asin)}')">Keepa</button><button type="button" onclick="window.open('https://www.google.com/search?q=${encodeURIComponent(d.code)}','_blank','noopener')">Google</button><button type="button" class="garder" onclick="garderScan(${i})">${garde ? '★ Gardé' : '☆ Garder'}</button><button type="button" class="acheter" onclick="acheterDepuisScan(${i})">+ Achat</button></div>
                </div>
            </header>
            <div class="scan-verdict" data-calc="verdict"></div>
            ${p.vente === 'restreint' ? `<a class="scan-autorisation" target="_blank" rel="noopener" href="${escapeHtml(((p.vente_detail || []).find(x => /^https:\/\/sellercentral[.-]/.test(x.lien || '')) || {}).lien || 'https://sellercentral.amazon.fr/hz/approvalrequest/restrictions/approve?asin=' + encodeURIComponent(p.asin))}">🔓 Demander l'autorisation de vendre<small>${escapeHtml(((p.vente_detail || []).find(x => x.message) || {}).message || 'Ouvre la demande dans Seller Central')}</small></a>` : ''}
            ${chezVous}
            <div class="scan-rapide">
                <div class="scan-rapide-prix">${[5, 10, 15, 20, 30, 50].map(v => `<button type="button" onclick="majCoutScan('${v}')">${v} €</button>`).join('')}<button type="button" data-calc="btnmax" onclick="mettrePrixMaxScan(${i})" title="Mettre le prix d'achat maximum pour le ROI visé">= max</button></div>
                <label>Remise <input type="text" inputmode="decimal" class="scan-remise" value="${scanRemise || ''}" placeholder="0" oninput="majRemiseScan(this.value)" aria-label="Remise en pourcentage"> %</label>
                <label title="La fiche Amazon vend un lot : le prix saisi est celui d'une pièce">Lot de <input type="text" inputmode="numeric" value="${lotScan(p) > 1 ? lotScan(p) : ''}" placeholder="1" oninput="majLotScan(${i}, this.value)" aria-label="Nombre de pièces dans le lot Amazon"></label>
                <small data-calc="coutreel"></small>
            </div>
            <div class="scan-sa-grille">
                <div class="${elig[0]}"><b>Éligible</b><span>${elig[1]}</span></div>
                <div class="${alertes.length ? 'alerte' : 'ok'}"><b>Alertes</b><span>${alertes.length ? alertes.map(a => `<i title="${escapeHtml(a.texte)}">${lettres[a.code] || '!'}</i>`).join('') : 'Aucune'}</span></div>
                <div class="${p.rang && p.rang < 50000 ? 'ok' : ''}"><b>BSR</b><span>${p.rang ? nf(p.rang) : '—'}</span></div>
                <div class="info"><b>Ventes est.</b><span>${ventesM != null ? (k.mois ? nf(k.mois) + '+' : '≈ ' + nf(ventesM)) + '/mois' : '—'}</span></div>
                <div data-zone="bb90" class="info" title="Prix moyen de la Buy Box sur les 90 derniers jours (Keepa). Touchez le prix pour calculer avec."><b>Buy Box moy. 90 j</b><span>${bb90Scan(p) ? `<button type="button" class="scan-bb90" onclick="mettrePrixVenteScan(${i}, ${bb90Scan(p)})">${eur(bb90Scan(p))}</button>` : '—'}</span><small data-calc="bb90sous"></small></div>
                <div class="info"><b>Prix max</b><span data-calc="coutmax">—</span><small>ROI ${roiCibleScan()} %</small></div>
                <div class="saisie"><b>Prix d'achat</b><span><input type="text" inputmode="decimal" class="scan-sa-cout" placeholder="0,00" value="${escapeHtml(document.getElementById('scan-achat-cout')?.value || '')}" oninput="saisieCoutScan(this)" aria-label="Prix d'achat">
                    <select onchange="majCoutTypeScan(this.value)" aria-label="TTC ou HT"><option value="ttc">TTC</option><option value="ht"${document.getElementById('scan-achat-cout-type')?.value === 'ht' ? ' selected' : ''}>HT</option></select></span></div>
                <div class="saisie"><b>Prix de vente</b><span><input type="text" inputmode="decimal" value="${prixVenteScan(p) ? String(prixVenteScan(p).toFixed(2)).replace('.', ',') : ''}" oninput="saisiePrixScan(this, ${i})" aria-label="Prix de vente"></span></div>
                <div class="saisie"><b>Quantité</b><span><input type="text" inputmode="numeric" value="${qteScan(p)}" oninput="majQteScan(${i}, this.value)" aria-label="Quantité" style="max-width:70px;"></span><small data-calc="qteconseil"></small></div>
                <div data-zone="benef"><b>Bénéfice / u</b><span data-calc="benef">—</span></div>
                <div data-zone="marge"><b>Marge</b><span data-calc="marge">—</span></div>
                <div data-zone="roi"><b>ROI</b><span data-calc="roi">—</span></div>
                <div data-zone="total"><b>Bénéfice total</b><span data-calc="total">—</span><small data-calc="immo"></small></div>
                <div class="info"><b>Écoulement</b><span data-calc="ecoul">—</span><small data-calc="ecoulsous"></small></div>
                <div class="info"><b>Seuil</b><span data-calc="seuil">—</span><small data-calc="detail"></small></div>
            </div>
            <div class="scan-fbm" data-calc="fbm"></div>
            <details class="scan-sa-bloc" data-calc-open="risques"><summary>Risques <span data-calc="risquesresume"></span></summary><ul class="scan-risques" data-calc="risques"></ul></details>
            ${alertes.some(x => x.code === 'variation') || k.parent ? `<details class="scan-sa-bloc scan-var"${scanVariations[p.asin] ? ' open' : ''}><summary>Variations (tailles, couleurs…)${p.nb_variations ? ` · <strong>${p.nb_variations} variante${p.nb_variations > 1 ? 's' : ''}</strong>` : ''}</summary><div data-var="${i}">${blocVariationsScan(p)}</div></details>` : ''}
            <details class="scan-sa-bloc" open><summary>Offres en France · ${nf(p.nb_offres)} vendeur(s) dont ${nf(p.nb_fba)} FBA${p.deja_vendeur ? ' · <strong>vous le vendez déjà</strong>' : ''}</summary>
                <dl class="fiche-dl"><dt>Buy Box</dt><dd><strong>${eur(p.buybox)}</strong>${p.buybox_fba != null ? ` <span class="kpi-sous">${fr.buybox_amazon ? 'Amazon' : p.buybox_fba ? 'FBA' : 'FBM'}</span>` : ''}</dd><dt>FBA le moins cher</dt><dd>${eur(p.prix_min_fba)}</dd><dt>FBM le moins cher</dt><dd>${eur(p.prix_min_fbm)}</dd></dl>
                ${offres ? `<div class="scan-offres">${offres}</div>` : ''}
                ${(k.bb_partage || []).length ? `<div class="scan-bbpart"><b>Partage de la Buy Box sur 90 j</b>
                    <div class="scan-bbbarre">${k.bb_partage.map((b, n) => `<span class="${b.amz ? 'amz' : b.moi ? 'moi' : 'c' + (n % 4)}" style="flex:${b.pc}" title="${b.amz ? 'Amazon' : b.moi ? 'Vous' : 'Vendeur ' + (b.fba ? 'FBA' : 'FBM')} : ${b.pc} %"></span>`).join('')}</div>
                    <div class="scan-bblegende">${k.bb_partage.map((b, n) => `<span><i class="${b.amz ? 'amz' : b.moi ? 'moi' : 'c' + (n % 4)}"></i>${b.amz ? 'Amazon' : b.moi ? 'Vous' : (b.fba ? 'FBA' : 'FBM')} <b>${b.pc} %</b>${b.prix ? ` <small>${eur(b.prix)}</small>` : ''}</span>`).join('')}</div>
                    <small>${(() => { const n = k.bb_partage.filter(b => !b.amz && b.pc >= 10).length, a = k.bb_partage.find(b => b.amz); return (a && a.pc >= 60 ? 'Amazon garde presque toute la Buy Box : difficile à prendre.' : n >= 2 ? `Buy Box partagée entre ${n} vendeurs : vous pouvez en prendre une part.` : n === 1 ? 'Un seul vendeur tient la Buy Box.' : ''); })()}</small></div>` : ''}</details>
            ${p.keepa_graph ? `<details class="scan-sa-bloc" open><summary>Graphique Keepa</summary>
                <div class="scan-graph-jours">${[30, 90, 180, 365].map(j => `<button type="button" data-j="${j}" class="${j === 90 ? 'actif' : ''}" onclick="changerGraphKeepa(${i}, ${j}, this)">${j === 365 ? '1 an' : j + ' j'}</button>`).join('')}<button type="button" class="scan-courbe-btn" onclick="courbeInteractiveScan(${i}, this)" title="Survolez la courbe pour lire le prix exact de la Buy Box à chaque date (1 jeton Keepa)">🔍 Courbe interactive</button></div>
                <img class="scan-graph" src="${p.keepa_graph}" alt="Historique Keepa : Buy Box, Amazon, prix neuf et classement" onclick="openKeepa('${escapeHtml(p.asin)}')"><div class="scan-courbe" hidden></div></details>` : ''}
            ${h ? `<details class="scan-sa-bloc"><summary>Classement et prix · 30 / 90 / 180 j</summary><div style="overflow-x:auto;"><table class="scan-sa-table"><thead><tr><th></th><th>Actuel</th><th>30 j</th><th>90 j</th><th>180 j</th></tr></thead><tbody>
                ${ligneHisto('BSR', h.rang, v => nf(Math.round(v)))}${ligneHisto('Buy Box', h.buybox, eur)}${ligneHisto('Amazon', h.amazon, eur)}${ligneHisto('FBA', h.fba, eur)}${ligneHisto('FBM', h.fbm, eur)}${ligneHisto('Vendeurs', h.vendeurs, nf)}
                ${k.baisses30 != null || k.baisses90 != null ? `<tr><th>Baisses BSR</th><td>—</td><td>${nf(k.baisses30)}</td><td>${nf(k.baisses90)}</td><td>${nf(k.baisses180)}</td></tr>` : ''}</tbody></table></div></details>` : ''}
            <details class="scan-sa-bloc"><summary>Autres pays</summary><div style="overflow-x:auto;"><table class="scan-sa-table"><thead><tr><th></th><th>Buy Box</th><th title="Ventes estimées du mois par Keepa. « + » : minimum affiché par Amazon ; « ≈ » : estimation d'après le classement">Ventes / mois</th><th>Vendeurs</th><th>Frais</th><th>Bénéfice</th><th>ROI</th><th title="Bénéfice ÷ prix de vente. Rouge sous 12 %">Marge</th></tr></thead><tbody data-calc="pays"></tbody></table></div></details>
            ${alertes.length || (p.vente_detail || []).some(x => x.message) || ta ? `<details class="scan-sa-bloc"><summary>Détails du produit</summary><div class="scan-details">
                ${alertes.map(a => `<div>⚠ ${escapeHtml(a.texte)}</div>`).join('')}
                ${(p.vente_detail || []).filter(x => x.message).map(x => `<div>${escapeHtml(x.message)}${x.lien ? ` · <a href="${escapeHtml(x.lien)}" target="_blank" rel="noopener">demander l'autorisation</a>` : ''}</div>`).join('')}
                ${ta ? `<div>Colis : ${ta.dims}${ta.kg ? ` · ${String(Math.round(ta.kg * 100) / 100).replace('.', ',')} kg` : ''} · catégorie FBA <strong>${ta.cat}</strong></div>` : ''}</div></details>` : ''}
        </article>`;
    }).join('') + (d.keepa_jetons != null ? `<p class="kpi-sous" style="margin-top:6px;">Jetons Keepa restants : ${nf(d.keepa_jetons)}</p>` : '');
    majCalculsScan();
    chargerReceptionsScan().catch(() => {});
}
// Mise à jour des seuls chiffres calculés (la saisie garde le curseur)
function majCalculsScan() {
    const d = scanResultat; if (!d || !d.produits) return;
    const pc = (x) => isFinite(x) ? Math.round(x * 100) + ' %' : '—';
    const eur = (n) => n == null || !isFinite(n) ? '—' : fmtEur(n);
    const roiCible = roiCibleScan() / 100;
    document.querySelectorAll('#scan-achat-resultat .scan-sa').forEach(el => {
        const p = d.produits[+el.dataset.i]; if (!p) return;
        const cout = coutScanTtc(p);
        const k = p.keepa || {}, h = k.histo || {}, fr = (p.pays || {}).FR || {};
        const c = calculScan(p, 'FR', prixVenteScan(p), cout);
        const set = (key, v) => { const x = el.querySelector(`[data-calc="${key}"]`); if (x) x.innerHTML = v; };
        const zone = (key, cls) => { const x = el.querySelector(`[data-zone="${key}"]`); if (x) x.className = cls; };
        const q = qteScan(p), avecCout = cout > 0;
        const cv = chezVousScan(p, d.code), part = partMoisScan(p), ta = tailleScan(p.colis);
        // Écoulement : votre stock + en route + la quantité envisagée, à votre part du marché
        const aEcouler = cv.total + cv.enRoute + q;
        const jours = part > 0 ? Math.round(aEcouler / part * 30) : null;
        const conseil = part > 0 ? Math.max(0, Math.round(part * 1.5) - cv.total - cv.enRoute) : null;   // ≈ 45 jours de ventes
        set('qteconseil', conseil != null ? `conseillé : ${conseil}` : '');
        set('ecoul', jours != null ? `≈ ${jours} j` : '—');
        set('ecoulsous', part > 0 ? `${String(Math.round(part * 10) / 10).replace('.', ',')} ventes/mois pour vous${cv.total + cv.enRoute ? ` · ${cv.total + cv.enRoute} déjà chez vous` : ''}` : 'ventes inconnues');
        // Coût réellement compté (remise, lot) et bénéfice en FBM
        const saisi = parseFloat(String(document.getElementById('scan-achat-cout')?.value || '').replace(',', '.')) || 0;
        set('coutreel', saisi > 0 && (scanRemise > 0 || lotScan(p) > 1) ? `coût compté : <b>${eur(cout)}</b> TTC${lotScan(p) > 1 ? ` (${lotScan(p)} pièces)` : ''}` : '');
        const m = calculScan(p, 'FR', prixVenteScan(p), cout, true);
        set('fbm', m ? `<span>En FBM (vous expédiez, port <input type="text" inputmode="decimal" value="${String(portFbmScan()).replace('.', ',')}" onchange="setReglageRenta('scan-port-fbm', parseFloat(this.value.replace(',', '.')) || 0); majCalculsScan();" aria-label="Frais de port FBM"> €)</span> ${avecCout ? `<b class="${m.benef >= 0 ? 'pos' : 'neg'}">${m.benef >= 0 ? '+' : ''}${eur(m.benef)}/u</b> · ROI ${pc(m.roi)}${c ? ` · ${m.benef > c.benef ? 'mieux' : 'moins bien'} qu'en FBA (${c.benef >= 0 ? '+' : ''}${eur(c.benef)})` : ''}` : `prix max <b>${eur(m.coutMax)}</b>`}` : '');
        // Calcul
        if (!c) { ['coutmax', 'benef', 'marge', 'roi', 'seuil', 'total'].forEach(x => set(x, '—')); set('detail', 'pas de prix de vente'); set('immo', ''); }
        else {
            set('coutmax', eur(c.coutMax));
            const bon = c.benef >= 0;
            set('benef', avecCout ? (bon ? '+' : '') + eur(c.benef) : '—');
            set('marge', avecCout ? pc(c.marge) : '—');
            set('roi', avecCout ? pc(c.roi) : '—');
            set('total', avecCout ? (bon ? '+' : '') + eur(c.benef * q) : '—');
            set('immo', avecCout ? `${eur(cout * q)} immobilisés` : '');
            set('seuil', c.seuil ? eur(c.seuil) : '—');
            set('detail', `frais ${eur(c.frais)}${c.tva ? ' · TVA ' + eur(c.tva) : ''}`);
            const etat = !avecCout ? '' : !bon ? 'ko' : c.roi >= roiCible ? 'ok' : 'alerte';
            ['benef', 'marge', 'roi', 'total'].forEach(x => zone(x, etat));
        }
        // Buy Box moyenne sur 90 jours : écart avec le prix actuel, et ce que donnerait une vente à ce prix
        const b90 = bb90Scan(p);
        if (b90) {
            const actuel = p.buybox || p.prix_min_fba, ecart = actuel ? (actuel - b90) / b90 : null;
            const r90 = avecCout ? calculScan(p, 'FR', b90, cout) : null;
            set('bb90sous', r90 ? `à ce prix : ${r90.benef >= 0 ? '+' : ''}${eur(r90.benef)}/u · ROI ${pc(r90.roi)}` : ecart != null ? (Math.abs(ecart) < 0.02 ? 'comme aujourd\'hui' : `aujourd'hui ${ecart > 0 ? '+' : '−'}${Math.abs(Math.round(ecart * 100))} %`) : 'touchez pour calculer');
            zone('bb90', r90 ? (r90.benef < 0 ? 'ko' : r90.roi >= roiCible ? 'ok' : 'alerte') : ecart != null && ecart > 0.15 ? 'alerte' : 'info');
        }
        // Risques
        const risques = [];   // [niveau 0 info / 1 attention / 2 danger, texte]
        if (jours != null) risques.push([jours > 120 ? 2 : jours > 60 ? 1 : 0, `Écoulement de ${aEcouler} u. en ≈ ${jours} jours${conseil != null ? ` · quantité conseillée ≈ ${conseil} (45 jours de ventes)` : ''}`, `écoulement ≈ ${jours} j`]);
        const stockMois = ta ? stockageMoisScan(ta.vol) : null;
        if (stockMois && jours != null) { const cu = stockMois * Math.max(1, jours / 2 / 30); risques.push([c && c.benef > 0 && cu > c.benef * 0.25 ? 1 : 0, `Stockage FBA ≈ ${eur(stockMois)}/u par mois, ≈ ${eur(cu)}/u le temps de tout vendre (${ta.cat.toLowerCase()})`, 'stockage coûteux']); }
        const vNow = (h.vendeurs || [])[0], v90 = (h.vendeurs || [])[2];
        if (vNow != null && v90 != null && v90 > 0 && vNow >= v90 * 1.5 && vNow - v90 >= 2) risques.push([1, `Vendeurs en hausse : ${vNow} aujourd'hui contre ${Math.round(v90)} en moyenne sur 90 j`, 'vendeurs en hausse']);
        const bbNow = (h.buybox || [])[0] ?? p.buybox, bb30 = (h.buybox || [])[1];
        if (bbNow && bb30 && bbNow < bb30 * 0.9) risques.push([1, `Buy Box en baisse : ${eur(bbNow)} contre ${eur(bb30)} en moyenne sur 30 j`, 'Buy Box en baisse']);
        if (bbNow && bb30 && bbNow > bb30 * 1.15) risques.push([1, `Buy Box au-dessus de sa moyenne : ${eur(bbNow)} contre ${eur(bb30)} sur 30 j (risque de retomber)`, 'Buy Box haute']);
        if (fr.buybox_amazon) risques.push([2, 'Amazon détient la Buy Box', 'Amazon a la Buy Box']);
        else if (k.amazon_presence90 != null && k.amazon_presence90 > 0) risques.push([k.amazon_presence90 >= 50 ? 2 : 1, `Amazon présent ${Math.round(k.amazon_presence90)} % du temps sur 90 j${k.amazon_bb90 != null ? `, Buy Box Amazon ${Math.round(k.amazon_bb90)} % du temps` : ''}`, `Amazon présent ${Math.round(k.amazon_presence90)} %`]);
        else if (fr.amazon) risques.push([1, 'Amazon vend ce produit', 'Amazon vend']);
        if (k.bb_min90 && avecCout && k.bb_min90 < prixVenteScan(p) - 0.01) { const r = calculScan(p, 'FR', k.bb_min90, cout); if (r) risques.push([r.benef < 0 ? 2 : r.roi < roiCible ? 1 : 0, `Si la Buy Box retombe à son plus bas des 90 j (${eur(k.bb_min90)}) : ${r.benef >= 0 ? '+' : ''}${eur(r.benef)}/u, ROI ${pc(r.roi)}`, r.benef < 0 ? `à perte si Buy Box à ${eur(k.bb_min90)}` : `ROI ${pc(r.roi)} au plus bas`]); }
        if (cv.tauxRetour > 0.05) risques.push([cv.tauxRetour > 0.1 ? 2 : 1, `Taux de retour chez vous : ${Math.round(cv.tauxRetour * 100)} % (${cv.uRet} sur ${cv.uTout} vendus)`, `retours ${Math.round(cv.tauxRetour * 100)} %`]);
        if (cv.enRoute) risques.push([1, `${cv.enRoute} u. déjà achetée(s), pas encore reçue(s)`, `${cv.enRoute} déjà en route`]);
        if (p.vente === 'restreint') risques.push([2, 'Vente soumise à autorisation (voir Détails du produit)', 'autorisation nécessaire']);
        (p.alertes || []).filter(a => a.code === 'dangereux').forEach(a => risques.push([2, a.texte, 'marchandise dangereuse']));
        risques.sort((x, y) => y[0] - x[0]);
        const ico = ['ℹ️', '⚠️', '⛔'];
        set('risques', risques.length ? risques.map(r => `<li class="n${r[0]}">${ico[r[0]]} ${r[1]}</li>`).join('') : '<li>Aucun risque particulier repéré.</li>');
        const nbR = risques.filter(r => r[0] > 0).length;
        set('risquesresume', nbR ? `<span class="scan-badge ${risques[0][0] === 2 ? 'ko' : 'alerte'}">${nbR}</span>` : '<span class="scan-badge ok">0</span>');
        const det = el.querySelector('[data-calc-open="risques"]'); if (det && risques.some(r => r[0] === 2) && !det.dataset.vu) { det.open = true; det.dataset.vu = '1'; }
        // Verdict en une ligne
        let v, raisons = [];
        if (p.vente === 'restreint') { v = 'ko'; raisons.push('vente soumise à autorisation'); }
        else if (!c) { v = 'neutre'; raisons.push('pas de prix de vente connu'); }
        else if (!avecCout) { v = 'neutre'; raisons.push(`saisissez le prix d'achat · prix max ${eur(c.coutMax)} pour ${roiCibleScan()} % de ROI`); }
        else if (c.benef < 0) { v = 'ko'; raisons.push(`à perte (${eur(c.benef)}/u)`); }
        else if (c.roi < roiCible / 2) { v = 'ko'; raisons.push(`ROI ${pc(c.roi)}, trop faible`); }
        else {
            v = c.roi >= roiCible ? 'ok' : 'alerte';
            raisons.push(`ROI ${pc(c.roi)} · +${eur(c.benef)}/u`);
            if (risques.some(r => r[0] === 2)) v = 'alerte';
            risques.filter(r => r[0] > 0).slice(0, 2).forEach(r => raisons.push(r[2] || r[1]));
        }
        const titres = { ok: '✅ Acheter', alerte: '⚠️ À surveiller', ko: '❌ Non', neutre: '🔎 À compléter' };
        set('verdict', `<strong>${titres[v]}</strong><span>${raisons.join(' · ')}</span>`);
        // Signal sonore et vibration quand le verdict du produit change (rentable / pas rentable)
        if (+el.dataset.i === 0 && avecCout && scanDernierVerdict !== p.asin + v) {
            scanDernierVerdict = p.asin + v;
            if (v === 'ok') { if (typeof playSound === 'function') playSound('ok'); if (navigator.vibrate) navigator.vibrate([60, 40, 60]); }
            else if (v === 'ko') { if (typeof playSound === 'function') playSound('error'); if (navigator.vibrate) navigator.vibrate(250); }
        }
        el.querySelector('.scan-verdict').className = 'scan-verdict ' + v;
        // Autres pays
        set('pays', Object.keys(PAYS_SCAN_NOMS).map(cp => {
            const x = (p.pays || {})[cp]; if (!x) return `<tr><th>${PAYS_SCAN_NOMS[cp]}</th><td colspan="7" class="kpi-sous">pas d'offre</td></tr>`;
            const r = calculScan(p, cp, x.buybox || x.prix_min_fba, cout);
            return `<tr><th>${PAYS_SCAN_NOMS[cp]}</th><td>${eur(x.buybox || x.prix_min_fba)}</td><td>${ventesPaysScan(p, cp)}</td><td>${x.nb_offres ?? '—'}${x.amazon ? ' <small>+AMZ</small>' : ''}</td><td>${r ? eur(r.frais) : '—'}</td>
                <td>${r && avecCout ? `<strong style="color:${r.benef >= 0 ? 'var(--success)' : 'var(--danger)'}">${r.benef >= 0 ? '+' : ''}${eur(r.benef)}</strong>` : '—'}</td><td>${r && avecCout ? pc(r.roi) : '—'}</td><td>${r && avecCout ? `<strong style="color:${r.marge < 0.12 ? 'var(--danger)' : 'var(--success)'}">${pc(r.marge)}</strong>` : '—'}</td></tr>`;
        }).join(''));
    });
}
// Ventes du mois dans un pays : France d'après la fiche Keepa, les autres d'après la requête par pays
function ventesPaysScan(p, cp) {
    const nf = (n) => Number(n).toLocaleString('fr-FR');
    const k = p.keepa || {}, v = cp === 'FR' ? { mois: k.mois, baisses30: k.baisses30 } : (k.pays_mois || {})[cp];
    if (!v) return '—';
    return v.mois ? nf(v.mois) + '+' : v.baisses30 != null ? '≈ ' + nf(v.baisses30) : '—';
}
let scanDernierVerdict = '';
function majRemiseScan(v) { scanRemise = parseFloat(String(v).replace(',', '.')) || 0; document.querySelectorAll('.scan-remise').forEach(x => { if (x !== document.activeElement) x.value = scanRemise || ''; }); majCalculsScan(); }
function majLotScan(i, v) { const p = scanResultat?.produits?.[i]; if (!p) return; const n = parseInt(v, 10); if (n > 1) scanLot[p.asin] = n; else delete scanLot[p.asin]; majCalculsScan(); }
function mettrePrixMaxScan(i) {
    const p = scanResultat?.produits?.[i]; if (!p) return;
    const c = calculScan(p, 'FR', prixVenteScan(p), 0); if (!c || !(c.coutMax > 0)) return;
    // Le prix max est un coût TTC par unité Amazon : on revient au prix saisi (pièce, avant remise, HT si choisi)
    const ht = document.getElementById('scan-achat-cout-type')?.value === 'ht', ta = (typeof tauxTvaAchat === 'function' ? tauxTvaAchat() : 20) / 100;
    const v = c.coutMax / lotScan(p) / (1 - Math.min(95, scanRemise) / 100) / (ht ? 1 + ta : 1);
    majCoutScan(String(Math.floor(v * 100) / 100).replace('.', ','));
}
// Courbe interactive : les vraies séries Keepa (Buy Box, Amazon, neuf FBA) lues au survol
async function courbeInteractiveScan(i, btn) {
    const bloc = btn.closest('.scan-sa-bloc'), zone = bloc.querySelector('.scan-courbe'), img = bloc.querySelector('img.scan-graph');
    if (bloc.dataset.interactif === '1') { bloc.dataset.interactif = ''; zone.hidden = true; img.hidden = false; btn.classList.remove('actif'); return; }
    bloc.dataset.interactif = '1'; btn.classList.add('actif');
    const jours = parseInt((bloc.querySelector('.scan-graph-jours button[data-j].actif') || {}).dataset?.j, 10) || 90;
    await chargerCourbeScan(i, jours, bloc);
}
async function chargerCourbeScan(i, jours, bloc) {
    const p = scanResultat?.produits?.[i]; if (!p) return;
    const zone = bloc.querySelector('.scan-courbe'), img = bloc.querySelector('img.scan-graph');
    img.hidden = true; zone.hidden = false; zone.innerHTML = '<div class="kpi-sous" style="padding:30px;text-align:center;">Chargement de la courbe…</div>';
    try {
        const cle = p.asin + '|' + jours;
        if (!courbesScan[cle]) {
            const { data, error } = await sb.functions.invoke(`spapi-plus?action=keepa_courbe&asin=${p.asin}&jours=${jours}&compte=${compteAmazon()}`, { method: 'GET' });
            if (error || !data || data.erreur) throw new Error((data && data.erreur) || (error && error.message) || 'réponse vide');
            courbesScan[cle] = data;
        }
        dessinerCourbeScan(zone, courbesScan[cle]);
    } catch (e) {
        zone.innerHTML = `<div class="kpi-sous" style="padding:14px;">Courbe indisponible (${escapeHtml(e.message)}). <button type="button" class="scan-button export" onclick="this.closest('.scan-sa-bloc').querySelector('.scan-courbe-btn').click()">Revenir à l'image</button></div>`;
    }
}
let courbesScan = {};
function dessinerCourbeScan(zone, d) {
    const W = Math.max(280, zone.clientWidth || 600), H = 260, g = 46, dr = 10, hh = 10, b = 22;
    const t1 = d.maintenant, t0 = t1 - d.jours * 86400000;
    const lignes = [['buybox', 'Buy Box', '#dc2626', 2.4], ['amazon', 'Amazon', '#f59e0b', 1.4], ['fba', 'Neuf FBA', '#2563eb', 1.4]].filter(l => (d[l[0]] || []).some(x => x[1] != null));
    const vals = lignes.flatMap(l => d[l[0]].filter(x => x[1] != null && x[0] >= t0 - 86400000).map(x => x[1]));
    if (!vals.length) { zone.innerHTML = '<div class="kpi-sous" style="padding:14px;">Pas de prix pour cette période.</div>'; return; }
    let mn = Math.min(...vals), mx = Math.max(...vals); const marge = (mx - mn) * 0.08 || 1; mn = Math.max(0, mn - marge); mx += marge;
    const X = t => g + (Math.min(Math.max(t, t0), t1) - t0) / (t1 - t0) * (W - g - dr), Y = v => hh + (1 - (v - mn) / (mx - mn)) * (H - hh - b);
    const eur2 = v => v.toFixed(2).replace('.', ',') + ' €';
    let svg = `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" style="display:block;touch-action:pan-y;">`;
    for (let k = 0; k <= 4; k++) { const v = mn + (mx - mn) * k / 4, y = Y(v); svg += `<line x1="${g}" x2="${W - dr}" y1="${y}" y2="${y}" stroke="#e5e7eb"/><text x="${g - 4}" y="${y + 4}" text-anchor="end" font-size="11" fill="#6b7280">${Math.round(v * 100) / 100}</text>`; }
    for (let k = 0; k <= 4; k++) { const t = t0 + (t1 - t0) * k / 4; svg += `<text x="${X(t)}" y="${H - 6}" text-anchor="${k === 0 ? 'start' : k === 4 ? 'end' : 'middle'}" font-size="11" fill="#6b7280">${new Date(t).toLocaleDateString('fr-FR', { day: '2-digit', month: 'short' })}</text>`; }
    lignes.forEach(([cle, , col, ep]) => {
        const pts = d[cle]; let path = '', prec = null;
        pts.forEach(([t, v]) => {
            if (t > t1) return;
            if (v == null) { prec = null; return; }
            const x = X(t), y = Y(v);
            path += prec == null ? `M${x},${y}` : `L${x},${prec}L${x},${y}`; prec = y;
        });
        if (prec != null) path += `L${X(t1)},${prec}`;
        svg += `<path d="${path}" fill="none" stroke="${col}" stroke-width="${ep}" stroke-linejoin="round"/>`;
    });
    svg += `<line class="sc-v" x1="0" x2="0" y1="${hh}" y2="${H - b}" stroke="#374151" stroke-dasharray="3 3" visibility="hidden"/>`;
    lignes.forEach(([, , col]) => { svg += `<circle class="sc-pt" r="4" fill="${col}" stroke="#fff" stroke-width="1.5" visibility="hidden"/>`; });
    svg += '</svg><div class="scan-courbe-tip" hidden></div><div class="scan-courbe-legende">' + lignes.map(l => `<span><i style="background:${l[2]}"></i>${l[1]}</span>`).join('') + '</div>';
    zone.innerHTML = svg;
    const el = zone.querySelector('svg'), tip = zone.querySelector('.scan-courbe-tip'), ligneV = el.querySelector('.sc-v'), pts = [...el.querySelectorAll('.sc-pt')];
    const valeurA = (serie, t) => { let r = null; for (const [tt, v] of serie) { if (tt > t) break; r = v; } return r; };
    const survol = (ev) => {
        const r = el.getBoundingClientRect(), px = (ev.clientX - r.left) * (W / r.width);
        const t = t0 + Math.min(1, Math.max(0, (px - g) / (W - g - dr))) * (t1 - t0);
        ligneV.setAttribute('x1', X(t)); ligneV.setAttribute('x2', X(t)); ligneV.setAttribute('visibility', 'visible');
        let html = `<strong>${new Date(t).toLocaleDateString('fr-FR', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' })} ${new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}</strong>`;
        lignes.forEach(([cle, lib, col], n) => {
            const v = valeurA(d[cle], t);
            html += `<div><i style="background:${col}"></i>${lib} : <b>${v == null ? '—' : eur2(v)}</b></div>`;
            if (v == null) pts[n].setAttribute('visibility', 'hidden'); else { pts[n].setAttribute('cx', X(t)); pts[n].setAttribute('cy', Y(v)); pts[n].setAttribute('visibility', 'visible'); }
        });
        const rang = valeurA(d.rang || [], t); if (rang != null) html += `<div style="color:#6b7280;">Classement : ${Number(rang).toLocaleString('fr-FR')}</div>`;
        tip.innerHTML = html; tip.hidden = false;
        const zr = zone.getBoundingClientRect(), gauche = ev.clientX - zr.left;
        tip.style.left = Math.min(Math.max(4, gauche + 12), zr.width - tip.offsetWidth - 4) + 'px';
        tip.style.top = '8px';
    };
    el.addEventListener('pointermove', survol); el.addEventListener('pointerdown', survol);
    el.addEventListener('pointerleave', () => { tip.hidden = true; ligneV.setAttribute('visibility', 'hidden'); pts.forEach(x => x.setAttribute('visibility', 'hidden')); });
}
// Graphique Keepa : change la période (30 j, 90 j, 180 j, 1 an)
async function changerGraphKeepa(i, jours, btn) {
    const p = scanResultat?.produits?.[i]; if (!p) return;
    const bloc = btn.closest('.scan-sa-bloc'), img = bloc.querySelector('img');
    bloc.querySelectorAll('.scan-graph-jours button[data-j]').forEach(b => b.classList.toggle('actif', b === btn));
    if (bloc.dataset.interactif === '1') return chargerCourbeScan(i, jours, bloc);
    img.style.opacity = '.4';
    try {
        const { data } = await sb.functions.invoke(`spapi-plus?action=keepa_graph&asin=${p.asin}&jours=${jours}&compte=${compteAmazon()}`, { method: 'GET' });
        if (data?.image) img.src = data.image;
    } catch (e) { /* on garde le graphique affiché */ }
    img.style.opacity = '1';
}
// Buy Box moyenne sur 90 jours (Keepa)
function bb90Scan(p) { const k = p.keepa || {}; return k.bb90 || ((k.histo || {}).buybox || [])[2] || 0; }
// Met un prix de vente dans la fiche (ex. la moyenne 90 jours) et recalcule
function mettrePrixVenteScan(i, prix) {
    const p = scanResultat?.produits?.[i]; if (!p || !(prix > 0)) return;
    scanPrixVente[p.asin] = prix;
    const inp = document.querySelector(`#scan-achat-resultat .scan-sa[data-i="${i}"] input[aria-label="Prix de vente"]`);
    if (inp) inp.value = prix.toFixed(2).replace('.', ',');
    majCalculsScan();
}
// Variations : laquelle se vend le mieux ? Chargé seulement sur demande (jetons Keepa)
let scanVariations = {};        // asin → réponse du serveur
function blocVariationsScan(p) {
    const v = scanVariations[p.asin];
    const i = (scanResultat?.produits || []).indexOf(p);
    const bouton = (texte) => `<button type="button" class="scan-var-btn" onclick="chargerVariationsScan(${i})">${texte}</button>`;
    if (!v) return `${bouton('Quelle variation se vend le mieux ?')}<p class="kpi-sous">Calculé seulement quand vous le demandez : environ 2 jetons Keepa par variation (40 variations au plus).</p>`;
    if (v.charge) return '<p class="kpi-sous">Recherche des variations…</p>';
    if (v.erreur) return `<p class="kpi-sous">Impossible pour l'instant : ${escapeHtml(v.erreur === 'cle_absente' ? 'clé Keepa absente' : v.erreur)}</p>${bouton('Réessayer')}`;
    const l = v.variations || [];
    const totalVar = v.total || p.nb_variations || l.length;
    if (!l.length) return '<p class="kpi-sous">Ce produit n\'a pas d\'autres variations.</p>';
    const nf = (n) => n == null ? '—' : Number(n).toLocaleString('fr-FR');
    const rang = l.findIndex(x => x.asin === p.asin);
    const m = l[0], sur = m.mois || m.part != null;
    const phrase = !sur ? 'Pas assez de données pour les départager.'
        : rang === 0 ? `<strong>Vous avez scanné la variation qui se vend le mieux</strong> sur ${l.length}.`
        : `La plus vendue : <strong>${escapeHtml(m.lib || m.asin)}</strong>${m.mois ? ` (${nf(m.mois)}+ achetés/mois)` : m.part != null ? ` (${String(m.part).replace('.', ',')} % des avis)` : ''}.${rang > 0 ? ` Celle que vous avez scannée est n° ${rang + 1} sur ${totalVar}${totalVar > l.length ? ` (${l.length} analysées)` : ''}.` : ''}`;
    return `<p class="scan-var-phrase">${phrase}</p>
        <div style="overflow-x:auto;"><table class="scan-sa-table scan-var-table"><thead><tr><th>Variation</th><th title="Chiffre affiché par Amazon, à partir de 50 ventes par mois">Achetés/mois</th><th title="Avis propres à la variation, et ceux gagnés en 90 jours">Avis</th><th title="${v.base === 'avis90' ? 'Part des avis gagnés en 90 jours' : 'Part des avis'}">Part</th><th>Prix</th><th>Vendeurs</th></tr></thead><tbody>
        ${l.map((x, n) => `<tr class="${x.asin === p.asin ? 'moi' : ''}"><th>${n === 0 && sur ? '🏆 ' : ''}<button type="button" class="scan-var-lien" onclick="rescannerMemo('${escapeHtml(x.asin)}')" title="Scanner cette variation (${escapeHtml(x.asin)})">${escapeHtml(x.lib || x.asin)}</button>${x.asin === p.asin ? ' <small>scannée</small>' : ''}</th>
            <td>${x.mois ? `<strong>${nf(x.mois)}+</strong>` : '<span class="kpi-sous" title="Affiché par Amazon seulement à partir de 50 ventes par mois">non affiché</span>'}</td><td>${nf(x.avis)}${x.avis90 ? ` <small>+${x.avis90}</small>` : ''}</td>
            <td>${x.part != null ? `<span class="scan-var-barre"><i style="width:${Math.min(100, x.part)}%"></i></span> ${String(Math.round(x.part)).replace('.', ',')} %` : '—'}</td><td>${x.prix ? fmtEur(x.prix) : '—'}</td><td>${nf(x.vendeurs)}${x.amazon ? ' <small>+AMZ</small>' : ''}</td></tr>`).join('')}</tbody></table></div>
        <p class="kpi-sous">Amazon n'affiche « achetés le mois dernier » qu'à partir de 50 ventes : sans chiffre, la variation en fait en général moins. La part vient des avis ${v.base === 'avis90' ? 'gagnés en 90 jours' : 'de chaque variation'} (plus d'avis ≈ plus de ventes). Touchez un nom pour scanner cette variation.${v.total > l.length ? ` ${l.length} variations analysées sur ${v.total}.` : ''}${v.jetons != null ? ` Jetons Keepa restants : ${nf(v.jetons)}${v.jetons_utilises ? ` (${v.jetons_utilises} utilisés)` : ''}.` : ''}</p>`;
}
async function chargerVariationsScan(i) {
    const p = scanResultat?.produits?.[i]; if (!p || scanVariations[p.asin]?.charge) return;
    const maj = () => { const z = document.querySelector(`#scan-achat-resultat [data-var="${i}"]`); if (z && scanResultat?.produits?.[i] === p) z.innerHTML = blocVariationsScan(p); };
    scanVariations[p.asin] = { charge: true }; maj();
    try {
        const { data, error } = await sb.functions.invoke('spapi-plus?action=variations&asin=' + encodeURIComponent(p.asin) + '&compte=' + compteAmazon(), { method: 'GET' });
        if (error) throw error;
        scanVariations[p.asin] = data || { erreur: 'réponse vide' };
    } catch (e) { scanVariations[p.asin] = { erreur: String(e?.message || e).slice(0, 120) }; }
    maj();
}
function majQteScan(i, v) { const p = scanResultat?.produits?.[i]; if (!p) return; const n = parseInt(v, 10); if (n > 0) scanQte[p.asin] = n; else delete scanQte[p.asin]; majCalculsScan(); }
// Saisie « caisse enregistreuse » : on tape les chiffres, la virgule se place seule (1250 → 12,50).
// Si on tape soi-même une virgule ou un point dans un champ vide, on garde la saisie telle quelle.
function formaterCentimes(el) {
    const brut = String(el.value || ''), chiffres = brut.replace(/\D/g, '');
    if (!chiffres.replace(/^0+/, '')) { el.dataset.auto = ''; return brut; }
    const dec = (brut.split(/[.,]/)[1] || '').length;
    if (el.dataset.auto !== '1' && /[.,]/.test(brut) && dec <= 2) return brut;
    const c = chiffres.replace(/^0+/, '').padStart(3, '0');
    const v = c.slice(0, -2) + ',' + c.slice(-2);
    el.value = v; el.dataset.auto = '1';
    return v;
}
function saisieCoutScan(el) {
    const v = formaterCentimes(el), auto = el.dataset.auto;
    majCoutScan(v);
    document.querySelectorAll('#scan-achat-cout, #scan-achat-resultat .scan-sa-cout').forEach(x => { x.dataset.auto = auto; });
}
function saisiePrixScan(el, i) { majPrixScan(i, formaterCentimes(el)); }
function majCoutScan(v) {
    document.querySelectorAll('#scan-achat-cout, #scan-achat-resultat .scan-sa-cout').forEach(x => { x.dataset.auto = ''; });
    const top = document.getElementById('scan-achat-cout'); if (top) top.value = v;
    document.querySelectorAll('#scan-achat-resultat .scan-sa-cout').forEach(x => { if (x !== document.activeElement) x.value = v; });
    majCalculsScan();
}
function majCoutTypeScan(v) { const s = document.getElementById('scan-achat-cout-type'); if (s) s.value = v; majCalculsScan(); }
function majPrixScan(i, v) { const p = scanResultat?.produits?.[i]; if (!p) return; const n = parseFloat(String(v).replace(',', '.')); if (n > 0) scanPrixVente[p.asin] = n; else delete scanPrixVente[p.asin]; majCalculsScan(); }
// « + Achat » : ouvre le formulaire de nouvel achat avec le produit et le prix saisis
function acheterDepuisScan(i) {
    const p = scanResultat?.produits?.[i]; if (!p) return;
    const code = scanResultat.code, cout = coutScanTtc(p);
    allerNouvelAchat();
    setTimeout(() => {
        const mettre = (id, v) => { const x = document.getElementById(id); if (x && v != null && v !== '') { x.value = v; x.dispatchEvent(new Event('input', { bubbles: true })); x.dispatchEvent(new Event('change', { bubbles: true })); } };
        if (/^\d{8,14}$/.test(code)) mettre('a-ean', code);
        mettre('a-asin', p.asin); mettre('a-nom', p.titre);
        if (cout > 0) mettre('a-prix-ttc', cout.toFixed(2));
        mettre('a-quantite', String(qteScan(p)));
        document.getElementById('a-quantite')?.focus();
    }, 150);
}
// ───────── Branchement dans les pages ─────────
function infosAmazonFiche(p) {
    const a = String(p.asin || '').toUpperCase();
    if (!a) return '';
    const b = bsrResume(a), st = stockageApiParAsin().get(a);
    const l = [];
    if (b) l.push(`Classement n° ${b.rang.toLocaleString('fr-FR')}${b.jours >= 5 && Math.abs(b.evo) > 0.2 ? ` <strong style="color:${b.evo > 0 ? 'var(--danger)' : 'var(--success)'}">${b.evo > 0 ? '↓ ralentit' : '↑ accélère'}</strong>` : ''}`);
    if (st && st.frais > 0) l.push(`stockage ${fmtEur(st.frais)}/mois${st.qte > 0 ? ` (${fmtEur(st.frais / st.qte)}/u)` : ''}`);
    // Keepa (relevé chaque nuit) : ventes du marché, Buy Box moyenne 90 jours, Amazon vendeur
    const k = rapportsPlus.keepa_stock?.donnees?.[a];
    const lk = [];
    if (k) {
        const marche = k.mois || k.baisses30;
        if (marche != null) lk.push(`marché ${k.mois ? k.mois + '+' : '≈ ' + marche} ventes/mois`);
        if (k.bb90) lk.push(`Buy Box moy. 90 j ${fmtEur(k.bb90)}`);
        if (k.amazon_vend) lk.push('<strong style="color:var(--danger)">Amazon vend aussi</strong>');
    }
    return (l.length ? `<div class="fiche-sous">${l.join(' · ')}</div>` : '') + (lk.length ? `<div class="fiche-sous" title="Keepa, relevé du ${escapeHtml(k.jour || '')}">${lk.join(' · ')}</div>` : '');
}
function afficherAmazonPlus(tab, entree = false) {
    const mettre = (id, html) => { const z = document.getElementById(id); if (z) z.innerHTML = html; };
    if (tab === 'retours') mettre('retours-raisons', blocRaisonsRetours());
    if (tab === 'tresorerie') mettre('tresorerie-amazon', blocArgentAmazon());
    if (tab === 'tva') mettre('tva-amazon', blocTvaAmazon());
    if (tab === 'recuperer') mettre('recuperer-auto', grandLivre?.auto ? `Pertes et dommages vérifiés automatiquement avec le grand livre Amazon (relevé du ${escapeHtml(grandLivre.auto)}) : plus besoin de le déposer.` : '');
    if (tab !== 'scan-achat' && typeof arreterCameraScanAchat === 'function' && scanAchatLecteur) arreterCameraScanAchat();
    if (tab === 'scan-achat' && document.getElementById('scan-panneau')?.classList.contains('ouvert')) fermerScanPanneau();
    if (tab === 'scan-achat') { const r = document.getElementById('scan-achat-roi'); if (r && !r.value) r.value = roiCibleScan(); afficherMemoScan(); }
    // La caméra ne s'ouvre seule qu'en arrivant sur la page, pas quand les données se rechargent après un scan
    if (tab === 'scan-achat' && entree) setTimeout(() => { if (window.matchMedia('(max-width: 768px)').matches && !(typeof modePanneau === 'function' && modePanneau())) demarrerCameraScanAchat(); else document.getElementById('scan-achat-code')?.focus(); }, 80);
}
// Virement échoué → alerte dans « À faire »
// Un virement échoué est reporté par Amazon en solde de départ de la période suivante (même devise) :
// réglé si cette période a été versée, sinon encore en attente.
function suiteEchec(x, g) {
    const suite = g.filter(y => y.devise === x.devise && String(y.debut || '') >= String(x.fin || '').slice(0, 10) && Math.abs((Number(y.solde_debut) || 0) - x.montant) < 0.02)
        .sort((a, b) => String(a.debut).localeCompare(String(b.debut)))[0];
    if (!suite) return 'inconnu';
    if (suite.statut === 'Open') return 'reporte';
    return /succe/i.test(suite.virement_statut || '') ? 'regle' : 'echoue';
}
function virementsEchoues() {
    const g = rapportPret('tresorerie')?.donnees || [];
    return g.filter(x => x.statut === 'Closed' && /fail/i.test(x.virement_statut || '') && suiteEchec(x, g) !== 'regle');
}

// ───────── Caméra du téléphone pour le scan avant achat ─────────
let scanAchatLecteur = null, scanAchatDernier = '', scanAchatPause = false;
async function basculerCameraScanAchat() { if (scanAchatLecteur) arreterCameraScanAchat(); else await demarrerCameraScanAchat(); }
async function demarrerCameraScanAchat() {
    if (typeof ZXing === 'undefined') { toastError('Scanner non disponible', 'Rechargez la page.'); return; }
    if (typeof stopAllScanners === 'function') stopAllScanners('scan-achat');
    const zone = document.getElementById('scan-achat-camera'), btn = document.getElementById('scan-achat-camera-btn'), info = document.getElementById('scan-achat-camera-info');
    try {
        scanAchatLecteur = new ZXing.BrowserMultiFormatReader();
        zone.style.display = 'block'; btn.textContent = '✕ Fermer la caméra'; btn.setAttribute('aria-pressed', 'true');
        info.textContent = 'Visez le code-barres du produit';
        const cams = await scanAchatLecteur.listVideoInputDevices();
        const dos = cams.find(d => /back|arri[eè]re|environment|rear/i.test(d.label)) || cams[cams.length - 1] || cams[0];
        scanAchatLecteur.decodeFromVideoDevice(dos?.deviceId, 'scan-achat-video', async (res) => {
            if (!res || scanAchatPause) return;
            const code = res.getText();
            if (code === scanAchatDernier) return;          // même code que le précédent : on ignore
            scanAchatDernier = code; scanAchatPause = true;
            if (typeof playSound === 'function') playSound('ok');
            if (navigator.vibrate) navigator.vibrate(80);
            document.getElementById('scan-achat-code').value = code;
            info.textContent = 'Lu : ' + code + ' · recherche…';
            arreterCameraScanAchat();                        // on coupe la caméra pour lire le résultat
            await lancerScanAchat();
            document.getElementById('scan-achat-resultat')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            scanAchatPause = false;
        });
    } catch (e) {
        arreterCameraScanAchat();
        toastError('Caméra indisponible', /Permission|NotAllowed/i.test(e.name + e.message) ? "Autorisez l'accès à la caméra pour Stock Radar dans les réglages du navigateur." : e.message);
    }
}
function arreterCameraScanAchat() {
    if (scanAchatLecteur) { try { scanAchatLecteur.reset(); } catch (e) {} scanAchatLecteur = null; }
    // Coupe vraiment la caméra (voyant éteint), même si la bibliothèque a gardé le flux
    const v = document.getElementById('scan-achat-video');
    if (v && v.srcObject) { try { v.srcObject.getTracks().forEach(t => t.stop()); } catch (e) {} v.srcObject = null; }
    const zone = document.getElementById('scan-achat-camera'), btn = document.getElementById('scan-achat-camera-btn');
    if (zone) zone.style.display = 'none';
    if (btn) { btn.textContent = '📷 Caméra'; btn.setAttribute('aria-pressed', 'false'); }
}
// Nouveau scan : on accepte à nouveau le même code (ex. comparer deux fois le même produit)
document.addEventListener('click', e => { if (e.target?.id === 'scan-achat-camera-btn') scanAchatDernier = ''; }, true);

// ───────── Ventes : Keepa (marché entier) + mes propres ventes ─────────
function mesVentesAsin(asin) {
    const a = String(asin || '').toUpperCase(), ids = new Set(products.filter(p => String(p.asin || '').toUpperCase() === a).map(p => p.id));
    if (!ids.size) return null;
    const d30 = dateLocaleISO(new Date(Date.now() - 30 * 864e5)), d90 = dateLocaleISO(new Date(Date.now() - 90 * 864e5));
    let n30 = 0, n90 = 0;
    ventes.forEach(v => { if (!ids.has(v.produit_id)) return; const d = String(v.date_vente || ''); const q = v.quantite || 1; if (d >= d90) n90 += q; if (d >= d30) n30 += q; });
    return { n30, n90 };
}
function blocVentesScan(p) {
    const k = p.keepa || {}, moi = mesVentesAsin(p.asin);
    const nf = (n) => Number(n).toLocaleString('fr-FR');
    const lignes = [];
    if (k.erreur === 'cle_absente') lignes.push('<dt>Keepa</dt><dd class="kpi-sous">clé API à ajouter</dd>');
    else if (k.erreur) lignes.push(`<dt>Keepa</dt><dd class="kpi-sous">${escapeHtml(k.erreur)}</dd>`);
    else {
        // Marché entier : « X+ achetés » d'Amazon, sinon les baisses de classement (≈ 1 vente chacune, minimum)
        const mois = k.mois || null, baisses = k.baisses30;
        const marche = mois || baisses;
        if (marche != null) lignes.push(`<dt>Ventes / mois</dt><dd><strong>${mois ? nf(mois) + '+' : '≈ ' + nf(baisses)}</strong> <span class="kpi-sous">${mois ? "selon Amazon" : 'baisses de classement'}</span></dd>`);
        if (k.baisses90 != null) lignes.push(`<dt>Sur 90 jours</dt><dd>≈ ${nf(k.baisses90)} <span class="kpi-sous">(${nf(Math.round(k.baisses90 / 3))}/mois)</span></dd>`);
        // Votre part : ventes du marché ÷ vendeurs FBA (+1 pour vous si vous n'y êtes pas)
        const fba = (p.nb_fba || 0) + (p.deja_vendeur ? 0 : 1);
        if (marche != null && fba > 0) lignes.push(`<dt>Votre part</dt><dd><strong>≈ ${nf(Math.max(0, Math.round(marche / fba)))}</strong>/mois <span class="kpi-sous">à ${fba} vendeur(s) FBA${k.amazon_vend ? ', Amazon vend aussi' : ''}</span></dd>`);
        if (k.rang90) lignes.push(`<dt>Classement moyen 90 j</dt><dd>n° ${nf(Math.round(k.rang90))}</dd>`);
        if (k.bb90) lignes.push(`<dt>Buy Box moyenne 90 j</dt><dd>${fmtEur(k.bb90)}${k.bb_min90 ? ` <span class="kpi-sous">(plus bas ${fmtEur(k.bb_min90)})</span>` : ''}</dd>`);
        if (!lignes.length) lignes.push('<dt>Keepa</dt><dd class="kpi-sous">pas de données</dd>');
    }
    if (moi) lignes.push(`<dt>Mes ventes</dt><dd><strong>${moi.n30}</strong> en 30 j · ${moi.n90} en 90 j</dd>`);
    return `<div class="fiche-bloc"><div class="fiche-titre">Ventes</div><dl class="fiche-dl">${lignes.join('')}</dl>${k.amazon_vend ? '<div class="fiche-sous" style="color:var(--warning,#b45309)">⚠ Amazon est vendeur sur ce produit</div>' : ''}</div>`;
}

// ───────── Analyse d'un fichier fournisseur (liste d'EAN / ASIN avec les prix) ─────────
let lotFichier = null;          // { lignes: tableau brut, entete: index de la ligne d'en-tête, colonnes: [noms] }
let lotResultats = [], lotEnCours = false, lotStop = false;
const PAYS_LOT_LIB = { FR: ['France', 'fr'], DE: ['Allemagne', 'de'], ES: ['Espagne', 'es'], IT: ['Italie', 'it'] };
const paysLot = () => (PAYS_LOT_LIB[analyseCourante?.options?.pays] ? analyseCourante.options.pays : 'FR');
const nombreLot = (v) => { if (typeof v === 'number') return v; const n = parseFloat(String(v ?? '').replace(/\s|€|eur/gi, '').replace(',', '.')); return isFinite(n) ? n : NaN; };
const codeLot = (v) => { const c = String(v ?? '').trim().toUpperCase().replace(/[^0-9A-Z]/g, ''); return /^B0[A-Z0-9]{8}$/.test(c) || /^\d{8,14}$/.test(c) ? c : ''; };
async function chargerFichierLot(input) {
    const f = input.files && input.files[0]; if (!f) return;
    const z = document.getElementById('scan-lot-reglages');
    try {
        const octets = new Uint8Array(await f.arrayBuffer());
        let wb;
        if (/\.(csv|txt)$/i.test(f.name)) {
            // CSV : accents (UTF-8, sinon Windows) et virgules décimales gardés tels quels
            let texte; try { texte = new TextDecoder('utf-8', { fatal: true }).decode(octets); } catch (e) { texte = new TextDecoder('windows-1252').decode(octets); }
            wb = XLSX.read(texte, { type: 'string', raw: true });
        } else wb = XLSX.read(octets, { type: 'array' });
        const lignes = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '', raw: true }).filter(l => l.some(c => String(c).trim() !== ''));
        if (!lignes.length) throw new Error('fichier vide');
        // Ligne d'en-tête : la première des 15 qui contient un mot « code » et qui est surtout du texte
        let entete = lignes.slice(0, 15).findIndex(l => l.some(c => /ean|gtin|barcode|code.?barre|upc|asin/i.test(String(c))) && l.filter(c => typeof c === 'string' && c.trim()).length >= 2);
        const donnees = lignes.slice(entete + 1), nbCol = Math.max(...lignes.slice(0, 50).map(l => l.length));
        const colonnes = Array.from({ length: nbCol }, (_, i) => entete >= 0 && String(lignes[entete][i] || '').trim() ? String(lignes[entete][i]).trim() : 'Colonne ' + XLSX.utils.encode_col(i));
        const ech = donnees.slice(0, 200), taux = (i, test) => ech.filter(l => test(l[i])).length / Math.max(1, ech.length);
        const meilleur = (score) => { let b = -1, s = 0; for (let i = 0; i < nbCol; i++) { const x = score(i); if (x > s) { s = x; b = i; } } return b; };
        const cCode = meilleur(i => taux(i, v => !!codeLot(v)) + (/ean|gtin|barcode|code.?barre|asin|upc/i.test(colonnes[i]) ? 0.3 : 0));
        const cPrix = meilleur(i => i === cCode ? 0 : (taux(i, v => nombreLot(v) > 0 && nombreLot(v) < 5000 && !codeLot(v)) > 0.5 ? 0.3 : 0) + (/prix|price|tarif|cost|co[uû]t|net|p\.?a\.?\b|ht\b|unit/i.test(colonnes[i]) ? 0.6 : 0) - (/public|pvc|rrp|conseill|retail|msrp|stock|qt|quant|colis|pcb/i.test(colonnes[i]) ? 0.7 : 0));
        const cQte = meilleur(i => i === cCode || i === cPrix ? 0 : (/stock|qt[ée]|quant|dispo/i.test(colonnes[i]) ? 1 : 0));
        lotFichier = { lignes: donnees, colonnes, nom: f.name };
        const sel = (id, lib, choisi, vide) => `<label>${lib} <select id="${id}" class="search-input">${vide ? '<option value="-1">—</option>' : ''}${colonnes.map((c, i) => `<option value="${i}"${i === choisi ? ' selected' : ''}>${escapeHtml(c.slice(0, 30))}</option>`).join('')}</select></label>`;
        z.innerHTML = `<div class="scan-lot-form">${sel('scan-lot-col-code', 'Code (EAN / ASIN)', cCode)}${sel('scan-lot-col-prix', 'Prix d\'achat', cPrix)}${sel('scan-lot-col-qte', 'Quantité dispo', cQte, true)}
            <label>Rentable si <select id="scan-lot-critere" class="search-input" title="Critère pour qu'un produit soit jugé rentable"><option value="roi">ROI</option><option value="marge">Marge</option><option value="les2">ROI et marge</option></select></label>
            <label>ROI min. <input type="number" id="scan-lot-roimin" class="search-input" min="0" step="1" value="${roiCibleScan()}" style="width:64px"> %</label>
            <label>Marge min. <input type="number" id="scan-lot-margemin" class="search-input" min="0" step="1" value="15" style="width:64px"> %</label>
            <label>Pays <select id="scan-lot-pays" class="search-input" title="Place de marché Amazon où chercher les offres, les frais et les ventes">${Object.entries(PAYS_LOT_LIB).map(([c, [n]]) => `<option value="${c}">${n}</option>`).join('')}</select></label>
            <label>Prix <select id="scan-lot-ht" class="search-input"><option value="ht">HT</option><option value="ttc">TTC</option></select></label>
            <label>Remise <input type="text" id="scan-lot-remise" class="search-input" inputmode="decimal" placeholder="0" style="width:60px;"> %</label>
            <label title="Keepa n'est interrogé que pour les produits rentables ou à surveiller : 1 jeton chacun"><input type="checkbox" id="scan-lot-keepa" checked> Ventes estimées (Keepa)</label>
            <label title="Ajoute 2 jetons Keepa par produit rentable (3 au total avec les ventes)"><input type="checkbox" id="scan-lot-bb"> Buy Box moyenne 90 j</label>
            <button type="button" class="scan-button" onclick="analyserFichierLot()">Analyser ${donnees.length} ligne(s)</button></div>
            <p class="kpi-sous">${escapeHtml(f.name)} · ${donnees.length} lignes · environ ${Math.max(1, Math.ceil(donnees.length / 20 * 14 / 60))} min (Amazon limite la vitesse : 20 produits toutes les 12 secondes)</p>`;
    } catch (e) { z.innerHTML = `<p class="kpi-sous" style="color:var(--danger)">Fichier illisible : ${escapeHtml(e.message)}</p>`; }
    input.value = '';
}
async function analyserFichierLot() {
    if (lotEnCours || !lotFichier) return;
    const val = (id) => document.getElementById(id);
    const cCode = +val('scan-lot-col-code').value, cPrix = +val('scan-lot-col-prix').value, cQte = +val('scan-lot-col-qte').value;
    const ht = val('scan-lot-ht').value === 'ht', remise = Math.min(95, Math.max(0, nombreLot(val('scan-lot-remise').value) || 0)), avecKeepa = val('scan-lot-keepa').checked, avecBB = avecKeepa && !!document.getElementById('scan-lot-bb')?.checked, pays = val('scan-lot-pays')?.value || 'FR', critere = val('scan-lot-critere')?.value || 'roi', roiMin = parseFloat(val('scan-lot-roimin')?.value) || roiCibleScan(), margeMin = parseFloat(val('scan-lot-margemin')?.value) || 15;
    const ta = (typeof tauxTvaAchat === 'function' ? tauxTvaAchat() : 20) / 100;
    const vus = new Map();
    lotFichier.lignes.forEach(l => {
        const code = codeLot(l[cCode]), prix = nombreLot(l[cPrix]);
        if (!code || !(prix > 0) || vus.has(code)) return;
        vus.set(code, { code, saisi: prix, cout: prix * (ht ? 1 + ta : 1) * (1 - remise / 100), dispo: cQte >= 0 ? nombreLot(l[cQte]) : NaN });
    });
    const liste = [...vus.values()].slice(0, 12000);
    const z = document.getElementById('scan-lot-resultat');
    if (!liste.length) { z.innerHTML = '<p class="kpi-sous" style="color:var(--danger)">Aucune ligne avec un code valide et un prix. Vérifiez les colonnes choisies.</p>'; return; }
    z.scrollIntoView({ behavior: 'smooth', block: 'start' });
    await lancerAnalyseLot({ nom: lotFichier.nom || 'fichier', liste, options: { ht, remise, keepa: avecKeepa, bb: avecBB, pays, critere, roiMin, margeMin }, avecKeepa, avecBB, reprise: false });
}
// Lance (ou reprend) l'analyse d'une liste de codes. Chaque paquet de 100 lignes est sauvegardé dans la base au fur et à mesure.
async function lancerAnalyseLot(ctx) {
    const { liste, avecKeepa, avecBB } = ctx;
    const z = document.getElementById('scan-lot-resultat');
    lotEnCours = true; lotStop = false;
    if (!ctx.reprise) {
        lotResultats = [];
        analyseCourante = { id: null, nom: ctx.nom, options: ctx.options, keepa: {} };
        if (typeof creerAnalyse === 'function') analyseCourante.id = await creerAnalyse(ctx.nom, liste, ctx.options);
    }
    const id = analyseCourante?.id || null;
    const debut = Date.now();
    const sauver = async () => { if (id && lotResultats.length && typeof sauverLotAnalyse === 'function') { const n = Math.floor((lotResultats.length - 1) / TAILLE_LOT_SAUVE); await sauverLotAnalyse(id, n, lotResultats.slice(n * TAILLE_LOT_SAUVE), lotResultats.length); } };
    for (let i = lotResultats.length; i < liste.length && !lotStop; i += 20) {
        const tranche = liste.slice(i, i + 20), t0 = Date.now();
        const reste = Math.ceil((liste.length - i) / 20) * 13;
        z.innerHTML = `<div class="scan-lot-progres"><div style="width:${Math.round(i / liste.length * 100)}%"></div></div><p class="kpi-sous">${i} / ${liste.length} produits analysés · reste ≈ ${reste > 90 ? Math.ceil(reste / 60) + ' min' : reste + ' s'}${id ? ' · sauvegardé au fur et à mesure' : ''} · <a href="#" onclick="event.preventDefault();lotStop=true;">arrêter</a>${lotResultats.length ? ` · ${lotResultats.filter(x => x.verdict === 'ok').length} rentable(s) pour l'instant` : ''}</p>`;
        let data = null, erreur = '';
        for (let essai = 0; essai < 2 && !data; essai++) {
            const r = await sb.functions.invoke('spapi-plus?action=scan_lot&compte=' + compteAmazon(), { body: { codes: tranche.map(x => x.code), keepa: false, pays: paysLot() } });
            if (r.data && r.data.lignes) data = r.data; else { erreur = r.data?.erreur || r.error?.message || 'erreur'; await new Promise(ok => setTimeout(ok, 8000)); }
        }
        const parCode = new Map((data?.lignes || []).map(x => [x.code, x]));
        tranche.forEach(x => lotResultats.push(evaluerLigneLot({ ...x, ...(parCode.get(x.code) || { erreur: erreur || 'sans réponse' }) })));
        if (lotResultats.length % TAILLE_LOT_SAUVE === 0 || lotResultats.length >= liste.length) await sauver();
        const attente = 11500 - (Date.now() - t0);
        if (i + 20 < liste.length && !lotStop && attente > 0) await new Promise(ok => setTimeout(ok, attente));
    }
    await sauver();
    const duree1 = Math.round((Date.now() - debut) / 1000);
    afficherResultatsLot(duree1);
    const fini1 = lotResultats.length >= liste.length;
    if (typeof majAnalyse === 'function') await majAnalyse(id, { nb_faites: lotResultats.length, resume: resumeLot(), statut: lotStop ? 'interrompue' : (avecKeepa && fini1 ? 'phase_keepa' : 'terminee') });
    // 2e temps : Keepa (ventes, Buy Box moyenne) seulement pour les produits rentables ou à surveiller, pour économiser les jetons
    if (avecKeepa && !lotStop) await completerLotKeepa(avecBB);
    lotEnCours = false;
    afficherResultatsLot(Math.round((Date.now() - debut) / 1000));
    if (typeof majAnalyse === 'function') await majAnalyse(id, { resume: resumeLot(), ...(lotStop ? { statut: 'interrompue' } : { statut: 'terminee' }), keepa: analyseCourante?.keepa || {} });
    if (typeof chargerAnalyses === 'function') { await chargerAnalyses(); displayAnalysesFichiers(); }
}
function resumeLot() {
    const ok = lotResultats.filter(x => x.verdict === 'ok' && x.calc);
    return { ok: ok.length, alerte: lotResultats.filter(x => x.verdict === 'alerte').length, trouves: lotResultats.filter(x => x.asin).length,
        potentiel: Math.round(ok.reduce((t, x) => t + x.calc.benef * Math.max(1, Math.round(x.part ?? 1)), 0)) };
}
async function completerLotKeepa(avecBB) {
    const z = document.getElementById('scan-lot-resultat'); if (!z) return;
    let etat = document.getElementById('scan-lot-etat');
    if (!etat) { etat = document.createElement('p'); etat.id = 'scan-lot-etat'; etat.className = 'kpi-sous'; z.insertAdjacentElement('beforebegin', etat); }
    const cand = lotResultats.filter(x => x.asin && !x.keepa && (x.verdict === 'ok' || x.verdict === 'alerte') && x.calc).sort((a, b) => (b.calc.roi || 0) - (a.calc.roi || 0)).slice(0, 1500);
    if (!cand.length) { etat.textContent = ''; return; }
    const parAsin = new Map(); lotResultats.forEach((x, i) => { if (x.asin) parAsin.set(x.asin, [...(parAsin.get(x.asin) || []), i]); });
    const TAILLE = 40; let faits = 0, manque = 0;
    const attendre = (ms) => new Promise(ok => setTimeout(ok, ms));
    for (let i = 0; i < cand.length && !lotStop; i += TAILLE) {
        const lot = cand.slice(i, i + TAILLE).map(x => x.asin);
        let data = null;
        for (let essai = 0; essai < 40 && !data && !lotStop; essai++) {
            etat.innerHTML = `Ventes et Buy Box moyenne (Keepa) pour les ${cand.length} produits rentables ou à surveiller : ${faits} / ${cand.length} · <a href="#" onclick="event.preventDefault();lotStop=true;">arrêter</a>${essai ? ` · en attente de jetons Keepa (essai ${essai})` : ''}`;
            const r = await sb.functions.invoke('spapi-plus?action=keepa_lot&compte=' + compteAmazon(), { body: { asins: lot, bb: avecBB, pays: paysLot() } });
            if (r.data && r.data.donnees) data = r.data;
            else await attendre(Math.min(90000, Math.max(8000, (r.data?.attente_ms || 0) + 2000)));
        }
        if (!data) { manque = cand.length - faits; break; }
        lot.forEach(a => { const d = data.donnees[a]; if (d) { if (analyseCourante) (analyseCourante.keepa ||= {})[a] = d; (parAsin.get(a) || []).forEach(k => { lotResultats[k] = evaluerLigneLot({ ...lotResultats[k], keepa: d }); }); } });
        faits += lot.length;
        if (analyseCourante?.id && (faits / TAILLE >= 1) && Math.round(faits / TAILLE) % 3 === 0 && typeof majAnalyse === 'function') await majAnalyse(analyseCourante.id, { keepa: analyseCourante.keepa });
    }
    etat.textContent = manque ? `Keepa n'a pas pu répondre pour ${manque} produits (plus de jetons) : leurs ventes ne sont pas affichées. Relancez l'analyse plus tard pour les compléter.`
        : lotStop && faits < cand.length ? `Analyse Keepa arrêtée : ${faits} produits sur ${cand.length} ont leurs ventes.` : `Ventes et Buy Box moyenne récupérées pour ${faits} produits rentables ou à surveiller.`;
}
// Bénéfice, ROI et verdict d'une ligne du fichier (même calcul que la fiche de scan)
function evaluerLigneLot(x) {
    const o = analyseCourante?.options || {}, critere = o.critere || 'roi', roiMin = (o.roiMin ?? roiCibleScan()) / 100, margeMin = (o.margeMin ?? 15) / 100;
    const prix = x.buybox || x.prix_min_fba || 0;
    const P = paysLot(), c = x.asin && x.frais != null ? calculScan({ pays: { [P]: { frais: x.frais, frais_fba: x.frais_fba, frais_prix: x.frais_prix } } }, P, prix, x.cout) : null;
    const ventes = x.keepa ? (x.keepa.mois || x.keepa.baisses30) : null;
    const part = ventes != null ? ventes / ((x.nb_fba || 0) + (x.deja_vendeur ? 0 : 1)) : null;
    let verdict = 'neutre', raison = '';
    if (x.introuvable || !x.asin) { verdict = 'neutre'; raison = x.erreur || 'pas sur Amazon'; }
    else if (!c) { raison = 'pas de prix sur Amazon'; }
    else if (x.vente === 'restreint') { verdict = 'ko'; raison = 'autorisation nécessaire'; }
    else if (c.benef < 0) { verdict = 'ko'; raison = 'à perte'; }
    else if ((critere !== 'marge' && c.roi < roiMin) || (critere !== 'roi' && c.marge < margeMin)) {
        const mq = critere !== 'roi' && c.marge < margeMin, rq = critere !== 'marge' && c.roi < roiMin;
        verdict = (rq && c.roi < roiMin / 2) || (mq && c.marge < margeMin / 2) ? 'ko' : 'alerte';
        raison = rq && mq ? 'ROI et marge sous l\'objectif' : rq ? 'ROI sous l\'objectif' : 'marge sous l\'objectif'; }
    else if (x.buybox_amazon) { verdict = 'alerte'; raison = 'Amazon a la Buy Box'; }
    else if (ventes != null && ventes < 5) { verdict = 'alerte'; raison = 'peu de ventes'; }
    else { verdict = 'ok'; raison = x.amazon ? 'Amazon vend aussi' : ''; }
    return { ...x, prix, calc: c, ventes, part, verdict, raison };
}
function afficherResultatsLot(duree) {
    const z = document.getElementById('scan-lot-resultat'); if (!z) return;
    const eur = (n) => n == null || !isFinite(n) ? '—' : fmtEur(n), pc = (x) => isFinite(x) ? Math.round(x * 100) + ' %' : '—';
    const tri = document.getElementById('scan-lot-tri')?.value || 'roi', seulOk = document.getElementById('scan-lot-ok')?.checked ?? true;
    const ordre = { ok: 0, alerte: 1, ko: 2, neutre: 3 };
    const cle = { roi: x => -(x.calc?.roi ?? -9), benef: x => -(x.calc?.benef ?? -9e9), ventes: x => -(x.ventes ?? -1), total: x => -((x.calc?.benef ?? -9e9) * Math.max(0, x.part ?? 0)), verdict: x => ordre[x.verdict] }[tri];
    const lignes = lotResultats.filter(x => !seulOk || x.verdict === 'ok' || x.verdict === 'alerte').sort((a, b) => cle(a) - cle(b) || ordre[a.verdict] - ordre[b.verdict]);
    const trouves = lotResultats.filter(x => x.asin).length, ok = lotResultats.filter(x => x.verdict === 'ok'), al = lotResultats.filter(x => x.verdict === 'alerte').length;
    const potentiel = ok.reduce((t, x) => t + x.calc.benef * Math.max(1, Math.round(x.part ?? 1)), 0);
    const ico = { ok: '✅', alerte: '⚠️', ko: '❌', neutre: '—' };
    const gardesRadar = new Set(lireMemoScan('sr-scan-liste').map(y => y.asin));
    z.innerHTML = `<div class="scan-verdict ${ok.length ? 'ok' : 'neutre'}"><strong>${ok.length} produit(s) rentable(s) sur ${lotResultats.length}</strong>
            <span>Pays : <strong>${PAYS_LOT_LIB[paysLot()][0]}</strong> · ${trouves} trouvés sur Amazon · ${al} à surveiller${ok.length ? ` · bénéfice potentiel ≈ ${eur(potentiel)} par mois à votre part du marché` : ''}${duree ? ` · analysé en ${duree > 90 ? Math.round(duree / 60) + ' min' : duree + ' s'}` : ''}</span></div>
        <div class="scan-lot-form" style="margin-top:8px;">
            <label>Trier par <select id="scan-lot-tri" class="search-input" onchange="afficherResultatsLot()">${[['roi', 'ROI'], ['benef', 'Bénéfice / u'], ['total', 'Bénéfice / mois'], ['ventes', 'Ventes'], ['verdict', 'Verdict']].map(([v, l]) => `<option value="${v}"${v === tri ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
            <label><input type="checkbox" id="scan-lot-ok" ${seulOk ? 'checked' : ''} onchange="afficherResultatsLot()"> Masquer les ❌ et introuvables</label>
            <button type="button" class="scan-button export" onclick="exporterLot()">Exporter (Excel)</button>
            <button type="button" class="scan-button export" onclick="garderRentablesLot()">☆ Garder les ✅</button></div>
        <div style="overflow-x:auto;"><table class="scan-sa-table scan-lot-table"><thead><tr><th class="lot-radar-h" title="Radar : gardez les produits qui vous intéressent"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><path d="M12 12 19 5"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/></svg></th><th class="lot-prod">Produit</th><th>Achat TTC</th><th>Buy Box</th><th>Ventes / mois</th><th>Bénéf. / u</th><th>Prix max</th><th>Vendeurs</th><th class="lot-scan-h">Scan</th></tr></thead><tbody>
        ${lignes.slice(0, 500).map(x => { const titre = escapeHtml((x.titre || 'Introuvable').slice(0, 90)), bb90 = x.keepa?.bb90;
            const garde = x.asin && gardesRadar.has(x.asin);
            return `<tr class="v-${x.verdict}" onclick="ouvrirScanPanneau('${escapeHtml(x.asin || x.code)}', ${isFinite(x.cout) ? x.cout : 0}, this)" title="Ouvrir la fiche de scan sur la droite">
            <td class="lot-radar-c">${x.asin ? `<button type="button" class="btn-radar${garde ? ' on' : ''}" onclick="event.stopPropagation();radarLot('${escapeHtml(x.asin)}',this)" title="${garde ? 'Gardé dans « À acheter » (cliquer pour retirer)' : 'Garder ce produit dans « À acheter »'}"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><path d="M12 12 19 5"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/></svg></button>` : ''}</td>
            <th class="lot-prod"><span class="scan-lot-titre">${ico[x.verdict]} ${x.asin ? `<a class="lien-amazon-lot" href="https://www.amazon.${PAYS_LOT_LIB[paysLot()][1]}/dp/${encodeURIComponent(x.asin)}" target="_blank" rel="noopener" onclick="event.stopPropagation()" title="Ouvrir la fiche sur Amazon">${titre} ↗</a>` : titre}</span><small>${escapeHtml(x.code)}${x.asin && x.asin !== x.code ? ' · ' + escapeHtml(x.asin) : ''}${x.nb_fiches > 1 ? ` · ${x.nb_fiches} fiches` : ''}</small>${x.variations ? `<small class="lot-var">⚠ ${x.nb_variations ? x.nb_variations + ' variantes' : 'produit à variations'}</small>` : ''}${x.raison ? `<small>${escapeHtml(x.raison)}</small>` : ''}</th>
            <td>${eur(x.cout)}${isFinite(x.dispo) ? `<small>dispo ${x.dispo}</small>` : ''}</td>
            <td>${x.prix ? eur(x.prix) : '—'}${bb90 ? `<small>moy. 90 j ${eur(bb90)}</small>` : ''}</td>
            <td>${x.ventes != null ? '<b>' + (x.keepa.mois ? x.ventes + '+' : '≈ ' + x.ventes) + '</b>' + (x.part != null ? `<small>≈ ${Math.round(x.part)} pour vous</small>` : '') : '—'}</td>
            <td>${x.calc ? `<b class="${x.calc.benef >= 0 ? 'pos' : 'neg'}">${x.calc.benef >= 0 ? '+' : ''}${eur(x.calc.benef)}</b><small>ROI ${pc(x.calc.roi)}</small>` : '—'}</td>
            <td>${x.calc ? eur(x.calc.coutMax) : '—'}</td>
            <td>${x.nb_offres ?? '—'}${x.nb_fba != null ? `<small>${x.nb_fba} FBA${x.amazon ? ' + AMZ' : ''}</small>` : ''}</td>
            <td class="lot-scan-c"><button type="button" class="btn-scan-lot" onclick="event.stopPropagation();ouvrirScanPanneau('${escapeHtml(x.asin || x.code)}', ${isFinite(x.cout) ? x.cout : 0}, this.closest('tr'))" title="Scan avant achat : ouvrir la fiche sur la droite">🔍 Scan</button></td></tr>`; }).join('')}
        </tbody></table></div>${lignes.length > 500 ? `<p class="kpi-sous">500 premières lignes affichées sur ${lignes.length} : l'export Excel les contient toutes.</p>` : ''}`;
}
function exporterLot() {
    const a2 = (n) => n == null || !isFinite(n) ? '' : Math.round(n * 100) / 100;
    const lignes = lotResultats.map(x => ({ Code: x.code, ASIN: x.asin || '', Produit: x.titre || '', Marque: x.marque || '', Verdict: { ok: 'Acheter', alerte: 'À surveiller', ko: 'Non', neutre: '' }[x.verdict], Raison: x.raison || '',
        'Achat TTC': a2(x.cout), 'Buy Box': a2(x.prix), 'Bénéfice / u': a2(x.calc?.benef), 'ROI %': x.calc && isFinite(x.calc.roi) ? Math.round(x.calc.roi * 100) : '', 'Marge %': x.calc ? Math.round(x.calc.marge * 100) : '', 'Prix max TTC': a2(x.calc?.coutMax), 'Frais Amazon': a2(x.calc?.frais),
        'Ventes / mois': x.ventes ?? '', 'Buy Box moy. 90 j': a2(x.keepa?.bb90), Variantes: x.variations ? (x.nb_variations || 'oui') : '', 'Lien Amazon': x.asin ? 'https://www.amazon.' + PAYS_LOT_LIB[paysLot()][1] + '/dp/' + x.asin : '', Pays: PAYS_LOT_LIB[paysLot()][0], 'Ventes pour vous / mois': x.part != null ? Math.round(x.part) : '', Classement: x.rang ?? '', Catégorie: x.categorie || '', Vendeurs: x.nb_offres ?? '', 'Vendeurs FBA': x.nb_fba ?? '', 'Amazon vend': x.amazon ? 'oui' : '', Éligible: { autorise: 'oui', restreint: 'autorisation', inconnu: '?' }[x.vente] || '', 'Dispo fournisseur': isFinite(x.dispo) ? x.dispo : '' }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(lignes), 'Analyse');
    XLSX.writeFile(wb, 'Analyse ' + String(analyseCourante?.nom || lotFichier?.nom || 'fournisseur').replace(/\.[a-z]+$/i, '') + '.xlsx');
}
// Radar : garde (ou retire) un produit du fichier dans la liste « À acheter » du scan
function radarLot(asin, bouton) {
    const x = lotResultats.find(y => y.asin === asin); if (!x) return;
    const l = lireMemoScan('sr-scan-liste'), k = l.findIndex(y => y.asin === asin);
    if (k >= 0) l.splice(k, 1);
    else l.unshift({ code: x.code, asin: x.asin, titre: (x.titre || '').slice(0, 80), image: x.image, cout: x.cout != null ? Math.round(x.cout * 100) / 100 : null, qte: Math.max(1, Math.round((x.part ?? 1) * 1.5)), prix: x.prix || null, benef: x.calc ? Math.round(x.calc.benef * 100) / 100 : null, t: Date.now() });
    ecrireMemoScan('sr-scan-liste', l.slice(0, 100), true);
    if (bouton) { bouton.classList.toggle('on', k < 0); bouton.title = k < 0 ? 'Gardé dans « À acheter » (cliquer pour retirer)' : 'Garder ce produit dans « À acheter »'; }
    afficherMemoScan();
    toastInfo('Radar', k >= 0 ? 'Retiré de « À acheter »' : 'Gardé dans « À acheter » (page Scan avant achat)');
}
function garderRentablesLot() {
    const l = lireMemoScan('sr-scan-liste');
    let n = 0;
    lotResultats.filter(x => x.verdict === 'ok').forEach(x => {
        if (l.some(y => y.asin === x.asin)) return;
        l.unshift({ code: x.code, asin: x.asin, titre: (x.titre || '').slice(0, 80), image: x.image, cout: Math.round(x.cout * 100) / 100, qte: Math.max(1, Math.round((x.part ?? 1) * 1.5)), prix: x.prix, benef: Math.round(x.calc.benef * 100) / 100, t: Date.now() }); n++;
    });
    ecrireMemoScan('sr-scan-liste', l.slice(0, 100), true);
    afficherMemoScan(); afficherResultatsLot();
    toastInfo('Liste à acheter', n + ' produit(s) ajouté(s), avec 45 jours de ventes en quantité');
}
