// ═══════════════════════════════════════════════════════════════════
// STOCK RADAR — Stockage FBA
// Frais de stockage mensuels d'Amazon (rapport « Frais de stockage mensuels »),
// rattachés à chaque produit par l'ASIN :
//  · page Stock > Stockage FBA : coût par mois, produits les plus chers, surplus à faire revenir ;
//  · coût de stockage dans la fiche produit et dans « Meilleurs produits » ;
//  · alerte « À faire » quand le stockage dépasse ce que rapportent les ventes ;
//  · bénéfice après stockage (stockage réparti sur les unités vendues de chaque produit).
// Le résultat de l'accueil compte déjà le stockage via les opérations Amazon :
// la répartition par produit sert à juger chaque produit, elle ne le déduit pas une 2e fois.
// ═══════════════════════════════════════════════════════════════════

let stockageFba = [], stockageTableAbsente = false, stockageApercu = null, stockageImportEnCours = false;

async function loadStockage() {
    const uid = getUserFilter();
    const lignes = [];
    for (let d = 0; ; d += 1000) {
        let q = sb.from('stockage_fba').select('*').order('mois', { ascending: true }).order('id', { ascending: true }).range(d, d + 999);
        if (uid) q = q.eq('user_id', uid);
        const { data, error } = await q;
        if (error) { stockageTableAbsente = true; stockageFba = []; return; }
        lignes.push(...(data || []));
        if (!data || data.length < 1000) break;
    }
    stockageTableAbsente = false;
    stockageFba = lignes;
    if (document.getElementById('stockage-fba')?.classList.contains('active')) displayStockage();
}

// ───────── Lecture du rapport Amazon ─────────
function analyserRapportStockage(texte) {
    const l = String(texte || '').replace(/^﻿/, '').split(/\r?\n/).filter(x => x.trim());
    if (l.length < 2) return null;
    const h = l[0].split('\t').map(x => x.trim().toLowerCase());
    const c = (n) => h.indexOf(n);
    const iAsin = c('asin'), iFee = c('estimated_monthly_storage_fee'), iMois = c('month_of_charge');
    if (iAsin < 0 || iFee < 0 || iMois < 0) return null;
    const iFnsku = c('fnsku'), iNom = c('product_name'), iPays = c('country_code'), iTaille = c('product_size_tier'),
        iQte = c('average_quantity_on_hand'), iVol = c('estimated_total_item_volume'), iDev = c('currency');
    const num = (s) => parseFloat(String(s || '').replace(',', '.')) || 0;
    const g = new Map();
    for (let i = 1; i < l.length; i++) {
        const x = l[i].split('\t');
        const mois = String(x[iMois] || '').trim().slice(0, 7);
        const asin = String(x[iAsin] || '').trim().toUpperCase();
        if (!/^\d{4}-\d{2}$/.test(mois) || !asin) continue;
        const pays = String(x[iPays] || '').trim().toUpperCase();
        const devise = String(x[iDev] || 'EUR').trim().toUpperCase() || 'EUR';
        const cle = `${mois}|${asin}|${pays}`;
        if (!g.has(cle)) g.set(cle, { cle, mois, asin, pays, devise, fnsku: iFnsku >= 0 ? String(x[iFnsku] || '').trim() : '', nom: iNom >= 0 ? String(x[iNom] || '').trim().slice(0, 200) : '', taille: iTaille >= 0 ? String(x[iTaille] || '').trim() : '', qte_moyenne: 0, volume: 0, frais: 0 });
        const r = g.get(cle);
        r.qte_moyenne += iQte >= 0 ? num(x[iQte]) : 0;
        r.volume += iVol >= 0 ? num(x[iVol]) : 0;
        r.frais += num(x[iFee]);
    }
    const lignes = [...g.values()].filter(r => r.frais > 0 || r.qte_moyenne > 0);
    lignes.forEach(r => {
        const e = r.devise === 'EUR' ? r.frais : (typeof versEur === 'function' ? versEur(r.frais, r.devise, r.mois + '-15') : null);
        r.frais_eur = e == null ? 0 : Math.round(e * 10000) / 10000;
        r.frais = Math.round(r.frais * 10000) / 10000;
        r.qte_moyenne = Math.round(r.qte_moyenne * 1000) / 1000;
        r.volume = Math.round(r.volume * 10000) / 10000;
    });
    const mois = [...new Set(lignes.map(r => r.mois))].sort();
    return { lignes, mois, total: lignes.reduce((s, r) => s + r.frais_eur, 0) };
}

