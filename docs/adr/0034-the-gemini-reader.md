# 0034. The Gemini reader

Status: accepted (4.3.0)

## Context

5.0's step 4 is the first reader that isn't Claude: Google's Gemini, through its own API, which has a free tier. The roadmap's rule is that a model is offered for translating only once someone has run the reading check on it (ADR 0033). So this step makes Gemini checkable. Offering it for translating comes in step 7, with the provider picker, the privacy notices and the checked or unchecked marks.

What Google offers, from its pages on 30 Nov 2026:

- **Models:** stable Gemini 3.8 Flash, 3.6 Flash, 3.5 Flash-Lite and 3.1 Flash-Lite, each with a free tier. The free tier uses what it's sent to improve Google's products; the paid tier doesn't.
- **Free daily limits** are shown only in AI Studio. A third-party page (13 Nov) gives 20 requests a day for the Flash models and 500 for the Flash-Lite ones, resetting at midnight Pacific time.
- **Paid prices** per million tokens:
  - Flash: $0.75 in and $3.75 out through 31 Dec 2026, then $1.50 and $7.50.
  - 3.5 Flash-Lite: $0.30 and $2.50.
  - 3.1 Flash-Lite: $0.25 and $1.50.
- **Boxes:** Google documents them as `[y_min, x_min, y_max, x_max]` on a 0–1000 grid.
- **Storing requests:** since 26 Oct 2026, new paid projects store generateContent requests unless a request says `store: false`.

## Decision

**The reader** (`extension/readers/gemini.js`) carries only Gemini's transport, behind the seam (ADR 0032):

- **The request:** `generateContent`, with the image before the prompt, as Google advises for one image. JSON output follows the same answer schema (`responseMimeType` and `responseJsonSchema`). Each model gets its lowest thinking level from Google's thinking guide: minimal for 3.5 Flash-Lite and 3.6 Flash, low for 3.8 Flash. 3.1 Flash-Lite keeps its default, since its levels aren't listed. Thinking draws on the answer's token budget, so the budget gets 2,048 more tokens. Every request carries `store: false`.
- **The answer:** thought parts are skipped. Thinking tokens count as output, as Google bills them. The model that answered is `modelVersion`. A blocked prompt, or a safety-type stop with no text, is a refusal named by its reason ("Gemini declined to translate this page (SAFETY)"). `MAX_TOKENS` is a cut-off answer.
- **Errors:**
  - A 429 whose quota is per day (QuotaFailure) stops a check run, saying the limit resets at midnight Pacific time.
  - A per-minute 429 or an overload is tried again, after Google's own `retryDelay` where it gives one (at most two minutes).
  - A refused key, or a region Google doesn't serve, stops with a hint, in all 10 languages.
- **Turned-down features:** if a model or API version answers 400 to one of the request's features (the JSON schema, the thinking level, `store`), the request is sent again without it. That model then goes without that feature in this worker.
- **The key test** reads the model's details (`GET models/<id>`), so it costs no tokens.

**Boxes.** Gemini is asked for its own way. The prompt says so (`buildPrompt`'s `boxes` argument), and `readSlice` hands the way on with the answer (`boxes: "grid-yx-corners"`). The engine reads an answer's boxes in the way its reader was asked for (`checkAnswer`'s and `boxWay`'s `asked`), and still notices a reader that writes another way. Claude's prompt and requests are unchanged: the 4.1 recording still matches byte for byte, and the bench's pages are identical.

**Prices.** Gemini's prices sit in `OTHER_PRICES` (`extension/usage.js`). Each row can end on a date, so Flash's introductory price gives way on 1 Jan 2027. The weekly price check still reads only Anthropic's page. The costs are the paid tier's: the app can't tell which tier a key is on, and the check says so.

**In the check** (web app): a model picker for Claude's three models and Gemini's four, and a Gemini key field with a link to Google AI Studio. A note explains the free tier's training, its daily limits, and that the costs shown are paid prices. The key is kept with the settings as `geminiKey`; Settings shows it from step 7 on. Gemini's calls aren't added to the costs panel, which counts Claude's for now. Each model keeps its own run.

## Measured

Nothing on Gemini itself yet. This workspace can't reach Google's API: its network refuses the host. So the requests are checked against Google's documented shapes with a fake API (`tests/reader-gemini.test.mjs`, 10 cases), and the browser test runs the check on Gemini 3.5 Flash-Lite against a mock (`tests/browser/web-check.mjs`). In that run, Gemini's grid boxes were read as asked (every line returned, none off its lettering, no answer counted as written another way). A daily limit stopped the run, and it went on where it stopped.

The real test is the first page sent with a real key. If Google turns something down, the run stops with Google's own message.
