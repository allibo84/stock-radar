// Lancer : node --test tests/*.test.js — vraies données Amazon, numéros de commande masqués (dépôt public)
const test = require('node:test'), assert = require('node:assert');
const { calculerRecup, reprisesReclamation } = require('../app-recup-calcul.js');
const D = require('./recup-donnees.json');
const TAUX = { EUR: 1, PLN: 4.3, GBP: 0.85 }, conv = (m, d) => TAUX[d] ? m / TAUX[d] : null;
const LE_22 = Date.parse('2026-12-22T11:00:00Z');
const frais = (quand) => D.imports.map(i => ({ ...i, etat: 'ok', dernier_succes: new Date(quand).toISOString(), periode_a: new Date(quand).toISOString() }));
const calc = (o = {}) => calculerRecup({ evts: D.evts, imports: frais(o.maintenant || LE_22), retoursSR: D.retoursSR, ventesSR: D.ventesSR, maintenant: LE_22, conv, ...o });
const cas = (r, ref) => r.cas.find(c => c.ref === ref);
const plus = (e, x) => ({ ...e, ...x, details: { ...e.details, ...(x.details || {}) } });
const HI = '404-2010545-5989000', le10 = Date.parse('2027-01-10T09:00:00Z');

test('1. Aston Martin : port seul remboursé → absente', () => { const c = cas(calc(), '403-3379793-9315000'); assert.equal(c.etat, 'article_non_rembourse'); assert.equal(c.port, 3.99); assert.equal(c.article, 0); });
test('2. COSRX : retournée abîmée → absente, dans les retours à contrôler', () => { const r = calc(); assert.equal(cas(r, '403-2383212-7846000').etat, 'retourne'); assert.ok(r.controle.some(x => x.ref === '403-2383212-7846000' && x.etat === 'CUSTOMER_DAMAGED')); });
test('3. He-Man : indemnisée n° 9048589952 → absente, indiquée indemnisée', () => { const r = calc(), c = cas(r, '404-1048203-7787000'); assert.equal(c.etat, 'indemnise'); assert.equal(c.indemnisations[0].id, '9048589952'); assert.ok(!r.controle.some(x => x.ref === c.ref)); });
test('4. Tefal : 1 unité sur 2 remboursée, retournée AVANT le remboursement → absente', () => { const c = cas(calc(), '402-9543366-1169000'); assert.equal(c.etat, 'retourne'); assert.equal(c.unites, 1); assert.equal(c.retournees, 1); });
test('5. Dr.Reju-All : 10 unités, réclamable à partir du 10/01/2027', () => { const c = cas(calc(), HI); assert.equal(c.etat, 'futur'); assert.equal(c.debut, '2027-01-10'); assert.equal(c.restantes, 10); assert.equal(c.article, 569.3); assert.equal(c.montant, 474.42); });
test('5b. Dr.Reju-All : pas la veille, mais réclamable le 10/01/2027 si rien n\'a changé', () => { assert.equal(cas(calc({ maintenant: Date.parse('2027-01-09T09:00:00Z') }), HI).etat, 'futur'); assert.equal(cas(calc({ maintenant: le10 }), HI).etat, 'reclamable'); });
test('5c. Dr.Reju-All : 4 unités revenues et 1 indemnisée → 5 à réclamer', () => {
    const m = D.evts.find(e => e.amazon_order_id === HI), base = { amazon_order_id: HI, sku: m.sku, date_evt: '2026-12-28T10:00:00Z' };
    const c = cas(calc({ maintenant: le10, evts: [...D.evts, { ...base, source: 'retour_fba', cle: 'x', quantite: 4, type_operation: 'SELLABLE', details: {} }, { ...base, source: 'indemnisation', cle: 'y', quantite: 1, devise: 'EUR', montant_article: 36, type_operation: 'CustomerReturn', details: { id: '1' } }] }), HI);
    assert.equal(c.etat, 'reclamable'); assert.equal(c.restantes, 5); assert.equal(c.montant, 237.21);
});
test('Indemnisation reprise sans retour de l\'unité → de nouveau réclamable', () => {
    const m = D.evts.find(e => e.amazon_order_id === HI), ind = { source: 'indemnisation', sku: m.sku, devise: 'EUR', date_evt: '2026-12-28T10:00:00Z' };
    const paye = { ...ind, cle: 'p', amazon_order_id: HI, quantite: 10, montant_article: 360, type_operation: 'CustomerReturn', details: { id: '77' } }, repris = { ...ind, cle: 'r', amazon_order_id: '', quantite: -10, montant_article: -360, type_operation: 'Reimbursement_Reversal', details: { id: '78', origine_id: '77' } };
    assert.equal(cas(calc({ maintenant: le10, evts: [...D.evts, paye] }), HI).etat, 'indemnise');
    const r = calc({ maintenant: le10, evts: [...D.evts, paye, repris] }); assert.equal(cas(r, HI).etat, 'reclamable');
    assert.deepEqual(reprisesReclamation({ cle: 'retour_non_recu|' + HI + '|' + m.sku, type: 'retour_non_recu', reference: HI }, r.indemnisations).repris, 360);
});
test('Rowenta : commande introuvable chez Amazon → à vérifier, jamais réclamable', () => { const c = cas(calc(), '405-0836722-9537000'); assert.equal(c.etat, 'a_verifier'); assert.equal(c.fin, '2027-01-13'); assert.equal(c.canal, ''); });
test('Import en échec, trop vieux (> 48 h) ou absent → tout est bloqué', () => {
    const f = frais(le10), a = (imports) => { const r = calc({ maintenant: le10, imports }); assert.equal(r.imports.ok, false); assert.equal(cas(r, HI).etat, 'a_verifier'); };
    f.forEach((x, n) => { a(f.map((i, k) => k === n ? { ...i, etat: 'erreur', erreur: 'test' } : i)); a(f.map((i, k) => k === n ? { ...i, dernier_succes: '2027-01-08T08:00:00Z' } : i)); a(f.filter((_, k) => k !== n)); });
});
test('Commande FBM, Émirats, geste commercial → jamais réclamables', () => {
    const change = (x) => cas(calc({ maintenant: le10, ventesSR: x.v || D.ventesSR, evts: D.evts.map(e => e.amazon_order_id === HI ? plus(e, x) : e) }), HI).etat, cmd = D.evts.find(e => e.amazon_order_id === HI).details.commande;
    assert.equal(change({ details: { commande: { ...cmd, canal: 'MFN' } } }), 'fbm'); assert.equal(change({ marketplace: 'amazon.ae' }), 'hors_zone');
    assert.equal(change({ montant_article: 5, v: [{ id: 1, amazon_order_id: HI + '|1', quantite: 10, prix_unitaire: 56.93, canal: 'Amazon FBA' }] }), 'geste');
});
test('Montant absent ou taux de change manquant → montant à vérifier', () => {
    for (const x of [{ montant_article: 0, montant_port: 0, details: { ht: 0 } }, { devise: 'XXX' }]) { const c = cas(calc({ maintenant: le10, evts: D.evts.map(e => e.amazon_order_id === HI ? plus(e, x) : e) }), HI); assert.equal(c.etat, 'a_verifier'); assert.ok(c.raisons.some(t => /Montant à vérifier/.test(t))); }
});
test('Après 105 jours → délai dépassé', () => assert.equal(cas(calc({ maintenant: Date.parse('2027-03-13T09:00:00Z') }), HI).etat, 'expire'));
test('Délais : la marge de 7 jours avance la limite, jamais l\'ouverture ; en cas de doute, la date la plus tardive ouvre', () => {
    const decale = D.evts.map(e => e.amazon_order_id === HI && e.source === 'remboursement_client' ? { ...e, date_evt: '2026-12-02T10:00:00Z' } : e), le = (j) => ({ maintenant: Date.parse(j + 'T09:00:00Z'), evts: decale });
    // Fichier : 26/11 ; relevé Amazon : 02/12 → ouverture le 16/01 (02/12 + 45), limite le 11/03 (26/11 + 105)
    const c = cas(calc(le('2027-01-15')), HI); assert.equal(c.debut, '2027-01-16'); assert.equal(c.fin, '2027-03-11'); assert.equal(c.etat, 'futur'); assert.equal(cas(calc(le('2027-01-16')), HI).etat, 'reclamable');
    // Date comptable seule → limite avancée de 7 jours (17/03 → 10/03), ouverture inchangée
    const s = cas(calc({ ...le('2027-01-15'), retoursSR: [] }), HI); assert.equal(s.dateSure, false); assert.equal(s.debut, '2027-01-16'); assert.equal(s.fin, '2027-03-10'); assert.equal(s.etat, 'futur');
});
const { paiementsRetours, rapprocherPaiements } = require('../app-recup-calcul.js');
const opR = (cmd, sku, total, date, h) => ({ cle: `${date} ${h || '10:00'}|Ajustement|Retour Client|${sku}|${cmd}|1|${total}`, sku, total, date_op: date }), retR = (id, cmd, sku, x = {}) => ({ id, amazon_order_id: cmd, sku, devenir: '', devenir_source: '', valeur_recuperee: 0, montant_produit: 20, note_devenir: '', ...x });
const C1 = '111-1111111-1111111', C2 = '222-2222222-2222222';
test('Bouton « Rapprocher » : même SKU mais autre commande → rien', () => assert.deepEqual(rapprocherPaiements([retR(1, C1, 'A')], paiementsRetours([opR(C2, 'A', 10, '2026-05-01')], [], conv)), []));
test('Bouton « Rapprocher » : même commande mais autre SKU → rien', () => assert.deepEqual(rapprocherPaiements([retR(1, C1, 'A')], paiementsRetours([opR(C1, 'B', 10, '2026-05-01')], [], conv)), []));
test('Bouton « Rapprocher » : bonne commande, un seul retour par paiement, et rien au 2e passage', () => {
    const l = [retR(1, C1, 'A'), retR(2, C1, 'A'), retR(3, C2, 'A')], P = paiementsRetours([opR(C1, 'A', 10, '2026-05-01')], [], conv), m = rapprocherPaiements(l, P);
    assert.equal(m.length, 1); assert.equal(m[0][1].valeur_recuperee, 10); Object.assign(l.find(r => r.id === m[0][0]), m[0][1]); assert.deepEqual(rapprocherPaiements(l, P), []);
});
test('Bouton « Rapprocher » : deux paiements sur un retour de 2 unités sont additionnés', () => { const m = rapprocherPaiements([retR(1, C1, 'A', { quantite: 2 })], paiementsRetours([opR(C1, 'A', 10, '2026-05-01', '10:00'), opR(C1, 'A', 10, '2026-05-01', '11:00')], [], conv)); assert.equal(m[0][1].valeur_recuperee, 20); });
test('Bouton « Rapprocher » : même paiement vu dans les deux sources → compté une fois ; repris → ignoré ; choix manuel respecté', () => {
    const e = { source: 'indemnisation', amazon_order_id: C1, sku: 'A', type_operation: 'CustomerReturn', quantite: 1, montant_article: 10, devise: 'EUR', date_evt: '2026-04-20', details: { id: '9' } }, o = [opR(C1, 'A', 10, '2026-05-01')];
    assert.equal(rapprocherPaiements([retR(1, C1, 'A')], paiementsRetours(o, [e], conv))[0][1].valeur_recuperee, 10);
    const rep = { ...e, amazon_order_id: '', type_operation: 'Reimbursement_Reversal', quantite: 0, montant_article: -10, details: { id: '10', origine_id: '9' } }; assert.deepEqual(rapprocherPaiements([retR(1, C1, 'A')], paiementsRetours(o, [e, rep], conv)), []);
    assert.deepEqual(rapprocherPaiements([retR(1, C1, 'A', { devenir: 'revendu', devenir_source: 'manuel' })], paiementsRetours(o, [], conv)), []);
});
