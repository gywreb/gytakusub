// Light lettering in colour (4.1, ADR 0031): light ink is judged by a pixel's brightest channel,
// dark ink and surfaces by grey.
//  - detect.js brightest: max(R, G, B); equal to the grey on a grey page
//  - analyze.js: red lettering in a dark bubble is light ink, so the line is read as light on dark
//    and its letters are in the ink mask (by grey it wasn't light ink)
//  - erase.js: the red letters are erased; white lettering in the same bubble as before
//   node colour-ink.test.mjs
import assert from "node:assert/strict";
import { createCanvas } from "canvas";
import { cv, analyzePage } from "./cv-node.mjs";
import { brightest } from "../extension/engine/detect.js";
import { layout } from "../extension/engine/layout.js";
import { erase } from "../extension/engine/erase.js";
import { ANALYZE } from "../extension/engine/tuning.js";
import { loadLettering } from "./lettering-setup.mjs";

loadLettering();
let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log("ok -", name); };

const W = 900, H = 600;
// a dark bubble, near black to a deep purple, lettered in `letters`, on a white page
const page = (letters) => {
  const c = createCanvas(W, H), x = c.getContext("2d");
  x.fillStyle = "#fff"; x.fillRect(0, 0, W, H);
  const g = x.createRadialGradient(450, 330, 20, 450, 300, 230); g.addColorStop(0, "#0b0506"); g.addColorStop(1, "#5b0f6e");
  x.beginPath(); x.ellipse(450, 300, 230, 120, 0, 0, Math.PI * 2); x.fillStyle = g; x.fill();
  x.lineWidth = 3; x.strokeStyle = "#e0141c"; x.stroke();
  x.fillStyle = letters; x.font = "bold 40px 'Gytakusub Comic'"; x.fillText("WE LEAVE AT DAWN", 285, 315);
  return x.getImageData(0, 0, W, H);
};
// the letters' pixels: where the page differs from the same page without them
const lettersOf = (img) => {
  const c = createCanvas(W, H), x = c.getContext("2d");
  const g = x.createRadialGradient(450, 330, 20, 450, 300, 230); g.addColorStop(0, "#0b0506"); g.addColorStop(1, "#5b0f6e");
  x.fillStyle = "#fff"; x.fillRect(0, 0, W, H); x.beginPath(); x.ellipse(450, 300, 230, 120, 0, 0, Math.PI * 2); x.fillStyle = g; x.fill(); x.lineWidth = 3; x.strokeStyle = "#e0141c"; x.stroke();
  const bare = x.getImageData(0, 0, W, H).data, out = [];
  for (let q = 0; q < W * H; q++) if (Math.abs(img.data[q * 4] - bare[q * 4]) + Math.abs(img.data[q * 4 + 1] - bare[q * 4 + 1]) > 120) out.push(q);
  return out;
};

await test("brightest is max(R, G, B), and the grey itself on a grey page", () => {
  const img = new ImageData(new Uint8ClampedArray([233, 40, 40, 255, 10, 200, 30, 255, 7, 7, 7, 255, 128, 128, 128, 255]), 4, 1);
  const m = brightest(cv, img);
  assert.deepEqual([...m.data], [233, 200, 7, 128]);
  m.delete();
});

await test("red lettering (grey 106, under inkLight) in a dark bubble is light ink: the line is light on dark, and erased", async () => {
  const img = page("#ff2a2a"), letters = lettersOf(img);
  // what grey alone made of it: not light lettering (drawn on the generated pages it is (233, 40, 40), grey 98)
  const red = 0.299 * 0xff + 0.587 * 0x2a + 0.114 * 0x2a;
  assert.ok(red < ANALYZE.inkLight, `grey ${red.toFixed(0)}`);
  const an = await analyzePage(img);
  const at = an.regions.find((q) => q.box.x <= 450 && 450 < q.box.x + q.box.w && q.box.y <= 300 && 300 < q.box.y + q.box.h);
  assert.ok(at, "a region over the lettering");
  assert.equal(at.dark, true, "light lettering on a dark ground");
  const { regionIds } = layout(an, [{ tag: at.id, box: [280 / W, 270 / H, 340 / W, 60 / H], text: "On part à l'aube", size: "normal", kind: "bubble" }]);
  const er = erase(cv, img, an, regionIds, { keepMask: true, outline: 0.3 });
  const hit = letters.filter((q) => er.mask.data[q]).length;
  er.mask.delete(); er.surface.delete(); an.dispose();
  assert.ok(letters.length > 500 && hit > 0.97 * letters.length, `${hit} of ${letters.length} letter pixels erased`);
});

await test("white lettering in the same bubble is erased as before", async () => {
  const img = page("#fff"), letters = lettersOf(img);
  const an = await analyzePage(img);
  const at = an.regions.find((q) => q.box.x <= 450 && 450 < q.box.x + q.box.w && q.box.y <= 300 && 300 < q.box.y + q.box.h);
  assert.ok(at && at.dark, "a dark region over the lettering");
  const { regionIds } = layout(an, [{ tag: at.id, box: [280 / W, 270 / H, 340 / W, 60 / H], text: "On part à l'aube", size: "normal", kind: "bubble" }]);
  const er = erase(cv, img, an, regionIds, { keepMask: true, outline: 0.3 });
  const hit = letters.filter((q) => er.mask.data[q]).length;
  er.mask.delete(); er.surface.delete(); an.dispose();
  assert.ok(hit > 0.97 * letters.length, `${hit} of ${letters.length} letter pixels erased`);
});

console.log(`\n${passed} passed`);
