// ═══════════════════════════════════════════════════════════════════
// STOCK RADAR — Impression des étiquettes produits FBA (FNSKU)
// Les codes FNSKU viennent du rapport d'inventaire FBA (table etiquettes_fba, remplie par la synchro).
// L'étiquette suit la règle d'Amazon : code-barres Code 128 du FNSKU, FNSKU en clair, titre, état.
// Formats : Brother QL-700 62 × 29 mm (par défaut), planches A4 (21 à 44 étiquettes) ou rouleau 50 × 25 mm.
// ═══════════════════════════════════════════════════════════════════

let etiquettesFba = null;          // [{ sku, asin, fnsku, titre, etat }]
async function chargerEtiquettes(force) {
    if (etiquettesFba && !force) return etiquettesFba;
    const res = [];
    for (let de = 0; de < 20000; de += 1000) {
        let q = sb.from('etiquettes_fba').select('sku,asin,fnsku,titre,etat').range(de, de + 999);
        const uid = typeof getUserFilter === 'function' ? getUserFilter() : null;
        if (uid) q = q.eq('user_id', uid);
        const { data, error } = await q;
        if (error) { console.warn('Étiquettes :', error); break; }
        res.push(...(data || []));
        if (!data || data.length < 1000) break;
    }
    etiquettesFba = res;
    return res;
}

