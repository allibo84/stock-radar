// ═══════════════════════════════════════════════════════════════
// STOCK RADAR — Estimateur de réachat
// Vitesse de vente sur les 90 derniers jours (tous pays), stock et achats en route,
// quantité à racheter pour tenir 7, 15 ou 30 jours, et pays où le produit se vend le plus.
// ═══════════════════════════════════════════════════════════════
let reachat = { jours: 15, q: '', seulement: true, tri: 'acheter' };
const PAYS_REACHAT = { 'amazon.fr': 'FR', 'amazon.de': 'DE', 'amazon.it': 'IT', 'amazon.es': 'ES', 'amazon.nl': 'NL', 'amazon.com.be': 'BE', 'amazon.ie': 'IE', 'amazon.pl': 'PL', 'amazon.se': 'SE', 'amazon.co.uk': 'UK', 'amazon.ae': 'AE', 'amazon.sa': 'SA' };
const NOMS_REACHAT = { FR: 'France', DE: 'Allemagne', IT: 'Italie', ES: 'Espagne', NL: 'Pays-Bas', BE: 'Belgique', IE: 'Irlande', PL: 'Pologne', SE: 'Suède', UK: 'Royaume-Uni', AE: 'Émirats', SA: 'Arabie saoudite', AUTRE: 'Autre' };
function setReachat(k, v) { reachat[k] = v; afficherReachat(); }
// Mouvements de stock des 90 derniers jours : ils servent à retrouver les jours où le produit était en rupture
let reachatMouv = null, reachatMouvUid = null, reachatMouvT = 0, reachatMouvEnCours = false;
async function chargerMouvReachat() {
    const uid = typeof getEffectiveUserId === 'function' ? getEffectiveUserId() : null;
    if (!uid || typeof sb === 'undefined' || reachatMouvEnCours) return false;
    if (reachatMouv && reachatMouvUid === uid && Date.now() - reachatMouvT < 10 * 60000) return false;
    reachatMouvEnCours = true;
    try {
        const depuis = new Date(Date.now() - 91 * 864e5).toISOString(), out = [];
        for (let de = 0; de < 60000; de += 1000) {
            const { data, error } = await sb.from('mouvements').select('produit_id,type,quantite,de_emplacement,vers_emplacement,raison,created_at').eq('user_id', uid).gte('created_at', depuis).order('created_at', { ascending: false }).range(de, de + 999);
            if (error) throw error;
            out.push(...(data || []));
            if (!data || data.length < 1000) break;
        }
        reachatMouv = out; reachatMouvUid = uid; reachatMouvT = Date.now();
        return true;
    } catch (e) { console.warn('Réachat, mouvements :', e.message || e); return false; }
    finally { reachatMouvEnCours = false; }
}
// Pour chaque fiche : variation du stock vendable (FBA + FBM) jour par jour, en remontant depuis aujourd'hui.
// Les recalages d'inventaire sont ignorés : ils corrigent une erreur de saisie, pas un vrai mouvement.
function joursEnStockReachat(ids, vendableAujourdhui, nbJours, ventesParJour) {
    if (!reachatMouv) return null;
    const J = 864e5, vend = (e) => e === 'fba' || e === 'fbm';
    const fin = new Date(); fin.setHours(23, 59, 59, 999);
    const delta = new Array(nbJours).fill(0);     // delta[k] : variation du stock vendable pendant le jour k (0 = aujourd'hui)
    let vus = 0;
    for (const m of reachatMouv) {
        if (!ids.has(m.produit_id)) continue;
        if (m.type === 'ajustement' && /recalage/i.test(m.raison || '')) continue;
        const k = Math.floor((fin.getTime() - new Date(m.created_at).getTime()) / J);
        if (k < 0 || k >= nbJours) continue;
        const q = Number(m.quantite) || 0;
        delta[k] += (vend(m.vers_emplacement) ? q : 0) - (vend(m.de_emplacement) ? q : 0);
        vus++;
    }
    let s = Math.max(0, vendableAujourdhui), enStock = 0;
    for (let k = 0; k < nbJours; k++) {
        const debut = Math.max(0, s - delta[k]);          // stock vendable au matin du jour k
        if (s > 0 || debut > 0 || (ventesParJour[k] || 0) > 0) enStock++;
        s = debut;
    }
    return { enStock, rupture: nbJours - enStock, vus };
}
function lignesReachat() {
    const J = 864e5, debut = Date.now() - 90 * J;
    // Un produit = un ASIN (ou l'EAN à défaut) : plusieurs fiches d'un même produit sont regroupées
    const cle = (p) => String(p.asin || '').toUpperCase() || ('EAN' + (p.ean || p.id));
    const par = new Map(), parId = new Map();
    const fj = new Date(); fj.setHours(23, 59, 59, 999); const finJour = fj.getTime();
    (products || []).forEach(p => {
        const k = cle(p);
        let x = par.get(k);
        if (!x) { x = { cle: k, asin: String(p.asin || '').toUpperCase(), ean: p.ean || '', nom: p.nom || '', produit: p, stock: 0, fba: 0, fbm: 0, ent: 0, u90: 0, u30: 0, pays: {}, premier: null, cout: 0, ids: new Set(), jours: [], benef90: 0 }; par.set(k, x); }
        const fba = p.qte_fba || 0, fbm = p.qte_fbm || 0, ent = p.qte_entrepot || 0;
        x.fba += fba; x.fbm += fbm; x.ent += ent; x.stock += fba + fbm + ent;
        if ((p.prix_achat || 0) > 0) x.cout = Math.max(x.cout, Number(p.prix_achat));
        const d = p.date_ajout ? new Date(p.date_ajout).getTime() : null;
        if (d && (!x.premier || d < x.premier)) x.premier = d;
        x.ids.add(p.id);
        parId.set(p.id, x);
    });
    (ventes || []).forEach(v => {
        const x = parId.get(v.produit_id); if (!x) return;
        const t = new Date(String(v.date_vente).slice(0, 10) + 'T12:00:00').getTime(); if (t < debut) return;
        const q = Number(v.quantite) || 1;
        x.u90 += q; if (t >= Date.now() - 30 * J) x.u30 += q;
        x.benef90 += typeof beneficeNet === 'function' ? beneficeNet(v) : (Number(v.benefice) || 0);
        const kj = Math.floor((finJour - t) / J); if (kj >= 0 && kj < 90) x.jours[kj] = (x.jours[kj] || 0) + q;
        const c = PAYS_REACHAT[String(v.marketplace || '').toLowerCase()] || (String(v.canal || '').startsWith('Amazon') ? (v.marketplace ? 'AUTRE' : 'FR') : 'AUTRE');
        x.pays[c] = (x.pays[c] || 0) + q;
    });
    // Achats pas encore reçus, et dernier fournisseur
    const route = new Map(), dernier = new Map();
    (typeof achats !== 'undefined' ? achats : []).forEach(a => {
        const k = String(a.asin || '').toUpperCase() || (a.ean ? 'EAN' + a.ean : ''); if (!k) return;
        const reste = a.recu ? 0 : Math.max(0, (Number(a.quantite) || 0) - (Number(a.quantite_recue) || 0));
        if (reste) route.set(k, (route.get(k) || 0) + reste);
        const d = String(a.date_achat || ''); if (!dernier.has(k) || d > dernier.get(k).d) dernier.set(k, { d, f: a.fournisseur_nom || '', prix: Number(a.prix_ttc) || 0 });
    });
    const out = [];
    par.forEach(x => {
        if (!x.u90) return;
        // Produit arrivé il y a moins de 90 jours : la vitesse se calcule depuis son arrivée (14 jours au moins)
        const age = x.premier ? Math.max(14, Math.min(90, Math.ceil((Date.now() - x.premier) / J))) : 90;
x.base = age;
        // Jours de rupture : la vitesse se calcule sur les seuls jours où le produit était en vente (7 jours au moins)
        const js = joursEnStockReachat(x.ids, x.fba + x.fbm, age, x.jours);
        x.joursStock = js && js.vus ? Math.max(7, js.enStock) : age;
        x.rupture = js && js.vus ? Math.max(0, age - x.joursStock) : 0;
        x.parJourBrut = x.u90 / age;
        x.parJour = x.u90 / x.joursStock;
        x.manquees = Math.round(x.parJour * x.rupture);
        x.enRoute = route.get(x.cle) || (x.ean ? route.get('EAN' + x.ean) : 0) || 0;
        const d = dernier.get(x.cle) || (x.ean ? dernier.get('EAN' + x.ean) : null);
        x.fournisseur = d ? d.f : ''; x.prixAchat = d && d.prix > 0 ? d.prix : x.cout;
        x.couverture = x.parJour > 0 ? (x.stock + x.enRoute) / x.parJour : Infinity;
        x.besoin = x.parJour * reachat.jours;
        x.acheter = Math.max(0, Math.ceil(x.besoin - x.stock - x.enRoute));
        x.budget = x.acheter * (x.prixAchat || 0);
        // Bénéfice attendu du rachat : bénéfice moyen par unité sur les ventes des 90 derniers jours
        x.benefU = x.u90 > 0 ? x.benef90 / x.u90 : 0;
        x.benefAttendu = x.acheter * x.benefU;
        x.classement = Object.entries(x.pays).sort((a, b) => b[1] - a[1]);
        x.tendance = x.u90 > 0 ? (x.u30 / 30) / (x.u90 / 90) : 1;   // > 1 : les ventes accélèrent sur le dernier mois
        x.mois = Math.ceil(x.parJour * 30);                             // ce qu'il faudrait pour vendre tout un mois sans rupture
        out.push(x);
    });
    return out;
}
function afficherReachat() {
    const z = document.getElementById('reachat-container'); if (!z) return;
    // Les mouvements arrivent en arrière-plan : la page se recalcule dès qu'ils sont là
    chargerMouvReachat().then(neuf => { if (neuf && document.getElementById('reachat')?.classList.contains('active')) afficherReachat(); });
    const toutes = lignesReachat(), R = reachat;
    const nf = (n) => Number(n).toLocaleString('fr-FR');
    const q = R.q.trim().toLowerCase();
    let l = toutes.filter(x => (!R.seulement || x.acheter > 0) && (!q || x.nom.toLowerCase().includes(q) || x.asin.toLowerCase().includes(q) || String(x.ean).includes(q) || String(x.fournisseur).toLowerCase().includes(q)));
    const tris = { acheter: (a, b) => b.acheter - a.acheter || b.u90 - a.u90, ventes: (a, b) => b.u90 - a.u90, couverture: (a, b) => a.couverture - b.couverture, budget: (a, b) => b.budget - a.budget, benef: (a, b) => b.benefAttendu - a.benefAttendu, manquees: (a, b) => (b.manquees || 0) - (a.manquees || 0) };
    l.sort(tris[R.tri] || tris.acheter);
    const aAcheter = toutes.filter(x => x.acheter > 0);
    // Pays où ça se vend le plus, tous produits confondus
    const global = {}; toutes.forEach(x => Object.entries(x.pays).forEach(([c, n]) => { global[c] = (global[c] || 0) + n; }));
    const totalG = Object.values(global).reduce((s, n) => s + n, 0) || 1, classG = Object.entries(global).sort((a, b) => b[1] - a[1]);
    const budgetT = aAcheter.reduce((s2, x) => s2 + x.budget, 0), benefT = aAcheter.reduce((s2, x) => s2 + x.benefAttendu, 0), perte = aAcheter.filter(x => x.benefU < 0).length;
    const tuile = (lib, val, sous) => `<div class="rep-tuile"><b>${lib}</b><span>${val}</span><small>${sous}</small></div>`;
    const barrePays = (x) => { const tot = x.u90 || 1; return `<div class="reachat-pays"><strong>${NOMS_REACHAT[x.classement[0][0]] || x.classement[0][0]} ${Math.round(x.classement[0][1] / tot * 100)} %</strong>${x.classement.slice(1, 4).map(([c, n]) => ` · ${c} ${Math.round(n / tot * 100)} %`).join('')}${x.classement.length > 4 ? ` · +${x.classement.length - 4}` : ''}<div class="reachat-barre">${x.classement.map(([c, n], i) => `<i class="c${Math.min(i, 4)}" style="flex:${n}" title="${NOMS_REACHAT[c] || c} : ${n} vendu(s)"></i>`).join('')}</div></div>`; };
    z.innerHTML = `<div class="emp-panneau">
        <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-bottom:12px;">
            <strong>Stock voulu pour</strong>
            <div class="pastilles-pays" style="margin:0;" role="group" aria-label="Durée de stock voulue">${[7, 15, 30].map(j => `<button type="button" class="pastille-pays" aria-pressed="${R.jours === j}" onclick="setReachat('jours', ${j})">${j} jours</button>`).join('')}</div>
            <label style="display:inline-flex;align-items:center;gap:6px;font-size:13px;"><input type="checkbox" ${R.seulement ? 'checked' : ''} onchange="setReachat('seulement', this.checked)"> Seulement ce qu'il faut racheter</label>
        </div>
        <div class="rep-tuiles">
            ${tuile('Produits à racheter', nf(aAcheter.length), `sur ${nf(toutes.length)} vendus en 90 jours`)}
            ${tuile('Unités à racheter', nf(aAcheter.reduce((s, x) => s + x.acheter, 0)), `pour tenir ${R.jours} jours`)}
            ${tuile('Budget de rachat', fmtEur(budgetT), 'à dépenser, au dernier prix d\'achat')}
            ${tuile('Bénéfice attendu', `<span style="color:${benefT >= 0 ? 'var(--success)' : 'var(--danger)'}">${benefT >= 0 ? '+' : ''}${fmtEur(benefT)}</span>`, budgetT > 0 ? `${Math.round(benefT / budgetT * 100)} % du budget${perte ? ` · ${perte} produit(s) à perte` : ''}` : 'sur ces rachats')}
            ${tuile('Ventes manquées', reachatMouv ? '≈ ' + nf(toutes.reduce((s2, x) => s2 + (x.manquees || 0), 0)) : '…', reachatMouv ? `${nf(toutes.filter(x => x.rupture > 0).length)} produit(s) ont été en rupture` : 'calcul des ruptures en cours')}
            ${tuile('Pays n° 1', classG.length ? (NOMS_REACHAT[classG[0][0]] || classG[0][0]) : '—', classG.length ? `${Math.round(classG[0][1] / totalG * 100)} % des unités vendues` : '')}
        </div>
        ${classG.length > 1 ? `<div class="reachat-global"><span>Où ça se vend, tous produits :</span>${classG.map(([c, n]) => `<b>${NOMS_REACHAT[c] || c}</b> ${Math.round(n / totalG * 100)} % <small>(${nf(n)} u.)</small>`).join(' · ')}</div>` : ''}
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin:12px 0;align-items:center;">
            <input type="search" class="search-input" style="max-width:280px;" placeholder="Produit, ASIN, EAN ou fournisseur" value="${escapeHtml(R.q)}" oninput="reachat.q=this.value;clearTimeout(window._reaT);window._reaT=setTimeout(afficherReachat,300)">
            <select onchange="setReachat('tri', this.value)" aria-label="Tri">${[['acheter', 'Le plus à racheter d\'abord'], ['couverture', 'Le plus proche de la rupture'], ['manquees', 'Le plus de ventes manquées'], ['ventes', 'Les meilleures ventes'], ['budget', 'Le plus gros budget'], ['benef', 'Le plus de bénéfice attendu']].map(([k, lib]) => `<option value="${k}"${R.tri === k ? ' selected' : ''}>${lib}</option>`).join('')}</select>
            <span class="kpi-sous" style="margin-left:auto;">${nf(l.length)} produit(s)</span>
            <button type="button" class="scan-button export" onclick="exporterReachat()">Exporter</button>
        </div>
        <div class="products-table"><table class="achats-table"><thead><tr><th>Produit</th><th class="num" title="Unités vendues sur 90 jours, tous pays">Ventes 90 j</th><th class="num" title="Ventes par jour, comptées sur les seuls jours où le produit était en vente">Par jour</th><th class="num" title="Jours sans stock vendable (FBA ou FBM) sur la période, et ventes que vous auriez faites">Rupture</th><th class="num" title="Quantité pour vendre un mois entier sans rupture">Pour 1 mois</th><th>Où ça se vend</th><th class="num">Stock</th><th class="num" title="Achats pas encore reçus">En route</th><th class="num" title="Nombre de jours tenus avec le stock et ce qui est en route">Tient</th><th class="num">À racheter<br><small>pour ${R.jours} j</small></th><th class="num" title="Ce qu'il faut dépenser : quantité × dernier prix d'achat">Budget</th><th class="num" title="Quantité à racheter × bénéfice moyen par unité sur vos ventes des 90 derniers jours">Bénéfice attendu</th><th>Dernier fournisseur</th></tr></thead><tbody>
        ${l.slice(0, 400).map(x => `<tr style="cursor:default;">
            <td class="c-prod"><div class="achat-nom">${escapeHtml(x.nom || x.asin)}</div><div class="sous-prix">${typeof boutonCopier === 'function' && x.asin ? boutonCopier(x.asin, 'ASIN') : ''}${escapeHtml(x.asin || x.ean)}${x.asin ? ` · <a href="#" onclick="openAmazon('${escapeHtml(x.asin)}');return false;">Amazon</a>` : ''}</div></td>
            <td class="num"><strong>${nf(x.u90)}</strong><div class="sous-prix">${nf(x.u30)} sur 30 j${x.tendance > 1.3 ? ' <span style="color:var(--success)">▲ accélère</span>' : x.tendance < 0.7 ? ' <span style="color:var(--danger)">▼ ralentit</span>' : ''}</div></td>
            <td class="num"><strong>${String(Math.round(x.parJour * 100) / 100).replace('.', ',')}</strong>${x.rupture > 0 ? `<div class="sous-prix">${String(Math.round(x.parJourBrut * 100) / 100).replace('.', ',')} sans corriger</div>${x.joursStock < 14 ? `<div class="sous-prix" style="color:var(--warning, #b45309)" title="Le produit n'a été en vente que ${x.joursStock} jours sur la période : la vitesse repose sur peu de jours, une grosse commande isolée peut la gonfler">⚠ ${x.joursStock} j en vente seulement</div>` : ''}` : x.base < 90 ? `<div class="sous-prix">sur ${x.base} j</div>` : ''}</td>
            <td class="num">${x.rupture > 0 ? `<strong style="color:var(--danger)">${x.rupture} j</strong><div class="sous-prix">≈ ${nf(x.manquees)} vente(s) manquée(s)</div>` : '<span class="kpi-sous">aucune</span>'}</td>
            <td class="num" title="Ventes par jour × 30 : ce qu'il faut pour vendre un mois entier sans rupture">${nf(x.mois)}</td>
            <td>${barrePays(x)}</td>
            <td class="num">${nf(x.stock)}<div class="sous-prix">${[x.fba ? x.fba + ' FBA' : '', x.fbm ? x.fbm + ' FBM' : '', x.ent ? x.ent + ' entrepôt' : ''].filter(Boolean).join(' · ') || 'rupture'}</div></td>
            <td class="num">${x.enRoute ? nf(x.enRoute) : '—'}</td>
            <td class="num"><strong style="color:${x.couverture < 7 ? 'var(--danger)' : x.couverture < R.jours ? 'var(--warning, #b45309)' : 'inherit'}">${isFinite(x.couverture) ? Math.round(x.couverture) + ' j' : '—'}</strong></td>
            <td class="num">${x.acheter > 0 ? `<strong class="reachat-qte">${nf(x.acheter)}</strong>` : '<span class="kpi-sous">rien</span>'}</td>
            <td class="num">${x.acheter > 0 && x.prixAchat ? fmtEur(x.budget) : '—'}${x.prixAchat ? `<div class="sous-prix">${fmtEur(x.prixAchat)} l'unité</div>` : ''}</td>
            <td class="num">${x.acheter > 0 ? `<strong style="color:${x.benefU >= 0 ? 'var(--success)' : 'var(--danger)'}">${x.benefAttendu >= 0 ? '+' : ''}${fmtEur(x.benefAttendu)}</strong>` : '—'}<div class="sous-prix"${x.benefU < 0 ? ' style="color:var(--danger)"' : ''}>${x.benefU >= 0 ? '+' : ''}${fmtEur(x.benefU)} l'unité${x.benefU < 0 ? ' · à perte' : ''}</div></td>
            <td>${escapeHtml(x.fournisseur || '—')}</td></tr>`).join('') || '<tr><td colspan="13" class="kpi-sous" style="text-align:center;padding:20px;">Rien à racheter pour cette durée.</td></tr>'}</tbody></table></div>
        ${l.length > 400 ? `<p class="kpi-sous">400 premiers produits affichés sur ${nf(l.length)}.</p>` : ''}
        <p class="kpi-sous" style="margin-top:8px;">Calcul : unités vendues sur les 90 derniers jours dans tous les pays, divisées par 90 (ou par le nombre de jours depuis l'arrivée du produit s'il est plus récent) = ventes par jour. À racheter = ventes par jour × durée voulue − stock (FBA, FBM, entrepôt) − achats en route. <strong>Les jours de rupture sont retirés</strong> : Stock Radar retrouve, avec l'historique des mouvements, les jours où le produit n'avait plus de stock vendable (FBA ou FBM) et calcule la vitesse sur les seuls jours où il était en vente. « Ventes manquées » = cette vitesse × les jours de rupture. « Pour 1 mois » = ce qu'il faut pour vendre 30 jours sans rupture. Le budget est l'argent à dépenser ; le bénéfice attendu applique à ces rachats le bénéfice moyen par unité de vos ventes des 90 derniers jours.</p></div>`;
}
function exporterReachat() {
    const l = lignesReachat().filter(x => x.acheter > 0).sort((a, b) => b.acheter - a.acheter);
    if (!l.length) return typeof toastInfo === 'function' ? toastInfo('Réachat', 'Rien à racheter pour cette durée.') : null;
    const lignes = [['Produit', 'ASIN', 'EAN', 'Ventes 90 j', 'Ventes par jour (hors rupture)', 'Jours de rupture', 'Ventes manquées', 'Pour 1 mois', 'Pays n° 1', 'Stock', 'En route', 'Tient (jours)', `À racheter (${reachat.jours} j)`, 'Prix d\'achat', 'Budget', 'Bénéfice par unité', 'Bénéfice attendu', 'Dernier fournisseur']]
        .concat(l.map(x => [x.nom, x.asin, x.ean, x.u90, Math.round(x.parJour * 100) / 100, x.rupture || 0, x.manquees || 0, x.mois, NOMS_REACHAT[x.classement[0][0]] || x.classement[0][0], x.stock, x.enRoute, isFinite(x.couverture) ? Math.round(x.couverture) : '', x.acheter, x.prixAchat || '', Math.round(x.budget * 100) / 100, Math.round(x.benefU * 100) / 100, Math.round(x.benefAttendu * 100) / 100, x.fournisseur]));
    if (typeof XLSX !== 'undefined') { const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(lignes), 'Réachat'); XLSX.writeFile(wb, `reachat-${reachat.jours}-jours.xlsx`); }
}
