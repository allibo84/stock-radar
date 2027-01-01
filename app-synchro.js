// ═══════════════════════════════════════════════════════════════════
// STOCK RADAR — Synchro Amazon automatique
// L'extension « Stock Radar – Import Amazon » récupère plusieurs fois par jour, sans clic :
// les commandes des 3 derniers jours, l'inventaire FBA, la liste des envois FBA et, une fois
// par mois, les frais de stockage. Elle les dépose ici (message SR_SYNC_AUTO) et Stock Radar
// les applique tout seul :
//  · ventes : importées et déduites du stock (les commandes déjà connues sont ignorées) ;
//  · envois FBA : enregistrés ;
//  · inventaire : un écart entre Stock Radar et Amazon n'est corrigé que s'il est retrouvé
//    à l'identique à la synchro suivante (un écart passager, dû à une vente en cours, se résorbe
//    tout seul) et s'il reste petit (≤ 10 unités). Le reste attend votre validation dans
//    Stock › Recalage FBA et apparaît dans « À faire » ;
//  · frais de stockage du mois écoulé : enregistrés.
// Chaque synchro est notée dans la table synchro_amazon (visible sur tous vos appareils).
// ═══════════════════════════════════════════════════════════════════

const SYNC_ECART_MAX_AUTO = 10;
let synchroLog = [], synchroTableAbsente = false, synchroEnCours = false;

async function loadSynchro() {
    const uid = getUserFilter();
    let q = sb.from('synchro_amazon').select('*').order('created_at', { ascending: false }).limit(30);
    if (uid) q = q.eq('user_id', uid);
    const { data, error } = await q;
    if (error) { synchroTableAbsente = true; synchroLog = []; return; }
    synchroTableAbsente = false;
    synchroLog = data || [];
}

const attendreMs = (ms) => new Promise(r => setTimeout(r, ms));

// Exécute fn sans fenêtre de confirmation ni changement d'onglet (la synchro tourne en arrière-plan)
async function sansInteraction(fn) {
    const conf = srConfirm, onglet = switchTab;
    // Un clic ou une touche de l'utilisateur pendant la synchro garde son vrai comportement :
    // seuls les appels faits par le code de l'import sont neutralisés (pas de changement de page, confirmation auto)
    const parUtilisateur = () => { const ev = window.event; return !!(ev && ev.isTrusted && /click|key|pointer|touch|mouse/.test(ev.type)); };
    srConfirm = (...a) => parUtilisateur() ? conf(...a) : Promise.resolve(true);
    switchTab = (...a) => { if (parUtilisateur()) return onglet(...a); };
    try { return await fn(); }
    finally { srConfirm = conf; switchTab = onglet; }
}

function deposerFichier(idChamp, texte, nom, type) {
    const champ = document.getElementById(idChamp);
    if (!champ) throw new Error('champ ' + idChamp + ' introuvable');
    const dt = new DataTransfer();
    dt.items.add(new File([texte], nom, { type: type || 'text/plain' }));
    champ.files = dt.files;
    champ.dispatchEvent(new Event('change', { bubbles: true }));
}

// ───────── Étape 1 : commandes ─────────
async function syncCommandes(texte) {
    const hist = document.getElementById('amz-historique');
    if (hist) { hist.checked = false; delete hist.dataset.touche; }
    ['amz-date-du', 'amz-date-au'].forEach(id => { const e = document.getElementById(id); if (e) e.value = ''; });
    amazonImportData = null;
    deposerFichier('amz-file-input', texte, 'synchro-commandes.txt');
    for (let i = 0; i < 240 && !Array.isArray(amazonImportData); i++) await attendreMs(250);
    if (!Array.isArray(amazonImportData)) return { erreur: 'aperçu des commandes non obtenu' };
    const L = amazonImportData;
    const res = {
        lignes: L.length,
        importees: L.filter(l => l.etat === 'ok' && l.produit).length,
        deja: L.filter(l => l.etat === 'deja').length,
        introuvables: L.filter(l => l.etat === 'introuvable').map(l => ({ asin: l.asin, sku: l.sku, nom: String(l.nom || '').slice(0, 120), qte: l.qte, date: l.date })),
    };
    if (res.importees) await confirmAmazonImport();
    else cancelAmazonImport();
    return res;
}

