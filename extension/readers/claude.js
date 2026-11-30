// The Claude reader: what only Claude's API needs. Its address and headers, its form of structured
// output, its error messages and its rate-limit headers. What to ask and how an answer is read are
// shared (readers/index.js, prompt.js).
import { explainApiError, limitsOf } from "../usage.js";

export const id = "claude";
export const name = "Claude";
export const models = [
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5 — fastest, cheapest" },
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5 — better on dense / stylised pages" },
  { id: "claude-opus-5-5", label: "Claude Opus 5.5 — best quality, most expensive" },
];

export const API_URL = "https://api.anthropic.com/v1/messages";
export const API_VERSION = "2023-06-01";
export function apiHeaders(apiKey) {
  return {
    "content-type": "application/json",
    "x-api-key": apiKey,
    "anthropic-version": API_VERSION,
    "anthropic-dangerous-direct-browser-access": "true",
  };
}

// Set when the API rejects structured output (an older model or API version): later calls in this
// worker send the plain request, whose JSON is read leniently.
let structuredRejected = false;

/** A failed request: `busy` when one more try later may work (busy or overloaded, not a spent budget). */
function failure(status, detail, hint) {
  const e = new Error(`Claude API ${status}: ${detail}${hint ? " " + hint : ""}`);
  e.status = status;
  e.busy = [429, 529, 503].includes(status) && !/spend (cap|limit)/i.test(e.message);
  return e;
}

/**
 * One request: the prompt, with the slice's image when there is one. `schema` is sent as structured
 * output (output_config.format): the API then constrains sampling to it, so the reply is valid JSON
 * of that shape. Returns {text, stop, stopReason, usage, model, limits}: `stop` is "refusal", "cut"
 * (out of tokens) or "end"; `stopReason` is Claude's own word for it, for messages.
 */
export async function ask(settings, { image = null, prompt, schema = null, maxTokens }, fetchFn = fetch) {
  const body = {
    model: settings.model,
    max_tokens: maxTokens,
    messages: [{
      role: "user",
      content: image
        ? [{ type: "image", source: { type: "base64", media_type: image.mediaType, data: image.b64 } }, { type: "text", text: prompt }]
        : prompt,
    }],
  };
  const structured = !!schema && !structuredRejected;
  if (structured) body.output_config = { format: { type: "json_schema", schema } };
  const res = await fetchFn(API_URL, { method: "POST", headers: apiHeaders(settings.apiKey), body: JSON.stringify(body) });
  if (!res.ok) {
    let detail = "", hint = "";
    try { const j = await res.json(); detail = j?.error?.message || JSON.stringify(j); hint = explainApiError(res.status, j); }
    catch { detail = await res.text().catch(() => ""); hint = explainApiError(res.status); }
    if (structured && res.status === 400 && /output_config|json_schema|schema|structured/i.test(detail)) {
      console.warn("Gytakusub: structured output not accepted, using a plain request:", detail);
      structuredRejected = true;
      return ask(settings, { image, prompt, schema, maxTokens }, fetchFn);
    }
    throw failure(res.status, detail, hint);
  }
  const data = await res.json();
  return {
    text: (data.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n"),
    stop: data.stop_reason === "refusal" ? "refusal" : data.stop_reason === "max_tokens" ? "cut" : "end",
    stopReason: data.stop_reason,
    usage: data.usage || null,
    model: data.model || settings.model,
    limits: limitsOf(res.headers),
  };
}

/** The key test: a request of a few tokens. Returns {usage, model, limits}, or throws why it failed. */
export async function checkKey(settings, fetchFn = fetch) {
  const res = await fetchFn(API_URL, { method: "POST", headers: apiHeaders(settings.apiKey), body: JSON.stringify({ model: settings.model, max_tokens: 8, messages: [{ role: "user", content: "Reply with OK" }] }) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) { const hint = explainApiError(res.status, j); throw new Error(`${res.status}: ${j?.error?.message || res.statusText}${hint ? " " + hint : ""}`); }
  return { usage: j.usage, model: j.model || settings.model, limits: limitsOf(res.headers) };
}
