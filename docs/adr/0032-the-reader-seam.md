# 0032. The reader seam

Status: accepted (4.1.1)

## Context

5.0 lets other models read pages: Gemini through its own API, and an OpenAI-compatible adapter for OpenRouter, local servers and OpenAI. Until 4.1, `prompt.js` held both what Claude is asked and how it is asked. The prompt, the answer's schema and the parse are the same for every model. The address, the headers, the form of structured output, the error messages and the rate-limit headers are Claude's alone. The extension's Options page and the web app each tested a key with their own copy of the request.

## Decision

The model call goes behind one seam, `readers/index.js`:

- `readSlice(settings, slice, ctx)` takes a prepared slice and returns the contract's answer (`engine/contract.js`), the tokens used, the model that answered and the rate limits. The extension's service worker and the web app call it.
- `checkKey(settings)` is the key test, for Options and the web app.
- `isBusy(error)` says whether a failed read is worth one more try. The service worker read that from the error's words before; the reader now sets it.
- Asking again for lines given back untranslated (`checkCopies`) is shared, so it works the same with any model.

Each reader is a file in `readers/` that carries only its own transport. `readers/claude.js` exports its models, `ask` (one request, with the slice's image or as text, with a schema or without) and `checkKey`. `prompt.js` keeps what every reader is asked and how its answer is read. `readerFor(settings)` picks the reader by `settings.provider`. No setting names one yet, so it is always Claude.

`readers/` is copied into the web app like the engine. `scripts/check-engine-contract.mjs` now also checks that the web app's offline cache lists every reader, since the app can't start without the one it imports.

## Measured

Nothing a user sees changes. `tests/reader.test.mjs` recorded, from 4.1's own code, every request sent to Claude and every result over 25 cases: a plain answer, chapter context and a glossary, lines asked again (and that ask failing or answering nonsense), a refusal, two cut-off answers, an empty and a garbled answer, eight API errors, structured output refused, and the key test. The seam reproduces the recording byte for byte, including the error messages and which errors are tried again. The recording is kept (`tests/golden/reader-claude.json`), so a later reader can't change Claude's requests unnoticed.

One path behaves differently, and the recording can't reach it. When the page's own request is accepted with structured output but the second ask for untranslated lines is refused for it, 4.1 gave up on that second ask. Now the second ask goes again as a plain request, as the page's request always did. For that to happen, the API would have to accept one schema and refuse a simpler one in the same minute.

The bench never calls a model, so its numbers can't move. The first 40 plain generated pages were rerun anyway: all 40 came out identical to 4.1.
