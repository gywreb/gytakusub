// The reading check's scores (5.0, ADR 0033): a model's answers on generated pages whose every line
// is known, scored line by line. Pure: no engine, no network; the app, the bench and the tests run
// it alike. The answer is first checked and repaired as the engine does (engine/contract.js
// checkAnswer), so "returned" counts the lines the engine gets, after repair.
//
// A page's truth (bench/check-set.mjs): {W, H, lines: [{box: [x, y, w, h], kind, text, letter}],
// keep: [{box, text, why: "marks" | "sfx"}]}, boxes in page pixels. Each answered slice: {slice
// (x, y, w, h, cw, ch, tagFrom, tagTo), found: {regions: [{id, kind, box}], lines}, answer: {items,
// cut?} | null, error?}, as the app recorded it.
//
// How an answer's item is matched to the page's lines: by its words (each line's words are drawn
// at random, so they name it) where its box is near the line, and by its words alone where they are
// unmistakable (a box off its lettering). An item holding whole lines next to each other is a merge;
// two items holding one line, a split. An item whose words name no line but whose box lies on one no
// other item names carries it too (a reading wrong in every letter).
import { checkAnswer, CONTRACT_WAY } from "../engine/contract.js";
// (an answer's boxes are read the way its reader was asked to write them: `answer.boxes`, readSlice's)

/** A line's letters for matching: NFKC, case folded, without spaces or punctuation. */
export const lettersOf = (s) => [...String(s ?? "").normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{S}]/gu, "")];

function lcs(a, b) {
  if (!a.length || !b.length) return 0;
  let prev = new Uint16Array(b.length + 1), cur = new Uint16Array(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    [prev, cur] = [cur, prev];
  }
  return prev[b.length];
}

/** Characters to change to turn `a` into `b` (insertions, deletions, substitutions). */
export function editDistance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

const area = (b) => Math.max(0, b[2]) * Math.max(0, b[3]);
const overlap = (a, b) => Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
const iou = (a, b) => { const i = overlap(a, b); return i / Math.max(1e-9, area(a) + area(b) - i); };
const within = (b, x, y, g = 0) => x >= b[0] - g && y >= b[1] - g && x <= b[0] + b[2] + g && y <= b[1] + b[3] + g;
const centre = (b) => [b[0] + b[2] / 2, b[1] + b[3] / 2];
/** The box lies on the line: it holds half the line's box, or its centre is on it. */
const onLine = (box, line) => !!box && (overlap(box, line) >= 0.5 * area(line) || within(line, ...centre(box)));
const BUBBLE = (k) => k === "bubble";

/**
 * One page's answers, scored.
 * @returns {{lines: object[], items: object[], answers: object[], counts: object}} per line, per item
 *   and per answer what happened (kept in the results file), and the page's counts (summarize() adds them)
 */
