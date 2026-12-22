// ═══════════════════════════════════════════════════════════════════
// STOCK RADAR — Menu par sections et recherche globale (Ctrl K)
//  · Le menu liste directement chaque page, rangée par section (Pilotage, Ventes, Stock, Achats,
//    Prix, Repricer, Argent, Réglages). Une section se replie ; celle de la page ouverte reste ouverte.
//  · Ctrl K (ou un clic dans la barre de recherche) ouvre une recherche qui trouve pages, actions,
//    produits, ventes, achats et fournisseurs ; flèches pour choisir, Entrée pour ouvrir.
// ═══════════════════════════════════════════════════════════════════

const ICONES_MENU = {
    pilotage: '<path d="M3 11l9-8 9 8"/><path d="M5 10v10h14V10"/>',
    ventes: '<path d="M4 19V5"/><path d="M4 19h16"/><path d="M8 15l4-5 3 3 4-6"/>',
    stock: '<path d="M3 8l9-5 9 5v8l-9 5-9-5z"/><path d="M3 8l9 5 9-5"/><path d="M12 13v8"/>',
    achats: '<path d="M6 6h15l-1.5 9h-12z"/><path d="M6 6L5 3H2"/><circle cx="9" cy="20" r="1.5"/><circle cx="18" cy="20" r="1.5"/>',
    prix: '<path d="M20.6 13.4l-7.2 7.2a2 2 0 01-2.8 0L3 13V3h10l7.6 7.6a2 2 0 010 2.8z"/><circle cx="7.5" cy="7.5" r="1.5"/>',
    repricer: '<path d="M21 12a9 9 0 01-15.5 6.2L3 16"/><path d="M3 12a9 9 0 0115.5-6.2L21 8"/><path d="M21 3v5h-5"/><path d="M3 21v-5h5"/><path d="M14.5 9.5a3 3 0 100 5M9 11h4M9 13h4"/>',
    argent: '<rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M6 12h.01M18 12h.01"/>',
    reglages: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2"/>',
};
const MENU_SECTIONS = [
    { id: 'pilotage', titre: 'Pilotage', pages: [['dashboard', 'Tableau de bord'], ['decisions', 'Décisions'], ['sante', 'Santé des données']] },
    { id: 'ventes', titre: 'Ventes', pages: [['ventes', 'Commandes'], ['a-completer', 'Ventes à compléter', 'menu-badge-a-completer'], ['classement', 'Meilleurs produits'], ['reachat', 'Estimateur de réachat'], ['retours', 'Retours'], ['vinted-lbc', 'Vinted / Leboncoin']] },
    { id: 'stock', titre: 'Stock', pages: [['stock', 'Mon stock'], ['entrepot', 'Entrepôt'], ['reassort', 'Réassort'], ['envois-fba', 'Envois FBA'], ['recalage', 'Recalage FBA'], ['stockage-fba', 'Ancienneté & stockage'], ['inventaire', 'Inventaire'], ['mouvements', 'Journal des mouvements']] },
    { id: 'achats', titre: 'Achats', pages: [['achats', 'Achats', 'menu-badge-achats'], ['scan-achat', 'Scan avant achat'], ['analyses-fichiers', 'Analyse de fichiers'], ['import-grossiste', 'Import grossiste'], ['fournisseurs', 'Fournisseurs'], ['fournitures', 'Fournitures & frais']] },
    { id: 'prix', titre: 'Prix', pages: [['offres', 'Offres & Buy Box', 'menu-badge-offres']] },
    { id: 'repricer', titre: 'Repricer', pages: [['repricer', 'Dashboard', 'menu-badge-repricer'], ['repricer-suivi', 'Suivi Buy Box'], ['repricer-regles', 'Prix et règles'], ['repricer-journal', 'Prix changés'], ['repricer-reglages', 'Historique des réglages']] },
    { id: 'argent', titre: 'Argent', pages: [['remboursements-fba', 'Remboursements FBA'], ['recuperer', 'Argent à récupérer'], ['frais-changes', 'Changements de frais'], ['tva', 'TVA & rentabilité'], ['tresorerie', 'Trésorerie']] },
    { id: 'reglages', titre: 'Réglages', pages: [['import-amazon', 'Synchro Amazon'], ['outils-export', 'Export & sauvegarde'], ['aide', 'Aide & raccourcis']] },
];