// ───────── Commandes annulées après l'import ─────────
// Une commande « en attente » est importée comme vente ; si le client l'annule ensuite, Amazon la passe
// en « Cancelled » dans les rapports suivants. La vente est alors retirée et l'unité remise en stock.
async function syncAnnulations(texte) {
    const lignes = String(texte || '').split(/\r?\n/).filter(Boolean);
    if (lignes.length < 2) return { annulees: 0 };
    const h = lignes[0].split('\t').map(x => x.trim().toLowerCase());
    const ix = (n) => h.indexOf(n);
    const iO = ix('amazon-order-id'), iI = ix('order-item-id'), iA = ix('asin'), iS = ix('sku');
    const iSt = ix('item-status') >= 0 ? ix('item-status') : ix('order-status');
    if (iO < 0 || iSt < 0) return { annulees: 0 };
    const cles = new Set(), commandes = new Set();
    lignes.slice(1).forEach(l => {
        const c = l.split('\t');
        if (!/cancel|annul/i.test(c[iSt] || '')) return;
        const asin = iA >= 0 ? String(c[iA] || '').toUpperCase() : '';
        cles.add(c[iO] + '|' + ((iI >= 0 && c[iI]) || asin || (iS >= 0 ? c[iS] : '')));
        commandes.add(c[iO]);
    });
    if (!cles.size) return { annulees: 0 };
    const uid = getEffectiveUserId();
    const liste = [...cles], data = [];
    for (let i = 0; i < liste.length; i += 80) {
        const r = await sb.from('ventes').select('id,produit_id,quantite,canal,amazon_order_id,prix_total,date_vente,notes')
            .eq('user_id', uid).in('amazon_order_id', liste.slice(i, i + 80));
        if (r.error) throw new Error(r.error.message);
        data.push(...(r.data || []));
    }
    const detail = [];
    for (const v of data || []) {
        const { error: e1 } = await sb.from('ventes').delete().eq('id', v.id);
        if (e1) { console.warn('Annulation', v.amazon_order_id, e1.message); continue; }
        // Unité remise dans le stock du canal (sauf si elle n'avait pas pu être déduite à l'import)
        const p = products.find(x => x.id === v.produit_id);
        const deduite = !String(v.notes || '').includes('non déduite');
        if (p && deduite) {
            const fba = String(v.canal || '') === 'Amazon FBA', q = v.quantite || 1;
            const m = { qte_fba: (p.qte_fba || 0) + (fba ? q : 0), qte_fbm: (p.qte_fbm || 0) + (fba ? 0 : q) };
            m.quantite = m.qte_fba + m.qte_fbm + (p.qte_entrepot || 0); m.vendu = m.quantite <= 0;
            const { error: e2 } = await sb.from('produits').update(m).eq('id', p.id);
            if (!e2) { Object.assign(p, m); if (typeof logMouvement === 'function') await logMouvement(p.id, 'retour', q, 'vendu', fba ? 'fba' : 'fbm', 'Commande annulée ' + String(v.amazon_order_id).split('|')[0], ''); }
        }
        detail.push({ cmd: String(v.amazon_order_id).split('|')[0], date: v.date_vente, prix: v.prix_total, produit: v.produit_id });
    }
    return { annulees: detail.length, montant: Math.round(detail.reduce((t, x) => t + (Number(x.prix) || 0), 0) * 100) / 100, detail };
}

// ───────── Étape 2 : envois FBA ─────────
async function syncEnvois(liste) {
    if (typeof envoisTableAbsente !== 'undefined' && envoisTableAbsente) return { erreur: 'table envois_fba absente' };
    deposerFichier('envois-file-input', JSON.stringify(liste), 'synchro-envois.json', 'application/json');
    await attendreMs(4000);
    return { envois: liste.length };
}

// ───────── Frais réels Amazon (API Finances, synchro par le serveur) ─────────
// Chaque ligne : { oid, sku, qte, frais, fba, devise, date, marketplace } — montants dans la devise de la vente.
async function syncFrais(liste) {
    if (typeof chargerTauxBce === 'function') await chargerTauxBce();
    let sansTaux = 0;
    const eur = (m, l) => { if (!m || !l.devise || l.devise === 'EUR') return m; const v = versEur(m, l.devise, l.date); if (v === null) { sansTaux++; return null; } return v; };
    const transac = [];
    liste.forEach(l => {
        const frais = eur(l.frais, l), fba = eur(l.fba, l);
        if (frais === null) return;                  // pas de taux de change : on réessaiera à la prochaine synchro
        transac.push({ oid: l.oid, sku: l.sku || '', qte: l.qte || 1, frais: parseFloat(frais.toFixed(2)), fba: parseFloat((fba || 0).toFixed(2)), marketplace: String(l.marketplace || '').toLowerCase() });
    });
    const resolu = rapprocherFraisVentes(transac, ventesParCommande());
    const lignes = transac.filter(t => resolu.has(t)).map(t => ({ ...t, vente: resolu.get(t) }));
    const r = lignes.length ? await ecrireFraisReels(lignes) : { ok: 0, erreurs: 0, deja: 0 };
    return { lignes: liste.length, rapprochees: lignes.length, appliques: r.ok, deja: r.deja, erreurs: r.erreurs, sansVente: transac.length - lignes.length, sansTaux };
}

