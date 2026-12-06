// Controller: wires Store, Api, Speech and UI together.

import { Store } from "./store.js";
import * as Api from "./api.js";
import { Speech } from "./speech.js";
import { extractPage, chunkBlocks, pairTranslation, hostOf } from "./page.js";
import { togglePagePicker } from "./picker.js";
import { SITES, hasSiteAccess, enableWatcher, disableWatcher, ensureRegistered } from "./watcher.js";
import {
  $, VIEWS, applyTheme, showView, toast, showBanner, hideBanner, setBusy, setSkeleton, showResult, hideResult,
  setStarred, setSpeakingUi, setMic, fillVoices, setSliderLabels, renderHistory,
  setPageInfo, setPageProgress, clearPageList, appendPageItem, markPlaying, setPageButtons,
} from "./ui.js";

const MIC_LANG = { "": "en-US", English: "en-US", French: "fr-FR", Arabic: "ar-MA", Spanish: "es-ES" };

let S; // settings cache
let current = null; // history entry currently shown in the result card
let abortCtl = null; // set while a translation is in flight
let lastPendingTs = 0;
let recognition = null;
let query = "";
let favOnly = false;
let clearTimer = null;

const AUTO_MAX = 1500; // longest selection that is auto-translated
const PAGE_BATCH = 4; // sections translated per click (each section is one API request)
let myWindowId = null;
let lastAutoText = "";
let queuedAuto = null; // newest selection that arrived while a translation was running
let warnedLong = false;
let page = { url: "", chunks: [], next: 0, items: [], busy: null, token: 0 };
let reading = false;
let readToken = 0;
let autoPageTimer;
const seenPages = new Set();
let picking = false;
let pickingTabId = null;

const debounce = (fn, ms) => {
  let t;
  return (...a) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  };
};

/* ---------- helpers ---------- */

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false; // panel may not have focus; the text is still in the input box
  }
}

const speechHooks = {
  onState: setSpeakingUi,
  onNotice: (message, kind) => toast(message, { kind, duration: 5000 }),
};

function speak(text) {
  Speech.speak(text, { rate: S.rate, pitch: S.pitch, voiceURI: S.voiceURI }, speechHooks).catch(() =>
    toast("Couldn't start speech.", { kind: "error" })
  );
}

function goTo(name) {
  if (name !== "page" && picking) stopPicking();
  showView(name);
  if (name === "history") refreshHistory();
  if (name === "page") syncPageToTab();
}

/* ---------- translate ---------- */

function retryCaption({ attempt, of, waitMs, kind }) {
  const secs = Math.max(1, Math.round(waitMs / 1000));
  const why = kind === "ratelimit" ? "Rate limit reached" : kind === "network" ? "Connection problem" : "Server busy";
  return `${why}. Retrying in ${secs}s (attempt ${attempt} of ${of})…`;
}

async function runTranslate(raw) {
  if (abortCtl) return;
  const text = (raw ?? $("input").value).trim();
  goTo("translate");
  if (!text) return toast("Type or select some text first.", { kind: "warn" });
  if (!S.username || !S.password) {
    goTo("settings");
    return toast("Add your API username and password first.", { kind: "warn" });
  }

  abortCtl = new AbortController();
  setBusy(true);
  hideBanner();
  hideResult();
  Speech.stop();
  setSkeleton(true, "Translating…");
  try {
    const data = await Api.translate(
      S,
      { text, sourceLanguage: $("source").value },
      { signal: abortCtl.signal, onRetry: (r) => setSkeleton(true, retryCaption(r)) }
    );
    current = await Store.addHistory(data.original ?? text, data.translation);
    setStarred(current.fav);
    showResult(data.translation);
    if (S.autoRead) speak(data.translation);
  } catch (err) {
    if (err.kind === "cancelled") {
      queuedAuto = null;
      toast("Cancelled.");
    }
    else showBanner(err instanceof Api.ApiError ? err.message : "Something went wrong. Please try again.");
  } finally {
    abortCtl = null;
    setBusy(false);
    setSkeleton(false);
    if (queuedAuto) {
      const next = queuedAuto;
      queuedAuto = null;
      if (S.autoSelection) runTranslate(next);
    }
  }
}

