// ═══════════════════════════════════════════════════════════════════
// STOCK RADAR — Pilotage
//  1. Santé des données : tout ce qui fausse les chiffres, avec un bouton pour corriger.
//  2. Alias de codes : un ASIN ou un SKU Amazon rattaché une fois pour toutes à une fiche (par l'EAN).
//  3. Décisions : racheter, garder, baisser le prix, liquider ou arrêter, produit par produit.
//  4. Alerte « bientôt en rupture » dans « À faire ».
//  6. Trésorerie : stock immobilisé, factures à payer, prochain versement Amazon estimé.
// (5. TVA sur achats : app-tva.js ; 7. tournée des frais de la semaine : extension + « À faire ».)
// ═══════════════════════════════════════════════════════════════════

// ───────── 2. Alias de codes ─────────
let aliasProduits = [], aliasTableAbsente = false;
async function loadAlias() {
    const uid = getUserFilter();
    let q = sb.from('alias_produits').select('*').limit(5000);
    if (uid) q = q.eq('user_id', uid);
    const { data, error } = await q;
    if (error) { aliasTableAbsente = true; aliasProduits = []; return; }
    aliasTableAbsente = false; aliasProduits = data || [];
}
function aliasVersEan(code) {
    const c = String(code || '').trim().toUpperCase();
    if (!c) return '';
    const a = aliasProduits.find(x => String(x.code).toUpperCase() === c);
    return a ? a.ean : '';
}
async function ajouterAlias(code, ean, nom) {
    if (aliasTableAbsente) { toastWarning('Migration à exécuter', 'Exécutez migration-pilotage.sql dans Supabase.'); return false; }
    const { error } = await sb.from('alias_produits').upsert([{ user_id: getEffectiveUserId(), code: String(code).trim().toUpperCase(), ean, nom: nom || '' }], { onConflict: 'user_id,code' });
    if (error) { toastError('Alias non enregistré', error.message); return false; }
    await loadAlias();
    return true;
}

// ───────── 1. Santé des données ─────────
const RE_ASIN_OK = /^B0[A-Z0-9]{8}$/i, RE_ISBN10 = /^\d{9}[\dX]$/;
function asinValide(a) { return RE_ASIN_OK.test(a || '') || RE_ISBN10.test(a || ''); }

function inconnusSynchro() {
    // Lignes de commandes Amazon dont le produit n'a aucune fiche, d'après les dernières synchros
    const m = new Map();
    (typeof synchroLog !== 'undefined' ? synchroLog : []).forEach(s => {
        const L = s.details && s.details.commandes && s.details.commandes.introuvables;
        (L || []).forEach(x => {
            const o = typeof x === 'string' ? { asin: x } : x;
            const code = String(o.asin || o.sku || '').toUpperCase(); if (!code) return;
            if (aliasVersEan(code) || products.some(p => String(p.asin || '').toUpperCase() === code)) return;   // déjà réglé
            if (!m.has(code)) m.set(code, { code, nom: o.nom || '', sku: o.sku || '', qte: 0, derniere: '' });
            const y = m.get(code); if (o.nom && !y.nom) y.nom = o.nom;
            y.qte += o.qte || 1; if ((o.date || '') > y.derniere) y.derniere = o.date || '';
        });
    });
    return [...m.values()];
}