async function traiterRapportStockage(texte, auto) {
    if (typeof chargerTauxBce === 'function') { try { await chargerTauxBce(); } catch (e) { } }
    const a = analyserRapportStockage(texte);
    if (!a || !a.lignes.length) { if (!auto) toastError('Rapport non reconnu', 'Déposez le rapport « Frais de stockage mensuels » de Seller Central (.txt).'); return false; }
    if (auto) return await enregistrerStockage(a, true);
    stockageApercu = a;
    switchTab('stockage-fba');
    displayStockage();
    return true;
}
function previewStockage(input) {
    const f = input.files && input.files[0]; if (!f) return;
    const r = new FileReader();
    r.onload = () => { traiterRapportStockage(String(r.result)); input.value = ''; };
    r.readAsText(f);
}

async function enregistrerStockage(a, silencieux) {
    a = a || stockageApercu; if (!a) return false;
    if (stockageTableAbsente) { toastWarning('Migration à exécuter', 'Exécutez migration-stockage.sql dans Supabase.'); return false; }
    if (stockageImportEnCours) return false;
    stockageImportEnCours = true;
    try {
        const uid = getEffectiveUserId();
        const lignes = a.lignes.map(r => ({ ...r, user_id: uid }));
        for (let i = 0; i < lignes.length; i += 500) {
            const { error } = await sb.from('stockage_fba').upsert(lignes.slice(i, i + 500), { onConflict: 'user_id,cle' });
            if (error) { toastError('Stockage non enregistré', error.message); return false; }
        }
        stockageApercu = null;
        await loadStockage();
        if (!silencieux) toastSuccess('Stockage FBA enregistré', `${a.mois.map(libMois).join(', ')} · ${fmtEur(a.total)}`);
        displayStockage();
        return true;
    } finally { stockageImportEnCours = false; }
}

// ───────── Calculs ─────────
function libMois(m) {
    const [y, mo] = String(m).split('-').map(Number);
    return new Date(y, mo - 1, 15).toLocaleDateString('fr-FR', { month: 'short', year: 'numeric' });
}
function moisStockage() { return [...new Set(stockageFba.map(r => r.mois))].sort(); }
// Frais en euros par ASIN, pour les mois donnés (tous si vide)
function stockageParAsin(listeMois) {
    const ok = listeMois ? new Set(listeMois) : null;
    const m = new Map();
    stockageFba.forEach(r => {
        if (ok && !ok.has(r.mois)) return;
        const a = String(r.asin || '').toUpperCase();
        if (!m.has(a)) m.set(a, { asin: a, nom: r.nom, frais: 0, qte: 0, volume: 0, mois: new Set() });
        const x = m.get(a); x.frais += Number(r.frais_eur) || 0; x.qte += Number(r.qte_moyenne) || 0; x.volume += Number(r.volume) || 0; x.mois.add(r.mois);
        if (!x.nom && r.nom) x.nom = r.nom;
    });
    return m;
}
// Mois de stockage couverts par une période (date ISO de début, '' = tout)
function moisDePeriode(debutISO) {
    const tous = moisStockage();
    return debutISO ? tous.filter(m => m >= String(debutISO).slice(0, 7)) : tous;
}
function derniersMois(n) { return moisStockage().slice(-n); }