function onTranslateClick() {
  if (abortCtl) abortCtl.abort();
  else runTranslate();
}

/* ---------- text from the page (context menu / shortcut) ---------- */

function takePending(pending) {
  if (!pending || pending.ts <= lastPendingTs) return;
  lastPendingTs = pending.ts;
  chrome.storage.session.remove("pending");
  $("input").value = pending.text; // paste into the box
  copyText(pending.text); // and copy to the clipboard
  runTranslate(pending.text);
}

/* ---------- auto-translate selection ---------- */

async function handleSelection(text, tab) {
  if (!S.autoSelection) return;
  if (!tab?.active || tab.windowId !== myWindowId) return; // only the tab you're looking at
  text = (text || "").trim();
  if (!text) {
    lastAutoText = ""; // selection cleared, so selecting the same text again counts as new
    return;
  }
  if (text === lastAutoText || text.length < 2 || !/\p{L}/u.test(text)) return;
  if (text.length > AUTO_MAX) {
    if (!warnedLong) {
      warnedLong = true;
      toast(`That selection is long. Auto-translate handles up to ${AUTO_MAX} characters; use the Page tab for whole pages.`, { kind: "warn", duration: 5000 });
    }
    return;
  }
  lastAutoText = text;
  $("input").value = text;
  if (abortCtl) queuedAuto = text; // translate the newest selection as soon as the current one finishes
  else runTranslate(text);
}

async function setAutoSelection(on) {
  if (on) {
    const granted = await chrome.permissions.request({ origins: SITES });
    if (!granted) {
      $("autoSel").checked = false;
      return toast("Auto-translate needs permission to see the text you select on web pages.", { kind: "warn", duration: 5000 });
    }
    try {
      await enableWatcher();
    } catch {
      $("autoSel").checked = false;
      return toast("Couldn't turn on auto-translate. Try reloading the extension.", { kind: "error" });
    }
  } else {
    await disableWatcher();
  }
  S.autoSelection = on;
  await Store.setSettings({ autoSelection: on });
  toast(on ? "Auto-translate is on. Select text on any page." : "Auto-translate is off.", { kind: on ? "success" : "info" });
}

/* ---------- translate the page & pick a part ---------- */

const activeTab = async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
const isWeb = (url) => /^https?:/i.test(url || "");
const sameUrl = (a, b) => (a || "").split("#")[0] === (b || "").split("#")[0];

function setPicking(active, tabId = null) {
  picking = active;
  pickingTabId = active ? tabId : null;
  const btn = $("pagePick");
  if (!btn) return;
  btn.setAttribute("aria-pressed", String(active));
  btn.textContent = active ? "Cancel pick" : "Pick a part";
}

async function stopPicking() {
  const tabId = pickingTabId;
  setPicking(false);
  if (tabId != null) {
    await togglePagePicker(tabId, false).catch(() => {});
  }
}

function refreshPageButtons() {
  const left = page.chunks.length - page.next;
  const busy = Boolean(page.busy);
  setPageButtons({
    canRead: page.items.length > 0,
    reading,
    busy,
    moreLabel: !busy && left > 0 && page.items.length ? `Translate more (${left} ${left === 1 ? "section" : "sections"} left)` : "",
  });
  if ($("pagePick")) $("pagePick").disabled = busy;
}

function resetPage(url) {
  if (picking) stopPicking();
  page.busy?.abort();
  page = { url, chunks: [], next: 0, items: [], busy: null, token: page.token + 1 };
  readToken++;
  reading = false;
  clearPageList();
  setPageProgress(false);
  refreshPageButtons();
}

// Keeps the Page tab in step with the tab you're looking at.
async function syncPageToTab() {
  const tab = await activeTab();
  if (!tab) return;
  if (tab.url && !sameUrl(tab.url, page.url)) {
    Speech.stop();
    resetPage(tab.url);
  }
  setPageInfo(tab.title, tab.url ? hostOf(tab.url) : "");
}

async function readActivePage(tab, interactive) {
  const run = async () => (await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: extractPage }))[0]?.result;
  try {
    return await run();
  } catch (err) {
    if (!interactive) throw err;
    // Not allowed yet on this page: ask once for access to the sites you read.
    if (!(await chrome.permissions.request({ origins: SITES }))) throw new Error("denied");
    return run();
  }
}

