// ═══════════════════════════════════════════════════════════════════
// STOCK RADAR — Données Amazon complémentaires (SP-API, côté serveur), pour chaque compte (?compte=ab84 | izzie)
//   ?action=demander     rapports de la nuit : retours clients, grand livre FBA, frais de stockage, TVA
//   ?action=collecter    récupère les rapports prêts → table rapports_plus
//   ?action=argent       virements Amazon (groupes financiers), frais de services, coupons, promotions
//   ?action=recup        argent à récupérer : remboursements clients, retours FBA, indemnisations → recup_evenements
//   ?action=bsr          classement des ventes des produits en stock → bsr_historique
//   ?action=offres_pays  Buy Box en Allemagne, Italie, Espagne (à tour de rôle) → offres_amazon
//   ?action=repricer     repricer automatique France (si activé dans Stock Radar) ; &essai=1 : simulation sans rien changer
//   ?action=scan (POST {code})  scan avant achat : fiche, Buy Box, classement, frais, droit de vendre
// Accès : Stock Radar connecté (le compte lui-même ou admin) ou les tâches planifiées. Aucune clé ni donnée d'acheteur renvoyée.
// ═══════════════════════════════════════════════════════════════════
import { AsyncLocalStorage } from 'node:async_hooks';
// Comptes Amazon gérés : chaque appel travaille pour un seul compte (?compte=ab84 par défaut, ?compte=izzie)
const COMPTES: Record<string, { user: string; prefixe: string }> = {
  ab84: { user: '868f9ca7-0e6f-42dd-9bf6-9fb23af458bf', prefixe: 'SPAPI_AB84' },
  izzie: { user: 'cf065991-4f0f-43f4-b42c-7be41daac896', prefixe: 'SPAPI_IZZIE' },
};
const ctxCompte = new AsyncLocalStorage<{ user: string; prefixe: string; nom: string }>();
const compte = () => ctxCompte.getStore() || { ...COMPTES.ab84, nom: 'ab84' };
const API = 'https://sellingpartnerapi-eu.amazon.com';
const SB_URL = Deno.env.get('SUPABASE_URL')!;
const SB_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const FR = 'A13V1IB3VIYZZH', DE = 'A1PA6795UKMFR9', IT = 'APJ6JRA9NG5V4', ES = 'A1RKKUPIHCS9HS';
// Places de marché européennes où un compte Amazon Europe peut vendre : identifiant, devise, TVA normale
const PAYS: Record<string, { m: string; devise: string; tva: number; nom: string }> = {
  FR: { m: FR, devise: 'EUR', tva: 20, nom: 'France' }, DE: { m: DE, devise: 'EUR', tva: 19, nom: 'Allemagne' },
  IT: { m: IT, devise: 'EUR', tva: 22, nom: 'Italie' }, ES: { m: ES, devise: 'EUR', tva: 21, nom: 'Espagne' },
  NL: { m: 'A1805IZSGTT6HS', devise: 'EUR', tva: 21, nom: 'Pays-Bas' }, BE: { m: 'AMEN7PMS3EDWL', devise: 'EUR', tva: 21, nom: 'Belgique' },
  IE: { m: 'A28R8C7NBKEWEA', devise: 'EUR', tva: 23, nom: 'Irlande' }, PL: { m: 'A1C3SOZRARQ6R3', devise: 'PLN', tva: 23, nom: 'Pologne' },
  SE: { m: 'A2NODRKZP88ZB9', devise: 'SEK', tva: 25, nom: 'Suède' }, UK: { m: 'A1F83G8C2ARO7P', devise: 'GBP', tva: 20, nom: 'Royaume-Uni' },
};
// Unités de la devise pour 1 euro (dernier taux de la BCE)
const tauxCache: Record<string, number> = { EUR: 1 };
async function tauxDevise(devise: string): Promise<number> {
  if (tauxCache[devise]) return tauxCache[devise];
  const r = await fetch(`https://data-api.ecb.europa.eu/service/data/EXR/D.${devise}.EUR.SP00.A?lastNObservations=1&format=csvdata`);
  if (!r.ok) throw new Error('taux BCE ' + devise + ' : ' + r.status);
  const L = (await r.text()).trim().split('\n'), h = L[0].split(','), v = parseFloat(L[1].split(',')[h.indexOf('OBS_VALUE')]);
  if (!(v > 0)) throw new Error('taux BCE ' + devise + ' illisible');
  return (tauxCache[devise] = v);
}
// Pays où ce compte vend réellement (participations Amazon), rangés dans les réglages du repricer
async function paysPossibles(t: string) {
  const j = await sp(t, '/sellers/v1/marketplaceParticipations');
  const ids = new Set((j.payload || []).filter((x: any) => x.participation?.isParticipating !== false).map((x: any) => x.marketplace?.id));
  const codes = Object.keys(PAYS).filter(c => ids.has(PAYS[c].m));
  await sbEcrire('POST', 'repricer_reglages?on_conflict=user_id', [{ user_id: compte().user, pays_possibles: codes }], 'resolution=merge-duplicates,return=minimal');
  return { pays: codes.map(c => ({ code: c, nom: PAYS[c].nom, devise: PAYS[c].devise })) };
}
const env = (k: string) => (Deno.env.get(k) || '').trim();
const pause = (ms: number) => new Promise(r => setTimeout(r, ms));
const jour = (n = 0) => new Date(Date.now() - n * 864e5).toISOString();

async function jeton(): Promise<string> {
  const r = await fetch('https://api.amazon.com/auth/o2/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: env(compte().prefixe + '_REFRESH_TOKEN'), client_id: env(compte().prefixe + '_CLIENT_ID'), client_secret: env(compte().prefixe + '_CLIENT_SECRET') }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error(`Connexion Amazon refusée (${r.status})`);
  return j.access_token;
}
async function sp(t: string, chemin: string, init: RequestInit = {}, essai = 0): Promise<any> {
  const r = await fetch(API + chemin, { ...init, headers: { 'x-amz-access-token': t, 'Content-Type': 'application/json', Accept: 'application/json', ...(init.headers || {}) } });
  const j = await r.json().catch(() => ({}));
  if (r.status === 429 && essai < 2) { await pause(2500 * (essai + 1)); return sp(t, chemin, init, essai + 1); }
  if (!r.ok) throw new Error(`${chemin.split('?')[0]} → ${r.status} ${(j.errors || []).map((e: any) => e.code + ': ' + e.message).join(' ; ')}`);
  return j;
}
async function sbTout(chemin: string) {
  const res: any[] = [];
  for (let de = 0; ; de += 1000) {
    const r = await fetch(`${SB_URL}/rest/v1/${chemin}`, { headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, Range: `${de}-${de + 999}` } });
    if (!r.ok) throw new Error(`Lecture ${chemin.split('?')[0]} : ${r.status}`);
    const j = await r.json(); res.push(...j); if (j.length < 1000) break;
  }
  return res;
}
async function sbEcrire(m: string, chemin: string, corps?: unknown, prefer = 'return=minimal') {
  const r = await fetch(`${SB_URL}/rest/v1/${chemin}`, { method: m, headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, 'Content-Type': 'application/json', Prefer: prefer }, body: corps === undefined ? undefined : JSON.stringify(corps) });
  if (!r.ok) throw new Error(`Écriture ${chemin.split('?')[0]} : ${r.status} ${(await r.text()).slice(0, 200)}`);
}
const ranger = (type: string, champs: any) => sbEcrire('POST', 'rapports_plus?on_conflict=user_id,type', [{ user_id: compte().user, type, maj: new Date().toISOString(), ...champs }], 'resolution=merge-duplicates,return=minimal');

function tableau(texte: string) {
  const L = texte.replace(/^\uFEFF/, '').split(/\r?\n/).filter(l => l.trim());
  if (!L.length) return { entetes: [] as string[], lignes: [] as Record<string, string>[] };
  const sep = L[0].includes('\t') ? '\t' : ',';
  const dec = (l: string) => sep === '\t' ? l.split('\t') : (l.match(/("([^"]|"")*"|[^,]*)(,|$)/g) || []).map(x => x.replace(/,$/, '').replace(/^"|"$/g, '').replace(/""/g, '"'));
  const h = dec(L[0]).map(x => x.trim().replace(/^"|"$/g, '').toLowerCase());
  return { entetes: h, lignes: L.slice(1).map(l => { const x = dec(l); const o: Record<string, string> = {}; h.forEach((k, i) => o[k] = (x[i] || '').trim()); return o; }) };
}
async function lireRapport(t: string, id: string): Promise<{ etat: string; texte?: string }> {
  const r = await sp(t, `/reports/2021-06-30/reports/${id}`);
  if (r.processingStatus !== 'DONE') return { etat: r.processingStatus };
  const d = await sp(t, `/reports/2021-06-30/documents/${r.reportDocumentId}`);
  let buf = new Uint8Array(await (await fetch(d.url)).arrayBuffer());
  if (d.compressionAlgorithm === 'GZIP') buf = new Uint8Array(await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  let texte = new TextDecoder('utf-8').decode(buf);
  if ((texte.match(/�/g) || []).length > texte.length / 200) texte = new TextDecoder('windows-1252').decode(buf);
  return { etat: 'DONE', texte };
}

// ───────── Rapports de la nuit ─────────
const RAPPORTS: Record<string, () => any> = {
  retours: () => ({ reportType: 'GET_FBA_FULFILLMENT_CUSTOMER_RETURNS_DATA', marketplaceIds: [FR], dataStartTime: jour(120) }),
  grand_livre: () => ({ reportType: 'GET_LEDGER_DETAIL_VIEW_DATA', marketplaceIds: [FR], dataStartTime: jour(75), dataEndTime: jour(1) }),
  stockage: () => { const d = new Date(); return { reportType: 'GET_FBA_STORAGE_FEE_CHARGES_DATA', marketplaceIds: [FR], dataStartTime: new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 3, 1)).toISOString(), dataEndTime: jour(0) }; },
  tva: () => { const d = new Date(); return { reportType: 'GET_VAT_TRANSACTION_DATA', marketplaceIds: [FR], dataStartTime: new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1)).toISOString(), dataEndTime: jour(1) }; },
};
async function demander(t: string, types?: string[]) {
  const res: any = {};
  for (const type of types || Object.keys(RAPPORTS)) {
    try {
      const j = await sp(t, '/reports/2021-06-30/reports', { method: 'POST', body: JSON.stringify(RAPPORTS[type]()) });
      await ranger(type, { rapport_id: j.reportId, etat: 'demande', erreur: '', demande_at: new Date().toISOString() });
      res[type] = 'demandé';
    } catch (e) { const m = (e as Error).message; await ranger(type, { etat: 'erreur', erreur: m.slice(0, 300) }).catch(() => null); res[type] = m; }
    await pause(1200);
  }
  return res;
}
// Le grand livre est gros : on ne garde que les ajustements (pertes, dommages, retrouvés)
function compacter(type: string, texte: string) {
  if (type === 'grand_livre') { const L = texte.split(/\r?\n/); return [L[0], ...L.slice(1).filter(l => /adjust/i.test(l))].join('\n'); }
  return texte;
}
// TVA : totaux par mois, pays d'arrivée, taux et devise (le rapport ligne à ligne est trop lourd)
function resumerTva(texte: string) {
  const { lignes } = tableau(texte);
  const g = new Map<string, any>();
  const v = (o: Record<string, string>, ...cles: string[]) => { for (const c of cles) if (o[c] !== undefined && o[c] !== '') return o[c]; return ''; };
  for (const o of lignes) {
    const type = v(o, 'transaction_type'); if (!/sale|refund/i.test(type)) continue;
    const mois = v(o, 'tax_calculation_date', 'transaction_complete_date').slice(0, 10).split(/[-\/.]/).reverse().join('-');
    const date = /^\d{4}/.test(v(o, 'tax_calculation_date')) ? v(o, 'tax_calculation_date').slice(0, 7) : mois.slice(0, 7);
    const pays = v(o, 'taxable_jurisdiction', 'sale_arrival_country', 'arrival_country');
    const taux = v(o, 'price_of_items_vat_rate_percent', 'vat_rate');
    const dev = v(o, 'transaction_currency_code', 'currency');
    const k = [date, pays, taux, dev, /refund/i.test(type) ? 'remboursement' : 'vente'].join('|');
    const x = g.get(k) || { mois: date, pays, taux: Number(taux) || 0, devise: dev, sens: /refund/i.test(type) ? 'remboursement' : 'vente', ht: 0, tva: 0, n: 0 };
    x.ht += Number(String(v(o, 'total_activity_value_amt_vat_excl', 'total_price_of_items_amt_vat_excl')).replace(',', '.')) || 0;
    x.tva += Number(String(v(o, 'total_activity_value_vat_amt', 'total_price_of_items_vat_amt')).replace(',', '.')) || 0;
    x.n++; g.set(k, x);
  }
  return [...g.values()].map(x => ({ ...x, ht: Math.round(x.ht * 100) / 100, tva: Math.round(x.tva * 100) / 100 }));
}
async function collecter(t: string) {
  const lignes = await sbTout(`rapports_plus?select=type,rapport_id,demande_at&user_id=eq.${compte().user}&etat=eq.demande`);
  const res: any = {};
  for (const l of lignes) {
    if (!l.rapport_id) continue;
    try {
      const r = await lireRapport(t, l.rapport_id);
      if (r.etat === 'DONE') {
        if (l.type === 'tva') await ranger('tva', { etat: 'pret', donnees: resumerTva(r.texte!), texte: null });
        else await ranger(l.type, { etat: 'pret', texte: compacter(l.type, r.texte!) });
        res[l.type] = 'prêt';
      } else if (r.etat === 'IN_QUEUE' || r.etat === 'IN_PROGRESS') {
        if (Date.now() - new Date(l.demande_at).getTime() > 8 * 36e5) { await ranger(l.type, { etat: 'erreur', erreur: 'rapport jamais prêt' }); res[l.type] = 'abandonné'; }
        else res[l.type] = 'en cours';
      } else { await ranger(l.type, { etat: 'erreur', erreur: r.etat === 'FATAL' ? 'refusé par Amazon (droits ou rapport vide)' : r.etat }); res[l.type] = r.etat; }
    } catch (e) { res[l.type] = (e as Error).message; }
  }
  return res;
}