// ───────── Étape 3 : inventaire FBA ─────────
const cleEcart = (x) => `${x.asin}:${x.sr}>${x.amazon}`;
function ecartsPrecedents() {
    const d = synchroLog.find(s => s.details && s.details.inventaire && Array.isArray(s.details.inventaire.ecarts));
    return new Set(d ? d.details.inventaire.ecarts : []);
}
async function syncInventaire(texte) {
    const a = analyserInventaireAmazon(texte);
    if (a.erreur) return { erreur: a.erreur };
    await loadProducts();
    const R = preparerRecalage(a.asins);
    const vus = ecartsPrecedents();
    const taille = (x) => x.ajout + x.retrait;          // les transferts entrepôt → FBA ne changent pas le total
    const auto = R.plan.filter(x => vus.has(cleEcart(x)) && taille(x) <= SYNC_ECART_MAX_AUTO);
    const enAttente = R.plan.filter(x => !auto.includes(x));
    let applique = { ok: 0, erreurs: 0 };
    if (auto.length) applique = await appliquerPlanRecalage(auto);
    // La page Recalage FBA montre ce qui reste à décider
    recalageData = { ...R, plan: enAttente, identiques: R.identiques + applique.ok };
    return {
        corriges: applique.ok, erreurs: applique.erreurs,
        transferts: auto.reduce((s, x) => s + x.transfert, 0),
        ajouts: auto.reduce((s, x) => s + x.ajout, 0), retraits: auto.reduce((s, x) => s + x.retrait, 0),
        ecarts: enAttente.map(cleEcart),                            // comparés à la prochaine synchro
        aValider: enAttente.filter(x => vus.has(cleEcart(x))).length, // stables mais trop gros pour être automatiques
        nouveaux: enAttente.filter(x => !vus.has(cleEcart(x))).length,
        aVerifier: R.aVerifier.length, sansFiche: R.sansFiche.length,
        aVerifierListe: R.aVerifier.map(x => ({ asin: x.asin, nom: String(x.nom || '').slice(0, 120), sr: x.sr })),
    };
}

// ───────── Synchro complète ─────────
// Étape en cours de la synchro : écrite au journal si elle échoue ou reste bloquée
let synchroEtape = '';
const avecDelai = (promesse, ms, quoi) => Promise.race([promesse, new Promise((_, rej) => setTimeout(() => rej(new Error(quoi + ' : pas de réponse après ' + Math.round(ms / 1000) + ' s')), ms))]);