async function togglePickPart() {
  if (page.busy) return;
  if (picking) {
    await stopPicking();
    return;
  }
  if (!S.username || !S.password) {
    goTo("settings");
    return toast("Add your API username and password first.", { kind: "warn" });
  }
  const tab = await activeTab();
  if (!tab?.id || (tab.url && !isWeb(tab.url))) {
    return toast("Open a normal web page first. Browser pages can't be read.", { kind: "warn" });
  }

  try {
    await togglePagePicker(tab.id, true);
  } catch {
    if (!(await chrome.permissions.request({ origins: SITES }))) {
      return toast("Without site access I can't let you pick a part of the page.", { kind: "error" });
    }
    try {
      await togglePagePicker(tab.id, true);
    } catch {
      return toast("This page can't be read (browser pages and the Chrome Web Store are off limits).", { kind: "error" });
    }
  }

  setPicking(true, tab.id);
  toast("Click any section on the page to translate it.");
}

async function translatePickedPart(data) {
  if (page.busy) return;
  if (!S.username || !S.password) {
    goTo("settings");
    return toast("Add your API username and password first.", { kind: "warn" });
  }
  if (!data?.blocks?.length) {
    return toast("I couldn't find readable text in that section.", { kind: "warn" });
  }

  goTo("page");
  Speech.stop();
  resetPage(data.url);
  setPageInfo(data.title, hostOf(data.url));
  page.chunks = chunkBlocks(data.blocks);
  await translateNextBatch();
}

async function translatePage({ interactive = true } = {}) {
  if (page.busy) return;
  if (!S.username || !S.password) {
    goTo("settings");
    return toast("Add your API username and password first.", { kind: "warn" });
  }
  const tab = await activeTab();
  if (!tab?.id || (tab.url && !isWeb(tab.url))) {
    return toast("Open a normal web page first. Browser pages can't be read.", { kind: "warn" });
  }
  let data;
  try {
    data = await readActivePage(tab, interactive);
  } catch (err) {
    return toast(
      err.message === "denied"
        ? "Without site access I can't read the page."
        : "This page can't be read (browser pages and the Chrome Web Store are off limits).",
      { kind: "error" }
    );
  }
  if (!data?.blocks?.length) return toast("I couldn't find readable text on this page.", { kind: "warn" });

  Speech.stop();
  resetPage(data.url);
  setPageInfo(data.title, hostOf(data.url));
  page.chunks = chunkBlocks(data.blocks);
  await translateNextBatch();
}

async function translateNextBatch() {
  if (page.busy || !page.chunks.length) return;
  const ctl = new AbortController();
  page.busy = ctl;
  const token = page.token;
  const total = page.chunks.length;
  const end = Math.min(page.next + PAGE_BATCH, total);
  refreshPageButtons();
  try {
    for (; page.next < end; page.next++) {
      if (token !== page.token) return;
      const progress = (caption) => setPageProgress(true, caption, page.next / total);
      progress(`Translating section ${page.next + 1} of ${total}…`);
      const chunk = page.chunks[page.next];
      const data = await Api.translate(S, { text: chunk.text }, { signal: ctl.signal, onRetry: (r) => progress(retryCaption(r)) });
      if (token !== page.token) return;
      for (const pair of pairTranslation(chunk.blocks, data.translation)) {
        page.items.push(pair);
        appendPageItem(pair, pageHandlers);
      }
    }
  } catch (err) {
    if (token === page.token) {
      if (err.kind === "cancelled") toast("Stopped.");
      else toast(err instanceof Api.ApiError ? err.message : "Something went wrong translating the page.", { kind: "error" });
    }
  } finally {
    if (page.busy === ctl) page.busy = null;
    if (token === page.token) {
      setPageProgress(false);
      refreshPageButtons();
    }
  }
}

function speakAndWait(text) {
  return new Promise((resolve) => {
    const hooks = {
      ...speechHooks,
      onState: (on) => {
        speechHooks.onState(on);
        if (!on) resolve();
      },
    };
    Speech.speak(text, { rate: S.rate, pitch: S.pitch, voiceURI: S.voiceURI }, hooks).catch(resolve);
  });
}

