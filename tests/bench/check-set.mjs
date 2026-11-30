// The reading check's pages (5.0, ADR 0033): generated pages (bench/synth.mjs) drawn once, as JPEG,
// with each page's exact answer in set.json, for the app's "Check this model" to send to a model and
// score its answers against. They live on a branch of their own (check-sets/<name>), and the app
// fetches them at a pinned commit (extension/check/sets.js), so every run of every model reads the
// same pages. Drawn again from the same seeds, the files come out the same.
//   node bench/check-set.mjs <dir> [--name reading-1] [--first 10000] [--count 150] [--max 20]
// (--max N: stop after drawing N pages, as the generator holds on to memory; run again to go on. Each
// page's answer waits in <dir>/<name>.parts/ until every page is drawn, then set.json is written.)
// Seeds 10000–10149 (reading-1): looked at (models' answers on them are read to build the adapters).
// A held-out set for the 5.0.0 gate takes seeds from 110000 on and is only ever counted.
// A third of the pages are plain; a third carry the bubble shapes from the owner's chapters
// (opts.readers); a third the webtoon's dark bubbles and coloured lettering and text printed on
// objects (opts.webtoon, opts.printed).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createCanvas } from "canvas";
import { makePage } from "./synth.mjs";

const argv = process.argv.slice(2), opt = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv.splice(i, 2)[1] : d; };
const name = opt("--name", "reading-1"), first = +opt("--first", 10000), count = +opt("--count", 150), most = +opt("--max", 0);
const [dir] = argv;
if (!dir) throw new Error("usage: node bench/check-set.mjs <dir> [--name reading-1] [--first 10000] [--count 150]");
const out = path.join(dir, name), parts = path.join(dir, `${name}.parts`);
fs.mkdirSync(out, { recursive: true }); fs.mkdirSync(parts, { recursive: true });

export const optsFor = (seed) => [{}, { readers: true }, { webtoon: true, printed: true }][seed % 3];
const r1 = (v) => Math.round(v * 10) / 10;
const box = (b) => [r1(b.x), r1(b.y), r1(b.w), r1(b.h)];

let drawn = 0;
for (let seed = first; seed < first + count; seed++) {
  const part = path.join(parts, `p${seed}.json`);
  if (fs.existsSync(part)) continue;
  if (most && drawn >= most) break;
  drawn++;
  const opts = optsFor(seed), pg = makePage(seed, opts);
  const c = createCanvas(pg.W, pg.H);
  c.getContext("2d").putImageData(pg.input, 0, 0);
  const jpeg = c.toBuffer("image/jpeg", { quality: 0.9, chromaSubsampling: false });
  const file = `p${seed}.jpg`;
  fs.writeFileSync(path.join(out, file), jpeg);
  fs.writeFileSync(part, JSON.stringify({
    id: `p${seed}`, seed, opts, file, sha256: crypto.createHash("sha256").update(jpeg).digest("hex"),
    W: pg.W, H: pg.H, script: pg.script,
    // the lines to translate: where, what kind, and their words as drawn
    lines: pg.blocks.map((b) => ({ box: box(b.box), kind: b.kind, text: b.text, letter: r1(b.letter), vertical: !!b.vertical, bubble: b.bubble, ...(b.shape ? { shape: b.shape } : {}) })),
    // lettering that stays as drawn: a line of only marks ("……", "!?"), and sound effects over the art
    keep: [...pg.kept.map((k) => ({ box: box(k.box), text: k.text, why: "marks" })), ...pg.sfx.map((s) => ({ box: box(s.box), text: s.text, why: "sfx" }))],
  }));
}
const pages = [];
for (let seed = first; seed < first + count; seed++) {
  const part = path.join(parts, `p${seed}.json`);
  if (!fs.existsSync(part)) { console.log(`${name}: ${seed - first} of ${count} pages drawn; run again to go on`); process.exit(0); }
  pages.push(JSON.parse(fs.readFileSync(part, "utf8")));
}
const bytes = pages.reduce((n, p) => n + fs.statSync(path.join(out, p.file)).size, 0);
const set = { name, format: 1, first, count, pages };
fs.writeFileSync(path.join(out, "set.json"), JSON.stringify(set));
const lines = pages.reduce((n, p) => n + p.lines.length, 0);
console.log(`${name}: ${pages.length} pages, ${lines} lines, ${(bytes / 1e6).toFixed(1)} MB of images → ${out}`);
