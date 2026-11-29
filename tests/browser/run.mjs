// Real-browser test: loads the actual extension in Chrome (headless), translates a
// page through the mock API, screenshots, then forces a Redo and screenshots again.
// Usage: node run.mjs [--ext ../../extension] [--page ../fixtures/demo-page.png] [--out /tmp/gyt-browser]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { extensionCopy, agree } from "./ext-copy.mjs";
import { execFileSync } from "node:child_process";
import { createCanvas, loadImage } from "canvas";
import { startMock } from "./mock-api.mjs";
import { fmtUsd } from "../../extension/usage.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const extSrc = path.resolve(here, arg("--ext", "../../extension"));
const pageImage = path.resolve(here, arg("--page", "../fixtures/demo-page.png"));
const out = arg("--out", "/tmp/gyt-browser"); fs.mkdirSync(out, { recursive: true });
const PORT = 8787;

// Test copy of the extension pointed at the mock API, with site access (ext-copy.mjs).
const ext = extensionCopy(extSrc, { apiUrl: `http://127.0.0.1:${PORT}/v1/messages` });
// --segmenter <model.onnx>: ship a bubble segmentation model with the test copy, so
// the service worker runs ONNX Runtime (CSP, wasm fetch, no dynamic import) for real.
const segModel = arg("--segmenter", null);
if (segModel) {
  fs.copyFileSync(path.resolve(segModel), path.join(ext, "vendor", "segment.onnx"));
  fs.writeFileSync(path.join(ext, "vendor", "segment.json"), JSON.stringify({ classes: ["bubble"] }));
}

// the answer takes 1.5 s, as a fast real one would: the time the engine fills the page's textured areas ahead in
const { srv, calls, keys } = await startMock(PORT, pageImage, { badBoxes: process.argv.includes("--bad-boxes"), truth: pageImage.replace(/-page\.png$/, "-truth.json"), delayMs: 1500 });
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "gyt-prof-"));
const context = await chromium.launchPersistentContext(profile, {
  // Branded Google Chrome ≥137 ignores --load-extension; Playwright's Chromium and
  // Chrome for Testing keep it. CI installs chromium; set GYT_CHANNEL=chrome locally.
  channel: process.env.GYT_CHANNEL || "chromium", headless: false,
  // --gpu: let Chromium's WebGPU run on Vulkan (in CI, Mesa's software lavapipe), so
  // the service worker takes the GPU path; --require-gpu fails if it does not.
  args: ["--headless=new", "--no-sandbox", `--disable-extensions-except=${ext}`, `--load-extension=${ext}`, "--window-size=1200,900",
    ...(process.argv.includes("--gpu") ? ["--enable-unsafe-webgpu", "--enable-features=Vulkan", "--use-angle=vulkan", "--ignore-gpu-blocklist"] : [])],
  viewport: { width: 1200, height: 900 },
});
let sw = context.serviceWorkers()[0] || (await context.waitForEvent("serviceworker"));
// the worker's own warnings (a GPU session that fails to start, a model that will not load)
context.on("console", (m) => { if (m.type() === "warning" && /Gytakusub/.test(m.text())) console.log("  [worker]", m.text().slice(0, 300)); });
await agree(sw);
// the learned text mask is on unless --rules (3.4: on by default; --rules as a user who turned it off in Options)
const learnedMask = !process.argv.includes("--rules");
await sw.evaluate(async (learnedMask) => {
  await chrome.storage.sync.set({ enabled: true, enabledSites: ["127.0.0.1"], debugOverlay: true, peekOnHover: true, useContext: false, includeSource: false, model: "claude-sonnet-5-5", learnedTextMask: learnedMask });
  await chrome.storage.local.set({ apiKey: "sk-ant-test" });
}, learnedMask);
await new Promise((r) => setTimeout(r, 300)); // let syncRegistration run

