// Gytakusub Web – "Check this model" (5.0, ADR 0033): the screen. The run itself is check/run.js
// (shared with the extension), the scores check/score.js; the engine prepares each page as it
// does a real one (translator.js prepareForCheck) and the reader reads it (readers/index.js).
// Any reader's models can be checked (4.3: Claude's and Gemini's, ADR 0034); a reader other than
// Claude takes its own key here, kept with the settings (Settings shows it from step 7 on).
import { DEFAULT_SET, SETS } from "./check/sets.js";
import { loadSet, estimate, newRun, runCheck, results, resultsFile, runKey, CHECK_ENGINE } from "./check/run.js";
import { loadRun, saveRun, deleteRun } from "./check/store.js";
import { prepareForCheck, callAndRecord } from "./translator.js";
import { recordClaudePage } from "./claude-usage.js";
import { readers, readerFor, readerOfModel, readSlice } from "./readers/index.js";
import { fmtUsd } from "./usage.js";
import { t, langTag } from "./i18n.js";
import { VERSION } from "./version.js";

const $ = (id) => document.getElementById(id);
const dlg = $("check");
const ROWS = [
  ["valid"], ["returned"], ["wrongMark"], ["miss"], ["noMark"], ["boxOff"], ["wrongKind"], ["asSfx"], ["merge"], ["split"], ["invent"], ["cer"], ["cut"], ["otherWay"],
];
// base: the settings the check was opened with (Settings' form); settings: what this check runs with
let set = null, run = null, running = null, base = null, settings = null, key = null, keep = () => {};