async function lancerSynchroAuto(d) {
    if (synchroEnCours) return { ok: false, raison: 'occupee' };
    synchroEnCours = true;
    synchroEtape = 'démarrage';
    const details = { debut: new Date().toISOString(), version: d.version || '' };
    let ok = false;
    try {
        // Attendre que les données soient chargées
        synchroEtape = 'chargement des données';
        for (let i = 0; i < 240 && !(typeof products !== 'undefined' && products.length && typeof ventes !== 'undefined' && ventes.length); i++) await attendreMs(500);
        await avecDelai(loadSynchro(), 30000, 'journal');
        await avecDelai(sansInteraction(async () => {
            const etape = async (nom, fn) => {
                synchroEtape = nom;
                try { details[nom] = await avecDelai(fn(), 4 * 60000, nom); } catch (e) { details[nom] = { erreur: e.message }; console.warn('Synchro', nom, e); }
            };
            // Ventes déjà enregistrées par le serveur : on garde seulement ce qu'il a laissé de côté (produits sans fiche)
            if (d.serveur) details.commandes = { importees: 0, parServeur: d.serveur.importees || 0, deja: d.serveur.deja || 0, introuvables: d.serveur.introuvables || [] };
            if (d.commandes && !d.annulSeule) await etape('commandes', () => syncCommandes(d.commandes));
            if (d.commandes) await etape('annulations', () => syncAnnulations(d.commandes));
            if (Array.isArray(d.envois) && d.envois.length) await etape('envois', () => syncEnvois(d.envois));
            if (d.inventaire) await etape('inventaire', () => syncInventaire(d.inventaire));
            if (Array.isArray(d.frais) && d.frais.length) await etape('frais', () => syncFrais(d.frais));
            if (d.remboursements && typeof appliquerRemboursementsAmazon === 'function') await etape('remboursements', () => appliquerRemboursementsAmazon(d.remboursements));
            if (d.stockage && typeof traiterRapportStockage === 'function') await etape('stockage', async () => ({ ok: await traiterRapportStockage(d.stockage, true), mois: d.stockageMois || '' }));
        }), 15 * 60000, 'synchro');
        ok = !(details.commandes && details.commandes.erreur) && !(d.annulSeule && details.annulations && details.annulations.erreur);
    } catch (e) {
        details.plantage = `${synchroEtape} : ${e.message}`;
        console.warn('Synchro Amazon :', e);
    }
    // Le journal est toujours écrit, même en cas d'échec : c'est lui qui dit où ça bloque
    try {
        if (d.erreurs && d.erreurs.length) details.amazon = d.erreurs;
        details.fin = new Date().toISOString();
        let resume = resumeSynchro(details);
        if (details.plantage) resume = 'ÉCHEC — ' + details.plantage + (resume !== 'rien à faire' ? ' · ' + resume : '');
        if (!synchroTableAbsente) {
            const { error } = await sb.from('synchro_amazon').insert([{ user_id: getEffectiveUserId(), resume, details }]);
            if (error) console.warn('Journal synchro:', error.message);
        }
        // Tout recharger (16 000 ventes, 1 000 fiches) fige l'écran plusieurs secondes : seulement si la synchro a changé quelque chose
        const n = (x, k) => (x && !x.erreur && Number(x[k])) || 0;
        const change = details.plantage || n(details.commandes, 'importees') || n(details.annulations, 'annulees') || details.envois || n(details.inventaire, 'corriges')
            || n(details.frais, 'appliques') || n(details.remboursements, 'retours') || n(details.remboursements, 'reclamations') || details.stockage;
        if (change) {
            await Promise.all([loadSynchro(), loadProducts(), loadVentes(), (typeof loadRetours === 'function' ? loadRetours() : Promise.resolve()), (typeof loadReclamations === 'function' ? loadReclamations() : Promise.resolve())]);
            updateDashboard();
        } else await loadSynchro();
        if (document.getElementById('recalage')?.classList.contains('active')) displayRecalage();
        window.postMessage({ type: 'SR_SYNC_FINI', ok, resume }, location.origin);
        toastInfo('Synchro Amazon', resume);
    } catch (e) {
        console.warn('Synchro Amazon (fin) :', e);
        window.postMessage({ type: 'SR_SYNC_FINI', ok: false, resume: e.message }, location.origin);
    } finally {
        synchroEnCours = false;
        synchroEtape = '';
    }
    return { ok };
}

function resumeSynchro(d) {
    const p = [];
    if (d.commandes) p.push(d.commandes.erreur ? 'commandes : ' + d.commandes.erreur : d.commandes.parServeur != null ? 'ventes enregistrées par le serveur' : `${d.commandes.importees} vente(s) importée(s)`);
    if (d.annulations && (d.annulations.erreur || d.annulations.annulees)) p.push(d.annulations.erreur ? 'annulations : ' + d.annulations.erreur : `${d.annulations.annulees} commande(s) annulée(s) retirée(s) (${fmtEur(d.annulations.montant || 0)})`);
    if (d.envois) p.push(d.envois.erreur ? 'envois : ' + d.envois.erreur : `${d.envois.envois} envois lus`);
    if (d.inventaire) p.push(d.inventaire.erreur ? 'inventaire : ' + d.inventaire.erreur : `stock FBA : ${d.inventaire.corriges} produit(s) recalé(s)` + (d.inventaire.aValider ? `, ${d.inventaire.aValider} écart(s) à valider` : ''));
    if (d.frais) p.push(d.frais.erreur ? 'frais : ' + d.frais.erreur : `frais réels : ${d.frais.appliques} vente(s) mise(s) à jour`);
    if (d.remboursements) p.push(d.remboursements.erreur ? 'remboursements : ' + d.remboursements.erreur : `remboursements Amazon : ${d.remboursements.retours} retour(s) et ${d.remboursements.reclamations} réclamation(s) soldé(s)` + (d.remboursements.montant ? ` (${fmtEur(d.remboursements.montant)})` : ''));
    if (d.stockage) p.push(d.stockage.ok ? `stockage ${d.stockage.mois} enregistré` : 'stockage non enregistré');
    if (d.amazon && d.amazon.length) p.push('Amazon : ' + d.amazon.join(' ; '));
    return p.join(' · ') || 'rien à faire';
}

function ilYAHeures(iso) {
    const h = (Date.now() - new Date(iso).getTime()) / 3600000;
    return h < 1 ? 'il y a ' + Math.max(1, Math.round(h * 60)) + ' min' : h < 48 ? 'il y a ' + Math.round(h) + ' h' : 'il y a ' + Math.round(h / 24) + ' jours';
}