const page = await context.newPage();
const debugLogs = [];
page.on("console", async (m) => { if (m.text().startsWith("Gytakusub debug")) { try { debugLogs.push(await m.args()[1].jsonValue()); } catch {} } else if (/Gytakusub/.test(m.text())) console.log("  [page]", m.text()); });
await page.goto(`http://127.0.0.1:${PORT}/`);
await page.waitForLoadState("load");
await page.waitForTimeout(500);

const tabId = await sw.evaluate(async () => (await chrome.tabs.query({ url: "http://127.0.0.1:*/*" }))[0]?.id);
const translate = (force) => sw.evaluate(async ({ tabId, force }) => chrome.tabs.sendMessage(tabId, { type: "TRANSLATE_VISIBLE", force }), { tabId, force });
// a software GPU is slow (the bubble model takes ~10 s on lavapipe): give the --gpu run time;
// on the CPU a render takes 5–8 s on a CI runner, more on a busy machine
// (and the learned text mask, on by default from 3.4, took 84 s of a page there on CI: up to 15 minutes a page)
const waitTicks = process.argv.includes("--gpu") ? 9000 : 300;
const waitLogs = async (n) => { for (let i = 0; i < waitTicks && debugLogs.length < n; i++) await page.waitForTimeout(100); if (debugLogs.length < n) throw new Error(`timeout waiting for render ${n}`); await page.waitForTimeout(400); };

const r = await translate(false); if (!r?.ok) throw new Error("content script did not answer: " + JSON.stringify(r));
// ---- the extension's own pages, opened while the worker analyses that page ----
// They must show the stored settings at once: a page that waited for the busy
// worker showed its HTML defaults, and an options page saved then wiped settings.
let pages = null, tocOk = null;
if (!process.argv.includes("--bad-boxes")) {
  const extId = new URL(sw.url()).host, open = async (file, ready) => {
    const t0 = Date.now(), p = await context.newPage();
    await p.goto(`chrome-extension://${extId}/${file}`); await p.waitForFunction(ready, null, { timeout: 20000 });
    const ms = Date.now() - t0, model = await p.$eval("#model", (e) => e.value); await p.close();
    return { ms, model };
  };
  pages = { popup: await open("popup.html", () => document.body.classList.contains("ready")), options: await open("options.html", () => !document.getElementById("save").disabled) };
  pages.workerBusy = debugLogs.length === 0; // the first render had not finished meanwhile
  await page.bringToFront(); // a background tab does not paint
}
await waitLogs(1);
await page.screenshot({ path: path.join(out, "1-first.png") });
await translate(true); await waitLogs(2);
await page.screenshot({ path: path.join(out, "2-redo.png") });
// A third render from the warm cache (e.g. reload page) — what a returning user sees.
await page.reload(); await page.waitForLoadState("load"); await page.waitForTimeout(500);
await translate(false); await waitLogs(3);
await page.screenshot({ path: path.join(out, "3-cached.png") });

