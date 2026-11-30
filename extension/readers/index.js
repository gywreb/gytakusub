// The reader seam: one call reads one prepared slice of a page, whichever model reads it. A slice
// goes in; the contract's answer (engine/contract.js), the tokens it used, the model that answered
// and the rate limits come out. Each reader (readers/<id>.js) carries only its own transport: what
// to ask (prompt.js) and how an answer is read are the same for all of them.
//
// A reader exports: id, name, models [{id, label}], optionally `boxes` (the way it is asked to
// write its boxes, engine/contract.js BOX_WAYS; the contract's when absent), ask(settings, {image,
// prompt, schema, maxTokens}, fetchFn) → {text, stop: "refusal"|"cut"|"end", stopReason, why?,
// usage, model, limits} (usage in Claude's shape: input_tokens, output_tokens, …; why: what it
// refused for), and checkKey(settings, fetchFn) → {usage, model, limits}. A failed request throws
// an Error; `busy` on it means one more try later may work, `retryAfter` (ms) when to try.
import * as claude from "./claude.js";
import * as gemini from "./gemini.js";
import { LEFT_AS_DRAWN, wordsOf, parseAnswer, CONTRACT_WAY } from "../engine/contract.js";
import { buildPrompt, answerSchema, extractJson } from "../prompt.js";

export const readers = { claude, gemini };

/** The reader the settings choose (Claude unless they name another). */
export function readerFor(settings) {
  const reader = readers[settings.provider ?? "claude"];
  if (!reader) throw new Error(`Unknown model provider: ${settings.provider}`);
  return reader;
}

/** The reader whose models include `model` (null if none does). */
export const readerOfModel = (model) => Object.values(readers).find((r) => r.models.some((m) => m.id === model)) || null;

/** Whether a failed read is worth one more try (busy or overloaded, not a spent budget). */
export const isBusy = (e) => e?.busy === true;

/**
 * One read of one prepared slice. Returns {items(raw), terms, cut?, usage, model, limits, boxes?}:
 * the answer's token usage, the model that answered, the rate-limit headers (for usage.js), and the
 * way its boxes were asked for when not the contract's (the engine reads them that way: checkAnswer).
 */
export async function readSlice(settings, slice, ctx, fetchFn = fetch) {
  const reader = readerFor(settings);
  const answer = await reader.ask(settings, {
    image: { mediaType: slice.mediaType, b64: slice.b64 },
    prompt: buildPrompt(settings, ctx, slice, reader.boxes),
    schema: answerSchema(),
    maxTokens: 8192, // billed per token used; a dense page with transcriptions needs ~3k
  }, fetchFn);
  // Say why there is nothing to read, rather than failing on the parse.
  if (answer.stop === "refusal") throw new Error(`${reader.name} declined to translate this page (${answer.why || "refusal"})`);
  if (!answer.text.trim()) throw new Error(`Empty model response (stop_reason: ${answer.stopReason ?? "none"})`);
  // (an answer cut off, or whose JSON breaks partway, keeps its complete items: engine/contract.js)
  let parsed;
  try { parsed = parseAnswer(answer.text); }
  catch (e) {
    if (answer.stop === "cut") throw new Error(`${reader.name}'s answer was cut off (${answer.stopReason}, ${answer.usage?.output_tokens ?? "?"} tokens)`);
    console.warn("Gytakusub: unreadable model answer:", answer.text.slice(0, 4000));
    throw new Error(`Unreadable model answer (${e.message}; stop_reason: ${answer.stopReason ?? "none"})`);
  }
  const items = parsed.items;
  const again = await checkCopies(settings, items, fetchFn);
  return {
    items,
    terms: parsed.terms,
    ...(parsed.salvaged != null ? { cut: parsed.salvaged } : {}), // its complete items, kept
    usage: addUsage(answer.usage, again),
    model: answer.model,
    limits: answer.limits,
    ...(reader.boxes && reader.boxes !== CONTRACT_WAY ? { boxes: reader.boxes } : {}),
  };
}

/** The key test, through the reader the settings choose: {usage, model, limits}, or throws why. */
export const checkKey = (settings, fetchFn = fetch) => readerFor(settings).checkKey(settings, fetchFn);

const addUsage = (a, b) => (!b ? a : { ...(a || {}), input_tokens: (a?.input_tokens || 0) + (b.input_tokens || 0), output_tokens: (a?.output_tokens || 0) + (b.output_tokens || 0) });

/**
 * Lines the model returned word for word as they are drawn (its "text" is its "source"). Haiku left a
 * Spanish line untranslated on two readings of the same page, though told never to; and a credits
 * page, already in English, was erased and lettered again with the same words (2.14). A single
 * word given back as drawn (a name, "Ah!") is marked `same` and stays as drawn (engine/layout.js:
 * like a line of only punctuation); asking about each would add a call to many pages. Longer lines
 * are asked again on their own, as text, in one call for the page: a line that comes back translated
 * takes the translation; one that comes back the same is already in the target language and is
 * marked `same`. A failed re-ask changes nothing.
 * @returns the re-ask's token usage, or null when there was nothing to ask
 */
export async function checkCopies(settings, items, fetchFn = fetch) {
  const copied = items.filter((it) => !LEFT_AS_DRAWN.has(it.kind) && wordsOf(it.text) && wordsOf(it.text) === wordsOf(it.source));
  // one word as drawn: no space in it ("S-SENPAI?", "HARU-CHAN.", a link count as one; 2.14.1)
  for (const it of copied) if (!/\s/u.test(String(it.source).trim())) it.same = true;
  const ask = copied.filter((it) => !it.same);
  if (!ask.length) return null;
  try {
    const { texts, usage } = await translateLines(settings, ask.map((it) => String(it.source)), fetchFn);
    ask.forEach((it, i) => {
      const t = texts[i];
      if (typeof t === "string" && wordsOf(t) && wordsOf(t) !== wordsOf(it.source)) it.text = t;
      else it.same = true;
    });
    return usage;
  } catch (e) {
    console.warn("Gytakusub: asking again for lines left untranslated failed", e);
    return null;
  }
}

/** One text-only call: each line translated, in order ({texts, usage}). */
async function translateLines(settings, lines, fetchFn) {
  const prompt = `Translate each of these lines from a comic page into ${settings.targetLang}. A line in any other language is translated, however short or stylised; a line already in ${settings.targetLang}, a name, or a sound written the same in ${settings.targetLang} stays exactly as it is.

Lines (JSON):
${JSON.stringify(lines)}

Respond with ONLY a JSON object: {"texts":["...", ...]}, one entry per line, in the same order.`;
  const answer = await readerFor(settings).ask(settings, {
    prompt,
    schema: { type: "object", additionalProperties: false, properties: { texts: { type: "array", items: { type: "string" } } }, required: ["texts"] },
    maxTokens: 2048,
  }, fetchFn);
  const parsed = extractJson(answer.text);
  return { texts: Array.isArray(parsed.texts) ? parsed.texts : [], usage: answer.usage };
}