// ───────── Synchro par l'API Amazon (serveur) ─────────
// Le serveur Supabase lit Amazon toutes les 2 heures, même PC éteint, et dépose les données dans
// la table synchro_attente. Dès que Stock Radar est ouvert (ordinateur ou téléphone), elles sont
// appliquées ici avec exactement la même logique que la synchro par l'extension.
let synchroApiAbsente = false, synchroApiEnCours = false;
// Quand l'application est restée fermée, les synchros du serveur s'accumulent (une toutes les 10 min).
// Chaque rapport de commandes couvre 1 jour (rapide) ou 3 jours (complète) : une ligne plus récente qui couvre
// la même période rend les précédentes inutiles. On ne saute que les lignes « ordinaires » (commandes seules,
// ou commandes + inventaire + remboursements) ; tout le reste (ancienneté du stock, rattrapage des frais) est rejoué.
function trierRetardSynchro(lignes) {
    const genre = (r) => {
        const k = Object.keys(r.rapports || {}).sort().join(',');
        if (k === 'cmd,leger') return 'rapide';
        if (r.rapports && r.rapports.cmd && !r.rapports.leger && !r.rapports.plan && Object.keys(r.rapports).every(x => ['inv', 'cmd', 'remb'].includes(x))) return 'complete';
        return null;
    };
    const t = (r) => new Date(r.created_at).getTime();
    const fen = (g) => (g === 'complete' ? 3 : 1) * 864e5;
    // Lignes de référence, toujours appliquées : la plus récente de chaque genre
    const ref = {};
    lignes.forEach(r => { const g = genre(r); if (g) ref[g] = r; });
    const garder = [], sauter = [];
    lignes.forEach((r, i) => {
        const g = genre(r);
        // La plus ancienne est toujours rejouée ; une ligne est couverte si une ligne de référence plus récente
        // contient toute la période depuis la ligne précédente (2 h de marge)
        const q = lignes[i - 1];
        const couverte = !!g && !!q && Object.entries(ref).some(([gk, k]) =>
            k !== r && t(k) > t(r) && (g === 'rapide' || gk === 'complete') && t(k) - fen(gk) + 2 * 3600e3 <= t(q));
        if (couverte) sauter.push(r.id); else garder.push(r);
    });
    return { garder, sauter };
}