async function toggleReadPage() {
  if (reading) {
    readToken++;
    reading = false;
    Speech.stop();
    markPlaying(-1);
    return refreshPageButtons();
  }
  if (!page.items.length) return;
  reading = true;
  const my = ++readToken;
  refreshPageButtons();
  for (let i = 0; i < page.items.length && my === readToken; i++) {
    markPlaying(i);
    await speakAndWait(page.items[i].translation);
  }
  if (my === readToken) {
    reading = false;
    markPlaying(-1);
    refreshPageButtons();
  }
}

const pageHandlers = {
  onListen(pair, index) {
    readToken++; // a manual play interrupts "read aloud"
    reading = false;
    markPlaying(index);
    refreshPageButtons();
    speakAndWait(pair.translation).then(() => markPlaying(-1));
  },
  async onCopy(pair) {
    toast((await copyText(pair.translation)) ? "Translation copied." : "Couldn't copy. Select the text and press Ctrl+C.", { kind: "success" });
  },
};

async function setAutoPage(on) {
  if (on && !(await chrome.permissions.request({ origins: SITES }))) {
    $("autoPage").checked = false;
    return toast("Translating pages automatically needs permission to read the pages you open.", { kind: "warn", duration: 5000 });
  }
  S.autoPage = on;
  await Store.setSettings({ autoPage: on });
  toast(on ? "Pages will be translated when you open them." : "Automatic page translation is off.", { kind: on ? "success" : "info" });
  if (on) scheduleAutoPage();
}

function scheduleAutoPage() {
  clearTimeout(autoPageTimer);
  autoPageTimer = setTimeout(runAutoPage, 900);
}

async function runAutoPage() {
  if (document.getElementById("view-page").hidden === false) syncPageToTab();
  if (!S.autoPage || page.busy || abortCtl) return;
  const tab = await activeTab();
  if (!tab?.id || !isWeb(tab.url)) return;
  const key = tab.url.split("#")[0];
  if (seenPages.has(key)) return; // translate each page once per session
  seenPages.add(key);
  goTo("page");
  translatePage({ interactive: false });
}

/* ---------- voice input ---------- */

function toggleMic() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) return toast("Speech recognition isn't available in this browser.", { kind: "error" });
  if (recognition) return recognition.stop();

  const r = new SR();
  r.lang = MIC_LANG[$("source").value] || "en-US";
  r.interimResults = true;
  r.onresult = (e) => {
    const text = Array.from(e.results).map((x) => x[0].transcript).join(" ");
    $("input").value = text;
    if (e.results[e.results.length - 1].isFinal) runTranslate(text);
  };
  r.onerror = (e) => {
    if (e.error === "not-allowed" || e.error === "service-not-allowed") {
      chrome.tabs.create({ url: chrome.runtime.getURL("mic.html") });
      toast("Allow microphone access in the tab that just opened, then press Speak again.", { kind: "warn", duration: 6000 });
    } else if (e.error !== "no-speech" && e.error !== "aborted") {
      toast(`Microphone error: ${e.error}`, { kind: "error" });
    }
  };
  r.onend = () => {
    recognition = null;
    setMic(false);
  };
  recognition = r;
  setMic(true);
  r.start();
}

/* ---------- history ---------- */

async function refreshHistory() {
  const all = await Store.getHistory();
  const q = query.trim().toLowerCase();
  const items = all.filter(
    (x) => (!favOnly || x.fav) && (!q || x.original.toLowerCase().includes(q) || x.translation.toLowerCase().includes(q))
  );
  const empty = !all.length
    ? "No translations yet. They will show up here."
    : favOnly && !q
      ? "No favorites yet. Tap ☆ on a translation to keep it."
      : `Nothing matches “${query.trim()}”.`;
  renderHistory(items, historyHandlers, empty);
}