// Coût de stockage d'un produit (fiche) : dernier mois connu et 12 derniers mois
function stockageProduit(p) {
    const asin = String(p?.asin || '').toUpperCase();
    if (!asin || !stockageFba.length) return null;
    const tous = moisStockage(), dernier = tous[tous.length - 1];
    const lignes = stockageFba.filter(r => String(r.asin).toUpperCase() === asin);
    if (!lignes.length) return { dernier, mois: 0, an: 0, parUnite: 0 };
    const douze = new Set(tous.slice(-12));
    const mois = lignes.filter(r => r.mois === dernier).reduce((s, r) => s + (Number(r.frais_eur) || 0), 0);
    const qte = lignes.filter(r => r.mois === dernier).reduce((s, r) => s + (Number(r.qte_moyenne) || 0), 0);
    const an = lignes.filter(r => douze.has(r.mois)).reduce((s, r) => s + (Number(r.frais_eur) || 0), 0);
    return { dernier, mois, an, parUnite: qte > 0 ? mois / qte : 0 };
}
function blocStockageFiche(p) {
    const s = stockageProduit(p);
    if (!s) return '';
    if (!s.mois && !s.an) return `<div class="detail-item"><div class="detail-label">Stockage FBA</div><div class="detail-value">Aucun frais sur les mois importés</div></div>`;
    return `<div class="detail-item"><div class="detail-label">Stockage FBA</div><div class="detail-value">${fmtEur(s.mois)} en ${libMois(s.dernier)}${s.parUnite ? ` (${fmtEur(s.parUnite)} / unité / mois)` : ''} · ${fmtEur(s.an)} sur 12 mois</div></div>`;
}

// Ventes et bénéfice par ASIN depuis une date
function ventesParAsin(debutISO) {
    const parId = new Map(products.map(p => [p.id, p]));
    const m = new Map();
    ventes.forEach(v => {
        if (debutISO && String(v.date_vente || '').slice(0, 10) < debutISO) return;
        const p = v.produit_id ? parId.get(v.produit_id) : null;
        let a = String(p?.asin || '').toUpperCase();
        if (!a) { const mm = String(v.notes || '').match(/ASIN:([A-Z0-9]{10})/i); if (mm) a = mm[1].toUpperCase(); }
        if (!a) return;
        if (!m.has(a)) m.set(a, { unites: 0, benefice: 0, ca: 0 });
        const x = m.get(a); x.unites += v.quantite || 1; x.benefice += v.benefice || 0; x.ca += v.prix_total || 0;
    });
    return m;
}
function stockFbaParAsin() {
    const m = new Map();
    products.forEach(p => {
        if (p.vendu || p.invendable) return;
        const a = String(p.asin || '').toUpperCase(); if (!a) return;
        if (!m.has(a)) m.set(a, { fba: 0, id: p.id, nom: p.nom, prixAchat: 0 });
        const x = m.get(a); x.fba += p.qte_fba || 0; if (p.prix_achat > 0) x.prixAchat = p.prix_achat;
    });
    return m;
}

// Mois importés qui tombent dans les 90 derniers jours (stockage facturé le mois suivant)
function moisRecents() { const d = ilYA(95).slice(0, 7); return moisStockage().filter(m => m >= d); }
// Produits encore en stock FBA dont le stockage récent dépasse le bénéfice des ventes sur 90 jours
function produitsStockageTropCher() {
    const trois = moisRecents();
    if (!trois.length) return [];
    const st = stockageParAsin(trois), vt = ventesParAsin(ilYA(90)), parAsin = stockFbaParAsin();
    const out = [];
    st.forEach((s, a) => {
        if (s.frais < 1) return;
        const v = vt.get(a) || { unites: 0, benefice: 0 };
        if ((parAsin.get(a)?.fba || 0) <= 0) return;
        if (s.frais > v.benefice) out.push({ asin: a, nom: parAsin.get(a)?.nom || s.nom, id: parAsin.get(a)?.id, stockage: s.frais, benefice: v.benefice, unites: v.unites, fba: parAsin.get(a)?.fba || 0 });
    });
    return out.sort((x, y) => (y.stockage - y.benefice) - (x.stockage - x.benefice));
}

