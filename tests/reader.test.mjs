// The reader seam (5.0 step 2) changes nothing: every request sent to Claude and every answer the
// app gets back is the same, to the byte, as the recording made from 4.1's prompt.js
// (tests/golden/reader-claude.json). The cases cover a plain answer, chapter context, lines asked
// again, each way an answer cannot be read, each kind of API error, the key test, and structured
// output refused (last: from then on this worker sends plain requests).
//   node reader.test.mjs           compare with the recording
//   node reader.test.mjs --write   write the recording from the code as it is
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadLocale } from "../extension/i18n.js";
import { readSlice, checkKey, isBusy } from "../extension/readers/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const GOLDEN = path.join(here, "golden", "reader-claude.json");
await loadLocale("en", async (p) => JSON.parse(fs.readFileSync(path.join(here, "..", "extension", p), "utf8")));

// ---------- a fake API that records what it is sent ----------
const sent = [];
const headersOf = (h = {}) => ({ get: (k) => (k.toLowerCase() in h ? h[k.toLowerCase()] : null) });
const LIMITS = {
  "anthropic-ratelimit-requests-limit": "50", "anthropic-ratelimit-requests-remaining": "49", "anthropic-ratelimit-requests-reset": "2026-11-30T00:01:00Z",
  "anthropic-ratelimit-input-tokens-limit": "40000", "anthropic-ratelimit-input-tokens-remaining": "38000", "anthropic-ratelimit-input-tokens-reset": "2026-11-30T00:01:00Z",
  "anthropic-ratelimit-output-tokens-limit": "8000", "anthropic-ratelimit-output-tokens-remaining": "7900", "anthropic-ratelimit-output-tokens-reset": "2026-11-30T00:01:00Z",
};
/** replies: [status, body, headers?]; a body that is a string is not JSON (res.json() fails). */
const fake = (...replies) => async (url, init) => {
  sent.push({ url, method: init.method, headers: JSON.stringify(init.headers), body: init.body });
  const [status, reply, headers] = replies.length > 1 ? replies.shift() : replies[0];
  return {
    ok: status >= 200 && status < 300, status, statusText: `status ${status}`, headers: headersOf(headers),
    json: async () => { if (typeof reply === "string") throw new SyntaxError("not JSON"); return reply; },
    text: async () => (typeof reply === "string" ? reply : JSON.stringify(reply)),
  };
};

// ---------- the cases ----------
const S0 = { model: "claude-haiku-5-5", apiKey: "sk-ant-test-0000", targetLang: "English", glossary: "", customPrompt: "", useContext: false };
const S1 = { model: "claude-sonnet-5-5", apiKey: "sk-ant-test-1111", targetLang: "Vietnamese", glossary: "Haru = Haru\nSenpai = senpai", customPrompt: "  Keep it casual.  ", useContext: true };
const ctx0 = { terms: [], recent: [] };
const ctx1 = { terms: [{ source: "春", translation: "Haru" }], recent: ["Where are you going?", "Home."] };
const A = { b64: "aGVsbG8=", mediaType: "image/jpeg", cw: 800, ch: 1200, tagFrom: 1, tagTo: 4 };
const B = { b64: "d29ybGQ=", mediaType: "image/png", cw: 720, ch: 1800, tagFrom: 1, tagTo: 0 };
const line = (source, text, kind = "bubble", tag = 1) => ({ tag, box: [10, 20, 120, 40], kind, size: "normal", source, text });
const page = (items, terms = [], extra = {}) => [200, { model: "claude-haiku-5-5-20261001", content: [{ type: "text", text: JSON.stringify({ items, terms }) }], stop_reason: "end_turn", usage: { input_tokens: 1500, output_tokens: 300, cache_read_input_tokens: 0 }, ...extra }, LIMITS];
const lines = (texts) => [200, { content: [{ type: "text", text: JSON.stringify({ texts }) }], stop_reason: "end_turn", usage: { input_tokens: 40, output_tokens: 12 } }];
const err = (status, message, details) => [status, { type: "error", error: { type: "x", message, ...(details ? { details } : {}) } }];
const copies = [line("No hay nada que no pueda crear!", "No hay nada que no pueda crear!"), line("TRANSLATOR\nSebasdgd", "TRANSLATOR Sebasdgd", "narration", null), line("Luke...", "Luke..."), line("¡Ahí estás!", "There you are!", "bubble", 2), line("BAM", "BAM", "sfx", null)];

