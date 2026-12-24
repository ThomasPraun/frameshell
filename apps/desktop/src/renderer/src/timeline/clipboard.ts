import type { MethodParams, TimelineView } from "@frameshell/protocol";
import { CREATED_TRACK, type TimelineEdit } from "../../../shared/api.js";
import type { TimelineLayout, TrackRow } from "./layout.js";

type ClipContent = NonNullable<MethodParams<"clip.copy">["content"]>;

/** One copied clip: whole, as it was when copied, and where it sat among the others. */
export interface CopiedClip {
  id: string;
  track: string;
  kind: TrackRow["kind"];
  /** Seconds after the first copied clip's start. */
  offset: number;
  length: number;
  content: ClipContent;
}

/** What Copy and Cut keep; pasting leaves it, so it pastes again. */
export interface CopiedClips {
  clips: readonly CopiedClip[];
  /** Timeline second the first one started at. */
  from: number;
  /** Seconds from the first start to the last end. */
  span: number;
}

/** Clips `ids` of `view` as copied now; null when none has a known length. */
export function copyClips(view: TimelineView, ids: readonly string[]): CopiedClips | null {
  const picked = view.tracks.flatMap((track) =>
    track.clips.flatMap((clip) => (ids.includes(clip.id) && clip.end !== null ? [{ track, clip, end: clip.end }] : [])),
  );
  if (picked.length === 0) return null;
  const from = Math.min(...picked.map(({ clip }) => clip.start));
  return {
    from,
    span: Math.max(...picked.map(({ end }) => end)) - from,
    clips: picked.map(({ track, clip, end }) => {
      // `timeline.show` gives clips as stored plus the derived `end`.
      const { end: _derived, ...content } = clip;
      return { id: clip.id, track: track.id, kind: track.kind, offset: clip.start - from, length: end - clip.start, content: content as ClipContent };
    }),
  };
}

/**
 * Edits that put `copied` at timeline second `at`, keeping the clips' spacing. Clips of one track stay together: on
 * their own track where they fit, else on another of its kind with room (for pictures only one above, so they stay in
 * sight), else on a new one. Nothing already there moves. Null for shots without room: they live on one track only.
 */
export function pasteEdits(copied: CopiedClips, layout: TimelineLayout, at: number, fps: number): TimelineEdit[] | null {
  const edits: TimelineEdit[] = [];
  const taken = new Set<string>();
  for (const source of new Set(copied.clips.map((clip) => clip.track))) {
    const clips = copied.clips.filter((clip) => clip.track === source);
    const { kind } = clips[0]!;
    if (kind === "subtitles") continue;
    const own = layout.rows.findIndex((row) => row.id === source && row.kind === kind);
    const fits = (row: TrackRow) =>
      row.kind === kind && !taken.has(row.id) && clips.every((clip) => hasRoom(row, at + clip.offset, at + clip.offset + clip.length, fps));
    let target = own >= 0 && fits(layout.rows[own]!) ? layout.rows[own]! : undefined;
    if (!target) {
      if (kind === "program") return null;
      // Rows read top layer first: the nearest one above is the last before its own.
      const others = kind === "video" && own >= 0 ? layout.rows.slice(0, own).reverse() : layout.rows;
      target = others.find(fits);
    }
    if (target) taken.add(target.id);
    else edits.push({ op: "track.add", args: { kind: kind as "video" | "audio" } });
    for (const clip of clips) {
      edits.push({ op: "clip.copy", args: { content: clip.content, track: target?.id ?? CREATED_TRACK, start: milliseconds(at + clip.offset) } });
    }
  }
  return edits;
}

/**
 * Edits that repeat `copied` right after itself. One clip with no room there pushes the later clips of its own track,
 * so the copy follows it; several go where {@link pasteEdits} finds room.
 */
export function duplicateEdits(copied: CopiedClips, layout: TimelineLayout, fps: number): TimelineEdit[] | null {
  const at = copied.from + copied.span;
  const [only] = copied.clips;
  if (copied.clips.length === 1 && only) {
    const row = layout.rows.find((candidate) => candidate.id === only.track);
    const room = row !== undefined && hasRoom(row, at, at + only.length, fps);
    return [{ op: "clip.copy", args: { clip: only.id, ...(room ? {} : { ripple: true, rippleTracks: [only.track] }) } }];
  }
  return pasteEdits(copied, layout, at, fps);
}

/** Whether `row` is open to edits and no clip of it is in `[from, to)`; one of unknown length may reach any later time. */
function hasRoom(row: TrackRow, from: number, to: number, fps: number): boolean {
  const frame = (time: number) => Math.round(time * fps);
  return !row.locked && !row.clips.some((clip) => frame(clip.start) < frame(to) && (clip.kind === "timeline" && clip.problem !== null ? true : frame(clip.end) > frame(from)));
}

/** Seconds with 3 decimals, as the daemon stores them. */
function milliseconds(time: number): number {
  return Math.round(time * 1000) / 1000;
}

let kept: { copied: CopiedClips; text: string } | null = null;

/**
 * The project's copied clips, one for every window. The system clipboard gets their ids as text at the same time, so a
 * later copy of anything else takes over: Paste compares the two.
 */
export const clipClipboard = {
  /** Keep `copied`; returns the text for the system clipboard. */
  put(copied: CopiedClips): string {
    const text = copied.clips.map((clip) => clip.id).join(" ");
    kept = { copied, text };
    return text;
  },
  get: (): CopiedClips | null => kept?.copied ?? null,
  /** The kept clips when the system clipboard still holds their text. */
  matching: (text: string): CopiedClips | null => (kept !== null && kept.text === text.trim() ? kept.copied : null),
};
