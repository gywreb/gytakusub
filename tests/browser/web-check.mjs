// Real-browser test of the web app's "Check this model" (model-check.js, check/run.js): three check
// pages drawn here (bench/check-set.mjs) are served at a pinned "commit", and a mock Claude answers
// each page with its exact lines (no marks). The check shows what it will take, runs, stops when
// asked and goes on where it stopped, scores every line, keeps the run across a reload, and exports
// a results file without the key. Then Gemini (4.3): picked in the check, it asks for its own key
// (kept with the settings), a mock Gemini answers with boxes on its 0–1000 grid, a daily limit stops
// the run until it goes on, and every line is returned. Screenshots: desktop light, phone dark.
// Usage: node web-check.mjs [--out /tmp/gyt-browser/web-check]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const out = arg("--out", "/tmp/gyt-browser/web-check"); fs.mkdirSync(out, { recursive: true });
const API_PORT = 8791, WEB_PORT = 8792, SET_PORT = 8793;

// three pages in Latin scripts (en, es, pt: no CJK fonts needed), drawn as the real set's are
const sets = fs.mkdtempSync(path.join(os.tmpdir(), "gyt-check-set-"));
execFileSync(process.execPath, [path.join(root, "tests/bench/check-set.mjs"), path.join(sets, "local"), "--first", "10004", "--count", "3"], { stdio: "ignore" });
const setJson = fs.readFileSync(path.join(sets, "local/reading-1/set.json")), set = JSON.parse(setJson);
const bytes = set.pages.reduce((n, p) => n + fs.statSync(path.join(sets, "local/reading-1", p.file)).size, 0);

// the web app, synced, with the API and the check's pages pointed here
execFileSync("sh", [path.join(root, "scripts/sync-shared.sh")], { stdio: "ignore" });
const web = fs.mkdtempSync(path.join(os.tmpdir(), "gyt-web-"));
fs.cpSync(path.join(root, "web"), web, { recursive: true });
const pj = path.join(web, "readers", "claude.js");
fs.writeFileSync(pj, fs.readFileSync(pj, "utf8").replace(/export const API_URL = "[^"]+"/, `export const API_URL = "http://127.0.0.1:${API_PORT}/v1/messages"`));
const gj = path.join(web, "readers", "gemini.js");
fs.writeFileSync(gj, fs.readFileSync(gj, "utf8").replace(/export const API_BASE = "[^"]+"/, `export const API_BASE = "http://127.0.0.1:${API_PORT}/v1beta/models/"`));
fs.writeFileSync(path.join(web, "check", "sets.js"), `export const BASE = "http://127.0.0.1:${SET_PORT}/";
export const SETS = { "reading-1": { commit: "local", sha256: "${crypto.createHash("sha256").update(setJson).digest("hex")}", pages: 3, lines: ${set.pages.reduce((n, p) => n + p.lines.length, 0)}, bytes: ${bytes} } };
export const DEFAULT_SET = "reading-1";
export const setUrl = (name, file) => \`\${BASE}\${SETS[name].commit}/\${name}/\${file}\`;
`);

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".webmanifest": "application/manifest+json", ".png": "image/png", ".jpg": "image/jpeg", ".ttf": "font/ttf", ".wasm": "application/wasm", ".onnx": "application/octet-stream" };
const serve = (dir, cors) => http.createServer((req, res) => {
  const p = path.join(dir, decodeURIComponent(new URL(req.url, "http://x").pathname.replace(/\/$/, "/index.html")));
  if (!p.startsWith(dir) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404, cors ? { "Access-Control-Allow-Origin": "*" } : {}); return res.end(); }
  res.writeHead(200, { "Content-Type": TYPES[path.extname(p)] || "application/octet-stream", ...(cors ? { "Access-Control-Allow-Origin": "*" } : {}) });
  fs.createReadStream(p).pipe(res);
});
const statik = serve(web, false), setServer = serve(sets, true);
await new Promise((r) => statik.listen(WEB_PORT, "127.0.0.1", r));
await new Promise((r) => setServer.listen(SET_PORT, "127.0.0.1", r));

