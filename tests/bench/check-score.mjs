// Checks the reading check's scoring (extension/check/score.js) against readers whose every error
// is known: the bench's simulated readers (bench/reader.mjs) answer generated pages, record what
// they did wrong with each line, and the scores must find it. Per error: what the readers did (the
// truth) beside what the scores counted.
//   node bench/check-score.mjs [first seed] [count] [--set dir/reading-1]
// The pages are the check set's kind (bench/check-set.mjs optsFor), on seeds 0–9999 (looked at); with
// --set, the pages of a drawn check set as the app gets them (its JPEG files and set.json), from the
// first seed on.
import path from "node:path";
process.chdir(path.dirname(new URL(import.meta.url).pathname) + "/..");
const { analyzePage } = await import("../cv-node.mjs");
const { makePage, englishFor, rng } = await import("./synth.mjs");
const { readAnswer, READERS } = await import("./reader.mjs");
const { parseAnswer } = await import("../../extension/engine/contract.js");
const { scorePage, summarize } = await import("../../extension/check/score.js");
const { sizeLabel } = await import("./labels.mjs");

const argv = process.argv.slice(2), at = argv.indexOf("--set"), setDir = at >= 0 ? argv.splice(at, 2)[1] : null;
const [first = 3000, count = 40] = argv.map(Number);
const fs = await import("node:fs"), { loadImage, createCanvas } = await import("canvas");
const drawn = setDir ? JSON.parse(fs.readFileSync(path.join(setDir, "set.json"), "utf8")) : null;
const optsFor = (seed) => [{}, { readers: true }, { webtoon: true, printed: true }][seed % 3];
const inBox = (b, x, y) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;
const profiles = { exact: {}, strong: READERS.strong, weak: READERS.weak };
const scores = Object.fromEntries(Object.keys(profiles).map((k) => [k, []]));
const truthCounts = Object.fromEntries(Object.keys(profiles).map((k) => [k, { lines: 0 }]));

for (let seed = first; seed < first + count; seed++) {
  const pg = makePage(seed, optsFor(seed)), { W, H } = pg, r = rng(seed + 99), labelRnd = rng(seed * 7919 + 17);
  let pixels = new ImageData(new Uint8ClampedArray(pg.input.data), W, H), setPage = null;
  if (drawn) { // the page as the app gets it: its JPEG, and its answer from set.json
    setPage = drawn.pages.find((p) => p.seed === seed);
    if (!setPage) continue;
    const img = await loadImage(fs.readFileSync(path.join(setDir, setPage.file))), c = createCanvas(W, H), x = c.getContext("2d");
    x.drawImage(img, 0, 0); pixels = new ImageData(new Uint8ClampedArray(x.getImageData(0, 0, W, H).data), W, H);
  }
  const an = await analyzePage(pixels);
  const regionAt = (b) => { const cx = b.x + b.w / 2, cy = b.y + b.h / 2; let best = null; for (const q of an.regions) if (inBox(q.box, cx, cy) && (!best || q.box.w * q.box.h < best.box.w * best.box.h)) best = q; return best; };
  const sizes0 = pg.blocks.map((b) => b.letter).sort((a, b) => a - b), median = sizes0[sizes0.length >> 1] || 1;
  // the exact answer, as the bench's (synth-run.mjs): every line, its region's mark, its box moved a little
  const items = pg.blocks.map((b) => {
    const big = r() < 0.1 ? 0.4 : 0.15, j = (v) => (r() * 2 - 1) * big * v;
    const bx = { x: b.box.x + j(b.box.w), y: b.box.y + j(b.box.h), w: b.box.w * (1 + j(1)), h: b.box.h * (1 + j(1)) };
    const reg = regionAt(b.box);
    return { tag: reg ? reg.id : null, box: [bx.x / W, bx.y / H, bx.w / W, bx.h / H].map((v) => Math.max(0, Math.min(1, v))), text: englishFor(b, r), source: b.text, size: sizeLabel(b.letter / median, labelRnd), kind: b.kind === "free" ? "sign" : b.kind };
  });
  const ids = an.regions.map((q) => q.id);
  const slice = { x: 0, y: 0, w: W, h: H, cw: W, ch: H, tagFrom: ids.length ? Math.min(...ids) : 1, tagTo: ids.length ? Math.max(...ids) : 0 };
  const found = { regions: an.regions.map((q) => ({ id: q.id, kind: q.kind, box: q.box })), lines: (an.lines || []).map((l) => ({ x: l.x, y: l.y, w: l.w, h: l.h })) };
  const truth = setPage || {
    W, H,
    lines: pg.blocks.map((b) => ({ box: [b.box.x, b.box.y, b.box.w, b.box.h], kind: b.kind, text: b.text, letter: b.letter })),
    keep: [...pg.kept.map((k) => ({ box: [k.box.x, k.box.y, k.box.w, k.box.h], text: k.text, why: "marks" })), ...pg.sfx.map((s) => ({ box: [s.box.x, s.box.y, s.box.w, s.box.h], text: s.text, why: "sfx" }))],
  };
  for (const [name, profile] of Object.entries(profiles)) {
    const raw = readAnswer(items, an.regions, profile, seed * 104729 + 11, W, H);
    let answerItems = raw.items, cut = null;
    if (raw.cut != null) {
      const text = JSON.stringify({ items: raw.items, terms: [] }), part = text.slice(0, Math.floor(raw.cut * text.length));
      try { answerItems = parseAnswer(part).items; } catch { answerItems = []; }
      cut = answerItems.length;
    }
    scores[name].push(scorePage(truth, [{ slice, found, answer: { items: answerItems, ...(cut != null ? { cut } : {}) } }]));
    // what the reader did, line by line (a cut answer loses the lines after the cut: misses)
    const tc = truthCounts[name];
    tc.lines += items.length; tc.answers = (tc.answers || 0) + 1;
    if (raw.cut != null) tc.cut = (tc.cut || 0) + 1;
    if (raw.convention) tc.otherWay = (tc.otherWay || 0) + 1;
    const keptLines = new Set(raw.carry.slice(0, answerItems.length).flat());
    for (const [i, errs] of raw.errs.entries()) {
      if (!errs.includes("miss") && !keptLines.has(i)) { tc.lostToCut = (tc.lostToCut || 0) + 1; continue; }
      // as the line ends up: a mark taken away after a wrong one is no mark; a line labelled a sound
      // effect is left as drawn, its mark and box no longer the engine's (unless the engine repairs it)
      for (const e of errs) {
        if (e === "merge" || (e === "wrongMark" && errs.includes("noMark"))) continue;
        if (errs.includes("asSfx") && ["wrongMark", "noMark", "boxOff"].includes(e)) continue;
        tc[e] = (tc[e] || 0) + 1;
      }
    }
    // merged: every line of an answer item that carries two or more (the reader marks only the second)
    for (const c of raw.carry.slice(0, answerItems.length)) if (c.length > 1) tc.merge = (tc.merge || 0) + c.length;
  }
}

