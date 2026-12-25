import type { TimelineView } from "@frameshell/protocol";
import { describe, expect, it } from "vitest";
import { CREATED_TRACK } from "../src/shared/api.js";
import { clipClipboard, copyClips, duplicateEdits, pasteEdits } from "../src/renderer/src/timeline/clipboard.js";
import { layoutTimeline } from "../src/renderer/src/timeline/layout.js";

// Seam under test: what Copy keeps of a timeline, and the daemon edits Paste and Duplicate send.

const FPS = 30;
const titles = (id: string, start: number, end: number) => ({ id, type: "titles", start, end, duration: end - start });
const track = (id: string, kind: "video" | "audio", clips: TimelineView["tracks"][number]["clips"]) => ({ id, kind, name: null, follows: null, clips });
const view = {
  timeline: "main",
  path: "timelines/main.json",
  revision: 1,
  fps: FPS,
  duration: 22,
  problems: [],
  tracks: [
    track("v1", "video", [titles("c_a", 0, 4), titles("c_b", 4, 10)]),
    track("v2", "video", [titles("c_c", 20, 22)]),
    track("a1", "audio", [{ id: "c_m", type: "media", asset: "assets/voice.wav", start: 2, end: 8, in: 1, out: 7 }]),
  ],
} satisfies TimelineView;
const layout = layoutTimeline(view);
const copy = (...ids: string[]) => copyClips(view, ids)!;
/** Edits as `[op, track, start]`. */
const placed = (edits: ReturnType<typeof pasteEdits>) =>
  edits!.map((edit) => (edit.op === "clip.copy" ? [edit.args.track, edit.args.start] : [edit.op, "kind" in edit.args ? edit.args.kind : null]));

describe("copyClips", () => {
  it("keeps clips whole as stored, without the derived end, and their spacing", () => {
    const copied = copy("c_b", "c_m");
    expect(copied).toMatchObject({ from: 2, span: 8 });
    expect(copied.clips.map((clip) => [clip.id, clip.track, clip.offset, clip.length])).toEqual([["c_b", "v1", 2, 6], ["c_m", "a1", 0, 6]]);
    expect(copied.clips[0]!.content).toEqual({ id: "c_b", type: "titles", start: 4, duration: 6 });
  });

  it("has nothing to keep for unknown clips", () => {
    expect(copyClips(view, ["c_gone"])).toBeNull();
  });
});

describe("pasteEdits", () => {
  it("pastes on the clips' own tracks when they have room", () => {
    expect(placed(pasteEdits(copy("c_a", "c_m"), layout, 12, FPS))).toEqual([["v1", 12], ["a1", 14]]);
  });

  it("goes to a free track above when its own is taken, else to a new one", () => {
    expect(placed(pasteEdits(copy("c_a"), layout, 5, FPS))).toEqual([["v2", 5]]);
    expect(placed(pasteEdits(copy("c_m"), layout, 5, FPS))).toEqual([["track.add", "audio"], [CREATED_TRACK, 5]]);
    // V1 is free at 20 s, but under V2 the pasted picture would be hidden.
    expect(placed(pasteEdits(copy("c_c"), layout, 20, FPS))).toEqual([["track.add", "video"], [CREATED_TRACK, 20]]);
  });
});

describe("duplicateEdits", () => {
  it("puts one clip right after itself, pushing its own track only when it has to", () => {
    expect(duplicateEdits(copy("c_b"), layout, FPS)).toEqual([{ op: "clip.copy", args: { clip: "c_b" } }]);
    expect(duplicateEdits(copy("c_a"), layout, FPS)).toEqual([{ op: "clip.copy", args: { clip: "c_a", ripple: true, rippleTracks: ["v1"] } }]);
  });

  it("repeats several clips after the last one", () => {
    expect(placed(duplicateEdits(copy("c_a", "c_b"), layout, FPS))).toEqual([["v1", 10], ["v1", 14]]);
  });
});

it("Paste only takes the clips while the system clipboard still holds them", () => {
  const text = clipClipboard.put(copy("c_a"));
  expect(clipClipboard.matching(`${text}\n`)?.clips).toHaveLength(1);
  expect(clipClipboard.matching("something copied later")).toBeNull();
});