// ───────── Virements, frais de services, coupons, promotions ─────────
async function argent(t: string) {
  const res: any = {};
  // Groupes financiers = périodes de versement (en cours ou versées)
  try {
    const groupes: any[] = []; let next = '';
    for (let i = 0; i < 6; i++) {
      const q = next ? `NextToken=${encodeURIComponent(next)}` : `FinancialEventGroupStartedAfter=${jour(120)}&MaxResultsPerPage=100`;
      const j = await sp(t, `/finances/v0/financialEventGroups?${q}`);
      groupes.push(...(j.payload?.FinancialEventGroupList || []));
      next = j.payload?.NextToken || ''; if (!next) break; await pause(2100);
    }
    const g = groupes.map(x => ({ id: x.FinancialEventGroupId, statut: x.ProcessingStatus, virement_statut: x.FundTransferStatus || '', debut: x.FinancialEventGroupStart || '', fin: x.FinancialEventGroupEnd || '',
      montant: x.OriginalTotal?.CurrencyAmount ?? x.ConvertedTotal?.CurrencyAmount ?? 0, devise: x.OriginalTotal?.CurrencyCode || '', date_virement: x.FundTransferDate || '', solde_debut: x.BeginningBalance?.CurrencyAmount ?? null }));
    await ranger('tresorerie', { etat: 'pret', donnees: g });
    res.tresorerie = g.length;
  } catch (e) { res.tresorerie = (e as Error).message; }
  // Événements des 35 derniers jours : frais de services, coupons, offres éclair, promotions par commande
  try {
    const ev: Record<string, any[]> = {}; let next = '';
    for (let p = 0; p < 30; p++) {
      const q = next ? `NextToken=${encodeURIComponent(next)}` : `PostedAfter=${jour(35)}&PostedBefore=${new Date(Date.now() - 3 * 60e3).toISOString()}&MaxResultsPerPage=100`;
      const j = await sp(t, `/finances/v0/financialEvents?${q}`);
      for (const [k, v] of Object.entries(j.payload?.FinancialEvents || {})) if (Array.isArray(v)) (ev[k] = ev[k] || []).push(...v);
      next = j.payload?.NextToken || ''; if (!next) break; await pause(2100);
    }
    const services: any[] = [];
    for (const s of ev.ServiceFeeEventList || []) for (const f of s.FeeList || []) services.push({ date: String(s.PostedDate || '').slice(0, 10) || '', type: f.FeeType, description: s.FeeDescription || s.FeeReason || '', asin: s.ASIN || '', sku: s.SellerSKU || '', montant: f.FeeAmount?.CurrencyAmount || 0, devise: f.FeeAmount?.CurrencyCode || '' });
    const coupons = (ev.CouponPaymentEventList || []).map((c: any) => ({ date: String(c.PostedDate || '').slice(0, 10), coupon: c.CouponId || '', description: c.SellerCouponDescription || '', montant: c.TotalAmount?.CurrencyAmount || 0, devise: c.TotalAmount?.CurrencyCode || '', utilisations: c.ClipOrRedemptionCount || 0 }));
    const offres = (ev.SellerDealPaymentEventList || []).map((d: any) => ({ date: String(d.postedDate || d.PostedDate || '').slice(0, 10), description: d.dealDescription || d.DealDescription || '', type: d.eventType || d.EventType || '', montant: (d.totalAmount || d.TotalAmount)?.CurrencyAmount || 0, devise: (d.totalAmount || d.TotalAmount)?.CurrencyCode || '' }));
    const promos: any[] = [];
    for (const s of ev.ShipmentEventList || []) for (const it of s.ShipmentItemList || []) {
      const m = (it.PromotionList || []).reduce((x: number, p: any) => x + (p.PromotionAmount?.CurrencyAmount || 0), 0);
      if (m) promos.push({ oid: s.AmazonOrderId, sku: it.SellerSKU || '', date: String(s.PostedDate || '').slice(0, 10), montant: Math.round(m * 100) / 100, devise: (it.PromotionList[0]?.PromotionAmount?.CurrencyCode) || '' });
    }
    await ranger('frais_services', { etat: 'pret', donnees: { services, coupons, offres, promos } });
    res.frais_services = { services: services.length, coupons: coupons.length, offres: offres.length, promos: promos.length };
  } catch (e) { res.frais_services = (e as Error).message; }
  return res;
}

// ───────── Produits en stock (ASIN) ─────────
async function asinsEnStock() {
  const p = await sbTout(`produits?select=asin,qte_fba,qte_fbm,qte_entrepot,vendu&user_id=eq.${compte().user}&vendu=eq.false`);
  return [...new Set(p.filter((x: any) => /^B0[A-Z0-9]{8}$/.test(String(x.asin || '').toUpperCase()) && ((x.qte_fba || 0) + (x.qte_fbm || 0) + (x.qte_entrepot || 0)) > 0).map((x: any) => String(x.asin).toUpperCase()))];
}

// ───────── Classement des ventes (BSR) ─────────
async function bsr(t: string, n = 180) {
  const asins = await asinsEnStock();
  const auj = new Date().toISOString().slice(0, 10);
  const deja = new Set((await sbTout(`bsr_historique?select=asin&user_id=eq.${compte().user}&jour=eq.${auj}`)).map((x: any) => x.asin));
  const lot = asins.filter(a => !deja.has(a)).slice(0, n);
  const lignes: any[] = [], erreurs: string[] = [];
  const debut = Date.now();
  for (const a of lot) {
    if (Date.now() - debut > 120e3) break;
    try {
      const j = await sp(t, `/catalog/2022-04-01/items/${a}?marketplaceIds=${FR}&includedData=salesRanks`);
      const sr = (j.salesRanks || [])[0] || {};
      const d = (sr.displayGroupRanks || [])[0], c = (sr.classificationRanks || [])[0];
      const r = d || c;
      lignes.push({ user_id: compte().user, asin: a, jour: auj, rang: r?.rank ?? null, categorie: r?.title || '' });
    } catch (e) { if (erreurs.length < 3) erreurs.push(a + ' : ' + (e as Error).message.slice(0, 100)); }
    await pause(520);
  }
  if (lignes.length) await sbEcrire('POST', 'bsr_historique?on_conflict=user_id,asin,jour', lignes, 'resolution=merge-duplicates,return=minimal');
  // Ménage : 400 jours d'historique
  await sbEcrire('DELETE', `bsr_historique?user_id=eq.${compte().user}&jour=lt.${new Date(Date.now() - 400 * 864e5).toISOString().slice(0, 10)}`).catch(() => null);
  return { en_stock: asins.length, releves: lignes.length, restants: Math.max(0, asins.length - deja.size - lignes.length), erreurs };
}

// ───────── Repricer automatique (France) ─────────
// Interrupteur par compte (repricer_reglages.actif, désactivé d'office). Le plancher et le maximum de chaque produit,
// et la règle réellement appliquée après les automatisations, sont calculés par Stock Radar (même calcul du bénéfice
// que l'application) et rangés dans repricer_produits ; ici on applique la règle aux dernières offres relevées,
// sans jamais passer sous le plancher.
const arr2 = (x: number) => Math.round(x * 100) / 100;
const AMAZON_IDS = new Set(['A1X6FK5RDHNB96', 'A3JWKAKR8XB7XF', 'A11IL2PNWYJU7H', 'A1AT7YVPFBWXBL', 'A3P5ROKL5A1OLE']);
const heureParis = () => parseInt(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: 'Europe/Paris' }).format(new Date()), 10);
function dansLaNuit(r: any, h = heureParis()) {
  if (!r.nuit_active) return false;
  const d = Number(r.nuit_debut) || 0, f = Number(r.nuit_fin) || 0;
  return d === f ? false : d < f ? h >= d && h < f : h >= d || h < f;
}
const EUROPE = new Set(['FR', 'DE', 'IT', 'ES', 'NL', 'BE', 'LU', 'AT', 'PL', 'SE', 'DK', 'FI', 'IE', 'PT', 'CZ', 'SK', 'SI', 'HU', 'RO', 'BG', 'GR', 'HR', 'EE', 'LV', 'LT', 'CY', 'MT', 'GB', 'UK', 'CH', 'NO']);
// Concurrents retenus par la règle (détail des offres) : null si le détail n'est pas encore relevé
function concurrentsRetenus(o: any, r: any, guerre?: Set<string>) {
  const det = Array.isArray(o.offres_detail) ? o.offres_detail : null;
  if (!det) return null;
  const exclus = new Set(String(r.vendeurs_exclus || '').toUpperCase().split(/[\s,;]+/).filter(Boolean));
  return det.filter((x: any) => !x.m && x.v && !exclus.has(x.v) && !(guerre && guerre.has(x.v))
    && (x.f || r.face_fbm === 'suivre')
    && !(AMAZON_IDS.has(x.v) && r.face_amazon === 'laisser')
    && !(Number(r.avis_min_pct) > 0 && Number(x.a) > 0 && !AMAZON_IDS.has(x.v) && x.n < Number(r.avis_min_pct))
    && !(r.hors_europe === 'ignorer' && x.c && !EUROPE.has(String(x.c).toUpperCase())));
}
// Vendeurs en guerre des prix : au moins N baisses sur les X dernières heures
function vendeursEnGuerre(r: any, suivi: any) {
  const g = new Set<string>();
  if (!r.anti_guerre || !suivi) return g;
  const depuis = Date.now() - (Number(r.anti_guerre_heures) || 24) * 36e5, n = Number(r.anti_guerre_baisses) || 3;
  for (const [v, x] of Object.entries(suivi as Record<string, any>)) if ((x.b || []).filter((t: number) => t >= depuis).length >= n) g.add(v);
  return g;
}
function deciderPrix(o: any, r: any, plancher: number, plafond: number | null, opt: { retourNuit?: boolean; guerre?: Set<string>; v30?: number } = {}) {
  const mon = Number(o.mon_prix) || null, bb = Number(o.buybox_prix) || null;
  const ecart = Number(r.ecart) || 0.01;
  const sousBb = (p: number) => r.strategie !== 'dessous' ? p : r.ecart_type === 'pct' ? p * (1 - ecart / 100) : p - ecart;
  const libEcart = r.ecart_type === 'pct' ? `${ecart} %` : `${ecart} €`;
  const hausse = (Number(r.hausse_pas_pct) || 3) / 100;
  const bbVendeur = String(o.buybox_vendeur || '');
  let cible: number | null = null, raison = '';
  if (r.strategie === 'velocite' && Number(r.velocite_cible) > 0) {
    // Vitesse de vente : on vise X ventes sur 30 jours, sans regarder les concurrents
    if (!mon) return null;
    const v = opt.v30 || 0, c = Number(r.velocite_cible);
    if (v > c * 1.2) { cible = mon * (1 + hausse); raison = `vitesse : ${v} ventes / 30 j pour ${c} visées, on monte`; }
    else if (v < c * 0.8) { cible = mon * (1 - hausse); raison = `vitesse : ${v} ventes / 30 j pour ${c} visées, on baisse`; }
    else { cible = mon; raison = `vitesse dans l'objectif (${v} ventes / 30 j)`; }
  } else {
    const retenus = concurrentsRetenus(o, r, opt.guerre);
    const seul = retenus ? !retenus.length : !o.prix_min_fba || (mon != null && Math.abs(Number(o.prix_min_fba) - mon) < 0.005 && o.buybox_moi);
    if (o.buybox_moi) {
      if (plafond && mon && mon < plafond) {
        if (seul && r.seul_max) { cible = plafond; raison = 'Buy Box à vous et aucun concurrent retenu : prix au maximum'; }
        else { cible = Math.min(plafond, mon * (1 + hausse)); raison = 'Buy Box à vous : on remonte vers le maximum'; }
      } else { cible = mon; raison = 'Buy Box à vous au bon prix'; }
    } else if (bb && AMAZON_IDS.has(bbVendeur) && r.face_amazon === 'laisser') {
      cible = mon; raison = 'Amazon a la Buy Box : la règle ne le concurrence pas';
    } else if (retenus) {
      const bbO = o.offres_detail.find((x: any) => x.bb);
      if (bbO && retenus.includes(bbO)) { cible = sousBb(bbO.p); raison = r.strategie === 'dessous' ? `Buy Box concurrente ${bbO.p} € − ${libEcart}` : `alignement sur la Buy Box ${bbO.p} €`; }
      else if (!bb && mon && r.buybox_absente === 'baisser') { cible = mon - 0.01; raison = 'pas de Buy Box affichée : baisse de 0,01 € jusqu\'à son retour'; }
      else if (retenus.length) { const m = Math.min(...retenus.map((x: any) => x.p)); cible = sousBb(m); raison = `concurrent retenu le moins cher ${m} €${bbO ? ' (vendeur de la Buy Box écarté par la règle)' : ''}`; }
      else if (mon) {
        if (r.seul_max && plafond) { cible = plafond; raison = 'aucun concurrent retenu (seul, en rupture ou écartés) : prix au maximum'; }
        else { cible = plafond && mon < plafond ? Math.min(plafond, mon * (1 + hausse)) : mon; raison = 'aucun concurrent retenu : on remonte doucement'; }
      }
      if (opt.guerre && opt.guerre.size) raison += ` · ${opt.guerre.size} vendeur(s) en guerre des prix ignoré(s)`;
    } else if (bb && (o.buybox_fba !== false || r.face_fbm === 'suivre')) {
      cible = sousBb(bb); raison = r.strategie === 'dessous' ? `Buy Box concurrente ${bb} € − ${libEcart}` : `alignement sur la Buy Box ${bb} €`;
    } else if (!bb && mon && r.buybox_absente === 'baisser') {
      cible = mon - 0.01; raison = 'pas de Buy Box affichée : baisse de 0,01 € jusqu\'à son retour';
    } else if (o.prix_min_fba && (!mon || Math.abs(Number(o.prix_min_fba) - mon) > 0.005)) {
      cible = sousBb(Number(o.prix_min_fba)); raison = bb ? `Buy Box en FBM ignorée : FBA le moins cher ${o.prix_min_fba} €` : `FBA le moins cher ${o.prix_min_fba} €`;
    } else if (mon) {
      if (r.seul_max && plafond) { cible = plafond; raison = 'pas de concurrent FBA : prix au maximum'; }
      else { cible = plafond && mon < plafond ? Math.min(plafond, mon * (1 + hausse)) : mon; raison = 'pas de concurrent FBA moins cher'; }
    }
  }
  if (cible == null) return null;
  let prix = cible;
  if (prix < plancher) { prix = plancher; raison += ` · bloqué au plancher ${plancher} €`; }
  if (plafond && prix > plafond) { prix = plafond; raison += ' · limité au maximum'; }
  const bmax = (Number(r.baisse_max_pct) || 10) / 100;
  if (!opt.retourNuit && mon && prix < mon * (1 - bmax)) { prix = Math.max(plancher, mon * (1 - bmax)); raison += ` · baisse limitée à ${Math.round(bmax * 100)} % par passage`; }
  if (opt.retourNuit) raison = 'fin de la pause de nuit · ' + raison;
  return { prix: arr2(prix), raison };
}
async function repricerPays(t: string, essai: boolean, code: string, reg: any) {
  const u = compte().user, P = PAYS[code], M = P.m;
  const regles = await sbTout(`repricer_regles?select=*&user_id=eq.${u}`);
  const defaut = regles.find((r: any) => r.par_defaut) || regles[0];
  let affect = new Map<string, any>((await sbTout(`repricer_produits?select=*&user_id=eq.${u}&marketplace=eq.${M}`)).map((x: any) => [x.asin, x]));
  const offres = await sbTout(`offres_amazon?select=*&user_id=eq.${u}&marketplace=eq.${M}`);
  let bornesEssai: any[] = [];
  const affFR = code === 'FR' ? affect : new Map<string, any>((await sbTout(`repricer_produits?select=*&user_id=eq.${u}&marketplace=eq.${FR}`)).map((x: any) => [x.asin, x]));
  if (code !== 'FR') {
    try { bornesEssai = (await bornesPays(t, code, affFR, affect, offres, essai, Math.max(0, Number(reg?.pays?.supplement) || 0), reg?.pays?.paneu === true, reg?.pays?.tva_fr === true)).map((x: any) => ({ asin: x.asin, plancher_fr: Number(affFR.get(x.asin)?.plancher), plancher: x.plancher, plafond_fr: affFR.get(x.asin)?.plafond, plafond: x.plafond, frais_fba_fr: x.fba_fr, frais_fba_pays: x.fba_pays })); } catch (e) { bornesEssai = [{ erreur: (e as Error).message.slice(0, 200) }]; }
    affect = new Map<string, any>((await sbTout(`repricer_produits?select=*&user_id=eq.${u}&marketplace=eq.${M}`)).map((x: any) => [x.asin, x]));
  }
  const skus = await sbTout(`etiquettes_fba?select=sku,asin,etat&user_id=eq.${u}`);
  const prod = await sbTout(`produits?select=asin,qte_fba,qte_fbm&user_id=eq.${u}&vendu=eq.false`);
  const stock = new Set(prod.filter((x: any) => ((x.qte_fba || 0) + (x.qte_fbm || 0)) > 0).map((x: any) => String(x.asin || '').toUpperCase()));
  const moi = await idVendeur(t);
  if (!moi) throw new Error('identifiant vendeur Amazon inconnu');
  const maintenant = Date.now(), h = heureParis();
  // Ventes des 30 derniers jours par ASIN (stratégie « vitesse de vente »)
  const v30 = new Map<string, number>();
  if (regles.some((r: any) => r.strategie === 'velocite')) {
    const asinDe = new Map((await sbTout(`produits?select=id,asin&user_id=eq.${u}`)).map((x: any) => [x.id, String(x.asin || '').toUpperCase()]));
    for (const v of await sbTout(`ventes?select=produit_id,quantite&user_id=eq.${u}&date_vente=gte.${new Date(maintenant - 30 * 864e5).toISOString().slice(0, 10)}`)) {
      const a = asinDe.get(v.produit_id); if (a) v30.set(a, (v30.get(a) || 0) + (Number(v.quantite) || 1));
    }
  }
  // Suivi des baisses de chaque concurrent (anti-guerre des prix), mis à jour quand l'offre a été relue
  const suivis: { asin: string; concurrents: any; concurrents_maj: string }[] = [];
  const suivre = (o: any, a: any) => {
    const det = Array.isArray(o.offres_detail) ? o.offres_detail : null;
    if (!det || !a) return a?.concurrents || null;
    if (a.concurrents_maj && new Date(a.concurrents_maj).getTime() >= new Date(o.maj).getTime()) return a.concurrents;
    const avant = a.concurrents || {}, apres: any = {}, garde = maintenant - 72 * 36e5;
    for (const x of det) {
      if (x.m || !x.v) continue;
      const b = ((avant[x.v]?.b) || []).filter((t: number) => t >= garde);
      if (avant[x.v] && x.p < Number(avant[x.v].p) - 0.005) b.push(maintenant);
      apres[x.v] = { p: x.p, b };
    }
    suivis.push({ asin: String(o.asin).toUpperCase(), concurrents: apres, concurrents_maj: o.maj });
    return apres;
  };
  const decisions: any[] = [], ignores: Record<string, number> = {}, nuitFinie: string[] = [];
  const passe = (k: string) => { ignores[k] = (ignores[k] || 0) + 1; };
  for (const o of offres) {
    const asin = String(o.asin).toUpperCase();
    if (!stock.has(asin)) { passe('sans stock'); continue; }
    const a: any = affect.get(asin), af: any = affFR.get(asin);
    if (code !== 'FR' && !(Number(o.mon_prix) > 0)) { passe('pas d\'offre dans ce pays'); continue; }
    const r = regles.find((x: any) => x.id === af?.regle_auto_id) || regles.find((x: any) => x.id === af?.regle_id) || defaut;
    if (!r) { passe('aucune règle'); continue; }
    if ((a && a.actif === false) || (af && af.actif === false)) { passe('repricer coupé sur ce produit'); continue; }
    const suivi = suivre(o, a);
    if (!a || (!(Number(a.prix_min) > 0) && (!(Number(a.plancher) > 0) || !a.bornes_maj || maintenant - new Date(a.bornes_maj).getTime() > 7 * 864e5))) { passe(code === 'FR' ? 'plancher à recalculer (ouvrir Stock Radar)' : 'plancher du pays pas encore calculé'); continue; }
    if (maintenant - new Date(o.maj).getTime() > 200 * 60e3) { passe('offres trop anciennes'); continue; }
    if (!(Number(o.mon_prix) > 0)) { passe('mon prix inconnu'); continue; }
    // Minimum et maximum forcés sur ce produit dans ce pays : ils passent devant ceux de la règle
    const plancher = Number(a.prix_min) > 0 ? Number(a.prix_min) : Number(a.plancher);
    let plafond = Number(a.prix_max) > 0 ? Number(a.prix_max) : (Number(a.plafond) > 0 ? Number(a.plafond) : null);
    if (plafond != null && plafond < plancher) plafond = plancher;
    let d: { prix: number; raison: string } | null, nuit = false;
    if (dansLaNuit(r, h)) {
      if (!plafond) { passe('pause de nuit sans maximum connu'); continue; }
      d = { prix: arr2(plafond), raison: `pause de nuit (${r.nuit_debut} h – ${r.nuit_fin} h) : prix au maximum` }; nuit = true;
    } else d = deciderPrix(o, r, plancher, plafond, { retourNuit: !!a.nuit, guerre: vendeursEnGuerre(r, suivi), v30: v30.get(asin) || 0 });
    if (d && r.strategie === 'velocite' && a.dernier_envoi && maintenant - new Date(a.dernier_envoi).getTime() < 22 * 36e5 && Math.abs(d.prix - Number(o.mon_prix)) >= 0.005) { passe('vitesse de vente : un changement par jour au plus'); continue; }
    if (!d || Math.abs(d.prix - Number(o.mon_prix)) < 0.005) {
      if (a.nuit && !nuit) nuitFinie.push(asin);
      passe(nuit ? 'pause de nuit : déjà au maximum' : 'déjà au bon prix'); continue;
    }
    if (a.dernier_envoi && Math.abs(Number(a.dernier_prix) - d.prix) < 0.005 && maintenant - new Date(a.dernier_envoi).getTime() < 60 * 60e3) { passe('déjà envoyé, en attente chez Amazon'); continue; }
    const s = skus.filter((x: any) => String(x.asin).toUpperCase() === asin && /neuf|new/i.test(x.etat || 'neuf')).map((x: any) => x.sku);
    if (!s.length) { passe('SKU inconnu'); continue; }
    const det = Array.isArray(o.offres_detail) ? o.offres_detail.filter((x: any) => !x.m) : [];
    const moins = (l: any[]) => l.length ? Math.min(...l.map((x: any) => Number(x.p))) : null;
    // Photo de la concurrence au moment du changement, pour le journal
    const contexte = { nb: o.nb_offres ?? null, min_fba: moins(det.filter((x: any) => x.f)) ?? o.prix_min_fba ?? null, min_fbm: moins(det.filter((x: any) => !x.f)) ?? o.prix_min_fbm ?? null, bb_fba: o.buybox_fba ?? null, bb_amazon: AMAZON_IDS.has(String(o.buybox_vendeur || '')), bb_moi: !!o.buybox_moi, plancher, plafond };
    decisions.push({ asin, skus: s, ancien: Number(o.mon_prix), nouveau: d.prix, raison: d.raison, buybox: o.buybox_prix, nuit, regle: r.nom, contexte });
  }
  const lot = decisions.slice(0, 40);
  const resultats: any[] = [];
  if (!essai) for (const x of suivis) await sbEcrire('PATCH', `repricer_produits?user_id=eq.${u}&asin=eq.${x.asin}&marketplace=eq.${M}`, { concurrents: x.concurrents, concurrents_maj: x.concurrents_maj }).catch(() => null);
  if (essai) {
    const sku = skus[0]?.sku;
    let acces = 'aucun SKU';
    if (sku) try { const j = await sp(t, `/listings/2021-08-01/items/${moi}/${encodeURIComponent(sku)}?marketplaceIds=${M}&includedData=offers`); acces = 'ok : ' + JSON.stringify(j.offers || []).slice(0, 200); } catch (e) { acces = (e as Error).message.slice(0, 200); }
    return { essai: true, pays: code, actif: !!reg?.actif, heure_paris: h, acces_fiches: acces, a_changer: lot, ignores, ...(code !== 'FR' ? { planchers_du_pays: bornesEssai } : {}) };
  }
  for (const d of lot) {
    for (const sku of d.skus) {
      let statut = 'envoyé', message = '';
      try {
        const j = await sp(t, `/listings/2021-08-01/items/${moi}/${encodeURIComponent(sku)}?marketplaceIds=${M}&issueLocale=fr_FR`, { method: 'PATCH', body: JSON.stringify({ productType: 'PRODUCT', patches: [{ op: 'replace', path: '/attributes/purchasable_offer', value: [{ marketplace_id: M, currency: P.devise, our_price: [{ schedule: [{ value_with_tax: d.nouveau }] }] }] }] }) });
        statut = j.status === 'ACCEPTED' ? 'accepté' : (j.status || 'inconnu').toLowerCase();
        message = (j.issues || []).map((x: any) => x.message).join(' ; ').slice(0, 300);
      } catch (e) { statut = 'erreur'; message = (e as Error).message.slice(0, 300); }
      resultats.push({ asin: d.asin, sku, statut });
      await sbEcrire('POST', 'repricer_journal', [{ user_id: u, marketplace: M, asin: d.asin, sku, ancien: d.ancien, nouveau: d.nouveau, buybox: d.buybox, raison: `${d.regle} · ${d.raison}`, statut, message, contexte: d.contexte }]).catch(() => null);
      await pause(250);
    }
    if (resultats.some(x => x.asin === d.asin && x.statut === 'accepté'))
      await sbEcrire('PATCH', `repricer_produits?user_id=eq.${u}&asin=eq.${d.asin}&marketplace=eq.${M}`, { dernier_prix: d.nouveau, dernier_envoi: new Date().toISOString(), nuit: d.nuit }).catch(() => null);
  }
  for (const asin of nuitFinie) await sbEcrire('PATCH', `repricer_produits?user_id=eq.${u}&asin=eq.${asin}&marketplace=eq.${M}`, { nuit: false }).catch(() => null);
  const ok = resultats.filter(x => x.statut === 'accepté').length, ko = resultats.length - ok;
  return { pays: code, resume: lot.length ? `${ok} prix changé(s)${ko ? `, ${ko} refusé(s)` : ''}` : 'aucun prix à changer', resultats, ignores };
}