const pct = (v) => (v == null ? "  –  " : `${(100 * v).toFixed(1)}%`.padStart(6));
console.log(`${count} pages (seeds ${first}–${first + count - 1})\n`);
for (const name of Object.keys(profiles)) {
  const s = summarize(scores[name]), t = truthCounts[name], c = s.counts;
  const did = (k) => (t[k] || 0) / t.lines;
  console.log(`${name}: ${c.lines} lines, ${c.items} items kept, ${c.valid}/${c.answers} valid answers`);
  const rows = [
    ["missed (as drawn, or lost to a cut)", did("miss") + did("lostToCut"), s.miss],
    ["labelled a sound effect (before repair)", did("asSfx"), s.asSfx],
    ["wrong mark", (t.wrongMark || 0) / t.lines, (c.wrongMark || 0) / c.lines],
    ["no mark", (t.noMark || 0) / t.lines, (c.noMark || 0) / c.lines],
    ["box off its lettering", (t.boxOff || 0) / t.lines, (c.boxOff || 0) / c.lines],
    ["merged", did("merge"), s.merge],
    ["split", did("split"), s.split],
    ["given twice", did("twice"), (c.twice || 0) / c.lines],
    ["answers cut off", (t.cut || 0) / t.answers, s.cut],
    ["answers with boxes another way", (t.otherWay || 0) / t.answers, s.otherWay],
  ];
  for (const [what, truth, scored] of rows) console.log(`  ${what.padEnd(42)} did ${pct(truth)}   scored ${pct(scored)}`);
  console.log(`  ${"returned (after repair)".padEnd(42)}            scored ${pct(s.returned)}`);
  console.log(`  ${"invented / sfx translated (of items)".padEnd(42)}            scored ${pct(s.invent)} / ${pct(s.sfxTranslated)}`);
  console.log(`  ${"wrong kind (bubble or not)".padEnd(42)}            scored ${pct(s.wrongKind)}`);
  console.log(`  ${"transcription errors / mean IoU".padEnd(42)}            scored ${pct(s.cer)} / ${s.iou?.toFixed(2)}\n`);
}