// a mock Claude: the n-th page asked about gets the n-th page's lines, exactly, without marks (the
// check reads one page at a time, in order); each answer takes a moment, so the test can stop it
let asked = 0, geminiAsked = 0, geminiDaily = false;
const geminiSeen = [];
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "POST, GET, OPTIONS" };
const api = http.createServer((req, res) => {
  if (req.method === "OPTIONS") { res.writeHead(204, cors); return res.end(); }
  let body = ""; req.on("data", (d) => (body += d)); req.on("end", () => {
    if (req.url.startsWith("/v1beta/models/")) { // Gemini: the n-th page's lines, boxes on its 0–1000 grid
      const j = JSON.parse(body);
      geminiSeen.push({ url: req.url, key: req.headers["x-goog-api-key"], store: j.store, schema: !!j.generationConfig?.responseJsonSchema });
      res.setHeader("Access-Control-Allow-Origin", "*");
      if (geminiDaily) {
        res.writeHead(429, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ error: { code: 429, message: "You exceeded your current quota.", status: "RESOURCE_EXHAUSTED", details: [{ "@type": "type.googleapis.com/google.rpc.QuotaFailure", violations: [{ quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier" }] }] } }));
      }
      const page = set.pages[Math.min(geminiAsked++, set.pages.length - 1)];
      const items = page.lines.map((l) => { const [x, y, w, h] = l.box; return { tag: null, box: [y / page.H * 1000, x / page.W * 1000, (y + h) / page.H * 1000, (x + w) / page.W * 1000].map(Math.round), kind: l.kind === "free" ? "sign" : l.kind, size: "normal", source: l.text, text: "Translated line." }; });
      return setTimeout(() => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text: JSON.stringify({ items, terms: [] }) }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 2900, candidatesTokenCount: 400 }, modelVersion: "gemini-3.5-flash-lite" }));
      }, 600);
    }
    const j = JSON.parse(body), content = j.messages[0].content;
    const page = set.pages[Math.min(asked, set.pages.length - 1)];
    if (Array.isArray(content)) asked++;
    const items = page.lines.map((l) => ({ tag: null, box: l.box.map(Math.round), kind: l.kind === "free" ? "sign" : l.kind, size: "normal", source: l.text, text: "Translated line." }));
    setTimeout(() => {
      res.writeHead(200, { "Content-Type": "application/json", ...cors });
      res.end(JSON.stringify({ model: "claude-haiku-5-5-20261001", content: [{ type: "text", text: JSON.stringify({ items, terms: [] }) }], stop_reason: "end_turn", usage: { input_tokens: 3000, output_tokens: 400 } }));
    }, 1200);
  });
});
await new Promise((r) => api.listen(API_PORT, "127.0.0.1", r));

let failures = 0;
const fail = (m) => { failures++; console.log("FAIL:", m); };
const browser = await chromium.launch({ channel: process.env.GYT_CHANNEL || "chromium", headless: true });
const context = await browser.newContext({ viewport: { width: 1100, height: 1300 }, acceptDownloads: true });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
await page.addInitScript(() => { if (!localStorage.getItem("gytakusub.settings")) localStorage.setItem("gytakusub.settings", JSON.stringify({ apiKey: "sk-ant-test-check", useContext: true, glossary: "Haru = Haru-secret" })); });
await page.goto(`http://127.0.0.1:${WEB_PORT}/`);

let shotSettings = true;
const openCheck = async () => {
  await page.click("#btnSettings"); await page.waitForSelector("#settings[open]");
  if (shotSettings) { shotSettings = false; await (await page.$("#settings .sheet")).screenshot({ path: path.join(out, "settings-check-button.png") }); }
  await page.click("#sCheck"); await page.waitForSelector("#check[open]");
  await page.waitForFunction(() => !document.getElementById("ckRun").hidden || /Done/.test(document.getElementById("ckStatus").textContent), null, { timeout: 15000 });
};
const text = (sel) => page.$eval(sel, (el) => el.textContent.trim());

