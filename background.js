const MENU_ID = "translate-darija";

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: MENU_ID, title: "Translate to Darija", contexts: ["selection"] });
  });
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(console.error);
});

function queueText(text) {
  const clean = (text || "").trim();
  if (!clean) return;
  return chrome.storage.session.set({ pending: { text: clean, ts: Date.now() } });
}

// sidePanel.open() must run synchronously inside the user gesture, before any await.
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== MENU_ID || !tab) return;
  chrome.sidePanel.open({ tabId: tab.id });
  queueText(info.selectionText);
});

chrome.commands.onCommand.addListener((command, tab) => {
  if (command !== "translate-selection" || !tab) return;
  chrome.sidePanel.open({ tabId: tab.id });
  chrome.scripting
    .executeScript({ target: { tabId: tab.id }, func: () => window.getSelection().toString() })
    .then(([result]) => queueText(result && result.result))
    .catch(() => {}); // e.g. chrome:// pages can't be scripted
});
