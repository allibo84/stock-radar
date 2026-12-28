// ═══════════════════════════════════════════════════════════════════
// STOCK RADAR — Repricer France
//  · Interrupteur par compte, désactivé d'office : tant qu'il est coupé, rien n'est changé sur Amazon (simulation)
//  · Activé : le serveur applique les règles toutes les 30 minutes (spapi-plus ?action=repricer), jamais sous le plancher
//  · Le plancher et le maximum de chaque produit sont calculés ici (même calcul du bénéfice que le reste de Stock Radar)
//    et rangés dans repricer_produits, où le serveur les lit
//  · Règles créées par l'utilisateur : s'aligner sur la Buy Box ou passer X € en dessous,
//    minimum (ROI % ou profit €), maximum (ROI %, profit €, Buy Box moyenne 90 j ou prix fixe)
//  · Une règle par produit et par pays (sinon la règle par défaut)
//  · Prix proposé = Buy Box concurrente encadrée par le plancher et le plafond de la règle
// ═══════════════════════════════════════════════════════════════════

const REP_FR = 'A13V1IB3VIYZZH';
let repRegles = [], repProduits = new Map(), repFiltre = 'changer', repRecherche = '', repCoches = new Set(), repCharge = false;
let repBb90 = new Map();   // asin → { prix, source }
let repReglage = null, repJournal = [], repChargeUid = null;

async function loadRepricer() {
    if (typeof chargerBaremeAmazon === 'function') await chargerBaremeAmazon();
    const uid = typeof getUserFilter === 'function' ? getUserFilter() : null;
    let q1 = sb.from('repricer_regles').select('*').order('par_defaut', { ascending: false }).order('created_at');
    let q2 = sb.from('repricer_produits').select('*');
    if (uid) { q1 = q1.eq('user_id', uid); q2 = q2.eq('user_id', uid); }
    const uidEff = typeof getEffectiveUserId === 'function' ? getEffectiveUserId() : null;
    let q3 = sb.from('repricer_reglages').select('*'), q4 = sb.from('repricer_journal').select('*').order('created_at', { ascending: false }).limit(40);
    if (uidEff) { q3 = q3.eq('user_id', uidEff); q4 = q4.eq('user_id', uidEff); }
    const [r1, r2, r3, r4] = await Promise.all([q1, q2, q3, q4]);
    if (r1.error) { console.warn('Repricer :', r1.error.message); return; }
    repRegles = r1.data || [];
    repProduits = new Map((r2.data || []).map(x => [x.asin + '|' + x.marketplace, x]));
    repReglage = (r3.data || [])[0] || null;
    await chargerStatsJour().catch(() => null);
    if (typeof chargerPlanning === 'function' && (typeof planningFba === 'undefined' || planningFba === null)) await chargerPlanning().catch(() => null);
    repJournal = r4.data || [];
    await chargerBb90();
    repCharge = true;
    repChargeUid = typeof getEffectiveUserId === 'function' ? getEffectiveUserId() : null;
    majBadgeRepricer();
}

// Buy Box moyenne 90 jours : Keepa quand il a été relevé, sinon notre propre historique des offres, sinon la Buy Box du moment
async function chargerBb90() {
    repBb90 = new Map();
    const uid = typeof getUserFilter === 'function' ? getUserFilter() : null;
    const depuis = new Date(Date.now() - 90 * 864e5).toISOString();
    const somme = new Map();
    for (let de = 0; de < 50000; de += 1000) {
        let q = sb.from('offres_historique').select('asin,buybox_prix').eq('marketplace', REP_FR).gte('releve_at', depuis).not('buybox_prix', 'is', null).range(de, de + 999);
        if (uid) q = q.eq('user_id', uid);
        const { data, error } = await q;
        if (error || !data) break;
        data.forEach(x => { const s = somme.get(x.asin) || { t: 0, n: 0 }; s.t += Number(x.buybox_prix) || 0; s.n++; somme.set(x.asin, s); });
        if (data.length < 1000) break;
    }
    somme.forEach((s, a) => { if (s.n) repBb90.set(a, { prix: s.t / s.n, source: s.n >= 20 ? 'historique' : 'historique court' }); });
    // Keepa (rapports_plus 'keepa_stock' : { asin: { bb90 } }), prioritaire quand il existe
    const k = typeof rapportsPlus !== 'undefined' ? rapportsPlus.keepa_stock?.donnees : null;
    if (k) Object.entries(k).forEach(([a, v]) => { if (v && v.bb90 > 0) repBb90.set(a, { prix: v.bb90, source: 'Keepa' }); });
}

const regleDefaut = () => repRegles.find(r => r.par_defaut) || repRegles[0] || null;
const regleDe = (asin) => { const x = repProduits.get(asin + '|' + REP_FR); return (x && repRegles.find(r => r.id === x.regle_id)) || regleDefaut(); };

// Bénéfice à un prix donné : profit(p) = a·p − b (mêmes frais et TVA que le reste de Stock Radar)
function modeleProfit(produit, asin) {
    const cout = produit ? (produit.prix_achat || 0) : 0;
    if (!(cout > 0)) return null;
    if (typeof calculerHistoFrais === 'function' && !estimFraisHisto) calculerHistoFrais();
    const h = produit && estimFraisHisto ? estimFraisHisto.get(produit.id) : null;
    let comm = 0.15, fbaU = 3.5;
    const bar = estimFraisApi.get(String(asin).toUpperCase() + '|amazon.fr');
    // Barème Amazon relevé par le serveur : frais exacts du moment, avant l'historique des ventes
    if (typeof baremeFrais === 'function' && baremeFrais(bar) && bar.prix > 0) { comm = Math.max(0, bar.total - bar.fba) / bar.prix; fbaU = bar.fba; }
    else if (h && h.qteF > 0) ({ comm, fbaU } = modeleFrais(h));
    else { const e = estimFraisApi.get(String(asin).toUpperCase() + '|amazon.fr'); if (e && e.prix > 0) { comm = Math.max(0, e.total - e.fba) / e.prix; fbaU = e.fba; } else if (estimFraisGlobal) ({ comm, fbaU } = modeleFrais(estimFraisGlobal)); }
    const tvaOn = typeof tvaDansBenefice === 'function' && tvaDansBenefice();
    if (tvaOn && typeof tvaFraisRecuperable === 'function' && tvaFraisRecuperable()) { comm /= 1.2; fbaU /= 1.2; }
    const t = tvaOn ? (typeof tauxTva === 'function' ? tauxTva('FR') : 20) / 100 : 0, ta = tvaOn ? tauxTvaAchat() / 100 : 0;
    const a = 1 - comm - t / (1 + t), b = cout + fbaU - cout * ta / (1 + ta);
    if (a <= 0.05) return null;
    return { cout, a, b, profit: (p) => a * p - b, prixPour: (profit) => (profit + b) / a };
}

const arr2 = (x) => Math.round(x * 100) / 100;
const REP_AMAZON = new Set(['A1X6FK5RDHNB96', 'A3JWKAKR8XB7XF', 'A11IL2PNWYJU7H', 'A1AT7YVPFBWXBL', 'A3P5ROKL5A1OLE']);
// Prix qui donne un ROI, un profit ou une marge voulus
function prixPourObjectif(m, type, val) {
    if (type === 'roi') return m.prixPour(m.cout * val / 100);
    if (type === 'marge') { const t = val / 100; return m.a > t ? m.b / (m.a - t) : null; }
    return m.prixPour(val);
}
const LIB_OBJ = { roi: (v) => `ROI ${v} %`, profit: (v) => `profit ${fmtEur(v || 0)}`, marge: (v) => `marge ${v} %` };
function bornesRegle(regle, m, asin) {
    const plancher = arr2(prixPourObjectif(m, regle.min_type, Number(regle.min_val) || 0) || 0);
    let plafond = null, source = '';
    const vmax = Number(regle.max_val);
    if (['roi', 'profit', 'marge'].includes(regle.max_type) && vmax > 0) { plafond = prixPourObjectif(m, regle.max_type, vmax); source = LIB_OBJ[regle.max_type](vmax); }
    else if (regle.max_type === 'fixe') { const pm = repProduits.get(asin + '|' + REP_FR)?.prix_max || vmax; if (pm > 0) { plafond = pm; source = 'prix fixe'; } }
    else if (regle.max_type === 'bb90') { const b = repBb90.get(asin); if (b) { plafond = b.prix; source = `Buy Box moy. (${b.source})`; } }
    if (!(plafond > 0)) { plafond = null; source = source || 'pas de maximum connu'; }
    const alerte = plafond != null && plafond < plancher - 0.005;
    if (alerte) { plafond = plancher; source += ' · ⚠ maximum sous le plancher'; }
    return { plancher, plafond: plafond != null ? arr2(plafond) : null, source, alerte };
}

// ───────── Automatisations : la règle réellement appliquée ─────────
// Sans vente depuis X jours, stock tombé à X unités, stock plus vieux que X jours → le produit passe sur une autre règle
let repVentesAsin = null, repV30 = null;
function derniereVenteParAsin() {
    if (repVentesAsin) return repVentesAsin;
    const asinDe = new Map(products.map(p => [p.id, String(p.asin || '').toUpperCase()]));
    repVentesAsin = new Map();
    (typeof ventes !== 'undefined' ? ventes : []).forEach(v => { const a = asinDe.get(v.produit_id); if (!a) return; const d = new Date(v.date_vente || v.created_at).getTime(); if (d > (repVentesAsin.get(a) || 0)) repVentesAsin.set(a, d); });
    return repVentesAsin;
}
// Rapport d'ancienneté FBA (chargé par app-offres.js) : unités par tranche d'âge et jours de stock, par ASIN
let repPlanning = null;
function planningAsin(asin) {
    if (!repPlanning) {
        repPlanning = new Map();
        const n = (o, k) => parseInt(o[k]) || 0, col = (o, re) => Object.keys(o).filter(k => re.test(k)).reduce((s, k) => s + n(o, k), 0);
        (typeof planningFba !== 'undefined' && planningFba ? planningFba : []).forEach(o => {
            const a = String(o.asin || '').toUpperCase(); if (!a) return;
            const x = repPlanning.get(a) || { t: [0, 0, 0, 0, 0], jours: null };
            [/^inv-age-0-to-90/, /^inv-age-91-to-180/, /^inv-age-181-to-270/, /^inv-age-271-to-365/, /^inv-age-365-plus/].forEach((re, i) => x.t[i] += col(o, re));
            const j = parseFloat(String(o['days-of-supply'] || '').replace(',', '.'));
            if (isFinite(j)) x.jours = Math.max(x.jours || 0, Math.round(j));
            repPlanning.set(a, x);
        });
    }
    const x = repPlanning.get(asin);
    if (!x) return null;
    // Unités dont la tranche d'âge dépasse X jours (tranches Amazon : 90, 180, 270, 365)
    const fins = [90, 180, 270, 365, Infinity];
    return { jours: x.jours, vieux: (X) => x.t.reduce((s, q, i) => s + (fins[i] > X ? q : 0), 0) };
}
function regleEffective(asin, g) {
    let r = regleDe(asin), raison = '';
    const jours = (t) => (Date.now() - t) / 864e5;
    const cartes = products.filter(p => !p.vendu && String(p.asin || '').toUpperCase() === asin);
    const recu = Math.max(0, ...cartes.map(p => new Date(p.date_ajout || 0).getTime()));
    const plusVieux = Math.min(...cartes.map(p => new Date(p.date_ajout || Date.now()).getTime()));
    const derVente = derniereVenteParAsin().get(asin) || 0;
    const plan = planningAsin(asin);
    for (let i = 0; i < 3 && r; i++) {
        let suivante = null, pourquoi = '';
        if (r.auto_stock_bas != null && r.auto_stock_regle && g.stock <= Number(r.auto_stock_bas)) { suivante = r.auto_stock_regle; pourquoi = `stock à ${g.stock} unité(s)`; }
        else if (r.auto_sans_vente_jours > 0 && r.auto_sans_vente_regle && jours(Math.max(derVente, recu)) >= r.auto_sans_vente_jours) { suivante = r.auto_sans_vente_regle; pourquoi = `aucune vente depuis ${Math.floor(jours(Math.max(derVente, recu)))} j`; }
        else if (r.auto_age_jours > 0 && r.auto_age_regle && isFinite(plusVieux) && jours(plusVieux) >= r.auto_age_jours) { suivante = r.auto_age_regle; pourquoi = `stock de ${Math.floor(jours(plusVieux))} j`; }
        else if (r.auto_vieux_jours > 0 && r.auto_vieux_regle && plan && plan.vieux(r.auto_vieux_jours) > 0) { suivante = r.auto_vieux_regle; pourquoi = `${plan.vieux(r.auto_vieux_jours)} unité(s) de plus de ${r.auto_vieux_jours} j chez Amazon`; }
        else if (r.auto_jours_stock > 0 && r.auto_jours_stock_regle && plan && plan.jours != null && plan.jours > r.auto_jours_stock) { suivante = r.auto_jours_stock_regle; pourquoi = `${plan.jours} jours de stock selon Amazon`; }
        const n = suivante && repRegles.find(x => x.id === suivante);
        if (!n || n.id === r.id) break;
        raison = (raison ? raison + ' puis ' : '') + `${pourquoi} → « ${n.nom} »`;
        r = n;
    }
    return { regle: r, auto: raison ? r : null, raisonAuto: raison };
}

