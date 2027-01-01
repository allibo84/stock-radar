// ═══════════════════════════════════════════════════════════════════
// STOCK RADAR — Synchro Amazon par l'API SP-API (côté serveur), pour chaque compte (?compte=ab84 | izzie)
// Lit Amazon côté serveur et dépose les données dans synchro_attente ; Stock Radar les applique
// avec sa logique habituelle (anti-doublons, recalage prudent) dès qu'il est ouvert.
//   ?action=demander_auto (tâche planifiée) puis ?action=collecter quelques minutes plus tard
//   ?action=synchro → les deux à la suite (test à la main)
// Comparaisons sans écriture :
//   ?action=demander  → demande à Amazon les rapports inventaire FBA + commandes 3 jours
//   ?action=lire&inv=ID&cmd=ID → si prêts, les télécharge et renvoie la comparaison
//   ?action=envois / ?action=finances → comparaison des envois FBA, résumé des frais et indemnisations
// Accès : Stock Radar connecté (le compte lui-même ou admin) ou le serveur lui-même.
// Ne renvoie jamais de jeton, de clé ni de données d'acheteur.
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
const FR = 'A13V1IB3VIYZZH';
const MARCHES_EU = [FR, 'A1PA6795UKMFR9', 'A1RKKUPIHCS9HS', 'APJ6JRA9NG5V4', 'A1805IZSGTT6HS', 'AMEN7PMS3EDWL', 'A1C3SOZRARQ6R3', 'A2NODRKZP88ZB9', 'A28R8C7NBKEWEA', 'A1F83G8C2ARO7P'];

const env = (k: string) => (Deno.env.get(k) || '').trim();

