# ADR 0056: Freeze frame, reversed clips and locked tracks

Status: accepted (2026-12-24)

## Context

Editing by hand lacked three things every editor has: holding a frame, playing a clip backwards, and protecting a finished track. Clip `speed` is a positive number that the export, the preview (picture and sound), thumbnails, waveforms, transitions, keys, captions, OTIO and Premiere hand-off all divide by.

## Decision

1. **`clip.freeze` and `clip.reverse` make a file, not a new clip field.** The held frame is a PNG and the reversed stretch an MP4 (WAV for sound only), imported into `assets/` next to the source, like `image.cutout`. The clip then plays an ordinary file, so every consumer above works unchanged and export and preview cannot differ.
2. A reversed clip keeps its id, place, length, speed and settings. Its file holds only the stretch it played, so it has no handles beyond it. At most 10 minutes: the sound is reversed in memory. Files with transparency are refused rather than flattened.
3. A freeze splits the clip and moves right what starts later on every unlocked track. A clip of another track playing across the moment is not split: music under a freeze goes on.
4. **`locked` is a track field.** The engine refuses operations that change a locked track's clips; `cut`, ripples and transitions over "every track" skip it, and so does the marker rule that asks whether every track moved. Undo and direct file edits still reach it: the lock guards against mistakes, it is not a permission.
5. **Listening to a track alone is not stored.** It belongs to who is listening: the preview applies it, the export plays every track.

This replaces one part of ADR 0033: on 2026-11-16 the owner decided the `freeze-cut` template would never be a freeze-frame operation on the timeline. On 2026-12-24 the owner accepted freeze frame in a list of hands-on editing tools. The template stays as it is, for a stop with a punch-in and a flash.

## Consequences

- The files stay in `assets/` after an undo, as cut-outs do.
- Trimming a reversed clip outwards needs an undo first.
- Agents see `locked` in `timeline.show` and must ask before opening it.