// Surplus : stock FBA au-delà de 90 jours de ventes (ou sans aucune vente sur 90 jours)
function surplusFba() {
    const vt = ventesParAsin(ilYA(90)), parAsin = stockFbaParAsin();
    const dernier = derniersMois(1), st = stockageParAsin(dernier);
    const out = [];
    parAsin.forEach((p, a) => {
        if (p.fba <= 0) return;
        const v = vt.get(a)?.unites || 0;
        const garder = Math.ceil(v); // 90 jours de ventes
        const surplus = p.fba - garder;
        if (surplus <= 0 || (v > 0 && p.fba < v * 2)) return; // on garde jusqu'à 180 jours de stock
        const s = st.get(a);
        const parUnite = s && s.qte > 0 ? s.frais / s.qte : 0;
        out.push({ asin: a, douteux: !/^B0[A-Z0-9]{8}$/.test(a) && !/^\d{9}[\dX]$/.test(a), id: p.id, nom: p.nom, fba: p.fba, ventes90: v, surplus, jours: v > 0 ? Math.round(p.fba / (v / 90)) : Infinity, coutMois: parUnite * surplus, valeur: (p.prixAchat || 0) * surplus });
    });
    return out.sort((x, y) => (y.coutMois - x.coutMois) || (y.valeur - x.valeur));
}

// ───────── « À faire » ─────────
function lignesAFaireStockage(ligne) {
    try {
        const douteux = products.filter(p => !p.vendu && (p.quantite || 0) > 0 && p.asin && !/^B0[A-Z0-9]{8}$/i.test(p.asin) && !/^\d{9}[\dX]$/.test(p.asin));
        if (douteux.length) ligne(douteux.length, 'warn', `Fiche${douteux.length > 1 ? 's' : ''} en stock avec un ASIN invalide`, 'Souvent l\'EAN mis à la place de l\'ASIN : les ventes Amazon ne s\'y rattachent pas', 'Voir', "switchTab('stock')");
        if (!stockageFba.length) return;
        const l = produitsStockageTropCher();
        if (l.length) ligne(l.length, 'warn', `Produit${l.length > 1 ? 's' : ''} dont le stockage FBA coûte plus que ce qu'ils rapportent`,
            `${fmtEur(l.reduce((s, x) => s + x.stockage, 0))} de stockage récent, ${fmtEur(l.reduce((s, x) => s + Math.max(0, x.benefice), 0))} de bénéfice sur 90 jours`, 'Voir', "switchTab('stockage-fba')");
    } catch (e) { console.warn('À faire (stockage):', e); }
}