function diagnosticSante() {
    const actifs = products.filter(p => !p.vendu && (p.quantite || 0) > 0);
    const sansCout = new Map();
    ventes.forEach(v => {
        if ((v.prix_achat_unitaire || 0) > 0) return;
        const cle = v.produit_id ? 'P' + v.produit_id : 'N' + (v.produit_ean || v.produit_nom || '?');
        if (!sansCout.has(cle)) sansCout.set(cle, { cle, produit_id: v.produit_id, ean: v.produit_ean || '', nom: v.produit_nom || '', ventes: [], ca: 0 });
        const x = sansCout.get(cle); x.ventes.push(v); x.ca += v.prix_total || 0;
    });
    const orphelines = new Map();
    ventes.forEach(v => {
        if (v.produit_id) return;
        const cle = v.produit_ean || v.produit_nom || '?';
        if (!orphelines.has(cle)) orphelines.set(cle, { cle, ean: v.produit_ean || '', nom: v.produit_nom || '', ventes: [] });
        orphelines.get(cle).ventes.push(v);
    });
    const asinInvalides = actifs.filter(p => p.asin && !asinValide(p.asin));
    const sansAsin = actifs.filter(p => !p.asin && ((p.qte_fba || 0) + (p.qte_fbm || 0)) > 0);
    const doublons = [];
    const parCle = new Map();
    actifs.forEach(p => {
        const k = [p.ean, String(p.date_ajout || '').slice(0, 10), Number(p.prix_achat || 0).toFixed(2), p.etat_stock || ''].join('|');
        if (!parCle.has(k)) parCle.set(k, []);
        parCle.get(k).push(p);
    });
    parCle.forEach(l => { if (l.length > 1) doublons.push(l); });
    const der = (typeof synchroLog !== 'undefined' ? synchroLog : []).find(s => s.details && s.details.inventaire && !s.details.inventaire.erreur);
    const aVerifier = der ? (der.details.inventaire.aVerifierListe || []) : [];
    const inconnus = inconnusSynchro();
    const ventes90 = ventes.filter(v => String(v.date_vente || '') >= ilYA(90));
    const fiables = ventes90.filter(v => v.produit_id && (v.prix_achat_unitaire || 0) > 0).length;
    return {
        inconnus, sansCout: [...sansCout.values()].sort((a, b) => b.ca - a.ca), orphelines: [...orphelines.values()].sort((a, b) => b.ventes.length - a.ventes.length),
        asinInvalides, sansAsin, doublons, aVerifier,
        score: ventes90.length ? Math.round(fiables / ventes90.length * 100) : 100,
    };
}

function nbProblemesSante(d) {
    d = d || diagnosticSante();
    return d.inconnus.length + d.sansCout.length + d.asinInvalides.length + d.doublons.length + d.aVerifier.length;
}