// Plancher et maximum d'un pays, calculés par le serveur à partir de ceux de la France :
// même gain net qu'au plancher français, avec la TVA, les frais Amazon et la devise du pays.
async function bornesPays(t: string, code: string, affFR: Map<string, any>, aff: Map<string, any>, offres: any[], essai: boolean, supplement = 0, panEu = false, tvaFr = false) {
  // Sans guichet unique (OSS) ni numéro de TVA local, c'est la TVA française qui s'applique aux ventes dans l'Union européenne
  const u = compte().user, P = PAYS[code], tFR = PAYS.FR.tva / 100, tM = (tvaFr && code !== 'UK' ? PAYS.FR.tva : P.tva) / 100;
  const k = await tauxDevise(P.devise);
  const regM = (await sbTout(`repricer_reglages?select=maj&user_id=eq.${u}`))[0], depuisReglage = regM?.maj ? new Date(regM.maj).getTime() : 0;
  const aFaire = offres.filter((o: any) => Number(o.mon_prix) > 0).map((o: any) => String(o.asin).toUpperCase()).filter(asin => {
    const f = affFR.get(asin), a = aff.get(asin);
    if (!f || !(Number(f.plancher) > 0) || !f.bornes_maj) return false;
    return !a || !a.bornes_maj || new Date(a.bornes_maj).getTime() < Math.max(new Date(f.bornes_maj).getTime(), depuisReglage) || Date.now() - new Date(a.bornes_maj).getTime() > 6 * 864e5;
  }).slice(0, 20);
  const lignes: any[] = [], fraisVus: any[] = [];
  for (let i = 0; i < aFaire.length; i += 10) {
    const tr = aFaire.slice(i, i + 10);
    const corps = tr.flatMap((asin, n) => {
      const pFR = Number(affFR.get(asin).plancher), pM = Math.round(pFR / (1 + tFR) * (1 + tM) * k * 100) / 100;
      // Sans programme pan-européen, le colis part de France : on demande à Amazon ses frais d'expédition transfrontalière (EFN)
      return [[FR, 'EUR', pFR, 'f' + n], [P.m, P.devise, pM, 'm' + n]].map(([m, dev, prix, id]) => ({ IdType: 'ASIN', IdValue: asin, FeesEstimateRequest: { MarketplaceId: m, IsAmazonFulfilled: true, Identifier: id, PriceToEstimateFees: { ListingPrice: { CurrencyCode: dev, Amount: prix } }, ...(m !== FR && !panEu ? { OptionalFulfillmentProgram: 'FBA_EFN' } : {}) } }));
    });
    const f = await sp(t, '/products/fees/v0/feesEstimate', { method: 'POST', body: JSON.stringify(corps) });
    const lire = (r: any) => {
      const est = r?.FeesEstimate; if (r?.Status !== 'Success' || !est) return null;
      const fba = (est.FeeDetailList || []).filter((q: any) => /FBA/i.test(q.FeeType || '')).reduce((s2: number, q: any) => s2 + (q.FinalFee?.Amount || 0), 0);
      return { total: est.TotalFeesEstimate?.Amount ?? 0, fba };
    };
    tr.forEach((asin, n) => {
      const fr = affFR.get(asin), pFR = Number(fr.plancher), eFR = lire((f || [])[2 * n]), eM = lire((f || [])[2 * n + 1]);
      if (!eFR || !eM) return;
      const pEssai = pFR / (1 + tFR) * (1 + tM);                    // prix d'essai en euros
      const net = pFR / (1 + tFR) - eFR.total;                       // gain net visé (hors TVA, après frais Amazon)
      const comm = Math.max(0, (eM.total - eM.fba) / k) / pEssai;    // commission du pays, en part du prix
      const den = 1 / (1 + tM) - comm; if (den <= 0.05) return;
      // Prudence : jamais sous l'équivalent du plancher français (Amazon annonce les frais d'un stock placé dans le pays ;
      // expédié depuis la France, l'envoi coûte plus cher), plus le supplément par unité réglé pour l'étranger.
      const plancherEur = Math.max((net + eM.fba / k) / den, pEssai) + supplement;
      const plancher = Math.ceil(plancherEur * k * 100) / 100;
      const plafond = Number(fr.plafond) > 0 ? Math.round(plancher * Number(fr.plafond) / pFR * 100) / 100 : null;
      fraisVus.push({ asin, fba_fr: eFR.fba, fba_pays: Math.round(eM.fba / k * 100) / 100 });
      lignes.push({ user_id: u, asin, marketplace: P.m, plancher, plafond, bornes_maj: new Date().toISOString(), maj: new Date().toISOString() });
    });
    if (i + 10 < aFaire.length) await pause(1200);
  }
  if (lignes.length && !essai) await sbEcrire('POST', 'repricer_produits?on_conflict=user_id,asin,marketplace', lignes, 'resolution=merge-duplicates,return=minimal');
  return lignes.map(x => ({ ...x, ...(fraisVus.find(f => f.asin === x.asin) || {}) }));
}

// Repricer : la France d'abord, puis chaque pays activé dans les réglages (éteints par défaut)
async function repricer(t: string, essai: boolean, seul = '') {
  const u = compte().user;
  const reg = (await sbTout(`repricer_reglages?select=*&user_id=eq.${u}`))[0];
  if (!reg?.actif && !essai) return { actif: false };
  const actifs = ['FR', ...Object.keys(PAYS).filter(c => c !== 'FR' && reg?.pays?.[c] === true)].filter(c => !seul || c === seul || essai && seul === c);
  const liste = seul && PAYS[seul] && essai ? [seul] : actifs;
  const sorties: any[] = [], debut = Date.now();
  for (const c of liste) {
    if (Date.now() - debut > 95e3) { sorties.push({ pays: c, resume: 'reporté au prochain passage (temps écoulé)' }); continue; }
    try { sorties.push(await repricerPays(t, essai, c, reg)); } catch (e) { sorties.push({ pays: c, resume: 'erreur : ' + (e as Error).message.slice(0, 120) }); }
  }
  if (essai) return sorties.length === 1 ? sorties[0] : { essai: true, pays: sorties };
  const resume = sorties.length === 1 ? sorties[0].resume : sorties.map(x => `${x.pays} : ${x.resume}`).join(' · ');
  await sbEcrire('PATCH', `repricer_reglages?user_id=eq.${u}`, { dernier_passage: new Date().toISOString(), dernier_resume: resume.slice(0, 400) }).catch(() => null);
  await sbEcrire('DELETE', `repricer_journal?user_id=eq.${u}&created_at=lt.${new Date(Date.now() - 90 * 864e5).toISOString()}`).catch(() => null);
  return { actif: true, resume, pays: sorties };
}

