// ═══════════════════════════════════════════════════════════════════
// STOCK RADAR — Ventes à compléter
// Une vente Amazon dont le produit n'a pas de fiche n'est plus sautée : elle est enregistrée (montant, frais, pays), sans toucher au stock,
// et attend ici son coût d'achat. Tant que le coût manque, son bénéfice vaut 0 et les périodes concernées sont marquées « Provisoire ».
// ═══════════════════════════════════════════════════════════════════
const estVenteACompleter = (v) => !v.produit_id && !(v.prix_achat_unitaire > 0) && (v.prix_total || 0) > 0 && String(v.canal || '').startsWith('Amazon');
// Pour l'instant, seulement sur le compte relié à l'import Amazon du serveur (l'autre société ne change pas)
const venteSansFicheActive = () => typeof recupImports !== 'undefined' && recupImports.length > 0;
const asinDeVente = (v) => (String(v.notes || '').match(/ASIN:([A-Z0-9]{10})/) || [])[1] || '';
const skuDeVente = (v) => (String(v.notes || '').match(/SKU:(\S+)/) || [])[1] || '';

function mentionSansFiche(debut, fin) {
    if (!venteSansFicheActive()) return '';
    const n = ventesEntre(debut || '0000', fin || '9999').filter(estVenteACompleter).length;
    return n ? `Provisoire : ${n} vente${n > 1 ? 's' : ''} sans fiche` : '';
}

// Enregistre des lignes Amazon sans fiche : ni stock ni mouvement
async function insererVentesSansFiche(lignes, fraisPct) {
    const uid = getEffectiveUserId(), l2 = lignes.filter(l => l.etat === 'introuvable' && l.prixUnit > 0 && l.qte > 0);
    if (!l2.length) return { ok: 0, erreur: '' };
    const aInserer = l2.map(l => {
        const pu = parseFloat(l.prixUnit.toFixed(2)), total = parseFloat((pu * l.qte).toFixed(2));
        const v = { user_id: uid, produit_id: null, produit_ean: '', produit_nom: l.nom || '', canal: l.canal, quantite: l.qte, prix_unitaire: pu, prix_total: total, prix_achat_unitaire: 0, benefice: 0,
            frais: estimerFraisVente(null, l.asin, l.marketplace, total, l.qte, fraisPct, l.canal === 'Amazon FBA').frais, date_vente: l.date, amazon_order_id: l.cle,
            notes: `Import Amazon (sans fiche produit) · ASIN:${l.asin || ''} · SKU:${l.sku || ''}` + (l.noteDevise || '') };
        if (ventesMarketplaceOk && l.marketplace) v.marketplace = l.marketplace;
        return v;
    });
    let ok = 0;
    for (let i = 0; i < aInserer.length; i += 200) {
        const { error } = await sb.from('ventes').insert(aInserer.slice(i, i + 200));
        if (error) return { ok, erreur: error.message };
        ok += Math.min(200, aInserer.length - i);
    }
    return { ok, erreur: '' };
}

// Coût proposé, avec sa source. Aucune source → rien n'est proposé.
function coutPropose(asin, date) {
    if (!asin) return null;
    const jour = (d) => String(d || '').slice(0, 10), fr = (d) => jour(d).split('-').reverse().join('/');
    const A = achats.filter(a => String(a.asin || '').toUpperCase() === asin && a.prix_ttc > 0).sort((a, b) => jour(b.date_achat).localeCompare(jour(a.date_achat)));
    const f = products.find(p => String(p.asin || '').toUpperCase() === asin), a = A.find(x => jour(x.date_achat) <= date);
    const chez = (x) => x.fournisseur_nom ? ' chez ' + x.fournisseur_nom : '';
    if (a) return { cout: a.prix_ttc, source: `Achat du ${fr(a.date_achat)}${chez(a)}`, fiche: f?.id || null };
    const v = ventes.filter(x => x.prix_achat_unitaire > 0 && !x.produit_id && asinDeVente(x) === asin).sort((x, y) => Math.abs(new Date(x.date_vente) - new Date(date)) - Math.abs(new Date(y.date_vente) - new Date(date)))[0];
    if (v) return { cout: v.prix_achat_unitaire, source: `Déjà utilisé sur ta vente du ${fr(v.date_vente)}${/SellerToolKit/.test(v.notes || '') ? ' (SellerToolKit)' : ''}, à confirmer`, fiche: f?.id || null };
    if (A.length) { const p = A[A.length - 1]; return { cout: p.prix_ttc, source: `Achat du ${fr(p.date_achat)}${chez(p)}, après la vente, à confirmer`, fiche: f?.id || null }; }
    if (f && f.prix_achat > 0) return { cout: f.prix_achat, source: 'Autre fiche du même ASIN, à confirmer', fiche: f.id };
    return null;
}

