// REST client for the Better Call Sliman API, with retry / rate-limit handling.

export class ApiError extends Error {
  constructor(kind, message, { status, retryAfterMs } = {}) {
    super(message);
    this.name = "ApiError";
    this.kind = kind; // network | timeout | auth | badrequest | notfound | ratelimit | upstream | server | cancelled
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

const RETRYABLE = new Set(["network", "timeout", "ratelimit", "upstream"]);
const MAX_WAIT_MS = 15000; // never make the person wait longer than this on a retry

const endpoint = (base) => base.replace(/\/+$/, "") + "/translator";

function basicAuth(user, pass) {
  const bytes = new TextEncoder().encode(`${user}:${pass}`);
  let bin = "";
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  return "Basic " + btoa(bin);
}

function parseRetryAfter(value) {
  if (!value) return null;
  const secs = Number(value);
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
  const date = Date.parse(value);
  return Number.isNaN(date) ? null : Math.max(0, date - Date.now());
}

function fromResponse(res) {
  const { status } = res;
  switch (true) {
    case status === 400:
      return new ApiError("badrequest", "The server rejected the text. It may be empty or too long.", { status });
    case status === 401 || status === 403:
      return new ApiError("auth", "The server rejected your username or password. Check Settings.", { status });
    case status === 404:
      return new ApiError("notfound", "API not found at that URL. Check the base URL in Settings (it should end in /api).", { status });
    case status === 429: {
      const retryAfterMs = parseRetryAfter(res.headers.get("Retry-After"));
      const wait = retryAfterMs != null ? ` Try again in about ${Math.max(1, Math.ceil(retryAfterMs / 1000))}s.` : " Wait a moment and try again.";
      return new ApiError("ratelimit", `Rate limit reached (429).${wait}`, { status, retryAfterMs });
    }
    case status === 502 || status === 503 || status === 504:
      return new ApiError("upstream", "The translation service (Gemini) is temporarily unavailable. Try again shortly.", { status });
    default:
      return new ApiError("server", `The server hit an error (${status}).`, { status });
  }
}

async function attempt(settings, body, { signal, timeoutMs }) {
  if (signal?.aborted) throw new ApiError("cancelled", "Cancelled.");
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, timeoutMs);

  let res;
  try {
    res = await fetch(endpoint(settings.baseUrl), {
      method: "POST",
      signal: ctrl.signal,
      credentials: "omit", // we send the header ourselves; avoids a native login popup
      headers: {
        Authorization: basicAuth(settings.username, settings.password),
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
  } catch {
    if (signal?.aborted) throw new ApiError("cancelled", "Cancelled.");
    if (timedOut) throw new ApiError("timeout", "The server took too long to answer.");
    throw new ApiError("network", `Can't reach ${settings.baseUrl}. Check that WildFly is running and the URL is correct.`);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }

  if (!res.ok) throw fromResponse(res);
  let data;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (typeof data?.translation !== "string") {
    throw new ApiError("server", "The server's reply wasn't in the expected format.");
  }
  return data;
}

const backoff = (n) => Math.round(700 * 2 ** (n - 1) * (0.75 + Math.random() * 0.5));

function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        reject(new ApiError("cancelled", "Cancelled."));
      },
      { once: true }
    );
  });
}

/**
 * Translate text. Retries network errors, timeouts, 429 (honouring Retry-After) and 502/503/504.
 * Never retries 400 / 401 / 404. Resolves to { original, translation }.
 */
export async function translate(
  settings,
  { text, sourceLanguage },
  { signal, onRetry, maxAttempts = 3, timeoutMs = 30000, sleep = delay } = {}
) {
  const body = { text };
  if (sourceLanguage) body.sourceLanguage = sourceLanguage;

  for (let n = 1; ; n++) {
    try {
      return await attempt(settings, body, { signal, timeoutMs });
    } catch (err) {
      if (!(err instanceof ApiError) || !RETRYABLE.has(err.kind) || n >= maxAttempts) throw err;
      const wait = err.retryAfterMs ?? backoff(n);
      if (wait > MAX_WAIT_MS) throw err; // the server asked for a longer pause than we'll sit through
      onRetry?.({ attempt: n + 1, of: maxAttempts, waitMs: wait, kind: err.kind });
      await sleep(wait, signal);
    }
  }
}

// Sends a real one-word translation, so it checks the URL, the credentials and Gemini together.
export function testConnection(settings) {
  return translate(settings, { text: "Hello" }, { maxAttempts: 1, timeoutMs: 15000 });
}
