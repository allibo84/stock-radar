// ═══════════════════════════════════════════════════════════════════
// STOCK RADAR — Confort sur téléphone
//  · Feuille « Scanner » (barre du bas) · points sous les tuiles du tableau de bord
//  · Tableaux affichés en cartes : chaque cellule reçoit le titre de sa colonne
// ═══════════════════════════════════════════════════════════════════

const ecranTelephone = () => window.matchMedia('(max-width: 768px)').matches;

// ───────── Feuille « Scanner » ─────────
function ouvrirFeuilleScan() {
    const f = document.getElementById('feuille-scan');
    if (!f) { if (typeof openQuickScan === 'function') openQuickScan(); return; }
    f.classList.add('ouverte');
    f.querySelector('.feuille-scan-panneau button')?.focus();
}
function fermerFeuilleScan() { document.getElementById('feuille-scan')?.classList.remove('ouverte'); }
document.addEventListener('keydown', e => { if (e.key === 'Escape') fermerFeuilleScan(); });

// ───────── Points sous les tuiles ─────────
function majPointsTuiles() {
    const z = document.getElementById('dash-tuiles'), p = document.getElementById('dash-tuiles-points');
    if (!z || !p) return;
    const n = z.children.length;
    if (p.children.length !== n) p.innerHTML = '<span></span>'.repeat(n);
    const w = z.firstElementChild?.getBoundingClientRect().width || 1;
    const fin = z.scrollLeft + z.clientWidth >= z.scrollWidth - 4;
    const actif = fin ? n - 1 : Math.round(z.scrollLeft / (w + 12));
    [...p.children].forEach((s, i) => s.classList.toggle('actif', i === actif));
}
(function brancherTuiles() {
    const z = document.getElementById('dash-tuiles');
    if (!z) return;
    let t = null;
    z.addEventListener('scroll', () => { cancelAnimationFrame(t); t = requestAnimationFrame(majPointsTuiles); }, { passive: true });
    new MutationObserver(majPointsTuiles).observe(z, { childList: true });
})();

// ───────── Tableaux en cartes ─────────
// Sur téléphone, chaque ligne devient une carte ; la 1re colonne de texte sert de titre.
function tableEnCartes(t) {
    if (!t || t.dataset.cartes === 'non' || t.closest('.modal-content.etiquettes, .pas-cartes')) return;
    const th = t.tHead?.rows[t.tHead.rows.length - 1];
    if (!th || th.cells.length < 3) return;
    const titres = [...th.cells].map(c => c.textContent.trim());
    // Colonne « titre » : la première dont l'en-tête parle du produit, sinon la première colonne avec du texte
    let iTitre = titres.findIndex(x => /produit|article|nom|désignation|commande/i.test(x));
    if (iTitre < 0) iTitre = titres.findIndex(x => x && !/^(☐|✓)?$/.test(x));
    for (const tb of t.tBodies) for (const tr of tb.rows) {
        let i = 0;
        for (const td of tr.cells) {
            if (!td.hasAttribute('data-label')) td.setAttribute('data-label', titres[i] || '');
            if (i === iTitre && td.colSpan === 1) td.classList.add('cellule-titre');
            i += td.colSpan || 1;
        }
    }
    t.classList.add('en-cartes');
}
function tablesEnCartes(racine) {
    if (!ecranTelephone()) return;
    (racine || document).querySelectorAll('.tab-content table').forEach(tableEnCartes);
}
let tablesAttente = null;
new MutationObserver(() => {
    if (!ecranTelephone()) return;
    clearTimeout(tablesAttente);
    tablesAttente = setTimeout(() => tablesEnCartes(document.querySelector('.tab-content.active')), 80);
}).observe(document.getElementById('main-content') || document.body, { childList: true, subtree: true });
window.matchMedia('(max-width: 768px)').addEventListener?.('change', e => {
    if (e.matches) tablesEnCartes();
    else document.querySelectorAll('table.en-cartes').forEach(t => t.classList.remove('en-cartes'));
});
