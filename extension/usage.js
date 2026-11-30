// Gytakusub – Claude usage: what each translation cost, kept on this device.
// Shared by the extension (service worker, popup, Options) and the web app (copied
// in by scripts/sync-shared.mjs). ES module, no browser APIs at import time.
//
// Where the numbers come from:
// - Tokens: every Claude API answer reports its own `usage` (input, output, cache
//   reads and writes). Those are exact for that request.
// - Cost: tokens × Anthropic's published prices (PRICES below), so an estimate. The
//   bill is in the Claude Console (Usage and Cost pages), which also sees other apps
//   and devices using the same account. Exact account-wide numbers through the API
//   need an organization's Admin API key, which must never sit in a browser.
// - Rate limits: the `anthropic-ratelimit-*` headers of the latest answer, where the
//   browser lets the page read them.
// Nothing here is sent anywhere.
import { t, tn, langTag } from "./i18n.js";

// Anthropic's prices in USD per million tokens, from PRICE_SOURCE as of PRICES_CHECKED.
// scripts/check-guide.mjs compares them with that page every week and opens an issue when
// a row changed. Haiku 5.5 has two rows: a request whose prompt (all input tokens, cache
// reads and writes included) is over 100,000 tokens pays the second for everything.
export const PRICE_SOURCE = "https://platform.claude.com/docs/en/about-claude/pricing";
export const PRICES_CHECKED = "2026-11-10";
export const PRICES = {
  "claude-haiku-5-5": {
    label: "Claude Haiku 5.5",
    tiers: [
      { upTo: 100_000, row: "Claude Haiku 5.5 (for prompts up to 100,000 tokens)", input: 0.10, write5m: 0.125, write1h: 0.20, read: 0.01, output: 0.50 },
      { upTo: Infinity, row: "Claude Haiku 5.5 (for prompts over 100,000 tokens)", input: 0.50, write5m: 0.625, write1h: 1, read: 0.05, output: 2.50 },
    ],
  },
  "claude-sonnet-5-5": { label: "Claude Sonnet 5.5", tiers: [{ upTo: Infinity, row: "Claude Sonnet 5.5", input: 2, write5m: 2.50, write1h: 4, read: 0.10, output: 10 }] },
  "claude-opus-5-5": { label: "Claude Opus 5.5", tiers: [{ upTo: Infinity, row: "Claude Opus 5.5", input: 4, write5m: 5, write1h: 8, read: 0.20, output: 20 }] },
};

// Other providers' prices (5.0), in USD per million tokens, from each one's page as of `checked`
// (the weekly check reads only Anthropic's). A row with `until` holds through that day (UTC); the
// next row is the price after it. Gemini's are its paid tier's: its free tier costs nothing, within
// daily limits, and the app can't tell which tier a key is on.
export const GEMINI_PRICE_SOURCE = "https://ai.google.dev/gemini-api/docs/pricing";
const gemini = (label, rows) => ({ label, source: GEMINI_PRICE_SOURCE, checked: "2026-11-30", tiers: rows.map((r) => ({ upTo: Infinity, write5m: 0, write1h: 0, read: 0, ...r })) });
export const OTHER_PRICES = {
  "gemini-3.8-flash": gemini("Gemini 3.8 Flash", [{ until: "2026-12-31", input: 0.75, output: 3.75 }, { input: 1.50, output: 7.50 }]),
  "gemini-3.6-flash": gemini("Gemini 3.6 Flash", [{ until: "2026-12-31", input: 0.75, output: 3.75 }, { input: 1.50, output: 7.50 }]),
  "gemini-3.5-flash-lite": gemini("Gemini 3.5 Flash-Lite", [{ input: 0.30, output: 2.50 }]),
  "gemini-3.1-flash-lite": gemini("Gemini 3.1 Flash-Lite", [{ input: 0.25, output: 1.50 }]),
};
const priceKeys = () => [...Object.keys(PRICES), ...Object.keys(OTHER_PRICES)];
const priceAt = (k) => PRICES[k] || OTHER_PRICES[k];

