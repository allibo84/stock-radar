// ═══════════════════════════════════════════════════════════════════
// STOCK RADAR — Argent à récupérer
//  1. Ce qu'Amazon vous doit et qu'il faut lui réclamer :
//     · clients remboursés qui n'ont jamais renvoyé l'article (fenêtre Europe : 45 à 105 jours après le remboursement) ;
//     · envois FBA clôturés avec moins d'unités reçues qu'envoyées ;
//     · unités perdues ou abîmées dans les entrepôts (grand livre des stocks, à déposer ; 60 jours pour réclamer).
//     Pour chaque cas : le texte de la demande à copier dans le support Amazon, et le suivi (réclamé, remboursé…).
//  2. Frais FBA en hausse : la part « frais d'expédition par Amazon » de chaque vente (rapport de transactions)
//     est comparée d'une période à l'autre, produit par produit et pays par pays.
// ═══════════════════════════════════════════════════════════════════

const RECLA_RETOUR_MIN = 45, RECLA_RETOUR_MAX = 105, RECLA_PERTE_MAX = 60;
let reclamations = [], reclamationsTableAbsente = false, grandLivre = null, recupFiltre = 'retour_non_recu';

async function loadReclamations() {
    const uid = getUserFilter();
    let q = sb.from('reclamations').select('*').order('created_at', { ascending: false }).limit(5000);
    if (uid) q = q.eq('user_id', uid);
    const { data, error } = await q;
    if (error) { reclamationsTableAbsente = true; reclamations = []; return; }
    reclamationsTableAbsente = false;
    reclamations = data || [];
}
const reclaPour = (cle) => reclamations.find(r => r.cle === cle);
const joursDepuis = (d) => Math.floor((Date.now() - new Date(String(d).slice(0, 10) + 'T12:00:00').getTime()) / 86400000);

// ───────── Cas 1 : remboursé sans retour ─────────
function casRetoursNonRecus() {
    const enFenetre = [], plusTard = [], trop = [];
    retours.forEach(r => {
        if (r.devenir) return;                         // retour reçu, remboursé par Amazon, ou traité à la main
        if (!r.amazon_order_id) return;
        const j = joursDepuis(r.date_retour);
        const montant = Math.abs(Number(r.montant_produit) || 0) || Math.abs(Number(r.total) || 0);
        const p = r.produit_id ? products.find(x => x.id === r.produit_id) : null;
        const c = { type: 'retour_non_recu', cle: 'retour_non_recu|' + r.amazon_order_id + '|' + (r.sku || ''), ref: r.amazon_order_id, r, p, jours: j, reste: RECLA_RETOUR_MAX - j, montant,
            nom: r.produit_nom || p?.nom || '', asin: r.asin || p?.asin || '', sku: r.sku || '', date: r.date_retour, qte: Math.abs(r.quantite || 1), marketplace: r.marketplace || '' };
        if (j < RECLA_RETOUR_MIN) plusTard.push(c);
        else if (j <= RECLA_RETOUR_MAX) enFenetre.push(c);
        else trop.push(c);
    });
    enFenetre.sort((a, b) => a.reste - b.reste);
    return { enFenetre, plusTard, trop };
}

// ───────── Cas 2 : envois FBA avec unités manquantes ─────────
function casEnvoisManquants() {
    return (typeof envoisFba !== 'undefined' ? envoisFba : [])
        .filter(e => String(e.statut || '').toUpperCase() === 'CLOSED' && (e.qte_envoyee || 0) > (e.qte_recue || 0))
        .map(e => ({ type: 'envoi_manquant', cle: 'envoi_manquant|' + e.shipment_id, ref: e.shipment_id, e, manque: (e.qte_envoyee || 0) - (e.qte_recue || 0),
            jours: joursDepuis(e.date_maj || e.date_creation), nom: e.nom || e.shipment_id, date: String(e.date_maj || e.date_creation || '').slice(0, 10), montant: 0 }))
        .sort((a, b) => a.jours - b.jours);
}

