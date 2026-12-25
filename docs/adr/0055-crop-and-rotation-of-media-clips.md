---
status: accepted
---

# A media clip's picture can be cropped and rotated

A phone video filmed sideways, a screen recording with a bar to hide, a picture laid at an angle: `transform` had position, scale and opacity, so each needed another program or a generated clip. The owner asked for both on 2026-12-24, with the other tools for editing by hand.

## Decisions

1. **Two fields of `transform`: `rotation` (degrees clockwise) and `crop` (fractions cut off each side, as an angle's `crop`).** A file without them is unchanged.
2. **The crop cuts in place, then the picture turns about its own center.** What stays keeps its place and size, so changing one side never moves the rest. `x`, `y` and `scale` mean what they did: scale 1 is the upright picture fitted, whatever the turn. One evaluator, `pictureCut`, `turnedSize`, `layerRect` and `picturePoint` in `packages/schema/src/composite.ts`, serves export, preview and hit testing.
3. **Export does it on the source picture, before the scale.** The frame grows to the box around the turned picture and what is cut turns transparent, so keys, transitions, mattes and nesting go on working on the layer's center. Quarter turns move pixels without resampling.
4. **Media clips only.** A generated clip turns or crops in its composition; a nested timeline would have to turn its layers as one picture. Both are refused with that hint.
5. **Not keyed.** `clip.key` keeps its four picture properties.
6. **A cropped or turned clip never covers a format's frame by itself** (ADR 0027): like any placed clip, it is fitted there.

## Consequences

- Protocol 200. Hand-off files leave both out with the rest of `transform`, and say so.
- `clip reframe`, `clip zoom` and `image cutout` read positions on the upright picture, so they refuse a cropped or turned clip.
- In the app a quarter turn of a whole picture also sets the scale that keeps it whole.