function groupesACompleter() {
    const g = new Map();
    ventes.filter(estVenteACompleter).forEach(v => {
        const asin = asinDeVente(v), k = asin || skuDeVente(v) || v.produit_nom;
        if (!g.has(k)) g.set(k, { k, asin, sku: skuDeVente(v), nom: v.produit_nom || '', v: [], unites: 0, ca: 0, frais: 0, premiere: '9999', derniere: '' });
        const x = g.get(k); x.v.push(v); x.unites += v.quantite || 1; x.ca += v.prix_total || 0; x.frais += v.frais || 0;
        if (v.date_vente < x.premiere) x.premiere = v.date_vente; if (v.date_vente > x.derniere) x.derniere = v.date_vente;
    });
    return [...g.values()].sort((a, b) => b.ca - a.ca);
}
function majBadgeACompleter() {
    const n = ventes.filter(estVenteACompleter).length;
    ['menu-badge-a-completer', 'menu-badge-section-ventes'].forEach(id => { const e = document.getElementById(id); if (e) e.textContent = venteSansFicheActive() && n ? n : ''; });
}
let aCompleterPage = 1;
function displayACompleter() {
    const z = document.getElementById('a-completer-container');
    if (!z) return;
    majBadgeACompleter();
    const G = groupesACompleter(), nb = G.reduce((s, x) => s + x.v.length, 0), PAR = 40;
    if (!G.length) { z.innerHTML = '<div class="empty-state"><h3>Rien à compléter</h3><p>Toutes les ventes Amazon ont leur produit ou leur coût d\'achat.</p></div>'; return; }
    window._aCompleter = G;
    const props = G.map(x => coutPropose(x.asin, x.derniere)), avec = props.filter(Boolean).length, pages = Math.ceil(G.length / PAR); aCompleterPage = Math.min(aCompleterPage, pages);
    const j = (d) => d.split('-').reverse().join('/'), deb = (aCompleterPage - 1) * PAR;
    z.innerHTML = `<div class="retours-bilan"><div><span>Ventes à compléter</span><strong>${nb}</strong><small>${G.length} produit(s)</small></div><div><span>Montant vendu</span><strong>${fmtEur(G.reduce((s, x) => s + x.ca, 0))}</strong><small>TTC, compté dans les ventes</small></div><div><span>Coût proposé</span><strong>${avec}</strong><small>${G.length - avec} produit(s) sans source</small></div></div>
        <p class="sous-prix">Ces ventes n'ont pas de fiche produit. Leur montant est compté, leur bénéfice vaut 0 tant que le coût manque. Le stock n'est pas modifié. Un coût n'est jamais appliqué sans ton clic.</p>
        <div class="products-table"><table class="achats-table"><thead><tr><th>Produit</th><th class="num">Ventes</th><th class="num">Montant TTC</th><th class="num">Frais</th><th>Coût proposé</th><th>Coût unitaire TTC</th></tr></thead><tbody>
        ${G.slice(deb, deb + PAR).map((x, k) => { const i = deb + k, p = props[i]; return `<tr style="cursor:default;"><td class="c-prod"><div class="achat-nom">${escapeHtml(x.nom || x.k)}</div><div class="sous-prix">${x.asin ? `ASIN ${escapeHtml(x.asin)} · ` : ''}SKU ${escapeHtml(x.sku)}</div><div class="sous-prix">${x.premiere === x.derniere ? 'le ' + j(x.premiere) : `du ${j(x.premiere)} au ${j(x.derniere)}`}</div></td>
            <td class="num" data-l="Ventes">${x.v.length}${x.unites !== x.v.length ? `<div class="sous-prix">${x.unites} u.</div>` : ''}</td><td class="num" data-l="Montant TTC">${fmtEur(x.ca)}</td><td class="num" data-l="Frais">${fmtEur(x.frais)}</td>
            <td data-l="Coût proposé">${p ? `<div><strong style="white-space:nowrap;">${fmtEur(p.cout)}</strong><div class="sous-prix">${escapeHtml(p.source)}</div></div>` : '<span class="sous-prix">Inconnu</span>'}</td>
            <td class="c-actions"><div style="display:flex;gap:6px;flex-wrap:wrap;">${p ? `<button type="button" class="btn-recep" style="margin:0;" onclick="completerVentes(${i}, ${p.cout})">Utiliser ${fmtEur(p.cout)}</button>` : ''}<input type="number" step="0.01" min="0" id="ac-cout-${i}" aria-label="Coût unitaire TTC" placeholder="Autre coût" class="search-input" style="width:110px;min-width:0;"><button type="button" class="scan-button export" onclick="completerVentes(${i})">Appliquer</button></div></td></tr>`; }).join('')}
        </tbody></table></div>${pages > 1 ? `<div class="pagination-bar"><div class="pagination-info">${deb + 1}–${Math.min(deb + PAR, G.length)} sur ${G.length} produits</div><div class="pagination-controls"><button class="page-btn" aria-label="Page précédente" ${aCompleterPage < 2 ? 'disabled' : ''} onclick="aCompleterPage--;displayACompleter()">‹</button><span class="page-btn" style="cursor:default;border:none;">${aCompleterPage} / ${pages}</span><button class="page-btn" aria-label="Page suivante" ${aCompleterPage >= pages ? 'disabled' : ''} onclick="aCompleterPage++;displayACompleter()">›</button></div></div>` : ''}`;
}
async function completerVentes(i, propose) {
    const x = (window._aCompleter || [])[i], cout = propose || parseFloat(String(document.getElementById('ac-cout-' + i)?.value || '').replace(',', '.'));
    if (!x || !(cout > 0)) return toastError('Coût invalide', 'Saisis un coût unitaire supérieur à 0.');
    const fiche = products.find(p => x.asin && String(p.asin || '').toUpperCase() === x.asin);
    if (!await srConfirm(`Appliquer ${fmtEur(cout)} TTC par unité à ${x.v.length} vente(s) ?\n\n${x.nom}\n\nLe stock n'est pas modifié.`, 'Compléter les ventes')) return;
    let ok = 0;
    for (const v of x.v) {
        const m = { prix_achat_unitaire: cout, benefice: parseFloat(((v.prix_total || 0) - cout * (v.quantite || 1) - (v.frais || 0)).toFixed(2)), ...(fiche ? { produit_id: fiche.id } : {}) };
        const { error } = await sb.from('ventes').update(m).eq('id', v.id);
        if (error) { toastError('Erreur', error.message); break; }
        Object.assign(v, m); ok++;
    }
    if (ok) toastSuccess('Ventes complétées', `${ok} vente(s) recalculée(s).`);
    displayACompleter(); updateDashboard();
}