// ───────── Cas 3 : pertes et dommages en entrepôt (grand livre des stocks) ─────────
// Codes motif Amazon : M = égaré, F = retrouvé, E/H/K/Q/U/6/7 = abîmé (entrepôt, réception, manutention…).
const MOTIFS_PERTE = new Set(['M', 'E', 'H', 'K', 'Q', 'U', '6', '7']);
function analyserGrandLivre(texte) {
    const lignes = String(texte || '').replace(/^﻿/, '').split(/\r?\n/).filter(l => l.trim());
    if (lignes.length < 2) return null;
    const sep = lignes[0].includes('\t') ? '\t' : ',';
    const decoupe = (l) => sep === '\t' ? l.split('\t') : (l.match(/("([^"]|"")*"|[^,]*)(,|$)/g) || []).map(x => x.replace(/,$/, '').replace(/^"|"$/g, '').replace(/""/g, '"'));
    const h = decoupe(lignes[0]).map(x => x.trim().toLowerCase());
    const col = (...noms) => h.findIndex(x => noms.some(n => x === n || x.includes(n)));
    const iDate = col('date'), iFnsku = col('fnsku'), iAsin = col('asin'), iMsku = col('msku', 'sku'), iTitre = col('title', 'titre'),
        iType = col('event type', "type d'événement", 'type d’événement', 'type'), iQte = col('quantity', 'quantité'), iMotif = col('reason', 'motif', 'raison'),
        iDispo = col('disposition'), iRef = col('reference id', 'référence'), iPays = col('country', 'pays');
    if (iFnsku < 0 || iType < 0 || iQte < 0 || iMotif < 0) return { erreur: 'Colonnes du grand livre non reconnues (FNSKU, Event Type, Quantity, Reason).' };
    const limite = ilYA(RECLA_PERTE_MAX);
    const parFnsku = new Map();
    for (let i = 1; i < lignes.length; i++) {
        const c = decoupe(lignes[i]);
        if (!/adjust|ajust/i.test(c[iType] || '')) continue;
        const motif = String(c[iMotif] || '').trim().toUpperCase();
        if (!MOTIFS_PERTE.has(motif) && motif !== 'F') continue;
        const d = iDate > -1 ? normaliserDateLivre(c[iDate]) : '';
        if (d && d < limite) continue;
        const f = String(c[iFnsku] || '').trim(); if (!f) continue;
        if (!parFnsku.has(f)) parFnsku.set(f, { fnsku: f, asin: iAsin > -1 ? String(c[iAsin] || '').trim().toUpperCase() : '', sku: iMsku > -1 ? String(c[iMsku] || '').trim() : '', nom: iTitre > -1 ? String(c[iTitre] || '').trim() : '', perdu: 0, retrouve: 0, evts: [] });
        const x = parFnsku.get(f), q = parseInt(c[iQte]) || 0;
        if (motif === 'F') x.retrouve += Math.max(0, q);
        else if (q < 0) { x.perdu += -q; x.evts.push({ date: d, motif, q: -q, ref: iRef > -1 ? c[iRef] : '', centre: '', dispo: iDispo > -1 ? c[iDispo] : '', pays: iPays > -1 ? c[iPays] : '' }); }
    }
    // Déjà remboursé par Amazon (ajustements « remboursement FBA » du rapport de transactions, même SKU, 60 derniers jours)
    const rembParSku = {};
    (typeof amazonOps !== 'undefined' ? amazonOps : []).forEach(o => {
        if (o.categorie !== 'remboursement_fba' || String(o.date_op || '') < limite) return;
        const k = String(o.sku || '').trim(); if (k) rembParSku[k] = (rembParSku[k] || 0) + Math.abs(o.quantite || 1);
    });
    const cas = [];
    parFnsku.forEach(x => {
        const net = x.perdu - x.retrouve - (rembParSku[x.sku] || 0);
        if (net <= 0) return;
        const p = products.find(q => x.asin && String(q.asin || '').toUpperCase() === x.asin && (q.prix_achat || 0) > 0);
        const der = x.evts.map(e => e.date).sort().pop() || '';
        cas.push({ type: 'perte_entrepot', cle: 'perte_entrepot|' + x.fnsku + '|' + der, ref: x.fnsku, x, net, p, nom: x.nom || p?.nom || '', asin: x.asin, sku: x.sku, date: der,
            jours: der ? joursDepuis(der) : 0, reste: der ? RECLA_PERTE_MAX - joursDepuis(der) : RECLA_PERTE_MAX, montant: p ? +(p.prix_achat * net).toFixed(2) : 0 });
    });
    return { cas: cas.sort((a, b) => a.reste - b.reste), lignes: lignes.length - 1 };
}
function normaliserDateLivre(s) {
    s = String(s || '').trim();
    let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/); if (m) return `${m[1]}-${m[2]}-${m[3]}`;
    m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/); if (m) return `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;   // format américain du rapport
    m = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})/); if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    return '';
}
function deposerGrandLivre(input) {
    const f = input.files && input.files[0]; if (!f) return;
    const lect = new FileReader();
    lect.onload = () => {
        const a = analyserGrandLivre(String(lect.result));
        input.value = '';
        if (!a || a.erreur) return toastError('Fichier non reconnu', (a && a.erreur) || 'Déposez le grand livre des stocks (vue détaillée) de Seller Central.');
        grandLivre = a;
        recupFiltre = 'perte_entrepot';
        displayRecuperer();
        toastSuccess('Grand livre analysé', `${a.lignes} lignes · ${a.cas.length} produit(s) avec des pertes à réclamer`);
    };
    lect.readAsText(f);
}

// ───────── Textes de demande ─────────
function texteDemande(c) {
    const date = (d) => d ? new Date(String(d).slice(0, 10) + 'T12:00:00').toLocaleDateString('fr-FR') : '';
    if (c.type === 'retour_non_recu') return `Objet : Remboursement client sans retour de l'article – commande ${c.ref}

