// ═══════════════════════════════════════════════════════════════
// STOCK RADAR — Estimateur de réachat
// Vitesse de vente sur les 90 derniers jours (tous pays), stock et achats en route,
// quantité à racheter pour tenir 7, 15 ou 30 jours, et pays où le produit se vend le plus.
// ═══════════════════════════════════════════════════════════════
let reachat = { jours: 15, q: '', seulement: true, tri: 'acheter' };
const PAYS_REACHAT = { 'amazon.fr': 'FR', 'amazon.de': 'DE', 'amazon.it': 'IT', 'amazon.es': 'ES', 'amazon.nl': 'NL', 'amazon.com.be': 'BE', 'amazon.ie': 'IE', 'amazon.pl': 'PL', 'amazon.se': 'SE', 'amazon.co.uk': 'UK', 'amazon.ae': 'AE', 'amazon.sa': 'SA' };
const NOMS_REACHAT = { FR: 'France', DE: 'Allemagne', IT: 'Italie', ES: 'Espagne', NL: 'Pays-Bas', BE: 'Belgique', IE: 'Irlande', PL: 'Pologne', SE: 'Suède', UK: 'Royaume-Uni', AE: 'Émirats', SA: 'Arabie saoudite', AUTRE: 'Autre' };
function setReachat(k, v) { reachat[k] = v; afficherReachat(); }
function lignesReachat() {
    const J = 864e5, debut = Date.now() - 90 * J;
    // Un produit = un ASIN (ou l'EAN à défaut) : plusieurs fiches d'un même produit sont regroupées
    const cle = (p) => String(p.asin || '').toUpperCase() || ('EAN' + (p.ean || p.id));
    const par = new Map(), parId = new Map();
    (products || []).forEach(p => {
        const k = cle(p);
        let x = par.get(k);
        if (!x) { x = { cle: k, asin: String(p.asin || '').toUpperCase(), ean: p.ean || '', nom: p.nom || '', produit: p, stock: 0, fba: 0, fbm: 0, ent: 0, u90: 0, u30: 0, pays: {}, premier: null, cout: 0 }; par.set(k, x); }
        const fba = p.qte_fba || 0, fbm = p.qte_fbm || 0, ent = p.qte_entrepot || 0;
        x.fba += fba; x.fbm += fbm; x.ent += ent; x.stock += fba + fbm + ent;
        if ((p.prix_achat || 0) > 0) x.cout = Math.max(x.cout, Number(p.prix_achat));
        const d = p.date_ajout ? new Date(p.date_ajout).getTime() : null;
        if (d && (!x.premier || d < x.premier)) x.premier = d;
        parId.set(p.id, x);
    });
    (ventes || []).forEach(v => {
        const x = parId.get(v.produit_id); if (!x) return;
        const t = new Date(String(v.date_vente).slice(0, 10) + 'T12:00:00').getTime(); if (t < debut) return;
        const q = Number(v.quantite) || 1;
        x.u90 += q; if (t >= Date.now() - 30 * J) x.u30 += q;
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
        x.parJour = x.u90 / age; x.base = age;
        x.enRoute = route.get(x.cle) || (x.ean ? route.get('EAN' + x.ean) : 0) || 0;
        const d = dernier.get(x.cle) || (x.ean ? dernier.get('EAN' + x.ean) : null);
        x.fournisseur = d ? d.f : ''; x.prixAchat = d && d.prix > 0 ? d.prix : x.cout;
        x.couverture = x.parJour > 0 ? (x.stock + x.enRoute) / x.parJour : Infinity;
        x.besoin = x.parJour * reachat.jours;
        x.acheter = Math.max(0, Math.ceil(x.besoin - x.stock - x.enRoute));
        x.budget = x.acheter * (x.prixAchat || 0);
        x.classement = Object.entries(x.pays).sort((a, b) => b[1] - a[1]);
        x.tendance = x.u90 > 0 ? (x.u30 / 30) / (x.u90 / 90) : 1;   // > 1 : les ventes accélèrent sur le dernier mois
        out.push(x);
    });
    return out;
}
function afficherReachat() {
    const z = document.getElementById('reachat-container'); if (!z) return;
    const toutes = lignesReachat(), R = reachat;
    const nf = (n) => Number(n).toLocaleString('fr-FR');
    const q = R.q.trim().toLowerCase();
    let l = toutes.filter(x => (!R.seulement || x.acheter > 0) && (!q || x.nom.toLowerCase().includes(q) || x.asin.toLowerCase().includes(q) || String(x.ean).includes(q) || String(x.fournisseur).toLowerCase().includes(q)));
    const tris = { acheter: (a, b) => b.acheter - a.acheter || b.u90 - a.u90, ventes: (a, b) => b.u90 - a.u90, couverture: (a, b) => a.couverture - b.couverture, budget: (a, b) => b.budget - a.budget };
    l.sort(tris[R.tri] || tris.acheter);
    const aAcheter = toutes.filter(x => x.acheter > 0);
    // Pays où ça se vend le plus, tous produits confondus
    const global = {}; toutes.forEach(x => Object.entries(x.pays).forEach(([c, n]) => { global[c] = (global[c] || 0) + n; }));
    const totalG = Object.values(global).reduce((s, n) => s + n, 0) || 1, classG = Object.entries(global).sort((a, b) => b[1] - a[1]);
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
            ${tuile('Budget estimé', fmtEur(aAcheter.reduce((s, x) => s + x.budget, 0)), 'au dernier prix d\'achat')}
            ${tuile('Pays n° 1', classG.length ? (NOMS_REACHAT[classG[0][0]] || classG[0][0]) : '—', classG.length ? `${Math.round(classG[0][1] / totalG * 100)} % des unités vendues` : '')}
        </div>
        ${classG.length > 1 ? `<div class="reachat-global"><span>Où ça se vend, tous produits :</span>${classG.map(([c, n]) => `<b>${NOMS_REACHAT[c] || c}</b> ${Math.round(n / totalG * 100)} % <small>(${nf(n)} u.)</small>`).join(' · ')}</div>` : ''}
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin:12px 0;align-items:center;">
            <input type="search" class="search-input" style="max-width:280px;" placeholder="Produit, ASIN, EAN ou fournisseur" value="${escapeHtml(R.q)}" oninput="reachat.q=this.value;clearTimeout(window._reaT);window._reaT=setTimeout(afficherReachat,300)">
            <select onchange="setReachat('tri', this.value)" aria-label="Tri">${[['acheter', 'Le plus à racheter d\'abord'], ['couverture', 'Le plus proche de la rupture'], ['ventes', 'Les meilleures ventes'], ['budget', 'Le plus gros budget']].map(([k, lib]) => `<option value="${k}"${R.tri === k ? ' selected' : ''}>${lib}</option>`).join('')}</select>
            <span class="kpi-sous" style="margin-left:auto;">${nf(l.length)} produit(s)</span>
            <button type="button" class="scan-button export" onclick="exporterReachat()">Exporter</button>
        </div>
        <div class="products-table"><table class="achats-table"><thead><tr><th>Produit</th><th class="num" title="Unités vendues sur 90 jours, tous pays">Ventes 90 j</th><th class="num">Par jour</th><th>Où ça se vend</th><th class="num">Stock</th><th class="num" title="Achats pas encore reçus">En route</th><th class="num" title="Nombre de jours tenus avec le stock et ce qui est en route">Tient</th><th class="num">À racheter<br><small>pour ${R.jours} j</small></th><th class="num">Budget</th><th>Dernier fournisseur</th></tr></thead><tbody>
        ${l.slice(0, 400).map(x => `<tr style="cursor:default;">
            <td class="c-prod"><div class="achat-nom">${escapeHtml(x.nom || x.asin)}</div><div class="sous-prix">${typeof boutonCopier === 'function' && x.asin ? boutonCopier(x.asin, 'ASIN') : ''}${escapeHtml(x.asin || x.ean)}${x.asin ? ` · <a href="#" onclick="openAmazon('${escapeHtml(x.asin)}');return false;">Amazon</a>` : ''}</div></td>
            <td class="num"><strong>${nf(x.u90)}</strong><div class="sous-prix">${nf(x.u30)} sur 30 j${x.tendance > 1.3 ? ' <span style="color:var(--success)">▲ accélère</span>' : x.tendance < 0.7 ? ' <span style="color:var(--danger)">▼ ralentit</span>' : ''}</div></td>
            <td class="num">${String(Math.round(x.parJour * 100) / 100).replace('.', ',')}${x.base < 90 ? `<div class="sous-prix">sur ${x.base} j</div>` : ''}</td>
            <td>${barrePays(x)}</td>
            <td class="num">${nf(x.stock)}<div class="sous-prix">${[x.fba ? x.fba + ' FBA' : '', x.fbm ? x.fbm + ' FBM' : '', x.ent ? x.ent + ' entrepôt' : ''].filter(Boolean).join(' · ') || 'rupture'}</div></td>
            <td class="num">${x.enRoute ? nf(x.enRoute) : '—'}</td>
            <td class="num"><strong style="color:${x.couverture < 7 ? 'var(--danger)' : x.couverture < R.jours ? 'var(--warning, #b45309)' : 'inherit'}">${isFinite(x.couverture) ? Math.round(x.couverture) + ' j' : '—'}</strong></td>
            <td class="num">${x.acheter > 0 ? `<strong class="reachat-qte">${nf(x.acheter)}</strong>` : '<span class="kpi-sous">rien</span>'}</td>
            <td class="num">${x.acheter > 0 && x.prixAchat ? fmtEur(x.budget) : '—'}${x.prixAchat ? `<div class="sous-prix">${fmtEur(x.prixAchat)} l'unité</div>` : ''}</td>
            <td>${escapeHtml(x.fournisseur || '—')}</td></tr>`).join('') || '<tr><td colspan="10" class="kpi-sous" style="text-align:center;padding:20px;">Rien à racheter pour cette durée.</td></tr>'}</tbody></table></div>
        ${l.length > 400 ? `<p class="kpi-sous">400 premiers produits affichés sur ${nf(l.length)}.</p>` : ''}
        <p class="kpi-sous" style="margin-top:8px;">Calcul : unités vendues sur les 90 derniers jours dans tous les pays, divisées par 90 (ou par le nombre de jours depuis l'arrivée du produit s'il est plus récent) = ventes par jour. À racheter = ventes par jour × durée voulue − stock (FBA, FBM, entrepôt) − achats en route. Une rupture pendant ces 90 jours fait baisser la vitesse calculée : pour ces produits, achetez un peu plus.</p></div>`;
}
function exporterReachat() {
    const l = lignesReachat().filter(x => x.acheter > 0).sort((a, b) => b.acheter - a.acheter);
    if (!l.length) return typeof toastInfo === 'function' ? toastInfo('Réachat', 'Rien à racheter pour cette durée.') : null;
    const lignes = [['Produit', 'ASIN', 'EAN', 'Ventes 90 j', 'Ventes par jour', 'Pays n° 1', 'Stock', 'En route', 'Tient (jours)', `À racheter (${reachat.jours} j)`, 'Prix d\'achat', 'Budget', 'Dernier fournisseur']]
        .concat(l.map(x => [x.nom, x.asin, x.ean, x.u90, Math.round(x.parJour * 100) / 100, NOMS_REACHAT[x.classement[0][0]] || x.classement[0][0], x.stock, x.enRoute, isFinite(x.couverture) ? Math.round(x.couverture) : '', x.acheter, x.prixAchat || '', Math.round(x.budget * 100) / 100, x.fournisseur]));
    if (typeof XLSX !== 'undefined') { const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(lignes), 'Réachat'); XLSX.writeFile(wb, `reachat-${reachat.jours}-jours.xlsx`); }
}