async function jetonAcces(): Promise<string> {
  const r = await fetch('https://api.amazon.com/auth/o2/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: env(compte().prefixe + '_REFRESH_TOKEN'), client_id: env(compte().prefixe + '_CLIENT_ID'), client_secret: env(compte().prefixe + '_CLIENT_SECRET') }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error(`Connexion Amazon refusée (${r.status} ${j.error || ''})`);
  return j.access_token;
}

async function sp(token: string, chemin: string, init: RequestInit = {}) {
  const r = await fetch(API + chemin, { ...init, headers: { 'x-amz-access-token': token, 'Content-Type': 'application/json', Accept: 'application/json', ...(init.headers || {}) } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${chemin.split('?')[0]} → ${r.status} ${(j.errors || []).map((e: any) => e.code + ': ' + e.message).join(' ; ')}`);
  return j;
}

async function demanderRapport(token: string, type: string, marches: string[], debut?: string, fin?: string) {
  const body: any = { reportType: type, marketplaceIds: marches };
  if (debut) body.dataStartTime = debut;
  if (fin) body.dataEndTime = fin;
  const j = await sp(token, '/reports/2021-06-30/reports', { method: 'POST', body: JSON.stringify(body) });
  return j.reportId as string;
}

async function lireRapport(token: string, id: string): Promise<{ etat: string; texte?: string }> {
  const r = await sp(token, `/reports/2021-06-30/reports/${id}`);
  if (r.processingStatus !== 'DONE') return { etat: r.processingStatus };
  const d = await sp(token, `/reports/2021-06-30/documents/${r.reportDocumentId}`);
  const f = await fetch(d.url);
  let buf = new Uint8Array(await f.arrayBuffer());
  if (d.compressionAlgorithm === 'GZIP') buf = new Uint8Array(await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  // Rapports Amazon en UTF-8 : un caractère illisible isolé ne justifie pas de changer d'encodage
  let texte = new TextDecoder('utf-8').decode(buf);
  if ((texte.match(/\uFFFD/g) || []).length > texte.length / 200) texte = new TextDecoder('windows-1252').decode(buf);
  return { etat: 'DONE', texte };
}

function tableau(texte: string) {
  const L = texte.replace(/^\uFEFF/, '').split(/\r?\n/).filter(l => l.trim());
  const h = L[0].split('\t').map(x => x.trim().toLowerCase());
  return { entetes: h, lignes: L.slice(1).map(l => { const x = l.split('\t'); const o: Record<string, string> = {}; h.forEach((k, i) => o[k] = (x[i] || '').trim()); return o; }) };
}

async function sbTout(chemin: string) {
  const res: any[] = [];
  for (let de = 0; ; de += 1000) {
    const r = await fetch(`${SB_URL}/rest/v1/${chemin}`, { headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, Range: `${de}-${de + 999}` } });
    if (!r.ok) throw new Error(`Lecture Stock Radar ${chemin.split('?')[0]} : ${r.status}`);
    const j = await r.json();
    res.push(...j);
    if (j.length < 1000) break;
  }
  return res;
}

// ───────── Comparaison du stock FBA (même règle que Recalage FBA) ─────────
async function comparerInventaire(texte: string) {
  const { entetes, lignes } = tableau(texte);
  const n = (o: Record<string, string>, k: string) => parseInt(o[k]) || 0;
  const A: Record<string, any> = {};
  for (const o of lignes) {
    const a = (o['asin'] || '').toUpperCase();
    if (!a) continue;
    const x = A[a] = A[a] || { asin: a, nom: (o['product-name'] || '').slice(0, 80), vendable: 0, transfert: 0, recherche: 0, entrant: 0, invendable: 0, reserve: 0 };
    x.vendable += n(o, 'afn-fulfillable-quantity');
    x.transfert += n(o, 'afn-fc-transfer-quantity');
    x.recherche += n(o, 'afn-researching-quantity');
    x.entrant += n(o, 'afn-inbound-working-quantity') + n(o, 'afn-inbound-shipped-quantity') + n(o, 'afn-inbound-receiving-quantity');
    x.invendable += n(o, 'afn-unsellable-quantity');
    x.reserve += n(o, 'afn-reserved-quantity');
  }
  Object.values(A).forEach((x: any) => x.amazon = x.vendable + x.transfert + x.recherche + x.entrant);

  const produits = await sbTout(`produits?select=id,asin,ean,qte_fba,vendu&user_id=eq.${compte().user}`);
  const alias = await sbTout(`alias_produits?select=code,ean&user_id=eq.${compte().user}`).catch(() => []);
  const aliasMap = new Map(alias.map((x: any) => [String(x.code).toUpperCase(), x.ean]));
  const actifs = produits.filter((p: any) => !p.vendu);
  const fiches = (a: string) => { const l = actifs.filter((p: any) => String(p.asin || '').toUpperCase() === a); const e = !l.length ? aliasMap.get(a) : ''; return e ? actifs.filter((p: any) => p.ean === e) : l; };

  let identiques = 0; const ecarts: any[] = [], sansFiche: any[] = []; const vus = new Set<string>();
  for (const x of Object.values(A) as any[]) {
    vus.add(x.asin);
    const ps = fiches(x.asin); ps.forEach((p: any) => vus.add(String(p.asin || '').toUpperCase()));
    const sr = ps.reduce((s: number, p: any) => s + (p.qte_fba || 0), 0);
    if (!ps.length) { if (x.amazon > 0) sansFiche.push({ asin: x.asin, nom: x.nom, amazon: x.amazon }); continue; }
    if (sr === x.amazon) identiques++; else ecarts.push({ asin: x.asin, nom: x.nom, stock_radar: sr, amazon: x.amazon, ecart: x.amazon - sr });
  }
  const horsAmazon = actifs.filter((p: any) => p.asin && (p.qte_fba || 0) > 0 && !vus.has(String(p.asin).toUpperCase()));
  ecarts.sort((a, b) => Math.abs(b.ecart) - Math.abs(a.ecart));
  sansFiche.sort((a, b) => b.amazon - a.amazon);
  const tot = (k: string) => Object.values(A).reduce((s: number, x: any) => s + x[k], 0);
  return {
    colonnes_presentes: { transfert: entetes.includes('afn-fc-transfer-quantity'), recherche: entetes.includes('afn-researching-quantity'), entrant: entetes.includes('afn-inbound-shipped-quantity') },
    asins_amazon: Object.keys(A).length,
    amazon_total: tot('amazon'), amazon_detail: { vendable: tot('vendable'), transfert: tot('transfert'), recherche: tot('recherche'), entrant: tot('entrant'), invendable: tot('invendable'), reserve: tot('reserve') },
    stock_radar_total_fba: actifs.reduce((s: number, p: any) => s + (p.qte_fba || 0), 0),
    identiques, nb_ecarts: ecarts.length, unites_ecart: ecarts.reduce((s, e) => s + Math.abs(e.ecart), 0),
    petits_ecarts: ecarts.filter(e => Math.abs(e.ecart) <= 10).length,
    ecarts_principaux: ecarts.slice(0, 15),
    sans_fiche: sansFiche.length, sans_fiche_unites: sansFiche.reduce((s, x) => s + x.amazon, 0),
    sans_fiche_principaux: sansFiche.slice(0, 25),
    fba_chez_sr_absent_amazon: horsAmazon.length,
  };
}

// ───────── Comparaison des commandes (3 derniers jours, tous pays) ─────────
async function comparerCommandes(texte: string) {
  const { lignes } = tableau(texte);
  const depuis = new Date(Date.now() - 10 * 864e5).toISOString().slice(0, 10);
  const ventes = await sbTout(`ventes?select=amazon_order_id&user_id=eq.${compte().user}&date_vente=gte.${depuis}&amazon_order_id=neq.`);
  const connues = new Set(ventes.map((v: any) => String(v.amazon_order_id).split('|')[0]));
  const parStatut: Record<string, number> = {}, parPays: Record<string, number> = {};
  const manquantes: any[] = [];
  const commandes = new Set<string>();
  for (const o of lignes) {
    const id = o['amazon-order-id']; if (!id) continue;
    commandes.add(id);
    const st = o['order-status'] || '?'; parStatut[st] = (parStatut[st] || 0) + 1;
    const pays = (o['sales-channel'] || '?').replace(/^amazon\./i, ''); parPays[pays] = (parPays[pays] || 0) + 1;
    if (!connues.has(id) && st !== 'Cancelled') manquantes.push({ commande: id, date: (o['purchase-date'] || '').slice(0, 16), statut: st, canal: o['fulfillment-channel'], pays, asin: o['asin'], sku: o['sku'], qte: parseInt(o['quantity']) || 0, nom: (o['product-name'] || '').slice(0, 60) });
  }
  return {
    lignes: lignes.length, commandes: commandes.size, par_statut: parStatut, par_pays: parPays,
    deja_dans_stock_radar: [...commandes].filter(c => connues.has(c)).length,
    absentes_de_stock_radar: manquantes.length,
    absentes_par_statut: manquantes.reduce((m: any, x) => (m[x.statut] = (m[x.statut] || 0) + 1, m), {}),
    exemples_absentes: manquantes.slice(0, 15),
  };
}

// ───────── Envois FBA (mis à jour ces 45 derniers jours) ─────────
const pause = (ms: number) => new Promise(r => setTimeout(r, ms));
async function lireEnvois(token: string, garder: (e: any) => boolean = () => true) {
  const apres = new Date(Date.now() - 45 * 864e5).toISOString(), avant = new Date(Date.now() - 2 * 60e3).toISOString();
  const envois: any[] = [];
  let next = '';
  for (let i = 0; i < 20; i++) {
    const q = next ? `QueryType=NEXT_TOKEN&NextToken=${encodeURIComponent(next)}` : `QueryType=DATE_RANGE&LastUpdatedAfter=${apres}&LastUpdatedBefore=${avant}`;
    const j = await sp(token, `/fba/inbound/v0/shipments?MarketplaceId=${FR}&ShipmentStatusList=WORKING,READY_TO_SHIP,SHIPPED,IN_TRANSIT,DELIVERED,CHECKED_IN,RECEIVING,CLOSED,CANCELLED,DELETED,ERROR&${q}`);
    envois.push(...(j.payload?.ShipmentData || []));
    next = j.payload?.NextToken || '';
    if (!next) break;
    await pause(600);
  }
  // Quantités envoyées / reçues, envoi par envoi (2 appels par seconde au maximum)
  const liste = envois.filter(garder);
  envois.length = 0; envois.push(...liste);
  for (const e of envois) {
    const j = await sp(token, `/fba/inbound/v0/shipments/${encodeURIComponent(e.ShipmentId)}/items?MarketplaceId=${FR}`);
    const items: any[] = j.payload?.ItemData || [];
    await pause(550);
    e.nb_sku = new Set(items.map(x => x.SellerSKU)).size;
    e.envoye = items.reduce((s, x) => s + (x.QuantityShipped || 0), 0);
    e.recu = items.reduce((s, x) => s + (x.QuantityReceived || 0), 0);
  }
  return envois;
}

// Format attendu par Stock Radar (le même que celui de l'extension) ; pas de dates : Amazon ne les donne pas ici
const versStockRadar = (e: any) => ({ shipmentId: e.ShipmentId, shipmentName: e.ShipmentName || '', shipmentStatus: e.ShipmentStatus || '', destinationFC: e.DestinationFulfillmentCenterId || '', mskus: e.nb_sku || 0, shippedQuantity: e.envoye || 0, receivedQuantity: e.recu || 0 });

async function comparerEnvois(token: string) {
  const envois = await lireEnvois(token);
  const sr = await sbTout(`envois_fba?select=shipment_id,statut,qte_envoyee,qte_recue&user_id=eq.${compte().user}`);
  const srMap = new Map(sr.map((x: any) => [x.shipment_id, x]));
  const diff: any[] = [];
  let identiques = 0, absents = 0;
  for (const e of envois) {
    const x: any = srMap.get(e.ShipmentId);
    if (!x) { absents++; diff.push({ envoi: e.ShipmentId, nom: e.ShipmentName, statut: e.ShipmentStatus, envoye: e.envoye, recu: e.recu, stock_radar: 'absent' }); continue; }
    if (x.statut === e.ShipmentStatus && x.qte_envoyee === e.envoye && x.qte_recue === e.recu) identiques++;
    else diff.push({ envoi: e.ShipmentId, nom: e.ShipmentName, amazon: `${e.ShipmentStatus} ${e.envoye}/${e.recu}`, stock_radar: `${x.statut} ${x.qte_envoyee}/${x.qte_recue}` });
  }
  return { envois_amazon: envois.length, par_statut: envois.reduce((m: any, e) => (m[e.ShipmentStatus] = (m[e.ShipmentStatus] || 0) + 1, m), {}), identiques, differents: diff.length - absents, absents_de_stock_radar: absents, exemples: diff.slice(0, 12) };
}

// ───────── Finances : frais, remboursements, indemnisations (7 derniers jours) ─────────
async function resumerFinances(token: string) {
  const apres = new Date(Date.now() - 7 * 864e5).toISOString(), avant = new Date(Date.now() - 3 * 60e3).toISOString();
  const ev: Record<string, any[]> = {};
  let next = '', pages = 0;
  for (; pages < 40; pages++) {
    const q = next ? `NextToken=${encodeURIComponent(next)}` : `PostedAfter=${apres}&PostedBefore=${avant}&MaxResultsPerPage=100`;
    const j = await sp(token, `/finances/v0/financialEvents?${q}`);
    for (const [k, v] of Object.entries(j.payload?.FinancialEvents || {})) if (Array.isArray(v)) (ev[k] = ev[k] || []).push(...v);
    next = j.payload?.NextToken || '';
    if (!next) break;
    await pause(2100);
  }
  // Montants additionnés en euros seulement ; les autres devises sont comptées à part
  const devises: Record<string, number> = {};
  const eur = (m: any) => { const d = m?.CurrencyCode || '?'; devises[d] = (devises[d] || 0) + 1; return d === 'EUR' ? (m?.CurrencyAmount || 0) : 0; };
  const frais: Record<string, number> = {};
  let ventesBrutes = 0, lignes = 0;
  const commandes = new Set<string>();
  for (const s of ev.ShipmentEventList || []) {
    commandes.add(s.AmazonOrderId);
    for (const it of s.ShipmentItemList || []) {
      lignes++;
      for (const c of it.ItemChargeList || []) if (c.ChargeType === 'Principal') ventesBrutes += eur(c.ChargeAmount);
      for (const f of it.ItemFeeList || []) frais[f.FeeType] = (frais[f.FeeType] || 0) + eur(f.FeeAmount);
    }
  }
  let rembClients = 0;
  for (const r of ev.RefundEventList || []) for (const it of r.ShipmentItemAdjustmentList || []) for (const c of it.ItemChargeAdjustmentList || []) if (c.ChargeType === 'Principal') rembClients += eur(c.ChargeAmount);
  const indem: Record<string, { nb: number; montant: number }> = {};
  for (const a of ev.AdjustmentEventList || []) { const t = a.AdjustmentType || '?'; indem[t] = indem[t] || { nb: 0, montant: 0 }; indem[t].nb++; indem[t].montant += eur(a.AdjustmentAmount); }
  const arr = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Math.round(v * 100) / 100]).sort((a: any, b: any) => a[1] - b[1]));
  const depuis = apres.slice(0, 10);
  const ventes = await sbTout(`ventes?select=amazon_order_id&user_id=eq.${compte().user}&date_vente=gte.${new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10)}&amazon_order_id=neq.`);
  const connues = new Set(ventes.map((v: any) => String(v.amazon_order_id).split('|')[0]));
  return {
    periode: `depuis le ${depuis}`, pages_lues: pages + 1, types_evenements: Object.fromEntries(Object.entries(ev).filter(([, v]) => v.length).map(([k, v]) => [k, v.length])),
    montants_en: 'EUR uniquement', lignes_par_devise: devises,
    commandes_payees: commandes.size, commandes_connues_de_stock_radar: [...commandes].filter(c => connues.has(c)).length, lignes,
    ventes_brutes: Math.round(ventesBrutes * 100) / 100, frais_par_type: arr(frais),
    remboursements_clients: Math.round(rembClients * 100) / 100,
    ajustements_indemnisations: Object.fromEntries(Object.entries(indem).map(([k, v]) => [k, { nb: v.nb, montant: Math.round(v.montant * 100) / 100 }])),
  };
}

// ───────── Frais réels de chaque vente (API Finances), pour Stock Radar ─────────
async function evenementsFinanciers(token: string, jours: number) {
  const apres = new Date(Date.now() - jours * 864e5).toISOString(), avant = new Date(Date.now() - 3 * 60e3).toISOString();
  const ev: Record<string, any[]> = {};
  let next = '';
  for (let pages = 0; pages < 40; pages++) {
    const q = next ? `NextToken=${encodeURIComponent(next)}` : `PostedAfter=${apres}&PostedBefore=${avant}&MaxResultsPerPage=100`;
    const j = await sp(token, `/finances/v0/financialEvents?${q}`);
    for (const [k, v] of Object.entries(j.payload?.FinancialEvents || {})) if (Array.isArray(v)) (ev[k] = ev[k] || []).push(...v);
    next = j.payload?.NextToken || '';
    if (!next) break;
    await pause(2100);
  }
  return ev;
}
// Une ligne par commande + SKU : total des frais Amazon et part « expédition par Amazon », dans la devise de la vente
async function fraisReels(token: string, jours = 4) {
  const ev = await evenementsFinanciers(token, jours);
  const parCle = new Map<string, any>();
  for (const s of ev.ShipmentEventList || []) {
    for (const it of s.ShipmentItemList || []) {
      const cle = s.AmazonOrderId + '|' + (it.SellerSKU || '');
      const l = parCle.get(cle) || { oid: s.AmazonOrderId, sku: it.SellerSKU || '', qte: 0, frais: 0, fba: 0, devise: '', date: String(s.PostedDate || '').slice(0, 10), marketplace: String(s.MarketplaceName || '').toLowerCase() };
      l.qte += it.QuantityShipped || 0;
      for (const f of it.ItemFeeList || []) {
        const m = f.FeeAmount?.CurrencyAmount || 0;
        l.devise = l.devise || f.FeeAmount?.CurrencyCode || '';
        l.frais -= m;
        if (/^FBA/i.test(f.FeeType || '')) l.fba -= m;
      }
      parCle.set(cle, l);
    }
  }
  return [...parCle.values()].filter(l => l.frais > 0).map(l => ({ ...l, frais: Math.round(l.frais * 100) / 100, fba: Math.round(l.fba * 100) / 100 }));
}

// ───────── Barème des frais Amazon pour des ASIN au prix donné (Product Fees API, 20 par appel) ─────────
async function estimerFrais(token: string, articles: any[]) {
  const res: any[] = [];
  const liste = (articles || []).filter(a => /^B0[A-Z0-9]{8}$/.test(String(a.asin || '')) && a.prix > 0 && a.marketplaceId).slice(0, 60);
  for (let i = 0; i < liste.length; i += 20) {
    const lot = liste.slice(i, i + 20);
    const corps = lot.map((a, k) => ({ IdType: 'ASIN', IdValue: a.asin, FeesEstimateRequest: { MarketplaceId: a.marketplaceId, IsAmazonFulfilled: true, Identifier: 'sr' + (i + k), PriceToEstimateFees: { ListingPrice: { CurrencyCode: a.devise || 'EUR', Amount: a.prix } } } }));
    const j = await sp(token, '/products/fees/v0/feesEstimate', { method: 'POST', body: JSON.stringify(corps) });
    (Array.isArray(j) ? j : []).forEach((r: any, k: number) => {
      const a = lot[k];
      const est = r?.FeesEstimate;
      if (r?.Status !== 'Success' || !est) return;
      const fba = (est.FeeDetailList || []).filter((f: any) => /FBA/i.test(f.FeeType || '')).reduce((s: number, f: any) => s + (f.FinalFee?.Amount || 0), 0);
      res.push({ asin: a.asin, marketplace: a.marketplace, prix: a.prix, devise: a.devise || 'EUR', total: est.TotalFeesEstimate?.Amount || 0, fba });
    });
    if (i + 20 < liste.length) await pause(2100);
  }
  return res;
}

// ───────── Écriture dans la file d'attente (table synchro_attente) ─────────
async function sbEcrire(methode: string, chemin: string, corps?: unknown, prefer = 'return=representation') {
  const r = await fetch(`${SB_URL}/rest/v1/${chemin}`, { method: methode, headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, 'Content-Type': 'application/json', Prefer: prefer }, body: corps === undefined ? undefined : JSON.stringify(corps) });
  const t = await r.text();
  if (!r.ok) throw new Error(`Écriture ${chemin.split('?')[0]} : ${r.status} ${t.slice(0, 200)}`);
  return t ? JSON.parse(t) : null;
}

// Le rapport des commandes contient la ville et le code postal des acheteurs : Stock Radar n'en a pas besoin
function sansAdresses(texte: string) {
  const L = texte.replace(/^\uFEFF/, '').split(/\r?\n/);
  const h = L[0].split('\t');
  const garder = h.map(c => !/^(ship-(city|state|postal-code|address|phone)|buyer-|recipient)/i.test(c.trim()));
  return L.map(l => l.split('\t').filter((_, i) => garder[i] !== false).join('\t')).join('\n');
}

// Rapport de planification FBA (ancienneté du stock) : seules les colonnes utiles sont gardées
function planningCompact(texte: string) {
  const { entetes, lignes } = tableau(texte);
  const garder = entetes.filter(h => /^(sku|asin|product-name|available|inv-age-|estimated-storage-cost-next-month|recommended-action|estimated-excess-quantity|days-of-supply|sell-through|units-shipped-t30|units-shipped-t90|marketplace)/.test(h));
  return [garder.join('\t'), ...lignes.map(o => garder.map(h => o[h] || '').join('\t'))].join('\n');
}

// ───────── Import des ventes « à blanc » ─────────
// Le serveur refait le calcul de l'application (quelle fiche, quelle quantité, quel montant) pour chaque commande,
// SANS rien écrire dans les ventes ni dans le stock : il note sa prévision dans import_blanc, puis la compare
// à ce que l'application a réellement enregistré. Quand les deux concordent durablement, l'import pourra passer côté serveur.
const dateParis = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(d);
function dateCommande(raw: string) {
  const s = String(raw || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}/.test(s)) return '';
  if (/[T ]\d{2}:/.test(s)) { const d = new Date(s); if (!isNaN(d.getTime())) return dateParis(d); }
  return s.slice(0, 10);
}
const montant = (v: string) => { const n = parseFloat(String(v || '').replace(/\s/g, '').replace(',', '.')); return isFinite(n) ? n : 0; };
let tauxBce: Record<string, [string, number][]> | null = null;
async function chargerTaux() {
  if (tauxBce) return tauxBce;
  const r = await fetch(`https://data-api.ecb.europa.eu/service/data/EXR/D.GBP+PLN+SEK+USD+TRY+CAD+JPY+AUD+SGD.EUR.SP00.A?startPeriod=${new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10)}&format=csvdata`);
  if (!r.ok) throw new Error('BCE ' + r.status);
  const L = (await r.text()).trim().split('\n'), h = L[0].split(',');
  const ic = h.indexOf('CURRENCY'), ip = h.indexOf('TIME_PERIOD'), iv = h.indexOf('OBS_VALUE');
  const t: Record<string, [string, number][]> = {};
  for (const l of L.slice(1)) { const x = l.split(','); const v = parseFloat(x[iv]); if (v > 0) (t[x[ic]] ||= []).push([x[ip], v]); }
  Object.values(t).forEach(a => a.sort((x, y) => x[0].localeCompare(y[0])));
  return (tauxBce = t);
}
function unitesParEuro(devise: string, jour: string): number | null {
  if (!devise || devise === 'EUR') return 1;
  // Dirham et riyal sont ancrés au dollar (même règle que l'application)
  const ancre = ({ AED: 3.6725, SAR: 3.75 } as Record<string, number>)[devise];
  if (ancre) { const usd: number | null = unitesParEuro('USD', jour); return usd ? usd * ancre : null; }
  const serie = tauxBce?.[devise]; if (!serie?.length) return null;
  let res: number | null = null;
  for (const [d, v] of serie) { if (d <= jour) res = v; else break; }
  return res ?? serie[0][1];
}
// mode « reel » : renvoie les ventes à enregistrer, sans rien écrire ; les prévisions à blanc n'y réservent pas de stock
async function importBlanc(texte: string, retro = false, reel = false): Promise<any> {
  const u = compte().user;
  const { entetes: cols, lignes: rows } = tableau(texte);
  if (!rows.length) return { lignes: 0 };
  const trouver = (kws: string[]) => cols.find(c => kws.some(k => c.includes(k)));
  const cOrder = trouver(['amazon-order-id', 'order-id']), cItem = trouver(['order-item-id']), cDate = trouver(['purchase-date', 'payments-date', 'date']);
  const cAsin = trouver(['asin']), cSku = cols.find(c => c === 'sku' || c.endsWith('-sku') || c === 'seller-sku');
  const cQty = trouver(['quantity-purchased', 'quantity-shipped', 'quantity']), cPrice = trouver(['item-price', 'price']);
  const cShip = cols.find(c => c.includes('shipping-price')), cShipPromo = cols.find(c => c.includes('ship-promotion-discount')), cChannel = trouver(['fulfillment-channel']), cStatus = trouver(['item-status', 'order-status']), cCur = trouver(['currency']), cNom = trouver(['product-name', 'title']), cMk = cols.find(c => c.includes('sales-channel'));
  if (!cOrder || !cQty || (!cAsin && !cSku)) return { erreur: 'colonnes non reconnues' };
  const [produits, achats, alias, ventes, prevus] = await Promise.all([
    sbTout(`produits?select=id,asin,ean,qte_fba,qte_fbm,date_ajout,invendable,vendu,prix_achat&user_id=eq.${u}`),
    sbTout(`achats?select=asin,ean&user_id=eq.${u}&asin=not.is.null`),
    sbTout(`alias_produits?select=code,ean&user_id=eq.${u}`).catch(() => []),
    sbTout(`ventes?select=amazon_order_id&user_id=eq.${u}&amazon_order_id=neq.&order=id.asc`),
    reel ? Promise.resolve([]) : sbTout(`import_blanc?select=cle,etat,parts,canal,resultat&user_id=eq.${u}&created_at=gte.${new Date(Date.now() - 20 * 864e5).toISOString()}`),
  ]);
  const deja = new Set(ventes.map((v: any) => v.amazon_order_id));
  const dejaPrevu = new Set(prevus.map((x: any) => x.cle));
  const asinVersEan: Record<string, string> = {};
  achats.forEach((a: any) => { if (a.asin && a.ean) asinVersEan[String(a.asin).toUpperCase()] = a.ean; });
  const aliasEan = (c: string) => { const k = String(c || '').trim().toUpperCase(); return k ? (alias.find((x: any) => String(x.code).toUpperCase() === k)?.ean || '') : ''; };
  const stockCanal = (p: any, canal: string) => canal === 'Amazon FBA' ? (p.qte_fba || 0) : (p.qte_fbm || 0);
  const trier = (cands: any[], canal: string) => {
    const anc = (p: any) => p.date_ajout || '';
    return [...cands].sort((a, b) => {
      const sa = stockCanal(a, canal) > 0 ? 0 : 1, sb2 = stockCanal(b, canal) > 0 ? 0 : 1;
      if (sa !== sb2) return sa - sb2;
      const ia = a.invendable ? 1 : 0, ib = b.invendable ? 1 : 0;
      if (ia !== ib) return ia - ib;
      if (sa === 0) return anc(a).localeCompare(anc(b)) || (a.id - b.id);
      const va = a.vendu ? 1 : 0, vb = b.vendu ? 1 : 0;
      if (va !== vb) return va - vb;
      return anc(b).localeCompare(anc(a)) || (b.id - a.id);
    });
  };
  // Stock restant par fiche : les prévisions encore en attente (pas encore enregistrées par l'application) ont déjà pris leur part
  const reste: Record<string, number> = {};
  const parId = new Map(produits.map((p: any) => [p.id, p]));
  for (const x of prevus) {
    if (x.resultat || deja.has(x.cle) || !Array.isArray(x.parts)) continue;
    for (const pt of x.parts) { const p: any = parId.get(pt.id); if (!p) continue; const k = p.id + '|' + x.canal; if (!(k in reste)) reste[k] = stockCanal(p, x.canal); reste[k] = Math.max(0, reste[k] - (pt.qte || 0)); }
  }
  if (cCur && rows.some(r => { const d = String(r[cCur] || '').toUpperCase(); return d && d !== 'EUR'; })) await chargerTaux().catch(() => null);
  const aEcrire: any[] = [];
  for (const r of rows) {
    const asin = (cAsin ? r[cAsin] : '').toUpperCase(), sku = cSku ? r[cSku] : '';
    const cle = r[cOrder] + '|' + ((cItem && r[cItem]) || asin || sku);
    if (!retro && (deja.has(cle) || dejaPrevu.has(cle))) continue;
    const qte = parseInt(r[cQty]) || 0, prixBrut = montant(cPrice ? r[cPrice] : ''), port = Math.max(0, montant(cShip ? r[cShip] : '') - Math.abs(montant(cShipPromo ? r[cShipPromo] : '')));   // port offert par Amazon : le vendeur ne le touche pas
    const statut = (cStatus ? r[cStatus] : '').toLowerCase();
    const cr = (cChannel ? r[cChannel] : '').toLowerCase();
    const canal = (cr.includes('afn') || cr.includes('amazon')) ? 'Amazon FBA' : 'Amazon FBM';
    let cands = asin ? produits.filter((x: any) => String(x.asin || '').toUpperCase() === asin) : [];
    if (!cands.length && sku) { const k = sku.toUpperCase(); cands = produits.filter((x: any) => (x.ean || '') === sku || String(x.asin || '').toUpperCase() === k); }
    if (!cands.length && asin && asinVersEan[asin]) cands = produits.filter((x: any) => x.ean === asinVersEan[asin]);
    if (!cands.length) { const e = aliasEan(asin) || aliasEan(sku); if (e) cands = produits.filter((x: any) => x.ean === e); }
    const jour = dateCommande(cDate ? r[cDate] : ''), devise = (cCur ? r[cCur] || '' : '').toUpperCase();
    let etat = 'ok';
    if (statut.includes('cancel') || statut.includes('annul')) continue;            // annulée : rien à prévoir
    else if (!jour || qte <= 0 || prixBrut <= 0) continue;                          // en attente sans prix : reviendra complète
    else if (devise && devise !== 'EUR' && !unitesParEuro(devise, jour)) etat = 'devise';
    else if (!cands.length) etat = 'introuvable';
    let produitId: number | null = null, parts: any[] = [], manque = 0, fiches: number[] = [];
    if (etat === 'ok') {
      const avant = cands.filter((p: any) => !p.date_ajout || String(p.date_ajout).slice(0, 10) <= jour);
      const tries = trier(avant.length ? avant : cands, canal);
      fiches = tries.map((p: any) => p.id);
      let aPlacer = qte;
      for (const p of tries) {
        if (aPlacer <= 0) break;
        const k = p.id + '|' + canal; if (!(k in reste)) reste[k] = stockCanal(p, canal);
        const pris = Math.min(reste[k], aPlacer); if (pris <= 0) continue;
        reste[k] -= pris; aPlacer -= pris; parts.push({ id: p.id, qte: pris });
      }
      produitId = parts.length ? parts[0].id : tries[0].id; manque = aPlacer;
    }
    const brut = prixBrut + port, k = devise && devise !== 'EUR' ? unitesParEuro(devise, jour) : 1;
    const totalLigne = k ? brut / k : brut;
    const total = Math.round(parseFloat((qte > 0 ? totalLigne / qte : totalLigne).toFixed(2)) * qte * 100) / 100;
    aEcrire.push({ user_id: u, cle, date_vente: jour, asin, sku, canal, qte, total, produit_id: produitId, parts, manque, etat });
    if (reel) Object.assign(aEcrire[aEcrire.length - 1], { fiches, prixUnit: parseFloat((qte > 0 ? totalLigne / qte : totalLigne).toFixed(2)), nom: cNom ? r[cNom] : '', marketplace: cMk ? String(r[cMk] || '').trim().toLowerCase() : '',
      noteDevise: devise && devise !== 'EUR' && k ? ` · ${brut.toFixed(2)} ${devise} convertis au taux BCE du ${jour}` : '' });
    dejaPrevu.add(cle);
  }
  if (reel) return { lignes: rows.length, aEcrire };
  // Essai rétroactif : on rejoue un ancien rapport et on compare tout de suite aux ventes déjà enregistrées (rien n'est écrit)
  if (retro) {
    const vs = new Map((await sbTout(`ventes?select=amazon_order_id,produit_id,quantite,prix_total&user_id=eq.${u}&amazon_order_id=neq.&date_vente=gte.${new Date(Date.now() - 15 * 864e5).toISOString().slice(0, 10)}`)).map((v: any) => [v.amazon_order_id, v]));
    const bilan: any = { lignes: rows.length, prevues: aEcrire.length, identiques: 0, fiche_differente: 0, montant_different: 0, quantite_differente: 0, pas_dans_ventes: 0, introuvables: 0, exemples: [] as any[] };
    for (const x of aEcrire) {
      const v: any = vs.get(x.cle);
      if (x.etat !== 'ok') { bilan.introuvables++; continue; }
      if (!v) { bilan.pas_dans_ventes++; continue; }
      const e: string[] = [];
      if (Number(v.produit_id) !== Number(x.produit_id)) { bilan.fiche_differente++; e.push(`fiche ${x.produit_id}/${v.produit_id}`); }
      if (Number(v.quantite) !== Number(x.qte)) { bilan.quantite_differente++; e.push(`qté ${x.qte}/${v.quantite}`); }
      if (Math.abs(Number(v.prix_total) - Number(x.total)) > 0.02) { bilan.montant_different++; e.push(`montant ${x.total}/${v.prix_total}`); }
      if (!e.length) bilan.identiques++; else if (bilan.exemples.length < 8) bilan.exemples.push({ cle: x.cle, asin: x.asin, ecart: e.join(' ; ') });
    }
    return bilan;
  }
  if (aEcrire.length) await sbEcrire('POST', 'import_blanc?on_conflict=user_id,cle', aEcrire, 'resolution=ignore-duplicates,return=minimal');
  return { lignes: rows.length, prevues: aEcrire.length };
}

// ───────── Import réel des ventes, même application fermée ─────────
// Actif seulement pour les comptes où import_serveur.actif est vrai. Chaque vente, son stock et son mouvement sont écrits
// ensemble par la base (enregistrer_vente_amazon), qui refuse une commande déjà connue : aucun doublon possible avec l'application.
const TAXE_NUMERIQUE: Record<string, number> = { 'amazon.fr': 1.03, 'amazon.it': 1.03, 'amazon.es': 1.03, 'amazon.co.uk': 1.02 };
const MARCHE_DE: Record<string, string> = { 'amazon.fr': FR, 'amazon.de': 'A1PA6795UKMFR9', 'amazon.es': 'A1RKKUPIHCS9HS', 'amazon.it': 'APJ6JRA9NG5V4', 'amazon.nl': 'A1805IZSGTT6HS', 'amazon.com.be': 'AMEN7PMS3EDWL', 'amazon.ie': 'A28R8C7NBKEWEA', 'amazon.pl': 'A1C3SOZRARQ6R3', 'amazon.se': 'A2NODRKZP88ZB9', 'amazon.co.uk': 'A1F83G8C2ARO7P' };
const DEVISE_DE: Record<string, string> = { 'amazon.pl': 'PLN', 'amazon.se': 'SEK', 'amazon.co.uk': 'GBP' };
type Modele = { prix: number; frais: number; prixF: number; fraisF: number; fba: number; qteF: number };
// Même ordre de sources que estimerFraisVente() dans l'application : barème du pays, historique du produit dans ce pays, barème demandé à Amazon, historique du produit, moyenne
function estimerFraisServeur(x: any, bareme: Map<string, any>, histo: Map<string, Modele>, global: Modele | null) {
  const { produit_id: pid, asin, marketplace: mk, qte } = x, total = Math.round(x.prixUnit * qte * 100) / 100, fba = x.canal === 'Amazon FBA';
  const arr = (v: number) => Math.round(Math.max(0, v) * 100) / 100, ok = (f: number) => f <= total * 0.8;
  const mod = (h: Modele) => h.qteF > 0 && h.prixF > 0 ? { comm: Math.max(0, (h.fraisF - h.fba) / h.prixF), fbaU: h.fba / h.qteF } : { comm: h.frais / h.prix, fbaU: 0 };
  const duBareme = (b: any) => arr(total * Math.max(0, b.total - b.fba) / b.prix + (fba ? b.fba * qte : 0));
  const b = MARCHE_DE[mk] && bareme.get(asin + '|' + mk);
  if (b && b.recent && b.prix > 0) { const f = duBareme(b); if (ok(f)) return { frais: f, source: 'bareme' }; }
  const hp = histo.get(pid + '|' + mk), h = histo.get(String(pid));
  if (hp && hp.qteF > 0) { const m = mod(hp), f = arr(total * m.comm + (fba ? m.fbaU * qte : 0)); if (ok(f)) return { frais: f, source: 'produit-pays' }; }
  const a = bareme.get(asin + '|' + (MARCHE_DE[mk] ? mk : 'amazon.fr'));
  if (a && a.prix > 0 && MARCHE_DE[mk]) { const f = duBareme(a); if (ok(f)) return { frais: f, source: 'amazon' }; }
  if (h && h.qteF > 0) { const m = mod(h), f = arr(total * m.comm + (fba ? m.fbaU * qte : 0)); if (ok(f)) return { frais: f, source: 'produit' }; }
  if (a && a.prix > 0) { const f = duBareme(a); if (ok(f)) return { frais: f, source: 'amazon' }; }
  if (h && h.prix > 0) { const f = arr(total * mod(h).comm); if (ok(f)) return { frais: f, source: 'produit' }; }
  if (global) { const m = mod(global); return { frais: arr(total * m.comm + (fba ? m.fbaU * qte : 0)), source: 'moyenne' }; }
  return { frais: arr(total * 0.15), source: 'pourcentage' };
}
async function preparerFrais(token: string, liste: any[]) {
  const u = compte().user, bareme = new Map<string, any>(), histo = new Map<string, Modele>();
  const domaine = Object.fromEntries(Object.entries(MARCHE_DE).map(([d, m]) => [m, d])), jour = dateParis(new Date());
  const asins = [...new Set(liste.map(x => x.asin).filter((a: string) => /^[A-Z0-9]{10}$/.test(a)))];
  await chargerTaux().catch(() => null);
  const poser = (asin: string, d: string, prix: number, comm: number, fba: number, devise: string, recent: boolean) => {
    const k = unitesParEuro(devise || 'EUR', jour); if (!k || !(prix > 0)) return;
    const f = fba / k * 1.2, c = comm / k * 1.2 * (TAXE_NUMERIQUE[d] || 1);       // mis TTC, comme les frais réellement prélevés
    bareme.set(asin + '|' + d, { prix: prix / k, total: c + f, fba: f, recent });
  };
  for (let i = 0; i < asins.length; i += 80) {
    for (const x of await sbTout(`frais_bareme?select=asin,marketplace,prix,devise,fba,commission,maj&user_id=eq.${u}&asin=in.(${asins.slice(i, i + 80).join(',')})`)) {
      const d = domaine[x.marketplace]; if (d) poser(String(x.asin).toUpperCase(), d, Number(x.prix), Number(x.commission || 0), Number(x.fba || 0), x.devise, Date.now() - new Date(x.maj).getTime() < 3 * 864e5);
    }
  }
  const vide = (): Modele => ({ prix: 0, frais: 0, prixF: 0, fraisF: 0, fba: 0, qteF: 0 });
  const ajouter = (cle: string, v: any) => {
    const o = histo.get(cle) || vide(), pt = Number(v.prix_total), fr = Number(v.frais), ff = Number(v.frais_fba);
    o.prix += pt; o.frais += fr; if (ff > 0) { o.prixF += pt; o.fraisF += fr; o.fba += ff; o.qteF += v.quantite || 1; }
    histo.set(cle, o);
  };
  const depuis = dateParis(new Date(Date.now() - 180 * 864e5)), filtre = `&user_id=eq.${u}&date_vente=gte.${depuis}&prix_total=gt.0&frais=gt.0&notes=ilike.*frais%20r%C3%A9els*&order=id.asc`;
  const lire = async (q: string) => (await sbTout(`ventes?select=id,produit_id,marketplace,prix_total,frais,frais_fba,quantite${filtre}${q}`)).filter((v: any) => Number(v.frais) <= Number(v.prix_total) * 0.9);
  const ids = [...new Set(liste.map(x => x.produit_id).filter(Boolean))];
  for (let i = 0; i < ids.length; i += 80) for (const v of await lire(`&produit_id=in.(${ids.slice(i, i + 80).join(',')})`)) { ajouter(String(v.produit_id), v); ajouter(v.produit_id + '|' + String(v.marketplace || '').toLowerCase(), v); }
  // Barème jamais relevé pour ce produit dans ce pays : demandé à Amazon
  const aDemander = new Map<string, any>();
  for (const x of liste) {
    const d = MARCHE_DE[x.marketplace] ? x.marketplace : 'amazon.fr', cle = x.asin + '|' + d;
    if (bareme.has(cle) || aDemander.has(cle) || (histo.get(x.produit_id + '|' + x.marketplace)?.qteF || 0) > 0) continue;
    const devise = DEVISE_DE[d] || 'EUR', k = unitesParEuro(devise, jour); if (!k) continue;
    aDemander.set(cle, { asin: x.asin, marketplace: d, marketplaceId: MARCHE_DE[d], devise, prix: Math.round(x.prixUnit * k * 100) / 100 });
  }
  const dem = [...aDemander.values()];
  for (let i = 0; i < dem.length; i += 60) {
    try { for (const e of await estimerFrais(token, dem.slice(i, i + 60))) if (e.total > 0) poser(e.asin, e.marketplace, e.prix, Math.max(0, e.total - (e.fba || 0)), e.fba || 0, e.devise, false); }
    catch (e) { console.warn('barème Amazon :', (e as Error).message); }
  }
  // Moyenne du compte : lue seulement si un produit n'a aucune autre source
  let global: Modele | null = null;
  if (liste.some(x => !bareme.has(x.asin + '|' + x.marketplace) && !bareme.has(x.asin + '|amazon.fr') && !histo.has(String(x.produit_id)))) {
    for (const v of await lire('')) ajouter('*', v);
    global = histo.get('*') || null;
  }
  return { bareme, histo, global };
}
// Commandes annulées du rapport : mêmes clés que l'application
function clesAnnulees(texte: string) {
  const { entetes: h, lignes } = tableau(texte), a = (n: string) => h.includes(n);
  const st = a('item-status') ? 'item-status' : 'order-status';
  if (!a('amazon-order-id') || !a(st)) return [];
  return [...new Set(lignes.filter(r => /cancel|annul/i.test(r[st] || '')).map(r => r['amazon-order-id'] + '|' + (r['order-item-id'] || String(r['asin'] || '').toUpperCase() || r['sku'] || '')))];
}
async function importServeurActif() {
  const [l] = await sbTout(`import_serveur?select=actif&user_id=eq.${compte().user}`).catch(() => []);
  return !!(l && l.actif);
}
// essai = true : calcule tout et n'écrit rien
async function importReel(token: string, texte: string, essai = false) {
  const u = compte().user, calc = await importBlanc(texte, false, true);
  if (calc.erreur) throw new Error(calc.erreur);
  const liste = (calc.aEcrire || []).filter((x: any) => x.etat === 'ok'), sansFiche = (calc.aEcrire || []).filter((x: any) => x.etat === 'introuvable');
  const res: any = { lignes: calc.lignes, importees: 0, deja: 0, annulees: 0, sansFiche: sansFiche.length, introuvables: sansFiche.map((x: any) => ({ asin: x.asin, sku: x.sku, nom: String(x.nom || '').slice(0, 120), qte: x.qte, date: x.date_vente })), devise: (calc.aEcrire || []).filter((x: any) => x.etat === 'devise').length, erreurs: [] as string[] };
  const produits = new Set<number>(), retirees: number[] = [], detail: any[] = [];
  if (liste.length) {
    const f = await preparerFrais(token, liste);
    for (const x of liste) {
      const e = estimerFraisServeur(x, f.bareme, f.histo, f.global);
      if (essai) { detail.push({ cle: x.cle, date: x.date_vente, produit: x.produit_id, qte: x.qte, prix: x.prixUnit, total: x.total, frais: e.frais, source: e.source, manque: x.manque, marketplace: x.marketplace }); continue; }
      try {
        const r = await sbEcrire('POST', 'rpc/enregistrer_vente_amazon', { p_user: u, p_fiches: x.fiches, p_vente: { amazon_order_id: x.cle, quantite: x.qte, canal: x.canal, prix_unitaire: x.prixUnit, frais: e.frais, date_vente: x.date_vente, nom: x.nom, marketplace: x.marketplace, note_devise: x.noteDevise } });
        if (r?.etat === 'ok') { res.importees++; produits.add(x.produit_id); (r.parts || []).forEach((p: any) => produits.add(p.id)); } else if (r?.etat === 'deja') res.deja++; else res.erreurs.push(`${x.cle} : ${r?.etat}`);
      } catch (err) { res.erreurs.push(`${x.cle} : ${(err as Error).message}`.slice(0, 200)); }
    }
  }
  const cles = clesAnnulees(texte), connues: string[] = [];
  for (let i = 0; i < cles.length; i += 60) for (const v of await sbTout(`ventes?select=amazon_order_id&user_id=eq.${u}&amazon_order_id=in.(${encodeURIComponent(cles.slice(i, i + 60).map(c => `"${c.replace(/"/g, '')}"`).join(','))})`)) connues.push(v.amazon_order_id);
  if (essai) return { ...res, aEnregistrer: detail, aRetirer: connues };
  for (const c of connues) {
    try { const r = await sbEcrire('POST', 'rpc/annuler_vente_amazon', { p_user: u, p_cle: c }); if (r?.etat === 'ok') { res.annulees++; retirees.push(r.id); if (r.produit) produits.add(r.produit); } }
    catch (err) { res.erreurs.push(`annulation ${c} : ${(err as Error).message}`.slice(0, 200)); }
  }
  if (res.importees || res.annulees || res.erreurs.length) await sbEcrire('POST', 'import_serveur_journal', [{ user_id: u, importees: res.importees, annulees: res.annulees, produits: [...produits], ventes_retirees: retirees, erreurs: res.erreurs }], 'return=minimal');
  return { ...res, ok: !res.erreurs.length };
}

// Compare les prévisions à ce que l'application a enregistré
async function comparerImportBlanc() {
  const u = compte().user;
  const att = await sbTout(`import_blanc?select=id,cle,etat,qte,total,produit_id,created_at&user_id=eq.${u}&resultat=is.null`);
  if (!att.length) return { compares: 0 };
  const cles = new Map<string, any>();
  for (let i = 0; i < att.length; i += 60) {
    const lot = att.slice(i, i + 60).map((x: any) => `"${String(x.cle).replace(/"/g, '')}"`).join(',');
    for (const v of await sbTout(`ventes?select=amazon_order_id,produit_id,quantite,prix_total&user_id=eq.${u}&amazon_order_id=in.(${encodeURIComponent(lot)})`)) cles.set(v.amazon_order_id, v);
  }
  let compares = 0;
  for (const x of att) {
    const v = cles.get(x.cle), age = Date.now() - new Date(x.created_at).getTime();
    let resultat = '', ecart = '';
    if (v) {
      const e: string[] = [];
      if (x.etat !== 'ok') e.push(`le serveur n'aurait pas importé (${x.etat}), l'application oui`);
      else {
        if (Number(v.produit_id) !== Number(x.produit_id)) e.push(`fiche ${x.produit_id} prévue, fiche ${v.produit_id} enregistrée`);
        if (Number(v.quantite) !== Number(x.qte)) e.push(`quantité ${x.qte} prévue, ${v.quantite} enregistrée`);
        if (Math.abs(Number(v.prix_total) - Number(x.total)) > 0.02) e.push(`montant ${x.total} € prévu, ${v.prix_total} € enregistré`);
      }
      resultat = e.length ? 'ecart' : 'identique'; ecart = e.join(' ; ');
    } else if (age > 72 * 36e5) { resultat = x.etat === 'ok' ? 'absente' : 'identique'; ecart = x.etat === 'ok' ? "prévue par le serveur, jamais enregistrée par l'application (annulée ensuite, ou application pas ouverte)" : ''; }
    if (!resultat) continue;
    await sbEcrire('PATCH', `import_blanc?id=eq.${x.id}`, { resultat, ecart: ecart || null, compare_at: new Date().toISOString() }, 'return=minimal');
    compares++;
  }
  return { compares };
}

// complet = false : commandes seules (synchro rapide entre deux synchros complètes)
async function demanderAuto(token: string, complet = true, jours = complet ? 3 : 1) {
  const debut = new Date(Date.now() - jours * 864e5).toISOString();
  const rapports: Record<string, string> = {}, erreurs: string[] = [];
  if (!complet) {
    try { rapports.cmd = await demanderRapport(token, 'GET_FLAT_FILE_ALL_ORDERS_DATA_BY_ORDER_DATE_GENERAL', MARCHES_EU, debut); } catch (e) { erreurs.push('commandes : ' + (e as Error).message); }
    rapports.leger = '1';
    const [l] = await sbEcrire('POST', 'synchro_attente', [{ user_id: compte().user, etat: 'demande', rapports, erreur: erreurs.join(' ; ') }]);
    return { id: l.id, rapports, erreurs };
  }
  try { rapports.inv = await demanderRapport(token, 'GET_FBA_MYI_UNSUPPRESSED_INVENTORY_DATA', [FR]); } catch (e) { erreurs.push('inventaire : ' + (e as Error).message); }
  try { rapports.cmd = await demanderRapport(token, 'GET_FLAT_FILE_ALL_ORDERS_DATA_BY_ORDER_DATE_GENERAL', MARCHES_EU, debut); } catch (e) { erreurs.push('commandes : ' + (e as Error).message); }
  try { rapports.remb = await demanderRapport(token, 'GET_FBA_REIMBURSEMENTS_DATA', [FR], new Date(Date.now() - 60 * 864e5).toISOString()); } catch (e) { erreurs.push('remboursements : ' + (e as Error).message); }
  if (new Date().getUTCHours() === 6) { try { rapports.plan = await demanderRapport(token, 'GET_FBA_INVENTORY_PLANNING_DATA', [FR]); } catch (e) { erreurs.push('ancienneté du stock : ' + (e as Error).message); } }
  const [ligne] = await sbEcrire('POST', 'synchro_attente', [{ user_id: compte().user, etat: 'demande', rapports, erreur: erreurs.join(' ; ') }]);
  return { id: ligne.id, rapports, erreurs };
}

// Codes FNSKU de chaque SKU, pour imprimer les étiquettes produits dans Stock Radar
async function enregistrerEtiquettes(texte: string) {
  const { lignes } = tableau(texte);
  const etat = (c: string) => /^new/i.test(c) ? 'Neuf' : /refurb/i.test(c) ? 'Reconditionné' : /collect/i.test(c) ? 'Collection' : c ? 'Occasion' : '';
  const vus = new Map<string, any>();
  for (const o of lignes) {
    const sku = o['sku'], fnsku = o['fnsku'];
    if (!sku || !fnsku) continue;
    vus.set(sku, { user_id: compte().user, sku, fnsku, asin: (o['asin'] || '').toUpperCase(), titre: (o['product-name'] || '').slice(0, 200), etat: etat(o['condition'] || ''), maj: new Date().toISOString() });
  }
  const tout = [...vus.values()];
  for (let i = 0; i < tout.length; i += 500) await sbEcrire('POST', 'etiquettes_fba?on_conflict=user_id,sku', tout.slice(i, i + 500), 'resolution=merge-duplicates,return=minimal');
  return tout.length;
}

// Récupère les rapports prêts, ajoute les envois, et met le tout en attente pour Stock Radar
async function collecter(token: string) {
  const depuis = new Date(Date.now() - 6 * 36e5).toISOString();
  const lignes = await sbTout(`synchro_attente?select=id,rapports,erreur,created_at&user_id=eq.${compte().user}&etat=eq.demande&order=created_at.asc`);
  const res: any[] = [], serveurActif = await importServeurActif();
  for (const l of lignes) {
    if (l.created_at < depuis) { await sbEcrire('PATCH', `synchro_attente?id=eq.${l.id}`, { etat: 'abandonne', erreur: (l.erreur ? l.erreur + ' ; ' : '') + 'rapports jamais prêts' }); continue; }
    const donnees: any = {}, erreurs: string[] = l.erreur ? [l.erreur] : [];
    let enCours = false;
    for (const [k, cle] of [['cmd', 'commandes'], ['inv', 'inventaire'], ['remb', 'remboursements'], ['plan', 'planning']] as const) {
      const id = l.rapports?.[k]; if (!id) continue;
      const r = await lireRapport(token, id);
      if (r.etat === 'DONE') {
        donnees[cle] = k === 'cmd' ? sansAdresses(r.texte!) : k === 'plan' ? planningCompact(r.texte!) : r.texte;
        if (k === 'cmd' && !l.rapports?.annul) { try { await importBlanc(r.texte!); } catch (e) { console.warn('import à blanc :', (e as Error).message); } }
        // Le résultat est gardé avec la synchro : sans « ok », l'application enregistre elle-même ces ventes à sa prochaine ouverture
        if (k === 'cmd' && !l.rapports?.annul && serveurActif) { try { donnees.serveur = await importReel(token, r.texte!); } catch (e) { donnees.serveur = { ok: false, erreurs: [(e as Error).message] }; } }
        if (k === 'inv') { try { await enregistrerEtiquettes(r.texte!); } catch (e) { erreurs.push('étiquettes : ' + (e as Error).message); } }
      }
      // Les rapports remboursements et planification sont parfois longs : passé 20 minutes, on ne les attend plus
      else if (r.etat === 'IN_QUEUE' || r.etat === 'IN_PROGRESS') { if ((k !== 'remb' && k !== 'plan') || Date.now() - new Date(l.created_at).getTime() < 20 * 60e3) enCours = true; else erreurs.push(`${cle} : rapport pas encore prêt, repris à la prochaine synchro`); }
      else erreurs.push(`${cle} : rapport ${r.etat === 'FATAL' ? 'refusé par Amazon (trop rapproché du précédent ?)' : r.etat}`);
    }
    if (enCours) { res.push({ id: l.id, etat: 'pas encore prêt' }); continue; }
    if (l.rapports?.leger) {            // synchro rapide : les commandes seulement
      if (l.rapports?.annul) donnees.annulSeule = true;   // rattrapage : seulement retirer les commandes annulées
      if (erreurs.length) donnees.erreurs = erreurs;
      await sbEcrire('PATCH', `synchro_attente?id=eq.${l.id}`, { etat: 'pret', donnees, erreur: erreurs.join(' ; '), ...(donnees.serveur?.ok && !l.rapports?.plan ? { applique_at: new Date().toISOString() } : {}) });
      res.push({ id: l.id, etat: 'pret', commandes: !!donnees.commandes, rapide: true, serveur: donnees.serveur, erreurs });
      continue;
    }
    // Un envoi déjà clôturé des deux côtés ne bouge plus : inutile de relire son contenu
    const clos = new Set((await sbTout(`envois_fba?select=shipment_id&user_id=eq.${compte().user}&statut=eq.CLOSED`)).map((x: any) => x.shipment_id));
    try { donnees.envois = (await lireEnvois(token, (e) => !(e.ShipmentStatus === 'CLOSED' && clos.has(e.ShipmentId)))).map(versStockRadar); } catch (e) { erreurs.push('envois : ' + (e as Error).message); }
    try { donnees.frais = await fraisReels(token); } catch (e) { erreurs.push('frais : ' + (e as Error).message); }
    if (erreurs.length) donnees.erreurs = erreurs;
    await sbEcrire('PATCH', `synchro_attente?id=eq.${l.id}`, { etat: 'pret', donnees, erreur: erreurs.join(' ; ') });
    res.push({ id: l.id, etat: 'pret', commandes: !!donnees.commandes, inventaire: !!donnees.inventaire, remboursements: !!donnees.remboursements, envois: donnees.envois?.length || 0, frais: donnees.frais?.length || 0, erreurs });
  }
  try { await comparerImportBlanc(); } catch (e) { console.warn('comparaison à blanc :', (e as Error).message); }
  return res;
}

// Identifiants vendeur d'Amazon lui-même (FR, DE, IT, ES, UK)
const AMAZON_IDS = new Set(['A1X6FK5RDHNB96', 'A3JWKAKR8XB7XF', 'A11IL2PNWYJU7H', 'A1AT7YVPFBWXBL', 'A3P5ROKL5A1OLE']);
// ───────── Suivi des offres (Buy Box) et des fiches (titre, image), par lots de 60 ASIN ─────────
// Les ASIN encore en stock sont relevés à tour de rôle (les plus anciens relevés d'abord).
// L'historique n'enregistre qu'un changement (Buy Box, prix) et garde 90 jours.
async function suiviOffres(token: string, taille = 60) {
  const prods = await sbTout(`produits?select=asin,qte_fba,qte_fbm,vendu&user_id=eq.${compte().user}&vendu=eq.false`);
  const asins = [...new Set(prods.filter((p: any) => /^B0[A-Z0-9]{8}$/.test(String(p.asin || '').toUpperCase()) && ((p.qte_fba || 0) + (p.qte_fbm || 0)) > 0).map((p: any) => String(p.asin).toUpperCase()))];
  const connus = await sbTout(`offres_amazon?select=asin,maj,buybox_prix,buybox_moi,mon_prix,nb_offres&user_id=eq.${compte().user}&marketplace=eq.${FR}`);
  const parAsin = new Map(connus.map((x: any) => [x.asin, x]));
  const lot = asins.sort((a, b) => String(parAsin.get(a)?.maj || '').localeCompare(String(parAsin.get(b)?.maj || ''))).slice(0, taille);
  const offres: any[] = [], histo: any[] = [], erreurs: string[] = [];
  // 1. Offres : 20 ASIN par appel, un appel toutes les 10 secondes au plus
  const brut: any[] = [];
  const monPrix = new Map<string, number>();
  for (let i = 0; i < lot.length; i += 20) {
    const tranche = lot.slice(i, i + 20);
    // Mon prix (getPricing : les offres du vendeur lui-même)
    try {
      const mp = await sp(token, `/products/pricing/v0/price?MarketplaceId=${FR}&ItemType=Asin&Asins=${tranche.join(',')}`);
      for (const x of mp.payload || []) {
        const o = (x.Product?.Offers || [])[0];
        const v = o?.BuyingPrice?.LandedPrice?.Amount ?? o?.BuyingPrice?.ListingPrice?.Amount;
        if (x.ASIN && v != null) monPrix.set(x.ASIN, v);
      }
    } catch (e) { erreurs.push('mon prix : ' + (e as Error).message); }
    const requetes = tranche.map(a => ({ uri: `/products/pricing/v0/items/${a}/offers`, method: 'GET', MarketplaceId: FR, ItemCondition: 'New', CustomerType: 'Consumer' }));
    try {
      const j = await sp(token, '/batches/products/pricing/v0/itemOffers', { method: 'POST', body: JSON.stringify({ requests: requetes }) });
      for (const rep of j.responses || []) { const p = rep?.body?.payload; if (p?.ASIN) brut.push(p); }
    } catch (e) { erreurs.push('offres : ' + (e as Error).message); }
    if (i + 20 < lot.length) await pause(10500);
  }
  // Mon identifiant vendeur : l'offre au même prix que le mien qui revient le plus souvent (ou le drapeau MyOffer)
  const prix = (o: any) => (o?.ListingPrice?.Amount || 0) + (o?.Shipping?.Amount || 0);
  const votes = new Map<string, number>();
  for (const p of brut) for (const o of p.Offers || []) {
    if (o.MyOffer) votes.set(o.SellerId, (votes.get(o.SellerId) || 0) + 100);
    const m = monPrix.get(p.ASIN);
    if (m != null && o.SellerId && Math.abs(prix(o) - m) < 0.011) votes.set(o.SellerId, (votes.get(o.SellerId) || 0) + 1);
  }
  const monId = [...votes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
  {
      for (const p of brut) {
        const of = p.Offers || [];
        // Amazon peut marquer plusieurs offres gagnantes (Buy Box partagée) : la mienne passe en premier
        const bb = of.find((o: any) => o.IsBuyBoxWinner && (o.MyOffer || (monId && o.SellerId === monId))) || of.find((o: any) => o.IsBuyBoxWinner);
        const moiOffre = of.find((o: any) => o.MyOffer || (monId && o.SellerId === monId));
        const moi = moiOffre || (monPrix.has(p.ASIN) ? { ListingPrice: { Amount: monPrix.get(p.ASIN) } } : null);
        const fba = of.filter((o: any) => o.IsFulfilledByAmazon), fbm = of.filter((o: any) => !o.IsFulfilledByAmazon && !(o.MyOffer || (monId && o.SellerId === monId)));
        const nb = (p.Summary?.NumberOfOffers || []).reduce((s: number, x: any) => s + (x.OfferCount || 0), 0) || of.length;
        const bbPrix = bb ? prix(bb) : ((p.Summary?.BuyBoxPrices || [])[0]?.LandedPrice?.Amount ?? null);
        const ligne = { user_id: compte().user, asin: p.ASIN, marketplace: FR, maj: new Date().toISOString(), buybox_prix: bbPrix, buybox_moi: bb ? !!(bb.MyOffer || (monId && bb.SellerId === monId)) : false, buybox_fba: bb ? !!bb.IsFulfilledByAmazon : null, mon_prix: moi ? prix(moi) : null, nb_offres: nb, nb_fba: fba.length, prix_min_fba: fba.length ? Math.min(...fba.map(prix)) : null, prix_min: of.length ? Math.min(...of.map(prix)) : null,
          buybox_vendeur: bb?.SellerId || null, prix_min_fbm: fbm.length ? Math.min(...fbm.map(prix)) : null, amazon_present: of.some((o: any) => AMAZON_IDS.has(o.SellerId)),
          // Détail compact des offres pour le repricer : vendeur, prix, FBA, Buy Box, avis, pays d'expédition, la mienne
          offres_detail: of.slice(0, 12).map((o: any) => ({ v: o.SellerId || '', p: Math.round(prix(o) * 100) / 100, f: !!o.IsFulfilledByAmazon, bb: !!o.IsBuyBoxWinner, n: o.SellerFeedbackRating?.SellerPositiveFeedbackRating ?? null, a: o.SellerFeedbackRating?.FeedbackCount ?? null, c: o.ShipsFrom?.Country || '', m: !!(o.MyOffer || (monId && o.SellerId === monId)) })) };
        offres.push(ligne);
        const av: any = parAsin.get(p.ASIN);
        if (!av || av.buybox_moi !== ligne.buybox_moi || Number(av.buybox_prix) !== Number(ligne.buybox_prix) || Number(av.mon_prix) !== Number(ligne.mon_prix))
          histo.push({ user_id: compte().user, asin: p.ASIN, marketplace: FR, buybox_prix: ligne.buybox_prix, buybox_moi: ligne.buybox_moi, mon_prix: ligne.mon_prix, nb_offres: nb });
      }
  }
  if (offres.length) await sbEcrire('POST', 'offres_amazon?on_conflict=user_id,asin,marketplace', offres, 'resolution=merge-duplicates,return=minimal');
  if (histo.length) await sbEcrire('POST', 'offres_historique', histo, 'return=minimal');
  // 2. Fiches : titre et image principale (2 appels par seconde au plus)
  const fiches = await sbTout(`fiches_amazon?select=asin,titre,image&user_id=eq.${compte().user}&marketplace=eq.${FR}`);
  const ficheDe = new Map(fiches.map((x: any) => [x.asin, x]));
  const majFiches: any[] = [];
  let changements = 0;
  for (const a of lot) {
    try {
      const j = await sp(token, `/catalog/2022-04-01/items/${a}?marketplaceIds=${FR}&includedData=summaries,images`);
      const titre = (j.summaries || [])[0]?.itemName || '';
      const imgs = ((j.images || [])[0]?.images || []);
      // Amazon renvoie l'image principale en plusieurs tailles : on garde toujours la plus grande
      const principales = imgs.filter((x: any) => x.variant === 'MAIN').sort((a: any, b: any) => (b.width || 0) - (a.width || 0));
      const image = (principales[0] || imgs[0] || {}).link || '';
      const av: any = ficheDe.get(a);
      const ligne: any = { user_id: compte().user, asin: a, marketplace: FR, titre: titre || av?.titre || '', image: image || av?.image || '', maj: new Date().toISOString() };
      if (av && ((av.titre && titre && av.titre !== titre) || (av.image && image && av.image !== image))) {
        ligne.titre_precedent = av.titre; ligne.image_precedente = av.image; ligne.change_at = new Date().toISOString(); ligne.vu = false; changements++;
      }
      majFiches.push(ligne);
    } catch (e) { if (erreurs.length < 5) erreurs.push('fiche ' + a + ' : ' + (e as Error).message); }
    await pause(550);
  }
  // Les lignes sans changement ne touchent pas aux colonnes « précédent »
  const avec = majFiches.filter(x => x.change_at), sans = majFiches.filter(x => !x.change_at);
  if (avec.length) await sbEcrire('POST', 'fiches_amazon?on_conflict=user_id,asin,marketplace', avec, 'resolution=merge-duplicates,return=minimal');
  if (sans.length) await sbEcrire('POST', 'fiches_amazon?on_conflict=user_id,asin,marketplace', sans, 'resolution=merge-duplicates,return=minimal');
  // 3. Ménage : historique de plus de 90 jours
  await sbEcrire('DELETE', `offres_historique?user_id=eq.${compte().user}&releve_at=lt.${new Date(Date.now() - 90 * 864e5).toISOString()}`, undefined, 'return=minimal').catch(() => null);
  return { asins_suivis: asins.length, vendeur_identifie: !!monId, mes_prix: monPrix.size, releves: offres.length, changements_historique: histo.length, fiches: majFiches.length, fiches_modifiees: changements, erreurs };
}

// ───────── Images des produits (y compris vendus) : catalogue Amazon FR, sinon DE/IT/ES ─────────
// Seule l'adresse de l'image est gardée (hébergée par Amazon), rien n'est stocké chez Supabase.
// Un ASIN sans image est retenté au bout de 7 jours.
async function imagesManquantes(token: string, n = 30, force = false) {
  const prods = await sbTout(`produits?select=asin&user_id=eq.${compte().user}`);
  const asins = [...new Set(prods.map((p: any) => String(p.asin || '').trim().toUpperCase()).filter(a => /^B0[A-Z0-9]{8}$/.test(a)))];
  const fiches = await sbTout(`fiches_amazon?select=asin,titre,image,maj&user_id=eq.${compte().user}&marketplace=eq.${FR}`);
  const ficheDe = new Map(fiches.map((x: any) => [x.asin, x]));
  const ilYa7j = new Date(Date.now() - 7 * 864e5).toISOString();
  const manquants = asins.filter(a => { const f: any = ficheDe.get(a); return !f || (!f.image && (force || String(f.maj || '') < ilYa7j)); });
  const lot = manquants.slice(0, n);
  const lignes: any[] = [], erreurs: string[] = [];
  const marches = [FR, 'A1PA6795UKMFR9', 'APJ6JRA9NG5V4', 'A1RKKUPIHCS9HS'];
  for (const a of lot) {
    let titre = '', image = '', quota = false;
    // Un pays après l'autre (France d'abord) : Amazon refuse la demande groupée si l'ASIN manque dans un seul pays
    for (const m of marches) {
      try {
        const url = `/catalog/2022-04-01/items/${a}?marketplaceIds=${m}&includedData=summaries,images`;
        // Quota dépassé : on attend un peu et on retente une fois
        const j = await sp(token, url).catch(async (e) => { if (!/ 429 /.test((e as Error).message)) throw e; await pause(3000); return sp(token, url); });
        const imgs = ((j.images || [])[0]?.images || []);
        const principales = imgs.filter((x: any) => x.variant === 'MAIN').sort((x: any, y: any) => (y.width || 0) - (x.width || 0));
        image = (principales[0] || imgs[0] || {}).link || '';
        titre = titre || (j.summaries || [])[0]?.itemName || '';
      } catch (e) {
        const msg = (e as Error).message;
        if (/ 429 /.test(msg)) { quota = true; if (erreurs.length < 5) erreurs.push(a + ' : quota dépassé'); break; }
        if (!/ 404 /.test(msg) && erreurs.length < 5) erreurs.push(a + ' : ' + msg.slice(0, 120));
      }
      await pause(550);
      if (image) break;
    }
    if (quota) { await pause(1500); continue; }     // rien d'enregistré : retenté au prochain passage
    lignes.push({ user_id: compte().user, asin: a, marketplace: FR, titre: titre || '', image, maj: new Date().toISOString() });
  }
  // Une fiche déjà connue sans image ne reçoit que l'image et la date (le titre suivi reste intact)
  const nouvelles = lignes.filter(l => !ficheDe.has(l.asin)), connues = lignes.filter(l => ficheDe.has(l.asin));
  if (nouvelles.length) await sbEcrire('POST', 'fiches_amazon?on_conflict=user_id,asin,marketplace', nouvelles, 'resolution=merge-duplicates,return=minimal');
  for (const l of connues) await sbEcrire('PATCH', `fiches_amazon?user_id=eq.${compte().user}&marketplace=eq.${FR}&asin=eq.${l.asin}`, { image: l.image, maj: l.maj, ...((ficheDe.get(l.asin) as any)?.titre ? {} : { titre: l.titre }) }, 'return=minimal');
  return { asins: asins.length, manquants: manquants.length, traites: lot.length, avec_image: lignes.filter(l => l.image).length, restants: Math.max(0, manquants.length - lot.length), erreurs };
}

// ───────── Qui a le droit d'appeler : le compte lui-même, l'admin, ou le serveur ─────────
async function autorise(req: Request) {
  const jwt = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!jwt) return false;
  if (jwt === SB_KEY) return true;
  // Tâches planifiées de Supabase : clé tirée au hasard, gardée dans le coffre (vault)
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
  const a = await sbTout(`app_admins?select=user_id&user_id=eq.${u.id}`).catch(() => []);
  return a.length > 0;
}

const CORS = { 'Access-Control-Allow-Origin': 'https://allibo84.github.io', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' };
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o, null, 2), { status, headers: { 'Content-Type': 'application/json', ...CORS } });

Deno.serve((req) => {
  const nom = new URL(req.url).searchParams.get('compte') || 'ab84';
  const c = COMPTES[nom];
  if (!c) return json({ erreur: 'compte inconnu' }, 400);
  return ctxCompte.run({ ...c, nom }, () => traiter(req));
});
async function traiter(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (!(await autorise(req))) return json({ erreur: 'non autorisé' }, 401);
  const u = new URL(req.url);
  const action = u.searchParams.get('action') || 'demander';
  try {
    const token = await jetonAcces();
    if (action === 'demander') {
      const debut = new Date(Date.now() - 3 * 864e5).toISOString();
      const inv = await demanderRapport(token, 'GET_FBA_MYI_UNSUPPRESSED_INVENTORY_DATA', [FR]);
      const cmd = await demanderRapport(token, 'GET_FLAT_FILE_ALL_ORDERS_DATA_BY_ORDER_DATE_GENERAL', MARCHES_EU, debut);
      return json({ inv, cmd });
    }
    if (action === 'lire') {
      const res: any = {};
      for (const [k, f] of [['inv', comparerInventaire], ['cmd', comparerCommandes]] as const) {
        const id = u.searchParams.get(k); if (!id) continue;
        const r = await lireRapport(token, id);
        res[k] = r.etat !== 'DONE' ? { etat: r.etat } : await (f as any)(r.texte);
      }
      return json(res);
    }
    if (action === 'envois') return json(await comparerEnvois(token));
    if (action === 'import_blanc') return json(await comparerImportBlanc());
    if (action === 'import_blanc_essai') {   // rejoue le dernier rapport complet des commandes, sans rien écrire
      const l = (await sbTout(`synchro_attente?select=id,donnees&user_id=eq.${compte().user}&donnees->>commandes=not.is.null&order=id.desc&limit=4`)).sort((a: any, b: any) => (b.donnees?.commandes?.length || 0) - (a.donnees?.commandes?.length || 0))[0];
      if (!l) return json({ erreur: 'aucun rapport de commandes disponible' });
      return json({ synchro: l.id, ...(await importBlanc(l.donnees.commandes, true)) });
    }
    if (action === 'import_serveur_essai') {   // ce que le serveur enregistrerait maintenant, sans rien écrire
      const l = (await sbTout(`synchro_attente?select=id,created_at,donnees&user_id=eq.${compte().user}&donnees->>commandes=not.is.null&donnees->>inventaire=not.is.null&order=id.desc&limit=1`))[0];
      if (!l) return json({ erreur: 'aucun rapport de commandes disponible' });
      return json({ synchro: l.id, du: l.created_at, ...(await importReel(token, l.donnees.commandes, true)) });
    }
    if (action === 'demander_auto') return json(await demanderAuto(token));
    if (action === 'demander_commandes') return json(await demanderAuto(token, false, Math.min(10, Math.max(1, parseInt(u.searchParams.get('jours') || '1') || 1))));
    if (action === 'suivi_offres') {
      const r: any = await suiviOffres(token, Math.min(60, parseInt(u.searchParams.get('n') || '60') || 60));
      try { r.images = await imagesManquantes(token, 25); } catch (e) { r.images = { erreur: (e as Error).message }; }
      return json(r);
    }
    if (action === 'images') return json(await imagesManquantes(token, Math.min(180, parseInt(u.searchParams.get('n') || '150') || 150), u.searchParams.get('force') === '1'));
    if (action === 'demander_planning') {
      const rapports: Record<string, string> = { plan: await demanderRapport(token, 'GET_FBA_INVENTORY_PLANNING_DATA', [FR]), leger: '1' };
      const [l] = await sbEcrire('POST', 'synchro_attente', [{ user_id: compte().user, etat: 'demande', rapports, erreur: '' }]);
      return json({ id: l.id, rapports });
    }
    if (action === 'collecter') return json(await collecter(token));
    if (action === 'annulations_historique') {   // commandes des N derniers jours, par tranches de 30 jours, pour retirer les ventes annulées depuis
      const jours = Math.min(180, Math.max(1, parseInt(u.searchParams.get('jours') || '90') || 90));
      const ids: any[] = [];
      for (let fin = Date.now(), reste = jours; reste > 0; reste -= 30, fin -= 30 * 864e5) {
        const debut = new Date(fin - Math.min(30, reste) * 864e5).toISOString();
        const cmd = await demanderRapport(token, 'GET_FLAT_FILE_ALL_ORDERS_DATA_BY_ORDER_DATE_GENERAL', MARCHES_EU, debut, new Date(fin).toISOString());
        const [l] = await sbEcrire('POST', 'synchro_attente', [{ user_id: compte().user, etat: 'demande', rapports: { cmd, leger: '1', annul: '1' }, erreur: '' }]);
        ids.push({ id: l.id, debut, cmd });
        await pause(2000);
      }
      return json({ demandes: ids });
    }
    if (action === 'etiquettes') {          // codes FNSKU depuis le dernier inventaire FBA reçu
      const [l] = await sbTout(`synchro_attente?select=donnees->>inventaire&user_id=eq.${compte().user}&donnees->>inventaire=not.is.null&order=created_at.desc&limit=1`);
      const t = l && (l.inventaire || Object.values(l)[0]);
      return json({ etiquettes: t ? await enregistrerEtiquettes(String(t)) : 0 });
    }
    if (action === 'synchro') {          // test à la main : demande, puis attend que les rapports soient prêts (1 min au plus)
      const d = await demanderAuto(token);
      for (let i = 0; i < 5; i++) {
        await pause(12000);
        const c = await collecter(token);
        if (c.some((x: any) => x.id === d.id && x.etat === 'pret')) return json({ demande: d, collecte: c });
      }
      return json({ demande: d, collecte: 'pas encore prêt : la prochaine collecte le récupérera' });
    }
    if (action === 'finances') return json(await resumerFinances(token));
    if (action === 'estimer_frais') {
      const corps = req.method === 'POST' ? await req.json().catch(() => ({})) : {};
      return json({ estimations: await estimerFrais(token, corps.articles || []) });
    }
    if (action === 'frais_rattrapage') {   // frais réels des 30 derniers jours, mis en attente pour Stock Radar
      const frais = await fraisReels(token, Math.min(30, parseInt(u.searchParams.get('jours') || '30') || 30));
      const [ligne] = await sbEcrire('POST', 'synchro_attente', [{ user_id: compte().user, etat: 'pret', rapports: {}, donnees: { frais }, erreur: '' }]);
      return json({ id: ligne.id, frais: frais.length });
    }
    return json({ erreur: 'action inconnue' }, 400);
  } catch (e) {
    return json({ erreur: (e as Error).message }, 500);
  }
}
