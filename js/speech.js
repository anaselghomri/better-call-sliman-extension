// Text-to-speech with voice fallback: chosen voice -> best Arabic voice -> online voice.

let session = 0; // bumped on every start/stop so stale callbacks can tell they were superseded
let speaking = false;
let activeHooks = null;
let fallbackAudio = null;
const noticed = new Set();

function setState(on) {
  if (speaking === on) return;
  speaking = on;
  activeHooks?.onState?.(on);
}

function notice(hooks, message, kind = "warn") {
  if (noticed.has(message)) return; // say it once per panel session
  noticed.add(message);
  hooks?.onNotice?.(message, kind);
}

export function loadVoices() {
  return new Promise((resolve) => {
    const ready = speechSynthesis.getVoices();
    if (ready.length) return resolve(ready);
    const done = () => resolve(speechSynthesis.getVoices());
    speechSynthesis.addEventListener("voiceschanged", done, { once: true });
    setTimeout(done, 1500);
  });
}

const isArabic = (v) => v.lang.toLowerCase().replace("_", "-").startsWith("ar");

export async function arabicVoices() {
  const rank = (v) => (/ma/i.test(v.lang) ? 0 : /sa|eg/i.test(v.lang) ? 1 : 2);
  return (await loadVoices()).filter(isArabic).sort((a, b) => rank(a) - rank(b));
}

async function chooseVoice(voiceURI) {
  if (voiceURI) {
    const picked = (await loadVoices()).find((v) => v.voiceURI === voiceURI);
    if (picked) return picked;
  }
  return (await arabicVoices())[0];
}

// Splits text into pieces short enough for the online voice (about 180 characters).
export function chunkText(text, max = 180) {
  const parts = text.match(/[^.!?؟،,\n]+[.!?؟،,\n]*/g) || [text];
  const out = [];
  let cur = "";
  for (let p of parts) {
    while (p.length > max) {
      const space = p.lastIndexOf(" ", max);
      const cut = space > 0 ? space : max;
      if (cur) {
        out.push(cur.trim());
        cur = "";
      }
      out.push(p.slice(0, cut).trim());
      p = p.slice(cut);
    }
    if ((cur + p).length > max && cur) {
      out.push(cur.trim());
      cur = "";
    }
    cur += p;
  }
  if (cur.trim()) out.push(cur.trim());
  return out.filter(Boolean);
}

export function stop() {
  session++;
  speechSynthesis.cancel();
  if (fallbackAudio) {
    fallbackAudio.pause();
    fallbackAudio.dispatchEvent(new Event("ended")); // unblocks the playback loop
    fallbackAudio = null;
  }
  setState(false);
}

function startLocal(text, voice, { rate, pitch }, hooks, my) {
  const u = new SpeechSynthesisUtterance(text);
  u.voice = voice;
  u.lang = voice.lang;
  u.rate = rate;
  u.pitch = pitch;
  let started = false;

  // Chrome occasionally accepts speak() and then never starts; don't leave the person in silence.
  const watchdog = setTimeout(() => {
    if (my === session && !started) {
      startOnline(text, { rate }, hooks, "The local voice didn't start, so I'm using an online voice.");
    }
  }, 3000);

  u.onstart = () => {
    started = true;
    clearTimeout(watchdog);
  };
  u.onend = () => {
    clearTimeout(watchdog);
    if (my === session) setState(false);
  };
  u.onerror = (e) => {
    clearTimeout(watchdog);
    if (my !== session) return;
    if (e.error === "canceled" || e.error === "interrupted") return setState(false);
    startOnline(text, { rate }, hooks, "The local voice failed, so I'm using an online voice.");
  };

  Speech._utterance = u; // keep a reference so Chrome doesn't garbage-collect it mid-speech
  setState(true);
  // Chrome can drop speak() when it comes right after cancel(), so wait a tick.
  setTimeout(() => my === session && speechSynthesis.speak(u), 80);
}

// Google Translate's public TTS endpoint. Unofficial, so it's only the last resort.
async function startOnline(text, { rate }, hooks, reason) {
  const my = ++session; // supersedes any local-voice callbacks still pending
  speechSynthesis.cancel();
  setState(true);
  notice(hooks, reason);
  try {
    for (const chunk of chunkText(text)) {
      if (my !== session) return;
      const audio = new Audio(
        `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=ar&q=${encodeURIComponent(chunk)}`
      );
      audio.playbackRate = rate;
      audio.preservesPitch = true;
      fallbackAudio = audio;
      await new Promise((resolve, reject) => {
        audio.onended = resolve;
        audio.onerror = () => reject(new Error("audio"));
        audio.play().catch(reject);
      });
    }
  } catch {
    if (my === session) {
      hooks?.onNotice?.(
        "Couldn't play audio. Check your connection, or install an Arabic voice in your system's speech settings.",
        "error"
      );
    }
  } finally {
    if (my === session) setState(false);
  }
}

async function speak(text, { rate = 1, pitch = 1, voiceURI = "" } = {}, hooks = {}) {
  stop();
  activeHooks = hooks;
  const my = session;
  const voice = await chooseVoice(voiceURI);
  if (my !== session) {
    hooks.onState?.(false); // stopped while voices were loading
    return;
  }
  if (voice) startLocal(text, voice, { rate, pitch }, hooks, my);
  else startOnline(text, { rate }, hooks, "No Arabic voice is installed, so I'm using an online voice.");
}

export const Speech = {
  speak,
  stop,
  arabicVoices,
  get speaking() {
    return speaking;
  },
  onVoicesChanged(fn) {
    speechSynthesis.addEventListener("voiceschanged", fn);
  },
  _utterance: null,
};
