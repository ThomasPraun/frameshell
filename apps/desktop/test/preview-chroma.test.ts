import type { AssetInfo, TimelineView } from "@frameshell/protocol";
import type { Timeline } from "@frameshell/schema";
import { chromaKeyOf } from "@frameshell/schema/chroma-key";
import { describe, expect, it } from "vitest";
import { compileProgram, programAt, withoutChromaKey } from "../src/renderer/src/preview/program.js";
import { layoutTimeline } from "../src/renderer/src/timeline/layout.js";

// Seam under test: a clip's chroma key (ADR 0057) in the preview program and the clip settings, resolved as export
// resolves it. The shader that applies it is checked against an exported frame in e2e `chroma-key.spec.ts`.
const FPS = 30;
const asset = (path: string, still: boolean): AssetInfo => ({
  path,
  kind: "media",
  hash: `sha256:${path}`,
  state: "ready",
  error: null,
  media: { duration: still ? 0 : 600, format: still ? "png_pipe" : "mov,mp4", video: { codec: still ? "png" : "h264", width: 1920, height: 1080, fps: 30, vfr: false, still }, audio: null },
  proxy: still ? null : ".frameshell/proxies/talk.mp4",
  sidecar: null,
  waveform: null,
  thumbnails: null,
});
const assets = new Map([asset("assets/talk.mp4", false), asset("assets/cut.png", true)].map((entry) => [entry.path, entry]));
const GREEN = { color: "#00B140", tolerance: 0.7 };
const timeline = {
  schemaVersion: 1,
  id: "main",
  revision: 1,
  tracks: [
    { id: "v1", kind: "video", clips: [{ id: "c_plain", type: "media", asset: "assets/talk.mp4", start: 0, in: 0, out: 4 }] },
    { id: "v2", kind: "video", clips: [{ id: "c_talk", type: "media", asset: "assets/talk.mp4", start: 0, in: 0, out: 2, chromaKey: GREEN }, { id: "c_still", type: "media", asset: "assets/cut.png", start: 2, in: 0, out: 2, chromaKey: GREEN }] },
  ],
} as unknown as Timeline;
const view = {
  timeline: "main",
  path: "timelines/main.json",
  revision: 1,
  fps: FPS,
  duration: null,
  problems: [],
  tracks: timeline.tracks.map((track) => ({ ...track, name: null, follows: null, clips: ("clips" in track ? track.clips : []).map((clip) => ({ ...clip, end: clip.start + ("out" in clip ? clip.out - clip.in : 0) })) })),
} as unknown as TimelineView;
const RESOLVED = { color: "#00b140", tolerance: 0.7, softness: 0.25, spill: 1 };

describe("chroma key in the preview (ADR 0057)", () => {
  const program = compileProgram(view, assets, { resolution: { width: 1920, height: 1080 } });

  it("gives footage and stills the key export resolves, and other clips none", () => {
    expect(chromaKeyOf({ type: "media", chromaKey: GREEN })).toEqual(RESOLVED);
    expect(programAt(program, 15, 1)).toMatchObject({ kind: "media", clip: "c_talk", chromaKey: RESOLVED });
    expect(programAt(program, 75, 1)).toMatchObject({ kind: "still", clip: "c_still", chromaKey: RESOLVED });
    expect(programAt(program, 15, 0)).not.toHaveProperty("chromaKey");
  });

  it("shows only the clip being picked on as filmed", () => {
    const plain = withoutChromaKey(program, "c_talk");
    expect(programAt(plain, 15, 1)).not.toHaveProperty("chromaKey");
    expect(programAt(plain, 75, 1)).toMatchObject({ chromaKey: RESOLVED });
    expect(programAt(program, 15, 1)).toHaveProperty("chromaKey");
  });

  it("reaches the clip settings with every number", () => {
    const clips = layoutTimeline(view).rows.flatMap((row) => row.clips);
    expect(clips.find((clip) => clip.id === "c_talk")!.chromaKey).toEqual(RESOLVED);
    expect(clips.find((clip) => clip.id === "c_plain")!.chromaKey).toBeNull();
  });
});
