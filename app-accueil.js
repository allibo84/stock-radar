// ═══════════════════════════════════════════════════════════════════
// STOCK RADAR — Accueil (nouvelle interface)
//  · Pastilles des pays : filtrent toute la page (tuiles, graphique, blocs du bas)
//  · Tuiles par période, façon Sellerboard : Aujourd'hui, Hier, Ce mois-ci, Prévision, Mois dernier,
//    chacune comparée à la période équivalente d'avant ; un clic ouvre le détail par produit
//  · Graphique ventes + bénéfice net : 30 jours, 12 semaines ou 12 mois ; le survol détaille la barre
// ═══════════════════════════════════════════════════════════════════

let dashMarche = '';               // '' = tous ; 'amazon.fr', … ; 'hors-amazon'
let dashGrain = 'jour';
const NOMS_PAYS = { FR: 'France', DE: 'Allemagne', ES: 'Espagne', IT: 'Italie', IE: 'Irlande', BE: 'Belgique', NL: 'Pays-Bas', PL: 'Pologne', SE: 'Suède', UK: 'Royaume-Uni', US: 'États-Unis', AE: 'Émirats', SA: 'Arabie saoudite', TR: 'Turquie' };

// Clé « pays » d'une vente ou d'un retour
function cleMarche(x) {
    if (!String(x.canal || 'Amazon').startsWith('Amazon')) return 'hors-amazon';
    const c = typeof paysDeMarketplace === 'function' ? paysDeMarketplace(x.marketplace) : '';
    return c || (String(x.canal || '').startsWith('Amazon') ? 'FR' : 'hors-amazon');
}
function filtreMarcheVente(v) { return !dashMarche || cleMarche(v) === dashMarche; }
function filtreMarcheRetour(r) { return !dashMarche || cleMarche({ canal: 'Amazon', marketplace: r.marketplace }) === dashMarche; }
function setDashMarche(m) { dashMarche = dashMarche === m ? '' : m; updateDashboard(); }

const jourISO = (d) => dateLocaleISO(d);
const ajouterJours = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const JOURS_SEM = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];

function ventesEntre(debut, fin) { return ventes.filter(v => { const d = String(v.date_vente || '').slice(0, 10); return d >= debut && d <= fin && filtreMarcheVente(v); }); }
function retoursEntre(debut, fin) { return retours.filter(r => { const d = String(r.date_retour || '').slice(0, 10); return d >= debut && d <= fin && filtreMarcheRetour(r); }); }