// ---- Claude usage: every API answer is logged, and the popup and Options show it ----
let usageOk = null, keyOk = null;
if (!process.argv.includes("--bad-boxes")) {
  const log = await sw.evaluate(async () => (await chrome.storage.local.get("claudeUsage")).claudeUsage);
  const day = Object.values(log?.days || {})[0] || {}, m = day["claude-sonnet-5-5"] || {};
  const extId = new URL(sw.url()).host;
  const pop = await context.newPage(); await pop.goto(`chrome-extension://${extId}/popup.html`);
  await pop.waitForFunction(() => !document.getElementById("usageToday").hidden, null, { timeout: 5000 }).catch(() => {});
  const popupText = await pop.textContent("#usageToday"); await pop.close();
  const opt = await context.newPage(); await opt.goto(`chrome-extension://${extId}/options.html`);
  await opt.waitForFunction(() => /page/.test(document.getElementById("cuTodaySub").textContent), null, { timeout: 5000 }).catch(() => {});
  const optText = await opt.evaluate(() => [document.getElementById("cuTodayCost").textContent, document.getElementById("cuTodaySub").textContent, document.getElementById("cuModels").textContent, document.getElementById("cuLimits").textContent, document.getElementById("cuTodayTokens").textContent]);
  const optAt = Date.now();
  await opt.screenshot({ path: path.join(out, "options-usage.png"), fullPage: true });
  // the side nav stays on screen while the page scrolls, and marks the section in view
  await opt.setViewportSize({ width: 1280, height: 720 });
  const navAt = (y) => opt.evaluate((y) => { scrollTo(0, y); return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => {
    const t = document.querySelector(".toc").getBoundingClientRect();
    r({ top: Math.round(t.top), bottom: Math.round(t.bottom), current: document.querySelector('.toc a[aria-current]')?.textContent || null });
  }))); }, y);
  const navTop = await navAt(0), navEnd = await navAt(1e6);
  await opt.screenshot({ path: path.join(out, "options-nav-scrolled.png") });
  await opt.click('.toc a[href="#sec-usage"]'); await opt.waitForTimeout(100);
  const navPicked = await opt.evaluate(() => document.querySelector('.toc a[aria-current]')?.textContent || null);
  // at the top it sits under the header; scrolled to the end it sticks 24 px from the top (--s5), whole
  tocOk = navTop.current === "Claude API" && Math.abs(navEnd.top - 24) <= 1 && navEnd.bottom <= 720 && navEnd.current === "About" && navPicked === "Costs";
  console.log(`options nav: top ${JSON.stringify(navTop)}, scrolled to the end ${JSON.stringify(navEnd)}, after a click "${navPicked}"`);
  await opt.close();
  await page.bringToFront();
  // 1000 input + 200 output tokens per answer on Sonnet 5.5 ($2 / $10 per million) = $0.004
  // every page here is one slice, so each page's measured cost is one answer's: $0.004 a page
  usageOk = m.requests === calls.length && Math.abs(m.cost - 0.004 * calls.length) < 1e-9 && log?.limits?.requests?.limit === 50
    && m.pages === calls.length && Math.abs(m.pageCost - 0.004 * calls.length) < 1e-9
    && popupText === `≈${fmtUsd(0.004 * calls.length)} today` && /Claude Sonnet 5\.5/.test(optText[2]) && optText[2].includes(`≈${fmtUsd(0.004)} a page · ${calls.length} page`)
    && optText[1] === `${calls.length} page${calls.length === 1 ? "" : "s"}` && optText[4].startsWith(`${calls.length} request`)
    // the speed limit while the latest answer's headers are under five minutes old (usage.js): on a
    // software GPU the pages drawn after the last call can take longer than that
    && (optAt - (log?.limits?.at || 0) < 5 * 60e3 ? /requests/.test(optText[3]) : optText[3] === "");
  console.log(`usage: ${m.requests} logged of ${calls.length} API calls, ≈$${m.cost}; popup "${popupText}"; options ${JSON.stringify(optText)}`);
  // the key test in Options (readers/index.js checkKey): one request of a few tokens, logged like an answer
  const kp = await context.newPage(); await kp.goto(`chrome-extension://${extId}/options.html`);
  await kp.waitForFunction(() => !document.getElementById("testKey").disabled, null, { timeout: 5000 }).catch(() => {});
  await kp.click("#testKey");
  await kp.waitForFunction(() => /works|failed/i.test(document.getElementById("msg").textContent), null, { timeout: 10000 }).catch(() => {});
  const keyMsg = await kp.textContent("#msg");
  await kp.locator("#testKey").scrollIntoViewIfNeeded(); await kp.screenshot({ path: path.join(out, "options-key-test.png") }); await kp.close();
  const after = Object.values((await sw.evaluate(async () => (await chrome.storage.local.get("claudeUsage")).claudeUsage))?.days || {})[0]?.["claude-sonnet-5-5"] || {};
  keyOk = keyMsg === "Key works. Model claude-sonnet-5-5 responded." && keys.length === 1 && keys[0].maxTokens === 8 && after.requests === m.requests + 1 && after.input === (m.input || 0) + 10;
  console.log(`key test: "${keyMsg}", ${keys.length} request, logged ${m.requests} → ${after.requests} requests`);
}