const historyHandlers = {
  onUse(item) {
    $("input").value = item.original;
    current = item;
    setStarred(item.fav);
    showResult(item.translation);
    goTo("translate");
  },
  async onCopy(item) {
    toast((await copyText(item.translation)) ? "Translation copied." : "Couldn't copy. Select the text and press Ctrl+C.", {
      kind: "success",
    });
  },
  async onFav(item) {
    const updated = await Store.toggleFavorite(item.id);
    if (updated && current?.id === updated.id) {
      current = updated;
      setStarred(updated.fav);
    }
    toast(updated?.fav ? "Added to favorites." : "Removed from favorites.");
    refreshHistory();
  },
  async onDelete(item) {
    await Store.remove(item.id);
    if (current?.id === item.id) current = null;
    toast("Deleted.");
    refreshHistory();
  },
};

async function exportHistory() {
  const json = await Store.exportJson();
  const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `darija-history-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast("History exported.", { kind: "success" });
}

async function importHistory(file) {
  if (!file) return;
  try {
    if (file.size > 5 * 1024 * 1024) throw new Error("That file is too large to be a history export.");
    const { added, updated } = await Store.importJson(await file.text());
    toast(
      added || updated
        ? `Imported ${added} new ${added === 1 ? "item" : "items"}${updated ? `, ${updated} marked as favorite` : ""}.`
        : "Nothing new to import.",
      { kind: "success" }
    );
    refreshHistory();
  } catch (err) {
    toast(err.message || "Import failed.", { kind: "error" });
  } finally {
    $("importFile").value = "";
  }
}

function clearHistory() {
  const btn = $("clearBtn");
  if (!clearTimer) {
    btn.textContent = "Click again to confirm";
    clearTimer = setTimeout(() => {
      btn.textContent = "Clear all";
      clearTimer = null;
    }, 3000);
    return;
  }
  clearTimeout(clearTimer);
  clearTimer = null;
  btn.textContent = "Clear all";
  Store.clearHistory().then(() => {
    toast("History cleared.");
    refreshHistory();
  });
}

/* ---------- settings ---------- */

function setSettingsMsg(text, isError = false) {
  const el = $("settingsMsg");
  el.textContent = text;
  el.className = isError ? "error" : "";
}

const formSettings = () => ({
  baseUrl: $("baseUrl").value.trim(),
  username: $("username").value.trim(),
  password: $("password").value,
});

async function saveSettings() {
  const f = formSettings();
  let url;
  try {
    url = new URL(f.baseUrl);
  } catch {
    return setSettingsMsg("That URL isn't valid.", true);
  }
  if (!["localhost", "127.0.0.1"].includes(url.hostname)) {
    const granted = await chrome.permissions.request({ origins: [url.origin + "/*"] });
    if (!granted) return setSettingsMsg("Permission to reach that server was denied.", true);
  }
  f.baseUrl = url.href.replace(/\/+$/, "");
  await Store.setSettings(f);
  Object.assign(S, f);
  setSettingsMsg("Saved.");
  toast("Settings saved.", { kind: "success" });
}

async function testConnection() {
  setSettingsMsg("Testing…");
  try {
    const r = await Api.testConnection({ ...S, ...formSettings() });
    setSettingsMsg(`Connected. “Hello” → ${r.translation}`);
  } catch (err) {
    setSettingsMsg(err.message, true);
  }
}

/* ---------- init ---------- */

function wire() {
  $("tabs").addEventListener("click", (e) => {
    const tab = e.target.closest("[role=tab]");
    if (tab) goTo(tab.id.replace("tab-", ""));
  });
  $("tabs").addEventListener("keydown", (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    const i = VIEWS.findIndex((v) => $(`tab-${v}`).getAttribute("aria-selected") === "true");
    const next = VIEWS[(i + (e.key === "ArrowRight" ? 1 : -1) + VIEWS.length) % VIEWS.length];
    goTo(next);
    $(`tab-${next}`).focus();
  });

  $("translate").onclick = onTranslateClick;
  $("input").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) onTranslateClick();
  });
  $("source").onchange = (e) => Store.setSettings({ source: e.target.value });
  $("mic").onclick = toggleMic;

  $("listen").onclick = () => (Speech.speaking ? Speech.stop() : speak($("output").textContent));
  $("copy").onclick = async () =>
    toast((await copyText($("output").textContent)) ? "Translation copied." : "Couldn't copy. Select the text and press Ctrl+C.", {
      kind: "success",
    });
  $("fav").onclick = async () => {
    if (!current) return;
    const updated = await Store.toggleFavorite(current.id);
    if (!updated) return;
    current = updated;
    setStarred(updated.fav);
    toast(updated.fav ? "Added to favorites." : "Removed from favorites.");
  };

  const saveVoice = debounce(() => Store.setSettings({ rate: S.rate, pitch: S.pitch }), 300);
  $("rate").oninput = (e) => {
    S.rate = Number(e.target.value);
    setSliderLabels(S.rate, S.pitch);
    saveVoice();
  };
  $("pitch").oninput = (e) => {
    S.pitch = Number(e.target.value);
    setSliderLabels(S.rate, S.pitch);
    saveVoice();
  };
  $("voice").onchange = (e) => {
    S.voiceURI = e.target.value;
    Store.setSettings({ voiceURI: S.voiceURI });
  };
  $("autoRead").onchange = (e) => {
    S.autoRead = e.target.checked;
    Store.setSettings({ autoRead: S.autoRead });
  };

  $("search").addEventListener(
    "input",
    debounce((e) => {
      query = e.target.value;
      refreshHistory();
    }, 120)
  );
  $("favOnly").onclick = (e) => {
    favOnly = !favOnly;
    e.currentTarget.setAttribute("aria-pressed", String(favOnly));
    refreshHistory();
  };
  $("exportBtn").onclick = exportHistory;
  $("importBtn").onclick = () => $("importFile").click();
  $("importFile").onchange = (e) => importHistory(e.target.files[0]);
  $("clearBtn").onclick = clearHistory;

  $("autoSel").onchange = (e) => setAutoSelection(e.target.checked);
  $("autoPage").onchange = (e) => setAutoPage(e.target.checked);
  $("pageTranslate").onclick = () => translatePage();
  if ($("pagePick")) $("pagePick").onclick = togglePickPart;
  $("pageMore").onclick = translateNextBatch;
  $("pageRead").onclick = toggleReadPage;
  $("pageCancel").onclick = () => page.busy?.abort();

  chrome.runtime.onMessage.addListener((msg, sender) => {
    if (sender.id !== chrome.runtime.id) return;
    if (msg?.type === "selection") handleSelection(msg.text, sender.tab);
    if (msg?.type === "page-part-picked") {
      setPicking(false);
      translatePickedPart(msg.data);
    }
    if (msg?.type === "page-pick-cancelled") {
      setPicking(false);
    }
  });
  chrome.tabs.onActivated.addListener(scheduleAutoPage);
  chrome.tabs.onUpdated.addListener((id, info, tab) => {
    if (info.status === "complete" && tab.active) scheduleAutoPage();
  });

  $("save").onclick = saveSettings;
  $("test").onclick = testConnection;
  $("theme").onchange = (e) => {
    S.theme = e.target.value;
    applyTheme(S.theme);
    Store.setSettings({ theme: S.theme });
  };

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "session" && changes.pending) takePending(changes.pending.newValue);
  });
}

async function init() {
  S = await Store.getSettings();
  applyTheme(S.theme);

  $("baseUrl").value = S.baseUrl;
  $("username").value = S.username;
  $("password").value = S.password;
  $("theme").value = S.theme;
  $("source").value = S.source;
  $("autoRead").checked = S.autoRead;
  myWindowId = (await chrome.windows.getCurrent()).id;

  // If site access was revoked in chrome://extensions, switch the auto features off honestly.
  if ((S.autoSelection || S.autoPage) && !(await hasSiteAccess())) {
    S.autoSelection = S.autoPage = false;
    await Store.setSettings({ autoSelection: false, autoPage: false });
  }
  if (S.autoSelection) ensureRegistered().catch(() => {});
  $("autoSel").checked = S.autoSelection;
  $("autoPage").checked = S.autoPage;
  $("rate").value = S.rate;
  $("pitch").value = S.pitch;
  setSliderLabels(S.rate, S.pitch);

  const loadVoiceList = async () => fillVoices(await Speech.arabicVoices(), S.voiceURI);
  loadVoiceList();
  Speech.onVoicesChanged(loadVoiceList);

  wire();
  if (!S.username || !S.password) goTo("settings");
  chrome.storage.session.get("pending").then((r) => takePending(r.pending));
}

init();