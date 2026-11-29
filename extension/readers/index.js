// 4.1's code under the names the reader seam will have, so tests/reader.test.mjs can record what
// 4.1 sends and gets back. Replaced by the seam itself in the next commit.
import { callClaude, apiHeaders, API_URL } from "../prompt.js";
import { explainApiError, limitsOf } from "../usage.js";

export const readSlice = callClaude;

// as Options (extension/options.js) and the web app (web/translator.js testKey) test a key in 4.1
export async function checkKey(settings, fetchFn = fetch) {
  const res = await fetchFn(API_URL, { method: "POST", headers: apiHeaders(settings.apiKey), body: JSON.stringify({ model: settings.model, max_tokens: 8, messages: [{ role: "user", content: "Reply with OK" }] }) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) { const hint = explainApiError(res.status, j); throw new Error(`${res.status}: ${j?.error?.message || res.statusText}${hint ? " " + hint : ""}`); }
  return { usage: j.usage, model: j.model || settings.model, limits: limitsOf(res.headers) };
}

// as the extension's service worker decides to try a slice once more (extension/background.js)
export const isBusy = (e) => /Claude API (429|529|503)/.test(e.message) && !/spend (cap|limit)/i.test(e.message);