const slices = [
  ["plain answer, terms, limits", S0, A, ctx0, [page([line("「行くぞ」", "Let's go!"), line("待って!", "Wait!", "bubble", 2)], [{ source: "春", translation: "Haru" }])]],
  ["glossary, custom prompt, chapter context, no stamps", S1, B, ctx1, [page([line("Dijo «basta» — dos veces", 'Anh ấy nói "dừng lại" — hai lần', "narration", null)])]],
  ["lines given back untranslated are asked again", S0, A, ctx0, [page(copies), lines(["There's nothing I can't create!", "TRANSLATOR Sebasdgd"])]],
  ["one word given back is kept as drawn without asking", S0, A, ctx0, [page([line("S-SENPAI?", "S-senpai?"), line("HARU-CHAN.", "Haru-chan."), line("HTTPS://BIT.LY/ZAPAMA", "https://bit.ly/zapama", "sign")])]],
  ["asking again fails: nothing changes", S0, A, ctx0, [page(copies), err(529, "Overloaded")]],
  ["asking again answers garbage: nothing changes", S0, A, ctx0, [page(copies), [200, { content: [{ type: "text", text: "sorry" }], stop_reason: "end_turn" }]]],
  ["refusal", S0, A, ctx0, [[200, { content: [], stop_reason: "refusal" }]]],
  ["cut off with nothing complete", S0, A, ctx0, [[200, { content: [{ type: "text", text: '{"items":[{"tag":1,' }], stop_reason: "max_tokens", usage: { output_tokens: 8192 } }]]],
  ["cut off keeps its complete items", S0, A, ctx0, [[200, { content: [{ type: "text", text: '{"items":[{"tag":1,"box":[1,2,3,4],"kind":"bubble","size":"normal","source":"a","text":"Hi there."},{"tag":2,"box":[5,6' }], stop_reason: "max_tokens", usage: { input_tokens: 1400, output_tokens: 8192 } }]]],
  ["empty answer", S0, A, ctx0, [[200, { content: [], stop_reason: "end_turn" }]]],
  ["garbled answer", S0, A, ctx0, [[200, { content: [{ type: "text", text: '{"items":[{"text":"a" "b"}]}' }], stop_reason: "end_turn" }]]],
  ["answer in a code fence after prose", S0, A, ctx0, [[200, { content: [{ type: "text", text: 'Here:\n```json\n{"items":[{"tag":3,"box":[1,2,3,4],"kind":"sign","size":"small","source":"出口","text":"Exit"}],"terms":[]}\n```' }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 2 } }]]],
  ["401 bad key", S0, A, ctx0, [err(401, "invalid x-api-key")]],
  ["429 rate limit", S0, A, ctx0, [err(429, "Number of request tokens has exceeded your per-minute rate limit")]],
  ["429 spend cap", S0, A, ctx0, [err(429, "You have reached your specified workspace API usage limits.", { error_code: "enforced_spend_limit_reached" })]],
  ["529 overloaded", S0, A, ctx0, [err(529, "Overloaded")]],
  ["503 not JSON", S0, A, ctx0, [[503, "<html>upstream connect error</html>"]]],
  ["400 credit balance", S0, A, ctx0, [err(400, "Your credit balance is too low to access the Anthropic API.")]],
  ["400 spend limit", S0, A, ctx0, [err(400, "You have reached your specified API usage limits.")]],
  ["400 other", S0, A, ctx0, [err(400, "messages.0.content.0.image.source.base64: invalid base64 data")]],
  ["structured output refused: asked again plainly", S0, A, ctx0, [err(400, "output_config.format: unsupported for this model"), page([line("やった!", "Yes!")])]],
  ["after that, lines are asked again plainly too", S1, B, ctx1, [page(copies), lines(["Không có gì tôi không tạo được!", "TRANSLATOR Sebasdgd"])]],
];
const keys = [
  ["key works", S0, [[200, { model: "claude-haiku-5-5-20261001", content: [{ type: "text", text: "OK" }], usage: { input_tokens: 10, output_tokens: 2 } }, LIMITS]]],
  ["key refused", S1, [err(401, "invalid x-api-key")]],
  ["key: not JSON", S0, [[500, "oops"]]],
];

const recording = [];
for (const [name, settings, slice, ctx, replies] of slices) {
  sent.length = 0;
  let out;
  try { out = { result: await readSlice(settings, slice, ctx, fake(...replies)) }; }
  catch (e) { out = { error: e.message, busy: isBusy(e) }; }
  recording.push({ name, sent: [...sent], ...JSON.parse(JSON.stringify(out)) });
}
for (const [name, settings, replies] of keys) {
  sent.length = 0;
  let out;
  try { out = { result: await checkKey(settings, fake(...replies)) }; }
  catch (e) { out = { error: e.message }; }
  recording.push({ name: "key test: " + name, sent: [...sent], ...JSON.parse(JSON.stringify(out)) });
}

const text = JSON.stringify(recording, null, 1) + "\n";
if (process.argv.includes("--write")) {
  fs.mkdirSync(path.dirname(GOLDEN), { recursive: true });
  fs.writeFileSync(GOLDEN, text);
  console.log(`reader: wrote ${recording.length} cases to ${path.relative(process.cwd(), GOLDEN)}`);
} else {
  const want = JSON.parse(fs.readFileSync(GOLDEN, "utf8"));
  assert.equal(recording.length, want.length, "the same cases");
  for (const [i, got] of recording.entries()) assert.deepEqual(got, want[i], `case "${want[i].name}" differs from the recording`);
  assert.equal(text, fs.readFileSync(GOLDEN, "utf8"), "the recording, byte for byte");
  console.log(`reader: ${recording.length} cases match the recording`);
}