// Remboursements clients lus chez Amazon, en plus de ceux du fichier importé (calcul testé : app-remb-calcul.js). Aucun import Amazon → rien ne change.
let rembCache = null;
function rembAmazon() {
    if (typeof calculerRemboursements !== 'function' || typeof recupEvts === 'undefined' || !recupEvts.length || typeof retoursTableAbsente !== 'undefined' && retoursTableAbsente) return { lignes: [], comptees: [], hors: [], remplaces: new Set() };
    if (rembCache && rembCache.e === recupEvts && rembCache.r === retours && rembCache.v === ventes && Date.now() - rembCache.t < 15000) return rembCache.x;
    const x = calculerRemboursements({ evts: recupEvts, retoursSR: retours, ventesSR: ventes, tauxAchat: (typeof tauxTvaAchat === 'function' ? tauxTvaAchat() : 20) / 100,
        conv: (m, d, date) => (!d || d === 'EUR') ? m : (typeof versEur === 'function' ? versEur(m, d, date) : null),
        sansTva: (site) => typeof PAYS_SANS_TVA_VENDEUR !== 'undefined' && typeof paysDeMarketplace === 'function' && PAYS_SANS_TVA_VENDEUR.has(paysDeMarketplace(site)) });
    rembCache = { e: recupEvts, r: retours, v: ventes, t: Date.now(), x };
    return x;
}
const rembDansPeriode = (l, debut, fin) => l.filter(x => (!debut || x.date >= debut) && (!fin || x.date <= fin) && filtreMarcheRetour(x));
// Bénéfice « provisoire » : la période va plus loin que le dernier remboursement client connu
function mentionProvisoire(debut, fin) {
    const imp = typeof recupImports !== 'undefined' && recupImports.find(i => i.source === 'remboursement_client');
    if (imp && imp.dernier_succes && recupEvts.length) {
        const d = new Date(imp.dernier_succes), n = rembDansPeriode(rembAmazon().hors, debut, fin).length;
        if (!fin || fin.slice(0, 7) < dateLocaleISO(d).slice(0, 7)) return n ? `${n} remboursement(s) hors calcul` : '';
        return `${Date.now() - d.getTime() > 48 * 36e5 ? 'Attention, remboursements plus à jour depuis le' : 'Remboursements importés le'} ${d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' })} à ${d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}${n ? ` · ${n} hors calcul` : ''}`;
    }
    const dernier = retours.reduce((m, r) => { const d = String(r.date_retour || '').slice(0, 10); return d > m ? d : m; }, '');
    if (!dernier || !fin || fin <= dernier || fin.slice(0, 7) < dernier.slice(0, 7)) return '';
    return `Provisoire : remboursements comptés jusqu'au ${dernier.slice(8, 10)}/${dernier.slice(5, 7)}`;
}
function chiffresPeriode(debut, fin) {
    const vs = ventesEntre(debut, fin);
    const rA = rembAmazon(), rets = retoursEntre(debut, fin).filter(r => !rA.remplaces.has(r.id)), ram = rembDansPeriode(rA.comptees, debut, fin);
    const avecTva = typeof tvaDansBenefice === 'function' && tvaDansBenefice();
    const remb = rets.reduce((s, r) => s + (Number(r.total) || 0), 0) + ram.reduce((s, l) => s + l.total, 0);
    const tvaAch = avecTva && typeof tauxTvaAchat === 'function' ? tauxTvaAchat() / 100 : 0; // le coût récupéré est hors TVA : la TVA d'achat a déjà été déduite à la vente
    // Remboursement hors TVA (la TVA rendue au client baisse la TVA à reverser, comme pour les ventes)
    const rembNet = rets.reduce((s, r) => {
        const code = (typeof paysDeMarketplace === 'function' && paysDeMarketplace(r.marketplace)) || 'FR';
        const t = avecTva && !(typeof PAYS_SANS_TVA_VENDEUR !== 'undefined' && PAYS_SANS_TVA_VENDEUR.has(code)) && typeof tauxTva === 'function' ? tauxTva(code) / 100 : 0;
        return s + (Number(r.total) || 0) / (1 + t);
    }, 0) + ram.reduce((s, l) => s + (avecTva ? -l.debite + l.commissions - l.gardes : l.total), 0);
    // Valeur récupérée : celle saisie, sinon le coût d'achat des articles remis en stock Amazon ou pas encore classés (la plupart des retours se revendent)
    const recup = rets.reduce((s, r) => s + (Number(r.valeur_recuperee) > 0 ? Number(r.valeur_recuperee) : (['stock_amazon', ''].includes(r.devenir || '') && typeof coutRetour === 'function' ? coutRetour(r) / (1 + tvaAch) : 0)), 0) + ram.reduce((s, l) => s + l.indem + (avecTva ? l.cout : l.coutTtc), 0);
    const somme = (f) => vs.reduce((s, v) => s + (f(v) || 0), 0);
    const chiffrees = vs.filter(v => v.prix_achat_unitaire > 0 && v.prix_total > 0);
    const net = somme(v => typeof beneficeNet === 'function' ? beneficeNet(v) : v.benefice);
    const netC = chiffrees.reduce((s, v) => s + (typeof beneficeNet === 'function' ? beneficeNet(v) : v.benefice || 0), 0);
    const caC = chiffrees.reduce((s, v) => s + v.prix_total, 0), coutC = chiffrees.reduce((s, v) => s + v.prix_achat_unitaire * (v.quantite || 1), 0);
    return {
        ventes: vs, ca: somme(v => v.prix_total), unites: somme(v => v.quantite || 1),
        commandes: new Set(vs.map(v => String(v.amazon_order_id || ('id' + v.id)).split('|')[0])).size,
        frais: somme(v => v.frais), tva: somme(v => typeof tvaVente === 'function' ? tvaVente(v) : 0),
        cout: somme(v => (v.prix_achat_unitaire || 0) * (v.quantite || 1)),
        remb, rembNet, recup, netVentes: net,
        // le bénéfice net compte aussi ce qu'Amazon a rendu aux clients (moins ce qu'on a récupéré des retours)
        net: net + rembNet + recup, marge: caC > 0 ? netC / caC : NaN, roi: coutC > 0 ? netC / coutC : NaN,
        sansCout: vs.filter(v => !(v.prix_achat_unitaire > 0)).length,
    };
}

