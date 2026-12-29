# ADR 0059: Blend modes of clips on upper tracks

Status: accepted (2026-12-29)

## Context

A clip on an upper track covers what is below it, or lets it through evenly with `opacity`. Editors also mix by colour: light leaks and smoke filmed on black, paper textures, shadows (#846). ADR 0033 keeps the `light-leak` template free of CSS blend modes inside a composition, where one turned a whole film white. That stands: this is about clips on the timeline.

## Decision

1. **A `blend` field on media and generated clips**, set with `clip.set`, one of ten: `multiply`, `darken`, `color-burn`, `screen`, `lighten`, `color-dodge`, `overlay`, `soft-light`, `hard-light`, `difference`. Absent, the clip covers; `clip.set` takes `normal` to go back.
2. **The W3C formulas** (Compositing and Blending Level 1), on the 8-bit levels as they are shown, like every other layer. `blendLevel` in `packages/schema/src/blend.ts` says them once. The preview's canvas has these modes built in. Export writes each as a `lut2` expression (`packages/core/src/export/blend.ts`), which a test holds to `blendLevel` for all 65,536 pairs of levels. ffmpeg's own `blend` filter is not used: its `overlay` and `softlight` are other formulas.
3. **The mix covers what is below through the clip's own alpha.** So opacity, keys, fades, dissolves, shapes, a chroma key and a render's transparency all act as on any layer. The clip's own look (key, grade, vignette, grain) comes first, and glass (ADR 0031) is laid before the clip is mixed over it.
4. **Nothing on the bottom track.** There is nothing below it to mix with: the clip is drawn as it is, with a warning.
5. **Not on nested timeline clips or shots.** A nested timeline is flattened, so each clip inside would mix by itself; set it on those clips. The mode belongs to the clip, not to a format.
6. **The person in front of a track behind them** (ADR 0032) is drawn as filmed, not mixed a second time.

## Consequences

- A generated clip with a blend mode shows its slate until its render is ready: its live page (ADR 0010) sits over the canvas and cannot mix with it.
- Export costs a full-frame colour conversion and a table lookup per blended clip, only while it shows.
- Premiere XML and OTIO carry no mode: the hand-off warns.
- Out of scope: hue, saturation, colour and luminosity modes (they mix channels), and a whole track with one mode.
