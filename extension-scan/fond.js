// Clic sur l'icône : ouvre le panneau latéral. Clic droit sur un texte sélectionné : le scanne.
chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  chrome.contextMenus.create({ id: 'sr-scan', title: 'Scanner « %s » dans Stock Radar', contexts: ['selection'] });
});
chrome.contextMenus.onClicked.addListener(async (info, onglet) => {
  if (info.menuItemId !== 'sr-scan') return;
  const code = String(info.selectionText || '').replace(/[^0-9A-Za-z]/g, '');
  if (!code) return;
  await chrome.sidePanel.open({ windowId: onglet.windowId }).catch(() => {});
  // Le panneau vient peut-être de s'ouvrir : on lui laisse le temps d'écouter
  setTimeout(() => chrome.runtime.sendMessage({ type: 'SR_SCAN_CODE', code }).catch(() => {}), 600);
});

// Bouton « Scanner » sur la fiche Amazon et raccourci clavier : ouvrent le panneau (Chrome exige un geste de l'utilisateur).
chrome.runtime.onMessage.addListener((m, expediteur) => {
  if (m && m.type === 'SR_OUVRIR' && expediteur.tab) chrome.sidePanel.open({ tabId: expediteur.tab.id }).catch(() => {});
});
chrome.commands.onCommand.addListener((commande, onglet) => {
  if (commande === 'ouvrir-scan' && onglet) chrome.sidePanel.open({ tabId: onglet.id }).catch(() => {});
});
