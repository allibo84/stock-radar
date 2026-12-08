// ═══════════════════════════════════════════════════════════════════
// STOCK RADAR — Synchro Amazon par l'API SP-API (côté serveur)
// Phase « à blanc » : lit Amazon et Stock Radar, compare, N'ÉCRIT RIEN.
//   ?action=demander  → demande à Amazon les rapports inventaire FBA + commandes 3 jours
//   ?action=lire&inv=ID&cmd=ID → si prêts, les télécharge et renvoie la comparaison
// Ne renvoie jamais de jeton, de clé ni de données d'acheteur.
// ═══════════════════════════════════════════════════════════════════
const API = 'https://sellingpartnerapi-eu.amazon.com';
const SB_URL = Deno.env.get('SUPABASE_URL')!;
const SB_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const USER_AB84 = '868f9ca7-0e6f-42dd-9bf6-9fb23af458bf';
const FR = 'A13V1IB3VIYZZH';
const MARCHES_EU = [FR, 'A1PA6795UKMFR9', 'A1RKKUPIHCS9HS', 'APJ6JRA9NG5V4', 'A1805IZSGTT6HS', 'AMEN7PMS3EDWL', 'A1C3SOZRARQ6R3', 'A2NODRKZP88ZB9', 'A28R8C7NBKEWEA', 'A1F83G8C2ARO7P'];

const env = (k: string) => (Deno.env.get(k) || '').trim();

async function jetonAcces(): Promise<string> {
  const r = await fetch('https://api.amazon.com/auth/o2/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: env('SPAPI_AB84_REFRESH_TOKEN'), client_id: env('SPAPI_AB84_CLIENT_ID'), client_secret: env('SPAPI_AB84_CLIENT_SECRET') }),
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

async function demanderRapport(token: string, type: string, marches: string[], debut?: string) {
  const body: any = { reportType: type, marketplaceIds: marches };
  if (debut) body.dataStartTime = debut;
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
  let texte = new TextDecoder('utf-8').decode(buf);
  if (texte.includes('�')) texte = new TextDecoder('windows-1252').decode(buf);
  return { etat: 'DONE', texte };
}

function tableau(texte: string) {
  const L = texte.replace(/^﻿/, '').split(/\r?\n/).filter(l => l.trim());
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

  const produits = await sbTout(`produits?select=id,asin,ean,qte_fba,vendu&user_id=eq.${USER_AB84}`);
  const alias = await sbTout(`alias_produits?select=code,ean&user_id=eq.${USER_AB84}`).catch(() => []);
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
    fba_chez_sr_absent_amazon: horsAmazon.length,
  };
}

// ───────── Comparaison des commandes (3 derniers jours, tous pays) ─────────
async function comparerCommandes(texte: string) {
  const { lignes } = tableau(texte);
  const depuis = new Date(Date.now() - 10 * 864e5).toISOString().slice(0, 10);
  const ventes = await sbTout(`ventes?select=amazon_order_id&user_id=eq.${USER_AB84}&date_vente=gte.${depuis}&amazon_order_id=neq.`);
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

Deno.serve(async (req) => {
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
    return json({ erreur: 'action inconnue' }, 400);
  } catch (e) {
    return json({ erreur: (e as Error).message }, 500);
  }
});

const json = (o: unknown, status = 200) => new Response(JSON.stringify(o, null, 2), { status, headers: { 'Content-Type': 'application/json' } });
