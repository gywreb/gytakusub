// The reading check's scoring (extension/check/score.js), case by case. Its rates on simulated
// readers whose every error is known: bench/check-score.mjs.
import assert from "node:assert/strict";
import { scorePage, summarize, gatesOf, lettersOf, editDistance } from "../extension/check/score.js";

let n = 0;
const test = (name, fn) => { fn(); n++; };

// a 1000 × 1000 page: two bubbles (regions 1 and 2), one line each, and a sound effect over the art
const W = 1000, H = 1000;
const truth = {
  W, H,
  lines: [
    { box: [100, 100, 200, 40], kind: "bubble", text: "あかさたなはまや", letter: 20 },
    { box: [600, 600, 200, 40], kind: "bubble", text: "きしちにひみりゐ", letter: 20 },
  ],
  keep: [{ box: [400, 850, 200, 80], text: "ドン", why: "sfx" }],
};
const slice = { x: 0, y: 0, w: W, h: H, cw: W, ch: H, tagFrom: 1, tagTo: 2 };
const found = {
  regions: [{ id: 1, kind: "bubble", box: { x: 60, y: 60, w: 280, h: 120 } }, { id: 2, kind: "bubble", box: { x: 560, y: 560, w: 280, h: 120 } }],
  lines: [{ x: 100, y: 100, w: 200, h: 40 }, { x: 600, y: 600, w: 200, h: 40 }],
};
const item = (tag, box, source, kind = "bubble") => ({ tag, box, kind, size: "normal", source, text: "Something said." });
const A = (tag = 1, box = [102, 98, 196, 44]) => item(tag, box, "あかさたなはまや");
const B = (tag = 2, box = [598, 603, 205, 37]) => item(tag, box, "きしちにひみりゐ");
const score = (items, extra = {}) => scorePage(truth, [{ slice, found, answer: { items, ...extra } }]);