function definitionsTuiles() {
    const auj = new Date(), a = jourISO(auj);
    const hier = ajouterJours(auj, -1);
    const debMois = new Date(auj.getFullYear(), auj.getMonth(), 1);
    const debMoisPrec = new Date(auj.getFullYear(), auj.getMonth() - 1, 1), finMoisPrec = new Date(auj.getFullYear(), auj.getMonth(), 0);
    const debMoisPrec2 = new Date(auj.getFullYear(), auj.getMonth() - 2, 1), finMoisPrec2 = new Date(auj.getFullYear(), auj.getMonth() - 1, 0);
    const memeJourMoisPrec = new Date(auj.getFullYear(), auj.getMonth() - 1, Math.min(auj.getDate(), finMoisPrec.getDate()));
    const court = (d) => d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
    const nomMois = (d) => d.toLocaleDateString('fr-FR', { month: 'long' });
    return [
        { cle: 'jour', titre: "Aujourd'hui", dates: court(auj), debut: a, fin: a, cmp: [jourISO(ajouterJours(auj, -7)), jourISO(ajouterJours(auj, -7))], cmpLib: `vs ${JOURS_SEM[auj.getDay()]} dernier` },
        { cle: 'hier', titre: 'Hier', dates: court(hier), debut: jourISO(hier), fin: jourISO(hier), cmp: [jourISO(ajouterJours(hier, -7)), jourISO(ajouterJours(hier, -7))], cmpLib: `vs ${JOURS_SEM[hier.getDay()]} d'avant` },
        { cle: 'mois', titre: 'Ce mois-ci', dates: auj.getDate() > 1 ? `1–${auj.getDate()} ${nomMois(auj).slice(0, 4)}.` : court(auj), debut: jourISO(debMois), fin: a, cmp: [jourISO(debMoisPrec), jourISO(memeJourMoisPrec)], cmpLib: `vs début ${nomMois(debMoisPrec)}` },
        { cle: 'prevision', titre: 'Prévision du mois', dates: nomMois(auj), debut: jourISO(debMois), fin: a, prevision: true },
        { cle: 'mois_dernier', titre: 'Mois dernier', dates: nomMois(debMoisPrec), debut: jourISO(debMoisPrec), fin: jourISO(finMoisPrec), cmp: [jourISO(debMoisPrec2), jourISO(finMoisPrec2)], cmpLib: `vs ${nomMois(debMoisPrec2)}` },
    ];
}

const fmtE0 = (n) => (Math.round(n || 0)).toLocaleString('fr-FR') + ' €';
const fmtPct = (x) => isFinite(x) ? (x * 100).toFixed(1).replace('.', ',') + ' %' : '–';

