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
    scanResultat = data; scanPrixVente = {};
    afficherScanAchat();
    inp.select();
}
// ───── Fiche de scan façon SellerAmp : infos rapides, calcul (prix max, seuil, bénéfice, ROI), historique, pays ─────
const PAYS_SCAN_NOMS = { FR: 'France', DE: 'Allemagne', ES: 'Espagne', IT: 'Italie' };
const TAXE_NUM_SCAN = { FR: 1.03, IT: 1.03, ES: 1.03, DE: 1 };       // taxe sur les services numériques ajoutée aux frais
let scanPrixVente = {};                                                // prix de vente saisi à la main, par ASIN
const roiCibleScan = () => parseFloat(typeof reglageRenta === 'function' ? reglageRenta('scan-roi', '30') : '30') || 30;
function coutScanTtc() {
    const v = parseFloat(String(document.getElementById('scan-achat-cout')?.value || '').replace(',', '.')) || 0;
    const ht = document.getElementById('scan-achat-cout-type')?.value === 'ht';
    const ta = (typeof tauxTvaAchat === 'function' ? tauxTvaAchat() : 20) / 100;
    return ht ? v * (1 + ta) : v;
}
// Bénéfice au prix p dans un pays : frais du barème Amazon (part fixe FBA + commission proportionnelle au prix)
function calculScan(p, pays, prix, cout) {
    const d = (p.pays || {})[pays] || (pays === 'FR' ? { frais: p.frais, frais_fba: p.frais_fba, frais_prix: p.frais_prix } : null);
    if (!d || d.frais == null || !(d.frais_prix > 0) || !(prix > 0)) return null;
    const fba = d.frais_fba || 0, taux = Math.max(0, (d.frais - fba) / d.frais_prix);
    const tvaOk = typeof tvaDansBenefice === 'function' && tvaDansBenefice();
    const ta = (typeof tauxTvaAchat === 'function' ? tauxTvaAchat() : 20) / 100;
    const tv = (typeof tauxTva === 'function' ? tauxTva(pays) : 20) / 100;
    const recup = typeof tvaFraisRecuperable === 'function' && tvaFraisRecuperable();
    const m = 1.2 * (TAXE_NUM_SCAN[pays] || 1);
    const ben = (px, c) => {
        const frais = (fba + taux * px) * m;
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
function afficherScanAchat() {
    const z = document.getElementById('scan-achat-resultat'), d = scanResultat;
    if (!z || !d) return;
    if (!d.trouves) { z.innerHTML = `<div class="emp-panneau"><strong>Aucun produit Amazon pour ${escapeHtml(d.code)}</strong><p class="kpi-sous">Vérifiez le code, ou cherchez-le avec l'ASIN.</p></div>`; return; }
    const nf = (n) => n == null ? '—' : Number(n).toLocaleString('fr-FR');
    const eur = (n) => n == null || !isFinite(n) ? '—' : fmtEur(n);
    z.innerHTML = d.produits.map((p, i) => {
        const k = p.keepa || {};
        const elig = p.vente === 'autorise' ? ['ok', 'Oui'] : p.vente === 'restreint' ? ['ko', 'Autorisation'] : ['neutre', 'Inconnu'];
        const alertes = (p.alertes || []).concat(k.amazon_vend && !(p.alertes || []).some(a => a.code === 'amazon') ? [{ code: 'amazon', texte: 'Amazon vend ce produit (Keepa)' }] : []);
        const lettres = { dangereux: 'D', piles: 'P', variation: 'V', amazon: 'A' };
        const ventes = k.mois || k.baisses30;
        const h = k.histo || null;
        const ligneHisto = (lib, serie, fmt) => serie && serie.some(v => v != null) ? `<tr><th>${lib}</th>${serie.map(v => `<td>${v == null ? '—' : fmt(v)}</td>`).join('')}</tr>` : '';
        const fr = (p.pays || {}).FR || {};
        const offres = (fr.offres || []).map(o => `<span class="scan-offre${o.bb ? ' bb' : ''}${o.m ? ' moi' : ''}" title="${o.bb ? 'Buy Box · ' : ''}${o.a ? 'Amazon · ' : ''}${o.m ? 'vous · ' : ''}${o.f ? 'FBA' : 'FBM'}">${eur(o.p)} <small>${o.a ? 'AMZ' : o.f ? 'FBA' : 'FBM'}</small></span>`).join('');
        return `<article class="scan-sa" data-i="${i}">
            <header class="scan-sa-tete">
                ${p.image ? `<img src="${escapeHtml(p.image.replace(/(\.[a-z]+)$/i, '._SL200_$1'))}" alt="">` : '<div class="fiche-img vide"></div>'}
                <div><h3>${escapeHtml(p.titre)}</h3>
                    <div class="kpi-sous">${p.marque ? escapeHtml(p.marque) + ' · ' : ''}${escapeHtml(p.categorie || '')}</div>
                    <div class="fiche-codes"><span class="code-copiable">${boutonCopier(p.asin, 'ASIN')}<span class="code-lib">ASIN</span><span>${escapeHtml(p.asin)}</span></span>${/^\d{8,14}$/.test(d.code) ? `<span class="code-copiable">${boutonCopier(d.code, 'EAN')}<span class="code-lib">EAN</span><span>${escapeHtml(d.code)}</span></span>` : ''}</div>
                    <div class="scan-sa-liens"><button type="button" onclick="openAmazon('${escapeHtml(p.asin)}')">Amazon</button><button type="button" onclick="openKeepa('${escapeHtml(p.asin)}')">Keepa</button><button type="button" onclick="window.open('https://www.google.com/search?q=${encodeURIComponent(d.code)}','_blank','noopener')">Google</button><button type="button" class="acheter" onclick="acheterDepuisScan(${i})">+ Achat</button></div>
                </div>
            </header>
            <div class="scan-sa-grille">
                <div class="c2 ${elig[0]}"><b>Éligible</b><span>${elig[1]}</span></div>
                <div class="${alertes.length ? 'alerte' : 'ok'}"><b>Alertes</b><span>${alertes.length ? alertes.map(a => `<i title="${escapeHtml(a.texte)}">${lettres[a.code] || '!'}</i>`).join('') : 'Aucune'}</span></div>
                <div class="${p.rang && p.rang < 50000 ? 'ok' : ''}"><b>BSR</b><span>${p.rang ? nf(p.rang) : '—'}</span></div>
                <div class="info"><b>Ventes est.</b><span>${ventes != null ? (k.mois ? nf(k.mois) + '+' : '≈ ' + nf(ventes)) + '/mois' : '—'}</span></div>
                <div class="info"><b>Prix max</b><span data-calc="coutmax">—</span><small>ROI ${roiCibleScan()} %</small></div>
                <div class="c3 saisie"><b>Prix d'achat</b><span><input type="text" inputmode="decimal" class="scan-sa-cout" placeholder="0,00" value="${escapeHtml(document.getElementById('scan-achat-cout')?.value || '')}" oninput="majCoutScan(this.value)" aria-label="Prix d'achat">
                    <select onchange="majCoutTypeScan(this.value)" aria-label="TTC ou HT"><option value="ttc">TTC</option><option value="ht"${document.getElementById('scan-achat-cout-type')?.value === 'ht' ? ' selected' : ''}>HT</option></select></span></div>
                <div class="c3 saisie"><b>Prix de vente</b><span><input type="text" inputmode="decimal" value="${prixVenteScan(p) ? String(prixVenteScan(p).toFixed(2)).replace('.', ',') : ''}" oninput="majPrixScan(${i}, this.value)" aria-label="Prix de vente"> <small>TTC</small></span></div>
                <div data-zone="benef"><b>Bénéfice</b><span data-calc="benef">—</span></div>
                <div data-zone="marge"><b>Marge</b><span data-calc="marge">—</span></div>
                <div data-zone="roi"><b>ROI</b><span data-calc="roi">—</span></div>
                <div class="c3 info"><b>Seuil de rentabilité</b><span data-calc="seuil">—</span><small data-calc="detail"></small></div>
            </div>
            ${alertes.length ? `<div class="scan-sa-alertes">${alertes.map(a => `<div>⚠ ${escapeHtml(a.texte)}</div>`).join('')}${(p.vente_detail || []).filter(x => x.message).map(x => `<div>${escapeHtml(x.message)}${x.lien ? ` · <a href="${escapeHtml(x.lien)}" target="_blank" rel="noopener">demander l'autorisation</a>` : ''}</div>`).join('')}</div>`
              : (p.vente_detail || []).filter(x => x.message).length ? `<div class="scan-sa-alertes">${p.vente_detail.filter(x => x.message).map(x => `<div>${escapeHtml(x.message)}${x.lien ? ` · <a href="${escapeHtml(x.lien)}" target="_blank" rel="noopener">demander l'autorisation</a>` : ''}</div>`).join('')}</div>` : ''}
            <details class="scan-sa-bloc" open><summary>Offres en France · ${nf(p.nb_offres)} vendeur(s) dont ${nf(p.nb_fba)} FBA${p.deja_vendeur ? ' · <strong>vous le vendez déjà</strong>' : ''}</summary>
                <dl class="fiche-dl"><dt>Buy Box</dt><dd><strong>${eur(p.buybox)}</strong>${p.buybox_fba != null ? ` <span class="kpi-sous">${fr.buybox_amazon ? 'Amazon' : p.buybox_fba ? 'FBA' : 'FBM'}</span>` : ''}</dd><dt>FBA le moins cher</dt><dd>${eur(p.prix_min_fba)}</dd><dt>FBM le moins cher</dt><dd>${eur(p.prix_min_fbm)}</dd></dl>
                ${offres ? `<div class="scan-offres">${offres}</div>` : ''}</details>
            ${p.keepa_graph ? `<details class="scan-sa-bloc" open><summary>Graphique Keepa</summary>
                <div class="scan-graph-jours">${[30, 90, 180, 365].map(j => `<button type="button" class="${j === 90 ? 'actif' : ''}" onclick="changerGraphKeepa(${i}, ${j}, this)">${j === 365 ? '1 an' : j + ' j'}</button>`).join('')}</div>
                <img class="scan-graph" src="${p.keepa_graph}" alt="Historique Keepa : Buy Box, Amazon, prix neuf et classement" onclick="openKeepa('${escapeHtml(p.asin)}')"></details>` : ''}
            ${h ? `<details class="scan-sa-bloc" open><summary>Classement et prix · Keepa</summary><div style="overflow-x:auto;"><table class="scan-sa-table"><thead><tr><th></th><th>Actuel</th><th>30 j</th><th>90 j</th><th>180 j</th></tr></thead><tbody>
                ${ligneHisto('BSR', h.rang, v => nf(Math.round(v)))}${ligneHisto('Buy Box', h.buybox, eur)}${ligneHisto('Amazon', h.amazon, eur)}${ligneHisto('FBA', h.fba, eur)}${ligneHisto('FBM', h.fbm, eur)}${ligneHisto('Vendeurs', h.vendeurs, nf)}
                ${k.baisses30 != null || k.baisses90 != null ? `<tr><th>Baisses BSR</th><td>—</td><td>${nf(k.baisses30)}</td><td>${nf(k.baisses90)}</td><td>${nf(k.baisses180)}</td></tr>` : ''}</tbody></table></div></details>` : ''}
            ${blocVentesScan(p)}
            <details class="scan-sa-bloc"><summary>Autres pays (au prix de la Buy Box locale)</summary><div style="overflow-x:auto;"><table class="scan-sa-table"><thead><tr><th></th><th>Buy Box</th><th>Vendeurs</th><th>Frais</th><th>Bénéfice</th><th>ROI</th></tr></thead><tbody data-calc="pays"></tbody></table></div></details>
        </article>`;
    }).join('') + (d.keepa_jetons != null ? `<p class="kpi-sous" style="margin-top:6px;">Jetons Keepa restants : ${nf(d.keepa_jetons)}</p>` : '');
    majCalculsScan();
}
// Mise à jour des seuls chiffres calculés (la saisie garde le curseur)
function majCalculsScan() {
    const d = scanResultat; if (!d || !d.produits) return;
    const cout = coutScanTtc();
    const pc = (x) => isFinite(x) ? Math.round(x * 100) + ' %' : '—';
    const eur = (n) => n == null || !isFinite(n) ? '—' : fmtEur(n);
    document.querySelectorAll('#scan-achat-resultat .scan-sa').forEach(el => {
        const p = d.produits[+el.dataset.i]; if (!p) return;
        const c = calculScan(p, 'FR', prixVenteScan(p), cout);
        const set = (k, v) => { const x = el.querySelector(`[data-calc="${k}"]`); if (x) x.innerHTML = v; };
        const zone = (k, cls) => { const x = el.querySelector(`[data-zone="${k}"]`); if (x) x.className = cls; };
        if (!c) { ['coutmax', 'benef', 'marge', 'roi', 'seuil'].forEach(k => set(k, '—')); set('detail', 'pas de prix de vente'); }
        else {
            set('coutmax', eur(c.coutMax));
            const avecCout = cout > 0, bon = c.benef >= 0;
            set('benef', avecCout ? (bon ? '+' : '') + eur(c.benef) : '—');
            set('marge', avecCout ? pc(c.marge) : '—');
            set('roi', avecCout ? pc(c.roi) : '—');
            set('seuil', c.seuil ? eur(c.seuil) : '—');
            set('detail', `frais ${eur(c.frais)}${c.tva ? ' · TVA ' + eur(c.tva) : ''}`);
            const etat = !avecCout ? '' : !bon ? 'ko' : c.roi >= roiCibleScan() / 100 ? 'ok' : 'alerte';
            ['benef', 'marge', 'roi'].forEach(k => zone(k, etat));
        }
        const lignes = Object.keys(PAYS_SCAN_NOMS).map(cp => {
            const x = (p.pays || {})[cp]; if (!x) return `<tr><th>${PAYS_SCAN_NOMS[cp]}</th><td colspan="5" class="kpi-sous">pas d'offre</td></tr>`;
            const r = calculScan(p, cp, x.buybox || x.prix_min_fba, cout);
            return `<tr><th>${PAYS_SCAN_NOMS[cp]}</th><td>${eur(x.buybox || x.prix_min_fba)}</td><td>${x.nb_offres ?? '—'}${x.amazon ? ' <small>+AMZ</small>' : ''}</td><td>${r ? eur(r.frais) : '—'}</td>
                <td>${r && cout > 0 ? `<strong style="color:${r.benef >= 0 ? 'var(--success)' : 'var(--danger)'}">${r.benef >= 0 ? '+' : ''}${eur(r.benef)}</strong>` : '—'}</td><td>${r && cout > 0 ? pc(r.roi) : '—'}</td></tr>`;
        }).join('');
        set('pays', lignes);
    });
}
async function changerGraphKeepa(i, jours, btn) {
    const p = scanResultat?.produits?.[i]; if (!p) return;
    const bloc = btn.closest('.scan-sa-bloc'), img = bloc.querySelector('img');
    bloc.querySelectorAll('.scan-graph-jours button').forEach(b => b.classList.toggle('actif', b === btn));
    img.style.opacity = '.4';
    const { data } = await sb.functions.invoke(`spapi-plus?action=keepa_graph&asin=${p.asin}&jours=${jours}&compte=${compteAmazon()}`, { method: 'GET' });
    if (data?.image) img.src = data.image;
    img.style.opacity = '1';
}
function majCoutScan(v) {
    const top = document.getElementById('scan-achat-cout'); if (top) top.value = v;
    document.querySelectorAll('#scan-achat-resultat .scan-sa-cout').forEach(x => { if (x !== document.activeElement) x.value = v; });
    majCalculsScan();
}
function majCoutTypeScan(v) { const s = document.getElementById('scan-achat-cout-type'); if (s) s.value = v; majCalculsScan(); }
function majPrixScan(i, v) { const p = scanResultat?.produits?.[i]; if (!p) return; const n = parseFloat(String(v).replace(',', '.')); if (n > 0) scanPrixVente[p.asin] = n; else delete scanPrixVente[p.asin]; majCalculsScan(); }
// « + Achat » : ouvre le formulaire de nouvel achat avec le produit et le prix saisis
function acheterDepuisScan(i) {
    const p = scanResultat?.produits?.[i]; if (!p) return;
    const code = scanResultat.code, cout = coutScanTtc();
    allerNouvelAchat();
    setTimeout(() => {
        const mettre = (id, v) => { const x = document.getElementById(id); if (x && v != null && v !== '') { x.value = v; x.dispatchEvent(new Event('input', { bubbles: true })); x.dispatchEvent(new Event('change', { bubbles: true })); } };
        if (/^\d{8,14}$/.test(code)) mettre('a-ean', code);
        mettre('a-asin', p.asin); mettre('a-nom', p.titre);
        if (cout > 0) mettre('a-prix-ttc', cout.toFixed(2));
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
function afficherAmazonPlus(tab) {
    const mettre = (id, html) => { const z = document.getElementById(id); if (z) z.innerHTML = html; };
    if (tab === 'retours') mettre('retours-raisons', blocRaisonsRetours());
    if (tab === 'tresorerie') mettre('tresorerie-amazon', blocArgentAmazon());
    if (tab === 'tva') mettre('tva-amazon', blocTvaAmazon());
    if (tab === 'recuperer') mettre('recuperer-auto', grandLivre?.auto ? `Pertes et dommages vérifiés automatiquement avec le grand livre Amazon (relevé du ${escapeHtml(grandLivre.auto)}) : plus besoin de le déposer.` : '');
    if (tab !== 'scan-achat' && typeof arreterCameraScanAchat === 'function') arreterCameraScanAchat();
    if (tab === 'scan-achat') { const r = document.getElementById('scan-achat-roi'); if (r && !r.value) r.value = roiCibleScan(); }
    if (tab === 'scan-achat') setTimeout(() => { if (window.matchMedia('(max-width: 768px)').matches && !(typeof modePanneau === 'function' && modePanneau())) demarrerCameraScanAchat(); else document.getElementById('scan-achat-code')?.focus(); }, 80);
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
            document.getElementById('scan-achat-cout')?.focus();
            scanAchatPause = false;
        });
    } catch (e) {
        arreterCameraScanAchat();
        toastError('Caméra indisponible', /Permission|NotAllowed/i.test(e.name + e.message) ? "Autorisez l'accès à la caméra pour Stock Radar dans les réglages du navigateur." : e.message);
    }
}
function arreterCameraScanAchat() {
    if (scanAchatLecteur) { try { scanAchatLecteur.reset(); } catch (e) {} scanAchatLecteur = null; }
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