// ───────── Barème Amazon : frais exacts de chaque offre, relevés à tour de rôle, et changements d'un relevé à l'autre ─────────
// Pour chaque produit en stock et chaque pays où j'ai une offre : frais d'expédition FBA et commission au prix actuel,
// tels qu'Amazon les annonce. 400 offres par passage, les plus anciennes d'abord.
async function bareme(t: string, max = 400) {
  const u = compte().user;
  const stock = new Set(await asinsEnStock());
  const offres = (await sbTout(`offres_amazon?select=asin,marketplace,mon_prix&user_id=eq.${u}&mon_prix=gt.0`)).filter((o: any) => stock.has(String(o.asin).toUpperCase()));
  const connus = new Map((await sbTout(`frais_bareme?select=*&user_id=eq.${u}`)).map((x: any) => [x.asin + '|' + x.marketplace, x]));
  const reg = (await sbTout(`repricer_reglages?select=pays&user_id=eq.${u}`).catch(() => []))[0];
  const panEu = reg?.pays?.paneu === true;
  const devise = (m: string) => Object.values(PAYS).find(p => p.m === m)?.devise || 'EUR';
  const lot = offres.filter((o: any) => Object.values(PAYS).some(p => p.m === o.marketplace))
    .sort((a: any, b: any) => String(connus.get(a.asin + '|' + a.marketplace)?.maj || '').localeCompare(String(connus.get(b.asin + '|' + b.marketplace)?.maj || ''))).slice(0, max);
  const lignes: any[] = [], changes: any[] = [], erreurs: string[] = [], debut = Date.now();
  for (let i = 0; i < lot.length && Date.now() - debut < 110e3; i += 20) {
    const tr = lot.slice(i, i + 20);
    try {
      const corps = tr.map((o: any, n: number) => ({ IdType: 'ASIN', IdValue: o.asin, FeesEstimateRequest: { MarketplaceId: o.marketplace, IsAmazonFulfilled: true, Identifier: 'b' + n, PriceToEstimateFees: { ListingPrice: { CurrencyCode: devise(o.marketplace), Amount: Number(o.mon_prix) } }, ...(o.marketplace !== FR && !panEu ? { OptionalFulfillmentProgram: 'FBA_EFN' } : {}) } }));
      const f = await sp(t, '/products/fees/v0/feesEstimate', { method: 'POST', body: JSON.stringify(corps) });
      tr.forEach((o: any, n: number) => {
        const est = (f || [])[n]?.FeesEstimate; if ((f || [])[n]?.Status !== 'Success' || !est) return;
        const fba = (est.FeeDetailList || []).filter((q: any) => /FBA/i.test(q.FeeType || '')).reduce((s2: number, q: any) => s2 + (q.FinalFee?.Amount || 0), 0);
        const total = est.TotalFeesEstimate?.Amount ?? 0, prix = Number(o.mon_prix), commission = Math.max(0, total - fba);
        const pct = prix > 0 ? Math.round(commission / prix * 1000) / 10 : null;
        const av: any = connus.get(o.asin + '|' + o.marketplace);
        if (av) {
          const prixBouge = Math.abs(prix - Number(av.prix)) > Number(av.prix) * 0.03;
          if (Math.abs(fba - Number(av.fba)) >= 0.05) changes.push({ user_id: u, asin: o.asin, marketplace: o.marketplace, type: 'fba', avant: av.fba, apres: fba, prix_avant: av.prix, prix, devise: devise(o.marketplace), raison: prixBouge ? 'tranche de prix' : 'barème Amazon' });
          if (pct != null && av.commission_pct != null && Math.abs(pct - Number(av.commission_pct)) >= 0.5) changes.push({ user_id: u, asin: o.asin, marketplace: o.marketplace, type: 'commission', avant: av.commission_pct, apres: pct, prix_avant: av.prix, prix, devise: devise(o.marketplace), raison: prixBouge ? 'tranche de prix' : 'taux Amazon' });
        }
        lignes.push({ user_id: u, asin: o.asin, marketplace: o.marketplace, prix, devise: devise(o.marketplace), fba: Math.round(fba * 100) / 100, commission: Math.round(commission * 100) / 100, commission_pct: pct, total, maj: new Date().toISOString() });
      });
    } catch (e) { erreurs.push((e as Error).message.slice(0, 100)); if (erreurs.length > 3) break; }
    await pause(2100);
  }
  if (lignes.length) await sbEcrire('POST', 'frais_bareme?on_conflict=user_id,asin,marketplace', lignes, 'resolution=merge-duplicates,return=minimal');
  if (changes.length) await sbEcrire('POST', 'frais_changements', changes, 'return=minimal');
  await sbEcrire('DELETE', `frais_changements?user_id=eq.${u}&created_at=lt.${new Date(Date.now() - 180 * 864e5).toISOString()}`).catch(() => null);
  return { offres: offres.length, releves: lignes.length, changements: changes.length, erreurs };
}

// ───────── Mon identifiant vendeur (pour la Buy Box et le droit de vendre) ─────────
const prixOffre = (o: any) => (o?.ListingPrice?.Amount || 0) + (o?.Shipping?.Amount || 0);
async function idVendeur(t: string): Promise<string> {
  const p = await sbTout(`parametres_spapi?select=valeur&user_id=eq.${compte().user}&cle=eq.vendeur_id`);
  if (p[0]?.valeur) return p[0].valeur;
  // Déduit de mes offres en France : le vendeur dont le prix est le mien sur le plus d'ASIN
  const asins = (await asinsEnStock()).slice(0, 20);
  if (!asins.length) return '';
  const mp = await sp(t, `/products/pricing/v0/price?MarketplaceId=${FR}&ItemType=Asin&Asins=${asins.join(',')}`);
  const mon = new Map<string, number>();
  for (const x of mp.payload || []) { const o = (x.Product?.Offers || [])[0]; const v = o?.BuyingPrice?.LandedPrice?.Amount ?? o?.BuyingPrice?.ListingPrice?.Amount; if (x.ASIN && v != null) mon.set(x.ASIN, v); }
  const j = await sp(t, '/batches/products/pricing/v0/itemOffers', { method: 'POST', body: JSON.stringify({ requests: asins.map(a => ({ uri: `/products/pricing/v0/items/${a}/offers`, method: 'GET', MarketplaceId: FR, ItemCondition: 'New', CustomerType: 'Consumer' })) }) });
  const votes = new Map<string, number>();
  for (const rep of j.responses || []) { const pl = rep?.body?.payload; if (!pl) continue; for (const o of pl.Offers || []) {
    if (o.MyOffer) votes.set(o.SellerId, (votes.get(o.SellerId) || 0) + 100);
    const m = mon.get(pl.ASIN); if (m != null && o.SellerId && Math.abs(prixOffre(o) - m) < 0.011) votes.set(o.SellerId, (votes.get(o.SellerId) || 0) + 1);
  } }
  const [id, nb] = [...votes.entries()].sort((a, b) => b[1] - a[1])[0] || ['', 0];
  if (id && nb >= 3) await sbEcrire('POST', 'parametres_spapi?on_conflict=user_id,cle', [{ user_id: compte().user, cle: 'vendeur_id', valeur: id, maj: new Date().toISOString() }], 'resolution=merge-duplicates,return=minimal');
  return nb >= 3 ? id : '';
}

// ───────── Buy Box dans les autres pays (un pays par passage, 40 ASIN) ─────────
// Relevé des offres hors de France. Les pays où le repricer est activé passent à chaque fois (3 au plus par passage,
// à tour de rôle) : repérage de mes offres dans le pays, puis relevé détaillé de mes offres les plus anciennes.
// Les autres pays (Allemagne, Italie, Espagne) continuent à tour de rôle, pour comparer les prix.
async function offresPays(t: string) {
  const reg = (await sbTout(`repricer_reglages?select=actif,pays&user_id=eq.${compte().user}`).catch(() => []))[0];
  const rep = reg?.actif ? Object.keys(PAYS).filter(c => c !== 'FR' && reg.pays?.[c] === true).map(c => PAYS[c].m) : [];
  const tour = Math.floor(Date.now() / 1800e3), autres = [DE, IT, ES].filter(m => !rep.includes(m));
  const moi = await idVendeur(t).catch(() => '');
  const asins = await asinsEnStock();
  const sorties: any[] = [];
  const nb = Math.min(3, rep.length);
  for (let n = 0; n < nb; n++) { sorties.push(await relevePays(t, rep[(tour * nb + n) % rep.length], true, moi, asins, tour)); await pause(10500); }
  if (autres.length) sorties.push(await relevePays(t, autres[tour % autres.length], false, moi, asins, tour));
  return sorties.length === 1 ? sorties[0] : { pays: sorties };
}
async function relevePays(t: string, pays: string, estRep: boolean, moi: string, asins: string[], tour: number) {
  const erreurs: string[] = [];
  // Repérage : dans quels produits ai-je une offre dans ce pays ? (60 produits par passage, à tour de rôle)
  if (estRep && asins.length) {
    const debut = (tour * 60) % asins.length, fen = [...asins, ...asins].slice(debut, debut + Math.min(60, asins.length)), vus: any[] = [];
    for (let i = 0; i < fen.length; i += 20) {
      try {
        const mp = await sp(t, `/products/pricing/v0/price?MarketplaceId=${pays}&ItemType=Asin&Asins=${fen.slice(i, i + 20).join(',')}`);
        for (const x of mp.payload || []) { const o = (x.Product?.Offers || [])[0]; const v = o?.BuyingPrice?.LandedPrice?.Amount ?? o?.BuyingPrice?.ListingPrice?.Amount; if (x.ASIN) vus.push({ user_id: compte().user, asin: x.ASIN, marketplace: pays, mon_prix: v ?? null }); }
      } catch (e) { erreurs.push('repérage : ' + (e as Error).message.slice(0, 100)); }
      await pause(2200);
    }
    // Nouvelle offre repérée : ligne créée avec une date ancienne, pour que son détail soit relevé en premier.
    // Offre déjà connue : seul « mon prix » est mis à jour s'il est apparu ou a disparu.
    const avant = new Map((await sbTout(`offres_amazon?select=asin,mon_prix&user_id=eq.${compte().user}&marketplace=eq.${pays}`)).map((x: any) => [x.asin, x.mon_prix]));
    const neufs = vus.filter(x => !avant.has(x.asin)).map(x => ({ ...x, maj: '2000-01-01T00:00:00Z' }));
    const changes = vus.filter(x => avant.has(x.asin) && (avant.get(x.asin) == null) !== (x.mon_prix == null));
    for (const l of [neufs, changes]) if (l.length) await sbEcrire('POST', 'offres_amazon?on_conflict=user_id,asin,marketplace', l, 'resolution=merge-duplicates,return=minimal').catch(e => erreurs.push('repérage : ' + (e as Error).message.slice(0, 100)));
  }
  const connus = await sbTout(`offres_amazon?select=asin,maj,mon_prix&user_id=eq.${compte().user}&marketplace=eq.${pays}`);
  const maj = new Map(connus.map((x: any) => [x.asin, x.maj]));
  const miens = new Set(connus.filter((x: any) => Number(x.mon_prix) > 0).map((x: any) => x.asin));
  // Pays du repricer : mes offres d'abord (les plus anciennes en tête), puis quelques autres produits
  const parAge = (l: string[]) => l.sort((a, b) => String(maj.get(a) || '').localeCompare(String(maj.get(b) || '')));
  const lot = estRep ? [...parAge(asins.filter(a => miens.has(a))).slice(0, 16), ...parAge(asins.filter(a => !miens.has(a))).slice(0, 4)] : parAge(asins).slice(0, 40);
  const lignes: any[] = [];
  for (let i = 0; i < lot.length; i += 20) {
    const tr = lot.slice(i, i + 20), monPrix = new Map<string, number>();
    try { const mp = await sp(t, `/products/pricing/v0/price?MarketplaceId=${pays}&ItemType=Asin&Asins=${tr.join(',')}`);
      for (const x of mp.payload || []) { const o = (x.Product?.Offers || [])[0]; const v = o?.BuyingPrice?.LandedPrice?.Amount ?? o?.BuyingPrice?.ListingPrice?.Amount; if (x.ASIN && v != null) monPrix.set(x.ASIN, v); } } catch (e) { erreurs.push('mon prix : ' + (e as Error).message.slice(0, 120)); }
    try {
      const j = await sp(t, '/batches/products/pricing/v0/itemOffers', { method: 'POST', body: JSON.stringify({ requests: tr.map(a => ({ uri: `/products/pricing/v0/items/${a}/offers`, method: 'GET', MarketplaceId: pays, ItemCondition: 'New', CustomerType: 'Consumer' })) }) });
      for (const rep of j.responses || []) {
        const p = rep?.body?.payload; if (!p?.ASIN) continue;
        const of = p.Offers || [], bb = of.find((o: any) => o.IsBuyBoxWinner), fba = of.filter((o: any) => o.IsFulfilledByAmazon);
        const mien = of.find((o: any) => o.MyOffer || (moi && o.SellerId === moi));
        lignes.push({ user_id: compte().user, asin: p.ASIN, marketplace: pays, maj: new Date().toISOString(),
          buybox_prix: bb ? prixOffre(bb) : ((p.Summary?.BuyBoxPrices || [])[0]?.LandedPrice?.Amount ?? null),
          buybox_moi: bb ? !!(bb.MyOffer || (moi && bb.SellerId === moi)) : false, buybox_fba: bb ? !!bb.IsFulfilledByAmazon : null,
          mon_prix: mien ? prixOffre(mien) : (monPrix.get(p.ASIN) ?? null),
          nb_offres: (p.Summary?.NumberOfOffers || []).reduce((s: number, x: any) => s + (x.OfferCount || 0), 0) || of.length, nb_fba: fba.length,
          prix_min_fba: fba.length ? Math.min(...fba.map(prixOffre)) : null, prix_min: of.length ? Math.min(...of.map(prixOffre)) : null,
          buybox_vendeur: bb?.SellerId || null, amazon_present: of.some((o: any) => AMAZON_IDS.has(o.SellerId)),
          offres_detail: of.slice(0, 12).map((o: any) => ({ v: o.SellerId || '', p: Math.round(prixOffre(o) * 100) / 100, f: !!o.IsFulfilledByAmazon, bb: !!o.IsBuyBoxWinner, n: o.SellerFeedbackRating?.SellerPositiveFeedbackRating ?? null, a: o.SellerFeedbackRating?.FeedbackCount ?? null, c: o.ShipsFrom?.Country || '', m: !!(o.MyOffer || (moi && o.SellerId === moi)) })) });
      }
    } catch (e) { erreurs.push('offres : ' + (e as Error).message.slice(0, 120)); }
    if (i + 20 < lot.length) await pause(10500);
  }
  if (lignes.length) await sbEcrire('POST', 'offres_amazon?on_conflict=user_id,asin,marketplace', lignes, 'resolution=merge-duplicates,return=minimal');
  return { pays, releves: lignes.length, vendeur_identifie: !!moi, erreurs };
}

