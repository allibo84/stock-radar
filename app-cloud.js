// ═══════════════════════════════════════════════
// STOCK RADAR V4 - app-cloud.js
// ═══════════════════════════════════════════════

// ── Toast notification system ──
function showToast(type, title, message, duration = 4000) {
    const container = document.getElementById('toast-container');
    if (!container) return;
    const icons = { success: '✓', error: '✕', warning: '⚠', info: 'ℹ' };
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.innerHTML = `<span class="toast-icon">${icons[type] || 'ℹ'}</span><div class="toast-body"><div class="toast-title">${escapeHtml(title)}</div>${message ? `<div class="toast-msg">${escapeHtml(message)}</div>` : ''}</div>`;
    container.appendChild(toast);
    setTimeout(() => {
        toast.style.opacity = '0';
        toast.style.transform = 'translateX(20px)';
        toast.style.transition = 'all .3s ease';
        setTimeout(() => toast.remove(), 300);
    }, duration);
}
function toastSuccess(title, msg) { showToast('success', title, msg); }
function toastError(title, msg)   { showToast('error',   title, msg, 6000); }
function toastWarning(title, msg) { showToast('warning', title, msg, 5000); }
function toastInfo(title, msg)    { showToast('info',    title, msg); }

// ── Async confirm dialog (replaces browser confirm()) ──
function srConfirm(message, title = 'Confirmer', danger = false, libelle = '') {
    return new Promise(resolve => {
        const existing = document.getElementById('sr-confirm-modal');
        if (existing) existing.remove();
        const modal = document.createElement('div');
        modal.id = 'sr-confirm-modal';
        modal.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:9998;display:flex;align-items:center;justify-content:center;padding:20px;backdrop-filter:blur(2px);';
        const btnColor = danger ? 'var(--danger)' : 'var(--brand)';
        const btnLabel = libelle || (danger ? 'Supprimer' : 'Confirmer');
        modal.innerHTML = `
            <div style="background:var(--bg-elevated);border-radius:var(--radius-xl);padding:28px;max-width:420px;width:100%;border:1px solid var(--border);box-shadow:var(--shadow-lg);">
                <div style="font-size:15px;font-weight:700;color:var(--text-1);margin-bottom:10px;">${escapeHtml(title)}</div>
                <div style="font-size:13.5px;color:var(--text-2);line-height:1.6;margin-bottom:22px;white-space:pre-line;">${escapeHtml(message)}</div>
                <div style="display:flex;gap:10px;justify-content:flex-end;">
                    <button id="sr-confirm-cancel" style="padding:9px 18px;border-radius:var(--radius);border:1.5px solid var(--border);background:var(--bg-elevated);color:var(--text-1);font-size:13.5px;font-weight:500;cursor:pointer;font-family:inherit;">Annuler</button>
                    <button id="sr-confirm-ok" style="padding:9px 18px;border-radius:var(--radius);border:none;background:${btnColor};color:white;font-size:13.5px;font-weight:600;cursor:pointer;font-family:inherit;">${btnLabel}</button>
                </div>
            </div>`;
        document.body.appendChild(modal);
        const cleanup = (result) => { modal.remove(); resolve(result); };
        modal.querySelector('#sr-confirm-ok').onclick = () => cleanup(true);
        modal.querySelector('#sr-confirm-cancel').onclick = () => cleanup(false);
        modal.onclick = (e) => { if (e.target === modal) cleanup(false); };
    });
}

// sb est créé dans config.js
let fournisseurs = [], achats = [], products = [], mouvements = [], ventes = [], retours = [];
let retoursTableAbsente = false, retoursPage = 1;
let ventesPage = 1, ventesCleFiltres = null;
let currentPhotos = [], currentVenteProductId = null;
let activeStockView = 'all';
let stockCurrentPage = 1;
let stockPerPage = 25;
let achatsCurrentPage = 1, achatsPerPage = 25, achatsCleFiltres = null;
try { const n = parseInt(localStorage.getItem('achatsPerPage')); if ([10, 25, 50, 100].includes(n)) achatsPerPage = n; } catch (e) {}
let charts = {};
let achatsFiltersInit = false, grossisteData = null;
let realtimeChannel = null;

// Bandeau « À traiter » de l'accueil : réduit à une ligne par défaut, la flèche l'ouvre en entier
function basculerATraiter() {
    const b = document.getElementById('atraiter');
    if (!b) return;
    b.classList.toggle('replie');
    majFlecheATraiter();
}
function majFlecheATraiter() {
    const b = document.getElementById('atraiter'), f = document.getElementById('atraiter-fleche'), l = document.getElementById('dash-alerts');
    if (!b || !f || !l) return;
    const replie = b.classList.contains('replie');
    const n = l.querySelectorAll('.atraiter-item').length;
    f.setAttribute('aria-expanded', String(!replie));
    // Les 5 premières actions sont toujours visibles ; le bouton montre les autres
    f.textContent = replie ? `Tout voir (${n})` : 'Réduire';
    f.style.display = n > 5 ? '' : 'none';
}
window.addEventListener('resize', () => majFlecheATraiter());

// ═══════ DATA LOADING ═══════
async function loadAllData() {
    try {
        await Promise.all([
            loadFournisseurs().catch(e => console.warn('Fournisseurs:', e)),
            loadAchats().catch(e => console.warn('Achats:', e)),
            loadProducts().catch(e => console.warn('Produits:', e)),
            loadMouvements().catch(e => console.warn('Mouvements:', e)),
            loadFactures().catch(e => console.warn('Factures:', e)),
            loadFournitures().catch(e => console.warn('Fournitures:', e)),
            loadVentes().catch(e => console.warn('Ventes:', e)),
            loadRetours().catch(e => console.warn('Retours:', e)),
            loadAnalyse().catch(e => console.warn('Analyse:', e)),
            loadEntrepot().catch(e => console.warn('Entrepôt:', e)),
            (typeof loadAnnonces === 'function' ? loadAnnonces() : Promise.resolve()).catch(e => console.warn('Annonces:', e)),
            (typeof loadStockage === 'function' ? loadStockage() : Promise.resolve()).catch(e => console.warn('Stockage:', e)),
            (typeof loadSynchro === 'function' ? loadSynchro() : Promise.resolve()).catch(e => console.warn('Synchro:', e)),
            (typeof loadAlias === 'function' ? loadAlias() : Promise.resolve()).catch(e => console.warn('Alias:', e)),
            (typeof loadReclamations === 'function' ? loadReclamations() : Promise.resolve()).catch(e => console.warn('Réclamations:', e)),
            (typeof loadOffres === 'function' ? loadOffres() : Promise.resolve()).catch(e => console.warn('Offres:', e)),
        ]);
        if (typeof loadAmazonPlus === 'function') loadAmazonPlus().catch(e => console.warn('Amazon plus:', e)).then(() => { if (typeof repricerFond === 'function') repricerFond(); });
        // Réglages de rentabilité du compte (TVA…), identiques sur tous les appareils
        if (typeof chargerReglagesCompte === 'function') await Promise.race([chargerReglagesCompte().catch(e => console.warn('Réglages:', e)), new Promise(r => setTimeout(r, 5000))]);
    } catch (e) { console.error('Erreur chargement:', e); }
    document.getElementById('loading').style.display = 'none';
    document.getElementById('main-content').style.display = 'block';
    updateDashboard();
    setupRealtimeSync();
    // Ouvert dans le panneau de l'extension Chrome : uniquement le scan, sans appliquer les synchros (l'onglet principal s'en charge)
    if (modePanneau()) { demarrerModePanneau(); return; }
    if (location.hash.length > 1 && pageExiste(location.hash.slice(1))) allerPageDepuisAdresse();   // actualisation : on reste sur la page ouverte
    if (typeof appliquerSynchroServeur === 'function') setTimeout(appliquerSynchroServeur, 3000);
}

// ───────── Mode panneau : Stock Radar dans le panneau latéral de l'extension Chrome ─────────
function modePanneau() { return new URLSearchParams(location.search).get('panneau') === 'scan'; }
function scannerDepuisPanneau(code) {
    code = String(code || '').trim(); if (!code) return;
    switchTab('scan-achat');
    const inp = document.getElementById('scan-achat-code'); if (!inp) return;
    if (inp.value === code && typeof scanResultat !== 'undefined' && scanResultat && scanResultat.code === code.toUpperCase()) return;
    inp.value = code;
    if (typeof lancerScanAchat === 'function') lancerScanAchat();
}
function demarrerModePanneau() {
    document.body.classList.add('mode-panneau');
    switchTab('scan-achat');
    const code = new URLSearchParams(location.search).get('code');
    if (code) scannerDepuisPanneau(code);
    // L'extension envoie l'ASIN de la page Amazon ouverte, ou un code sélectionné
    window.addEventListener('message', (e) => {
        if (!/^chrome-extension:\/\//.test(e.origin)) return;
        if (e.data && e.data.type === 'SR_SCAN') scannerDepuisPanneau(e.data.code);
    });
    try { window.parent.postMessage({ type: 'SR_PANNEAU_PRET' }, '*'); } catch (e) { /* hors extension */ }
}

// Lit une table en entier, par pages de 1000 : Supabase plafonne chaque requête à
// 1000 lignes, et au-delà les plus anciennes disparaissaient en silence des écrans
// et des totaux. Le tri secondaire sur id rend la pagination stable.
async function chargerTable(table, colTri, ascendant, libelle) {
    const PAS = 1000;
    const uid = getUserFilter();
    const page = (debut, compter) => {
        let query = sb.from(table).select('*', compter ? { count: 'exact' } : undefined)
            .order(colTri, { ascending: ascendant })
            .order('id', { ascending: true })
            .range(debut, debut + PAS - 1);
        if (uid) query = query.eq('user_id', uid);
        return query;
    };
    // Première page avec le nombre total, puis toutes les autres en même temps (6 à la fois) :
    // 16 000 ventes se chargent en 3 allers-retours au lieu de 17 à la suite.
    const premiere = await page(0, true);
    if (premiere.error) { console.warn('Erreur ' + libelle + ':', premiere.error.message); return []; }
    const lignes = [...(premiere.data || [])];
    const total = premiere.count ?? lignes.length;
    if (lignes.length < PAS || total <= PAS) return lignes;
    const debuts = [];
    for (let d = PAS; d < total; d += PAS) debuts.push(d);
    const pages = new Array(debuts.length);
    let incomplet = false;
    for (let i = 0; i < debuts.length; i += 6) {
        const lot = await Promise.all(debuts.slice(i, i + 6).map(d => page(d, false)));
        lot.forEach((r, k) => { if (r.error) { incomplet = true; console.warn('Erreur ' + libelle + ':', r.error.message); } pages[i + k] = r.data || []; });
    }
    pages.forEach(p => lignes.push(...p));
    // Une ligne ajoutée pendant le chargement peut décaler les pages : on écarte les doublons éventuels
    const vus = new Set(), uniques = lignes.filter(l => l.id == null || (!vus.has(l.id) && vus.add(l.id)));
    if (incomplet) toastError('Chargement incomplet', `Seule une partie des ${libelle} a pu être chargée (${uniques.length} lignes). Rechargez la page.`);
    return uniques;
}

// Clés des commandes Amazon déjà en base (paginé pour la même raison)
async function amzClesDejaImportees(uid) {
    const PAS = 1000;
    const cles = new Set();
    for (let debut = 0; ; debut += PAS) {
        const { data, error } = await sb.from('ventes').select('amazon_order_id')
            .eq('user_id', uid).neq('amazon_order_id', '')
            .order('id', { ascending: true })
            .range(debut, debut + PAS - 1);
        if (error) throw new Error('Lecture des ventes déjà importées : ' + error.message);
        (data || []).forEach(v => cles.add(v.amazon_order_id));
        if (!data || data.length < PAS) break;
    }
    return cles;
}

async function loadFournisseurs() {
    const data = await chargerTable('fournisseurs', 'nom', true, 'fournisseurs');
    fournisseurs = data || [];
    displayFournisseurs();
    updateFournisseursSelect();
}

async function loadAchats() {
    const data = await chargerTable('achats', 'date_achat', false, 'achats');
    achats = data || [];
    populateAchatsFilters();
    displayAchats();
    displayFournisseurs(); // le nombre d'achats par fournisseur dépend des achats
}

async function loadProducts() {
    const data = await chargerTable('produits', 'date_ajout', false, 'produits');
    products = (data || []).map(p => ({
        ...p,
        etat_stock: p.etat_stock ?? 'neuf',
        statut: p.statut ?? 'recu',
        emplacement: p.emplacement ?? '',
        seuil_stock: p.seuil_stock ?? 0,
        qte_fba: p.qte_fba ?? 0,
        qte_fbm: p.qte_fbm ?? 0,
        qte_entrepot: p.qte_entrepot ?? (p.quantite ?? 1),
        quantite: p.quantite ?? ((p.qte_fba ?? 0) + (p.qte_fbm ?? 0) + (p.qte_entrepot ?? 0)),
        amazon_fba: p.amazon_fba ?? false,
        amazon_fbm: p.amazon_fbm ?? false,
    }));
    displayStock();
    updateDashboard();
    displayAlertes();
}

async function loadMouvements() {
    let query = sb.from('mouvements').select('*').order('created_at', { ascending: false }).limit(200);
    const uid = getUserFilter();
    if (uid) query = query.eq('user_id', uid);
    const { data, error } = await query;
    if (error) console.warn('Erreur mouvements:', error.message);
    mouvements = data || [];
    displayMouvements();
}

async function loadVentes() {
    const data = await chargerTable('ventes', 'date_vente', false, 'ventes');
    ventes = data || [];
    displayVentes();
    if (document.getElementById('tva')?.classList.contains('active') && typeof displayTva === 'function') displayTva();
}

// ═══════ RETOURS (remboursements clients lus dans le rapport de transactions) ═══════
async function loadRetours() {
    const uid = getUserFilter();
    const lignes = [];
    retoursTableAbsente = false;
    for (let debut = 0; ; debut += 1000) {
        let q = sb.from('retours').select('*').order('date_retour', { ascending: false }).order('id', { ascending: true }).range(debut, debut + 999);
        if (uid) q = q.eq('user_id', uid);
        const { data, error } = await q;
        if (error) { retoursTableAbsente = /retours/i.test(error.message || '') || error.code === '42P01' || error.code === 'PGRST205'; console.warn('Erreur retours:', error.message); break; }
        lignes.push(...(data || []));
        if (!data || data.length < 1000) break;
    }
    retours = lignes;
    if (typeof verifierDevenirRetours === 'function' && !retoursTableAbsente) { retoursDevenirOk = null; await verifierDevenirRetours(); }
    if (document.getElementById('retours')?.classList.contains('active')) displayRetours();
    if (document.getElementById('tva')?.classList.contains('active') && typeof displayTva === 'function') displayTva();
    updateDashboard();
}

// Date d'une ligne du rapport de transactions, quelle que soit la langue du pays :
// « 5 juil. 2026 10:15:22 UTC », « 05.07.2026 10:15:22 UTC », « 5 Jul 2026 … », « 2026-07-05T… ».
function parseDateTransaction(brut) {
    const t = String(brut || '').trim();
    if (!t) return null;
    const p2 = (n) => String(n).padStart(2, '0');
    let m = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return `${m[1]}-${m[2]}-${m[3]}`;
    m = t.match(/^(\d{1,2})[./](\d{1,2})[./](\d{4})/);
    if (m) return `${m[3]}-${p2(m[2])}-${p2(m[1])}`;
    m = t.match(/^(\d{1,2})\.?\s+([^\s\d]+)\s+(\d{4})/);
    if (!m) return null;
    const mot = m[2].toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\./g, '');
    const MOIS = [['sty', 1], ['lut', 2], ['kwi', 4], ['maj', 5], ['cze', 6], ['lip', 7], ['sie', 8], ['wrz', 9], ['paz', 10], ['lis', 11], ['gru', 12], ['jan', 1], ['gen', 1], ['ene', 1], ['fev', 2], ['feb', 2], ['mar', 3], ['mrt', 3], ['maa', 3], ['avr', 4], ['apr', 4], ['abr', 4], ['mai', 5], ['may', 5], ['mag', 5], ['mei', 5],
        ['juin', 6], ['jun', 6], ['giu', 6], ['juil', 7], ['jul', 7], ['lug', 7], ['aou', 8], ['aug', 8], ['ago', 8], ['sep', 9], ['set', 9], ['oct', 10], ['okt', 10], ['ott', 10], ['nov', 11], ['dec', 12], ['dez', 12], ['dic', 12]];
    const trouve = MOIS.find(([prefixe]) => mot.startsWith(prefixe));
    return trouve ? `${m[3]}-${p2(trouve[1])}-${p2(m[1])}` : null;
}

function paysRetour(marketplace) {
    const m = String(marketplace || '').toLowerCase();
    const PAYS = [['.fr', 'France'], ['.de', 'Allemagne'], ['.it', 'Italie'], ['.es', 'Espagne'], ['.nl', 'Pays-Bas'], ['.com.be', 'Belgique'], ['.ie', 'Irlande'], ['.co.uk', 'Royaume-Uni'], ['.pl', 'Pologne'], ['.se', 'Suède']];
    const t = PAYS.find(([suffixe]) => m.endsWith(suffixe));
    return t ? t[1] : (marketplace || 'Non précisé');
}

function retoursFiltres() {
    const q = (document.getElementById('retours-search')?.value || '').trim().toLowerCase();
    const pays = document.getElementById('retours-filter-pays')?.value || '';
    const du = document.getElementById('retours-filter-from')?.value || '';
    const au = document.getElementById('retours-filter-to')?.value || '';
    return retours.filter(r => {
        if (q && !((r.produit_nom || '').toLowerCase().includes(q) || (r.amazon_order_id || '').toLowerCase().includes(q) || (r.sku || '').toLowerCase().includes(q))) return false;
        if (pays && paysRetour(r.marketplace) !== pays) return false;
        if (du && (!r.date_retour || r.date_retour < du)) return false;
        if (au && (!r.date_retour || r.date_retour > au)) return false;
        return true;
    });
}

function displayRetours() {
    const c = document.getElementById('retours-container');
    if (!c) return;
    const aide = document.getElementById('retours-aide');
    if (aide) {
        aide.style.display = (retoursTableAbsente || !retours.length) ? 'block' : 'none';
        aide.textContent = retoursTableAbsente
            ? 'La table des retours n\'existe pas encore dans Supabase. Exécutez migration-retours.sql dans le SQL Editor, puis rechargez la page.'
            : 'Aucun retour enregistré. Les retours viennent du rapport de transactions Amazon : déposez-le dans Ventes > Import Amazon > « Précision des frais », puis cliquez « Enregistrer les remboursements ».';
    }
    // Liste des pays du filtre (reconstruite sans perdre la sélection)
    const sel = document.getElementById('retours-filter-pays');
    if (sel) {
        const actuel = sel.value;
        const pays = [...new Set(retours.map(r => paysRetour(r.marketplace)))].sort();
        sel.innerHTML = '<option value="">Tous les pays</option>' + pays.map(x => `<option value="${escapeHtml(x)}">${escapeHtml(x)}</option>`).join('');
        sel.value = pays.includes(actuel) ? actuel : '';
    }

    const list = retoursFiltres();
    if (typeof majDevenirRetours === 'function') majDevenirRetours(list);
    const unites = list.reduce((s, r) => s + (r.quantite || 0), 0);
    const rembourse = list.reduce((s, r) => s + (r.montant_produit || 0), 0);
    const net = list.reduce((s, r) => s + (r.total || 0), 0);
    const resume = document.getElementById('retours-resume');
    if (resume) {
        const unitesVendues = ventes.filter(v => v.amazon_order_id).reduce((s, v) => s + (v.quantite || 0), 0);
        // Taux calculé seulement sur les retours dont la vente est dans Stock Radar : sinon des retours
        // de ventes jamais importées (avant le premier import) gonfleraient le pourcentage.
        const unitesRattachees = retours.filter(r => r.vente_id).reduce((s, r) => s + (r.quantite || 0), 0);
        const taux = unitesVendues > 0 && list.length === retours.length ? ` · taux de retour sur les ventes importées : ${(unitesRattachees / unitesVendues * 100).toFixed(1)} %` : '';
        resume.textContent = `${list.length}${list.length !== retours.length ? ' / ' + retours.length : ''} remboursement${list.length > 1 ? 's' : ''} · ${unites} unité${unites > 1 ? 's' : ''} · ${fmtEur(rembourse)} de produits remboursés · effet net sur le compte : ${fmtEur(net)}${taux}`;
    }

    // Produits les plus retournés (sur la sélection), avec leur taux de retour quand les ventes sont connues
    const parProduit = {};
    list.forEach(r => {
        const cle = r.produit_id ? 'p' + r.produit_id : 'n' + (r.produit_nom || r.sku || '?');
        const o = parProduit[cle] = parProduit[cle] || { nom: r.produit_nom || r.sku || 'Produit non identifié', produit_id: r.produit_id, qte: 0, montant: 0 };
        o.qte += r.quantite || 0; o.montant += r.montant_produit || 0;
    });
    const venduParProduit = {};
    ventes.forEach(v => { if (v.amazon_order_id && v.produit_id) venduParProduit[v.produit_id] = (venduParProduit[v.produit_id] || 0) + (v.quantite || 0); });
    const top = Object.values(parProduit).sort((a, b) => b.qte - a.qte).slice(0, 8);
    const zoneTop = document.getElementById('retours-top');
    if (zoneTop) zoneTop.innerHTML = top.length ? top.map(o => {
        const vendu = o.produit_id ? (venduParProduit[o.produit_id] || 0) : 0;
        return `<div class="retours-top-ligne"><span class="retours-top-nom" title="${escapeHtml(o.nom)}">${escapeHtml(o.nom)}</span><span class="retours-top-nb">${o.qte} u.</span><span class="retours-top-taux" title="Unités retournées / unités vendues sur Amazon">${vendu > 0 ? (o.qte / vendu * 100).toFixed(0) + ' %' : '–'}</span></div>`;
    }).join('') : '<p style="color:var(--text-2);font-size:13px;">Rien à afficher.</p>';

    // Retours par mois (12 derniers mois présents dans la sélection)
    if (typeof Chart !== 'undefined') {
        const parMois = {};
        list.forEach(r => { const mo = String(r.date_retour || '').slice(0, 7); if (mo) parMois[mo] = (parMois[mo] || 0) + (r.quantite || 0); });
        const cles = Object.keys(parMois).sort().slice(-12);
        if (charts.retoursMois) charts.retoursMois.destroy();
        const cv = document.getElementById('chartRetoursMois');
        if (cv) charts.retoursMois = new Chart(cv, { type: 'bar', data: { labels: cles.map(k => new Date(+k.slice(0, 4), +k.slice(5) - 1, 1).toLocaleDateString('fr-FR', { month: 'short', year: '2-digit' })), datasets: [{ label: 'Unités retournées', data: cles.map(k => parMois[k]), backgroundColor: 'rgba(192,57,43,0.75)' }] }, options: { responsive: true, plugins: { legend: { display: false } } } });
    }

    const listeTable = typeof filtrerParDevenir === 'function' ? filtrerParDevenir(list) : list;
    if (!listeTable.length) { c.innerHTML = retours.length ? '<div class="empty-state"><h3>Aucun retour ne correspond à ces filtres</h3></div>' : ''; return; }
    const devenirOk = typeof pillDevenir === 'function' && retoursDevenirOk !== false;
    const PAR_PAGE = 50, totalPages = Math.max(1, Math.ceil(listeTable.length / PAR_PAGE));
    if (retoursPage > totalPages) retoursPage = totalPages;
    const debut = (retoursPage - 1) * PAR_PAGE;
    let h = '<div class="products-table"><table class="achats-table retours-table"><thead><tr><th>Date</th><th>Produit</th><th>Pays</th><th class="num">Qté</th><th class="num">Repris par Amazon</th>' + (devenirOk ? '<th>Devenir</th><th class="num">Perte réelle</th><th></th>' : '<th class="num">Produit remboursé</th>') + '</tr></thead><tbody>';
    listeTable.slice(debut, debut + PAR_PAGE).forEach(r => {
        const aTraiter = devenirOk && !r.devenir;
        h += `<tr style="cursor:${devenirOk ? 'pointer' : 'default'};" ${devenirOk ? `onclick="openDevenirRetour(${r.id})"` : ''}>
            <td style="white-space:nowrap;">${r.date_retour ? new Date(r.date_retour).toLocaleDateString('fr-FR') : '-'}</td>
            <td><div class="achat-nom">${escapeHtml(r.produit_nom || 'Produit non identifié')}</div><div class="achat-codes"><span class="code-copiable">${boutonCopier(r.amazon_order_id, 'n° de commande')}<span class="code-lib">Commande</span><span>${escapeHtml(r.amazon_order_id || '-')}</span></span><span class="code-copiable">${boutonCopier(r.sku, 'SKU')}<span class="code-lib">SKU</span><span>${escapeHtml(r.sku || '-')}</span></span>${r.produit_id ? '' : '<span class="pill pill-warn">non rattaché au stock</span>'}</div></td>
            <td>${escapeHtml(paysRetour(r.marketplace))}</td>
            <td class="num"><strong>${r.quantite || 0}</strong></td>
            <td class="num" style="font-weight:600;color:${(r.total || 0) < 0 ? 'var(--danger)' : 'var(--text-1)'};">${fmtEur(r.total || 0)}</td>
            ${devenirOk ? `<td>${pillDevenir(r)}${r.disposition && r.devenir_source === 'amazon' ? `<div class="sous-prix" style="margin-top:3px;">${escapeHtml(libRaison(r.raison_retour))}</div>` : ''}</td>
            <td class="num" style="font-weight:600;color:${perteReelle(r) < 0 ? 'var(--danger)' : 'var(--success)'};">${fmtEur(perteReelle(r))}</td>
            <td class="retours-actions" onclick="event.stopPropagation()">${aTraiter || r.devenir === 'invendable_amazon' || r.devenir === 'recu' ? `<button type="button" class="pill-btn" onclick="openRemiseStock(${r.id})" title="Ajouter l'unité à votre stock (entrepôt ou Vinted) pour la revendre">Remettre en stock</button>` : ''}${aTraiter || r.devenir === 'invendable_amazon' ? `<button type="button" class="pill-btn" onclick="devenirRapide(${r.id},'recu')" title="Le produit est arrivé chez vous">Reçu</button>` : ''}${r.devenir === 'recu' || aTraiter || r.devenir === 'invendable_amazon' ? `<button type="button" class="pill-btn" onclick="openDevenirRetour(${r.id})" title="Revendu, au rebut…">Devenir…</button>` : ''}</td>` : `<td class="num">${fmtEur(r.montant_produit || 0)}</td>`}
        </tr>`;
    });
    h += '</tbody></table></div>';
    if (totalPages > 1) {
        h += `<div class="pagination-bar"><div class="pagination-info">${debut + 1}–${Math.min(debut + PAR_PAGE, listeTable.length)} sur ${listeTable.length} retours</div><div class="pagination-controls">
            <button class="page-btn" onclick="retoursPage--; displayRetours()" ${retoursPage === 1 ? 'disabled' : ''} aria-label="Page précédente">‹</button>
            <span class="page-btn" style="cursor:default;border:none;">${retoursPage} / ${totalPages}</span>
            <button class="page-btn" onclick="retoursPage++; displayRetours()" ${retoursPage === totalPages ? 'disabled' : ''} aria-label="Page suivante">›</button></div></div>`;
    }
    c.innerHTML = h;
}

function exportRetours() {
    const list = retoursFiltres();
    if (!list.length) return toastInfo('Rien à exporter', 'Aucun retour dans la sélection.');
    const q = (x) => '"' + String(x ?? '').replace(/"/g, '""') + '"';
    const num = (n) => String((n || 0).toFixed(2)).replace('.', ',');
    const avecDevenir = typeof DEVENIRS !== 'undefined' && retoursDevenirOk !== false;
    let csv = '﻿Date;Produit;Commande;SKU;Pays;Quantité;Produit remboursé;Effet net' + (avecDevenir ? ';Devenir;Canal de revente;Valeur récupérée;Perte réelle;Note' : '') + '\n';
    list.forEach(r => { csv += [q(r.date_retour || ''), q(r.produit_nom), q(r.amazon_order_id), q(r.sku), q(paysRetour(r.marketplace)), r.quantite || 0, num(r.montant_produit), num(r.total)].concat(avecDevenir ? [q(DEVENIRS[devenirDe(r)].lib), q(r.canal_revente), num(r.valeur_recuperee), num(perteReelle(r)), q(r.note_devenir)] : []).join(';') + '\n'; });
    downloadCSV(csv, 'retours-amazon-' + dateLocaleISO(new Date()) + '.csv');
}

function setupRealtimeSync() {
    if (realtimeChannel) {
        sb.removeChannel(realtimeChannel);
        realtimeChannel = null;
    }
    realtimeChannel = sb.channel('db-changes')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'produits' }, () => loadProducts())
        .on('postgres_changes', { event: '*', schema: 'public', table: 'achats' }, () => loadAchats())
        .on('postgres_changes', { event: '*', schema: 'public', table: 'fournisseurs' }, () => loadFournisseurs())
        .on('postgres_changes', { event: '*', schema: 'public', table: 'mouvements' }, () => loadMouvements())
        .on('postgres_changes', { event: '*', schema: 'public', table: 'ventes' }, () => loadVentes())
        .on('postgres_changes', { event: '*', schema: 'public', table: 'retours' }, () => loadRetours())
        .on('postgres_changes', { event: '*', schema: 'public', table: 'amazon_operations' }, () => loadAmazonOps())
        .on('postgres_changes', { event: '*', schema: 'public', table: 'envois_fba' }, () => loadEnvoisFba())
        .on('postgres_changes', { event: '*', schema: 'public', table: 'emplacements' }, () => loadEntrepot())
        .on('postgres_changes', { event: '*', schema: 'public', table: 'rangements' }, () => loadEntrepot())
        .on('postgres_changes', { event: '*', schema: 'public', table: 'factures' }, () => loadFactures())
        .on('postgres_changes', { event: '*', schema: 'public', table: 'fournitures' }, () => loadFournitures())
        .subscribe();
}

// ═══════ NAVIGATION ═══════
const GROUPES_MENU = {
    'achats': [['achats', 'Achats'], ['scan-achat', 'Scan avant achat'], ['analyses-fichiers', 'Analyse de fichiers'], ['import-grossiste', 'Import grossiste'], ['fournisseurs', 'Fournisseurs'], ['fournitures', 'Fournitures & frais']],
    'stock': [['stock', 'Mon stock'], ['entrepot', 'Entrepôt'], ['reassort', 'Réassort'], ['decisions', 'Décisions'], ['sante', 'Santé des données'], ['envois-fba', 'Envois FBA'], ['recalage', 'Recalage FBA'], ['stockage-fba', 'Stockage FBA'], ['offres', 'Offres & Buy Box'], ['repricer', 'Repricer'], ['nouveau-produit', 'Nouveau produit'], ['mouvements', 'Journal des mouvements'], ['inventaire', 'Inventaire']],
    'ventes': [['ventes', 'Mes ventes'], ['a-completer', 'Ventes à compléter'], ['classement', 'Meilleurs produits'], ['retours', 'Retours'], ['vinted-lbc', 'Vinted / Leboncoin'], ['remboursements-fba', 'Remboursements FBA'], ['recuperer', 'Argent à récupérer'], ['tva', 'TVA'], ['tresorerie', 'Trésorerie'], ['import-amazon', 'Import Amazon']],
    'outils-export': [['outils-export', 'Export & sauvegarde'], ['aide', 'Aide & raccourcis']],
};

// Historique du navigateur : chaque page a son adresse (#achats, #envois-fba…), pour que
// « actualiser » reste sur la page et que le bouton retour revienne à la page précédente.
let navDepuisHistorique = false;
const pageExiste = (id) => !!id && !!document.getElementById(id)?.classList.contains('tab-content');
function majHistoriquePage(tabName) {
    if (navDepuisHistorique || modePanneau()) return;
    const h = tabName === 'dashboard' ? '' : '#' + tabName;
    if (location.hash === h || (!h && !location.hash)) return;
    try { history.pushState({ tab: tabName }, '', h || location.pathname + location.search); } catch (e) { /* adresse non modifiable */ }
}
function allerPageDepuisAdresse() {
    if (modePanneau()) return;
    const t = location.hash.slice(1);
    navDepuisHistorique = true;
    try { switchTab(pageExiste(t) ? t : 'dashboard'); } finally { navDepuisHistorique = false; }
}
window.addEventListener('popstate', () => { if (document.getElementById('main-content')?.style.display === 'block') allerPageDepuisAdresse(); });

function switchTab(tabName) {
    // Sans ça, la caméra reste allumée en arrière-plan et continue d'écrire dans le formulaire
    if (tabName !== 'nouveau-produit') stopScanner();
    if (tabName !== 'inventaire') stopInventaireScanner();
    document.querySelectorAll('.tab-content').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.menu-item').forEach(m => m.classList.remove('active'));
    const tab = document.getElementById(tabName);
    if (tab) tab.classList.add('active');
    // Le menu n'a que 5 entrées : chaque page allume l'entrée de son groupe,
    // et les autres pages du groupe sont proposées en sous-onglets.
    const groupe = Object.keys(GROUPES_MENU).find(g => GROUPES_MENU[g].some(t => t[0] === tabName));
    const menuItem = document.querySelector(`.menu-item[data-tab="${groupe || tabName}"]`);
    if (menuItem) menuItem.classList.add('active');
    if (typeof majMenuActif === 'function') majMenuActif(tabName);     // menu par sections (app-menu.js)
    const barre = document.getElementById('sous-onglets-bar');
    if (barre) {
        barre.innerHTML = groupe ? `<div class="sous-onglets" role="tablist">${GROUPES_MENU[groupe].map(([id, libelle]) =>
            `<button type="button" role="tab" aria-selected="${id === tabName}" class="sous-onglet${id === tabName ? ' active' : ''}" onclick="switchTab('${id}')">${libelle}</button>`).join('')}</div>` : '';
    }
    document.querySelectorAll('#nav-mobile button').forEach(b => {
        if (b.dataset.nav === tabName || (b.dataset.pages || '').split(' ').includes(tabName)) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    document.getElementById('sidebar').classList.remove('open');
    document.getElementById('overlay').style.display = 'none';
    if (tabName === 'stock') displayStock();
    if (tabName === 'dashboard') updateDashboard();
    if (tabName === 'ventes') displayVentes();
    if (tabName === 'retours') displayRetours();
    if (tabName === 'a-completer' && typeof displayACompleter === 'function') displayACompleter();
    if (tabName === 'vinted-lbc' && typeof displayVinted === 'function') displayVinted();
    if (tabName === 'tva' && typeof displayTva === 'function') displayTva();
    if (tabName === 'tva' && typeof displayReglagesRenta === 'function') displayReglagesRenta();
    if (tabName === 'reassort') displayReassort();
    if (tabName === 'entrepot') displayEntrepot();
    if (tabName !== 'entrepot' && typeof arreterCameraRangement === 'function') arreterCameraRangement();
    if (tabName === 'classement') displayClassement();
    if (tabName === 'remboursements-fba') displayRemboursementsFba();
    if (tabName === 'envois-fba') displayEnvoisFba();
    if (tabName === 'recalage' && typeof displayRecalage === 'function') displayRecalage();
    if (tabName === 'stockage-fba' && typeof displayStockage === 'function') displayStockage();
    if (tabName === 'stockage-fba' && typeof displayAnciennete === 'function') displayAnciennete();
    if (tabName === 'offres' && typeof displayOffres === 'function') displayOffres();
    if (tabName === 'import-amazon' && typeof displaySynchroEtat === 'function') displaySynchroEtat();
    if (tabName === 'sante' && typeof displaySante === 'function') displaySante();
    if (tabName === 'decisions' && typeof displayDecisions === 'function') displayDecisions();
    if (tabName === 'tresorerie' && typeof displayTresorerie === 'function') displayTresorerie();
    if (tabName === 'recuperer' && typeof displayRecuperer === 'function') displayRecuperer();
    if (tabName === 'analyses-fichiers' && typeof chargerAnalyses === 'function') chargerAnalyses().then(displayAnalysesFichiers);
    if (tabName === 'fournitures') displayChargesAmazon();
    if (typeof afficherAmazonPlus === 'function') afficherAmazonPlus(tabName, true);
    if (tabName === 'repricer' && typeof displayRepricer === 'function') displayRepricer();
    if (tabName === 'outils-export') loadSauvegardes();
    majHistoriquePage(tabName);
}

// Accès rapides du dashboard
function allerAchatsEnAttente() {
    const filtre = document.getElementById('filter-achat-recu');
    if (filtre) filtre.value = 'non';
    switchTab('achats');
    displayAchats();
}
function allerNouvelAchat() {
    switchTab('achats');
    const section = document.getElementById('achat-form-section');
    if (section && (section.style.display === 'none' || !section.style.display)) toggleAchatForm();
    section?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// Le menu se pilote aussi au clavier (Entrée ou Espace)
document.addEventListener('keydown', e => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const mi = e.target.closest && e.target.closest('.menu-item');
    if (mi && mi.dataset.tab) { e.preventDefault(); switchTab(mi.dataset.tab); }
});

document.addEventListener('click', e => {
    const mi = e.target.closest('.menu-item');
    if (mi && mi.dataset.tab) switchTab(mi.dataset.tab);
});

function escapeHtml(t) {
    if (t === null || t === undefined || t === '') return '';
    return String(t).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}

// ═══════ FOURNISSEURS ═══════
let factures = [];

function displayFournisseurs() {
    const c = document.getElementById('fournisseurs-container');
    if (!c) return;
    if (!fournisseurs.length) { c.innerHTML = '<div class="empty-state"><h3>Aucun fournisseur</h3></div>'; return; }
    
    let h = '';
    fournisseurs.forEach(f => {
        const nbAchats = achats.filter(a => a.fournisseur_nom === f.nom).length;
        const totalAchats = achats.filter(a => a.fournisseur_nom === f.nom).reduce((s, a) => s + ((a.prix_ttc || 0) * (a.quantite || 1)), 0);
        const catBadge = f.categorie_fournisseur ? `<span style="background:#27352a;color:white;padding:2px 8px;border-radius:10px;font-size:11px;">${escapeHtml(f.categorie_fournisseur)}</span>` : '';
        
        h += `<div class="fournisseur-card" onclick="openFournisseurModal(${f.id})">
            <div class="fournisseur-header">
                <div><strong style="font-size:16px;">${escapeHtml(f.nom)}</strong> ${catBadge}</div>
                <div style="display:flex;gap:8px;" onclick="event.stopPropagation()">
                    <button class="btn-small" style="background:#3498db;color:white;padding:5px 10px;border-radius:6px;" onclick="openFournisseurModal(${f.id})">👁️</button>
                    <button class="btn-small btn-delete" onclick="deleteFournisseur(${f.id})">🗑️</button>
                </div>
            </div>
            <div class="fournisseur-details">
                ${f.contact ? `<div class="fournisseur-detail">👤 <strong>${escapeHtml(f.contact)}</strong></div>` : ''}
                ${f.email ? `<div class="fournisseur-detail">📧 ${escapeHtml(f.email)}</div>` : ''}
                ${f.tel ? `<div class="fournisseur-detail">📞 ${escapeHtml(f.tel)}</div>` : ''}
                <div class="fournisseur-detail">🛒 <strong>${nbAchats}</strong> achats · <strong>${totalAchats.toFixed(2)}€</strong></div>
                ${f.delai_livraison ? `<div class="fournisseur-detail">🚚 ${escapeHtml(f.delai_livraison)}</div>` : ''}
                ${f.moq > 0 ? `<div class="fournisseur-detail">📦 MOQ: ${f.moq}</div>` : ''}
            </div>
        </div>`;
    });
    c.innerHTML = h;
}

document.getElementById('fournisseur-form')?.addEventListener('submit', async function(e) {
    e.preventDefault();
    const f = {
        nom: document.getElementById('f-nom').value.trim(),
        contact: document.getElementById('f-contact').value.trim(),
        email: document.getElementById('f-email').value.trim(),
        tel: document.getElementById('f-tel').value.trim(),
        adresse: document.getElementById('f-adresse').value.trim(),
        site_web: document.getElementById('f-siteweb')?.value.trim() || '',
        siret: document.getElementById('f-siret')?.value.trim() || '',
        tva_intra: document.getElementById('f-tva')?.value.trim() || '',
        conditions_paiement: document.getElementById('f-conditions')?.value.trim() || '',
        delai_livraison: document.getElementById('f-delai')?.value.trim() || '',
        moq: parseInt(document.getElementById('f-moq')?.value) || 0,
        franco: parseFloat(document.getElementById('f-franco')?.value) || 0,
        categorie_fournisseur: document.getElementById('f-categorie-fournisseur')?.value || '',
        notes: document.getElementById('f-notes').value.trim()
    };
    if (!f.nom) return toastError('Champ requis', 'Le nom du fournisseur est obligatoire.');
    f.user_id = getEffectiveUserId();
    const { error } = await sb.from('fournisseurs').insert([f]);
    if (error) return toastError('Erreur', error.message);
    this.reset();
    document.getElementById('fournisseur-form-section').style.display = 'none';
    await loadFournisseurs();
});

async function deleteFournisseur(id) {
    const f = fournisseurs.find(x => x.id === id);
    if (!await srConfirm(`Supprimer le fournisseur "${f?.nom || ''}" ?`, 'Supprimer', true)) return;
    await sb.from('fournisseurs').delete().eq('id', id);
    await loadFournisseurs();
    toastSuccess('Fournisseur supprimé');
}

// Fiche fournisseur modale
function openFournisseurModal(id) {
    const f = fournisseurs.find(x => x.id === id);
    if (!f) return;
    
    const fAchats = achats.filter(a => a.fournisseur_nom === f.nom);
    const totalAchats = fAchats.reduce((s, a) => s + ((a.prix_ttc || 0) * (a.quantite || 1)), 0);
    const fFactures = factures.filter(fa => fa.fournisseur_id === f.id);
    
    // Historique prix par EAN
    const prixParEAN = {};
    fAchats.forEach(a => {
        if (!a.ean) return;
        if (!prixParEAN[a.ean]) prixParEAN[a.ean] = { nom: a.nom, prix: [] };
        prixParEAN[a.ean].prix.push({ date: a.date_achat, ht: a.prix_ht || 0, ttc: a.prix_ttc || 0 });
    });

    const body = document.getElementById('fournisseur-modal-body');
    let h = `<h2 style="margin-bottom:5px;">${escapeHtml(f.nom)}</h2>
        <p style="color:var(--text-secondary);margin-bottom:20px;">${f.categorie_fournisseur ? f.categorie_fournisseur + ' · ' : ''}${fAchats.length} achats · ${totalAchats.toFixed(2)}€ total</p>
        
        <div class="detail-grid">
            <div class="detail-item"><div class="detail-label">Contact</div><div class="detail-value">${escapeHtml(f.contact||'-')}</div></div>
            <div class="detail-item"><div class="detail-label">Email</div><div class="detail-value">${f.email ? `<a href="mailto:${f.email}">${escapeHtml(f.email)}</a>` : '-'}</div></div>
            <div class="detail-item"><div class="detail-label">Téléphone</div><div class="detail-value">${f.tel ? `<a href="tel:${f.tel}">${escapeHtml(f.tel)}</a>` : '-'}</div></div>
            <div class="detail-item"><div class="detail-label">Adresse</div><div class="detail-value">${escapeHtml(f.adresse||'-')}</div></div>
            <div class="detail-item"><div class="detail-label">Site web</div><div class="detail-value">${f.site_web ? (/^https?:\/\//i.test(String(f.site_web).trim()) ? `<a href="${escapeHtml(String(f.site_web).trim())}" target="_blank" rel="noopener noreferrer">${escapeHtml(f.site_web)}</a>` : escapeHtml(f.site_web)) : '-'}</div></div>
            <div class="detail-item"><div class="detail-label">SIRET</div><div class="detail-value">${escapeHtml(f.siret||'-')}</div></div>
            <div class="detail-item"><div class="detail-label">TVA Intra.</div><div class="detail-value">${escapeHtml(f.tva_intra||'-')}</div></div>
            <div class="detail-item"><div class="detail-label">Conditions paiement</div><div class="detail-value">${escapeHtml(f.conditions_paiement||'-')}</div></div>
            <div class="detail-item"><div class="detail-label">Délai livraison</div><div class="detail-value">${escapeHtml(f.delai_livraison||'-')}</div></div>
            <div class="detail-item"><div class="detail-label">MOQ</div><div class="detail-value">${f.moq > 0 ? f.moq + ' unités' : '-'}</div></div>
            <div class="detail-item"><div class="detail-label">Franco de port</div><div class="detail-value">${f.franco > 0 ? f.franco.toFixed(2) + '€' : '-'}</div></div>
        </div>
        ${f.notes ? `<div style="margin:15px 0;padding:12px;background:var(--filter-bg);border-radius:8px;"><strong>Notes :</strong> ${escapeHtml(f.notes)}</div>` : ''}`;

    // Historique prix par produit
    const eanKeys = Object.keys(prixParEAN);
    if (eanKeys.length) {
        h += `<h3 style="margin:25px 0 10px;">📈 Historique prix par produit</h3>
        <div class="products-table"><table><thead><tr><th>EAN</th><th>Produit</th><th>Date</th><th>Prix HT</th><th>Prix TTC</th><th>Évolution</th></tr></thead><tbody>`;
        
        eanKeys.forEach(ean => {
            const item = prixParEAN[ean];
            const sorted = item.prix.sort((a, b) => new Date(a.date || 0) - new Date(b.date || 0));
            sorted.forEach((p, i) => {
                let evol = '';
                if (i > 0 && sorted[i-1].ttc > 0) {
                    const diff = ((p.ttc - sorted[i-1].ttc) / sorted[i-1].ttc * 100);
                    evol = diff > 0 ? `<span style="color:#e74c3c;">+${diff.toFixed(1)}% ↑</span>` : diff < 0 ? `<span style="color:#27ae60;">${diff.toFixed(1)}% ↓</span>` : '<span style="color:#95a5a6;">= 0%</span>';
                }
                h += `<tr><td>${codeCopiable(ean, 'EAN')}</td><td>${escapeHtml(item.nom||'')}</td><td>${p.date ? new Date(p.date).toLocaleDateString('fr-FR') : '-'}</td><td>${(p.ht||0).toFixed(2)}€</td><td>${(p.ttc||0).toFixed(2)}€</td><td>${evol}</td></tr>`;
            });
        });
        h += '</tbody></table></div>';
    }

    // Factures du fournisseur
    if (fFactures.length) {
        h += `<h3 style="margin:25px 0 10px;">🧾 Factures</h3>
        <div class="products-table"><table><thead><tr><th>N°</th><th>Date</th><th>Échéance</th><th>Montant TTC</th><th>Statut</th></tr></thead><tbody>`;
        fFactures.forEach(fa => {
            const isRetard = !fa.payee && fa.date_echeance && new Date(fa.date_echeance) < new Date();
            const badge = fa.payee ? '<span class="badge-payee">✅ Payée</span>' : isRetard ? '<span class="badge-retard">⚠️ En retard</span>' : '<span class="badge-impayee">🔴 Impayée</span>';
            h += `<tr><td>${escapeHtml(fa.numero)}</td><td>${fa.date_facture ? new Date(fa.date_facture).toLocaleDateString('fr-FR') : '-'}</td><td>${fa.date_echeance ? new Date(fa.date_echeance).toLocaleDateString('fr-FR') : '-'}</td><td>${(fa.montant_ttc||0).toFixed(2)}€</td><td>${badge}</td></tr>`;
        });
        h += '</tbody></table></div>';
    }

    // Derniers achats
    if (fAchats.length) {
        h += `<h3 style="margin:25px 0 10px;">🛒 Derniers achats (${fAchats.length})</h3>
        <div class="products-table"><table><thead><tr><th>Date</th><th>EAN</th><th>Produit</th><th>Qté</th><th>Prix TTC</th><th>Reçu</th></tr></thead><tbody>`;
        fAchats.slice(0, 20).forEach(a => {
            h += `<tr><td>${a.date_achat ? new Date(a.date_achat).toLocaleDateString('fr-FR') : '-'}</td><td>${codeCopiable(a.ean, 'EAN')}</td><td>${escapeHtml(a.nom)}</td><td>${a.quantite||1}</td><td>${(a.prix_ttc||0).toFixed(2)}€</td><td>${a.recu ? '✅' : '⏳'}</td></tr>`;
        });
        h += '</tbody></table></div>';
    }

    body.innerHTML = h;
    document.getElementById('fournisseur-modal').style.display = 'flex';
}

function closeFournisseurModal() {
    document.getElementById('fournisseur-modal').style.display = 'none';
}

// ═══════ FACTURES ═══════
async function loadFactures() {
    const data = await chargerTable('factures', 'date_facture', false, 'factures');
    factures = data || [];
    displayFactures();
    updateFacturesSelect();
}

function updateFacturesSelect() {
    const sel = document.getElementById('fac-fournisseur');
    if (!sel) return;
    const cur = sel.value;
    sel.innerHTML = '<option value="">--</option>';
    fournisseurs.forEach(f => sel.innerHTML += `<option value="${f.id}">${escapeHtml(f.nom)}</option>`);
    sel.value = cur;
}

function displayFactures() {
    const c = document.getElementById('factures-container');
    if (!c) return;
    
    const el = (id, v) => { const e = document.getElementById(id); if (e) e.textContent = v; };
    el('fac-total', factures.length);
    el('fac-montant', factures.reduce((s, f) => s + (f.montant_ttc || 0), 0).toFixed(2) + '€');
    const impayees = factures.filter(f => !f.payee);
    el('fac-impayees', impayees.length);
    el('fac-montant-du', impayees.reduce((s, f) => s + (f.montant_ttc || 0), 0).toFixed(2) + '€');
    
    if (!factures.length) { c.innerHTML = '<div class="empty-state"><h3>Aucune facture</h3></div>'; return; }
    
    let h = '<div class="products-table"><table><thead><tr><th>N°</th><th>Fournisseur</th><th>Date</th><th>Échéance</th><th>HT</th><th>TTC</th><th>Statut</th><th>Actions</th></tr></thead><tbody>';
    
    factures.forEach(fa => {
        const isRetard = !fa.payee && fa.date_echeance && new Date(fa.date_echeance) < new Date();
        const badge = fa.payee ? '<span class="badge-payee">✅ Payée</span>' : isRetard ? '<span class="badge-retard">⚠️ Retard</span>' : '<span class="badge-impayee">🔴 Impayée</span>';
        
        h += `<tr>
            <td><strong>${escapeHtml(fa.numero)}</strong></td>
            <td>${escapeHtml(fa.fournisseur_nom||'-')}</td>
            <td>${fa.date_facture ? new Date(fa.date_facture).toLocaleDateString('fr-FR') : '-'}</td>
            <td>${fa.date_echeance ? new Date(fa.date_echeance).toLocaleDateString('fr-FR') : '-'}</td>
            <td>${(fa.montant_ht||0).toFixed(2)}€</td>
            <td><strong>${(fa.montant_ttc||0).toFixed(2)}€</strong></td>
            <td>${badge}</td>
            <td><div class="action-buttons">
                ${!fa.payee ? `<button class="btn-small" style="background:#27ae60;color:white;padding:4px 8px;border-radius:6px;" onclick="marquerPayee(${fa.id})">💰</button>` : ''}
                <button class="btn-small btn-delete" onclick="deleteFacture(${fa.id})">🗑️</button>
            </div></td>
        </tr>`;
    });
    c.innerHTML = h + '</tbody></table></div>';
}

function toggleFactureForm() {
    const section = document.getElementById('facture-form-section');
    if (section.style.display === 'none' || !section.style.display) {
        document.getElementById('facture-form').reset();
        document.getElementById('fac-date').value = dateLocaleISO(new Date());
        section.style.display = 'block';
    } else {
        section.style.display = 'none';
    }
}

document.getElementById('facture-form')?.addEventListener('submit', async function(e) {
    e.preventDefault();
    const fId = parseInt(document.getElementById('fac-fournisseur').value);
    const fObj = fournisseurs.find(f => f.id === fId);
    
    const fa = {
        numero: document.getElementById('fac-numero').value.trim(),
        fournisseur_id: fId || null,
        fournisseur_nom: fObj ? fObj.nom : '',
        date_facture: document.getElementById('fac-date').value || null,
        date_echeance: document.getElementById('fac-echeance').value || null,
        montant_ht: parseFloat(document.getElementById('fac-montant-ht').value) || 0,
        montant_ttc: parseFloat(document.getElementById('fac-montant-ttc').value) || 0,
        notes: document.getElementById('fac-notes').value.trim(),
        payee: false
    };
    if (!fa.numero) return toastError('Champ requis', 'Le numéro de facture est obligatoire.');
    fa.user_id = getEffectiveUserId();
    const { error } = await sb.from('factures').insert([fa]);
    if (error) return toastError('Erreur', error.message);
    this.reset();
    document.getElementById('facture-form-section').style.display = 'none';
    await loadFactures();
});

async function marquerPayee(id) {
    if (!await srConfirm('Marquer cette facture comme payée ?', 'Confirmer le paiement')) return;
    await sb.from('factures').update({ payee: true, date_paiement: dateLocaleISO(new Date()) }).eq('id', id);
    await loadFactures();
    toastSuccess('Facture marquée comme payée');
}

async function deleteFacture(id) {
    if (!await srConfirm('Supprimer cette facture définitivement ?', 'Supprimer', true)) return;
    await sb.from('factures').delete().eq('id', id);
    await loadFactures();
}

function updateFournisseursSelect() {
    ['a-fournisseur', 'filter-achat-fournisseur', 'four-fournisseur', 'grossiste-fournisseur'].forEach(sid => {
        const sel = document.getElementById(sid);
        if (!sel) return;
        const val = sel.value;
        const first = sel.options[0].outerHTML;
        sel.innerHTML = first;
        fournisseurs.forEach(f => sel.innerHTML += `<option value="${f.id}">${escapeHtml(f.nom)}</option>`);
        sel.value = val;
    });
}

async function quickAddFournisseur() {
    const nom = prompt('Nom du nouveau fournisseur :');
    if (!nom || !nom.trim()) return;
    const { data, error } = await sb.from('fournisseurs').insert([{ nom: nom.trim(), user_id: getEffectiveUserId() }]).select();
    if (error) return toastError('Erreur', error.message);
    toastSuccess('Fournisseur créé', nom.trim());
    await loadFournisseurs();
    // Sélectionner automatiquement le nouveau fournisseur
    if (data && data[0]) {
        document.getElementById('a-fournisseur').value = data[0].id;
    }
}

// ═══════ ACHATS ═══════
function calculateTTC() {
    const ht = parseFloat(document.getElementById('a-prix-ht')?.value) || 0;
    const ttcEl = document.getElementById('a-prix-ttc');
    if (ttcEl && ht > 0) ttcEl.value = (ht * 1.20).toFixed(2);
}

function calculateHT() {
    const ttc = parseFloat(document.getElementById('a-prix-ttc')?.value) || 0;
    const htEl = document.getElementById('a-prix-ht');
    if (htEl && ttc > 0) htEl.value = (ttc / 1.20).toFixed(2);
}

document.getElementById('achat-form')?.addEventListener('submit', async function(e) {
    e.preventDefault();
    const fId = document.getElementById('a-fournisseur').value;
    const fObj = fournisseurs.find(f => f.id == fId);
    const a = {
        ean: document.getElementById('a-ean').value.trim(),
        asin: (document.getElementById('a-asin')?.value || '').trim().toUpperCase(),
        nom: document.getElementById('a-nom').value.trim(),
        categorie: document.getElementById('a-categorie').value,
        fournisseur_id: fId ? parseInt(fId) : null,
        fournisseur_nom: fObj ? fObj.nom : '',
        prix_ht: parseFloat(document.getElementById('a-prix-ht').value) || 0,
        prix_ttc: parseFloat(document.getElementById('a-prix-ttc').value) || 0,
        quantite: parseInt(document.getElementById('a-quantite').value) || 1,
        notes: document.getElementById('a-notes').value.trim(),
        date_achat: document.getElementById('a-date').value || dateLocaleISO(new Date()),
    };
    if (!a.ean || !a.nom) return toastError('Champs requis', `L'EAN et le nom du produit sont obligatoires.`);
    { const c = codesProduit(a.ean, a.asin); if (c.inverses) toastInfo('EAN et ASIN remis à leur place', `EAN ${c.ean} · ASIN ${c.asin}`); a.ean = c.ean; a.asin = c.asin; }
    a.user_id = getEffectiveUserId();

    if (editingAchatId) {
        // Mode modification
        const { error } = await sb.from('achats').update(a).eq('id', editingAchatId);
        if (error) return toastError('Erreur', error.message);
    } else {
        // Mode création
        const { error } = await sb.from('achats').insert([a]);
        if (error) return toastError('Erreur', error.message);
    }
    
    resetAchatForm();
    document.getElementById('achat-form-section').style.display = 'none';
    await loadAchats();
});

// EAN et ASIN inversés (colonnes d'un fichier fournisseur, saisie dans le mauvais champ) :
// un ASIN commence par B0 et fait 10 caractères, un EAN n'a que des chiffres. On remet chacun à sa place.
const RE_ASIN = /^B0[A-Z0-9]{8}$/i, RE_EAN = /^\d{8,14}$/;
function codesProduit(ean, asin) {
    ean = String(ean || '').trim(); asin = String(asin || '').trim().toUpperCase();
    if (RE_ASIN.test(ean) && (RE_EAN.test(asin) || !asin)) return { ean: asin || ean, asin: ean.toUpperCase(), inverses: !!asin };
    return { ean, asin, inverses: false };
}

// Petit bouton « deux carrés » qui copie un code (EAN, ASIN) en un clic.
// Le code voyage dans data-code (échappé), jamais dans le onclick : pas de souci d'apostrophe.
function boutonCopier(code, libelle) {
    const v = String(code ?? '').trim();
    if (!v || v === '-') return '';
    return `<button type="button" class="copy-code-btn" data-code="${escapeHtml(v)}" data-libelle="${escapeHtml(libelle)}" title="Copier l'${escapeHtml(libelle)}" aria-label="Copier l'${escapeHtml(libelle)}" onclick="event.stopPropagation();copierCode(this)"><svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5V4A1.5 1.5 0 0 0 9 2.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5"/></svg></button>`;
}
// Un code (EAN, ASIN, SKU, n° de commande) précédé de son bouton copier
function codeCopiable(code, libelle) {
    const v = String(code ?? '').trim();
    return `<span class="code-copiable">${boutonCopier(v, libelle)}<span>${escapeHtml(v || '-')}</span></span>`;
}
async function copierCode(btn) {
    const code = btn.dataset.code || '';
    if (!code) return;
    try {
        if (navigator.clipboard && window.isSecureContext) {
            await navigator.clipboard.writeText(code);
        } else {
            const ta = document.createElement('textarea');
            ta.value = code; ta.style.position = 'fixed'; ta.style.opacity = '0';
            document.body.appendChild(ta); ta.select();
            const ok = document.execCommand('copy');
            document.body.removeChild(ta);
            if (!ok) throw new Error('copie refusée');
        }
        btn.classList.add('copied');
        clearTimeout(btn._copieTimer);
        btn._copieTimer = setTimeout(() => btn.classList.remove('copied'), 1200);
        toastSuccess(btn.dataset.libelle + ' copié', code);
    } catch (e) {
        toastError('Copie impossible', 'Le navigateur a refusé l\'accès au presse-papiers.');
    }
}

// Pastilles de statut : elles pilotent le <select id="filter-achat-recu"> (masqué),
// que filterAchats() continue de lire tel quel.
function renderAchatsPastilles() {
    const c = document.getElementById('achats-pastilles');
    if (!c) return;
    const actif = document.getElementById('filter-achat-recu')?.value || '';
    const defs = [
        ['', 'Tous', achats.length],
        ['non', 'En attente', achats.filter(a => !a.recu).length],
        ['partiel', 'Reçu partiellement', achats.filter(a => achatEstPartiel(a)).length],
        ['oui', 'Reçus', achats.filter(a => a.recu).length],
    ];
    c.innerHTML = defs.map(([v, lib, n]) => `<button type="button" class="pastille" aria-pressed="${v === actif}" onclick="setAchatsStatut('${v}')">${lib} · ${n}</button>`).join('');
}
function setAchatsStatut(v) {
    const sel = document.getElementById('filter-achat-recu');
    if (sel) sel.value = v;
    displayAchats();
}

function displayAchats() {
    const c = document.getElementById('achats-container');
    if (!c) return;
    renderAchatsPastilles();
    const filtered = filterAchats();
    if (!filtered.length) { c.innerHTML = '<div class="empty-state"><h3>Aucun achat</h3></div>'; updateAchatsStats(); return; }

    // — Pagination — retour en page 1 dès que la recherche, un filtre ou le tri change
    const cleFiltres = ['search-achats', 'filter-achat-fournisseur', 'filter-achat-recu', 'filter-achat-date-debut', 'filter-achat-date-fin', 'filter-achat-tri']
        .map(id => document.getElementById(id)?.value || '').join('|');
    if (cleFiltres !== achatsCleFiltres) { achatsCleFiltres = cleFiltres; achatsCurrentPage = 1; }
    const totalItems = filtered.length;
    const totalPages = Math.max(1, Math.ceil(totalItems / achatsPerPage));
    if (achatsCurrentPage > totalPages) achatsCurrentPage = totalPages;
    const startIdx = (achatsCurrentPage - 1) * achatsPerPage;
    const pageList = filtered.slice(startIdx, startIdx + achatsPerPage);
    let h = '<div class="products-table"><table class="achats-table"><thead><tr><th>Date</th><th>Produit</th><th>Fournisseur</th><th class="num">Qté</th><th class="num">Prix TTC</th><th>Statut</th><th>Actions</th></tr></thead><tbody>';
    pageList.forEach(a => {
        const d = a.date_achat ? new Date(a.date_achat).toLocaleDateString('fr-FR') : '-';
        const statut = a.recu
            ? `<button type="button" class="pill pill-ok pill-btn" onclick="toggleRecu(${a.id},false)" title="Cliquer pour repasser en attente">Reçu</button>`
            : achatEstPartiel(a)
                ? `<span class="pill pill-warn" title="Reçu partiellement">Partiel ${achatQteRecue(a)}/${a.quantite || 1}</span><button type="button" class="btn-recep" onclick="toggleRecu(${a.id},true)">Recevoir la suite</button>`
                : `<span class="pill pill-warn">En attente</span><button type="button" class="btn-recep" onclick="toggleRecu(${a.id},true)">Réceptionner</button>`;
        const actions = `<button type="button" class="ico-btn ico-sas" style="background:#555;" onclick="etiquettesAchat(${a.id})" title="Imprimer les étiquettes FBA" aria-label="Imprimer les étiquettes FBA"><svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2 8.5V3a1 1 0 0 1 1-1h5.5L14 7.5 8.5 13 3 8.5z" transform="translate(0 .5)"/><circle cx="5.2" cy="5.2" r="1"/></svg></button>`
            + `<button type="button" class="ico-btn ico-dup" onclick="duplicateAchat(${a.id})" title="Dupliquer" aria-label="Dupliquer l'achat"><svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5V4A1.5 1.5 0 0 0 9 2.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5"/></svg></button>`
            + ((a.asin || a.ean) ? `<button type="button" class="ico-btn ico-sas" onclick="openSellerAmp('${escapeHtml(a.asin || a.ean)}')" title="Analyser sur SellerAmp" aria-label="Analyser sur SellerAmp"><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2L5 14h6l-1 8 8-12h-6z"/></svg></button>` : '')
            + ((a.asin || a.ean) ? `<button type="button" class="ico-btn ico-sc" onclick="openSellerCentral('${escapeHtml(a.asin || '')}','${escapeHtml(a.ean || '')}')" title="${a.asin ? "Créer l'offre sur Amazon (Seller Central)" : "Chercher ou créer la fiche sur Amazon (Seller Central, par EAN)"}" aria-label="Créer l'offre sur Amazon Seller Central"><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg></button>` : '')
            + `<button type="button" class="ico-btn ico-del" onclick="deleteAchat(${a.id})" title="Supprimer" aria-label="Supprimer l'achat"><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/></svg></button>`;
        h += `<tr onclick="editAchat(${a.id})">
            <td style="white-space:nowrap;" data-l="Acheté le">${d}</td>
            <td class="c-prod"><div class="achat-nom">${escapeHtml(a.nom)}</div><div class="achat-codes"><span class="code-copiable">${boutonCopier(a.ean, 'EAN')}<span class="code-lib">EAN</span><span>${escapeHtml(a.ean || '-')}</span></span><span class="code-copiable">${boutonCopier(a.asin, 'ASIN')}<span class="code-lib">ASIN</span><span>${escapeHtml(a.asin || '-')}</span></span></div></td>
            <td>${escapeHtml(a.fournisseur_nom || '-')}</td>
            <td class="num" data-l="Qté"><strong>${a.quantite || 1}</strong></td>
            <td class="num" data-l="Prix TTC">${(a.prix_ttc || 0).toFixed(2)}€<div class="sous-prix">${(a.prix_ht || 0).toFixed(2)}€ HT</div></td>
            <td class="c-statut" onclick="event.stopPropagation()">${statut}</td>
            <td class="c-actions" onclick="event.stopPropagation()"><div class="achat-actions">${actions}</div></td>
        </tr>`;
    });
    h += '</tbody></table></div>';

    const from = startIdx + 1, to = Math.min(startIdx + achatsPerPage, totalItems);
    let pageButtons = `<button class="page-btn" onclick="achatsGoPage(${achatsCurrentPage - 1})" ${achatsCurrentPage === 1 ? 'disabled' : ''} aria-label="Page précédente">‹</button>`;
    const pages = [];
    for (let i = 1; i <= totalPages; i++) {
        if (i === 1 || i === totalPages || (i >= achatsCurrentPage - 1 && i <= achatsCurrentPage + 1)) pages.push(i);
        else if (pages[pages.length - 1] !== '…') pages.push('…');
    }
    pages.forEach(pg => {
        if (pg === '…') pageButtons += `<span class="page-btn" style="cursor:default;border:none">…</span>`;
        else pageButtons += `<button class="page-btn ${pg === achatsCurrentPage ? 'active' : ''}" onclick="achatsGoPage(${pg})">${pg}</button>`;
    });
    pageButtons += `<button class="page-btn" onclick="achatsGoPage(${achatsCurrentPage + 1})" ${achatsCurrentPage === totalPages ? 'disabled' : ''} aria-label="Page suivante">›</button>`;
    h += `<div class="pagination-bar">
        <div class="pagination-info">${from}–${to} sur ${totalItems} achats</div>
        <div class="pagination-controls">${pageButtons}</div>
        <div class="per-page-wrap">
            <span class="per-page-label">Lignes par page :</span>
            <select class="per-page-select" id="achats-per-page" onchange="achatsChangePerPage()">
                ${[10, 25, 50, 100].map(n => `<option value="${n}" ${achatsPerPage === n ? 'selected' : ''}>${n}</option>`).join('')}
            </select>
        </div>
    </div>`;
    c.innerHTML = h;
    updateAchatsStats();
}

function achatsGoPage(p) {
    const total = Math.max(1, Math.ceil(filterAchats().length / achatsPerPage));
    if (p < 1 || p > total) return;
    achatsCurrentPage = p;
    displayAchats();
    document.getElementById('achats-container')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function achatsChangePerPage() {
    const n = parseInt(document.getElementById('achats-per-page')?.value);
    if ([10, 25, 50, 100].includes(n)) achatsPerPage = n;
    try { localStorage.setItem('achatsPerPage', achatsPerPage); } catch (e) {}
    achatsCurrentPage = 1;
    displayAchats();
}

function filterAchats() {
    const s = (document.getElementById('search-achats')?.value || '').trim().toLowerCase();
    const f = document.getElementById('filter-achat-fournisseur')?.value || '';
    const r = document.getElementById('filter-achat-recu')?.value || '';
    const dateDebut = document.getElementById('filter-achat-date-debut')?.value || '';
    const dateFin = document.getElementById('filter-achat-date-fin')?.value || '';
    const tri = document.getElementById('filter-achat-tri')?.value || 'recent';

    let result = achats.filter(a => {
        if (s && !(a.nom||'').toLowerCase().includes(s) && !(a.ean||'').toLowerCase().includes(s) && !(a.asin||'').toLowerCase().includes(s) && !(a.fournisseur_nom||'').toLowerCase().includes(s)) return false;
        if (f && String(a.fournisseur_id) !== String(f)) return false;
        if (r === 'oui' && !a.recu) return false;
        if (r === 'non' && a.recu) return false;
        if (r === 'partiel' && !achatEstPartiel(a)) return false;
        if (dateDebut && a.date_achat && a.date_achat.split('T')[0] < dateDebut) return false;
        if (dateFin && a.date_achat && a.date_achat.split('T')[0] > dateFin) return false;
        return true;
    });

    // Tri
    if (tri === 'recent') result.sort((a, b) => (b.date_achat || '').localeCompare(a.date_achat || ''));
    else if (tri === 'ancien') result.sort((a, b) => (a.date_achat || '').localeCompare(b.date_achat || ''));
    else if (tri === 'nom') result.sort((a, b) => (a.nom || '').localeCompare(b.nom || ''));
    else if (tri === 'prix-desc') result.sort((a, b) => ((b.prix_ttc || 0) * (b.quantite || 1)) - ((a.prix_ttc || 0) * (a.quantite || 1)));
    else if (tri === 'prix-asc') result.sort((a, b) => ((a.prix_ttc || 0) * (a.quantite || 1)) - ((b.prix_ttc || 0) * (b.quantite || 1)));
    else if (tri === 'qte-desc') result.sort((a, b) => (b.quantite || 1) - (a.quantite || 1));

    return result;
}

function populateAchatsFilters() {
    if (!achatsFiltersInit) {
        document.getElementById('search-achats')?.addEventListener('input', displayAchats);
        document.getElementById('filter-achat-fournisseur')?.addEventListener('change', displayAchats);
        document.getElementById('filter-achat-recu')?.addEventListener('change', displayAchats);
        document.getElementById('filter-achat-date-debut')?.addEventListener('change', displayAchats);
        document.getElementById('filter-achat-date-fin')?.addEventListener('change', displayAchats);
        document.getElementById('filter-achat-tri')?.addEventListener('change', displayAchats);
        achatsFiltersInit = true;
    }
}

function resetAchatsFilters() {
    const ids = ['search-achats', 'filter-achat-fournisseur', 'filter-achat-recu', 'filter-achat-date-debut', 'filter-achat-date-fin'];
    ids.forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
    document.getElementById('filter-achat-tri').value = 'recent';
    displayAchats();
}

function updateAchatsStats() {
    const filtered = filterAchats();
    const isFiltered = (document.getElementById('search-achats')?.value || '') !== '' ||
                       (document.getElementById('filter-achat-fournisseur')?.value || '') !== '' ||
                       (document.getElementById('filter-achat-recu')?.value || '') !== '' ||
                       (document.getElementById('filter-achat-date-debut')?.value || '') !== '' ||
                       (document.getElementById('filter-achat-date-fin')?.value || '') !== '';
    const el = (id, val) => { const e = document.getElementById(id); if (e) e.textContent = val; };
    el('achats-total', filtered.length + (isFiltered ? ' / ' + achats.length : ''));
    el('achats-total-label', isFiltered ? 'achats filtrés' : 'achats');
    el('achats-qte', filtered.reduce((s, a) => s + (a.quantite || 1), 0));
    el('achats-montant-ht', filtered.reduce((s, a) => s + ((a.prix_ht || 0) * (a.quantite || 1)), 0).toFixed(2) + '€');
    el('achats-montant', filtered.reduce((s, a) => s + ((a.prix_ttc || 0) * (a.quantite || 1)), 0).toFixed(2) + '€');
    el('achats-en-attente', filtered.filter(a => !a.recu).length);
}

// ═══════ RÉCEPTION DES ACHATS (totale ou partielle) ═══════
// achats.quantite_recue = unités déjà entrées en stock. NULL sur les achats antérieurs
// à cette fonction : on s'en remet alors au drapeau `recu` (tout ou rien).
function achatQteRecue(a) {
    const q = a.quantite || 1;
    if (a.recu) return q;
    return Math.max(0, Math.min(a.quantite_recue || 0, q));
}
function achatReste(a) { return (a.quantite || 1) - achatQteRecue(a); }
function achatEstPartiel(a) { return !a.recu && achatQteRecue(a) > 0; }

// Fenêtre « combien d'unités sont arrivées ? » — renvoie un entier, ou null si annulé
function srReception(achat) {
    return new Promise(resolve => {
        const q = achat.quantite || 1, deja = achatQteRecue(achat), reste = q - deja;
        document.getElementById('sr-reception-modal')?.remove();
        const modal = document.createElement('div');
        modal.id = 'sr-reception-modal';
        modal.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.35);z-index:9998;display:flex;align-items:stretch;justify-content:flex-end;';
        modal.innerHTML = `
            <div role="dialog" aria-modal="true" aria-label="Réception de l'achat" style="background:var(--bg-elevated);padding:26px 24px;max-width:420px;width:100%;height:100%;box-sizing:border-box;overflow-y:auto;border-left:1px solid var(--border);box-shadow:var(--shadow-lg);display:flex;flex-direction:column;">
                <div style="font-size:15px;font-weight:700;color:var(--text-1);margin-bottom:6px;">Réception de l'achat</div>
                <div style="font-size:15px;font-weight:600;color:var(--text-1);line-height:1.4;">${escapeHtml(achat.nom || '')}</div>
                <div style="font-size:13px;color:var(--text-2);margin:4px 0 16px;">${escapeHtml(achat.fournisseur_nom || 'Fournisseur non renseigné')}${achat.date_achat ? ' · acheté le ' + new Date(achat.date_achat).toLocaleDateString('fr-FR') : ''} · ${(achat.prix_ttc || 0).toFixed(2)}€ TTC l'unité · entre en stock à l'entrepôt</div>
                <div style="display:flex;gap:8px;margin-bottom:16px;font-size:13px;">
                    <div style="flex:1;padding:8px 10px;border:1px solid var(--border);border-radius:var(--radius);"><div style="color:var(--text-2);">Commandé</div><strong style="color:var(--text-1);font-size:16px;">${q}</strong></div>
                    <div style="flex:1;padding:8px 10px;border:1px solid var(--border);border-radius:var(--radius);"><div style="color:var(--text-2);">Déjà reçu</div><strong style="color:var(--text-1);font-size:16px;">${deja}</strong></div>
                    <div style="flex:1;padding:8px 10px;border:1px solid var(--border);border-radius:var(--radius);"><div style="color:var(--text-2);">Reste</div><strong style="color:var(--text-1);font-size:16px;">${reste}</strong></div>
                </div>
                <label for="sr-reception-qte" style="display:block;font-size:13px;font-weight:600;color:var(--text-1);margin-bottom:6px;">Quantité arrivée aujourd'hui</label>
                <div style="display:flex;gap:8px;align-items:center;">
                    <input id="sr-reception-qte" type="number" inputmode="numeric" min="1" max="${reste}" step="1" value="${reste}" style="flex:1;padding:10px 12px;border-radius:var(--radius);border:1.5px solid var(--border);background:var(--bg-elevated);color:var(--text-1);font-size:16px;font-family:inherit;">
                    <button id="sr-reception-tout" type="button" style="padding:10px 14px;border-radius:var(--radius);border:1.5px solid var(--border);background:var(--bg-elevated);color:var(--text-1);font-size:13px;font-weight:500;cursor:pointer;font-family:inherit;white-space:nowrap;">Tout le reste (${reste})</button>
                </div>
                <div id="sr-reception-info" style="font-size:12.5px;min-height:18px;margin:8px 0 18px;color:var(--text-2);"></div>
                ${typeof emplacements !== 'undefined' && !entrepotTableAbsente ? `<label for="sr-reception-emp" style="display:block;font-size:13px;font-weight:600;color:var(--text-1);margin-bottom:6px;">Ranger sur l'étagère <span style="font-weight:400;color:var(--text-2);">(facultatif)</span></label>
                <input id="sr-reception-emp" list="${datalistCodes()}" placeholder="ex. A1" autocomplete="off" value="${escapeHtml((rangementsProduit((products.find(p => p.ean === achat.ean && !p.vendu) || {}).id)[0] || {}).code || '')}" style="width:100%;box-sizing:border-box;padding:10px 12px;border-radius:var(--radius);border:1.5px solid var(--border);background:var(--bg-elevated);color:var(--text-1);font-size:15px;text-transform:uppercase;margin-bottom:18px;">` : ''}
                <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:auto;">
                    <button id="sr-reception-cancel" type="button" style="padding:9px 18px;border-radius:var(--radius);border:1.5px solid var(--border);background:var(--bg-elevated);color:var(--text-1);font-size:13.5px;font-weight:500;cursor:pointer;font-family:inherit;">Annuler</button>
                    <button id="sr-reception-ok" type="button" style="padding:9px 18px;border-radius:var(--radius);border:none;background:var(--brand);color:white;font-size:13.5px;font-weight:600;cursor:pointer;font-family:inherit;">Valider la réception</button>
                </div>
            </div>`;
        document.body.appendChild(modal);
        const input = modal.querySelector('#sr-reception-qte'), info = modal.querySelector('#sr-reception-info');
        const lire = () => { const n = Number(input.value); return (Number.isInteger(n) && n >= 1 && n <= reste) ? n : null; };
        const maj = () => {
            const n = lire();
            if (n === null) { info.style.color = 'var(--danger)'; info.textContent = `Saisissez un nombre entier entre 1 et ${reste}.`; }
            else if (n < reste) { info.style.color = 'var(--text-2)'; info.textContent = `Réception partielle : ${deja + n} sur ${q} — il restera ${reste - n} unité(s) à recevoir.`; }
            else { info.style.color = 'var(--text-2)'; info.textContent = 'Réception complète : l\'achat passera en « Reçu ».'; }
        };
        const fermer = (val) => { modal.remove(); resolve(val); };
        const valider = () => { const n = lire(); if (n === null) { maj(); input.focus(); return; } window.receptionEmplacement = modal.querySelector('#sr-reception-emp')?.value || ''; fermer(n); };
        input.oninput = maj;
        input.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); valider(); } if (e.key === 'Escape') fermer(null); };
        modal.querySelector('#sr-reception-tout').onclick = () => { input.value = reste; maj(); input.focus(); };
        modal.querySelector('#sr-reception-ok').onclick = valider;
        modal.querySelector('#sr-reception-cancel').onclick = () => fermer(null);
        modal.onclick = (e) => { if (e.target === modal) fermer(null); };
        maj(); input.focus(); input.select();
    });
}

let receptionEnCours = false;

async function toggleRecu(id, v) {
    const achat = achats.find(a => a.id === id);
    if (!achat) return;

    // Décocher : comportement inchangé (le stock déjà créé n'est pas touché)
    if (v !== true) {
        await sb.from('achats').update({ recu: false }).eq('id', id);
        await loadAchats();
        return;
    }
    if (achat.recu === true) {
        if (achat.produit_genere_id) toastWarning('Déjà réceptionné', 'Un produit a déjà été créé pour cet achat (ID ' + achat.produit_genere_id + ').');
        return;
    }
    if (receptionEnCours) return;

    // Tout est déjà en stock mais l'achat n'est pas marqué reçu (ancien achat décoché,
    // ou réceptions partielles qui couvrent la quantité) → on confirme sans recréer de stock
    const ancienDejaCree = achat.produit_genere_id && achat.quantite_recue == null;
    if (ancienDejaCree || achatReste(achat) <= 0) {
        await sb.from('achats').update({ recu: true }).eq('id', id);
        await loadAchats();
        toastSuccess('Réception confirmée', achat.produit_genere_id ? 'Le produit (ID ' + achat.produit_genere_id + ') est déjà en stock.' : 'Toutes les unités étaient déjà en stock.');
        return;
    }

    // Une seule unité attendue : réception directe. Sinon on demande combien sont arrivées.
    const reste = achatReste(achat);
    window.receptionEmplacement = '';
    const qteArrivee = reste === 1 ? 1 : await srReception(achat);
    if (!qteArrivee) return;

    receptionEnCours = true;
    try {
        const produitId = await receptionnerAchat(achat, qteArrivee);
        const code = (window.receptionEmplacement || '').trim();
        if (produitId && code && typeof rangerProduit === 'function' && await rangerProduit(produitId, code, qteArrivee, true)) {
            toastSuccess('Rangé', `${qteArrivee} unité(s) sur l'étagère ${normCode(code)}.`);
        }
    }
    finally { receptionEnCours = false; }
}

// Fait entrer `qteArrivee` unités d'un achat en stock (entrepôt) et met l'achat à jour.
async function receptionnerAchat(achat, qteArrivee) {
    const id = achat.id;
    const q = achat.quantite || 1;
    const dejaAvant = achatQteRecue(achat);
    const dejaApres = dejaAvant + qteArrivee;
    const complet = dejaApres >= q;
    const avant = { recu: achat.recu || false, quantite_recue: achat.quantite_recue ?? null };

    // 1. L'achat d'abord : si cette écriture échoue, on n'a pas touché au stock
    let { error: errAchat } = await sb.from('achats').update({ recu: complet, quantite_recue: dejaApres }).eq('id', id);
    let colonneAbsente = false;
    if (errAchat && /quantite_recue/i.test(errAchat.message || '')) {
        // La colonne n'existe pas encore en base (migration-reception-partielle.sql non exécutée)
        colonneAbsente = true;
        if (!complet) {
            return toastError('Migration à exécuter', 'La réception partielle a besoin de la colonne « quantite_recue ». Exécutez migration-reception-partielle.sql dans Supabase (SQL Editor), puis réessayez.');
        }
        ({ error: errAchat } = await sb.from('achats').update({ recu: true }).eq('id', id));
    }
    if (errAchat) return toastError('Réception impossible', errAchat.message);
    const annulerAchat = () => sb.from('achats').update(colonneAbsente ? { recu: avant.recu } : avant).eq('id', id);

    // 2. Le stock : la fiche déjà liée à cet achat (réceptions précédentes), sinon une fiche
    //    neuve du même EAN, sinon une nouvelle fiche
    const pa = achat.prix_ttc || achat.prix_ht || 0;
    const lie = achat.produit_genere_id ? products.find(p => p.id === achat.produit_genere_id && !p.invendable) : null;
    const existant = lie || grossisteProduitExistant(achat.ean);
    let produitId = null, pmp = pa;

    if (existant) {
        const stockBase = existant.quantite || 0;
        const nouveauStock = stockBase + qteArrivee;
        pmp = nouveauStock > 0 ? +(((stockBase * (existant.prix_achat || 0)) + pa * qteArrivee) / nouveauStock).toFixed(2) : pa;
        const { error } = await sb.from('produits').update({
            prix_achat: pmp, quantite: nouveauStock, vendu: false,
            qte_entrepot: (existant.qte_entrepot || 0) + qteArrivee,
        }).eq('id', existant.id);
        if (error) { await annulerAchat(); await loadAchats(); return toastError('Réception impossible', error.message); }
        produitId = existant.id;
    } else {
        const pr = {
            user_id: getEffectiveUserId(),
            ean: achat.ean,
            asin: (achat.asin || '').toUpperCase(),
            nom: achat.nom,
            categorie: achat.categorie || '',
            etat: 'Neuf',
            etat_stock: 'neuf',
            statut: 'recu',
            emplacement: '',
            prix_achat: pa,
            prix_revente: 0,
            qte_fba: 0, qte_fbm: 0,
            qte_entrepot: qteArrivee,
            quantite: qteArrivee,
            amazon_fba: false, amazon_fbm: false,
            vinted: false, leboncoin: false,
            invendable: false, vendu: false,
            photos: [],
            notes: achat.notes || '',
            date_ajout: new Date().toISOString(),
        };
        const { data: inserted, error } = await sb.from('produits').insert([pr]).select();
        if (error || !inserted || !inserted[0]) {
            await annulerAchat(); await loadAchats();
            return toastError('Réception impossible', error ? error.message : 'Le produit n\'a pas pu être créé.');
        }
        produitId = inserted[0].id;
    }

    // 3. Lien achat → fiche, journal
    if (achat.produit_genere_id !== produitId) {
        await sb.from('achats').update({ produit_genere_id: produitId }).eq('id', id);
    }
    const detail = complet && dejaAvant === 0 ? 'Réception achat' : `Réception ${complet ? 'finale' : 'partielle'} ${dejaApres}/${q}`;
    await logMouvement(produitId, 'reception', qteArrivee, 'achat', 'entrepot', detail, achat.fournisseur_nom || '', { ean: achat.ean, nom: achat.nom });

    if (complet) {
        toastSuccess('Réception complète', `${qteArrivee} u. ajoutée(s) au stock (entrepôt)` + (dejaAvant > 0 ? ` — ${q}/${q} reçues` : '') + (existant ? ` — prix d'achat moyen : ${pmp.toFixed(2)}€` : ''));
    } else {
        toastSuccess('Réception partielle', `${qteArrivee} u. ajoutée(s) au stock — ${dejaApres} sur ${q} reçues, reste ${q - dejaApres}.`);
    }
    await loadProducts();
    updateDashboard();
    await loadAchats();
    return produitId;
}

async function deleteAchat(id) {
    const a = achats.find(x => x.id === id);
    if (!await srConfirm(`Supprimer l'achat "${a?.nom || ""}" ?`, 'Supprimer', true)) return;
    await sb.from('achats').delete().eq('id', id);
    await loadAchats();
    toastSuccess('Achat supprimé');
}

let editingAchatId = null;

function duplicateAchat(id) {
    const a = achats.find(x => x.id === id);
    if (!a) return;
    editingAchatId = null; // Mode création, pas modification
    
    document.getElementById('a-ean').value = a.ean || '';
    document.getElementById('a-asin').value = a.asin || '';
    document.getElementById('a-nom').value = a.nom || '';
    document.getElementById('a-categorie').value = a.categorie || '';
    document.getElementById('a-fournisseur').value = a.fournisseur_id || '';
    document.getElementById('a-prix-ht').value = '';
    document.getElementById('a-prix-ttc').value = '';
    document.getElementById('a-quantite').value = a.quantite || 1;
    document.getElementById('a-date').value = dateLocaleISO(new Date());
    document.getElementById('a-notes').value = a.notes || '';
    
    const btn = document.querySelector('#achat-form .submit-button');
    if (btn) btn.innerHTML = '💾 Enregistrer (copie)';
    
    document.getElementById('achat-form-section').style.display = 'block';
    document.getElementById('achat-form-section').scrollIntoView({ behavior: 'smooth' });
}

function editAchat(id) {
    const a = achats.find(x => x.id === id);
    if (!a) return;
    editingAchatId = id;
    
    // Remplir le formulaire avec les données de l'achat
    document.getElementById('a-ean').value = a.ean || '';
    document.getElementById('a-asin').value = a.asin || '';
    document.getElementById('a-nom').value = a.nom || '';
    document.getElementById('a-categorie').value = a.categorie || '';
    document.getElementById('a-fournisseur').value = a.fournisseur_id || '';
    document.getElementById('a-prix-ht').value = a.prix_ht || '';
    document.getElementById('a-prix-ttc').value = a.prix_ttc || '';
    document.getElementById('a-quantite').value = a.quantite || 1;
    document.getElementById('a-date').value = a.date_achat ? a.date_achat.split('T')[0] : '';
    document.getElementById('a-notes').value = a.notes || '';
    
    // Changer le bouton submit
    const btn = document.querySelector('#achat-form .submit-button');
    if (btn) btn.innerHTML = '💾 Modifier l\'achat';
    
    // Afficher le formulaire
    document.getElementById('achat-form-section').style.display = 'block';
    document.getElementById('achat-form-section').scrollIntoView({ behavior: 'smooth' });
}

function resetAchatForm() {
    editingAchatId = null;
    document.getElementById('achat-form').reset();
    // Remettre la date du jour
    document.getElementById('a-date').value = dateLocaleISO(new Date());
    const btn = document.querySelector('#achat-form .submit-button');
    if (btn) btn.innerHTML = '💾 Enregistrer';
}

function toggleAchatForm() {
    const section = document.getElementById('achat-form-section');
    if (section.style.display === 'none' || !section.style.display) {
        resetAchatForm();
        section.style.display = 'block';
    } else {
        section.style.display = 'none';
        resetAchatForm();
    }
}

function exportAchatsCSV() {
    if (!achats.length) return toastError('Aucune donnée', 'Aucun achat à exporter.');
    let csv = '\uFEFFDate,EAN,ASIN,Nom,Fournisseur,Qté,Prix HT,Prix TTC,Reçu,Notes\n';
    achats.forEach(a => {
        csv += `"${a.date_achat?new Date(a.date_achat).toLocaleDateString('fr-FR'):'-'}","${a.ean}","${a.asin||''}","${a.nom}","${a.fournisseur_nom||''}",${a.quantite||1},${(a.prix_ht||0).toFixed(2)},${(a.prix_ttc||0).toFixed(2)},"${a.recu?'Oui':'Non'}","${(a.notes||'').replace(/"/g,'""')}"\n`;
    });
    downloadCSV(csv, 'achats.csv');
}

// ═══════ NOUVEAU PRODUIT ═══════
function recalcPrixAchat() {
    const val = parseFloat(document.getElementById('prix-achat')?.value) || 0;
    const isHT = document.getElementById('prix-type-ht')?.checked;
    const conv = document.getElementById('prix-achat-conv');
    if (!conv) return;
    if (val > 0) {
        conv.style.display = 'block';
        conv.textContent = isHT ? `TTC: ${(val * 1.20).toFixed(2)}€` : `HT: ${(val / 1.20).toFixed(2)}€`;
    } else { conv.style.display = 'none'; }
    calculateMarge();
}

function getPrixAchatTTC() {
    const val = parseFloat(document.getElementById('prix-achat')?.value) || 0;
    return document.getElementById('prix-type-ht')?.checked ? +(val * 1.20).toFixed(2) : val;
}

function calculateMarge() {
    const achat = getPrixAchatTTC();
    const revente = parseFloat(document.getElementById('prix-revente')?.value) || 0;
    const disp = document.getElementById('marge-display');
    if (!disp) return;
    if (achat > 0 && revente > 0) {
        const marge = ((revente - achat) / achat * 100);
        disp.style.display = 'block';
        disp.innerHTML = `Marge: <strong style="color:${marge>=30?'#27ae60':marge>=10?'#f39c12':'#e74c3c'}">${marge.toFixed(1)}%</strong> (${(revente-achat).toFixed(2)}€)`;
    } else { disp.style.display = 'none'; }
}

function updateTotalQte() {
    const fba = parseInt(document.getElementById('qte-fba')?.value) || 0;
    const fbm = parseInt(document.getElementById('qte-fbm')?.value) || 0;
    const ent = parseInt(document.getElementById('qte-entrepot')?.value) || 0;
    const total = fba + fbm + ent;
    const el = document.getElementById('total-qte-display');
    if (el) el.textContent = `Total : ${total} unités`;
    // Auto-check canaux
    if (document.getElementById('amazon_fba')) document.getElementById('amazon_fba').checked = fba > 0;
    if (document.getElementById('amazon_fbm')) document.getElementById('amazon_fbm').checked = fbm > 0;
}

function checkPurchaseHistory() {
    const ean = document.getElementById('ean')?.value.trim();
    const infoEl = document.getElementById('info-achat');
    const infoText = document.getElementById('info-achat-text');
    if (!ean || !infoEl || !infoText) return;
    
    // Chercher dans le stock existant (produits neuf non vendus)
    const stockNeuf = products.filter(p => p.ean === ean && !p.vendu && p.etat_stock === 'neuf');
    
    // Chercher dans les achats
    const found = achats.filter(a => a.ean === ean);
    
    if (stockNeuf.length) {
        const s = stockNeuf[0];
        infoEl.style.display = 'block';
        infoText.textContent = `En stock neuf : ${s.nom} — ${(s.prix_achat||0).toFixed(2)}€ TTC — ${s.quantite||0} unités`;
        if (!document.getElementById('product-name').value) document.getElementById('product-name').value = s.nom;
        if (!document.getElementById('categorie').value && s.categorie) document.getElementById('categorie').value = s.categorie;
        // Pré-remplir le prix d'achat
        if (!document.getElementById('prix-achat').value || document.getElementById('prix-achat').value === '0') {
            document.getElementById('prix-achat').value = (s.prix_achat || 0).toFixed(2);
            document.getElementById('prix-type-ht').checked = false;
            document.getElementById('prix-type-ttc').checked = true;
            recalcPrixAchat();
        }
        // Pré-remplir le prix de revente si existant
        if (s.prix_revente && (!document.getElementById('prix-revente').value || document.getElementById('prix-revente').value === '0')) {
            document.getElementById('prix-revente').value = (s.prix_revente || 0).toFixed(2);
            calculateMarge();
        }
    } else if (found.length) {
        const last = found[0];
        infoEl.style.display = 'block';
        infoText.textContent = `Déjà acheté : ${last.nom} — ${(last.prix_ttc||0).toFixed(2)}€ TTC chez ${last.fournisseur_nom||'?'}`;
        if (!document.getElementById('product-name').value) document.getElementById('product-name').value = last.nom;
        if (!document.getElementById('categorie').value && last.categorie) document.getElementById('categorie').value = last.categorie;
        // Pré-remplir le prix d'achat depuis l'achat
        if (!document.getElementById('prix-achat').value || document.getElementById('prix-achat').value === '0') {
            document.getElementById('prix-achat').value = (last.prix_ttc || 0).toFixed(2);
            document.getElementById('prix-type-ht').checked = false;
            document.getElementById('prix-type-ttc').checked = true;
            recalcPrixAchat();
        }
    } else { infoEl.style.display = 'none'; }
}

let codeReader = null;
let lastScannedEAN = '';
let scanCooldown = false;

// Sons de scan — un seul AudioContext pour toute la session.
// Avant : un contexte par bip, jamais fermé → au bout de quelques dizaines de scans
// le navigateur refusait d'en créer un de plus et les bips s'arrêtaient en silence.
let audioCtx = null;
function playSound(type) {
    try {
        if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        if (audioCtx.state === 'suspended') audioCtx.resume();
        const ctx = audioCtx;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.connect(gain);
        gain.connect(ctx.destination);
        gain.gain.value = 0.3;
        if (type === 'ok') {
            osc.frequency.value = 880;
            osc.type = 'sine';
        } else if (type === 'doublon') {
            osc.frequency.value = 440;
            osc.type = 'triangle';
        } else {
            osc.frequency.value = 220;
            osc.type = 'square';
        }
        osc.start();
        osc.stop(ctx.currentTime + 0.15);
        osc.onended = () => { try { osc.disconnect(); gain.disconnect(); } catch(e) {} };
    } catch(e) { console.warn('Son de scan indisponible :', e.message); }
}

let scanFeedbackTimer = null;
function showScanFeedback(text, type) {
    const el = document.getElementById('scan-feedback');
    if (!el) return;
    // Annuler le masquage programmé par le scan précédent, sinon il efface ce message-ci
    if (scanFeedbackTimer) clearTimeout(scanFeedbackTimer);
    el.textContent = text;
    el.className = 'scan-feedback ' + type;
    el.style.display = 'block';
    scanFeedbackTimer = setTimeout(() => { el.style.display = 'none'; }, 2000);
}

// Coupe les trois scanners. Deux lecteurs ZXing actifs en même temps décodent
// le même flux et comptent chaque code deux fois.
function stopAllScanners(sauf) {
    if (sauf !== 'produit') stopScanner();
    if (sauf !== 'inventaire') stopInventaireScanner();
    if (sauf !== 'quick') stopQuickScanner();
    if (sauf !== 'rangement' && typeof arreterCameraRangement === 'function') arreterCameraRangement();
    if (sauf !== 'scan-achat' && typeof arreterCameraScanAchat === 'function') arreterCameraScanAchat();
    if (sauf !== 'reception' && typeof fermerReceptionScan === 'function') fermerReceptionScan();
}

async function startScanner() {
    if (typeof ZXing === 'undefined') {
        toastError('Scanner non disponible', 'Vérifiez votre connexion internet.');
        return;
    }
    if (codeReader) return;              // déjà en route : un 2e clic ne doit rien faire
    stopAllScanners('produit');
    try {
        codeReader = new ZXing.BrowserMultiFormatReader();
        const video = document.getElementById('video');
        video.style.display = 'block';
        document.getElementById('stop-scanner').style.display = 'inline-flex';
        const devices = await codeReader.listVideoInputDevices();
        const back = devices.find(d => d.label.toLowerCase().includes('back')) || devices[0];
        
        codeReader.decodeFromVideoDevice(back?.deviceId, 'video', (result) => {
            if (result && !scanCooldown) {
                const ean = result.getText();
                scanCooldown = true;
                setTimeout(() => { scanCooldown = false; }, 1500);
                
                // Détection doublon
                const existant = products.find(p => p.ean === ean && !p.vendu);
                
                if (ean === lastScannedEAN) {
                    playSound('doublon');
                    showScanFeedback('⚠️ Déjà scanné : ' + ean, 'doublon');
                    // Remplir quand même le champ s'il est vide (ex: 2e produit identique après enregistrement)
                    if (!document.getElementById('ean').value) {
                        document.getElementById('ean').value = ean;
                        checkPurchaseHistory();
                    }
                    return;
                }
                
                lastScannedEAN = ean;
                document.getElementById('ean').value = ean;
                checkPurchaseHistory();
                
                if (existant) {
                    playSound('doublon');
                    showScanFeedback('⚠️ Doublon en stock : ' + existant.nom, 'doublon');
                } else {
                    playSound('ok');
                    showScanFeedback('✅ ' + ean, 'ok');
                }
                
                // Ne pas arrêter le scanner en mode continu
                // L'utilisateur arrête manuellement
            }
        });
    } catch (e) { 
        playSound('ko');
        stopScanner();                   // sinon l'écran reste bloqué en mode "scan en cours"
        toastError('Erreur caméra', e.message); 
    }
}

function stopScanner() {
    if (codeReader) { try { codeReader.reset(); } catch(e) {} codeReader = null; }
    const v = document.getElementById('video'); if (v) v.style.display = 'none';
    const b = document.getElementById('stop-scanner'); if (b) b.style.display = 'none';
    // Sans ça, rescanner un code déjà lu est rejeté comme doublon et le champ garde
    // la valeur saisie entre-temps.
    lastScannedEAN = '';
    scanCooldown = false;
}

// Signale un champ manquant : toast + scroll + focus + bordure rouge temporaire
function champManquant(id, titre, msg) {
    const el = document.getElementById(id);
    if (el) {
        el.style.outline = '2px solid #e74c3c';
        el.style.outlineOffset = '1px';
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        setTimeout(() => el.focus({ preventScroll: true }), 300);
        setTimeout(() => { el.style.outline = ''; el.style.outlineOffset = ''; }, 4000);
    }
    toastError(titre, msg);
}

// Douchette USB : la touche Entrée envoyée après le code ne doit pas soumettre
// un formulaire incomplet — on passe au champ suivant à la place
document.getElementById('ean')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
        e.preventDefault();
        document.getElementById('product-name')?.focus();
    }
});

function handlePhotoUpload(e) {
    const files = e.target.files;
    [...files].forEach(file => {
        const reader = new FileReader();
        reader.onload = ev => { currentPhotos.push(ev.target.result); displayPhotos(); };
        reader.readAsDataURL(file);
    });
}

function displayPhotos() {
    const c = document.getElementById('photo-preview');
    if (!c) return;
    c.innerHTML = currentPhotos.map((p, i) => `<img src="${p}" onclick="removePhoto(${i})" title="Clic pour supprimer">`).join('');
}

function removePhoto(i) { currentPhotos.splice(i, 1); displayPhotos(); }

document.getElementById('product-form')?.addEventListener('submit', async function(e) {
    e.preventDefault();

    // Récupération des valeurs
    const ean = document.getElementById('ean').value.trim();
    const nom = document.getElementById('product-name').value.trim();
    const categorie = document.getElementById('categorie').value;
    const etat = document.getElementById('etat').value;
    const prixRevente = parseFloat(document.getElementById('prix-revente').value) || 0;
    const qFba = parseInt(document.getElementById('qte-fba')?.value) || 0;
    const qFbm = parseInt(document.getElementById('qte-fbm')?.value) || 0;
    const qEnt = parseInt(document.getElementById('qte-entrepot')?.value) || 0;
    const totalQte = qFba + qFbm + qEnt;

    // Validation : toast + focus et surbrillance du champ fautif
    if (!ean) return champManquant('ean', 'Champ requis', "L'EAN est obligatoire.");
    if (!nom) return champManquant('product-name', 'Champ requis', 'Le nom du produit est obligatoire.');
    if (!categorie) return champManquant('categorie', 'Champ requis', 'Veuillez sélectionner une catégorie.');
    if (!etat) return champManquant('etat', 'Champ requis', "Veuillez sélectionner l'état du produit.");
    if (totalQte <= 0) return champManquant('qte-entrepot', 'Quantité invalide', 'La quantité totale doit être supérieure à 0.');

    const codes = codesProduit(ean, document.getElementById('asin')?.value);
    const pr = {
        ean: codes.ean,
        asin: codes.asin,
        nom,
        categorie,
        etat,
        etat_stock: document.getElementById('etat-stock').value,
        prix_achat: getPrixAchatTTC(),
        prix_revente: prixRevente,
        qte_fba: qFba, qte_fbm: qFbm, qte_entrepot: qEnt,
        quantite: totalQte,
        amazon_fba: document.getElementById('amazon_fba')?.checked || false,
        amazon_fbm: document.getElementById('amazon_fbm')?.checked || false,
        vinted: document.getElementById('vinted')?.checked || false,
        leboncoin: document.getElementById('leboncoin')?.checked || false,
        invendable: document.getElementById('etat-stock').value === 'rebut', vendu: false,
        photos: currentPhotos,
        notes: document.getElementById('notes').value.trim(),
        date_ajout: new Date().toISOString(),
    };
    pr.user_id = getEffectiveUserId();
    
    // Si on ajoute en occasion ou rebut → déduire du stock neuf
    if (pr.etat_stock === 'occasion' || pr.etat_stock === 'rebut') {
        const stockNeuf = products.filter(p => p.ean === pr.ean && !p.vendu && p.etat_stock === 'neuf');
        const stockNeufTotal = stockNeuf.reduce((s, p) => s + (p.qte_entrepot||0) + (p.qte_fba||0) + (p.qte_fbm||0), 0);
        let qteADeduire = totalQte;

        if (qteADeduire > stockNeufTotal) {
            const manque = qteADeduire - stockNeufTotal;
            const msg = stockNeufTotal === 0
                ? `❌ Aucun stock neuf disponible pour l'EAN ${pr.ean}.\n\nImpossible de créer ${totalQte} unité(s) en ${pr.etat_stock} sans stock neuf source.`
                : `⚠️ Stock neuf insuffisant pour l'EAN ${pr.ean}.\n\nStock neuf disponible : ${stockNeufTotal} unité(s)\nQuantité demandée : ${totalQte} unité(s)\nManque : ${manque} unité(s)\n\nVoulez-vous créer quand même (hors conversion) ?`;
            if (stockNeufTotal === 0 || !await srConfirm(msg, 'Confirmer la création', false)) return;
            qteADeduire = stockNeufTotal; // ne déduire que ce qui existe
        }

        for (const sn of stockNeuf) {
            if (qteADeduire <= 0) break;
            const snTotal = (sn.qte_entrepot || 0) + (sn.qte_fba || 0) + (sn.qte_fbm || 0);

            if (snTotal <= qteADeduire) {
                await sb.from('produits').update({
                    qte_entrepot: 0, qte_fba: 0, qte_fbm: 0, quantite: 0, vendu: true,
                    notes: (sn.notes || '') + ' [Transféré en ' + pr.etat_stock + ']'
                }).eq('id', sn.id);
                qteADeduire -= snTotal;
            } else {
                let reste = qteADeduire;
                let newEnt = sn.qte_entrepot || 0;
                let newFbm = sn.qte_fbm || 0;
                let newFba = sn.qte_fba || 0;
                const deductEnt = Math.min(reste, newEnt); newEnt -= deductEnt; reste -= deductEnt;
                const deductFbm = Math.min(reste, newFbm); newFbm -= deductFbm; reste -= deductFbm;
                const deductFba = Math.min(reste, newFba); newFba -= deductFba;
                await sb.from('produits').update({
                    qte_entrepot: newEnt, qte_fbm: newFbm, qte_fba: newFba,
                    quantite: newEnt + newFbm + newFba
                }).eq('id', sn.id);
                qteADeduire = 0;
            }
        }
    }
    
    const { error } = await sb.from('produits').insert([pr]).select();
    if (error) return toastError('Erreur', error.message);
    showSuccess('success-message');
    this.reset();
    document.getElementById('info-achat').style.display = 'none';
    document.getElementById('marge-display').style.display = 'none';
    document.getElementById('prix-achat-conv').style.display = 'none';
    document.getElementById('prix-type-ht').checked = true;
    document.getElementById('total-qte-display').textContent = 'Total : 0 unités';
    currentPhotos = [];
    displayPhotos();
    // Prêt pour le produit suivant : mémoire du scanner effacée, focus sur l'EAN
    lastScannedEAN = '';
    document.getElementById('ean')?.focus();
    await loadProducts();
});

// ═══════ STOCK DISPLAY ═══════
function switchStockView(view) {
    activeStockView = view;
    stockCurrentPage = 1;
    displayStock();
}

function stockGoPage(p) {
    const list = getFilteredStock();
    const total = Math.max(1, Math.ceil(list.length / stockPerPage));
    if (p < 1 || p > total) return;
    stockCurrentPage = p;
    displayStock();
}

function stockChangePerPage() {
    const sel = document.getElementById('stock-per-page');
    if (sel) stockPerPage = parseInt(sel.value);
    stockCurrentPage = 1;
    displayStock();
}

const STOCK_VUES = [
    ['all', 'Tout'], ['neuf', 'Neuf'], ['occasion', 'Occasion'], ['rebut', 'Rebut'], null,
    ['entrepot', 'En entrepôt'], ['fba_attente', 'FBA en attente'], ['fba', 'FBA'], ['fbm', 'FBM'], ['vinted_stock', 'Vinted'],
    'À corriger :', ['rupture', 'En rupture'], ['dormant', 'Plus de 90 jours'], ['sans_cout', 'Sans coût'], ['a_perte', 'Vendus à perte'], ['bb_perdue', 'Buy Box perdue'], ['ralentit', 'Ventes qui ralentissent'],
];
function stockVueFiltre(vue) {
    const fix = typeof filtreACorriger === 'function' ? filtreACorriger(vue) : null;
    if (fix) return fix;
    switch (vue) {
        case 'neuf': return p => (p.etat_stock || 'neuf') === 'neuf' && !p.invendable;
        case 'occasion': return p => (p.etat_stock || '') === 'occasion' && !p.invendable;
        case 'entrepot': return p => (p.qte_entrepot || 0) > 0 && !p.invendable;
        case 'fba_attente': return p => p.fba_attente === true || (p.statut || '') === 'fba_attente';
        case 'fba': return p => (p.qte_fba || 0) > 0 && !p.invendable;
        case 'fbm': return p => (p.qte_fbm || 0) > 0 && !p.invendable;
        case 'vinted_stock': return p => p.vinted === true && !p.invendable;
        case 'rebut': return p => (p.etat_stock || '') === 'rebut' || p.invendable;
        default: return () => true;
    }
}
function renderStockPastilles() {
    const c = document.getElementById('stock-pastilles');
    if (!c) return;
    const enStock = products.filter(p => !p.vendu);
    let fix = false;
    c.innerHTML = STOCK_VUES.map(v => {
        if (v === null) return '<span class="pastilles-sep">Où :</span>';
        if (typeof v === 'string') { fix = true; return `<span class="pastilles-sep">${v}</span>`; }
        const n = enStock.filter(stockVueFiltre(v[0])).length;
        if (fix && !n && v[0] !== activeStockView) return '';        // rien à corriger : la pastille disparaît
        return `<button type="button" class="pastille${fix ? ' a-corriger' : ''}" aria-pressed="${v[0] === activeStockView}" onclick="switchStockView('${v[0]}')">${v[1]} · ${n}</button>`;
    }).join('');
    const vb = document.getElementById('stock-vue-btns');
    if (vb && typeof boutonsVueStock === 'function') vb.innerHTML = boutonsVueStock();
}

function getFilteredStock() {
    const search = (document.getElementById('stock-search')?.value || '').trim().toLowerCase();
    const sort = document.getElementById('stock-sort')?.value || 'date-desc';
    const canal = document.getElementById('stock-filter-canal')?.value || '';
    const cat = document.getElementById('stock-filter-cat')?.value || '';
    const emplacement = document.getElementById('stock-filter-emplacement')?.value || '';
    const dateFrom = document.getElementById('stock-filter-date-from')?.value || '';
    const dateTo = document.getElementById('stock-filter-date-to')?.value || '';
    const fournisseurFilter = document.getElementById('stock-filter-fournisseur')?.value || '';

    let list = products.filter(p => !p.vendu);

    // Filtre sous-catégorie
    list = list.filter(stockVueFiltre(activeStockView));

    // Recherche étendue (nom, EAN, catégorie, notes, fournisseur)
    if (search) {
        list = list.filter(p => 
            (p.nom||'').toLowerCase().includes(search) || 
            (p.ean||'').toLowerCase().includes(search) ||
            (p.asin||'').toLowerCase().includes(search) ||
            (p.categorie||'').toLowerCase().includes(search) ||
            (p.notes||'').toLowerCase().includes(search)
        );
    }

    // Canal / Plateforme
    if (canal === 'fba') list = list.filter(p => (p.qte_fba || 0) > 0 || p.amazon_fba);
    else if (canal === 'fbm') list = list.filter(p => (p.qte_fbm || 0) > 0 || p.amazon_fbm);
    else if (canal === 'vinted') list = list.filter(p => p.vinted);
    else if (canal === 'leboncoin') list = list.filter(p => p.leboncoin);

    // Catégorie
    if (cat) list = list.filter(p => p.categorie === cat);

    // Emplacement
    if (emplacement === 'entrepot') list = list.filter(p => (p.qte_entrepot || 0) > 0);
    else if (emplacement === 'fba_attente') list = list.filter(p => p.fba_attente === true || (p.statut || '') === 'fba_attente');
    else if (emplacement === 'fba') list = list.filter(p => (p.qte_fba || 0) > 0);
    else if (emplacement === 'fbm') list = list.filter(p => (p.qte_fbm || 0) > 0);
    else if (emplacement === 'vinted') list = list.filter(p => p.vinted === true);

    // Dates
    if (dateFrom) list = list.filter(p => p.date_ajout && new Date(p.date_ajout) >= new Date(dateFrom));
    if (dateTo) list = list.filter(p => p.date_ajout && new Date(p.date_ajout) <= new Date(dateTo + 'T23:59:59'));

    // Fournisseur (cherche dans les achats liés)
    if (fournisseurFilter) {
        const eansFournisseur = achats.filter(a => a.fournisseur_nom === fournisseurFilter).map(a => a.ean);
        list = list.filter(p => eansFournisseur.includes(p.ean));
    }

    // Statut

    // Fonction utilitaire marge
    const getMarge = (p) => (p.prix_achat > 0 && p.prix_revente > 0) ? ((p.prix_revente - p.prix_achat) / p.prix_achat * 100) : -999;
    const getAge = (p) => p.date_ajout ? Math.floor((Date.now() - new Date(p.date_ajout)) / 86400000) : 0;

    // Tri
    list.sort((a, b) => {
        switch (sort) {
            case 'date-desc': return new Date(b.date_ajout||0) - new Date(a.date_ajout||0);
            case 'date-asc': return new Date(a.date_ajout||0) - new Date(b.date_ajout||0);
            case 'qte-desc': return (b.quantite||0) - (a.quantite||0);
            case 'qte-asc': return (a.quantite||0) - (b.quantite||0);
            case 'prix-desc': return (b.prix_revente||0) - (a.prix_revente||0);
            case 'prix-asc': return (a.prix_revente||0) - (b.prix_revente||0);
            case 'nom-asc': return (a.nom||'').localeCompare(b.nom||'');
            case 'marge-desc': return getMarge(b) - getMarge(a);
            case 'marge-asc': return getMarge(a) - getMarge(b);
            case 'roi-desc': {
                const roiA = a.prix_achat > 0 ? ((a.prix_revente - a.prix_achat) / a.prix_achat) : -999;
                const roiB = b.prix_achat > 0 ? ((b.prix_revente - b.prix_achat) / b.prix_achat) : -999;
                return roiB - roiA;
            }
            case 'age-desc': return getAge(b) - getAge(a);
            case 'risk': {
                // Stock à risque = vieux (>30j) + pas de prix de revente ou marge faible
                const riskA = getAge(a) * (getMarge(a) < 10 ? 2 : 1);
                const riskB = getAge(b) * (getMarge(b) < 10 ? 2 : 1);
                return riskB - riskA;
            }
            default: return 0;
        }
    });
    return list;
}

// Toggle filtres avancés
// Tout changement de recherche / tri / filtre ramene en page 1 :
// sinon on reste au milieu des resultats d'une recherche qu'on vient de lancer.
function stockApplyFilters() {
    stockCurrentPage = 1;
    displayStock();
}

function toggleAdvancedFilters() {
    const el = document.getElementById('advanced-filters');
    const btn = document.getElementById('btn-adv-filters');
    if (el.classList.contains('show')) {
        el.classList.remove('show');
        btn.classList.remove('active');
    } else {
        el.classList.add('show');
        btn.classList.add('active');
    }
}

function resetFilters() {
    document.getElementById('stock-filter-cat').value = '';
    document.getElementById('stock-filter-canal').value = '';
    document.getElementById('stock-filter-emplacement').value = '';
    document.getElementById('stock-filter-date-from').value = '';
    document.getElementById('stock-filter-date-to').value = '';
    document.getElementById('stock-filter-fournisseur').value = '';
    document.getElementById('stock-search').value = '';
    const tri = document.getElementById('stock-sort');
    if (tri) tri.value = 'date-desc';
    stockCurrentPage = 1;
    displayStock();
}

// Colonnes de prévision du tableau de stock : prix de revente (Buy Box), bénéfice unitaire et sur tout le stock
function celluesPrevision(p) {
    const r = typeof rentaUnitaire === 'function' ? rentaUnitaire(p) : { prix: p.prix_revente || 0 };
    if (!(r.prix > 0)) return '<td class="num" data-l="Revente">–</td><td class="num" data-l="Bénéfice / u">–</td><td class="num" data-l="Bénéfice prévu">–</td>';
    const marque = { bb: 'Buy Box', moi: 'votre prix', vente: 'dern. vente', fiche: 'fiche' }[r.prixSource] || '';
    const revente = `${fmtEur(r.prix)}<div class="sous-prix" title="${escapeHtml(r.origine || '')}">${marque}</div>`;
    if (!(r.cout > 0)) return `<td class="num" data-l="Revente">${revente}</td><td class="num" data-l="Bénéfice / u">${badgeSansCout()}</td><td class="num" data-l="Bénéfice prévu">–</td>`;
    const coul = r.benef < 0 ? 'var(--danger)' : (r.roi >= 0.3 ? 'var(--success)' : 'var(--warning)');
    const pc = isFinite(r.roi) ? Math.round(r.roi * 100) + ' % ROI' : '';
    const q = p.quantite || 0;
    const detail = `Prix ${fmtEur(r.prix)} − frais Amazon ${fmtEur(r.frais)}${r.source === 'pourcentage' || r.source === 'moyenne' ? ' (estimés, barème Amazon en cours de lecture)' : ''}${r.tva ? ' − TVA ' + fmtEur(r.tva) : ''} − achat ${fmtEur(r.cout)}`;
    return `<td class="num" data-l="Revente">${revente}</td>
        <td class="num" data-l="Bénéfice / u" title="${escapeHtml(detail)}"><strong style="color:${coul};">${r.benef >= 0 ? '+' : ''}${fmtEur(r.benef)}</strong><div class="sous-prix">${pc}</div></td>
        <td class="num" data-l="Bénéfice prévu">${q > 0 ? `<strong style="color:${coul};">${r.benef >= 0 ? '+' : ''}${fmtEur(r.benef * q)}</strong><div class="sous-prix">${q} u.</div>` : '–'}</td>`;
}

function displayStock() {
    const c = document.getElementById('stock-container');
    if (!c) return;

    // Populate categories
    const catSel = document.getElementById('stock-filter-cat');
    if (catSel) {
        const cats = [...new Set(products.map(p => p.categorie).filter(Boolean))];
        const cur = catSel.value;
        catSel.innerHTML = '<option value="">Toutes</option>';
        cats.forEach(cat => catSel.innerHTML += `<option value="${escapeHtml(cat)}">${escapeHtml(cat)}</option>`);
        catSel.value = cur;
    }

    // Populate fournisseurs
    const fournSel = document.getElementById('stock-filter-fournisseur');
    if (fournSel) {
        const fNames = [...new Set(achats.map(a => a.fournisseur_nom).filter(Boolean))];
        const cur = fournSel.value;
        fournSel.innerHTML = '<option value="">Tous</option>';
        fNames.forEach(f => fournSel.innerHTML += `<option value="${escapeHtml(f)}">${escapeHtml(f)}</option>`);
        fournSel.value = cur;
    }

    renderStockPastilles();
    const list = getFilteredStock();

    // Stats
    const totalQte = list.reduce((s, p) => s + (p.quantite || 0), 0);
    const valeurAchat = list.reduce((s, p) => s + ((p.prix_achat || 0) * (p.quantite || 0)), 0);
    const valeurEntrepot = list.reduce((s, p) => s + ((p.prix_achat || 0) * (p.qte_entrepot || 0)), 0);
    const el = (id, v) => { const e = document.getElementById(id); if (e) e.textContent = v; };
    el('stock-total', list.length);
    el('stock-qte-total', totalQte);
    el('stock-valeur-achat', fmtEur(valeurAchat));
    el('stock-valeur-entrepot', fmtEur(valeurEntrepot));
    // Prévision : tout le stock vendu au prix de la Buy Box, frais Amazon et TVA déduits
    const prev = document.getElementById('stock-prevision');
    if (prev && typeof rentaUnitaire === 'function') {
        let ca = 0, benef = 0, sansPrix = 0, sansCout = 0, perteU = 0, perteEur = 0;
        list.forEach(p => {
            const q = p.quantite || 0;
            if (q <= 0 || p.invendable || p.etat_stock === 'rebut') return;
            const r = rentaUnitaire(p);
            if (!(r.prix > 0)) { sansPrix += q; return; }
            if (!(r.cout > 0)) { sansCout += q; return; }
            // À perte au prix actuel : pas compté, le prix peut remonter (montré à part)
            if (r.benef < 0) { perteU += q; perteEur += r.benef * q; return; }
            ca += r.prix * q; benef += r.benef * q;
        });
        prev.innerHTML = ca > 0 ? `Prévision si tout se vend à la Buy Box : <strong>${fmtEur(ca)}</strong> de ventes · bénéfice <strong class="${benef >= 0 ? 'pos' : 'neg'}">${benef >= 0 ? '+' : ''}${fmtEur(benef)}</strong>` + (sansCout || sansPrix || perteU ? ` <span class="sous-prix">(hors ${[perteU ? `${perteU} u. à perte au prix actuel (${fmtEur(perteEur)})` : '', sansCout ? sansCout + ' u. sans prix d\'achat' : '', sansPrix ? sansPrix + ' u. sans prix connu' : ''].filter(Boolean).join(', ')})</span>` : '') : '';
    }

    if (!list.length) { c.innerHTML = '<div class="empty-state"><h3>Aucun produit</h3><p>Ajoutez des produits depuis le menu</p></div>'; return; }

    // — Pagination —
    const totalItems = list.length;
    const totalPages = Math.max(1, Math.ceil(totalItems / stockPerPage));
    if (stockCurrentPage > totalPages) stockCurrentPage = totalPages;
    const startIdx = (stockCurrentPage - 1) * stockPerPage;
    const pageList = list.slice(startIdx, startIdx + stockPerPage);

    const showFbaFbm = ['neuf','all','fba','fbm','fba_attente'].includes(activeStockView);
    let h = `<div id="stock-selection-bar" style="margin-bottom:10px;display:none;gap:10px;flex-wrap:wrap;align-items:center;">
        <button class="scan-button" style="padding:6px 14px;font-size:13px;background:#3498db;" onclick="openBulkTransfert()">Transférer la sélection</button>
        <button class="scan-button export" style="padding:6px 14px;font-size:13px;" onclick="etiquettesSelection()">Imprimer les étiquettes</button>
        <span id="stock-selected-count" style="font-size:13px;color:var(--text-secondary);"></span>
    </div>`;
    const enFiches = typeof stockEnFiches === 'function' && stockEnFiches();
    if (enFiches) h += fichesStockHtml(pageList);
    else {
    h += '<div class="products-table"><table class="achats-table"><thead><tr><th style="width:30px;"><input type="checkbox" id="stock-select-all" onchange="toggleAllStock(this.checked)" title="Tout sélectionner"></th><th>Ajouté</th><th>Produit</th><th>Type</th>';
    if (showFbaFbm) h += '<th class="num">FBA</th><th class="num">FBM</th>';
    h += '<th class="num">Entrepôt</th><th class="num">Total</th><th class="num">Achat</th><th class="num" title="Prix de la Buy Box sur Amazon.fr, sinon votre prix, la dernière vente ou la fiche">Revente</th><th class="num" title="Bénéfice net par unité : prix − frais Amazon − TVA − prix d’achat">Bénéfice / u</th><th class="num" title="Bénéfice prévu si tout le stock se vend à ce prix">Bénéfice prévu</th><th>Actions</th></tr></thead><tbody>';
    const svg = (d) => `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;

    pageList.forEach(p => {
        const date = p.date_ajout ? new Date(p.date_ajout).toLocaleDateString('fr-FR') : '-';
        const age = p.date_ajout ? Math.floor((Date.now() - new Date(p.date_ajout)) / 86400000) : 0;
        const typeBadge = (p.invendable || p.etat_stock === 'rebut') ? '<span class="pill pill-danger">Rebut</span>'
            : (p.etat_stock === 'occasion') ? '<span class="pill pill-info">Occasion</span>'
            : '<span class="pill pill-neutre">Neuf</span>';

        // Ancienneté : signalée au-delà de 30 jours en stock
        let riskBadge = '';
        if (age > 60) riskBadge = `<div><span class="pill pill-danger" title="En stock depuis ${age} jours">${age} j</span></div>`;
        else if (age > 30) riskBadge = `<div><span class="pill pill-warn" title="En stock depuis ${age} jours">${age} j</span></div>`;

        h += `<tr onclick="openProductModal(${p.id})">
            <td class="c-vide" onclick="event.stopPropagation()"><input type="checkbox" class="stock-check" data-id="${p.id}" onchange="updateStockSelection()"></td>
            <td style="white-space:nowrap;" data-l="Ajouté">${date}${riskBadge}</td>
            <td class="c-prod"><div class="achat-nom">${escapeHtml(p.nom||'')}</div>${typeof chipsRangement === 'function' ? chipsRangement(p.id) : ''}<div class="achat-codes"><span class="code-copiable">${boutonCopier(p.ean, 'EAN')}<span class="code-lib">EAN</span><span>${escapeHtml(p.ean || '-')}</span></span><span class="code-copiable">${boutonCopier(p.asin, 'ASIN')}<span class="code-lib">ASIN</span><span>${escapeHtml(p.asin || '-')}</span></span></div>${p.categorie ? `<div class="sous-prix">${escapeHtml(p.categorie)}</div>` : ''}</td>
            <td>${typeBadge}</td>`;
        if (showFbaFbm) h += `<td class="num" data-l="FBA">${p.qte_fba||0}</td><td class="num" data-l="FBM">${p.qte_fbm||0}</td>`;
        h += `<td class="num" data-l="Entrepôt">${p.qte_entrepot||0}</td>
            <td class="num" data-l="Total"><strong>${p.quantite||0}</strong></td>
            <td class="num" data-l="Achat">${(p.prix_achat||0) > 0 ? (p.prix_achat).toFixed(2) + '€' : badgeSansCout()}</td>
            ${celluesPrevision(p)}
            <td class="c-actions" onclick="event.stopPropagation()"><div class="achat-actions">
                <button type="button" class="ico-btn ico-vendre" onclick="openVenteModal(${p.id})" title="Enregistrer une vente" aria-label="Enregistrer une vente">${svg('<path d="M12 3v18M16.5 7.5c-.8-1.2-2.4-2-4.5-2-2.5 0-4.5 1.2-4.5 3.2 0 4.6 9.5 2 9.5 6.6 0 2-2 3.2-5 3.2-2.300 0-4.200-.900-5-2.300"/>')}</button>
                <button type="button" class="ico-btn ico-voir" onclick="openProductModal(${p.id})" title="Ouvrir la fiche" aria-label="Ouvrir la fiche produit">${svg('<path d="M2 12s3.600-7 10-7 10 7 10 7-3.600 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/>')}</button>
                ${typeof liensProduit === 'function' ? liensProduit(p.asin) : ''}
                <button type="button" class="ico-btn ico-del" onclick="deleteProduct(${p.id})" title="Supprimer" aria-label="Supprimer le produit">${svg('<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/>')}</button>
            </div></td></tr>`;
    });
    h += '</tbody></table></div>';
    }

    // — Barre de pagination —
    const from = startIdx + 1;
    const to = Math.min(startIdx + stockPerPage, totalItems);

    let pageButtons = `<button class="page-btn" onclick="stockGoPage(${stockCurrentPage - 1})" ${stockCurrentPage === 1 ? 'disabled' : ''}>‹</button>`;
    let pages = [];
    for (let i = 1; i <= totalPages; i++) {
        if (i === 1 || i === totalPages || (i >= stockCurrentPage - 1 && i <= stockCurrentPage + 1)) pages.push(i);
        else if (pages[pages.length - 1] !== '…') pages.push('…');
    }
    pages.forEach(pg => {
        if (pg === '…') pageButtons += `<span class="page-btn" style="cursor:default;border:none">…</span>`;
        else pageButtons += `<button class="page-btn ${pg === stockCurrentPage ? 'active' : ''}" onclick="stockGoPage(${pg})">${pg}</button>`;
    });
    pageButtons += `<button class="page-btn" onclick="stockGoPage(${stockCurrentPage + 1})" ${stockCurrentPage === totalPages ? 'disabled' : ''}>›</button>`;

    h += `<div class="pagination-bar">
        <div class="pagination-info">${from}–${to} sur ${totalItems} produits</div>
        <div class="pagination-controls">${pageButtons}</div>
        <div class="per-page-wrap">
            <span class="per-page-label">Lignes par page :</span>
            <select class="per-page-select" id="stock-per-page" onchange="stockChangePerPage()">
                <option value="25" ${stockPerPage === 25 ? 'selected' : ''}>25</option>
                <option value="50" ${stockPerPage === 50 ? 'selected' : ''}>50</option>
                <option value="100" ${stockPerPage === 100 ? 'selected' : ''}>100</option>
            </select>
        </div>
    </div>`;

    c.innerHTML = h;
    // Frais Amazon manquants (produits jamais vendus) : demandés à Amazon puis réaffichés
    if (typeof completerFraisStock === 'function') completerFraisStock(list).catch(e => console.warn('Frais stock:', e));
}

// ═══════ FICHE PRODUIT (MODAL) ═══════
function openProductModal(id) {
    const p = products.find(x => x.id === id);
    if (!p) return;
    const body = document.getElementById('product-modal-body');
    const total = (p.quantite || 0);
    const typeBadge = (p.etat_stock === 'occasion') ? '<span class="badge badge-occasion">Occasion</span>'
        : (p.etat_stock === 'rebut' || p.invendable) ? '<span class="badge badge-rebut">Rebut</span>'
        : '<span class="badge badge-neuf">Neuf</span>';

    let canaux = [];
    if (p.amazon_fba) canaux.push('Amazon FBA');
    if (p.amazon_fbm) canaux.push('Amazon FBM');
    if (p.vinted) canaux.push('Vinted');
    if (p.leboncoin) canaux.push('Leboncoin');

    let marge = '-';
    if (p.prix_achat > 0 && p.prix_revente > 0) {
        const m = ((p.prix_revente - p.prix_achat) / p.prix_achat * 100);
        marge = `<span class="marge-indicator ${m>=30?'marge-high':m>=10?'marge-medium':'marge-low'}">${m.toFixed(1)}%</span>`;
    }

    const grandeImage = (p.asin && typeof imageAsin === 'function') ? imageAsin(p.asin, 400) : '';
    body.innerHTML = `
        ${grandeImage ? `<img class="fiche-image" src="${escapeHtml(grandeImage)}" alt="" onclick="agrandirImage('${escapeHtml(String(p.asin).toUpperCase())}')" onerror="this.remove()">` : ''}
        <h2 style="margin-bottom:5px;">${escapeHtml(p.nom)}</h2>
        <p style="color:var(--text-secondary);margin-bottom:${p.asin ? 10 : 20}px;">EAN : ${codeCopiable(p.ean, 'EAN')}${p.asin ? ' &nbsp; ASIN : ' + codeCopiable(p.asin, 'ASIN') : ''} · ${typeBadge}${(p.prix_achat || 0) > 0 ? '' : ' ' + badgeSansCout()}</p>
        ${p.asin ? `<div style="display:flex;gap:8px;margin-bottom:18px;"><button type="button" class="scan-button export" onclick="openAmazon('${escapeHtml(p.asin)}')">Page Amazon</button><button type="button" class="scan-button export" onclick="openKeepa('${escapeHtml(p.asin)}')">Keepa</button><button type="button" class="scan-button export" onclick="openSellerAmp('${escapeHtml(p.asin)}')">SellerAmp</button><button type="button" class="scan-button export" onclick="ouvrirEtiquettes(${p.id})">Étiquettes FBA</button></div>` : ''}
        
        <!-- Zone lecture -->
        <div id="product-view-${p.id}">
            <div class="detail-grid">
                <div class="detail-item"><div class="detail-label">Catégorie</div><div class="detail-value">${escapeHtml(p.categorie||'-')}</div></div>
                <div class="detail-item"><div class="detail-label">État</div><div class="detail-value">${escapeHtml(p.etat||'-')}</div></div>
                <div class="detail-item"><div class="detail-label">Prix achat TTC</div><div class="detail-value">${(p.prix_achat||0).toFixed(2)}€</div></div>
                <div class="detail-item"><div class="detail-label">Prix revente</div><div class="detail-value">${(p.prix_revente||0).toFixed(2)}€</div></div>
                <div class="detail-item"><div class="detail-label">Marge</div><div class="detail-value">${marge}</div></div>
                <div class="detail-item"><div class="detail-label">Date ajout</div><div class="detail-value">${p.date_ajout?new Date(p.date_ajout).toLocaleDateString('fr-FR'):'-'}</div></div>
            </div>
            <h3 style="margin:20px 0 10px;">📦 Répartition des quantités</h3>
            <div class="qte-grid">
                <div class="qte-card" style="border-top:3px solid #ff9900;"><div class="qte-num">${p.qte_fba||0}</div><div class="qte-label">Amazon FBA</div></div>
                <div class="qte-card" style="border-top:3px solid #3f51b5;"><div class="qte-num">${p.qte_fbm||0}</div><div class="qte-label">Amazon FBM</div></div>
                <div class="qte-card" style="border-top:3px solid #9c27b0;"><div class="qte-num">${p.qte_entrepot||0}</div><div class="qte-label">Entrepôt</div></div>
            </div>
            <div style="text-align:center;font-size:18px;font-weight:700;margin:10px 0 20px;">Total : ${total} unités</div>
            ${typeof blocStockageFiche === 'function' ? `<div style="margin-bottom:15px;">${blocStockageFiche(p)}</div>` : ''}
            ${typeof blocRentaFiche === 'function' ? blocRentaFiche(p) : ''}
            <div class="detail-item" style="margin-bottom:15px;"><div class="detail-label">Canaux de vente</div><div class="detail-value">${canaux.length ? canaux.join(', ') : 'Aucun'}</div></div>
            ${p.notes ? `<div class="detail-item" style="margin-bottom:15px;"><div class="detail-label">Notes</div><div class="detail-value">${escapeHtml(p.notes)}</div></div>` : ''}
        </div>

        <!-- Zone édition (cachée par défaut) -->
        <div id="product-edit-${p.id}" style="display:none;">
            <div class="detail-grid">
                <div class="detail-item">
                    <div class="detail-label">Catégorie</div>
                    <select id="edit-categorie-${p.id}" class="form-input" style="padding:8px;">
                        <option value="">-- Aucune --</option>
                        <option value="Informatique" ${p.categorie==='Informatique'?'selected':''}>Informatique</option>
                        <option value="Électronique" ${p.categorie==='Électronique'?'selected':''}>Électronique</option>
                        <option value="Maison" ${p.categorie==='Maison'?'selected':''}>Maison</option>
                        <option value="Jouets" ${p.categorie==='Jouets'?'selected':''}>Jouets</option>
                        <option value="Sport" ${p.categorie==='Sport'?'selected':''}>Sport</option>
                        <option value="Mode" ${p.categorie==='Mode'?'selected':''}>Mode</option>
                        <option value="Beauté" ${p.categorie==='Beauté'?'selected':''}>Beauté</option>
                        <option value="Livres" ${p.categorie==='Livres'?'selected':''}>Livres</option>
                        <option value="Auto" ${p.categorie==='Auto'?'selected':''}>Auto</option>
                        <option value="Bricolage" ${p.categorie==='Bricolage'?'selected':''}>Bricolage</option>
                        <option value="Alimentation" ${p.categorie==='Alimentation'?'selected':''}>Alimentation</option>
                        <option value="Autre" ${p.categorie==='Autre'?'selected':''}>Autre</option>
                    </select>
                </div>
                <div class="detail-item">
                    <div class="detail-label">État stock</div>
                    <select id="edit-etat-stock-${p.id}" class="form-input" style="padding:8px;">
                        <option value="neuf" ${p.etat_stock==='neuf'?'selected':''}>Neuf</option>
                        <option value="occasion" ${p.etat_stock==='occasion'?'selected':''}>Occasion</option>
                        <option value="rebut" ${p.etat_stock==='rebut'?'selected':''}>Rebut</option>
                    </select>
                </div>
                <div class="detail-item">
                    <div class="detail-label">Prix achat TTC</div>
                    <input type="number" step="0.01" id="edit-prix-achat-${p.id}" class="form-input" value="${(p.prix_achat||0).toFixed(2)}" style="padding:8px;">
                </div>
                <div class="detail-item">
                    <div class="detail-label">Prix revente</div>
                    <input type="number" step="0.01" id="edit-prix-revente-${p.id}" class="form-input" value="${(p.prix_revente||0).toFixed(2)}" style="padding:8px;">
                </div>
            </div>
            <h3 style="margin:20px 0 10px;">📦 Répartition des quantités</h3>
            <div class="qte-grid">
                <div class="qte-card" style="border-top:3px solid #ff9900;">
                    <input type="number" min="0" id="edit-qte-fba-${p.id}" value="${p.qte_fba||0}" style="width:70px;text-align:center;font-size:24px;font-weight:700;border:2px solid var(--input-border);border-radius:8px;background:var(--input-bg);color:var(--text-color);padding:8px;">
                    <div class="qte-label">Amazon FBA</div>
                </div>
                <div class="qte-card" style="border-top:3px solid #3f51b5;">
                    <input type="number" min="0" id="edit-qte-fbm-${p.id}" value="${p.qte_fbm||0}" style="width:70px;text-align:center;font-size:24px;font-weight:700;border:2px solid var(--input-border);border-radius:8px;background:var(--input-bg);color:var(--text-color);padding:8px;">
                    <div class="qte-label">Amazon FBM</div>
                </div>
                <div class="qte-card" style="border-top:3px solid #9c27b0;">
                    <input type="number" min="0" id="edit-qte-entrepot-${p.id}" value="${p.qte_entrepot||0}" style="width:70px;text-align:center;font-size:24px;font-weight:700;border:2px solid var(--input-border);border-radius:8px;background:var(--input-bg);color:var(--text-color);padding:8px;">
                    <div class="qte-label">Entrepôt</div>
                </div>
            </div>
            <h3 style="margin:20px 0 10px;">🛒 Canaux de vente</h3>
            <div style="display:flex;gap:15px;flex-wrap:wrap;margin-bottom:15px;">
                <label><input type="checkbox" id="edit-amazon-fba-${p.id}" ${p.amazon_fba?'checked':''}> Amazon FBA</label>
                <label><input type="checkbox" id="edit-amazon-fbm-${p.id}" ${p.amazon_fbm?'checked':''}> Amazon FBM</label>
                <label><input type="checkbox" id="edit-fba-attente-${p.id}" ${p.fba_attente?'checked':''}> ⏳ FBA en attente</label>
                <label><input type="checkbox" id="edit-vinted-${p.id}" ${p.vinted?'checked':''}> Vinted</label>
                <label><input type="checkbox" id="edit-leboncoin-${p.id}" ${p.leboncoin?'checked':''}> Leboncoin</label>
            </div>
            <div class="detail-item">
                <div class="detail-label">Notes</div>
                <textarea id="edit-notes-${p.id}" class="form-input" rows="2" style="padding:8px;">${escapeHtml(p.notes||'')}</textarea>
            </div>
        </div>

        <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:20px;">
            <button class="scan-button" id="btn-edit-${p.id}" onclick="toggleEditProduct(${p.id})">✏️ Éditer</button>
            <button class="scan-button" id="btn-save-${p.id}" style="display:none;background:#00b894;" onclick="saveEditProduct(${p.id})">💾 Sauvegarder</button>
            <button class="scan-button" style="background:#3498db;" onclick="openTransfertModal(${p.id}); closeProductModal();">🔄 Transférer</button>
            <button class="scan-button" onclick="openVenteModal(${p.id}); closeProductModal();">💰 Vendre</button>
            <button class="scan-button" style="background:#00b4b6;" onclick="generateAnnonce(${p.id},'vinted')">📝 Vinted</button>
            <button class="scan-button" style="background:#f56b2a;" onclick="generateAnnonce(${p.id},'leboncoin')">📝 Leboncoin</button>
            <button class="scan-button danger" onclick="deleteProduct(${p.id}); closeProductModal();">🗑️ Supprimer</button>
        </div>
    `;
    document.getElementById('product-modal').style.display = 'block';
}

function toggleEditProduct(id) {
    document.getElementById('product-view-' + id).style.display = 'none';
    document.getElementById('product-edit-' + id).style.display = 'block';
    document.getElementById('btn-edit-' + id).style.display = 'none';
    document.getElementById('btn-save-' + id).style.display = 'inline-block';
}

async function saveEditProduct(id) {
    const qFba = parseInt(document.getElementById('edit-qte-fba-' + id)?.value) || 0;
    const qFbm = parseInt(document.getElementById('edit-qte-fbm-' + id)?.value) || 0;
    const qEnt = parseInt(document.getElementById('edit-qte-entrepot-' + id)?.value) || 0;
    const totalQte = qFba + qFbm + qEnt;

    const update = {
        categorie: document.getElementById('edit-categorie-' + id)?.value || '',
        etat_stock: document.getElementById('edit-etat-stock-' + id)?.value || 'neuf',
        prix_achat: parseFloat(document.getElementById('edit-prix-achat-' + id)?.value) || 0,
        prix_revente: parseFloat(document.getElementById('edit-prix-revente-' + id)?.value) || 0,
        qte_fba: qFba,
        qte_fbm: qFbm,
        qte_entrepot: qEnt,
        quantite: totalQte,
        amazon_fba: document.getElementById('edit-amazon-fba-' + id)?.checked || false,
        amazon_fbm: document.getElementById('edit-amazon-fbm-' + id)?.checked || false,
        fba_attente: document.getElementById('edit-fba-attente-' + id)?.checked || false,
        vinted: document.getElementById('edit-vinted-' + id)?.checked || false,
        leboncoin: document.getElementById('edit-leboncoin-' + id)?.checked || false,
        invendable: (document.getElementById('edit-etat-stock-' + id)?.value || '') === 'rebut',
        notes: document.getElementById('edit-notes-' + id)?.value?.trim() || '',
    };

    const avant = products.find(x => x.id === id);
    const { error } = await sb.from('produits').update(update).eq('id', id);
    if (error) { console.error('Save error:', error); return toastError('Erreur', error.message); }
    // Journal : toute correction manuelle des quantités est tracée, emplacement par emplacement
    if (avant) {
        for (const [champ, lieu] of [['qte_fba', 'fba'], ['qte_fbm', 'fbm'], ['qte_entrepot', 'entrepot']]) {
            const d = (update[champ] || 0) - (avant[champ] || 0);
            if (d) await logMouvement(id, 'ajustement', Math.abs(d), d < 0 ? lieu : '', d > 0 ? lieu : '', `Correction manuelle sur la fiche : ${d > 0 ? '+' : '−'}${Math.abs(d)} ${lieu === 'entrepot' ? 'entrepôt' : lieu.toUpperCase()}`, '');
        }
    }
    
    closeProductModal();
    await loadProducts();
    updateDashboard();
}

function closeProductModal() { document.getElementById('product-modal').style.display = 'none'; }

// ═══════ VENTE ═══════
function openVenteModal(id) {
    currentVenteProductId = id;
    const p = products.find(x => x.id === id);
    if (!p) return;
    
    // Product info
    const info = document.getElementById('vente-product-info');
    if (info) {
        info.innerHTML = `<strong>${escapeHtml(p.nom)}</strong><br>
            <span style="color:var(--text-secondary);">EAN : ${codeCopiable(p.ean, 'EAN')} · Stock: <strong>${p.quantite||0}</strong> (FBA: ${p.qte_fba||0} · FBM: ${p.qte_fbm||0} · Entrepôt: ${p.qte_entrepot||0}) · Prix achat: ${(p.prix_achat||0).toFixed(2)}€</span>`;
    }
    
    document.getElementById('vente-prix').value = (p.prix_revente || 0).toFixed(2);
    document.getElementById('vente-date').value = dateLocaleISO(new Date());
    document.getElementById('vente-qte').value = 1;
    document.getElementById('vente-qte').max = p.quantite || 1;
    document.getElementById('vente-plateforme').value = '';
    if (p.amazon_fba && !p.amazon_fbm) document.getElementById('vente-plateforme').value = 'Amazon FBA';
    else if (p.amazon_fbm && !p.amazon_fba) document.getElementById('vente-plateforme').value = 'Amazon FBM';
    
    updateVenteTotal();
    document.getElementById('vente-modal').style.display = 'block';
}

function updateVenteTotal() {
    const prix = parseFloat(document.getElementById('vente-prix')?.value) || 0;
    const qte = parseInt(document.getElementById('vente-qte')?.value) || 1;
    const frais = parseFloat(document.getElementById('vente-frais')?.value) || 0;
    const total = prix * qte;
    const p = products.find(x => x.id === currentVenteProductId);
    const marge = p ? (total - (p.prix_achat || 0) * qte - frais) : 0;
    const margeColor = marge > 0 ? 'var(--success)' : marge < 0 ? 'var(--danger)' : 'var(--text-secondary)';
    const disp = document.getElementById('vente-total-display');
    if (disp) disp.innerHTML = `Total : <strong>${total.toFixed(2)}€</strong> · Frais : ${frais.toFixed(2)}€ · <span style="color:${margeColor};">Bénéfice net : ${marge >= 0 ? '+' : ''}${marge.toFixed(2)}€</span>`;
}

// Remove old listeners (replaced by oninput in HTML)
function closeVenteModal() { document.getElementById('vente-modal').style.display = 'none'; currentVenteProductId = null; }

document.getElementById('vente-form')?.addEventListener('submit', async function(e) {
    e.preventDefault();
    if (!currentVenteProductId) return;
    const p = products.find(x => x.id === currentVenteProductId);
    if (!p) return;
    const prixVente = parseFloat(document.getElementById('vente-prix').value);
    const qteVendue = parseInt(document.getElementById('vente-qte').value) || 1;
    const canal = document.getElementById('vente-plateforme').value;
    const dateVente = document.getElementById('vente-date').value;
    const frais = parseFloat(document.getElementById('vente-frais')?.value) || 0;
    const notesVente = document.getElementById('vente-notes')?.value?.trim() || '';
    if (isNaN(prixVente) || prixVente <= 0) return toastError('Prix invalide', 'Le prix de vente doit être supérieur à 0.');

    // Validation : quantité vendue ne peut pas dépasser le stock du canal choisi
    const stockCanal = canal === 'Amazon FBA' ? (p.qte_fba || 0)
        : canal === 'Amazon FBM' ? (p.qte_fbm || 0)
        : (p.qte_entrepot || 0);

    if (qteVendue > stockCanal) {
        return toastError("Stock insuffisant", `Quantité demandée: ${qteVendue} · Stock ${canal}: ${stockCanal}`) && undefined;
    }
    if (qteVendue > (p.quantite || 0)) {
        return toastError("Quantité invalide", `Vendue: ${qteVendue} · Stock total: ${p.quantite||0}`) && undefined;
    }

    // 1. Insérer dans la table ventes
    const venteRecord = {
        user_id: getEffectiveUserId(),
        produit_id: p.id,
        produit_ean: p.ean || '',
        produit_nom: p.nom || '',
        canal: canal || 'Autre',
        quantite: qteVendue,
        prix_unitaire: prixVente,
        prix_total: parseFloat((prixVente * qteVendue).toFixed(2)),
        prix_achat_unitaire: p.prix_achat || 0,
        frais: frais,
        benefice: parseFloat(((prixVente - (p.prix_achat || 0)) * qteVendue - frais).toFixed(2)),
        date_vente: dateVente,
        notes: notesVente,
    };
    const { error: venteError } = await sb.from('ventes').insert([venteRecord]);
    if (venteError) return toastError('Erreur vente', venteError.message);

    // 2. Mettre à jour le stock produit
    const newFba = canal === 'Amazon FBA' ? Math.max(0, (p.qte_fba || 0) - qteVendue) : (p.qte_fba || 0);
    const newFbm = canal === 'Amazon FBM' ? Math.max(0, (p.qte_fbm || 0) - qteVendue) : (p.qte_fbm || 0);
    const newEnt = (canal !== 'Amazon FBA' && canal !== 'Amazon FBM') ? Math.max(0, (p.qte_entrepot || 0) - qteVendue) : (p.qte_entrepot || 0);
    const newTotal = newFba + newFbm + newEnt;

    const stockUpdate = {
        qte_fba: newFba, qte_fbm: newFbm, qte_entrepot: newEnt,
        quantite: newTotal,
        vendu: newTotal <= 0,
        // Garder le dernier prix/date/canal pour compatibilité dashboard existant
        prix_vente_reel: prixVente,
        date_vente: dateVente,
        plateforme_vente: canal,
    };
    const { error: stockError } = await sb.from('produits').update(stockUpdate).eq('id', currentVenteProductId);
    if (stockError) return toastError('Erreur stock', stockError.message);

    // 3. Journaliser le mouvement
    await logMouvement(currentVenteProductId, 'vente', qteVendue, canal || 'entrepot', 'vendu', `Vente ${canal} — ${prixVente}€/u`, notesVente);

    closeVenteModal();
    await Promise.all([loadProducts(), loadVentes()]);
    updateDashboard();
    showSuccess('success-message');
});

// ═══════ ANNONCES ═══════
function generateAnnonce(id, pf) {
    const p = products.find(x => x.id === id);
    if (!p) return;
    let txt = pf === 'vinted'
        ? `${p.nom}\n\nÉtat: ${p.etat}\nPrix: ${p.prix_revente}€\n\n${p.notes||'Produit en '+p.etat.toLowerCase()}\n\n---\n📦 Neuf\n✅ ${p.etat}\n💰 Prix négociable\n📮 Envoi rapide`
        : `${p.nom}\n\nPrix: ${p.prix_revente}€\nÉtat: ${p.etat}\n\n${p.notes||'Produit en '+p.etat.toLowerCase()}\n\nN'hésitez pas à me contacter.`;
    document.getElementById('modal-title').textContent = `Annonce ${pf==='vinted'?'Vinted':'Leboncoin'}`;
    document.getElementById('annonce-text').textContent = txt;
    document.getElementById('annonce-modal').style.display = 'block';
}

function closeAnnonceModal() { document.getElementById('annonce-modal').style.display = 'none'; }
function copyAnnonce() {
    const t = document.getElementById('annonce-text')?.textContent;
    if (!t) return;
    navigator.clipboard.writeText(t).then(() => toastSuccess('Copié !', 'Le texte a été copié dans le presse-papiers.')).catch(() => {
        const ta = document.createElement('textarea'); ta.value = t; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); document.body.removeChild(ta); toastSuccess('Copié !', 'Texte copié.');
    });
}

window.onclick = e => {
    if (e.target === document.getElementById('product-modal')) closeProductModal();
    if (e.target === document.getElementById('vente-modal')) closeVenteModal();
    if (e.target === document.getElementById('annonce-modal')) closeAnnonceModal();
    if (e.target === document.getElementById('fournisseur-modal')) closeFournisseurModal();
    if (e.target === document.getElementById('bulk-transfert-modal')) closeBulkTransfert();
};

// ═══════ DELETE PRODUCT ═══════
async function deleteProduct(id) {
    const p = products.find(x => x.id === id);
    if (!await srConfirm(`Supprimer "${p?.nom || 'ce produit'}" du stock ?\n\nCette action est irréversible.`, 'Supprimer le produit', true)) return;
    const { error } = await sb.from('produits').delete().eq('id', id);
    if (error) return toastError('Produit non supprimé', error.message);
    await loadProducts();
    toastSuccess('Produit supprimé', 'Ses ventes passées restent dans « Mes ventes ».');
}

// ═══════ IMPORT GROSSISTE ═══════
let grossisteImportEnCours = false;

// Retourne la ligne de stock neuf active correspondant à cet EAN (ou null)
function grossisteProduitExistant(ean) {
    const e = String(ean || '').trim().toUpperCase();
    if (!e) return null;
    return products.find(p => !p.vendu && !p.invendable
        && (p.etat_stock || 'neuf') === 'neuf'
        && String(p.ean || '').toUpperCase() === e) || null;
}

// Coefficient TVA saisi dans le panneau (20 % par défaut)
function grossisteCoefTva() {
    const t = parseFloat(document.getElementById('grossiste-tva')?.value);
    return 1 + ((isNaN(t) || t < 0) ? 20 : t) / 100;
}

// Mode d'import : 'commande' (achats en attente, stock inchangé) ou 'facture' (reçu + stock)
function grossisteModeCommande() {
    return (document.getElementById('grossiste-mode')?.value || 'commande') !== 'facture';
}

function grossisteMajMode() {
    const bloc = document.getElementById('grossiste-emplacement-bloc');
    if (bloc) bloc.style.display = grossisteModeCommande() ? 'none' : '';
    displayGrossistePreview();
}

function grossistePrixEstHT() {
    return document.getElementById('grossiste-prix-ttc')?.checked !== true;
}

function previewGrossisteImport(input) {
    const file = input.files[0];
    if (!file) return;
    document.getElementById('grossiste-file-name').textContent = file.name;

    const reader = new FileReader();
    reader.onload = function(e) {
        try {
            cancelGrossisteImport(true);
            document.getElementById('grossiste-file-name').textContent = file.name;
            let rows = [];
            if (file.name.endsWith('.csv')) {
                rows = parseCSV(e.target.result);
            } else {
                const wb = XLSX.read(e.target.result, { type: 'binary' });
                const sheet = wb.Sheets[wb.SheetNames[0]];
                rows = XLSX.utils.sheet_to_json(sheet);
            }
            if (!rows.length) return toastError('Fichier vide', 'Le fichier ne contient aucune donnée.');

            // Auto-map columns — l'ASIN a désormais sa propre colonne
            const cols = Object.keys(rows[0]);
            const findCol = (keywords) => cols.find(c => keywords.some(k => c.toLowerCase().includes(k)));
            const colAsin = findCol(['asin']);
            const colEan = cols.find(c => ['ean', 'gtin', 'barr', 'upc'].some(k => c.toLowerCase().includes(k)))
                        || cols.find(c => c.toLowerCase().includes('code') && c !== colAsin);
            const colNom = findCol(['nom', 'name', 'title', 'titre', 'produit', 'designation', 'description', 'libelle']);
            const colPrix = findCol(['prix', 'price', 'ht', 'ttc', 'cost', 'cout', 'tarif', 'ppc']);
            const colQte = findCol(['qte', 'quantit', 'qty', 'nb', 'nombre']);
            const colCat = findCol(['cat', 'categor', 'type', 'rayon']);

            if (!colNom && !colEan && !colAsin) return toastError('Colonnes non détectées', 'Impossible de détecter les colonnes. Vérifiez que le fichier contient EAN, ASIN ou Nom.');

            grossisteData = rows.map(r => {
                const { ean, asin } = codesProduit(colEan ? (r[colEan] ?? '') : '', colAsin ? (r[colAsin] ?? '') : '');
                return {
                    ean: ean || asin,          // repli : sans colonne EAN, on utilise l'ASIN comme code
                    eanManquant: !ean && !!asin,
                    asin: asin,
                    nom: String(colNom ? (r[colNom] ?? '') : '').trim(),
                    prix: parseMontantFR(colPrix ? r[colPrix] : 0),
                    quantite: parseInt(r[colQte]) || 1,
                    categorie: String(colCat ? (r[colCat] ?? '') : '').trim(),
                };
            }).filter(r => r.nom || r.ean);

            if (!grossisteData.length) return toastError('Aucune ligne exploitable', 'Aucune ligne ne contient de nom ni de code produit.');

            const dateEl = document.getElementById('grossiste-date');
            if (dateEl && !dateEl.value) dateEl.value = dateLocaleISO(new Date());

            displayGrossistePreview();
            document.getElementById('grossiste-preview').style.display = 'block';
        } catch (err) { cancelGrossisteImport(true); toastError('Erreur lecture', err.message); }
    };
    if (file.name.endsWith('.csv')) reader.readAsText(file, 'UTF-8');
    else reader.readAsBinaryString(file);
}

function displayGrossistePreview() {
    if (!grossisteData || !grossisteData.length) return;
    const estHT = grossistePrixEstHT();
    const coef = grossisteCoefTva();
    const emplacement = document.getElementById('grossiste-emplacement')?.value || 'entrepot';
    const labelEmp = emplacement === 'fba' ? 'FBA' : emplacement === 'fbm' ? 'FBM' : 'entrepôt';

    let nbFusion = 0, nbNouveau = 0, nbSansEan = 0, totalHT = 0, totalTTC = 0, totalQte = 0;
    const vus = new Set();

    const lignes = grossisteData.map(r => {
        const ttc = estHT ? r.prix * coef : r.prix;
        const ht  = estHT ? r.prix : r.prix / coef;
        const qte = r.quantite || 1;
        const exist = grossisteProduitExistant(r.ean);
        const cle = String(r.ean || r.nom).toUpperCase();
        if (!vus.has(cle)) {
            vus.add(cle);
            if (exist) nbFusion++; else nbNouveau++;
        }
        if (r.eanManquant) nbSansEan++;
        totalHT += ht * qte; totalTTC += ttc * qte; totalQte += qte;
        return { r, ht, ttc, qte, exist };
    });

    const pill = (txt, bg, col) => `<span style="display:inline-block;background:${bg};color:${col};padding:3px 10px;border-radius:20px;font-size:12px;font-weight:700;margin-right:8px;">${txt}</span>`;
    const modeCommande = grossisteModeCommande();
    let resume = pill(`${grossisteData.length} ligne(s)`, 'rgba(52,152,219,.15)', '#2a5d8f');
    if (modeCommande) {
        resume += pill(`🕒 ${totalQte} unité(s) en attente de réception`, 'rgba(243,156,18,.18)', '#9a6100')
            + pill('Stock inchangé', 'rgba(0,0,0,.06)', 'var(--text-secondary)');
    } else {
        resume += pill(`${totalQte} unité(s) → ${labelEmp}`, 'rgba(39,174,96,.15)', '#1e7a45')
            + pill(`${nbNouveau} nouveau(x) produit(s)`, 'rgba(39,174,96,.15)', '#1e7a45')
            + pill(`${nbFusion} déjà en stock (incrémenté + PMP)`, 'rgba(243,156,18,.18)', '#9a6100');
    }
    resume += pill(`${totalHT.toFixed(2)}€ HT · ${totalTTC.toFixed(2)}€ TTC`, 'rgba(0,0,0,.06)', 'var(--text-secondary)');
    if (nbSansEan) resume += pill(`⚠️ ${nbSansEan} ligne(s) sans EAN — ASIN utilisé comme code`, 'rgba(231,76,60,.15)', '#b4342b');
    document.getElementById('grossiste-resume').innerHTML = resume;

    let h = '<div class="products-table"><table><thead><tr><th>EAN</th><th>ASIN</th><th>Nom</th><th>Prix HT</th><th>Prix TTC</th><th>Qté</th><th>Catégorie</th><th>Stock actuel</th></tr></thead><tbody>';
    lignes.slice(0, 50).forEach(l => {
        const badge = l.exist
            ? `<span style="color:#9a6100;font-weight:700;">↻ ${l.exist.quantite || 0} u.</span>`
            : '<span style="color:#1e7a45;font-weight:700;">+ nouveau</span>';
        h += `<tr><td>${codeCopiable(l.r.ean, 'EAN')}${l.r.eanManquant ? ' <span style="color:#b4342b;" title="Aucune colonne EAN — ASIN utilisé">⚠️</span>' : ''}</td><td>${codeCopiable(l.r.asin, 'ASIN')}</td><td>${escapeHtml(l.r.nom)}</td><td>${l.ht.toFixed(2)}€</td><td>${l.ttc.toFixed(2)}€</td><td>${l.qte}</td><td>${escapeHtml(l.r.categorie)}</td><td>${badge}</td></tr>`;
    });
    if (lignes.length > 50) h += `<tr><td colspan="8" style="text-align:center;color:var(--text-secondary)">... et ${lignes.length - 50} de plus</td></tr>`;
    h += '</tbody></table></div>';
    document.getElementById('grossiste-preview-table').innerHTML = h;
    document.getElementById('grossiste-count').textContent = grossisteData.length;
}

async function quickAddFournisseurGrossiste() {
    const nom = prompt('Nom du nouveau fournisseur :');
    if (!nom || !nom.trim()) return;
    const { data, error } = await sb.from('fournisseurs').insert([{ nom: nom.trim(), user_id: getEffectiveUserId() }]).select();
    if (error) return toastError('Erreur', error.message);
    toastSuccess('Fournisseur créé', nom.trim());
    await loadFournisseurs();
    if (data && data[0]) document.getElementById('grossiste-fournisseur').value = data[0].id;
}

async function confirmGrossisteImport() {
    if (!grossisteData || !grossisteData.length) return;
    if (grossisteImportEnCours) return toastWarning('Import en cours', 'Patientez, les lignes sont en train d\'être enregistrées…');

    const emplacement = document.getElementById('grossiste-emplacement').value;
    const fId = document.getElementById('grossiste-fournisseur')?.value || '';
    const fObj = fournisseurs.find(f => String(f.id) === String(fId));
    const dateAchat = document.getElementById('grossiste-date')?.value || dateLocaleISO(new Date());
    const estHT = grossistePrixEstHT();
    const coef = grossisteCoefTva();
    const tauxTva = ((coef - 1) * 100).toFixed(coef * 100 % 1 === 0 ? 0 : 1);

    if (!fId && !await srConfirm("Aucun fournisseur sélectionné.\n\nLes achats seront créés sans fournisseur, et le filtre par fournisseur ne les retrouvera pas.\n\nContinuer quand même ?", 'Fournisseur manquant')) return;

    // ── Mode COMMANDE : uniquement des achats en attente, aucun mouvement de stock
    if (grossisteModeCommande()) {
        const lignesCmd = grossisteData.map(r => ({
            r, qte: r.quantite || 1,
            prixTTC: +((estHT ? r.prix * coef : r.prix)).toFixed(2),
            prixHT:  +((estHT ? r.prix : r.prix / coef)).toFixed(2),
        }));
        const totalQteCmd = lignesCmd.reduce((s, l) => s + l.qte, 0);
        const msgCmd = `Importer ${lignesCmd.length} ligne(s) ?\n\n`
            + `• ${lignesCmd.length} achat(s) créé(s) en ATTENTE de réception${fObj ? ' — fournisseur : ' + fObj.nom : ''}\n`
            + `• ${totalQteCmd} unité(s) commandée(s) — le stock n'est PAS modifié\n`
            + `• Le stock sera ajouté en cochant « Reçu » sur chaque achat dans Mes Achats\n`
            + `• Prix du fichier lus en ${estHT ? 'HT' : 'TTC'} (TVA ${tauxTva} %)`;
        if (!await srConfirm(msgCmd, 'Importer la commande grossiste')) return;

        grossisteImportEnCours = true;
        const btnC = document.getElementById('grossiste-import-btn');
        if (btnC) { btnC.disabled = true; btnC.style.opacity = '0.6'; btnC.innerHTML = '⏳ Import en cours…'; }
        try {
            const uid = getEffectiveUserId();
            const achatsCmd = lignesCmd.map(l => ({
                user_id: uid,
                ean: l.r.ean, asin: l.r.asin || '', nom: l.r.nom, categorie: l.r.categorie || '',
                fournisseur_id: fId ? parseInt(fId) : null,
                fournisseur_nom: fObj ? fObj.nom : '',
                prix_ht: l.prixHT, prix_ttc: l.prixTTC,
                quantite: l.qte,
                date_achat: dateAchat,
                recu: false,
                notes: 'Import commande grossiste',
            }));
            let nbOk = 0;
            for (let i = 0; i < achatsCmd.length; i += 100) {
                const chunk = achatsCmd.slice(i, i + 100);
                const { error } = await sb.from('achats').insert(chunk);
                if (error) throw new Error(`Création des achats : ${error.message} — ${nbOk}/${achatsCmd.length} achat(s) enregistré(s) avant l'erreur.`);
                nbOk += chunk.length;
            }
            toastSuccess('Commande importée', `${nbOk} achat(s) en attente de réception. Cochez « Reçu » dans Mes Achats pour les ajouter au stock.`);
            cancelGrossisteImport();
            await loadAchats();
            updateDashboard();
            switchTab('achats');
        } catch (e) {
            toastError('Erreur import', e.message);
            await loadAchats();
        } finally {
            grossisteImportEnCours = false;
            const b = document.getElementById('grossiste-import-btn');
            if (b) { b.disabled = false; b.style.opacity = '1'; b.innerHTML = '✅ Importer <span id="grossiste-count">' + (grossisteData ? grossisteData.length : 0) + '</span> lignes'; }
        }
        return;
    }

    const champ = emplacement === 'fba' ? 'qte_fba' : emplacement === 'fbm' ? 'qte_fbm' : 'qte_entrepot';
    const labelEmp = emplacement === 'fba' ? 'FBA' : emplacement === 'fbm' ? 'FBM' : 'entrepôt';

    // ── 1. Résolution : une entrée par référence, une ligne d'achat par ligne du fichier
    const cibles = new Map();
    const aCreer = [];
    const lignes = [];

    grossisteData.forEach(r => {
        const qte = r.quantite || 1;
        const prixTTC = +((estHT ? r.prix * coef : r.prix)).toFixed(2);
        const prixHT  = +((estHT ? r.prix : r.prix / coef)).toFixed(2);
        const cle = String(r.ean || r.nom || '').toUpperCase();

        let t = cibles.get(cle);
        if (!t) {
            const exist = grossisteProduitExistant(r.ean);
            t = {
                existantId: exist ? exist.id : null,
                qteCanalBase: exist ? (exist[champ] || 0) : 0,
                stockBase: exist ? (exist.quantite || 0) : 0,
                paBase: exist ? (exist.prix_achat || 0) : 0,
                qteAjoutee: 0, valeurAjoutee: 0,
                creerIndex: null, modele: r, produitId: null,
            };
            if (!exist) { t.creerIndex = aCreer.length; aCreer.push(null); }
            cibles.set(cle, t);
        }
        t.qteAjoutee += qte;
        t.valeurAjoutee += prixTTC * qte;
        lignes.push({ r, cle, qte, prixHT, prixTTC });
    });

    const nbFusion = [...cibles.values()].filter(t => t.creerIndex === null).length;
    const nbNouveau = aCreer.length;

    const msg = `Importer ${lignes.length} ligne(s) ?\n\n`
        + `• ${lignes.length} achat(s) créé(s) et marqué(s) reçus${fObj ? ' — fournisseur : ' + fObj.nom : ''}\n`
        + `• ${nbNouveau} nouveau(x) produit(s) en ${labelEmp}\n`
        + `• ${nbFusion} produit(s) déjà en stock : quantité ajoutée et prix d'achat recalculé en moyenne pondérée\n`
        + `• Prix du fichier lus en ${estHT ? 'HT' : 'TTC'} (TVA ${tauxTva} %)`;
    if (!await srConfirm(msg, 'Importer la commande grossiste')) return;

    grossisteImportEnCours = true;
    const btn = document.getElementById('grossiste-import-btn');
    if (btn) { btn.disabled = true; btn.style.opacity = '0.6'; btn.innerHTML = '⏳ Import en cours…'; }

    try {
        const uid = getEffectiveUserId();

        // ── 2. Créer les nouveaux produits (par lots de 100)
        cibles.forEach(t => {
            if (t.creerIndex === null) return;
            const r = t.modele;
            aCreer[t.creerIndex] = {
                user_id: uid,
                ean: r.ean, asin: r.asin || '', nom: r.nom, categorie: r.categorie || '',
                etat: 'Neuf', etat_stock: 'neuf', statut: 'recu', emplacement: '',
                prix_achat: t.qteAjoutee > 0 ? +(t.valeurAjoutee / t.qteAjoutee).toFixed(2) : 0,
                prix_revente: 0,
                qte_fba: emplacement === 'fba' ? t.qteAjoutee : 0,
                qte_fbm: emplacement === 'fbm' ? t.qteAjoutee : 0,
                qte_entrepot: emplacement === 'entrepot' ? t.qteAjoutee : 0,
                quantite: t.qteAjoutee,
                amazon_fba: emplacement === 'fba', amazon_fbm: emplacement === 'fbm',
                vinted: false, leboncoin: false, invendable: false, vendu: false,
                photos: [],
                notes: fObj ? 'Import grossiste — ' + fObj.nom : 'Import grossiste',
                date_ajout: new Date().toISOString(),
            };
        });

        const idsCrees = [];
        for (let i = 0; i < aCreer.length; i += 100) {
            const { data, error } = await sb.from('produits').insert(aCreer.slice(i, i + 100)).select('id');
            if (error) throw new Error('Création des produits : ' + error.message);
            (data || []).forEach(p => idsCrees.push(p.id));
        }
        if (idsCrees.length !== aCreer.length) throw new Error(`Création incomplète : ${idsCrees.length}/${aCreer.length} produits créés. Aucun achat n'a été enregistré, relancez l'import.`);

        // ── 3. Incrémenter les produits existants + prix d'achat moyen pondéré
        let nbMaj = 0;
        for (const t of cibles.values()) {
            if (t.creerIndex !== null) { t.produitId = idsCrees[t.creerIndex]; continue; }
            t.produitId = t.existantId;
            const nouveauStock = t.stockBase + t.qteAjoutee;
            const pmp = nouveauStock > 0
                ? +(((t.stockBase * t.paBase) + t.valeurAjoutee) / nouveauStock).toFixed(2)
                : t.paBase;
            const upd = { prix_achat: pmp, quantite: nouveauStock, vendu: false };
            upd[champ] = t.qteCanalBase + t.qteAjoutee;
            if (emplacement === 'fba') upd.amazon_fba = true;
            if (emplacement === 'fbm') upd.amazon_fbm = true;
            const { error } = await sb.from('produits').update(upd).eq('id', t.existantId);
            if (error) throw new Error('Mise à jour du produit ' + (t.modele.nom || t.existantId) + ' : ' + error.message);
            nbMaj++;
        }

        // ── 4. Créer les achats, déjà reliés à leur produit
        const achatsBatch = lignes.map(l => ({
            user_id: uid,
            ean: l.r.ean, asin: l.r.asin || '', nom: l.r.nom, categorie: l.r.categorie || '',
            fournisseur_id: fId ? parseInt(fId) : null,
            fournisseur_nom: fObj ? fObj.nom : '',
            prix_ht: l.prixHT, prix_ttc: l.prixTTC,
            quantite: l.qte,
            date_achat: dateAchat,
            recu: true,
            produit_genere_id: cibles.get(l.cle).produitId,
            notes: 'Import grossiste',
        }));
        for (let i = 0; i < achatsBatch.length; i += 100) {
            const { error } = await sb.from('achats').insert(achatsBatch.slice(i, i + 100));
            if (error) throw new Error('Création des achats : ' + error.message + ' — le stock a bien été mis à jour, mais les lignes d\'achat sont incomplètes.');
        }

        // ── 5. Journaliser les réceptions
        const mvts = [...cibles.values()].map(t => ({
            user_id: uid, produit_id: t.produitId,
            produit_ean: t.modele.ean || '', produit_nom: t.modele.nom || '',
            type: 'reception', quantite: t.qteAjoutee,
            de_emplacement: 'achat', vers_emplacement: emplacement,
            raison: 'Import grossiste', notes: fObj ? fObj.nom : '',
        }));
        for (let i = 0; i < mvts.length; i += 100) {
            const { error } = await sb.from('mouvements').insert(mvts.slice(i, i + 100));
            if (error) console.warn('Log mouvements import grossiste:', error.message);
        }

        toastSuccess('Import réussi', `${achatsBatch.length} achat(s) · ${nbNouveau} nouveau(x) produit(s) · ${nbMaj} produit(s) incrémenté(s) en ${labelEmp}.`);
        cancelGrossisteImport();
        await Promise.all([loadProducts(), loadAchats(), loadMouvements()]);
        updateDashboard();
        switchTab('stock');
    } catch (e) {
        toastError('Erreur import', e.message);
    } finally {
        grossisteImportEnCours = false;
        const b = document.getElementById('grossiste-import-btn');
        if (b) { b.disabled = false; b.style.opacity = '1'; b.innerHTML = '✅ Importer <span id="grossiste-count">' + (grossisteData ? grossisteData.length : 0) + '</span> lignes'; }
    }
}

function cancelGrossisteImport(garderFichier) {
    grossisteData = null;
    document.getElementById('grossiste-preview').style.display = 'none';
    document.getElementById('grossiste-file-name').textContent = '';
    if (!garderFichier) document.getElementById('grossiste-file-input').value = '';
    const r = document.getElementById('grossiste-resume');
    if (r) r.innerHTML = '';
}

function parseCSV(text) {
    const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(l => l.trim());
    if (lines.length < 2) return [];
    const sep = lines[0].includes(';') ? ';' : ',';
    const headers = lines[0].split(sep).map(h => h.replace(/^"|"$/g, '').trim());
    return lines.slice(1).map(line => {
        const vals = line.split(sep).map(v => v.replace(/^"|"$/g, '').trim());
        const obj = {};
        headers.forEach((h, i) => obj[h] = vals[i] || '');
        return obj;
    });
}

// ═══════ IMPORT AMAZON (rapport de commandes) ═══════
let amazonImportData = null;

// Fichier plat Amazon : tabulations (ou ; / , pour un CSV)
function parseFlatFile(text) {
    const lines = text.split(/\r?\n/).filter(l => l.trim());
    if (lines.length < 2) return [];
    const sep = lines[0].includes('\t') ? '\t' : (lines[0].includes(';') ? ';' : ',');
    const headers = lines[0].split(sep).map(h => h.replace(/^"|"$/g, '').trim().toLowerCase());
    return lines.slice(1).map(line => {
        const vals = line.split(sep).map(v => v.replace(/^"|"$/g, '').trim());
        const o = {};
        headers.forEach((h, i) => o[h] = vals[i] || '');
        return o;
    });
}

// Renvoie 'YYYY-MM-DD' en heure LOCALE, ou '' si la date est illisible.
// Avant : "08/31/2026" produisait "2026-31-08" (mois 31, refusé par Postgres),
// une date textuelle devenait la date du jour, et l'offset UTC décalait d'un jour.
function dateLocaleISO(d) {
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function normalizeDateAmz(raw) {
    if (!raw) return '';
    const s = String(raw).trim();
    if (!s) return '';

    // ISO, éventuellement horodaté : on repasse par Date pour appliquer l'offset
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
        if (/[T ]\d{2}:/.test(s)) {
            const d = new Date(s);
            if (!isNaN(d)) return dateLocaleISO(d);
        }
        return s.split(/[T ]/)[0];
    }

    // jj/mm/aaaa ou mm/jj/aaaa — on lève l'ambiguïté avec la valeur du 1er groupe
    const m = s.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})/);
    if (m) {
        const a = parseInt(m[1]), b = parseInt(m[2]), annee = m[3];
        let jour, mois;
        if (a > 12 && b <= 12)      { jour = a; mois = b; }   // forcément jj/mm
        else if (b > 12 && a <= 12) { jour = b; mois = a; }   // forcément mm/jj (format US)
        else                        { jour = a; mois = b; }   // ambigu → jj/mm (rapports FR)
        if (mois < 1 || mois > 12 || jour < 1 || jour > 31) return '';
        return `${annee}-${String(mois).padStart(2,'0')}-${String(jour).padStart(2,'0')}`;
    }

    const d = new Date(s);
    return isNaN(d) ? '' : dateLocaleISO(d);   // '' plutôt que la date du jour : la ligne sera signalée
}

function previewAmazonImport(input) {
    const file = input.files[0];
    if (!file) return;
    document.getElementById('amz-file-name').textContent = file.name;

    const reader = new FileReader();
    reader.onload = async function(e) {
        try {
            cancelAmazonImport(true);   // repartir de zéro : un aperçu périmé se réimportait tel quel
            document.getElementById('amz-file-name').textContent = file.name;
            const rows = parseFlatFile(e.target.result);
            if (!rows.length) return toastError('Fichier vide', 'Le fichier ne contient aucune commande.');

            const cols = Object.keys(rows[0]);
            const findCol = (kws) => cols.find(c => kws.some(k => c.includes(k)));
            const cOrder = findCol(['amazon-order-id', 'order-id', 'commande']);
            const cItem = findCol(['order-item-id']);
            const cDate = findCol(['purchase-date', 'payments-date', 'date']);
            const cAsin = findCol(['asin']);
            const cSku = cols.find(c => c === 'sku' || c.endsWith('-sku') || c === 'seller-sku');
            const cName = findCol(['product-name', 'title', 'nom du produit']);
            const cQty = findCol(['quantity-purchased', 'quantity-shipped', 'quantity', 'quantit', 'qte']);
            const cPrice = findCol(['item-price', 'item price', 'prix', 'price']);
            // Le port facturé à l'acheteur est encaissé par le vendeur en FBM :
            // sans lui le CA est sous-évalué, alors que les frais Amazon portent sur le total.
            const cShip = cols.find(c => c.includes('shipping-price') || c === 'shipping price');
            const cShipPromo = cols.find(c => c.includes('ship-promotion-discount'));
            const cChannel = findCol(['fulfillment-channel', 'canal']);
            const cStatus = findCol(['item-status', 'order-status', 'statut']);
            const cCurrency = findCol(['currency', 'devise']);
            const cMarketplace = cols.find(c => c.includes('sales-channel'));

            if (!cOrder || !cQty || (!cAsin && !cSku)) {
                return toastError('Colonnes non reconnues', 'Le fichier doit contenir au minimum le n° de commande, la quantité et l\'ASIN (ou le SKU). Utilisez le rapport « Toutes les commandes » de Seller Central.');
            }

            // Commandes déjà importées (anti-doublon)
            const uid = getEffectiveUserId();
            const dejaImporte = await amzClesDejaImportees(uid);

            const prixEstUnitaire = document.getElementById('amz-prix-unitaire')?.checked || false;
            // Rapport entièrement ancien (dernière commande il y a plus de 45 jours) : on propose de ne pas toucher au stock
            const caseHist = document.getElementById('amz-historique');
            if (caseHist && !caseHist.dataset.touche && cDate) {
                const dates = rows.map(r => normalizeDateAmz(r[cDate])).filter(Boolean).sort();
                const derniere = dates[dates.length - 1] || '';
                caseHist.checked = !!derniere && derniere < dateLocaleISO(new Date(Date.now() - 45 * 86400000));
            }
            const historique = caseHist?.checked || false;
            const dateDu = document.getElementById('amz-date-du')?.value || '';
            const dateAu = document.getElementById('amz-date-au')?.value || '';

            // Pont ASIN → EAN via les achats (les achats ont souvent l'ASIN que les produits n'ont pas)
            const asinVersEan = {};
            achats.forEach(a => {
                if (a.asin && a.ean) asinVersEan[String(a.asin).toUpperCase()] = a.ean;
            });

            // Stock restant par fiche pendant l'aperçu : plusieurs lignes du rapport peuvent
            // consommer le même produit, chacune doit voir ce que la précédente a pris.
            const resteApercu = {};
            if (cCurrency && typeof chargerTauxBce === 'function' && rows.some(r => { const d = String(r[cCurrency] || '').toUpperCase(); return d && d !== 'EUR'; })) await chargerTauxBce();

            amazonImportData = rows.map(r => {
                const asin = (cAsin ? r[cAsin] : '').toUpperCase();
                const sku = cSku ? r[cSku] : '';
                const qte = parseInt(r[cQty]) || 0;
                const prixBrut = parseMontantFR(cPrice ? r[cPrice] : '');
                // Port offert par Amazon (remise sur le port) : le vendeur ne le touche pas, il ne compte pas dans le CA
                const portBrut = Math.max(0, parseMontantFR(cShip ? r[cShip] : '') - Math.abs(parseMontantFR(cShipPromo ? r[cShipPromo] : '')));
                const status = (cStatus ? r[cStatus] : '').toLowerCase();
                const canalRaw = (cChannel ? r[cChannel] : '').toLowerCase();
                const canal = (canalRaw.includes('afn') || canalRaw.includes('amazon')) ? 'Amazon FBA' : 'Amazon FBM';
                const cle = r[cOrder] + '|' + ((cItem && r[cItem]) || asin || sku);

                // Rapprochement : ASIN d'abord, puis SKU = EAN ou SKU = ASIN, puis ASIN → EAN via les achats.
                // On garde TOUTES les fiches correspondantes : le choix de celle(s) à décrémenter
                // se fait ensuite sur le stock réel du canal, la plus ancienne d'abord (FIFO).
                let candidats = asin ? products.filter(x => (x.asin || '').toUpperCase() === asin) : [];
                if (!candidats.length && sku) {
                    const skuMaj = sku.toUpperCase();
                    candidats = products.filter(x => (x.ean || '') === sku || (x.asin || '').toUpperCase() === skuMaj);
                }
                if (!candidats.length && asin && asinVersEan[asin]) {
                    const eanPont = asinVersEan[asin];
                    candidats = products.filter(x => x.ean === eanPont);
                }
                // Code relié à une fiche dans « Santé des données » (ASIN ou SKU)
                if (!candidats.length && typeof aliasVersEan === 'function') {
                    const eanAlias = aliasVersEan(asin) || aliasVersEan(sku);
                    if (eanAlias) candidats = products.filter(x => x.ean === eanAlias);
                }

                const dateLigne = normalizeDateAmz(cDate ? r[cDate] : '');
                const devise = (cCurrency ? (r[cCurrency] || '') : '').toUpperCase();

                let etat = 'ok';
                if (status.includes('cancel') || status.includes('annul')) etat = 'annulee';
                else if (!dateLigne) etat = 'ignoree';        // date illisible : on n'invente plus la date du jour
                else if (qte <= 0 || prixBrut <= 0) etat = 'ignoree';
                else if (devise && devise !== 'EUR' && !(typeof unitesParEuro === 'function' && unitesParEuro(devise, dateLigne))) etat = 'devise';
                else if ((dateDu && dateLigne < dateDu) || (dateAu && dateLigne > dateAu)) etat = 'hors_periode';
                else if (dejaImporte.has(cle)) etat = 'deja';
                else if (!candidats.length) etat = 'introuvable';

                // Seules les lignes réellement importées consomment le stock de l'aperçu
                const candidatsDate = amzCandidatsALaDate(candidats, dateLigne);
                const alloc = (etat === 'ok' && !historique) ? amzAllouer(candidatsDate, canal, qte, resteApercu) : null;
                const produit = alloc ? alloc.principal : (amzTrierCandidats(candidatsDate, canal)[0] || null);

                const totalDevise = prixEstUnitaire ? (prixBrut * (qte || 1) + portBrut) : (prixBrut + portBrut);
                // Commande en livres, zlotys, couronnes, dirhams, riyals… : convertie en euros au taux BCE du jour de la commande
                const enDevise = devise && devise !== 'EUR' && etat !== 'devise';
                const totalLigne = enDevise ? versEur(totalDevise, devise, dateLigne) : totalDevise;
                const prixUnit = qte > 0 ? totalLigne / qte : totalLigne;
                const noteDevise = enDevise ? ` · ${totalDevise.toFixed(2)} ${devise} convertis au taux BCE du ${dateLigne}` : '';
                return {
                    cle, orderId: cOrder ? r[cOrder] : '',
                    date: dateLigne,
                    asin, sku, nom: cName ? r[cName] : '',
                    marketplace: cMarketplace ? String(r[cMarketplace] || '').trim().toLowerCase() : '',
                    qte, prixUnit, canal, etat, produit, noteDevise,
                    candidatIds: candidats.map(x => x.id),
                    manque: alloc ? alloc.manque : 0,
                    nbFiches: alloc ? alloc.parts.length : 0,
                };
            });

            displayAmazonPreview();
        } catch (err) { cancelAmazonImport(true); toastError('Erreur lecture', err.message); }
    };
    reader.readAsText(file, 'UTF-8');
}

// ── Rapprochement des ventes Amazon avec le stock ──
// Ordre de consommation : fiches non rebut ayant du stock sur le canal vendu,
// de la plus ancienne à la plus récente (FIFO). À défaut de stock sur le canal,
// la vente est rattachée à une fiche pour le prix d'achat, sans rien déduire.
function amzStockCanal(p, canal) {
    return canal === 'Amazon FBA' ? (p.qte_fba || 0) : (p.qte_fbm || 0);
}
function amzTrierCandidats(candidats, canal) {
    const anciennete = (p) => p.date_ajout || '';
    return [...candidats].sort((a, b) => {
        const sa = amzStockCanal(a, canal) > 0 ? 0 : 1, sb2 = amzStockCanal(b, canal) > 0 ? 0 : 1;
        if (sa !== sb2) return sa - sb2;                                   // stock sur le canal d'abord
        const ia = a.invendable ? 1 : 0, ib = b.invendable ? 1 : 0;
        if (ia !== ib) return ia - ib;                                    // les rebuts en dernier
        if (sa === 0) return anciennete(a).localeCompare(anciennete(b)) || (a.id - b.id);   // FIFO
        const va = a.vendu ? 1 : 0, vb = b.vendu ? 1 : 0;
        if (va !== vb) return va - vb;                                    // sans stock canal : fiche encore active
        return anciennete(b).localeCompare(anciennete(a)) || (b.id - a.id);                 // puis la plus récente
    });
}
// Répartit `qte` sur les fiches candidates. `reste` (id → stock canal restant) est
// partagé entre les lignes d'un même import. Renvoie les parts à déduire, la quantité
// qui n'a pas pu l'être (`manque`), la fiche de rattachement et le prix d'achat moyen.
function amzCandidatsALaDate(candidats, date) {
    if (!date) return candidats;
    const avant = candidats.filter(p => !p.date_ajout || String(p.date_ajout).slice(0, 10) <= date);
    return avant.length ? avant : candidats;
}
function amzAllouer(candidats, canal, qte, reste) {
    const tries = amzTrierCandidats(candidats, canal);
    if (!tries.length) return null;
    const parts = [];
    let aPlacer = qte;
    for (const p of tries) {
        if (aPlacer <= 0) break;
        if (!(p.id in reste)) reste[p.id] = amzStockCanal(p, canal);
        const pris = Math.min(reste[p.id], aPlacer);
        if (pris <= 0) continue;
        reste[p.id] -= pris;
        aPlacer -= pris;
        parts.push({ produit: p, qte: pris });
    }
    const principal = parts.length ? parts[0].produit : tries[0];
    // Prix d'achat : moyenne pondérée des fiches réellement consommées ;
    // les unités non couvertes par le stock prennent celui de la fiche de rattachement.
    const coutParts = parts.reduce((s, x) => s + (x.produit.prix_achat || 0) * x.qte, 0);
    const prixAchat = qte > 0 ? +((coutParts + (principal.prix_achat || 0) * aPlacer) / qte).toFixed(2) : (principal.prix_achat || 0);
    return { parts, manque: aPlacer, principal, prixAchat };
}

function displayAmazonPreview() {
    const list = amazonImportData || [];
    const compte = (etat) => list.filter(l => l.etat === etat).length;
    const nbOk = compte('ok');
    const nbManque = list.filter(l => l.etat === 'ok' && l.manque > 0).length;

    const badges = [
        ['✅ À importer', nbOk, '#27ae60'],
        ['⚠️ Dont stock insuffisant sur le canal', nbManque, '#c0392b'],
        ['⏭️ Déjà importées', compte('deja'), '#3498db'],
        ['❓ Introuvables dans le stock', compte('introuvable'), '#e67e22'],
        ['📅 Hors période', compte('hors_periode'), '#9b59b6'],
        ['💱 Devise non-EUR (ignorées)', compte('devise'), '#e74c3c'],
        ['🚫 Annulées', compte('annulee'), '#95a5a6'],
        ['➖ Ignorées (qté/prix à 0)', compte('ignoree'), '#95a5a6'],
    ];
    document.getElementById('amz-stats').innerHTML = badges
        .filter(b => b[1] > 0)
        .map(b => `<span style="background:${b[2]};color:white;padding:6px 12px;border-radius:10px;font-size:13px;font-weight:600;">${b[0]} : ${b[1]}</span>`)
        .join('');

    const etatBadge = {
        ok: '<span style="color:#27ae60;font-weight:700;">✅</span>',
        deja: '<span style="color:#3498db;">⏭️</span>',
        introuvable: '<span style="color:#e67e22;font-weight:700;">❓</span>',
        hors_periode: '<span style="color:#9b59b6;">📅</span>',
        devise: '<span style="color:#e74c3c;">💱</span>',
        annulee: '<span style="color:#95a5a6;">🚫</span>',
        ignoree: '<span style="color:#95a5a6;">➖</span>',
    };

    let h = '<div class="products-table"><table><thead><tr><th></th><th>Date</th><th>Commande</th><th>ASIN / SKU</th><th>Produit (rapport)</th><th>Correspondance stock</th><th>Canal</th><th>Qté</th><th>Prix unit.</th></tr></thead><tbody>';
    list.slice(0, 200).forEach(l => {
        h += `<tr style="${l.etat !== 'ok' ? 'opacity:0.55;' : ''}">
            <td>${etatBadge[l.etat] || ''}</td>
            <td>${l.date}</td>
            <td style="font-size:12px;">${escapeHtml(l.orderId)}</td>
            <td style="font-size:12px;">${codeCopiable(l.asin || l.sku, l.asin ? 'ASIN' : 'SKU')}</td>
            <td style="font-size:12px;">${escapeHtml((l.nom || '').substring(0, 50))}</td>
            <td>${l.produit ? '<strong>' + escapeHtml(l.produit.nom) + '</strong>' : '<span style="color:#e67e22;">non trouvé</span>'}${l.etat === 'ok' && l.nbFiches > 1 ? `<div style="font-size:11px;color:var(--text-secondary);">réparti sur ${l.nbFiches} fiches (la plus ancienne d'abord)</div>` : ''}${l.etat === 'ok' && l.manque > 0 ? `<div style="font-size:11px;color:#c0392b;font-weight:600;">⚠️ ${l.manque} u. sans stock ${l.canal === 'Amazon FBA' ? 'FBA' : 'FBM'} à déduire</div>` : ''}</td>
            <td>${l.canal === 'Amazon FBA' ? '📦 FBA' : '🏠 FBM'}</td>
            <td style="font-weight:700;">${l.qte}</td>
            <td>${l.prixUnit.toFixed(2)}€</td>
        </tr>`;
    });
    if (list.length > 200) h += `<tr><td colspan="9" style="text-align:center;color:var(--text-secondary);">... et ${list.length - 200} de plus</td></tr>`;
    h += '</tbody></table></div>';

    document.getElementById('amz-preview-table').innerHTML = h;
    document.getElementById('amz-count').textContent = nbOk;
    document.getElementById('amz-preview').style.display = 'block';
}

// ═══════ Estimation des frais Amazon d'une vente qui vient d'être importée ═══════
// Les frais réels n'arrivent qu'une dizaine de jours après la vente. En attendant, on estime :
//  1. d'après les frais réels déjà payés sur ce produit (commission en % du prix + frais FBA par unité) ;
//  2. sinon d'après le barème d'Amazon pour cet ASIN (API, via la fonction serveur spapi-synchro) ;
//  3. sinon d'après la moyenne de tous vos produits ;
//  4. en dernier recours, le pourcentage réglé dans Import Amazon.
let estimFraisHisto = null, estimFraisGlobal = null;
const estimFraisApi = new Map();
const TAXE_NUMERIQUE_FRAIS = { 'amazon.fr': 1.03, 'amazon.it': 1.03, 'amazon.es': 1.03, 'amazon.co.uk': 1.02 };
const MARCHES_FRAIS = { 'amazon.fr': 'A13V1IB3VIYZZH', 'amazon.de': 'A1PA6795UKMFR9', 'amazon.es': 'A1RKKUPIHCS9HS', 'amazon.it': 'APJ6JRA9NG5V4', 'amazon.nl': 'A1805IZSGTT6HS', 'amazon.com.be': 'AMEN7PMS3EDWL', 'amazon.ie': 'A28R8C7NBKEWEA', 'amazon.pl': 'A1C3SOZRARQ6R3', 'amazon.se': 'A2NODRKZP88ZB9', 'amazon.co.uk': 'A1F83G8C2ARO7P' };
// Avec le Pan-européen, les frais FBA dépendent du pays (stock expédié depuis l'entrepôt local, ou
// via le réseau européen) : le modèle est d'abord cherché pour le même produit dans le même pays.
let estimFraisHistoPays = null;
function calculerHistoFrais() {
    const depuis = dateLocaleISO(new Date(Date.now() - 180 * 86400000));
    const parProduit = new Map(), parProduitPays = new Map();
    const vide = () => ({ prix: 0, frais: 0, prixF: 0, fraisF: 0, fba: 0, qteF: 0 });
    const g = vide();
    for (const v of ventes) {
        if (!v.produit_id || !(v.prix_total > 0) || !(v.frais > 0) || !String(v.notes || '').includes('frais réels') || String(v.date_vente || '') < depuis) continue;
        if (v.frais > v.prix_total * 0.9) continue;      // frais aberrants (devise mal convertie, petite commande) : ne servent pas de modèle
        const h = parProduit.get(v.produit_id) || vide();
        const cp = v.produit_id + '|' + String(v.marketplace || '').toLowerCase();
        const hp = parProduitPays.get(cp) || vide();
        const q = v.quantite || 1;
        for (const o of [h, hp, g]) {
            o.prix += v.prix_total; o.frais += v.frais;
            if (v.frais_fba > 0) { o.prixF += v.prix_total; o.fraisF += v.frais; o.fba += v.frais_fba; o.qteF += q; }
        }
        parProduit.set(v.produit_id, h);
        parProduitPays.set(cp, hp);
    }
    estimFraisHisto = parProduit;
    estimFraisHistoPays = parProduitPays;
    estimFraisGlobal = g.prix > 0 ? g : null;
}
// Commission (part du prix) et frais FBA par unité tirés d'un historique
const modeleFrais = (h) => h.qteF > 0 && h.prixF > 0
    ? { comm: Math.max(0, (h.fraisF - h.fba) / h.prixF), fbaU: h.fba / h.qteF }
    : { comm: h.frais / h.prix, fbaU: 0 };
// Barème Amazon relevé par le serveur toutes les heures (frais exacts de chaque offre, par pays) :
// chargé dans estimFraisApi, il passe devant les estimations et l'historique tant qu'il a moins de 3 jours.
let baremeCharge = 0, baremeUid = null;
const baremeFrais = (e) => !!(e && e.bareme && Date.now() - (e.t || 0) < 3 * 86400000);
async function chargerBaremeAmazon(force) {
    const uid = typeof getEffectiveUserId === 'function' ? getEffectiveUserId() : null;
    if (!uid || typeof sb === 'undefined') return 0;
    if (!force && baremeUid === uid && Date.now() - baremeCharge < 30 * 60000) return 0;
    try {
        const lignes = [];
        for (let de = 0; de < 20000; de += 1000) {
            const { data, error } = await sb.from('frais_bareme').select('asin,marketplace,prix,devise,fba,commission,maj').eq('user_id', uid).range(de, de + 999);
            if (error) throw error;
            lignes.push(...(data || []));
            if (!data || data.length < 1000) break;
        }
        if (baremeUid !== uid) estimFraisApi.forEach((e, k) => { if (e.bareme) estimFraisApi.delete(k); });   // autre compte affiché
        if (lignes.some(x => x.devise && x.devise !== 'EUR') && typeof chargerTauxBce === 'function') await chargerTauxBce();
        const domaine = Object.fromEntries(Object.entries(MARCHES_FRAIS).map(([d, m]) => [m, d]));
        const jour = new Date().toISOString().slice(0, 10);
        let n = 0;
        lignes.forEach(x => {
            const d = domaine[x.marketplace]; if (!d || !(Number(x.prix) > 0)) return;
            const k = x.devise && x.devise !== 'EUR' ? (typeof unitesParEuro === 'function' ? unitesParEuro(x.devise, jour) : null) : 1;
            if (!k) return;
            // Mis TTC comme les frais réellement prélevés (TVA 20 %, taxe sur les services numériques selon le pays)
            const fba = Number(x.fba || 0) / k * 1.2, comm = Number(x.commission || 0) / k * 1.2 * (TAXE_NUMERIQUE_FRAIS[d] || 1);
            estimFraisApi.set(String(x.asin).toUpperCase() + '|' + d, { asin: x.asin, marketplace: d, prix: Number(x.prix) / k, total: comm + fba, fba, devise: 'EUR', ttc: true, bareme: true, t: new Date(x.maj).getTime() });
            n++;
        });
        baremeCharge = Date.now(); baremeUid = uid;
        return n;
    } catch (e) { console.warn('Barème Amazon :', e.message || e); return 0; }
}
function estimerFraisVente(produitId, asin, marketplace, prixTotal, qte, fraisPct, fba) {
    if (!estimFraisHisto) calculerHistoFrais();
    const arrondi = (x) => parseFloat(Math.max(0, x).toFixed(2));
    const h = produitId && estimFraisHisto.get(produitId);
    const hp = produitId && estimFraisHistoPays ? estimFraisHistoPays.get(produitId + '|' + String(marketplace || '').toLowerCase()) : null;
    const plausible = (f) => f <= prixTotal * 0.8;      // au-delà, on préfère la source suivante
    // 0. Barème Amazon relevé par le serveur pour ce produit dans ce pays (frais exacts du moment)
    { const b = asin && MARCHES_FRAIS[marketplace] && estimFraisApi.get(String(asin).toUpperCase() + '|' + marketplace);
      if (baremeFrais(b) && b.prix > 0) { const f = arrondi(prixTotal * Math.max(0, b.total - b.fba) / b.prix + (fba ? b.fba * qte : 0)); if (plausible(f)) return { frais: f, source: 'bareme' }; } }
    // 1. Même produit, même pays (frais réels complets)
    if (hp && hp.qteF > 0) { const m = modeleFrais(hp), f = arrondi(prixTotal * m.comm + (fba ? m.fbaU * qte : 0)); if (plausible(f)) return { frais: f, source: 'produit-pays' }; }
    // 2. Barème Amazon du pays de la vente (Pan-européen : frais de l'entrepôt local)
    const a = asin && (estimFraisApi.get(String(asin).toUpperCase() + '|' + (MARCHES_FRAIS[marketplace] ? marketplace : 'amazon.fr')));
    if (a && a.prix > 0 && MARCHES_FRAIS[marketplace]) { const f = arrondi(prixTotal * Math.max(0, a.total - a.fba) / a.prix + (fba ? a.fba * qte : 0)); if (plausible(f)) return { frais: f, source: 'amazon' }; }
    // 3. Même produit, tous pays
    if (h && h.qteF > 0) { const m = modeleFrais(h), f = arrondi(prixTotal * m.comm + (fba ? m.fbaU * qte : 0)); if (plausible(f)) return { frais: f, source: 'produit' }; }
    if (a && a.prix > 0) { const f = arrondi(prixTotal * Math.max(0, a.total - a.fba) / a.prix + (fba ? a.fba * qte : 0)); if (plausible(f)) return { frais: f, source: 'amazon' }; }

    // Anciens rapports de transactions sans la part FBA : seulement à défaut du barème Amazon
    if (h && h.prix > 0) { const m = modeleFrais(h), f = arrondi(prixTotal * m.comm); if (plausible(f)) return { frais: f, source: 'produit' }; }
    if (estimFraisGlobal) { const m = modeleFrais(estimFraisGlobal); return { frais: arrondi(prixTotal * m.comm + (fba ? m.fbaU * qte : 0)), source: 'moyenne' }; }
    return { frais: arrondi(prixTotal * (fraisPct || 0) / 100), source: 'pourcentage' };
}
// Avant un import : demande à Amazon le barème des ASIN jamais vendus avec des frais réels
async function preparerEstimationsFrais(lignes) {
    calculerHistoFrais();
    if (typeof chargerTauxBce === 'function') await chargerTauxBce().catch(() => null);
    const aDemander = new Map();
    for (const l of lignes) {
        const asin = String(l.asin || '').toUpperCase();
        if (!/^B0[A-Z0-9]{8}$/.test(asin) || (l.produit && (estimFraisHistoPays?.get(l.produit.id + '|' + String(l.marketplace || '').toLowerCase())?.qteF || 0) > 0)) continue;
        const mk = MARCHES_FRAIS[l.marketplace] ? l.marketplace : 'amazon.fr';
        const cle = asin + '|' + mk;
        if (estimFraisApi.has(cle) || aDemander.has(cle)) continue;
        // Prix envoyé dans la devise du pays (zł, couronnes, livres) : le barème Amazon local s'applique
        const devise = deviseDeMarketplace(mk) || 'EUR';
        const k = devise === 'EUR' ? 1 : unitesParEuro(devise);
        if (!k) continue;
        aDemander.set(cle, { asin, marketplace: mk, marketplaceId: MARCHES_FRAIS[mk], devise, taux: k, prix: parseFloat(((l.prixUnit || 0) * k).toFixed(2)) });
    }
    if (!aDemander.size) return;
    try {
        const liste = [...aDemander.values()].filter(x => x.prix > 0).slice(0, 300);
        for (let i = 0; i < liste.length; i += 60) {      // 60 ASIN par appel au serveur
            // Quota Amazon parfois dépassé : on patiente et on retente une fois, puis on passe au lot suivant
            let { data, error } = await sb.functions.invoke('spapi-synchro?action=estimer_frais&compte=' + compteAmazon(), { body: { articles: liste.slice(i, i + 60) } });
            if (error || !Array.isArray(data?.estimations)) {
                await new Promise(r => setTimeout(r, 4000));
                ({ data, error } = await sb.functions.invoke('spapi-synchro?action=estimer_frais&compte=' + compteAmazon(), { body: { articles: liste.slice(i, i + 60) } }));
                if (error || !Array.isArray(data?.estimations)) { console.warn('Barème Amazon indisponible pour un lot', error); continue; }
            }
            if (i + 60 < liste.length) await new Promise(r => setTimeout(r, 1500));
            // Résultat ramené en euros, et mis TTC comme les frais réellement prélevés :
            // le barème Amazon est hors TVA ; Amazon ajoute 20 % de TVA et, en France, Italie, Espagne
            // et au Royaume-Uni, une taxe sur les services numériques (contrôle sur 445 ventes : écart médian ~0,02 €)
            data.estimations.forEach(e => {
                if (!(e && e.total > 0)) return;
                const k = (aDemander.get(e.asin + '|' + e.marketplace) || {}).taux || 1;
                const tsn = TAXE_NUMERIQUE_FRAIS[e.marketplace] || 1;
                const fba = (e.fba || 0) / k * 1.2, comm = Math.max(0, e.total - (e.fba || 0)) / k * 1.2 * tsn;
                estimFraisApi.set(e.asin + '|' + e.marketplace, { ...e, prix: e.prix / k, total: comm + fba, fba, devise: 'EUR', ttc: true });
            });
        }
    } catch (e) { console.warn('Estimation des frais Amazon:', e); }
}

// Réestime les frais des ventes Amazon récentes qui n'ont pas encore leurs frais réels (même méthode qu'à l'import)
async function reestimerFraisRecents(jours = 15) {
    const depuis = dateLocaleISO(new Date(Date.now() - jours * 86400000));
    const cibles = ventes.filter(v => String(v.canal || '').startsWith('Amazon') && String(v.date_vente || '') >= depuis && !String(v.notes || '').includes('frais réels') && v.prix_total > 0);
    if (!cibles.length) return { ventes: 0 };
    const asinDe = new Map(products.map(p => [p.id, p.asin]));
    await preparerEstimationsFrais(cibles.map(v => ({ asin: asinDe.get(v.produit_id) || '', marketplace: v.marketplace || '', prixUnit: v.prix_total / (v.quantite || 1), produit: v.produit_id ? { id: v.produit_id } : null })));
    const maj = [];
    for (const v of cibles) {
        const e = estimerFraisVente(v.produit_id, asinDe.get(v.produit_id), v.marketplace || '', v.prix_total, v.quantite || 1, 15, v.canal === 'Amazon FBA');
        if (e.source === 'pourcentage' || Math.abs(e.frais - (v.frais || 0)) < 0.01) continue;
        const benefice = (v.prix_achat_unitaire || 0) > 0 ? parseFloat((v.prix_total - v.prix_achat_unitaire * (v.quantite || 1) - e.frais).toFixed(2)) : 0;
        maj.push([v.id, { frais: e.frais, benefice }]);
    }
    let ok = 0;
    for (let k = 0; k < maj.length; k += 8) {
        const res = await Promise.all(maj.slice(k, k + 8).map(([id, m]) => sb.from('ventes').update(m).eq('id', id)));
        ok += res.filter(r => !r.error).length;
    }
    return { ventes: cibles.length, reestimees: ok };
}

let amazonImportEnCours = false;

async function confirmAmazonImport() {
    if (amazonImportEnCours) return toastWarning('Import en cours', 'Patientez, les ventes sont en train d\'être enregistrées…');
    const fraisPct = parseFloat(document.getElementById('amz-frais-pct')?.value) || 0;
    const historique = document.getElementById('amz-historique')?.checked || false;
    if (historique) {
        // Ventes passées : on prend aussi celles dont le produit n'a pas (plus) de fiche, bénéfice à 0 tant que le coût est inconnu
        const passees = (amazonImportData || []).filter(l => (l.etat === 'ok' && l.produit) || l.etat === 'introuvable');
        if (!passees.length) return toastError('Rien à importer', 'Aucune ligne valide dans ce rapport.');
        const sansFiche = passees.filter(l => l.etat === 'introuvable').length;
        if (!await srConfirm(`Importer ${passees.length} vente(s) Amazon passée(s) ?\n\nLe stock ne sera PAS modifié : ces ventes servent aux chiffres (CA, bénéfice, réassort, classement).\n${passees.length - sansFiche} avec leur fiche produit (prix d'achat de la fiche).` + (sansFiche ? `\n${sansFiche} sans fiche produit : bénéfice à 0 tant que vous n'avez pas saisi leur coût (Ventes › filtre « Sans prix d'achat »).` : ''), 'Importer des ventes passées')) return;
        return importerVentesPassees(passees, fraisPct);
    }
    let lignes = (amazonImportData || []).filter(l => l.etat === 'ok' && l.produit);
    // Vente sans fiche : enregistrée dans « Ventes à compléter » au lieu d'être sautée
    let sansFicheLignes = typeof venteSansFicheActive === 'function' && venteSansFicheActive() ? (amazonImportData || []).filter(l => l.etat === 'introuvable') : [];
    if (!lignes.length && !sansFicheLignes.length) return toastError('Rien à importer', 'Aucune ligne valide (vérifiez que vos produits ont bien leur ASIN renseigné).');
    const nbManqueAvant = lignes.filter(l => l.manque > 0).length;
    const msg = `Importer ${lignes.length} vente(s) Amazon ?${sansFicheLignes.length ? `\n+ ${sansFicheLignes.length} sans fiche produit, à compléter` : ''}\n\n- Le stock FBA/FBM sera décrémenté (fiche la plus ancienne d'abord)\n` + (nbManqueAvant ? `- ⚠️ ${nbManqueAvant} vente(s) dépassent le stock du canal : elles seront enregistrées, mais le stock manquant ne pourra pas être déduit\n` : '') + `- Les ventes seront ajoutées à l'historique\n- Frais estimés d'après les vrais frais Amazon de chaque produit (ou le barème Amazon), remplacés par les frais réels dès qu'Amazon les prélève\n\nL'import prend environ 1 seconde par vente — laissez la page ouverte jusqu'au message de fin.`;
    if (!await srConfirm(msg, 'Importer les ventes Amazon')) return;

    amazonImportEnCours = true;
    const btn = document.getElementById('amz-import-btn');
    if (btn) { btn.disabled = true; btn.style.opacity = '0.6'; }

    try {
    // Re-vérifier les commandes déjà en base juste avant d'écrire (anti double-clic / autre appareil)
    const dejaEnBase = await amzClesDejaImportees(getEffectiveUserId());
    lignes = lignes.filter(l => !dejaEnBase.has(l.cle));
    sansFicheLignes = sansFicheLignes.filter(l => !dejaEnBase.has(l.cle));
    if (!lignes.length && !sansFicheLignes.length) { toastInfo('Déjà importé', 'Toutes ces commandes sont déjà dans l\'historique.'); return; }

    await preparerEstimationsFrais([...lignes, ...sansFicheLignes]);
    // Stock frais avant d'écrire : l'aperçu a pu vieillir (vente manuelle, autre appareil)
    await loadProducts();
    const parId = new Map(products.map(x => [x.id, x]));
    const reste = {};

    let ok = 0, erreurs = 0, i = 0, nonDeduites = 0, ventesSansStock = 0;
    for (const l of lignes) {
        i++;
        if (btn) btn.innerHTML = `⏳ Import en cours… ${i} / ${lignes.length}`;
        const candidats = (l.candidatIds || []).map(id => parId.get(id)).filter(Boolean);
        const alloc = amzAllouer(amzCandidatsALaDate(candidats, l.date), l.canal, l.qte, reste);
        if (!alloc) { erreurs++; console.warn('Import vente: produit disparu', l.cle); continue; }
        const p = alloc.principal;
        const isFba = l.canal === 'Amazon FBA';
        const prixUnit = parseFloat(l.prixUnit.toFixed(2));
        const prixTotal = parseFloat((prixUnit * l.qte).toFixed(2));
        const frais = estimerFraisVente(p.id, l.asin, l.marketplace, prixTotal, l.qte, fraisPct, isFba).frais;

        const vente = {
            user_id: getEffectiveUserId(),
            produit_id: p.id,
            produit_ean: p.ean || '',
            produit_nom: p.nom || l.nom || '',
            canal: l.canal,
            quantite: l.qte,
            prix_unitaire: prixUnit,
            prix_total: prixTotal,
            prix_achat_unitaire: alloc.prixAchat,
            frais: frais,
            benefice: parseFloat(((prixUnit - alloc.prixAchat) * l.qte - frais).toFixed(2)),
            date_vente: l.date,
            notes: 'Import Amazon' + (alloc.manque > 0 ? ` — ${alloc.manque} u. non déduite(s) du stock ${isFba ? 'FBA' : 'FBM'} (stock insuffisant)` : '') + (l.noteDevise || ''),
            amazon_order_id: l.cle,
        };
        if (ventesMarketplaceOk && l.marketplace) vente.marketplace = l.marketplace;
        const { error } = await sb.from('ventes').insert([vente]);
        if (error) {
            // La vente n'existe pas : rendre le stock réservé aux lignes suivantes
            alloc.parts.forEach(x => { reste[x.produit.id] += x.qte; });
            erreurs++; console.warn('Import vente:', error.message); continue;
        }

        for (const part of alloc.parts) {
            const f = part.produit;
            const newFba = isFba ? (f.qte_fba || 0) - part.qte : (f.qte_fba || 0);
            const newFbm = !isFba ? (f.qte_fbm || 0) - part.qte : (f.qte_fbm || 0);
            const newTotal = newFba + newFbm + (f.qte_entrepot || 0);
            const { error: errStock } = await sb.from('produits').update({
                qte_fba: newFba, qte_fbm: newFbm, quantite: newTotal,
                vendu: newTotal <= 0,
                prix_vente_reel: prixUnit, date_vente: l.date, plateforme_vente: l.canal,
            }).eq('id', f.id);
            if (errStock) { nonDeduites += part.qte; console.warn('Import vente, stock:', errStock.message); continue; }
            // Mettre à jour l'objet local : plusieurs lignes peuvent concerner le même produit
            f.qte_fba = newFba; f.qte_fbm = newFbm; f.quantite = newTotal; f.vendu = newTotal <= 0;
            await logMouvement(f.id, 'vente', part.qte, isFba ? 'fba' : 'fbm', 'vendu', 'Vente Amazon ' + l.orderId, '');
        }
        if (alloc.manque > 0) { nonDeduites += alloc.manque; ventesSansStock++; }
        ok++;
    }

    const sfRes = sansFicheLignes.length ? await insererVentesSansFiche(sansFicheLignes, fraisPct) : { ok: 0, erreur: '' };
    if (sfRes.erreur) { erreurs++; console.warn('Ventes sans fiche:', sfRes.erreur); }
    toastSuccess('Import terminé', `${ok} vente(s) importée(s)` + (sfRes.ok ? ` · ${sfRes.ok} à compléter (sans fiche)` : '') + (erreurs ? ` · ${erreurs} erreur(s)` : ''));
    if (nonDeduites > 0) showToast('warning', 'Stock à vérifier', `${nonDeduites} unité(s) vendue(s) n'ont pas pu être déduites du stock` + (ventesSansStock ? ` (${ventesSansStock} vente(s) au-delà du stock du canal)` : '') + `. Ces ventes portent la mention « non déduite » dans leurs notes.`, 12000);
    cancelAmazonImport();
    await Promise.all([loadProducts(), loadVentes(), loadMouvements()]);
    updateDashboard();
    if (ok > 0) switchTab('ventes');
    } finally {
        amazonImportEnCours = false;
        if (btn) { btn.disabled = false; btn.style.opacity = '1'; btn.innerHTML = '✅ Importer <span id="amz-count">0</span> vente(s)'; }
    }
}

// Ventes passées : enregistrées pour les chiffres, sans toucher au stock ni au journal des mouvements
async function importerVentesPassees(lignes, fraisPct) {
    amazonImportEnCours = true;
    const btn = document.getElementById('amz-import-btn');
    if (btn) { btn.disabled = true; btn.style.opacity = '0.6'; }
    try {
        const dejaEnBase = await amzClesDejaImportees(getEffectiveUserId());
        lignes = lignes.filter(l => !dejaEnBase.has(l.cle));
        if (!lignes.length) { toastInfo('Déjà importé', 'Toutes ces commandes sont déjà dans l\'historique.'); return; }
        await preparerEstimationsFrais(lignes);
        const parId = new Map(products.map(x => [x.id, x]));
        const uid = getEffectiveUserId();
        const aInserer = [];
        for (const l of lignes) {
            const candidats = amzCandidatsALaDate((l.candidatIds || []).map(id => parId.get(id)).filter(Boolean), l.date);
            const p = amzTrierCandidats(candidats, l.canal)[0] || null;
            const prixUnit = parseFloat(l.prixUnit.toFixed(2)), prixTotal = parseFloat((prixUnit * l.qte).toFixed(2));
            const frais = estimerFraisVente(p ? p.id : null, l.asin, l.marketplace, prixTotal, l.qte, fraisPct, l.canal === 'Amazon FBA').frais, pa = p ? (p.prix_achat || 0) : 0;
            const v = {
                user_id: uid, produit_id: p ? p.id : null, produit_ean: p ? (p.ean || '') : '', produit_nom: (p && p.nom) || l.nom || '',
                canal: l.canal, quantite: l.qte, prix_unitaire: prixUnit, prix_total: prixTotal,
                prix_achat_unitaire: pa, frais,
                // Coût inconnu : bénéfice à 0 (jamais gonflé) jusqu'à la saisie du coût
                benefice: pa > 0 ? parseFloat(((prixUnit - pa) * l.qte - frais).toFixed(2)) : 0,
                date_vente: l.date, amazon_order_id: l.cle,
                notes: (p ? 'Import Amazon (vente passée, stock non modifié)' : `Import Amazon (vente passée, sans fiche produit) · ASIN:${l.asin || ''} · SKU:${l.sku || ''}`) + (l.noteDevise || ''),
            };
            if (ventesMarketplaceOk && l.marketplace) v.marketplace = l.marketplace;
            aInserer.push(v);
        }
        let ok = 0, erreur = null;
        for (let i = 0; i < aInserer.length; i += 200) {
            if (btn) btn.innerHTML = `⏳ Import en cours… ${Math.min(i + 200, aInserer.length)} / ${aInserer.length}`;
            const { error } = await sb.from('ventes').insert(aInserer.slice(i, i + 200));
            if (error) { erreur = error.message; break; }
            ok += Math.min(200, aInserer.length - i);
        }
        if (erreur) toastError('Import incomplet', `${ok} vente(s) importée(s), puis : ${erreur}`);
        else toastSuccess('Ventes passées importées', `${ok} vente(s) ajoutée(s) — stock inchangé. Relancez les frais réels sur cette période pour des bénéfices exacts.`);
        cancelAmazonImport();
        await loadVentes();
        updateDashboard();
    } finally {
        amazonImportEnCours = false;
        if (btn) { btn.disabled = false; btn.style.opacity = '1'; btn.innerHTML = '✅ Importer <span id="amz-count">0</span> vente(s)'; }
    }
}

function cancelAmazonImport(garderFichier) {
    amazonImportData = null;
    document.getElementById('amz-preview').style.display = 'none';
    document.getElementById('amz-file-name').textContent = '';
    if (!garderFichier) document.getElementById('amz-file-input').value = '';
}

// ═══════ PRÉCISION DES FRAIS (rapport de transactions Amazon) ═══════
let fraisImportData = null;
let retoursImportData = null, retoursImportEnCours = false;
let fraisImportEnCours = false;

// Rapports de transactions polonais et suédois : en-têtes et types ramenés à l'anglais,
// pour que la suite du traitement (pensée pour le français et l'anglais) les comprenne.
const TRAD_ENTETES = {
    'data/godzina': 'date/time', 'identyfikator rozliczenia': 'settlement id', 'typ': 'type', 'identyfikator zamówienia': 'order id',
    'opis': 'description', 'ilość': 'quantity', 'rynek': 'marketplace', 'realizacja': 'fulfillment', 'sprzedaż produktów': 'product sales',
    'opłaty za sprzedaż': 'selling fees', 'opłaty za fba': 'fba fees', 'inne opłaty transakcyjne': 'other transaction fees', 'inne': 'other', 'suma': 'total',
    'datum/tid': 'date/time', 'avräknings-id': 'settlement id', 'reglerings-id': 'settlement id', 'försäljning av produkter': 'product sales', 'leverans': 'fulfillment', 'beställnings-id': 'order id', 'order-id': 'order id', 'beskrivning': 'description',
    'antal': 'quantity', 'marknadsplats': 'marketplace', 'uppfyllande': 'fulfillment', 'uppfyllelse': 'fulfillment', 'produktförsäljning': 'product sales',
    'försäljningsavgifter': 'selling fees', 'säljavgifter': 'selling fees', 'fba-avgifter': 'fba fees', 'övriga transaktionsavgifter': 'other transaction fees',
    'övrigt': 'other', 'övriga': 'other', 'totalt': 'total', 'summa': 'total',
};
const TRAD_TYPES = [[/^zamówienie|^beställning/i, 'Order'], [/^zwrot kosztów|^återbetalning/i, 'Refund'], [/^przelew|^överföring/i, 'Transfer']];
function traduireRapportTransactions(all) {
    const hIdx = all.findIndex(r => r.length > 5 && r.some(c => /^(data\/godzina|datum\/tid)$/i.test(String(c || '').trim())));
    if (hIdx === -1) return all;
    const entetes = all[hIdx].map(h => String(h || '').trim().toLowerCase());
    all[hIdx] = entetes.map(h => TRAD_ENTETES[h] || h);
    const cType = all[hIdx].indexOf('type');
    if (cType > -1) for (let i = hIdx + 1; i < all.length; i++) {
        const t = String(all[i][cType] || '').trim();
        const tr = TRAD_TYPES.find(([re]) => re.test(t));
        if (tr) all[i][cType] = tr[1];
    }
    return all;
}

// CSV avec champs entre guillemets (les descriptions contiennent des virgules)
function parseCSVQuoted(text) {
    const rows = [];
    let row = [], cur = '', inQ = false;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (inQ) {
            if (ch === '"') {
                if (text[i + 1] === '"') { cur += '"'; i++; }
                else inQ = false;
            } else cur += ch;
        } else {
            if (ch === '"') inQ = true;
            else if (ch === ',') { row.push(cur); cur = ''; }
            else if (ch === '\n' || ch === '\r') {
                if (ch === '\r' && text[i + 1] === '\n') i++;
                row.push(cur); cur = '';
                if (row.length > 1 || (row[0] || '').trim() !== '') rows.push(row);
                row = [];
            } else cur += ch;
        }
    }
    if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
    return rows;
}

// Montants FR ("1 234,56") ET EN ("1,234.56"), espaces insécables et symboles inclus.
// Avant : .replace(',', '.') ne remplaçait que la PREMIÈRE virgule, donc
// "-1,234.56" devenait -1.234 — un frais de 1 234,56 € enregistré à 1,23 €.
function parseMontantFR(s) {
    if (s === null || s === undefined || s === '') return 0;
    if (typeof s === 'number') return isFinite(s) ? s : 0;
    // « − » (signe moins typographique, rapports suédois) ramené au tiret
    let t = String(s).replace(/[\s\u00a0\u202f]/g, '').replace(/[\u20ac$\u00a3]/g, '').replace(/[\u2212\u2013]/g, '-').trim();
    if (!t) return 0;
    const negatif = /^\(.*\)$/.test(t);          // "(12,34)" = montant négatif en comptabilité
    if (negatif) t = t.slice(1, -1);
    const derVirgule = t.lastIndexOf(','), derPoint = t.lastIndexOf('.');
    if (derVirgule > -1 && derPoint > -1) {
        // Le séparateur décimal est le dernier des deux, l'autre sépare les milliers
        if (derVirgule > derPoint) t = t.replace(/\./g, '').replace(',', '.');
        else t = t.replace(/,/g, '');
    } else if (derVirgule > -1) {
        // Une seule virgule : décimale si 1 ou 2 chiffres derrière, sinon séparateur de milliers
        t = (t.length - derVirgule - 1) <= 2 ? t.replace(',', '.') : t.replace(/,/g, '');
    }
    const v = parseFloat(t);
    if (!isFinite(v)) return 0;
    return negatif ? -Math.abs(v) : v;
}

// Ventes Amazon groupées par n° de commande
function ventesParCommande() {
    const parOrder = {};
    ventes.forEach(v => {
        if (!v.amazon_order_id) return;
        const oid = String(v.amazon_order_id).split('|')[0];
        (parOrder[oid] = parOrder[oid] || []).push(v);
    });
    return parOrder;
}

// Rapproche chaque transaction { oid, sku, qte } d'une vente, en 3 passes. Avant, le SKU était calculé
// puis jamais utilisé : sur une commande à 2 articles de quantité 1, les frais de l'un partaient sur l'autre.
// Sert au rapport de transactions déposé à la main et à la synchro par l'API Amazon.
function rapprocherFraisVentes(transacTriees, parOrder) {
    const norm = x => String(x || '').trim().toUpperCase();
    const prises = new Set();
    const resolu = new Map();
    const rapprocher = (choisir) => {
        transacTriees.forEach(t => {
            if (resolu.has(t)) return;
            const candidates = (parOrder[t.oid] || []).filter(v => !prises.has(v.id));
            if (!candidates.length) return;
            const v = choisir(t, candidates);
            if (v) { prises.add(v.id); resolu.set(t, v); }
        });
    };
    // 1. SKU du rapport = EAN ou ASIN de la vente (identification certaine)
    rapprocher((t, c) => {
        const sku = norm(t.sku);
        if (!sku) return null;
        return c.find(v => norm(v.produit_ean) === sku)
            || c.find(v => norm(String(v.amazon_order_id).split('|')[1]) === sku)
            || null;
    });
    // 2. à défaut, la quantité
    rapprocher((t, c) => c.find(v => (v.quantite || 1) === t.qte) || null);
    // 3. en dernier recours, la première ligne libre de la commande
    rapprocher((t, c) => c[0]);
    return resolu;
}

// Écrit les frais réels { vente, frais, fba, marketplace } sur les ventes, sans réécrire celles déjà à jour.
// Réappliquer les mêmes frais est sans risque : ils sont remplacés, pas additionnés.
async function ecrireFraisReels(lignes, progres) {
    const aEcrire = [];
    for (const l of lignes) {
        const v = l.vente;
        const benefice = (v.prix_achat_unitaire || 0) > 0 ? parseFloat(((v.prix_total || 0) - (v.prix_achat_unitaire || 0) * (v.quantite || 1) - l.frais).toFixed(2)) : 0;
        const notes = (v.notes || '').includes('frais réels') ? v.notes : ((v.notes || '') + ' · frais réels').trim();
        const maj = { frais: l.frais, benefice, notes };
        if (ventesMarketplaceOk && l.marketplace) maj.marketplace = l.marketplace;
        if (ventesFraisFbaOk && l.fba > 0) maj.frais_fba = l.fba;
        const identique = Math.abs((v.frais || 0) - l.frais) < 0.005 && Math.abs((v.benefice || 0) - benefice) < 0.005 && v.notes === notes && (!maj.marketplace || v.marketplace === maj.marketplace) && (maj.frais_fba === undefined || Math.abs((v.frais_fba || 0) - maj.frais_fba) < 0.005);
        if (!identique) aEcrire.push([v.id, maj]);
    }
    let ok = 0, erreurs = 0;
    const PARALLELE = 8;
    for (let k = 0; k < aEcrire.length; k += PARALLELE) {
        const res = await Promise.all(aEcrire.slice(k, k + PARALLELE).map(([id, maj]) => sb.from('ventes').update(maj).eq('id', id)));
        res.forEach(r => { if (r.error) { erreurs++; console.warn('Frais réels:', r.error.message); } else ok++; });
        if (progres) progres(Math.min(k + PARALLELE, aEcrire.length), aEcrire.length);
    }
    return { ok, erreurs, deja: lignes.length - aEcrire.length };
}

function previewFraisImport(input) {
    const file = input.files[0];
    if (!file) return;
    document.getElementById('frais-file-name').textContent = file.name;

    const reader = new FileReader();
    reader.onload = async function(e) {
        try {
            cancelFraisImport(true);
            document.getElementById('frais-apply-btn').style.display = '';
            if (typeof chargerTauxBce === 'function') await chargerTauxBce();
            document.getElementById('frais-file-name').textContent = file.name;
            const all = traduireRapportTransactions(parseCSVQuoted(e.target.result));
            // Les rapports FR commencent par ~9 lignes d'explications avant l'en-tête
            const hIdx = all.findIndex(r => r.length > 5 && r.some(c => (c || '').toLowerCase().includes('date/heure') || (c || '').toLowerCase().includes('date/time')));
            if (hIdx === -1) return toastError('Format non reconnu', 'Utilisez le rapport « Transaction » de Seller Central (Paiements → Rapports de la plage de dates).');

            const headers = all[hIdx].map(h => (h || '').toLowerCase().trim());
            const col = (kws) => headers.findIndex(h => kws.some(k => h.includes(k)));
            const cType = col(['type']);
            const cOrder = col(['numéro de la commande', 'numero de la commande', 'order id']);
            const cSku = col(['sku']);
            const cQty = col(['quantité', 'quantite', 'quantity']);
            const cFraisVente = col(['frais de vente', 'selling fees']);
            // "expédié" ne matchait pas l'intitulé réel "frais d'expédition par amazon" :
            // toute la part FBA des frais était silencieusement omise.
            const cFraisFba = col(['expédition par amazon', 'expedition par amazon', 'expédié par amazon', 'expedie par amazon', 'fba fees', 'fba']);
            const cFraisAutres = col(['autres frais', 'other transaction']);
            const cTotal = col(['total']);
            const cDate = col(['date/heure', 'date/time']);
            const cDesc = col(['description']);
            const cMarket = col(['marketplace']);
            const cVentesProd = col(['ventes de produits', 'product sales']);
            const cVersement = col(['numéro de versement', 'numero de versement', 'settlement id']);
            const lignesRetours = [];
            if (cOrder === -1 || cType === -1 || cFraisVente === -1) {
                return toastError('Colonnes non trouvées', 'Le fichier ne ressemble pas au rapport de transactions Amazon.');
            }

            // Devise du rapport : celle de la place de marché la plus fréquente (un rapport = un pays).
            // Les montants hors euros sont convertis au taux BCE du jour de chaque ligne.
            const freqMk = {};
            if (cMarket > -1) for (let i = hIdx + 1; i < all.length; i++) { const m = String(all[i][cMarket] || '').trim().toLowerCase(); if (m) freqMk[m] = (freqMk[m] || 0) + 1; }
            const mkRapport = Object.entries(freqMk).sort((a, b) => b[1] - a[1])[0]?.[0] || '';
            const deviseLigne = (r) => (typeof deviseDeMarketplace === 'function' ? (deviseDeMarketplace(cMarket > -1 ? r[cMarket] : '') || deviseDeMarketplace(mkRapport)) : '') || 'EUR';
            let lignesSansTaux = 0;
            const eur = (montant, r) => {
                const d = deviseLigne(r);
                if (d === 'EUR' || !montant) return montant;
                const v = versEur(montant, d, parseDateTransaction(cDate > -1 ? r[cDate] : ''));
                if (v === null) { lignesSansTaux++; return montant; }
                return v;
            };
            window.fraisDeviseRapport = typeof deviseDeMarketplace === "function" ? deviseDeMarketplace(mkRapport) : 'EUR';

            // Agréger les transactions par commande + SKU (une commande peut être expédiée en plusieurs fois)
            const transactions = {};
            let remboursements = 0, montantRemb = 0;
            for (let i = hIdx + 1; i < all.length; i++) {
                const r = all[i];
                if (r.length < headers.length - 3) continue;
                const type = (r[cType] || '').toLowerCase();
                const oid = (r[cOrder] || '').trim();
                if (type.includes('remboursement') || type.includes('refund')) {
                    remboursements++;
                    montantRemb += eur(parseMontantFR(cTotal > -1 ? r[cTotal] : 0), r);
                    if (oid) lignesRetours.push({
                        oid, sku: cSku > -1 ? (r[cSku] || '').trim() : '',
                        date: parseDateTransaction(cDate > -1 ? r[cDate] : ''),
                        description: cDesc > -1 ? (r[cDesc] || '').trim() : '',
                        marketplace: cMarket > -1 ? (r[cMarket] || '').trim() : '',
                        qte: Math.abs(cQty > -1 ? (parseInt(r[cQty]) || 1) : 1),
                        produit: Math.abs(eur(parseMontantFR(cVentesProd > -1 ? r[cVentesProd] : 0), r)),
                        total: eur(parseMontantFR(cTotal > -1 ? r[cTotal] : 0), r),
                    });
                    continue;
                }
                if (!(type.includes('commande') || type.includes('order')) || !oid) continue;
                const frais = eur(Math.abs(parseMontantFR(r[cFraisVente]))
                    + (cFraisFba > -1 ? Math.abs(parseMontantFR(r[cFraisFba])) : 0)
                    + (cFraisAutres > -1 ? Math.abs(parseMontantFR(r[cFraisAutres])) : 0), r);
                const key = oid + '|' + (cSku > -1 ? (r[cSku] || '') : '');
                if (!transactions[key]) transactions[key] = { oid, sku: cSku > -1 ? (r[cSku] || '') : '', qte: 0, frais: 0, fba: 0, marketplace: cMarket > -1 ? String(r[cMarket] || '').trim().toLowerCase() : '' };
                transactions[key].qte += cQty > -1 ? (parseInt(r[cQty]) || 1) : 1;
                transactions[key].frais += frais;
                // Part « frais d'expédition par Amazon » seule : sert à repérer une hausse des frais FBA d'un produit
                if (cFraisFba > -1) transactions[key].fba += eur(Math.abs(parseMontantFR(r[cFraisFba])), r);
            }

            // Ventes Amazon groupées par n° de commande, puis rapprochement transaction → vente
            const parOrder = ventesParCommande();
            const norm = x => String(x || '').trim().toUpperCase();
            const transacTriees = Object.values(transactions);
            const resolu = rapprocherFraisVentes(transacTriees, parOrder);

            fraisImportData = transacTriees.map(t => ({ ...t, frais: parseFloat(t.frais.toFixed(2)), fba: parseFloat((t.fba || 0).toFixed(2)), vente: resolu.get(t) || null }));

            // Remboursements : rattachés à la vente (donc au produit) par commande + SKU, puis dédoublonnés
            const dejaEnBase = new Set(retours.map(x => x.cle));
            const clesVues = new Set();
            retoursImportData = [];
            lignesRetours.forEach(x => {
                const cle = [x.oid, x.sku, x.date || '', x.total.toFixed(2)].join('|');
                if (clesVues.has(cle)) return;
                clesVues.add(cle);
                const cands = parOrder[x.oid] || [];
                const v = cands.find(c => norm(c.produit_ean) === norm(x.sku)) || cands.find(c => norm(String(c.amazon_order_id).split('|')[1]) === norm(x.sku)) || cands[0] || null;
                retoursImportData.push({
                    cle, nouveau: !dejaEnBase.has(cle),
                    amazon_order_id: x.oid, sku: x.sku,
                    produit_id: v ? v.produit_id : null, vente_id: v ? v.id : null,
                    produit_nom: (v && v.produit_nom) || x.description || '',
                    marketplace: x.marketplace, date_retour: x.date, quantite: x.qte,
                    montant_produit: parseFloat(x.produit.toFixed(2)), total: parseFloat(x.total.toFixed(2)),
                });
            });
            majBlocRetoursImport();
            if (typeof preparerOperationsAmazon === 'function') preparerOperationsAmazon(all, hIdx, { type: cType, desc: cDesc, total: cTotal, date: cDate, sku: cSku, qty: cQty, market: cMarket, order: cOrder, versement: cVersement, eur });

            const avec = fraisImportData.filter(l => l.vente);
            const stats = [
                ['✅ Correspondances trouvées', avec.length, '#27ae60'],
                ['❓ Sans correspondance', fraisImportData.length - avec.length, '#e67e22'],
                ['💶 Frais réels à appliquer', avec.reduce((s, l) => s + l.frais, 0).toFixed(2) + '€', '#3498db'],
            ];
            if (remboursements > 0) stats.push(['↩️ Remboursements dans ce rapport', remboursements + ' (' + montantRemb.toFixed(2) + '€)', '#95a5a6']);
            if (cFraisFba === -1) stats.push(['⚠️ Colonne frais FBA introuvable', 'frais sous-évalués', '#e74c3c']);
            if (window.fraisDeviseRapport && window.fraisDeviseRapport !== 'EUR') stats.push(['💱 Rapport en ' + window.fraisDeviseRapport, lignesSansTaux ? lignesSansTaux + ' ligne(s) sans taux BCE, non converties' : 'montants convertis en € au taux BCE du jour', lignesSansTaux ? '#e74c3c' : '#8e44ad']);
            document.getElementById('frais-stats').innerHTML = stats
                .map(b => `<span style="background:${b[2]};color:white;padding:6px 12px;border-radius:10px;font-size:13px;font-weight:600;">${b[0]} : ${b[1]}</span>`)
                .join('');

            if (!avec.length) {
                document.getElementById('frais-preview-table').innerHTML = '<p style="color:#e67e22;font-weight:600;">Aucune commande de ce rapport ne correspond à vos ventes importées. Vérifiez que la période du rapport couvre bien celle de vos ventes Amazon.</p>';
            } else {
                let h = '<div class="products-table"><table><thead><tr><th>Commande</th><th>Produit</th><th>Qté</th><th>Frais estimés</th><th>Frais réels</th><th>Nouveau bénéfice</th></tr></thead><tbody>';
                avec.slice(0, 100).forEach(l => {
                    const v = l.vente;
                    const benef = (v.prix_total || 0) - (v.prix_achat_unitaire || 0) * (v.quantite || 1) - l.frais;
                    h += `<tr>
                        <td style="font-size:12px;">${escapeHtml(l.oid)}</td>
                        <td><strong>${escapeHtml(v.produit_nom || '-')}</strong></td>
                        <td>${v.quantite || 1}</td>
                        <td style="color:var(--text-secondary);">${(v.frais || 0).toFixed(2)}€</td>
                        <td style="font-weight:700;">${l.frais.toFixed(2)}€</td>
                        <td style="font-weight:700;color:${benef >= 0 ? 'var(--success)' : 'var(--danger)'};">${benef >= 0 ? '+' : ''}${benef.toFixed(2)}€</td>
                    </tr>`;
                });
                if (avec.length > 100) h += `<tr><td colspan="6" style="text-align:center;color:var(--text-secondary);">... et ${avec.length - 100} de plus</td></tr>`;
                h += '</tbody></table></div>';
                document.getElementById('frais-preview-table').innerHTML = h;
            }
            document.getElementById('frais-count').textContent = avec.length;
            document.getElementById('frais-preview').style.display = 'block';
        } catch (err) { cancelFraisImport(true); toastError('Erreur lecture', err.message); }
    };
    reader.readAsText(file, 'UTF-8');
}

function majBlocRetoursImport() {
    const bloc = document.getElementById('retours-import-bloc'), texte = document.getElementById('retours-import-texte'), btn = document.getElementById('retours-save-btn');
    if (!bloc) return;
    const tous = retoursImportData || [], nouveaux = tous.filter(x => x.nouveau);
    bloc.style.display = tous.length ? 'flex' : 'none';
    if (!tous.length) return;
    const rattaches = nouveaux.filter(x => x.produit_id).length;
    texte.textContent = retoursTableAbsente
        ? `${tous.length} remboursement(s) dans ce rapport. Pour les enregistrer, exécutez d'abord migration-retours.sql dans Supabase puis rechargez la page.`
        : nouveaux.length
            ? `${nouveaux.length} nouveau(x) remboursement(s) à enregistrer dans la page Retours (${tous.length - nouveaux.length} déjà enregistré(s)) — ${rattaches} rattaché(s) à un produit du stock. Le stock n'est pas modifié.`
            : `Les ${tous.length} remboursements de ce rapport sont déjà enregistrés.`;
    btn.style.display = (nouveaux.length && !retoursTableAbsente) ? '' : 'none';
    btn.textContent = `Enregistrer ${nouveaux.length} remboursement${nouveaux.length > 1 ? 's' : ''}`;
}

async function confirmRetoursImport() {
    if (retoursImportEnCours) return;
    const nouveaux = (retoursImportData || []).filter(x => x.nouveau);
    if (!nouveaux.length) return toastInfo('Rien à enregistrer', 'Tous les remboursements de ce rapport sont déjà dans la page Retours.');
    retoursImportEnCours = true;
    const btn = document.getElementById('retours-save-btn');
    if (btn) btn.disabled = true;
    try {
        const uid = getEffectiveUserId();
        let ok = 0, erreur = null;
        for (let i = 0; i < nouveaux.length; i += 200) {
            if (btn) btn.textContent = `Enregistrement… ${Math.min(i + 200, nouveaux.length)} / ${nouveaux.length}`;
            const lot = nouveaux.slice(i, i + 200).map(({ nouveau, ...x }) => ({ ...x, user_id: uid }));
            const { error } = await sb.from('retours').upsert(lot, { onConflict: 'user_id,cle', ignoreDuplicates: true });
            if (error) { erreur = error.message; break; }
            ok += lot.length;
        }
        if (erreur) toastError('Enregistrement incomplet', `${ok} enregistré(s), puis : ${erreur}`);
        else toastSuccess('Retours enregistrés', `${ok} remboursement(s) ajouté(s) à la page Retours.`);
        await loadRetours();
        const cles = new Set(retours.map(x => x.cle));
        (retoursImportData || []).forEach(x => { x.nouveau = !cles.has(x.cle); });
        majBlocRetoursImport();
    } finally {
        retoursImportEnCours = false;
        if (btn) btn.disabled = false;
    }
}

async function confirmFraisImport() {
    if (fraisImportEnCours) return toastWarning('En cours', 'L\'application des frais est déjà en train de tourner.');
    const lignes = (fraisImportData || []).filter(l => l.vente);
    if (!lignes.length) return toastError('Rien à appliquer', 'Aucune correspondance entre le rapport et vos ventes.');

    const totalFrais = lignes.reduce((s, l) => s + l.frais, 0);
    if (!await srConfirm(`Appliquer les frais réels Amazon à ${lignes.length} vente(s) ?\n\nTotal des frais réels : ${totalFrais.toFixed(2)}€\nLes frais estimés seront remplacés et le bénéfice recalculé.\n\n(Réappliquer le même rapport plus tard est sans risque : les frais sont remplacés, pas additionnés.)`, 'Appliquer les frais réels')) return;

    fraisImportEnCours = true;
    const btn = document.getElementById('frais-apply-btn');
    if (btn) { btn.disabled = true; btn.style.opacity = '0.6'; }

    try {
        // On ne réécrit que les ventes qui changent, plusieurs à la fois (12 000 ventes : quelques minutes au lieu de 40)
        const { ok, erreurs, deja } = await ecrireFraisReels(lignes, (fait, total) => { if (btn) btn.innerHTML = `⏳ Application… ${fait} / ${total}`; });
        if (deja) toastInfo('Déjà à jour', `${deja} vente(s) avaient déjà ces frais réels.`);
        toastSuccess('Frais appliqués', `${ok} vente(s) mise(s) à jour avec les frais réels` + (erreurs ? ` · ${erreurs} erreur(s)` : ''));
        // On ne referme que l'aperçu des frais : les remboursements et opérations du même rapport
        // restent proposés s'ils n'ont pas encore été enregistrés.
        const resteAEnregistrer = (retoursImportData || []).some(x => x.nouveau) || (typeof opsImportData !== 'undefined' && (opsImportData || []).some(x => x.nouveau));
        if (resteAEnregistrer) {
            fraisImportData = null;
            document.getElementById('frais-preview-table').innerHTML = '<p style="color:var(--success);font-weight:600;">Frais réels appliqués. Enregistrez aussi les remboursements et opérations ci-dessous.</p>';
            document.getElementById('frais-apply-btn').style.display = 'none';
        }
        else cancelFraisImport();
        await loadVentes();
        updateDashboard();
    } finally {
        fraisImportEnCours = false;
        if (btn) { btn.disabled = false; btn.style.opacity = '1'; btn.innerHTML = '✅ Appliquer les frais réels à <span id="frais-count">0</span> vente(s)'; }
    }
}

function cancelFraisImport(garderFichier) {
    fraisImportData = null;
    retoursImportData = null;
    majBlocRetoursImport();
    if (typeof majBlocOpsImport === 'function') { opsImportData = null; majBlocOpsImport(); }
    document.getElementById('frais-preview').style.display = 'none';
    document.getElementById('frais-file-name').textContent = '';
    if (!garderFichier) document.getElementById('frais-file-input').value = '';
}

// ═══════ EXPORT EXCEL ═══════
async function exportStockExcel() {
    const list = getFilteredStock();
    if (!list.length) return toastError('Aucune donnée', 'Aucun produit à exporter.');

    const viewLabel = {all:'Tout',neuf:'Neuf',occasion:'Occasion',entrepot:'Entrepot',fba:'FBA',fbm:'FBM',rebut:'Rebut'}[activeStockView] || 'Stock';
    const data = list.map(p => ({
        'Date': p.date_ajout ? new Date(p.date_ajout).toLocaleDateString('fr-FR') : '',
        'EAN': p.ean || '',
        'Nom': p.nom || '',
        'Catégorie': p.categorie || '',
        'État': p.etat || '',
        'Type Stock': p.etat_stock || '',
        'Qté FBA': p.qte_fba || 0,
        'Qté FBM': p.qte_fbm || 0,
        'Qté Entrepôt': p.qte_entrepot || 0,
        'Qté Total': p.quantite || 0,
        'Prix Achat': p.prix_achat || 0,
        'Prix Revente': p.prix_revente || 0,
        'Valeur': ((p.prix_revente || 0) * (p.quantite || 0)),
        'Canaux': [p.amazon_fba?'FBA':'', p.amazon_fbm?'FBM':'', p.vinted?'Vinted':'', p.leboncoin?'LBC':''].filter(Boolean).join(', '),
        'Notes': p.notes || '',
    }));

    // Total row
    const totalQte = list.reduce((s,p) => s + (p.quantite||0), 0);
    const totalValeur = list.reduce((s,p) => s + ((p.prix_revente||0) * (p.quantite||0)), 0);
    const totalAchat = list.reduce((s,p) => s + ((p.prix_achat||0) * (p.quantite||0)), 0);
    data.push({
        'Date': '', 'EAN': '', 'Nom': 'TOTAL', 'Catégorie': '', 'État': '', 'Type Stock': '',
        'Qté FBA': list.reduce((s,p)=>s+(p.qte_fba||0),0),
        'Qté FBM': list.reduce((s,p)=>s+(p.qte_fbm||0),0),
        'Qté Entrepôt': list.reduce((s,p)=>s+(p.qte_entrepot||0),0),
        'Qté Total': totalQte,
        'Prix Achat': totalAchat,
        'Prix Revente': totalValeur,
        'Valeur': totalValeur,
        'Canaux': '', 'Notes': ''
    });

    const ws = XLSX.utils.json_to_sheet(data);
    // Column widths
    ws['!cols'] = [
        {wch:12},{wch:15},{wch:35},{wch:15},{wch:12},{wch:12},
        {wch:10},{wch:10},{wch:12},{wch:10},{wch:12},{wch:12},{wch:12},{wch:20},{wch:30}
    ];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, `Stock ${viewLabel}`);
    XLSX.writeFile(wb, `stock-radar-${viewLabel.toLowerCase()}-${dateLocaleISO(new Date())}.xlsx`);
}

// ═══════ DASHBOARD ═══════
// Période des chiffres de vente de l'accueil ('jour', '14', 'mois', 'mois_dernier', '30', '90', 'annee', 'tout').
// À chaque ouverture, l'accueil démarre sur « Aujourd'hui ».
let dashPeriode = 'jour';
function setDashPeriode(v) {
    dashPeriode = v;
    updateDashboard();
}
// Ventes et retours de la période choisie (bornes de début et de fin, voir bornesPeriode)
function dansPeriode(d) {
    const b = typeof bornesPeriode === 'function' ? bornesPeriode(dashPeriode) : null;
    if (!b) return true;
    d = String(d || '').slice(0, 10);
    return d >= b.debut && d <= b.fin;
}
// Le filtre pays de l'accueil (app-accueil.js) s'applique aussi aux blocs qui suivent la période choisie
function ventesPeriode() { const f = typeof filtreMarcheVente === 'function' ? filtreMarcheVente : () => true; return ventes.filter(v => f(v) && (dashPeriode === 'tout' || dansPeriode(v.date_vente))); }
function retoursPeriode() { const f = typeof filtreMarcheRetour === 'function' ? filtreMarcheRetour : () => true; return retours.filter(r => f(r) && (dashPeriode === 'tout' || dansPeriode(r.date_retour))); }
function fmtEur(n) { return (n || 0).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €'; }

function updateDashboard() {
    const enStock = products.filter(p => !p.vendu && !p.invendable);
    const vp = ventesPeriode();
    const el = (id, v) => { const e = document.getElementById(id); if (e) e.textContent = v; };
    document.querySelectorAll('#dash-periode button').forEach(b => b.setAttribute('aria-pressed', b.dataset.periode === dashPeriode ? 'true' : 'false'));
    const selPeriode = document.getElementById('dash-periode-select');
    if (selPeriode) selPeriode.value = dashPeriode;

    el('dash-total-produits', enStock.reduce((s,p)=>s+(p.quantite||0),0));
    const rp = retoursPeriode();
    el('dash-retours', rp.length ? `${rp.reduce((s,r)=>s+(r.quantite||0),0)} u.` : '0');
    el('dash-retours-label', rp.length ? `Retours · ${fmtEur(rp.reduce((s,r)=>s+(r.montant_produit||0),0))} remboursés` : 'Retours');
    el('dash-nb-ventes', vp.length);
    el('dash-total-vendus', vp.reduce((s,v)=>s+(v.quantite||0),0));
    const valStockAchat = enStock.reduce((s,p) => s + ((p.prix_achat||0)*(p.quantite||0)), 0);
    el('dash-valeur-stock', valStockAchat.toFixed(2) + '€');
    const valEntrepot = enStock.reduce((s,p) => s + ((p.prix_achat||0)*(p.qte_entrepot||0)), 0);
    el('dash-valeur-entrepot', valEntrepot.toFixed(2) + '€');

    // CA et bénéfice depuis la vraie table ventes, sur la période choisie
    el('dash-ca-realise', fmtEur(vp.reduce((s,v) => s + (v.prix_total || 0), 0)));
    el('dash-benefice', fmtEur(vp.reduce((s,v) => s + (typeof beneficeNet === 'function' ? beneficeNet(v) : (v.benefice || 0)), 0)));
    // Marge nette pondérée : (CA − achats − frais) / CA, sur les ventes dont le prix d'achat est connu.
    const ventesChiffrees = vp.filter(v => v.prix_achat_unitaire > 0 && v.prix_total > 0);
    const caChiffre = ventesChiffrees.reduce((s,v) => s + (v.prix_total || 0), 0);
    const netChiffre = ventesChiffrees.reduce((s,v) => s + (v.prix_total || 0) - (v.prix_achat_unitaire || 0) * (v.quantite || 1) - (v.frais || 0) - (typeof tvaVente === 'function' ? tvaVente(v) : 0), 0);
    el('dash-marge-moyenne', (caChiffre > 0 ? (netChiffre / caChiffre * 100) : 0).toFixed(1).replace('.', ',') + ' %');

    // Sub-stats
    el('dash-qte-fba', enStock.reduce((s,p)=>s+(p.qte_fba||0),0));
    el('dash-qte-fbm', enStock.reduce((s,p)=>s+(p.qte_fbm||0),0));
    el('dash-qte-entrepot', enStock.reduce((s,p)=>s+(p.qte_entrepot||0),0));
    el('dash-qte-rebut', products.filter(p => !p.vendu && ((p.etat_stock||'')==='rebut' || p.invendable)).reduce((s,p)=>s+(p.quantite||0),0));

    // — À faire aujourd'hui : uniquement ce qui appelle une action —
    const enAttente = achats.filter(a => !a.recu);
    el('menu-badge-achats', enAttente.length > 0 ? enAttente.length : '');
    const alertsDiv = document.getElementById('dash-alerts');
    if (alertsDiv) {
        const lignes = [];
        // Une carte par action : le nombre, ce qu'il faut faire, le détail, le bouton qui y mène
        const ligne = (nb, ton, titre, detail, bouton, action, principal) => lignes.push(
            `<div class="atraiter-item ${ton}"><span class="afaire-nb">${nb}</span><span class="afaire-texte"><strong>${titre}</strong>${detail ? `<span>${escapeHtml(String(detail))}</span>` : ''}</span><button type="button" class="afaire-btn${principal ? ' principal' : ''}" onclick="${action}">${bouton}</button></div>`);

        if (enAttente.length > 0) {
            const montantAttente = enAttente.reduce((s,a) => s + ((a.prix_ttc||0)*achatReste(a)), 0);   // seulement ce qui reste à recevoir
            const plusAncien = enAttente.map(a => a.date_achat).filter(Boolean).sort()[0];
            ligne(enAttente.length, 'warn', `Achat${enAttente.length>1?'s':''} à réceptionner`,
                `Reste à recevoir : ${fmtEur(montantAttente)} TTC` + (plusAncien ? ` · le plus ancien date du ${new Date(plusAncien).toLocaleDateString('fr-FR')}` : ''),
                'Réceptionner', 'allerAchatsEnAttente()', true);
        }

        const today = dateLocaleISO(new Date());

        const echecs = typeof virementsEchoues === 'function' ? virementsEchoues() : [];
        if (echecs.length) {
            ligne(echecs.length, 'danger', `Virement Amazon échoué`, echecs.map(x => `${x.montant.toLocaleString('fr-FR', { minimumFractionDigits: 2 })} ${x.devise} le ${new Date(x.date_virement).toLocaleDateString('fr-FR')}`).join(' · ') + ' : vérifiez le compte bancaire dans Seller Central', 'Voir', "switchTab('tresorerie')", true);
        }

        const fbaAttente = enStock.filter(p => p.fba_attente);
        if (fbaAttente.length > 0) {
            ligne(fbaAttente.length, 'warn', `Produit${fbaAttente.length>1?'s':''} à envoyer en FBA`,
                `${fbaAttente.reduce((s,p) => s + (p.qte_entrepot||0), 0)} unité(s) en entrepôt, marquées « FBA en attente »`, "Préparer l'envoi", "switchTab('stock');switchStockView('fba_attente')");
        }

        const critique = enStock.filter(p => (p.quantite||0) === 0);
        if (critique.length > 0) {
            ligne(critique.length, 'danger', `Produit${critique.length>1?'s':''} en rupture de stock`, 'Quantité à zéro', 'Voir le stock', "switchTab('stock')");
        }

        // Stock dormant : en stock depuis plus de 90 jours et aucune vente ENREGISTRÉE sur 90 jours
        const il90 = Date.now() - 90 * 86400000, iso90 = dateLocaleISO(new Date(il90));
        const vendusRecemment = new Set(ventes.filter(v => String(v.date_vente || '').slice(0, 10) >= iso90).map(v => v.produit_id));
        const dormants = enStock.filter(p => (p.quantite||0) > 0 && p.date_ajout && new Date(p.date_ajout).getTime() < il90 && !vendusRecemment.has(p.id));
        if (dormants.length > 0) {
            ligne(dormants.length, '', `Référence${dormants.length>1?'s':''} sans vente enregistrée depuis 90 jours`,
                `Valeur immobilisée : ${fmtEur(dormants.reduce((s,p) => s + (p.prix_achat||0)*(p.quantite||0), 0))}`, 'Voir le stock', "switchTab('stock')");
        }

        if (typeof lignesAFaireAnalyse === 'function') lignesAFaireAnalyse(ligne);
        if (typeof lignesAFaireRetours === 'function') lignesAFaireRetours(ligne);
        if (typeof lignesAFaireVinted === 'function') lignesAFaireVinted(ligne);
        if (typeof lignesAFaireStockage === 'function') lignesAFaireStockage(ligne);
        if (typeof lignesAFaireSynchro === 'function') lignesAFaireSynchro(ligne);
        if (typeof lignesAFairePilotage === 'function') lignesAFairePilotage(ligne);
        if (typeof lignesAFaireRecuperer === 'function') lignesAFaireRecuperer(ligne);
        if (typeof lignesAFaireOffres === 'function') lignesAFaireOffres(ligne);
        if (typeof lignesAFaireRepricer === 'function') lignesAFaireRepricer(ligne);
        alertsDiv.innerHTML = lignes.length ? lignes.join('') : '<span class="kpi-sous">Rien à traiter pour le moment.</span>';
        const nbAT = document.getElementById('atraiter-nb');
        if (nbAT) nbAT.textContent = lignes.length || '';
        majFlecheATraiter();
    }

    if (typeof majTendancesEtResultat === 'function') majTendancesEtResultat();
    if (typeof majAccueil === 'function') majAccueil();
    createCharts();
}

function createCharts() {
    if (typeof Chart === 'undefined') return;
    // Les 12 derniers mois calendaires : chiffre d'affaires et bénéfice des ventes enregistrées
    const moisCles = [], maintenant = new Date();
    for (let k = 11; k >= 0; k--) {
        const d = new Date(maintenant.getFullYear(), maintenant.getMonth() - k, 1);
        moisCles.push(d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'));
    }
    const ca = Object.fromEntries(moisCles.map(m => [m, 0])), benef = Object.fromEntries(moisCles.map(m => [m, 0]));
    ventes.forEach(v => { const m = String(v.date_vente || '').slice(0, 7); if (m in ca) { ca[m] += v.prix_total || 0; benef[m] += v.benefice || 0; } });
    const labels = moisCles.map(m => new Date(+m.slice(0, 4), +m.slice(5) - 1, 1).toLocaleDateString('fr-FR', { month: 'short', year: '2-digit' }));
    if (charts.evolution) charts.evolution.destroy();
    const c1 = document.getElementById('chartEvolution');
    if (!c1) return;
    const sombre = document.body.classList.contains('dark-theme');
    const grille = sombre ? 'rgba(255,255,255,.08)' : 'rgba(0,0,0,.06)', texte = sombre ? '#aab4c3' : '#5b6675';
    charts.evolution = new Chart(c1, {
        type: 'line',
        data: { labels, datasets: [
            { label: "Chiffre d'affaires", data: moisCles.map(m => Math.round(ca[m])), borderColor: '#2d5a27', backgroundColor: 'rgba(45,90,39,.12)', fill: true, tension: .3, pointRadius: 3 },
            { label: 'Bénéfice', data: moisCles.map(m => Math.round(benef[m])), borderColor: '#ff9900', backgroundColor: 'rgba(255,153,0,.10)', fill: true, tension: .3, pointRadius: 3 },
        ] },
        options: {
            responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
            plugins: { legend: { position: 'bottom', labels: { color: texte, boxWidth: 12 } },
                tooltip: { callbacks: { label: (c) => c.dataset.label + ' : ' + c.parsed.y.toLocaleString('fr-FR') + ' €' } } },
            scales: { x: { grid: { display: false }, ticks: { color: texte } },
                y: { grid: { color: grille }, ticks: { color: texte, callback: (v) => v.toLocaleString('fr-FR') + ' €' } } },
        },
    });
}

// ═══════ UTILS ═══════
function showSuccess(id) {
    toastSuccess('Enregistré', `L'opération a été effectuée avec succès.`);
    const m = document.getElementById(id);
    if (m) { m.style.display = 'block'; setTimeout(() => m.style.display = 'none', 3000); }
}

function downloadCSV(csv, name) {
    const blob = new Blob([csv], {type:'text/csv;charset=utf-8;'});
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
}

function openSellerAmp(code) {
    if (!code) return toastError('Code manquant', 'Aucun ASIN ou EAN pour ce produit.');
    window.open('https://sas.selleramp.com/sas/lookup?search_term=' + encodeURIComponent(code), '_blank');
}

function openSellerCentral(asin, ean) {
    if (!asin && ean) return window.open('https://sellercentral.amazon.fr/product-search/search?q=' + encodeURIComponent(ean), '_blank');
    if (!asin) return toastError('ASIN et EAN manquants', "Renseignez l'ASIN ou l'EAN de l'achat pour créer l'offre Amazon.");
    window.open('https://sellercentral.amazon.fr/abis/listing/syh/offer?_encoding=UTF8&mons_sel_best_mkid=amzn1.mp.o.A13V1IB3VIYZZH&ld=AMZUDP&coliid=&asin=' + encodeURIComponent(asin) + '&colid=&qid=&sr=#offer', '_blank');
}

function searchPrice(platform) {
    const ean = document.getElementById('ean')?.value.trim();
    if (!ean) return toastError('EAN manquant', 'Saisissez un EAN avant de rechercher.');
    const url = platform === 'amazon' ? `https://www.amazon.fr/s?k=${ean}` : `https://www.google.com/search?q=${ean}+prix`;
    window.open(url, '_blank');
}

// ═══════ DARK MODE ═══════
function toggleDarkMode() {
    document.body.classList.toggle('dark-theme');
    localStorage.setItem('darkMode', document.body.classList.contains('dark-theme'));
    updateDarkModeIcon();
}

function updateDarkModeIcon() {
    const btn = document.getElementById('dark-toggle');
    if (btn) btn.textContent = document.body.classList.contains('dark-theme') ? '☀️' : '🌙';
}

// ═══════ MOUVEMENTS DE STOCK ═══════
async function logMouvement(produitId, type, quantite, de, vers, raison, notes, infos) {
    // infos = { ean, nom } quand le produit vient d'être créé et n'est pas encore dans la liste locale
    const p = products.find(x => x.id === produitId) || infos;
    const mvt = {
        user_id: getEffectiveUserId(),
        produit_id: produitId,
        produit_ean: p?.ean || '',
        produit_nom: p?.nom || '',
        type: type,
        quantite: quantite,
        de_emplacement: de || '',
        vers_emplacement: vers || '',
        raison: raison || '',
        notes: notes || '',
    };
    const { error } = await sb.from('mouvements').insert([mvt]);
    if (error) console.warn('Erreur log mouvement:', error.message);
}

// ═══════ VENTES ═══════
function displayVentes() {
    const c = document.getElementById('ventes-container');
    if (!c) return;

    const q = (document.getElementById('ventes-search')?.value || '').trim().toLowerCase();
    const canal = document.getElementById('ventes-filter-canal')?.value || '';
    const dateFrom = document.getElementById('ventes-filter-from')?.value || '';
    const dateTo = document.getElementById('ventes-filter-to')?.value || '';

    const asinParProduit = new Map(products.map(p => [p.id, p.asin || '']));
    let list = [...ventes];
    if (q) list = list.filter(v => (v.produit_nom||'').toLowerCase().includes(q) || (v.produit_ean||'').includes(q) || (v.canal||'').toLowerCase().includes(q)
        || (asinParProduit.get(v.produit_id) || '').toLowerCase().includes(q) || String(v.amazon_order_id || '').toLowerCase().includes(q));
    if (canal) list = list.filter(v => v.canal === canal);
    if (ventesFiltreCout) list = list.filter(v => !(v.prix_achat_unitaire > 0));
    if (dateFrom) list = list.filter(v => v.date_vente >= dateFrom);
    if (dateTo) list = list.filter(v => v.date_vente <= dateTo);

    // Stats
    const totalCA = list.reduce((s, v) => s + (v.prix_total || 0), 0);
    const totalBenefice = list.reduce((s, v) => s + (v.benefice || 0), 0);
    const totalQte = list.reduce((s, v) => s + (v.quantite || 0), 0);
    const totalFrais = list.reduce((s, v) => s + (v.frais || 0), 0);
    const resume = document.getElementById('ventes-resume');
    if (resume) resume.innerHTML = `${list.length} ventes · ${totalQte} unités · ${fmtEur(totalCA)} de CA · <strong style="color:${totalBenefice >= 0 ? 'var(--success)' : 'var(--danger)'};">${totalBenefice >= 0 ? '+' : ''}${fmtEur(totalBenefice)}</strong> de bénéfice · ${fmtEur(totalFrais)} de frais · panier moyen ${fmtEur(list.length ? totalCA / list.length : 0)}`;
    const pastilles = document.getElementById('ventes-pastilles');
    if (pastilles) {
        // Compteurs calculés avec la recherche et les dates, hors filtre de canal
        let base = [...ventes];
        if (q) base = base.filter(v => (v.produit_nom||'').toLowerCase().includes(q) || (v.produit_ean||'').includes(q) || (v.canal||'').toLowerCase().includes(q)
            || (asinParProduit.get(v.produit_id) || '').toLowerCase().includes(q) || String(v.amazon_order_id || '').toLowerCase().includes(q));
        if (dateFrom) base = base.filter(v => v.date_vente >= dateFrom);
        if (dateTo) base = base.filter(v => v.date_vente <= dateTo);
        pastilles.innerHTML = [['', 'Tous'], ['Amazon FBA', 'Amazon FBA'], ['Amazon FBM', 'Amazon FBM'], ['Vinted', 'Vinted'], ['Leboncoin', 'Leboncoin'], ['Autre', 'Autre']]
            .map(([v, lib]) => [v, lib, v ? base.filter(x => x.canal === v).length : base.length])
            .filter(([v, , n]) => !v || n > 0 || v === canal)
            .map(([v, lib, n]) => `<button type="button" class="pastille" aria-pressed="${v === canal}" onclick="setVentesCanal('${v}')">${lib} · ${n}</button>`).join('');
        const nbSansCout = base.filter(v => !(v.prix_achat_unitaire > 0)).length;
        if (nbSansCout || ventesFiltreCout) pastilles.innerHTML += `<span class="pastilles-sep"></span><button type="button" class="pastille" aria-pressed="${ventesFiltreCout}" onclick="setVentesFiltreCout(${!ventesFiltreCout})">Sans prix d'achat · ${nbSansCout}</button>`;
    }

    if (!list.length) {
        c.innerHTML = '<div class="empty-state"><h3>Aucune vente</h3><p>Les ventes apparaîtront ici après chaque enregistrement.</p></div>';
        return;
    }
    const panneauCouts = (ventesFiltreCout && typeof panneauSaisieCouts === 'function') ? panneauSaisieCouts(list) : '';

    let h = panneauCouts + '<div class="products-table"><table class="achats-table ventes-table"><thead><tr><th>Date</th><th>Produit</th><th>Canal</th><th class="num">Qté</th><th class="num">Prix unit.</th><th class="num">Total</th><th class="num">Frais</th><th class="num">Bénéfice</th><th>Notes</th></tr></thead><tbody>';
    const cleVentes = [q, canal, dateFrom, dateTo, ventesFiltreCout].join('|');
    if (cleVentes !== ventesCleFiltres) { ventesCleFiltres = cleVentes; ventesPage = 1; }
    const VENTES_PAR_PAGE = 50, ventesPages = Math.max(1, Math.ceil(list.length / VENTES_PAR_PAGE));
    if (ventesPage > ventesPages) ventesPage = ventesPages;
    const ventesDebut = (ventesPage - 1) * VENTES_PAR_PAGE;
    list.slice(ventesDebut, ventesDebut + VENTES_PAR_PAGE).forEach(v => {
        const benef = v.benefice || 0;
        const asinVente = asinParProduit.get(v.produit_id) || '';
        const benefColor = benef > 0 ? 'var(--success)' : benef < 0 ? 'var(--danger)' : 'var(--text-secondary)';
        const dv = v.date_vente ? new Date(v.date_vente + 'T12:00:00').toLocaleDateString('fr-FR') : '-';
        h += `<tr onclick="openVenteDetail(${v.id})" title="Voir le détail du bénéfice">
            <td style="white-space:nowrap;">${dv}</td>
            <td class="c-prod"><div class="achat-nom">${escapeHtml(v.produit_nom || '-')}</div><div class="achat-codes"><span class="code-copiable">${boutonCopier(v.produit_ean, 'EAN')}<span class="code-lib">EAN</span><span>${escapeHtml(v.produit_ean || '-')}</span></span><span class="code-copiable">${boutonCopier(asinVente, 'ASIN')}<span class="code-lib">ASIN</span><span>${escapeHtml(asinVente || '-')}</span></span></div></td>
            <td><span class="pill ${String(v.canal || '').startsWith('Amazon') ? 'pill-info' : 'pill-neutre'}">${escapeHtml(v.canal || 'Autre')}</span> ${typeof badgePays === 'function' ? badgePays(v.marketplace) : ''}${!(v.prix_achat_unitaire > 0) ? '<div style="margin-top:4px;">' + badgeSansCout() + '</div>' : ''}</td>
            <td class="num" data-l="Qté"><strong>${v.quantite || 1}</strong></td>
            <td class="num" data-l="Prix unit.">${(v.prix_unitaire || 0).toFixed(2)}€</td>
            <td class="num" data-l="Total"><strong>${(v.prix_total || 0).toFixed(2)}€</strong></td>
            <td class="num" data-l="Frais">${(v.frais || 0).toFixed(2)}€</td>
            <td class="num" data-l="Bénéfice" style="font-weight:700;color:${benefColor};">${benef >= 0 ? '+' : ''}${benef.toFixed(2)}€</td>
            <td class="${v.notes ? '' : 'c-vide'}" style="font-size:12px;color:var(--text-2);text-align:left;">${escapeHtml(v.notes || '')}</td>
        </tr>`;
    });
    h += '</tbody></table></div>';
    if (ventesPages > 1) {
        h += `<div class="pagination-bar"><div class="pagination-info">${ventesDebut + 1}–${Math.min(ventesDebut + VENTES_PAR_PAGE, list.length)} sur ${list.length} ventes</div><div class="pagination-controls">
            <button class="page-btn" onclick="ventesPage = 1; displayVentes()" ${ventesPage === 1 ? 'disabled' : ''} aria-label="Première page">«</button>
            <button class="page-btn" onclick="ventesPage--; displayVentes()" ${ventesPage === 1 ? 'disabled' : ''} aria-label="Page précédente">‹</button>
            <span class="page-btn" style="cursor:default;border:none;">${ventesPage} / ${ventesPages}</span>
            <button class="page-btn" onclick="ventesPage++; displayVentes()" ${ventesPage === ventesPages ? 'disabled' : ''} aria-label="Page suivante">›</button>
            <button class="page-btn" onclick="ventesPage = ${ventesPages}; displayVentes()" ${ventesPage === ventesPages ? 'disabled' : ''} aria-label="Dernière page">»</button></div></div>`;
    }
    c.innerHTML = h;
}

let ventesFiltreCout = false;
function setVentesFiltreCout(v) { ventesFiltreCout = !!v; displayVentes(); }
function setVentesCanal(v) {
    const sel = document.getElementById('ventes-filter-canal');
    if (sel) sel.value = v;
    displayVentes();
}

async function exportVentes() {
    if (!ventes.length) return toastError('Aucune donnée', 'Aucune vente à exporter.');
    const rows = ventes.map(v => ({
        'Date': v.date_vente || '',
        'Produit': v.produit_nom || '',
        'EAN': v.produit_ean || '',
        'Canal': v.canal || '',
        'Quantité': v.quantite || 1,
        'Prix unitaire (€)': (v.prix_unitaire || 0).toFixed(2),
        'Total (€)': (v.prix_total || 0).toFixed(2),
        'Prix achat unit. (€)': (v.prix_achat_unitaire || 0).toFixed(2),
        'Frais (€)': (v.frais || 0).toFixed(2),
        'Bénéfice (€)': (v.benefice || 0).toFixed(2),
        'Notes': v.notes || '',
    }));
    if (typeof XLSX !== 'undefined') {
        const ws = XLSX.utils.json_to_sheet(rows);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'Ventes');
        XLSX.writeFile(wb, `stock-radar-ventes-${dateLocaleISO(new Date())}.xlsx`);
    } else {
        const csv = [Object.keys(rows[0]).join(';'), ...rows.map(r => Object.values(r).join(';'))].join('\n');
        const a = document.createElement('a');
        a.href = 'data:text/csv;charset=utf-8,' + encodeURIComponent(csv);
        a.download = `stock-radar-ventes-${dateLocaleISO(new Date())}.csv`;
        a.click();
    }
}

function displayMouvements() {
    const c = document.getElementById('mouvements-container');
    if (!c) return;
    
    if (!mouvements.length) {
        c.innerHTML = '<div class="empty-state"><h3>Aucun mouvement</h3><p>Les mouvements apparaîtront ici automatiquement.</p></div>';
        return;
    }

    const typeIcons = { 'entree': '📥', 'sortie': '📤', 'transfert': '🔄', 'ajustement': '⚙️', 'vente': '💰', 'reception': '✅' };
    const typeColors = { 'entree': '#27ae60', 'sortie': '#e74c3c', 'transfert': '#3498db', 'ajustement': '#f39c12', 'vente': '#9b59b6', 'reception': '#27352a' };
    
    let h = '<div class="products-table"><table><thead><tr><th>Date</th><th>Type</th><th>Produit</th><th>EAN</th><th>Qté</th><th>De</th><th>Vers</th><th>Raison</th></tr></thead><tbody>';
    
    mouvements.slice(0, 100).forEach(m => {
        const date = m.created_at ? new Date(m.created_at).toLocaleString('fr-FR', {day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'}) : '-';
        const icon = typeIcons[m.type] || '📋';
        const color = typeColors[m.type] || '#666';
        // Anciennes lignes enregistrées sans nom ni EAN : on les retrouve par la fiche produit
        const pm = (!m.produit_nom || !m.produit_ean) ? products.find(p => p.id === m.produit_id) : null;
        const nomM = m.produit_nom || pm?.nom || (m.produit_id ? 'Produit supprimé' : '-');
        const eanM = m.produit_ean || pm?.ean || '';
        h += `<tr>
            <td>${date}</td>
            <td><span style="color:${color};font-weight:700;">${icon} ${escapeHtml(m.type)}</span></td>
            <td><strong>${escapeHtml(nomM)}</strong></td>
            <td>${codeCopiable(eanM, 'EAN')}</td>
            <td style="font-weight:700;">${m.quantite||0}</td>
            <td>${escapeHtml(m.de_emplacement||'-')}</td>
            <td>${escapeHtml(m.vers_emplacement||'-')}</td>
            <td>${escapeHtml(m.raison||m.notes||'-')}</td>
        </tr>`;
    });
    c.innerHTML = h + '</tbody></table></div>';
}

// ═══════ STATUT WORKFLOW ═══════
const STATUTS = [
    { value: 'recu', label: '📦 Reçu', color: '#27352a' },
    { value: 'a_controler', label: '🔍 À contrôler', color: '#e67e22' },
    { value: 'a_etiqueter', label: '🏷️ À étiqueter', color: '#f39c12' },
    { value: 'a_expedier', label: '📮 À expédier', color: '#3498db' },
    { value: 'envoye', label: '🚀 Envoyé', color: '#2ecc71' },
    { value: 'termine', label: '✅ Terminé', color: '#27ae60' },
];

function getStatutBadge(statut) {
    const s = STATUTS.find(x => x.value === statut) || STATUTS[0];
    return `<span style="background:${s.color};color:white;padding:2px 8px;border-radius:10px;font-size:11px;font-weight:600;">${s.label}</span>`;
}

async function changeStatut(productId, newStatut) {
    const p = products.find(x => x.id === productId);
    if (!p) return;
    const oldStatut = p.statut || 'recu';
    await sb.from('produits').update({ statut: newStatut }).eq('id', productId);
    await logMouvement(productId, 'ajustement', 0, '', '', `Statut: ${oldStatut} → ${newStatut}`, '');
    await loadProducts();
}

// ═══════ EMPLACEMENT ═══════
async function changeEmplacement(productId, newEmplacement) {
    const p = products.find(x => x.id === productId);
    if (!p) return;
    const oldEmpl = p.emplacement || '';
    await sb.from('produits').update({ emplacement: newEmplacement }).eq('id', productId);
    if (oldEmpl !== newEmplacement) {
        await logMouvement(productId, 'transfert', p.quantite||0, oldEmpl || 'non défini', newEmplacement || 'non défini', 'Changement emplacement', '');
    }
    await loadProducts();
}

// Mouvement de stock manuel (transfert de quantité entre emplacements)
let transfertProductId = null;
let transfertFrom = null;
let transfertTo = null;

function openTransfertModal(productId) {
    const p = products.find(x => x.id === productId);
    if (!p) return;
    transfertProductId = productId;
    transfertFrom = null;
    transfertTo = null;

    // Product info
    document.getElementById('transfert-product-info').innerHTML = 
        `<strong>${escapeHtml(p.nom)}</strong><br>
        <span style="color:var(--text-secondary);">Stock total : <strong>${p.quantite||0}</strong> · Entrepôt: ${p.qte_entrepot||0} · FBA: ${p.qte_fba||0} · FBM: ${p.qte_fbm||0}</span>`;

    // Set quantities on FROM buttons
    document.getElementById('tf-from-entrepot').textContent = (p.qte_entrepot||0) + ' u.';
    document.getElementById('tf-from-fba').textContent = (p.qte_fba||0) + ' u.';
    document.getElementById('tf-from-fbm').textContent = (p.qte_fbm||0) + ' u.';

    // Reset selections
    document.querySelectorAll('#transfert-from-btns .transfert-loc-btn').forEach(b => {
        b.classList.remove('selected', 'disabled');
        const loc = b.dataset.loc;
        const qty = loc === 'entrepot' ? (p.qte_entrepot||0) : loc === 'fba' ? (p.qte_fba||0) : (p.qte_fbm||0);
        if (qty === 0) b.classList.add('disabled');
    });
    document.querySelectorAll('#transfert-to-btns .transfert-loc-btn').forEach(b => {
        b.classList.remove('selected', 'disabled');
    });

    document.getElementById('transfert-qte').value = 1;
    document.getElementById('transfert-summary').style.display = 'none';
    document.getElementById('transfert-confirm-btn').disabled = true;
    document.getElementById('transfert-confirm-btn').style.opacity = '0.5';
    document.getElementById('transfert-modal').style.display = 'block';
}

function closeTransfertModal() {
    document.getElementById('transfert-modal').style.display = 'none';
    transfertProductId = null;
}

function selectTransfertFrom(loc) {
    transfertFrom = loc;
    document.querySelectorAll('#transfert-from-btns .transfert-loc-btn').forEach(b => {
        b.classList.toggle('selected', b.dataset.loc === loc);
    });
    // Disable same location in TO
    document.querySelectorAll('#transfert-to-btns .transfert-loc-btn').forEach(b => {
        b.classList.remove('selected', 'disabled');
        if (b.dataset.loc === loc) b.classList.add('disabled');
    });
    transfertTo = null;
    // Set max quantity
    const p = products.find(x => x.id === transfertProductId);
    if (p) {
        const champs = { entrepot: 'qte_entrepot', fba: 'qte_fba', fbm: 'qte_fbm' };
        const max = p[champs[loc]] || 0;
        document.getElementById('transfert-qte').max = max;
        document.getElementById('transfert-qte').value = Math.min(parseInt(document.getElementById('transfert-qte').value)||1, max);
    }
    updateTransfertSummary();
}

function selectTransfertTo(loc) {
    if (loc === transfertFrom) return;
    transfertTo = loc;
    document.querySelectorAll('#transfert-to-btns .transfert-loc-btn').forEach(b => {
        b.classList.toggle('selected', b.dataset.loc === loc);
    });
    updateTransfertSummary();
}

function adjustTransfertQte(delta) {
    const input = document.getElementById('transfert-qte');
    const newVal = Math.max(1, (parseInt(input.value)||1) + delta);
    const max = parseInt(input.max) || 999;
    input.value = Math.min(newVal, max);
    updateTransfertSummary();
}

function setTransfertQteMax() {
    const input = document.getElementById('transfert-qte');
    input.value = input.max || 1;
    updateTransfertSummary();
}

function updateTransfertSummary() {
    const summary = document.getElementById('transfert-summary');
    const btn = document.getElementById('transfert-confirm-btn');
    const qte = parseInt(document.getElementById('transfert-qte').value) || 0;
    const labels = { entrepot: '🏭 Entrepôt', fba: '📦 FBA', fbm: '🏠 FBM' };

    if (transfertFrom && transfertTo && qte > 0) {
        summary.innerHTML = `${labels[transfertFrom]} → <strong>${qte}</strong> unité${qte > 1 ? 's' : ''} → ${labels[transfertTo]}`;
        summary.style.display = 'block';
        btn.disabled = false;
        btn.style.opacity = '1';
    } else {
        summary.style.display = 'none';
        btn.disabled = true;
        btn.style.opacity = '0.5';
    }
}

// Listen to qte input changes
document.getElementById('transfert-qte')?.addEventListener('input', updateTransfertSummary);

async function confirmTransfert() {
    if (!transfertProductId || !transfertFrom || !transfertTo) return;
    const p = products.find(x => x.id === transfertProductId);
    if (!p) return;

    const qte = parseInt(document.getElementById('transfert-qte').value) || 0;
    if (qte <= 0) return;

    const champs = { entrepot: 'qte_entrepot', fba: 'qte_fba', fbm: 'qte_fbm' };
    const qteDe = p[champs[transfertFrom]] || 0;
    if (qte > qteDe) return toastError('Stock insuffisant', `Stock insuffisant en ${transfertFrom} (${qteDe} disponible)`);

    const newFrom = qteDe - qte;
    const newTo = (p[champs[transfertTo]] || 0) + qte;

    const update = {};
    update[champs[transfertFrom]] = newFrom;
    update[champs[transfertTo]] = newTo;
    
    // Recalculer quantite totale
    const allQtes = { qte_entrepot: p.qte_entrepot ?? 0, qte_fba: p.qte_fba ?? 0, qte_fbm: p.qte_fbm ?? 0 };
    allQtes[champs[transfertFrom]] = newFrom;
    allQtes[champs[transfertTo]] = newTo;
    update.quantite = allQtes.qte_entrepot + allQtes.qte_fba + allQtes.qte_fbm;

    const { error } = await sb.from('produits').update(update).eq('id', transfertProductId);
    if (error) return toastError('Erreur', error.message);

    await logMouvement(transfertProductId, 'transfert', qte, transfertFrom, transfertTo, 'Transfert manuel', '');
    closeTransfertModal();
    await loadProducts();
}

// ═══════ TRANSFERT EN LOT ═══════
let bulkSelectedIds = [];
let bulkTransfertEnCours = false;
const BULK_LABELS = { entrepot: '🏭 Entrepôt', fba: '📦 FBA', fbm: '🏠 FBM' };
const BULK_CHAMPS = { entrepot: 'qte_entrepot', fba: 'qte_fba', fbm: 'qte_fbm' };

function toggleAllStock(checked) {
    document.querySelectorAll('.stock-check').forEach(cb => cb.checked = checked);
    updateStockSelection();
}

function updateStockSelection() {
    const n = document.querySelectorAll('.stock-check:checked').length;
    const bar = document.getElementById('stock-selection-bar');
    if (bar) bar.style.display = n > 0 ? 'flex' : 'none';
    const c = document.getElementById('stock-selected-count');
    if (c) c.textContent = n > 0 ? `${n} produit${n > 1 ? 's' : ''} sélectionné${n > 1 ? 's' : ''}` : '';
}

function openBulkTransfert() {
    bulkSelectedIds = [...document.querySelectorAll('.stock-check:checked')].map(cb => parseInt(cb.dataset.id));
    if (!bulkSelectedIds.length) return toastError('Sélection vide', 'Cochez au moins un produit dans le tableau.');
    document.getElementById('bulk-from').value = 'entrepot';
    document.getElementById('bulk-to').value = 'fba';
    document.getElementById('bulk-fba-attente').checked = false;
    renderBulkTransfertList();
    document.getElementById('bulk-transfert-modal').style.display = 'block';
}

function closeBulkTransfert() {
    document.getElementById('bulk-transfert-modal').style.display = 'none';
}

function renderBulkTransfertList() {
    const from = document.getElementById('bulk-from').value;
    const to = document.getElementById('bulk-to').value;
    const c = document.getElementById('bulk-transfert-list');
    const attWrap = document.getElementById('bulk-fba-attente-wrap');
    if (attWrap) attWrap.style.display = to === 'fba' ? 'block' : 'none';

    if (from === to) {
        c.innerHTML = '<p style="color:#e74c3c;font-weight:600;text-align:center;">Choisissez deux emplacements différents.</p>';
        updateBulkSummary();
        return;
    }

    let rows = '';
    bulkSelectedIds.forEach(id => {
        const p = products.find(x => x.id === id);
        if (!p) return;
        const max = p[BULK_CHAMPS[from]] || 0;
        rows += `<tr style="${max === 0 ? 'opacity:0.45;' : ''}">
            <td><strong>${escapeHtml(p.nom)}</strong><br><span style="font-size:11px;color:var(--text-secondary);">${codeCopiable(p.ean, 'EAN')}</span></td>
            <td style="text-align:center;font-weight:700;">${max}</td>
            <td style="text-align:center;"><input type="number" class="bulk-qty" data-id="${p.id}" min="0" max="${max}" value="${max}" ${max === 0 ? 'disabled' : ''} style="width:70px;padding:6px;text-align:center;font-weight:700;border:2px solid var(--input-border);border-radius:8px;background:var(--input-bg);color:var(--text-color);" oninput="updateBulkSummary()"></td>
        </tr>`;
    });
    c.innerHTML = `<div class="products-table" style="max-height:320px;overflow-y:auto;"><table><thead><tr><th>Produit</th><th>Dispo ${BULK_LABELS[from]}</th><th>À transférer</th></tr></thead><tbody>${rows}</tbody></table></div>`;
    updateBulkSummary();
}

function bulkToutMax() {
    document.querySelectorAll('.bulk-qty').forEach(i => { if (!i.disabled) i.value = i.max; });
    updateBulkSummary();
}

function bulkToutZero() {
    document.querySelectorAll('.bulk-qty').forEach(i => { if (!i.disabled) i.value = 0; });
    updateBulkSummary();
}

function updateBulkSummary() {
    const from = document.getElementById('bulk-from').value;
    const to = document.getElementById('bulk-to').value;
    let total = 0, nb = 0;
    document.querySelectorAll('.bulk-qty').forEach(i => {
        const q = parseInt(i.value) || 0;
        if (q > 0) { total += q; nb++; }
    });
    const s = document.getElementById('bulk-summary');
    const btn = document.getElementById('bulk-confirm-btn');
    const ok = total > 0 && from !== to;
    if (s) s.innerHTML = ok ? `${BULK_LABELS[from]} → <strong>${total}</strong> unité${total > 1 ? 's' : ''} (${nb} produit${nb > 1 ? 's' : ''}) → ${BULK_LABELS[to]}` : '';
    if (btn) { btn.disabled = !ok; btn.style.opacity = ok ? '1' : '0.5'; }
}

async function confirmBulkTransfert() {
    if (bulkTransfertEnCours) return;
    const from = document.getElementById('bulk-from').value;
    const to = document.getElementById('bulk-to').value;
    if (from === to) return;
    const marquerAttente = to === 'fba' && document.getElementById('bulk-fba-attente')?.checked;

    const lignes = [...document.querySelectorAll('.bulk-qty')]
        .map(i => ({ id: parseInt(i.dataset.id), qte: Math.min(parseInt(i.value) || 0, parseInt(i.max) || 0) }))
        .filter(l => l.qte > 0);
    if (!lignes.length) return toastError('Rien à transférer', 'Toutes les quantités sont à zéro.');

    bulkTransfertEnCours = true;
    const btn = document.getElementById('bulk-confirm-btn');
    if (btn) { btn.disabled = true; btn.style.opacity = '0.6'; }

    try {
        let ok = 0, erreurs = 0, i = 0;
        for (const l of lignes) {
            i++;
            if (btn) btn.innerHTML = `⏳ Transfert… ${i} / ${lignes.length}`;
            const p = products.find(x => x.id === l.id);
            if (!p) continue;
            const dispo = p[BULK_CHAMPS[from]] || 0;
            const q = Math.min(l.qte, dispo);
            if (q <= 0) continue;

            const update = {};
            update[BULK_CHAMPS[from]] = dispo - q;
            update[BULK_CHAMPS[to]] = (p[BULK_CHAMPS[to]] || 0) + q;
            if (marquerAttente) update.fba_attente = true;

            const { error } = await sb.from('produits').update(update).eq('id', p.id);
            if (error) { erreurs++; console.warn('Transfert lot:', error.message); continue; }
            p[BULK_CHAMPS[from]] = update[BULK_CHAMPS[from]];
            p[BULK_CHAMPS[to]] = update[BULK_CHAMPS[to]];
            await logMouvement(p.id, 'transfert', q, from, to, 'Transfert en lot', '');
            ok++;
        }
        closeBulkTransfert();
        toastSuccess('Transfert terminé', `${ok} produit${ok > 1 ? 's' : ''} transféré${ok > 1 ? 's' : ''} ${BULK_LABELS[from]} → ${BULK_LABELS[to]}` + (erreurs ? ` · ${erreurs} erreur(s)` : ''));
        await loadProducts();
        updateDashboard();
    } finally {
        bulkTransfertEnCours = false;
        if (btn) { btn.disabled = false; btn.style.opacity = '1'; btn.innerHTML = '✅ Transférer'; }
    }
}

// ═══════ FOURNITURES & FRAIS ═══════
let fournitures = [];

async function loadFournitures() {
    const data = await chargerTable('fournitures', 'date_achat', false, 'fournitures');
    fournitures = data || [];
    displayFournitures();
    updateFournituresSelect();
}

function updateFournituresSelect() {
    const sel = document.getElementById('four-fournisseur');
    if (!sel) return;
    const cur = sel.value;
    sel.innerHTML = '<option value="">--</option>';
    fournisseurs.forEach(f => sel.innerHTML += `<option value="${f.id}">${escapeHtml(f.nom)}</option>`);
    sel.value = cur;
}

function toggleFournitureForm() {
    const section = document.getElementById('fourniture-form-section');
    if (section.style.display === 'none' || !section.style.display) {
        document.getElementById('fourniture-form').reset();
        document.getElementById('four-date').value = dateLocaleISO(new Date());
        editingFournitureId = null;
        const btn = document.querySelector('#fourniture-form .submit-button');
        if (btn) btn.innerHTML = '💾 Enregistrer';
        section.style.display = 'block';
    } else {
        section.style.display = 'none';
    }
}

let editingFournitureId = null;

function editFourniture(id) {
    const f = fournitures.find(x => x.id === id);
    if (!f) return;
    editingFournitureId = id;
    document.getElementById('four-nom').value = f.nom || '';
    document.getElementById('four-categorie').value = f.categorie || '';
    document.getElementById('four-fournisseur').value = f.fournisseur_id || '';
    document.getElementById('four-qte').value = f.quantite || 1;
    document.getElementById('four-prix-ht').value = f.prix_ht || '';
    document.getElementById('four-prix-ttc').value = f.prix_ttc || '';
    document.getElementById('four-date').value = f.date_achat ? f.date_achat.split('T')[0] : '';
    document.getElementById('four-recurrent').value = f.recurrent || '';
    document.getElementById('four-notes').value = f.notes || '';
    const btn = document.querySelector('#fourniture-form .submit-button');
    if (btn) btn.innerHTML = '💾 Modifier';
    document.getElementById('fourniture-form-section').style.display = 'block';
    document.getElementById('fourniture-form-section').scrollIntoView({ behavior: 'smooth' });
}

document.getElementById('fourniture-form')?.addEventListener('submit', async function(e) {
    e.preventDefault();
    const fId = document.getElementById('four-fournisseur').value;
    const fObj = fournisseurs.find(f => f.id == fId);
    const f = {
        nom: document.getElementById('four-nom').value.trim(),
        categorie: document.getElementById('four-categorie').value,
        fournisseur_id: fId ? parseInt(fId) : null,
        fournisseur_nom: fObj ? fObj.nom : '',
        quantite: parseInt(document.getElementById('four-qte').value) || 1,
        prix_ht: parseFloat(document.getElementById('four-prix-ht').value) || 0,
        prix_ttc: parseFloat(document.getElementById('four-prix-ttc').value) || 0,
        date_achat: document.getElementById('four-date').value || dateLocaleISO(new Date()),
        recurrent: document.getElementById('four-recurrent').value,
        notes: document.getElementById('four-notes').value.trim(),
    };
    if (!f.nom) return toastError('Champ requis', 'La désignation est obligatoire.');
    f.user_id = getEffectiveUserId();

    if (editingFournitureId) {
        const { error } = await sb.from('fournitures').update(f).eq('id', editingFournitureId);
        if (error) return toastError('Erreur', error.message);
    } else {
        const { error } = await sb.from('fournitures').insert([f]);
        if (error) return toastError('Erreur', error.message);
    }
    editingFournitureId = null;
    this.reset();
    document.getElementById('fourniture-form-section').style.display = 'none';
    await loadFournitures();
});

async function deleteFourniture(id) {
    if (!await srConfirm('Supprimer cette fourniture ?', 'Supprimer', true)) return;
    await sb.from('fournitures').delete().eq('id', id);
    await loadFournitures();
    toastSuccess('Fourniture supprimée');
}

function displayFournitures() {
    const c = document.getElementById('fournitures-container');
    if (!c) return;

    const el = (id, v) => { const e = document.getElementById(id); if (e) e.textContent = v; };
    el('four-total', fournitures.length);
    el('four-montant', fournitures.reduce((s, f) => s + ((f.prix_ttc || 0) * (f.quantite || 1)), 0).toFixed(2) + '€');
    const now = new Date();
    const moisCourant = fournitures.filter(f => {
        if (!f.date_achat) return false;
        const d = new Date(f.date_achat);
        return d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear();
    });
    el('four-mois', moisCourant.reduce((s, f) => s + ((f.prix_ttc || 0) * (f.quantite || 1)), 0).toFixed(2) + '€');

    if (!fournitures.length) { c.innerHTML = '<div class="empty-state"><h3>Aucune fourniture</h3><p>Ajoutez vos frais d\'emballage, d\'expédition et consommables.</p></div>'; return; }

    let h = '<div class="products-table"><table><thead><tr><th>Date</th><th>Désignation</th><th>Catégorie</th><th>Fournisseur</th><th>Qté</th><th>Prix HT</th><th>Prix TTC</th><th>Total TTC</th><th>Actions</th></tr></thead><tbody>';
    fournitures.forEach(f => {
        const d = f.date_achat ? new Date(f.date_achat).toLocaleDateString('fr-FR') : '-';
        const catBadge = f.categorie ? `<span style="background:var(--filter-bg);padding:2px 8px;border-radius:8px;font-size:11px;">${escapeHtml(f.categorie)}</span>` : '-';
        const total = ((f.prix_ttc || 0) * (f.quantite || 1)).toFixed(2);
        const recBadge = f.recurrent ? ` <span style="background:#3498db;color:white;padding:1px 6px;border-radius:6px;font-size:10px;">🔄 ${f.recurrent}</span>` : '';
        h += `<tr style="cursor:pointer" onclick="editFourniture(${f.id})">
            <td>${d}</td>
            <td><strong>${escapeHtml(f.nom)}</strong>${recBadge}</td>
            <td>${catBadge}</td>
            <td>${escapeHtml(f.fournisseur_nom||'-')}</td>
            <td>${f.quantite||1}</td>
            <td>${(f.prix_ht||0).toFixed(2)}€</td>
            <td>${(f.prix_ttc||0).toFixed(2)}€</td>
            <td><strong>${total}€</strong></td>
            <td onclick="event.stopPropagation()"><button class="btn-small btn-delete" onclick="deleteFourniture(${f.id})">🗑️</button></td>
        </tr>`;
    });
    c.innerHTML = h + '</tbody></table></div>';
}

// ═══════ ALERTES STOCK BAS ═══════
function displayAlertes() {
    const c = document.getElementById('alertes-container');
    if (!c) return;
    
    const enStock = products.filter(p => !p.vendu && !p.invendable);
    const avecSeuil = enStock.filter(p => (p.seuil_stock || 0) > 0);
    const critiques = avecSeuil.filter(p => (p.quantite || 0) === 0);
    const basses = avecSeuil.filter(p => (p.quantite || 0) > 0 && (p.quantite || 0) <= (p.seuil_stock || 0));
    const ok = avecSeuil.filter(p => (p.quantite || 0) > (p.seuil_stock || 0));
    const sansSeuil = enStock.filter(p => !(p.seuil_stock > 0));

    const el = (id, v) => { const e = document.getElementById(id); if (e) e.textContent = v; };
    el('alertes-critiques', critiques.length);
    el('alertes-basses', basses.length);
    el('alertes-ok', ok.length);
    el('alertes-sans-seuil', sansSeuil.length);

    const alertes = [...critiques, ...basses].sort((a, b) => (a.quantite || 0) - (b.quantite || 0));
    
    if (!alertes.length) {
        c.innerHTML = '<div class="empty-state"><h3>✅ Aucune alerte</h3><p>Tous les produits avec seuil sont en stock suffisant.<br>Configurez des seuils depuis la fiche produit ou le bouton "Configurer seuils en lot".</p></div>';
        return;
    }

    let h = '<div class="products-table"><table><thead><tr><th>Produit</th><th>EAN</th><th>Stock actuel</th><th>Seuil min</th><th>Écart</th><th>Statut</th><th>Action</th></tr></thead><tbody>';
    
    alertes.forEach(p => {
        const ecart = (p.quantite || 0) - (p.seuil_stock || 0);
        const isCritique = (p.quantite || 0) === 0;
        const badge = isCritique ? '<span class="alert-critique">🔴 Rupture</span>' : '<span class="alert-bas">🟠 Stock bas</span>';
        
        h += `<tr style="cursor:pointer" onclick="openProductModal(${p.id})">
            <td><strong>${escapeHtml(p.nom||'')}</strong></td>
            <td>${codeCopiable(p.ean, 'EAN')}</td>
            <td style="font-weight:700;color:${isCritique ? '#e74c3c' : '#f39c12'};">${p.quantite || 0}</td>
            <td>${p.seuil_stock || 0}</td>
            <td style="font-weight:700;color:#e74c3c;">${ecart}</td>
            <td>${badge}</td>
            <td onclick="event.stopPropagation()">
                <button class="btn-small" style="background:#3498db;color:white;padding:5px 10px;border-radius:6px;" onclick="modifierSeuil(${p.id})">⚙️</button>
            </td>
        </tr>`;
    });
    c.innerHTML = h + '</tbody></table></div>';
}

async function modifierSeuil(productId) {
    const p = products.find(x => x.id === productId);
    if (!p) return;
    const seuil = prompt(`Seuil minimum pour "${p.nom}" (stock actuel: ${p.quantite}) :`, p.seuil_stock || 0);
    if (seuil === null) return;
    const val = parseInt(seuil) || 0;
    const { error } = await sb.from('produits').update({ seuil_stock: val }).eq('id', productId);
    if (error) return toastError('Erreur', error.message);
    await loadProducts();
    displayAlertes();
}

async function configurerSeuilsEnLot() {
    const seuil = prompt('Définir un seuil minimum pour TOUS les produits qui n\'en ont pas encore :', '2');
    if (seuil === null) return;
    const val = parseInt(seuil) || 0;
    if (val <= 0) return;
    
    const sansSeuil = products.filter(p => !p.vendu && !p.invendable && !(p.seuil_stock > 0));
    if (!sansSeuil.length) return toastInfo('Déjà configuré', 'Tous les produits ont déjà un seuil.');
    
    if (!await srConfirm(`Mettre le seuil à ${val} pour ${sansSeuil.length} produits ?`, 'Configurer les seuils')) return;
    
    for (const p of sansSeuil) {
        await sb.from('produits').update({ seuil_stock: val }).eq('id', p.id);
    }
    toastSuccess('Seuil configuré', `Seuil de ${val} appliqué à ${sansSeuil.length} produits.`);
    await loadProducts();
    displayAlertes();
}

// ═══════ INVENTAIRE / COMPTAGE ═══════
let inventaireData = []; // { id, ean, nom, theorique, compte, ecart }
let inventaireActif = false;
let invCodeReader = null;
let inventaireFilter = 'all';

async function startInventaire() {
    if (inventaireActif && !await srConfirm('Un inventaire est déjà en cours.\nRecommencer et perdre les comptages en cours ?', 'Recommencer')) return;
    
    const enStock = products.filter(p => !p.vendu && !p.invendable);
    // Un même EAN peut exister sur plusieurs fiches : il faut le savoir au moment du scan,
    // sinon tout le comptage part sur la première fiche trouvée.
    const parEan = {};
    enStock.forEach(p => { const e = String(p.ean || '').trim(); if (e) parEan[e] = (parEan[e] || 0) + 1; });

    inventaireData = enStock.map(p => ({
        id: p.id,
        ean: p.ean || '',
        nom: p.nom || '',
        categorie: p.categorie || '',
        emplacement: p.emplacement || '',
        theorique: p.quantite || 0,
        theoriqueEntrepot: p.qte_entrepot || 0,
        horsSite: (p.qte_fba || 0) + (p.qte_fbm || 0),
        eanPartage: (parEan[String(p.ean || '').trim()] || 0) > 1,
        compte: null,
        ecart: null
    }));

    const partages = new Set(inventaireData.filter(i => i.eanPartage).map(i => i.ean));
    if (partages.size) {
        toastWarning('Codes en double', `${partages.size} EAN existent sur plusieurs fiches. Le scan vous demandera sur laquelle imputer le comptage.`);
    }
    
    inventaireActif = true;
    document.getElementById('inventaire-vide').style.display = 'none';
    document.getElementById('inventaire-mode').style.display = 'block';
    document.getElementById('btn-export-inventaire').style.display = 'inline-flex';
    displayInventaire();
}

function displayInventaire() {
    const c = document.getElementById('inventaire-container');
    if (!c) return;
    
    let list = inventaireData;
    if (inventaireFilter === 'ecarts') list = list.filter(i => i.compte !== null && i.ecart !== 0);
    else if (inventaireFilter === 'non-comptes') list = list.filter(i => i.compte === null);
    
    const comptes = inventaireData.filter(i => i.compte !== null).length;
    const ecarts = inventaireData.filter(i => i.compte !== null && i.ecart !== 0).length;
    const conformes = inventaireData.filter(i => i.compte !== null && i.ecart === 0).length;
    
    const el = (id, v) => { const e = document.getElementById(id); if (e) e.textContent = v; };
    el('inv-total-produits', inventaireData.length);
    el('inv-comptes', comptes);
    el('inv-ok', conformes);
    el('inv-ecarts', ecarts);
    const pInv = document.getElementById('inv-pastilles');
    if (pInv) pInv.innerHTML = [['all', 'Tous', inventaireData.length], ['non-comptes', 'Non comptés', inventaireData.length - comptes], ['ecarts', 'Écarts', ecarts]]
        .map(([v, lib, n]) => `<button type="button" class="pastille" aria-pressed="${v === inventaireFilter}" onclick="filterInventaire('${v}')">${lib} · ${n}</button>`).join('');
    
    if (!list.length) {
        c.innerHTML = '<div class="empty-state"><h3>Aucun produit dans ce filtre</h3></div>';
        return;
    }

    let h = '<div style="background:var(--card-bg);border-radius:12px;overflow:hidden;box-shadow:0 2px 10px rgba(0,0,0,0.08);">';
    h += '<div class="inv-row inv-entete" style="font-weight:700;background:var(--filter-bg);font-size:13px;"><div>EAN</div><div>Produit</div><div>Théorique</div><div>Compté</div><div>Écart</div><div>Statut</div></div>';
    
    list.forEach(item => {
        const ecartClass = item.compte === null ? '' : (item.ecart !== 0 ? 'ecart' : 'ok');
        const inputClass = item.compte === null ? '' : (item.ecart !== 0 ? 'ecart' : 'ok');
        const ecartText = item.compte === null ? '-' : (item.ecart > 0 ? `<span style="color:#27ae60;font-weight:700;">+${item.ecart}</span>` : item.ecart < 0 ? `<span style="color:#e74c3c;font-weight:700;">${item.ecart}</span>` : '<span style="color:#27ae60;">0</span>');
        const statusBadge = item.compte === null ? '<span style="color:var(--text-secondary);">❓</span>' : (item.ecart === 0 ? '<span class="alert-ok">✅</span>' : '<span class="alert-critique">⚠️</span>');
        
        h += `<div class="inv-row ${ecartClass}">
            <div class="inv-c-ean" style="font-size:12px;color:var(--text-secondary);">${codeCopiable(item.ean, 'EAN')}</div>
            <div class="inv-c-nom"><strong>${escapeHtml(item.nom)}</strong></div>
            <div class="inv-c-theo" style="font-weight:700;text-align:center;">${item.theorique}</div>
            <div class="inv-c-compte"><button type="button" class="inv-pm" onclick="invAjuster(${item.id}, -1)" aria-label="Retirer une unité">−</button><input type="number" inputmode="numeric" class="inv-input ${inputClass}" value="${item.compte !== null ? item.compte : ''}" min="0" placeholder="-" onchange="updateInventaireCount(${item.id}, this.value)" aria-label="Quantité comptée"><button type="button" class="inv-pm" onclick="invAjuster(${item.id}, 1)" aria-label="Ajouter une unité">+</button></div>
            <div class="inv-c-ecart" style="text-align:center;">${ecartText}</div>
            <div class="inv-c-statut" style="text-align:center;">${statusBadge}</div>
        </div>`;
    });
    
    c.innerHTML = h + '</div>';
}

function filterInventaire(filter) {
    inventaireFilter = filter;
    displayInventaire();
}

function updateInventaireCount(productId, value) {
    const item = inventaireData.find(i => i.id === productId);
    if (!item) return;
    
    if (value === '' || value === null) {
        item.compte = null;
        item.ecart = null;
    } else {
        item.compte = parseInt(value) || 0;
        item.ecart = item.compte - item.theorique;
    }
    displayInventaire();
}

// Boutons + / − du mode téléphone : part du compté, ou de 0 si pas encore compté
function invAjuster(productId, delta) {
    const item = inventaireData.find(i => i.id === productId);
    if (!item) return;
    updateInventaireCount(productId, Math.max(0, (item.compte ?? 0) + delta));
}

function inventaireScanEAN() {
    const input = document.getElementById('inv-scan-ean');
    const ean = input.value.trim();
    if (!ean) return;
    
    const correspondances = inventaireData.filter(i => i.ean === ean);
    const item = correspondances.length === 1 ? correspondances[0] : null;
    const feedback = document.getElementById('inv-scan-feedback');
    
    if (correspondances.length > 1) {
        // Avant : tout le comptage allait sur la première fiche, les autres restaient
        // non comptées et donc ignorées à la validation.
        playSound('doublon');
        if (feedback) {
            const detail = correspondances.map(i => `« ${escapeHtml(i.nom)} » (théorique ${i.theorique})`).join(' · ');
            feedback.innerHTML = `⚠️ ${correspondances.length} fiches partagent l'EAN ${escapeHtml(ean)} : ${detail}.<br>Saisissez la quantité à la main sur la bonne ligne.`;
            feedback.style.color = '#e67e22'; feedback.style.display = 'block';
        }
        inventaireFilter = 'all';
        displayInventaire();
    } else if (!item) {
        playSound('ko');
        if (feedback) { feedback.textContent = '❌ EAN non trouvé dans le stock : ' + ean; feedback.style.color = '#e74c3c'; feedback.style.display = 'block'; }
    } else {
        // Incrémenter le comptage
        if (item.compte === null) item.compte = 0;
        item.compte++;
        item.ecart = item.compte - item.theorique;
        
        playSound('ok');
        if (feedback) { feedback.textContent = `✅ ${item.nom} — compté : ${item.compte} / théorique : ${item.theorique}`; feedback.style.color = '#27ae60'; feedback.style.display = 'block'; }
        displayInventaire();
    }
    
    input.value = '';
    input.focus();
}

// Scanner inventaire
async function startInventaireScanner() {
    if (typeof ZXing === 'undefined') {
        toastError('Scanner non disponible', 'Vérifiez votre connexion internet.');
        return;
    }
    if (invCodeReader) return;           // un 2e clic créait un lecteur en double → comptage x2
    stopAllScanners('inventaire');
    try {
        invCodeReader = new ZXing.BrowserMultiFormatReader();
        const video = document.getElementById('inv-video');
        video.style.display = 'block';
        document.getElementById('inv-stop-scanner').style.display = 'inline-flex';
        const devices = await invCodeReader.listVideoInputDevices();
        const back = devices.find(d => d.label.toLowerCase().includes('back')) || devices[0];
        
        let cooldown = false;
        invCodeReader.decodeFromVideoDevice(back?.deviceId, 'inv-video', (result) => {
            if (result && !cooldown) {
                cooldown = true;
                setTimeout(() => { cooldown = false; }, 1500);
                document.getElementById('inv-scan-ean').value = result.getText();
                inventaireScanEAN();
            }
        });
    } catch (e) { stopInventaireScanner(); toastError('Erreur caméra', e.message); }
}

function stopInventaireScanner() {
    if (invCodeReader) { try { invCodeReader.reset(); } catch(e) {} invCodeReader = null; }
    const v = document.getElementById('inv-video'); if (v) v.style.display = 'none';
    const b = document.getElementById('inv-stop-scanner'); if (b) b.style.display = 'none';
}

async function validerInventaire() {
    stopInventaireScanner();
    const comptes = inventaireData.filter(i => i.compte !== null);
    if (!comptes.length) return toastError('Aucun comptage', 'Aucun produit compté.');

    // Le comptage physique fait foi : on ÉCRIT la valeur comptée, on n'ajoute plus
    // un écart calculé sur un instantané qui a pu vieillir pendant le comptage.
    const aAppliquer = [], conflits = [], impossibles = [], disparus = [];

    comptes.forEach(item => {
        const p = products.find(x => x.id === item.id);
        if (!p) { disparus.push(item); return; }

        const stockActuel = p.quantite || 0;
        const horsSite = (p.qte_fba || 0) + (p.qte_fbm || 0);
        const nouvelEntrepot = item.compte - horsSite;

        if (stockActuel !== item.theorique) {
            // Le stock a bougé depuis le début de l'inventaire (vente, réception, autre appareil)
            conflits.push({ item, p, stockActuel, nouvelEntrepot, horsSite });
            return;
        }
        if (nouvelEntrepot < 0) {
            // Le comptage est inférieur au stock déporté (FBA/FBM), qui n'est pas comptable en rayon.
            // Avant : Math.max(0, …) écrasait l'écart en silence tout en annonçant un ajustement.
            impossibles.push({ item, horsSite });
            return;
        }
        if (stockActuel === item.compte) return;   // rien à faire
        aAppliquer.push({ item, p, nouvelEntrepot, horsSite });
    });

    let messages = [];
    if (conflits.length) messages.push(`⚠️ ${conflits.length} produit(s) ont bougé depuis le début du comptage.`);
    if (impossibles.length) messages.push(`⚠️ ${impossibles.length} comptage(s) inférieurs au stock FBA/FBM, non applicables en entrepôt.`);
    if (disparus.length) messages.push(`⚠️ ${disparus.length} produit(s) ne sont plus dans la liste.`);

    const resume = `Résumé de l'inventaire :\n`
        + `• ${comptes.length} produits comptés\n`
        + `• ${comptes.length - aAppliquer.length - conflits.length - impossibles.length - disparus.length} déjà conformes\n`
        + `• ${aAppliquer.length} ajustement(s) à appliquer\n`
        + (messages.length ? `\n${messages.join('\n')}\nCes lignes ne seront PAS modifiées.\n` : '')
        + `\nLa quantité comptée remplacera la quantité en entrepôt. Le stock FBA/FBM n'est pas modifié.\n\nValider ?`;

    if (!aAppliquer.length && !conflits.length && !impossibles.length) {
        return toastSuccess('Inventaire conforme', 'Aucun écart : tous les comptages correspondent au stock.');
    }
    if (!await srConfirm(resume, `Valider l'inventaire`)) return;

    let ok = 0, echecs = 0;
    for (const a of aAppliquer) {
        const nouveauTotal = a.nouvelEntrepot + a.horsSite;
        const delta = nouveauTotal - (a.p.quantite || 0);
        const { error } = await sb.from('produits').update({
            qte_entrepot: a.nouvelEntrepot,
            quantite: nouveauTotal,
            vendu: nouveauTotal <= 0
        }).eq('id', a.item.id);
        if (error) { echecs++; console.warn('Inventaire, produit ' + a.item.id + ' :', error.message); continue; }
        await logMouvement(a.item.id, 'ajustement', Math.abs(delta),
            'inventaire', 'entrepot',
            `Inventaire: ${delta > 0 ? '+' : ''}${delta} (théo: ${a.item.theorique}, compté: ${a.item.compte})`,
            '');
        ok++;
    }

    // Message honnête : on n'annonce que ce qui a réellement été écrit
    const detailIgnore = [];
    if (conflits.length) detailIgnore.push(`${conflits.length} en conflit`);
    if (impossibles.length) detailIgnore.push(`${impossibles.length} non applicables`);
    if (disparus.length) detailIgnore.push(`${disparus.length} introuvables`);
    if (echecs) detailIgnore.push(`${echecs} en erreur`);

    if (ok) toastSuccess('Inventaire validé', `${ok} ajustement(s) appliqué(s)` + (detailIgnore.length ? ` · ignorés : ${detailIgnore.join(', ')}` : '') + '.');
    else toastWarning('Aucun ajustement appliqué', detailIgnore.join(', ') + '. Le comptage est conservé pour que vous puissiez le reprendre.');

    if (ok && !detailIgnore.length) {
        // Tout est passé : on peut clore l'inventaire
        inventaireActif = false;
        inventaireData = [];
        document.getElementById('inventaire-mode').style.display = 'none';
        document.getElementById('inventaire-vide').style.display = 'block';
        document.getElementById('btn-export-inventaire').style.display = 'none';
    } else {
        // Des lignes restent à traiter : on garde l'écran ouvert plutôt que de perdre le comptage
        aAppliquer.forEach(a => { if (a.item) { a.item.theorique = a.item.compte; a.item.ecart = 0; } });
    }
    await loadProducts();
    if (inventaireActif) displayInventaire();
}

async function annulerInventaire() {
    if (!await srConfirm('Annuler l\'inventaire en cours ?\nTous les comptages seront perdus.', 'Annuler l\'inventaire', true)) return;
    stopInventaireScanner();
    inventaireActif = false;
    inventaireData = [];
    document.getElementById('inventaire-mode').style.display = 'none';
    document.getElementById('inventaire-vide').style.display = 'block';
    document.getElementById('btn-export-inventaire').style.display = 'none';
}

function exportInventaire() {
    if (!inventaireData.length) return toastError('Aucun inventaire', 'Aucun inventaire en cours.');
    
    const data = inventaireData.map(i => ({
        'EAN': i.ean, 'Produit': i.nom, 'Catégorie': i.categorie,
        'Emplacement': i.emplacement,
        'Stock théorique': i.theorique,
        'Compté': i.compte !== null ? i.compte : 'Non compté',
        'Écart': i.ecart !== null ? i.ecart : '-',
        'Statut': i.compte === null ? 'Non compté' : (i.ecart === 0 ? 'Conforme' : 'ÉCART')
    }));
    
    const ws = XLSX.utils.json_to_sheet(data);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Inventaire');
    XLSX.writeFile(wb, `inventaire-${dateLocaleISO(new Date())}.xlsx`);
}

// ═══════ ADVANCED EXPORT ═══════
function exportAdvanced() {
    const type = document.getElementById('export-type').value;
    const format = document.getElementById('export-format').value;
    let data = [], fileName = 'export';

    switch(type) {
        case 'stock-all':
            data = products.filter(p => !p.vendu).map(p => formatProductExport(p));
            fileName = 'stock-complet';
            break;
        case 'stock-filtered':
            data = getFilteredStock().map(p => formatProductExport(p));
            fileName = 'stock-filtre';
            break;
        case 'stock-neuf':
            data = products.filter(p => !p.vendu && (p.etat_stock||'neuf') === 'neuf').map(p => formatProductExport(p));
            fileName = 'stock-neuf';
            break;
        case 'stock-occasion':
            data = products.filter(p => !p.vendu && p.etat_stock === 'occasion').map(p => formatProductExport(p));
            fileName = 'stock-occasion';
            break;
        case 'achats-all':
            data = achats.map(a => formatAchatExport(a));
            fileName = 'achats-complet';
            break;
        case 'achats-mois': {
            const now = new Date();
            const moisDebut = new Date(now.getFullYear(), now.getMonth(), 1);
            data = achats.filter(a => a.date_achat && new Date(a.date_achat) >= moisDebut).map(a => formatAchatExport(a));
            fileName = 'achats-mois-' + (now.getMonth()+1);
            break;
        }
        case 'fournisseurs':
            data = fournisseurs.map(f => ({
                'Nom': f.nom||'', 'Contact': f.contact||'', 'Email': f.email||'',
                'Téléphone': f.tel||'', 'Adresse': f.adresse||'', 'Notes': f.notes||''
            }));
            fileName = 'fournisseurs';
            break;
        case 'vendus':
            data = products.filter(p => p.vendu).map(p => ({
                ...formatProductExport(p),
                'Date vente': p.date_vente || '',
                'Prix vente réel': p.prix_vente_reel || 0,
                'Plateforme vente': p.plateforme_vente || '',
                'Bénéfice': ((p.prix_vente_reel||0) - (p.prix_achat||0)).toFixed(2)
            }));
            fileName = 'vendus';
            break;
        case 'marge': {
            const enStock = products.filter(p => !p.vendu && p.prix_achat > 0 && p.prix_revente > 0);
            data = enStock.map(p => {
                const marge = ((p.prix_revente - p.prix_achat) / p.prix_achat * 100);
                const roi = ((p.prix_revente - p.prix_achat) / p.prix_achat);
                const age = p.date_ajout ? Math.floor((Date.now() - new Date(p.date_ajout)) / 86400000) : 0;
                return {
                    'EAN': p.ean||'', 'Nom': p.nom||'', 'Catégorie': p.categorie||'',
                    'Prix Achat': p.prix_achat, 'Prix Revente': p.prix_revente,
                    'Marge €': (p.prix_revente - p.prix_achat).toFixed(2),
                    'Marge %': marge.toFixed(1) + '%',
                    'ROI': roi.toFixed(2),
                    'Qté': p.quantite||0,
                    'Valeur potentielle': ((p.prix_revente - p.prix_achat) * (p.quantite||0)).toFixed(2),
                    'Ancienneté (jours)': age,
                    'Risque': age > 60 ? 'ÉLEVÉ' : age > 30 ? 'MOYEN' : 'FAIBLE'
                };
            }).sort((a, b) => parseFloat(b['Marge %']) - parseFloat(a['Marge %']));
            fileName = 'rapport-marge';
            break;
        }
    }

    if (!data.length) return toastError('Aucune donnée', 'Aucune donnée à exporter.');

    const dateStr = dateLocaleISO(new Date());
    if (format === 'xlsx') {
        const ws = XLSX.utils.json_to_sheet(data);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, fileName);
        XLSX.writeFile(wb, `stock-radar-${fileName}-${dateStr}.xlsx`);
    } else {
        const headers = Object.keys(data[0]);
        let csv = '\uFEFF' + headers.join(';') + '\n';
        data.forEach(row => {
            csv += headers.map(h => `"${String(row[h] ?? '').replace(/"/g,'""')}"`).join(';') + '\n';
        });
        downloadCSV(csv, `stock-radar-${fileName}-${dateStr}.csv`);
    }
}

function formatProductExport(p) {
    const marge = (p.prix_achat > 0 && p.prix_revente > 0) ? ((p.prix_revente - p.prix_achat) / p.prix_achat * 100).toFixed(1) + '%' : '-';
    return {
        'Date': p.date_ajout ? new Date(p.date_ajout).toLocaleDateString('fr-FR') : '',
        'EAN': p.ean||'', 'Nom': p.nom||'', 'Catégorie': p.categorie||'',
        'État': p.etat||'', 'Type Stock': p.etat_stock||'',
        'Qté FBA': p.qte_fba||0, 'Qté FBM': p.qte_fbm||0, 'Qté Entrepôt': p.qte_entrepot||0,
        'Qté Total': p.quantite||0,
        'Prix Achat': (p.prix_achat||0).toFixed(2), 'Prix Revente': (p.prix_revente||0).toFixed(2),
        'Marge': marge,
        'Valeur': ((p.prix_revente||0) * (p.quantite||0)).toFixed(2),
        'Canaux': [p.amazon_fba?'FBA':'', p.amazon_fbm?'FBM':'', p.vinted?'Vinted':'', p.leboncoin?'LBC':''].filter(Boolean).join(', '),
        'Notes': p.notes||''
    };
}

function formatAchatExport(a) {
    return {
        'Date': a.date_achat ? new Date(a.date_achat).toLocaleDateString('fr-FR') : '',
        'EAN': a.ean||'', 'Nom': a.nom||'', 'Fournisseur': a.fournisseur_nom||'',
        'Quantité': a.quantite||1, 'Prix HT': (a.prix_ht||0).toFixed(2),
        'Prix TTC': (a.prix_ttc||0).toFixed(2),
        'Reçu': a.recu ? 'Oui' : (achatEstPartiel(a) ? `Partiel ${achatQteRecue(a)}/${a.quantite||1}` : 'Non'), 'Notes': a.notes||''
    };
}

// ═══════ BACKUP / RESTORE ═══════
// Les 7 tables sauvegardées. L'ordre d'insertion respecte les dépendances,
// l'ordre de suppression est son inverse.
const BACKUP_TABLES = ['fournisseurs', 'achats', 'produits', 'factures', 'fournitures', 'ventes', 'mouvements'];
const BACKUP_ORDRE_SUPPRESSION = ['ventes', 'fournitures', 'factures', 'mouvements', 'produits', 'achats', 'fournisseurs'];

// Nettoyeurs : transforment une ligne du fichier en ligne insérable pour le compte uid
const BACKUP_NETTOYEURS = {
    fournisseurs: uid => f => ({
        user_id: uid, nom: f.nom, contact: f.contact||'', email: f.email||'', tel: f.tel||'', adresse: f.adresse||'',
        site_web: f.site_web||'', siret: f.siret||'', tva_intra: f.tva_intra||'',
        conditions_paiement: f.conditions_paiement||'', delai_livraison: f.delai_livraison||'',
        moq: f.moq||0, franco: f.franco||0, categorie_fournisseur: f.categorie_fournisseur||'',
        notes: f.notes||''
    }),
    achats: uid => a => ({
        user_id: uid, ean: a.ean, asin: a.asin||'', nom: a.nom, categorie: a.categorie||'',
        fournisseur_nom: a.fournisseur_nom||'', prix_ht: a.prix_ht||0, prix_ttc: a.prix_ttc||0,
        quantite: a.quantite||1, recu: a.recu||false, notes: a.notes||'', date_achat: a.date_achat
    }),
    produits: uid => p => ({
        user_id: uid,
        ean: p.ean, asin: p.asin||'', nom: p.nom, categorie: p.categorie||'', etat: p.etat||'Neuf', etat_stock: p.etat_stock||'neuf',
        prix_achat: p.prix_achat||0, prix_revente: p.prix_revente||0,
        qte_fba: p.qte_fba ?? 0, qte_fbm: p.qte_fbm ?? 0, qte_entrepot: p.qte_entrepot ?? 0, quantite: p.quantite ?? 0,
        amazon_fba: p.amazon_fba ?? false, amazon_fbm: p.amazon_fbm ?? false,
        vinted: p.vinted||false, leboncoin: p.leboncoin||false,
        invendable: p.invendable||false, vendu: p.vendu||false,
        date_vente: p.date_vente||null, prix_vente_reel: p.prix_vente_reel||0,
        plateforme_vente: p.plateforme_vente||null,
        statut: p.statut||'recu', emplacement: p.emplacement||'',
        seuil_stock: p.seuil_stock ?? 0,
        fba_attente: p.fba_attente||false,
        photos: p.photos||[], notes: p.notes||'', date_ajout: p.date_ajout
    }),
    factures: uid => fa => ({
        user_id: uid,
        numero: fa.numero, fournisseur_id: null, fournisseur_nom: fa.fournisseur_nom||'',
        date_facture: fa.date_facture, date_echeance: fa.date_echeance,
        montant_ht: fa.montant_ht||0, montant_ttc: fa.montant_ttc||0,
        payee: fa.payee||false, date_paiement: fa.date_paiement||null, notes: fa.notes||''
    }),
    fournitures: uid => fo => ({
        user_id: uid,
        nom: fo.nom, categorie: fo.categorie||'', fournisseur_nom: fo.fournisseur_nom||'',
        quantite: fo.quantite||1, prix_ht: fo.prix_ht||0, prix_ttc: fo.prix_ttc||0,
        date_achat: fo.date_achat, recurrent: fo.recurrent||'', notes: fo.notes||''
    }),
    ventes: uid => v => ({
        user_id: uid, produit_id: null,
        produit_ean: v.produit_ean||'', produit_nom: v.produit_nom||'',
        canal: v.canal||'Autre', quantite: v.quantite||1,
        prix_unitaire: v.prix_unitaire||0, prix_total: v.prix_total||0,
        prix_achat_unitaire: v.prix_achat_unitaire||0,
        frais: v.frais||0, benefice: v.benefice||0,
        date_vente: v.date_vente||null, notes: v.notes||''
    }),
    mouvements: uid => m => ({
        user_id: uid, produit_id: null,
        produit_ean: m.produit_ean||'', produit_nom: m.produit_nom||'',
        type: m.type||'', quantite: m.quantite||0,
        de_emplacement: m.de_emplacement||'', vers_emplacement: m.vers_emplacement||'',
        raison: m.raison||'', notes: m.notes||'',
        created_at: m.created_at||new Date().toISOString()
    }),
};

// Lit une table ENTIÈRE depuis la base, par pages de 1000 (limite PostgREST).
// On ne se sert plus des tableaux affichés à l'écran : `mouvements` y est plafonné à 200.
async function lireTableComplete(table, uid) {
    const PAS = 1000;
    const lignes = [];
    for (let debut = 0; ; debut += PAS) {
        const { data, error } = await sb.from(table).select('*')
            .eq('user_id', uid)
            .order('id', { ascending: true })
            .range(debut, debut + PAS - 1);
        if (error) throw new Error(`Lecture de la table "${table}" : ${error.message}`);
        lignes.push(...(data || []));
        if (!data || data.length < PAS) break;
    }
    return lignes;
}

async function construireSnapshot(uid, email) {
    const snap = { version: 'stock-radar-v2', date: new Date().toISOString(), user_id: uid, user_email: email };
    for (const t of BACKUP_TABLES) snap[t] = await lireTableComplete(t, uid);
    return snap;
}

function telechargerJSON(obj, nomFichier) {
    const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = nomFichier;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 15000);
}

function backupNomCompte() {
    return isAdmin && viewingUserId !== currentUser?.id
        ? (allUsers.find(u => u.user_id === viewingUserId)?.email || viewingUserId)
        : currentUser?.email;
}

async function backupData() {
    // Bloquer le backup en mode admin "Tous les comptes" — données mélangées non fiables
    if (isAdmin && !viewingUserId) {
        toastError('Backup impossible', 'Sélectionnez un compte spécifique avant de lancer le backup.');
        return;
    }
    const uid = getEffectiveUserId();
    if (!uid) return toastError('Non connecté', 'Vous devez être connecté pour sauvegarder.');
    const email = backupNomCompte();

    try {
        toastInfo('Sauvegarde en cours', 'Lecture complète des données depuis la base…');
        const snap = await construireSnapshot(uid, email);
        const safeName = (email || 'compte').replace(/[^a-z0-9]/gi, '_').toLowerCase();
        telechargerJSON(snap, `stock-radar-backup-${safeName}-${dateLocaleISO(new Date())}.json`);
        const detail = BACKUP_TABLES.map(t => `${snap[t].length} ${t}`).join(' · ');
        toastSuccess('Sauvegarde téléchargée', detail);
    } catch (e) {
        toastError('Sauvegarde échouée', e.message + " — aucun fichier n'a été produit.");
        console.error(e);
    }
}

// Télécharge l'état actuel du compte AVANT toute restauration.
// Si ce filet échoue, la restauration est abandonnée : mieux vaut ne rien faire
// que de supprimer des données sans pouvoir les récupérer.
async function filetDeSecurite(uid, email) {
    toastInfo('Filet de sécurité', 'Téléchargement de vos données actuelles avant remplacement…');
    const snap = await construireSnapshot(uid, email);
    const safeName = (email || 'compte').replace(/[^a-z0-9]/gi, '_').toLowerCase();
    const horodatage = new Date().toISOString().replace(/[:.]/g, '-').split('T');
    telechargerJSON(snap, `AVANT-RESTAURATION-${safeName}-${horodatage[0]}-${horodatage[1].slice(0,8)}.json`);
    return snap;
}

// Décrit ce qu'un fichier de sauvegarde va remplacer, et ce qu'il va laisser intact
function analyserBackup(backup) {
    const presentes = BACKUP_TABLES.filter(t => Array.isArray(backup[t]));
    const absentes = BACKUP_TABLES.filter(t => !presentes.includes(t));
    const total = presentes.reduce((s, t) => s + backup[t].length, 0);
    return { presentes, absentes, total };
}

// Applique un objet backup (fichier manuel ou sauvegarde auto) sur le compte uid.
// Règle de sécurité : une table ABSENTE du fichier n'est ni supprimée ni touchée.
async function appliquerBackup(backup, uid) {
    const { presentes, absentes } = analyserBackup(backup);
    if (!presentes.length) {
        throw new Error("Ce fichier ne contient aucune table exploitable. Rien n'a été supprimé.");
    }

    // 1. Préparer toutes les lignes AVANT la moindre suppression :
    //    si le fichier est mal formé, on échoue sans avoir rien détruit.
    const aInserer = {};
    for (const t of presentes) {
        try {
            aInserer[t] = backup[t].map(BACKUP_NETTOYEURS[t](uid));
        } catch (e) {
            throw new Error(`Le fichier est illisible sur la table "${t}" (${e.message}). Rien n'a été supprimé.`);
        }
    }

    // 2. Supprimer, uniquement les tables présentes dans le fichier
    for (const t of BACKUP_ORDRE_SUPPRESSION) {
        if (!presentes.includes(t)) continue;
        const { error } = await sb.from(t).delete().eq('user_id', uid);
        if (error) throw new Error(`Échec de la suppression dans "${t}" : ${error.message}`);
    }

    // 3. Réinsérer par lots de 50, en contrôlant CHAQUE lot
    for (const t of BACKUP_TABLES) {
        if (!presentes.includes(t)) continue;
        const lignes = aInserer[t];
        for (let i = 0; i < lignes.length; i += 50) {
            const { error } = await sb.from(t).insert(lignes.slice(i, i + 50));
            if (error) {
                throw new Error(`Échec de l'insertion dans "${t}" (lignes ${i + 1} à ${Math.min(i + 50, lignes.length)}) : ${error.message}`);
            }
        }
    }

    return { presentes, absentes };
}

// Message de confirmation commun aux deux chemins de restauration
function messageRestauration(backup, entete) {
    const { presentes, absentes } = analyserBackup(backup);
    let msg = entete + '\n\nSERONT REMPLACÉES :\n'
        + presentes.map(t => `• ${backup[t].length} ${t}`).join('\n');
    if (absentes.length) {
        msg += '\n\nABSENTES DU FICHIER, donc CONSERVÉES telles quelles :\n'
            + absentes.map(t => `• ${t}`).join('\n');
    }
    const sansPhotos = Array.isArray(backup.produits) && backup.produits.length
        && !backup.produits.some(p => Array.isArray(p.photos) && p.photos.length);
    if (sansPhotos) msg += '\n\n⚠️ Ce fichier ne contient aucune photo produit.';
    msg += '\n\nUne copie de vos données actuelles sera téléchargée avant remplacement.';
    return msg;
}

// Exécute la restauration avec filet de sécurité + messages d'erreur exploitables
async function executerRestauration(backup, uid, email) {
    let filet = null;
    try {
        filet = await filetDeSecurite(uid, email);
    } catch (e) {
        toastError('Restauration annulée', 'Impossible de sauvegarder vos données actuelles (' + e.message + "). Rien n'a été modifié.");
        return false;
    }
    try {
        const { presentes, absentes } = await appliquerBackup(backup, uid);
        const resume = presentes.join(', ') + (absentes.length ? ` · conservées : ${absentes.join(', ')}` : '');
        toastSuccess('Restauration terminée', resume + ' — rechargement…');
        setTimeout(() => location.reload(), 1200);
        return true;
    } catch (e) {
        console.error(e);
        toastError('Restauration interrompue',
            e.message + ' — Vos données d\'avant restauration sont dans le fichier AVANT-RESTAURATION téléchargé il y a un instant. Rechargez-le pour revenir en arrière.');
        return false;
    }
}

async function restoreData(event) {
    const file = event.target.files[0];
    if (!file) return;

    try {
        if (!currentUser?.id) {
            return toastError('Non connecté', 'Vous devez être connecté pour effectuer une restauration.');
        }
        // Même règle que le backup : pas de restauration en mode "Tous les comptes",
        // sinon on écrirait sur le compte de l'admin en croyant viser celui affiché.
        if (isAdmin && !viewingUserId) {
            return toastError('Restauration impossible', 'Sélectionnez un compte spécifique avant de restaurer.');
        }
        const uid = getEffectiveUserId();
        const email = backupNomCompte();

        const text = await file.text();
        let backup;
        try { backup = JSON.parse(text); }
        catch { return toastError('Fichier illisible', "Ce fichier n'est pas un JSON valide."); }

        if (!backup.version || !String(backup.version).startsWith('stock-radar')) {
            return toastError('Fichier invalide', 'Format de sauvegarde non reconnu.');
        }

        const { presentes, total } = analyserBackup(backup);
        if (!presentes.length) {
            return toastError('Fichier vide', "Ce fichier ne contient aucune des 7 tables attendues. Rien n'a été modifié.");
        }

        if (backup.user_id && backup.user_id !== uid) {
            const qui = backup.user_email ? ` (${backup.user_email})` : '';
            if (!await srConfirm(`Ce fichier appartient à un autre compte${qui}.\n\nRestaurer quand même sur ${email || 'ce compte'} ?`, 'Compte différent', false)) return;
        }

        const entete = `Sauvegarde du ${backup.date ? new Date(backup.date).toLocaleString('fr-FR') : 'date inconnue'} — ${total} lignes.`;
        if (!await srConfirm(messageRestauration(backup, entete), 'Confirmer la restauration', true)) return;

        await executerRestauration(backup, uid, email);
    } catch (e) {
        toastError('Erreur restauration', e.message);
        console.error(e);
    } finally {
        // Toujours réinitialisé : sans ça, re-sélectionner le même fichier ne déclenche
        // plus l'événement 'change' et il ne se passe plus rien.
        event.target.value = '';
    }
}

// ═══════ SAUVEGARDES AUTOMATIQUES ═══════
let sauvegardesList = [];

async function loadSauvegardes() {
    const c = document.getElementById('sauvegardes-auto-container');
    if (!c) return;
    const uid = getEffectiveUserId();
    if (!uid) return;
    const { data, error } = await sb.from('sauvegardes')
        .select('id, created_at, taille_octets')
        .eq('user_id', uid)
        .order('created_at', { ascending: false })
        .limit(20);
    if (error) {
        c.innerHTML = '<p style="color:var(--text-secondary);font-size:13px;">⚠️ Sauvegardes automatiques non configurées. Exécutez <strong>migration-sauvegardes-auto.sql</strong> dans le SQL Editor de Supabase.</p>';
        return;
    }
    sauvegardesList = data || [];
    if (!sauvegardesList.length) {
        c.innerHTML = '<p style="color:var(--text-secondary);font-size:13px;">Aucune sauvegarde automatique pour le moment. La première sera créée cette nuit à 3h.</p>';
        return;
    }
    let h = '';
    sauvegardesList.forEach(s => {
        const d = new Date(s.created_at).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
        const ko = Math.max(1, Math.round((s.taille_octets || 0) / 1024));
        h += `<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 10px;background:var(--filter-bg);border-radius:8px;">
            <span style="font-size:13px;">🗓️ ${d} <span style="color:var(--text-secondary);">· ${ko} Ko</span></span>
            <span style="display:flex;gap:6px;">
                <button class="btn-small" style="background:#3498db;color:white;padding:4px 10px;border-radius:6px;" onclick="telechargerSauvegarde(${s.id})" title="Télécharger">⬇️</button>
                <button class="btn-small btn-delete" style="padding:4px 10px;border-radius:6px;" onclick="restaurerSauvegarde(${s.id})" title="Restaurer">🔄</button>
            </span>
        </div>`;
    });
    c.innerHTML = `<div style="display:grid;gap:6px;">${h}</div>`;
}

async function fetchSauvegarde(id) {
    const { data, error } = await sb.from('sauvegardes').select('donnees').eq('id', id).single();
    if (error || !data) { toastError('Erreur', error?.message || 'Sauvegarde introuvable.'); return null; }
    return data.donnees;
}

async function telechargerSauvegarde(id) {
    const donnees = await fetchSauvegarde(id);
    if (!donnees) return;
    const blob = new Blob([JSON.stringify(donnees, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `stock-radar-auto-${String(donnees.date || '').split('T')[0] || 'sauvegarde'}.json`;
    a.click();
}

async function restaurerSauvegarde(id) {
    if (isAdmin && !viewingUserId) {
        return toastError('Restauration impossible', 'Sélectionnez un compte spécifique avant de restaurer.');
    }
    const uid = getEffectiveUserId();
    if (!uid) return toastError('Non connecté', 'Vous devez être connecté pour restaurer.');
    const donnees = await fetchSauvegarde(id);
    if (!donnees) return;

    const { presentes } = analyserBackup(donnees);
    if (!presentes.length) {
        return toastError('Sauvegarde inexploitable', "Cette sauvegarde ne contient aucune des 7 tables attendues. Rien n'a été modifié.");
    }

    const s = sauvegardesList.find(x => x.id === id);
    const d = s ? new Date(s.created_at).toLocaleString('fr-FR') : '?';
    const entete = `Restaurer la sauvegarde automatique du ${d} ?`;
    if (!await srConfirm(messageRestauration(donnees, entete), 'Restaurer la sauvegarde', true)) return;

    await executerRestauration(donnees, uid, backupNomCompte());
}

// ═══════ AIDE ACCORDÉON ═══════
function toggleHelp(header) {
    const body = header.nextElementSibling;
    const isOpen = header.classList.contains('open');
    header.classList.toggle('open');
    body.classList.toggle('open');
}

// ═══════ QUICK SCAN (MOBILE) ═══════
let quickScanReader = null;
let quickScanLastEAN = '';
let quickScanCooldown = false;
let quickScanHistory = [];

function openQuickScan() {
    stopAllScanners('quick');            // sinon le scanner "Nouveau produit" continue de remplir le formulaire
    const overlay = document.getElementById('quick-scan-overlay');
    overlay.classList.add('active');
    document.getElementById('quick-scan-result').textContent = 'Démarrage de la caméra...';
    document.getElementById('quick-scan-result').className = 'quick-scan-result';
    quickScanLastEAN = '';
    quickScanHistory = [];               // sinon on retrouve les scans de la session précédente
    const hist = document.getElementById('quick-scan-history');
    if (hist) hist.innerHTML = '';
    startQuickScanner();
}

function closeQuickScan() {
    stopQuickScanner();
    document.getElementById('quick-scan-overlay').classList.remove('active');
}

async function startQuickScanner() {
    if (typeof ZXing === 'undefined') {
        document.getElementById('quick-scan-result').textContent = '❌ Scanner non chargé. Vérifiez votre connexion internet.';
        document.getElementById('quick-scan-result').className = 'quick-scan-result ko';
        return;
    }
    if (quickScanReader) return;
    try {
        quickScanReader = new ZXing.BrowserMultiFormatReader();
        const video = document.getElementById('quick-scan-video');
        const devices = await quickScanReader.listVideoInputDevices();
        const back = devices.find(d => d.label.toLowerCase().includes('back') || d.label.toLowerCase().includes('arrière') || d.label.toLowerCase().includes('environment')) || devices[0];

        quickScanReader.decodeFromVideoDevice(back?.deviceId, 'quick-scan-video', (result) => {
            if (result && !quickScanCooldown) {
                const ean = result.getText();
                quickScanCooldown = true;
                setTimeout(() => { quickScanCooldown = false; }, 1500);

                quickScanLastEAN = ean;
                const existant = products.find(p => p.ean === ean && !p.vendu);
                const resultEl = document.getElementById('quick-scan-result');

                if (existant) {
                    playSound('doublon');
                    resultEl.textContent = '📦 En stock : ' + existant.nom + ' (qté: ' + existant.quantite + ')';
                    resultEl.className = 'quick-scan-result doublon';
                } else {
                    playSound('ok');
                    resultEl.textContent = '✅ Scanné : ' + ean + ' (pas en stock)';
                    resultEl.className = 'quick-scan-result ok';
                }

                // Vibrer si supporté
                if (navigator.vibrate) navigator.vibrate(100);

                // Historique
                quickScanHistory.unshift({
                    ean: ean,
                    nom: existant ? existant.nom : 'Nouveau',
                    enStock: !!existant,
                    time: new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
                });
                if (quickScanHistory.length > 10) quickScanHistory.pop();
                displayQuickScanHistory();
            }
        });

        document.getElementById('quick-scan-result').textContent = 'Pointez la caméra vers un code-barres...';
    } catch (e) {
        playSound('ko');
        stopQuickScanner();
        document.getElementById('quick-scan-result').textContent = '❌ Erreur caméra : ' + e.message;
        document.getElementById('quick-scan-result').className = 'quick-scan-result ko';
    }
}

function stopQuickScanner() {
    if (quickScanReader) { try { quickScanReader.reset(); } catch(e) {} quickScanReader = null; }
}

function displayQuickScanHistory() {
    const c = document.getElementById('quick-scan-history');
    if (!c || !quickScanHistory.length) return;
    c.innerHTML = quickScanHistory.map(h =>
        `<div class="quick-scan-history-item">
            <span>${h.enStock ? '📦' : '🆕'} ${h.ean} ${h.nom ? '— ' + h.nom : ''}</span>
            <span style="opacity:0.6;">${h.time}</span>
        </div>`
    ).join('');
}

function quickScanAction(action) {
    if (!quickScanLastEAN) return toastWarning('Scanner', `Scannez d'abord un code-barres.`);
    closeQuickScan();

    if (action === 'nouveau') {
        switchTab('nouveau-produit');
        document.getElementById('ean').value = quickScanLastEAN;
        checkPurchaseHistory();
    } else if (action === 'stock') {
        switchTab('stock');
        const input = document.getElementById('stock-search');
        if (input) {
            input.value = quickScanLastEAN;
            stockCurrentPage = 1;
            displayStock();
        }
    } else if (action === 'inventaire') {
        switchTab('inventaire');
        if (inventaireActif) {
            document.getElementById('inv-scan-ean').value = quickScanLastEAN;
            inventaireScanEAN();
        } else {
            // Avant : le code scanné était perdu sans le moindre message
            const champ = document.getElementById('inv-scan-ean');
            if (champ) champ.value = quickScanLastEAN;
            toastWarning('Aucun inventaire en cours', `Lancez « Nouvel inventaire » — le code ${quickScanLastEAN} est déjà prêt dans le champ de saisie.`);
        }
    }
}

// ═══════ KEYBOARD SHORTCUTS ═══════
document.addEventListener('keydown', (e) => {
    // Ignorer si on est dans un input/textarea
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT') {
        // Sauf Escape pour fermer les modals
        if (e.key === 'Escape') {
            closeProductModal();
            closeVenteModal();
            document.getElementById('global-search-results').style.display = 'none';
        }
        return;
    }

    if (e.ctrlKey || e.metaKey) {
        switch(e.key.toLowerCase()) {
            case 'n':
                e.preventDefault();
                switchTab('nouveau-produit');
                setTimeout(() => document.getElementById('ean')?.focus(), 200);
                break;
            case 'f':
                e.preventDefault();
                if (typeof ouvrirRecherche === 'function') { ouvrirRecherche(); break; }
                const searchInput = document.getElementById('global-search');
                if (searchInput) { searchInput.focus(); searchInput.select(); }
                break;
            case 's':
                e.preventDefault();
                switchTab('nouveau-produit');
                setTimeout(() => startScanner(), 300);
                break;
            case 'd':
                e.preventDefault();
                switchTab('dashboard');
                break;
            case 'k':
                e.preventDefault();
                if (typeof ouvrirRecherche === 'function') ouvrirRecherche(); else switchTab('stock');
                break;
            case 'e':
                e.preventDefault();
                exportStockExcel();
                break;
        }
    }

    // Escape pour fermer les modals
    if (e.key === 'Escape') {
        closeProductModal();
        closeVenteModal();
        document.getElementById('global-search-results').style.display = 'none';
    }
});
if (localStorage.getItem('darkMode') === 'true') { document.body.classList.add('dark-theme'); }
updateDarkModeIcon();
const dateEl = document.getElementById('a-date');
if (dateEl) dateEl.value = dateLocaleISO(new Date());

// Show mobile search on small screens
if (window.innerWidth <= 768) {
    const ms = document.getElementById('mobile-search');
    if (ms) ms.style.display = 'block';
}

// ═══════ GLOBAL SEARCH ═══════
let searchTimeout = null;
function globalSearch(query, isMobile = false) {
    clearTimeout(searchTimeout);
    const resultsId = isMobile ? 'global-search-results-mobile' : 'global-search-results';
    const dropdown = document.getElementById(resultsId);
    if (!dropdown) return;
    
    const cleanQuery = (query || '').trim();
    if (cleanQuery.length < 2) {
        dropdown.style.display = 'none';
        return;
    }

    searchTimeout = setTimeout(() => {
        const q = cleanQuery.toLowerCase();
        let results = [];
        
        // Chercher dans les produits
        products.filter(p => !p.vendu).forEach(p => {
            if ((p.nom||'').toLowerCase().includes(q) || (p.ean||'').toLowerCase().includes(q) || 
                (p.asin||'').toLowerCase().includes(q) ||
                (p.categorie||'').toLowerCase().includes(q) || (p.notes||'').toLowerCase().includes(q)) {
                const ou = typeof rangementsProduit === 'function' ? rangementsProduit(p.id).map(r => r.code + '×' + r.quantite).join(' ') : '';
                results.push({ type: 'stock', id: p.id, nom: p.nom, detail: `${ou ? '📍 ' + ou + ' · ' : ''}EAN: ${p.ean||'-'}${p.asin ? ' · ASIN: '+p.asin : ''} · ${p.quantite||0} unités · ${(p.prix_revente||0).toFixed(2)}€`, badge: p.etat_stock || 'neuf' });
            }
        });
        
        // Chercher dans les achats
        achats.forEach(a => {
            if ((a.nom||'').toLowerCase().includes(q) || (a.ean||'').toLowerCase().includes(q) || 
                (a.asin||'').toLowerCase().includes(q) ||
                (a.fournisseur_nom||'').toLowerCase().includes(q)) {
                results.push({ type: 'achat', id: a.id, nom: a.nom, detail: `EAN: ${a.ean||'-'} · ASIN: ${a.asin||'-'} · ${a.fournisseur_nom||'?'} · ${(a.prix_ttc||0).toFixed(2)}€`, badge: a.recu ? 'Reçu' : 'Attente' });
            }
        });
        
        // Chercher dans les fournisseurs
        fournisseurs.forEach(f => {
            if ((f.nom||'').toLowerCase().includes(q) || (f.email||'').toLowerCase().includes(q) || 
                (f.contact||'').toLowerCase().includes(q)) {
                results.push({ type: 'fournisseur', id: f.id, nom: f.nom, detail: `${f.contact||''} ${f.email||''}`.trim() || 'Pas de détails', badge: '' });
            }
        });

        if (!results.length) {
            dropdown.innerHTML = '<div class="search-result-item" style="color:var(--text-secondary);">Aucun résultat pour "' + escapeHtml(cleanQuery) + '"</div>';
        } else {
            dropdown.innerHTML = results.slice(0, 15).map(r => `
                <div class="search-result-item" onclick="goToSearchResult('${r.type}', ${r.id})">
                    <div>
                        <strong>${escapeHtml(r.nom)}</strong>
                        <div style="font-size:12px;color:var(--text-secondary);">${escapeHtml(r.detail)}</div>
                    </div>
                    <span class="search-result-type ${r.type}">${r.type === 'stock' ? '📦 Stock' : r.type === 'achat' ? '🛒 Achat' : '🏪 Fournisseur'}</span>
                </div>
            `).join('');
        }
        dropdown.style.display = 'block';
    }, 200);
}

function goToSearchResult(type, id) {
    // Fermer les dropdowns
    document.getElementById('global-search-results').style.display = 'none';
    const mobileResults = document.getElementById('global-search-results-mobile');
    if (mobileResults) mobileResults.style.display = 'none';
    document.getElementById('global-search').value = '';
    const mobileInput = document.getElementById('global-search-mobile');
    if (mobileInput) mobileInput.value = '';
    
    if (type === 'stock') {
        switchTab('stock');
        setTimeout(() => openProductModal(id), 300);
    } else if (type === 'achat') {
        switchTab('achats');
    } else if (type === 'fournisseur') {
        switchTab('fournisseurs');
    }
}

// Fermer dropdown quand on clique ailleurs
document.addEventListener('click', (e) => {
    if (!e.target.closest('.global-search-wrapper')) {
        document.getElementById('global-search-results').style.display = 'none';
        const mobileResults = document.getElementById('global-search-results-mobile');
        if (mobileResults) mobileResults.style.display = 'none';
    }
});
