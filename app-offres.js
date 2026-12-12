// ═══════════════════════════════════════════════════════════════════
// STOCK RADAR — Offres Amazon : Buy Box, prix conseillés, fiches modifiées, ancienneté et péremption
//  · Le serveur (spapi-synchro, action suivi_offres) relève toutes les 30 minutes un lot d'ASIN en stock :
//    qui a la Buy Box, à quel prix, mon prix, les offres FBA concurrentes ; et le titre et l'image de la fiche.
//  · Prix conseillé : le prix pour reprendre la Buy Box, jamais sous le prix plancher (coût + frais Amazon
//    + TVA + marge minimale). Rien n'est modifié sur Amazon : les prix se changent dans Seller Central,
//    ou par le fichier exporté.
//  · Ancienneté du stock : rapport de planification FBA (une fois par jour). Péremption : date sur la fiche.
// ═══════════════════════════════════════════════════════════════════

const MP_OFFRES = { FR: 'A13V1IB3VIYZZH', DE: 'A1PA6795UKMFR9', IT: 'APJ6JRA9NG5V4', ES: 'A1RKKUPIHCS9HS' };
let offresToutes = [], offresPaysCourant = MP_OFFRES.FR;
function setOffresPays(code) { offresPaysCourant = MP_OFFRES[code] || MP_OFFRES.FR; offresAmazon = offresToutes.filter(x => (x.marketplace || MP_OFFRES.FR) === offresPaysCourant); offresPage = 1; displayOffres(); }
function offresFrance() { return offresToutes.filter(x => (x.marketplace || MP_OFFRES.FR) === MP_OFFRES.FR); }
let offresAmazon = [], fichesAmazon = [], offresHisto = [], offresTableAbsente = false, offresFiltre = 'perdues', offresPage = 1, offresCle = null;
let planningFba = null, planningDate = null;

async function loadOffres() {
    const uid = getUserFilter();
    const q = (t, cols, extra) => { let r = sb.from(t).select(cols); if (uid) r = r.eq('user_id', uid); return extra ? extra(r) : r; };
    const [o, f, h] = await Promise.all([
        (async () => {          // plus de 1 000 lignes (4 pays) : lues par pages, le serveur s'arrête à 1 000 par requête
            let tout = [];
            for (let d = 0; d < 20000; d += 1000) {
                const r = await q('offres_amazon', '*', x => x.order('id', { ascending: true }).range(d, d + 999));
                if (r.error) return r;
                tout = tout.concat(r.data || []);
                if (!r.data || r.data.length < 1000) break;
            }
            return { data: tout, error: null };
        })(),
        q('fiches_amazon', 'asin,titre,image,titre_precedent,image_precedente,change_at,vu,id', r => r.limit(5000)),
        q('offres_historique', 'asin,releve_at,buybox_moi,buybox_prix,mon_prix', r => r.gte('releve_at', new Date(Date.now() - 30 * 86400000).toISOString()).order('releve_at', { ascending: true }).limit(20000)),
    ]);
    if (o.error) { offresTableAbsente = true; offresAmazon = []; fichesAmazon = []; offresHisto = []; return; }
    offresTableAbsente = false;
    // Toutes les places de marché relevées ; la page Offres montre un pays à la fois (France par défaut)
    offresToutes = o.data || []; fichesAmazon = f.data || []; offresHisto = h.data || [];
    offresAmazon = offresToutes.filter(x => (x.marketplace || MP_OFFRES.FR) === offresPaysCourant);
    if (typeof chargerImagesProduits === 'function') { chargerImagesProduits(); ajouterVignettes(); }
}

// Part du temps où j'ai eu la Buy Box sur les 7 derniers jours (l'historique ne note que les changements)
function partBuyBox(asin) {
    const debut = Date.now() - 7 * 86400000;
    const ev = offresHisto.filter(x => x.asin === asin);
    if (!ev.length) { const o = offresAmazon.find(x => x.asin === asin); return o ? (o.buybox_moi ? 1 : 0) : NaN; }
    let total = 0, moi = 0, etat = null, t0 = debut;
    for (const e of ev) {
        const t = new Date(e.releve_at).getTime();
        if (t <= debut) { etat = e.buybox_moi; continue; }
        if (etat !== null) { total += t - t0; if (etat) moi += t - t0; }
        etat = e.buybox_moi; t0 = t;
    }
    if (etat !== null) { total += Date.now() - t0; if (etat) moi += Date.now() - t0; }
    return total > 0 ? moi / total : NaN;
}

