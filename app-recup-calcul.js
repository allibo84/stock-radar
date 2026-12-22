// ═══════════════════════════════════════════════════════════════════
// STOCK RADAR — Argent à récupérer : le calcul (sans écran ni base, testé par tests/recup-calcul.test.js)
// Une ligne = une commande + un SKU. Unités à réclamer = remboursées − retournées − indemnisées (reprises d'Amazon déduites).
// Tout est reconnu par les codes d'Amazon, jamais par un libellé traduit.
// ═══════════════════════════════════════════════════════════════════
const RECUP_MIN = 45, RECUP_MAX = 105, RECUP_FRAIS_H = 48, RECUP_MARGE_DATE = 7;
// Pays où Amazon Europe annonce la fenêtre de 45 à 105 jours. Émirats, Arabie saoudite, etc. : règle non confirmée, donc exclus.
const RECUP_ZONE = new Set(['amazon.fr', 'amazon.de', 'amazon.it', 'amazon.es', 'amazon.nl', 'amazon.com.be', 'amazon.ie', 'amazon.pl', 'amazon.se', 'amazon.co.uk']);
const RECUP_SOURCES = { remboursement_client: 'Remboursements clients', retour_fba: 'Retours FBA', indemnisation: 'Indemnisations' };
const RECUP_ETATS = {
    reclamable: 'À réclamer', a_verifier: 'À vérifier', futur: 'Bientôt réclamable', expire: 'Délai dépassé', retourne: 'Article retourné', indemnise: 'Déjà indemnisé par Amazon',
    traite: 'Traité à la main', article_non_rembourse: 'Article non remboursé', geste: 'Petit geste commercial', fbm: 'Expédié par vous (FBM)', hors_zone: 'Pays sans règle confirmée',
};
const recupJour = (d) => String(d || '').slice(0, 10);
const recupPlus = (jour, n) => { const d = new Date(jour + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const recupEcart = (a, b) => Math.round((new Date(b + 'T12:00:00Z') - new Date(a + 'T12:00:00Z')) / 86400000);
const recupSku = (s) => String(s || '').trim().toUpperCase();
const recupArr = (x) => Math.round(x * 100) / 100;

// Chaque import est-il réussi et récent ? Sinon rien ne peut être réclamé.
function etatImportsRecup(imports, maintenant) {
    const sources = Object.keys(RECUP_SOURCES).map(source => {
        const i = (imports || []).find(x => x.source === source), nom = RECUP_SOURCES[source];
        const heures = i && i.dernier_succes ? (maintenant - new Date(i.dernier_succes).getTime()) / 36e5 : null;
        let probleme = '';
        if (heures === null) probleme = `${nom} : jamais importés`;
        else if (i.etat === 'erreur') probleme = `${nom} : le dernier import a échoué${i.erreur ? ' (' + i.erreur + ')' : ''}`;
        else if (heures > RECUP_FRAIS_H) probleme = `${nom} : dernier import il y a plus de ${RECUP_FRAIS_H} h`;
        return { source, nom, succes: i?.dernier_succes || null, de: recupJour(i?.periode_de), a: recupJour(i?.periode_a), probleme };
    });
    return { sources, problemes: sources.map(s => s.probleme).filter(Boolean), ok: sources.every(s => !s.probleme) };
}

// Indemnisations nettes : une reprise (Reimbursement_Reversal) n'a pas de n° de commande, elle renvoie à l'indemnisation d'origine
function indemnisationsNettes(evts, conv) {
    const parId = new Map(), lignes = [];
    const eur = (e) => { const v = conv(Number(e.montant_article) || 0, e.devise || 'EUR', recupJour(e.date_evt)); return v === null || v === undefined ? 0 : v; };
    evts.filter(e => e.source === 'indemnisation' && e.type_operation !== 'Reimbursement_Reversal').forEach(e => {
        const l = { id: String(e.details?.id || ''), cas: String(e.details?.cas || ''), commande: e.amazon_order_id, sku: recupSku(e.sku), type: e.type_operation, date: recupJour(e.date_evt), unites: e.quantite || 0, verse: eur(e), repris: 0, unitesReprises: 0, reprises: [] };
        lignes.push(l); const k = l.id + '|' + l.sku; if (!parId.has(k)) parId.set(k, []); parId.get(k).push(l);
    });
    const orphelines = [];
    evts.filter(e => e.source === 'indemnisation' && e.type_operation === 'Reimbursement_Reversal').forEach(e => {
        const l = (parId.get(String(e.details?.origine_id || '') + '|' + recupSku(e.sku)) || [])[0];
        // quantite = argent + stock : une reprise en échange d'une unité rendue vaut 0 (l'unité est revenue), sinon −1
        const r = { date: recupJour(e.date_evt), montant: Math.abs(eur(e)), unites: Math.max(0, -(e.quantite || 0)), origine: String(e.details?.origine_id || ''), sku: recupSku(e.sku) };
        if (!l) { orphelines.push(r); return; }
        l.repris += r.montant; l.unitesReprises += r.unites; l.reprises.push(r);
    });
    return { lignes, orphelines };
}

function calculerRecup({ evts = [], imports = [], retoursSR = [], ventesSR = [], maintenant = Date.now(), conv = (m, d) => (d === 'EUR' ? m : null) }) {
    const etatImp = etatImportsRecup(imports, maintenant), auj = new Date(maintenant).toISOString().slice(0, 10);
    const indem = indemnisationsNettes(evts, conv);
    const grouper = (l, f) => { const m = new Map(); l.forEach(x => { const k = f(x); if (!m.has(k)) m.set(k, []); m.get(k).push(x); }); return m; };
    const cle = (c, s) => c + '|' + recupSku(s);
    const rembs = grouper(evts.filter(e => e.source === 'remboursement_client' && e.amazon_order_id), e => cle(e.amazon_order_id, e.sku));
    const rets = grouper(evts.filter(e => e.source === 'retour_fba'), e => e.amazon_order_id);
    const ind = grouper(indem.lignes.filter(l => l.commande), l => cle(l.commande, l.sku));
    const sr = grouper(retoursSR.filter(r => r.amazon_order_id), r => cle(String(r.amazon_order_id).split('|')[0], r.sku));
    const vte = grouper(ventesSR.filter(v => v.amazon_order_id), v => String(v.amazon_order_id).split('|')[0]);
    const impRemb = etatImp.sources[0], impRet = etatImp.sources[1], impInd = etatImp.sources[2];
    // Remboursement connu de Stock Radar mais absent du relevé Amazon : montré « à vérifier », jamais réclamé
    const cles = new Set(rembs.keys());
    sr.forEach((l, k) => { if (!cles.has(k) && l.some(r => Math.abs(Number(r.montant_produit) || 0) > 0 && (!impRemb.de || recupJour(r.date_retour) > recupPlus(impRemb.de, 7)))) cles.add(k); });

    const cas = [];
    cles.forEach(k => {
        const R = rembs.get(k) || [], S = sr.get(k) || [], commande = k.split('|')[0], sku = (R[0] || S[0]).sku || '';
        const c0 = R.map(e => e.details?.commande).find(Boolean) || null, V = vte.get(commande) || [];
        const v = V.length === 1 ? V[0] : V.find(x => S.some(r => r.vente_id === x.id)) || null;
        const site = String(R[0]?.marketplace || S[0]?.marketplace || c0?.site || '').toLowerCase();
        const canal = c0?.canal ? (c0.canal === 'AFN' ? 'FBA' : 'FBM') : v && /FB[AM]/.test(v.canal || '') ? (/FBA/.test(v.canal) ? 'FBA' : 'FBM') : '';
        const devise = R[0]?.devise || 'EUR', article = recupArr(R.reduce((s, e) => s + (Number(e.montant_article) || 0), 0)), port = recupArr(R.reduce((s, e) => s + (Number(e.montant_port) || 0), 0)), ht = recupArr(R.reduce((s, e) => s + (Number(e.details?.ht) || 0), 0));
        // Date du remboursement : la plus ancienne connue. Le relevé Amazon donne parfois une date comptable plus tardive de quelques jours.
        // Ouverture : 45 jours après la date la plus TARDIVE connue. Limite : 105 jours après la plus ANCIENNE, moins 7 jours si seule la date comptable est connue.
        const utiles = R.filter(e => Number(e.montant_article) > 0), dR = (utiles.length ? utiles : R).map(e => recupJour(e.date_evt)).filter(Boolean).sort();
        const srUtiles = S.filter(r => Number(r.montant_produit)), dS = (srUtiles.length ? srUtiles : S.filter(r => Number(r.total))).map(r => recupJour(r.date_retour)).filter(Boolean).sort();
        const dates = [...dR, ...dS].sort(), date = dates[0] || '', derniere = dates[dates.length - 1] || '', dateSure = dS.length > 0;
        const x = { type: 'retour_non_recu', cle: 'retour_non_recu|' + commande + '|' + sku, ref: commande, sku, marketplace: site, canal, devise, article, port, ht, date, dateSure, jours: recupEcart(date, auj),
            debut: recupPlus(derniere, RECUP_MIN), fin: recupPlus(date, RECUP_MAX - (dateSure ? 0 : RECUP_MARGE_DATE)), raisons: [], cmdAbsente: !!c0?.absente };
        x.reste = recupEcart(auj, x.fin);

        // Unités remboursées : seulement celles dont le prix de l'article a été rendu (au moins la moitié), sans dépasser la quantité commandée
        const commandees = c0?.unites > 0 ? c0.unites : v?.quantite > 0 ? v.quantite : 0, q = R.reduce((s, e) => s + (e.quantite || 1), 0);
        const taux = (m, d) => conv(m, d, date);
        const prixVente = v && Number(v.prix_unitaire) > 0 ? Number(v.prix_unitaire) : 0, prixCmd = c0?.total > 0 && c0.unites > 0 && c0.devise === devise ? c0.total / c0.unites : 0;
        let unites = 0, partiel = false;
        if (article > 0) {
            const prix = prixVente || (prixCmd ? taux(prixCmd, devise) : 0), a = (e) => taux((Number(e.montant_article) || 0) / (e.quantite || 1), devise);
            if (prix > 0 && taux(1, devise) !== null) {
                unites = R.reduce((s, e) => s + (a(e) >= prix * 0.5 ? (e.quantite || 1) : 0), 0) || Math.floor(taux(article, devise) / prix + 0.1);
                partiel = !unites;
            } else unites = q;
            if (commandees) unites = Math.min(unites, commandees);
        } else if (!R.length) unites = S.reduce((s, r) => s + Math.abs(r.quantite || 1), 0);
        const asins = new Set((rets.get(commande) || []).filter(e => recupSku(e.sku) === recupSku(sku)).map(e => e.asin));
        x.retours = (rets.get(commande) || []).filter(e => recupSku(e.sku) === recupSku(sku) || (e.asin && asins.has(e.asin)));
        x.autresRetours = (rets.get(commande) || []).filter(e => !x.retours.includes(e) && !cles.has(cle(commande, e.sku)));
        x.indemnisations = ind.get(k) || [];
        x.unites = unites;
        x.retournees = x.retours.reduce((s, e) => s + (e.quantite || 0), 0);
        x.indemnisees = x.indemnisations.reduce((s, l) => s + l.unites - l.unitesReprises, 0);
        x.restantes = Math.max(0, unites - x.retournees - x.indemnisees);
        x.manuel = S.find(r => r.devenir_source === 'manuel' && r.devenir) || null;
        x.nom = S[0]?.produit_nom || v?.produit_nom || x.retours[0]?.nom || x.indemnisations[0]?.nom || ''; x.produitId = S[0]?.produit_id || v?.produit_id || null;
        const base = R.length ? ht || article : S.reduce((s, r) => s + Math.abs(Number(r.montant_produit) || 0), 0), eur = base && unites ? taux(base * x.restantes / unites, R.length ? devise : 'EUR') : 0;
        x.montant = eur === null ? null : recupArr(eur);

        const manque = [];
        if (!R.length) manque.push('Remboursement présent dans votre fichier importé, mais absent du relevé Amazon');
        if (R.length && !article && !port) manque.push('Montant à vérifier : Amazon n\'indique aucun montant pour ce remboursement');
        if (x.cmdAbsente) manque.push('Commande introuvable chez Amazon : seul son remboursement est visible');
        if (!canal) manque.push('Impossible de confirmer que la commande était expédiée par Amazon (FBA)');
        if (partiel && !prixVente) manque.push('Montant à vérifier : une partie seulement du prix semble avoir été remboursée');
        if (x.montant === null) manque.push('Montant à vérifier : taux de change manquant');
        if (x.autresRetours.length) manque.push('Un retour existe sur cette commande avec une autre référence (SKU)');
        const achat = recupJour(c0?.achat || v?.date_vente), couvert = (i) => i.de && (i.de <= recupPlus(date, -60) || (achat && i.de <= achat));
        if (!couvert(impRet)) manque.push(`Retours FBA : période incomplète${impRet.de ? ` (importés depuis le ${impRet.de.split('-').reverse().join('/')})` : ''}`);
        if (!impInd.de || impInd.de > date) manque.push('Indemnisations : période incomplète');

        if (site && !RECUP_ZONE.has(site)) x.etat = 'hors_zone';
        else if (canal === 'FBM') x.etat = 'fbm';
        else if (R.length && !article && port > 0) x.etat = 'article_non_rembourse';
        else if (partiel && prixVente) x.etat = 'geste';
        else if (x.manuel) x.etat = 'traite';
        else if (unites > 0 && !x.restantes) x.etat = x.indemnisees > 0 ? 'indemnise' : 'retourne';
        else if (auj > x.fin) x.etat = 'expire';
        else if (auj < x.debut) x.etat = 'futur';
        else if (manque.length || !etatImp.ok) x.etat = 'a_verifier';
        else x.etat = 'reclamable';
        x.raisons = x.etat === 'a_verifier' ? [...manque, ...etatImp.problemes] : x.etat === 'futur' ? manque : [];
        cas.push(x);
    });
    // Articles revenus abîmés ou défectueux, non indemnisés : à contrôler, jamais comptés dans l'argent à récupérer
    const controle = [];
    grouper(evts.filter(e => e.source === 'retour_fba' && e.type_operation && e.type_operation !== 'SELLABLE' && recupJour(e.date_evt) >= recupPlus(auj, -RECUP_MAX)), e => cle(e.amazon_order_id, e.sku)).forEach((l, k) => {
        const paye = (ind.get(k) || []).reduce((s, i) => s + i.unites - i.unitesReprises, 0), n = l.reduce((s, e) => s + (e.quantite || 0), 0);
        const tous = (rets.get(l[0].amazon_order_id) || []).filter(e => recupSku(e.sku) === recupSku(l[0].sku)).reduce((s, e) => s + (e.quantite || 0), 0), remb = cas.find(c => c.ref + '|' + recupSku(c.sku) === k);
        // Une indemnisation peut payer une autre unité jamais revenue de la même commande
        const pourRetour = Math.max(0, paye - Math.max(0, (remb?.unites || 0) - tous));
        if (n - pourRetour > 0) controle.push({ ref: l[0].amazon_order_id, sku: l[0].sku, asin: l[0].asin, nom: l[0].nom, qte: n - pourRetour, date: recupJour(l[0].date_evt), etat: l[0].type_operation, raison: l[0].details?.raison || '', transporteur: /CARRIER|DISTRIBUTOR|WAREHOUSE|^DAMAGED$/.test(l[0].type_operation) });
    });
    controle.sort((a, b) => (b.transporteur - a.transporteur) || b.date.localeCompare(a.date));
    cas.sort((a, b) => a.fin.localeCompare(b.fin));
    return { cas, controle, imports: etatImp, indemnisations: indem };
}

// Argent réellement gardé pour une réclamation « remboursée » : versé moins repris
function reprisesReclamation(r, indem) {
    const p = String(r.cle || '').split('|');
    const l = indem.lignes.filter(i => (r.numero_dossier && i.cas && i.cas === String(r.numero_dossier).trim()) || (r.type === 'retour_non_recu' && i.commande === r.reference && (!p[2] || i.sku === recupSku(p[2]))));
    return { lignes: l, verse: recupArr(l.reduce((s, i) => s + i.verse, 0)), repris: recupArr(l.reduce((s, i) => s + i.repris, 0)) };
}
// Retours marqués « Remboursé par Amazon » alors qu'aucune indemnisation (nette) n'existe pour cette commande
function retoursMalMarques(retoursSR, indem, depuis) {
    return retoursSR.filter(r => r.devenir === 'rembourse_amazon' && recupJour(r.date_retour) >= depuis).map(r => {
        const l = indem.lignes.filter(i => i.commande === r.amazon_order_id && i.sku === recupSku(r.sku));
        return { r, unites: l.reduce((s, i) => s + i.unites - i.unitesReprises, 0), verse: l.reduce((s, i) => s + i.verse, 0), repris: l.reduce((s, i) => s + i.repris, 0), trouvee: l.length > 0 };
    }).filter(x => x.unites <= 0);
}
// Paiements « retour client » par commande + SKU : transactions importées (euros réels), complétées par le relevé Amazon, reprises marquées
function paiementsRetours(ops, evts, conv) {
    const par = new Map(), jours = (a, b) => Math.abs(new Date(a) - new Date(b)) / 864e5, ajouter = (k, p) => { if (!par.has(k)) par.set(k, []); par.get(k).push(p); };
    ops.forEach(o => { const c = String(o.cle || '').split('|')[4] || ''; if (/^\d{3}-\d{7}-\d{7}$/.test(c) && Number(o.total) > 0) ajouter(c + '|' + recupSku(o.sku), { commande: c, sku: recupSku(o.sku), date: recupJour(o.date_op), montant: Number(o.total), repere: 'Remboursement FBA ' + o.cle, repris: false }); });
    indemnisationsNettes(evts, conv).lignes.filter(l => l.commande).forEach(l => {
        const k = l.commande + '|' + l.sku;
        // La même indemnisation peut figurer dans les deux sources, avec un décalage de quelques semaines : une seule est gardée
        let p = (par.get(k) || []).filter(x => !x.id && jours(x.date, l.date) < 40 && (l.verse <= 0 || Math.abs(x.montant - l.verse) / l.verse < 0.3)).sort((a, b) => jours(a.date, l.date) - jours(b.date, l.date))[0];
        if (!p) { p = { commande: l.commande, sku: l.sku, date: l.date, montant: recupArr(l.verse), repere: 'Indemnisation ' + l.id + '|' + l.sku, repris: false }; ajouter(k, p); }
        p.id = l.id; if (l.reprises.length) p.repris = true;
    });
    return par;
}
// Rattache chaque paiement net à UN retour de la même commande et du même SKU. Jamais par le SKU seul. Un choix fait à la main n'est pas touché.
function rapprocherPaiements(retoursSR, paiements) {
    const par = new Map(), maj = [];
    retoursSR.forEach(r => { const k = (r.amazon_order_id || '') + '|' + recupSku(r.sku); if (r.amazon_order_id && r.sku) { if (!par.has(k)) par.set(k, []); par.get(k).push(r); } });
    paiements.forEach((P, k) => {
        const L = par.get(k); if (!L) return;
        const net = P.filter(p => !p.repris), notes = L.map(r => String(r.note_devenir || '')).join(' ## ');
        const dejaVal = L.filter(r => r.devenir === 'rembourse_amazon').reduce((s, r) => s + (Number(r.valeur_recuperee) || 0), 0), total = net.reduce((s, p) => s + p.montant, 0);
        // Déjà compté : soit le repère est noté, soit le montant est déjà là (à 8 % près, taux de change)
        if (!net.length || dejaVal >= total * 0.92 - 0.02) return;
        const reste = net.filter(p => !notes.includes(p.repere));
        const libres = L.filter(r => r.devenir_source !== 'manuel' && (!r.devenir || r.devenir === 'invendable_amazon' || r.devenir === 'non_revenu')).sort((a, b) => (Number(b.montant_produit) > 0) - (Number(a.montant_produit) > 0));
        libres.forEach((r, i) => {
            const pris = i === libres.length - 1 ? reste.splice(0) : reste.splice(0, 1); if (!pris.length) return;
            maj.push([r.id, { devenir: 'rembourse_amazon', devenir_source: 'amazon_api', valeur_recuperee: recupArr(pris.reduce((s, p) => s + p.montant, 0)), date_devenir: pris.map(p => p.date).sort().pop() || null, note_devenir: pris.map(p => p.repere).join(' ## ') }]);
        });
    });
    return maj;
}
if (typeof module !== 'undefined' && module.exports) module.exports = { recupSku, recupJour, recupEcart, recupArr, paiementsRetours, rapprocherPaiements, calculerRecup, etatImportsRecup, indemnisationsNettes, reprisesReclamation, retoursMalMarques, RECUP_ETATS };
