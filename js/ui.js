// DOM helpers. No business logic here: it only draws what it is told to.

export const $ = (id) => document.getElementById(id);

export function applyTheme(mode) {
  document.documentElement.dataset.theme = ["light", "dark", "system"].includes(mode) ? mode : "system";
}

/* tabs */
export const VIEWS = ["translate", "page", "history", "settings"];

export function showView(name) {
  for (const v of VIEWS) {
    const active = v === name;
    $(`view-${v}`).hidden = !active;
    const tab = $(`tab-${v}`);
    tab.setAttribute("aria-selected", String(active));
    tab.tabIndex = active ? 0 : -1;
  }
}

/* toasts */
export function toast(message, { kind = "info", duration } = {}) {
  const host = $("toasts");
  const el = document.createElement("div");
  el.className = `toast ${kind}`;
  el.textContent = message;
  host.append(el);
  while (host.children.length > 3) host.firstChild.remove();
  const remove = () => {
    el.classList.add("out");
    setTimeout(() => el.remove(), 200);
  };
  el.addEventListener("click", remove);
  setTimeout(remove, duration ?? (kind === "error" ? 6500 : 3200));
}

/* translate view */
export function showBanner(text, kind = "error") {
  const el = $("banner");
  el.textContent = text;
  el.className = kind === "warn" ? "banner warn" : "banner";
  el.hidden = false;
}
export const hideBanner = () => ($("banner").hidden = true);

export function setBusy(busy) {
  const b = $("translate");
  b.textContent = busy ? "Cancel" : "Translate";
  b.dataset.busy = String(busy);
}

export function setSkeleton(on, caption = "") {
  $("skeleton").hidden = !on;
  $("skeletonCaption").textContent = caption;
}

export function showResult(text) {
  $("output").textContent = text;
  $("result").hidden = false;
  hideBanner();
}
export const hideResult = () => ($("result").hidden = true);

export function setStarred(on) {
  const b = $("fav");
  b.setAttribute("aria-pressed", String(on));
  b.textContent = on ? "★ Favorited" : "☆ Favorite";
}

export const setSpeakingUi = (on) => ($("listen").textContent = on ? "Stop" : "Listen");

export function setMic(on) {
  $("mic").setAttribute("aria-pressed", String(on));
  $("mic").textContent = on ? "Listening…" : "Speak";
}

export function fillVoices(voices, selectedURI) {
  const sel = $("voice");
  sel.replaceChildren();
  const auto = new Option(voices.length ? "Automatic (best Arabic voice)" : "Automatic (online voice; none installed)", "");
  sel.append(auto);
  for (const v of voices) sel.append(new Option(`${v.name} (${v.lang})`, v.voiceURI));
  sel.value = voices.some((v) => v.voiceURI === selectedURI) ? selectedURI : "";
}

export function setSliderLabels(rate, pitch) {
  $("rateOut").textContent = `${Number(rate).toFixed(2)}×`;
  $("pitchOut").textContent = Number(pitch).toFixed(2);
}

/* history view */
const fmt = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

export function renderHistory(items, handlers, emptyText) {
  const list = $("history");
  list.replaceChildren();
  if (!items.length) {
    const li = document.createElement("li");
    li.className = "glass empty";
    li.textContent = emptyText;
    list.append(li);
    return;
  }
  for (const item of items) {
    const li = document.createElement("li");
    li.className = "glass item";

    const o = document.createElement("div");
    o.className = "o";
    o.textContent = item.original;
    const t = document.createElement("div");
    t.className = "t";
    t.lang = "ar";
    t.textContent = item.translation;

    const meta = document.createElement("div");
    meta.className = "meta";
    const time = document.createElement("time");
    time.dateTime = new Date(item.ts).toISOString();
    time.textContent = fmt.format(item.ts);

    const acts = document.createElement("div");
    acts.className = "acts";
    const mk = (label, cls, fn, extra = {}) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      if (cls) b.className = cls;
      for (const [k, v] of Object.entries(extra)) b.setAttribute(k, v);
      b.onclick = () => fn(item);
      return b;
    };
    acts.append(
      mk(item.fav ? "★" : "☆", "star", handlers.onFav, {
        "aria-pressed": String(item.fav),
        "aria-label": item.fav ? "Remove from favorites" : "Add to favorites",
      }),
      mk("Use", "", handlers.onUse),
      mk("Copy", "", handlers.onCopy),
      mk("Delete", "", handlers.onDelete)
    );
    meta.append(time, acts);
    li.append(o, t, meta);
    list.append(li);
  }
}

/* page view */
export function setPageInfo(title, host) {
  $("pageTitle").textContent = title || "No page selected";
  $("pageHost").textContent = host || "";
}

export function setPageProgress(on, caption = "", fraction = 0) {
  $("pageProgress").hidden = !on;
  $("pageProgressText").textContent = caption;
  $("pageBar").style.width = `${Math.round(fraction * 100)}%`;
}

export const clearPageList = () => $("pageList").replaceChildren();

export function appendPageItem(pair, handlers) {
  const list = $("pageList");
  const index = list.children.length;
  const li = document.createElement("li");
  li.className = "glass item";
  const o = document.createElement("div");
  o.className = "o";
  o.textContent = pair.original;
  const t = document.createElement("div");
  t.className = "t full";
  t.lang = "ar";
  t.textContent = pair.translation;
  const acts = document.createElement("div");
  acts.className = "acts";
  const mk = (label, fn) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.onclick = () => fn(pair, index);
    return b;
  };
  acts.append(mk("Listen", handlers.onListen), mk("Copy", handlers.onCopy));
  const meta = document.createElement("div");
  meta.className = "meta";
  meta.append(acts);
  li.append(o, t, meta);
  list.append(li);
}

export function markPlaying(index) {
  [...$("pageList").children].forEach((li, i) => li.classList.toggle("playing", i === index));
}

export function setPageButtons({ canRead, reading, moreLabel, busy }) {
  $("pageRead").disabled = !canRead;
  $("pageRead").textContent = reading ? "Stop reading" : "Read aloud";
  $("pageTranslate").disabled = busy;
  $("pageMore").hidden = !moreLabel;
  $("pageMore").textContent = moreLabel || "";
  $("pageMore").disabled = busy;
}
