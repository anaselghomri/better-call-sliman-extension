# Better Call Sliman – Chrome extension (v2.1.0)

Manifest V3 extension that sends selected text to the Better Call Sliman REST API
and shows the Darija translation in Chrome's side panel.

## Install (development)
1. Open `chrome://extensions`, enable **Developer mode**.
2. **Load unpacked** and pick this folder (if updating, press the reload icon, then reopen the side panel).
3. Open the panel → **Settings**: enter API URL, username, password → **Test connection** → **Save**.

Default API URL: `http://localhost:8080/better-call-sliman/api`

## Use
- Select text on a page → right-click → **Translate to Darija**, or press **Alt+Shift+D**
  (rebind at `chrome://extensions/shortcuts`).
- Or open the panel from the toolbar icon and type / paste / speak.

## Auto features (new in 2.1)
- **Auto-translate selected text**: tick the box on the Translate tab, then just select text on any page.
  The translation appears in the panel after you pause for about half a second. Only the tab you are
  looking at counts, and the same text isn't translated twice. Selections over 1500 characters are ignored.
- **Page tab**: *Translate this page* reads the main text (headings, paragraphs, lists; not menus, footers or
  hidden text), groups it into sections and translates 4 sections at a time (*Translate more* for the rest).
  *Read aloud* speaks the translated paragraphs one after another and highlights the current one.
- **Translate pages automatically when I open them** (off by default): each page is translated once per
  session, as soon as you open or switch to it. It uses several API requests per page, so watch your Gemini quota.

Both switches ask for permission to read the sites you visit the first time you turn them on. The
extension installs without it, and you can revoke it any time at `chrome://extensions` → Details → Site access.

## Features
- Glassmorphism UI with light / dark / system theme
- Toast notifications, loading skeleton, cancellable requests
- History: search, favorites, export / import (JSON, merged without duplicates)
- Read aloud with speed and pitch controls and a voice picker; optional auto-read
- Voice input; with auto-read on it works as voice-to-voice translation
- API client: retries network errors, timeouts, 502/503/504 and 429 (honours `Retry-After`,
  gives up after 15 s of waiting); 400 / 401 / 404 fail immediately with a specific message
- Voice fallback chain: chosen voice → best Arabic voice → online voice
  (Google Translate TTS, unofficial; pitch isn't applied to it)

## Structure
```
manifest.json        MV3, version 2.0.0
background.js        service worker: context menu, shortcut, opens the panel
sidepanel.html/css   UI
js/store.js          settings + history persistence (chrome.storage)
js/api.js            REST client, retry and error classification
js/speech.js         text-to-speech and fallbacks
js/page.js           page text extraction, chunking, pairing
js/watcher.js        registers the selection-watching content script
content/selection.js reports text selected on web pages to the panel
js/ui.js             DOM rendering helpers
js/app.js            controller wiring the layers together
mic.html / mic.js    one-off microphone permission page
```

## Permissions
| Permission | Why |
|---|---|
| `sidePanel` | host the UI in the side panel |
| `contextMenus` | "Translate to Darija" right-click entry |
| `storage` | settings, history, hand-off of the selected text to the panel |
| `scripting`, `activeTab` | read the selection when the keyboard shortcut is used |
| `clipboardWrite` | copy the selected text even when the panel isn't focused |
| host `localhost`, `127.0.0.1` | call the API without CORS configuration |
| optional hosts (`http://*/*`, `https://*/*`) | asked only when you turn on auto-translate / page translation, or use another server |