// ───────── Code 128 (jeu B) en SVG ─────────
const C128 = '212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 114131 311141 411131 211412 211214 211232 2331112'.split(' ');
function code128Svg(texte) {
    const vals = [104];
    for (const ch of String(texte)) { const c = ch.charCodeAt(0) - 32; if (c < 0 || c > 94) continue; vals.push(c); }
    let somme = vals[0];
    for (let i = 1; i < vals.length; i++) somme += vals[i] * i;
    vals.push(somme % 103, 106);
    const motifs = vals.map(v => C128[v]).join('');
    let x = 10, rects = '';
    for (let i = 0; i < motifs.length; i++) {
        const w = +motifs[i];
        if (i % 2 === 0) rects += `<rect x="${x}" y="0" width="${w}" height="40"/>`;
        x += w;
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${x + 10} 40" preserveAspectRatio="none" class="cb">${rects}</svg>`;
}

const FORMATS_ETIQ = {
    ql62x29: { nom: 'Brother QL-700 · 62 × 29 mm (DK-11209)', rouleau: true, l: 62, h: 29 },
    a4_21: { nom: 'Planche A4 · 21 étiquettes (3 × 7)', cols: 3, rangs: 7 },
    a4_24: { nom: 'Planche A4 · 24 étiquettes (3 × 8)', cols: 3, rangs: 8 },
    a4_30: { nom: 'Planche A4 · 30 étiquettes (3 × 10)', cols: 3, rangs: 10 },
    a4_40: { nom: 'Planche A4 · 40 étiquettes (4 × 10)', cols: 4, rangs: 10 },
    a4_44: { nom: 'Planche A4 · 44 étiquettes (4 × 11)', cols: 4, rangs: 11 },
    rouleau: { nom: 'Rouleau 50 × 25 mm (autre imprimante thermique)', rouleau: true, l: 50, h: 25 },
};
function formatEtiq() { try { const v = localStorage.getItem('sr-etiq-format'); return FORMATS_ETIQ[v] ? v : 'ql62x29'; } catch (e) { return 'ql62x29'; } }

// ───────── Fenêtre de choix ─────────
async function ouvrirEtiquettes(produitIds, qtes) {
    const ids = (Array.isArray(produitIds) ? produitIds : [produitIds]).map(Number).filter(Boolean);
    if (!ids.length) return toastError('Étiquettes', 'Aucun produit choisi.');
    await chargerEtiquettes();
    const lignes = [];
    ids.forEach(id => {
        const p = products.find(x => x.id === id);
        if (!p) return;
        const asin = String(p.asin || '').toUpperCase();
        const skus = asin ? etiquettesFba.filter(e => e.asin === asin) : [];
        // Neuf d'abord, puis l'état qui correspond à la fiche
        const voulu = p.etat_stock === 'occasion' ? 'Occasion' : 'Neuf';
        skus.sort((a, b) => (b.etat === voulu) - (a.etat === voulu));
        const qte = (qtes && qtes[id]) || (p.fba_attente ? (p.qte_entrepot || 1) : 1);
        lignes.push({ p, skus, qte });
    });
    window._etiqLignes = lignes;
    const opts = Object.entries(FORMATS_ETIQ).map(([k, f]) => `<option value="${k}"${k === formatEtiq() ? ' selected' : ''}>${f.nom}</option>`).join('');
    let o = document.getElementById('etiq-voile');
    if (!o) { o = document.createElement('div'); o.id = 'etiq-voile'; o.className = 'voile-detail'; o.onclick = (e) => { if (e.target === o) o.remove(); }; document.body.appendChild(o); }
    o.innerHTML = `<div class="boite-detail" role="dialog" aria-modal="true" aria-label="Imprimer des étiquettes produits">
        <div class="boite-detail-tete"><div><h3>Étiquettes produits FBA</h3><div class="kpi-sous">Code-barres FNSKU, titre et état, comme demandé par Amazon.</div></div>
            <button type="button" class="ico-btn" aria-label="Fermer" onclick="document.getElementById('etiq-voile').remove()">✕</button></div>
        <div class="etiq-liste">${lignes.map((l, i) => `
            <div class="etiq-ligne">
                <div class="etiq-nom"><strong>${escapeHtml(l.p.nom || '')}</strong><span class="kpi-sous">${escapeHtml(l.p.asin || 'pas d\'ASIN')}</span></div>
                ${l.skus.length ? `<label class="sr-only" for="etiq-sku-${i}">Référence</label><select id="etiq-sku-${i}" class="search-input">${l.skus.map(s => `<option value="${escapeHtml(s.sku)}">${escapeHtml(s.etat || '?')} · ${escapeHtml(s.fnsku)} · ${escapeHtml(s.sku)}</option>`).join('')}</select>
                    <label class="etiq-qte">Nombre <input type="number" id="etiq-qte-${i}" class="search-input" min="0" max="999" value="${l.qte}"></label>`
                : `<span class="etiq-manque">Code FNSKU inconnu : il arrive avec la prochaine synchro d'inventaire (toutes les 2 h). Un produit jamais mis en vente en FBA n'en a pas encore.</span>`}
            </div>`).join('')}</div>
        <div class="etiq-options">
            <label>Format <select id="etiq-format" class="search-input" onchange="try{localStorage.setItem('sr-etiq-format',this.value)}catch(e){}">${opts}</select></label>
            <label title="Pour réutiliser une planche déjà entamée">Commencer à l'étiquette n° <input type="number" id="etiq-debut" class="search-input" min="1" max="44" value="1" style="width:80px;"></label>
        </div>
        <div class="kpi-sous" style="margin:8px 0 12px;">À l'impression, choisissez « Taille réelle » (100 %), sans mise à l'échelle. Avec la QL-700, prenez le papier « 62 mm x 29 mm » dans les réglages de l'imprimante.</div>
        <div style="display:flex;gap:8px;justify-content:flex-end;"><button type="button" class="scan-button export" onclick="document.getElementById('etiq-voile').remove()">Annuler</button><button type="button" class="scan-button" onclick="imprimerEtiquettes()">Imprimer</button></div>
    </div>`;
}

function imprimerEtiquettes() {
    const lignes = window._etiqLignes || [];
    const etiq = [];
    lignes.forEach((l, i) => {
        const sel = document.getElementById('etiq-sku-' + i);
        if (!sel) return;
        const s = l.skus.find(x => x.sku === sel.value);
        const n = Math.max(0, Math.min(999, parseInt(document.getElementById('etiq-qte-' + i)?.value) || 0));
        for (let k = 0; k < n; k++) etiq.push(s);
    });
    if (!etiq.length) return toastError('Étiquettes', 'Aucune étiquette à imprimer.');
    const fk = document.getElementById('etiq-format')?.value || 'ql62x29', f = FORMATS_ETIQ[fk];
    const debut = Math.max(1, parseInt(document.getElementById('etiq-debut')?.value) || 1);
    const e = (t) => escapeHtml(t);
    const une = (s) => `<div class="etq">${code128Svg(s.fnsku)}<div class="fn">${e(s.fnsku)}</div><div class="ti">${e(s.titre || '')}</div><div class="et">${e(s.etat || 'Neuf')}</div></div>`;
    let corps, css;
    if (f.rouleau) {
        // Une étiquette par page, à la taille exacte du rouleau (QL-700 : 62 × 29 mm)
        css = `@page{size:${f.l}mm ${f.h}mm;margin:0}body{margin:0}.etq{width:${f.l}mm;height:${f.h}mm;page-break-after:always;padding:1.5mm 2.5mm;box-sizing:border-box;display:flex;flex-direction:column;overflow:hidden}.cb{width:100%;height:${f.h >= 29 ? 12 : 10}mm}`;
        corps = etiq.map(une).join('');
    } else {
        const w = 210 / f.cols, h = 297 / f.rangs, parPage = f.cols * f.rangs;
        const cases = Array(Math.min(debut - 1, parPage - 1)).fill('<div class="etq vide"></div>').concat(etiq.map(une));
        const pages = [];
        for (let i = 0; i < cases.length; i += parPage) pages.push(`<div class="page">${cases.slice(i, i + parPage).join('')}</div>`);
        css = `@page{size:A4;margin:0}body{margin:0}.page{width:210mm;height:297mm;display:grid;grid-template-columns:repeat(${f.cols},${w}mm);grid-auto-rows:${h}mm;page-break-after:always;overflow:hidden}.etq{padding:${h > 32 ? 3 : 1.8}mm 3mm;box-sizing:border-box;display:flex;flex-direction:column;overflow:hidden}.cb{width:100%;height:${Math.min(14, h * 0.42).toFixed(1)}mm}`;
        corps = pages.join('');
    }
    const fen = window.open('', '_blank');
    if (!fen) return toastError('Étiquettes', 'Le navigateur a bloqué la fenêtre d\'impression : autorisez les fenêtres pour Stock Radar.');
    fen.document.write(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Étiquettes FBA</title><style>
        ${css}
        *{font-family:Arial,Helvetica,sans-serif;color:#000}
        .cb{display:block;fill:#000}
        .fn{font-size:8pt;font-weight:bold;text-align:center;letter-spacing:.5px;margin-top:.5mm}
        .ti{font-size:6.5pt;line-height:1.15;max-height:2.3em;overflow:hidden;margin-top:.5mm}
        .et{font-size:7pt;font-weight:bold;margin-top:auto}
    </style></head><body>${corps}<script>window.onload=function(){setTimeout(function(){window.print();},300);};<\/script></body></html>`);
    fen.document.close();
    document.getElementById('etiq-voile')?.remove();
}

// Depuis la sélection du stock (cases cochées)
function etiquettesSelection() {
    const ids = [...document.querySelectorAll('.stock-check:checked')].map(cb => parseInt(cb.dataset.id));
    ouvrirEtiquettes(ids);
}

// Depuis « Mes Achats » : étiquettes de la fiche produit liée à l'achat (même ASIN ou EAN), autant que la quantité achetée
function etiquettesAchat(achatId) {
    const a = achats.find(x => x.id === achatId);
    if (!a) return;
    const asin = String(a.asin || '').toUpperCase(), ean = String(a.ean || '');
    const cand = products.filter(p => (asin && String(p.asin || '').toUpperCase() === asin) || (ean && p.ean === ean));
    if (!cand.length) return toastError('Étiquettes', 'Aucune fiche produit liée à cet achat : réceptionnez-le d\'abord pour créer la fiche.');
    // La fiche la plus récente (celle de cet achat en général), de préférence encore en stock
    cand.sort((x, y) => ((y.vendu ? 0 : 1) - (x.vendu ? 0 : 1)) || String(y.date_ajout || '').localeCompare(String(x.date_ajout || '')) || (y.id - x.id));
    const p = cand[0];
    ouvrirEtiquettes([p.id], { [p.id]: a.quantite || 1 });
}
