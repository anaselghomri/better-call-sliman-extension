// Interactive element picker injected into the active tab.

function injectedPicker(action) {
  const OVERLAY_ID = "__darija_picker_overlay__";

  if (window.__darijaPickerCleanup) {
    window.__darijaPickerCleanup();
    if (action === "stop") return;
  }
  if (action === "stop") return;

  const box = document.createElement("div");
  box.id = OVERLAY_ID;
  Object.assign(box.style, {
    position: "fixed",
    pointerEvents: "none",
    zIndex: "2147483647",
    border: "2px solid #e3a31b",
    background: "rgba(42, 60, 181, 0.14)",
    borderRadius: "6px",
    transition: "all 60ms ease-out",
    display: "none",
  });

  const banner = document.createElement("div");
  banner.textContent = "Click any section to translate • Esc to cancel";
  Object.assign(banner.style, {
    position: "fixed",
    top: "12px",
    left: "50%",
    transform: "translateX(-50%)",
    zIndex: "2147483647",
    pointerEvents: "none",
    padding: "6px 14px",
    borderRadius: "999px",
    background: "#131735",
    color: "#fff",
    font: "600 12px/1.3 system-ui, sans-serif",
    boxShadow: "0 4px 16px rgba(0, 0, 0, 0.3)",
  });

  document.documentElement.append(box, banner);

  let current = null;
  const TARGET_TAGS = "p, li, blockquote, pre, figcaption, h1, h2, h3, h4, h5, h6, article, section, main, td, div";
  const LEAF_TAGS = "h1,h2,h3,h4,p,li,blockquote,figcaption";

  function resolveTarget(el) {
    if (!el || el === document.body || el === document.documentElement) return null;
    if (el === box || el === banner) return null;
    const block = el.closest(TARGET_TAGS) || el;
    const text = (block.innerText || "").replace(/\s+/g, " ").trim();
    return text.length >= 2 && /\p{L}/u.test(text) ? block : null;
  }

  function positionBox(target) {
    if (!target) {
      box.style.display = "none";
      return;
    }
    const rect = target.getBoundingClientRect();
    box.style.display = "block";
    box.style.top = `${rect.top}px`;
    box.style.left = `${rect.left}px`;
    box.style.width = `${rect.width}px`;
    box.style.height = `${rect.height}px`;
  }

  function onMove(e) {
    current = resolveTarget(e.target);
    positionBox(current);
  }

  function onScroll() {
    if (current) positionBox(current);
  }

  function cleanup() {
    document.removeEventListener("mousemove", onMove, true);
    document.removeEventListener("scroll", onScroll, true);
    document.removeEventListener("click", onClick, true);
    document.removeEventListener("keydown", onKey, true);
    box.remove();
    banner.remove();
    delete window.__darijaPickerCleanup;
  }

  function collectFromElement(root) {
    const seen = new Set();
    const blocks = [];

    if (root.matches(LEAF_TAGS)) {
      const text = (root.innerText || "").replace(/\s+/g, " ").trim();
      if (text && /\p{L}/u.test(text)) blocks.push(text);
      return blocks;
    }

    for (const el of root.querySelectorAll(LEAF_TAGS)) {
      if (!el.getClientRects().length) continue;
      if (getComputedStyle(el).visibility === "hidden") continue;
      if (el.querySelector("p,li,blockquote")) continue;
      const text = (el.innerText || "").replace(/\s+/g, " ").trim();
      if (text.length < 2 || !/\p{L}/u.test(text)) continue;
      if (seen.has(text)) continue;
      seen.add(text);
      blocks.push(text);
    }

    if (!blocks.length) {
      for (const line of (root.innerText || "").split(/\n+/)) {
        const text = line.replace(/\s+/g, " ").trim();
        if (text.length >= 2 && /\p{L}/u.test(text) && !seen.has(text)) {
          seen.add(text);
          blocks.push(text);
        }
      }
    }

    return blocks;
  }

  function onClick(e) {
    e.preventDefault();
    e.stopPropagation();
    const chosen = current || resolveTarget(e.target);
    cleanup();

    if (!chosen) {
      chrome.runtime.sendMessage({ type: "page-pick-cancelled" });
      return;
    }

    const blocks = collectFromElement(chosen);
    chrome.runtime.sendMessage({
      type: "page-part-picked",
      data: {
        title: document.title || "",
        url: location.href,
        blocks,
      },
    });
  }

  function onKey(e) {
    if (e.key === "Escape") {
      e.preventDefault();
      cleanup();
      chrome.runtime.sendMessage({ type: "page-pick-cancelled" });
    }
  }

  window.__darijaPickerCleanup = cleanup;
  document.addEventListener("mousemove", onMove, true);
  document.addEventListener("scroll", onScroll, true);
  document.addEventListener("click", onClick, true);
  document.addEventListener("keydown", onKey, true);
}

export async function togglePagePicker(tabId, enable) {
  await chrome.scripting.executeScript({
    target: { tabId },
    func: injectedPicker,
    args: [enable ? "start" : "stop"],
  });
}