// Prix plancher : le prix sous lequel la vente ne rapporte plus la marge minimale (frais, TVA comprise)
const margeMiniPct = () => parseFloat(reglageRenta('marge-mini', '10')) || 0;
function prixPlancher(produit, asin) {
    const cout = produit ? (produit.prix_achat || 0) : 0;
    if (!(cout > 0)) return null;
    if (typeof calculerHistoFrais === 'function' && !estimFraisHisto) calculerHistoFrais();
    const h = produit && estimFraisHisto ? estimFraisHisto.get(produit.id) : null;
    let comm = 0.15, fbaU = 3.5;
    const bar = estimFraisApi.get(String(asin).toUpperCase() + '|amazon.fr');
    // Barème Amazon relevé par le serveur : frais exacts du moment, avant l'historique des ventes
    if (typeof baremeFrais === 'function' && baremeFrais(bar) && bar.prix > 0) { comm = Math.max(0, bar.total - bar.fba) / bar.prix; fbaU = bar.fba; }
    else if (h && h.qteF > 0) ({ comm, fbaU } = modeleFrais(h));
    else { const a = estimFraisApi.get(String(asin).toUpperCase() + '|amazon.fr'); if (a && a.prix > 0) { comm = Math.max(0, a.total - a.fba) / a.prix; fbaU = a.fba; } else if (estimFraisGlobal) ({ comm, fbaU } = modeleFrais(estimFraisGlobal)); }
    // Frais enregistrés TTC : la part de TVA récupérable n'est pas un coût
    if (tvaDansBenefice() && tvaFraisRecuperable()) { comm /= 1.2; fbaU /= 1.2; }
    const t = tvaDansBenefice() ? (typeof tauxTva === 'function' ? tauxTva('FR') : 20) / 100 : 0, ta = tvaDansBenefice() ? tauxTvaAchat() / 100 : 0;
    const mini = Math.max(0.5, cout * margeMiniPct() / 100);
    const div = 1 - comm - t / (1 + t);
    if (div <= 0.05) return null;
    return Math.ceil(((cout + fbaU + mini - cout * ta / (1 + ta)) / div) * 100) / 100;
}

function lignesOffres() {
    const parAsin = new Map();
    products.filter(p => !p.vendu && p.asin).forEach(p => {
        const a = String(p.asin).toUpperCase();
        const x = parAsin.get(a) || { asin: a, nom: p.nom, stock: 0, fba: 0, produit: p };
        x.stock += (p.qte_fba || 0) + (p.qte_fbm || 0); x.fba += p.qte_fba || 0;
        if ((p.prix_achat || 0) > (x.produit.prix_achat || 0)) x.produit = p;     // le coût le plus élevé : plancher prudent
        parAsin.set(a, x);
    });
    const ficheDe = new Map(fichesAmazon.map(f => [f.asin, f]));
    return offresAmazon.map(o => {
        const g = parAsin.get(o.asin) || { asin: o.asin, nom: '', stock: 0, fba: 0, produit: null };
        const f = ficheDe.get(o.asin);
        const plancher = prixPlancher(g.produit, o.asin);
        let conseil = null, raison = '';
        if (o.buybox_moi) raison = 'Buy Box détenue';
        else if (o.mon_prix == null) raison = g.stock > 0 ? 'pas d\'offre active de votre part' : 'pas de stock';
        else if (o.buybox_prix > 0) {
            const cible = Math.round((o.buybox_prix - 0.01) * 100) / 100;
            if (plancher == null) { conseil = cible; raison = 'prix d\'achat inconnu : plancher non calculé'; }
            else if (cible >= plancher) { conseil = cible; raison = 'aligner sur la Buy Box'; }
            else { conseil = plancher; raison = 'Buy Box sous votre plancher : rester au plancher'; }
        } else raison = 'pas de Buy Box sur cette fiche';
        return { ...o, nom: (f && f.titre) || g.nom || o.asin, image: f ? f.image : '', fiche: f, stock: g.stock, produit: g.produit, plancher, conseil, raison, part: partBuyBox(o.asin) };
    });
}