// ───────── Scan avant achat ─────────
// Pays comparés dans le scan (prix et frais de chaque place de marché)
const PAYS_SCAN: [string, string][] = [['FR', FR], ['DE', DE], ['ES', ES], ['IT', IT]];
async function scan(t: string, code: string) {
  code = String(code || '').trim().toUpperCase().replace(/\s+/g, '');
  if (!code) return { erreur: 'code vide' };
  let items: any[] = [];
  const inclus = 'summaries,images,salesRanks,identifiers,attributes,relationships,dimensions';
  if (/^B0[A-Z0-9]{8}$/.test(code)) {
    items = [await sp(t, `/catalog/2022-04-01/items/${code}?marketplaceIds=${FR}&includedData=${inclus}`)];
  } else {
    const type = code.length === 12 ? 'UPC' : 'EAN';
    for (const m of [FR, DE]) {
      const j = await sp(t, `/catalog/2022-04-01/items?identifiers=${code}&identifiersType=${type}&marketplaceIds=${m}&includedData=${inclus}`);
      items = j.items || []; if (items.length) break;
    }
  }
  if (!items.length) return { code, trouves: 0 };
  const moi = await idVendeur(t).catch(() => '');
  const res: any[] = [];
  for (const it of items.slice(0, 3)) {
    const asin = it.asin;
    const s = (it.summaries || [])[0] || {};
    const imgs = ((it.images || [])[0]?.images || []).filter((x: any) => x.variant === 'MAIN').sort((a: any, b: any) => (b.width || 0) - (a.width || 0));
    const sr = (it.salesRanks || [])[0] || {}, rg = (sr.displayGroupRanks || [])[0] || (sr.classificationRanks || [])[0];
    const x: any = { asin, titre: s.itemName || '', marque: s.brand || '', image: imgs[0]?.link || '', rang: rg?.rank ?? null, categorie: rg?.title || '', alertes: [] as string[] };
    // Code-barres (EAN, sinon UPC) donné par le catalogue Amazon
    const idsCat = ((it.identifiers || [])[0]?.identifiers || []) as any[];
    x.ean = String((idsCat.find(i => /^ean$/i.test(i.identifierType || '')) || idsCat.find(i => /^(upc|gtin)$/i.test(i.identifierType || '')) || {}).identifier || '') || null;
    // Taille et poids du colis (cm, kg), pour la catégorie de frais FBA et le stockage
    const pk = ((it.dimensions || [])[0] || {}).package || ((it.dimensions || [])[0] || {}).item || null;
    if (pk) {
      const cm = (d: any) => d?.value == null ? null : /inch/i.test(d.unit || '') ? d.value * 2.54 : /milli/i.test(d.unit || '') ? d.value / 10 : /^m/i.test(d.unit || '') && !/centi/i.test(d.unit || '') ? d.value * 100 : d.value;
      const kg = (d: any) => d?.value == null ? null : /pound/i.test(d.unit || '') ? d.value * 0.4536 : /gram/i.test(d.unit || '') && !/kilo/i.test(d.unit || '') ? d.value / 1000 : /ounce/i.test(d.unit || '') ? d.value * 0.02835 : d.value;
      x.colis = { l: cm(pk.length), w: cm(pk.width), h: cm(pk.height), kg: kg(pk.weight) };
    }
    // Alertes tirées de la fiche : marchandise dangereuse, piles, variations
    const at = it.attributes || {};
    const val = (k: string) => ((at[k] || [])[0] || {}).value;
    const dg = String(val('supplier_declared_dg_hz_regulation') || '').toLowerCase();
    if (dg && dg !== 'not_applicable' && dg !== 'unknown') x.alertes.push({ code: 'dangereux', texte: 'Marchandise dangereuse déclarée (' + dg + ')' });
    if (val('batteries_required') === true || val('batteries_included') === true) x.alertes.push({ code: 'piles', texte: 'Contient ou nécessite des piles' });
    if (((it.relationships || [])[0]?.relationships || []).some((r: any) => (r.parentAsins || []).length || (r.childAsins || []).length)) x.alertes.push({ code: 'variation', texte: 'Produit à variations (tailles, couleurs…)' });
    // Nombre de variantes de la famille (le catalogue ne coûte rien ; Keepa n'est pas appelé)
    try {
      const rel = ((it.relationships || [])[0]?.relationships || []).filter((r: any) => !r.type || r.type === 'VARIATION');
      let enf: string[] = rel.flatMap((r: any) => r.childAsins || []);
      const par = rel.flatMap((r: any) => r.parentAsins || [])[0];
      if (!enf.length && par) {
        const pj = await sp(t, `/catalog/2022-04-01/items/${par}?marketplaceIds=${FR}&includedData=relationships`);
        enf = (((pj.relationships || [])[0]?.relationships || []).filter((r: any) => !r.type || r.type === 'VARIATION')).flatMap((r: any) => r.childAsins || []);
      }
      x.nb_variations = new Set(enf).size || null;
    } catch (_e) { x.nb_variations = null; }
    // Offres et frais dans chaque pays : un appel groupé pour les offres, un autre pour les frais
    x.pays = {};
    try {
      const j = await sp(t, '/batches/products/pricing/v0/itemOffers', { method: 'POST', body: JSON.stringify({ requests: PAYS_SCAN.map(([, m]) => ({ uri: `/products/pricing/v0/items/${asin}/offers`, method: 'GET', MarketplaceId: m, ItemCondition: 'New', CustomerType: 'Consumer' })) }) });
      (j.responses || []).forEach((rep: any, k: number) => {
        const [cp] = PAYS_SCAN[k];
        const p = rep?.body?.payload; if (!p) return;
        const of = p.Offers || [], bb = of.find((q: any) => q.IsBuyBoxWinner);
        const fba = of.filter((q: any) => q.IsFulfilledByAmazon), fbm = of.filter((q: any) => !q.IsFulfilledByAmazon);
        x.pays[cp] = {
          buybox: bb ? prixOffre(bb) : ((p.Summary?.BuyBoxPrices || [])[0]?.LandedPrice?.Amount ?? null),
          buybox_fba: bb ? !!bb.IsFulfilledByAmazon : null,
          buybox_amazon: bb ? AMAZON_IDS.has(bb.SellerId) : false,
          nb_offres: (p.Summary?.NumberOfOffers || []).reduce((s: number, q: any) => s + (q.OfferCount || 0), 0) || of.length,
          nb_fba: fba.length,
          prix_min_fba: fba.map(prixOffre).sort((a: number, b: number) => a - b)[0] ?? null,
          prix_min_fbm: fbm.map(prixOffre).sort((a: number, b: number) => a - b)[0] ?? null,
          amazon: of.some((q: any) => AMAZON_IDS.has(q.SellerId)),
          deja_vendeur: !!of.find((q: any) => q.MyOffer || (moi && q.SellerId === moi)),
          offres: of.slice(0, 10).map((q: any) => ({ p: Math.round(prixOffre(q) * 100) / 100, f: !!q.IsFulfilledByAmazon, bb: !!q.IsBuyBoxWinner, a: AMAZON_IDS.has(q.SellerId), m: !!(q.MyOffer || (moi && q.SellerId === moi)) })),
        };
      });
    } catch (e) { x.erreur_offres = (e as Error).message.slice(0, 150); }
    const fr = x.pays.FR || {};
    Object.assign(x, { buybox: fr.buybox ?? null, buybox_fba: fr.buybox_fba ?? null, nb_offres: fr.nb_offres ?? null, nb_fba: fr.nb_fba ?? 0, prix_min_fba: fr.prix_min_fba ?? null, prix_min_fbm: fr.prix_min_fbm ?? null, deja_vendeur: !!fr.deja_vendeur });
    if (fr.amazon) x.alertes.push({ code: 'amazon', texte: 'Amazon vend ce produit en France' + (fr.buybox_amazon ? ' et détient la Buy Box' : '') });
    // Frais Amazon (barème HT) au prix de la Buy Box de chaque pays
    const demandes = PAYS_SCAN.map(([cp, m]) => ({ cp, m, prix: x.pays[cp]?.buybox || x.pays[cp]?.prix_min_fba })).filter(d => d.prix > 0);
    if (demandes.length) {
      try {
        const corps = demandes.map((d, k) => ({ IdType: 'ASIN', IdValue: asin, FeesEstimateRequest: { MarketplaceId: d.m, IsAmazonFulfilled: true, Identifier: 'scan' + k, PriceToEstimateFees: { ListingPrice: { CurrencyCode: 'EUR', Amount: d.prix } } } }));
        const f = await sp(t, '/products/fees/v0/feesEstimate', { method: 'POST', body: JSON.stringify(corps) });
        (Array.isArray(f) ? f : []).forEach((r: any, k: number) => {
          const est = r?.FeesEstimate, d = demandes[k];
          if (r?.Status !== 'Success' || !est) return;
          const fba = (est.FeeDetailList || []).filter((q: any) => /FBA/i.test(q.FeeType || '')).reduce((s: number, q: any) => s + (q.FinalFee?.Amount || 0), 0);
          const total = est.TotalFeesEstimate?.Amount ?? null;
          x.pays[d.cp] = { ...(x.pays[d.cp] || {}), frais_prix: d.prix, frais: total, frais_fba: fba, frais_vente: total != null ? total - fba : null };
          if (d.cp === 'FR') { x.frais_prix = d.prix; x.frais = total; x.frais_fba = fba; }
        });
      } catch (e) { x.erreur_frais = (e as Error).message.slice(0, 150); }
    }
    if (moi) {
      try {
        const r = await sp(t, `/listings/2021-08-01/restrictions?asin=${asin}&sellerId=${moi}&marketplaceIds=${FR}&conditionType=new_new`);
        const re = r.restrictions || [];
        x.vente = re.length ? 'restreint' : 'autorise';
        x.vente_detail = re.flatMap((q: any) => (q.reasons || []).map((m: any) => ({ message: m.message || '', lien: (m.links || [])[0]?.resource || '' })));
      } catch (e) { x.vente = 'inconnu'; x.vente_detail = [{ message: (e as Error).message.slice(0, 150) }]; }
    } else x.vente = 'inconnu';
    res.push(x);
  }
  // Ventes estimées et historique (30 / 90 / 180 jours) par Keepa : un seul appel pour tous les ASIN trouvés
  const kp = await keepa(res.map(x => x.asin), true).catch(e => ({ erreur: (e as Error).message.slice(0, 150) }));
  if ((kp as any).erreur) res.forEach(x => x.keepa = { erreur: (kp as any).erreur });
  else res.forEach(x => x.keepa = (kp as any)[x.asin] || null);
  // Ventes du mois dans chaque autre pays (Keepa, 1 jeton par produit et par pays)
  if (!(kp as any).erreur) {
    const autres = await keepaVentesPays(res.map(x => x.asin)).catch(() => ({}));
    res.forEach(x => { if (x.keepa) x.keepa.pays_mois = (autres as any)[x.asin] || null; });
  }
  // Petit graphique Keepa (90 jours : Buy Box, Amazon, neuf, classement), renvoyé en image pour ne jamais exposer la clé
  res.forEach(x => (x.keepa?.bb_partage || []).forEach((b: any) => { b.moi = !!moi && b.v === moi; delete b.v; }));
  if (!(kp as any).erreur) await Promise.all(res.map(async x => { x.keepa_graph = await graphiqueKeepa(x.asin).catch(() => null); }));
  return { code, trouves: items.length, produits: res, keepa_jetons: (kp as any)._jetons ?? null };
}

// ───────── Analyse d'un fichier fournisseur : 20 codes par appel (EAN, UPC ou ASIN), données compactes ─────────
// Pays d'analyse d'un fichier : place de marché Amazon et domaine Keepa
const PAYS_LOT: Record<string, [string, number]> = { FR: [FR, 4], DE: [DE, 3], ES: [ES, 9], IT: [IT, 8] };
async function scanLot(t: string, codes: string[], avecKeepa: boolean, avecBB = false, pays = 'FR') {
  const [MP, domaineKeepa] = PAYS_LOT[pays] || PAYS_LOT.FR;
  codes = [...new Set((codes || []).map(c => String(c || '').trim().toUpperCase().replace(/[^0-9A-Z]/g, '')).filter(Boolean))].slice(0, 20);
  if (!codes.length) return { lignes: [] };
  const type = (c: string) => /^B0[A-Z0-9]{8}$/.test(c) ? 'ASIN' : c.length === 12 ? 'UPC' : /^\d{8,14}$/.test(c) ? 'EAN' : '';
  const parCode = new Map<string, any>();
  for (const ty of ['EAN', 'UPC', 'ASIN']) {
    const lot = codes.filter(c => type(c) === ty);
    if (!lot.length) continue;
    try {
      const j = await sp(t, `/catalog/2022-04-01/items?identifiers=${lot.join(',')}&identifiersType=${ty}&marketplaceIds=${MP}&includedData=summaries,salesRanks,identifiers,images,relationships&pageSize=20`);
      for (const it of j.items || []) {
        const ids = ((it.identifiers || [])[0]?.identifiers || []).map((x: any) => String(x.identifier || '').replace(/^0+/, ''));
        const sr = (it.salesRanks || [])[0] || {}, rg = (sr.displayGroupRanks || [])[0] || (sr.classificationRanks || [])[0];
        const s = (it.summaries || [])[0] || {};
        const img = ((it.images || [])[0]?.images || []).find((x: any) => x.variant === 'MAIN');
        const rel = ((it.relationships || [])[0]?.relationships || []).filter((r: any) => !r.type || r.type === 'VARIATION');
        const enf = new Set<string>(rel.flatMap((r: any) => r.childAsins || []));
        const par = rel.flatMap((r: any) => r.parentAsins || [])[0] || '';
        const x: any = { asin: it.asin, titre: s.itemName || '', marque: s.brand || '', image: img?.link || '', rang: rg?.rank ?? null, categorie: rg?.title || '', variations: !!(enf.size || par), nb_variations: enf.size || null, _parent: enf.size ? '' : par };
        for (const c of lot) {
          if (!(ty === 'ASIN' ? c === it.asin : ids.includes(c.replace(/^0+/, '')))) continue;
          const av = parCode.get(c);      // plusieurs fiches pour un même code : on garde la mieux classée
          if (!av || (x.rang != null && (av.rang == null || x.rang < av.rang))) parCode.set(c, { ...x, nb_fiches: (av?.nb_fiches || 0) + 1 }); else av.nb_fiches++;
        }
      }
    } catch (e) { for (const c of lot) if (!parCode.has(c)) parCode.set(c, { erreur: (e as Error).message.slice(0, 120) }); }
    await pause(600);
  }
  // Nombre de variantes quand la fiche est une variante : on lit la fiche parente (gratuit, une fois par famille)
  {
    const parents = [...new Set([...parCode.values()].filter(x => x._parent && !x.nb_variations).map(x => x._parent))].slice(0, 12);
    const compte = new Map<string, number>();
    for (let i = 0; i < parents.length; i += 2) {
      await Promise.all(parents.slice(i, i + 2).map(async (pa) => {
        try {
          const pj = await sp(t, `/catalog/2022-04-01/items/${pa}?marketplaceIds=${MP}&includedData=relationships`);
          const en = (((pj.relationships || [])[0]?.relationships || []).filter((r: any) => !r.type || r.type === 'VARIATION')).flatMap((r: any) => r.childAsins || []);
          compte.set(pa, new Set(en).size);
        } catch (_e) { /* nombre inconnu : la ligne indiquera seulement « variations » */ }
      }));
      await pause(500);
    }
    for (const x of parCode.values()) { if (x._parent && compte.get(x._parent)) x.nb_variations = compte.get(x._parent); delete x._parent; }
  }
  const asins = [...new Set([...parCode.values()].map(x => x.asin).filter(Boolean))];
  const info = new Map<string, any>();
  if (asins.length) {
    const moi = await idVendeur(t).catch(() => '');
    try {
      const j = await sp(t, '/batches/products/pricing/v0/itemOffers', { method: 'POST', body: JSON.stringify({ requests: asins.map(a => ({ uri: `/products/pricing/v0/items/${a}/offers`, method: 'GET', MarketplaceId: MP, ItemCondition: 'New', CustomerType: 'Consumer' })) }) });
      for (const rep of j.responses || []) {
        const p = rep?.body?.payload; if (!p?.ASIN) continue;
        const of = p.Offers || [], bb = of.find((q: any) => q.IsBuyBoxWinner), fba = of.filter((q: any) => q.IsFulfilledByAmazon);
        info.set(p.ASIN, { buybox: bb ? prixOffre(bb) : ((p.Summary?.BuyBoxPrices || [])[0]?.LandedPrice?.Amount ?? null), buybox_amazon: bb ? AMAZON_IDS.has(bb.SellerId) : false,
          nb_offres: (p.Summary?.NumberOfOffers || []).reduce((s: number, q: any) => s + (q.OfferCount || 0), 0) || of.length, nb_fba: fba.length,
          prix_min_fba: fba.map(prixOffre).sort((a: number, b: number) => a - b)[0] ?? null, amazon: of.some((q: any) => AMAZON_IDS.has(q.SellerId)),
          deja_vendeur: !!of.find((q: any) => q.MyOffer || (moi && q.SellerId === moi)) });
      }
    } catch (e) { asins.forEach(a => info.set(a, { erreur_offres: (e as Error).message.slice(0, 120) })); }
    const dem = asins.map(a => ({ a, prix: info.get(a)?.buybox || info.get(a)?.prix_min_fba })).filter(d => d.prix > 0);
    if (dem.length) {
      try {
        const f = await sp(t, '/products/fees/v0/feesEstimate', { method: 'POST', body: JSON.stringify(dem.map((d, k) => ({ IdType: 'ASIN', IdValue: d.a, FeesEstimateRequest: { MarketplaceId: MP, IsAmazonFulfilled: true, Identifier: 'lot' + k, PriceToEstimateFees: { ListingPrice: { CurrencyCode: 'EUR', Amount: d.prix } } } }))) });
        (Array.isArray(f) ? f : []).forEach((r: any, k: number) => {
          const est = r?.FeesEstimate; if (r?.Status !== 'Success' || !est) return;
          const fba = (est.FeeDetailList || []).filter((q: any) => /FBA/i.test(q.FeeType || '')).reduce((s: number, q: any) => s + (q.FinalFee?.Amount || 0), 0);
          Object.assign(info.get(dem[k].a), { frais_prix: dem[k].prix, frais: est.TotalFeesEstimate?.Amount ?? null, frais_fba: fba });
        });
      } catch (e) { /* frais indisponibles : la ligne reste sans bénéfice */ }
    }
    if (moi) for (const a of asins) {
      try { const r = await sp(t, `/listings/2021-08-01/restrictions?asin=${a}&sellerId=${moi}&marketplaceIds=${MP}&conditionType=new_new`); info.get(a).vente = (r.restrictions || []).length ? 'restreint' : 'autorise'; }
      catch (_e) { if (info.get(a)) info.get(a).vente = 'inconnu'; }
      await pause(220);
    }
    if (avecKeepa) {
      const kp: any = await keepa(asins, false, avecBB, domaineKeepa).catch(() => ({}));   // sans l'option Buy Box : 1 jeton par produit ; avec : 3
      for (const a of asins) if (kp[a] && info.get(a)) info.get(a).keepa = { mois: kp[a].mois, baisses30: kp[a].baisses30, amazon_vend: kp[a].amazon_vend, bb90: kp[a].bb90 };
      (info as any).jetons = kp._jetons ?? null;
    }
  }
  return { lignes: codes.map(c => { const x = parCode.get(c); return x ? { code: c, ...x, ...(x.asin ? info.get(x.asin) || {} : {}) } : { code: c, introuvable: true }; }), keepa_jetons: (info as any).jetons ?? null };
}

