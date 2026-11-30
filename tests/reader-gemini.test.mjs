// The Gemini reader (extension/readers/gemini.js) against a fake API shaped as Google documents
// generateContent: what is sent (the image before the prompt, JSON output against the answer's
// schema, each model's thinking level, store: false, boxes asked on Gemini's 0–1000 grid), how the
// answer is read (thoughts skipped, thinking counted as output, the model's version), how the
// engine reads its boxes, its refusals and errors (a daily limit apart from a per-minute one), the
// features a model turns down, the key test, and its prices.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadLocale } from "../extension/i18n.js";
import { readSlice, checkKey, isBusy, readerFor, readerOfModel } from "../extension/readers/index.js";
import { API_BASE } from "../extension/readers/gemini.js";
import { answerSchema } from "../extension/prompt.js";
import { checkAnswer } from "../extension/engine/contract.js";
import { costOf, modelKey, priceOf } from "../extension/usage.js";

const here = path.dirname(fileURLToPath(import.meta.url));
await loadLocale("en", async (p) => JSON.parse(fs.readFileSync(path.join(here, "..", "extension", p), "utf8")));
let n = 0;
const test = async (name, fn) => { try { await fn(); n++; } catch (e) { console.error(`FAIL: ${name}`); throw e; } };

const sent = [];
const fake = (...replies) => async (url, init) => {
  sent.push({ url, method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : null });
  const [status, reply] = replies.length > 1 ? replies.shift() : replies[0];
  return { ok: status >= 200 && status < 300, status, statusText: `status ${status}`, headers: { get: () => null }, json: async () => { if (typeof reply === "string") throw new SyntaxError("not JSON"); return reply; }, text: async () => (typeof reply === "string" ? reply : JSON.stringify(reply)) };
};
const S = (model = "gemini-3.5-flash-lite", extra = {}) => ({ provider: "gemini", model, apiKey: "AIza-test-key", targetLang: "English", glossary: "", customPrompt: "", useContext: false, ...extra });
const ctx = { terms: [], recent: [] };
const slice = { b64: "aGVsbG8=", mediaType: "image/jpeg", x: 0, y: 0, w: 1000, h: 1420, cw: 1000, ch: 1420, tagFrom: 1, tagTo: 2 };
const answer = (items, extra = {}) => [200, {
  candidates: [{ content: { role: "model", parts: [{ text: "Reading the bubbles…", thought: true }, { text: JSON.stringify({ items, terms: [] }) }] }, finishReason: "STOP" }],
  usageMetadata: { promptTokenCount: 2900, candidatesTokenCount: 410, thoughtsTokenCount: 120, totalTokenCount: 3430 },
  modelVersion: "gemini-3.5-flash-lite-001", ...extra,
}];
const line = (box, source = "あかさたな", tag = 1) => ({ tag, box, kind: "bubble", size: "normal", source, text: "Let's go!" });
const err = (status, message, extra = {}) => [status, { error: { code: status, message, status: extra.status || "INVALID_ARGUMENT", ...(extra.details ? { details: extra.details } : {}) } }];

await test("what is sent: the image, then the prompt asking for Gemini's boxes; JSON output; thinking; store: false", async () => {
  sent.length = 0;
  await readSlice(S(), slice, ctx, fake(answer([line([100, 200, 150, 500])])));
  const [r] = sent, b = r.body;
  assert.equal(r.url, `${API_BASE}gemini-3.5-flash-lite:generateContent`); assert.equal(r.method, "POST");
  assert.deepEqual(r.headers, { "content-type": "application/json", "x-goog-api-key": "AIza-test-key" });
  assert.deepEqual(b.contents[0].parts[0], { inlineData: { mimeType: "image/jpeg", data: "aGVsbG8=" } });
  const prompt = b.contents[0].parts[1].text;
  assert.match(prompt, /0–1000 grid/); assert.match(prompt, /\[y_min, x_min, y_max, x_max\]/); assert.doesNotMatch(prompt, /PIXELS|1000 pixels wide/);
  assert.deepEqual(b.generationConfig, { maxOutputTokens: 8192 + 2048, responseMimeType: "application/json", responseJsonSchema: answerSchema(), thinkingConfig: { thinkingLevel: "minimal" } });
  assert.equal(b.store, false);
});

