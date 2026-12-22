// ═══════════════════════════════════════════════════════════════════
// STOCK RADAR — Réception des achats par scan (caméra)
// Chaque code-barres lu réceptionne 1 unité de l'achat en attente qui porte cet EAN (le plus ancien d'abord).
// ═══════════════════════════════════════════════════════════════════
let recScanLecteur = null, recScanFile = Promise.resolve(), recScanDernier = { code: '', t: 0 }, recScanJournal = [];

function recScanNorm(c) { return String(c || '').replace(/\D/g, '').replace(/^0+/, ''); }

function recScanTrouverAchat(code) {
    const n = recScanNorm(code);
    if (!n) return null;
    const l = achats.filter(a => !a.recu && achatReste(a) > 0 && (recScanNorm(a.ean) === n || (a.asin && String(a.asin).toUpperCase() === String(code).toUpperCase())));
    l.sort((x, y) => String(x.date_achat || '').localeCompare(String(y.date_achat || '')) || (x.id - y.id));
    return l[0] || null;
}

function recScanMessage(texte, type) {
    const z = document.getElementById('rec-scan-msg');
    if (!z) return;
    z.textContent = texte;
    z.style.background = type === 'ok' ? 'rgba(39,174,96,.15)' : type === 'doublon' ? 'rgba(243,156,18,.18)' : 'rgba(192,57,43,.15)';
}

function recScanAfficherJournal() {
    const z = document.getElementById('rec-scan-liste');
    if (!z) return;
    z.innerHTML = recScanJournal.length
        ? recScanJournal.map(x => `<div style="display:flex;justify-content:space-between;gap:8px;padding:5px 0;border-bottom:1px solid var(--border);font-size:13px;"><span>${escapeHtml(x.nom)}</span><strong>× ${x.n}</strong></div>`).join('')
        : '<div class="kpi-sous">Rien reçu pour l\'instant.</div>';
}

function recScanTraiter(code) {
    // Les lectures sont traitées l'une après l'autre : chaque réception recharge les achats
    recScanFile = recScanFile.then(async () => {
        const a = recScanTrouverAchat(code);
        if (!a) {
            playSound('ko');
            const dejaRecu = achats.find(x => recScanNorm(x.ean) === recScanNorm(code));
            recScanMessage(dejaRecu ? `⚠️ ${dejaRecu.nom} : déjà entièrement reçu` : `❌ ${code} : aucun achat en attente avec ce code`, 'ko');
            return;
        }
        const id = await receptionnerAchat(a, 1);
        if (!id) { playSound('ko'); recScanMessage('❌ Réception impossible pour ' + a.nom, 'ko'); return; }
        playSound('ok');
        const apres = achats.find(x => x.id === a.id);
        const reste = apres ? achatReste(apres) : 0;
        const ligne = recScanJournal.find(x => x.id === a.id);
        if (ligne) ligne.n++; else recScanJournal.unshift({ id: a.id, nom: a.nom || code, n: 1 });
        recScanMessage(`✅ ${a.nom} — ${reste > 0 ? `reste ${reste} à recevoir` : 'achat complet'}`, 'ok');
        recScanAfficherJournal();
    }).catch(e => { console.warn('Réception par scan :', e); recScanMessage('❌ ' + e.message, 'ko'); });
}

async function ouvrirReceptionScan() {
    if (typeof ZXing === 'undefined') return toastError('Scanner non disponible', 'Vérifiez votre connexion internet puis rechargez la page.');
    if (typeof stopAllScanners === 'function') stopAllScanners('reception');
    fermerReceptionScan();
    recScanJournal = [];
    const o = document.createElement('div');
    o.id = 'rec-scan-voile';
    o.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:9998;display:flex;justify-content:flex-end;';
    o.innerHTML = `<div role="dialog" aria-modal="true" aria-label="Réceptionner en scannant" style="background:var(--bg-elevated);width:100%;max-width:440px;height:100%;box-sizing:border-box;padding:20px;overflow-y:auto;display:flex;flex-direction:column;gap:12px;">
        <div style="display:flex;justify-content:space-between;align-items:center;"><strong style="font-size:16px;">📷 Réceptionner en scannant</strong><button type="button" class="ico-btn" aria-label="Fermer" onclick="fermerReceptionScan()">✕</button></div>
        <div class="kpi-sous">Scannez chaque produit : 1 unité est ajoutée au stock sur l'achat en attente qui a ce code-barres (le plus ancien d'abord).</div>
        <video id="rec-scan-video" playsinline muted autoplay style="width:100%;max-height:300px;background:#000;border-radius:10px;object-fit:cover;"></video>
        <div id="rec-scan-msg" style="padding:10px 12px;border-radius:8px;font-size:14px;font-weight:600;background:rgba(0,0,0,.05);">Visez un code-barres…</div>
        <div><strong style="font-size:13px;">Reçus pendant cette session</strong><div id="rec-scan-liste"></div></div>
        <div style="display:flex;gap:8px;margin-top:auto;">
            <input id="rec-scan-manuel" class="search-input" inputmode="numeric" placeholder="ou saisir un code" style="flex:1;" onkeydown="if(event.key==='Enter'){recScanTraiter(this.value.trim());this.value='';}">
            <button type="button" class="scan-button export" onclick="fermerReceptionScan()">Terminer</button>
        </div></div>`;
    document.body.appendChild(o);
    recScanAfficherJournal();
    try {
        recScanLecteur = new ZXing.BrowserMultiFormatReader();
        recScanMessage('Démarrage de la caméra… autorisez-la si le navigateur le demande.', 'doublon');
        const cb = (result) => {
            if (!result) return;
            const code = result.getText(), now = Date.now();
            // Le même code lu en continu ne compte qu'une fois par 2,5 s (il faut éloigner puis re-présenter le produit)
            if (code === recScanDernier.code && now - recScanDernier.t < 2500) { recScanDernier.t = now; return; }
            recScanDernier = { code, t: now };
            recScanTraiter(code);
        };
        // Caméra arrière demandée directement (sur téléphone, les noms des caméras sont vides avant l'autorisation)
        recScanLecteur.decodeFromConstraints({ audio: false, video: { facingMode: { ideal: 'environment' } } }, 'rec-scan-video', cb)
            .catch(e => recScanMessage('❌ Caméra indisponible : ' + (/Permission|NotAllowed/i.test(e.name + e.message) ? "autorisez l'accès à la caméra pour Stock Radar dans le navigateur" : e.message), 'ko'));
        setTimeout(() => {
            const v = document.getElementById('rec-scan-video');
            if (v && !v.srcObject) recScanMessage('❌ Aucune image de la caméra : vérifiez l\'autorisation caméra du navigateur pour ce site (cadenas à côté de l\'adresse).', 'ko');
            else if (v && document.getElementById('rec-scan-msg')?.textContent.startsWith('Démarrage')) recScanMessage('Visez un code-barres…', 'doublon');
        }, 4000);
    } catch (e) {
        recScanMessage('❌ Caméra indisponible : ' + (/Permission|NotAllowed/i.test(e.name + e.message) ? "autorisez l'accès à la caméra pour Stock Radar dans le navigateur" : e.message), 'ko');
    }
}

function fermerReceptionScan() {
    if (recScanLecteur) { try { recScanLecteur.reset(); } catch (e) {} recScanLecteur = null; }
    const v = document.getElementById('rec-scan-video');
    if (v && v.srcObject) { try { v.srcObject.getTracks().forEach(t => t.stop()); } catch (e) {} }
    document.getElementById('rec-scan-voile')?.remove();
}
