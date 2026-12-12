// Panneau latéral : Stock Radar (page « Scan avant achat ») dans un cadre.
// L'ASIN de l'onglet Amazon actif, ou un code tapé / sélectionné, est envoyé au cadre.
const cadre = document.getElementById('sr');
const ORIGINE = 'https://allibo84.github.io';
let pret = false, enAttente = '', dernier = '';

function envoyer(code) {
  code = String(code || '').trim();
  if (!code) return;
  if (!pret) { enAttente = code; return; }
  dernier = code;
  cadre.contentWindow.postMessage({ type: 'SR_SCAN', code }, ORIGINE);
}
window.addEventListener('message', (e) => {
  if (e.origin !== ORIGINE || !e.data) return;
  if (e.data.type === 'SR_PANNEAU_PRET') { pret = true; if (enAttente) { const c = enAttente; enAttente = ''; envoyer(c); } }
});
document.getElementById('barre').addEventListener('submit', (e) => {
  e.preventDefault();
  envoyer(document.getElementById('code').value);
});

// ASIN d'une adresse de fiche Amazon (/dp/…, /gp/product/…)
function asinDeUrl(url) {
  const m = String(url || '').match(/amazon\.(fr|de|es|it|co\.uk|nl|com\.be)\/(?:.*\/)?(?:dp|gp\/product|gp\/aw\/d)\/([A-Z0-9]{10})/i);
  return m ? m[2].toUpperCase() : '';
}
async function suivreOngletActif() {
  const [onglet] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const asin = asinDeUrl(onglet && onglet.url);
  document.getElementById('page').textContent = asin ? 'Page Amazon : ' + asin : '';
  if (asin && asin !== dernier) { document.getElementById('code').value = asin; envoyer(asin); }
}
chrome.tabs.onActivated.addListener(suivreOngletActif);
chrome.tabs.onUpdated.addListener((id, changement, onglet) => { if (onglet.active && (changement.url || changement.status === 'complete')) suivreOngletActif(); });
// Code choisi avec le clic droit « Scanner dans Stock Radar »
chrome.runtime.onMessage.addListener((m) => { if (m && m.type === 'SR_SCAN_CODE') { document.getElementById('code').value = m.code; envoyer(m.code); } });
suivreOngletActif();
