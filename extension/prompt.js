// Gytakusub – what every reader is asked, and how its answer is read (extension background + web
// app). The model call itself is the reader's (readers/index.js). ES module.
import { LEFT_AS_DRAWN, normalizeItems, sliceGeometry, wordsOf, parseAnswer, CONTRACT_WAY } from "./engine/contract.js";

// The model-answer contract lives in the engine (engine/contract.js); kept here for callers.
export { LEFT_AS_DRAWN, normalizeItems, sliceGeometry, wordsOf, parseAnswer };

/**
 * What a reader is asked about one slice. `boxes`: the way it is asked to write its boxes. The
 * contract's ([x, y, w, h] in pixels of the image), or Gemini's own ("grid-yx-corners": [y_min,
 * x_min, y_max, x_max] on a 0–1000 grid, the way its documentation says it gives boxes).
 */
export function buildPrompt(settings, ctx, slice, boxes = CONTRACT_WAY) {
  const glossary = settings.glossary.trim();
  const terms = ctx.terms.length
    ? ctx.terms.map((t) => `${t.source} = ${t.translation}`).join("\n")
    : "(none yet)";
  const recent = settings.useContext && ctx.recent.length
    ? `\nRecent dialogue from the previous pages of this chapter, oldest first (use it for continuity: who is speaking to whom, tone, and what pronouns refer to):\n${ctx.recent.map((l) => "- " + l).join("\n")}\n`
    : "";
  const hasTags = slice.tagTo >= slice.tagFrom;
  const tagLine = hasTags
    ? `Text regions (speech bubbles, captions, and some loose lettering) are stamped with a small red circle containing a number (${slice.tagFrom}–${slice.tagTo}), placed at the region's top-left corner. Ignore the stamps when reading the text. A stamp may occasionally sit on artwork that is not text: return nothing for it — never invent text for a stamp.`
    : `No regions are stamped on this image.`;
  const grid = boxes === "grid-yx-corners";
  const frame = grid
    ? `Give every box on a 0–1000 grid of this image: 0 is the top or left edge, 1000 the bottom or right edge, whatever the image's size. The origin (0,0) is the top-left corner; x grows to the right, y grows downward.`
    : `The image is exactly ${slice.cw} pixels wide and ${slice.ch} pixels tall. The origin (0,0) is the top-left corner; x grows to the right (max ${slice.cw}), y grows downward (max ${slice.ch}).`;
  const boxLine = grid
    ? `- "box": [y_min, x_min, y_max, x_max] on that 0–1000 grid: the top, left, bottom and right edges of the text. The box must tightly enclose the TEXT itself, not the whole bubble. Required for every item, most important for items with tag null.`
    : `- "box": [x, y, w, h] in PIXELS of this image: x,y = top-left corner of the text, w = width, h = height. Measure x against the ${slice.cw}px width and y against the ${slice.ch}px height independently. The box must tightly enclose the TEXT itself, not the whole bubble. Required for every item, most important for items with tag null.`;
  return `You are translating one page (or one slice of a long strip) of a manga, manhwa or comic into ${settings.targetLang}.

${frame}
${tagLine}

Find EVERY piece of dialogue and written text in the image: speech bubbles, thought bubbles, narration boxes, and signs. Sound effects / onomatopoeia drawn as part of the artwork, series logos, publisher or magazine marks, scanlation credits and watermarks, and page numbers stay as they are drawn: if you return one, give it the kind "sfx" (a sound effect) or "logo" (the others), so it is left alone.

For each item return:
- "tag": the number of the stamped region the text is inside, or null if the text is not inside a stamped region. One tag per item; if one stamped bubble contains two separate pieces of text, return two items with the same tag.
${boxLine}
- "kind": one of "bubble", "narration", "sign", "sfx", "logo". A chapter title, a cover blurb or a caption is "narration" or "sign", not "logo".
- "size": the lettering size relative to normal dialogue on this page: "small" (whispers, asides, tiny notes), "normal", or "large" (shouting, big bold lettering).
- "source": the original text, transcribed exactly (vertical Japanese: read top-to-bottom, right-to-left).
- "text": a natural, concise ${settings.targetLang} translation that matches the tone. Keep honorifics (-san, -kun) only where conventional. Text in any language other than ${settings.targetLang} is translated, however short, stylised or large it is drawn; only text already in ${settings.targetLang} is copied as it is.

Order the items in natural reading order for the page (manga: right-to-left, top-to-bottom).

Also return "terms": any proper nouns (character names, places, techniques, titles) that appear, with the translation you used, so later pages stay consistent.

Glossary (use these exactly):
${glossary || "(none)"}

Terms already used on earlier pages (stay consistent with these):
${terms}
${recent}${settings.customPrompt.trim() ? `\nExtra instructions from the user:\n${settings.customPrompt.trim()}\n` : ""}
Respond with ONLY a JSON object, no prose, in this exact shape:
{"items":[{"tag":1,"box":${grid ? "[y_min,x_min,y_max,x_max]" : "[x,y,w,h]"},"kind":"bubble","size":"normal","source":"...","text":"..."}],"terms":[{"source":"...","translation":"..."}]}`;
}

// Extract the first JSON object from a model reply (tolerates code fences / prose).
export function extractJson(text) {
  if (!text) throw new Error("Empty model response");
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1) throw new Error("No JSON object in model response");
  return JSON.parse(candidate.slice(start, end + 1));
}

/**
 * The answer's JSON Schema, sent as structured output where the reader has it (Claude:
 * output_config.format): the API then constrains the model's sampling to it, so the reply is
 * always valid JSON of this shape — a translation that quotes someone ("…") can no
 * longer break the parse. Every property is required and objects are closed,
 * as structured outputs require.
 */
export function answerSchema() {
  const item = {
    type: "object", additionalProperties: false,
    properties: {
      tag: { type: ["integer", "null"] },
      box: { type: "array", items: { type: "number" } },
      kind: { type: "string", enum: ["bubble", "narration", "sign", ...LEFT_AS_DRAWN] },
      size: { type: "string", enum: ["small", "normal", "large"] },
      source: { type: "string" },
      text: { type: "string" },
    },
    required: ["tag", "box", "kind", "size", "source", "text"],
  };
  const term = { type: "object", additionalProperties: false, properties: { source: { type: "string" }, translation: { type: "string" } }, required: ["source", "translation"] };
  return { type: "object", additionalProperties: false, properties: { items: { type: "array", items: item }, terms: { type: "array", items: term } }, required: ["items", "terms"] };
}

/** Merge new terms / lines into a chapter context object (pure). */
export function mergeContext(ctx, newTerms, newLines) {
  const map = new Map(ctx.terms.map((t) => [t.source, t.translation]));
  for (const t of newTerms) if (t && t.source && t.translation && !map.has(t.source)) map.set(t.source, t.translation);
  return {
    terms: [...map].map(([source, translation]) => ({ source, translation })).slice(-80),
    recent: [...ctx.recent, ...newLines.map((l) => String(l).slice(0, 160))].slice(-40),
  };
}