/** The price list entry for a model id ("claude-sonnet-5-5", or a dated id that starts with it). */
export function priceOf(model) {
  if (!model) return null;
  if (priceAt(model)) return priceAt(model);
  // the longest match: "gemini-3.5-flash-lite-001" is Flash-Lite's, not some shorter name's
  const base = priceKeys().filter((k) => model.startsWith(k + "-")).sort((a, b) => b.length - a.length)[0];
  return base ? priceAt(base) : null;
}

/** An API answer's `usage` as plain numbers: {input, output, read, write5m, write1h}. */
export function tokensOf(u = {}) {
  const write = u.cache_creation_input_tokens || 0;
  const w5 = u.cache_creation?.ephemeral_5m_input_tokens, w1 = u.cache_creation?.ephemeral_1h_input_tokens;
  return {
    input: u.input_tokens || 0,
    output: u.output_tokens || 0,
    read: u.cache_read_input_tokens || 0,
    // without the split, writes are priced as 5-minute writes (the default cache lifetime)
    write5m: w5 ?? (w1 == null ? write : Math.max(0, write - w1)),
    write1h: w1 ?? 0,
  };
}

/** Estimated USD for one request made at `at`, or null when the model is not in the price list. */
export function costOf(model, usage, at = Date.now()) {
  const p = priceOf(model);
  if (!p) return null;
  const t = tokensOf(usage);
  const prompt = t.input + t.read + t.write5m + t.write1h, day = utcDay(at);
  const r = p.tiers.find((x) => prompt <= x.upTo && (!x.until || day <= x.until));
  return (t.input * r.input + t.write5m * r.write5m + t.write1h * r.write1h + t.read * r.read + t.output * r.output) / 1e6;
}

/** The `anthropic-ratelimit-*` headers of an answer, or null when none are readable. */
export function limitsOf(headers) {
  const get = (h) => headers?.get?.(h) ?? null;
  const read = (kind) => {
    const limit = get(`anthropic-ratelimit-${kind}-limit`), remaining = get(`anthropic-ratelimit-${kind}-remaining`);
    return limit == null || remaining == null ? null : { limit: Number(limit), remaining: Number(remaining), reset: get(`anthropic-ratelimit-${kind}-reset`) };
  };
  const out = { requests: read("requests"), inputTokens: read("input-tokens"), outputTokens: read("output-tokens") };
  return out.requests || out.inputTokens || out.outputTokens ? out : null;
}

// ---------- the log ----------
// {v: 1, days: {"2026-11-10": {"claude-sonnet-5-5": {requests, input, output, read, write5m, write1h, cost, unpriced,
//                                                    pages, pageCost, pagesUnpriced}}},
//  limits: {at, model, requests, inputTokens, outputTokens} | null}
// A request is one Claude answer; a long page can take several (one per slice). A page is
// counted once all its slices are answered, with the exact cost of those answers (addPage), so
// "per page" is measured, not guessed. Logs from before 2.7.0 have requests but no pages.
// Days are UTC, like Anthropic's usage reports and the Console. 62 days are kept: this month and last.
export const KEEP_DAYS = 62;
export const utcDay = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);

export function emptyLog() { return { v: 1, days: {}, limits: null }; }

/** The price-list id for a model id the API reported (a dated id groups with its alias). */
export function modelKey(model) {
  if (!model) return "unknown";
  return priceKeys().filter((k) => model === k || model.startsWith(k + "-")).sort((a, b) => b.length - a.length)[0] || model;
}

/** A copy of `log` with one request added (pure). `limits` as limitsOf() gives them, or null. */
export function addCall(log, { model: reported, usage, limits = null, at = Date.now() }) {
  const model = modelKey(reported);
  const out = { v: 1, days: { ...(log?.days || {}) }, limits: log?.limits || null };
  const day = utcDay(at), t = tokensOf(usage || {}), cost = costOf(model, usage || {}, at);
  const d = { ...(out.days[day] || {}) };
  const m = { requests: 0, input: 0, output: 0, read: 0, write5m: 0, write1h: 0, cost: 0, unpriced: 0, ...(d[model] || {}) };
  m.requests++;
  for (const k of ["input", "output", "read", "write5m", "write1h"]) m[k] += t[k];
  if (cost == null) m.unpriced++; else m.cost += cost;
  d[model] = m;
  out.days[day] = d;
  const cut = utcDay(at - KEEP_DAYS * 864e5);
  for (const k of Object.keys(out.days)) if (k < cut) delete out.days[k];
  if (limits) out.limits = { at, model, ...limits };
  return out;
}