function sectionsOuvertes() { try { return JSON.parse(localStorage.getItem('sr-menu-ouvert') || '["pilotage"]'); } catch (e) { return ['pilotage']; } }
function memoriserSections(l) { try { localStorage.setItem('sr-menu-ouvert', JSON.stringify(l)); } catch (e) {} }

function rendreMenu() {
    const z = document.querySelector('#sidebar .menu-items');
    if (!z) return;
    const ouvertes = new Set(sectionsOuvertes());
    z.innerHTML = MENU_SECTIONS.map(s => `
        <div class="menu-section${ouvertes.has(s.id) ? ' ouverte' : ''}" data-section="${s.id}">
            <button type="button" class="menu-section-tete" aria-expanded="${ouvertes.has(s.id)}" onclick="basculerSectionMenu('${s.id}')">
                <svg class="menu-svg" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONES_MENU[s.id]}</svg>
                <span>${s.titre}</span><span class="menu-badge" id="menu-badge-section-${s.id}"></span>
                <svg class="menu-chevron" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>
            </button>
            <div class="menu-section-pages">
                ${s.pages.map(([id, nom, badge]) => `<div class="menu-item" data-tab="${id}" role="button" tabindex="0"><span>${nom}</span>${badge ? `<span class="menu-badge" id="${badge}"></span>` : ''}</div>`).join('')}
            </div>
        </div>`).join('') + `
        <button type="button" class="menu-maj" onclick="ouvrirNouveautes()">
            <svg class="menu-svg" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l2.5 5 5.5.8-4 3.9.9 5.5L12 15.6 7.1 18.2l.9-5.5-4-3.9 5.5-.8z"/></svg>
            <span>Mise à jour ${VERSION_SR}</span>${nouveautesVues() ? '' : '<span class="menu-nouveau" id="menu-nouveau">Nouveau</span>'}
        </button>`;
}