test("an exact answer: every line returned, nothing wrong", () => {
  const { counts, lines } = score([A(), B()]);
  assert.equal(counts.returned, 2); assert.equal(counts.miss, 0); assert.equal(counts.valid, 1);
  for (const k of ["wrongMark", "noMark", "boxOff", "merge", "split", "asSfx", "invent", "wrongKind", "errors"]) assert.equal(counts[k], 0, k);
  assert.ok(lines[0].iou > 0.8);
});
test("a line missed", () => {
  const { counts, lines } = score([A()]);
  assert.equal(counts.returned, 1); assert.equal(counts.miss, 1); assert.ok(lines[1].miss);
});
test("marks: another region's, and none", () => {
  const { counts, lines } = score([A(2), B(null)]);
  assert.ok(lines[0].wrongMark); assert.ok(lines[1].noMark);
  assert.equal(counts.wrongMark, 1); assert.equal(counts.noMark, 1); assert.equal(counts.returned, 2);
});
test("a box off its lettering: the words name the line, the box lies elsewhere", () => {
  const { counts, lines } = score([A(1, [700, 150, 200, 40]), B()]);
  assert.ok(lines[0].returned); assert.ok(lines[0].boxOff); assert.equal(counts.boxOff, 1);
});
test("two lines given as one: both returned, merged", () => {
  const two = truth.lines.map((l) => ({ ...l }));
  two[1].box = [100, 150, 200, 40]; // the second line under the first, in the same bubble
  const t2 = { ...truth, lines: two };
  const { counts } = scorePage(t2, [{ slice, found, answer: { items: [item(1, [100, 100, 200, 90], "あかさたなはまや きしちにひみりゐ")] } }]);
  assert.equal(counts.returned, 2); assert.equal(counts.merge, 2); assert.equal(counts.split, 0);
});
test("one line given as two: returned, split", () => {
  const { counts, lines } = score([item(1, [100, 100, 100, 40], "あかさた"), item(1, [200, 100, 100, 40], "なはまや"), B()]);
  assert.ok(lines[0].split); assert.equal(counts.returned, 2); assert.equal(counts.invent, 0);
});
test("dialogue labelled a sound effect, outside a bubble: left as drawn, not returned", () => {
  const t3 = { ...truth, lines: [{ ...truth.lines[0], box: [100, 400, 200, 40], kind: "narration" }, truth.lines[1]] };
  const { counts, lines } = scorePage(t3, [{ slice, found, answer: { items: [item(null, [100, 400, 200, 40], "あかさたなはまや", "sfx"), B()] } }]);
  assert.ok(lines[0].asSfx); assert.equal(lines[0].returned, false); assert.equal(counts.returned, 1);
});
test("in a bubble, the engine repairs it: returned", () => {
  const { counts } = score([item(1, [102, 98, 196, 44], "あかさたなはまや", "sfx"), B()]);
  assert.equal(counts.returned, 2); assert.equal(counts.asSfx, 0);
});
test("a line invented on the art, and a sound effect translated", () => {
  const { counts, items } = score([A(), B(), item(null, [100, 700, 150, 30], "なにもない"), item(null, [420, 860, 160, 60], "ドン")]);
  assert.equal(counts.invent, 1); assert.equal(counts.sfxTranslated, 1); assert.ok(items[2].invent); assert.ok(items[3].sfxTranslated);
});
test("a sound effect labelled one is not counted", () => {
  const { counts } = score([A(), B(), item(null, [420, 860, 160, 60], "ドン", "sfx")]);
  assert.equal(counts.invent, 0); assert.equal(counts.sfxTranslated, 0);
});
test("transcription errors, in letters", () => {
  const { counts, lines } = score([item(1, [102, 98, 196, 44], "あかさたなはまや"), item(2, [598, 603, 205, 37], "きしちにひみ")]);
  assert.equal(lines[0].errors, 0); assert.equal(lines[1].errors, 2); assert.equal(counts.chars, 16); assert.equal(counts.errors, 2);
});
test("two lines with the same words: each item takes the one it lies on", () => {
  const same = { ...truth, lines: truth.lines.map((l) => ({ ...l, text: "HA" })) };
  const { counts } = scorePage(same, [{ slice, found, answer: { items: [item(2, [598, 603, 205, 37], "HA"), item(1, [102, 98, 196, 44], "HA")] } }]);
  assert.equal(counts.returned, 2); assert.equal(counts.split, 0); assert.equal(counts.miss, 0); assert.equal(counts.boxOff, 0);
});
test("a reading wrong in every letter still carries the line its box lies on", () => {
  const { counts, lines } = score([A(), item(2, [598, 603, 205, 37], "xyz")]);
  assert.ok(lines[1].returned); assert.equal(lines[1].errors, 8); assert.equal(counts.invent, 0);
});
test("boxes written another way: read that way, counted", () => {
  const grid = (b) => [b[1], b[0], b[1] + b[3], b[0] + b[2]].map((v) => Math.round(v));
  const { counts, answers } = score([A(1, grid([102, 98, 196, 44])), B(2, grid([598, 603, 205, 37]))]);
  assert.equal(answers[0].way, "px-yx-corners"); assert.equal(counts.otherWay, 1); assert.equal(counts.returned, 2); assert.equal(counts.boxOff, 0);
});
test("no answer: not valid, every line missed", () => {
  const { counts } = scorePage(truth, [{ slice, found, answer: null, error: "Claude declined to translate this page (refusal)" }]);
  assert.equal(counts.valid, 0); assert.equal(counts.answers, 1); assert.equal(counts.miss, 2);
});
test("summary rates and the gates", () => {
  const s = summarize([score([A(), B()]), score([A(2), B()])]);
  assert.equal(s.valid, 1); assert.equal(s.returned, 1); assert.equal(s.wrongMark, 0.25);
  const g = gatesOf(s);
  assert.deepEqual(g.map((x) => [x.key, x.pass]), [["valid", true], ["returned", true], ["wrongMark", false]]);
});
test("letters and edit distance", () => {
  assert.deepEqual(lettersOf("¡Ahí  ESTÁS!\n…"), [..."ahíestás"]);
  assert.equal(editDistance([..."kitten"], [..."sitting"]), 3);
});
console.log(`check-score: ${n} tests passed`);
