// "Check this model"'s runner (extension/check/run.js) against a fake set, engine and reader: it
// scores every page, tries a busy answer again, stops on a refusal of the key or budget and picks up
// where it stopped, stops when asked between pages, records an answer it couldn't read and goes on,
// refuses pages that aren't the ones it pins, and its results file holds no key.
import assert from "node:assert/strict";
import { SETS, setUrl } from "../extension/check/sets.js";
import { newRun, runCheck, results, resultsFile, estimate, loadSet, runKey } from "../extension/check/run.js";

let n = 0;
const test = async (name, fn) => { await fn(); n++; };
const hex = async (buf) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", buf))].map((b) => b.toString(16).padStart(2, "0")).join("");

// a set of three one-line pages; each "image" is a few bytes the fake engine knows the page by
const pageOf = (i) => ({ id: `p${i}`, seed: i, file: `p${i}.jpg`, W: 1000, H: 1000, script: "ja", lines: [{ box: [100, 100, 200, 40], kind: "bubble", text: `あかさたなはまや${"いきしちにひみりゐ"[i]}`, letter: 20, vertical: false, bubble: 1 }], keep: [] });
const files = {};
const set = { name: "test-1", format: 1, pages: [0, 1, 2].map(pageOf) };
for (const p of set.pages) { const bytes = new TextEncoder().encode(p.id); files[p.file] = bytes; p.sha256 = await hex(bytes); }
files["set.json"] = new TextEncoder().encode(JSON.stringify(set));
SETS["test-1"] = { commit: "abc123", sha256: await hex(files["set.json"]), pages: 3, lines: 3, bytes: 3000 };
let served = 0;
const fetchFn = async (url) => {
  const file = url.slice(setUrl("test-1", "").length);
  if (!(file in files)) return { ok: false, status: 404, statusText: "Not Found" };
  served++;
  return { ok: true, status: 200, arrayBuffer: async () => files[file].slice().buffer };
};
const found = { regions: [{ id: 1, kind: "bubble", box: { x: 60.4, y: 60, w: 280, h: 120 } }], lines: [{ x: 100, y: 100, w: 200, h: 40 }] };
let dropped = 0;
const prepare = async (blob) => {
  const id = new TextDecoder().decode(await blob.arrayBuffer());
  return { slices: [{ id, b64: "x", mediaType: "image/jpeg", x: 0, y: 0, w: 1000, h: 1000, cw: 1000, ch: 1000, tagFrom: 1, tagTo: 1, found }], drop: () => { dropped++; } };
};
const exact = (s) => ({ items: [{ tag: 1, box: [100, 100, 200, 40], kind: "bubble", size: "normal", source: set.pages.find((p) => p.id === s.id).lines[0].text, text: "Hello." }], terms: [], usage: { input_tokens: 3000, output_tokens: 100 }, model: "claude-haiku-5-5-20261001" });
const settings = { provider: "claude", model: "claude-haiku-5-5", apiKey: "sk-ant-secret-key-1234", targetLang: "Vietnamese", glossary: "X = Y", customPrompt: "Be terse.", useContext: true };
const store = () => { const saved = []; return { saved, save: async (run) => { saved.push(JSON.parse(JSON.stringify(run))); } }; };

await test("the set is fetched and checked against the hash the app pins", async () => {
  const s = await loadSet("test-1", fetchFn);
  assert.equal(s.pages.length, 3);
  const was = SETS["test-1"].sha256; SETS["test-1"].sha256 = "0".repeat(64);
  await assert.rejects(loadSet("test-1", fetchFn), /not the file the check expects/);
  SETS["test-1"].sha256 = was;
});

await test("every page read with the check's fixed settings, scored, and the run finished", async () => {
  const asked = [];
  const { saved, save } = store();
  const run = await runCheck(newRun(set, settings, "4.2.0"), { set, settings, prepare, read: async (s, slice) => { asked.push(s); return exact(slice); }, save, fetchFn, pause: 1 });
  assert.equal(run.pages.length, 3); assert.ok(run.finished); assert.equal(run.stopped, null);
  assert.ok(asked.every((s) => s.targetLang === "English" && s.glossary === "" && s.customPrompt === "" && s.useContext === false && s.model === "claude-haiku-5-5"));
  const r = results(run);
  assert.equal(r.summary.returned, 1); assert.equal(r.summary.valid, 1); assert.ok(r.gates.every((g) => g.pass));
  assert.equal(r.cost, 3 * (3000 * 0.10 + 100 * 0.50) / 1e6);
  assert.deepEqual(r.served, ["claude-haiku-5-5-20261001"]);
  assert.equal(run.pages[0].slices[0].found.regions[0].box.x, 60); // boxes kept as whole pixels
  assert.ok(saved.length >= 3); assert.equal(dropped >= 3, true);
});

await test("a busy answer is tried again", async () => {
  let calls = 0;
  const read = async (s, slice) => { if (++calls === 1) throw Object.assign(new Error("Claude API 529: Overloaded"), { status: 529, busy: true }); return exact(slice); };
  const run = await runCheck(newRun(set, settings, "4.2.0"), { set, settings, prepare, read, save: async () => {}, fetchFn, pause: 1 });
  assert.equal(run.pages.length, 3); assert.equal(calls, 4);
});