async function appliquerSynchroServeur() {
    if (synchroApiAbsente || synchroApiEnCours || synchroEnCours) return;
    const uid = getEffectiveUserId();
    if (!uid) return;
    synchroApiEnCours = true;
    try {
        const { data, error } = await sb.from('synchro_attente').select('id,created_at,rapports').eq('user_id', uid)
            .eq('etat', 'pret').is('applique_at', null).order('created_at', { ascending: true }).limit(300);
        if (error) { synchroApiAbsente = true; return; }
        const { garder, sauter } = trierRetardSynchro(data || []);
        // Lignes déjà couvertes par une plus récente (même rapport de commandes, plus large) : marquées sans être rejouées
        for (let i = 0; i < sauter.length; i += 100) {
            await sb.from('synchro_attente').update({ applique_at: new Date().toISOString() })
                .in('id', sauter.slice(i, i + 100)).is('applique_at', null);
        }
        if (sauter.length) console.info(`Synchro serveur : ${sauter.length} synchro(s) en retard couvertes par une plus récente, ignorées`);
        for (const r of garder.slice(0, 6)) {
            if (synchroEnCours) break;
            // Réserver la ligne : un autre appareil ouvert en même temps ne l'appliquera pas une seconde fois
            const { data: pris } = await sb.from('synchro_attente').update({ applique_at: new Date().toISOString() })
                .eq('id', r.id).is('applique_at', null).select('id,created_at,donnees');
            if (!pris || !pris.length) continue;
            const d = { ...(pris[0].donnees || {}) };
            // Le serveur a enregistré ces ventes lui-même ; s'il a échoué, l'application le fait ici comme avant
            if (d.serveur && d.serveur.ok) delete d.commandes; else delete d.serveur;
            // Un inventaire vieux de plus de 3 heures ne tient pas compte des ventes depuis : on ne recale pas avec
            if ((Date.now() - new Date(pris[0].created_at).getTime()) / 3600000 > 3) delete d.inventaire;
            const r2 = await lancerSynchroAuto({ ...d, version: 'API Amazon (serveur)' });
            // Échec des commandes : la ligne est remise en attente pour la prochaine fois
            if (!r2 || !r2.ok) await sb.from('synchro_attente').update({ applique_at: null }).eq('id', r.id);
            if (!r2 || !r2.ok) break;
        }
    } catch (e) { console.warn('Synchro serveur:', e); }
    finally { synchroApiEnCours = false; }
}
// Les ventes arrivent du serveur toutes les 10 minutes : on regarde toutes les 2 minutes, et dès qu'on revient sur l'application
setInterval(() => { if (document.visibilityState === 'visible') appliquerSynchroServeur(); }, 60 * 1000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') appliquerSynchroServeur(); });

// ───────── Ventes enregistrées par le serveur pendant que l'application est ouverte ─────────
// On ne relit que les nouvelles ventes et les fiches touchées : l'écran et le stock restent justes sans tout recharger.
let serveurVuA = new Date().toISOString(), serveurAbsent = false, serveurLecture = false;
async function suivreVentesServeur() {
    if (serveurAbsent || serveurLecture || synchroEnCours || typeof sb === 'undefined' || !currentUser || !ventes.length || !products.length) return;
    serveurLecture = true;
    try {
        const uid = getUserFilter(), filtrer = (q) => uid ? q.eq('user_id', uid) : q;
        const { data, error } = await filtrer(sb.from('import_serveur_journal').select('id,created_at,importees,annulees,produits,ventes_retirees').gt('created_at', serveurVuA)).order('created_at', { ascending: true }).limit(200);
        if (error) { if (/import_serveur_journal|does not exist|schema cache/i.test(error.message || '')) serveurAbsent = true; return; }
        if (!data || !data.length) return;
        const ids = [...new Set(data.flatMap(x => x.produits || []))], retirees = new Set(data.flatMap(x => x.ventes_retirees || []));
        const dernier = ventes.reduce((m, v) => Math.max(m, v.id || 0), 0), nouvelles = [];
        for (let de = 0; ; de += 1000) {
            const r = await filtrer(sb.from('ventes').select('*').gt('id', dernier)).order('id', { ascending: true }).range(de, de + 999);
            if (r.error) return;
            nouvelles.push(...(r.data || [])); if (!r.data || r.data.length < 1000) break;
        }
        for (let i = 0; i < ids.length; i += 100) {
            const r = await sb.from('produits').select('id,qte_fba,qte_fbm,qte_entrepot,quantite,vendu,prix_vente_reel,date_vente,plateforme_vente').in('id', ids.slice(i, i + 100));
            if (r.error) return;
            (r.data || []).forEach(x => { const p = products.find(y => y.id === x.id); if (p) Object.assign(p, x); });
        }
        const connues = new Set(ventes.map(v => v.id));
        ventes = [...nouvelles.filter(v => !connues.has(v.id)).sort((a, b) => b.id - a.id), ...ventes].filter(v => !retirees.has(v.id));
        serveurVuA = data[data.length - 1].created_at;
        updateDashboard();
        if (document.getElementById('ventes')?.classList.contains('active')) displayVentes();
        if (document.getElementById('stock')?.classList.contains('active')) displayStock();
    } catch (e) { console.warn('Ventes du serveur :', e.message || e); }
    finally { serveurLecture = false; }
}
setInterval(() => { if (document.visibilityState === 'visible') suivreVentesServeur(); }, 60 * 1000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') suivreVentesServeur(); });

// ───────── « À faire » ─────────
function lignesAFaireSynchro(ligne) {
    try {
        if (synchroTableAbsente) return;
        const der = synchroLog[0];
        if (!der) {
            ligne(1, 'info', 'Synchro Amazon automatique pas encore lancée', 'Installez l\'extension 0.7 et laissez Chrome ouvert : ventes, envois et stock FBA se mettent à jour seuls', 'Comment', "switchTab('import-amazon')");
            return;
        }
        const h = (Date.now() - new Date(der.created_at).getTime()) / 3600000;
        if (h > 26) ligne(1, 'warn', `Synchro Amazon arrêtée depuis ${ilYAHeures(der.created_at).replace('il y a ', '')}`, 'Ouvrez Chrome et vérifiez que vous êtes connecté à Seller Central', 'Voir', "switchTab('import-amazon')");
        const inv = synchroLog.find(s => s.details && s.details.inventaire && !s.details.inventaire.erreur);
        if (inv && inv.details.inventaire.aValider) ligne(inv.details.inventaire.aValider, 'warn', `Écart${inv.details.inventaire.aValider > 1 ? 's' : ''} de stock FBA trop important${inv.details.inventaire.aValider > 1 ? 's' : ''} pour être corrigé${inv.details.inventaire.aValider > 1 ? 's' : ''} seul${inv.details.inventaire.aValider > 1 ? 's' : ''}`, 'Plus de 10 unités d\'écart avec Amazon : à vérifier puis valider', 'Voir', "switchTab('recalage')");
        // Commandes Amazon écartées car le produit n'a pas de fiche : leurs ventes ne sont pas comptées
        const logCmd = synchroLog.find(x => x.details && x.details.commandes && Array.isArray(x.details.commandes.introuvables));
        if (logCmd) {
            const limite = dateLocaleISO(new Date(Date.now() - 4 * 86400000));
            const par = {};
            logCmd.details.commandes.introuvables.filter(x => !x.date || x.date >= limite).forEach(x => {
                const k = x.asin || x.sku; if (!k) return;
                (par[k] = par[k] || { nom: x.nom, n: 0 }).n += (x.qte || 1);
            });
            const liste = Object.values(par);
            if (liste.length) {
                const unites = liste.reduce((t, x) => t + x.n, 0);
                ligne(liste.length, 'warn', `${liste.length} produit${liste.length > 1 ? 's' : ''} vendu${liste.length > 1 ? 's' : ''} sur Amazon sans fiche (${unites} vente${unites > 1 ? 's' : ''} non comptée${unites > 1 ? 's' : ''})`,
                    liste.slice(0, 3).map(x => String(x.nom || '').slice(0, 40)).join(' · ') + (liste.length > 3 ? ' …' : '') + ' — créez la fiche (avec l\'ASIN) pour que ces ventes soient importées', 'Voir', "switchTab('import-amazon')");
            }
        }
    } catch (e) { console.warn('À faire (synchro):', e); }
}

// Bandeau d'état dans Import Amazon
function displaySynchroEtat() {
    const z = document.getElementById('synchro-etat');
    if (!z) return;
    if (synchroTableAbsente) { z.innerHTML = '<span class="sous-prix">Journal de synchro indisponible (migration-synchro.sql).</span>'; return; }
    if (!synchroLog.length) { z.innerHTML = '<span class="sous-prix">Aucune synchro automatique reçue pour l\'instant.</span>'; return; }
    z.innerHTML = synchroLog.slice(0, 8).map(s => `<div style="padding:6px 0;border-bottom:1px solid var(--border);"><strong>${new Date(s.created_at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}</strong> · ${escapeHtml(s.resume || '')}</div>`).join('');
}

// Message de l'extension (même fenêtre)
window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.type !== 'SR_SYNC_AUTO') return;
    lancerSynchroAuto(e.data);
});