// ───────── Nouveautés de la version ─────────
const VERSION_SR = '6.2';
function nouveautesVues() { try { return localStorage.getItem('sr-nouveautes-vues') === VERSION_SR; } catch (e) { return true; } }
const NOUVEAUTES_SR = [
    ['Nouveau en 6.2 : analyser de gros fichiers fournisseurs', [
        'Nouvelle page « Analyse de fichiers » (menu Achats), séparée du scan avant achat : un tableau de bord avec vos analyses, leur nombre de produits rentables et le bénéfice potentiel',
        'Les 10 dernières analyses sont gardées sur votre compte, donc retrouvables depuis n\'importe quel appareil : Ouvrir, Reprendre si elle a été interrompue, Exporter en Excel, Épingler pour ne jamais la perdre, Supprimer',
        'Fichiers jusqu\'à 12 000 lignes : un premier passage rapide et gratuit sur toutes les lignes, puis Keepa seulement sur les produits rentables ou à surveiller, en attendant les jetons si besoin',
        'Choix du pays où chercher : France, Allemagne, Espagne ou Italie (offres, frais, ventes et liens Amazon de ce pays)',
        'Choix du critère de rentabilité : ROI, marge, ou les deux, avec vos seuils ; la raison d\'un ⚠️ ou d\'un ❌ le dit clairement',
        'Tableau plus lisible : lignes colorées selon le verdict, séparées par un trait, avec les ventes par mois, la Buy Box moyenne sur 90 jours (case à cocher, décochée au départ), le nombre de variantes et le prix d\'achat maximum',
        'Le nom du produit mène directement à sa fiche Amazon',
        'Petit radar sur chaque ligne : un clic garde le produit dans la liste « À acheter » du scan avant achat, un second clic le retire',
        'Bouton « Scan » sur chaque ligne : la fiche complète du scan avant achat s\'ouvre dans un panneau à droite, avec votre prix d\'achat déjà rempli, sans quitter la page']],
    ['Nouveau en 6.2 : suivi des envois et retours', [
        'Envois FBA : colonne « Réclamation à Amazon » pour noter la réclamation (avec le numéro de dossier), le remboursement obtenu (avec le montant), un refus, ou « rien à réclamer » ; le suivi complet est dans la page « À récupérer », onglet « Demandes en cours »',
        'Retours : le tableau est lisible en entier, les boutons d\'action sont empilés dans leur colonne',
        'Lien « Voir sur Amazon » sur chaque envoi pour ouvrir directement le dossier dans Seller Central',
        'L\'application retient la page où vous étiez : après une actualisation, ou avec le bouton Retour du navigateur, vous revenez sur la bonne page']],
    ['Nouveau en 6.2 : scan et achats', [
        'Achats : bouton « + » qui ouvre la création de l\'offre dans Seller Central',
        'Colonne Marge dans les tableaux, EAN et ventes mensuelles par pays sur les fiches',
        'Courbe Keepa interactive, et nombre de variantes d\'un produit',
        'Saisie du prix « façon caisse » : on tape les chiffres, les centimes se placent tout seuls',
        'Extensions Chrome : « Stock Radar Express » (remplissage rapide d\'une offre) et « Stock Radar – Scan » (bouton Scanner sur les fiches Amazon, raccourci Alt+Maj+S)']],
    ['Nouveau en 6.1 : savoir quoi racheter, avec les vrais frais', [
        'Estimateur de réachat (menu Ventes) : vitesse de vente sur 90 jours dans tous les pays, quantité à racheter pour 7, 15 ou 30 jours',
        'Les jours de rupture sont retirés du calcul : la vitesse est comptée sur les seuls jours où le produit était en vente',
        'Ventes manquées pendant les ruptures, et quantité qu\'il faut pour vendre un mois entier sans rupture',
        'Pays où chaque produit se vend le plus, avec la répartition, et les produits qui accélèrent ou ralentissent',
        'Budget de rachat et bénéfice attendu pour chaque produit, avec les rachats à perte signalés ; export Excel',
        'Barème Amazon relevé toutes les heures : frais d\'expédition et commission exacts de chaque offre, dans chaque pays',
        'Changements de frais Amazon (menu Argent) : l\'avant, l\'après et la raison, dès qu\'Amazon modifie un frais',
        'Le barème sert maintenant aux planchers du repricer, au bénéfice prévu du stock et aux frais estimés des ventes']],
    ['Version 6.0 : un repricer complet', [
        'Menu Repricer : Dashboard, Suivi Buy Box, Prix et règles, Prix changés, Historique des réglages',
        'Règles personnalisées : s\'aligner ou passer sous la Buy Box, fenêtre de prix entre un minimum et un maximum (ROI, marge ou profit), choix face au FBM et à Amazon, vendeurs exclus',
        'Changement des prix par le serveur toutes les 30 minutes, même application fermée ; interrupteur par compte, par pays et par produit, tous éteints au départ',
        'Protections : jamais sous le plancher, baisse limitée par passage, pause de nuit, anti-guerre des prix, automatisations (sans vente, stock bas, stock ancien)',
        'Repricer dans 10 pays : plancher recalculé avec la TVA, les frais Amazon et la devise de chaque pays ; réglages pan-européen et TVA française',
        'Dashboard : filtre par pays, vrai taux de Buy Box, règles à revoir, « pourquoi vous ne gagnez pas la Buy Box » avec ce que ça veut dire et quoi faire, tableaux par pays et par période',
        'Suivi Buy Box : une ligne par offre et par pays, avec filtres, position de votre offre, règle, interrupteur, minimum et maximum forcés sur la ligne',
        'Prix changés : pays, devise et photo de la concurrence au moment du changement',
        'Bilan 7, 30 ou 90 jours : prix changés, temps avec la Buy Box, ventes et bénéfice des produits repricés',
        'Historique des réglages : qui a changé quoi, avec la valeur d\'avant et celle d\'après']],
    ['Scan avant achat refait', [
        'Verdict en une ligne : acheter, à surveiller ou non, avec le prix d\'achat maximum pour votre ROI visé',
        'Bénéfice, marge, ROI, seuil, quantité conseillée, écoulement, FBA et FBM côte à côte, autres pays',
        '« Chez vous » : stock, en route, dernier achat, vos ventes, vos retours et votre délai avant vente',
        'Risques : Amazon présent, Buy Box en baisse, vendeurs en hausse, stockage, taille et poids',
        'Keepa : ventes estimées, Buy Box moyenne sur 90 jours, partage de la Buy Box, graphique 30 jours à 1 an',
        'Variation qui se vend le mieux, calculée sur demande',
        'Analyse d\'un fichier fournisseur (Excel ou CSV) : les produits rentables triés d\'un coup',
        'Bouton pour demander l\'autorisation de vendre, remise, lots, prix rapides, signal sonore',
        'Lecture du code-barres avec la caméra du téléphone, et extension Chrome avec le scan dans un panneau latéral']],
    ['Ventes et synchro plus fiables', [
        'Ventes Amazon relevées toutes les 10 minutes',
        'Rattrapage rapide quand l\'application est restée fermée, et l\'écran ne se bloque plus pendant un import',
        'Commandes annulées après coup retirées des ventes et remises en stock, avec rattrapage sur 90 jours',
        'Alertes sur le téléphone si des ventes attendent, si Amazon ne répond plus ou si le repricer s\'arrête',
        'Import des ventes par le serveur en essai à blanc : il compare son calcul à celui de l\'application avant de prendre le relais',
        'Port offert par Amazon plus compté dans le chiffre d\'affaires',
        'Page Ventes : huit compteurs sur 30 jours avec la tendance contre les 30 jours d\'avant',
        'Estimateur de réachat : vitesse de vente sur 90 jours dans tous les pays, quantité à racheter pour 7, 15 ou 30 jours, et pays où chaque produit se vend le plus']],
    ['Stock, frais et argent', [
        'Stock : prix de revente à la Buy Box, bénéfice par unité et bénéfice prévu sur tout le stock, produits à perte montrés à part',
        'Frais Amazon complets, même pour un produit jamais vendu',
        'Changements de frais Amazon : le barème d\'Amazon relevé toutes les heures pour chaque offre et chaque pays, avec l\'avant et l\'après',
        'Keepa chaque nuit sur les produits en stock : ventes du marché, Buy Box moyenne, Amazon vendeur',
        'Réassort : fournisseur du dernier achat, autres fournisseurs et le moins cher',
        'Réglages de rentabilité et de TVA enregistrés sur le compte, identiques sur tous les appareils']],
    ['Deux comptes et sécurité', [
        'AB 84 Store et Izzie & Co reliés chacun à Amazon, avec leurs propres réglages',
        'Double authentification à la connexion, avec appareil de confiance pendant 30 jours',
        'Ouverture plus rapide : les données se chargent en parallèle']],
    ['Version 5.0.1 : une interface pensée pour le téléphone', [
        'Nouvelle barre du bas : Accueil, Ventes, Scanner, Stock et Argent',
        'Bouton Scanner : un menu pour choisir entre scan avant achat, scanner un produit, réceptionner un achat, ranger en entrepôt ou faire l\'inventaire',
        'Tableau de bord plus lisible : options rangées derrière le bouton ⋯, pays sur une ligne qui défile, points sous les tuiles pour savoir où on est',
        '« À faire maintenant » affiché juste sous les tuiles',
        'Ventes, achats, retours et autres tableaux affichés en cartes : plus besoin de faire glisser sur le côté',
        'Boutons, menus et champs plus grands, faciles à toucher avec le pouce ; l\'écran ne zoome plus tout seul quand on tape']],
    ['Une interface plus claire', [
        'Nouveau tableau de bord : aujourd\'hui, hier, ce mois, prévision du mois et mois dernier, avec filtre par pays et détail d\'un jour en cliquant sur le graphique',
        '« À faire aujourd\'hui » : une carte par action, avec le bouton qui y mène',
        'Menu par sections (Pilotage, Ventes, Stock, Achats, Prix, Argent, Réglages) avec pastilles quand quelque chose attend',
        'Recherche rapide (Ctrl + K) : un produit, une vente, un achat ou une page',
        'Stock en fiches : stock, rentabilité à l\'unité et annonce de chaque produit',
        'Filtres « À corriger » : rupture, plus de 90 jours, sans coût, vendus à perte, Buy Box perdue, ventes qui ralentissent',
        'Photo Amazon de chaque produit, partout où il apparaît']],
    ['Des chiffres plus justes', [
        'Frais Amazon exacts pour chaque pays (Pologne, Suède, Royaume-Uni dans leur monnaie) : fini les ventes faussement négatives',
        'TVA sur les frais Amazon récupérée par la société (réglable)',
        'Promotions accordées aux clients déduites du prix de vente']],
    ['Récupérer de l\'argent', [
        'Grand livre Amazon reçu automatiquement : pertes et dommages à réclamer vérifiés tout seuls',
        'Retours détaillés : raison, état de l\'article à l\'arrivée, taux de retour par produit ; un article revenu revendable est marqué réglé',
        'Frais de stockage réels par produit, sur chaque fiche']],
    ['Mieux acheter', [
        'Scan avant achat : code-barres ou ASIN → Buy Box, classement, vendeurs, frais exacts, bénéfice, ROI et droit de vendre',
        'Suivi du classement des ventes : on voit si un produit accélère ou ralentit']],
    ['Mieux vendre', [
        'Buy Box en Allemagne, Italie et Espagne, en plus de la France, dans Offres & Buy Box',
        'Impression des étiquettes FBA depuis la fiche ou une sélection : Brother QL-700 62 × 29 mm (par défaut), planches A4 et rouleau']],
    ['Argent et compta', [
        'Trésorerie : ce qu\'Amazon doit encore verser, derniers virements, frais hors ventes (stockage, transport, abonnement…)',
        'Alerte en cas de virement Amazon échoué',
        'TVA par pays selon Amazon (s\'affichera dès que l\'autorisation « Fiscalité » sera ajoutée)']],
];
function ouvrirNouveautes() {
    let m = document.getElementById('nouveautes-modal');
    if (!m) {
        m = document.createElement('div'); m.id = 'nouveautes-modal'; m.className = 'modal';
        m.addEventListener('click', e => { if (e.target === m) fermerNouveautes(); });
        document.body.appendChild(m);
    }
    m.innerHTML = `<div class="modal-content wide nouveautes" role="dialog" aria-labelledby="nouveautes-titre">
        <span class="close-modal" onclick="fermerNouveautes()" aria-label="Fermer">&times;</span>
        <h2 id="nouveautes-titre">Mise à jour ${VERSION_SR} <span class="kpi-sous">· décembre 2026 · avec le rappel des versions 6.1, 6.0, 5.0.1 et 5.0</span></h2>
        ${NOUVEAUTES_SR.map(([t, l]) => `<h3>${escapeHtml(t)}</h3><ul>${l.map(x => `<li>${escapeHtml(x)}</li>`).join('')}</ul>`).join('')}
        <div style="text-align:right;margin-top:14px;"><button type="button" class="scan-button" onclick="fermerNouveautes()">C'est noté</button></div>
    </div>`;
    m.style.display = 'flex';
    try { localStorage.setItem('sr-nouveautes-vues', VERSION_SR); } catch (e) {}
    document.getElementById('menu-nouveau')?.remove();
}
function fermerNouveautes() { const m = document.getElementById('nouveautes-modal'); if (m) m.style.display = 'none'; }
document.addEventListener('keydown', e => { if (e.key === 'Escape') fermerNouveautes(); });
function basculerSectionMenu(id) {
    const el = document.querySelector(`.menu-section[data-section="${id}"]`);
    if (!el) return;
    const ouvre = !el.classList.contains('ouverte');
    el.classList.toggle('ouverte', ouvre);
    el.querySelector('.menu-section-tete').setAttribute('aria-expanded', String(ouvre));
    const l = new Set(sectionsOuvertes()); if (ouvre) l.add(id); else l.delete(id);
    memoriserSections([...l]);
}
// Appelée par switchTab : allume la page ouverte et déplie sa section
function majMenuActif(tab) {
    document.querySelectorAll('#sidebar .menu-item').forEach(m => m.classList.toggle('active', m.dataset.tab === tab));
    const s = MENU_SECTIONS.find(x => x.pages.some(p => p[0] === tab));
    if (s) { const el = document.querySelector(`.menu-section[data-section="${s.id}"]`); if (el && !el.classList.contains('ouverte')) basculerSectionMenu(s.id); }
}
// Pastilles de nombre sur les sections repliées (somme des pastilles de leurs pages)
function majBadgesMenu() {
    const bb = (typeof offresFrance === 'function' ? offresFrance() : []).filter(o => o.buybox_prix != null && !o.buybox_moi && products.some(p => !p.vendu && (p.qte_fba || 0) > 0 && String(p.asin || '').toUpperCase() === o.asin)).length;
    const b = document.getElementById('menu-badge-offres'); if (b) b.textContent = bb || '';
    MENU_SECTIONS.forEach(s => {
        const t = s.pages.reduce((n, p) => n + (p[2] ? parseInt(document.getElementById(p[2])?.textContent) || 0 : 0), 0);
        const on = s.pages.some(p => p[2] && document.getElementById(p[2])?.textContent === 'ON');
        const e = document.getElementById('menu-badge-section-' + s.id); if (e) e.textContent = t || (on ? 'ON' : '');
    });
}
rendreMenu();
majMenuActif(document.querySelector('.tab-content.active')?.id || 'dashboard');

