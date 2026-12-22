// Lancer : node --test tests/   (numéros de commande masqués : dépôt public)
const test = require('node:test'), assert = require('node:assert');
const { calculerRemboursements: calc } = require('../app-remb-calcul.js');
const C = '111-1111111-1111111', K = 'SKU-A', p2 = (x) => Math.round(x * 100) / 100;
const ev = (n, x = {}) => { const { details, ...y } = x; return { source: 'remboursement_client', cle: 'c' + n, amazon_order_id: C, sku: K, marketplace: 'amazon.fr', devise: 'EUR', quantite: 1, montant_article: 120, montant_port: 0, date_evt: '2026-12-10T10:00:00Z', details: { charges: { Principal: -100, Tax: -20 }, frais: { Commission: 21.6, RefundCommission: -4.32 }, promos: 0, retenues: 0, commande: { total: 120, unites: 1 }, ...details }, ...y }; };
const ligne = (id, x = {}) => ({ id, amazon_order_id: C, sku: K, date_retour: '2026-12-08', quantite: 1, montant_produit: 100, total: -102.72, created_at: '2026-11-01T00:00:00Z', devenir: '', valeur_recuperee: 0, ...x });
const vente = { amazon_order_id: C + '|1', prix_total: 120, quantite: 1, prix_achat_unitaire: 60, notes: '', produit_nom: 'P' }, retour = (t, q = 1) => ({ source: 'retour_fba', amazon_order_id: C, sku: K, quantite: q, type_operation: t, date_evt: '2026-12-12T00:00:00Z' });
const go = (evts, r = [], v = [vente], x = {}) => calc({ evts, retoursSR: r, ventesSR: v, ...x });
const apres = { created_at: '2027-01-05T00:00:00Z' };

test('Port offert par promotion : le remboursement HT ne compte pas le port (Tissot 290,76 €)', () => {
    const l = go([ev(1, { montant_article: 346, montant_port: 2, details: { charges: { Principal: -290.76, Tax: -55.24, ShippingCharge: -1.68, ShippingTax: -0.32 }, promos: 2 } })]).lignes[0];
    assert.equal(p2(l.client), 290.76); assert.equal(p2(l.debite), 290.76);
});
test('Somme gardée au client par Amazon : 285,91 € TTC rendus, 289,90 € débités, les deux sont séparés', () => {
    const l = go([ev(1, { details: { charges: { Principal: -235.69, Tax: -54.21, ShippingCharge: -1.08, ShippingTax: -0.25 }, promos: 1.33, retenue_client: 3.99 } })]).lignes[0];
    assert.equal(p2(l.clientTtc), 285.91); assert.ok(Math.abs(l.client - 232.45) < 0.02); assert.ok(Math.abs(l.client + l.retenue - 235.69) < 0.02);
});
test('Bénéfice : −HT + commission rendue HT − frais gardés HT, sans le coût tant que rien ne revient', () => { const l = go([ev(1)]).comptees[0]; assert.equal(p2(l.net), -85.6); assert.equal(p2(l.attente), 50); });
test('Revenu vendable → le coût HT est rendu ; revenu abîmé → non', () => { assert.equal(p2(go([ev(1), retour('SELLABLE')]).comptees[0].net), -35.6); assert.equal(p2(go([ev(1), retour('CUSTOMER_DAMAGED')]).comptees[0].net), -85.6); });
test('Deux unités remboursées, une seule revenue vendable → un seul coût rendu', () => {
    const c = { commande: { total: 240, unites: 2 } }, R = go([ev(1, { details: c }), ev(2, { details: c }), retour('SELLABLE')], [], [{ ...vente, quantite: 2, prix_total: 240 }]);
    assert.equal(R.comptees.length, 2); assert.equal(p2(R.comptees.reduce((s, l) => s + l.cout, 0)), 50);
});
test('Déjà dans le fichier (dates différentes) → pas recompté', () => { const R = go([ev(1)], [ligne(1)]); assert.equal(R.comptees.length, 0); assert.equal(R.lignes[0].statut, 'deja'); assert.equal(R.remplaces.size, 0); });
test('Même commande + SKU, mais autre montant → à vérifier', () => assert.equal(go([ev(1)], [ligne(1, { montant_produit: 30, total: -31 })]).hors[0].statut, 'a_verifier'));
test('Même montant, autre quantité → à vérifier', () => assert.equal(go([ev(1)], [ligne(1, { quantite: 2 })]).hors[0].statut, 'a_verifier'));
test('Même montant, mais trois mois d\'écart → un autre remboursement, compté', () => assert.equal(go([ev(1)], [ligne(1, { date_retour: '2026-08-01' })]).comptees.length, 1));
test('Remboursement partiel dans le fichier, puis un second d\'un autre montant → seul le second est compté', () => {
    const geste = ev(1, { montant_article: 12, date_evt: '2026-12-01T00:00:00Z', details: { charges: { Principal: -10, Tax: -2 }, frais: {} } }), R = go([geste, ev(2)], [ligne(1, { montant_produit: 10, total: -12, date_retour: '2026-12-01' })]);
    assert.deepEqual(R.lignes.map(l => l.statut), ['deja', 'compte']);
});
test('Deux remboursements identiques, une ligne dans le fichier → le second est à vérifier', () => assert.deepEqual(go([ev(1), ev(2)], [ligne(1)]).lignes.map(l => l.statut).sort(), ['a_verifier', 'deja']));
test('Futur fichier déposé à la main : reconnu, ligne remplacée, bénéfice identique', () => { const a = go([ev(1), retour('SELLABLE')]), b = go([ev(1), retour('SELLABLE')], [ligne(7, apres)]); assert.ok(b.remplaces.has(7)); assert.equal(b.comptees.length, 1); assert.equal(b.comptees[0].net, a.comptees[0].net); });
test('Futur fichier : une indemnisation notée sur la ligne remplace le coût', () => { const l = go([ev(1), retour('SELLABLE')], [ligne(7, { ...apres, valeur_recuperee: 55 })]).comptees[0]; assert.equal(l.indem, 55); assert.equal(l.cout, 0); });
test('Sans montant et sans vente : hors calcul, mais listés', () => {
    assert.equal(go([ev(1, { montant_article: 0, details: { charges: {}, frais: {} } })]).hors[0].statut, 'sans_montant');
    assert.equal(go([ev(1)], [], []).hors[0].statut, 'sans_vente');
});
test('Montant manquant, puis présent dans un fichier → la ligne du fichier compte', () => { const R = go([ev(1, { montant_article: 0, details: { charges: {}, frais: {} } })], [ligne(7, apres)]); assert.equal(R.hors.length, 0); assert.equal(R.remplaces.size, 0); });
test('Compte sans import Amazon (Izzie) : rien ne change', () => { const R = go([], [ligne(1), ligne(2, apres)]); assert.equal(R.lignes.length, 0); assert.equal(R.remplaces.size, 0); });