// ───────── Page Stock > Stockage FBA ─────────
function displayStockage() {
    const c = document.getElementById('stockage-container');
    if (!c) return;
    const tableau = (list, cols, max) => list.length ? `<div class="products-table"${max ? ' style="max-height:420px;overflow-y:auto;"' : ''}><table class="achats-table"><thead><tr>${cols.map(k => `<th${k[2] ? ' class="num"' : ''}>${k[0]}</th>`).join('')}</tr></thead><tbody>${list.map(x => `<tr style="cursor:default;">${cols.map(k => `<td${k[2] ? ' class="num"' : ''}>${k[1](x)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : '<p class="sous-prix">Aucun.</p>';
    const nom = (x) => `<div class="achat-nom">${x.id ? `<a href="#" onclick="event.preventDefault();openProductModal(${x.id})">${escapeHtml(x.nom || '-')}</a>` : escapeHtml(x.nom || '-')}</div><div class="achat-codes"><span class="code-copiable">${boutonCopier(x.asin, 'ASIN')}<span class="code-lib">ASIN</span><span>${escapeHtml(x.asin || '')}</span></span></div>`;

    let apercu = '';
    if (stockageApercu) {
        const a = stockageApercu;
        apercu = `<div class="retours-aide" style="display:block;"><strong>Rapport prêt :</strong> ${a.mois.map(libMois).join(', ')} · ${a.lignes.length} lignes · ${fmtEur(a.total)} de frais.
            Un mois déjà importé est remplacé, pas ajouté.
            <div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap;"><button type="button" class="scan-button" onclick="enregistrerStockage()">Enregistrer le stockage</button><button type="button" class="scan-button export" onclick="stockageApercu=null;displayStockage()">Annuler</button></div></div>`;
    }
    if (stockageTableAbsente) { c.innerHTML = apercu + '<div class="empty-state"><h3>Migration à exécuter</h3><p>Lancez migration-stockage.sql dans Supabase.</p></div>'; return; }
    if (!stockageFba.length) {
        c.innerHTML = apercu + `<div class="empty-state"><h3>Aucun frais de stockage importé</h3><p>Dans Seller Central : Rapports Expédié par Amazon › Frais de stockage mensuels, choisissez un mois, téléchargez le .txt et déposez-le ici. Un fichier par mois.</p></div>`;
        return;
    }
    const tous = moisStockage();
    const parMois = tous.map(m => ({ m, frais: stockageFba.filter(r => r.mois === m).reduce((s, r) => s + (Number(r.frais_eur) || 0), 0), qte: stockageFba.filter(r => r.mois === m).reduce((s, r) => s + (Number(r.qte_moyenne) || 0), 0) }));
    const max = Math.max(...parMois.map(x => x.frais), 1);
    const dernier = parMois[parMois.length - 1];
    const douze = parMois.slice(-12).reduce((s, x) => s + x.frais, 0);
    // Mois manquants entre le premier et le dernier
    const manquants = [];
    for (let d = new Date(tous[0] + '-15'); ; d.setMonth(d.getMonth() + 1)) {
        const k = d.toISOString().slice(0, 7); if (k > tous[tous.length - 1]) break;
        if (!tous.includes(k)) manquants.push(k);
    }
    const vt = ventesParAsin(ilYA(90)), parAsin = stockFbaParAsin();
    const stDernier = stockageParAsin([dernier.m]), st3 = stockageParAsin(derniersMois(3));
    const chers = [...stDernier.values()].map(s => ({ asin: s.asin, nom: parAsin.get(s.asin)?.nom || s.nom, id: parAsin.get(s.asin)?.id, frais: s.frais, qte: s.qte, trois: st3.get(s.asin)?.frais || 0, benef: vt.get(s.asin)?.benefice || 0, unites: vt.get(s.asin)?.unites || 0 }))
        .sort((a, b) => b.frais - a.frais).slice(0, 50);
    const tropChers = produitsStockageTropCher();
    const surplus = surplusFba();

    c.innerHTML = apercu + `
        <div class="retours-bilan">
            <div><span>Dernier mois importé</span><strong>${fmtEur(dernier.frais)}</strong><small>${libMois(dernier.m)} · ${Math.round(dernier.qte).toLocaleString('fr-FR')} unités en moyenne</small></div>
            <div><span>12 derniers mois importés</span><strong>${fmtEur(douze)}</strong><small>${parMois.slice(-12).length} mois</small></div>
            <div><span>Stockage plus cher que les ventes</span><strong>${tropChers.length}</strong><small>produits encore en stock (${moisRecents().map(libMois).join(', ') || 'aucun mois récent'})</small></div>
            <div><span>Surplus à faire revenir</span><strong>${surplus.reduce((s, x) => s + x.surplus, 0).toLocaleString('fr-FR')}</strong><small>unités sur ${surplus.length} produits</small></div>
        </div>
        ${manquants.length ? `<div class="retours-aide" style="display:block;">Mois non importés : ${manquants.map(libMois).join(', ')}.</div>` : ''}
        <h3 style="font-size:15px;margin:16px 0 8px;">Coût par mois</h3>
        <div class="stockage-barres">${parMois.map(x => `<div class="stockage-barre" title="${libMois(x.m)} : ${fmtEur(x.frais)}"><div class="stockage-val">${Math.round(x.frais)} €</div><div class="stockage-col" style="height:${Math.max(3, Math.round(x.frais / max * 120))}px;"></div><div class="stockage-mois">${libMois(x.m)}</div></div>`).join('')}</div>
        <h3 style="font-size:15px;margin:20px 0 6px;">Stockage plus cher que ce que rapportent les ventes (${tropChers.length})</h3>
        <p class="sous-prix">Produits encore chez Amazon : stockage des mois récents importés (${moisRecents().map(libMois).join(', ') || 'aucun'}) comparé au bénéfice des ventes des 90 derniers jours. Baissez le prix, faites une promo, ou faites revenir le stock.</p>
        ${tableau(tropChers, [['Produit', nom], ['Stock FBA', x => x.fba, 1], ['Vendu 90 j', x => x.unites, 1], ['Bénéfice 90 j', x => fmtEur(x.benefice), 1], ['Stockage récent', x => `<strong style="color:var(--danger);">${fmtEur(x.stockage)}</strong>`, 1]], true)}
        <h3 style="font-size:15px;margin:20px 0 6px;">Surplus : à faire revenir ou liquider (${surplus.length})</h3>
        <p class="sous-prix">Stock FBA au-delà de 6 mois de ventes, ou sans vente depuis 90 jours. « À sortir » garde 90 jours de ventes chez Amazon. Plus le stock vieillit, plus Amazon ajoute un supplément pour stock ancien.</p>
        ${surplus.some(x => x.douteux) ? `<div class="retours-aide" style="display:block;"><strong>${surplus.filter(x => x.douteux).length} fiche(s) avec un ASIN qui n'en est pas un</strong> (souvent l'EAN mis à la place) : leurs ventes Amazon ne s'y rattachent pas, donc leur stock paraît dormant. Corrigez l'ASIN sur la fiche.</div>` : ''}
        ${tableau(surplus, [['Produit', x => nom(x) + (x.douteux ? '<div style="margin-top:4px;"><span class="pill pill-danger">ASIN à corriger</span></div>' : '')], ['Stock FBA', x => x.fba, 1], ['Vendu 90 j', x => x.ventes90, 1], ['Jours de stock', x => x.jours === Infinity ? 'aucune vente' : x.jours, 1], ['À sortir', x => `<strong>${x.surplus}</strong>`, 1], ['Valeur achat', x => fmtEur(x.valeur), 1], ['Stockage / mois', x => x.coutMois ? fmtEur(x.coutMois) : '–', 1]], true)}
        <h3 style="font-size:15px;margin:20px 0 6px;">Les plus chers à stocker en ${libMois(dernier.m)}</h3>
        ${tableau(chers, [['Produit', nom], ['Unités moy.', x => Math.round(x.qte * 10) / 10, 1], ['Par unité', x => x.qte ? fmtEur(x.frais / x.qte) : '–', 1], ['Ce mois', x => `<strong>${fmtEur(x.frais)}</strong>`, 1], ['3 mois', x => fmtEur(x.trois), 1], ['Bénéfice 90 j', x => fmtEur(x.benef), 1]], true)}`;
}

// Réception du rapport envoyé par l'extension
window.addEventListener('message', (e) => {
    if (e.data && e.data.type === 'SR_RAPPORT_STOCKAGE' && typeof e.data.texte === 'string') traiterRapportStockage(e.data.texte, !!e.data.auto);
});