// ───────── Recherche globale (Ctrl K) ─────────
let rechercheSel = 0, rechercheItems = [];
const sansAccents = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

function ouvrirRecherche(texte) {
    let o = document.getElementById('recherche-globale');
    if (!o) {
        o = document.createElement('div');
        o.id = 'recherche-globale'; o.className = 'voile-recherche';
        o.innerHTML = `<div class="boite-recherche" role="dialog" aria-modal="true" aria-label="Recherche globale">
            <div class="recherche-saisie"><svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
                <input id="recherche-input" type="search" autocomplete="off" placeholder="Produit, EAN, ASIN, commande, fournisseur, page…" aria-label="Rechercher" aria-controls="recherche-resultats">
                <kbd>Échap</kbd></div>
            <div id="recherche-resultats" class="recherche-resultats" role="listbox"></div>
            <div class="recherche-pied"><span>↑ ↓ pour choisir</span><span>Entrée pour ouvrir</span><span>Ctrl K de n'importe où</span></div>
        </div>`;
        o.addEventListener('mousedown', e => { if (e.target === o) fermerRecherche(); });
        document.body.appendChild(o);
        const inp = o.querySelector('#recherche-input');
        inp.addEventListener('input', () => { rechercheSel = 0; majRecherche(inp.value); });
        inp.addEventListener('keydown', e => {
            if (e.key === 'ArrowDown') { e.preventDefault(); rechercheSel = Math.min(rechercheItems.length - 1, rechercheSel + 1); surlignerRecherche(); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); rechercheSel = Math.max(0, rechercheSel - 1); surlignerRecherche(); }
            else if (e.key === 'Enter') { e.preventDefault(); executerRecherche(rechercheSel); }
            else if (e.key === 'Escape') { e.preventDefault(); fermerRecherche(); }
        });
    }
    o.style.display = 'flex';
    const inp = o.querySelector('#recherche-input');
    inp.value = texte || '';
    rechercheSel = 0; majRecherche(inp.value);
    setTimeout(() => inp.focus(), 0);
}
function fermerRecherche() { const o = document.getElementById('recherche-globale'); if (o) o.style.display = 'none'; }

