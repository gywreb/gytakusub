// The Gemini reader (5.0, ADR 0034): what only Google's API needs. Its address and key header, its
// form of JSON output, its thinking levels, its refusals and errors (a daily limit apart from a
// per-minute one), and its usage report. Gemini is asked for boxes its own way ([y_min, x_min,
// y_max, x_max] on a 0–1000 grid, as Google documents its boxes); the engine reads them that way
// (readers/index.js `boxes`, engine/contract.js checkAnswer). What to ask and how an answer is read
// are shared (readers/index.js, prompt.js).
//
// Sources (30 Nov 2026): Google's models, pricing, thinking, image-understanding and API reference
// pages (ai.google.dev). Not tried against the live API here (this workspace can't reach it): the
// first real page is the test, and a refusal of a feature is answered by asking again without it.
import { t } from "../i18n.js";

export const id = "gemini";
export const name = "Gemini";
export const boxes = "grid-yx-corners";
// Google's stable models with a free tier, and the lowest thinking level each takes (its thinking
// guide; 3.1 Flash-Lite's levels aren't listed, so it keeps its own default). Reading a page is a
// transcription and a short translation; thinking costs time, and is billed as output.
export const models = [
  { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash-Lite", thinking: "minimal" },
  { id: "gemini-3.1-flash-lite", label: "Gemini 3.1 Flash-Lite", thinking: null },
  { id: "gemini-3.6-flash", label: "Gemini 3.6 Flash", thinking: "minimal" },
  { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash", thinking: "low" },
];
export const KEY_URL = "https://aistudio.google.com/apikey";
export const API_BASE = "https://generativelanguage.googleapis.com/v1beta/models/";
const headers = (key) => ({ "content-type": "application/json", "x-goog-api-key": key });

// A request feature a model or API version turned down, and how to tell from its 400: asked again
// without it, and left out for that model in this worker from then on.
const FEATURES = [
  { key: "structured", test: /response_?json_?schema|response_?schema|response_?mime|response_?format|json schema/i },
  { key: "thinking", test: /thinking/i },
  { key: "store", test: /\bstore\b/i },
];
const refused = new Map(); // model → Set of feature keys
const off = (model, key) => refused.get(model)?.has(key);

// Finish reasons that mean the model stopped instead of answering (the API reference's list)
const REFUSALS = new Set(["SAFETY", "RECITATION", "LANGUAGE", "OTHER", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII", "IMAGE_SAFETY", "IMAGE_PROHIBITED_CONTENT", "IMAGE_OTHER", "IMAGE_RECITATION"]);

/** Why a request failed, in the person's words where it helps (a key, a daily limit, the region). */
function failure(status, detail, body) {
  const err = body?.error || {}, details = Array.isArray(err.details) ? err.details : [];
  const violations = details.flatMap((d) => (Array.isArray(d?.violations) ? d.violations : []));
  // a daily limit (the free tier's requests a day) is not waited out: it resets at midnight Pacific time
  const daily = status === 429 && violations.some((v) => /per ?day/i.test(`${v.quotaId || ""} ${v.quotaMetric || ""}`));
  const delay = details.find((d) => /RetryInfo/.test(d?.["@type"] || ""))?.retryDelay;
  const hint = /API.?key not valid|API_KEY_INVALID/i.test(detail) || status === 401 || status === 403 ? t("gemini_err_key")
    : daily ? t("gemini_err_daily")
    : status === 429 ? t("gemini_err_rate")
    : status === 503 ? t("gemini_err_busy")
    : err.status === "FAILED_PRECONDITION" || /location is not supported|not available in your country/i.test(detail) ? t("gemini_err_region")
    : "";
  const e = new Error(`Gemini API ${status}: ${detail}${hint ? " " + hint : ""}`);
  e.status = status;
  e.daily = daily;
  e.busy = (status === 429 && !daily) || [500, 502, 503, 504].includes(status);
  const secs = parseFloat(String(delay || ""));
  if (Number.isFinite(secs)) e.retryAfter = Math.ceil(secs * 1000);
  return e;
}

/**
 * One request: the slice's image (when there is one) before the prompt, as Google advises for one
 * image. `schema` is asked for as JSON output. `store: false` on every request: paid projects made
 * since 26 Oct 2026 keep requests unless told not to. Returns {text, stop, stopReason, why, usage,
 * model, limits}: usage in Claude's shape, thinking tokens counted as output (as Google bills them).
 */
export async function ask(settings, { image = null, prompt, schema = null, maxTokens }, fetchFn = fetch) {
  const model = models.find((m) => m.id === settings.model);
  const thinking = model?.thinking && !off(settings.model, "thinking") ? model.thinking : null;
  const structured = !!schema && !off(settings.model, "structured");
  const body = {
    contents: [{
      role: "user",
      parts: [...(image ? [{ inlineData: { mimeType: image.mediaType, data: image.b64 } }] : []), { text: prompt }],
    }],
    generationConfig: {
      // thinking spends from the same budget as the answer: room for a little of it
      maxOutputTokens: maxTokens + (thinking ? 2048 : 0),
      ...(structured ? { responseMimeType: "application/json", responseJsonSchema: schema } : {}),
      ...(thinking ? { thinkingConfig: { thinkingLevel: thinking } } : {}),
    },
    ...(off(settings.model, "store") ? {} : { store: false }),
  };
  const res = await fetchFn(`${API_BASE}${encodeURIComponent(settings.model)}:generateContent`, { method: "POST", headers: headers(settings.apiKey), body: JSON.stringify(body) });
  if (!res.ok) {
    let j = null, detail = "";
    try { j = await res.json(); detail = j?.error?.message || JSON.stringify(j); }
    catch { detail = await res.text().catch(() => ""); }
    if (res.status === 400) {
      const used = { structured, thinking: !!thinking, store: "store" in body };
      const f = FEATURES.find((x) => used[x.key] && x.test.test(detail));
      if (f) {
        console.warn(`Gytakusub: Gemini turned down ${f.key} for ${settings.model}, asking without it:`, detail);
        if (!refused.has(settings.model)) refused.set(settings.model, new Set());
        refused.get(settings.model).add(f.key);
        return ask(settings, { image, prompt, schema, maxTokens }, fetchFn);
      }
    }
    throw failure(res.status, detail, j);
  }
  const data = await res.json();
  const cand = data.candidates?.[0], reason = cand?.finishReason, block = data.promptFeedback?.blockReason;
  const text = (cand?.content?.parts || []).filter((p) => !p.thought && typeof p.text === "string").map((p) => p.text).join("");
  const u = data.usageMetadata || {};
  return {
    text,
    stop: block || (REFUSALS.has(reason) && !text.trim()) ? "refusal" : reason === "MAX_TOKENS" ? "cut" : "end",
    stopReason: block ? `blocked: ${block}` : reason,
    why: block ? `blocked: ${block}` : reason,
    usage: data.usageMetadata ? { input_tokens: u.promptTokenCount || 0, output_tokens: (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0) } : null,
    model: data.modelVersion || settings.model,
    limits: null, // Gemini's answers carry no rate-limit headers
  };
}

/** The key test: the model's details (no tokens, nothing to pay). Returns {usage: null, model, limits: null}. */
export async function checkKey(settings, fetchFn = fetch) {
  const res = await fetchFn(`${API_BASE}${encodeURIComponent(settings.model)}`, { method: "GET", headers: headers(settings.apiKey) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) { const e = failure(res.status, j?.error?.message || res.statusText, j); throw new Error(e.message.replace(/^Gemini API /, "")); }
  return { usage: null, model: String(j.name || settings.model).replace(/^models\//, ""), limits: null };
}
