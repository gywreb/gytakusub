# Gytakusub's reading check: pages

Generated pages (tests/bench/synth.mjs, drawn by tests/bench/check-set.mjs) for the app's "Check this model": a model reads them, and what it reads is scored against each page's known answer in `set.json` (extension/check/score.js). No manga: every page is drawn by the generator.

This commit is the branch `check-sets/<name>`, which holds nothing else. The app fetches these files at this commit (extension/check/sets.js) and checks each file's SHA-256 against `set.json` and `set.json`'s against the app.

Same licence as the repository (AGPL-3.0); the fonts drawn on the pages are listed in THIRD_PARTY.md.
