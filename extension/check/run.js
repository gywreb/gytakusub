// "Check this model" (5.0, ADR 0033): a model reads the check's generated pages through the same
// engine and the same request as a real page, and every answer is scored against the page's known
// one (check/score.js). It runs a page at a time and keeps each page as it is done, so it can stop
// and pick up where it stopped: when the person stops it, closes the app, or the provider says no
// more for now. Whatever runs it (the web app, later the extension) gives it the engine, the reader
// and somewhere to keep the run.
import { SETS, setUrl } from "./sets.js";
import { scorePage, summarize, gatesOf } from "./score.js";
import { isBusy } from "../readers/index.js";
import { costOf } from "../usage.js";

/** What every check asks with, whatever the person's settings: so runs compare. */
export const CHECK_SETTINGS = { targetLang: "English", glossary: "", customPrompt: "", useContext: false };
/** How every check's pages are prepared (the app's defaults; the learned text mask erases, it doesn't read). */
export const CHECK_ENGINE = { maxLongEdge: 1600, stripWidth: 1000, sliceHeight: 1800, learnedTextMask: false };

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha256 = async (buf) => hex(await crypto.subtle.digest("SHA-256", buf));

async function fetchChecked(url, want, fetchFn) {
  const res = await fetchFn(url);
  if (!res.ok) throw Object.assign(new Error(`${res.status} ${res.statusText || ""}`.trim()), { status: res.status, fetching: true });
  const buf = await res.arrayBuffer();
  if (want && (await sha256(buf)) !== want) throw Object.assign(new Error("not the file the check expects"), { fetching: true });
  return buf;
}

/** The set's pages and their answers (set.json), checked against the hash the app pins. */
export async function loadSet(name, fetchFn = fetch) {
  const buf = await fetchChecked(setUrl(name, "set.json"), SETS[name].sha256, fetchFn);
  return JSON.parse(new TextDecoder().decode(buf));
}

/**
 * What a run will take, before it starts: pages, download, and tokens and cost estimated from the
 * pages (the image, about 1,400 tokens of prompt, about 60 tokens an answered line). The cost is
 * null when the app has no price for the model. Pages already done are left out.
 */
export function estimate(set, model, done = 0) {
  const left = set.pages.slice(done), lines = left.reduce((n, p) => n + p.lines.length, 0);
  // each page is its own request (a price can depend on a request's size: Haiku 5.5's)
  const each = left.map((p) => ({ input_tokens: 1400 + Math.min(1600, Math.round((p.W * p.H) / 750)), output_tokens: 80 + 60 * p.lines.length }));
  const costs = each.map((u) => costOf(model, u));
  return {
    pages: left.length, lines, bytes: Math.round((SETS[set.name]?.bytes || 0) * (left.length / set.pages.length)),
    input: each.reduce((n, u) => n + u.input_tokens, 0), output: each.reduce((n, u) => n + u.output_tokens, 0),
    cost: costs.some((c) => c == null) ? null : costs.reduce((a, b) => a + b, 0),
  };
}

/** A new run of the check for `settings` (its provider and model) on `set`. */
export function newRun(set, settings, app) {
  return {
    v: 1, set: set.name, commit: SETS[set.name].commit, provider: settings.provider ?? "claude", model: settings.model, app,
    started: new Date().toISOString(), updated: null, finished: null, stopped: null, pages: [],
  };
}

/** The key a run is kept under: one run per set, provider and model. */
export const runKey = (set, settings) => `${set}|${settings.provider ?? "claude"}|${settings.model}`;

/** The run's scores so far: rates (check/score.js summarize), the gates, cost and time. */
export function results(run) {
  const done = run.pages.filter((p) => p.score);
  const summary = summarize(done.map((p) => p.score.counts));
  const ms = done.map((p) => p.ms).sort((a, b) => a - b);
  return {
    pages: done.length, summary, gates: gatesOf(summary),
    cost: done.some((p) => p.cost == null) ? null : done.reduce((s, p) => s + p.cost, 0),
    msPerPage: ms.length ? ms[ms.length >> 1] : null,
    served: [...new Set(done.flatMap((p) => p.slices.map((s) => s.model).filter(Boolean)))],
  };
}

/** The results file: the run, with its scores. No key; the pages are generated, no manga. */
export function resultsFile(run, set) {
  const r = results(run);
  return {
    kind: "gytakusub-model-check", format: 1,
    app: run.app, set: { name: run.set, commit: run.commit, sha256: SETS[run.set]?.sha256, pages: set.pages.length },
    provider: run.provider, model: run.model, served: r.served,
    started: run.started, finished: run.finished, stopped: run.stopped,
    summary: r.summary, gates: r.gates, cost: r.cost, msPerPage: r.msPerPage,
    pages: run.pages,
  };
}