// before it starts: pages, download and an estimate of the cost
await openCheck();
const facts = { pages: await text("#ckPages"), download: await text("#ckDownload"), cost: await text("#ckCost"), time: await text("#ckTime"), run: await text("#ckRun") };
console.log("before:", JSON.stringify(facts));
if (facts.pages !== "3" || !/MB$/.test(facts.download) || !/^About \$/.test(facts.cost) || facts.run !== "Start") fail(`the check should show what it will take: ${JSON.stringify(facts)}`);
await page.screenshot({ path: path.join(out, "check-before.png") });

// it runs; stopped after the first page, it says where it will go on
await page.click("#ckRun");
await page.waitForFunction(() => document.getElementById("ckProgress").value >= 1, null, { timeout: 60000 });
await page.click("#ckRun"); // Stop
await page.waitForFunction(() => document.getElementById("ckRun").textContent === "Go on" && !document.getElementById("ckRun").disabled, null, { timeout: 30000 });
const stopped = { status: await text("#ckStatus"), pages: await text("#ckPages") };
console.log("stopped:", JSON.stringify(stopped));
if (!/^Stopped\. Go on whenever you like: it picks up at page [23]\.$/.test(stopped.status)) fail(`stopping should say where it goes on: ${stopped.status}`);

// it goes on and finishes; every line is returned (the mock gives them all), none with a wrong mark
await page.click("#ckRun");
await page.waitForFunction(() => /^Done/.test(document.getElementById("ckStatus").textContent), null, { timeout: 90000 });
const rows = await page.$$eval("#ckScores tbody tr", (trs) => Object.fromEntries(trs.map((tr) => [tr.cells[0].textContent, [tr.cells[1].textContent, tr.cells[2].textContent]])));
console.log("done:", await text("#ckStatus"), JSON.stringify(rows));
if (rows["Answers read"]?.[0] !== "100.0%" || rows["Lines returned"]?.[0] !== "100.0%" || rows["Wrong mark"]?.[0] !== "0.0%") fail(`every line should be returned, none with a wrong mark: ${JSON.stringify(rows)}`);
if (!/passed/.test(rows["Lines returned"]?.[1] || "") || !/at least 98\.0%/.test(rows["Lines returned"]?.[1] || "")) fail("the gate should show beside its score");
if (asked !== 3) fail(`each page should be asked about once: ${asked}`);
await page.screenshot({ path: path.join(out, "check-done.png") });

// the results file: every page, the scores, no key, none of the person's own settings
const [download] = await Promise.all([page.waitForEvent("download"), page.click("#ckExport")]);
const file = JSON.parse(fs.readFileSync(await download.path(), "utf8")), raw = JSON.stringify(file);
console.log("results file:", download.suggestedFilename(), file.pages?.length, "pages");
if (file.kind !== "gytakusub-model-check" || file.pages?.length !== 3 || file.set?.commit !== "local" || file.model !== "claude-haiku-5-5") fail("the results file should hold the run");
if (/sk-ant/.test(raw) || /Haru-secret/.test(raw)) fail("the results file must hold no key and none of the person's settings");
if (!/^gytakusub-check-claude-haiku-5-5-reading-1-\d{4}-\d\d-\d\d\.json$/.test(download.suggestedFilename())) fail(`file name: ${download.suggestedFilename()}`);

// the run is kept: after a reload, the check opens done
await page.reload();
await openCheck();
const kept = await text("#ckStatus");
if (!/^Done: 3 pages/.test(kept)) fail(`the run should be kept across a reload: ${kept}`);

// phone, dark: the finished check
await page.setViewportSize({ width: 390, height: 844 }); await page.emulateMedia({ colorScheme: "dark" });
await page.waitForTimeout(300);
await page.screenshot({ path: path.join(out, "check-phone-dark.png") });
await page.$eval("#check .sheet-body", (el) => el.scrollTo(0, el.scrollHeight)); await page.waitForTimeout(200);
await page.screenshot({ path: path.join(out, "check-phone-dark-scores.png") });

