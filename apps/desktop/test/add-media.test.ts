import { describe, expect, it } from "vitest";
import { STILL_SECONDS, type TimelineMediaDeps, addMediaClips, mediaRanges, trackKindOf } from "../src/main/timeline-media.js";

// Seam under test (`main/timeline-media.ts`): how main puts project media on a video timeline from Files (#738), against a recording stand-in for
// the daemon.

type Track = { id: string; kind: "video" | "audio" | "subtitles" };

function harness(tracks: Track[], options: { refuse?: string; clips?: { id: string; start: number; end: number | null }[] } = {}) {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  let next = 0;
  let end = 10;
  const request = (async (method: string, params: Record<string, unknown>) => {
    calls.push({ method, params });
    if (method === "track.list") return { tracks };
    if (method === "timeline.show") return { fps: 30, tracks: [{ clips: options.clips ?? [] }] };
    if (method === "track.add") return { changes: { added: [`t_new${++next}`] } };
    if (method === "clip.add") {
      if (params["asset"] === options.refuse) throw new Error("clips overlap on the track");
      const from = (params["start"] as number | undefined) ?? end;
      end = from + 4;
      return { changes: { added: [`c_${++next}`], range: { from, to: end } } };
    }
    return {};
  }) as unknown as TimelineMediaDeps["request"];
  const deps: TimelineMediaDeps = { request, alone: (work) => work() };
  const of = (method: string) => calls.filter((call) => call.method === method).map((call) => call.params);
  return { calls, deps, of, methods: () => calls.map((call) => call.method) };
}

describe("trackKindOf", () => {
  it("puts sound on audio tracks and pictures on video tracks, nothing else", () => {
    expect(["mic.m4a", "take.MP4", "logo.png", "notes.md"].map((file) => trackKindOf(`assets/${file}`))).toEqual(["audio", "video", "video", null]);
  });
});

describe("addMediaClips", () => {
  it("adds a Video or Audio track to an empty timeline and appends each file there, in one transaction", async () => {
    const { deps, of, methods } = harness([]);
    const added = await addMediaClips("/p", "main", ["assets/shoot/k1/mic.m4a", "assets/shoot/k1/camera.mp4", "scripts/a.md"], deps);
    expect(added).toEqual({ clips: ["c_2", "c_4"], refused: [] });
    expect(methods()).toEqual(["tx.begin", "track.list", "track.add", "clip.add", "track.add", "clip.add", "tx.commit"]);
    expect(of("tx.begin")[0]).toMatchObject({ label: "Add 2 clips" });
    expect(of("track.add")).toEqual([
      { cwd: "/p", timeline: "main", kind: "audio", name: "Audio" },
      { cwd: "/p", timeline: "main", kind: "video", name: "Video" },
    ]);
    expect(of("clip.add")).toEqual([
      { cwd: "/p", timeline: "main", track: "t_new1", asset: "assets/shoot/k1/mic.m4a" },
      { cwd: "/p", timeline: "main", track: "t_new3", asset: "assets/shoot/k1/camera.mp4" },
    ]);
  });

  it("uses the first existing track of each kind, and gives a still image a length", async () => {
    const { deps, of } = harness([
      { id: "t_sub", kind: "subtitles" },
      { id: "t_v1", kind: "video" },
      { id: "t_v2", kind: "video" },
      { id: "t_a1", kind: "audio" },
    ]);
    await addMediaClips("/p", "main", ["assets/logo.png", "assets/song.wav"], deps);
    expect(of("track.add")).toEqual([]);
    expect(of("clip.add")).toEqual([
      { cwd: "/p", timeline: "main", track: "t_v1", asset: "assets/logo.png", duration: STILL_SECONDS },
      { cwd: "/p", timeline: "main", track: "t_a1", asset: "assets/song.wav" },
    ]);
  });

  it("drops on a track from the time there, one after the other; a file of the other kind goes to its own track", async () => {
    const { deps, of } = harness([
      { id: "t_v1", kind: "video" },
      { id: "t_a1", kind: "audio" },
    ]);
    await addMediaClips("/p", "main", ["assets/a.wav", "assets/b.wav", "assets/c.mp4"], deps, { track: "t_a1", start: 2 });
    expect(of("clip.add")).toEqual([
      { cwd: "/p", timeline: "main", track: "t_a1", asset: "assets/a.wav", start: 2 },
      { cwd: "/p", timeline: "main", track: "t_a1", asset: "assets/b.wav", start: 6 },
      { cwd: "/p", timeline: "main", track: "t_v1", asset: "assets/c.mp4" },
    ]);
  });

  it("reports a file the daemon refuses and still places the others", async () => {
    const { deps, methods } = harness([{ id: "t_a1", kind: "audio" }], { refuse: "assets/a.wav" });
    const added = await addMediaClips("/p", "main", ["assets/a.wav", "assets/b.wav"], deps);
    expect(added).toEqual({ clips: ["c_1"], refused: [{ asset: "assets/a.wav", message: "clips overlap on the track" }] });
    expect(methods().at(-1)).toBe("tx.commit");
  });

  it("inserts the marked stretch at the playhead: clips across it are split, later ones make room", async () => {
    const clips = [
      { id: "c_before", start: 0, end: 3 },
      { id: "c_across", start: 3, end: 9 },
      { id: "c_after", start: 9, end: 12 },
    ];
    const { deps, of, methods } = harness([{ id: "t_v1", kind: "video" }], { clips });
    await addMediaClips("/p", "main", ["assets/a.mp4", "assets/logo.png"], deps, { start: 5, insert: true }, { "assets/a.mp4": { in: 1, out: 2.5 } });
    expect(of("clip.split")).toEqual([{ cwd: "/p", timeline: "main", clip: "c_across", at: 5 }]);
    expect(of("clip.add")).toEqual([
      { cwd: "/p", timeline: "main", track: "t_v1", asset: "assets/a.mp4", start: 5, ripple: true, in: 1, out: 2.5 },
      { cwd: "/p", timeline: "main", track: "t_v1", asset: "assets/logo.png", start: 9, ripple: true, duration: STILL_SECONDS },
    ]);
    expect(methods().at(-1)).toBe("tx.commit");
  });

  it("leaves the timeline as it was when what was to be inserted is refused", async () => {
    const { deps, methods } = harness([{ id: "t_v1", kind: "video" }], { refuse: "assets/a.mp4", clips: [{ id: "c_1", start: 0, end: 9 }] });
    const added = await addMediaClips("/p", "main", ["assets/a.mp4"], deps, { start: 5, insert: true });
    expect(added.refused).toHaveLength(1);
    expect(methods().at(-1)).toBe("tx.abort");
  });

  it("keeps only real stretches of what the renderer sends", () => {
    expect(mediaRanges({ a: { in: 1, out: 2 }, b: { in: 2, out: 1 }, c: { in: "1", out: 2 }, d: null })).toEqual({ a: { in: 1, out: 2 } });
    expect(mediaRanges(undefined)).toEqual({});
  });

  it("does nothing without media", async () => {
    const { deps, methods } = harness([]);
    expect(await addMediaClips("/p", "main", ["scripts/a.md"], deps)).toEqual({ clips: [], refused: [] });
    expect(methods()).toEqual([]);
  });
});