Bonjour,

Le client de la commande ${c.ref} a été remboursé le ${date(c.date)} (${c.marketplace || 'Amazon'}), il y a ${c.jours} jours.
Article : ${c.nom}${c.asin ? ` – ASIN ${c.asin}` : ''}${c.sku ? ` – SKU ${c.sku}` : ''} – quantité ${c.qte}.
Le rapport des retours clients Expédié par Amazon ne montre aucun retour de cet article dans vos centres de distribution.
Conformément à la politique de remboursement des stocks FBA (retours clients), merci de vérifier ce dossier et de me rembourser l'article.

Cordialement,
AB 84 STORE`;
    if (c.type === 'envoi_manquant') return `Objet : Unités manquantes à la réception – envoi ${c.ref}

Bonjour,

L'envoi ${c.ref}${c.nom && c.nom !== c.ref ? ` (« ${c.nom} »)` : ''} est clôturé depuis le ${date(c.date)}.
Unités envoyées : ${c.e.qte_envoyee} – unités reçues : ${c.e.qte_recue} – soit ${c.manque} unité(s) manquante(s).
Merci de lancer une enquête de rapprochement sur cet envoi et de me rembourser les unités qui ne seraient pas retrouvées. Je peux fournir les factures et la preuve de livraison du transporteur si nécessaire.

Cordialement,
AB 84 STORE`;
    return `Objet : Stock perdu ou endommagé dans un centre de distribution – FNSKU ${c.ref}

Bonjour,

Le grand livre des stocks montre ${c.net} unité(s) perdue(s) ou endommagée(s) dans vos centres de distribution, non retrouvées et non remboursées :
Article : ${c.nom}${c.asin ? ` – ASIN ${c.asin}` : ''}${c.sku ? ` – SKU ${c.sku}` : ''} – FNSKU ${c.ref}.
${c.x.evts.slice(0, 10).map(e => `• ${date(e.date)} : ${e.q} unité(s), code motif ${e.motif}${e.ref ? `, référence ${e.ref}` : ''}`).join('\n')}
Merci de me rembourser ces unités conformément à la politique de remboursement des stocks FBA perdus et endommagés.