await test("a provider's own wait is kept (Gemini's per-minute limit), and a daily limit stops the run", async () => {
  let calls = 0; const t0 = Date.now();
  const read = async (s, slice) => { if (++calls === 1) throw Object.assign(new Error("Gemini API 429: quota"), { status: 429, busy: true, retryAfter: 80 }); return { ...exact(slice), boxes: "grid-yx-corners" }; };
  const run = await runCheck(newRun(set, settings, "4.3.0"), { set, settings, prepare, read, save: async () => {}, fetchFn, pause: 1 });
  assert.ok(Date.now() - t0 >= 80); assert.equal(run.pages.length, 3);
  assert.equal(run.pages[0].slices[0].answer.boxes, "grid-yx-corners"); // the engine and the scores read its boxes that way
  const daily = async () => { throw Object.assign(new Error("Gemini API 429: daily"), { status: 429, busy: false, daily: true }); };
  const stopped = await runCheck(newRun(set, settings, "4.3.0"), { set, settings, prepare, read: daily, save: async () => {}, fetchFn, pause: 1 });
  assert.equal(stopped.pages.length, 0); assert.equal(stopped.stopped.why, "provider"); assert.equal(stopped.stopped.status, 429);
});

await test("a refused key or budget stops the run; it picks up where it stopped", async () => {
  let calls = 0;
  const read = async (s, slice) => { if (++calls === 2) throw Object.assign(new Error("Claude API 400: Your credit balance is too low"), { status: 400, busy: false }); return exact(slice); };
  const { saved, save } = store();
  let run = await runCheck(newRun(set, settings, "4.2.0"), { set, settings, prepare, read, save, fetchFn, pause: 1 });
  assert.equal(run.pages.length, 1); assert.equal(run.stopped.why, "provider"); assert.equal(run.stopped.status, 400); assert.equal(run.finished, null);
  run = await runCheck(saved.at(-1), { set, settings, prepare, read, save, fetchFn, pause: 1 });
  assert.equal(run.pages.length, 3); assert.deepEqual(run.pages.map((p) => p.id), ["p0", "p1", "p2"]); assert.equal(run.stopped, null); assert.ok(run.finished);
});

await test("stopped by the person between pages; the page being read is kept", async () => {
  const ctl = new AbortController();
  const read = async (s, slice) => { if (slice.id === "p1") ctl.abort(); return exact(slice); };
  const run = await runCheck(newRun(set, settings, "4.2.0"), { set, settings, prepare, read, save: async () => {}, fetchFn, signal: ctl.signal, pause: 1 });
  assert.deepEqual(run.pages.map((p) => p.id), ["p0", "p1"]); assert.equal(run.finished, null);
});

await test("an answer that can't be read is recorded, not retried, and the run goes on", async () => {
  const read = async (s, slice) => { if (slice.id === "p1") throw new Error("Claude declined to translate this page (refusal)"); return exact(slice); };
  const run = await runCheck(newRun(set, settings, "4.2.0"), { set, settings, prepare, read, save: async () => {}, fetchFn, pause: 1 });
  assert.equal(run.pages.length, 3); assert.equal(run.pages[1].slices[0].answer, null); assert.match(run.pages[1].slices[0].error, /refusal/);
  const s = results(run).summary; assert.equal(s.valid, 2 / 3); assert.equal(s.returned, 2 / 3);
});

await test("a page that isn't the one the set pins stops the run", async () => {
  const bad = async (url) => (url.endsWith("p1.jpg") ? { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode("other").buffer } : fetchFn(url));
  const run = await runCheck(newRun(set, settings, "4.2.0"), { set, settings, prepare, read: async (s, slice) => exact(slice), save: async () => {}, fetchFn: bad, pause: 1 });
  assert.equal(run.pages.length, 1); assert.equal(run.stopped.why, "fetch");
});

await test("the results file: no key, the set pinned, every answer kept", async () => {
  const run = await runCheck(newRun(set, settings, "4.2.0"), { set, settings, prepare, read: async (s, slice) => exact(slice), save: async () => {}, fetchFn, pause: 1 });
  const file = resultsFile(run, set), text = JSON.stringify(file);
  assert.ok(!text.includes(settings.apiKey) && !text.includes("sk-ant")); assert.ok(!text.includes("Be terse"));
  assert.equal(file.kind, "gytakusub-model-check"); assert.deepEqual(file.set, { name: "test-1", commit: "abc123", sha256: SETS["test-1"].sha256, pages: 3 });
  assert.equal(file.pages[2].slices[0].answer.items[0].text, "Hello.");
  assert.equal(runKey("test-1", settings), "test-1|claude|claude-haiku-5-5");
});

await test("the estimate: pages, download and cost before a run, and what is left of one", () => {
  const e = estimate(set, "claude-haiku-5-5");
  assert.equal(e.pages, 3); assert.equal(e.bytes, 3000); assert.ok(e.cost > 0 && e.cost < 0.01);
  assert.equal(estimate(set, "claude-haiku-5-5", 2).pages, 1); assert.equal(estimate(set, "some-local-model").cost, null);
  // priced page by page: 150 pages of Haiku 5.5 stay at the price of requests under 100,000 tokens
  const big = { ...set, pages: Array.from({ length: 150 }, (_, i) => pageOf(i % 3)) };
  assert.ok(Math.abs(estimate(big, "claude-haiku-5-5").cost - 150 * ((1400 + 1333) * 0.10 + 140 * 0.50) / 1e6) < 1e-9);
});
console.log(`check-run: ${n} tests passed (${served} files served)`);