function setOffresFiltre(v) { offresFiltre = v; displayOffres(); }
function displayOffres() {
    const c = document.getElementById('offres-container');
    if (!c) return;
    if (offresTableAbsente) { c.innerHTML = '<div class="empty-state"><h3>Tables absentes</h3><p>Exécutez migration-offres.sql dans Supabase.</p></div>'; return; }
    const zp = document.getElementById('offres-pays');
    if (zp) zp.innerHTML = Object.entries({ FR: 'France', DE: 'Allemagne', IT: 'Italie', ES: 'Espagne' }).map(([k, nom]) => {
        const n = offresToutes.filter(x => (x.marketplace || MP_OFFRES.FR) === MP_OFFRES[k]).length;
        return `<button type="button" class="pastille-pays" aria-pressed="${offresPaysCourant === MP_OFFRES[k]}" onclick="setOffresPays('${k}')">${nom} · ${n}</button>`;
    }).join('') + (offresPaysCourant !== MP_OFFRES.FR ? '<span class="kpi-sous" style="align-self:center;">Plancher calculé avec les frais France : indicatif.</span>' : '');
    const toutes = lignesOffres();
    const modifiees = fichesAmazon.filter(f => f.change_at && !f.vu);
    const n = (f) => toutes.filter(f).length;
    const k = document.getElementById('offres-kpis');
    if (k) {
        const det = n(x => x.buybox_moi), avecOffre = n(x => x.mon_prix != null);
        const K = (lib, v, aide) => `<div class="kpi-mini"><strong>${v}</strong><span>${lib}</span>${aide ? `<small>${aide}</small>` : ''}</div>`;
        k.innerHTML = K('ASIN suivis', toutes.length, `${products.filter(p => !p.vendu && p.asin && ((p.qte_fba || 0) + (p.qte_fbm || 0)) > 0).length ? 'relevés à tour de rôle toutes les 30 min' : ''}`)
            + K('Buy Box détenues', det, avecOffre ? Math.round(det / avecOffre * 100) + ' % de vos offres' : '')
            + K('Buy Box perdues', n(x => !x.buybox_moi && x.mon_prix != null))
            + K('rentables à reprendre', n(x => !x.buybox_moi && x.conseil != null && x.plancher != null && x.conseil > x.plancher - 0.001 && x.raison === 'aligner sur la Buy Box'))
            + K('sous votre plancher', n(x => x.raison.startsWith('Buy Box sous')))
            + K('fiches modifiées', modifiees.length, 'titre ou image changé');
    }
    const p = document.getElementById('offres-pastilles');
    if (p) p.innerHTML = pastillesHtml([['perdues', 'Buy Box perdue', n(x => !x.buybox_moi && x.mon_prix != null)], ['detenues', 'Buy Box détenue', n(x => x.buybox_moi)], ['sans', 'Sans offre active', n(x => x.mon_prix == null)], ['fiches', 'Fiches modifiées', modifiees.length], ['tous', 'Tout', toutes.length]], offresFiltre, 'setOffresFiltre');
    const q = (document.getElementById('offres-search')?.value || '').trim().toLowerCase();
    let liste = toutes;
    if (offresFiltre === 'perdues') liste = liste.filter(x => !x.buybox_moi && x.mon_prix != null);
    else if (offresFiltre === 'detenues') liste = liste.filter(x => x.buybox_moi);
    else if (offresFiltre === 'sans') liste = liste.filter(x => x.mon_prix == null);
    else if (offresFiltre === 'fiches') return displayFichesModifiees(c, modifiees);
    if (q) liste = liste.filter(x => (x.nom || '').toLowerCase().includes(q) || x.asin.toLowerCase().includes(q));
    liste.sort((a, b) => (b.stock - a.stock) || String(a.nom).localeCompare(String(b.nom)));
    const cle = offresFiltre + '|' + q;
    if (cle !== offresCle) { offresCle = cle; offresPage = 1; }
    if (!liste.length) { c.innerHTML = '<div class="empty-state"><h3>Rien dans ce filtre</h3><p>Les relevés arrivent par lots de 60 ASIN toutes les 30 minutes.</p></div>'; return; }
    const { tranche, page, barre } = paginer(liste, offresPage, 50, 'offresGoPage');
    offresPage = page;
    const eur = (x) => x == null ? '–' : fmtEur(Number(x));
    const qui = (x) => x.buybox_moi ? '<span class="pill pill-ok">Vous</span>' : x.buybox_prix == null ? '<span class="pill pill-neutre">Aucune</span>' : `<span class="pill pill-warn">Autre ${x.buybox_fba ? 'FBA' : 'vendeur'}</span>`;
    let h = `<div class="products-table"><table class="achats-table"><thead><tr><th>Produit</th><th class="num">Stock</th><th class="num">Votre prix</th><th class="num">Buy Box</th><th>Qui l'a</th><th class="num" title="Part du temps avec la Buy Box sur 7 jours">Buy Box 7 j</th><th class="num">Offres (FBA)</th><th class="num">Plus bas FBA</th><th class="num" title="Coût + frais Amazon + TVA + marge minimale de ${margeMiniPct()} %">Plancher</th><th class="num">Prix conseillé</th><th>Liens</th></tr></thead><tbody>`;
    tranche.forEach(x => {
        h += `<tr style="cursor:pointer;" onclick="voirHistoriquePrix('${x.asin}')">
            <td class="c-prod"><div style="display:flex;gap:8px;align-items:center;">${x.image ? `<img src="${escapeHtml(x.image)}" alt="" loading="lazy" style="width:36px;height:36px;object-fit:contain;border-radius:4px;background:#fff;">` : ''}<div><div class="achat-nom">${escapeHtml(String(x.nom).slice(0, 90))}</div><div class="sous-prix">${x.asin} · relevé ${ilYAHeures(x.maj)}${x.fiche && x.fiche.change_at && !x.fiche.vu ? ' · <span style="color:var(--danger);">fiche modifiée</span>' : ''}</div></div></div></td>
            <td class="num">${x.stock}</td>
            <td class="num">${eur(x.mon_prix)}</td>
            <td class="num"><strong>${eur(x.buybox_prix)}</strong></td>
            <td>${qui(x)}</td>
            <td class="num">${isFinite(x.part) ? Math.round(x.part * 100) + ' %' : '–'}</td>
            <td class="num">${x.nb_offres || 0} (${x.nb_fba || 0})</td>
            <td class="num">${eur(x.prix_min_fba)}</td>
            <td class="num">${eur(x.plancher)}</td>
            <td class="num">${x.conseil != null ? `<strong>${fmtEur(x.conseil)}</strong>` : '–'}<div class="sous-prix">${escapeHtml(x.raison)}</div></td>
            <td class="c-actions" onclick="event.stopPropagation()"><div class="achat-actions">${liensProduit(x.asin, true)}</div></td></tr>`;
    });
    c.innerHTML = h + '</tbody></table></div>' + barre + '<div id="offres-historique"></div>';
}
function offresGoPage(p) { offresPage = p; displayOffres(); }