// ───────── Ventes du jour « en direct » : lues dans le dernier rapport Amazon reçu par le serveur (toutes les 10 min) ─────────
// Sert uniquement à l'affichage : l'import réel (stock, frais, bénéfice) se fait à l'ouverture de l'application.
let directAuj = null, directAt = 0;
async function chargerDirectAuj() {
    try {
        if (typeof sb === 'undefined' || typeof getEffectiveUserId !== 'function' || Date.now() - directAt < 60000) return;
        directAt = Date.now();
        const { data, error } = await sb.from('synchro_attente').select('created_at,donnees').eq('user_id', getEffectiveUserId()).eq('etat', 'pret').order('id', { ascending: false }).limit(1);
        if (error || !data || !data[0] || !data[0].donnees || !data[0].donnees.commandes) return;
        const L = String(data[0].donnees.commandes).split(/\r?\n/), h = L[0].split('\t').map(x => x.trim().toLowerCase());
        const iO = h.indexOf('amazon-order-id'), iD = h.indexOf('purchase-date'), iS = h.indexOf('item-status') >= 0 ? h.indexOf('item-status') : h.indexOf('order-status');
        const iQ = h.indexOf('quantity'), iP = h.indexOf('item-price'), iSh = h.indexOf('shipping-price'), iC = h.indexOf('currency');
        if (iO < 0 || iD < 0) return;
        const auj = jourISO(new Date()), cmds = new Set();
        let unites = 0, ca = 0;
        L.slice(1).forEach(l => {
            const c = l.split('\t');
            if (c.length < h.length - 3 || /cancel|annul/i.test(c[iS] || '')) return;
            const d = new Date(c[iD]); if (isNaN(d) || jourISO(d) !== auj) return;
            const q = parseInt(c[iQ]) || 0, p = parseFloat(String(c[iP] || '').replace(',', '.')) || 0, sh = iSh >= 0 ? (parseFloat(String(c[iSh] || '').replace(',', '.')) || 0) : 0;
            if (q <= 0 || p <= 0) return;
            let m = p + sh; const dev = iC >= 0 ? String(c[iC] || '').toUpperCase() : 'EUR';
            if (dev && dev !== 'EUR') { const v = typeof versEur === 'function' ? versEur(m, dev, auj) : null; if (v === null || v === undefined) return; m = v; }
            cmds.add(c[iO]); unites += q; ca += m;
        });
        directAuj = { commandes: cmds.size, unites, ca, maj: data[0].created_at };
        if (typeof afficherTuiles === 'function' && document.getElementById('dash-tuiles')) afficherTuiles();
    } catch (e) { console.warn('Ventes en direct:', e); }
}
setInterval(() => { if (document.visibilityState === 'visible') chargerDirectAuj(); }, 2 * 60 * 1000);
setTimeout(chargerDirectAuj, 4000);