// ───────── Keepa : « X achetés le mois dernier » d'Amazon, baisses de classement (≈ ventes), moyennes 90 jours ─────────
// Ventes estimées du mois dans les autres pays du scan (Keepa : Allemagne 3, Italie 8, Espagne 9)
async function keepaVentesPays(asins: string[]) {
  const cle = Deno.env.get('KEEPA_API_KEY');
  if (!cle || !asins.length) return {};
  const out: any = {};
  await Promise.all([['DE', 3], ['IT', 8], ['ES', 9]].map(async ([pays, dom]) => {
    const r = await fetch(`https://api.keepa.com/product?key=${encodeURIComponent(cle)}&domain=${dom}&asin=${asins.join(',')}&stats=30&history=0`);
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.error) return;
    for (const p of j.products || []) {
      const st = p.stats || {};
      (out[p.asin] ||= {})[pays as string] = {
        mois: typeof p.monthlySold === 'number' && p.monthlySold > 0 ? p.monthlySold : null,
        baisses30: typeof st.salesRankDrops30 === 'number' && st.salesRankDrops30 >= 0 ? st.salesRankDrops30 : null,
      };
    }
  }));
  return out;
}

async function keepa(asins: string[], historique = false, avecBuyBox = true, domaine = 4) {
  const cle = Deno.env.get('KEEPA_API_KEY');
  if (!cle) return { erreur: 'cle_absente' };
  if (!asins.length) return {};
  const r = await fetch(`https://api.keepa.com/product?key=${encodeURIComponent(cle)}&domain=${domaine}&asin=${asins.join(',')}&stats=${historique ? 180 : 90}&history=0${avecBuyBox ? '&buybox=1' : ''}`);
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) return { erreur: `Keepa ${r.status} ${j.error?.message || j.error?.type || ''}`.trim(), attente_ms: typeof j.refillIn === 'number' ? j.refillIn : null, _jetons: j.tokensLeft ?? null };
  const out: any = { _jetons: j.tokensLeft ?? null };
  const moy = (v: any) => (typeof v === 'number' && v > 0 ? v : null);
  const prix = (v: any) => (typeof v === 'number' && v > 0 ? v / 100 : null);
  for (const p of j.products || []) {
    const st = p.stats || {};
    out[p.asin] = {
      mois: typeof p.monthlySold === 'number' && p.monthlySold > 0 ? p.monthlySold : null,   // indication d'Amazon « X+ achetés le mois dernier »
      baisses30: typeof st.salesRankDrops30 === 'number' && st.salesRankDrops30 >= 0 ? st.salesRankDrops30 : null,
      baisses90: typeof st.salesRankDrops90 === 'number' && st.salesRankDrops90 >= 0 ? st.salesRankDrops90 : null,
      rang90: moy((st.avg90 || [])[3]),
      bb90: prix((st.avg90 || [])[18]),
      bb_min90: prix((st.min || [])[18]?.[1] ?? null),
      amazon_vend: typeof (st.current || [])[0] === 'number' && st.current[0] > 0,
      vendeurs: typeof (st.current || [])[11] === 'number' && st.current[11] >= 0 ? st.current[11] : null,
      parent: p.parentAsin || null,
    };
    // Pour le scan : actuel / moyenne 30 / 90 / 180 jours (classement, Buy Box, Amazon, FBA, FBM, vendeurs)
    if (historique) {
      const serie = (i: number, conv: (v: any) => any) => [st.current, st.avg30, st.avg90, st.avg180].map(a => conv((a || [])[i]));
      const nb = (v: any) => (typeof v === 'number' && v >= 0 ? v : null);
      out[p.asin].histo = { rang: serie(3, moy), buybox: serie(18, prix), amazon: serie(0, prix), fba: serie(10, prix), fbm: serie(7, prix), vendeurs: serie(11, nb) };
      out[p.asin].baisses180 = typeof st.salesRankDrops180 === 'number' && st.salesRankDrops180 >= 0 ? st.salesRankDrops180 : null;
      // Présence d'Amazon sur 90 jours (100 − % de rupture) et part de Buy Box gagnée par Amazon
      const rupt = (st.outOfStockPercentage90 || [])[0];
      out[p.asin].amazon_presence90 = typeof rupt === 'number' && rupt >= 0 ? 100 - rupt : null;
      const bbs = st.buyBoxStats || {};
      const amz = ['A1X6FK5RDHNB96', 'A3JWKAKR8XB7XF'].map(id => bbs[id]?.percentageWon).find(v => typeof v === 'number');
      out[p.asin].amazon_bb90 = typeof amz === 'number' ? amz : null;
      // Partage de la Buy Box sur 90 jours : part de chaque vendeur (les 6 premiers)
      out[p.asin].bb_partage = Object.entries(bbs as Record<string, any>).filter(([, x]) => typeof x?.percentageWon === 'number' && x.percentageWon >= 1)
        .sort((a, b) => b[1].percentageWon - a[1].percentageWon).slice(0, 6)
        .map(([id, x]) => ({ v: id, pc: Math.round(x.percentageWon), fba: !!x.isFBA, amz: AMAZON_IDS.has(id), prix: typeof x.avgPrice === 'number' && x.avgPrice > 0 ? x.avgPrice / 100 : null }));
    }
  }
  return out;
}

// ───────── Variations : laquelle se vend le mieux ? (sur demande seulement, pour économiser les jetons Keepa) ─────────
// La famille et les libellés (taille, couleur…) viennent d'Amazon, sans jeton. Keepa donne ensuite, par variation,
// « X achetés le mois dernier » et le nombre d'avis propre à la variation (2 jetons par variation).
const MAX_VARIATIONS = 40;
async function variations(t: string, asin: string) {
  const lire = (a: string) => sp(t, `/catalog/2022-04-01/items/${a}?marketplaceIds=${FR}&includedData=relationships,summaries`);
  const liens = (it: any) => ((it.relationships || [])[0]?.relationships || []).filter((r: any) => !r.type || r.type === 'VARIATION');
  const it = await lire(asin);
  let enfants: string[] = liens(it).flatMap((r: any) => r.childAsins || []);
  let parent = enfants.length ? asin : (liens(it).flatMap((r: any) => r.parentAsins || [])[0] || '');
  if (!enfants.length && parent) enfants = liens(await lire(parent)).flatMap((r: any) => r.childAsins || []);
  enfants = [...new Set(enfants)];
  if (!enfants.length) return { asin, parent: parent || null, total: 0, variations: [] };
  // La variation scannée d'abord, pour qu'elle soit toujours dans l'analyse
  const lot = [...new Set([asin, ...enfants].filter(a => enfants.includes(a)))].slice(0, MAX_VARIATIONS);
  // Libellés : fiches Amazon par 20
  const lib = new Map<string, string>();
  for (let i = 0; i < lot.length; i += 20) {
    try {
      const j = await sp(t, `/catalog/2022-04-01/items?identifiers=${lot.slice(i, i + 20).join(',')}&identifiersType=ASIN&marketplaceIds=${FR}&includedData=summaries&pageSize=20`);
      for (const x of j.items || []) { const s = (x.summaries || [])[0] || {}; lib.set(x.asin, [s.size, s.color, s.style].filter(Boolean).join(' · ') || s.itemName || ''); }
    } catch (_e) { /* libellés facultatifs */ }
    if (i + 20 < lot.length) await pause(600);
  }
  const cle = Deno.env.get('KEEPA_API_KEY');
  if (!cle) return { erreur: 'cle_absente' };
  const r = await fetch(`https://api.keepa.com/product?key=${encodeURIComponent(cle)}&domain=4&asin=${lot.join(',')}&stats=90&history=1&days=100&rating=1`);
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) return { erreur: `Keepa ${r.status} ${j.error?.message || j.error?.type || ''}`.trim(), jetons: j.tokensLeft ?? null };
  const il90 = Math.floor(Date.now() / 60000) - 21564000 - 90 * 1440;   // minutes Keepa, il y a 90 jours
  // Série Keepa [minute, valeur, minute, valeur…] → valeur actuelle et valeur il y a 90 jours
  const serie = (a: any) => {
    if (!Array.isArray(a) || a.length < 2) return { fin: null as number | null, avant: null as number | null };
    let fin: number | null = null, avant: number | null = null;
    for (let i = 0; i + 1 < a.length; i += 2) { const v = a[i + 1]; if (typeof v !== 'number' || v < 0) continue; fin = v; if (a[i] <= il90) avant = v; }
    return { fin, avant };
  };
  const prix = (v: any) => (typeof v === 'number' && v > 0 ? v / 100 : null);
  const out: any[] = [];
  for (const p of j.products || []) {
    const st = p.stats || {}, cur = st.current || [];
    const av = serie(p.reviews?.reviewCount), no = serie(p.reviews?.ratingCount);
    const avis = av.fin ?? no.fin, avant = av.fin != null ? av.avant : no.avant;
    out.push({
      asin: p.asin, lib: lib.get(p.asin) || [p.size, p.color].filter(Boolean).join(' · ') || '',
      mois: typeof p.monthlySold === 'number' && p.monthlySold > 0 ? p.monthlySold : null,
      avis: avis ?? null, avis90: avis != null && avant != null ? Math.max(0, avis - avant) : null,
      prix: prix(cur[18]) ?? prix(cur[10]) ?? prix(cur[1]),
      vendeurs: typeof cur[11] === 'number' && cur[11] >= 0 ? cur[11] : null,
      amazon: typeof cur[0] === 'number' && cur[0] > 0,
      baisses30: typeof st.salesRankDrops30 === 'number' && st.salesRankDrops30 >= 0 ? st.salesRankDrops30 : null,
    });
  }
  // Libellés : sans doublon (« Noir · Noir ») et sans le mot commun à toutes les variations (« Caméra »)
  const mots = out.map(x => [...new Map(String(x.lib).split(' · ').map(m => m.trim()).filter(Boolean).map(m => [m.toLowerCase(), m])).values()]);
  const communs = new Set((mots[0] || []).map(m => m.toLowerCase()).filter(m => out.length > 1 && mots.every(l => l.some(v => v.toLowerCase() === m))));
  out.forEach((x, i) => { const l = mots[i].filter(m => !communs.has(m.toLowerCase())); x.lib = (l.length ? l : mots[i]).join(' · ').slice(0, 60); });
  // Part de chaque variation d'après les avis : ceux gagnés en 90 jours s'il y en a assez, sinon le total
  const somme = (f: (x: any) => number) => out.reduce((s, x) => s + f(x), 0);
  let base = '', val: (x: any) => number = () => 0;
  if (somme(x => x.avis90 || 0) >= 30) { base = 'avis90'; val = x => x.avis90 || 0; }
  else if (somme(x => x.avis || 0) > 0) { base = 'avis'; val = x => x.avis || 0; }
  const tot = somme(val);
  out.forEach(x => { x.part = tot > 0 ? Math.round(val(x) / tot * 1000) / 10 : null; });
  // Classement : d'abord le chiffre d'Amazon « X achetés le mois dernier » (affiché à partir de 50 ventes), puis les avis
  out.sort((a, b) => (b.mois || 0) - (a.mois || 0) || (b.part ?? -1) - (a.part ?? -1) || (b.avis || 0) - (a.avis || 0));
  return { asin, parent: parent || null, total: enfants.length, analysees: out.length, base, variations: out, jetons: j.tokensLeft ?? null, jetons_utilises: j.tokensConsumed ?? null };
}

async function graphiqueKeepa(asin: string, jours = 90) {
  const cle = Deno.env.get('KEEPA_API_KEY');
  if (!cle) return null;
  const r = await fetch(`https://api.keepa.com/graphimage?key=${encodeURIComponent(cle)}&domain=4&asin=${asin}&width=600&height=260&range=${jours}&amazon=1&new=1&used=0&bb=1&fba=1&fbm=0&salesrank=1&cBackground=ffffff`);
  if (!r.ok || !/image/.test(r.headers.get('content-type') || '')) return null;
  const b = new Uint8Array(await r.arrayBuffer());
  let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return `data:${r.headers.get('content-type')};base64,${btoa(s)}`;
}

// Courbes Keepa exactes (Buy Box, Amazon, neuf FBA, classement) pour le graphique interactif du scan : 3 jetons, sur demande
async function courbeKeepa(asin: string, jours = 90) {
  const cle = Deno.env.get('KEEPA_API_KEY');
  if (!cle) return { erreur: 'cle_absente' };
  const r = await fetch(`https://api.keepa.com/product?key=${encodeURIComponent(cle)}&domain=4&asin=${asin}&stats=0&history=1&buybox=1&days=${jours}`);
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) return { erreur: `Keepa ${r.status} ${j.error?.message || j.error?.type || ''}`.trim() };
  const p = (j.products || [])[0];
  if (!p || !p.csv) return { erreur: 'produit introuvable chez Keepa' };
  const debut = Date.now() - jours * 86400000;
  // csv[i] = suite de paires (minute Keepa, valeur) ; certains types ajoutent le port en 3e valeur
  const serie = (i: number, pas: number, prix: boolean) => {
    const c: number[] = p.csv[i] || [], out: any[] = [];
    for (let k = 0; k + 1 < c.length; k += pas) {
      const t = (c[k] + 21564000) * 60000, v = c[k + 1];
      out.push([t, v < 0 ? null : prix ? Math.round((v + (pas === 3 && c[k + 2] > 0 ? c[k + 2] : 0))) / 100 : v]);
    }
    // on garde le dernier point avant la période pour que la courbe démarre au bon niveau
    let d = out.findIndex(x => x[0] >= debut); if (d < 0) d = Math.max(0, out.length - 1); else if (d > 0) d -= 1;
    return out.slice(d);
  };
  return {
    asin, jours, maintenant: Date.now(),
    buybox: serie(18, p.csv[18] && p.csv[18].length % 3 === 0 && p.csv[18].length % 2 !== 0 ? 3 : 2, true),
    amazon: serie(0, 2, true), neuf: serie(1, 2, true), fba: serie(10, 2, true), rang: serie(3, 2, false),
    _jetons: j.tokensLeft ?? null,
  };
}