// ───────── Retour d'une vente faite avant la première année suivie ─────────
// Son coût a été déduit l'année de la vente : s'il revient vendable, il est rendu à la date du remboursement.
const VENTES_SUIVIES_DEPUIS = '2026-01-01', VENTES_COMPLETES_JUSQU_AU = '2026-06-30'; // de janvier à juin 2026, aucune vente Amazon ne manque : un retour sans vente date donc d'avant
// Retour sans lien vers sa vente : la vente est retrouvée par le n° de commande, puis par l'ASIN s'il y a plusieurs lignes
// EN ATTENTE DE L'ACCORD DE DAVID : change le bénéfice de janvier à juillet. Tant que c'est false, le calcul actuel ne bouge pas.
let LIER_RETOURS_PAR_COMMANDE = false;
let _parCommande = null;
function ventesParCommande() {
    if (!_parCommande || _parCommande.v !== ventes) { _parCommande = { v: ventes, m: new Map() }; ventes.forEach(v => { const o = String(v.amazon_order_id || '').split('|')[0]; if (o) { if (!_parCommande.m.has(o)) _parCommande.m.set(o, []); _parCommande.m.get(o).push(v); } }); }
    return _parCommande.m;
}
function venteDuRetour(r) {
    if (!LIER_RETOURS_PAR_COMMANDE || !venteSansFicheActive() || r.devenir !== 'stock_amazon' || !r.amazon_order_id) return null;
    const l = ventesParCommande().get(String(r.amazon_order_id).split('|')[0]) || [];
    if (l.length < 2) return l[0] || null;
    const asin = asinRetour(r), t = l.filter(v => skuDeVente(v) === r.sku || (asin && (asinDeVente(v) === asin || String(products.find(p => p.id === v.produit_id)?.asin || '').toUpperCase() === asin)));
    return t.length && t.every(v => v.prix_achat_unitaire === t[0].prix_achat_unitaire) ? t[0] : null;
}
function venteAnterieure(r) {
    if (!venteSansFicheActive() || (ventesParCommande().get(String(r.amazon_order_id || '').split('|')[0]) || []).length) return false;
    const achat = recupEvts.find(e => e.source === 'remboursement_client' && e.amazon_order_id === r.amazon_order_id)?.details?.commande?.achat;
    return achat ? achat < VENTES_SUIVIES_DEPUIS : String(r.date_retour || '') <= VENTES_COMPLETES_JUSQU_AU;
}
let _asinParSku = null;
function asinRetour(r) {
    if (r.asin) return String(r.asin).toUpperCase();
    if (!_asinParSku || _asinParSku.n !== ventes.length) { _asinParSku = { n: ventes.length, m: new Map() }; recupEvts.forEach(e => { if (e.asin && e.sku) _asinParSku.m.set(e.sku, e.asin.toUpperCase()); }); retours.forEach(x => { if (x.asin && x.sku) _asinParSku.m.set(x.sku, String(x.asin).toUpperCase()); }); ventes.forEach(v => { const a = asinDeVente(v), s = skuDeVente(v); if (a && s) _asinParSku.m.set(s, a); }); }
    return _asinParSku.m.get(r.sku) || '';
}