// ---- peek + edit (first scenario only) ----
let peekChanged = null, editOk = null, persisted = null;
if (!process.argv.includes("--bad-boxes")) {
  const d = debugLogs[2]; // state after the reload: placements in work px
  const img = await page.$eval("#p1", (el) => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; });
  const toClient = (x, y) => ({ x: img.left + x / d.work.W * img.width, y: img.top + y / d.work.H * img.height });
  const target = d.placements.find((p) => p.tag != null && p.item != null);
  const c = toClient(target.rect.x + target.rect.w / 2, target.rect.y + target.rect.h / 2);
  const region = (() => { const a = toClient(target.rect.x, target.rect.y), b = toClient(target.rect.x + target.rect.w, target.rect.y + target.rect.h); return { x: Math.floor(a.x), y: Math.floor(a.y), width: Math.ceil(b.x - a.x), height: Math.ceil(b.y - a.y) }; })();
  const before = await page.screenshot({ clip: region });
  await page.mouse.move(c.x - 40, c.y - 40); await page.waitForTimeout(50);
  await page.mouse.move(c.x, c.y); await page.waitForTimeout(600); // dwell → peek
  const peeking = await page.screenshot({ clip: region });
  await page.screenshot({ path: path.join(out, "4-peek.png") });
  peekChanged = !before.equals(peeking);
  await page.mouse.dblclick(c.x, c.y); await page.waitForTimeout(200);
  await page.keyboard.press("Control+a"); await page.keyboard.type("EDITED LINE");
  await page.screenshot({ path: path.join(out, "5-editor.png") });
  await page.keyboard.press("Control+Enter"); await page.waitForTimeout(300);
  await page.mouse.move(5, 5); await page.waitForTimeout(400);
  const after = await page.screenshot({ clip: region });
  editOk = !after.equals(before);
  // the edit survives a reload (cache hit re-applies it)
  await page.reload(); await page.waitForLoadState("load"); await page.waitForTimeout(500);
  await translate(false); await waitLogs(4);
  persisted = debugLogs[3].placements.find((p) => p.item === target.item)?.text === "EDITED LINE";
  await page.screenshot({ path: path.join(out, "6-after-edit-reload.png") });
}

// ---- diagnostic report (what the user sends when something is off) ----
const rep = await sw.evaluate(async ({ tabId }) => chrome.tabs.sendMessage(tabId, { type: "DEBUG_REPORT" }), { tabId });
const reportOk = rep && !rep.error && Array.isArray(rep.placements) && Array.isArray(rep.regions) && rep.work && rep.gytakusub;
fs.writeFileSync(path.join(out, "report.json"), JSON.stringify(rep, null, 1));
// one-click export: a .zip with original + debug render + json per page
const [download, exp] = await Promise.all([
  // the export analyses the page once more (for the clean render): on the software GPU
  // that is a render's time again, so it gets a render's budget
  page.waitForEvent("download", { timeout: process.argv.includes("--gpu") ? waitTicks * 100 : 30000 }),
  sw.evaluate(async ({ tabId }) => chrome.tabs.sendMessage(tabId, { type: "EXPORT_REPORT" }), { tabId }),
]);
const zipPath = path.join(out, "report.zip"); await download.saveAs(zipPath);
let zipOk = false;
try {
  const listing = execFileSync("unzip", ["-l", zipPath]).toString();
  zipOk = exp?.ok && /summary\.json/.test(listing) && /page-01\.json/.test(listing) && /page-01\.debug\.png/.test(listing) && /page-01\.original\./.test(listing);
  execFileSync("unzip", ["-tq", zipPath]); // CRCs
} catch (e) { console.log("zip check:", e.message); zipOk = false; }