// Relevé Keepa quotidien des produits en stock (100 ASIN par appel) → rapports_plus 'keepa_stock'
async function keepaStock() {
  const asins = await asinsEnStock();
  const anc = await sbTout(`rapports_plus?select=donnees&user_id=eq.${compte().user}&type=eq.keepa_stock`).catch(() => []);
  const donnees: any = { ...((anc[0] && anc[0].donnees) || {}) };
  let releves = 0, jetons: any = null, erreur = '';
  for (let i = 0; i < asins.length; i += 100) {
    const k: any = await keepa(asins.slice(i, i + 100));
    if (k.erreur) { erreur = k.erreur; break; }
    jetons = k._jetons;
    const jourIso = new Date().toISOString().slice(0, 10);
    for (const [a, v] of Object.entries(k)) if (a !== '_jetons') { donnees[a] = { ...(v as any), jour: jourIso }; releves++; }
    if (jetons != null && jetons < 320 && i + 100 < asins.length) { erreur = 'jetons Keepa insuffisants, suite au prochain passage'; break; }
  }
  // Plus en stock : on ne garde pas leur relevé
  const actifs = new Set(asins);
  for (const a of Object.keys(donnees)) if (!actifs.has(a)) delete donnees[a];
  await ranger('keepa_stock', { etat: 'pret', donnees, erreur });
  return { en_stock: asins.length, releves, jetons_restants: jetons, erreur };
}