const pct = (v) => (v == null ? "–" : new Intl.NumberFormat(langTag(), { style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(v));
const mb = (bytes) => new Intl.NumberFormat(langTag(), { maximumFractionDigits: bytes < 1e7 ? 1 : 0 }).format(bytes / 1e6) + " MB";
const modelName = (s) => readerFor(s).models.find((m) => m.id === s.model)?.label.split(" — ")[0] || s.model;

/** The check's settings for the model picked: its reader, and that reader's key. */
function pick() {
  const model = $("ckModel").value, reader = readerOfModel(model) || readerFor({});
  settings = { ...base, provider: reader.id, model, apiKey: reader.id === "claude" ? base.apiKey : base[`${reader.id}Key`] || "" };
  $("ckKeyField").hidden = reader.id === "claude";
  $("ckNote").hidden = reader.id !== "gemini";
  if (reader.id !== "claude") $("ckKey").value = settings.apiKey;
  key = runKey(DEFAULT_SET, settings);
}

function status(text, kind = "") { $("ckStatus").className = "hint" + (kind ? " " + kind : ""); $("ckStatus").textContent = text; }

/** The facts above the button: pages, download, cost and time (of what is left, once a run has started). */
function showFacts() {
  const done = run?.pages.length || 0, total = set.pages.length, e = estimate(set, settings.model, done), r = run ? results(run) : null;
  $("ckIntro").textContent = t("web_check_intro", { model: modelName(settings), pages: total });
  $("ckPages").textContent = done ? `${done} / ${total}` : String(total);
  const finished = done >= total, spent = r?.cost, rest = e.cost;
  // what is left to fetch; once done, what it fetched
  $("ckDownload").textContent = mb(finished ? SETS[set.name].bytes : e.bytes);
  // the cost: the estimate, then what it cost so far and the estimate of the rest, then what it cost
  $("ckCost").textContent = finished ? (spent == null ? "–" : fmtUsd(spent))
    : rest == null ? t("web_check_cost_unknown") : done ? t("web_check_cost_so_far", { spent: fmtUsd(spent || 0), rest: fmtUsd(rest) }) : t("web_check_cost_estimate", { cost: fmtUsd(rest) });
  const minutes = (ms) => Math.max(1, Math.round(ms / 60000));
  $("ckTime").textContent = finished ? t("web_check_time_took", { min: minutes(run.pages.reduce((s, p) => s + p.ms, 0)) })
    : r?.msPerPage ? t("web_check_time_left", { min: minutes(r.msPerPage * (total - done)) }) : t("web_check_time_later");
  $("ckProgress").max = total; $("ckProgress").value = done; $("ckProgress").hidden = !done;
  $("ckRun").textContent = t(running ? "web_check_stop" : done && done < total ? "web_check_go_on" : "web_check_start");
  $("ckRun").hidden = !running && done >= total;
  $("ckRestart").hidden = !!running || !done;
  $("ckExport").hidden = !done;
  showScores(r);
}

function showScores(r) {
  $("ckScores").hidden = !r?.pages;
  if (!r?.pages) return;
  const gate = Object.fromEntries(r.gates.map((g) => [g.key, g]));
  const rows = ROWS.map(([k]) => {
    const tr = document.createElement("tr"), g = gate[k];
    const name = document.createElement("th"); name.scope = "row"; name.textContent = t(`web_check_s_${k}`);
    const value = document.createElement("td"); value.textContent = pct(r.summary[k]);
    const limit = document.createElement("td");
    if (g) { limit.textContent = `${t(g.at === "least" ? "web_check_gate_least" : "web_check_gate_most", { limit: pct(g.limit) })} · ${t(g.pass ? "web_check_pass" : "web_check_fail")}`; limit.className = g.pass ? "ok" : "err"; }
    tr.append(name, value, limit);
    return tr;
  });
  const extra = (label, text) => { const tr = document.createElement("tr"), th = document.createElement("th"), td = document.createElement("td"); th.scope = "row"; th.textContent = label; td.textContent = text; tr.append(th, td, document.createElement("td")); return tr; };
  rows.push(extra(t("web_check_s_cost"), r.cost == null ? "–" : fmtUsd(r.cost / r.pages)));
  rows.push(extra(t("web_check_s_time"), r.msPerPage == null ? "–" : `${(r.msPerPage / 1000).toFixed(1)} s`));
  $("ckScores").tBodies[0].replaceChildren(...rows);
}

function showStopped() {
  const s = run?.stopped, next = (run?.pages.length || 0) + 1;
  if (!run) return status("");
  if (run.finished) return status(t("web_check_done", { pages: run.pages.length, cost: results(run).cost == null ? "–" : fmtUsd(results(run).cost) }), "ok");
  if (!s) return status(run.pages.length ? t("web_check_stopped_you", { next }) : "");
  const which = { provider: "web_check_stopped_provider", network: "web_check_stopped_network", fetch: "web_check_stopped_fetch", engine: "web_check_stopped_engine" }[s.why] || "web_check_stopped_provider";
  status(t(which, { error: s.error, next }), "err");
}

async function start() {
  if (!settings.apiKey) return status(t(settings.provider === "claude" ? "web_no_key" : "web_check_no_key"), "err");
  const ctl = new AbortController();
  running = ctl;
  $("ckModel").disabled = true;
  showFacts();
  status(t("web_check_progress", { done: run.pages.length, total: set.pages.length }));
  // Claude's calls are counted in the costs like any page; other providers' costs aren't shown there yet
  const claude = settings.provider === "claude", none = { terms: [], recent: [] };
  const read = (s, slice) => (claude ? callAndRecord(s, slice, none) : readSlice(s, slice, none));
  try {
    run = await runCheck(run, {
      set, settings, read, signal: ctl.signal,
      prepare: (blob) => prepareForCheck(blob, CHECK_ENGINE),
      save: (r) => saveRun(key, r),
      onPage: (p) => { if (claude) recordClaudePage(p.slices.filter((s) => s.usage).map((s) => ({ model: s.model, usage: s.usage }))); },
      onProgress: (r) => { run = r; showFacts(); if (running) status(ctl.signal.aborted ? t("web_check_stopping") : t("web_check_progress", { done: r.pages.length, total: set.pages.length })); },
    });
  } catch (e) {
    run.stopped = { why: "engine", error: e.message, at: new Date().toISOString() };
  } finally { running = null; $("ckModel").disabled = false; }
  showFacts(); showStopped();
}

$("ckRun").onclick = () => {
  if (running) { running.abort(); $("ckRun").disabled = true; status(t("web_check_stopping")); return; }
  $("ckRun").disabled = false;
  start().finally(() => { $("ckRun").disabled = false; });
};
$("ckRestart").onclick = async () => {
  if (!confirm(t("web_check_confirm_restart", { done: run.pages.length }))) return;
  await deleteRun(key); run = newRun(set, settings, VERSION); showFacts(); status("");
};
$("ckExport").onclick = () => {
  const file = resultsFile(run, set);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(file)], { type: "application/json" }));
  a.download = `gytakusub-check-${run.model}-${run.set}-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
};

/** The run of the model picked: kept from before, or new. */
async function load() {
  $("ckScores").hidden = true; $("ckRun").hidden = true; $("ckRestart").hidden = true; $("ckExport").hidden = true;
  status(t("web_check_loading"));
  try { set = set?.name === DEFAULT_SET ? set : await loadSet(DEFAULT_SET); }
  catch (e) { return status(t("web_check_load_failed", { error: e.message }), "err"); }
  run = (await loadRun(key).catch(() => null)) || newRun(set, settings, VERSION);
  if (run.commit !== SETS[DEFAULT_SET].commit) run = newRun(set, settings, VERSION); // pages changed under it: start again
  showFacts(); showStopped();
}

$("ckModel").replaceChildren(...Object.values(readers).map((r) => {
  const g = document.createElement("optgroup"); g.label = r.name;
  g.append(...r.models.map((m) => new Option(m.label.split(" — ")[0], m.id)));
  return g;
}));
$("ckModel").onchange = () => { pick(); load(); };
$("ckKey").onchange = () => {
  const id = settings.provider, value = $("ckKey").value.trim();
  base = { ...base, [`${id}Key`]: value }; settings.apiKey = value;
  keep({ [`${id}Key`]: value }); // kept with the settings, for next time
};
$("ckShow").onclick = () => { const i = $("ckKey"); i.type = i.type === "password" ? "text" : "password"; $("ckShow").textContent = t(i.type === "password" ? "opt_show" : "opt_hide"); };

/**
 * Opens the check, on the model picked in Settings (`s`, the form's settings). A run already going
 * is shown as it is: one run at a time. `save` keeps a key typed here with the settings.
 */
export async function openCheck(s, { save } = {}) {
  keep = save || (() => {});
  dlg.showModal();
  if (running) { showFacts(); return; }
  base = s;
  $("ckModel").value = readerOfModel(s.model) ? s.model : readerFor({}).models[0].id;
  pick();
  await load();
}