// ───────── Alertes sur le téléphone (ntfy) : le serveur surveille toutes les 20 minutes, même application fermée ─────────
// Le sujet tient lieu de mot de passe : long et tiré au hasard. Il est enregistré sur le compte.
function sujetAlerte() { return typeof reglageRenta === 'function' ? reglageRenta('alerte-ntfy', '') : ''; }
function afficherAlerteReglage() {
    const i = document.getElementById('alerte-ntfy'), e = document.getElementById('alerte-etat');
    if (!i) return;
    if (document.activeElement !== i) i.value = sujetAlerte();
    if (e) e.textContent = sujetAlerte() ? 'Alertes activées sur le sujet ci-dessus. Videz la case et enregistrez pour les couper.' : 'Alertes désactivées : aucun sujet enregistré.';
}
function creerSujetAlerte() {
    const a = new Uint8Array(12); crypto.getRandomValues(a);
    document.getElementById('alerte-ntfy').value = 'stockradar-' + Array.from(a, x => x.toString(36).padStart(2, '0')).join('').slice(0, 20);
}
function enregistrerSujetAlerte() {
    const v = document.getElementById('alerte-ntfy').value.trim();
    if (v && !/^[A-Za-z0-9_-]{12,64}$/.test(v)) return toastError('Sujet refusé', '12 à 64 caractères : lettres, chiffres, tirets. Utilisez « Créer un sujet ».');
    setReglageRenta('alerte-ntfy', v);
    afficherAlerteReglage();
    toastSuccess('Alertes', v ? 'Sujet enregistré. Abonnez-vous à ce sujet dans l\'application ntfy, puis testez.' : 'Alertes coupées.');
}
async function testerAlerte() {
    const v = sujetAlerte();
    if (!v) return toastError('Aucun sujet', 'Créez un sujet et enregistrez-le d\'abord.');
    try {
        const r = await fetch('https://ntfy.sh/', { method: 'POST', body: JSON.stringify({ topic: v, title: 'Stock Radar', message: 'Test : les alertes arrivent bien sur ce téléphone.', tags: ['white_check_mark'] }) });
        if (!r.ok) throw new Error('ntfy a répondu ' + r.status);
        toastSuccess('Test envoyé', 'La notification doit arriver dans quelques secondes.');
    } catch (e) { toastError('Test impossible', e.message); }
}
document.addEventListener('click', () => setTimeout(afficherAlerteReglage, 50));

