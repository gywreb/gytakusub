# 0031. Light lettering is judged by a pixel's brightest channel

Status: accepted (4.1.0)

## Context

After 4.0, 16 of the 165 dark-bubble lines on the 100 webtoon pages looked at were left untouched (AOT fill). All 16 had red lettering: 16 of the 89 red lines. None of the 76 lines lettered in white were left. The generator draws these bubbles after the owner's Naver episode (debug reports, 2.15): near black to a deep colour, lettered in red or white.

The engine judged light lettering by its grey, the luminance: 0.299 R + 0.587 G + 0.114 B. Red as drawn there, (233, 40, 40), is grey 98. The analysis calls ink light above 165 (`ANALYZE.inkLight`) and dark below 105 (`ANALYZE.inkDark`), so the red was dark ink, if anything, on a dark ground. Two things followed:

- **7 lines:** the bubble was found and erased by the rules, but the line's polarity came out as dark lettering, and the light-ink mask held none of the red.
- **8 lines:** the bubble model didn't find the bubble. The second look in dark shapes (`detectInDarkShapes`) runs only on a dark shape holding light ink above grey 180 (`DETECT.shapeLightInk`), so it never ran.

To a reader, red on near black is as bright as white: the eye goes by the colour's brightness, and grey weighs red at under a third.

## Decision

Light ink is judged by a pixel's brightest channel, max(R, G, B) (`detect.js brightest`):

- the analysis's light-ink mask (`inkLight`), and its count of light and dark pixels in a line's box, which decides the line's polarity;
- the dark-shape second look's light ink (`shapeLightInk`).

Dark ink, the surfaces (light and dark) and the outlines stay on grey. On a grey page the brightest channel equals the grey, so scans don't change. All 321 real pages looked at came out identical.

## Measured

Looked-at pages, 4.0 → 4.1 (AOT fill for generated pages):

| Pages | Dark-bubble lines left untouched | Lines found | Text past its bubble | Touching its outline | Set small | Art damage |
|---|---|---|---|---|---|---|
| Webtoon (100) | 16 → 2 (9.7% → 1.2%) | 659 → 724 | 53 → 12 | 87 → 36 | 90 → 75 | 0.0136% → 0.0135% |
| Plain (150) | — | same | same | same | 83 → 82 | same |
| The owner's shapes (150) | — | same | same | same | 117 → 116 | same |
| Real (321) | — | identical on every page | | | | |

Text past its bubble and lines touching their outline fell because the bubbles are found now, so the translations are set inside them. On one webtoon page (seed 92), a line now counts as having some lettering left: 4.0 left the word whole, while 4.1 erases it and the AOT fill leaves a dark smudge where the word's black outline was.

Held-out pages, 4.0 → 4.1, counted once after the looked-at pages passed (AOT fill for generated pages):

| Pages | Dark-bubble lines left untouched | All lines left untouched | Lines found | Text past its bubble | Touching its outline | Set small | Art damage |
|---|---|---|---|---|---|---|---|
| Webtoon (100, 789 lines) | 6 → 0 of 173 (3.5% → 0%) | 12 → 5 | 695 → 754 | 62 → 20 | 102 → 60 | 102 → 81 | 0.0144% → 0.0137%, no page worse |
| Lettering at the image's cut (150, 979 lines) | — | 17 → 14 | 907 → 931 | 35 → 15 | 59 → 37 | 123 → 125 | 0.0124% → 0.0119%, no page worse |
| Plain (150) and the owner's shapes (150) | — | same | same | same | same | same | same |
| Real (333) | — | identical on every page | | | | | |

The cut set has webtoon's dark bubbles cut by the image's edge, so it changes too. Two lines more are set small there, and two pages have one more line with some lettering left. Across the set, 3 fewer lines have lettering left.

## Not measured

- **Light lettering in colour on light art** isn't affected: the change is only to what counts as light ink, which the engine looks for on dark grounds.
- **Saturated colours in dark art near a line,** such as a red glow in a night scene, now count as light ink when the line is read as light on dark. On the webtoon pages art damage didn't rise. Real colour pages with such art aren't in the bench.