function displaySante() {
    const c = document.getElementById('sante-container');
    if (!c) return;
    const d = diagnosticSante();
    const nomFiche = (p) => `<a href="#" onclick="event.preventDefault();openProductModal(${p.id})">${escapeHtml(p.nom || '-')}</a>`;
    const bloc = (titre, aide, n, contenu) => `<details class="sante-bloc" ${n ? 'open' : ''}><summary><strong>${titre}</strong> <span class="pill ${n ? 'pill-danger' : 'pill-ok'}">${n || 'OK'}</span></summary><p class="sous-prix" style="margin:6px 0 10px;">${aide}</p>${n ? contenu : ''}</details>`;
    const tab = (entetes, lignes) => `<div class="products-table" style="max-height:420px;overflow-y:auto;"><table class="achats-table"><thead><tr>${entetes.map(e => `<th${e[1] ? ' class="num"' : ''}>${e[0]}</th>`).join('')}</tr></thead><tbody>${lignes.join('')}</tbody></table></div>`;

    let h = `<div class="retours-bilan">
        <div><span>Fiabilité des chiffres (90 j)</span><strong style="color:${d.score >= 97 ? 'var(--success)' : d.score >= 90 ? 'var(--warning, #b36b00)' : 'var(--danger)'};">${d.score} %</strong><small>des ventes ont leur fiche et leur coût</small></div>
        <div><span>Problèmes à régler</span><strong>${nbProblemesSante(d)}</strong><small>voir ci-dessous</small></div>
        <div><span>Codes rattachés</span><strong>${aliasProduits.length}</strong><small>ASIN / SKU reliés à une fiche</small></div>
    </div>`;

    h += bloc('Produits vendus sur Amazon sans fiche', 'Ces ventes n\'ont pas pu être importées : aucun produit de Stock Radar n\'a cet ASIN. Reliez le code à la bonne fiche (les ventes des 3 derniers jours seront importées à la prochaine synchro), ou créez la fiche.', d.inconnus.length,
        tab([['Code Amazon'], ['Produit'], ['Unités', 1], ['']], d.inconnus.map(x => `<tr style="cursor:default;"><td><code>${escapeHtml(x.code)}</code>${x.sku ? `<div class="sous-prix">SKU ${escapeHtml(x.sku)}</div>` : ''}</td><td>${escapeHtml(x.nom || '–')}</td><td class="num">${x.qte}</td>
            <td style="white-space:nowrap;"><button type="button" class="scan-button export" onclick="ouvrirLienCode('${escapeHtml(x.code)}', '${escapeHtml((x.nom || '').replace(/'/g, ' '))}')">Relier à une fiche</button> <button type="button" class="scan-button export" onclick="creerFicheDepuisCode('${escapeHtml(x.code)}', '${escapeHtml((x.nom || '').replace(/'/g, ' '))}')">Créer la fiche</button></td></tr>`)));

    h += bloc('Ventes sans prix d\'achat', 'Leur bénéfice est faux tant que le coût n\'est pas saisi. Le coût saisi est appliqué à toutes les ventes du produit listées ici.', d.sansCout.length,
        tab([['Produit'], ['Ventes', 1], ['CA', 1], ['Coût unitaire']], d.sansCout.slice(0, 100).map((x, i) => `<tr style="cursor:default;"><td>${x.produit_id && products.find(p => p.id === x.produit_id) ? nomFiche(products.find(p => p.id === x.produit_id)) : escapeHtml(x.nom || x.ean || '?')}</td><td class="num">${x.ventes.length}</td><td class="num">${fmtEur(x.ca)}</td>
            <td style="white-space:nowrap;"><input type="number" step="0.01" min="0" id="sante-cout-${i}" style="width:90px;" aria-label="Coût unitaire"> <button type="button" class="scan-button export" onclick="appliquerCoutVentes(${i})">Appliquer</button></td></tr>`)));

    h += bloc('Écarts de stock FBA à vérifier', 'Stock Radar compte du stock chez Amazon, mais Amazon n\'en a aucun et aucune vente n\'est enregistrée : souvent un mauvais ASIN sur la fiche, ou un envoi jamais fait.', d.aVerifier.length,
        tab([['Produit'], ['Stock Radar', 1], ['']], d.aVerifier.map(x => { const p = products.find(q => String(q.asin || '').toUpperCase() === x.asin && !q.vendu); return `<tr style="cursor:default;"><td>${p ? nomFiche(p) : escapeHtml(x.nom || '')}<div class="sous-prix">ASIN ${escapeHtml(x.asin)}</div></td><td class="num">${x.sr}</td><td style="white-space:nowrap;"><button type="button" class="scan-button export" onclick="viderFbaAsin('${escapeHtml(x.asin)}')">Mettre le FBA à 0</button></td></tr>`; })));

    h += bloc('Fiches avec un ASIN invalide', 'Souvent l\'EAN mis à la place de l\'ASIN : les ventes Amazon ne s\'y rattachent pas. Ouvrez la fiche et corrigez l\'ASIN.', d.asinInvalides.length,
        tab([['Produit'], ['EAN'], ['ASIN saisi'], ['Stock', 1]], d.asinInvalides.map(p => `<tr style="cursor:default;"><td>${nomFiche(p)}</td><td>${escapeHtml(p.ean || '')}</td><td><code>${escapeHtml(p.asin)}</code></td><td class="num">${p.quantite || 0}</td></tr>`)));

    h += bloc('Fiches en double probable', 'Même EAN, même prix d\'achat, ajoutées le même jour : probablement une réception saisie deux fois. Vérifiez et supprimez celle en trop.', d.doublons.length,
        tab([['Produit'], ['Fiches']], d.doublons.map(l => `<tr style="cursor:default;"><td>${escapeHtml(l[0].nom || '')}<div class="sous-prix">EAN ${escapeHtml(l[0].ean || '')} · ${fmtEur(l[0].prix_achat || 0)}</div></td><td>${l.map(p => `<a href="#" onclick="event.preventDefault();openProductModal(${p.id})">#${p.id} (${p.quantite} u.)</a>`).join(' · ')}</td></tr>`)));

    h += bloc('Fiches en stock Amazon sans ASIN', 'Sans ASIN, ni les ventes ni le recalage ne trouvent ces fiches.', d.sansAsin.length,
        tab([['Produit'], ['EAN'], ['FBA', 1], ['FBM', 1]], d.sansAsin.map(p => `<tr style="cursor:default;"><td>${nomFiche(p)}</td><td>${escapeHtml(p.ean || '')}</td><td class="num">${p.qte_fba || 0}</td><td class="num">${p.qte_fbm || 0}</td></tr>`)));

    if (d.orphelines.length) h += `<p class="sous-prix" style="margin-top:14px;">${d.orphelines.reduce((s, x) => s + x.ventes.length, 0)} vente(s) passée(s) ne sont reliées à aucune fiche (produits supprimés ou jamais saisis) : elles comptent dans le chiffre d'affaires mais pas dans les statistiques par produit.</p>`;
    c.innerHTML = h;
    window.__santeSansCout = d.sansCout;
}

async function appliquerCoutVentes(i) {
    const x = (window.__santeSansCout || [])[i];
    const c = parseFloat(String(document.getElementById('sante-cout-' + i)?.value || '').replace(',', '.'));
    if (!x || !(c > 0)) return toastWarning('Coût manquant', 'Saisissez un coût unitaire supérieur à 0.');
    let ok = 0;
    for (const v of x.ventes) {
        const q = v.quantite || 1;
        const benefice = +((v.prix_total || 0) - c * q - (v.frais || 0)).toFixed(2);
        const { error } = await sb.from('ventes').update({ prix_achat_unitaire: c, benefice }).eq('id', v.id);
        if (!error) { v.prix_achat_unitaire = c; v.benefice = benefice; ok++; }
    }
    toastSuccess('Coût enregistré', `${ok} vente(s) mises à jour.`);
    displaySante(); updateDashboard();
}

// Relier un code Amazon (ASIN ou SKU) à une fiche existante
function ouvrirLienCode(code, nom) {
    let m = document.getElementById('sr-lien-code');
    if (m) m.remove();
    m = document.createElement('div');
    m.id = 'sr-lien-code';
    m.className = 'modal'; m.style.display = 'flex';
    m.innerHTML = `<div class="modal-content" style="max-width:620px;" role="dialog" aria-modal="true" aria-labelledby="lien-titre">
        <span class="close-modal" role="button" aria-label="Fermer" onclick="document.getElementById('sr-lien-code').remove()">&times;</span>
        <h2 id="lien-titre" style="font-size:17px;">Relier ${escapeHtml(code)} à une fiche</h2>
        <p class="sous-prix">${escapeHtml(nom || '')}</p>
        <input type="search" id="lien-recherche" placeholder="Nom, EAN ou ASIN de la fiche…" value="${escapeHtml((nom || '').split(/\s+/).slice(0, 3).join(' '))}" style="width:100%;margin:8px 0;" oninput="listerFichesLien('${escapeHtml(code)}')">
        <div id="lien-liste" style="max-height:360px;overflow-y:auto;"></div></div>`;
    document.body.appendChild(m);
    listerFichesLien(code);
    document.getElementById('lien-recherche').focus();
}
function listerFichesLien(code) {
    const q = (document.getElementById('lien-recherche')?.value || '').trim().toLowerCase();
    const mots = q.split(/\s+/).filter(Boolean);
    const vus = new Set();
    const l = products.filter(p => {
        const t = [p.nom, p.ean, p.asin].join(' ').toLowerCase();
        if (!mots.every(m => t.includes(m)) || vus.has(p.ean)) return false;
        vus.add(p.ean); return true;
    }).slice(0, 40);
    const z = document.getElementById('lien-liste');
    if (!z) return;
    z.innerHTML = l.length ? l.map(p => `<button type="button" class="scan-button export" style="display:block;width:100%;text-align:left;margin-bottom:6px;" onclick="lierCodeFiche('${escapeHtml(code)}', ${p.id})">${escapeHtml(p.nom || '')}<div class="sous-prix">EAN ${escapeHtml(p.ean || '')} · ASIN ${escapeHtml(p.asin || '–')}</div></button>`).join('') : '<p class="sous-prix">Aucune fiche trouvée.</p>';
}
async function lierCodeFiche(code, id) {
    const p = products.find(x => x.id === id);
    if (!p) return;
    if (!await ajouterAlias(code, p.ean, p.nom)) return;
    // Fiche sans ASIN (ou ASIN invalide) : on y met celui d'Amazon
    if (RE_ASIN_OK.test(code) && (!p.asin || !asinValide(p.asin))) {
        const fiches = products.filter(x => x.ean === p.ean && (!x.asin || !asinValide(x.asin)));
        for (const f of fiches) { await sb.from('produits').update({ asin: code }).eq('id', f.id); f.asin = code; }
    }
    document.getElementById('sr-lien-code')?.remove();
    toastSuccess('Code relié', `${code} → ${p.nom}. Les ventes des 3 derniers jours seront importées à la prochaine synchro.`);
    displaySante();
}
function creerFicheDepuisCode(code, nom) {
    switchTab('nouveau-produit');
    setTimeout(() => {
        if (RE_ASIN_OK.test(code)) { const a = document.getElementById('asin'); if (a) a.value = code; }
        const n = document.getElementById('product-name'); if (n && nom) n.value = nom;
        document.getElementById('ean')?.focus();
    }, 200);
}
async function viderFbaAsin(asin) {
    const fiches = products.filter(p => String(p.asin || '').toUpperCase() === asin && !p.vendu && (p.qte_fba || 0) > 0);
    if (!fiches.length) return;
    const n = fiches.reduce((s, p) => s + p.qte_fba, 0);
    if (!await srConfirm(`Mettre le stock FBA de ${fiches[0].nom} à 0 (${n} unité(s)) ?\n\nAmazon n'en a aucun. La correction est notée dans le journal des mouvements.`, 'Stock FBA')) return;
    for (const p of fiches) {
        const q = p.qte_fba;
        const { error } = await sb.from('produits').update({ qte_fba: 0, quantite: (p.qte_fbm || 0) + (p.qte_entrepot || 0) }).eq('id', p.id);
        if (!error) await logMouvement(p.id, 'ajustement', q, 'fba', '', 'Absent de l\'inventaire Amazon (Santé des données)', '');
    }
    await loadProducts();
    toastSuccess('Stock FBA corrigé', `${n} unité(s) retirée(s).`);
    displaySante();
}

// ───────── 3. Décisions ─────────
let decisionsFiltre = 'racheter', decisionsPage = 1;
function setDecisionsFiltre(v) { decisionsFiltre = v; decisionsPage = 1; displayDecisions(); }
function decisionsGoPage(p) { decisionsPage = p; displayDecisions(); }

const DECISIONS = {
    racheter: ['Racheter', 'pill-ok', 'Se vend bien, rapporte, et le stock sera épuisé avant la couverture voulue.'],
    baisser: ['Baisser le prix', 'pill-warn', 'Se vend, mais trop lentement : plus de 6 mois de stock.'],
    liquider: ['Rapatrier ou liquider', 'pill-danger', 'Aucune vente depuis 90 jours : demande de retrait, Vinted, ou promo de déstockage.'],
    arreter: ['Ne plus racheter', 'pill-danger', 'Perd de l\'argent sur 90 jours une fois les retours et le stockage comptés.'],
    garder: ['Garder', 'pill-neutre', 'Rien à faire pour l\'instant.'],
};

function calculerDecisions() {
    const lignes = calculerReassort();
    const d90 = ilYA(90);
    const { cleVente } = indexReferences();
    const benef = new Map();
    ventes.forEach(v => { if (String(v.date_vente || '') < d90) return; const k = cleVente(v); if (k) benef.set(k, (benef.get(k) || 0) + (v.benefice || 0)); });
    const pertes = new Map();
    const parId = new Map(products.map(p => [p.id, p]));
    retours.forEach(r => {
        if (!r.produit_id || String(r.date_retour || '') < d90) return;
        const p = parId.get(r.produit_id); if (!p) return;
        const k = cleProduit(p);
        pertes.set(k, (pertes.get(k) || 0) + (typeof perteReelle === 'function' ? perteReelle(r) : (Number(r.total) || 0)));
    });
    const st = (typeof stockageParAsin === 'function' && typeof moisRecents === 'function' && typeof stockageFba !== 'undefined' && stockageFba.length) ? stockageParAsin(moisRecents()) : new Map();
    return lignes.map(l => {
        const b = benef.get(l.cle) || 0, perte = pertes.get(l.cle) || 0, stock = l.asin ? (st.get(l.asin)?.frais || 0) : 0;
        const net = b + perte - stock;
        let decision = 'garder';
        if (l.v90 > 0 && net < 0) decision = 'arreter';
        else if ((l.statut === 'a_racheter' || l.statut === 'rupture') && net > 0 && l.v90 >= 2) decision = 'racheter';
        else if (l.stock > 0 && l.v90 === 0) decision = 'liquider';
        else if (l.v90 > 0 && l.jours > 180) decision = 'baisser';
        return { ...l, benef90: b, pertesRetours: perte, stockage: stock, net90: net, decision };
    });
}

function displayDecisions() {
    const c = document.getElementById('decisions-container');
    if (!c) return;
    const toutes = calculerDecisions();
    const n = (k) => toutes.filter(x => x.decision === k).length;
    const p = document.getElementById('decisions-pastilles');
    if (p) p.innerHTML = pastillesHtml(Object.keys(DECISIONS).map(k => [k, DECISIONS[k][0], n(k)]), decisionsFiltre, 'setDecisionsFiltre');
    const q = (document.getElementById('decisions-search')?.value || '').trim().toLowerCase();
    let liste = toutes.filter(x => x.decision === decisionsFiltre && (!q || [x.nom, x.ean, x.asin].join(' ').toLowerCase().includes(q)));
    const tri = { racheter: (a, b) => a.jours - b.jours, baisser: (a, b) => b.jours - a.jours, liquider: (a, b) => (b.stock * (b.prixAchat || 0)) - (a.stock * (a.prixAchat || 0)), arreter: (a, b) => a.net90 - b.net90, garder: (a, b) => b.net90 - a.net90 }[decisionsFiltre];
    liste.sort(tri);
    const aide = document.getElementById('decisions-aide');
    if (aide) aide.textContent = DECISIONS[decisionsFiltre][2] + ' Bénéfice net sur 90 jours = bénéfice des ventes + retours (perte réelle) − stockage FBA récent.';
    if (!liste.length) { c.innerHTML = '<div class="empty-state"><h3>Aucun produit dans cette catégorie</h3></div>'; return; }
    const { tranche, page, barre } = paginer(liste, decisionsPage, 50, 'decisionsGoPage');
    decisionsPage = page;
    const jours = (x) => x.jours === Infinity ? '–' : Math.round(x.jours) + ' j';
    c.innerHTML = `<div class="products-table"><table class="achats-table"><thead><tr><th>Produit</th><th class="num">Stock</th><th class="num">Vendu 90 j</th><th class="num">Jours de stock</th><th class="num">Bénéfice ventes</th><th class="num">Retours</th><th class="num">Stockage</th><th class="num">Net 90 j</th><th>${decisionsFiltre === 'racheter' ? 'À commander' : 'Conseil'}</th></tr></thead><tbody>
        ${tranche.map(x => `<tr style="cursor:pointer;" onclick="${x.produits[0] ? `openProductModal(${x.produits[0].id})` : ''}"><td data-l="Produit"><div class="achat-nom">${escapeHtml(x.nom || '')}</div><div class="achat-codes">${x.asin ? `<span class="code-copiable">${boutonCopier(x.asin, 'ASIN')}<span class="code-lib">ASIN</span><span>${escapeHtml(x.asin)}</span></span>` : ''}</div></td>
            <td class="num" data-l="Stock">${x.stock}${x.enCommande ? `<div class="sous-prix">+${x.enCommande} commandé</div>` : ''}</td><td class="num" data-l="Vendu 90 j">${x.v90}</td><td class="num" data-l="Jours de stock">${jours(x)}</td>
            <td class="num" data-l="Bénéfice ventes">${fmtEur(x.benef90)}</td><td class="num" data-l="Retours">${x.pertesRetours ? fmtEur(x.pertesRetours) : '–'}</td><td class="num" data-l="Stockage">${x.stockage ? '−' + fmtEur(x.stockage) : '–'}</td>
            <td class="num" data-l="Net 90 j" style="font-weight:700;color:${x.net90 >= 0 ? 'var(--success)' : 'var(--danger)'};">${fmtEur(x.net90)}</td>
            <td data-l="Conseil">${decisionsFiltre === 'racheter' ? `<strong>${x.suggestion || 0}</strong> u.${x.dernierAchat ? `<div class="sous-prix">dernier achat ${fmtEur(x.dernierAchat.prix_ttc || 0)}${x.dernierAchat.fournisseur_nom ? ' chez ' + escapeHtml(x.dernierAchat.fournisseur_nom) : ''}</div>` : ''}` : `<span class="pill ${DECISIONS[x.decision][1]}">${DECISIONS[x.decision][0]}</span>`}</td></tr>`).join('')}
        </tbody></table></div>${barre}`;
}

// ───────── 4. « À faire » : bientôt en rupture ─────────
function lignesAFairePilotage(ligne) {
    try {
        const dec = calculerDecisions();
        const bientot = dec.filter(x => x.decision === 'racheter' && x.stock > 0 && x.jours < 14);
        if (bientot.length) ligne(bientot.length, 'warn', `Produit${bientot.length > 1 ? 's' : ''} rentable${bientot.length > 1 ? 's' : ''} bientôt en rupture (moins de 14 jours)`, bientot.slice(0, 5).map(x => x.nom).join(' · '), 'Commander', "switchTab('decisions');setDecisionsFiltre('racheter')");
        const perte = dec.filter(x => x.decision === 'arreter');
        if (perte.length) ligne(perte.length, 'danger', `Produit${perte.length > 1 ? 's' : ''} qui perde${perte.length > 1 ? 'nt' : ''} de l'argent sur 90 jours`, 'Retours et stockage compris', 'Voir', "switchTab('decisions');setDecisionsFiltre('arreter')");
        const n = nbProblemesSante();
        if (n) ligne(n, 'warn', `Problème${n > 1 ? 's' : ''} de données qui faussent les chiffres`, 'Ventes sans fiche ou sans coût, ASIN invalides, doublons…', 'Corriger', "switchTab('sante')");
        // 7. Frais réels : dernier rapport de transactions appliqué
        if (typeof amazonOps !== 'undefined' && amazonOps.length) {
            const der = amazonOps.reduce((m, o) => String(o.date_op || '') > m ? String(o.date_op) : m, '');
            const j = der ? Math.floor((Date.now() - new Date(der + 'T12:00:00').getTime()) / 86400000) : 99;
            if (j > 10) ligne(j, 'info', 'Jours sans frais réels Amazon', 'Menu de l\'extension › « Frais de la semaine dernière — tous les pays »', 'Comment', "switchTab('import-amazon')");
        }
    } catch (e) { console.warn('À faire (pilotage):', e); }
}

// ───────── 6. Trésorerie ─────────
function displayTresorerie() {
    const c = document.getElementById('tresorerie-container');
    if (!c) return;
    const actifs = products.filter(p => !p.vendu && !p.invendable);
    const val = (k) => actifs.reduce((s, p) => s + (p[k] || 0) * (p.prix_achat || 0), 0);
    const fba = val('qte_fba'), fbm = val('qte_fbm'), ent = val('qte_entrepot');
    const commande = achats.filter(a => !a.recu).reduce((s, a) => s + achatReste(a) * (a.prix_ttc || 0), 0);
    const impayees = (typeof factures !== 'undefined' ? factures : []).filter(f => !f.payee);
    const auj = dateLocaleISO(new Date()), d30 = dateLocaleISO(new Date(Date.now() + 30 * 86400000));
    const retard = impayees.filter(f => f.date_echeance && f.date_echeance.slice(0, 10) < auj);
    const bientot = impayees.filter(f => f.date_echeance && f.date_echeance.slice(0, 10) >= auj && f.date_echeance.slice(0, 10) <= d30);
    const d14 = ilYA(14);
    const amz = ventes.filter(v => /^Amazon/.test(v.canal || '') && String(v.date_vente || '') >= d14);
    const ventesNettes = amz.reduce((s, v) => s + (v.prix_total || 0) - (v.frais || 0), 0);
    const remb = retours.filter(r => String(r.date_retour || '') >= d14).reduce((s, r) => s + (Number(r.total) || 0), 0);
    const d30p = ilYA(30);
    const encaisse30 = ventes.filter(v => String(v.date_vente || '') >= d30p).reduce((s, v) => s + (v.prix_total || 0) - (v.frais || 0), 0);
    const achats30 = achats.filter(a => String(a.date_achat || '').slice(0, 10) >= d30p).reduce((s, a) => s + (a.quantite || 1) * (a.prix_ttc || 0), 0);
    const ligneF = (f) => `<tr style="cursor:default;"><td>${escapeHtml(f.fournisseur_nom || '-')}</td><td>${escapeHtml(f.numero || '')}</td><td>${f.date_echeance ? new Date(f.date_echeance).toLocaleDateString('fr-FR') : '–'}</td><td class="num"><strong>${fmtEur(f.montant_ttc || 0)}</strong></td></tr>`;
    c.innerHTML = `
        <div class="retours-bilan">
            <div><span>Stock immobilisé (prix d'achat)</span><strong>${fmtEur(fba + fbm + ent)}</strong><small>FBA ${fmtEur(fba)} · local ${fmtEur(fbm + ent)}</small></div>
            <div><span>Commandé, pas encore reçu</span><strong>${fmtEur(commande)}</strong><small>${achats.filter(a => !a.recu).length} achat(s)</small></div>
            <div><span>Factures fournisseurs à payer</span><strong style="color:${retard.length ? 'var(--danger)' : 'inherit'};">${fmtEur(impayees.reduce((s, f) => s + (f.montant_ttc || 0), 0))}</strong><small>${retard.length ? retard.length + ' en retard · ' : ''}${bientot.length} à payer sous 30 j</small></div>
            <div><span>Prochain versement Amazon (estimation)</span><strong>${fmtEur(ventesNettes + remb)}</strong><small>ventes des 14 derniers jours moins frais et remboursements</small></div>
        </div>
        <h3 style="font-size:15px;margin:18px 0 6px;">30 derniers jours</h3>
        <p>Ventes encaissées (frais déduits) : <strong>${fmtEur(encaisse30)}</strong> · Achats de marchandise : <strong>${fmtEur(achats30)}</strong> · Différence : <strong style="color:${encaisse30 - achats30 >= 0 ? 'var(--success)' : 'var(--danger)'};">${fmtEur(encaisse30 - achats30)}</strong></p>
        <h3 style="font-size:15px;margin:18px 0 6px;">Factures en retard ou à payer sous 30 jours</h3>
        ${retard.length + bientot.length ? `<div class="products-table"><table class="achats-table"><thead><tr><th>Fournisseur</th><th>N°</th><th>Échéance</th><th class="num">Montant TTC</th></tr></thead><tbody>${[...retard, ...bientot].sort((a, b) => String(a.date_echeance).localeCompare(String(b.date_echeance))).map(ligneF).join('')}</tbody></table></div>` : '<p class="sous-prix">Aucune.</p>'}
        <p class="sous-prix" style="margin-top:14px;">Le versement Amazon est une estimation : Amazon verse en général tous les 14 jours, et retient parfois une réserve. Les montants exacts sont dans Seller Central › Paiements.</p>`;
}