// pixel diff between renders
async function diff(a, b, name) {
  const [A, B] = await Promise.all([loadImage(a), loadImage(b)]);
  const c = createCanvas(A.width, A.height), ctx = c.getContext("2d");
  ctx.drawImage(A, 0, 0); const pa = ctx.getImageData(0, 0, A.width, A.height).data;
  ctx.drawImage(B, 0, 0); const pb = ctx.getImageData(0, 0, A.width, A.height).data;
  let n = 0, x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
  const outImg = ctx.createImageData(A.width, A.height);
  for (let i = 0; i < pa.length; i += 4) {
    const d = Math.abs(pa[i] - pb[i]) + Math.abs(pa[i + 1] - pb[i + 1]) + Math.abs(pa[i + 2] - pb[i + 2]);
    const g = Math.round((pa[i] + pa[i + 1] + pa[i + 2]) / 3) * 0.3 + 160;
    outImg.data[i] = d > 30 ? 255 : g; outImg.data[i + 1] = d > 30 ? 0 : g; outImg.data[i + 2] = d > 30 ? 0 : g; outImg.data[i + 3] = 255;
    if (d > 30) { n++; const p = i / 4, x = p % A.width, y = (p / A.width) | 0; x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  }
  ctx.putImageData(outImg, 0, 0); fs.writeFileSync(path.join(out, name), c.toBuffer("image/png"));
  return { changedPx: n, pct: +(100 * n / (A.width * A.height)).toFixed(3), bbox: n ? [x0, y0, x1 - x0, y1 - y0] : null };
}
console.log("API calls:", JSON.stringify(calls));
console.log("render 1 vs redo:", JSON.stringify(await diff(path.join(out, "1-first.png"), path.join(out, "2-redo.png"), "diff-first-redo.png")));
console.log("redo vs cached:  ", JSON.stringify(await diff(path.join(out, "2-redo.png"), path.join(out, "3-cached.png"), "diff-redo-cached.png")));
fs.writeFileSync(path.join(out, "debug-logs.json"), JSON.stringify(debugLogs, null, 1));

// Assertions: every tagged translation must sit inside its own detected bubble,
// whatever the model said about pixel coordinates; renders must be deterministic.
let failures = 0;
for (const [i, d] of debugLogs.entries()) {
  const byId = new Map(d.regions.map((r) => { const pad = r.kind === "block" ? r.letter : 0; return [r.id, { x: r.box.x - pad, y: r.box.y - pad, w: r.box.w + 2 * pad, h: r.box.h + 2 * pad }]; })); // free text keeps its footprint plus half a letter of air
  const tagged = d.items.filter((it) => it.tag != null && byId.has(it.tag)).length;
  const placed = d.placements.filter((p) => p.tag != null);
  if (placed.length < tagged) {
    failures++; console.log(`FAIL render ${i + 1}: ${tagged} tagged items but only ${placed.length} placed by tag`);
    console.log("  regions:", JSON.stringify(d.regions.map((r) => [r.id, r.kind, r.box])));
    console.log("  items:", JSON.stringify(d.items.map((it) => [it.tag, it.box])));
    console.log("  placements:", JSON.stringify(d.placements.map((p) => [p.tag, p.item, Math.round(p.rect.x), Math.round(p.rect.y), p.halo])));
  }
  for (const p of placed) {
    const b = byId.get(p.tag); const tol = 0.05;
    const inside = p.rect.x >= b.x - b.w * tol && p.rect.y >= b.y - b.h * tol && p.rect.x + p.rect.w <= b.x + b.w * (1 + tol) && p.rect.y + p.rect.h <= b.y + b.h * (1 + tol);
    if (!inside) { failures++; console.log(`FAIL render ${i + 1}: text for #${p.tag} at ${JSON.stringify(p.rect)} is outside bubble ${JSON.stringify(b)}`); }
  }
}
if (!debugLogs.length) { failures++; console.log("FAIL: no render happened"); }
if (segModel && debugLogs.some((d) => d.engine !== "segmented")) { failures++; console.log(`FAIL: a segmentation model was shipped but the engine ran as ${debugLogs.map((d) => d.engine).join(",")}`); }
if (debugLogs.length) console.log(`engine: ${debugLogs[0].engine}, timing: ${JSON.stringify(debugLogs[0].timing)}`);
// pages that asked Claude: their textured areas were filled while the answer was on the way (engine/page.js prefillPage)
for (const d of debugLogs.filter((d) => d.timing?.model > 1000 && d.timing.fill)) {
  const f = d.timing.fill, textured = (f.tone || 0) + (f.learned || 0) + (f.telea || 0);
  if (f.ready !== textured) { failures++; console.log(`FAIL: ${f.ready} of ${textured} textured areas were filled ahead of the answer: ${JSON.stringify(f)}`); }
}
if (learnedMask && !debugLogs.every((d) => d.timing?.textMask?.ep)) { failures++; console.log(`FAIL: the learned text mask was on but did not run: ${JSON.stringify(debugLogs.map((d) => d.timing?.textMask))}`); }
if (!learnedMask && debugLogs.some((d) => d.timing?.textMask)) { failures++; console.log("FAIL: the learned text mask ran while off"); }
if (process.argv.includes("--require-gpu") && !debugLogs.every((d) => /detect:webgpu/.test(d.timing?.backend || "") && /segment:webgpu/.test(d.timing?.backend || ""))) { failures++; console.log(`FAIL: --require-gpu but the models ran on ${debugLogs.map((d) => d.timing?.backend).join(" | ")}`); }
if (process.argv.includes("--require-gpu") && learnedMask && !debugLogs.every((d) => d.timing?.textMask?.ep === "webgpu")) { failures++; console.log(`FAIL: --require-gpu but the learned text mask ran on ${debugLogs.map((d) => d.timing?.textMask?.ep).join(" | ")}`); }
if (!reportOk) { failures++; console.log("FAIL: diagnostic report incomplete: " + JSON.stringify(rep).slice(0, 200)); }
if (!zipOk) { failures++; console.log("FAIL: export zip missing files or corrupt: " + JSON.stringify(exp).slice(0, 200)); }
if (tocOk === false) { failures++; console.log("FAIL: the Options side nav did not stay on screen or mark the section in view"); }
if (usageOk === false) { failures++; console.log("FAIL: the Claude usage log, popup or Options did not match the API calls"); }
if (keyOk === false) { failures++; console.log("FAIL: the key test in Options did not answer, or was not logged"); }
if (peekChanged === false) { failures++; console.log("FAIL: hovering a bubble did not reveal the original"); }
if (editOk === false) { failures++; console.log("FAIL: editing a line did not change the overlay"); }
if (persisted === false) { failures++; console.log("FAIL: the edited line did not survive a reload"); }
if (peekChanged !== null) console.log(`peek: ${peekChanged} edit: ${editOk} persisted: ${persisted}`);
if (pages) {
  console.log(`popup ready in ${pages.popup.ms} ms, options in ${pages.options.ms} ms, while the worker was ${pages.workerBusy ? "busy" : "idle"}`);
  for (const [name, p] of Object.entries({ popup: pages.popup, options: pages.options })) {
    if (p.model !== "claude-sonnet-5-5") { failures++; console.log(`FAIL: the ${name} page shows model ${p.model}, not the stored one`); }
    if (p.ms > 3000) { failures++; console.log(`FAIL: the ${name} page took ${p.ms} ms to show the settings`); }
  }
}
console.log(failures ? `BROWSER TEST FAILED (${failures})` : "BROWSER TEST PASSED");
process.exitCode = failures ? 1 : 0;
for (const [i, d] of debugLogs.entries()) console.log(`render ${i + 1}: work=${d.work.W}x${d.work.H} natural=${d.natural} items=${d.items.length} regions=${d.regions.length} placed=${d.placements.length} tags=${d.items.map((it) => it.tag).join(",")}`);
await context.close(); srv.close(); fs.rmSync(ext, { recursive: true, force: true }); fs.rmSync(profile, { recursive: true, force: true });