/**
 * A copy of `log` with one translated page added (pure): `usages` are the `usage` objects of all
 * its slices' answers, which addCall has already counted as requests and cost. Pages served from
 * the cache cost nothing and aren't counted.
 */
export function addPage(log, { model: reported, usages = [], at = Date.now() }) {
  const model = modelKey(reported);
  const out = { v: 1, days: { ...(log?.days || {}) }, limits: log?.limits || null };
  const day = utcDay(at), d = { ...(out.days[day] || {}) };
  const m = { requests: 0, input: 0, output: 0, read: 0, write5m: 0, write1h: 0, cost: 0, unpriced: 0, ...(d[model] || {}) };
  const costs = usages.map((u) => costOf(model, u || {}));
  m.pages = (m.pages || 0) + 1;
  if (costs.some((c) => c == null)) m.pagesUnpriced = (m.pagesUnpriced || 0) + 1;
  else m.pageCost = (m.pageCost || 0) + costs.reduce((a, b) => a + b, 0);
  d[model] = m;
  out.days[day] = d;
  return out;
}

/** Totals over a set of days: {requests, input, output, read, write, cost, unpriced, pages, pageCost, pagesPriced, models:[{model,label,...}]} */
export function totals(log, days) {
  const by = new Map();
  for (const day of days) for (const [model, m] of Object.entries(log?.days?.[day] || {})) {
    const t = by.get(model) || { model, label: priceOf(model)?.label || model, requests: 0, input: 0, output: 0, read: 0, write: 0, cost: 0, unpriced: 0, pages: 0, pageCost: 0, pagesPriced: 0 };
    t.requests += m.requests; t.input += m.input; t.output += m.output; t.read += m.read; t.write += m.write5m + m.write1h;
    t.cost += m.cost; t.unpriced += m.unpriced;
    t.pages += m.pages || 0; t.pageCost += m.pageCost || 0; t.pagesPriced += (m.pages || 0) - (m.pagesUnpriced || 0);
    by.set(model, t);
  }
  const models = [...by.values()].sort((a, b) => b.cost - a.cost || b.requests - a.requests);
  const sum = (k) => models.reduce((n, m) => n + m[k], 0);
  return { requests: sum("requests"), input: sum("input"), output: sum("output"), read: sum("read"), write: sum("write"), cost: sum("cost"), unpriced: sum("unpriced"), pages: sum("pages"), pageCost: sum("pageCost"), pagesPriced: sum("pagesPriced"), models };
}

/** Today (UTC) and this calendar month (UTC) so far. */
export function summary(log, at = Date.now()) {
  const today = utcDay(at), month = today.slice(0, 7);
  return {
    today: totals(log, [today]),
    month: totals(log, Object.keys(log?.days || {}).filter((d) => d.startsWith(month))),
    limits: log?.limits && at - log.limits.at < 5 * 60e3 ? log.limits : null, // older headers say nothing about now
  };
}

// No monthly-credit tracking: Anthropic has no way for an app to read a balance, plan or
// promotional credit (the Usage & Cost Admin API reports usage and cost only, needs an Admin
// key, and isn't available to individual Console accounts). A meter fed by this browser's own
// records would overstate what's left whenever the web app or another browser also translates,
// so the panel shows exact spend here and points to the Console's Billing page for the balance.

