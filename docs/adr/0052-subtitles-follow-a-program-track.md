---
status: accepted
---

# Subtitles can follow a program track; a new group says what it leaves behind

A multicam group is often built from footage that is already on the timeline: a video track with the camera's clips, a look, a voice chain, a transition, and a subtitle track that follows it (#823). The group plays its angles' files from the start, so none of that carries over. Before this ADR the effects stopped playing without a word, and the subtitle track kept the old track's times: with an angle at a 0.4 s offset, the captions ran 0.4 s early, and the only fix was to move the hidden clips by hand. The owner decided on 2026-12-02: **warn when the group is made, and let subtitles follow the program track.** Carrying effects onto angles or shots stays out: shots take no effects in this version (ADR 0031 decision 5, ADR 0043 decision 9).

## Decisions

1. **`follows` may name a program track.** A subtitle track's `follows` names a video, audio or program track. Its words are those of the sound the program track plays (`programSound`): every angle's own sound and every mic, under every shot, at the group clock, so each angle's and mic's offset is applied. Muted sounds give no words. One evaluator, `followedSounds` in `packages/schema/src/subtitles.ts`, serves export, preview, `captions set` and the transcripts export reads (`followedAssets`).
2. **A word two sounds hear shows once.** When two sounds of one room have the same word (normalized spelling) at overlapping times, the sound listed first keeps it. Different words at the same time (people talking over each other) all show.
3. **`multicam create` warns about what it leaves behind.** For each video or audio track with clips that play one of the group's files, the result lists the clips whose effects the shots do not take (grade, vignette, grain, audio effects, transitions), and for each subtitle track that follows such a track, the command that makes it follow the program track instead. Nothing is moved or rewritten: the person decides.

## Consequences

- An old project is unchanged: a subtitle track following a video track behaves as before.
- Protocol 194: the timeline validation accepts a program track in `follows`.
- Hand-off files (OTIO, Premiere XML) carry no program or subtitle tracks, as before.
- The warning is text in the command's result (the agent relays it); the app's timeline and history do not show it yet.