// ───────── Import des ventes par le serveur, à blanc : bilan des comparaisons ─────────
let importBlancVu = 0;
async function afficherImportBlanc(force) {
    const z = document.getElementById('import-blanc');
    if (!z || !z.offsetParent || typeof sb === 'undefined') return;
    if (!force && Date.now() - importBlancVu < 60000) return;
    importBlancVu = Date.now();
    const uid = typeof getEffectiveUserId === 'function' ? getEffectiveUserId() : null; if (!uid) return;
    // Enregistrement par le serveur activé pour ce compte : on montre ce qu'il fait, plus la comparaison
    const { data: act } = await sb.from('import_serveur').select('actif,depuis').eq('user_id', uid).limit(1);
    if (act && act[0] && act[0].actif) {
        const titre = document.getElementById('import-blanc-titre'), texte = document.getElementById('import-blanc-texte');
        if (titre) titre.textContent = '✅ Ventes enregistrées par le serveur';
        if (texte) texte.textContent = 'Les ventes Amazon, leur stock et leurs frais estimés s\'enregistrent toutes les 10 minutes, même quand Stock Radar est fermé. Les commandes annulées sont retirées de la même façon. Les produits sans fiche restent de côté.';
        const { data: J } = await sb.from('import_serveur_journal').select('created_at,importees,annulees,erreurs').eq('user_id', uid).order('id', { ascending: false }).limit(300);
        const jour = new Date(); jour.setHours(0, 0, 0, 0);
        const auj = (J || []).filter(x => new Date(x.created_at) >= jour), som = (k) => auj.reduce((t, x) => t + (x[k] || 0), 0), pannes = auj.reduce((t, x) => t + (x.erreurs || []).length, 0);
        z.innerHTML = `<div style="font-size:14px;"><strong>${som('importees')}</strong> vente(s) enregistrée(s) aujourd'hui${som('annulees') ? ` · <strong>${som('annulees')}</strong> annulée(s) retirée(s)` : ''}${pannes ? ` · <span style="color:var(--danger)"><strong>${pannes}</strong> erreur(s), reprises à l'ouverture de l'application</span>` : ''}</div>
            ${J && J[0] ? `<div>Dernier enregistrement : ${new Date(J[0].created_at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}</div>` : '<div>Aucune vente enregistrée par le serveur pour l\'instant.</div>'}`;
        return;
    }
    const { data, error } = await sb.from('import_blanc').select('cle,date_vente,asin,qte,total,etat,resultat,ecart,created_at').eq('user_id', uid).gte('created_at', new Date(Date.now() - 30 * 864e5).toISOString()).order('created_at', { ascending: false }).limit(2000);
    if (error) { z.textContent = 'Bilan indisponible : ' + error.message; return; }
    const L = data || [];
    if (!L.length) { z.innerHTML = 'Aucune prévision pour l\'instant : la première arrive avec les prochaines commandes (toutes les 10 minutes).'; return; }
    const n = (r) => L.filter(x => x.resultat === r).length;
    const ident = n('identique'), ecarts = L.filter(x => x.resultat === 'ecart'), abs = n('absente'), att = L.filter(x => !x.resultat).length;
    const compares = ident + ecarts.length;
    const taux = compares ? Math.round(ident / compares * 1000) / 10 : null;
    const depuis = new Date(L[L.length - 1].created_at).toLocaleDateString('fr-FR');
    z.innerHTML = `<div style="display:flex;gap:18px;flex-wrap:wrap;font-size:14px;margin-bottom:6px;">
            <span><strong>${L.length}</strong> ventes prévues depuis le ${depuis}</span>
            <span style="color:var(--success)"><strong>${ident}</strong> identiques</span>
            <span style="color:${ecarts.length ? 'var(--danger)' : 'inherit'}"><strong>${ecarts.length}</strong> écart(s)</span>
            <span><strong>${att}</strong> en attente de comparaison</span>
            ${abs ? `<span title="Prévues par le serveur, jamais enregistrées par l'application en 3 jours (souvent une commande annulée ensuite)"><strong>${abs}</strong> jamais enregistrée(s)</span>` : ''}
        </div>
        ${taux != null ? `<div><strong>${String(taux).replace('.', ',')} %</strong> de concordance sur ${compares} vente(s) comparée(s).${taux >= 99 && compares >= 150 ? ' Le serveur est prêt à prendre le relais : dites-le pour l\'activer.' : ' Objectif avant de basculer : 99 % sur au moins 150 ventes.'}</div>` : '<div>La comparaison se fait dès que Stock Radar a enregistré les mêmes ventes.</div>'}
        ${ecarts.length ? `<details style="margin-top:6px;"><summary>Voir les écarts</summary><ul style="margin:6px 0 0 18px;">${ecarts.slice(0, 15).map(x => `<li>${escapeHtml(x.date_vente || '')} · ${escapeHtml(x.asin || '')} · ${escapeHtml(x.ecart || '')}</li>`).join('')}</ul></details>` : ''}`;
}
document.addEventListener('click', () => setTimeout(() => afficherImportBlanc().catch(() => {}), 300));