export function scorePage(truth, slices) {
  const { W, H } = truth;
  const answers = [], items = [], regions = [];
  for (const [si, rec] of slices.entries()) {
    const s = rec.slice, sx = s.w / s.cw, sy = s.h / s.ch;
    for (const r of rec.found?.regions || []) regions.push({ id: r.id, kind: r.kind, box: [s.x + r.box.x * sx, s.y + r.box.y * sy, r.box.w * sx, r.box.h * sy] });
    if (!rec.answer) { answers.push({ slice: si, valid: false, error: rec.error || "no answer" }); continue; }
    const dropped = [];
    const asked = rec.answer.boxes || CONTRACT_WAY;
    const c = checkAnswer(rec.answer.items, s, W, H, rec.found || null, dropped, asked);
    answers.push({
      slice: si, valid: true, cut: rec.answer.cut != null, way: c.way, ...(asked !== CONTRACT_WAY ? { asked } : {}), given: Array.isArray(rec.answer.items) ? rec.answer.items.length : 0,
      twice: c.problems.filter((p) => p.what === "the same line twice").length,
    });
    const px = (b) => (b ? [b[0] * W, b[1] * H, b[2] * W, b[3] * H] : null);
    for (const it of c.items) items.push({ slice: si, kept: true, tag: it.tag, box: px(it.box), kind: it.kind, source: it.source, text: it.text });
    for (const it of dropped) items.push({ slice: si, kept: false, tag: it.tag, box: px(it.box), kind: it.kind, source: it.source, text: it.text });
  }

  // each line's mark as the engine stamped it: the smallest region its centre lies in
  const lines = truth.lines.map((l) => {
    const [x, y] = centre(l.box);
    let best = null;
    for (const r of regions) if (within(r.box, x, y) && (!best || area(r.box) < area(best.box))) best = r;
    return { ...l, letters: lettersOf(l.text), mark: best ? best.id : null };
  });
  const letters = items.map((it) => lettersOf(it.source));
  // near: the item's box touches the line's box grown by a letter and a half (any box, if it has none)
  const near = (it, l) => !it.box || overlap(it.box, [l.box[0] - 1.5 * (l.letter || 0), l.box[1] - 1.5 * (l.letter || 0), l.box[2] + 3 * (l.letter || 0), l.box[3] + 3 * (l.letter || 0)]) > 0;
  const common = items.map((_, k) => lines.map((l) => lcs(l.letters, letters[k])));
  const cover = (k, i) => (lines[i].letters.length ? common[k][i] / lines[i].letters.length : 0);
  const prec = (k, i) => (letters[k].length ? common[k][i] / letters[k].length : 0);
  const carries = items.map(() => lines.map(() => false));
  for (const [k, it] of items.entries()) {
    const nearLines = lines.map((l, i) => i).filter((i) => near(it, lines[i]));
    // a merge: whole lines near each other, which together read the item clearly better than any
    // one of them does (a short line's letters can turn up inside a longer one by chance)
    const whole = nearLines.filter((i) => cover(k, i) >= 0.6);
    if (whole.length > 1) {
      const bestOne = whole.reduce((a, i) => (common[k][i] > common[k][a] ? i : a), whole[0]), one = common[k][bestOne];
      const joined = whole.flatMap((i) => lines[i].letters), extra = joined.length - lines[bestOne].letters.length;
      const both = Math.max(lcs(joined, letters[k]), lcs([...whole].reverse().flatMap((i) => lines[i].letters), letters[k]));
      // the item holds the other lines' letters too, beyond what the best line explains
      if (both >= 0.8 * letters[k].length && both - one >= Math.max(1, 0.5 * extra)) { for (const i of whole) carries[k][i] = true; continue; }
    }
    // one line read, with errors: half its letters and half the item's; a line near it first, then
    // one far off whose words it gives unmistakably (a box off its lettering). Two lines with the
    // same words ("HA"): the near one, then the closer.
    let best = -1, f = 0, d = Infinity;
    const dist = (i) => (it.box ? Math.hypot(...centre(it.box).map((v, j) => v - centre(lines[i].box)[j])) : 0);
    for (const nearOnly of [true, false]) {
      for (const [i] of lines.entries()) {
        const c = cover(k, i), p = prec(k, i), isNear = nearLines.includes(i);
        if (c < 0.5 || p < 0.5 || isNear !== nearOnly || (!isNear && (c < 0.8 || p < 0.8))) continue;
        const g = (2 * c * p) / (c + p), e = dist(i);
        if (g > f + 1e-9 || (Math.abs(g - f) <= 1e-9 && e < d)) { f = g; best = i; d = e; }
      }
      if (best >= 0) break;
    }
    if (best >= 0) { carries[k][best] = true; continue; }
    // a piece of one line near it (a split): most of the item's letters are that line's
    for (const i of nearLines) if (prec(k, i) >= 0.7 && cover(k, i) >= 0.2) { carries[k][i] = true; break; }
  }
  // a reading wrong in every letter: the box on a line no item's words name, the item naming none
  const named = lines.map((_, i) => items.some((_, k) => carries[k][i]));
  for (const [k, it] of items.entries()) {
    if (carries[k].some(Boolean)) continue;
    const i = lines.findIndex((l, j) => !named[j] && onLine(it.box, l.box));
    if (i >= 0) { carries[k][i] = true; named[i] = true; }
  }
  const carriers = lines.map((_, i) => items.map((_, k) => k).filter((k) => carries[k][i]));
  const carried = items.map((_, k) => lines.map((_, i) => i).filter((i) => carries[k][i]));

  const lineOut = lines.map((l, i) => {
    const all = carriers[i], kept = all.filter((k) => items[k].kept);
    const o = { returned: kept.length > 0 };
    if (!all.length) { o.miss = true; return o; }
    if (!kept.length) { o.asSfx = true; return o; } // only lines left as drawn carry it
    const k = kept[0], it = items[k];
    if (kept.length > 1) o.split = true;
    if (carried[k].length > 1) o.merge = true;
    if (l.mark != null && it.tag == null) o.noMark = true;
    else if (it.tag != null && it.tag !== l.mark) o.wrongMark = true;
    if (!it.box) o.noBox = true;
    else if (!onLine(it.box, l.box) && overlap(it.box, l.box) === 0 && !within(l.box, ...centre(it.box), l.letter || 0)) o.boxOff = true;
    else if (kept.length === 1 && carried[k].length === 1) o.iou = +iou(it.box, l.box).toFixed(3);
    if (BUBBLE(l.kind) !== BUBBLE(it.kind)) o.wrongKind = true;
    if (kept.length === 1 && carried[k].length === 1 && l.letters.length) { o.errors = editDistance(l.letters, letters[k]); o.chars = l.letters.length; }
    return o;
  });
  const itemOut = items.map((it, k) => {
    const o = { kept: it.kept, lines: carried[k] };
    if (!carried[k].length && it.kept) {
      const keep = (truth.keep || []).find((q) => it.box && (onLine(it.box, q.box) || overlap(it.box, q.box) >= 0.3 * area(it.box)));
      if (keep) { if (keep.why === "sfx") o.sfxTranslated = true; }
      else o.invent = true;
    }
    return o;
  });

  const n = (f) => lineOut.filter(f).length;
  const counts = {
    pages: 1, lines: lines.length, answers: answers.length,
    valid: answers.filter((a) => a.valid).length, cut: answers.filter((a) => a.cut).length,
    otherWay: answers.filter((a) => a.valid && a.way !== (a.asked || CONTRACT_WAY)).length, twice: answers.reduce((s, a) => s + (a.twice || 0), 0),
    items: items.filter((it) => it.kept).length,
    returned: n((o) => o.returned), miss: n((o) => o.miss), asSfx: n((o) => o.asSfx), split: n((o) => o.split), merge: n((o) => o.merge),
    wrongMark: n((o) => o.wrongMark), noMark: n((o) => o.noMark), boxOff: n((o) => o.boxOff), noBox: n((o) => o.noBox), wrongKind: n((o) => o.wrongKind),
    invent: itemOut.filter((o) => o.invent).length, sfxTranslated: itemOut.filter((o) => o.sfxTranslated).length,
    errors: lineOut.reduce((s, o) => s + (o.errors || 0), 0), chars: lineOut.reduce((s, o) => s + (o.chars || 0), 0),
    iouSum: lineOut.reduce((s, o) => s + (o.iou ?? 0), 0), iouN: n((o) => o.iou != null),
  };
  return { lines: lineOut, items: itemOut, answers, counts };
}

