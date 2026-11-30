# 0033. The model check

Status: accepted (4.2.0)

## Context

5.0 lets other models read pages. Until now the engine's numbers came from simulated readers (`tests/bench/reader.mjs`). The strong one is set from Claude Haiku's errors on the owner's debug reports; the weak one's rates are guesses. Before another model is offered, someone has to measure how it reads, and the roadmap's gates need those measurements: valid answers at least 99%, lines returned at least 98% after repair, wrong marks at most 2%. Box errors and wrong kinds are compared with Claude Haiku's. A model can only be measured with a key, and keys stay in the person's browser, so the check runs in the app.

## Decision

**The pages.** 150 generated pages (`reading-1`: seeds 10000–10149, all seven scripts). A third are plain, a third carry the bubble shapes from the owner's chapters, and a third the webtoon's dark bubbles and coloured lettering plus text printed on objects. `tests/bench/check-set.mjs` draws them as JPEG and writes each page's answer to `set.json`: every line's box, kind and words, and what stays as drawn (lines of only marks, and sound effects, whose boxes the generator now records without changing any page). They are kept on the branch `check-sets/reading-1`, which holds nothing else. The app fetches them from GitHub at a pinned commit (`extension/check/sets.js`) and checks `set.json`'s SHA-256 and each page's, so every run of every model reads the same pages. A ref outside the branches would have kept them out of clones, but pushing one was refused. Drawn again from the same seeds, the files come out byte for byte the same. In all they are 60 MB, fetched a page at a time.

**The run** (`extension/check/run.js`, shared). Each page goes through the engine's `preparePage` and `readers/index.js` `readSlice`, as a real page does. The settings are fixed (English, no glossary, no instructions, no chapter context), so runs compare. A page is kept as soon as it is done, in the browser's IndexedDB (`check/store.js`), so a run can stop and pick up where it stopped. A busy answer is tried again after 15, 30 and 60 seconds. A refused key, a spent budget, a daily cap, a page that won't download or a failed engine stops the run and says why. An answer that can't be read (a refusal, nothing, garbled) is recorded as not valid, and the run goes on. The calls are logged in the app's costs like any page.

**The scores** (`extension/check/score.js`, pure). The answer is first checked and repaired as the engine does (`checkAnswer`), so "returned" means what the engine gets. Each item is matched to the page's lines by its words, since every line's words are drawn at random and name it, and by where its box lies. These counts follow:

- **Per line:** returned, missed, labelled a sound effect, merged, split, wrong mark, no mark, box off its lettering, wrong kind (bubble or not), and letters misread (edit distance over letters, without spaces or punctuation).
- **Per item:** invented, and a sound effect translated.
- **Per answer:** valid, cut off, boxes written another way, and lines given twice.
- **Each page:** cost and time.

**The screen.** In the web app, Settings → Check this model shows the pages, the download, an estimate of the cost and later the time left, then the scores with the three gates marked. **The results file** holds the model asked and the models that answered, the app version, the set's commit, every answer as given, what the engine found on each page, and the scores. It holds no key and none of the person's settings. The extension gets the same check with the OpenAI adapter (step 5), since OpenAI can be reached only from the extension; only the screen is new there.

## Measured

The scoring was checked against readers whose every error is known: the bench's simulated readers on the 150 published pages, read from their JPEG files and `set.json` as the app reads them (`tests/bench/check-score.mjs --set`).

- **The exact reader** scored 100% returned with no error of any kind, on all 1,124 lines.
- **Strong and weak readers:** what each did, line by line, and what the scores counted agree to the line for every error, with three exceptions:
  - A line labelled a sound effect inside a bubble is repaired by the engine, so it is counted returned.
  - A box moved off its lettering near the page's edge can still lie on it, so it is not counted off.
  - When the engine can't tell how an answer's boxes are written, it keeps the contract's way (2 answers of 150 for the weak reader). Those boxes then count as off.
- **Two fixes came from this check:**
  - A short line's letters turning up inside a longer one by chance had read as a merge.
  - Two lines with the same words ("HA") on one page had both gone to the first.

  Unit tests cover both (`tests/check-score.test.mjs`), and the runner has its own (`tests/check-run.test.mjs`). A browser test (`tests/browser/web-check.mjs`) runs the check end to end in the web app on three pages with a mock Claude: it stops, goes on, keeps the run across a reload and exports the results file.

The gates for other models, and the bench's simulated readers, are set from Claude Haiku, Sonnet and Opus 5.5's results files, once the owner has run the check on them.
