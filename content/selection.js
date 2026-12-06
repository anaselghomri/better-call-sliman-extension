// Injected into web pages only after the person turns on "Auto-translate selection".
// It reports the selected text to the side panel (if the panel is open). Nothing else is read.
(() => {
  if (window.__bcsSelectionWatcher) return; // already injected
  window.__bcsSelectionWatcher = true;

  let last = "";
  let timer;

  function report() {
    try {
      if (!chrome.runtime?.id) return; // the extension was reloaded; this copy is orphaned
      const text = (window.getSelection()?.toString() ?? "").trim();
      if (text === last) return;
      last = text;
      // Capped so a huge selection can't flood the message channel; the panel enforces its own limit.
      chrome.runtime.sendMessage({ type: "selection", text: text.slice(0, 5000) }).catch(() => {});
    } catch {
      /* extension context invalidated */
    }
  }

  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(report, 600); // wait until the person stops adjusting the selection
  };

  document.addEventListener("selectionchange", schedule);
  document.addEventListener("mouseup", schedule);
  document.addEventListener("keyup", schedule);
})();