await test("the answer: thoughts skipped, thinking counted as output, the model's version, boxes the grid way", async () => {
  const r = await readSlice(S(), slice, ctx, fake(answer([line([100, 200, 150, 500])])));
  assert.equal(r.items.length, 1); assert.deepEqual(r.items[0].box, [100, 200, 150, 500]);
  assert.deepEqual(r.usage, { input_tokens: 2900, output_tokens: 530 }); assert.equal(r.model, "gemini-3.5-flash-lite-001"); assert.equal(r.limits, null);
  assert.equal(r.boxes, "grid-yx-corners");
  // the engine reads them that way: y 100–150 and x 200–500 of a 0–1000 grid, on a 1000 × 1420 image
  const found = { regions: [{ id: 1, kind: "bubble", box: { x: 180, y: 120, w: 340, h: 110 } }], lines: [{ x: 200, y: 142, w: 300, h: 71 }] };
  const c = checkAnswer(r.items, slice, 1000, 1420, found, null, r.boxes);
  assert.deepEqual(c.problems, []); assert.deepEqual(c.items[0].box.map((v) => +v.toFixed(3)), [0.2, 0.1, 0.3, 0.05]);
});

await test("each model's lowest thinking level; 3.1 Flash-Lite keeps its own", async () => {
  sent.length = 0;
  await readSlice(S("gemini-3.8-flash"), slice, ctx, fake(answer([line([1, 2, 3, 4])])));
  await readSlice(S("gemini-3.1-flash-lite"), slice, ctx, fake(answer([line([1, 2, 3, 4])])));
  assert.deepEqual(sent[0].body.generationConfig.thinkingConfig, { thinkingLevel: "low" });
  assert.equal(sent[1].body.generationConfig.thinkingConfig, undefined); assert.equal(sent[1].body.generationConfig.maxOutputTokens, 8192);
});

await test("refusals: a blocked prompt, a safety stop, and an answer cut off with nothing complete", async () => {
  await assert.rejects(readSlice(S(), slice, ctx, fake([200, { promptFeedback: { blockReason: "PROHIBITED_CONTENT" } }])), /^Error: Gemini declined to translate this page \(blocked: PROHIBITED_CONTENT\)$/);
  await assert.rejects(readSlice(S(), slice, ctx, fake([200, { candidates: [{ finishReason: "SAFETY", content: { parts: [] } }] }])), /Gemini declined to translate this page \(SAFETY\)/);
  await assert.rejects(readSlice(S(), slice, ctx, fake([200, { candidates: [{ finishReason: "MAX_TOKENS", content: { parts: [{ text: '{"items":[{"tag":1,' }] } }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 8000, thoughtsTokenCount: 2240 } }])), /Gemini's answer was cut off \(MAX_TOKENS, 10240 tokens\)/);
  await assert.rejects(readSlice(S(), slice, ctx, fake([200, { candidates: [] }])), /Empty model response \(stop_reason: none\)/);
});

await test("errors: a key refused, a daily limit (stops), a per-minute limit and overload (tried again), the region", async () => {
  const key = await readSlice(S(), slice, ctx, fake(err(400, "API key not valid. Please pass a valid API key.", { details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "API_KEY_INVALID" }] }))).catch((e) => e);
  assert.equal(key.status, 400); assert.equal(isBusy(key), false); assert.match(key.message, /^Gemini API 400: API key not valid\. .* Google refused the Gemini API key/);
  const quota = (id) => ({ status: "RESOURCE_EXHAUSTED", details: [{ "@type": "type.googleapis.com/google.rpc.QuotaFailure", violations: [{ quotaMetric: "generativelanguage.googleapis.com/generate_content_free_tier_requests", quotaId: id }] }, { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "21s" }] });
  const day = await readSlice(S(), slice, ctx, fake(err(429, "You exceeded your current quota.", quota("GenerateRequestsPerDayPerProjectPerModel-FreeTier")))).catch((e) => e);
  assert.equal(day.daily, true); assert.equal(isBusy(day), false); assert.match(day.message, /resets at midnight Pacific time/);
  const minute = await readSlice(S(), slice, ctx, fake(err(429, "You exceeded your current quota.", quota("GenerateRequestsPerMinutePerProjectPerModel-FreeTier")))).catch((e) => e);
  assert.equal(minute.daily, false); assert.equal(isBusy(minute), true); assert.equal(minute.retryAfter, 21000); assert.match(minute.message, /this minute/);
  const busy = await readSlice(S(), slice, ctx, fake(err(503, "The model is overloaded. Please try again later.", { status: "UNAVAILABLE" }))).catch((e) => e);
  assert.equal(isBusy(busy), true); assert.match(busy.message, /Gemini is overloaded/);
  const region = await readSlice(S(), slice, ctx, fake(err(400, "User location is not supported for the API use.", { status: "FAILED_PRECONDITION" }))).catch((e) => e);
  assert.equal(isBusy(region), false); assert.match(region.message, /isn't offered where you are/);
  const html = await readSlice(S(), slice, ctx, fake([502, "<html>Bad Gateway</html>"])).catch((e) => e);
  assert.equal(isBusy(html), true); assert.match(html.message, /^Gemini API 502: <html>Bad Gateway<\/html>$/);
});

