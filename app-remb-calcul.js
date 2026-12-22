// ═══════════════════════════════════════════════════════════════════
// STOCK RADAR — Remboursements clients lus chez Amazon et ajoutés au bénéfice (calcul seul, testé par tests/remb-calcul.test.js)
//  · Rien n'est écrit dans la base : tout est recalculé à partir de l'import Amazon et des retours du fichier.
//  · Anti-doublon : commande + SKU, puis montant, date et quantité, un remboursement contre UNE ligne du fichier.
//    Cas ambigu → « à vérifier » : montré, ni compté ni oublié.
//  · Une ligne de fichier importée après REMB_DEPUIS et reconnue ne change rien au bénéfice : l'import Amazon reste la référence.
// ═══════════════════════════════════════════════════════════════════
const REMB_DEPUIS = '2026-12-22T13:00:00Z', REMB_ECART_JOURS = 45;
const REMB_STATUTS = { sans_montant: 'Montant manquant', sans_vente: 'Vente absente de Stock Radar', a_verifier: 'À vérifier' };
const rembSomme = (o, f) => Object.entries(o || {}).reduce((s, [k, v]) => s + (f(k) ? Number(v) || 0 : 0), 0);

// Montants d'un remboursement, en devise, positifs = perdus par le vendeur
function rembMontants(e) {
    const d = e.details || {}, ch = d.charges || {};
    const horsTva = -rembSomme(ch, k => !/Tax/i.test(k)), tva = -rembSomme(ch, k => /Tax/i.test(k)), taux = horsTva > 0 ? tva / horsTva : 0;
    const promo = Number(d.promos) || 0, retenuTva = Number(d.retenues) || 0, retenueClient = Number(d.retenue_client) || 0;
    return {
        vide: !Object.keys(ch).length && !(Number(e.montant_article) || Number(e.montant_port)),
        debite: horsTva - promo / (1 + taux), // HT, débité du compte (promotions déduites)
        client: horsTva - (promo + retenueClient) / (1 + taux), clientTtc: horsTva + tva - promo - retenueClient, // reçu par le client
        rendu: d.frais ? rembSomme(d.frais, k => Number(d.frais[k]) > 0) : null, garde: d.frais ? -rembSomme(d.frais, k => Number(d.frais[k]) < 0) : null,
        // Total de la transaction, comme dans le fichier Amazon
        total: d.frais ? rembSomme(ch, () => true) + promo + retenuTva + rembSomme(d.frais, () => true) : null,
        produitHt: -(Number(ch.Principal) || 0),
    };
}
function calculerRemboursements({ evts = [], retoursSR = [], ventesSR = [], conv = (m, d) => (d === 'EUR' ? m : null), tauxAchat = 0.2, sansTva = () => false, depuis = REMB_DEPUIS }) {
    const grouper = (l, f) => { const m = new Map(); l.forEach(x => { const k = f(x); if (!m.has(k)) m.set(k, []); m.get(k).push(x); }); return m; };
    const cle = (c, s) => String(c || '').split('|')[0] + '|' + recupSku(s), jours = (a, b) => Math.abs(recupEcart(recupJour(a), recupJour(b)));
    const R = grouper(evts.filter(e => e.source === 'remboursement_client' && e.amazon_order_id), e => cle(e.amazon_order_id, e.sku));
    const F = grouper(evts.filter(e => e.source === 'retour_fba'), e => cle(e.amazon_order_id, e.sku));
    const S = grouper(retoursSR.filter(r => r.amazon_order_id), r => cle(r.amazon_order_id, r.sku));
    const V = grouper(ventesSR.filter(v => v.amazon_order_id), v => String(v.amazon_order_id).split('|')[0]);
    const I = grouper(indemnisationsNettes(evts, conv).lignes.filter(l => l.commande), l => cle(l.commande, l.sku));
    const lignes = [], remplaces = new Set();
    R.forEach((L, k) => {
        const E = L.slice().sort((a, b) => String(a.date_evt).localeCompare(String(b.date_evt))).map(e => {
            const m = rembMontants(e), dev = e.devise || 'EUR', j = recupJour(e.date_evt), x = (v) => (v === null ? null : conv(v, dev, j));
            return { e, m, j, q: e.quantite || 1, dev, x, total: x(m.total), produit: x(m.produitHt), ligne: null, raison: '' };
        });
        // 1. Lignes du fichier : même quantité, moins de 45 jours d'écart, même montant (1 % en euros, 5 % avec change)
        const libres = new Set(S.get(k) || []), paires = [];
        E.forEach(y => libres.forEach(r => {
            if (jours(y.j, r.date_retour) > REMB_ECART_JOURS || Math.abs(r.quantite || 1) !== y.q || y.m.vide) return;
            const tol = (a) => 0.05 + Math.abs(a) * (y.dev === 'EUR' ? 0.01 : 0.05), tot = Number(r.total) || 0, prod = Math.abs(Number(r.montant_produit) || 0);
            const ecart = y.total !== null ? Math.abs(y.total - tot) : y.produit !== null ? Math.abs(y.produit - prod) : Infinity;
            if (ecart <= tol(y.total !== null ? tot : prod)) paires.push({ y, r, p: ecart * 100 + jours(y.j, r.date_retour) });
        }));
        paires.sort((a, b) => a.p - b.p).forEach(({ y, r }) => { if (!y.ligne && libres.has(r)) { y.ligne = r; libres.delete(r); } });
        E.filter(y => y.m.vide && !y.ligne).forEach(y => { const r = [...libres].find(z => jours(y.j, z.date_retour) <= REMB_ECART_JOURS && Math.abs(z.quantite || 1) === y.q); if (r) { y.ligne = r; libres.delete(r); } });
        // 2. Ce qui reste : franchement nouveau, ou ambigu ?
        const cmd = E.map(y => y.e.details?.commande).find(Boolean) || {}, jumeau = (a, b) => a !== b && a.j === b.j && a.q === b.q && Math.abs((a.produit || 0) - (b.produit || 0)) < 0.02;
        const unites = E.filter(y => y.m.produitHt > 0).reduce((s, y) => s + y.q, 0);
        const entier = (y) => { const pu = cmd.total > 0 && cmd.unites > 0 ? cmd.total / cmd.unites : 0; return Number(y.e.montant_article) > 0 && (!pu || Number(y.e.montant_article) / y.q >= pu * 0.5); };
        const pleines = E.filter(entier).reduce((s, y) => s + y.q, 0);
        E.forEach(y => {
            if (y.ligne || y.m.vide) return;
            const datesProches = [...libres].filter(r => jours(y.j, r.date_retour) <= REMB_ECART_JOURS);
            if (datesProches.length) y.raison = 'une ligne du fichier a la même commande et le même SKU, mais un autre montant ou une autre quantité';
            else if (E.some(z => jumeau(y, z) && z.ligne)) y.raison = 'le fichier n\'a qu\'une ligne pour deux remboursements identiques';
            else if (y.total === null) y.raison = 'les commissions de ce remboursement ne sont pas encore lues chez Amazon';
            else if (cmd.unites > 0 && pleines > cmd.unites && entier(y) && E.some(z => jumeau(y, z))) y.raison = 'plus d\'unités remboursées que commandées';
        });
        // 3. Unités revenues vendables, prises dans l'ordre des remboursements (celles déjà comptées dans le fichier aussi)
        const ret = F.get(k) || []; let vend = ret.filter(r => r.type_operation === 'SELLABLE').reduce((s, r) => s + (r.quantite || 0), 0), autres = ret.filter(r => r.type_operation !== 'SELLABLE').reduce((s, r) => s + (r.quantite || 0), 0);
        let indem = (I.get(k) || []).reduce((s, l) => s + l.verse - l.repris, 0) - (S.get(k) || []).filter(r => !(String(r.created_at || '') >= depuis)).reduce((s, r) => s + (r.devenir === 'rembourse_amazon' ? Number(r.valeur_recuperee) || 0 : 0), 0);
        E.forEach(y => {
            const e = y.e, vs = V.get(e.amazon_order_id) || [], site = String(e.marketplace || '').toLowerCase();
            const pu = Number(e.montant_article) > 0 ? conv(Number(e.montant_article) / y.q, y.dev, y.j) : null;
            const v = vs.find(z => String(z.notes || '').includes('SKU:' + e.sku)) || (pu === null ? vs[0] : vs.slice().sort((a, b) => Math.abs((a.prix_total || 0) / (a.quantite || 1) - pu) - Math.abs((b.prix_total || 0) / (b.quantite || 1) - pu))[0]) || null;
            const rend = entier(y) && !y.m.vide ? Math.min(y.q, vend) : 0; vend -= rend; const nonVend = entier(y) ? Math.min(y.q - rend, autres) : 0; autres -= nonVend;
            const etat = y.m.vide ? '' : !(Number(e.montant_article) > 0) ? 'port seul' : !entier(y) ? 'geste commercial' : rend >= y.q ? 'revenu vendable' : rend + nonVend >= y.q ? 'revenu abîmé' : rend + nonVend > 0 ? 'revenu en partie' : 'pas encore revenu';
            const nouveau = y.ligne && String(y.ligne.created_at || '') >= depuis && !y.m.vide && y.total !== null;
            if (nouveau) remplaces.add(y.ligne.id);
            const f = sansTva(site) ? 1 : 1.2, cu = v ? Number(v.prix_achat_unitaire) || 0 : 0, x = y.x;
            const l = { cle: e.cle, date: y.j, commande: e.amazon_order_id, sku: e.sku, marketplace: site, qte: y.q, nom: v?.produit_nom || e.nom || '', etat, raison: y.raison, ligne: y.ligne?.id || null,
                client: x(y.m.client), clientTtc: x(y.m.clientTtc), retenue: x(y.m.debite - y.m.client), debite: x(y.m.debite), commissions: y.m.rendu === null ? null : x(y.m.rendu) / f, gardes: y.m.garde === null ? null : x(y.m.garde) / f,
                total: y.total, coutTtc: cu * rend, cout: cu * rend / (1 + tauxAchat), attente: etat === 'pas encore revenu' ? cu * y.q / (1 + tauxAchat) : 0, indem: 0, sansCout: !!v && !cu };
            l.statut = y.ligne && !nouveau ? 'deja' : y.m.vide ? 'sans_montant' : y.raison ? 'a_verifier' : !v ? 'sans_vente' : [l.debite, l.commissions, l.gardes].some(z => z === null || z === undefined || isNaN(z)) ? 'sans_montant' : 'compte';
            if (l.statut === 'compte') {
                const saisi = nouveau ? Number(y.ligne.valeur_recuperee) || 0 : 0; // valeur saisie à la main ou versée par Amazon sur la ligne du fichier
                if (saisi > 0) { l.indem = saisi; l.cout = 0; l.coutTtc = 0; } else if (indem > 0.01) { l.indem = recupArr(indem); indem = 0; }
                l.net = -l.debite + l.commissions - l.gardes + l.cout + l.indem;
            }
            lignes.push(l);
        });
    });
    return { lignes, comptees: lignes.filter(l => l.statut === 'compte'), hors: lignes.filter(l => REMB_STATUTS[l.statut]), remplaces };
}
if (typeof module !== 'undefined' && module.exports) { const r = require('./app-recup-calcul.js'); Object.assign(globalThis, { recupSku: r.recupSku, recupJour: r.recupJour, recupEcart: r.recupEcart, recupArr: r.recupArr, indemnisationsNettes: r.indemnisationsNettes }); module.exports = { calculerRemboursements, rembMontants, REMB_DEPUIS, REMB_STATUTS }; }