const wait = (ms, signal) => new Promise((res) => { const t = setTimeout(res, ms); signal?.addEventListener("abort", () => { clearTimeout(t); res(); }, { once: true }); });
const round = (b) => ({ x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.w), h: Math.round(b.h) });

/**
 * Runs the check, or goes on with it, until every page is done, the person stops it (signal) or the
 * provider says no more for now (a spent budget, a daily cap, a key refused: `run.stopped`).
 * @param {object} run from newRun(), or a stored one to go on with
 * @param {{set: object, settings: object, prepare: (blob: Blob) => Promise<{slices: object[], drop: () => any}>,
 *   read: (settings: object, slice: object) => Promise<object>, save: (run: object) => Promise<any>,
 *   onPage?: (page: object) => void, onProgress?: (run: object) => void, signal?: AbortSignal, fetchFn?: Function, pause?: number}} deps
 *   prepare: the engine's preparePage for the page's image (CHECK_ENGINE settings); each slice as the
 *   model gets it, with `found` (the regions and lines the analysis found). read: readers/index.js
 *   readSlice (recording its cost where the app logs costs). onPage: a page done (to log it as a
 *   page read, as the app logs pages). pause: the first wait after a busy
 *   answer, in ms (doubled each time, or longer where the provider says; 4 tries). A daily limit is
 *   not busy (readers/gemini.js): it stops the run, to go on after the reset.
 */
export async function runCheck(run, { set, settings, prepare, read, save, onPage = () => {}, onProgress = () => {}, signal, fetchFn = fetch, pause = 15000 }) {
  const asked = { ...settings, ...CHECK_SETTINGS };
  run.stopped = null;
  const done = new Set(run.pages.map((p) => p.id));
  for (const page of set.pages) {
    if (signal?.aborted) break;
    if (done.has(page.id)) continue;
    const t0 = Date.now();
    let image, prep;
    try { image = await fetchChecked(setUrl(run.set, page.file), page.sha256, fetchFn); }
    catch (e) { run.stopped = { why: "fetch", error: e.message, at: new Date().toISOString() }; break; }
    try { prep = await prepare(new Blob([image], { type: "image/jpeg" })); }
    catch (e) { run.stopped = { why: "engine", error: e.message, at: new Date().toISOString() }; break; }
    const slices = [];
    let stop = null;
    try {
      for (const s of prep.slices) {
        const rec = {
          slice: { x: s.x, y: s.y, w: s.w, h: s.h, cw: s.cw, ch: s.ch, tagFrom: s.tagFrom, tagTo: s.tagTo },
          found: { regions: (s.found?.regions || []).map((r) => ({ id: r.id, kind: r.kind, box: round(r.box) })), lines: (s.found?.lines || []).map(round) },
        };
        const t1 = Date.now();
        let aborted = false;
        for (let tries = 0; ; tries++) {
          try {
            const r = await read(asked, s);
            rec.answer = { items: r.items, terms: r.terms, ...(r.cut != null ? { cut: r.cut } : {}), ...(r.boxes ? { boxes: r.boxes } : {}) };
            rec.usage = r.usage; rec.model = r.model;
            break;
          } catch (e) {
            const transient = isBusy(e) || (e instanceof TypeError && !e.status); // busy, or the network
            // the provider's own "try again in" where it says (Gemini's per-minute limit), up to two minutes
            if (transient && tries < 3 && !signal?.aborted) await wait(Math.max(pause * 2 ** tries, Math.min(e.retryAfter || 0, 120000)), signal);
            if (transient && signal?.aborted) { aborted = true; break; } // stopped while waiting: this page is read again next time
            if (transient && tries < 3) continue;
            if (e.status || transient) { stop = { why: e.status ? "provider" : "network", status: e.status ?? null, error: e.message, at: new Date().toISOString() }; break; }
            rec.answer = null; rec.error = e.message; // the answer itself: refused, empty, unreadable
            break;
          }
        }
        if (stop || aborted) break;
        rec.ms = Date.now() - t1;
        slices.push(rec);
      }
    } finally { try { await prep.drop?.(); } catch { /* the engine frees it on its own */ } }
    if (stop) { run.stopped = stop; break; }
    if (slices.length < prep.slices.length) break; // stopped partway: the page is read again next time
    const score = scorePage(page, slices);
    const costs = slices.map((s) => (s.usage ? costOf(s.model || run.model, s.usage) : 0));
    const rec = { id: page.id, ms: Date.now() - t0, cost: costs.some((c) => c == null) ? null : costs.reduce((a, b) => a + b, 0), slices, score };
    run.pages.push(rec);
    run.updated = new Date().toISOString();
    await save(run);
    onPage(rec);
    onProgress(run);
  }
  if (run.pages.length === set.pages.length && !run.finished) run.finished = new Date().toISOString();
  await save(run);
  onProgress(run);
  return run;
}