await test("a feature turned down is asked again without it, and left out for that model from then on", async () => {
  sent.length = 0;
  const m = "gemini-3.6-flash";
  await readSlice(S(m), slice, ctx, fake(err(400, 'Invalid JSON payload received. Unknown name "responseJsonSchema" at \'generation_config\': Cannot find field.'), err(400, "Thinking level is not supported for this model."), err(400, 'Unknown name "store": Cannot find field.'), answer([line([1, 2, 3, 4])])));
  assert.equal(sent.length, 4);
  assert.ok(sent[0].body.generationConfig.responseJsonSchema && sent[0].body.store === false);
  assert.equal(sent[1].body.generationConfig.responseJsonSchema, undefined); assert.equal(sent[1].body.generationConfig.responseMimeType, undefined);
  assert.equal(sent[2].body.generationConfig.thinkingConfig, undefined); assert.equal(sent[3].body.store, undefined);
  sent.length = 0;
  await readSlice(S(m), slice, ctx, fake(answer([line([1, 2, 3, 4])])));
  assert.equal(sent.length, 1); assert.deepEqual(sent[0].body.generationConfig, { maxOutputTokens: 8192 }); assert.equal(sent[0].body.store, undefined);
  // another model still asks for all of them
  sent.length = 0;
  await readSlice(S("gemini-3.8-flash"), slice, ctx, fake(answer([line([1, 2, 3, 4])])));
  assert.ok(sent[0].body.generationConfig.responseJsonSchema && sent[0].body.store === false);
});

await test("lines given back untranslated are asked again through Gemini, as text", async () => {
  sent.length = 0;
  const copies = [line([1, 2, 3, 4], "No hay nada que no pueda crear!", 1), line([5, 6, 7, 8], "¡Ahí estás!", 2)].map((it, i) => (i === 0 ? { ...it, text: it.source } : it));
  const r = await readSlice(S(), slice, ctx, fake(answer(copies), [200, { candidates: [{ content: { parts: [{ text: '{"texts":["There\'s nothing I can\'t create!"]}' }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 60, candidatesTokenCount: 12 } }]));
  assert.equal(sent.length, 2); assert.equal(sent[1].body.contents[0].parts.length, 1); assert.match(sent[1].body.contents[0].parts[0].text, /Translate each of these lines/);
  assert.equal(r.items[0].text, "There's nothing I can't create!"); assert.deepEqual(r.usage, { input_tokens: 2960, output_tokens: 542 });
});

await test("the key test reads the model's details: no tokens", async () => {
  sent.length = 0;
  const ok = await checkKey(S(), fake([200, { name: "models/gemini-3.5-flash-lite", displayName: "Gemini 3.5 Flash-Lite" }]));
  assert.deepEqual(ok, { usage: null, model: "gemini-3.5-flash-lite", limits: null });
  assert.equal(sent[0].url, `${API_BASE}gemini-3.5-flash-lite`); assert.equal(sent[0].method, "GET"); assert.equal(sent[0].headers["x-goog-api-key"], "AIza-test-key");
  await assert.rejects(checkKey(S(), fake(err(400, "API key not valid. Please pass a valid API key."))), /^Error: 400: API key not valid\. Please pass a valid API key\. Google refused the Gemini API key/);
});

await test("which reader: by provider, and by model", () => {
  assert.equal(readerFor({ provider: "gemini" }).id, "gemini"); assert.equal(readerFor({}).id, "claude");
  assert.equal(readerOfModel("gemini-3.6-flash").id, "gemini"); assert.equal(readerOfModel("claude-opus-5-5").id, "claude"); assert.equal(readerOfModel("gpt-x"), null);
});

await test("prices: the paid tier's, Flash's introductory price through 31 December", () => {
  const u = { input_tokens: 1e6, output_tokens: 1e6 };
  assert.equal(costOf("gemini-3.8-flash", u, Date.UTC(2026, 11, 31, 23)), 0.75 + 3.75);
  assert.equal(costOf("gemini-3.8-flash", u, Date.UTC(2027, 0, 1)), 1.5 + 7.5);
  assert.equal(costOf("gemini-3.5-flash-lite-001", u), 0.30 + 2.50); assert.equal(modelKey("gemini-3.5-flash-lite-001"), "gemini-3.5-flash-lite");
  assert.equal(priceOf("gemini-3.1-flash-lite").label, "Gemini 3.1 Flash-Lite"); assert.ok(Math.abs(costOf("claude-haiku-5-5", { input_tokens: 50000, output_tokens: 0 }) - 0.005) < 1e-12, "Claude's prices as before");
});
console.log(`reader-gemini: ${n} tests passed`);