function afficherTuiles() {
    const z = document.getElementById('dash-tuiles');
    if (!z) return;
    const defs = definitionsTuiles();
    window._tuilesDefs = defs;
    z.innerHTML = defs.map((t, i) => {
        let c = chiffresPeriode(t.debut, t.fin), evo = '', approx = '';
        if (t.prevision) {
            // Au rythme des 14 derniers jours complets, pour les jours restants du mois
            const auj = new Date(), dansMois = new Date(auj.getFullYear(), auj.getMonth() + 1, 0).getDate();
            const r = chiffresPeriode(jourISO(ajouterJours(auj, -14)), jourISO(ajouterJours(auj, -1)));
            const k = (dansMois - auj.getDate()) / 14;
            c = { ...c, ca: c.ca + r.ca * k, unites: c.unites + r.unites * k, commandes: c.commandes + r.commandes * k, frais: c.frais + r.frais * k, tva: c.tva + r.tva * k, remb: c.remb + r.remb * k, net: c.net + r.net * k, marge: (c.ca + r.ca * k) > 0 ? (c.net + r.net * k) / (c.ca + r.ca * k) : NaN, roi: NaN };
            approx = '≈ ';
            evo = `<span class="tuile-evo neutre">au rythme des 14 derniers jours</span>`;
        } else if (t.cmp) {
            const p = chiffresPeriode(t.cmp[0], t.cmp[1]);
            if (p.net !== 0) {
                const d = (c.net - p.net) / Math.abs(p.net);
                evo = `<span class="tuile-evo ${d >= 0 ? 'hausse' : 'baisse'}" title="${escapeHtml(t.cmpLib)} : ${fmtE0(p.net)}">${d >= 0 ? '▲' : '▼'} ${Math.abs(Math.round(d * 100))} % ${escapeHtml(t.cmpLib)}</span>`;
            } else evo = `<span class="tuile-evo neutre">${escapeHtml(t.cmpLib)} : 0 €</span>`;
        }
        const L = (lib, val, cls) => `<dt>${lib}</dt><dd${cls ? ` class="${cls}"` : ''}>${val}</dd>`;
        return `<button type="button" class="tuile-periode${i === 0 ? ' principale' : ''}" onclick="ouvrirDetailPeriode(${i})" aria-label="${escapeHtml(t.titre)} : détail par produit">
            <span class="tuile-tete"><strong>${t.titre}</strong><span>${escapeHtml(t.dates)}</span></span>
            <span class="tuile-lib">Ventes</span>
            <span class="tuile-net tuile-ca">${approx}${fmtE0(c.ca)}</span>
            <span class="tuile-lib">Bénéfice net</span>
            <span class="tuile-net ${c.net < 0 ? 'neg' : ''}">${approx}${fmtE0(c.net)}</span>
            ${['mois', 'prevision', 'mois_dernier'].includes(t.cle) && mentionProvisoire(t.debut, t.fin) ? `<span class="tuile-alerte"><strong>${mentionProvisoire(t.debut, t.fin)}</strong></span>` : ''}
            ${mentionSansFiche(t.debut, t.fin) ? `<span class="tuile-alerte"><strong>${mentionSansFiche(t.debut, t.fin)}</strong></span>` : ''}
            ${evo}
            <dl>
                ${L('Cmd · unités', approx + Math.round(c.commandes).toLocaleString('fr-FR') + ' · ' + Math.round(c.unites).toLocaleString('fr-FR'))}
                ${L('Frais Amazon', approx + fmtE0(-c.frais))}
                ${typeof tvaDansBenefice === 'function' && tvaDansBenefice() ? L('TVA à reverser', approx + fmtE0(-c.tva)) : ''}
                ${L('Remboursements', approx + fmtE0(c.remb))}
                ${c.recup > 0 ? L('Valeur récupérée', approx + '+' + fmtE0(c.recup)) : ''}
                ${L('Marge · ROI', fmtPct(c.marge) + (isFinite(c.roi) ? ' · ' + fmtPct(c.roi) : ''), 'fort')}
            </dl>
            ${t.cle === 'jour' && !dashMarche && directAuj && directAuj.commandes > Math.round(c.commandes) ? `<span class="tuile-alerte" style="background:rgba(41,128,185,.12);color:#1f6aa5;" title="Chiffres lus dans le dernier rapport Amazon (${new Date(directAuj.maj).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}). Ils seront comptés au prochain import.">En direct Amazon : ${directAuj.commandes} cmd · ${fmtE0(directAuj.ca)} (+${directAuj.commandes - Math.round(c.commandes)} à importer)</span>` : ''}
            ${c.sansCout && !t.prevision ? `<span class="tuile-alerte">${c.sansCout} vente(s) sans coût d'achat</span>` : ''}
            <span class="tuile-lien">Détail par produit →</span>
        </button>`;
    }).join('');
}

// Pastilles des pays (ceux qui ont vendu ces 90 derniers jours, les plus gros d'abord)
function afficherMarches() {
    const z = document.getElementById('dash-marches');
    if (!z) return;
    const depuis = jourISO(ajouterJours(new Date(), -90)), n = new Map();
    ventes.forEach(v => { if (String(v.date_vente || '') >= depuis) { const k = cleMarche(v); n.set(k, (n.get(k) || 0) + (v.prix_total || 0)); } });
    const cles = [...n.entries()].sort((a, b) => b[1] - a[1]).map(x => x[0]);
    if (dashMarche && !cles.includes(dashMarche)) cles.push(dashMarche);
    const nom = (k) => k === 'hors-amazon' ? 'Hors Amazon' : (NOMS_PAYS[k] || k);
    z.innerHTML = `<button type="button" class="pastille-pays" aria-pressed="${!dashMarche}" onclick="setDashMarche('')">Tous les pays</button>`
        + cles.map(k => `<button type="button" class="pastille-pays" aria-pressed="${dashMarche === k}" onclick="setDashMarche('${k}')">${escapeHtml(nom(k))}</button>`).join('');
}

// ───────── Graphique : ventes et bénéfice net ─────────
function setDashGrain(g) { dashGrain = g; dessinerGraphAccueil(); }
function seriesGraph() {
    const auj = new Date(), res = [];
    if (dashGrain === 'jour') {
        for (let k = 29; k >= 0; k--) { const d = ajouterJours(auj, -k), j = jourISO(d); res.push({ lib: d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'numeric' }), titre: d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }), debut: j, fin: j }); }
    } else if (dashGrain === 'semaine') {
        const lundi = ajouterJours(auj, -((auj.getDay() + 6) % 7));
        for (let k = 11; k >= 0; k--) { const d = ajouterJours(lundi, -7 * k), f = ajouterJours(d, 6); res.push({ lib: d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'numeric' }), titre: `semaine du ${d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' })}`, debut: jourISO(d), fin: jourISO(f > auj ? auj : f) }); }
    } else {
        for (let k = 11; k >= 0; k--) { const d = new Date(auj.getFullYear(), auj.getMonth() - k, 1), f = new Date(auj.getFullYear(), auj.getMonth() - k + 1, 0); res.push({ lib: d.toLocaleDateString('fr-FR', { month: 'short', year: '2-digit' }), titre: d.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' }), debut: jourISO(d), fin: jourISO(f > auj ? auj : f) }); }
    }
    return res.map(p => ({ ...p, c: chiffresPeriode(p.debut, p.fin) }));
}
function detailBarre(p) {
    const z = document.getElementById('dash-graph-detail');
    if (!z || !p) return;
    const c = p.c, L = (lib, v, cls) => `<span>${lib}</span><strong${cls ? ` class="${cls}"` : ''}>${v}</strong>`;
    z.innerHTML = `<div class="graph-detail-titre">${escapeHtml(p.titre)}</div><div class="graph-detail-grille">
        ${L('Ventes', fmtE0(c.ca))}${L('Unités', Math.round(c.unites).toLocaleString('fr-FR'))}${L('Frais Amazon', fmtE0(-c.frais))}${L("Coût d'achat", fmtE0(-c.cout))}
        ${typeof tvaDansBenefice === 'function' && tvaDansBenefice() ? L('TVA', fmtE0(-c.tva)) : ''}${L('Bénéfice net', fmtE0(c.net), c.net >= 0 ? 'pos' : 'neg')}${L('Marge', fmtPct(c.marge))}</div>
        <button type="button" class="lien-btn" onclick="ouvrirDetailEntre('${p.debut}','${p.fin}','${escapeHtml(p.titre).replace(/'/g, '&#39;')}')">Les ventes →</button>`;
}
function dessinerGraphAccueil() {
    const cv = document.getElementById('chartAccueil');
    document.querySelectorAll('#dash-grain button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.grain === dashGrain)));
    if (!cv || typeof Chart === 'undefined') return;
    const pts = seriesGraph();
    window._ptsGraph = pts;
    if (charts.accueil) charts.accueil.destroy();
    const sombre = document.body.classList.contains('dark-theme');
    const grille = sombre ? 'rgba(255,255,255,.08)' : 'rgba(0,0,0,.06)', texte = sombre ? '#aab4c3' : '#5b6675';
    charts.accueil = new Chart(cv, {
        type: 'bar',
        data: { labels: pts.map(p => p.lib), datasets: [
            { label: 'Bénéfice net', data: pts.map(p => Math.round(p.c.net)), backgroundColor: pts.map(p => p.c.net < 0 ? '#c0392b' : '#2e6b3f'), borderRadius: 3, order: 1 },
            { label: 'Ventes', data: pts.map(p => Math.round(p.c.ca)), backgroundColor: sombre ? 'rgba(143,179,154,.35)' : '#c9d9cd', borderRadius: 3, order: 2 },
        ] },
        options: {
            responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
            onHover: (e, els) => { if (els.length) detailBarre(pts[els[0].index]); },
            onClick: (e, els) => { if (els.length) { const p = pts[els[0].index]; ouvrirDetailEntre(p.debut, p.fin, p.titre); } },
            plugins: { legend: { position: 'bottom', labels: { color: texte, boxWidth: 12 } },
                tooltip: { callbacks: { label: (c) => c.dataset.label + ' : ' + c.parsed.y.toLocaleString('fr-FR') + ' €' } } },
            scales: { x: { grid: { display: false }, ticks: { color: texte, maxRotation: 0, autoSkip: true, maxTicksLimit: 15 } },
                y: { grid: { color: grille }, ticks: { color: texte, callback: (v) => v.toLocaleString('fr-FR') + ' €' } } },
        },
    });
    detailBarre(pts[pts.length - 1]);
}

// ───────── Détail par produit d'une période (clic sur une tuile ou une barre) ─────────
function ouvrirDetailPeriode(i) { const t = (window._tuilesDefs || [])[i]; if (t) ouvrirDetailEntre(t.debut, t.fin, t.titre + (t.prevision ? ' (réalisé à ce jour)' : '')); }
function ouvrirDetailEntre(debut, fin, titre) {
    const c = chiffresPeriode(debut, fin);
    const g = new Map();
    c.ventes.forEach(v => {
        const k = v.produit_id ? 'p' + v.produit_id : 'n' + (v.produit_nom || '');
        const x = g.get(k) || { nom: v.produit_nom || 'Produit non identifié', pid: v.produit_id, asin: '', unites: 0, ca: 0, frais: 0, net: 0, sansCout: 0 };
        x.unites += v.quantite || 1; x.ca += v.prix_total || 0; x.frais += v.frais || 0;
        x.net += typeof beneficeNet === 'function' ? beneficeNet(v) : (v.benefice || 0);
        if (!(v.prix_achat_unitaire > 0)) x.sansCout++;
        g.set(k, x);
    });
    const asinDe = new Map(products.map(p => [p.id, p.asin]));
    const lignes = [...g.values()].sort((a, b) => b.net - a.net);
    let o = document.getElementById('detail-periode');
    if (!o) { o = document.createElement('div'); o.id = 'detail-periode'; o.className = 'voile-detail'; o.onclick = (e) => { if (e.target === o) o.remove(); }; document.body.appendChild(o); }
    o.innerHTML = `<div class="boite-detail" role="dialog" aria-modal="true" aria-label="Détail ${escapeHtml(titre)}">
        <div class="boite-detail-tete"><div><h3>${escapeHtml(titre)}${dashMarche ? ' · ' + escapeHtml(dashMarche === 'hors-amazon' ? 'Hors Amazon' : NOMS_PAYS[dashMarche] || dashMarche) : ''}</h3>
            <div class="kpi-sous">${c.ventes.length} vente(s) · ${fmtEur(c.ca)} · bénéfice net <strong style="color:${c.net >= 0 ? 'var(--success)' : 'var(--danger)'}">${fmtEur(c.net)}</strong>${mentionProvisoire(debut, fin) ? ` · <span style="color:var(--warning)">${mentionProvisoire(debut, fin)}</span>` : ''}${mentionSansFiche(debut, fin) ? ` · <strong style="color:var(--warning)">${mentionSansFiche(debut, fin)}</strong>` : ''}</div></div>
            <button type="button" class="ico-btn" aria-label="Fermer" onclick="document.getElementById('detail-periode').remove()">✕</button></div>
        <div class="products-table" style="max-height:65vh;overflow:auto;"><table class="achats-table"><thead><tr><th>Produit</th><th class="num">Unités</th><th class="num">Ventes</th><th class="num">Frais</th><th class="num">Bénéfice net</th></tr></thead><tbody>
        ${lignes.length ? lignes.map(x => `<tr ${x.pid ? `onclick="document.getElementById('detail-periode').remove();openProductModal(${x.pid})"` : 'style="cursor:default"'}>
            <td class="c-prod"><div class="achat-nom">${escapeHtml(x.nom)}</div>${x.pid && asinDe.get(x.pid) ? `<div class="sous-prix">${escapeHtml(asinDe.get(x.pid))}</div>` : ''}${x.sansCout ? `<div class="sous-prix" style="color:var(--warning)">coût d'achat manquant</div>` : ''}</td>
            <td class="num" data-l="Unités">${x.unites}</td><td class="num" data-l="Ventes">${fmtEur(x.ca)}</td><td class="num" data-l="Frais">${fmtEur(-x.frais)}</td>
            <td class="num" data-l="Bénéfice" style="font-weight:700;color:${x.net >= 0 ? 'var(--success)' : 'var(--danger)'}">${fmtEur(x.net)}</td></tr>`).join('') : '<tr><td colspan="5" class="kpi-sous">Aucune vente sur cette période.</td></tr>'}
        ${c.remb || c.recup ? `<tr style="cursor:default"><td class="c-prod"><div class="achat-nom">Remboursements clients (retours)</div><div class="sous-prix">${retoursEntre(debut, fin).filter(r => !rembAmazon().remplaces.has(r.id)).length + rembDansPeriode(rembAmazon().comptees, debut, fin).length} retour(s)${c.recup ? ' · dont ' + fmtEur(c.recup) + ' récupérés' : ''}</div></td><td class="num"></td><td class="num"></td><td class="num"></td>
            <td class="num" style="font-weight:700;color:${c.rembNet + c.recup >= 0 ? 'var(--success)' : 'var(--danger)'}">${fmtEur(c.rembNet + c.recup)}</td></tr>` : ''}
        ${blocRembHors(debut, fin)}</tbody></table></div></div>`;
}
// Remboursements laissés hors du bénéfice : toujours visibles, avec leur nombre et la raison
function blocRembHors(debut, fin) {
    const l = rembDansPeriode(rembAmazon().hors, debut, fin);
    if (!l.length) return '';
    return Object.entries(REMB_STATUTS).map(([k, lib]) => { const x = l.filter(y => y.statut === k); return x.length ? `<tr style="cursor:default"><td class="c-prod" colspan="4"><div class="achat-nom">${lib} · ${x.length} remboursement(s) hors calcul</div>${x.map(y => `<div class="sous-prix">${y.date.split('-').reverse().join('/')} · <code>${escapeHtml(y.commande)}</code> · ${escapeHtml(y.marketplace)} · ${escapeHtml(y.nom || y.sku)}${y.raison ? ' · ' + escapeHtml(y.raison) : ''}</div>`).join('')}</td>
        <td class="num" data-l="Montant HT">${k === 'sans_montant' ? 'montant manquant' : fmtEur(-x.reduce((s, y) => s + (y.debite || 0), 0)) + '<div class="sous-prix">HT, non compté</div>'}</td></tr>` : ''; }).join('');
}
document.addEventListener('keydown', e => { if (e.key === 'Escape') document.getElementById('detail-periode')?.remove(); });

// Appelée à chaque mise à jour de l'accueil
function majAccueil() {
    const info = document.getElementById('dash-synchro-info');
    if (info) info.textContent = dashMarche ? `Filtré sur : ${dashMarche === 'hors-amazon' ? 'ventes hors Amazon' : NOMS_PAYS[dashMarche] || dashMarche} · cliquez à nouveau la pastille pour tout revoir` : 'Toutes les places de marché';
    afficherMarches();
    afficherTuiles();
    if (typeof majBadgesMenu === 'function') majBadgesMenu();
    dessinerGraphAccueil();
}