// ───────── Décision (même logique que le serveur, spapi-plus) ─────────
function dansLaNuitRep(r) {
    if (!r.nuit_active) return false;
    const h = parseInt(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: 'Europe/Paris' }).format(new Date()), 10);
    const d = Number(r.nuit_debut) || 0, f = Number(r.nuit_fin) || 0;
    return d === f ? false : d < f ? h >= d && h < f : h >= d || h < f;
}
// Copie conforme du serveur (spapi-plus) : mêmes concurrents retenus, même anti-guerre, même vitesse de vente
const REP_EUROPE = new Set(['FR', 'DE', 'IT', 'ES', 'NL', 'BE', 'LU', 'AT', 'PL', 'SE', 'DK', 'FI', 'IE', 'PT', 'CZ', 'SK', 'SI', 'HU', 'RO', 'BG', 'GR', 'HR', 'EE', 'LV', 'LT', 'CY', 'MT', 'GB', 'UK', 'CH', 'NO']);
// Concurrents retenus par la règle (détail des offres) : null si le détail n'est pas encore relevé
function concurrentsRetenusRep(o, r, guerre) {
  const det = Array.isArray(o.offres_detail) ? o.offres_detail : null;
  if (!det) return null;
  const exclus = new Set(String(r.vendeurs_exclus || '').toUpperCase().split(/[\s,;]+/).filter(Boolean));
  return det.filter((x) => !x.m && x.v && !exclus.has(x.v) && !(guerre && guerre.has(x.v))
    && (x.f || r.face_fbm === 'suivre')
    && !(REP_AMAZON.has(x.v) && r.face_amazon === 'laisser')
    && !(Number(r.avis_min_pct) > 0 && Number(x.a) > 0 && !REP_AMAZON.has(x.v) && x.n < Number(r.avis_min_pct))
    && !(r.hors_europe === 'ignorer' && x.c && !REP_EUROPE.has(String(x.c).toUpperCase())));
}
// Vendeurs en guerre des prix : au moins N baisses sur les X dernières heures
function vendeursEnGuerreRep(r, suivi) {
  const g = new Set();
  if (!r.anti_guerre || !suivi) return g;
  const depuis = Date.now() - (Number(r.anti_guerre_heures) || 24) * 36e5, n = Number(r.anti_guerre_baisses) || 3;
  for (const [v, x] of Object.entries(suivi)) if ((x.b || []).filter((t) => t >= depuis).length >= n) g.add(v);
  return g;
}
function deciderPrixSrv(o, r, plancher, plafond, opt = {}) {
  const mon = Number(o.mon_prix) || null, bb = Number(o.buybox_prix) || null;
  const ecart = Number(r.ecart) || 0.01;
  const sousBb = (p) => r.strategie !== 'dessous' ? p : r.ecart_type === 'pct' ? p * (1 - ecart / 100) : p - ecart;
  const libEcart = r.ecart_type === 'pct' ? `${ecart} %` : `${ecart} €`;
  const hausse = (Number(r.hausse_pas_pct) || 3) / 100;
  const bbVendeur = String(o.buybox_vendeur || '');
  let cible = null, raison = '';
  if (r.strategie === 'velocite' && Number(r.velocite_cible) > 0) {
    // Vitesse de vente : on vise X ventes sur 30 jours, sans regarder les concurrents
    if (!mon) return null;
    const v = opt.v30 || 0, c = Number(r.velocite_cible);
    if (v > c * 1.2) { cible = mon * (1 + hausse); raison = `vitesse : ${v} ventes / 30 j pour ${c} visées, on monte`; }
    else if (v < c * 0.8) { cible = mon * (1 - hausse); raison = `vitesse : ${v} ventes / 30 j pour ${c} visées, on baisse`; }
    else { cible = mon; raison = `vitesse dans l'objectif (${v} ventes / 30 j)`; }
  } else {
    const retenus = concurrentsRetenusRep(o, r, opt.guerre);
    const seul = retenus ? !retenus.length : !o.prix_min_fba || (mon != null && Math.abs(Number(o.prix_min_fba) - mon) < 0.005 && o.buybox_moi);
    if (o.buybox_moi) {
      if (plafond && mon && mon < plafond) {
        if (seul && r.seul_max) { cible = plafond; raison = 'Buy Box à vous et aucun concurrent retenu : prix au maximum'; }
        else { cible = Math.min(plafond, mon * (1 + hausse)); raison = 'Buy Box à vous : on remonte vers le maximum'; }
      } else { cible = mon; raison = 'Buy Box à vous au bon prix'; }
    } else if (bb && REP_AMAZON.has(bbVendeur) && r.face_amazon === 'laisser') {
      cible = mon; raison = 'Amazon a la Buy Box : la règle ne le concurrence pas';
    } else if (retenus) {
      const bbO = o.offres_detail.find((x) => x.bb);
      if (bbO && retenus.includes(bbO)) { cible = sousBb(bbO.p); raison = r.strategie === 'dessous' ? `Buy Box concurrente ${bbO.p} € − ${libEcart}` : `alignement sur la Buy Box ${bbO.p} €`; }
      else if (!bb && mon && r.buybox_absente === 'baisser') { cible = mon - 0.01; raison = 'pas de Buy Box affichée : baisse de 0,01 € jusqu\'à son retour'; }
      else if (retenus.length) { const m = Math.min(...retenus.map((x) => x.p)); cible = sousBb(m); raison = `concurrent retenu le moins cher ${m} €${bbO ? ' (vendeur de la Buy Box écarté par la règle)' : ''}`; }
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
function deciderPrixRep(o, r, plancher, plafond, opt = {}) {
    const d = deciderPrixSrv(o, r, plancher, plafond, opt);
    if (!d) return null;
    return { ...d, etat: d.raison.includes('bloqué au plancher') ? 'plancher' : d.raison.includes('limité au maximum') ? 'plafond' : 'ok' };
}
function ventes30Asin(asin) {
    if (!repV30) {
        repV30 = new Map();
        const asinDe = new Map(products.map(p => [p.id, String(p.asin || '').toUpperCase()]));
        const depuis = Date.now() - 30 * 864e5;
        (typeof ventes !== 'undefined' ? ventes : []).forEach(v => { if (new Date(v.date_vente || v.created_at).getTime() < depuis) return; const a = asinDe.get(v.produit_id); if (a) repV30.set(a, (repV30.get(a) || 0) + (Number(v.quantite) || 1)); });
    }
    return repV30.get(asin) || 0;
}
function decisionRepricer(o, g) {
    const eff = regleEffective(o.asin, g), regle = eff.regle;
    const base = { asin: o.asin, o, g, regle, auto: eff.auto, raisonAuto: eff.raisonAuto, mon: Number(o.mon_prix) || null };
    if (!regle) return { ...base, etat: 'sans-regle', raison: 'aucune règle' };
    const m = modeleProfit(g.produit, o.asin);
    if (!m) return { ...base, etat: 'sans-cout', raison: "pas de prix d'achat" };
    if (!(g.stock > 0)) return { ...base, etat: 'sans-stock', raison: 'plus de stock' };
    let { plancher, plafond, source, alerte } = bornesRegle(regle, m, o.asin);
    base.regleMin = plancher; base.regleMax = plafond;   // bornes de la règle seule, sans les bornes forcées
    const aff = repProduits.get(o.asin + '|' + REP_FR);
    // Minimum forcé sur ce produit : il passe devant celui de la règle
    if (aff && Number(aff.prix_min) > 0) { plancher = Number(aff.prix_min); source = (source ? source + ' · ' : '') + 'minimum forcé'; if (plafond != null && plafond < plancher) plafond = plancher; }
    if (aff && Number(aff.prix_max) > 0 && regle.max_type !== 'fixe') { plafond = Math.max(Number(aff.prix_max), plancher); source = (source ? source + ' · ' : '') + 'maximum forcé'; }
    const guerre = vendeursEnGuerreRep(regle, aff?.concurrents);
    base.guerre = guerre; base.alerteBornes = alerte;
    if (aff && aff.actif === false) return { ...base, etat: 'coupe', raison: 'repricer coupé sur ce produit', plancher, plafond, source, m, prix: base.mon, change: 0 };
    let d;
    if (dansLaNuitRep(regle) && plafond) d = { prix: plafond, etat: 'nuit', raison: `pause de nuit (${regle.nuit_debut} h – ${regle.nuit_fin} h) : prix au maximum` };
    else d = deciderPrixRep(o, regle, plancher, plafond, { guerre, v30: ventes30Asin(o.asin) });
    if (!d) return { ...base, etat: 'sans-prix', raison: 'prix inconnu', plancher, plafond, source, m };
    if (eff.raisonAuto) d.raison = `automatisation : ${eff.raisonAuto} · ${d.raison}`;
    const mon = base.mon;
    const change = mon ? arr2(d.prix - mon) : null;
    let etat = d.etat;
    if (mon && Math.abs(d.prix - mon) < 0.005) etat = ['plancher', 'plafond', 'nuit'].includes(etat) ? etat : 'inchange';
    return { ...base, etat, prix: d.prix, change, plancher, plafond, source, raison: d.raison, profit: m.profit(d.prix), roi: m.profit(d.prix) / m.cout, marge: m.profit(d.prix) / d.prix, m };
}

function lignesRepricer() {
    repVentesAsin = null; repV30 = null; repPlanning = null;
    const parAsin = new Map();
    products.filter(p => !p.vendu && p.asin).forEach(p => {
        const a = String(p.asin).toUpperCase();
        const x = parAsin.get(a) || { asin: a, nom: p.nom, stock: 0, produit: p };
        x.stock += (p.qte_fba || 0) + (p.qte_fbm || 0);
        if ((p.prix_achat || 0) > (x.produit.prix_achat || 0)) x.produit = p;
        parAsin.set(a, x);
    });
    const fr = typeof offresFrance === 'function' ? offresFrance() : [];
    return fr.map(o => decisionRepricer(o, parAsin.get(o.asin) || { asin: o.asin, nom: '', stock: 0, produit: null }));
}

// ───────── Pourquoi vous ne gagnez pas la Buy Box ─────────
const GROUPES_BB = [
    ['gagne', 'Vous avez la Buy Box', 'ok', 'Rien à faire.'],
    ['aligne', 'Au même prix que la Buy Box', 'ok', 'Amazon partage la Buy Box entre les offres au même prix.'],
    ['minimum', 'Votre plancher est au-dessus de la Buy Box', 'alerte', 'Le repricer ne descend pas sous le plancher. Revoyez le plancher ou le prix d\'achat de ces produits.'],
    ['maximum', 'Votre maximum est sous la Buy Box', 'alerte', 'Le repricer ne monte pas au-dessus du maximum. Revoyez le maximum de la règle.'],
    ['amazon', 'Amazon a la Buy Box et la règle ne le concurrence pas', 'info', 'Choisissez « Concurrencer Amazon » dans la règle si vous voulez la reprendre.'],
    ['prefere', 'Moins cher, mais Amazon préfère une autre offre', 'info', 'Amazon regarde aussi le délai de livraison, Prime et la santé du compte : baisser le prix n\'y changera rien.'],
    ['cache', 'Pas de Buy Box affichée', 'info', 'Amazon n\'affiche aucune Buy Box. Option « Buy Box absente : baisser de 0,01 € » dans la règle.'],
    ['invisible', 'Votre offre n\'est pas visible', 'alerte', 'Amazon ne montre pas votre offre (stock en route, offre inactive) : vérifiez dans Seller Central.'],
    ['chasse', 'Le repricer descend vers la Buy Box', 'info', 'Baisse limitée par passage : ces produits rejoignent la Buy Box d\'eux-mêmes.'],
    ['autre', 'Autres cas', 'info', 'À regarder au cas par cas.'],
];
function groupeBuyBox(d) {
    const o = d.o, bb = Number(o.buybox_prix) || null, mon = d.mon;
    if (o.buybox_moi) return 'gagne';
    if (!mon) return 'invisible';
    if (!bb) return 'cache';
    if (Math.abs(mon - bb) < 0.01) return 'aligne';
    if (REP_AMAZON.has(String(o.buybox_vendeur || '')) && d.regle?.face_amazon === 'laisser') return 'amazon';
    if (d.plancher != null && d.plancher > bb + 0.005) return 'minimum';
    if (d.plafond != null && d.plafond < bb - 0.005) return 'maximum';
    if (mon < bb - 0.005) return 'prefere';
    if (mon > bb) return 'chasse';
    return 'autre';
}
let repGroupeOuvert = null, repStatsJour = null;
let repJournal14 = [];
async function chargerStatsJour() {
    const uid = typeof getEffectiveUserId === 'function' ? getEffectiveUserId() : null;
    const debut = new Date(); debut.setHours(0, 0, 0, 0);
    const depuis = new Date(debut.getTime() - 13 * 864e5);
    const out = [];
    for (let de = 0; de < 20000; de += 1000) {
        let q = sb.from('repricer_journal').select('ancien,nouveau,statut,marketplace,created_at').gte('created_at', depuis.toISOString()).order('created_at').range(de, de + 999);
        if (uid) q = q.eq('user_id', uid);
        const { data } = await q;
        out.push(...(data || []));
        if (!data || data.length < 1000) break;
    }
    repJournal14 = out;
    repStatsJour = statsPeriodeRep(debut.getTime(), Date.now() + 1, 'TOUS');
}
// Prix changés entre deux dates, pour un pays ou pour tous
function statsPeriodeRep(de, a, pays) {
    const m = pays && pays !== 'TOUS' ? REP_PAYS[pays][1] : null;
    const l = repJournal14.filter(x => { const t = new Date(x.created_at).getTime(); return t >= de && t < a && (!m || (x.marketplace || REP_FR) === m); });
    const ok = l.filter(x => x.statut === 'accepté');
    return { total: ok.length, hausses: ok.filter(x => x.nouveau > x.ancien).length, baisses: ok.filter(x => x.nouveau < x.ancien).length, refus: l.length - ok.length };
}
// ───────── Tableau de bord du repricer ─────────
let repOnglet = 'bord', repPaysVue = 'TOUS';
const DRAPEAUX_REP = { FR: '🇫🇷', DE: '🇩🇪', IT: '🇮🇹', ES: '🇪🇸', NL: '🇳🇱', BE: '🇧🇪', IE: '🇮🇪', PL: '🇵🇱', SE: '🇸🇪', UK: '🇬🇧' };
const paysActifsRep = () => ['FR', ...Object.keys(REP_PAYS).filter(c => c !== 'FR' && repReglage && repReglage.pays && repReglage.pays[c] === true)];
// Ce que veut dire chaque groupe, et ce qu'on peut y faire
const SENS_BB = {
    gagne: ['Votre offre est celle qu\'Amazon met en avant.', 'Rien à faire.'],
    aligne: ['Vous êtes au même prix que l\'offre gagnante : Amazon fait tourner la Buy Box entre vous.', 'Rien à faire : vous en prenez une part.'],
    minimum: ['Votre prix est au plancher et la Buy Box est plus basse. Le repricer ne descend jamais sous le plancher.', 'Revoyez le plancher de la règle ou le prix d\'achat de ces produits, ou attendez que le prix remonte.'],
    maximum: ['Votre prix est au maximum et la Buy Box est plus haute : vous laissez de la marge.', 'Relevez le maximum de la règle.'],
    amazon: ['Amazon a la Buy Box et votre règle dit de ne pas le concurrencer.', 'Choisissez « Concurrencer Amazon » dans la règle si vous voulez la reprendre.'],
    prefere: ['Vous êtes moins cher, mais Amazon préfère une autre offre : il regarde aussi le délai de livraison, Prime et la santé du compte.', 'Baisser le prix n\'y changera rien. Vérifiez le délai de livraison et la santé du compte.'],
    cache: ['Amazon n\'affiche aucune Buy Box sur ces produits.', 'Option « Buy Box absente : baisser de 0,01 € » dans la règle.'],
    invisible: ['Amazon ne montre pas votre offre (stock en route, offre inactive).', 'Vérifiez l\'offre dans Seller Central.'],
    chasse: ['Votre prix est au-dessus de la Buy Box et le repricer descend par paliers.', 'Rien à faire : ces produits rejoignent la Buy Box d\'eux-mêmes.'],
    autre: ['Cas qui n\'entrent dans aucun autre groupe.', 'À regarder au cas par cas.'],
};
// Offres suivies dans un pays. France : le calcul complet. Autres pays : l'offre du pays et le plancher calculé par le serveur.
function lignesPaysRep(code, toutes) {
    if (code === 'FR') return toutes.filter(d => d.etat !== 'sans-stock' && d.o).map(d => ({ ...d, pays: 'FR' }));
    const M = REP_PAYS[code][1], parAsin = new Map(toutes.map(d => [d.asin, d]));
    return (typeof offresToutes !== 'undefined' ? offresToutes : []).filter(o => o.marketplace === M && Number(o.mon_prix) > 0).map(o => {
        const fr = parAsin.get(o.asin); if (!fr || !(fr.g.stock > 0)) return null;
        const b = repProduits.get(o.asin + '|' + M) || {};
        const pl = Number(b.prix_min) > 0 ? Number(b.prix_min) : (b.plancher != null ? Number(b.plancher) : null), pf = Number(b.prix_max) > 0 ? Number(b.prix_max) : (b.plafond != null ? Number(b.plafond) : null);
        return { asin: o.asin, o, g: fr.g, regle: fr.regle, mon: Number(o.mon_prix), plancher: pl, plafond: pf != null && pl != null && pf < pl ? pl : pf, pays: code, etat: 'pays', coupe: fr.etat === 'coupe' || b.actif === false };
    }).filter(Boolean);
}
function statsRep(l) {
    const groupes = new Map(GROUPES_BB.map(g => [g[0], []]));
    l.forEach(d => groupes.get(groupeBuyBox(d)).push(d));
    const n = l.length, gagne = groupes.get('gagne').length, aligne = groupes.get('aligne').length;
    const bloqMin = groupes.get('minimum').length, bloqMax = groupes.get('maximum').length, peut = n - bloqMin - bloqMax;
    return { n, groupes, gagne, aligne, bloqMin, bloqMax, peut,
        reprices: l.filter(d => d.plancher != null && d.etat !== 'coupe' && !d.coupe && !String(d.etat).startsWith('sans')).length,
        auMin: l.filter(d => d.plancher != null && d.mon && Math.abs(d.mon - d.plancher) < 0.01).length,
        auMax: l.filter(d => d.plafond != null && d.mon && Math.abs(d.mon - d.plafond) < 0.01).length,
        vrai: peut > 0 ? gagne / peut : null, vraiPart: peut > 0 ? aligne / peut : null };
}
function blocTableauBordRepricer(toutes) {
    const actifs = paysActifsRep();
    if (repPaysVue !== 'TOUS' && !actifs.includes(repPaysVue)) repPaysVue = 'TOUS';
    const parPays = new Map(actifs.map(c => [c, lignesPaysRep(c, toutes)]));
    const suivis = repPaysVue === 'TOUS' ? [].concat(...parPays.values()) : parPays.get(repPaysVue);
    const S = statsRep(suivis), n = S.n || 1;
    const pct = (x, sur = n) => sur > 0 ? String(Math.round(x / sur * 1000) / 10).replace('.', ',') : '0';
    const nf = (x) => Number(x).toLocaleString('fr-FR');
    const jour0 = new Date(); jour0.setHours(0, 0, 0, 0); const t0 = jour0.getTime(), J = 864e5;
    const st = statsPeriodeRep(t0, Date.now() + 1, repPaysVue), hier = statsPeriodeRep(t0 - J, t0, repPaysVue);
    const nomPays = (c) => `${DRAPEAUX_REP[c] || ''} ${REP_PAYS[c][0]}`;
    const cercle = (val, lib, p) => `<div class="rep-kpi"><div class="rep-kpi-val">${val}</div><div class="rep-kpi-lib">${lib}</div>${p != null ? `<div class="rep-kpi-pct">${p} %</div>` : ''}</div>`;
    const tuile = (lib, val, sous, cls = '') => `<div class="rep-tuile ${cls}"><b>${lib}</b><span>${val}</span><small>${sous}</small></div>`;
    const barre = GROUPES_BB.filter(g => S.groupes.get(g[0]).length).map(g => `<span class="rep-barre-${g[2]}" style="flex:${S.groupes.get(g[0]).length}" title="${escapeHtml(g[1])} : ${S.groupes.get(g[0]).length}"></span>`).join('');
    // Règles à revoir : au moins 5 offres et moins d'une Buy Box sur quatre
    const parRegle = new Map();
    suivis.forEach(d => { if (!d.regle) return; const e = parRegle.get(d.regle.id) || { regle: d.regle, l: [] }; e.l.push(d); parRegle.set(d.regle.id, e); });
    const aRevoir = [...parRegle.values()].map(e => ({ ...e, s: statsRep(e.l) })).filter(e => e.s.n >= 5 && e.s.gagne / e.s.n < 0.25).sort((a, b) => b.s.n - a.s.n);
    const ligneTab = (c, s) => `<tr style="cursor:${c === 'TOTAL' ? 'default' : 'pointer'};"${c === 'TOTAL' ? '' : ` onclick="repPaysVue='${c}';displayRepricer()"`}><td>${c === 'TOTAL' ? '<strong>Tous les pays</strong>' : nomPays(c)}</td><td class="num">${nf(s.n)}</td><td class="num">${nf(s.reprices)}</td><td class="num">${nf(s.auMin)}</td><td class="num">${nf(s.auMax)}</td><td class="num">${nf(s.gagne)}</td><td class="num">${nf(s.aligne)}</td><td class="num"><strong>${pct(s.gagne, s.n)} %</strong></td><td class="num">${nf(s.bloqMin)}</td><td class="num">${nf(s.bloqMax)}</td><td class="num"><strong>${s.vrai != null ? pct(s.gagne, s.peut) + ' %' : '—'}</strong></td></tr>`;
    const periodes = [['Aujourd\'hui', t0, Date.now() + 1], ['Hier', t0 - J, t0], ['7 derniers jours', t0 - 6 * J, Date.now() + 1], ['Les 7 jours d\'avant', t0 - 13 * J, t0 - 6 * J]];
    return `<div class="pastilles-pays" role="group" aria-label="Pays">
            <button type="button" class="pastille-pays" aria-pressed="${repPaysVue === 'TOUS'}" onclick="repPaysVue='TOUS';displayRepricer()">Tous</button>
            ${actifs.map(c => `<button type="button" class="pastille-pays" aria-pressed="${repPaysVue === c}" onclick="repPaysVue='${c}';displayRepricer()">${nomPays(c)}</button>`).join('')}
        </div>
        <div class="emp-panneau">
        <h3 style="margin:0 0 4px;">Repricer aujourd'hui${repPaysVue === 'TOUS' ? '' : ' · ' + REP_PAYS[repPaysVue][0]}</h3>
        <p class="kpi-sous" style="margin:0 0 10px;"><strong>${nf(st.total)}</strong> prix changé(s) aujourd'hui (${nf(hier.total)} hier) sur <strong>${nf(S.reprices)}</strong> offre(s) repricée(s) parmi ${nf(S.n)} suivie(s)${st.refus ? ` · ${st.refus} refusé(s) par Amazon` : ''}.${repricerActif() ? '' : ' <strong>Repricer désactivé : simulation.</strong>'}${majOffresRep(suivis)}</p>
        <div class="rep-kpis">
            ${cercle(nf(S.n), 'offres suivies', null)}
            ${cercle(nf(S.reprices), 'repricées', pct(S.reprices))}
            ${cercle(nf(S.auMin), 'au plancher', pct(S.auMin))}
            ${cercle(nf(S.auMax), 'au maximum', pct(S.auMax))}
            ${cercle(nf(S.gagne), 'Buy Box gagnée', pct(S.gagne))}
            ${cercle(nf(S.aligne), 'au prix de la Buy Box', pct(S.aligne))}
        </div>
        <div class="rep-tuiles">
            ${tuile('Prix changés · aujourd\'hui', nf(st.total), repPaysVue === 'TOUS' ? 'tous les pays' : REP_PAYS[repPaysVue][0])}
            ${tuile('Hausses · aujourd\'hui', nf(st.hausses), 'prix remontés')}
            ${tuile('Baisses · aujourd\'hui', nf(st.baisses), 'prix baissés')}
            ${tuile('Au plancher · maintenant', nf(S.auMin), `${nf(S.bloqMin)} offre(s) dont le plancher dépasse la Buy Box`)}
            ${tuile('Au maximum · maintenant', nf(S.auMax), `${nf(S.bloqMax)} offre(s) dont le maximum est sous la Buy Box`)}
        </div>
        <div class="rep-tuiles deux">
            ${tuile('Vrai taux de Buy Box · maintenant', S.vrai != null ? pct(S.gagne, S.peut) + ' %' : '—', `${pct(S.gagne)} % de toutes les offres · ${nf(S.bloqMin)} bloquée(s) par le plancher · ${nf(S.bloqMax)} par le maximum`, 'fort')}
            ${tuile('Vrai taux au prix de la Buy Box · maintenant', S.vraiPart != null ? pct(S.aligne, S.peut) + ' %' : '—', `${pct(S.aligne)} % de toutes les offres`, 'fort')}
        </div>
        <p class="kpi-sous" style="margin:8px 0 0;">Le « vrai taux » ne compte que les offres qui peuvent gagner : celles bloquées par votre plancher ou votre maximum sont mises de côté.</p>
    </div>
    ${aRevoir.length ? `<div class="emp-panneau"><h3 style="margin:0 0 8px;">Règles à revoir</h3><div class="rep-conseils">${aRevoir.map(e => { const bloque = e.s.bloqMin / e.s.n > 0.5; return `<div class="rep-conseil alerte">
            <div class="rep-conseil-tete"><span>La règle « ${escapeHtml(e.regle.nom)} » gagne peu la Buy Box</span><strong>${nf(e.s.n)} offres · ${pct(e.s.gagne, e.s.n)} % de Buy Box</strong></div>
            <div><b>Ce que ça veut dire</b>${bloque ? `Sur ${nf(e.s.bloqMin)} de ces offres, votre plancher est au-dessus du prix gagnant : la règle ne peut pas descendre plus bas.` : 'Cette règle ajuste vos prix, mais ses offres ne gagnent pas la Buy Box : vous cédez de la marge sans résultat.'}</div>
            <div><b>Ce que vous pouvez faire</b>${bloque ? 'Vérifiez le minimum de la règle et le prix d\'achat de ces produits.' : 'Revoyez les réglages de la règle : écart avec la Buy Box, concurrents retenus, Amazon.'} <button type="button" class="rep-lien" onclick="switchTab('repricer-regles');editerRegle(${e.regle.id})">Ouvrir la règle</button></div></div>`; }).join('')}</div></div>` : ''}
    <div class="emp-panneau">
        <h3 style="margin:0 0 4px;">Pourquoi vous ne gagnez pas la Buy Box</h3>
        <p class="kpi-sous" style="margin:0 0 8px;">${nf(S.n)} offre(s) suivie(s). Chaque offre est dans un seul groupe. ${S.vrai != null ? `<strong>${pct(S.gagne + S.aligne, S.peut)} %</strong> gagnent ou sont au prix de la Buy Box, parmi les ${nf(S.peut)} qui peuvent gagner.` : ''}</p>
        <div class="rep-barre">${barre}</div>
        <div class="rep-conseils">${GROUPES_BB.filter(g => S.groupes.get(g[0]).length).map(g => {
            const l = S.groupes.get(g[0]), ouvert = repGroupeOuvert === g[0], sens = SENS_BB[g[0]] || [g[3], ''];
            return `<div class="rep-conseil ${g[2]}">
                <button type="button" class="rep-conseil-tete" aria-expanded="${ouvert}" onclick="repGroupeOuvert=${ouvert ? 'null' : `'${g[0]}'`};displayRepricer()"><span>${escapeHtml(g[1])}</span><strong>${nf(l.length)} · ${pct(l.length)} %</strong></button>
                ${['gagne', 'aligne'].includes(g[0]) ? '' : `<div><b>Ce que ça veut dire</b>${escapeHtml(sens[0])}</div><div><b>Ce que vous pouvez faire</b>${escapeHtml(sens[1])}</div>`}
                ${ouvert ? `<ul class="rep-groupe-liste">${l.slice(0, 50).map(d => `<li><span>${actifs.length > 1 ? (DRAPEAUX_REP[d.pays] || '') + ' ' : ''}${escapeHtml(d.g.nom || d.asin)}</span><span class="sous-prix">${d.mon ? prixJ({ marketplace: REP_PAYS[d.pays][1] }, d.mon) : '—'} · Buy Box ${d.o.buybox_prix ? prixJ({ marketplace: REP_PAYS[d.pays][1] }, Number(d.o.buybox_prix)) : '—'}${d.plancher != null ? ` · plancher ${prixJ({ marketplace: REP_PAYS[d.pays][1] }, d.plancher)}` : ''}</span></li>`).join('')}${l.length > 50 ? `<li class="kpi-sous">… et ${l.length - 50} autres</li>` : ''}</ul>` : `<button type="button" class="rep-lien" onclick="repGroupeOuvert='${g[0]}';displayRepricer()">Voir les ${nf(l.length)} produit(s)</button>`}
            </div>`;
        }).join('')}</div>
    </div>
    <div class="emp-panneau"><h3 style="margin:0 0 8px;">Par pays · maintenant</h3>
        <div class="products-table"><table class="achats-table"><thead><tr><th>Pays</th><th class="num">Offres</th><th class="num">Repricées</th><th class="num">Au plancher</th><th class="num">Au max</th><th class="num">Buy Box</th><th class="num">Au prix BB</th><th class="num">Buy Box %</th><th class="num">Bloquées plancher</th><th class="num">Bloquées max</th><th class="num">Vrai taux</th></tr></thead><tbody>
        ${[...parPays.entries()].sort((a, b) => b[1].length - a[1].length).map(([c, l]) => ligneTab(c, statsRep(l))).join('')}${actifs.length > 1 ? ligneTab('TOTAL', statsRep([].concat(...parPays.values()))) : ''}</tbody></table></div>
        <p class="kpi-sous" style="margin-top:6px;">Cliquez un pays pour filtrer tout le tableau de bord. Hors de France, seules vos offres déjà repérées dans le pays sont comptées.</p></div>
    <div class="emp-panneau"><h3 style="margin:0 0 8px;">Prix changés par période${repPaysVue === 'TOUS' ? '' : ' · ' + REP_PAYS[repPaysVue][0]}</h3>
        <div class="products-table"><table class="achats-table"><thead><tr><th>Période</th><th class="num">Changements</th><th class="num">Hausses</th><th class="num">Baisses</th><th class="num">Refusés par Amazon</th></tr></thead><tbody>
        ${periodes.map(([lib, de, a]) => { const x = statsPeriodeRep(de, a, repPaysVue); return `<tr style="cursor:default;"><td>${lib}</td><td class="num"><strong>${nf(x.total)}</strong></td><td class="num">${nf(x.hausses)}</td><td class="num">${nf(x.baisses)}</td><td class="num">${nf(x.refus)}</td></tr>`; }).join('')}</tbody></table></div></div>`;
}

// ───────── Affichage ─────────
async function displayRepricer() {
    const z = document.getElementById('repricer-container');
    if (!z) return;
    const uidVu = typeof getEffectiveUserId === 'function' ? getEffectiveUserId() : null;
    if (!repCharge || repChargeUid !== uidVu) { z.innerHTML = '<p class="kpi-sous">Chargement…</p>'; await loadRepricer(); }
    const toutes = lignesRepricer();
    const n = (f) => toutes.filter(f).length;
    const FILTRES = [
        ['changer', 'Prix à changer', d => !String(d.etat).startsWith('sans') && d.change != null && Math.abs(d.change) >= 0.005],
        ['plancher', 'Bloqués au plancher', d => d.etat === 'plancher'],
        ['plafond', 'Au maximum', d => d.etat === 'plafond'],
        ['auto', 'Automatisation', d => !!d.raisonAuto && d.etat !== 'sans-stock'],
        ['inchange', 'Déjà au bon prix', d => ['inchange', 'nuit'].includes(d.etat)],
        ['alerte', '⚠ Maximum sous le plancher', d => !!d.alerteBornes && d.etat !== 'sans-stock'],
        ['coupe', 'Coupés', d => d.etat === 'coupe'],
        ['probleme', 'À compléter', d => ['sans-cout', 'sans-prix', 'sans-regle'].includes(d.etat)],
        ['tous', 'Tous', d => d.etat !== 'sans-stock'],
    ];
    const f = FILTRES.find(x => x[0] === repFiltre) || FILTRES[0];
    const q = repRecherche.trim().toLowerCase();
    const liste = toutes.filter(f[2]).filter(d => !q || String(d.g.nom || '').toLowerCase().includes(q) || d.asin.toLowerCase().includes(q.toUpperCase().toLowerCase()))
        .sort((a, b) => Math.abs(b.change || 0) - Math.abs(a.change || 0));
    const gain = toutes.filter(FILTRES[0][2]).reduce((s, d) => s + d.change, 0);
    const optsRegle = (sel) => repRegles.map(r => `<option value="${r.id}"${r.id === sel ? ' selected' : ''}>${escapeHtml(r.nom)}${r.par_defaut ? ' (défaut)' : ''}</option>`).join('');
    const onglets = [['bord', '📊 Dashboard'], ['suivi', '🎯 Suivi Buy Box'], ['regles', '🏷️ Prix et règles'], ['journal', '📜 Prix changés'], ['audit', '🗂️ Historique des réglages']];
    // Les trois vues s'ouvrent depuis le menu de gauche (Repricer → Dashboard, Prix et règles, Prix changés)
    const barreOnglets = `<h3 class="rep-titre-vue">${(onglets.find(x => x[0] === repOnglet) || onglets[0])[1]}</h3>`;
    if (repOnglet === 'bord') { z.innerHTML = `${barreOnglets}${blocInterrupteurRepricer()}${blocTableauBordRepricer(toutes)}${blocBilanRepricer()}`; sauverBornesRepricer(toutes).catch(e => console.warn('Repricer bornes :', e)); return; }
    if (repOnglet === 'suivi') { z.innerHTML = `${barreOnglets}${blocSuiviRepricer(toutes)}`; return; }
    if (repOnglet === 'audit') { z.innerHTML = `${barreOnglets}<div class="emp-panneau" id="rep-audit"><p class="kpi-sous">Chargement…</p></div>`; afficherAuditRepricer(); return; }
    if (repOnglet === 'journal') { z.innerHTML = `${barreOnglets}${blocJournalRepricer() || '<div class="emp-panneau"><p class="kpi-sous">Aucun prix changé pour l\'instant.</p></div>'}`; return; }
    z.innerHTML = `
        ${barreOnglets}
        <div class="emp-panneau"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;"><h3 style="margin:0;">Mes règles</h3><button type="button" class="scan-button" onclick="editerRegle()">+ Nouvelle règle</button></div>
            <div class="rep-regles">${repRegles.map(r => carteRegle(r, toutes)).join('') || '<p class="kpi-sous">Aucune règle : créez-en une.</p>'}</div></div>
        <div class="emp-panneau">
            <h3 style="margin:0 0 8px;">${repricerActif() ? 'Prix France' : 'Simulation France'} <span class="kpi-sous">· ${toutes.filter(d => d.etat !== 'sans-stock').length} produits en stock avec une offre${gain ? ` · prix proposés : ${gain >= 0 ? '+' : ''}${fmtEur(gain)} au total` : ''}</span></h3>
            <div class="pastilles" role="group" aria-label="Filtre">${FILTRES.map(([k, lib, fn]) => `<button type="button" class="pastille-pays" aria-pressed="${repFiltre === k}" onclick="repFiltre='${k}';displayRepricer()">${lib} · ${n(fn)}</button>`).join('')}</div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;margin:10px 0;align-items:center;">
                <input type="search" class="search-input" style="max-width:260px;" placeholder="Rechercher un produit ou un ASIN" value="${escapeHtml(repRecherche)}" oninput="repRecherche=this.value;clearTimeout(window._repT);window._repT=setTimeout(displayRepricer,250)" aria-label="Rechercher">
                ${repCoches.size ? `<span class="kpi-sous">${repCoches.size} coché(s) →</span><select id="rep-regle-lot" aria-label="Règle à attribuer">${optsRegle(null)}</select><button type="button" class="scan-button" onclick="attribuerRegleLot()">Attribuer la règle</button><button type="button" class="scan-button export" onclick="repCoches.clear();displayRepricer()">Décocher</button>` : '<span class="kpi-sous">Cochez des produits pour leur attribuer une règle d\'un coup.</span>'}
            </div>
            <div class="products-table"><table class="achats-table rep-table"><thead><tr>
                <th><input type="checkbox" aria-label="Tout cocher" onchange="cocherTousRepricer(this.checked)" ${liste.length && liste.every(d => repCoches.has(d.asin)) ? 'checked' : ''}></th>
                <th>Produit</th><th class="num">Stock</th><th class="num">Mon prix</th><th class="num">Buy Box</th><th>Règle</th><th class="num">Plancher → max</th><th class="num">Prix proposé</th><th class="num">Profit</th><th>Pourquoi</th></tr></thead><tbody>
                ${liste.slice(0, 300).map(d => ligneRepricer(d, optsRegle)).join('') || '<tr><td colspan="10" class="kpi-sous" style="text-align:center;padding:20px;">Rien ici.</td></tr>'}
            </tbody></table></div>
            ${liste.length > 300 ? `<p class="kpi-sous">300 premiers produits affichés sur ${liste.length} : affinez avec la recherche.</p>` : ''}
            <p class="kpi-sous" style="margin-top:8px;">Les offres concurrentes sont relevées toutes les 30 minutes. Maximum « Buy Box moyenne 90 j » : Keepa, sinon l'historique relevé par Stock Radar depuis le 8 décembre.</p>
        </div>`;
    sauverBornesRepricer(toutes).catch(e => console.warn('Repricer bornes :', e));
}
function carteRegle(r, toutes) {
    const nb = toutes.filter(d => d.regle && d.regle.id === r.id && d.etat !== 'sans-stock').length;
    const min = (LIB_OBJ[r.min_type] || LIB_OBJ.profit)(r.min_val);
    const max = r.max_type === 'bb90' ? 'Buy Box moyenne 90 j' : r.max_type === 'fixe' ? 'prix fixe par produit' : (LIB_OBJ[r.max_type] || LIB_OBJ.profit)(r.max_val);
    const nomR = (id) => escapeHtml(repRegles.find(x => x.id === id)?.nom || '?');
    const autos = [
        r.auto_sans_vente_jours > 0 && r.auto_sans_vente_regle ? `sans vente ${r.auto_sans_vente_jours} j → ${nomR(r.auto_sans_vente_regle)}` : '',
        r.auto_stock_bas != null && r.auto_stock_regle ? `stock ≤ ${r.auto_stock_bas} → ${nomR(r.auto_stock_regle)}` : '',
        r.auto_age_jours > 0 && r.auto_age_regle ? `stock de ${r.auto_age_jours} j → ${nomR(r.auto_age_regle)}` : '',
        r.auto_vieux_jours > 0 && r.auto_vieux_regle ? `unités Amazon > ${r.auto_vieux_jours} j → ${nomR(r.auto_vieux_regle)}` : '',
        r.auto_jours_stock > 0 && r.auto_jours_stock_regle ? `> ${r.auto_jours_stock} jours de stock → ${nomR(r.auto_jours_stock_regle)}` : '',
    ].filter(Boolean);
    return `<div class="rep-regle${r.par_defaut ? ' defaut' : ''}">
        <div class="rep-regle-tete"><strong>${escapeHtml(r.nom)}</strong>${r.par_defaut ? '<span class="fiche-statut ok">par défaut</span>' : ''}</div>
        <div class="kpi-sous">${r.strategie === 'velocite' ? `Vitesse de vente : ${r.velocite_cible} ventes / 30 j visées` : r.strategie === 'aligner' ? "S'aligne sur la Buy Box" : `${r.ecart_type === 'pct' ? r.ecart + ' %' : fmtEur(r.ecart)} sous la Buy Box`} · FBM ${r.face_fbm === 'suivre' ? 'suivis' : 'ignorés'} · Amazon ${r.face_amazon === 'laisser' ? 'non concurrencé' : 'concurrencé'}</div>
        ${[r.anti_guerre ? `anti-guerre (${r.anti_guerre_baisses} baisses en ${r.anti_guerre_heures} h)` : '', r.seul_max ? 'seul : maximum direct' : '', r.avis_min_pct ? `avis ≥ ${r.avis_min_pct} %` : '', r.hors_europe === 'ignorer' ? 'hors Europe ignorés' : ''].filter(Boolean).length ? `<div class="kpi-sous">${[r.anti_guerre ? `anti-guerre (${r.anti_guerre_baisses} baisses en ${r.anti_guerre_heures} h)` : '', r.seul_max ? 'seul : maximum direct' : '', r.avis_min_pct ? `avis ≥ ${r.avis_min_pct} %` : '', r.hors_europe === 'ignorer' ? 'hors Europe ignorés' : ''].filter(Boolean).join(' · ')}</div>` : ''}
        <div class="kpi-sous">${r.min_type === r.max_type && ['roi', 'marge'].includes(r.min_type) && r.max_val ? `Fenêtre : <strong>${r.min_type === 'marge' ? 'marge' : 'ROI'} entre ${r.min_val} et ${r.max_val} %</strong>` : r.min_type === 'profit' && r.max_type === 'profit' && r.max_val ? `Fenêtre : <strong>profit entre ${fmtEur(r.min_val)} et ${fmtEur(r.max_val)}</strong>` : `Min : <strong>${min}</strong> · Max : <strong>${max}</strong>`}</div>
        <div class="kpi-sous">Baisse max ${r.baisse_max_pct} % · hausse ${r.hausse_pas_pct} % par passage${r.buybox_absente === 'baisser' ? ' · Buy Box absente : −0,01 €' : ''}${r.nuit_active ? ` · nuit ${r.nuit_debut} h – ${r.nuit_fin} h au maximum` : ''}</div>
        ${autos.length ? `<div class="kpi-sous">Automatisations : ${autos.join(' · ')}</div>` : ''}
        <div class="kpi-sous">${nb} produit(s)</div>
        <div class="rep-regle-actions"><button type="button" class="scan-button export" onclick="editerRegle(${r.id})">Modifier</button><button type="button" class="scan-button export" onclick="dupliquerRegle(${r.id})">Dupliquer</button>${r.par_defaut ? '' : `<button type="button" class="scan-button export" onclick="regleParDefaut(${r.id})">Par défaut</button><button type="button" class="scan-button export" onclick="supprimerRegle(${r.id})">Supprimer</button>`}</div>
    </div>`;
}
function ligneRepricer(d, optsRegle) {
    const o = d.o, nom = d.g.nom || o.asin;
    const bb = o.buybox_prix ? `${fmtEur(o.buybox_prix)} <span class="kpi-sous">${o.buybox_moi ? 'vous' : o.buybox_fba === false ? 'FBM' : 'FBA'}</span>` : '—';
    const prix = d.prix != null ? `<strong>${fmtEur(d.prix)}</strong>${d.change ? ` <span class="${d.change > 0 ? 'pos' : 'neg'}" style="font-size:12px;">${d.change > 0 ? '▲' : '▼'} ${fmtEur(Math.abs(d.change))}</span>` : ''}` : '—';
    const affecte = repProduits.get(o.asin + '|' + REP_FR);
    const fixe = d.regle?.max_type === 'fixe' ? `<input type="number" step="0.01" min="0" class="rep-prixmax" value="${affecte?.prix_max ?? ''}" placeholder="max €" aria-label="Prix maximum" onchange="enregistrerPrixMax('${escapeHtml(o.asin)}', this.value)">` : '';
    return `<tr style="cursor:default;" class="rep-${d.etat}">
        <td><input type="checkbox" aria-label="Cocher ${escapeHtml(nom)}" ${repCoches.has(o.asin) ? 'checked' : ''} onchange="cocherRepricer('${escapeHtml(o.asin)}', this.checked)"></td>
        <td class="c-prod"><div class="achat-nom">${escapeHtml(nom)}</div><div class="sous-prix">${escapeHtml(o.asin)}</div>
            <label class="rep-mini-inter" title="Repricer sur ce produit"><input type="checkbox" ${affecte?.actif === false ? '' : 'checked'} onchange="basculerProduitRepricer('${escapeHtml(o.asin)}', this.checked)" aria-label="Repricer actif sur ${escapeHtml(nom)}"> ${affecte?.actif === false ? 'coupé' : 'actif'}</label>
            ${d.guerre && d.guerre.size ? `<div class="sous-prix" style="color:var(--danger);">⚔ ${d.guerre.size} vendeur(s) en guerre des prix ignoré(s)</div>` : ''}${d.alerteBornes ? '<div class="sous-prix" style="color:var(--danger);">⚠ maximum sous le plancher</div>' : ''}</td>
        <td class="num">${d.g.stock || 0}</td>
        <td class="num">${d.mon ? fmtEur(d.mon) : '—'}</td>
        <td class="num">${bb}</td>
        <td><select aria-label="Règle de ${escapeHtml(nom)}" onchange="attribuerRegle('${escapeHtml(o.asin)}', this.value)"><option value="">${escapeHtml(regleDefaut()?.nom || '—')} (défaut)</option>${optsRegle(affecte?.regle_id ?? null)}</select>${fixe}${d.auto ? `<div class="sous-prix">→ ${escapeHtml(d.auto.nom)} (automatisation)</div>` : ''}</td>
        <td class="num">${d.plancher != null ? fmtEur(d.plancher) : '—'} → ${d.plafond != null ? fmtEur(d.plafond) : '?'}${d.source ? `<div class="sous-prix">${escapeHtml(d.source)}</div>` : ''}</td>
        <td class="num">${prix}</td>
        <td class="num">${d.profit != null ? `${fmtEur(d.profit)}<div class="sous-prix">ROI ${Math.round(d.roi * 100)} % · marge ${Math.round(d.marge * 100)} %</div>` : '—'}</td>
        <td class="rep-raison">${escapeHtml(d.raison || '')}</td>
    </tr>`;
}
function cocherRepricer(asin, ok) { if (ok) repCoches.add(asin); else repCoches.delete(asin); displayRepricer(); }
function cocherTousRepricer(ok) {
    document.querySelectorAll('#repricer-container .rep-table tbody input[type=checkbox]').forEach(c => { const a = c.getAttribute('onchange').match(/'([^']+)'/)?.[1]; if (a) ok ? repCoches.add(a) : repCoches.delete(a); });
    displayRepricer();
}

// ───────── Interrupteur, journal et bornes pour le serveur ─────────
const repricerActif = () => !!(repReglage && repReglage.actif);
function majBadgeRepricer() {
    const b = document.getElementById('menu-badge-repricer');
    if (b) { b.textContent = repricerActif() ? 'ON' : ''; b.title = repricerActif() ? 'Repricer activé' : ''; }
    if (typeof majBadgesMenu === 'function') majBadgesMenu();
}
function blocInterrupteurRepricer() {
    const on = repricerActif();
    const passage = repReglage && repReglage.dernier_passage ? `Dernier passage ${new Date(repReglage.dernier_passage).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })} : ${escapeHtml(repReglage.dernier_resume || '')}` : 'Aucun passage pour l\'instant.';
    return `<div class="emp-panneau rep-mode${on ? ' rep-actif' : ''}">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
            <div><strong>Repricer automatique · France</strong><br>
                <span class="kpi-sous">${on
                    ? 'Activé : toutes les 30 minutes, Stock Radar change vos prix sur Amazon.fr selon vos règles, sans jamais passer sous le plancher.'
                    : 'Désactivé : rien n\'est changé sur Amazon. Le tableau montre les prix que Stock Radar mettrait.'}</span>
                ${on ? `<br><span class="kpi-sous">${passage}</span>` : ''}</div>
            <label class="rep-interrupteur"><input type="checkbox" role="switch" ${on ? 'checked' : ''} onchange="basculerRepricer(this.checked, this)" aria-label="Activer le repricer automatique en France"><span>${on ? 'Activé' : 'Désactivé'}</span></label>
        </div>
        ${blocPaysRepricer(on)}</div>`;
}
// Autres pays : un interrupteur par pays où le compte vend, tous éteints au départ
const REP_PAYS = { FR: ['France', 'A13V1IB3VIYZZH', '€'], DE: ['Allemagne', 'A1PA6795UKMFR9', '€'], IT: ['Italie', 'APJ6JRA9NG5V4', '€'], ES: ['Espagne', 'A1RKKUPIHCS9HS', '€'], NL: ['Pays-Bas', 'A1805IZSGTT6HS', '€'], BE: ['Belgique', 'AMEN7PMS3EDWL', '€'], IE: ['Irlande', 'A28R8C7NBKEWEA', '€'], PL: ['Pologne', 'A1C3SOZRARQ6R3', 'zł'], SE: ['Suède', 'A2NODRKZP88ZB9', 'kr'], UK: ['Royaume-Uni', 'A1F83G8C2ARO7P', '£'] };
const codePaysRep = (m) => Object.keys(REP_PAYS).find(c => REP_PAYS[c][1] === m) || 'FR';
function blocPaysRepricer(on) {
    const possibles = repReglage && Array.isArray(repReglage.pays_possibles) ? repReglage.pays_possibles.filter(c => c !== 'FR' && REP_PAYS[c]) : null;
    const actifs = (repReglage && repReglage.pays) || {};
    if (!possibles) return `<div class="rep-pays"><strong>Autres pays</strong> <button type="button" class="scan-button export" onclick="chargerPaysRepricer(this)">Voir les pays où je vends</button></div>`;
    if (!possibles.length) return '<div class="rep-pays"><strong>Autres pays</strong> <span class="kpi-sous">Amazon n\'indique aucun autre pays pour ce compte.</span></div>';
    return `<div class="rep-pays"><strong>Autres pays</strong> <span class="kpi-sous">${on ? 'Chaque pays s\'active séparément. Le plancher y est recalculé avec la TVA, les frais Amazon et la devise du pays, pour garder le même gain net qu\'en France.' : 'Activez d\'abord le repricer en France.'}</span>
        <div class="rep-pays-liste">${possibles.map(c => `<label class="${actifs[c] ? 'on' : ''}"><input type="checkbox" role="switch" ${actifs[c] ? 'checked' : ''} ${on ? '' : 'disabled'} onchange="basculerPaysRepricer('${c}', this.checked, this)" aria-label="Repricer en ${REP_PAYS[c][0]}"> ${REP_PAYS[c][0]}</label>`).join('')}
        <button type="button" class="rep-pays-maj" onclick="chargerPaysRepricer(this)" title="Relire la liste des pays auprès d'Amazon">↻</button></div>
        <label class="rep-pays-sup">Programme pan-européen d'Amazon (stock réparti dans plusieurs pays)
            <select ${on ? '' : 'disabled'} onchange="reglerPanEuRepricer(this.value === '1')" aria-label="Programme pan-européen">
                <option value="0"${actifs.paneu ? '' : ' selected'}>Non : mon stock part de France</option><option value="1"${actifs.paneu ? ' selected' : ''}>Oui</option></select>
            <span class="kpi-sous">${actifs.paneu ? 'Frais d\'expédition locaux de chaque pays.' : 'Les frais d\'expédition vers l\'étranger d\'Amazon sont ajoutés automatiquement au plancher de chaque pays.'}</span></label>
        <label class="rep-pays-sup">TVA sur les ventes à l'étranger
            <select ${on ? '' : 'disabled'} onchange="reglerOptionPaysRepricer('tva_fr', this.value === '1', this.value === '1' ? 'TVA française appliquée aux autres pays' : 'TVA de chaque pays appliquée')" aria-label="TVA sur les ventes à l'étranger">
                <option value="0"${actifs.tva_fr ? '' : ' selected'}>Celle du pays de l'acheteur (guichet unique OSS ou numéros de TVA locaux)</option><option value="1"${actifs.tva_fr ? ' selected' : ''}>La TVA française (pas encore inscrit à l'OSS)</option></select></label>
        <label class="rep-pays-sup" title="Facultatif : une marge de sécurité par unité, ajoutée au plancher des autres pays en plus des frais d'Amazon.">Marge de sécurité en plus hors France <input type="text" inputmode="decimal" value="${actifs.supplement ? String(actifs.supplement).replace('.', ',') : ''}" placeholder="0" ${on ? '' : 'disabled'} onchange="reglerSupplementPays(this.value)" aria-label="Supplément de frais par unité hors France"> € par unité</label></div>`;
}
// Change un réglage des pays en relisant d'abord la version enregistrée : un réglage modifié ailleurs entre-temps n'est pas écrasé
async function majPaysRepricer(uid, modif) {
    const lu = await sb.from('repricer_reglages').select('pays').eq('user_id', uid).single();
    if (lu.error) return lu;
    return sb.from('repricer_reglages').update({ pays: { ...(lu.data.pays || {}), ...modif }, maj: new Date().toISOString() }).eq('user_id', uid).select().single();
}
async function chargerPaysRepricer(btn) {
    if (btn) { btn.disabled = true; btn.textContent = '…'; }
    try {
        const { data, error } = await sb.functions.invoke('spapi-plus?action=pays&compte=' + compteAmazon(), { method: 'GET' });
        if (error || data?.erreur) throw new Error(error?.message || data.erreur);
        await loadRepricer();
    } catch (e) { toastError('Repricer', 'Liste des pays indisponible : ' + String(e.message || e).slice(0, 120)); }
    displayRepricer();
}
async function reglerPanEuRepricer(oui) {
    const uid = typeof getEffectiveUserId === 'function' ? getEffectiveUserId() : null; if (!uid) return;
    const { data, error } = await majPaysRepricer(uid, { paneu: !!oui });
    if (error) return toastError('Repricer', error.message);
    repReglage = data;
    toastSuccess('Repricer', oui ? 'Pan-européen : frais locaux de chaque pays' : 'Sans pan-européen : frais d\'expédition vers l\'étranger ajoutés aux planchers');
    displayRepricer();
}
async function reglerOptionPaysRepricer(cle, val, message) {
    const uid = typeof getEffectiveUserId === 'function' ? getEffectiveUserId() : null; if (!uid) return;
    const { data, error } = await majPaysRepricer(uid, { [cle]: val });
    if (error) return toastError('Repricer', error.message);
    repReglage = data; toastSuccess('Repricer', message); displayRepricer();
}
async function reglerSupplementPays(v) {
    const uid = typeof getEffectiveUserId === 'function' ? getEffectiveUserId() : null; if (!uid) return;
    const n = Math.max(0, parseFloat(String(v).replace(',', '.')) || 0);
    const { data, error } = await majPaysRepricer(uid, { supplement: n });
    if (error) return toastError('Repricer', error.message);
    repReglage = data;
    toastSuccess('Repricer', n ? `Supplément de ${String(n).replace('.', ',')} € ajouté au plancher des autres pays` : 'Supplément retiré');
}
async function basculerPaysRepricer(code, on, el) {
    const uid = typeof getEffectiveUserId === 'function' ? getEffectiveUserId() : null;
    const nom = (REP_PAYS[code] || [code])[0];
    if (!uid || !repricerActif()) { if (el) el.checked = !on; return; }
    if (on && !(await srConfirm(`Activer le repricer en ${nom} ?\n\nStock Radar changera vos prix sur Amazon ${nom} pour les produits que vous y vendez, avec les mêmes règles qu'en France. Le plancher est recalculé pour ce pays (TVA, frais Amazon, devise). Les premiers changements arrivent après le repérage de vos offres, sous 1 à 2 heures.\n\nVous pouvez le couper ici à tout moment.`, 'Repricer · ' + nom, false, 'Activer'))) { if (el) el.checked = false; return; }
    const { data, error } = await majPaysRepricer(uid, { [code]: !!on });
    if (error) { toastError('Repricer', error.message); if (el) el.checked = !on; return; }
    repReglage = data;
    noterReglageRep('Repricer du pays', nom, on ? 'désactivé' : 'activé', on ? 'activé' : 'désactivé');
    toastSuccess('Repricer', on ? `${nom} activé` : `${nom} désactivé : plus aucun prix n'y sera changé`);
    displayRepricer();
}

// ───────── Bilan du repricer : ce qu'il a fait et ce que ça a donné ─────────
let repBilan = null, repBilanJours = 30, repBilanCharge = false;
async function chargerBilanRepricer(jours) {
    repBilanJours = jours || repBilanJours;
    const uid = typeof getEffectiveUserId === 'function' ? getEffectiveUserId() : null; if (!uid || repBilanCharge) return;
    repBilanCharge = true;
    const z = document.getElementById('rep-bilan'); if (z) z.innerHTML = '<p class="kpi-sous">Calcul du bilan…</p>';
    try {
        const j = repBilanJours, debut = new Date(Date.now() - j * 864e5), avant = new Date(Date.now() - 2 * j * 864e5);
        const pages = async (q) => { const out = []; for (let de = 0; de < 20000; de += 1000) { const { data, error } = await q().range(de, de + 999); if (error) throw error; out.push(...(data || [])); if (!data || data.length < 1000) break; } return out; };
        const jr = await pages(() => sb.from('repricer_journal').select('asin,ancien,nouveau,statut,marketplace,created_at').eq('user_id', uid).gte('created_at', debut.toISOString()).order('created_at'));
        const ok = jr.filter(x => x.statut === 'accepté');
        const asins = [...new Set(ok.map(x => x.asin))];
        // Temps passé avec la Buy Box (France) pour les produits repricés : l'historique note chaque changement d'état
        let bbAvec = 0, bbTotal = 0, gagnees = 0, perdues = 0;
        if (asins.length) {
            const h = await pages(() => sb.from('offres_historique').select('asin,buybox_moi,releve_at').eq('user_id', uid).eq('marketplace', REP_FR).gte('releve_at', avant.toISOString()).order('releve_at'));
            const set = new Set(asins), par = new Map();
            h.forEach(x => { if (set.has(x.asin)) { if (!par.has(x.asin)) par.set(x.asin, []); par.get(x.asin).push(x); } });
            const t0 = debut.getTime(), t1 = Date.now();
            par.forEach(l => {
                for (let i = 0; i < l.length; i++) {
                    const de = Math.max(t0, new Date(l[i].releve_at).getTime()), a = Math.min(t1, i + 1 < l.length ? new Date(l[i + 1].releve_at).getTime() : t1);
                    if (a > de) { bbTotal += a - de; if (l[i].buybox_moi) bbAvec += a - de; }
                    if (i > 0 && new Date(l[i].releve_at).getTime() >= t0 && l[i].buybox_moi !== l[i - 1].buybox_moi) { if (l[i].buybox_moi) gagnees++; else perdues++; }
                }
            });
        }
        // Ventes des produits repricés : période contre la période d'avant
        const idAsin = new Map(products.map(p => [p.id, String(p.asin || '').toUpperCase()])), setA = new Set(asins);
        const somme = (de, a) => { let u = 0, ca = 0, b = 0; (ventes || []).forEach(v => { const d = new Date(v.date_vente).getTime(); if (d >= de && d < a && setA.has(idAsin.get(v.produit_id))) { u += Number(v.quantite) || 1; ca += Number(v.prix_total) || 0; b += Number(v.benefice) || 0; } }); return { u, ca, b }; };
        const parProduit = new Map(); ok.forEach(x => { const e = parProduit.get(x.asin) || { n: 0, premier: x.ancien, dernier: x.nouveau }; e.n++; e.dernier = x.nouveau; parProduit.set(x.asin, e); });
        const parPays = {}; ok.forEach(x => { const c = codePaysRep(x.marketplace); parPays[c] = (parPays[c] || 0) + 1; });
        repBilan = { jours: j, total: ok.length, refus: jr.length - ok.length, hausses: ok.filter(x => x.nouveau > x.ancien).length, baisses: ok.filter(x => x.nouveau < x.ancien).length, produits: asins.length,
            bb: bbTotal ? bbAvec / bbTotal : null, gagnees, perdues, periode: somme(debut.getTime(), Date.now()), avant: somme(avant.getTime(), debut.getTime()), parPays,
            top: [...parProduit.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 8) };
    } catch (e) { repBilan = { erreur: String(e.message || e).slice(0, 150) }; }
    repBilanCharge = false;
    const z2 = document.getElementById('rep-bilan'); if (z2) z2.innerHTML = contenuBilanRepricer();
}
function contenuBilanRepricer() {
    const b = repBilan;
    const boutons = `<div class="rep-bilan-jours">${[7, 30, 90].map(j => `<button type="button" class="${b && b.jours === j ? 'actif' : ''}" onclick="chargerBilanRepricer(${j})">${j} jours</button>`).join('')}</div>`;
    if (!b) return `${boutons}<p class="kpi-sous">Choisissez une période pour calculer le bilan.</p>`;
    if (b.erreur) return `${boutons}<p class="kpi-sous">Bilan indisponible : ${escapeHtml(b.erreur)}</p>`;
    if (!b.total) return `${boutons}<p class="kpi-sous">Aucun prix changé par le repricer sur ${b.jours} jours.</p>`;
    const nf = (n) => Number(n).toLocaleString('fr-FR');
    const evo = (a, av) => av > 0 ? ` <small style="color:${a >= av ? 'var(--success)' : 'var(--danger)'}">${a >= av ? '+' : '−'}${Math.abs(Math.round((a - av) / av * 100))} %</small>` : '';
    const tuile = (lib, val, sous) => `<div class="rep-bilan-tuile"><b>${lib}</b><span>${val}</span>${sous ? `<small>${sous}</small>` : ''}</div>`;
    const nom = (a) => (products.find(p => String(p.asin || '').toUpperCase() === a) || {}).nom || a;
    const pays = Object.entries(b.parPays).sort((x, y) => y[1] - x[1]).map(([c, n]) => `${(REP_PAYS[c] || [c])[0]} ${nf(n)}`).join(' · ');
    return `${boutons}<div class="rep-bilan-grille">
        ${tuile('Prix changés', nf(b.total), `${nf(b.hausses)} hausses · ${nf(b.baisses)} baisses${b.refus ? ` · ${nf(b.refus)} refusés` : ''}`)}
        ${tuile('Produits concernés', nf(b.produits), pays)}
        ${tuile('Temps avec la Buy Box', b.bb != null ? Math.round(b.bb * 100) + ' %' : '—', `gagnée ${nf(b.gagnees)} fois · perdue ${nf(b.perdues)} fois (France)`)}
        ${tuile('Ventes de ces produits', nf(b.periode.u) + ' u.' + evo(b.periode.u, b.avant.u), `${nf(b.avant.u)} u. les ${b.jours} jours d'avant`)}
        ${tuile('Chiffre d\'affaires', fmtEur(b.periode.ca) + evo(b.periode.ca, b.avant.ca), `${fmtEur(b.avant.ca)} avant`)}
        ${tuile('Bénéfice', fmtEur(b.periode.b) + evo(b.periode.b, b.avant.b), `${fmtEur(b.avant.b)} avant${b.periode.u ? ` · ${fmtEur(b.periode.b / b.periode.u)}/u` : ''}`)}
    </div>
    <details style="margin-top:8px;"><summary>Produits les plus souvent modifiés</summary><div class="products-table"><table class="achats-table"><thead><tr><th>Produit</th><th class="num">Changements</th><th class="num">Prix au début</th><th class="num">Dernier prix</th></tr></thead><tbody>
        ${b.top.map(([a, e]) => `<tr style="cursor:default;"><td class="c-prod"><div class="achat-nom">${escapeHtml(nom(a))}</div><div class="sous-prix">${escapeHtml(a)}</div></td><td class="num">${nf(e.n)}</td><td class="num">${e.premier != null ? fmtEur(e.premier) : '—'}</td><td class="num"><strong>${e.dernier != null ? fmtEur(e.dernier) : '—'}</strong></td></tr>`).join('')}</tbody></table></div></details>
    <p class="kpi-sous" style="margin-top:6px;">Les ventes comparent les ${b.jours} derniers jours aux ${b.jours} jours précédents, pour les seuls produits dont le repricer a changé le prix. La saison et le stock jouent aussi : c'est une indication, pas une preuve.</p>`;
}
function blocBilanRepricer() {
    return `<details class="emp-panneau rep-bilan" ${repBilan ? 'open' : ''} ontoggle="if(this.open && !repBilan) chargerBilanRepricer(30)"><summary><strong>📊 Bilan du repricer</strong> <span class="kpi-sous">ce qu'il a changé et ce que ça a donné</span></summary><div id="rep-bilan">${contenuBilanRepricer()}</div></details>`;
}
async function basculerRepricer(on, el) {
    const uid = typeof getEffectiveUserId === 'function' ? getEffectiveUserId() : null;
    if (!uid) { if (el) el.checked = !on; return; }
    if (on && !(await srConfirm('Activer le repricer automatique en France ?\n\nToutes les 30 minutes, Stock Radar changera vos prix sur Amazon.fr selon vos règles (plancher, maximum, baisse limitée par passage). Vous pouvez le couper à tout moment ici.', 'Repricer automatique', false, 'Activer'))) { if (el) el.checked = false; return; }
    const { data, error } = await sb.from('repricer_reglages').upsert({ user_id: uid, actif: !!on, maj: new Date().toISOString() }, { onConflict: 'user_id' }).select().single();
    if (error) { toastError('Repricer', error.message); if (el) el.checked = !on; return; }
    repReglage = data;
    noterReglageRep('Repricer automatique', 'France', on ? 'désactivé' : 'activé', on ? 'activé' : 'désactivé');
    majBadgeRepricer();
    toastSuccess('Repricer', on ? 'Activé : premier passage dans les 30 minutes' : 'Désactivé : plus aucun prix ne sera changé');
    displayRepricer();
}
// Prix du journal dans la devise du pays (livres, zlotys, couronnes hors zone euro)
const prixJ = (j, v) => v == null ? '—' : (REP_PAYS[codePaysRep(j.marketplace)][2] === '€' ? fmtEur(v) : Number(v).toFixed(2).replace('.', ',') + ' ' + REP_PAYS[codePaysRep(j.marketplace)][2]);
function blocJournalRepricer() {
    if (!repJournal.length) return repricerActif() ? '<div class="emp-panneau"><h3 style="margin:0 0 6px;">Prix changés</h3><p class="kpi-sous">Aucun prix changé pour l\'instant.</p></div>' : '';
    const nom = (a) => (products.find(p => String(p.asin || '').toUpperCase() === a) || {}).nom || a;
    return `<div class="emp-panneau"><h3 style="margin:0 0 8px;">Prix changés</h3>
        <div class="products-table"><table class="achats-table"><thead><tr><th>Quand</th><th>Produit</th><th class="num">Buy Box</th><th class="num">Avant</th><th class="num">Après</th><th>Pourquoi</th><th>Amazon</th></tr></thead><tbody>
        ${repJournal.slice(0, 40).map(j => `<tr style="cursor:default;"><td>${new Date(j.created_at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}</td>
            <td class="c-prod"><div class="achat-nom">${escapeHtml(nom(j.asin))}</div><div class="sous-prix">${escapeHtml(j.asin)} · ${escapeHtml(j.sku || '')}${j.marketplace && j.marketplace !== REP_FR ? ` · <strong>${escapeHtml(REP_PAYS[codePaysRep(j.marketplace)][0])}</strong>` : ''}</div></td>
            <td class="num">${prixJ(j, j.buybox)}</td><td class="num">${prixJ(j, j.ancien)}</td><td class="num"><strong>${prixJ(j, j.nouveau)}</strong></td>
            <td class="rep-raison">${escapeHtml(j.raison || '')}${j.contexte ? `<div class="sous-prix">${[j.contexte.bb_moi ? 'vous aviez la Buy Box' : j.contexte.bb_amazon ? 'Buy Box à Amazon' : j.contexte.bb_fba === false ? 'Buy Box à un vendeur FBM' : j.contexte.bb_fba ? 'Buy Box à un vendeur FBA' : '', j.contexte.min_fba != null ? 'moins cher FBA ' + prixJ(j, j.contexte.min_fba) : '', j.contexte.min_fbm != null ? 'moins cher FBM ' + prixJ(j, j.contexte.min_fbm) : '', j.contexte.nb != null ? j.contexte.nb + ' offre(s)' : '', j.contexte.plancher != null ? 'plancher ' + prixJ(j, j.contexte.plancher) : ''].filter(Boolean).join(' · ')}</div>` : ''}</td>
            <td><span class="fiche-statut ${j.statut === 'accepté' ? 'ok' : 'alerte'}">${escapeHtml(j.statut || '')}</span>${j.message ? `<div class="sous-prix">${escapeHtml(j.message)}</div>` : ''}</td></tr>`).join('')}
        </tbody></table></div></div>`;
}
// Range le plancher et le maximum de chaque produit en stock pour le serveur (seulement ce qui a changé ou date de plus de 12 h)
let repBornesEnCours = false;
async function sauverBornesRepricer(toutes) {
    if (repBornesEnCours) return;
    const uid = typeof getEffectiveUserId === 'function' ? getEffectiveUserId() : null;
    if (!uid) return;
    repBornesEnCours = true;
    try {
        const lignes = [];
        for (const d of toutes) {
            if (d.plancher == null || !(d.g.stock > 0)) continue;
            // On range les bornes de la règle : le serveur ajoute lui-même le minimum et le maximum forcés, et il en déduit celles des
            // autres pays. Ranger les bornes forcées de la France déplaçait aussi les prix à l'étranger.
            const plancher = d.regleMin ?? d.plancher;
            const ex = repProduits.get(d.asin + '|' + REP_FR);
            const plafond = (d.regleMin != null ? d.regleMax : d.plafond) ?? null;
            const recent = ex && ex.bornes_maj && Date.now() - new Date(ex.bornes_maj).getTime() < 12 * 36e5;
            const autoId = d.auto ? d.auto.id : null;
            if (ex && recent && Number(ex.plancher) === plancher && (ex.plafond == null ? null : Number(ex.plafond)) === plafond && (ex.regle_auto_id ?? null) === autoId && !!ex.alerte_bornes === !!d.alerteBornes) continue;
            lignes.push({ user_id: uid, asin: d.asin, marketplace: REP_FR, regle_id: ex?.regle_id ?? null, prix_max: ex?.prix_max ?? null, actif: ex?.actif ?? true, plancher, plafond, regle_auto_id: autoId, raison_auto: d.raisonAuto || null, alerte_bornes: !!d.alerteBornes, bornes_maj: new Date().toISOString(), maj: new Date().toISOString() });
        }
        for (let i = 0; i < lignes.length; i += 200) {
            const { data, error } = await sb.from('repricer_produits').upsert(lignes.slice(i, i + 200), { onConflict: 'user_id,asin,marketplace' }).select();
            if (error) { console.warn('Repricer bornes :', error.message); break; }
            (data || []).forEach(x => repProduits.set(x.asin + '|' + x.marketplace, x));
        }
    } finally { repBornesEnCours = false; }
}
// « À faire » : produits dont le maximum est passé sous le plancher (coût ou frais qui ont changé)
function lignesAFaireRepricer(ligne) {
    try {
        if (!repricerActif()) return;
        const n = [...repProduits.values()].filter(x => x.alerte_bornes && x.actif !== false).length;
        if (n) ligne(n, 'warn', `Repricer : maximum sous le plancher sur ${n} produit${n > 1 ? 's' : ''}`, 'Le prix reste bloqué au plancher : revoyez le maximum de la règle ou le prix d\'achat', 'Voir', "repFiltre='alerte';switchTab('repricer-regles')");
    } catch (e) { console.warn('À faire (repricer):', e); }
}
// Au chargement de Stock Radar : si le repricer est activé, on rafraîchit ses bornes sans ouvrir la page
async function repricerFond() {
    try {
        await loadRepricer();
        if (repricerActif()) await sauverBornesRepricer(lignesRepricer());
    } catch (e) { console.warn('Repricer :', e); }
}

// ───────── Enregistrements ─────────
async function sauverAffectation(asin, champs) {
    const ex = repProduits.get(asin + '|' + REP_FR);
    const ligne = { asin, marketplace: REP_FR, maj: new Date().toISOString(), regle_id: ex?.regle_id ?? null, prix_max: ex?.prix_max ?? null, actif: ex?.actif ?? true, ...champs };
    const uid = typeof getEffectiveUserId === 'function' ? getEffectiveUserId() : null;
    if (uid) ligne.user_id = uid;
    const { data, error } = await sb.from('repricer_produits').upsert(ligne, { onConflict: 'user_id,asin,marketplace' }).select().single();
    if (error) { toastError('Repricer', error.message); return false; }
    repProduits.set(asin + '|' + REP_FR, data);
    return true;
}
async function basculerProduitRepricer(asin, on) { if (await sauverAffectation(asin, { actif: !!on })) { toastInfo('Repricer', on ? 'Réactivé sur ce produit' : 'Coupé sur ce produit : son prix ne bougera plus'); displayRepricer(); } }
async function attribuerRegle(asin, id) { const nomR = (i) => (repRegles.find(r => r.id === Number(i)) || {}).nom || 'règle par défaut'; const avant = (repProduits.get(asin + '|' + REP_FR) || {}).regle_id; if (await sauverAffectation(asin, { regle_id: id ? Number(id) : null })) { noterReglageRep('Règle du produit', asin + '|FR', nomR(avant), nomR(id)); displayRepricer(); } }
async function enregistrerPrixMax(asin, v) { const n = parseFloat(String(v).replace(',', '.')); if (await sauverAffectation(asin, { prix_max: n > 0 ? n : null })) displayRepricer(); }
async function attribuerRegleLot() {
    const id = Number(document.getElementById('rep-regle-lot')?.value);
    if (!id || !repCoches.size) return;
    let ok = 0;
    for (const a of [...repCoches]) if (await sauverAffectation(a, { regle_id: id })) ok++;
    toastSuccess('Règle attribuée', `${ok} produit(s)`);
    repCoches.clear(); displayRepricer();
}
async function regleParDefaut(id) {
    const ancienne = regleDefaut();
    if (ancienne) { const { error } = await sb.from('repricer_regles').update({ par_defaut: false }).eq('id', ancienne.id); if (error) return toastError('Repricer', error.message); }
    const { error } = await sb.from('repricer_regles').update({ par_defaut: true }).eq('id', id);
    if (error) return toastError('Repricer', error.message);
    await loadRepricer(); displayRepricer();
}
async function supprimerRegle(id) {
    const r = repRegles.find(x => x.id === id);
    if (!r || !(await srConfirm(`Supprimer la règle « ${r.nom} » ? Ses produits repasseront sur la règle par défaut.`))) return;
    const { error } = await sb.from('repricer_regles').delete().eq('id', id);
    if (error) return toastError('Repricer', error.message);
    await loadRepricer(); displayRepricer();
}

// ───────── Formulaire de règle ─────────
const REGLE_VIDE = { nom: '', strategie: 'aligner', ecart: 0.01, ecart_type: 'euro', min_type: 'roi', min_val: 25, max_type: 'bb90', max_val: null, face_fbm: 'ignorer', face_amazon: 'suivre', buybox_absente: 'rien', baisse_max_pct: 10, hausse_pas_pct: 3, nuit_active: false, nuit_debut: 1, nuit_fin: 5, auto_sans_vente_jours: null, auto_sans_vente_regle: null, auto_stock_bas: null, auto_stock_regle: null, auto_age_jours: null, auto_age_regle: null, vendeurs_exclus: '', anti_guerre: false, anti_guerre_baisses: 3, anti_guerre_heures: 24, seul_max: false, avis_min_pct: null, hors_europe: 'suivre', velocite_cible: null, auto_jours_stock: null, auto_jours_stock_regle: null, auto_vieux_jours: null, auto_vieux_regle: null };
function editerRegle(id, modele) {
    const r = { ...REGLE_VIDE, ...(repRegles.find(x => x.id === id) || modele || {}) };
    let m = document.getElementById('rep-regle-modal');
    if (!m) { m = document.createElement('div'); m.id = 'rep-regle-modal'; m.className = 'modal'; m.addEventListener('click', e => { if (e.target === m) m.style.display = 'none'; }); document.body.appendChild(m); }
    const sel = (v, x) => String(v) === String(x) ? ' selected' : '';
    const chk = (v, x) => String(v) === String(x) ? ' checked' : '';
    const autres = repRegles.filter(x => x.id !== id);
    const optsR = (v) => `<option value="">— aucune —</option>` + autres.map(x => `<option value="${x.id}"${sel(v, x.id)}>${escapeHtml(x.nom)}</option>`).join('');
    const heures = (v) => Array.from({ length: 24 }, (_, h) => `<option value="${h}"${sel(v, h)}>${h} h</option>`).join('');
    const objectifs = (v, avecMax) => `<option value="roi"${sel(v, 'roi')}>ROI (%)</option><option value="marge"${sel(v, 'marge')}>Marge (% du prix)</option><option value="profit"${sel(v, 'profit')}>Profit (€ par unité)</option>` + (avecMax ? `<option value="bb90"${sel(v, 'bb90')}>Buy Box moyenne 90 jours</option><option value="fixe"${sel(v, 'fixe')}>Prix fixe saisi par produit</option>` : '');
    m.innerHTML = `<div class="modal-content" role="dialog" aria-labelledby="rep-titre" style="max-width:600px;">
        <span class="close-modal" onclick="document.getElementById('rep-regle-modal').style.display='none'" aria-label="Fermer">&times;</span>
        <h2 id="rep-titre">${id ? 'Modifier la règle' : 'Nouvelle règle'}</h2>
        <form id="rep-form" class="rep-form" onsubmit="event.preventDefault();enregistrerRegle(${id || 'null'})">
            <label>Nom<input type="text" name="nom" required maxlength="60" value="${escapeHtml(r.nom)}" placeholder="Ex. 25 % de marge"></label>
            <fieldset><legend>Face à un concurrent qui a la Buy Box</legend>
                <label class="rep-choix"><input type="radio" name="strategie" value="aligner"${chk(r.strategie, 'aligner')}> S'aligner au même prix</label>
                <label class="rep-choix"><input type="radio" name="strategie" value="dessous"${chk(r.strategie, 'dessous')}> Passer en dessous de <input type="number" name="ecart" step="0.01" min="0.01" max="50" value="${r.ecart}" style="width:80px;"> <select name="ecart_type"><option value="euro"${sel(r.ecart_type, 'euro')}>€</option><option value="pct"${sel(r.ecart_type, 'pct')}>%</option></select></label>
                <label class="rep-choix"><input type="radio" name="strategie" value="velocite"${chk(r.strategie, 'velocite')}> Vitesse de vente (marque propre, seul vendeur) : viser <input type="number" name="velocite_cible" min="1" max="10000" value="${r.velocite_cible ?? ''}" style="width:80px;"> ventes sur 30 jours</label>
                <p class="kpi-sous" style="margin:0 0 6px 26px;">Ignore les concurrents : le prix monte si vous vendez plus que l'objectif, baisse si vous vendez moins (un changement par jour au plus, du pas de « hausse par passage »).</p>
                <div class="rep-ligne"><label>Vendeurs FBM (sans Prime) <select name="face_fbm"><option value="ignorer"${sel(r.face_fbm, 'ignorer')}>les ignorer</option><option value="suivre"${sel(r.face_fbm, 'suivre')}>les suivre aussi</option></select></label></div>
                <div class="rep-ligne"><label>Quand Amazon a la Buy Box <select name="face_amazon"><option value="suivre"${sel(r.face_amazon, 'suivre')}>le concurrencer</option><option value="laisser"${sel(r.face_amazon, 'laisser')}>ne pas bouger</option></select></label></div>
                <div class="rep-ligne"><label>Ignorer les vendeurs sous <input type="number" name="avis_min_pct" min="0" max="100" value="${r.avis_min_pct ?? ''}" style="width:70px;"> % d'avis positifs</label></div>
                <div class="rep-ligne"><label>Vendeurs qui expédient hors d'Europe <select name="hors_europe"><option value="suivre"${sel(r.hors_europe, 'suivre')}>les suivre</option><option value="ignorer"${sel(r.hors_europe, 'ignorer')}>les ignorer</option></select></label></div>
                <label class="rep-choix"><input type="checkbox" name="anti_guerre"${r.anti_guerre ? ' checked' : ''}> Anti-guerre des prix : ne plus suivre un vendeur qui a baissé <input type="number" name="anti_guerre_baisses" min="2" max="20" value="${r.anti_guerre_baisses}" style="width:60px;"> fois en <input type="number" name="anti_guerre_heures" min="1" max="72" value="${r.anti_guerre_heures}" style="width:60px;"> h</label>
                <label class="rep-choix"><input type="checkbox" name="seul_max"${r.seul_max ? ' checked' : ''}> Seul vendeur ou concurrents en rupture : passer au maximum d'un coup (au lieu de monter par paliers)</label>
                <label>Vendeurs à ignorer (identifiants vendeur, séparés par un espace ou une virgule)<input type="text" name="vendeurs_exclus" value="${escapeHtml(r.vendeurs_exclus || '')}" placeholder="A1B2C3D4E5F6G7"></label>
            </fieldset>
            <fieldset class="rep-fenetre"><legend>Fenêtre de prix : le repricer reste bloqué entre ces deux limites</legend>
                <div class="rep-ligne"><label>Entre <input type="number" name="fen_min" step="0.1" value="${r.min_type === r.max_type && ['roi', 'marge', 'profit'].includes(r.min_type) ? r.min_val : ''}" style="width:80px;" oninput="remplirFenetreRep(this.form)"></label>
                    <label>et <input type="number" name="fen_max" step="0.1" value="${r.min_type === r.max_type && ['roi', 'marge', 'profit'].includes(r.min_type) ? (r.max_val ?? '') : ''}" style="width:80px;" oninput="remplirFenetreRep(this.form)"></label>
                    <select name="fen_type" aria-label="Unité de la fenêtre" onchange="remplirFenetreRep(this.form)"><option value="marge"${sel(r.min_type === r.max_type ? r.min_type : 'marge', 'marge')}>% de marge</option><option value="roi"${sel(r.min_type === r.max_type ? r.min_type : '', 'roi')}>% de ROI</option><option value="profit"${sel(r.min_type === r.max_type ? r.min_type : '', 'profit')}>€ de profit par unité</option></select></div>
                <p class="kpi-sous" style="margin:0;">Exemple : entre 11 et 18 % de marge. La marge, c'est le bénéfice divisé par le prix de vente. Ce raccourci remplit les deux cases ci-dessous ; vous pouvez aussi les régler séparément (par exemple un maximum à la Buy Box moyenne 90 jours).</p>
            </fieldset>
            <fieldset><legend>Ne jamais descendre sous</legend>
                <div class="rep-ligne"><select name="min_type">${objectifs(r.min_type, false)}</select><input type="number" name="min_val" step="0.01" required value="${r.min_val}" style="width:100px;"></div>
            </fieldset>
            <fieldset><legend>Ne jamais monter au-dessus de</legend>
                <div class="rep-ligne"><select name="max_type" onchange="this.form.max_val.style.display=['roi','profit','marge'].includes(this.value)?'':'none'">${objectifs(r.max_type, true)}</select><input type="number" name="max_val" step="0.01" value="${r.max_val ?? ''}" style="width:100px;${['roi', 'profit', 'marge'].includes(r.max_type) ? '' : 'display:none;'}"></div>
            </fieldset>
            <fieldset><legend>Pas de Buy Box affichée</legend>
                <label class="rep-choix"><input type="radio" name="buybox_absente" value="rien"${chk(r.buybox_absente, 'rien')}> Suivre le FBA le moins cher</label>
                <label class="rep-choix"><input type="radio" name="buybox_absente" value="baisser"${chk(r.buybox_absente, 'baisser')}> Baisser de 0,01 € à chaque passage jusqu'à ce qu'elle réapparaisse (jamais sous le plancher)</label>
            </fieldset>
            <fieldset><legend>Vitesse</legend>
                <div class="rep-ligne"><label>Baisse max par passage <input type="number" name="baisse_max_pct" min="1" max="50" step="1" value="${r.baisse_max_pct}" style="width:70px;"> %</label><label>Hausse par passage <input type="number" name="hausse_pas_pct" min="1" max="20" step="1" value="${r.hausse_pas_pct}" style="width:70px;"> %</label></div>
            </fieldset>
            <fieldset><legend>Pause de nuit</legend>
                <label class="rep-choix"><input type="checkbox" name="nuit_active"${r.nuit_active ? ' checked' : ''}> La nuit, mettre le prix au maximum (les concurrents dorment, les acheteurs de nuit paient plus)</label>
                <div class="rep-ligne"><label>De <select name="nuit_debut">${heures(r.nuit_debut)}</select></label><label>à <select name="nuit_fin">${heures(r.nuit_fin)}</select></label></div>
                <p class="kpi-sous" style="margin:4px 0 0;">Le matin, le prix redescend d'un coup vers la Buy Box, sans la limite de baisse par passage.</p>
            </fieldset>
            <fieldset><legend>Automatisations : passer le produit sur une autre règle</legend>
                <div class="rep-ligne"><label>Si aucune vente depuis <input type="number" name="auto_sans_vente_jours" min="1" max="365" value="${r.auto_sans_vente_jours ?? ''}" style="width:70px;"> jours</label><select name="auto_sans_vente_regle" aria-label="Règle si aucune vente">${optsR(r.auto_sans_vente_regle)}</select></div>
                <div class="rep-ligne"><label>Si le stock tombe à <input type="number" name="auto_stock_bas" min="0" max="999" value="${r.auto_stock_bas ?? ''}" style="width:70px;"> unité(s)</label><select name="auto_stock_regle" aria-label="Règle si stock bas">${optsR(r.auto_stock_regle)}</select></div>
                <div class="rep-ligne"><label>Si le stock a plus de <input type="number" name="auto_age_jours" min="1" max="999" value="${r.auto_age_jours ?? ''}" style="width:70px;"> jours</label><select name="auto_age_regle" aria-label="Règle si stock ancien">${optsR(r.auto_age_regle)}</select></div>
                <div class="rep-ligne"><label>Si Amazon a des unités de plus de <input type="number" name="auto_vieux_jours" min="30" max="999" value="${r.auto_vieux_jours ?? ''}" style="width:70px;"> jours (frais de stockage longue durée)</label><select name="auto_vieux_regle" aria-label="Règle si unités anciennes chez Amazon">${optsR(r.auto_vieux_regle)}</select></div>
                <div class="rep-ligne"><label>Si Amazon compte plus de <input type="number" name="auto_jours_stock" min="1" max="999" value="${r.auto_jours_stock ?? ''}" style="width:70px;"> jours de stock</label><select name="auto_jours_stock_regle" aria-label="Règle si trop de jours de stock">${optsR(r.auto_jours_stock_regle)}</select></div>
                <p class="kpi-sous" style="margin:4px 0 0;">Les deux dernières lignes utilisent le rapport d'ancienneté FBA reçu chaque matin. « Aucune vente » compte depuis la dernière vente ou la dernière réception. ${autres.length ? '' : 'Créez d\'abord une deuxième règle pour pouvoir la choisir ici.'}</p>
            </fieldset>
            <div style="text-align:right;margin-top:12px;"><button type="submit" class="scan-button">Enregistrer</button></div>
        </form></div>`;
    m.style.display = 'block';
    m.scrollTop = 0;
    m.querySelector('input[name=nom]').focus();
}
// Raccourci « fenêtre » : remplit le minimum et le maximum avec la même unité
function remplirFenetreRep(f) {
    const t = f.elements.fen_type.value, mi = f.elements.fen_min.value, ma = f.elements.fen_max.value;
    if (mi !== '') { f.elements.min_type.value = t; f.elements.min_val.value = mi; }
    if (ma !== '') { f.elements.max_type.value = t; f.elements.max_val.value = ma; f.elements.max_val.style.display = ''; }
}
function dupliquerRegle(id) {
    const r = repRegles.find(x => x.id === id);
    if (!r) return;
    const { id: _i, user_id: _u, created_at: _c, par_defaut: _p, ...copie } = r;
    editerRegle(null, { ...copie, nom: (r.nom + ' (copie)').slice(0, 60) });
}
async function enregistrerRegle(id) {
    const f = document.getElementById('rep-form'), v = (n) => f.elements[n];
    const num = (n) => { const x = parseFloat(String(v(n).value).replace(',', '.')); return isFinite(x) ? x : null; };
    const ent = (n) => { const x = parseInt(v(n).value, 10); return isFinite(x) ? x : null; };
    const radio = (n, def) => f.querySelector(`input[name=${n}]:checked`)?.value || def;
    const ligne = { nom: v('nom').value.trim(), strategie: radio('strategie', 'aligner'), ecart: num('ecart') || 0.01, ecart_type: v('ecart_type').value,
        face_fbm: v('face_fbm').value, face_amazon: v('face_amazon').value, ignorer_fbm: v('face_fbm').value === 'ignorer',
        vendeurs_exclus: v('vendeurs_exclus').value.trim().toUpperCase(),
        min_type: v('min_type').value, min_val: num('min_val') ?? 0, max_type: v('max_type').value, max_val: ['roi', 'profit', 'marge'].includes(v('max_type').value) ? num('max_val') : null,
        buybox_absente: radio('buybox_absente', 'rien'), baisse_max_pct: num('baisse_max_pct') || 10, hausse_pas_pct: num('hausse_pas_pct') || 3,
        nuit_active: v('nuit_active').checked, nuit_debut: ent('nuit_debut') ?? 1, nuit_fin: ent('nuit_fin') ?? 5,
        auto_sans_vente_jours: ent('auto_sans_vente_jours'), auto_sans_vente_regle: ent('auto_sans_vente_regle'),
        auto_stock_bas: ent('auto_stock_bas'), auto_stock_regle: ent('auto_stock_regle'),
        auto_age_jours: ent('auto_age_jours'), auto_age_regle: ent('auto_age_regle'),
        velocite_cible: ent('velocite_cible'), avis_min_pct: ent('avis_min_pct'), hors_europe: v('hors_europe').value,
        anti_guerre: v('anti_guerre').checked, anti_guerre_baisses: ent('anti_guerre_baisses') || 3, anti_guerre_heures: ent('anti_guerre_heures') || 24, seul_max: v('seul_max').checked,
        auto_vieux_jours: ent('auto_vieux_jours'), auto_vieux_regle: ent('auto_vieux_regle'),
        auto_jours_stock: ent('auto_jours_stock'), auto_jours_stock_regle: ent('auto_jours_stock_regle') };
    if (ligne.strategie === 'velocite' && !(ligne.velocite_cible > 0)) return toastError('Règle', 'Indiquez le nombre de ventes visées sur 30 jours.');
    if (ligne.max_type === ligne.min_type && !(ligne.max_val > ligne.min_val)) return toastError('Règle', 'Le maximum doit être plus grand que le minimum.');
    if (ligne.min_type === 'marge' && ligne.min_val >= 80) return toastError('Règle', 'Une marge minimum de 80 % ou plus est impossible à tenir.');
    if (ligne.nuit_active && ligne.nuit_debut === ligne.nuit_fin) return toastError('Règle', 'Choisissez deux heures différentes pour la pause de nuit.');
    if (!id) { const uid = typeof getEffectiveUserId === 'function' ? getEffectiveUserId() : null; if (uid) ligne.user_id = uid; if (!repRegles.length) ligne.par_defaut = true; }
    const { error } = id ? await sb.from('repricer_regles').update(ligne).eq('id', id) : await sb.from('repricer_regles').insert(ligne);
    if (error) return toastError('Règle', error.message);
    { const anc = id ? repRegles.find(r => r.id === id) : null;
      const diff = Object.keys(ligne).filter(k => k !== 'user_id' && String(anc ? anc[k] ?? '' : '') !== String(ligne[k] ?? ''));
      if (!anc) noterReglageRep('Règle créée', ligne.nom, null, ligne.nom);
      else if (diff.length) noterReglageRep('Règle modifiée', ligne.nom, diff.map(k => `${k} : ${anc[k] ?? '—'}`).join(' · '), diff.map(k => `${k} : ${ligne[k] ?? '—'}`).join(' · ')); }
    document.getElementById('rep-regle-modal').style.display = 'none';
    toastSuccess('Règle enregistrée', ligne.nom);
    await loadRepricer(); displayRepricer();
}


// ───────── Menu : Dashboard, Prix et règles, Prix changés sont trois vues de la même page ─────────
const REP_VUES = { 'repricer': 'bord', 'repricer-suivi': 'suivi', 'repricer-regles': 'regles', 'repricer-journal': 'journal', 'repricer-reglages': 'audit' };
(function () {
    const ouvrir = switchTab;
    switchTab = function (tab, ...reste) {
        if (!REP_VUES[tab]) { const r0 = ouvrir.call(this, tab, ...reste); try { if (tab === 'frais-changes') afficherChangementsFrais().catch(e => console.warn(e)); if (tab === 'ventes') afficherTendancesVentes(); if (tab === 'reachat' && typeof afficherReachat === 'function') afficherReachat(); } catch (e) { console.warn(e); } return r0; }
        repOnglet = REP_VUES[tab];
        const r = ouvrir.call(this, 'repricer', ...reste);
        if (typeof majMenuActif === 'function') majMenuActif(tab);
        return r;
    };
})();


// ───────── Historique des réglages : qui a changé quoi, quand ─────────
async function noterReglageRep(quoi, cible, avant, apres) {
    try {
        const uid = typeof getEffectiveUserId === 'function' ? getEffectiveUserId() : null; if (!uid) return;
        const txt = (v) => v == null || v === '' ? null : String(v).slice(0, 200);
        if (txt(avant) === txt(apres)) return;
        await sb.from('repricer_audit').insert([{ user_id: uid, qui: (typeof currentUser !== 'undefined' && currentUser && currentUser.email) || '', quoi, cible: txt(cible), avant: txt(avant), apres: txt(apres) }]);
    } catch (e) { console.warn('Historique des réglages :', e); }
}
async function afficherAuditRepricer() {
    const z = document.getElementById('rep-audit'); if (!z) return;
    const uid = typeof getEffectiveUserId === 'function' ? getEffectiveUserId() : null;
    const { data, error } = await sb.from('repricer_audit').select('*').eq('user_id', uid).order('created_at', { ascending: false }).limit(300);
    if (error) { z.innerHTML = `<p class="kpi-sous">Historique indisponible : ${escapeHtml(error.message)}</p>`; return; }
    const nom = (c) => { const a = String(c || '').split('|')[0]; const p = products.find(x => String(x.asin || '').toUpperCase() === a); return p ? p.nom : ''; };
    z.innerHTML = `<p class="kpi-sous" style="margin:0 0 8px;">Chaque changement de règle, de minimum, de maximum, d'interrupteur ou de pays, avec la valeur d'avant et celle d'après. L'historique démarre le 12 décembre 2026.</p>` + ((data || []).length ? `<div class="products-table"><table class="achats-table"><thead><tr><th>Quand</th><th>Qui</th><th>Quoi</th><th>Sur</th><th>Avant</th><th>Après</th></tr></thead><tbody>
        ${data.map(x => `<tr style="cursor:default;"><td>${new Date(x.created_at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}</td><td>${escapeHtml(x.qui || '')}</td><td>${escapeHtml(x.quoi)}</td><td class="c-prod">${nom(x.cible) ? `<div class="achat-nom">${escapeHtml(nom(x.cible))}</div>` : ''}<div class="sous-prix">${escapeHtml(x.cible || '')}</div></td><td>${escapeHtml(x.avant ?? '—')}</td><td><strong>${escapeHtml(x.apres ?? '—')}</strong></td></tr>`).join('')}</tbody></table></div>` : '<p class="kpi-sous">Aucun changement enregistré pour l\'instant.</p>');
}
const majOffresRep = (l) => { const t = l.reduce((m, d) => Math.max(m, d.o && d.o.maj ? new Date(d.o.maj).getTime() : 0), 0); return t ? ` <span title="Dernier relevé des offres concurrentes">Offres relevées à ${new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}.</span>` : ''; };

// ───────── Suivi Buy Box : une ligne par offre et par pays, tout se règle sur la ligne ─────────
let repSuivi = { bb: 'tous', conc: 'tous', prix: 'tous', regle: '', pays: 'TOUS', q: '', parPage: 50, page: 1 };
function setSuivi(k, v) { repSuivi[k] = v; if (k !== 'page') repSuivi.page = 1; displayRepricer(); }
function blocSuiviRepricer(toutes) {
    const actifs = paysActifsRep(), F = repSuivi;
    if (F.pays !== 'TOUS' && !actifs.includes(F.pays)) F.pays = 'TOUS';
    let l = [].concat(...actifs.filter(c => F.pays === 'TOUS' || c === F.pays).map(c => lignesPaysRep(c, toutes)));
    const amz = (d) => !!d.o.amazon_present || REP_AMAZON.has(String(d.o.buybox_vendeur || ''));
    const nbOffres = (d) => Number(d.o.nb_offres) || (Array.isArray(d.o.offres_detail) ? d.o.offres_detail.length : 0);
    const position = (d) => { const det = Array.isArray(d.o.offres_detail) ? d.o.offres_detail : null; if (!det || !d.mon) return null; return det.filter(x => !x.m && Number(x.p) < d.mon - 0.005).length + 1; };
    const filtres = {
        bb: [['tous', 'Toutes'], ['moi', 'Je l\'ai', d => d.o.buybox_moi], ['pas', 'Je ne l\'ai pas', d => !d.o.buybox_moi && d.o.buybox_prix], ['amazon', 'Amazon l\'a', d => REP_AMAZON.has(String(d.o.buybox_vendeur || ''))], ['aucune', 'Pas de Buy Box', d => !d.o.buybox_prix]],
        conc: [['tous', 'Toutes'], ['amazon', 'Amazon présent', amz], ['dispute', 'Disputée', d => nbOffres(d) > 1], ['seul', 'Seul vendeur', d => nbOffres(d) <= 1]],
        prix: [['tous', 'Tous'], ['min', 'Au plancher', d => d.plancher != null && Math.abs(d.mon - d.plancher) < 0.01], ['max', 'Au maximum', d => d.plafond != null && Math.abs(d.mon - d.plafond) < 0.01], ['aligne', 'Au prix de la Buy Box', d => d.o.buybox_prix && Math.abs(d.mon - Number(d.o.buybox_prix)) < 0.01], ['force', 'Min / max forcé', d => { const b = repProduits.get(d.asin + '|' + REP_PAYS[d.pays][1]) || {}; return Number(b.prix_min) > 0 || Number(b.prix_max) > 0; }], ['coupe', 'Repricing coupé', d => d.etat === 'coupe' || d.coupe]],
    };
    const base = l;
    for (const k of ['bb', 'conc', 'prix']) { const f = filtres[k].find(x => x[0] === F[k]); if (f && f[2]) l = l.filter(f[2]); }
    if (F.regle) l = l.filter(d => d.regle && String(d.regle.id) === String(F.regle));
    const q = F.q.trim().toLowerCase();
    if (q) l = l.filter(d => String(d.g.nom || '').toLowerCase().includes(q) || d.asin.toLowerCase().includes(q));
    // Les offres qui n'ont pas la Buy Box d'abord, puis par nom ; les produits sans nom à la fin
    l.sort((a, b) => (a.g.nom ? 0 : 1) - (b.g.nom ? 0 : 1) || (a.o.buybox_moi ? 1 : 0) - (b.o.buybox_moi ? 1 : 0) || (a.g.nom || a.asin).localeCompare(b.g.nom || b.asin) || a.pays.localeCompare(b.pays));
    const pages = Math.max(1, Math.ceil(l.length / F.parPage)); if (F.page > pages) F.page = pages;
    const vue = l.slice((F.page - 1) * F.parPage, F.page * F.parPage);
    const rangee = (k, lib) => `<div class="rep-suivi-filtre"><span>${lib}</span>${filtres[k].map(f => `<button type="button" class="pastille-pays" aria-pressed="${F[k] === f[0]}" onclick="setSuivi('${k}','${f[0]}')">${f[1]}${f[2] ? ` <small>${base.filter(f[2]).length}</small>` : ''}</button>`).join('')}</div>`;
    const px = (d, v) => v == null ? '—' : prixJ({ marketplace: REP_PAYS[d.pays][1] }, Number(v));
    const ligne = (d) => {
        const M = REP_PAYS[d.pays][1], b = repProduits.get(d.asin + '|' + M) || {}, fr = d.pays === 'FR';
        const coupe = b.actif === false || (fr && d.etat === 'coupe');
        const pos = position(d), nb = nbOffres(d), part = fr && typeof partBuyBox === 'function' ? partBuyBox(d.asin) : NaN;
        const incoherent = Number(b.prix_min) > 0 && Number(b.prix_max) > 0 && Number(b.prix_min) > Number(b.prix_max);
        const etatBb = d.o.buybox_moi ? ['ok', 'Buy Box'] : !d.o.buybox_prix ? ['neutre', 'pas de Buy Box'] : REP_AMAZON.has(String(d.o.buybox_vendeur || '')) ? ['alerte', 'Amazon'] : ['ko', 'perdue'];
        return `<tr style="cursor:default;" class="${coupe ? 'rep-coupe' : ''}">
            <td class="c-prod"><div class="achat-nom">${escapeHtml(d.g.nom || d.asin)}</div><div class="sous-prix">${typeof boutonCopier === 'function' ? boutonCopier(d.asin, 'ASIN') : ''}${escapeHtml(d.asin)} · <a href="#" onclick="openAmazon('${escapeHtml(d.asin)}');return false;">Amazon</a> · <a href="#" onclick="openKeepa('${escapeHtml(d.asin)}');return false;">Keepa</a></div></td>
            <td>${DRAPEAUX_REP[d.pays] || ''} ${d.pays}</td>
            <td>${fr ? `<select onchange="attribuerRegle('${d.asin}', this.value)" aria-label="Règle">${repRegles.map(r => `<option value="${r.id}"${d.regle && r.id === d.regle.id ? ' selected' : ''}>${escapeHtml(r.nom)}</option>`).join('')}</select>` : escapeHtml(d.regle ? d.regle.nom : '—')}</td>
            <td class="num"><strong>${px(d, d.mon)}</strong></td>
            <td class="num">${px(d, d.o.buybox_prix)}<div><span class="fiche-statut ${etatBb[0] === 'ok' ? 'ok' : 'alerte'}">${etatBb[1]}</span></div></td>
            <td class="num">${pos != null ? `${pos}<small> / ${nb || '?'}</small>` : '—'}${amz(d) ? '<div class="sous-prix">Amazon présent</div>' : ''}</td>
            <td class="num">${px(d, d.plancher)} → ${px(d, d.plafond)}${incoherent ? '<div class="sous-prix" style="color:var(--danger)">⚠ minimum forcé au-dessus du maximum</div>' : ''}</td>
            <td class="num rep-forces"><input type="text" inputmode="decimal" value="${Number(b.prix_min) > 0 ? String(b.prix_min).replace('.', ',') : ''}" placeholder="min" onchange="forcerBorneRep('${d.asin}','${d.pays}','prix_min',this.value)" aria-label="Minimum forcé"><input type="text" inputmode="decimal" value="${Number(b.prix_max) > 0 ? String(b.prix_max).replace('.', ',') : ''}" placeholder="max" onchange="forcerBorneRep('${d.asin}','${d.pays}','prix_max',this.value)" aria-label="Maximum forcé"></td>
            <td class="num">${fr && d.profit != null ? `${d.profit >= 0 ? '+' : ''}${fmtEur(d.profit)}<div class="sous-prix">ROI ${Math.round(d.roi * 100)} % · marge ${Math.round(d.marge * 100)} %</div>` : '—'}</td>
            <td class="num">${isFinite(part) ? Math.round(part * 100) + ' %' : '—'}</td>
            <td><label class="rep-mini-int"><input type="checkbox" role="switch" ${coupe ? '' : 'checked'} onchange="basculerOffreRep('${d.asin}','${d.pays}',this.checked)" aria-label="Repricing sur cette offre"><span>${coupe ? 'coupé' : 'actif'}</span></label></td></tr>`;
    };
    return `<div class="emp-panneau">
        <p class="kpi-sous" style="margin:0 0 10px;">Une ligne par offre et par pays. La règle, le minimum et le maximum forcés et l'interrupteur se règlent directement sur la ligne.${majOffresRep(base)}</p>
        <div class="pastilles-pays" role="group" aria-label="Pays"><button type="button" class="pastille-pays" aria-pressed="${F.pays === 'TOUS'}" onclick="setSuivi('pays','TOUS')">Tous</button>${actifs.map(c => `<button type="button" class="pastille-pays" aria-pressed="${F.pays === c}" onclick="setSuivi('pays','${c}')">${DRAPEAUX_REP[c] || ''} ${REP_PAYS[c][0]}</button>`).join('')}</div>
        ${rangee('bb', 'Buy Box')}${rangee('conc', 'Concurrence')}${rangee('prix', 'Prix')}
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin:10px 0;align-items:center;">
            <input type="search" class="search-input" style="max-width:260px;" placeholder="Rechercher un produit ou un ASIN" value="${escapeHtml(F.q)}" oninput="repSuivi.q=this.value;repSuivi.page=1;clearTimeout(window._repS);window._repS=setTimeout(displayRepricer,300)">
            <select onchange="setSuivi('regle', this.value)" aria-label="Règle"><option value="">Toutes les règles</option>${repRegles.map(r => `<option value="${r.id}"${String(F.regle) === String(r.id) ? ' selected' : ''}>${escapeHtml(r.nom)}</option>`).join('')}</select>
            <span class="kpi-sous" style="margin-left:auto;">${l.length} offre(s) · </span>
            <select onchange="setSuivi('parPage', parseInt(this.value))" aria-label="Lignes par page">${[50, 100, 300, 500].map(n => `<option value="${n}"${F.parPage === n ? ' selected' : ''}>${n} par page</option>`).join('')}</select>
            <button type="button" class="scan-button export" ${F.page <= 1 ? 'disabled' : ''} onclick="setSuivi('page', ${F.page - 1})">‹</button><span class="kpi-sous">${F.page} / ${pages}</span><button type="button" class="scan-button export" ${F.page >= pages ? 'disabled' : ''} onclick="setSuivi('page', ${F.page + 1})">›</button>
        </div>
        <div class="products-table"><table class="achats-table rep-table"><thead><tr><th>Produit</th><th>Pays</th><th>Règle</th><th class="num">Mon prix</th><th class="num">Buy Box</th><th class="num" title="Votre rang par le prix parmi les offres">Position</th><th class="num">Plancher → max</th><th class="num" title="Minimum et maximum forcés pour ce produit dans ce pays : ils passent devant ceux de la règle. Laissez vide pour suivre la règle.">Min / max forcés</th><th class="num">Profit</th><th class="num" title="Part du temps avec la Buy Box sur 7 jours (France)">Part BB 7 j</th><th>Repricing</th></tr></thead><tbody>
        ${vue.map(ligne).join('') || '<tr><td colspan="11" class="kpi-sous" style="text-align:center;padding:20px;">Aucune offre avec ces filtres.</td></tr>'}</tbody></table></div>
        <p class="kpi-sous" style="margin-top:8px;">Hors de France : la règle est celle du produit en France, et le profit n'est pas encore calculé par pays.</p></div>`;
}
// Interrupteur du repricing pour une offre dans un pays
async function basculerOffreRep(asin, pays, on) {
    const uid = typeof getEffectiveUserId === 'function' ? getEffectiveUserId() : null; if (!uid) return;
    if (pays === 'FR') { if (await sauverAffectation(asin, { actif: !!on })) { noterReglageRep('Repricing ' + (on ? 'réactivé' : 'coupé'), asin + '|FR', on ? 'coupé' : 'actif', on ? 'actif' : 'coupé'); displayRepricer(); } return; }
    const M = REP_PAYS[pays][1];
    const { data, error } = await sb.from('repricer_produits').upsert({ user_id: uid, asin, marketplace: M, actif: !!on, maj: new Date().toISOString() }, { onConflict: 'user_id,asin,marketplace' }).select().single();
    if (error) return toastError('Repricer', error.message);
    repProduits.set(asin + '|' + M, data);
    noterReglageRep('Repricing ' + (on ? 'réactivé' : 'coupé'), asin + '|' + pays, on ? 'coupé' : 'actif', on ? 'actif' : 'coupé');
    displayRepricer();
}
// Minimum ou maximum forcé pour un produit dans un pays (vide = suivre la règle)
async function forcerBorneRep(asin, pays, champ, v) {
    const uid = typeof getEffectiveUserId === 'function' ? getEffectiveUserId() : null; if (!uid) return;
    const n = parseFloat(String(v).replace(',', '.')), val = n > 0 ? Math.round(n * 100) / 100 : null;
    const M = REP_PAYS[pays][1], avant = (repProduits.get(asin + '|' + M) || {})[champ] ?? null;
    const { data, error } = await sb.from('repricer_produits').upsert({ user_id: uid, asin, marketplace: M, [champ]: val, maj: new Date().toISOString() }, { onConflict: 'user_id,asin,marketplace' }).select().single();
    if (error) return toastError('Repricer', error.message);
    repProduits.set(asin + '|' + M, data);
    noterReglageRep(champ === 'prix_min' ? 'Minimum forcé' : 'Maximum forcé', asin + '|' + pays, avant, val);
    toastSuccess('Repricer', val ? `${champ === 'prix_min' ? 'Minimum' : 'Maximum'} forcé à ${String(val).replace('.', ',')} ${REP_PAYS[pays][2]} (${REP_PAYS[pays][0]})` : 'Retour à la règle');
    displayRepricer();
}


// ───────── Changements de frais Amazon : repérés sur les frais réels de vos ventes ─────────
// Pour chaque produit et chaque pays, la dernière vente FBA est comparée à la précédente au même prix (à 3 % près).
function changementsFrais(jours = 45) {
    const asinDe = new Map(products.map(p => [p.id, p]));
    const par = new Map();
    (ventes || []).forEach(v => {
        if (!String(v.notes || '').includes('frais réels') || !(Number(v.frais) > 0) || !(Number(v.quantite) > 0) || v.canal !== 'Amazon FBA') return;
        const p = asinDe.get(v.produit_id); if (!p || !p.asin) return;
        const k = String(p.asin).toUpperCase() + '|' + (v.marketplace || 'amazon.fr');
        if (!par.has(k)) par.set(k, { produit: p, marche: v.marketplace || 'amazon.fr', l: [] });
        par.get(k).l.push({ d: String(v.date_vente).slice(0, 10), fu: Number(v.frais) / Number(v.quantite), pu: Number(v.prix_unitaire) || Number(v.prix_total) / Number(v.quantite) });
    });
    const depuis = new Date(Date.now() - jours * 864e5).toISOString().slice(0, 10), out = [];
    par.forEach(e => {
        e.l.sort((a, b) => a.d.localeCompare(b.d));
        const der = e.l[e.l.length - 1]; if (!der || der.d < depuis) return;
        const prec = [...e.l].reverse().find(x => x !== der && x.d < der.d && Math.abs(x.pu - der.pu) <= der.pu * 0.03);
        if (!prec) return;
        const ecart = der.fu - prec.fu;
        if (Math.abs(ecart) < Math.max(0.3, prec.fu * 0.05)) return;
        out.push({ produit: e.produit, marche: e.marche, date: der.d, avant: prec.fu, apres: der.fu, ecart, prix: der.pu, dateAvant: prec.d, part: der.fu / der.pu });
    });
    return out.sort((a, b) => b.date.localeCompare(a.date) || Math.abs(b.ecart) - Math.abs(a.ecart));
}
async function afficherChangementsFrais() {
    const z = document.getElementById('frais-changes-container'); if (!z) return;
    const uid = typeof getEffectiveUserId === 'function' ? getEffectiveUserId() : null;
    const tuile = (lib, val, sous) => `<div class="rep-tuile"><b>${lib}</b><span>${val}</span><small>${sous}</small></div>`;
    const nomA = (a) => (products.find(p => String(p.asin || '').toUpperCase() === a) || {}).nom || a;
    const sym = (d) => ({ EUR: '€', GBP: '£', PLN: 'zł', SEK: 'kr' }[d] || d || '€');
    const mt = (v, d) => v == null ? '—' : Number(v).toFixed(2).replace('.', ',') + ' ' + sym(d);
    // 1. Barème Amazon : frais annoncés par Amazon pour chaque offre, comparés d'un relevé à l'autre
    let bar = [], nbBar = 0, majBar = null, errBar = '';
    try {
        const r = await sb.from('frais_changements').select('*').eq('user_id', uid).order('created_at', { ascending: false }).limit(500);
        if (r.error) throw r.error; bar = r.data || [];
        const c = await sb.from('frais_bareme').select('maj', { count: 'exact' }).eq('user_id', uid).order('maj', { ascending: false }).limit(1);
        nbBar = c.count || 0; majBar = c.data && c.data[0] ? c.data[0].maj : null;
    } catch (e) { errBar = String(e.message || e).slice(0, 120); }
    const hB = bar.filter(x => Number(x.apres) > Number(x.avant)), bB = bar.filter(x => Number(x.apres) < Number(x.avant));
    const ligneBar = (x) => { const c = codePaysRep(x.marketplace), fba = x.type === 'fba', haut = Number(x.apres) > Number(x.avant);
        return `<tr style="cursor:default;"><td>${new Date(x.created_at).toLocaleDateString('fr-FR')}</td><td class="c-prod"><div class="achat-nom">${escapeHtml(nomA(x.asin))}</div><div class="sous-prix">${escapeHtml(x.asin)}</div></td><td>${DRAPEAUX_REP[c] || ''} ${c}</td><td>${fba ? 'Frais d\'expédition FBA' : 'Commission'}</td><td class="num">${fba ? mt(x.avant, x.devise) : String(x.avant).replace('.', ',') + ' %'}</td><td class="num"><strong>${fba ? mt(x.apres, x.devise) : String(x.apres).replace('.', ',') + ' %'}</strong></td><td class="num"><strong style="color:${haut ? 'var(--danger)' : 'var(--success)'}">${haut ? '▲ +' : '▼ '}${fba ? mt(Number(x.apres) - Number(x.avant), x.devise) : String(Math.round((Number(x.apres) - Number(x.avant)) * 10) / 10).replace('.', ',') + ' pt'}</strong></td><td>${escapeHtml(x.raison === 'tranche de prix' ? `Votre prix a changé (${mt(x.prix_avant, x.devise)} → ${mt(x.prix, x.devise)})` : fba ? 'Barème Amazon modifié' : 'Taux Amazon modifié')}</td></tr>`; };
    // 2. Frais réels des ventes (ce qui a vraiment été prélevé)
    const l = changementsFrais();
    z.innerHTML = `<div class="emp-panneau"><h3 style="margin:0 0 8px;">D'après le barème Amazon</h3>
        <div class="rep-tuiles">
            ${tuile('Offres suivies', nbBar, majBar ? `dernier relevé le ${new Date(majBar).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}` : 'premier relevé en cours')}
            ${tuile('Frais en hausse', hB.length, 'depuis le début du suivi')}
            ${tuile('Frais en baisse', bB.length, 'depuis le début du suivi')}
        </div>
        <p class="kpi-sous" style="margin:10px 0;">Toutes les heures, Stock Radar demande à Amazon les frais exacts de vos offres (frais d'expédition FBA et commission, dans chaque pays où vous vendez) et les compare au relevé précédent. Le suivi a démarré le 12 décembre 2026 : un changement n'apparaît qu'à partir du deuxième relevé d'une offre.</p>
        ${errBar ? `<p class="kpi-sous">Barème indisponible : ${escapeHtml(errBar)}</p>` : bar.length ? `<div class="products-table"><table class="achats-table"><thead><tr><th>Date</th><th>Produit</th><th>Pays</th><th>Frais</th><th class="num">Avant</th><th class="num">Maintenant</th><th class="num">Écart</th><th>Raison</th></tr></thead><tbody>${bar.map(ligneBar).join('')}</tbody></table></div>` : '<p class="kpi-sous">Aucun changement de barème repéré pour l\'instant.</p>'}</div>
    <div class="emp-panneau"><h3 style="margin:0 0 8px;">D'après les frais réellement prélevés sur vos ventes</h3>
        <p class="kpi-sous" style="margin:0 0 10px;">Pour chaque produit et chaque pays, les frais réels de la dernière vente sont comparés à ceux de la vente précédente au même prix (à 3 % près), sur 45 jours. Utile pour l'historique d'avant le suivi du barème ; un écart peut aussi venir d'un frais ponctuel.</p>
        ${l.length ? `<div class="products-table"><table class="achats-table"><thead><tr><th>Date</th><th>Produit</th><th>Pays</th><th class="num">Prix de vente</th><th class="num">Frais avant</th><th class="num">Frais maintenant</th><th class="num">Écart</th><th class="num">Part du prix</th></tr></thead><tbody>
        ${l.slice(0, 300).map(x => `<tr style="cursor:default;"><td>${new Date(x.date + 'T12:00:00').toLocaleDateString('fr-FR')}<div class="sous-prix">avant : ${new Date(x.dateAvant + 'T12:00:00').toLocaleDateString('fr-FR')}</div></td><td class="c-prod"><div class="achat-nom">${escapeHtml(x.produit.nom || '')}</div><div class="sous-prix">${escapeHtml(x.produit.asin || '')}</div></td><td>${escapeHtml(String(x.marche).replace('amazon.', '').toUpperCase())}</td><td class="num">${fmtEur(x.prix)}</td><td class="num">${fmtEur(x.avant)}</td><td class="num"><strong>${fmtEur(x.apres)}</strong></td><td class="num"><strong style="color:${x.ecart > 0 ? 'var(--danger)' : 'var(--success)'}">${x.ecart > 0 ? '▲ +' : '▼ '}${fmtEur(x.ecart)}</strong></td><td class="num">${Math.round(x.part * 100)} %</td></tr>`).join('')}</tbody></table></div>` : '<p class="kpi-sous">Aucun écart repéré sur les 45 derniers jours.</p>'}</div>`;
}

// ───────── Ventes : compteurs des 30 derniers jours avec la tendance contre les 30 jours d'avant ─────────
function afficherTendancesVentes() {
    const z = document.getElementById('ventes-tendances'); if (!z) return;
    const J = 864e5, t1 = Date.now(), t0 = t1 - 30 * J, tm = t0 - 30 * J;
    const calc = (de, a) => { const r = { cmd: 0, u: 0, ca: 0, b: 0, cout: 0 }; (ventes || []).forEach(v => { const d = new Date(String(v.date_vente).slice(0, 10) + 'T12:00:00').getTime(); if (d < de || d >= a) return; const q = Number(v.quantite) || 1; r.cmd++; r.u += q; r.ca += Number(v.prix_total) || 0; r.b += typeof beneficeNet === 'function' ? beneficeNet(v) : (Number(v.benefice) || 0); r.cout += (Number(v.prix_achat_unitaire) || 0) * q; }); return r; };
    const ret = (de, a) => (typeof retours !== 'undefined' ? retours : []).filter(x => { const d = new Date(x.date_retour || x.date || x.created_at || 0).getTime(); return d >= de && d < a; }).reduce((s, x) => s + (Number(x.quantite) || 1), 0);
    const A = calc(t0, t1), B = calc(tm, t0), rA = ret(t0, t1), rB = ret(tm, t0);
    const evo = (a, b, inverse) => { if (!(b > 0)) return ''; const p = Math.round((a - b) / b * 100); if (!p) return '<small>= stable</small>'; const bon = inverse ? p < 0 : p > 0; return `<small style="color:${bon ? 'var(--success)' : 'var(--danger)'}">${p > 0 ? '▲' : '▼'} ${Math.abs(p)} %</small>`; };
    const pct = (x) => isFinite(x) ? String(Math.round(x * 1000) / 10).replace('.', ',') + ' %' : '—';
    const tuile = (lib, val, e) => `<div class="rep-tuile"><b>${lib}</b><span>${val}</span>${e || '<small>&nbsp;</small>'}</div>`;
    const nf = (n) => Number(n).toLocaleString('fr-FR');
    z.innerHTML = `<div class="rep-tuiles" title="30 derniers jours, comparés aux 30 jours précédents">
        ${tuile('Commandes · 30 j', nf(A.cmd), evo(A.cmd, B.cmd))}${tuile('Unités', nf(A.u), evo(A.u, B.u))}${tuile('Ventes', fmtEur(A.ca), evo(A.ca, B.ca))}${tuile('Bénéfice', fmtEur(A.b), evo(A.b, B.b))}
        ${tuile('ROI', A.cout > 0 ? pct(A.b / A.cout) : '—', evo(A.cout > 0 ? A.b / A.cout : 0, B.cout > 0 ? B.b / B.cout : 0))}${tuile('Marge', A.ca > 0 ? pct(A.b / A.ca) : '—', evo(A.ca > 0 ? A.b / A.ca : 0, B.ca > 0 ? B.b / B.ca : 0))}
        ${tuile('Unités retournées', nf(rA), evo(rA, rB, true))}${tuile('% retourné', A.u > 0 ? pct(rA / A.u) : '—', evo(A.u > 0 ? rA / A.u : 0, B.u > 0 ? rB / B.u : 0, true))}</div>`;
}