/** The rate limit in plain words, or "" (headers from the last answer, at most five minutes old). */
export function limitWords(limits, fmtTime = (x) => new Date(x).toLocaleTimeString(langTag(), { hour: "numeric", minute: "2-digit" })) {
  if (!limits) return "";
  const r = limits.requests, i = limits.inputTokens, o = limits.outputTokens;
  const parts = [
    r && t("usage_limit_requests", { left: r.remaining, limit: r.limit }),
    i && t("usage_limit_input", { left: fmtTokens(i.remaining), limit: fmtTokens(i.limit) }),
    o && t("usage_limit_output", { left: fmtTokens(o.remaining), limit: fmtTokens(o.limit) }),
  ].filter(Boolean);
  if (!parts.length) return "";
  const resets = [r?.reset, i?.reset, o?.reset].filter(Boolean).map((x) => Date.parse(x)).filter(Number.isFinite);
  const full = resets.length ? " " + t("usage_limits_full", { time: fmtTime(Math.max(...resets)) }) : "";
  return t("usage_limits", { parts: parts.join(t("usage_list_sep")), time: fmtTime(limits.at) }) + full;
}

// ---------- words ----------

// ---------- formatting ----------
export const fmtTokens = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}k` : String(n));
/** "$0.0042", "$0.12", "$3.40", "$100": small amounts keep two significant digits, so a cheap page doesn't read as $0.00. */
/**
 * What the usage panels show, in words, from this browser's log. Only measured numbers: what
 * Claude's answers said they used, priced with PRICES; nothing about other devices, the balance
 * or a plan (no app can read those).
 * {today, month: {label, cost, sub, tokens}, models: [{label, cost, sub}], limits}
 */
export function usageView(log, at = Date.now()) {
  const { today, month, limits } = summary(log, at);
  const usd = (x) => (x.unpriced && !x.cost ? "—" : `${x.cost ? "≈" : ""}${fmtUsd(x.cost)}`);
  const sub = (x) => (x.pages ? tn("usage_pages", x.pages) : x.requests ? tn("usage_requests", x.requests) : t("usage_nothing_yet"));
  const tokens = (x) => (x.requests ? t("usage_tokens", { requests: tn("usage_requests", x.requests), in: fmtTokens(x.input + x.read + x.write), out: fmtTokens(x.output) }) : t("usage_no_requests"));
  const period = (x, label) => ({ label, cost: usd(x), sub: sub(x), tokens: tokens(x) });
  return {
    today: period(today, t("usage_today")),
    month: period(month, new Date(at).toLocaleDateString(langTag(), { month: "long", timeZone: "UTC" })),
    models: month.models.map((m) => ({
      label: m.label,
      cost: m.unpriced && !m.cost ? t("usage_price_unknown") : `≈${fmtUsd(m.cost)}`,
      // per page only from pages whose every answer was priced; otherwise just what was sent
      sub: m.pagesPriced ? t("usage_per_page", { cost: fmtUsd(m.pageCost / m.pagesPriced), pages: tn("usage_pages", m.pages) }) : m.pages ? tn("usage_pages", m.pages) : tn("usage_requests", m.requests),
      tokens: `${m.label}: ${tokens(m)}`,
    })),
    limits: limitWords(limits),
  };
}

export function fmtUsd(x) {
  if (!x) return "$0";
  if (Number.isInteger(x)) return `$${x}`;
  if (x < 0.01) return `$${x.toPrecision(2)}`;
  return `$${x.toFixed(2)}`;
}
/** When the UTC day starts in the reader's own time, e.g. "7:00 AM". */
export function dayStart() {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())).toLocaleTimeString(langTag(), { hour: "numeric", minute: "2-digit" });
}

/**
 * What a failed Claude call means for the reader, from Anthropic's documented errors:
 * the monthly spend cap or a self-set spend limit, a low credit balance, a rate limit, a bad key.
 * Returns a sentence, or "" when there is nothing to add to the API's own message.
 */
export function explainApiError(status, body = {}) {
  const e = body.error || {}, code = e.details?.error_code || "", msg = String(e.message || "");
  if (status === 429 && code === "enforced_spend_limit_reached") return t("api_err_spend_cap");
  if (status === 429) return t("api_err_rate_limit");
  if (/credit balance/i.test(msg)) return t("api_err_credit");
  if (status === 400 && /spend limit|usage limit/i.test(msg)) return t("api_err_spend_limit");
  if (status === 401) return t("api_err_key");
  if (status === 529) return t("api_err_overloaded");
  return "";
}