Cordialement,
AB 84 STORE`;
}
function copierDemande(i) {
    const c = (window.__recupCas || [])[i]; if (!c) return;
    navigator.clipboard.writeText(texteDemande(c)).then(() => toastSuccess('Demande copiée', 'Collez-la dans le support Amazon (Seller Central › Aide › Contacter le support).'));
}
async function marquerReclamation(i, statut) {
    const c = (window.__recupCas || [])[i]; if (!c) return;
    if (reclamationsTableAbsente) return toastWarning('Migration à exécuter', 'Lancez migration-reclamations.sql dans Supabase.');
    let numero = '', obtenu = null;
    if (statut === 'reclame') numero = (prompt('Numéro du dossier Amazon (facultatif) :', '') || '').trim();
    if (statut === 'rembourse') { const v = prompt('Montant remboursé par Amazon (€) :', c.montant ? String(c.montant) : ''); if (v === null) return; obtenu = parseFloat(String(v).replace(',', '.')) || 0; }
    const exist = reclaPour(c.cle);
    const ligne = { user_id: getEffectiveUserId(), cle: c.cle, type: c.type, statut, reference: c.ref, montant_estime: c.montant || 0, ...(numero ? { numero_dossier: numero } : {}), ...(obtenu !== null ? { montant_obtenu: obtenu } : {}), ...(!exist && statut === 'reclame' ? { date_reclamation: dateLocaleISO(new Date()) } : {}) };
    const { error } = await sb.from('reclamations').upsert([ligne], { onConflict: 'user_id,cle' });
    if (error) return toastError('Non enregistré', error.message);
    await loadReclamations();
    displayRecuperer();
}

// ───────── Remboursements versés par Amazon (rapport « Remboursements FBA », synchro par le serveur) ─────────
// Quand Amazon paie un retour jamais revenu, le retour passe à « Remboursé par Amazon » et la réclamation
// correspondante (même commande, ou même n° de dossier) est soldée. Un choix fait à la main n'est jamais écrasé.
async function appliquerRemboursementsAmazon(texte) {
    const L = String(texte || '').replace(/^\uFEFF/, '').split(/\r?\n/).filter(l => l.trim());
    if (L.length < 2) return { lignes: 0, retours: 0, reclamations: 0, montant: 0 };
    const h = L[0].split('\t').map(x => x.trim().toLowerCase());
    const ix = (n) => h.indexOf(n);
    if (ix('reimbursement-id') < 0) return { erreur: 'rapport des remboursements non reconnu' };
    if (typeof chargerTauxBce === 'function') await chargerTauxBce();
    const val = (x, k) => (ix(k) < 0 ? '' : String(x[ix(k)] || '').trim());
    // Total par commande et par n° de dossier (un remboursement peut tenir sur plusieurs lignes)
    const parCommande = new Map(), parDossier = new Map();
    const vus = new Set();
    for (const l of L.slice(1)) {
        const x = l.split('\t');
        const id = val(x, 'reimbursement-id') + '|' + val(x, 'sku');
        if (vus.has(id)) continue;
        vus.add(id);
        const date = val(x, 'approval-date').slice(0, 10);
        let montant = parseFloat(val(x, 'amount-total').replace(',', '.')) || 0;
        const devise = val(x, 'currency-unit') || 'EUR';
        if (devise !== 'EUR' && montant) { const v = versEur(montant, devise, date); montant = v === null ? 0 : v; }
        const ajouter = (m, k) => { if (!k) return; const o = m.get(k) || { montant: 0, date: '', sku: new Set() }; o.montant += montant; o.date = o.date > date ? o.date : date; o.sku.add(val(x, 'sku').toUpperCase()); m.set(k, o); };
        ajouter(parCommande, val(x, 'amazon-order-id'));
        ajouter(parDossier, val(x, 'case-id'));
    }
    const uid = getEffectiveUserId();
    let nRetours = 0, nRecla = 0, total = 0;
    // 1. Retours sans devenir dont la commande a été remboursée par Amazon
    for (const r of (typeof retours !== 'undefined' ? retours : [])) {
        if (r.devenir || !r.amazon_order_id) continue;
        const p = parCommande.get(r.amazon_order_id);
        if (!p || p.montant <= 0) continue;
        if (r.sku && p.sku.size && !p.sku.has(String(r.sku).toUpperCase())) continue;
        const maj = { devenir: 'rembourse_amazon', devenir_source: 'amazon_api', valeur_recuperee: +p.montant.toFixed(2), date_devenir: p.date || dateLocaleISO(new Date()) };
        const { error } = await sb.from('retours').update(maj).eq('id', r.id);
        if (!error) { nRetours++; total += p.montant; }
    }
    // 2. Réclamations en cours : même commande (retour non reçu) ou même n° de dossier
    for (const c of reclamations) {
        if (c.statut === 'rembourse') continue;
        const ref = String(c.reference || '');
        const p = (c.numero_dossier && parDossier.get(String(c.numero_dossier).trim())) || (c.type === 'retour_non_recu' && parCommande.get(ref));
        if (!p || p.montant <= 0) continue;
        const { error } = await sb.from('reclamations').update({ statut: 'rembourse', montant_obtenu: +p.montant.toFixed(2), note: ((c.note || '') + ' · remboursé par Amazon le ' + p.date).trim() }).eq('id', c.id);
        if (!error) nRecla++;
    }
    // 3. Retours remboursés automatiquement, sans réclamation : on les note comme soldés pour le suivi
    for (const r of (typeof retours !== 'undefined' ? retours : [])) {
        const p = r.amazon_order_id && parCommande.get(r.amazon_order_id);
        if (!p || p.montant <= 0) continue;
        const cle = 'retour_non_recu|' + r.amazon_order_id + '|' + (r.sku || '');
        if (reclaPour(cle)) continue;
        if (r.sku && p.sku.size && !p.sku.has(String(r.sku).toUpperCase())) continue;
        const { error } = await sb.from('reclamations').upsert([{ user_id: uid, cle, type: 'retour_non_recu', statut: 'rembourse', reference: r.amazon_order_id, montant_estime: Math.abs(Number(r.montant_produit) || 0), montant_obtenu: +p.montant.toFixed(2), note: 'remboursé par Amazon sans réclamation le ' + p.date }], { onConflict: 'user_id,cle', ignoreDuplicates: true });
        if (!error) nRecla++;
    }
    await loadReclamations();
    return { lignes: vus.size, commandes: parCommande.size, retours: nRetours, reclamations: nRecla, montant: +total.toFixed(2) };
}

// ───────── 2. Frais FBA en hausse ─────────
function fraisFbaEnHausse() {
    const d30 = ilYA(30), d150 = ilYA(150);
    const parCle = new Map();
    ventes.forEach(v => {
        if (!(v.frais_fba > 0) || !/^Amazon FBA/.test(v.canal || '')) return;
        const d = String(v.date_vente || '').slice(0, 10); if (d < d150) return;
        const p = v.produit_id ? products.find(x => x.id === v.produit_id) : null;
        const asin = String(p?.asin || '').toUpperCase(); if (!asin) return;
        const k = asin + '|' + (v.marketplace || '');
        if (!parCle.has(k)) parCle.set(k, { asin, marketplace: v.marketplace || '', nom: p?.nom || v.produit_nom || '', id: p?.id, recents: [], avant: [] });
        const u = v.frais_fba / (v.quantite || 1);
        (d >= d30 ? parCle.get(k).recents : parCle.get(k).avant).push({ u, d, prix: (v.prix_total || 0) / (v.quantite || 1) });
    });
    const med = (l) => { const s = l.map(x => x.u).sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0; };
    const out = [];
    parCle.forEach(x => {
        if (x.recents.length < 2 || x.avant.length < 2) return;
        const avant = med(x.avant), maint = med(x.recents);
        if (maint - avant >= 0.15 && maint / avant >= 1.05) out.push({ ...x, avant, maint, hausse: maint - avant, depuis: x.recents.map(r => r.d).sort()[0], ventesMois: x.recents.length });
    });
    return out.sort((a, b) => (b.hausse * b.ventesMois) - (a.hausse * a.ventesMois));
}

// ───────── Page ─────────
function setRecupFiltre(v) { recupFiltre = v; displayRecuperer(); }
function displayRecuperer() {
    const c = document.getElementById('recuperer-container');
    if (!c) return;
    const r = casRetoursNonRecus(), env = casEnvoisManquants(), pertes = grandLivre ? grandLivre.cas : [];
    const statutDe = (x) => reclaPour(x.cle)?.statut || '';
    const ouverts = (l) => l.filter(x => !['rembourse', 'refuse', 'ignore'].includes(statutDe(x)));
    const aReclamer = (l) => l.filter(x => !statutDe(x));
    const somme = (l) => l.reduce((s, x) => s + (x.montant || 0), 0);
    const obtenu = reclamations.reduce((s, x) => s + (Number(x.montant_obtenu) || 0), 0);
    const hausse = fraisFbaEnHausse();
    const p = document.getElementById('recuperer-pastilles');
    if (p) p.innerHTML = pastillesHtml([
        ['retour_non_recu', 'Remboursés sans retour', aReclamer(r.enFenetre).length],
        ['envoi_manquant', 'Envois incomplets', aReclamer(env).length],
        ['perte_entrepot', 'Pertes en entrepôt', aReclamer(pertes).length],
        ['suivi', 'Demandes en cours', reclamations.filter(x => x.statut === 'reclame').length],
        ['frais', 'Frais FBA en hausse', hausse.length],
    ], recupFiltre, 'setRecupFiltre');

    let h = `<div class="retours-bilan">
        <div><span>Remboursés sans retour, à réclamer</span><strong>${fmtEur(somme(aReclamer(r.enFenetre)))}</strong><small>${aReclamer(r.enFenetre).length} commande(s) entre ${RECLA_RETOUR_MIN} et ${RECLA_RETOUR_MAX} jours</small></div>
        <div><span>Envois incomplets</span><strong>${aReclamer(env).reduce((s, x) => s + x.manque, 0)} u.</strong><small>${aReclamer(env).length} envoi(s) clôturé(s)</small></div>
        <div><span>Demandes en cours</span><strong>${reclamations.filter(x => x.statut === 'reclame').length}</strong><small>${fmtEur(reclamations.filter(x => x.statut === 'reclame').reduce((s, x) => s + (Number(x.montant_estime) || 0), 0))} estimés</small></div>
        <div><span>Déjà récupéré</span><strong style="color:var(--success);">${fmtEur(obtenu)}</strong><small>${reclamations.filter(x => x.statut === 'rembourse').length} demande(s) remboursée(s)</small></div>
    </div>`;
    if (reclamationsTableAbsente) h += '<div class="retours-aide" style="display:block;">Pour suivre vos demandes, lancez migration-reclamations.sql dans Supabase.</div>';

    const etat = (x) => { const s = statutDe(x); return s ? `<span class="pill ${s === 'rembourse' ? 'pill-ok' : s === 'reclame' ? 'pill-info' : 'pill-neutre'}">${({ reclame: 'Réclamé', rembourse: 'Remboursé', refuse: 'Refusé', ignore: 'Ignoré' })[s]}</span>${reclaPour(x.cle)?.numero_dossier ? `<div class="sous-prix">dossier ${escapeHtml(reclaPour(x.cle).numero_dossier)}</div>` : ''}` : ''; };
    const actions = (i, x) => `<div style="display:flex;gap:6px;flex-wrap:wrap;"><button type="button" class="scan-button export" onclick="copierDemande(${i})">Copier la demande</button>${statutDe(x) !== 'reclame' ? `<button type="button" class="scan-button export" onclick="marquerReclamation(${i},'reclame')">Réclamé</button>` : ''}<button type="button" class="scan-button export" onclick="marquerReclamation(${i},'rembourse')">Remboursé</button><button type="button" class="scan-button export" onclick="marquerReclamation(${i},'${statutDe(x) === 'reclame' ? 'refuse' : 'ignore'}')">${statutDe(x) === 'reclame' ? 'Refusé' : 'Ignorer'}</button></div>`;
    const tab = (entetes, lignes) => `<div class="products-table"><table class="achats-table"><thead><tr>${entetes.map(e => `<th${e[1] ? ' class="num"' : ''}>${e[0]}</th>`).join('')}</tr></thead><tbody>${lignes.join('')}</tbody></table></div>`;
    const lien = '<a href="https://sellercentral.amazon.fr/cu/contact-us" target="_blank" rel="noopener">Seller Central › Aide › Contacter le support</a>';
    let cas = [];

    if (recupFiltre === 'retour_non_recu') {
        cas = ouverts(r.enFenetre);
        h += `<p class="sous-prix">Client remboursé, article jamais revenu chez Amazon d'après le rapport des retours. En Europe, la demande se fait entre ${RECLA_RETOUR_MIN} et ${RECLA_RETOUR_MAX} jours après le remboursement : les plus urgentes sont en haut. Copiez la demande et collez-la dans ${lien}. ${r.plusTard.length} autre(s) seront réclamables plus tard ; ${r.trop.length} ont dépassé le délai.</p>
        <p class="sous-prix">À vérifier d'abord : que le rapport des retours clients a bien été importé jusqu'à aujourd'hui (Retours › rapport Amazon), sinon un article revenu peut apparaître ici.</p>`;
        h += cas.length ? tab([['Commande'], ['Produit'], ['Remboursé le'], ['Jours restants', 1], ['Montant', 1], ['Suivi'], ['']], cas.map((x, i) => `<tr style="cursor:default;"><td><code>${escapeHtml(x.ref)}</code><div class="sous-prix">${escapeHtml(x.marketplace)}</div></td><td>${escapeHtml(x.nom)}${x.asin ? `<div class="sous-prix">ASIN ${escapeHtml(x.asin)}</div>` : ''}</td><td>${new Date(x.date + 'T12:00:00').toLocaleDateString('fr-FR')}</td><td class="num" style="${x.reste <= 15 ? 'color:var(--danger);font-weight:700;' : ''}">${x.reste} j</td><td class="num">${fmtEur(x.montant)}</td><td>${etat(x)}</td><td>${actions(i, x)}</td></tr>`)) : '<div class="empty-state"><h3>Rien à réclamer dans la fenêtre</h3></div>';
    } else if (recupFiltre === 'envoi_manquant') {
        cas = ouverts(env);
        h += `<p class="sous-prix">Envois clôturés par Amazon avec moins d'unités reçues qu'envoyées. Réclamez sans tarder après la clôture, en commençant par les plus récents. Amazon peut avoir déjà retrouvé ou remboursé une partie des unités : vérifiez sur la page de l'envoi avant d'envoyer la demande.</p>`;
        h += cas.length ? tab([['Envoi'], ['Clôturé le'], ['Envoyées', 1], ['Reçues', 1], ['Manquantes', 1], ['Suivi'], ['']], cas.map((x, i) => `<tr style="cursor:default;"><td><code>${escapeHtml(x.ref)}</code><div class="sous-prix">${escapeHtml(x.nom)}</div></td><td>${x.date ? new Date(x.date + 'T12:00:00').toLocaleDateString('fr-FR') : '–'}</td><td class="num">${x.e.qte_envoyee}</td><td class="num">${x.e.qte_recue}</td><td class="num"><strong>${x.manque}</strong></td><td>${etat(x)}</td><td>${actions(i, x)}</td></tr>`)) : '<div class="empty-state"><h3>Aucun envoi incomplet</h3></div>';
    } else if (recupFiltre === 'perte_entrepot') {
        cas = ouverts(pertes);
        h += `<p class="sous-prix">Unités égarées ou abîmées dans les entrepôts Amazon sur les ${RECLA_PERTE_MAX} derniers jours (le délai pour réclamer), moins celles retrouvées et celles déjà remboursées. Source : Seller Central › Rapports › Expédié par Amazon › Grand livre des stocks, vue détaillée, 60 derniers jours, téléchargé en .csv.</p>
        <label class="scan-button" style="cursor:pointer;display:inline-block;margin-bottom:12px;">Déposer le grand livre (.csv)<input type="file" accept=".csv,.txt,.tsv" style="display:none;" onchange="deposerGrandLivre(this)"></label>`;
        if (!grandLivre) h += '<div class="empty-state"><h3>Grand livre pas encore déposé</h3><p>Il n\'est gardé que le temps de la page : redéposez-le à chaque vérification.</p></div>';
        else h += cas.length ? tab([['Produit'], ['Perdues', 1], ['Dernière perte'], ['Jours restants', 1], ['Valeur (achat)', 1], ['Suivi'], ['']], cas.map((x, i) => `<tr style="cursor:default;"><td>${escapeHtml(x.nom)}<div class="sous-prix">FNSKU ${escapeHtml(x.ref)}${x.asin ? ' · ASIN ' + escapeHtml(x.asin) : ''}</div></td><td class="num"><strong>${x.net}</strong></td><td>${x.date ? new Date(x.date + 'T12:00:00').toLocaleDateString('fr-FR') : '–'}</td><td class="num" style="${x.reste <= 15 ? 'color:var(--danger);font-weight:700;' : ''}">${x.reste} j</td><td class="num">${x.montant ? fmtEur(x.montant) : '–'}</td><td>${etat(x)}</td><td>${actions(i, x)}</td></tr>`)) : '<div class="empty-state"><h3>Aucune perte non remboursée</h3></div>';
    } else if (recupFiltre === 'suivi') {
        const l = reclamations;
        h += l.length ? tab([['Type'], ['Référence'], ['Réclamé le'], ['Dossier'], ['Estimé', 1], ['Obtenu', 1], ['Statut']], l.map(x => `<tr style="cursor:default;"><td>${({ retour_non_recu: 'Remboursé sans retour', envoi_manquant: 'Envoi incomplet', perte_entrepot: 'Perte en entrepôt' })[x.type] || x.type}</td><td><code>${escapeHtml(x.reference || '')}</code></td><td>${x.date_reclamation ? new Date(x.date_reclamation + 'T12:00:00').toLocaleDateString('fr-FR') : '–'}</td><td>${escapeHtml(x.numero_dossier || '–')}</td><td class="num">${x.montant_estime ? fmtEur(x.montant_estime) : '–'}</td><td class="num">${x.montant_obtenu != null ? fmtEur(x.montant_obtenu) : '–'}</td><td>${({ reclame: 'Réclamé', rembourse: 'Remboursé', refuse: 'Refusé', ignore: 'Ignoré' })[x.statut] || x.statut}</td></tr>`)) : '<div class="empty-state"><h3>Aucune demande enregistrée</h3></div>';
    } else if (recupFiltre === 'frais') {
        h += `<p class="sous-prix">Frais d'expédition par Amazon par unité, ventes des 30 derniers jours comparées aux 4 mois d'avant, produit par produit et pays par pays (hausse d'au moins 5 % et 0,15 €). Une hausse vient souvent d'un changement de catégorie de taille : vérifiez les dimensions dans Seller Central et contestez si elles sont fausses, ou revoyez le prix. Ce suivi se remplit avec les frais réels appliqués à partir de maintenant.</p>`;
        h += hausse.length ? tab([['Produit'], ['Pays'], ['Avant', 1], ['Maintenant', 1], ['Hausse / unité', 1], ['Ventes 30 j', 1]], hausse.map(x => `<tr style="cursor:${x.id ? 'pointer' : 'default'};" ${x.id ? `onclick="openProductModal(${x.id})"` : ''}><td>${escapeHtml(x.nom)}<div class="sous-prix">ASIN ${escapeHtml(x.asin)}</div></td><td>${escapeHtml(x.marketplace || '–')}</td><td class="num">${fmtEur(x.avant)}</td><td class="num">${fmtEur(x.maint)}</td><td class="num" style="color:var(--danger);font-weight:700;">+${fmtEur(x.hausse)}</td><td class="num">${x.ventesMois}</td></tr>`)) : `<div class="empty-state"><h3>Aucune hausse repérée</h3><p>${ventes.some(v => v.frais_fba > 0) ? 'Les frais FBA de vos produits sont stables.' : 'Pas encore de données : elles arrivent avec les prochains rapports de transactions.'}</p></div>`;
    }
    c.innerHTML = h;
    window.__recupCas = cas;
}

// ───────── « À faire » ─────────
function lignesAFaireRecuperer(ligne) {
    try {
        const r = casRetoursNonRecus().enFenetre.filter(x => !reclaPour(x.cle));
        if (r.length) {
            const urgents = r.filter(x => x.reste <= 15).length;
            ligne(r.length, urgents ? 'danger' : 'warn', `Remboursement${r.length > 1 ? 's' : ''} client sans retour à réclamer à Amazon`, `${fmtEur(r.reduce((s, x) => s + x.montant, 0))}${urgents ? ` · ${urgents} à faire sous 15 jours` : ''}`, 'Réclamer', "switchTab('recuperer');setRecupFiltre('retour_non_recu')");
        }
        const h = fraisFbaEnHausse();
        if (h.length) ligne(h.length, 'warn', `Produit${h.length > 1 ? 's' : ''} dont les frais FBA ont augmenté`, h.slice(0, 3).map(x => x.nom).join(' · '), 'Voir', "switchTab('recuperer');setRecupFiltre('frais')");
    } catch (e) { console.warn('À faire (récupérer):', e); }
}