function majRecherche(texte) {
    const q = sansAccents(texte).trim();
    const items = [];
    const ajoute = (groupe, titre, detail, action, img) => items.push({ groupe, titre, detail, action, img });
    // Pages et actions
    const actions = [['Nouvel achat', 'allerNouvelAchat()'], ['Nouveau produit', "switchTab('nouveau-produit')"], ['Scanner un produit', 'openQuickScan()'], ['Exporter le stock (Excel)', 'exportStockExcel()'], ['Mode sombre / clair', 'toggleDarkMode()']];
    MENU_SECTIONS.forEach(s => s.pages.forEach(([id, nom]) => { if (!q || sansAccents(nom + ' ' + s.titre).includes(q)) ajoute('Pages', nom, s.titre, `switchTab('${id}')`); }));
    actions.forEach(([nom, act]) => { if (!q || sansAccents(nom).includes(q)) ajoute('Actions', nom, '', act); });
    if (q.length >= 2) {
        const qq = q.toUpperCase();
        // Produits : en stock d'abord
        const prods = products.filter(p => sansAccents(p.nom).includes(q) || String(p.ean || '').includes(q) || String(p.asin || '').toUpperCase().includes(qq) || String(p.sku || '').toUpperCase().includes(qq))
            .sort((a, b) => (b.vendu ? 0 : 1) - (a.vendu ? 0 : 1) || (b.quantite || 0) - (a.quantite || 0)).slice(0, 8);
        prods.forEach(p => ajoute('Produits', p.nom || '(sans nom)', `${p.vendu ? 'vendu' : `${p.quantite || 0} en stock · FBA ${p.qte_fba || 0} · entrepôt ${p.qte_entrepot || 0}`}${p.asin ? ' · ' + p.asin : ''}`, `openProductModal(${p.id})`, p.asin && typeof imageAsin === 'function' ? imageAsin(p.asin, 80) : ''));
        // Ventes : n° de commande ou nom, les plus récentes
        const vs = ventes.filter(v => String(v.amazon_order_id || '').toUpperCase().includes(qq) || sansAccents(v.produit_nom).includes(q))
            .sort((a, b) => String(b.date_vente).localeCompare(String(a.date_vente))).slice(0, 5);
        vs.forEach(v => ajoute('Ventes', v.produit_nom || 'Vente', `${new Date(String(v.date_vente).slice(0, 10) + 'T12:00:00').toLocaleDateString('fr-FR')} · ${fmtEur(v.prix_total)} · bénéfice ${fmtEur(typeof beneficeNet === 'function' ? beneficeNet(v) : v.benefice)}${v.amazon_order_id ? ' · ' + String(v.amazon_order_id).split('|')[0] : ''}`, typeof openVenteDetail === 'function' ? `openVenteDetail(${v.id})` : "switchTab('ventes')"));
        achats.filter(a => sansAccents(a.nom).includes(q) || String(a.ean || '').includes(q) || sansAccents(a.fournisseur_nom).includes(q)).slice(0, 4)
            .forEach(a => ajoute('Achats', a.nom || 'Achat', `${a.fournisseur_nom || '?'} · ${fmtEur(a.prix_ttc)} · ${a.recu ? 'reçu' : 'en attente'}`, `goToSearchResult('achat', ${a.id})`));
        (typeof fournisseurs !== 'undefined' ? fournisseurs : []).filter(f => sansAccents(f.nom).includes(q)).slice(0, 3)
            .forEach(f => ajoute('Fournisseurs', f.nom, f.contact || f.email || '', `goToSearchResult('fournisseur', ${f.id})`));
    }
    // Sans recherche : pages et actions seulement ; avec : les produits passent devant
    const ordre = q.length >= 2 ? ['Produits', 'Ventes', 'Actions', 'Pages', 'Achats', 'Fournisseurs'] : ['Actions', 'Pages'];
    rechercheItems = ordre.flatMap(g => items.filter(i => i.groupe === g)).slice(0, q.length >= 2 ? 30 : 12);
    const z = document.getElementById('recherche-resultats');
    if (!z) return;
    if (!rechercheItems.length) { z.innerHTML = `<div class="recherche-vide">Rien trouvé pour « ${escapeHtml(texte)} »</div>`; return; }
    let g = '';
    z.innerHTML = rechercheItems.map((it, i) => {
        const tete = it.groupe !== g ? `<div class="recherche-groupe">${it.groupe}</div>` : '';
        g = it.groupe;
        return tete + `<div class="recherche-item" role="option" id="rech-${i}" aria-selected="${i === rechercheSel}" onmousedown="event.preventDefault();executerRecherche(${i})" onmousemove="if(rechercheSel!==${i}){rechercheSel=${i};surlignerRecherche();}">
            ${it.groupe === 'Produits' ? (it.img ? `<img src="${escapeHtml(it.img)}" alt="" loading="lazy">` : '<span class="recherche-img-vide"></span>') : ''}
            <span class="recherche-txt"><strong>${escapeHtml(it.titre)}</strong>${it.detail ? `<span>${escapeHtml(it.detail)}</span>` : ''}</span></div>`;
    }).join('');
}
function surlignerRecherche() {
    document.querySelectorAll('#recherche-resultats .recherche-item').forEach((e, i) => e.setAttribute('aria-selected', String(i === rechercheSel)));
    document.getElementById('rech-' + rechercheSel)?.scrollIntoView({ block: 'nearest' });
}
function executerRecherche(i) {
    const it = rechercheItems[i];
    if (!it) return;
    fermerRecherche();
    // Action de la forme nomDeFonction(arguments simples) : appelée directement, sans exécuter de texte comme du code
    try {
        const m = /^([A-Za-z_]\w*)\((.*)\)$/.exec(String(it.action || '').trim());
        if (!m || typeof window[m[1]] !== 'function') throw new Error('action inconnue : ' + it.action);
        const args = m[2].trim() ? JSON.parse('[' + m[2].replace(/'/g, '"') + ']') : [];
        window[m[1]](...args);
    } catch (e) { console.warn('Recherche :', e); }
}
// La barre de recherche du haut ouvre la recherche globale
document.addEventListener('focusin', e => {
    if (e.target && (e.target.id === 'global-search' || e.target.id === 'global-search-mobile')) { const v = e.target.value; e.target.blur(); ouvrirRecherche(v); }
});