/** Pages' counts added up, and the rates the check reports (shares, 0–1). */
export function summarize(pageScores) {
  const c = {};
  for (const p of pageScores) for (const [k, v] of Object.entries(p.counts || p)) c[k] = (c[k] || 0) + v;
  const of = (a, b) => (b ? a / b : null);
  return {
    counts: c,
    valid: of(c.valid, c.answers), cut: of(c.cut, c.valid), otherWay: of(c.otherWay, c.valid),
    returned: of(c.returned, c.lines), miss: of(c.miss, c.lines), asSfx: of(c.asSfx, c.lines), split: of(c.split, c.lines), merge: of(c.merge, c.lines),
    wrongMark: of(c.wrongMark, c.returned), noMark: of(c.noMark, c.returned), boxOff: of(c.boxOff, c.returned), wrongKind: of(c.wrongKind, c.returned),
    invent: of(c.invent, c.items), sfxTranslated: of(c.sfxTranslated, c.items), twice: of(c.twice, c.items + c.twice),
    cer: of(c.errors, c.chars), iou: of(c.iouSum, c.iouN),
  };
}

// The gates every model must pass (the roadmap's): the rest are compared with Claude Haiku's.
export const GATES = [
  { key: "valid", at: "least", limit: 0.99 },
  { key: "returned", at: "least", limit: 0.98 },
  { key: "wrongMark", at: "most", limit: 0.02 },
];
export const gatesOf = (summary) => GATES.map((g) => {
  const v = summary[g.key];
  return { ...g, value: v, pass: v == null ? null : g.at === "least" ? v >= g.limit : v <= g.limit };
});
