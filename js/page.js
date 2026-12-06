// Page translation helpers. extractPage() is injected into the web page, so it must stay self-contained.

export function extractPage() {
  const SKIP =
    "nav,footer,aside,form,script,style,noscript,[role='navigation'],[role='banner'],[role='contentinfo'],[role='complementary']";

  function collect(root) {
    const seen = new Set();
    const blocks = [];
    for (const el of root.querySelectorAll("h1,h2,h3,h4,p,li,blockquote,figcaption")) {
      if (el.closest(SKIP)) continue;
      if (!el.getClientRects().length) continue; // not rendered
      if (getComputedStyle(el).visibility === "hidden") continue;
      if (el.querySelector("p,li,blockquote")) continue; // a container; its children are collected themselves
      const text = (el.innerText || "").replace(/\s+/g, " ").trim();
      const heading = /^H[1-4]$/.test(el.tagName);
      if (text.length < (heading ? 3 : 25) || !/\p{L}/u.test(text)) continue;
      if (seen.has(text)) continue;
      seen.add(text);
      blocks.push(text);
      if (blocks.length >= 400) break;
    }
    return blocks;
  }

  const main = document.querySelector("article, main, [role='main']");
  let blocks = main ? collect(main) : [];
  if (blocks.length < 3) blocks = collect(document.body);
  return { title: document.title || "", url: location.href, blocks };
}

function splitLong(text, max) {
  if (text.length <= max) return [text];
  const out = [];
  let rest = text;
  while (rest.length > max) {
    let cut = Math.max(rest.lastIndexOf(". ", max), rest.lastIndexOf("! ", max), rest.lastIndexOf("? ", max), rest.lastIndexOf("؟ ", max));
    if (cut < max * 0.4) cut = rest.lastIndexOf(" ", max);
    if (cut <= 0) cut = max;
    out.push(rest.slice(0, cut + 1).trim());
    rest = rest.slice(cut + 1);
  }
  if (rest.trim()) out.push(rest.trim());
  return out;
}

// Groups blocks into chunks of about `max` characters so a page needs a handful of API calls, not hundreds.
export function chunkBlocks(blocks, max = 1000) {
  const pieces = blocks.flatMap((b) => splitLong(b, max));
  const chunks = [];
  let cur = [];
  let len = 0;
  for (const p of pieces) {
    if (cur.length && len + p.length + 2 > max) {
      chunks.push(cur);
      cur = [];
      len = 0;
    }
    cur.push(p);
    len += p.length + 2;
  }
  if (cur.length) chunks.push(cur);
  return chunks.map((b) => ({ blocks: b, text: b.join("\n\n") }));
}

// Matches translated paragraphs back to the originals. If the model merged or split paragraphs
// so the counts differ, the whole chunk is shown as one pair rather than mismatching lines.
export function pairTranslation(blocks, translation) {
  for (const sep of [/\n\s*\n/, /\n+/]) {
    const parts = translation.split(sep).map((s) => s.trim()).filter(Boolean);
    if (parts.length === blocks.length) return blocks.map((original, i) => ({ original, translation: parts[i] }));
  }
  return [{ original: blocks.join(" "), translation: translation.trim() }];
}

export function hostOf(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}
