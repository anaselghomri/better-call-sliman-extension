// Persistence layer: settings + translation history (chrome.storage.local).

export const DEFAULTS = {
  baseUrl: "http://localhost:8080/better-call-sliman/api",
  username: "",
  password: "",
  source: "",
  autoRead: false,
  theme: "system", // "light" | "dark" | "system"
  rate: 1,
  pitch: 1,
  voiceURI: "",
  autoSelection: false,
  autoPage: false,
};

const HISTORY_KEY = "history";
const HISTORY_MAX = 300;

// Serialise history writes so rapid actions can't overwrite each other.
let queue = Promise.resolve();
function serialized(fn) {
  const run = queue.then(fn);
  queue = run.catch(() => {});
  return run;
}

const pairKey = (x) => `${x.original}\u0000${x.translation}`;

function normalize(list) {
  if (!Array.isArray(list)) return [];
  const now = Date.now();
  return list
    .filter((x) => x && typeof x.original === "string" && typeof x.translation === "string")
    .map((x, i) => ({
      id: typeof x.id === "string" ? x.id : crypto.randomUUID(),
      original: x.original,
      translation: x.translation,
      ts: Number.isFinite(x.ts) ? x.ts : now - i,
      fav: x.fav === true,
    }));
}

// Drops the oldest non-favourites first; favourites are never trimmed.
function trim(list) {
  const excess = list.length - HISTORY_MAX;
  if (excess <= 0) return list;
  const drop = new Set();
  for (let i = list.length - 1; i >= 0 && drop.size < excess; i--) {
    if (!list[i].fav) drop.add(list[i].id);
  }
  return list.filter((x) => !drop.has(x.id));
}

async function readHistory() {
  const raw = (await chrome.storage.local.get({ [HISTORY_KEY]: [] }))[HISTORY_KEY];
  const list = normalize(raw).sort((a, b) => b.ts - a.ts);
  // Persist once if we upgraded v1 entries (they had no id / favourite flag).
  if (Array.isArray(raw) && raw.some((x) => !x || typeof x.id !== "string")) await writeHistory(list);
  return list;
}

const writeHistory = (list) => chrome.storage.local.set({ [HISTORY_KEY]: list });

export const Store = {
  async getSettings() {
    return { ...DEFAULTS, ...(await chrome.storage.local.get(Object.keys(DEFAULTS))) };
  },

  setSettings(patch) {
    return chrome.storage.local.set(patch);
  },

  getHistory() {
    return serialized(readHistory);
  },

  addHistory(original, translation) {
    return serialized(async () => {
      const list = await readHistory();
      const existing = list.find((x) => x.original === original && x.translation === translation);
      const item = {
        id: existing?.id ?? crypto.randomUUID(),
        original,
        translation,
        ts: Date.now(),
        fav: existing?.fav ?? false,
      };
      await writeHistory(trim([item, ...list.filter((x) => x !== existing)]));
      return item;
    });
  },

  toggleFavorite(id) {
    return serialized(async () => {
      const list = await readHistory();
      const item = list.find((x) => x.id === id);
      if (!item) return null;
      item.fav = !item.fav;
      await writeHistory(list);
      return item;
    });
  },

  remove(id) {
    return serialized(async () => writeHistory((await readHistory()).filter((x) => x.id !== id)));
  },

  clearHistory() {
    return serialized(() => writeHistory([]));
  },

  exportJson() {
    return serialized(async () =>
      JSON.stringify(
        { app: "better-call-sliman", version: 2, exportedAt: new Date().toISOString(), items: await readHistory() },
        null,
        2
      )
    );
  },

  // Merges an exported file into the current history. Returns { added, updated }.
  importJson(text) {
    return serialized(async () => {
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        throw new Error("That file isn't valid JSON.");
      }
      const incoming = Array.isArray(data) ? data : data?.items;
      if (!Array.isArray(incoming)) throw new Error("That file isn't a Darija history export.");
      const items = normalize(incoming);
      if (!items.length && incoming.length) throw new Error("No usable translations found in that file.");

      const list = await readHistory();
      const byPair = new Map(list.map((x) => [pairKey(x), x]));
      let added = 0;
      let updated = 0;
      for (const it of items) {
        const have = byPair.get(pairKey(it));
        if (!have) {
          const fresh = { ...it, id: crypto.randomUUID() };
          list.push(fresh);
          byPair.set(pairKey(fresh), fresh);
          added++;
        } else if (it.fav && !have.fav) {
          have.fav = true;
          updated++;
        }
      }
      list.sort((a, b) => b.ts - a.ts);
      await writeHistory(trim(list));
      return { added, updated };
    });
  },
};
