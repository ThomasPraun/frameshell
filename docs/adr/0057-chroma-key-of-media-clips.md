# ADR 0057: Chroma key of media clips

Status: accepted (2026-12-28)

## Context

People film in front of a green or blue screen and expect the editor to replace it (#844). The subject matte (ADR 0032) finds a person by itself, but it drops hair and held objects, needs a model run over the whole file, and knows only people. ADR 0002 found no need for keying, but about another thing: generated clips, which carry real alpha.

ffmpeg has `chromakey` and `colorkey`. The preview would need a second implementation of either, and both measure distance in a way that treats a shadow on the screen as another colour.

## Decision

1. **A `chromaKey` field on media clips**: `color` (`#rrggbb`, required), `tolerance` (0 to 0.95, default 0.6), `softness` (0 to 1, 0.25), `spill` (0 to 1, 1). Set with `clip.set`, merged field by field. Generated clips have alpha already, shots fill opaque tiles, and a nested timeline's inner media clips take their own key.
2. **One evaluator, baked into two 65-point tables** (`packages/schema/src/chroma-key.ts`): the colour left once the screen's is out, and the alpha as a grey. Export applies both with `lut3d`, the preview in its WebGL2 pass, with the arithmetic a grade already shares (ADR 0031). Neither has a keying formula of its own.
3. **The key measures how far the screen's own channel stands out**: for green, green less the larger of red and blue, against the key colour's; for any other key colour, the primary or secondary nearest to it. Brightness hardly counts, so shadows and highlights of the screen go too, and greys, skin and hues 60 degrees away stay exactly as filmed. Spill removal lowers that channel to where it no longer stands out, so an edge blended with the screen shows no green rim. The first version measured hue direction in the CbCr plane instead: skin blended with green fell outside its angle, and a green line stayed around the person. A grey key colour selects nothing, so the schema refuses it.
4. **Order: chroma key, grade, vignette, grain, then alpha, placement and shape.** The key needs the colours as filmed, so a grade never changes what is cut. Its alpha multiplies the source's own and the subject matte's.
5. **A keyed clip on the bottom track shows black behind**, as a clip with a smaller scale does.
6. **`chroma.detect` reads the colour off the source picture**, from its edges or at a point, and changes nothing. `clip set --chroma-key auto` and the app's switch use it. When the edges hold no strong colour it says so instead of guessing green.
7. The key belongs to the clip, not to a format.

## Consequences

- The preview needs WebGL2 to show a key, as for a grade; without it the clip shows with its screen, and the app says so.
- A key costs two table lookups per pixel, and the first use of each set of numbers builds two tables.
- Premiere XML and OTIO carry no key: the hand-off warns, as for grades.
- Out of scope: garbage masks (crop does the simple case), light wrap, and several key colours in a clip.
