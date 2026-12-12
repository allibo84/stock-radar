// Petit bouton « Scanner » sur les fiches produit Amazon : un clic ouvre le panneau Stock Radar.
(() => {
  if (!/\/(?:dp|gp\/product|gp\/aw\/d)\/[A-Z0-9]{10}/i.test(location.pathname)) return;
  if (document.getElementById('sr-scan-bouton')) return;
  const b = document.createElement('button');
  b.id = 'sr-scan-bouton';
  b.type = 'button';
  b.textContent = '📡 Scanner';
  b.title = 'Ouvrir le scan Stock Radar (raccourci : Alt+Maj+S)';
  b.style.cssText = 'position:fixed;right:14px;bottom:90px;z-index:2147483646;border:0;border-radius:22px;padding:10px 16px;background:#2d5a27;color:#fff;font:600 14px system-ui,sans-serif;box-shadow:0 4px 14px rgba(0,0,0,.3);cursor:pointer;';
  b.addEventListener('click', () => { chrome.runtime.sendMessage({ type: 'SR_OUVRIR' }).catch(() => {}); });
  document.body.appendChild(b);
})();
