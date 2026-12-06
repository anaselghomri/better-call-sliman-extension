// Registers / removes the selection-watching content script. Needs the optional site access permission.

export const SITES = ["http://*/*", "https://*/*"];
const ID = "bcs-selection";

export const hasSiteAccess = () => chrome.permissions.contains({ origins: SITES });

export async function ensureRegistered() {
  const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [ID] });
  if (existing.length) return;
  await chrome.scripting.registerContentScripts([
    {
      id: ID,
      matches: SITES,
      js: ["content/selection.js"],
      allFrames: true,
      runAt: "document_idle",
      persistAcrossSessions: true,
    },
  ]);
}

// Registered scripts only apply to pages loaded from now on, so also inject into tabs that are already open.
export async function injectIntoOpenTabs() {
  const tabs = await chrome.tabs.query({ url: SITES });
  await Promise.allSettled(
    tabs.map((t) => chrome.scripting.executeScript({ target: { tabId: t.id, allFrames: true }, files: ["content/selection.js"] }))
  );
}

export async function enableWatcher() {
  await ensureRegistered();
  await injectIntoOpenTabs();
}

export async function disableWatcher() {
  try {
    await chrome.scripting.unregisterContentScripts({ ids: [ID] });
  } catch {
    /* not registered */
  }
}