// Historique des prix et de la Buy Box d'un ASIN (30 jours, changements seulement)
function voirHistoriquePrix(asin) {
    const z = document.getElementById('offres-historique');
    if (!z) return;
    const ev = offresHisto.filter(x => x.asin === asin).slice().reverse();
    z.innerHTML = `<div class="accueil-bloc" style="margin-top:12px;"><div class="accueil-bloc-titre"><h3>Historique des prix · ${asin}</h3><span class="kpi-sous">30 derniers jours, changements seulement</span></div>`
        + (ev.length ? ev.slice(0, 40).map(e => `<div class="liste-ligne"><span class="lib">${new Date(e.releve_at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}</span><span class="chiffre second">vous ${e.mon_prix != null ? fmtEur(Number(e.mon_prix)) : '–'}</span><span class="chiffre">Buy Box ${e.buybox_prix != null ? fmtEur(Number(e.buybox_prix)) : '–'} ${e.buybox_moi ? '<span class="pill pill-ok">vous</span>' : ''}</span></div>`).join('') : '<p class="kpi-sous">Pas encore de changement enregistré.</p>') + '</div>';
    z.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function displayFichesModifiees(c, liste) {
    if (!liste.length) { c.innerHTML = '<div class="empty-state"><h3>Aucune fiche modifiée</h3><p>Stock Radar compare le titre et l\'image principale à chaque relevé.</p></div>'; return; }
    c.innerHTML = liste.map(f => `<div class="accueil-bloc" style="margin-bottom:10px;"><div class="accueil-bloc-titre"><h3>${f.asin}</h3><span class="kpi-sous">modifiée ${ilYAHeures(f.change_at)}</span></div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
            <div><div class="sous-prix">Avant</div>${f.image_precedente ? `<img src="${escapeHtml(f.image_precedente)}" alt="" style="width:90px;height:90px;object-fit:contain;background:#fff;">` : ''}<div>${escapeHtml(f.titre_precedent || '')}</div></div>
            <div><div class="sous-prix">Maintenant</div>${f.image ? `<img src="${escapeHtml(f.image)}" alt="" style="width:90px;height:90px;object-fit:contain;background:#fff;">` : ''}<div>${escapeHtml(f.titre || '')}</div></div>
        </div>
        <div style="margin-top:8px;display:flex;gap:8px;">${liensProduit(f.asin, true)}<button type="button" class="afaire-btn" onclick="ficheVue(${f.id})">C'est vu</button></div></div>`).join('');
}
async function ficheVue(id) {
    const { error } = await sb.from('fiches_amazon').update({ vu: true }).eq('id', id);
    if (error) return toastError('Non enregistré', error.message);
    const f = fichesAmazon.find(x => x.id === id); if (f) f.vu = true;
    displayOffres(); updateDashboard();
}

// Export des prix conseillés (SKU, prix) à vérifier puis charger dans Seller Central
function exportPrixConseilles() {
    const skuDe = new Map();
    ventes.forEach(v => { const sku = String(v.amazon_order_id || '').split('|')[1]; const p = products.find(x => x.id === v.produit_id); if (sku && p && p.asin) skuDe.set(String(p.asin).toUpperCase(), sku); });
    const l = lignesOffres().filter(x => x.conseil != null && !x.buybox_moi);
    if (!l.length) return toastInfo('Rien à exporter', 'Aucun prix conseillé pour le moment.');
    telechargerCsv([['sku', 'asin', 'produit', 'votre prix', 'buy box', 'plancher', 'prix conseillé', 'raison'], ...l.map(x => [skuDe.get(x.asin) || '', x.asin, x.nom, x.mon_prix, x.buybox_prix, x.plancher, x.conseil, x.raison])], `prix-conseilles-${isoJour(new Date())}.csv`);
}

// Bloc d'accueil « Buy Box »
function afficherBlocBuyBox() {
    const z = document.getElementById('dash-buybox');
    if (!z) return;
    if (offresTableAbsente || !offresAmazon.length) { z.innerHTML = `<div class="accueil-bloc-titre"><h3>Buy Box</h3></div><p class="kpi-sous">${offresTableAbsente ? 'Migration à exécuter (migration-offres.sql).' : 'Premiers relevés en cours : les offres arrivent par lots toutes les 30 minutes.'}</p>`; return; }
    const l = lignesOffres(), avec = l.filter(x => x.mon_prix != null), det = avec.filter(x => x.buybox_moi);
    const perdues = avec.filter(x => !x.buybox_moi).sort((a, b) => b.stock - a.stock).slice(0, 6);
    z.innerHTML = `<div class="accueil-bloc-titre"><h3>Buy Box</h3><span class="kpi-sous">${det.length} / ${avec.length} détenues (${avec.length ? Math.round(det.length / avec.length * 100) : 0} %)</span></div>`
        + (perdues.length ? perdues.map(x => `<div class="liste-ligne derniere-vente" onclick="switchTab('offres');setOffresFiltre('perdues')"><span class="lib">${escapeHtml(String(x.nom).slice(0, 70))}<span class="kpi-sous">vous ${x.mon_prix != null ? fmtEur(Number(x.mon_prix)) : '–'} · Buy Box ${x.buybox_prix != null ? fmtEur(Number(x.buybox_prix)) : '–'} · stock ${x.stock}</span></span><span class="chiffre">${x.conseil != null ? `<strong>${fmtEur(x.conseil)}</strong><div class="kpi-sous">conseillé</div>` : '–'}</span></div>`).join('') : '<p class="kpi-sous">Toutes vos offres relevées ont la Buy Box.</p>');
}

// ───────── Ancienneté du stock (rapport de planification FBA) et péremption ─────────
async function chargerPlanning() {
    const uid = getUserFilter();
    let q = sb.from('synchro_attente').select('created_at,donnees->planning').not('donnees->planning', 'is', null).order('created_at', { ascending: false }).limit(1);
    if (uid) q = q.eq('user_id', uid);
    const { data, error } = await q;
    if (error || !data || !data.length || !data[0].planning) { planningFba = []; return; }
    planningDate = data[0].created_at;
    const L = String(data[0].planning).split('\n').filter(x => x.trim());
    const h = L[0].split('\t');
    planningFba = L.slice(1).map(l => { const x = l.split('\t'); const o = {}; h.forEach((k, i) => o[k] = x[i] || ''); return o; });
}
async function displayAnciennete() {
    const z = document.getElementById('anciennete-container');
    if (!z) return;
    if (planningFba === null) { z.innerHTML = '<p class="kpi-sous">Chargement…</p>'; await chargerPlanning(); }
    const n = (o, k) => parseInt(o[k]) || 0;
    const col = (o, re) => Object.keys(o).filter(k => re.test(k)).reduce((s, k) => s + n(o, k), 0);
    const parAsin = new Map();
    (planningFba || []).forEach(o => {
        const a = String(o.asin || '').toUpperCase(); if (!a) return;
        const x = parAsin.get(a) || { asin: a, nom: o['product-name'] || '', dispo: 0, a90: 0, a180: 0, a270: 0, a365: 0, aPlus: 0, cout: 0, action: '', exces: 0 };
        x.dispo += n(o, 'available'); x.a90 += col(o, /^inv-age-0-to-90/); x.a180 += col(o, /^inv-age-91-to-180/); x.a270 += col(o, /^inv-age-181-to-270/); x.a365 += col(o, /^inv-age-271-to-365/); x.aPlus += col(o, /^inv-age-365-plus/);
        x.cout += parseFloat(String(o['estimated-storage-cost-next-month'] || '0').replace(',', '.')) || 0;
        x.exces += n(o, 'estimated-excess-quantity');
        if (o['recommended-action'] && o['recommended-action'] !== 'NoAction') x.action = o['recommended-action'];
        parAsin.set(a, x);
    });
    const lignes = [...parAsin.values()].filter(x => x.a180 + x.a270 + x.a365 + x.aPlus > 0 || x.action).sort((a, b) => (b.aPlus + b.a365 + b.a270) - (a.aPlus + a.a365 + a.a270) || b.cout - a.cout);
    const perim = products.filter(p => !p.vendu && p.date_peremption && (p.quantite || 0) > 0).map(p => ({ p, jours: Math.round((new Date(p.date_peremption + 'T12:00:00') - Date.now()) / 86400000) })).sort((a, b) => a.jours - b.jours);
    const actions = { CreateRemovalOrder: 'Faire retirer', CreateLiquidation: 'Liquider', ReducePrice: 'Baisser le prix', CreateSales: 'Promouvoir', RestockLowStock: 'Réapprovisionner' };
    z.innerHTML = `<div class="accueil-bloc" style="margin-bottom:14px;"><div class="accueil-bloc-titre"><h3>Péremption</h3><span class="kpi-sous">date saisie sur la fiche produit (bouton « Péremption »)</span></div>`
        + (perim.length ? perim.slice(0, 30).map(x => `<div class="liste-ligne derniere-vente" onclick="openProductModal(${x.p.id})"><span class="lib">${escapeHtml(x.p.nom || '')}<span class="kpi-sous">${x.p.quantite} u. · ${new Date(x.p.date_peremption + 'T12:00:00').toLocaleDateString('fr-FR')}</span></span><span class="chiffre" style="color:${x.jours < 0 ? 'var(--danger)' : x.jours < 90 ? '#b36b00' : 'inherit'};"><strong>${x.jours < 0 ? 'périmé' : x.jours + ' j'}</strong></span></div>`).join('') : '<p class="kpi-sous">Aucune date de péremption saisie.</p>') + '</div>'
        + `<div class="accueil-bloc"><div class="accueil-bloc-titre"><h3>Ancienneté du stock chez Amazon</h3><span class="kpi-sous">${planningDate ? 'rapport du ' + new Date(planningDate).toLocaleDateString('fr-FR') + ', mis à jour chaque matin' : 'premier rapport demain matin'}</span></div>`
        + (lignes.length ? `<div class="products-table"><table class="achats-table"><thead><tr><th>Produit</th><th class="num">Dispo</th><th class="num">0–90 j</th><th class="num">91–180 j</th><th class="num">181–270 j</th><th class="num">271–365 j</th><th class="num">+365 j</th><th class="num">Stockage mois prochain</th><th class="num">Excédent</th><th>Conseil Amazon</th></tr></thead><tbody>`
            + lignes.slice(0, 200).map(x => `<tr style="cursor:default;"><td class="c-prod"><div class="achat-nom">${escapeHtml(String(x.nom).slice(0, 90))}</div><div class="sous-prix">${x.asin}</div></td><td class="num">${x.dispo}</td><td class="num">${x.a90 || '–'}</td><td class="num">${x.a180 || '–'}</td><td class="num" style="${x.a270 ? 'color:#b36b00;font-weight:700;' : ''}">${x.a270 || '–'}</td><td class="num" style="${x.a365 ? 'color:var(--danger);font-weight:700;' : ''}">${x.a365 || '–'}</td><td class="num" style="${x.aPlus ? 'color:var(--danger);font-weight:700;' : ''}">${x.aPlus || '–'}</td><td class="num">${x.cout ? fmtEur(x.cout) : '–'}</td><td class="num">${x.exces || '–'}</td><td>${escapeHtml(actions[x.action] || x.action || '')}</td></tr>`).join('') + '</tbody></table></div>'
            : `<p class="kpi-sous">${(planningFba || []).length ? 'Aucun stock de plus de 90 jours : rien à signaler.' : 'Le rapport n\'est pas encore arrivé.'}</p>`) + '</div>';
}
async function saisirPeremption(id) {
    const p = products.find(x => x.id === id); if (!p) return;
    const v = prompt('Date de péremption (JJ/MM/AAAA), vide pour effacer :', p.date_peremption ? new Date(p.date_peremption + 'T12:00:00').toLocaleDateString('fr-FR') : '');
    if (v === null) return;
    let iso = null;
    if (v.trim()) { const m = v.trim().match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})$/); if (!m) return toastError('Date non reconnue', 'Écrivez par exemple 31/12/2027.'); iso = `${m[3].length === 2 ? '20' + m[3] : m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; }
    const { error } = await sb.from('produits').update({ date_peremption: iso }).eq('id', id);
    if (error) return toastError('Non enregistré', error.message);
    p.date_peremption = iso;
    toastSuccess('Péremption', iso ? 'Date enregistrée.' : 'Date effacée.');
}

// Lignes « À traiter » de l'accueil
function lignesAFaireOffres(ligne) {
    try {
        if (!offresTableAbsente && offresAmazon.length) {
            const l = lignesOffres();
            const rent = l.filter(x => !x.buybox_moi && x.mon_prix != null && x.raison === 'aligner sur la Buy Box' && x.stock > 0);
            if (rent.length) ligne(rent.length, 'warn', `Buy Box perdue${rent.length > 1 ? 's' : ''} à reprendre`, 'Prix de la Buy Box au-dessus de votre plancher : vous pouvez vous aligner', 'Voir', "switchTab('offres');setOffresFiltre('perdues')");
            const mod = fichesAmazon.filter(f => f.change_at && !f.vu).length;
            if (mod) ligne(mod, 'danger', `Fiche${mod > 1 ? 's' : ''} Amazon modifiée${mod > 1 ? 's' : ''}`, 'Titre ou image principale changé : vérifiez que c\'est toujours votre produit', 'Voir', "switchTab('offres');setOffresFiltre('fiches')");
        }
        const perim = products.filter(p => !p.vendu && p.date_peremption && (p.quantite || 0) > 0 && (new Date(p.date_peremption + 'T12:00:00') - Date.now()) < 90 * 86400000);
        if (perim.length) ligne(perim.length, 'danger', `Produit${perim.length > 1 ? 's' : ''} bientôt périmé${perim.length > 1 ? 's' : ''}`, 'Péremption dans moins de 90 jours (Amazon refuse sous 50 jours)', 'Voir', "switchTab('stockage-fba');displayAnciennete()");
    } catch (e) { console.warn('À faire (offres):', e); }
}