// ---------- Gemini (4.3) ----------
await page.setViewportSize({ width: 1100, height: 1300 }); await page.emulateMedia({ colorScheme: "light" });
await page.selectOption("#ckModel", "gemini-3.5-flash-lite");
await page.waitForFunction(() => !document.getElementById("ckKeyField").hidden && !document.getElementById("ckNote").hidden && !document.getElementById("ckRun").hidden, null, { timeout: 15000 });
const gFacts = { pages: await text("#ckPages"), cost: await text("#ckCost"), run: await text("#ckRun") };
if (gFacts.pages !== "3" || gFacts.run !== "Start" || !/^About \$/.test(gFacts.cost)) fail(`Gemini starts a run of its own: ${JSON.stringify(gFacts)}`);
await page.click("#ckRun");
await page.waitForFunction(() => /Gemini API key above/.test(document.getElementById("ckStatus").textContent), null, { timeout: 5000 }).catch(() => fail("without a Gemini key, the check should ask for one"));
await page.screenshot({ path: path.join(out, "check-gemini.png") });
await page.fill("#ckKey", "AIza-test-gemini"); await page.dispatchEvent("#ckKey", "change");
const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("gytakusub.settings") || "{}").geminiKey);
if (saved !== "AIza-test-gemini") fail(`the Gemini key should be kept with the settings: ${saved}`);
// a daily limit after the first page stops the run; it goes on where it stopped
await page.click("#ckRun");
await page.waitForFunction(() => document.getElementById("ckProgress").value >= 1, null, { timeout: 60000 });
geminiDaily = true;
await page.waitForFunction(() => /^Stopped \(Gemini API 429/.test(document.getElementById("ckStatus").textContent), null, { timeout: 60000 });
const daily = await text("#ckStatus");
console.log("gemini stopped:", daily);
if (!/resets at midnight Pacific time/.test(daily) || !/picks up at page [23]\.$/.test(daily)) fail(`a daily limit should stop the run, saying when it resets: ${daily}`);
geminiDaily = false;
await page.click("#ckRun");
await page.waitForFunction(() => /^Done/.test(document.getElementById("ckStatus").textContent), null, { timeout: 90000 });
const gRows = await page.$$eval("#ckScores tbody tr", (trs) => Object.fromEntries(trs.map((tr) => [tr.cells[0].textContent, tr.cells[1].textContent])));
console.log("gemini done:", JSON.stringify(gRows));
if (gRows["Lines returned"] !== "100.0%" || gRows["Wrong mark"] !== "0.0%" || gRows["Boxes written another way"] !== "0.0%") fail(`Gemini's grid boxes should be read as asked, every line returned: ${JSON.stringify(gRows)}`);
if (!geminiSeen.length || geminiSeen.some((g) => g.key !== "AIza-test-gemini" || g.store !== false || !g.schema || !g.url.startsWith("/v1beta/models/gemini-3.5-flash-lite:generateContent"))) fail(`Gemini's requests: ${JSON.stringify(geminiSeen.slice(0, 2))}`);
// the Claude run is still there, on its own
await page.selectOption("#ckModel", "claude-haiku-5-5");
await page.waitForFunction(() => /^Done: 3 pages/.test(document.getElementById("ckStatus").textContent) && document.getElementById("ckKeyField").hidden, null, { timeout: 15000 }).catch(() => fail("each model keeps its own run"));

const real = errors.filter((e) => !/favicon|404|429/.test(e));
if (real.length) fail("page errors: " + real.join(" | "));
await browser.close(); api.close(); statik.close(); setServer.close();
fs.rmSync(web, { recursive: true, force: true }); fs.rmSync(sets, { recursive: true, force: true });
console.log(failures ? `WEB CHECK TEST FAILED (${failures})` : "WEB CHECK TEST PASSED");
process.exit(failures ? 1 : 0);
