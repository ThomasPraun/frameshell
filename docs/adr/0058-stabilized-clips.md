# ADR 0058: Stabilized clips

Status: accepted (2026-12-28)

## Context

Footage filmed by hand shakes. ffmpeg's usual answer is the filter pair `vidstabdetect` + `vidstabtransform`, but it needs the library vid.stab. The managed Linux build has it; the macOS builds (Martin Riedl) are made without it (`docs/binaries.md`). `deshake`, which every build has, only reaches 64 pixels, has no smooth path and fills the edges with invented pixels.

## Decision

1. **`clip.stabilize` makes a file, like `clip.reverse` (ADR 0056)**: `assets/<name>-stabilized-<n>.mp4`, which the clip then plays. Preview and export need nothing new.
2. **Frameshell measures the camera itself** (`packages/core/src/media/camera-motion.ts`): corners followed between frames on a small luma picture, and the movement most of them share. People and cars moving on their own are outliers. The same code runs on every platform, with no other download or licence.
3. **ffmpeg's `perspective` filter draws the result**, one row of corners per frame, cubic. It is in every GPL build, and Frameshell uses no other kind.
4. **The path is as smooth as the crop allows.** Shift and turn are smoothed; the correction never leaves the room the enlargement gives, so no edge shows. The enlargement is one for the whole stretch and only what its worst frame needs. Slow movements stay.
5. **One choice, three strengths**: `light` (keeps movements over about 0.3 s, enlarges at most 5 %), `normal` (0.8 s, 12 %, the default) and `strong` (2 s, 25 %).
6. The file holds up to 2 s more on each side, so dissolves and small trims still work. At most 10 minutes; files with transparency are refused.
7. **The words go along.** The sound is the same, so the source's transcript, corrections and speakers are copied for the new file on its own clock, and captions stay. A stale transcript is not copied (warning).

## Alternatives

- vid.stab where present, `deshake` elsewhere: two results for one project, by computer.
- Another macOS ffmpeg build: a new source to vet, sign and mirror for one filter.
- A `stabilize` field on the clip, applied live: a second renderer in the preview, and measuring on every trim.

## Consequences

- Another strength needs an undo first: steadying a steadied clip enlarges it twice.
- Not corrected: blur the shake left in single frames, the wobble of a rolling shutter, and zoom.
- With a person filling most of the frame, the camera may be steadied to the person.
- Script scenes and `word:` times that name the source's transcript file go on naming the source.
- The copy has 8 bits per colour; HDR sources give a warning.