// ───────── Accès ─────────
async function autorise(req: Request) {
  const jwt = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!jwt) return false;
  if (jwt === SB_KEY) return true;
  const cron = req.headers.get('x-sr-cron');
  if (cron) {
    const r = await fetch(`${SB_URL}/rest/v1/rpc/spapi_cle_cron`, { method: 'POST', headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, 'Content-Type': 'application/json' }, body: '{}' });
    const cle = r.ok ? await r.json() : '';
    return !!cle && cron === cle;
  }
  const r = await fetch(`${SB_URL}/auth/v1/user`, { headers: { apikey: SB_KEY, Authorization: `Bearer ${jwt}` } });
  if (!r.ok) return false;
  const u = await r.json();
  if (!u?.id) return false;
  if (u.id === compte().user) return true;
  return (await sbTout(`app_admins?select=user_id&user_id=eq.${u.id}`).catch(() => [])).length > 0;
}
const CORS = { 'Access-Control-Allow-Origin': 'https://allibo84.github.io', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' };
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json', ...CORS } });

// ───────── Argent à récupérer : remboursements clients, retours FBA, indemnisations ─────────
// Un seul appel (?action=recup) à relancer régulièrement : il demande les rapports, ramasse ceux qui sont prêts,
// lit les remboursements clients et remonte l'historique petit à petit. Tout est reconnu par les codes Amazon, jamais par un libellé traduit.
const RECUP_JOURS = 200, RECUP_REPRISE = 60, RECUP_RAPPORTS: Record<string, string> = { retour_fba: 'GET_FBA_FULFILLMENT_CUSTOMER_RETURNS_DATA', indemnisation: 'GET_FBA_REIMBURSEMENTS_DATA' };
const recupEtat = (source: string, champs: any) => sbEcrire('POST', 'recup_imports?on_conflict=user_id,source', [{ user_id: compte().user, source, ...champs }], 'resolution=merge-duplicates,return=minimal');
async function recupRanger(source: string, lignes: any[]) {
  // Deux lignes identiques dans un même rapport = deux unités : numérotées, pour ne pas en perdre ni en doubler
  const vus = new Map<string, number>();
  const l = lignes.map(x => { const n = (vus.get(x.cle) || 0) + 1; vus.set(x.cle, n); return { ...x, cle: n > 1 ? x.cle + '#' + n : x.cle, user_id: compte().user, source, maj: new Date().toISOString() }; });
  for (let i = 0; i < l.length; i += 400) await sbEcrire('POST', 'recup_evenements?on_conflict=user_id,source,cle', l.slice(i, i + 400), 'resolution=merge-duplicates,return=minimal');
  return l.length;
}
const nombre = (x: any) => { const v = parseFloat(String(x ?? '').replace(',', '.')); return isNaN(v) ? 0 : v; };
const dateIso = (x: string) => { const d = new Date(x); return isNaN(d.getTime()) ? null : d.toISOString(); };
function recupLignes(source: string, texte: string) {
  const { entetes, lignes } = tableau(texte);
  const requis = source === 'retour_fba' ? ['return-date', 'order-id', 'sku', 'quantity', 'detailed-disposition'] : ['reimbursement-id', 'amazon-order-id', 'reason', 'sku', 'quantity-reimbursed-total'];
  const manque = requis.filter(k => !entetes.includes(k));
  if (manque.length) throw new Error('rapport illisible, colonnes absentes : ' + manque.join(', '));
  if (source === 'retour_fba') return lignes.map(o => ({ cle: [o['order-id'], o['sku'], o['return-date'], o['license-plate-number'] || ''].join('|'), amazon_order_id: o['order-id'], sku: o['sku'], asin: o['asin'] || '', nom: (o['product-name'] || '').slice(0, 200),
    date_evt: dateIso(o['return-date']), quantite: parseInt(o['quantity']) || 0, type_operation: o['detailed-disposition'] || '', details: { raison: o['reason'] || '', statut: o['status'] || '', centre: o['fulfillment-center-id'] || '', lpn: o['license-plate-number'] || '' } }));
  return lignes.map(o => ({ cle: [o['reimbursement-id'], o['sku'], o['fnsku'] || '', o['amazon-order-id'] || '', o['reason'] || ''].join('|'), amazon_order_id: o['amazon-order-id'] || '', sku: o['sku'], asin: o['asin'] || '', nom: (o['product-name'] || '').slice(0, 200),
    date_evt: dateIso(o['approval-date']), quantite: parseInt(o['quantity-reimbursed-total']) || 0, devise: o['currency-unit'] || '', montant_article: nombre(o['amount-total']), type_operation: o['reason'] || '',
    details: { id: o['reimbursement-id'], cas: o['case-id'] || '', unitaire: nombre(o['amount-per-unit']), especes: parseInt(o['quantity-reimbursed-cash']) || 0, stock: parseInt(o['quantity-reimbursed-inventory']) || 0, origine_id: o['original-reimbursement-id'] || '', origine_type: o['original-reimbursement-type'] || '' } }));
}
async function recupRapport(t: string, source: string, e: any) {
  if (e?.etat === 'demande' && e.rapport_id) {
    const r = await lireRapport(t, e.rapport_id);
    if (r.etat === 'IN_QUEUE' || r.etat === 'IN_PROGRESS') {
      if (Date.now() - new Date(e.dernier_essai).getTime() < 8 * 36e5) return 'en cours';
      await recupEtat(source, { etat: 'erreur', erreur: 'rapport jamais prêt', rapport_id: '' }); return 'abandonné';
    }
    // CANCELLED : Amazon n'a aucune ligne sur la période. Une période vide n'est pas une erreur, mais un premier import vide n'est pas crédible.
    if (r.etat !== 'DONE' && !(r.etat === 'CANCELLED' && e.dernier_succes)) { await recupEtat(source, { etat: 'erreur', erreur: r.etat === 'FATAL' ? 'refusé par Amazon' : r.etat, rapport_id: '' }); return r.etat; }
    const n = r.etat === 'DONE' ? await recupRanger(source, recupLignes(source, r.texte!)) : 0;
    const de = e.periode_de && e.periode_de < e.demande_de && e.periode_a >= e.demande_de ? e.periode_de : e.demande_de;
    await recupEtat(source, { etat: 'ok', erreur: '', rapport_id: '', dernier_succes: new Date().toISOString(), periode_de: de, periode_a: e.demande_a });
    return n + ' lignes';
  }
  // Après une erreur : nouvel essai au bout de 2 h ; sinon deux fois par jour
  if (e && Date.now() - new Date(e.dernier_essai).getTime() < (e.etat === 'erreur' ? 2 : 11) * 36e5) return 'à jour';
  // Premier import : tout l'historique. Ensuite, les 60 derniers jours (ou plus s'il y a un trou), car une ligne ancienne peut encore changer
  const jours = !e?.periode_a ? RECUP_JOURS : Math.max(RECUP_REPRISE, Math.ceil((Date.now() - new Date(e.periode_a).getTime()) / 864e5) + 5);
  const de = jour(jours), a = new Date(Date.now() - 5 * 6e4).toISOString();
  const j = await sp(t, '/reports/2021-06-30/reports', { method: 'POST', body: JSON.stringify({ reportType: RECUP_RAPPORTS[source], marketplaceIds: [FR], dataStartTime: de, dataEndTime: a }) });
  await recupEtat(source, { etat: 'demande', rapport_id: j.reportId, dernier_essai: new Date().toISOString(), demande_de: de, demande_a: a });
  return 'demandé';
}
function recupRemboursements(liste: any[]) {
  return (liste || []).flatMap((r: any) => (r.ShipmentItemAdjustmentList || []).map((it: any) => {
    const m = { article: 0, port: 0, autre: 0 }; let devise = '', ht = 0; const types: Record<string, number> = {};
    for (const c of it.ItemChargeAdjustmentList || []) {
      const v = c.ChargeAmount?.CurrencyAmount || 0; devise = devise || c.ChargeAmount?.CurrencyCode || '';
      if (v) types[c.ChargeType] = Math.round(((types[c.ChargeType] || 0) + v) * 100) / 100;
      if (c.ChargeType === 'Principal') { m.article -= v; ht -= v; } else if (c.ChargeType === 'Tax') m.article -= v;
      else if (/^Shipping/.test(c.ChargeType)) m.port -= v; else m.autre -= v;
    }
    const a = (x: number) => Math.round(x * 100) / 100;
    // Commission rendue (positif), frais gardés par Amazon (négatif) : tels qu'Amazon les code
    const frais: Record<string, number> = {}; for (const f of it.ItemFeeAdjustmentList || []) { const v = f.FeeAmount?.CurrencyAmount || 0; if (v) frais[f.FeeType] = a((frais[f.FeeType] || 0) + v); }
    const promos = a((it.PromotionAdjustmentList || []).reduce((s: number, p: any) => s + (p.PromotionAmount?.CurrencyAmount || 0), 0)), retenues = a((it.ItemTaxWithheldList || []).flatMap((x: any) => x.TaxesWithheld || []).reduce((s: number, c: any) => s + (c.ChargeAmount?.CurrencyAmount || 0), 0));
    return { cle: [r.AmazonOrderId, it.SellerSKU || '', r.PostedDate, it.OrderAdjustmentItemId || it.OrderItemId || ''].join('|'), amazon_order_id: r.AmazonOrderId || '', sku: it.SellerSKU || '', marketplace: String(r.MarketplaceName || '').toLowerCase(),
      date_evt: dateIso(r.PostedDate), quantite: Math.abs(it.QuantityShipped || 0), devise, montant_article: a(m.article), montant_port: a(m.port), type_operation: 'RefundEvent', details: { ht: a(ht), charges: types, frais, promos, retenues } };
  }));
}
async function recupFinances(t: string, e: any, fin: number) {
  const source = 'remboursement_client', maintenant = Date.now() - 5 * 6e4, plancher = Date.now() - RECUP_JOURS * 864e5;
  let de = e?.periode_de ? new Date(e.periode_de).getTime() : 0, a = e?.periode_a ? new Date(e.periode_a).getTime() : 0, n = 0;
  const lire = async (x: number, y: number) => {
    let next = '';
    do {
      const j = await sp(t, `/finances/v0/financialEvents?${next ? 'NextToken=' + encodeURIComponent(next) : `PostedAfter=${new Date(x).toISOString()}&PostedBefore=${new Date(y).toISOString()}&MaxResultsPerPage=100`}`);
      const lignes: any[] = recupRemboursements(j.payload?.FinancialEvents?.RefundEventList);
      // Une ligne relue garde les informations de commande déjà trouvées
      const ids = [...new Set(lignes.map(x => x.amazon_order_id).filter(x => /^[\w-]+$/.test(x)))];
      if (ids.length) { const c = new Map((await sbTout(`recup_evenements?select=amazon_order_id,details&user_id=eq.${compte().user}&source=eq.${source}&amazon_order_id=in.(${ids.join(',')})`)).filter((x: any) => x.details?.commande).map((x: any) => [x.amazon_order_id, x.details.commande])); lignes.forEach(x => { if (c.has(x.amazon_order_id)) x.details.commande = c.get(x.amazon_order_id); }); }
      const gardes = new Map((await sbTout(`recup_evenements?select=cle,details->retenue_client&user_id=eq.${compte().user}&source=eq.${source}&details->retenue_client=not.is.null`)).map((x: any) => [x.cle, x.retenue_client])); lignes.forEach(x => { if (gardes.has(x.cle)) x.details.retenue_client = gardes.get(x.cle); });
      n += await recupRanger(source, lignes);
      next = j.payload?.NextToken || '';
      await pause(2100);
      if (next && Date.now() > fin + 25e3) throw new Error('période trop longue à lire');
    } while (next);
  };
  await recupEtat(source, { dernier_essai: new Date().toISOString() });
  if (!a) { a = maintenant; de = maintenant; }
  // Le récent d'abord (avec 3 jours de recouvrement), puis l'historique en remontant
  if (maintenant - a > 5 * 36e5 || de === a || e?.etat === 'erreur') {
    let x = Math.max(a - 3 * 864e5, plancher);
    while (x < maintenant && Date.now() < fin) {
      const y = Math.min(x + 2 * 864e5, maintenant); await lire(x, y); if (de === a && x < de) de = x; a = Math.max(a, y); x = y;
      await recupEtat(source, { etat: 'ok', erreur: '', periode_de: new Date(de).toISOString(), periode_a: new Date(a).toISOString(), ...(x >= maintenant ? { dernier_succes: new Date().toISOString() } : {}) });
    }
  }
  while (de > plancher + 36e5 && Date.now() < fin) {
    const x = Math.max(de - 2 * 864e5, plancher); await lire(x, de); de = x;
    await recupEtat(source, { periode_de: new Date(de).toISOString() });
  }
  // Remboursements lus avant l'ajout des commissions : relus par petites périodes, les plus récents d'abord
  while (Date.now() < fin) {
    const l = await sbTout(`recup_evenements?select=date_evt&user_id=eq.${compte().user}&source=eq.${source}&details->frais=is.null&order=date_evt.desc`), d = l?.[0]?.date_evt ? new Date(l[0].date_evt).getTime() : 0;
    if (!d) break;
    const avant = d; await lire(d - 36 * 36e5, Math.min(d + 6e4, maintenant));
    const apres = await sbTout(`recup_evenements?select=date_evt&user_id=eq.${compte().user}&source=eq.${source}&details->frais=is.null&order=date_evt.desc`);
    if (apres?.[0] && new Date(apres[0].date_evt).getTime() >= avant) break; // Amazon ne renvoie plus cette ligne : on n'insiste pas
  }
  return { lignes: n, du: new Date(de).toISOString().slice(0, 10), au: new Date(a).toISOString() };
}
// Canal (AFN = Expédié par Amazon), unités et prix de la commande, lus chez Amazon : une vente absente de Stock Radar ne bloque plus le calcul
async function recupCommandes(t: string) {
  const l = await sbTout(`recup_evenements?select=cle,amazon_order_id,details&user_id=eq.${compte().user}&source=eq.remboursement_client&details->commande=is.null&order=date_evt.desc`);
  const ids = [...new Set(l.map((x: any) => x.amazon_order_id).filter((x: string) => /^\d{3}-\d{7}-\d{7}$/.test(x)))].slice(0, 300);
  let n = 0;
  for (let i = 0; i < ids.length; i += 50) {
    const lot = ids.slice(i, i + 50);
    const j = await sp(t, `/orders/v0/orders?MarketplaceIds=${[...Object.values(PAYS).map(p => p.m), 'A2VIGQ35RCS4UG', 'A17E79C6D8DWNP'].join(',')}&AmazonOrderIds=${lot.join(',')}`);
    const c = new Map((j.payload?.Orders || []).map((o: any) => [o.AmazonOrderId, { canal: o.FulfillmentChannel || '', achat: o.PurchaseDate || '', unites: (o.NumberOfItemsShipped || 0) + (o.NumberOfItemsUnshipped || 0), total: nombre(o.OrderTotal?.Amount), devise: o.OrderTotal?.CurrencyCode || '', site: String(o.SalesChannel || '').toLowerCase() }]));
    const maj = l.filter((x: any) => lot.includes(x.amazon_order_id)).map((x: any) => ({ user_id: compte().user, source: 'remboursement_client', cle: x.cle, details: { ...x.details, commande: c.get(x.amazon_order_id) || { absente: true } } }));
    await sbEcrire('POST', 'recup_evenements?on_conflict=user_id,source,cle', maj, 'resolution=merge-duplicates,return=minimal');
    n += c.size; await pause(1500);
  }
  return `${n} sur ${ids.length} commandes retrouvées`;
}
async function recup(t: string) {
  const fin = Date.now() + 85e3, res: any = {};
  const etats = Object.fromEntries((await sbTout(`recup_imports?select=*&user_id=eq.${compte().user}`)).map((x: any) => [x.source, x]));
  const essayer = async (source: string, f: () => Promise<any>) => { try { res[source] = await f(); } catch (e) { const m = (e as Error).message.slice(0, 300); res[source] = { erreur: m }; await recupEtat(source, { etat: 'erreur', erreur: m, dernier_essai: new Date().toISOString() }).catch(() => null); } };
  for (const s of Object.keys(RECUP_RAPPORTS)) await essayer(s, () => recupRapport(t, s, etats[s]));
  await essayer('remboursement_client', () => recupFinances(t, etats.remboursement_client, fin));
  await recupCommandes(t).then(x => { res.commandes = x; }).catch(e => { res.commandes = { erreur: (e as Error).message.slice(0, 200) }; });
  return res;
}
// Tout ce qu'Amazon connaît d'une commande côté argent (sans aucune donnée d'acheteur)
async function recupCommande(t: string, id: string) {
  const j = await sp(t, `/finances/v0/orders/${id}/financialEvents?MaxResultsPerPage=100`), ev = j.payload?.FinancialEvents || {};
  const it = (l: any[], cle: string, ch: string) => (l || []).flatMap((s: any) => (s[cle] || []).map((x: any) => ({ date: s.PostedDate, marketplace: s.MarketplaceName, sku: x.SellerSKU, qte: x.QuantityShipped,
    montants: Object.fromEntries((x[ch] || []).filter((c: any) => c.ChargeAmount?.CurrencyAmount).map((c: any) => [c.ChargeType, c.ChargeAmount.CurrencyAmount + ' ' + c.ChargeAmount.CurrencyCode])), frais: Object.fromEntries([...(x.ItemFeeList || []), ...(x.ItemFeeAdjustmentList || [])].filter((f: any) => f.FeeAmount?.CurrencyAmount).map((f: any) => [f.FeeType, f.FeeAmount.CurrencyAmount])) })));
  const commande = await sp(t, `/orders/v0/orders/${id}`).then(o => ({ achat: o.payload?.PurchaseDate, statut: o.payload?.OrderStatus, canal: o.payload?.FulfillmentChannel, vente_sur: o.payload?.SalesChannel })).catch(e => ({ erreur: (e as Error).message }));
  return { id, commande, types: Object.keys(ev).filter(k => Array.isArray(ev[k]) && ev[k].length), expeditions: it(ev.ShipmentEventList, 'ShipmentItemList', 'ItemChargeList'), remboursements: it(ev.RefundEventList, 'ShipmentItemAdjustmentList', 'ItemChargeAdjustmentList') };
}

Deno.serve((req) => {
  const nom = new URL(req.url).searchParams.get('compte') || 'ab84';
  const c = COMPTES[nom];
  if (!c) return json({ erreur: 'compte inconnu' }, 400);
  return ctxCompte.run({ ...c, nom }, () => traiter(req));
});
async function traiter(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (!(await autorise(req))) return json({ erreur: 'non autorisé' }, 401);
  const u = new URL(req.url), action = u.searchParams.get('action') || '';
  try {
    const t = await jeton();
    if (action === 'demander') return json(await demander(t, u.searchParams.get('types')?.split(',').filter(x => RAPPORTS[x])));
    if (action === 'collecter') return json(await collecter(t));
    if (action === 'argent') return json(await argent(t));
    if (action === 'recup') return json(await recup(t));
    if (action === 'recup_commande') { const id = u.searchParams.get('id') || ''; if (!/^\d{3}-\d{7}-\d{7}$/.test(id)) return json({ erreur: 'numéro de commande invalide' }, 400); return json(await recupCommande(t, id)); }
    // Lecture seule : commandes d'une période présentes chez Amazon et absentes des ventes. N'écrit rien, ne passe pas par l'import.
    if (action === 'absentes_demander') {
      const de = new Date((u.searchParams.get('de') || '') + 'T00:00:00Z').getTime(), fin = Math.min(Date.now() - 6e5, new Date((u.searchParams.get('a') || '2100-01-01') + 'T00:00:00Z').getTime()), ids: any[] = []; if (!de || fin - de > 300 * 864e5) return json({ erreur: 'date invalide' }, 400);
      for (let x = de; x < fin; x += 29 * 864e5) {
        const y = Math.min(x + 29 * 864e5, fin), j = await sp(t, '/reports/2021-06-30/reports', { method: 'POST', body: JSON.stringify({ reportType: 'GET_FLAT_FILE_ALL_ORDERS_DATA_BY_ORDER_DATE_GENERAL', marketplaceIds: compte().user === COMPTES.ab84.user ? [...Object.values(PAYS).map(p => p.m), 'A2VIGQ35RCS4UG', 'A17E79C6D8DWNP'] : Object.values(PAYS).map(p => p.m), dataStartTime: new Date(x).toISOString(), dataEndTime: new Date(y).toISOString() }) });
        ids.push({ id: j.reportId, de: new Date(x).toISOString().slice(0, 10), a: new Date(y).toISOString().slice(0, 10) }); await pause(1500);
      }
      return json({ absentes_rapports: ids });
    }
    // Lecture seule : montants et frais réels des expéditions d'une période (sans aucune donnée d'acheteur)
    if (action === 'expeditions_lire') {
      const de = u.searchParams.get('de') || '', a = u.searchParams.get('a') || '', stop = Date.now() + 110e3, l: any[] = []; let next = '', n = 0;
      do {
        const j = await sp(t, `/finances/v0/financialEvents?${next ? 'NextToken=' + encodeURIComponent(next) : `PostedAfter=${de}T00:00:00Z&PostedBefore=${a}T00:00:00Z&MaxResultsPerPage=100`}`);
        for (const e of j.payload?.FinancialEvents?.ShipmentEventList || []) for (const x of e.ShipmentItemList || []) {
          const som = (y: any[], c: string, f: (k: any) => boolean) => Math.round((y || []).filter(f).reduce((q: number, z: any) => q + (z[c]?.CurrencyAmount || 0), 0) * 100) / 100, ch = x.ItemChargeList || [];
          l.push([e.AmazonOrderId, e.PostedDate, x.SellerSKU, x.QuantityShipped, ch[0]?.ChargeAmount?.CurrencyCode || '', som(ch, 'ChargeAmount', k => k.ChargeType === 'Principal'), som(ch, 'ChargeAmount', k => k.ChargeType === 'Tax'), som(ch, 'ChargeAmount', k => /^Shipping/.test(k.ChargeType)), som(x.PromotionList, 'PromotionAmount', () => true), som(x.ItemFeeList, 'FeeAmount', () => true), som((x.ItemTaxWithheldList || []).flatMap((w: any) => w.TaxesWithheld || []), 'ChargeAmount', () => true), String(e.MarketplaceName || '').toLowerCase()]);
        }
        next = j.payload?.NextToken || ''; n++; await pause(2050);
      } while (next && Date.now() < stop);
      return json({ expeditions_de: de, a, pages: n, complet: !next, dernier: l[l.length - 1]?.[1] || '', l });
    }
    if (action === 'absentes_lire') {
      const id = u.searchParams.get('id') || ''; if (!/^\d+$/.test(id)) return json({ erreur: 'rapport invalide' }, 400);
      const r = await lireRapport(t, id); if (!r.texte) return json({ rapport: id, etat: r.etat });
      if (u.searchParams.get('tout') === '1') {
        const { entetes, lignes } = tableau(r.texte);
        return json({ rapport: id, etat: 'DONE', entetes, toutes: lignes.map(l => [l['amazon-order-id'], l['purchase-date'], l['asin'], l['sku'], l['quantity'], l['currency'], l['item-price'], l['item-tax'], l['shipping-price'], l['shipping-tax'], l['item-promotion-discount'], l['ship-promotion-discount'], l['order-status'], l['item-status'], l['fulfillment-channel'], l['sales-channel'], l['order-item-id'] || '', (l['product-name'] || '').slice(0, 90)]) });
      }
      const { entetes, lignes } = tableau(r.texte), connus = new Map<string, string[]>();
      (await sbTout(`ventes?select=amazon_order_id&user_id=eq.${compte().user}&amazon_order_id=neq.&order=id.asc`)).forEach((v: any) => { const [o, k] = String(v.amazon_order_id).split('|'); connus.set(o, [...(connus.get(o) || []), k || '']); });
      const nb: Record<string, number> = {}, absentes: any[] = [];
      for (const l of lignes) {
        const o = l['amazon-order-id'], c = connus.get(o), st = l['item-status'] || l['order-status'] || '', d = l['purchase-date'] || '', k = d.slice(0, 7) + '|' + (/cancel/i.test(l['order-status'] + st) ? 'annulee' : c ? 'presente' : 'absente');
        nb[k] = (nb[k] || 0) + 1;
        if (c && (c.includes(l['order-item-id']) || c.includes(String(l['asin']).toUpperCase()) || c.includes(l['sku']) || c.includes(''))) continue;
        absentes.push([o, d, l['asin'], l['sku'], (l['product-name'] || '').slice(0, 110), l['quantity'], l['currency'], l['item-price'], l['item-tax'], l['shipping-price'], l['shipping-tax'], l['item-promotion-discount'], l['ship-promotion-discount'], l['order-status'], st, l['fulfillment-channel'], l['sales-channel'], c ? 'ligne' : 'commande', l['order-item-id'] || '']);
      }
      return json({ rapport: id, etat: 'DONE', lignes: lignes.length, nb, entetes, absentes });
    }
    // Lecture seule : les écritures d'une commande dans la nouvelle API des transactions (retenues sur remboursement comprises)
    if (action === 'transactions_commande') {
      const id = u.searchParams.get('id') || ''; if (!/^\d{3}-\d{7}-\d{7}$/.test(id)) return json({ erreur: 'numéro de commande invalide' }, 400);
      const de = new Date(Date.now() - 170 * 864e5).toISOString(), l: any[] = []; let next = '';
      for (let i = 0; i < 4; i++) { const j = await sp(t, `/finances/2024-06-19/transactions?postedAfter=${de}&relatedIdentifierName=ORDER_ID&relatedIdentifierValue=${id}${next ? '&nextToken=' + encodeURIComponent(next) : ''}`); l.push(...((j.payload || j).transactions || [])); next = (j.payload || j).nextToken || ''; if (!next) break; await pause(2100); }
      return json(l.map((x: any) => ({ type: x.transactionType, statut: x.transactionStatus, desc: x.description, date: x.postedDate, total: x.totalAmount, detail: x.breakdowns, articles: (x.items || []).map((i: any) => ({ d: i.description, b: i.breakdowns })) })));
    }
    if (action === 'bsr') return json(await bsr(t, Math.min(250, parseInt(u.searchParams.get('n') || '180') || 180)));
    if (action === 'offres_pays') return json(await offresPays(t));
    if (action === 'keepa_stock') return json(await keepaStock());
    if (action === 'repricer') return json(await repricer(t, u.searchParams.get('essai') === '1', String(u.searchParams.get('pays') || '').toUpperCase()));
    if (action === 'pays') return json(await paysPossibles(t));
    if (action === 'bareme') return json(await bareme(t, Math.min(600, parseInt(u.searchParams.get('n') || '400') || 400)));
    if (action === 'keepa_courbe') { const a = String(u.searchParams.get('asin') || '').toUpperCase(); if (!/^B0[A-Z0-9]{8}$/.test(a)) return json({ erreur: 'ASIN invalide' }, 400); return json(await courbeKeepa(a, Math.min(365, Math.max(7, parseInt(u.searchParams.get('jours') || '90') || 90)))); }
    if (action === 'keepa_graph') { const a = String(u.searchParams.get('asin') || '').toUpperCase(); if (!/^B0[A-Z0-9]{8}$/.test(a)) return json({ erreur: 'ASIN invalide' }, 400); return json({ image: await graphiqueKeepa(a, Math.min(365, Math.max(7, parseInt(u.searchParams.get('jours') || '90') || 90))) }); }
    if (action === 'variations') { const a = String(u.searchParams.get('asin') || '').toUpperCase(); if (!/^B0[A-Z0-9]{8}$/.test(a)) return json({ erreur: 'ASIN invalide' }, 400); return json(await variations(t, a)); }
    // Ventes et Buy Box moyenne d'une liste de produits (appelé seulement pour les lignes rentables d'un gros fichier)
    if (action === 'keepa_lot') {
      const c = await req.json().catch(() => ({}));
      const asins = [...new Set(((c.asins || []) as string[]).map(a => String(a || '').toUpperCase()).filter(a => /^[0-9A-Z]{10}$/.test(a)))].slice(0, 60);
      const kp: any = await keepa(asins, false, c.bb === true, (PAYS_LOT[String(c.pays || 'FR')] || PAYS_LOT.FR)[1]).catch((e: Error) => ({ erreur: e.message }));
      if (kp.erreur) return json({ erreur: kp.erreur, attente_ms: kp.attente_ms ?? null, jetons: kp._jetons ?? null });
      const donnees: any = {};
      for (const a of asins) if (kp[a]) donnees[a] = { mois: kp[a].mois, baisses30: kp[a].baisses30, amazon_vend: kp[a].amazon_vend, bb90: kp[a].bb90 };
      return json({ donnees, jetons: kp._jetons ?? null });
    }
    if (action === 'scan_lot') { const c = await req.json().catch(() => ({})); return json(await scanLot(t, c.codes || (u.searchParams.get('codes') || '').split(','), c.keepa !== false && u.searchParams.get('keepa') !== '0', c.bb === true, String(c.pays || 'FR'))); }
    if (action === 'scan') { const c = req.method === 'POST' ? await req.json().catch(() => ({})) : {}; return json(await scan(t, c.code || u.searchParams.get('code') || '')); }
    return json({ erreur: 'action inconnue' }, 400);
  } catch (e) { return json({ erreur: (e as Error).message }, 500); }
}
