// ═══════════════════════════════════════════════════════════════════
// STOCK RADAR — Images des produits
// Les images viennent du catalogue Amazon (table fiches_amazon, remplie par la synchro serveur).
// Seule l'adresse est gardée : l'image elle-même reste hébergée par Amazon.
// Une vignette est ajoutée automatiquement devant le nom des produits dans toutes les listes
// (repère : l'élément .achat-nom), et en grand dans la fiche produit.
// ═══════════════════════════════════════════════════════════════════

let imagesParAsin = new Map();
const RE_ASIN_IMG = /\bB0[A-Z0-9]{8}\b/;

function chargerImagesProduits() {
    imagesParAsin = new Map();
    (typeof fichesAmazon !== 'undefined' ? fichesAmazon : []).forEach(f => { if (f && f.image) imagesParAsin.set(String(f.asin).toUpperCase(), f.image); });
}

// Adresse de l'image à la taille voulue (Amazon redimensionne avec ._SL<taille>_ avant l'extension)
function imageAsin(asin, taille) {
    const u = imagesParAsin.get(String(asin || '').toUpperCase());
    if (!u) return '';
    return taille ? u.replace(/(\.[a-z]+)$/i, `._SL${taille}_$1`) : u;
}

function vignetteHtml(asin, px = 40) {
    const u = imageAsin(asin, px * 2);
    if (!u) return '';
    return `<img class="vignette-produit" src="${escapeHtml(u)}" alt="" loading="lazy" width="${px}" height="${px}" data-asin="${escapeHtml(String(asin).toUpperCase())}" onclick="event.stopPropagation();agrandirImage('${escapeHtml(String(asin).toUpperCase())}')" onerror="this.remove()">`;
}

// Retrouve l'ASIN d'une ligne : ASIN écrit dans la ligne, sinon EAN ou nom d'une fiche produit
let indexProduitsImages = null, indexProduitsTaille = -1;
function indexProduits() {
    if (indexProduitsImages && indexProduitsTaille === products.length) return indexProduitsImages;
    const parEan = new Map(), parNom = new Map();
    products.forEach(p => {
        const a = String(p.asin || '').trim().toUpperCase();
        if (!RE_ASIN_IMG.test(a)) return;
        if (p.ean) parEan.set(String(p.ean).trim(), a);
        if (p.nom) parNom.set(String(p.nom).trim().toLowerCase(), a);
    });
    indexProduitsImages = { parEan, parNom }; indexProduitsTaille = products.length;
    return indexProduitsImages;
}
function asinDeLigne(nomEl) {
    const ligne = nomEl.closest('tr, .liste-ligne, .card, li') || nomEl.parentElement;
    if (ligne?.dataset?.asin) return ligne.dataset.asin;
    const texte = ligne ? ligne.textContent : '';
    const m = texte.match(RE_ASIN_IMG);
    if (m) return m[0];
    const idx = indexProduits();
    const eans = texte.match(/\b\d{12,14}\b/g) || [];
    for (const e of eans) if (idx.parEan.has(e)) return idx.parEan.get(e);
    return idx.parNom.get(String(nomEl.textContent || '').trim().toLowerCase()) || '';
}

// Ajoute la vignette devant chaque nom de produit pas encore traité
function ajouterVignettes(racine = document) {
    if (!imagesParAsin.size || typeof products === 'undefined') return;
    racine.querySelectorAll('.achat-nom:not([data-vig]), .derniere-vente .lib:not([data-vig])').forEach(el => {
        el.dataset.vig = '1';
        if (el.closest('.vig-bloc') || el.querySelector('.vignette-produit')) return;
        const asin = asinDeLigne(el);
        const img = asin && vignetteHtml(asin, el.closest('.derniere-vente') ? 34 : 40);
        if (!img) return;
        const bloc = el.parentElement;
        if (!bloc || bloc.querySelector('img')) return;          // la ligne a déjà son image
        // On regroupe le nom et ce qui le suit (codes, catégorie…) à droite de l'image ;
        // dans les listes compactes (accueil), seul le libellé est concerné
        const wrap = document.createElement(el.tagName === 'SPAN' ? 'span' : 'div'); wrap.className = 'vig-bloc' + (el.tagName === 'SPAN' ? ' lib' : '');
        const droite = document.createElement(el.tagName === 'SPAN' ? 'span' : 'div'); droite.className = 'vig-texte';
        bloc.insertBefore(wrap, el);
        if (el.tagName === 'SPAN') { el.classList.remove('lib'); droite.appendChild(el); }
        else { let n = el; while (n) { const suiv = n.nextSibling; droite.appendChild(n); n = suiv; } }
        wrap.insertAdjacentHTML('afterbegin', img);
        wrap.appendChild(droite);
    });
}

// Image en grand (clic sur une vignette)
function agrandirImage(asin) {
    const u = imageAsin(asin);
    if (!u) return;
    let o = document.getElementById('image-agrandie');
    if (!o) {
        o = document.createElement('div'); o.id = 'image-agrandie';
        o.onclick = () => o.remove();
        document.body.appendChild(o);
    }
    const p = products.find(x => String(x.asin || '').toUpperCase() === asin);
    o.innerHTML = `<div class="image-agrandie-boite" onclick="event.stopPropagation()"><img src="${escapeHtml(u)}" alt=""><div class="image-agrandie-pied">${p ? `<span>${escapeHtml(p.nom || '')}</span>` : ''}<span class="kpi-sous">${escapeHtml(asin)}</span><button type="button" class="scan-button" onclick="document.getElementById('image-agrandie').remove()">Fermer</button></div></div>`;
}
document.addEventListener('keydown', e => { if (e.key === 'Escape') document.getElementById('image-agrandie')?.remove(); });

// Surveille les listes affichées : chaque nouveau rendu reçoit ses vignettes
let vigAttente = null;
new MutationObserver(() => {
    if (vigAttente) return;
    vigAttente = requestAnimationFrame(() => { vigAttente = null; ajouterVignettes(); });
}).observe(document.documentElement, { childList: true, subtree: true });
