import { ErrorCode, RpcError, parseParams } from "@frameshell/protocol";
import { type Clip, type ClipTrack, type Timeline, createTimeline, parseTimeline } from "@frameshell/schema";
import { describe, expect, it } from "vitest";
import {
  type EditContext,
  type EditPoint,
  type OperationRequest,
  NestedTimelineError,
  type SourceInfo,
  applyOperation,
} from "../src/index.js";

// Seam under test: applyOperation(timeline, request, context). The context is an
// in-memory adapter standing in for the daemon's media probe, plugin host and files.

const SOURCES: Record<string, SourceInfo> = {
  "assets/talk.mp4": { duration: 10, video: true, audio: true },
  "assets/music.wav": { duration: 30, video: false, audio: true },
  "assets/logo.png": { duration: null, video: true, audio: false },
  "assets/short.mp4": { duration: 0.99, video: true, audio: true },
};

function context(overrides: Partial<EditContext> = {}): EditContext {
  let next = 0;
  return {
    fps: 30,
    source: async (asset) => {
      const info = SOURCES[asset];
      if (!info) throw new RpcError(ErrorCode.AssetNotFound, `${asset} not found`, { path: asset });
      return info;
    },
    nestedDuration: async (source) => {
      if (source === "timelines/intro.json") return 5;
      throw new NestedTimelineError("missing", [source], "", ["intro", "main"]);
    },
    clipTypes: async () =>
      new Map([
        [
          "hyperframes",
          { validateProps: async (props: Record<string, unknown>) => (typeof props["title"] === "string" ? null : "title: expected string") },
        ],
      ]),
    newId: (prefix) => `${prefix}_${String(++next).padStart(4, "0")}`,
    ...overrides,
  };
}

/** Parse args through the method registry like the daemon does, so defaults apply. */
function op<K extends OperationRequest["op"]>(name: K, args: Record<string, unknown>): OperationRequest {
  if (name === "timeline.patch") return { op: name, args } as OperationRequest;
  const { cwd: _cwd, timeline: _timeline, ...parsed } = parseParams(name as Exclude<K, "timeline.patch">, {
    cwd: process.cwd(),
    ...args,
  }) as Record<string, unknown>;
  return { op: name, args: parsed } as OperationRequest;
}

async function apply(timeline: Timeline, name: OperationRequest["op"], args: Record<string, unknown>, ctx = context()) {
  return applyOperation(timeline, op(name, args), ctx);
}

async function rejection(promise: Promise<unknown>): Promise<RpcError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof RpcError) return error;
    throw error;
  }
  throw new Error("expected a rejection");
}

/** Timeline with video track t_v and audio track t_a (ids fixed for readable assertions). */
function base(): Timeline {
  return {
    ...createTimeline("main"),
    tracks: [
      { id: "t_v", kind: "video", clips: [] },
      { id: "t_a", kind: "audio", clips: [] },
    ],
  };
}

function clipsOf(timeline: Timeline, track: string): Clip[] {
  const found = timeline.tracks.find((t) => t.id === track);
  if (!found || found.kind === "subtitles" || found.kind === "program") throw new Error(`no video or audio track ${track}`);
  return found.clips;
}

describe("track operations", () => {
  it("adds tracks on top by default, at an index when asked, and bumps the revision", async () => {
    const first = await apply(createTimeline("main"), "track.add", { kind: "video", name: "Camera" });
    expect(first.timeline.tracks).toEqual([{ id: "t_0001", kind: "video", name: "Camera", clips: [] }]);
    expect(first.timeline.revision).toBe(1);
    expect(first.changes).toMatchObject({ added: ["t_0001"], updated: [], removed: [], range: null });

    const second = await apply(first.timeline, "track.add", { kind: "audio", index: 0 }, context({ newId: () => "t_aud" }));
    expect(second.timeline.tracks.map((t) => t.id)).toEqual(["t_aud", "t_0001"]);
  });

  it("requires subtitle tracks to follow a clip track and refuses removing a followed track", async () => {
    const error = await rejection(apply(base(), "track.add", { kind: "subtitles" }));
    expect(error.code).toBe(ErrorCode.InvalidOperation);
    expect(error.message).toMatch(/follows.*Clip tracks here: t_v, t_a/);

    const { timeline } = await apply(base(), "track.add", { kind: "subtitles", follows: "t_v" }, context({ newId: () => "t_sub" }));
    const refused = await rejection(apply(timeline, "track.remove", { track: "t_v" }));
    expect(refused.message).toMatch(/t_sub follows t_v.*Remove t_sub first/);
  });

  it("adds a subtitle track with a style preset and position; only subtitle tracks take a style", async () => {
    const { timeline } = await apply(
      base(),
      "track.add",
      { kind: "subtitles", follows: "t_v", style: { preset: "big-keyword", position: "top" } },
      context({ newId: () => "t_sub" }),
    );
    expect(timeline.tracks.at(-1)).toEqual({ id: "t_sub", kind: "subtitles", follows: "t_v", style: { preset: "big-keyword", position: "top" } });
    const refused = await rejection(apply(base(), "track.add", { kind: "video", style: { preset: "plain" } }));
    expect(refused.message).toMatch(/only subtitle tracks take `style`/);
    // Unknown presets fail param validation, listing the valid ones.
    expect(() => op("track.add", { kind: "subtitles", follows: "t_v", style: { preset: "neon" } })).toThrow(/big-keyword.*plain/);
  });

  it("track.set changes a subtitle track's style field by field, its followed track and name; the inverse restores them", async () => {
    const { timeline } = await apply(base(), "track.add", { kind: "subtitles", follows: "t_v", style: { preset: "plain" } }, context({ newId: () => "t_sub" }));
    const styled = await apply(timeline, "track.set", { track: "t_sub", style: { position: "center" } });
    expect(styled.timeline.tracks.at(-1)).toEqual({ id: "t_sub", kind: "subtitles", follows: "t_v", style: { preset: "plain", position: "center" } });
    expect(styled.changes).toMatchObject({ added: [], updated: ["t_sub"], removed: [], range: null });
    const moved = await apply(styled.timeline, "track.set", { track: "t_sub", follows: "t_a", name: "Captions", style: { preset: "big-keyword" } });
    expect(moved.timeline.tracks.at(-1)).toEqual({
      id: "t_sub",
      kind: "subtitles",
      name: "Captions",
      follows: "t_a",
      style: { preset: "big-keyword", position: "center" },
    });
    const undone = await apply(moved.timeline, "timeline.patch", moved.inverse.args);
    expect(undone.timeline.tracks).toEqual(styled.timeline.tracks);
    const unnamed = await apply(moved.timeline, "track.set", { track: "t_sub", name: null });
    expect(unnamed.timeline.tracks.at(-1)).not.toHaveProperty("name");
  });

  it("track.set refuses a style or follows on clip tracks, a subtitle track to follow, and no change at all", async () => {
    const { timeline } = await apply(base(), "track.add", { kind: "subtitles", follows: "t_v" }, context({ newId: () => "t_sub" }));
    expect((await rejection(apply(timeline, "track.set", { track: "t_v", style: { preset: "plain" } }))).message).toMatch(/only subtitle tracks take `style`/);
    expect((await rejection(apply(timeline, "track.set", { track: "t_v", follows: "t_a" }))).message).toMatch(/only subtitle tracks take `follows`/);
    expect((await rejection(apply(timeline, "track.set", { track: "t_sub", follows: "t_sub" }))).message).toMatch(/t_sub is a subtitle track/);
    expect((await rejection(apply(timeline, "track.set", { track: "t_sub" }))).message).toMatch(/nothing to change/);
    const renamed = await apply(timeline, "track.set", { track: "t_v", name: "Camera" });
    expect(renamed.timeline.tracks[0]).toEqual({ id: "t_v", kind: "video", name: "Camera", clips: [] });
  });

  it("track.set mutes and hides a track, stores only true, and the inverse restores the track as it was", async () => {
    const muted = await apply(base(), "track.set", { track: "t_v", muted: true, hidden: true });
    expect(muted.timeline.tracks[0]).toEqual({ id: "t_v", kind: "video", muted: true, hidden: true, clips: [] });
    expect(muted.changes).toMatchObject({ updated: ["t_v"] });
    const undone = await apply(muted.timeline, "timeline.patch", muted.inverse.args);
    expect(undone.timeline.tracks[0]).toEqual({ id: "t_v", kind: "video", clips: [] });
    const shown = await apply(muted.timeline, "track.set", { track: "t_v", hidden: false });
    expect(shown.timeline.tracks[0]).toEqual({ id: "t_v", kind: "video", muted: true, clips: [] });
    const audio = await apply(base(), "track.set", { track: "t_a", muted: true });
    expect(audio.timeline.tracks[1]).toMatchObject({ id: "t_a", muted: true });
  });

  it("track.set refuses to hide an audio track and to mute or hide a subtitle track", async () => {
    const { timeline } = await apply(base(), "track.add", { kind: "subtitles", follows: "t_v" }, context({ newId: () => "t_sub" }));
    expect((await rejection(apply(timeline, "track.set", { track: "t_a", hidden: true }))).message).toMatch(/audio tracks have no picture to hide/);
    expect((await rejection(apply(timeline, "track.set", { track: "t_sub", hidden: true }))).message).toMatch(/subtitles tracks have no picture/);
    expect((await rejection(apply(timeline, "track.set", { track: "t_sub", muted: true }))).message).toMatch(/subtitle tracks have no sound/);
  });

  it("an audio track with `hidden` is not a valid timeline file", () => {
    const file = { ...base(), tracks: [{ id: "t_a", kind: "audio", hidden: true, clips: [] }] };
    expect(parseTimeline(file)).toMatchObject({ ok: false, error: expect.stringMatching(/audio tracks have no picture to hide/) });
    expect(parseTimeline({ ...file, tracks: [{ id: "t_v", kind: "video", muted: true, hidden: true, clips: [] }] })).toMatchObject({ ok: true });
  });

  describe("behind (ADR 0032)", () => {
    /** Plate t_v, audio t_a, title track t_t on top. */
    const stacked = async () => (await apply(base(), "track.add", { kind: "video", name: "Title" }, context({ newId: () => "t_t" }))).timeline;

    it("track.set puts a video track behind a lower video track's subject, null clears it, and the inverse restores it", async () => {
      const set = await apply(await stacked(), "track.set", { track: "t_t", behind: "t_v" });
      expect(set.timeline.tracks[2]).toEqual({ id: "t_t", kind: "video", name: "Title", behind: "t_v", clips: [] });
      expect(set.changes).toMatchObject({ updated: ["t_t"] });
      expect(set.warnings).toEqual([]);
      const undone = await apply(set.timeline, "timeline.patch", set.inverse.args);
      expect(undone.timeline.tracks[2]).toEqual({ id: "t_t", kind: "video", name: "Title", clips: [] });
      const cleared = await apply(set.timeline, "track.set", { track: "t_t", behind: null });
      expect(cleared.timeline.tracks[2]).toEqual({ id: "t_t", kind: "video", name: "Title", clips: [] });
    });

    it("track.set refuses a plate that is missing, itself, above, not video, and behind on a track that is not video", async () => {
      const timeline = await stacked();
      expect(await rejection(apply(timeline, "track.set", { track: "t_t", behind: "t_none" }))).toMatchObject({ code: ErrorCode.TrackNotFound });
      expect((await rejection(apply(timeline, "track.set", { track: "t_t", behind: "t_t" }))).message).toMatch(/cannot go behind its own subject/);
      expect((await rejection(apply(timeline, "track.set", { track: "t_v", behind: "t_t" }))).message).toMatch(/t_t is above t_v; it must be lower/);
      expect((await rejection(apply(timeline, "track.set", { track: "t_t", behind: "t_a" }))).message).toMatch(/plate must be a video track; t_a is an audio track/);
      expect((await rejection(apply(timeline, "track.set", { track: "t_a", behind: "t_v" }))).message).toMatch(/audio tracks cannot go behind a subject/);
      // Checked after the move: lowered to the bottom, nothing is below it.
      const hint = await rejection(apply(timeline, "track.set", { track: "t_t", index: 0, behind: "t_v" }));
      expect(hint.message).toMatch(/t_v is above t_t/);
      expect(hint.data).toMatchObject({ field: "behind", hint: "Video tracks below t_t: none, add one first." });
    });

    it("removing or moving the plate clears behind in the same operation, with a warning; revert brings both back", async () => {
      const { timeline } = await apply(await stacked(), "track.set", { track: "t_t", behind: "t_v" });
      const removed = await apply(timeline, "track.remove", { track: "t_v" });
      expect(removed.timeline.tracks.find((track) => track.id === "t_t")).toEqual({ id: "t_t", kind: "video", name: "Title", clips: [] });
      expect(removed.warnings).toEqual(["track t_t no longer sits behind the subject of t_v: t_v is gone. `revert` brings it back."]);
      const back = await apply(removed.timeline, "timeline.patch", removed.inverse.args);
      expect(back.timeline.tracks).toEqual(timeline.tracks);
      expect(back.warnings).toEqual([]);
      const moved = await apply(timeline, "track.set", { track: "t_v", index: 2 });
      expect(moved.timeline.tracks.map((track) => track.id)).toEqual(["t_a", "t_t", "t_v"]);
      expect(moved.timeline.tracks[1]).not.toHaveProperty("behind");
      expect(moved.warnings).toEqual(["track t_t no longer sits behind the subject of t_v: t_v is no longer below it. `revert` brings it back."]);
      // Moving the plate within the stack, still below, keeps it.
      const kept = await apply(timeline, "track.set", { track: "t_a", index: 0 });
      expect(kept.timeline.tracks[2]).toMatchObject({ id: "t_t", behind: "t_v" });
      expect(kept.warnings).toEqual([]);
    });

    it("a patch that sets behind to no lower video track is refused, not cleared", async () => {
      const timeline = await stacked();
      for (const plate of ["t_a", "t_none"]) {
        const patch = { tracks: [{ id: "t_t", track: { id: "t_t", kind: "video" as const, name: "Title", behind: plate, clips: [] } }] };
        expect((await rejection(apply(timeline, "timeline.patch", patch))).message).toMatch(/must name a video track listed before this one/);
      }
    });

    it("a timeline file whose behind names no lower video track, or sits on an audio track, is not valid", () => {
      const tracks = (behind: string, kind: "video" | "audio" = "video") => [
        { id: "t_v", kind: "video", clips: [] },
        { id: "t_a", kind: "audio", clips: [] },
        { id: "t_t", kind, behind, clips: [] },
      ];
      expect(parseTimeline({ ...base(), tracks: tracks("t_v") })).toMatchObject({ ok: true });
      for (const plate of ["t_a", "t_t", "t_none"]) {
        expect(parseTimeline({ ...base(), tracks: tracks(plate) })).toMatchObject({ ok: false, error: expect.stringMatching(/must name a video track listed before this one/) });
      }
      expect(parseTimeline({ ...base(), tracks: tracks("t_v", "audio") })).toMatchObject({ ok: false, error: expect.stringMatching(/`behind` is for video tracks/) });
    });
  });

  it("track.set moves a track in the stack, keeping the others' order; the inverse moves it back", async () => {
    const { timeline } = await apply(base(), "track.add", { kind: "video", name: "Logo" }, context({ newId: () => "t_logo" }));
    const lowered = await apply(timeline, "track.set", { track: "t_logo", index: 0 });
    expect(lowered.timeline.tracks.map((track) => track.id)).toEqual(["t_logo", "t_v", "t_a"]);
    const undone = await apply(lowered.timeline, "timeline.patch", lowered.inverse.args);
    expect(undone.timeline.tracks.map((track) => track.id)).toEqual(["t_v", "t_a", "t_logo"]);
    const past = await rejection(apply(timeline, "track.set", { track: "t_logo", index: 3 }));
    expect(past.message).toMatch(/index 3 is past the top/);
    expect(past.data).toMatchObject({ field: "index", valid: { min: 0, max: 2 } });
  });

  it("refuses to remove a track with clips unless forced, and names missing tracks", async () => {
    const { timeline } = await apply(base(), "clip.add", { track: "t_v", asset: "assets/talk.mp4" });
    expect((await rejection(apply(timeline, "track.remove", { track: "t_v" }))).message).toMatch(/1 clip.*force: true/);
    const forced = await apply(timeline, "track.remove", { track: "t_v", force: true });
    expect(forced.changes).toMatchObject({ removed: ["t_v"], range: { from: 0, to: 10 } });

    const missing = await rejection(apply(base(), "track.remove", { track: "t_x" }));
    expect(missing.code).toBe(ErrorCode.TrackNotFound);
    expect(missing.data).toEqual({ track: "t_x", available: ["t_v", "t_a"] });
  });
});

describe("clip.add", () => {
  it("snaps times to the 30 fps grid with 3 decimals and defaults to the whole asset", async () => {
    const { timeline, changes } = await apply(base(), "clip.add", { track: "t_v", asset: "assets/talk.mp4", start: 1.01, in: 3.21, out: 7.74 });
    expect(clipsOf(timeline, "t_v")).toEqual([
      { id: "c_0001", type: "media", asset: "assets/talk.mp4", start: 1, in: 3.2, out: 7.733 },
    ]);
    expect(changes).toEqual({ added: ["c_0001"], updated: [], removed: [], range: { from: 1, to: 5.533 } });

    const whole = await apply(base(), "clip.add", { track: "t_a", asset: "assets/music.wav" });
    expect(clipsOf(whole.timeline, "t_a")[0]).toMatchObject({ start: 0, in: 0, out: 30 });
  });

  it("appends after the track's last clip when start is omitted, counting speed", async () => {
    const one = await apply(base(), "clip.add", { track: "t_v", asset: "assets/talk.mp4", in: 0, out: 3, speed: 1.5 });
    const two = await apply(one.timeline, "clip.add", { track: "t_v", asset: "assets/talk.mp4", in: 5, out: 6 });
    expect(clipsOf(two.timeline, "t_v").map((c) => c.start)).toEqual([0, 2]);
  });

  it("rejects an out past the source with the valid range, but clamps a request for the full length", async () => {
    const error = await rejection(apply(base(), "clip.add", { track: "t_v", asset: "assets/talk.mp4", out: 12 }));
    expect(error.code).toBe(ErrorCode.InvalidOperation);
    expect(error.message).toMatch(/out 12 is past the end of assets\/talk\.mp4 \(10 s.*Valid out: 0\.033 to 10 s/);
    expect(error.data).toMatchObject({ op: "clip.add", field: "out", valid: { min: 0.033, max: 10 } });

    // 0.99 s = 29.7 frames: the grid end is frame 29 (0.967), and asking for 0.99 means "all of it".
    const full = await apply(base(), "clip.add", { track: "t_v", asset: "assets/short.mp4", out: 0.99 });
    expect(clipsOf(full.timeline, "t_v")[0]).toMatchObject({ out: 0.967 });
  });

  it("rejects overlapping clips with both ranges and a fix", async () => {
    const { timeline } = await apply(base(), "clip.add", { track: "t_v", asset: "assets/talk.mp4", start: 0, out: 4 });
    const error = await rejection(apply(timeline, "clip.add", { track: "t_v", asset: "assets/talk.mp4", start: 3.5 }));
    expect(error.message).toMatch(/c_0001 \(0–4\) and c_0002 \(3\.5–13\.5\) would overlap on track t_v.*start the later one at 4 or after/);
  });

  it("accepts clips that touch: end frame = next start frame", async () => {
    const one = await apply(base(), "clip.add", { track: "t_v", asset: "assets/talk.mp4", out: 1 / 3 });
    const end = clipsOf(one.timeline, "t_v")[0]!;
    expect(end).toMatchObject({ out: 0.333 });
    await expect(apply(one.timeline, "clip.add", { track: "t_v", asset: "assets/talk.mp4", start: 0.333 })).resolves.toBeDefined();
  });

  it("checks the track kind against the asset's streams", async () => {
    const error = await rejection(apply(base(), "clip.add", { track: "t_v", asset: "assets/music.wav" }));
    expect(error.message).toMatch(/no video stream; it belongs on an audio track/);
  });

  it("needs a duration for still images", async () => {
    expect((await rejection(apply(base(), "clip.add", { track: "t_v", asset: "assets/logo.png" }))).message).toMatch(/Pass `duration`/);
    const { timeline } = await apply(base(), "clip.add", { track: "t_v", asset: "assets/logo.png", duration: 2.5 });
    expect(clipsOf(timeline, "t_v")[0]).toMatchObject({ in: 0, out: 2.5 });
  });

  it("gives still images and adapter clips one frame without a duration in an image project", async () => {
    const image = context({ defaultStillDuration: 1 / 30 });
    const still = await apply(base(), "clip.add", { track: "t_v", asset: "assets/logo.png" }, image);
    expect(clipsOf(still.timeline, "t_v")[0]).toMatchObject({ in: 0, out: 0.033 });
    const card = await apply(base(), "clip.add", { track: "t_v", type: "hyperframes", source: "compositions/card.html", props: { title: "Hola" } }, image);
    expect(clipsOf(card.timeline, "t_v")[0]).toMatchObject({ type: "hyperframes", duration: 0.033 });
    const video = await apply(base(), "clip.add", { track: "t_v", asset: "assets/talk.mp4" }, image);
    expect(clipsOf(video.timeline, "t_v")[0]).toMatchObject({ out: 10 });
  });

  it("validates adapter clip types and their props through the registered adapter", async () => {
    const unknown = await rejection(apply(base(), "clip.add", { track: "t_v", type: "remotion", duration: 2 }));
    expect(unknown.message).toMatch(/clip type "remotion" is not registered \(available: media, timeline, hyperframes\).*plugin install/);

    const badProps = await rejection(apply(base(), "clip.add", { track: "t_v", type: "hyperframes", duration: 2, props: { title: 3 } }));
    expect(badProps.message).toMatch(/invalid props for hyperframes: title: expected string/);

    const { timeline } = await apply(base(), "clip.add", {
      track: "t_v",
      type: "hyperframes",
      source: "compositions/hyperframes/intro/index.html",
      duration: 8,
      props: { title: "Hola" },
      transform: { opacity: 0.5 },
    });
    expect(clipsOf(timeline, "t_v")[0]).toEqual({
      id: "c_0001",
      type: "hyperframes",
      source: "compositions/hyperframes/intro/index.html",
      start: 0,
      duration: 8,
      props: { title: "Hola" },
      transform: { opacity: 0.5 },
    });
  });

  it("places nested timelines, bounded by the nested duration", async () => {
    const { timeline } = await apply(base(), "clip.add", { track: "t_v", type: "timeline", source: "timelines/intro.json", start: 2 });
    const next = await apply(timeline, "clip.add", { track: "t_v", asset: "assets/talk.mp4" });
    expect(clipsOf(next.timeline, "t_v").map((c) => c.start)).toEqual([2, 7]);
    const error = await rejection(apply(base(), "clip.add", { track: "t_v", type: "timeline", source: "timelines/intro.json", in: 4, duration: 2 }));
    expect(error.data).toMatchObject({ field: "duration", valid: { max: 1 } });
  });
});

describe("clip.move, trim, split, remove, set", () => {
  async function withClip(args: Record<string, unknown> = {}) {
    return (await apply(base(), "clip.add", { track: "t_v", asset: "assets/talk.mp4", start: 10, in: 2, out: 8, ...args })).timeline;
  }

  it("moves a clip in time and to another track of the same kind only", async () => {
    const withV2 = (await apply(await withClip(), "track.add", { kind: "video" }, context({ newId: () => "t_v2" }))).timeline;
    const { timeline, changes } = await apply(withV2, "clip.move", { clip: "c_0001", start: 1, track: "t_v2" });
    expect(clipsOf(timeline, "t_v")).toEqual([]);
    expect(clipsOf(timeline, "t_v2")[0]).toMatchObject({ id: "c_0001", start: 1 });
    expect(changes).toMatchObject({ updated: ["c_0001"], range: { from: 1, to: 16 } });
    expect((await rejection(apply(withV2, "clip.move", { clip: "c_0001", track: "t_a" }))).message).toMatch(/Pick a video track: t_v, t_v2/);
  });

  it("trims the head by source time keeping kept frames in place, and the tail by timeline time", async () => {
    const head = await apply(await withClip(), "clip.trim", { clip: "c_0001", in: 3 });
    expect(clipsOf(head.timeline, "t_v")[0]).toMatchObject({ start: 11, in: 3, out: 8 });
    const tail = await apply(head.timeline, "clip.trim", { clip: "c_0001", end: 14.5 });
    expect(clipsOf(tail.timeline, "t_v")[0]).toMatchObject({ start: 11, in: 3, out: 6.5 });
  });

  it("refuses a head extension before source time 0 with the valid range", async () => {
    const error = await rejection(apply(await withClip(), "clip.trim", { clip: "c_0001", start: 5 }));
    expect(error.data).toMatchObject({ field: "start", valid: { min: 8, max: 15.967 } });
  });

  it("splits at a timeline time: left keeps the id, right continues the source", async () => {
    const { timeline, changes } = await apply(await withClip({ speed: 2 }), "clip.split", { clip: "c_0001", at: 11 });
    expect(clipsOf(timeline, "t_v")).toEqual([
      { id: "c_0001", type: "media", asset: "assets/talk.mp4", start: 10, in: 2, out: 4, speed: 2 },
      { id: "c_0002", type: "media", asset: "assets/talk.mp4", start: 11, in: 4, out: 8, speed: 2 },
    ]);
    expect(changes).toMatchObject({ added: ["c_0002"], updated: ["c_0001"] });
    const outside = await rejection(apply(timeline, "clip.split", { clip: "c_0001", at: 12 }));
    expect(outside.data).toMatchObject({ field: "at", valid: { min: 10.033, max: 10.967 } });
  });

  it("sets audio, transform, speed and scriptRef; speed moves the end and is checked for overlaps", async () => {
    const { timeline } = await apply(await withClip(), "clip.set", {
      clip: "c_0001",
      gain: -6,
      transform: { scale: 0.5 },
      scriptRef: "scripts/s.md#intro",
    });
    expect(clipsOf(timeline, "t_v")[0]).toMatchObject({ audio: { gain: -6 }, transform: { scale: 0.5 }, scriptRef: "scripts/s.md#intro" });
    const cleared = await apply(timeline, "clip.set", { clip: "c_0001", scriptRef: null, muted: true });
    expect(clipsOf(cleared.timeline, "t_v")[0]).toMatchObject({ audio: { gain: -6, muted: true } });
    expect(clipsOf(cleared.timeline, "t_v")[0]).not.toHaveProperty("scriptRef");

    const blocked = (await apply(timeline, "clip.add", { track: "t_v", asset: "assets/talk.mp4", start: 17 })).timeline;
    expect((await rejection(apply(blocked, "clip.set", { clip: "c_0001", speed: 0.5 }))).message).toMatch(/would overlap/);
  });

  it("replaces and clears a media clip's audio effects as given; both halves of a split keep them (ADR 0031)", async () => {
    const effects = [{ kind: "highpass", frequency: 90 }, { kind: "compressor", ratio: 3 }];
    const { timeline } = await apply(await withClip({ gain: -2 }), "clip.set", { clip: "c_0001", audioEffects: effects });
    expect(clipsOf(timeline, "t_v")[0]).toMatchObject({ audio: { gain: -2, effects } });
    expect(parseTimeline(timeline).ok).toBe(true);
    const replaced = (await apply(timeline, "clip.set", { clip: "c_0001", audioEffects: [{ kind: "denoise" }] })).timeline;
    expect(clipsOf(replaced, "t_v")[0]).toMatchObject({ audio: { gain: -2, effects: [{ kind: "denoise" }] } });
    const split = (await apply(replaced, "clip.split", { clip: "c_0001", at: 12 })).timeline;
    expect(clipsOf(split, "t_v").map((clip) => clip.audio)).toEqual([
      { gain: -2, effects: [{ kind: "denoise" }] },
      { gain: -2, effects: [{ kind: "denoise" }] },
    ]);
    const cleared = (await apply(replaced, "clip.set", { clip: "c_0001", audioEffects: null })).timeline;
    expect(clipsOf(cleared, "t_v")[0]!.audio).toEqual({ gain: -2 });
    const bare = (await apply(await withClip(), "clip.set", { clip: "c_0001", audioEffects: [{ kind: "denoise" }] })).timeline;
    expect(clipsOf((await apply(bare, "clip.set", { clip: "c_0001", audioEffects: null })).timeline, "t_v")[0]).not.toHaveProperty("audio");

    const nested = (await apply(base(), "clip.add", { track: "t_v", type: "timeline", source: "timelines/intro.json" })).timeline;
    const refused = await rejection(apply(nested, "clip.set", { clip: "c_0001", audioEffects: [{ kind: "denoise" }] }));
    expect(refused.message).toMatch(/only media clips take `audioEffects`/);
    const outOfRange = await rejection(apply(timeline, "clip.set", { clip: "c_0001", audioEffects: [{ kind: "highpass", frequency: 5 }] }));
    expect(outOfRange.code).toBe(ErrorCode.InvalidParams);
  });

  it("sets and removes a media clip's audio fades in ms; the inverse restores them; a split drops them at the new cut (#585)", async () => {
    const before = await withClip({ gain: -2 });
    const set = await apply(before, "clip.set", { clip: "c_0001", audioFadeInMs: 12, audioFadeOutMs: 12.5 });
    expect(clipsOf(set.timeline, "t_v")[0]!.audio).toEqual({ gain: -2, fadeInMs: 12, fadeOutMs: 12.5 });
    expect(parseTimeline(set.timeline).ok).toBe(true);
    const undone = (await applyOperation(set.timeline, set.inverse, context())).timeline;
    expect(clipsOf(undone, "t_v")[0]!.audio).toEqual({ gain: -2 });

    const split = (await apply(set.timeline, "clip.split", { clip: "c_0001", at: 12 })).timeline;
    expect(clipsOf(split, "t_v").map((clip) => clip.audio)).toEqual([
      { gain: -2, fadeInMs: 12 },
      { gain: -2, fadeOutMs: 12.5 },
    ]);
    const removed = (await apply(set.timeline, "clip.set", { clip: "c_0001", audioFadeInMs: 0 })).timeline;
    expect(clipsOf(removed, "t_v")[0]!.audio).toEqual({ gain: -2, fadeOutMs: 12.5 });
    const bare = (await apply(await withClip(), "clip.set", { clip: "c_0001", audioFadeOutMs: 5 })).timeline;
    expect(clipsOf((await apply(bare, "clip.set", { clip: "c_0001", audioFadeOutMs: 0 })).timeline, "t_v")[0]).not.toHaveProperty("audio");

    const added = (await apply(base(), "clip.add", { track: "t_a", asset: "assets/music.wav", out: 2, audioFadeInMs: 12, audioFadeOutMs: 12 })).timeline;
    expect(clipsOf(added, "t_a")[0]!.audio).toEqual({ fadeInMs: 12, fadeOutMs: 12 });

    const nested = (await apply(base(), "clip.add", { track: "t_v", type: "timeline", source: "timelines/intro.json" })).timeline;
    expect((await rejection(apply(nested, "clip.set", { clip: "c_0001", audioFadeInMs: 12 }))).message).toMatch(/only media clips take audio fades/);
    const card = rejection(apply(base(), "clip.add", { track: "t_v", type: "hyperframes", duration: 2, audioFadeInMs: 12 }));
    expect((await card).message).toMatch(/take no `audioFadeInMs`/);
    expect((await rejection(apply(before, "clip.set", { clip: "c_0001", audioFadeInMs: -1 }))).code).toBe(ErrorCode.InvalidParams);
  });

  it("merges a media clip's grade field by field, removes a field with null, clears it, refuses audio tracks (ADR 0031)", async () => {
    const footage = await withClip();
    const warm = await apply(footage, "clip.set", { clip: "c_0001", grade: { temperature: 0.3, lut: "luts/warm.cube" } });
    expect(clipsOf(warm.timeline, "t_v")[0]).toMatchObject({ grade: { temperature: 0.3, lut: "luts/warm.cube" } });
    expect(warm.warnings).toEqual([]);
    expect(parseTimeline(warm.timeline).ok).toBe(true);
    const merged = (await apply(warm.timeline, "clip.set", { clip: "c_0001", grade: { exposure: -0.5, lut: null } })).timeline;
    expect(clipsOf(merged, "t_v")[0]!).toMatchObject({ grade: { temperature: 0.3, exposure: -0.5 } });
    expect((clipsOf(merged, "t_v")[0] as { grade?: object }).grade).not.toHaveProperty("lut");
    const cleared = (await apply(merged, "clip.set", { clip: "c_0001", grade: null })).timeline;
    expect(clipsOf(cleared, "t_v")[0]).not.toHaveProperty("grade");
    const lutOnly = (await apply(footage, "clip.set", { clip: "c_0001", grade: { lut: "luts/warm.cube" } })).timeline;
    const emptied = (await apply(lutOnly, "clip.set", { clip: "c_0001", grade: { lut: null } })).timeline;
    expect(clipsOf(emptied, "t_v")[0]).not.toHaveProperty("grade");

    expect((await rejection(apply(footage, "clip.set", { clip: "c_0001", grade: { contrast: 9 } }))).code).toBe(ErrorCode.InvalidParams);
    expect((await rejection(apply(footage, "clip.set", { clip: "c_0001", grade: { lut: "luts/warm.png" } }))).code).toBe(ErrorCode.InvalidParams);
    for (const outside of ["/luts/warm.cube", "C:\\luts\\warm.cube", "../warm.cube", "luts/../../warm.cube", "..\\warm.cube"]) {
      expect((await rejection(apply(footage, "clip.set", { clip: "c_0001", grade: { lut: outside } }))).message).toMatch(/is outside the project/);
    }
    const inside = (await apply(footage, "clip.set", { clip: "c_0001", grade: { lut: "luts/old/../warm.cube" } })).timeline;
    expect(clipsOf(inside, "t_v")[0]).toMatchObject({ grade: { lut: "luts/old/../warm.cube" } });
    const sound = (await apply(base(), "clip.add", { track: "t_a", asset: "assets/music.wav", out: 2 })).timeline;
    expect((await rejection(apply(sound, "clip.set", { clip: "c_0001", grade: { exposure: 1 } }))).message).toMatch(/audio tracks take no `grade`/);
  });

  it("grades generated and nested timeline clips on video tracks, with their inverse (ADR 0031)", async () => {
    const card = (await apply(base(), "clip.add", { track: "t_v", type: "hyperframes", duration: 2, props: { title: "A" } })).timeline;
    const graded = await apply(card, "clip.set", { clip: "c_0001", grade: { exposure: 1, lut: "luts/warm.cube" } });
    expect(clipsOf(graded.timeline, "t_v")[0]).toMatchObject({ type: "hyperframes", grade: { exposure: 1, lut: "luts/warm.cube" } });
    expect(graded.warnings).toEqual([]);
    expect(parseTimeline(graded.timeline).ok).toBe(true);
    expect(clipsOf((await applyOperation(graded.timeline, graded.inverse, context())).timeline, "t_v")[0]).not.toHaveProperty("grade");

    const nested = (await apply(base(), "clip.add", { track: "t_v", type: "timeline", source: "timelines/intro.json" })).timeline;
    const host = await apply(nested, "clip.set", { clip: "c_0001", grade: { saturation: 0 } });
    expect(clipsOf(host.timeline, "t_v")[0]).toMatchObject({ type: "timeline", grade: { saturation: 0 } });
    expect(parseTimeline(host.timeline).ok).toBe(true);
    expect(clipsOf((await apply(host.timeline, "clip.set", { clip: "c_0001", grade: null })).timeline, "t_v")[0]).not.toHaveProperty("grade");
  });

  it("merges a vignette field by field into media and generated clips, clears it, refuses nested timelines and audio (ADR 0043)", async () => {
    const footage = (await apply(await withClip(), "clip.set", { clip: "c_0001", grade: { exposure: 0.5 } })).timeline;
    const set = await apply(footage, "clip.set", { clip: "c_0001", vignette: { strength: 0.4, radius: 0.9 } });
    expect(clipsOf(set.timeline, "t_v")[0]).toMatchObject({ grade: { exposure: 0.5 }, vignette: { strength: 0.4, radius: 0.9 } });
    expect(set.warnings).toEqual([]);
    expect(parseTimeline(set.timeline).ok).toBe(true);
    const merged = (await apply(set.timeline, "clip.set", { clip: "c_0001", vignette: { softness: 0 } })).timeline;
    expect((clipsOf(merged, "t_v")[0] as { vignette?: object }).vignette).toEqual({ strength: 0.4, radius: 0.9, softness: 0 });
    const undone = (await applyOperation(merged, set.inverse, context())).timeline;
    expect(clipsOf(undone, "t_v")[0]).not.toHaveProperty("vignette");
    const cleared = (await apply(merged, "clip.set", { clip: "c_0001", vignette: null })).timeline;
    expect(clipsOf(cleared, "t_v")[0]).not.toHaveProperty("vignette");
    expect(clipsOf(cleared, "t_v")[0]).toMatchObject({ grade: { exposure: 0.5 } });
    // `{}`: the defaults.
    expect(clipsOf((await apply(footage, "clip.set", { clip: "c_0001", vignette: {} })).timeline, "t_v")[0]).toMatchObject({ vignette: {} });
    expect((await rejection(apply(footage, "clip.set", { clip: "c_0001", vignette: { radius: 2 } }))).code).toBe(ErrorCode.InvalidParams);
    const formats = context({
      formats: [
        { id: "16x9", width: 1920, height: 1080 },
        { id: "9x16", width: 1080, height: 1920 },
      ],
    });
    const perFormat = rejection(apply(footage, "clip.set", { clip: "c_0001", vignette: { strength: 0.3 }, format: "9x16" }, formats));
    expect((await perFormat).message).toMatch(/`vignette` is shared by every format/);

    const card = (await apply(footage, "clip.add", { track: "t_v", type: "hyperframes", duration: 2, start: 30, props: { title: "A" } })).timeline;
    const lit = (await apply(card, "clip.set", { clip: "c_0002", vignette: { strength: 0.2 } })).timeline;
    expect(clipsOf(lit, "t_v")[1]).toMatchObject({ type: "hyperframes", vignette: { strength: 0.2 } });
    expect(parseTimeline(lit).ok).toBe(true);
    const nested = (await apply(base(), "clip.add", { track: "t_v", type: "timeline", source: "timelines/intro.json" })).timeline;
    expect((await rejection(apply(nested, "clip.set", { clip: "c_0001", vignette: { strength: 0.3 } }))).message).toMatch(/nested timeline clips take no `vignette`/);
    const music = (await apply(base(), "clip.add", { track: "t_a", asset: "assets/music.wav", out: 2 })).timeline;
    expect((await rejection(apply(music, "clip.set", { clip: "c_0001", vignette: { strength: 0.3 } }))).message).toMatch(/audio tracks take no `vignette`/);
  });

  it("merges grain field by field into media and generated clips, clears it, refuses nested timelines and audio (ADR 0043)", async () => {
    const footage = (await apply(await withClip(), "clip.set", { clip: "c_0001", vignette: { strength: 0.5 } })).timeline;
    const set = await apply(footage, "clip.set", { clip: "c_0001", grain: { amount: 0.4, size: 2 } });
    expect(clipsOf(set.timeline, "t_v")[0]).toMatchObject({ vignette: { strength: 0.5 }, grain: { amount: 0.4, size: 2 } });
    expect(set.warnings).toEqual([]);
    expect(parseTimeline(set.timeline).ok).toBe(true);
    const merged = (await apply(set.timeline, "clip.set", { clip: "c_0001", grain: { seed: 42 } })).timeline;
    expect((clipsOf(merged, "t_v")[0] as { grain?: object }).grain).toEqual({ amount: 0.4, size: 2, seed: 42 });
    const undone = (await applyOperation(merged, set.inverse, context())).timeline;
    expect(clipsOf(undone, "t_v")[0]).not.toHaveProperty("grain");
    const cleared = (await apply(merged, "clip.set", { clip: "c_0001", grain: null })).timeline;
    expect(clipsOf(cleared, "t_v")[0]).not.toHaveProperty("grain");
    expect(clipsOf(cleared, "t_v")[0]).toMatchObject({ vignette: { strength: 0.5 } });
    expect(clipsOf((await apply(footage, "clip.set", { clip: "c_0001", grain: {} })).timeline, "t_v")[0]).toMatchObject({ grain: {} });
    expect((await rejection(apply(footage, "clip.set", { clip: "c_0001", grain: { size: 5 } }))).code).toBe(ErrorCode.InvalidParams);
    expect((await rejection(apply(footage, "clip.set", { clip: "c_0001", grain: { seed: 1.5 } }))).code).toBe(ErrorCode.InvalidParams);
    const formats = context({
      formats: [
        { id: "16x9", width: 1920, height: 1080 },
        { id: "9x16", width: 1080, height: 1920 },
      ],
    });
    const perFormat = rejection(apply(footage, "clip.set", { clip: "c_0001", grain: { amount: 0.3 }, format: "9x16" }, formats));
    expect((await perFormat).message).toMatch(/`grain` is shared by every format/);

    const card = (await apply(footage, "clip.add", { track: "t_v", type: "hyperframes", duration: 2, start: 30, props: { title: "A" } })).timeline;
    const grained = (await apply(card, "clip.set", { clip: "c_0002", grain: { amount: 0.2 } })).timeline;
    expect(clipsOf(grained, "t_v")[1]).toMatchObject({ type: "hyperframes", grain: { amount: 0.2 } });
    expect(parseTimeline(grained).ok).toBe(true);
    const nested = (await apply(base(), "clip.add", { track: "t_v", type: "timeline", source: "timelines/intro.json" })).timeline;
    expect((await rejection(apply(nested, "clip.set", { clip: "c_0001", grain: { amount: 0.3 } }))).message).toMatch(/nested timeline clips take no `grain`/);
    const music = (await apply(base(), "clip.add", { track: "t_a", asset: "assets/music.wav", out: 2 })).timeline;
    expect((await rejection(apply(music, "clip.set", { clip: "c_0001", grain: {} }))).message).toMatch(/audio tracks take no `grain`/);
  });

  it("warns, never refuses, when graded footage looks like LOG; stays quiet for other sources and unreadable ones (ADR 0031 decision 9)", async () => {
    const footage = await withClip();
    const logged = context({
      source: async (asset) => ({ ...SOURCES[asset]!, log: asset === "assets/talk.mp4" ? { kind: "transfer", value: "arib-std-b67" } : null }),
    });
    const graded = await apply(footage, "clip.set", { clip: "c_0001", grade: { exposure: 0.5 } }, logged);
    expect(clipsOf(graded.timeline, "t_v")[0]).toMatchObject({ grade: { exposure: 0.5 } });
    expect(graded.warnings).toHaveLength(1);
    expect(graded.warnings[0]).toMatch(/assets\/talk\.mp4 may be LOG or HDR footage \(its transfer curve is tagged arib-std-b67\)/);
    // Clearing the grade has nothing to warn about; a source that does not read leaves the grade valid.
    expect((await apply(graded.timeline, "clip.set", { clip: "c_0001", grade: null }, logged)).warnings).toEqual([]);
    const unreadable = context({ source: async () => Promise.reject(new Error("gone")) });
    expect((await apply(footage, "clip.set", { clip: "c_0001", grade: { exposure: 0.5 } }, unreadable)).warnings).toEqual([]);
    expect((await apply(footage, "clip.set", { clip: "c_0001", grade: { exposure: 0.5 } })).warnings).toEqual([]);
  });

  it("merges a generated clip's backdrop field by field, clears it, warns on the bottom track, refuses other clips (ADR 0031)", async () => {
    const twoTracks = (await apply(await withClip(), "track.add", { kind: "video" }, context({ newId: () => "t_v2" }))).timeline;
    const card = (await apply(twoTracks, "clip.add", { track: "t_v2", type: "hyperframes", duration: 2, start: 10, props: { title: "A" } })).timeline;
    const glass = await apply(card, "clip.set", { clip: "c_0002", backdrop: { blur: 46, saturate: 1.45, dim: 0.55 } });
    expect(clipsOf(glass.timeline, "t_v2")[0]).toMatchObject({ backdrop: { blur: 46, saturate: 1.45, dim: 0.55 } });
    expect(glass.warnings).toEqual([]);
    expect(parseTimeline(glass.timeline).ok).toBe(true);
    const darker = (await apply(glass.timeline, "clip.set", { clip: "c_0002", backdrop: { dim: 0.72 } })).timeline;
    expect(clipsOf(darker, "t_v2")[0]).toMatchObject({ backdrop: { blur: 46, saturate: 1.45, dim: 0.72 } });
    const cleared = (await apply(darker, "clip.set", { clip: "c_0002", backdrop: null })).timeline;
    expect(clipsOf(cleared, "t_v2")[0]).not.toHaveProperty("backdrop");

    expect((await rejection(apply(card, "clip.set", { clip: "c_0002", backdrop: { dim: 0.5 } }))).message).toMatch(/no backdrop yet: give `blur`/);
    expect((await rejection(apply(card, "clip.set", { clip: "c_0001", backdrop: { blur: 10 } }))).message).toMatch(/only generated clips take `backdrop`/);
    expect((await rejection(apply(card, "clip.set", { clip: "c_0002", backdrop: { blur: 10, dim: 2 } }))).code).toBe(ErrorCode.InvalidParams);
    const bottom = (await apply(base(), "clip.add", { track: "t_v", type: "hyperframes", duration: 2, props: { title: "A" } })).timeline;
    const stored = await apply(bottom, "clip.set", { clip: "c_0001", backdrop: { blur: 20 } });
    expect(clipsOf(stored.timeline, "t_v")[0]).toMatchObject({ backdrop: { blur: 20 } });
    expect(stored.warnings[0]).toMatch(/bottom picture track t_v: nothing is below it/);
  });

  it("removes a clip and reports missing clip ids with where to find ids", async () => {
    const { timeline } = await apply(await withClip(), "clip.remove", { clip: "c_0001" });
    expect(clipsOf(timeline, "t_v")).toEqual([]);
    const missing = await rejection(apply(timeline, "clip.remove", { clip: "c_0001" }));
    expect(missing.code).toBe(ErrorCode.ClipNotFound);
    expect(missing.message).toMatch(/timeline show/);
  });
});

describe("clip.set rotation and crop", () => {
  it("merges them into a media clip's transform, the crop as a whole", async () => {
    const added = (await apply(base(), "clip.add", { track: "t_v", asset: "assets/talk.mp4", start: 0, in: 0, out: 4, transform: { scale: 0.5 } }, context({ newId: () => "c_a" }))).timeline;
    const cut = (await apply(added, "clip.set", { clip: "c_a", transform: { rotation: 90, crop: { left: 0.2, top: 0.1 } } })).timeline;
    const again = (await apply(cut, "clip.set", { clip: "c_a", transform: { crop: { right: 0.3 } } })).timeline;
    expect(clipsOf(again, "t_v")[0]).toMatchObject({ transform: { scale: 0.5, rotation: 90, crop: { right: 0.3 } } });
    expect((clipsOf(again, "t_v")[0] as { transform: { crop: object } }).transform.crop).toEqual({ right: 0.3 });
    expect(parseTimeline(again).ok).toBe(true);
  });

  it("refuses them on a nested clip", async () => {
    const nested = structuredClone(base());
    (nested.tracks.find((track) => track.id === "t_v") as { clips: object[] }).clips.push({ id: "c_n", type: "timeline", source: "timelines/intro.json", start: 0, duration: 2 });
    const refused = await rejection(apply(nested, "clip.set", { clip: "c_n", transform: { rotation: 10 } }));
    expect(refused.message).toMatch(/only media clips take `transform.rotation`/);
  });
});

describe("clip.set speed with ripple", () => {
  async function pair() {
    const one = (await apply(base(), "clip.add", { track: "t_v", asset: "assets/talk.mp4", start: 0, in: 0, out: 4 }, context({ newId: () => "c_a" }))).timeline;
    const two = (await apply(one, "clip.add", { track: "t_v", asset: "assets/talk.mp4", start: 4, in: 4, out: 6 }, context({ newId: () => "c_b" }))).timeline;
    return (await apply(two, "clip.add", { track: "t_a", asset: "assets/music.wav", start: 5, in: 0, out: 3 }, context({ newId: () => "c_m" }))).timeline;
  }
  const starts = (timeline: Timeline) => ["t_v", "t_a"].flatMap((track) => clipsOf(timeline, track).map((clip) => [clip.id, clip.start]));

  it("moves later clips by the change in length, slower and faster, on the given tracks", async () => {
    const own = { clip: "c_a", ripple: true, rippleTracks: ["t_v"] };
    expect(starts((await apply(await pair(), "clip.set", { ...own, speed: 0.5 })).timeline)).toEqual([["c_a", 0], ["c_b", 8], ["c_m", 5]]);
    expect(starts((await apply(await pair(), "clip.set", { ...own, speed: 2 })).timeline)).toEqual([["c_a", 0], ["c_b", 2], ["c_m", 5]]);
    expect(starts((await apply(await pair(), "clip.set", { clip: "c_a", speed: 0.5, ripple: true })).timeline)).toEqual([["c_a", 0], ["c_b", 8], ["c_m", 9]]);
  });

  it("refuses ripple without speed", async () => {
    expect((await rejection(apply(await pair(), "clip.set", { clip: "c_a", gain: 1, ripple: true }))).message).toMatch(/goes with `speed`/);
  });
});

describe("clip.copy", () => {
  /** Two touching clips on t_v (0-4, 4-6; the second dissolves in and fades out), one on t_a at 4. */
  function stacked(): Timeline {
    const timeline = base();
    clipsOf(timeline, "t_v").push(
      { id: "c_a", type: "media", asset: "assets/talk.mp4", start: 0, in: 0, out: 4 },
      { id: "c_b", type: "media", asset: "assets/talk.mp4", start: 4, in: 5, out: 7, dissolve: 0.5, fadeOut: 0.5, audio: { gain: -6 } },
    );
    clipsOf(timeline, "t_a").push({ id: "c_m", type: "media", asset: "assets/music.wav", start: 4, in: 0, out: 3 });
    return timeline;
  }

  it("copies a clip with its settings right after it, without the dissolve of its old cut", async () => {
    const { timeline, changes } = await apply(stacked(), "clip.copy", { clip: "c_b" });
    expect(clipsOf(timeline, "t_v")[1]).toMatchObject({ id: "c_b", dissolve: 0.5 });
    expect(clipsOf(timeline, "t_v")[2]).toEqual({ id: "c_0001", type: "media", asset: "assets/talk.mp4", start: 6, in: 5, out: 7, fadeOut: 0.5, audio: { gain: -6 } });
    expect(changes.added).toEqual(["c_0001"]);
  });

  it("refuses an overlap, and makes room with ripple on the given tracks only", async () => {
    await rejection(apply(stacked(), "clip.copy", { clip: "c_a" }));
    const { timeline } = await apply(stacked(), "clip.copy", { clip: "c_a", ripple: true, rippleTracks: ["t_v"] });
    expect(clipsOf(timeline, "t_v").map((clip) => [clip.id, clip.start])).toEqual([["c_a", 0], ["c_0001", 4], ["c_b", 8]]);
    expect(clipsOf(timeline, "t_a")[0]!.start).toBe(4);
  });

  it("places a whole clip that is no longer on the timeline, under a new id", async () => {
    const content = structuredClone(clipsOf(stacked(), "t_v")[1]!);
    const { timeline } = await apply(base(), "clip.copy", { content, track: "t_v", start: 1 });
    expect(clipsOf(timeline, "t_v")).toEqual([{ id: "c_0001", type: "media", asset: "assets/talk.mp4", start: 1, in: 5, out: 7, fadeOut: 0.5, audio: { gain: -6 } }]);
  });

  it("places a clip whose plugin is not installed, as moving and splitting it do", async () => {
    const { timeline } = await apply(base(), "clip.copy", { content: { id: "c_x", type: "titles", start: 0, duration: 2 }, track: "t_v", start: 3 });
    expect(clipsOf(timeline, "t_v")).toEqual([{ id: "c_0001", type: "titles", start: 3, duration: 2 }]);
  });

  it("refuses a wrong track, a missing track or asset, a range past the file, and both or neither source", async () => {
    const content = { id: "c_x", type: "media", asset: "assets/talk.mp4", start: 0, in: 0, out: 4 };
    await rejection(apply(stacked(), "clip.copy", { clip: "c_a", track: "t_a", start: 20 }));
    await rejection(apply(base(), "clip.copy", { content }));
    await rejection(apply(base(), "clip.copy", { content: { ...content, out: 12 }, track: "t_v" }));
    await rejection(apply(base(), "clip.copy", { content: { ...content, asset: "assets/logo.png" }, track: "t_a" }));
    await rejection(apply(base(), "clip.copy", { content: { ...content, type: "hyperframes", asset: undefined, in: undefined, out: undefined, duration: 2, props: {} }, track: "t_v" }));
    expect((await rejection(apply(base(), "clip.copy", { content: { ...content, asset: "assets/gone.mp4" }, track: "t_v" }))).code).toBe(ErrorCode.AssetNotFound);
    await rejection(apply(stacked(), "clip.copy", {}));
    await rejection(apply(stacked(), "clip.copy", { clip: "c_a", content, track: "t_v" }));
  });
});

describe("cut (ripple)", () => {
  it("removes a range on every clip track: trims, splits, drops and shifts", async () => {
    let t = base();
    t = (await apply(t, "clip.add", { track: "t_v", asset: "assets/talk.mp4", start: 0, in: 0, out: 4 })).timeline; // c_0001 0–4
    t = (await apply(t, "clip.add", { track: "t_v", asset: "assets/talk.mp4", start: 4, in: 5, out: 6 })).timeline; // c_0002 4–5, inside
    t = (await apply(t, "clip.add", { track: "t_v", asset: "assets/talk.mp4", start: 6, in: 6, out: 9 })).timeline; // c_0003 6–9, after
    t = (await apply(t, "clip.add", { track: "t_a", asset: "assets/music.wav", start: 0, in: 0, out: 20 })).timeline; // c_0004 spans
    const { timeline, changes } = await apply(t, "cut", { from: 3, to: 5.5 });
    expect(clipsOf(timeline, "t_v")).toEqual([
      { id: "c_0001", type: "media", asset: "assets/talk.mp4", start: 0, in: 0, out: 3 },
      { id: "c_0003", type: "media", asset: "assets/talk.mp4", start: 3.5, in: 6, out: 9 },
    ]);
    expect(clipsOf(timeline, "t_a")).toEqual([
      { id: "c_0004", type: "media", asset: "assets/music.wav", start: 0, in: 0, out: 3 },
      { id: "c_0005", type: "media", asset: "assets/music.wav", start: 3, in: 5.5, out: 20 },
    ]);
    expect(changes).toMatchObject({ added: ["c_0005"], removed: ["c_0002"], range: { from: 0, to: 20 } });
  });

  it("warns for a cut inside an adapter clip, not on its edge, outside it, or when it is removed whole", async () => {
    let t = base();
    t = (await apply(t, "clip.add", { track: "t_v", type: "hyperframes", duration: 4, start: 2, props: { title: "A" }, scriptRef: "scripts/a.md#intro" })).timeline; // c_0001 2–6
    const inside = await apply(t, "cut", { from: 3, to: 4, snap: false });
    expect(inside.warnings).toHaveLength(1);
    expect(inside.warnings[0]).toMatch(/hyperframes clip c_0001, scriptRef scripts\/a\.md#intro/);
    expect((await apply(t, "cut", { from: 1, to: 3, snap: false })).warnings).toHaveLength(1); // head
    expect((await apply(t, "cut", { from: 5, to: 8, snap: false })).warnings).toHaveLength(1); // tail
    expect((await apply(t, "cut", { from: 1, to: 2, snap: false })).warnings).toEqual([]); // ends on its start
    expect((await apply(t, "cut", { from: 6, to: 7, snap: false })).warnings).toEqual([]); // starts on its end
    expect((await apply(t, "cut", { from: 7, to: 8, snap: false })).warnings).toEqual([]);
    expect((await apply(t, "cut", { from: 1, to: 7, snap: false })).warnings).toEqual([]); // removed whole
    expect((await apply(t, "cut", { from: 3, to: 4, snap: false, tracks: ["t_a"] })).warnings).toEqual([]);
  });

  it("does not warn for a cut inside a media clip", async () => {
    let t = base();
    t = (await apply(t, "clip.add", { track: "t_v", asset: "assets/talk.mp4", start: 0, in: 0, out: 4 })).timeline;
    expect((await apply(t, "cut", { from: 1, to: 2, snap: false })).warnings).toEqual([]);
  });

  it("cuts only the named tracks and rejects an empty range", async () => {
    let t = base();
    t = (await apply(t, "clip.add", { track: "t_v", asset: "assets/talk.mp4", start: 0 })).timeline;
    t = (await apply(t, "clip.add", { track: "t_a", asset: "assets/music.wav", start: 0 })).timeline;
    const { timeline } = await apply(t, "cut", { from: 2, to: 3, tracks: ["t_a"] });
    expect(clipsOf(timeline, "t_v")).toEqual(clipsOf(t, "t_v"));
    expect(clipsOf(timeline, "t_a")).toHaveLength(2);
    expect((await rejection(apply(t, "cut", { from: 3, to: 3.01 }))).message).toMatch(/must be after `from`/);
  });

  it("passes cut and trim edges through the edit-point seam before frame snapping", async () => {
    const seen: EditPoint[] = [];
    const ctx = context({
      resolveEditPoint: (point) => {
        seen.push(point);
        return { time: point.edge === "end" ? point.time - 0.1 : point.time + 0.1, clean: true };
      },
    });
    let t = (await apply(base(), "clip.add", { track: "t_v", asset: "assets/talk.mp4", start: 0 })).timeline;
    t = (await apply(t, "cut", { from: 2, to: 3 }, ctx)).timeline;
    expect(clipsOf(t, "t_v").map((c) => [c.start, (c as { in: number }).in])).toEqual([
      [0, 0],
      [1.9, 3.1],
    ]);
    await apply(t, "clip.trim", { clip: "c_0001", out: 1 }, ctx);
    expect(seen.map((p) => [p.clock, p.edge, p.window])).toEqual([
      ["timeline", "end", 0.5],
      ["timeline", "start", 0.5],
      ["source", "end", 0.5],
    ]);
  });

  it("reports each snapped edge: requested, applied on the grid, clean", async () => {
    const ctx = context({ resolveEditPoint: (point) => ({ time: point.time + 0.0123, clean: point.edge === "end" }) });
    let t = (await apply(base(), "clip.add", { track: "t_v", asset: "assets/talk.mp4", start: 0 })).timeline;
    const cut = await apply(t, "cut", { from: 2, to: 3 }, ctx);
    expect(cut.snaps).toEqual([
      { field: "from", clip: null, requested: 2, applied: 2.0, clean: true, window: 0.5 },
      { field: "to", clip: null, requested: 3, applied: 3.0, clean: false, window: 0.5 },
    ]);
    t = cut.timeline;
    const trim = await apply(t, "clip.trim", { clip: "c_0001", end: 1.5 }, ctx);
    expect(trim.snaps).toEqual([{ field: "end", clip: "c_0001", requested: 1.5, applied: 1.5, clean: true, window: 0.5 }]);
    const plain = await apply(t, "clip.set", { clip: "c_0001", gain: -3 }, ctx);
    expect(plain.snaps).toEqual([]);
  });

  it("cuts and trims exactly with snap: false, and passes the window", async () => {
    const seen: EditPoint[] = [];
    const ctx = context({
      resolveEditPoint: (point) => {
        seen.push(point);
        return { time: point.time + 0.5, clean: true };
      },
    });
    const t = (await apply(base(), "clip.add", { track: "t_v", asset: "assets/talk.mp4", start: 0 })).timeline;
    const exact = await apply(t, "cut", { from: 2, to: 3, snap: false }, ctx);
    expect(seen).toEqual([]);
    expect(exact.snaps).toEqual([]);
    expect(clipsOf(exact.timeline, "t_v").map((c) => c.start)).toEqual([0, 2]);
    await apply(t, "clip.trim", { clip: "c_0001", in: 1, snapWindow: 2 }, ctx);
    expect(seen.map((p) => p.window)).toEqual([2]);
    expect((await rejection(apply(t, "cut", { from: 2, to: 3, snapWindow: 0.2 }, ctx))).message).toMatch(/snapWindow/);
  });

  it("searches the project default window unless the operation passes snapWindow, and reports the window used", async () => {
    const seen: number[] = [];
    const ctx = context({
      snapWindow: 1.5,
      resolveEditPoint: (point) => {
        seen.push(point.window);
        return { time: point.time, clean: false };
      },
    });
    const t = (await apply(base(), "clip.add", { track: "t_v", asset: "assets/talk.mp4", start: 0 })).timeline;
    const cut = await apply(t, "cut", { from: 2, to: 3 }, ctx);
    const trim = await apply(t, "clip.trim", { clip: "c_0001", out: 4 }, ctx);
    const overridden = await apply(t, "cut", { from: 2, to: 3, snapWindow: 0.5 }, ctx);
    const trimOverridden = await apply(t, "clip.trim", { clip: "c_0001", in: 1, snapWindow: 3 }, ctx);
    expect(seen).toEqual([1.5, 1.5, 1.5, 0.5, 0.5, 3]);
    expect([cut, trim, overridden, trimOverridden].map((r) => r.snaps.map((s) => s.window))).toEqual([[1.5, 1.5], [1.5], [0.5, 0.5], [3]]);
    // Without a project default the ADR 0003 minimum applies.
    expect((await apply(t, "cut", { from: 2, to: 3 }, context({ resolveEditPoint: (p) => ({ time: p.time, clean: true }) }))).snaps.map((s) => s.window)).toEqual([0.5, 0.5]);
  });

  it("gives cut edges the clips of the cut tracks, and keeps edges the resolver declines", async () => {
    const seen: EditPoint[] = [];
    const ctx = context({
      resolveEditPoint: (point) => {
        seen.push(point);
        return null;
      },
    });
    let t = (await apply(base(), "clip.add", { track: "t_v", asset: "assets/talk.mp4", start: 0 })).timeline;
    t = (await apply(t, "clip.add", { track: "t_a", asset: "assets/music.wav", start: 0 })).timeline;
    const result = await apply(t, "cut", { from: 2, to: 3, tracks: ["t_a"] }, ctx);
    expect(seen[0]!.clips!.map((c) => c.id)).toEqual(["c_0002"]);
    expect(result.snaps).toEqual([]);
    expect(clipsOf(result.timeline, "t_a").map((c) => c.start)).toEqual([0, 2]);
  });

  it("refuses a cut whose snapped edges collapse, naming snap: false", async () => {
    const ctx = context({ resolveEditPoint: () => ({ time: 2.5, clean: true }) });
    const t = (await apply(base(), "clip.add", { track: "t_v", asset: "assets/talk.mp4", start: 0 })).timeline;
    const error = await rejection(apply(t, "cut", { from: 2.4, to: 2.6 }, ctx));
    expect(error.message).toMatch(/same pause.*snap: false/s);
  });
});

describe("ripple trim and insert (restoring cut material)", () => {
  /** t_v: c_0001 0–2 (source 0–2), c_0002 2–4 (source 3–5); t_a: c_0003 0–1.5, c_0004 at 2, c_0005 1–5 spans 2. */
  async function cutTake(): Promise<Timeline> {
    let t = base();
    t.tracks.push({ id: "t_m", kind: "audio", clips: [] });
    t = (await apply(t, "clip.add", { track: "t_v", asset: "assets/talk.mp4", start: 0, in: 0, out: 2 })).timeline;
    t = (await apply(t, "clip.add", { track: "t_v", asset: "assets/talk.mp4", start: 2, in: 3, out: 5 })).timeline;
    t = (await apply(t, "clip.add", { track: "t_a", asset: "assets/music.wav", start: 0, in: 0, out: 1.5 })).timeline;
    t = (await apply(t, "clip.add", { track: "t_a", asset: "assets/music.wav", start: 2, in: 10, out: 11 })).timeline;
    t = (await apply(t, "clip.add", { track: "t_m", asset: "assets/music.wav", start: 1, in: 0, out: 4 })).timeline;
    return t;
  }

  it("a rippled tail extension opens room: clips at or after the old end move right on every clip track", async () => {
    const { timeline, changes } = await apply(await cutTake(), "clip.trim", { clip: "c_0001", out: 2.6, ripple: true });
    expect(clipsOf(timeline, "t_v")).toEqual([
      { id: "c_0001", type: "media", asset: "assets/talk.mp4", start: 0, in: 0, out: 2.6 },
      { id: "c_0002", type: "media", asset: "assets/talk.mp4", start: 2.6, in: 3, out: 5 },
    ]);
    expect(clipsOf(timeline, "t_a").map((c) => c.start)).toEqual([0, 2.6]);
    // Crossing the insertion point: stays where it is.
    expect(clipsOf(timeline, "t_m").map((c) => c.start)).toEqual([1]);
    expect(changes.updated.sort()).toEqual(["c_0001", "c_0002", "c_0004"]);
  });

  it("without ripple the same extension is refused as an overlap", async () => {
    const error = await rejection(apply(await cutTake(), "clip.trim", { clip: "c_0001", out: 2.6 }));
    expect(error.message).toMatch(/overlap/);
  });

  it("a rippled head extension keeps the clip's left edge and pushes what follows", async () => {
    const { timeline } = await apply(await cutTake(), "clip.trim", { clip: "c_0002", in: 2.4, ripple: true });
    expect(clipsOf(timeline, "t_v")).toEqual([
      { id: "c_0001", type: "media", asset: "assets/talk.mp4", start: 0, in: 0, out: 2 },
      { id: "c_0002", type: "media", asset: "assets/talk.mp4", start: 2, in: 2.4, out: 5 },
    ]);
    // c_0004 started with c_0002: it stays in sync with c_0002's old first frame.
    expect(clipsOf(timeline, "t_a").map((c) => c.start)).toEqual([0, 2.6]);
  });

  it("a rippled trim reports the snapped edge and shifts by the snapped growth", async () => {
    const ctx = context({ resolveEditPoint: (point) => ({ time: point.time + 0.1, clean: true }) });
    const { timeline, snaps } = await apply(await cutTake(), "clip.trim", { clip: "c_0001", out: 2.5, ripple: true }, ctx);
    expect(snaps).toEqual([{ field: "out", clip: "c_0001", requested: 2.5, applied: 2.6, clean: true, window: 0.5 }]);
    expect(clipsOf(timeline, "t_v").map((c) => c.start)).toEqual([0, 2.6]);
  });

  it("a rippled insert places the clip and moves clips at or after its start on every clip track", async () => {
    const { timeline, changes } = await apply(await cutTake(), "clip.add", {
      track: "t_v",
      asset: "assets/talk.mp4",
      start: 2,
      in: 2.2,
      out: 2.7,
      ripple: true,
    });
    expect(clipsOf(timeline, "t_v")).toEqual([
      { id: "c_0001", type: "media", asset: "assets/talk.mp4", start: 0, in: 0, out: 2 },
      { id: "c_0006", type: "media", asset: "assets/talk.mp4", start: 2, in: 2.2, out: 2.7 },
      { id: "c_0002", type: "media", asset: "assets/talk.mp4", start: 2.5, in: 3, out: 5 },
    ]);
    expect(clipsOf(timeline, "t_a").map((c) => c.start)).toEqual([0, 2.5]);
    expect(clipsOf(timeline, "t_m").map((c) => c.start)).toEqual([1]);
    expect(changes.added).toEqual(["c_0006"]);
  });

  it("an insert snaps its in and out into pauses only when asked, on the source clock of the new clip", async () => {
    const seen: EditPoint[] = [];
    const ctx = context({
      resolveEditPoint: (point) => {
        seen.push(point);
        return { time: point.edge === "start" ? point.time - 0.1 : point.time + 0.1, clean: point.edge === "start" };
      },
    });
    const args = { track: "t_v", asset: "assets/talk.mp4", start: 6, in: 2.2, out: 2.7 };
    const exact = await apply(await cutTake(), "clip.add", args, ctx);
    expect(seen).toEqual([]);
    expect(clipsOf(exact.timeline, "t_v").at(-1)).toMatchObject({ in: 2.2, out: 2.7 });
    const snapped = await apply(await cutTake(), "clip.add", { ...args, snap: true }, ctx);
    expect(seen.map((p) => [p.clock, p.edge, (p.clip as { asset?: string } | undefined)?.asset])).toEqual([
      ["source", "start", "assets/talk.mp4"],
      ["source", "end", "assets/talk.mp4"],
    ]);
    expect(clipsOf(snapped.timeline, "t_v").at(-1)).toMatchObject({ in: 2.1, out: 2.8 });
    const added = snapped.changes.added[0];
    expect(snapped.snaps).toEqual([
      { field: "in", clip: added, requested: 2.2, applied: 2.1, clean: true, window: 0.5 },
      { field: "out", clip: added, requested: 2.7, applied: 2.8, clean: false, window: 0.5 },
    ]);
  });

  it("snapBounds fence snapped in/out edges: the resolver sees them, and a result outside is clamped to the nearest in-range frame", async () => {
    const seen: EditPoint[] = [];
    // A resolver that jumps to a pause 0.4 s back, past the word being restored.
    const ctx = context({
      resolveEditPoint: (point) => {
        seen.push(point);
        return { time: point.time - 0.4, clean: true };
      },
    });
    const trimmed = await apply(await cutTake(), "clip.trim", { clip: "c_0001", out: 2.6, snapBounds: { out: { min: 2.5, max: 2.9 } }, ripple: true }, ctx);
    expect(seen.map((p) => [p.min, p.max])).toEqual([[2.5, 2.9]]);
    expect(clipsOf(trimmed.timeline, "t_v")[0]).toMatchObject({ out: 2.5 });
    expect(trimmed.snaps).toEqual([{ field: "out", clip: "c_0001", requested: 2.6, applied: 2.5, clean: true, window: 0.5 }]);

    seen.length = 0;
    const added = await apply(
      await cutTake(),
      "clip.add",
      { track: "t_v", asset: "assets/talk.mp4", start: 6, in: 2.2, out: 2.7, snap: true, snapBounds: { in: { min: 2.1, max: 2.25 }, out: { min: 2.65 } } },
      ctx,
    );
    expect(seen.map((p) => [p.edge, p.min, p.max])).toEqual([
      ["start", 2.1, 2.25],
      ["end", 2.65, undefined],
    ]);
    // in: 1.8 clamps up to 2.1; out: 2.3 clamps up to 2.667 (first frame at or after 2.65).
    expect(clipsOf(added.timeline, "t_v").at(-1)).toMatchObject({ in: 2.1, out: 2.667 });
  });

  it("snapBounds is refused without its edge, outside the requested time, inverted, or without snap on clip.add", async () => {
    const t = await cutTake();
    expect((await rejection(apply(t, "clip.trim", { clip: "c_0001", out: 2.6, snapBounds: { in: { max: 1 } } }))).message).toMatch(/snapBounds\.in.*needs `in`/);
    expect((await rejection(apply(t, "clip.trim", { clip: "c_0001", out: 2.6, snapBounds: { out: { min: 2.7 } } }))).message).toMatch(/outside/);
    expect((await rejection(apply(t, "clip.trim", { clip: "c_0001", out: 2.6, snapBounds: { out: { min: 2.9, max: 2.5 } } }))).message).toMatch(/past max/);
    const add = { track: "t_v", asset: "assets/talk.mp4", start: 6, in: 2.2, out: 2.7, snapBounds: { out: { min: 2.6 } } };
    expect((await rejection(apply(t, "clip.add", add))).message).toMatch(/needs `snap: true`/);
  });

  it("rippleTracks limits a rippled trim to the named tracks plus the clip's own", async () => {
    const { timeline, changes } = await apply(await cutTake(), "clip.trim", { clip: "c_0001", out: 2.6, ripple: true, rippleTracks: ["t_m"] });
    expect(clipsOf(timeline, "t_v").map((c) => c.start)).toEqual([0, 2.6]);
    // t_a is not named: c_0004 stays at 2, no gap opens after c_0003.
    expect(clipsOf(timeline, "t_a").map((c) => c.start)).toEqual([0, 2]);
    expect(changes.updated.sort()).toEqual(["c_0001", "c_0002"]);
  });

  it("rippleTracks limits a rippled insert likewise", async () => {
    const args = { track: "t_v", asset: "assets/talk.mp4", start: 2, in: 2.2, out: 2.7, ripple: true, rippleTracks: ["t_v"] };
    const { timeline } = await apply(await cutTake(), "clip.add", args);
    expect(clipsOf(timeline, "t_v").map((c) => c.start)).toEqual([0, 2, 2.5]);
    expect(clipsOf(timeline, "t_a").map((c) => c.start)).toEqual([0, 2]);
  });

  it("rippleTracks needs ripple and clip tracks", async () => {
    const t = await cutTake();
    expect((await rejection(apply(t, "clip.trim", { clip: "c_0001", out: 1.5, rippleTracks: ["t_a"] }))).message).toMatch(/needs `ripple: true`/);
    t.tracks.push({ id: "t_s", kind: "subtitles", follows: "t_v" });
    expect((await rejection(apply(t, "clip.trim", { clip: "c_0001", out: 2.6, ripple: true, rippleTracks: ["t_s"] }))).message).toMatch(/subtitle track/);
    expect((await rejection(apply(t, "clip.trim", { clip: "c_0001", out: 2.6, ripple: true, rippleTracks: ["t_x"] }))).code).toBe(ErrorCode.TrackNotFound);
  });

  it("ripple and snap on clip.add apply to media clips only", async () => {
    const error = await rejection(
      apply(await cutTake(), "clip.add", { track: "t_v", type: "hyperframes", duration: 2, props: { title: "x" }, snap: true }),
    );
    expect(error.message).toMatch(/snap/);
  });
});

describe("markers (ADR 0029)", () => {
  /** base() with markers "intro" at 1, "hook" at 4 (red) and "outro" at 9, and media clips on t_v 0–10 and t_a 0–10. */
  async function marked(): Promise<Timeline> {
    let t = base();
    t = (await apply(t, "clip.add", { track: "t_v", asset: "assets/talk.mp4", start: 0 })).timeline; // c_0001
    t = (await apply(t, "clip.add", { track: "t_a", asset: "assets/music.wav", start: 0, out: 10 })).timeline; // c_0002
    t = (await apply(t, "marker.add", { at: 9, label: "outro" }, context({ newId: () => "m_c" }))).timeline;
    t = (await apply(t, "marker.add", { at: 1, label: "intro" }, context({ newId: () => "m_a" }))).timeline;
    t = (await apply(t, "marker.add", { at: 4, label: "hook", color: "red" }, context({ newId: () => "m_b" }))).timeline;
    return t;
  }
  const where = (timeline: Timeline) => (timeline.markers ?? []).map((marker) => [marker.label, marker.at]);

  it("marker.add snaps to the frame grid, keeps markers sorted by time and reports the new id; the inverse removes it", async () => {
    const t = base();
    const added = await apply(t, "marker.add", { at: 2.01, label: "hook", color: "blue" }, context({ newId: () => "m_1a2b3c" }));
    expect(added.timeline.markers).toEqual([{ id: "m_1a2b3c", at: 2, label: "hook", color: "blue" }]);
    expect(added.changes).toEqual({ added: ["m_1a2b3c"], updated: [], removed: [], range: null });
    const undone = await apply(added.timeline, "timeline.patch", added.inverse.args);
    expect(undone.timeline).not.toHaveProperty("markers");
    expect(where(await marked())).toEqual([
      ["intro", 1],
      ["hook", 4],
      ["outro", 9],
    ]);
  });

  it("marker.add refuses a label another marker holds, ignoring case, and names that marker", async () => {
    const error = await rejection(apply(await marked(), "marker.add", { at: 3, label: "HOOK" }));
    expect(error.code).toBe(ErrorCode.InvalidOperation);
    expect(error.message).toMatch(/label "HOOK" is already marker m_b \("hook" at 4 s\)/);
    expect(error.data).toMatchObject({ field: "label" });
  });

  it("marker.set moves, renames and recolours a marker found by id or label; the inverse restores it", async () => {
    const t = await marked();
    const moved = await apply(t, "marker.set", { marker: "Hook", at: 6.01, label: "cta", color: null });
    expect(moved.timeline.markers).toEqual([
      { id: "m_a", at: 1, label: "intro" },
      { id: "m_b", at: 6, label: "cta" },
      { id: "m_c", at: 9, label: "outro" },
    ]);
    expect(moved.changes).toEqual({ added: [], updated: ["m_b"], removed: [], range: null });
    expect((await apply(moved.timeline, "timeline.patch", moved.inverse.args)).timeline.markers).toEqual(t.markers);
    const recoloured = await apply(t, "marker.set", { marker: "m_a", color: "green" });
    expect(recoloured.timeline.markers![0]).toEqual({ id: "m_a", at: 1, label: "intro", color: "green" });
    // Its own label in another case is no clash.
    expect((await apply(t, "marker.set", { marker: "m_b", label: "HOOK" })).timeline.markers![1]!.label).toBe("HOOK");
  });

  it("marker.set and marker.remove refuse an unknown marker listing the markers, and marker.set with nothing to change", async () => {
    const t = await marked();
    const unknown = await rejection(apply(t, "marker.set", { marker: "nope", at: 1 }));
    expect(unknown.code).toBe(ErrorCode.InvalidOperation);
    expect(unknown.message).toMatch(/no marker "nope" in timeline main\. Markers: m_a "intro" at 1 s, m_b "hook" at 4 s, m_c "outro" at 9 s\./);
    expect((await rejection(apply(base(), "marker.remove", { marker: "hook" }))).message).toMatch(/It has no markers/);
    expect((await rejection(apply(t, "marker.set", { marker: "hook" }))).message).toMatch(/nothing to change on marker m_b/);
    expect((await rejection(apply(t, "marker.set", { marker: "hook", label: "Outro" }))).message).toMatch(/already marker m_c/);
  });

  it("marker.remove deletes by id or label; removing the last drops `markers`; the inverse restores it", async () => {
    const t = await marked();
    const removed = await apply(t, "marker.remove", { marker: "HOOK" });
    expect(where(removed.timeline)).toEqual([
      ["intro", 1],
      ["outro", 9],
    ]);
    expect(removed.changes.removed).toEqual(["m_b"]);
    expect((await apply(removed.timeline, "timeline.patch", removed.inverse.args)).timeline.markers).toEqual(t.markers);
    let one = (await apply(base(), "marker.add", { at: 1, label: "only" })).timeline;
    one = (await apply(one, "marker.remove", { marker: "only" })).timeline;
    expect(one).not.toHaveProperty("markers");
  });

  it("cut on every track moves markers after it left, keeps the one on its first frame and removes those inside, with a warning", async () => {
    let t = await marked();
    t = (await apply(t, "marker.add", { at: 3, label: "edge" }, context({ newId: () => "m_d" }))).timeline;
    t = (await apply(t, "marker.add", { at: 5, label: "end" }, context({ newId: () => "m_e" }))).timeline;
    const cut = await apply(t, "cut", { from: 3, to: 5, snap: false });
    expect(where(cut.timeline)).toEqual([
      ["intro", 1],
      ["edge", 3],
      ["end", 3],
      ["outro", 7],
    ]);
    expect(cut.changes.removed).toContain("m_b");
    expect(cut.changes.updated).toEqual(expect.arrayContaining(["m_c", "m_e"]));
    expect(cut.warnings).toEqual([expect.stringMatching(/removed marker "hook" \(m_b at 4 s\): inside the cut range/)]);
    expect((await apply(cut.timeline, "timeline.patch", cut.inverse.args)).timeline.markers).toEqual(t.markers);
  });

  it("cut of only some tracks leaves markers where they are", async () => {
    const t = await marked();
    const cut = await apply(t, "cut", { from: 3, to: 5, snap: false, tracks: ["t_a"] });
    expect(cut.timeline.markers).toEqual(t.markers);
    expect(cut.warnings).toEqual([]);
    // Naming every clip track is the same as naming none.
    expect(where((await apply(t, "cut", { from: 3, to: 5, snap: false, tracks: ["t_v", "t_a"] })).timeline)).toEqual([
      ["intro", 1],
      ["outro", 7],
    ]);
  });

  it("ripple inserts move markers like clip starts, only when they ripple every clip track", async () => {
    const t = await marked();
    t.tracks.push({ id: "t_x", kind: "video", clips: [] });
    const inserted = await apply(t, "clip.add", { track: "t_x", asset: "assets/talk.mp4", start: 4, in: 0, out: 1, ripple: true });
    expect(where(inserted.timeline)).toEqual([
      ["intro", 1],
      ["hook", 5],
      ["outro", 10],
    ]);
    const scoped = await apply(t, "clip.add", { track: "t_x", asset: "assets/talk.mp4", start: 4, in: 0, out: 1, ripple: true, rippleTracks: ["t_x"] });
    expect(scoped.timeline.markers).toEqual(t.markers);
  });

  it("a ripple trim treats markers like cut: later ones shift, those strictly inside the removed tail are deleted, with a warning and an inverse", async () => {
    let t = await marked();
    t = (await apply(t, "marker.add", { at: 8, label: "seam" }, context({ newId: () => "m_d" }))).timeline;
    t = (await apply(t, "marker.add", { at: 10.5, label: "tail" }, context({ newId: () => "m_e" }))).timeline;
    // c_0001 (0-10) shortened to 8 s: [8, 10) is removed. The marker on 8 stays, "outro" (9) goes, "tail" (10.5) moves with what follows.
    const trimmed = await apply(t, "clip.trim", { clip: "c_0001", out: 8, ripple: true, snap: false });
    expect(where(trimmed.timeline)).toEqual([
      ["intro", 1],
      ["hook", 4],
      ["seam", 8],
      ["tail", 8.5],
    ]);
    expect(trimmed.changes.removed).toContain("m_c");
    expect(trimmed.warnings).toEqual([expect.stringMatching(/removed marker "outro" \(m_c at 9 s\): inside the removed material/)]);
    expect((await apply(trimmed.timeline, "timeline.patch", trimmed.inverse.args)).timeline.markers).toEqual(t.markers);
  });

  it("a ripple trim of the head deletes markers inside the removed head, keeps one on the old first frame and shifts the rest", async () => {
    let t = await marked();
    // Music after the picture, so the head trim has no clip starting inside the removed head.
    t = (await apply(t, "clip.move", { clip: "c_0002", start: 10 })).timeline;
    t = (await apply(t, "marker.add", { at: 0, label: "zero" }, context({ newId: () => "m_d" }))).timeline;
    t = (await apply(t, "marker.add", { at: 2, label: "two" }, context({ newId: () => "m_e" }))).timeline;
    // c_0001 loses its first 2 s: [0, 2) is removed. "zero" stays on frame 0, "intro" (1) goes, "two" is not inside (it is the first frame after).
    const trimmed = await apply(t, "clip.trim", { clip: "c_0001", in: 2, ripple: true, snap: false });
    expect(where(trimmed.timeline)).toEqual([
      ["zero", 0],
      ["two", 0],
      ["hook", 2],
      ["outro", 7],
    ]);
    expect(trimmed.changes.removed).toEqual(expect.arrayContaining(["m_a"]));
    expect((await apply(trimmed.timeline, "timeline.patch", trimmed.inverse.args)).timeline.markers).toEqual(t.markers);
    // Growing the head is an insert: markers at or after the old first frame move with the material.
    const grown = await apply(trimmed.timeline, "clip.trim", { clip: "c_0001", in: 0, ripple: true, snap: false });
    expect(where(grown.timeline)).toEqual([
      ["zero", 2],
      ["two", 2],
      ["hook", 4],
      ["outro", 9],
    ]);
  });

  it("a ripple trim of only some tracks leaves markers where they are, even over removed material", async () => {
    const t = await marked();
    const trimmed = await apply(t, "clip.trim", { clip: "c_0001", out: 8, ripple: true, rippleTracks: ["t_v"], snap: false });
    expect(trimmed.timeline.markers).toEqual(t.markers);
    expect(trimmed.warnings).toEqual([]);
  });

  it("a marker exactly on a cut's first frame stays, and so does every marker when the cut covers only some tracks", async () => {
    let t = await marked();
    t = (await apply(t, "marker.add", { at: 6, label: "first" }, context({ newId: () => "m_d" }))).timeline;
    const cut = await apply(t, "cut", { from: 6, to: 8, snap: false });
    expect(where(cut.timeline)).toEqual([
      ["intro", 1],
      ["hook", 4],
      ["first", 6],
      ["outro", 7],
    ]);
    expect(cut.warnings).toEqual([]);
    const partial = await apply(t, "cut", { from: 3, to: 8, snap: false, tracks: ["t_v"] });
    expect(partial.timeline.markers).toEqual(t.markers);
  });

  it("a reference that is an existing id resolves as the id; a label shaped like an id is refused on add and set", async () => {
    const t = await marked();
    expect((await apply(t, "marker.set", { marker: "m_b", at: 5 })).timeline.markers!.find((m) => m.id === "m_b")!.at).toBe(5);
    for (const label of ["m_abc123", "M_B", "m_0"]) {
      expect((await rejection(apply(t, "marker.add", { at: 3, label }))).message, label).toMatch(/must not look like a marker id/);
      expect((await rejection(apply(t, "marker.set", { marker: "m_b", label }))).message, label).toMatch(/must not look like a marker id/);
    }
    // Only an exact id shape counts: these are ordinary labels.
    expect((await apply(t, "marker.add", { at: 3, label: "m_beat" })).timeline.markers).toHaveLength(4);
    expect((await apply(t, "marker.add", { at: 3, label: "m_1 drop" })).timeline.markers).toHaveLength(4);
  });

  it("a label shaped like beat:<number>, bar:<number> or word:<text> is refused on add and set, in any case", async () => {
    const t = await marked();
    for (const label of ["beat:8", "BAR:2", "Beat: 3", "bar:2.5", "bar:8-0.2", "word:over", "WORD:this#2"]) {
      expect((await rejection(apply(t, "marker.add", { at: 3, label }))).message, label).toMatch(/must not look like a beat or bar reference/);
      expect((await rejection(apply(t, "marker.set", { marker: "m_b", label }))).message, label).toMatch(/must not look like a beat or bar reference/);
    }
    expect((await apply(t, "marker.add", { at: 3, label: "beat:drop" })).timeline.markers).toHaveLength(4);
    expect((await apply(t, "marker.add", { at: 4, label: "bar" })).timeline.markers).toHaveLength(4);
  });

  it("a timeline saved with a marker labelled like a grid reference still loads", () => {
    const loaded = parseTimeline({ ...base(), markers: [{ id: "m_a", at: 1, label: "bar:2" }] });
    expect(loaded).toMatchObject({ ok: true });
  });

  it("timeline.patch refuses a marker off the frame grid and accepts one on it", async () => {
    const t = await marked();
    const off = await rejection(apply(t, "timeline.patch", { markers: [{ id: "m_a", marker: { id: "m_a", at: 1.015, label: "intro" } }] }));
    expect(off.message).toMatch(/marker m_a \("intro"\) is at 1\.015 s, off the frame grid/);
    const on = await apply(t, "timeline.patch", { markers: [{ id: "m_a", marker: { id: "m_a", at: 1.033, label: "intro" } }] });
    expect(on.timeline.markers![0]!.at).toBe(1.033);
  });

  it("the timeline schema refuses duplicate marker labels (ignoring case), duplicate ids and malformed ones", () => {
    const timeline = (markers: unknown[]) => ({ ...base(), markers });
    expect(parseTimeline(timeline([{ id: "m_a", at: 1, label: "Hook" }, { id: "m_b", at: 2, label: "hook" }]))).toMatchObject({
      ok: false,
      error: expect.stringMatching(/markers\.1\.label.*already marker m_a/),
    });
    expect(parseTimeline(timeline([{ id: "m_a", at: 1, label: "a" }, { id: "m_a", at: 2, label: "b" }]))).toMatchObject({ ok: false });
    expect(parseTimeline(timeline([{ id: "hook", at: 1, label: "a" }]))).toMatchObject({ ok: false });
    expect(parseTimeline(timeline([{ id: "m_a", at: 1, label: " a" }]))).toMatchObject({ ok: false });
    expect(parseTimeline(timeline([{ id: "m_a", at: 1, label: "a", color: "pink" }]))).toMatchObject({ ok: false });
    expect(parseTimeline(timeline([{ id: "m_a", at: 1, label: "Hook", color: "red" }]))).toMatchObject({ ok: true });
  });
});

describe("tempo (ADR 0029 slice 3)", () => {
  /** base() with a talk clip on t_v (c_0001) and the music on t_a (c_0002, 0–10 s of music.wav at start 2). */
  async function scored(): Promise<Timeline> {
    let t = base();
    t = (await apply(t, "clip.add", { track: "t_v", asset: "assets/talk.mp4", start: 0 })).timeline;
    t = (await apply(t, "clip.add", { track: "t_a", asset: "assets/music.wav", start: 2, out: 10 })).timeline;
    return t;
  }

  it("tempo.set follows a media clip, or sets a nominal grid; the inverse restores the previous tempo", async () => {
    const t = await scored();
    const followed = await apply(t, "tempo.set", { clip: "c_0002" });
    expect(followed.timeline.tempo).toEqual({ clip: "c_0002" });
    expect(followed.inverse.args).toEqual({ tempo: null });
    const nominal = await apply(followed.timeline, "tempo.set", { bpm: 128, offset: 0.5, meter: 3 });
    expect(nominal.timeline.tempo).toEqual({ bpm: 128, offset: 0.5, meter: 3 });
    expect((await apply(nominal.timeline, "timeline.patch", nominal.inverse.args)).timeline.tempo).toEqual({ clip: "c_0002" });
    const riding = await apply(t, "tempo.set", { clip: "c_0002", bpm: 100, offset: 0.2504 });
    expect(riding.timeline.tempo).toEqual({ clip: "c_0002", bpm: 100, offset: 0.25 });
  });

  it("tempo.set drops defaults, snaps a nominal offset to the frame grid and replaces the whole tempo", async () => {
    const t = (await apply(base(), "tempo.set", { bpm: 120, offset: 0.51, meter: 4 })).timeline;
    expect(t.tempo).toEqual({ bpm: 120, offset: 0.5 });
    expect((await apply(t, "tempo.set", { bpm: 90 })).timeline.tempo).toEqual({ bpm: 90 });
  });

  it("tempo.set clears with `clear`, warns when there was none, and refuses mixed or empty arguments", async () => {
    const t = (await apply(base(), "tempo.set", { bpm: 120 })).timeline;
    const cleared = await apply(t, "tempo.set", { clear: true });
    expect(cleared.timeline).not.toHaveProperty("tempo");
    expect(cleared.warnings).toEqual([]);
    expect((await apply(base(), "tempo.set", { clear: true })).warnings).toEqual([expect.stringMatching(/no tempo/)]);
    expect((await rejection(apply(t, "tempo.set", { clear: true, bpm: 100 }))).message).toMatch(/clear/);
    expect((await rejection(apply(t, "tempo.set", {}))).message).toMatch(/nothing to set/);
    expect((await rejection(apply(t, "tempo.set", { offset: 1 }))).message).toMatch(/needs|nominal|bpm/);
  });

  it("tempo.set refuses a clip that is not a media clip of a video or audio track, or does not exist", async () => {
    let t = await scored();
    t = (await apply(t, "clip.add", { track: "t_v", type: "hyperframes", duration: 2, start: 20, props: { title: "x" } }, context({ newId: () => "c_gen" }))).timeline;
    expect((await rejection(apply(t, "tempo.set", { clip: "c_gen" }))).message).toMatch(/not a media clip/);
    expect((await rejection(apply(t, "tempo.set", { clip: "c_none" }))).code).toBe(ErrorCode.ClipNotFound);
  });

  it("removing the clip the tempo follows clears the tempo with a warning, and the inverse brings both back", async () => {
    const t = (await apply(await scored(), "tempo.set", { clip: "c_0002" })).timeline;
    const removed = await apply(t, "clip.remove", { clip: "c_0002" });
    expect(removed.timeline).not.toHaveProperty("tempo");
    expect(removed.warnings).toEqual([expect.stringMatching(/followed clip c_0002.*tempo cleared/)]);
    const back = await apply(removed.timeline, "timeline.patch", removed.inverse.args);
    expect(back.timeline.tempo).toEqual({ clip: "c_0002" });
    expect(clipsOf(back.timeline, "t_a").map((clip) => clip.id)).toEqual(["c_0002"]);
    const withoutTrack = await apply(t, "track.remove", { track: "t_a", force: true });
    expect(withoutTrack.timeline).not.toHaveProperty("tempo");
    // A nominal tempo has no clip to lose.
    const nominal = (await apply(await scored(), "tempo.set", { bpm: 100 })).timeline;
    expect((await apply(nominal, "clip.remove", { clip: "c_0002" })).timeline.tempo).toEqual({ bpm: 100 });
  });

  it("splitting the clip the tempo follows keeps it on the left part and says so", async () => {
    const t = (await apply(await scored(), "tempo.set", { clip: "c_0002" })).timeline;
    const split = await apply(t, "clip.split", { clip: "c_0002", at: 6 }, context({ newId: () => "c_right" }));
    expect(split.timeline.tempo).toEqual({ clip: "c_0002" });
    expect(split.warnings).toEqual([expect.stringMatching(/follows c_0002, the left part.*c_right/)]);
  });

  it("timeline.patch refuses a tempo naming a clip that is not there, and the schema agrees", async () => {
    const t = await scored();
    expect((await rejection(apply(t, "timeline.patch", { tempo: { clip: "c_none" } }))).message).toMatch(/tempo\.clip/);
    expect(parseTimeline({ ...t, tempo: { clip: "c_0001" } })).toMatchObject({ ok: true });
    expect(parseTimeline({ ...t, tempo: { clip: "c_none" } })).toMatchObject({ ok: false, error: expect.stringMatching(/tempo\.clip/) });
    expect(parseTimeline({ ...t, tempo: { offset: 1 } })).toMatchObject({ ok: false });
    expect(parseTimeline({ ...t, tempo: { clip: "c_0001", meter: 4 } })).toMatchObject({ ok: false, error: expect.stringMatching(/bpm/) });
    expect(parseTimeline({ ...t, tempo: { bpm: 10 } })).toMatchObject({ ok: false });
    expect(parseTimeline({ ...t, tempo: { bpm: 120, extra: 1 } })).toMatchObject({ ok: false });
  });
});

describe("letterbox (ADR 0043 slice 1)", () => {
  it("letterbox.set stores the aspect, replaces it, and the inverse restores the previous one", async () => {
    const set = await apply(base(), "letterbox.set", { aspect: 2.39 });
    expect(set.timeline.letterbox).toEqual({ aspect: 2.39 });
    expect(set.inverse.args).toEqual({ letterbox: null });
    const flat = await apply(set.timeline, "letterbox.set", { aspect: 1.85 });
    expect(flat.timeline.letterbox).toEqual({ aspect: 1.85 });
    expect(flat.inverse.args).toEqual({ letterbox: { aspect: 2.39 } });
    expect((await apply(flat.timeline, "timeline.patch", flat.inverse.args)).timeline.letterbox).toEqual({ aspect: 2.39 });
    expect(parseTimeline(flat.timeline)).toMatchObject({ ok: true });
  });

  it("letterbox.set clears with `clear`, warns when there was none, and refuses mixed, empty or non-positive arguments", async () => {
    const t = (await apply(base(), "letterbox.set", { aspect: 2.39 })).timeline;
    const cleared = await apply(t, "letterbox.set", { clear: true });
    expect(cleared.timeline).not.toHaveProperty("letterbox");
    expect(cleared.warnings).toEqual([]);
    expect((await apply(base(), "letterbox.set", { clear: true })).warnings).toEqual([expect.stringMatching(/no letterbox/)]);
    expect((await rejection(apply(t, "letterbox.set", { clear: true, aspect: 2 }))).message).toMatch(/clear/);
    expect((await rejection(apply(t, "letterbox.set", {}))).message).toMatch(/nothing to set/);
    expect(() => op("letterbox.set", { aspect: 0 })).toThrow();
    expect(parseTimeline({ ...base(), letterbox: { aspect: -1 } })).toMatchObject({ ok: false });
  });

  it("letterbox.set with `format` writes that format's override in `formats` and clears it again (ADR 0027 decision 14)", async () => {
    const formats = [
      { id: "16x9", width: 1920, height: 1080 },
      { id: "9x16", width: 1080, height: 1920 },
      { id: "1x1", width: 1080, height: 1080 },
    ];
    const withFormats = context({ formats });
    const primary = (await apply(base(), "letterbox.set", { aspect: 2.39 }, withFormats)).timeline;
    const set = await apply(primary, "letterbox.set", { aspect: 1.85, format: "9x16" }, withFormats);
    expect(set.timeline.letterbox).toEqual({ aspect: 2.39 });
    expect(set.timeline.formats).toEqual({ "9x16": { letterbox: { aspect: 1.85 } } });
    expect(set.inverse.args).toEqual({ formatLetterbox: { "9x16": null } });
    expect(parseTimeline(set.timeline).ok).toBe(true);
    // Replace one format, add another; each inverse restores exactly its own.
    const second = await apply(set.timeline, "letterbox.set", { aspect: 1, format: "1x1" }, withFormats);
    expect(second.timeline.formats).toEqual({ "9x16": { letterbox: { aspect: 1.85 } }, "1x1": { letterbox: { aspect: 1 } } });
    const replaced = await apply(second.timeline, "letterbox.set", { aspect: 2, format: "9x16" }, withFormats);
    expect(replaced.inverse.args).toEqual({ formatLetterbox: { "9x16": { aspect: 1.85 } } });
    expect((await apply(replaced.timeline, "timeline.patch", replaced.inverse.args)).timeline.formats).toEqual(second.timeline.formats);
    // Undoing the last override removes the `formats` field.
    expect((await apply(set.timeline, "timeline.patch", set.inverse.args)).timeline).not.toHaveProperty("formats");
    const cleared = await apply(second.timeline, "letterbox.set", { clear: true, format: "1x1" }, withFormats);
    expect(cleared.timeline.formats).toEqual({ "9x16": { letterbox: { aspect: 1.85 } } });
    expect((await apply(cleared.timeline, "letterbox.set", { clear: true, format: "9x16" }, withFormats)).timeline).not.toHaveProperty("formats");
    expect((await apply(primary, "letterbox.set", { clear: true, format: "9x16" }, withFormats)).warnings).toEqual([expect.stringMatching(/format 9x16 has no letterbox/)]);
    // The primary's own letterbox is untouched by a format's clear.
    expect(cleared.timeline.letterbox).toEqual({ aspect: 2.39 });
  });

  it("letterbox.set with `format` names the primary or an unknown format, and warns when the format already has the aspect", async () => {
    const formats = [
      { id: "16x9", width: 1920, height: 1080 },
      { id: "9x16", width: 1080, height: 1920 },
    ];
    const withFormats = context({ formats });
    expect((await rejection(apply(base(), "letterbox.set", { aspect: 2, format: "16x9" }, withFormats))).code).toBe(ErrorCode.InvalidOperation);
    expect((await rejection(apply(base(), "letterbox.set", { aspect: 2, format: "4x5" }, withFormats))).code).toBe(ErrorCode.FormatNotFound);
    expect((await apply(base(), "letterbox.set", { aspect: 9 / 16, format: "9x16" }, withFormats)).warnings).toEqual([expect.stringMatching(/1080x1920\) already has aspect/)]);
    // The primary-only reminder is for the primary's own bars.
    expect((await apply(base(), "letterbox.set", { aspect: 1.85, format: "9x16" }, withFormats)).warnings).toEqual([]);
  });

  it("warns when the primary frame already has the aspect, and that other formats show no bars", async () => {
    const formats = [
      { id: "16x9", width: 1920, height: 1080 },
      { id: "9x16", width: 1080, height: 1920 },
    ];
    expect((await apply(base(), "letterbox.set", { aspect: 16 / 9 }, context({ formats: formats.slice(0, 1) }))).warnings).toEqual([
      expect.stringMatching(/1920x1080\) already has aspect/),
    ]);
    expect((await apply(base(), "letterbox.set", { aspect: 2.39 }, context({ formats }))).warnings).toEqual([expect.stringMatching(/primary format \(16x9\) only/)]);
  });
});

// Property-style: random operation sequences from a seeded PRNG (no dependency).

function prng(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    float: (max: number) => Math.round(next() * max * 1000) / 1000,
    int: (max: number) => Math.floor(next() * max),
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!,
    chance: (p: number) => next() < p,
  };
}

function randomRequest(rand: ReturnType<typeof prng>, timeline: Timeline): { name: OperationRequest["op"]; args: Record<string, unknown> } {
  const tracks = timeline.tracks;
  const clipTracks = tracks.filter((t): t is ClipTrack => t.kind !== "subtitles");
  const clips = clipTracks.flatMap((t) => t.clips);
  const trackId = () => (tracks.length > 0 ? rand.pick(tracks).id : "t_none");
  const clipTrackId = () => (clipTracks.length > 0 ? rand.pick(clipTracks).id : "t_none");
  const clipId = () => (clips.length > 0 ? rand.pick(clips).id : "c_none");
  const time = () => rand.float(40);
  const markers = timeline.markers ?? [];
  const markerRef = () => (markers.length > 0 ? (rand.chance(0.5) ? rand.pick(markers).id : rand.pick(markers).label) : "m_none");
  const label = () => rand.pick(["hook", "intro", "cta", "beat", "Hook"]);
  switch (rand.int(15)) {
    case 14:
      return { name: "clip.copy", args: { clip: clipId(), ...(rand.chance(0.7) ? { start: time() } : {}), ...(rand.chance(0.3) ? { track: clipTrackId() } : {}), ...(rand.chance(0.4) ? { ripple: true } : {}) } };
    case 0:
      return { name: "track.add", args: { kind: rand.pick(["video", "audio", "subtitles"] as const), follows: clipTrackId(), ...(rand.chance(0.3) ? { index: rand.int(tracks.length + 1) } : {}) } };
    case 1:
      return { name: "track.remove", args: { track: trackId(), force: rand.chance(0.5) } };
    case 2:
    case 3: {
      const kind = rand.pick(["media", "media", "hyperframes", "timeline"] as const);
      const base = { track: clipTrackId(), ...(rand.chance(0.7) ? { start: time() } : {}) };
      if (kind === "hyperframes") return { name: "clip.add", args: { ...base, type: kind, duration: rand.float(5) + 0.1, props: { title: "x" } } };
      if (kind === "timeline") return { name: "clip.add", args: { ...base, type: kind, source: "timelines/intro.json", ...(rand.chance(0.5) ? { in: rand.float(2) } : {}) } };
      const asset = rand.pick(Object.keys(SOURCES));
      return {
        name: "clip.add",
        args: {
          ...base,
          asset,
          ...(rand.chance(0.6) ? { in: rand.float(5) } : {}),
          ...(rand.chance(0.5) ? { out: rand.float(12) } : { duration: rand.float(4) + 0.05 }),
          ...(rand.chance(0.3) ? { speed: rand.pick([0.5, 1.15, 2]) } : {}),
          ...(rand.chance(0.3) ? { ripple: true } : {}),
        },
      };
    }
    case 4:
      return { name: "clip.move", args: { clip: clipId(), ...(rand.chance(0.8) ? { start: time() } : {}), ...(rand.chance(0.3) ? { track: clipTrackId() } : {}) } };
    case 5: {
      const args: Record<string, unknown> = { clip: clipId() };
      if (rand.chance(0.5)) args[rand.pick(["in", "start"])] = rand.chance(0.5) ? rand.float(6) : time();
      if (rand.chance(0.6)) args[rand.pick(["out", "end"])] = rand.chance(0.5) ? rand.float(12) : time();
      if (rand.chance(0.3)) args["ripple"] = true;
      return { name: "clip.trim", args };
    }
    case 6:
      return { name: "clip.split", args: { clip: clipId(), at: time() } };
    case 7:
      return { name: "clip.remove", args: { clip: clipId() } };
    case 8:
      return { name: "clip.set", args: { clip: clipId(), ...(rand.chance(0.5) ? { speed: rand.pick([0.5, 1, 1.5, 3]) } : { gain: -rand.int(20) }), ...(rand.chance(0.3) ? { transform: { x: rand.int(100) } } : {}) } };
    case 9: {
      const from = time();
      return { name: "cut", args: { from, to: from + rand.float(5), ...(rand.chance(0.3) ? { tracks: [clipTrackId()] } : {}) } };
    }
    case 10:
      return { name: "marker.add", args: { at: time(), label: label(), ...(rand.chance(0.3) ? { color: rand.pick(["red", "blue"]) } : {}) } };
    case 11:
      return rand.chance(0.5)
        ? { name: "marker.set", args: { marker: markerRef(), ...(rand.chance(0.6) ? { at: time() } : {}), ...(rand.chance(0.4) ? { label: label() } : {}) } }
        : { name: "marker.remove", args: { marker: markerRef() } };
    case 12:
      return rand.chance(0.15) ? { name: "tempo.set", args: { clear: true } } : { name: "tempo.set", args: rand.chance(0.5) ? { clip: clipId() } : { bpm: 60 + rand.int(100) } };
    default:
      return { name: "track.add", args: { kind: rand.pick(["video", "audio"] as const) } };
  }
}

/** Invariants every applied operation must leave (SPEC §5.3, decision 8). */
function assertInvariants(timeline: Timeline, fps: number): void {
  expect(parseTimeline(timeline).ok).toBe(true);
  const onGrid = (t: number) => {
    expect(Math.abs(t * fps - Math.round(t * fps))).toBeLessThan(0.05);
    expect(Math.round(t * 1000) / 1000).toBe(t);
  };
  for (const marker of timeline.markers ?? []) onGrid(marker.at);
  expect(timeline.markers?.length).not.toBe(0);
  for (const track of timeline.tracks) {
    if (track.kind === "subtitles") continue;
    let previousEnd = -Infinity;
    for (const clip of track.clips) {
      onGrid(clip.start);
      let duration: number;
      if (clip.type === "media") {
        const media = clip as Extract<Clip, { type: "media" }>;
        onGrid(media.in);
        onGrid(media.out);
        expect(media.in).toBeGreaterThanOrEqual(0);
        expect(media.speed ?? 1).toBeGreaterThan(0);
        const source = SOURCES[media.asset]!;
        if (source.duration !== null) expect(media.out).toBeLessThanOrEqual(source.duration);
        expect(track.kind === "video" ? source.video : source.audio).toBe(true);
        duration = (media.out - media.in) / (media.speed ?? 1);
      } else {
        const generated = clip as { in?: number; duration?: number };
        duration = generated.duration ?? 5 - (generated.in ?? 0);
        if (clip.type === "timeline") expect((generated.in ?? 0) + duration).toBeLessThanOrEqual(5.0005);
      }
      const startFrame = Math.round(clip.start * fps);
      const endFrame = Math.round((clip.start + duration) * fps);
      expect(endFrame - startFrame).toBeGreaterThanOrEqual(1);
      expect(startFrame).toBeGreaterThanOrEqual(previousEnd);
      previousEnd = endFrame;
    }
  }
}

describe("nested timeline unavailable", () => {
  /**
   * t_v: c_m media 0–3, c_n nests missing timelines/gone.json at 10 (end unknown), c_after media 20–23.
   * t_a: c_a media 0–5.
   */
  function broken(): Timeline {
    const media = (id: string, start: number): Clip => ({ id, type: "media", asset: "assets/talk.mp4", start, in: 0, out: 3 });
    return {
      ...createTimeline("main"),
      tracks: [
        {
          id: "t_v",
          kind: "video",
          clips: [media("c_m", 0), { id: "c_n", type: "timeline", source: "timelines/gone.json", start: 10 }, media("c_after", 20)],
        },
        { id: "t_a", kind: "audio", clips: [{ id: "c_a", type: "media", asset: "assets/music.wav", start: 0, in: 0, out: 5 }] },
      ],
    };
  }

  function expectNamesClip(error: RpcError, op: string) {
    expect(error.code).toBe(ErrorCode.NestedTimelineUnavailable);
    expect(error.message).toContain(`${op}: clip c_n on track t_v of timeline main nests timelines/gone.json`);
    expect(error.message).toContain("timelines/gone.json does not exist. Restore timelines/gone.json (existing timelines: intro, main)");
    expect(error.message).toContain("`frameshell clip remove c_n`");
    expect(error.data).toEqual({
      timeline: "main",
      track: "t_v",
      clip: "c_n",
      source: "timelines/gone.json",
      broken: "timelines/gone.json",
      reason: "missing",
      details: "",
    });
  }

  it("removes the clip, and its track with --force, reporting an open or bounded range", async () => {
    const removed = await apply(broken(), "clip.remove", { clip: "c_n" });
    expect(clipsOf(removed.timeline, "t_v").map((c) => c.id)).toEqual(["c_m", "c_after"]);
    // Its end is unknown, but it ended by the next clip's start before the removal.
    expect(removed.changes).toEqual({ added: [], updated: [], removed: ["c_n"], range: { from: 10, to: 20 } });
    // Undo cannot check a clip of unknown length for overlaps: refused until the file is back.
    expectNamesClip(await rejection(apply(removed.timeline, "timeline.patch", removed.inverse.args)), "timeline.patch");
    const restored = context({ nestedDuration: async () => 5 });
    const inverse = await apply(removed.timeline, "timeline.patch", removed.inverse.args, restored);
    expect(clipsOf(inverse.timeline, "t_v")).toEqual(clipsOf(broken(), "t_v"));

    const last = await apply((await apply(broken(), "clip.remove", { clip: "c_after" })).timeline, "clip.remove", { clip: "c_n" });
    expect(last.changes.range).toEqual({ from: 10, to: null });

    const track = await apply(broken(), "track.remove", { track: "t_v", force: true });
    expect(track.timeline.tracks.map((t) => t.id)).toEqual(["t_a"]);
    expect(track.changes).toMatchObject({ removed: ["t_v"], range: { from: 0, to: 23 } });
  });

  it("cuts before the clip (it only shifts) but refuses a cut that may reach into it", async () => {
    const { timeline } = await apply(broken(), "cut", { from: 7, to: 8 });
    expect(clipsOf(timeline, "t_v").map((c) => [c.id, c.start])).toEqual([["c_m", 0], ["c_n", 9], ["c_after", 19]]);
    expectNamesClip(await rejection(apply(broken(), "cut", { from: 11, to: 12 })), "cut");
  });

  it("moves other clips unless they may overlap it", async () => {
    const away = await apply(broken(), "clip.move", { clip: "c_after", start: 25 });
    expect(clipsOf(away.timeline, "t_v").map((c) => c.start)).toEqual([0, 10, 25]);
    const before = await apply(broken(), "clip.move", { clip: "c_m", start: 5 });
    expect(clipsOf(before.timeline, "t_v").map((c) => c.start)).toEqual([5, 10, 20]);
    expectNamesClip(await rejection(apply(broken(), "clip.move", { clip: "c_after", start: 15 })), "clip.move");
    expectNamesClip(await rejection(apply(broken(), "clip.move", { clip: "c_n", start: 12 })), "clip.move");
  });

  it("names the clip, its track and the fix when an edit needs its length", async () => {
    expectNamesClip(await rejection(apply(broken(), "clip.split", { clip: "c_n", at: 11 })), "clip.split");
    expectNamesClip(await rejection(apply(broken(), "clip.trim", { clip: "c_n", end: 12 })), "clip.trim");
    expectNamesClip(await rejection(apply(broken(), "clip.add", { track: "t_v", asset: "assets/talk.mp4" })), "clip.add");
  });

  it("blames the `source` arg of clip.add: missing file with the timelines that exist, or a cycle", async () => {
    const missing = await rejection(apply(base(), "clip.add", { track: "t_v", type: "timeline", source: "timelines/gone.json" }));
    expect(missing.code).toBe(ErrorCode.TimelineNotFound);
    expect(missing.message).toBe("clip.add: no timeline file timelines/gone.json; timelines: intro, main (pass the id, e.g. `intro`).");
    expect(missing.data).toEqual({ timeline: "timelines/gone.json", path: "timelines/gone.json", available: ["intro", "main"] });

    const cyclic = context({
      nestedDuration: async (source) => {
        throw new NestedTimelineError("cycle", [source, "timelines/main.json"], "timelines/main.json -> timelines/loop.json -> timelines/main.json");
      },
    });
    const cycle = await rejection(apply(base(), "clip.add", { track: "t_v", type: "timeline", source: "timelines/loop.json" }, cyclic));
    expect(cycle.code).toBe(ErrorCode.InvalidOperation);
    expect(cycle.data).toMatchObject({ field: "source" });
    expect(cycle.message).toMatch(/timelines\/main\.json would contain itself .*Nested timelines cannot form a cycle\./);
  });
});

describe("operation properties", () => {
  it.each([1, 2, 3, 4, 5, 6, 7, 8])("seed %i: every applied op keeps the invariants and apply∘inverse = identity", async (seed) => {
    const rand = prng(seed);
    const ctx = context();
    let timeline = base();
    const applied = new Set<string>();
    for (let step = 0; step < 250; step++) {
      const { name, args } = randomRequest(rand, timeline);
      let request: OperationRequest;
      try {
        request = op(name, args);
      } catch {
        continue; // Params the registry rejects never reach the engine.
      }
      let result;
      try {
        result = await applyOperation(timeline, request, ctx);
      } catch (error) {
        // Rejections must be actionable RpcErrors, never crashes.
        expect(error, `${name} ${JSON.stringify(args)}`).toBeInstanceOf(RpcError);
        expect([ErrorCode.InvalidOperation, ErrorCode.TrackNotFound, ErrorCode.ClipNotFound]).toContain((error as RpcError).code);
        continue;
      }
      applied.add(name);
      expect(result.timeline.revision).toBe(timeline.revision + 1);
      assertInvariants(result.timeline, 30);

      const undone = await applyOperation(result.timeline, result.inverse, ctx);
      expect(undone.timeline.tracks, `inverse of ${name} ${JSON.stringify(args)}`).toEqual(timeline.tracks);
      expect(undone.timeline.markers, `inverse of ${name} ${JSON.stringify(args)}`).toEqual(timeline.markers);
      expect(undone.timeline.tempo, `inverse of ${name} ${JSON.stringify(args)}`).toEqual(timeline.tempo);
      const redone = await applyOperation(undone.timeline, undone.inverse, ctx);
      expect(redone.timeline.tracks).toEqual(result.timeline.tracks);
      expect(redone.timeline.markers).toEqual(result.timeline.markers);
      expect(redone.timeline.tempo).toEqual(result.timeline.tempo);
      timeline = result.timeline;
    }
    expect(applied.size).toBeGreaterThanOrEqual(10);
  });
});

describe("clip.set motionBlur (ADR 0041)", () => {
  const supported = () => context({ clipTypes: async () => new Map([["hyperframes", { validateProps: async () => null, motionBlur: true }]]) });
  const blurOf = (timeline: Timeline) => (clipsOf(timeline, "t_v")[0] as { motionBlur?: unknown }).motionBlur;
  const withCard = async (ctx = supported()) =>
    (await apply(base(), "clip.add", { track: "t_v", type: "hyperframes", source: "c/index.html", start: 0, duration: 5 }, ctx)).timeline;

  it("turns it on with {}, merges field by field, clears with null, and the inverse restores what was there", async () => {
    const ctx = supported();
    const t0 = await withCard(ctx);
    const on = await apply(t0, "clip.set", { clip: "c_0001", motionBlur: {} }, ctx);
    expect(blurOf(on.timeline)).toEqual({});
    expect(on.warnings).toEqual([]);
    expect(parseTimeline(on.timeline).ok).toBe(true);
    const tuned = (await apply(on.timeline, "clip.set", { clip: "c_0001", motionBlur: { shutter: 90, samples: 16 } }, ctx)).timeline;
    const srgb = (await apply(tuned, "clip.set", { clip: "c_0001", motionBlur: { blend: "srgb" } }, ctx)).timeline;
    expect(blurOf(srgb)).toEqual({ shutter: 90, samples: 16, blend: "srgb" });
    const cleared = await apply(srgb, "clip.set", { clip: "c_0001", motionBlur: null }, ctx);
    expect(clipsOf(cleared.timeline, "t_v")[0]).not.toHaveProperty("motionBlur");
    expect(blurOf((await apply(cleared.timeline, "timeline.patch", cleared.inverse.args, ctx)).timeline)).toEqual({ shutter: 90, samples: 16, blend: "srgb" });
    expect(clipsOf((await apply(on.timeline, "timeline.patch", on.inverse.args, ctx)).timeline, "t_v")).toEqual(clipsOf(t0, "t_v"));
  });

  it("stores it with a warning when the plugin does not apply it, and refuses media clips, a format and bad numbers", async () => {
    const plain = context({ clipTypes: async () => new Map([["hyperframes", { validateProps: async () => null }]]) });
    const stored = await apply(await withCard(plain), "clip.set", { clip: "c_0001", motionBlur: {} }, plain);
    expect(blurOf(stored.timeline)).toEqual({});
    expect(stored.warnings).toEqual([expect.stringMatching(/hyperframes plugin does not apply motion blur yet: c_0001 keeps rendering sharp/)]);

    const ctx = supported();
    expect((await rejection(apply((await apply(base(), "clip.add", { track: "t_v", asset: "assets/talk.mp4", start: 10, in: 2, out: 8 }, ctx)).timeline, "clip.set", { clip: "c_0001", motionBlur: {} }, ctx))).message).toMatch(/only generated clips take `motionBlur`/);
    const card = await withCard();
    expect((await rejection(apply(card, "clip.set", { clip: "c_0001", format: "9x16", motionBlur: {} }, ctx))).message).toMatch(
      /`motionBlur` is shared by every format/,
    );
    for (const bad of [{ shutter: 0 }, { shutter: 400 }, { samples: 0 }, { samples: 65 }, { samples: 2.5 }, { blend: "log" }, { phase: 10 }]) {
      expect((await rejection(apply(card, "clip.set", { clip: "c_0001", motionBlur: bad }, ctx))).code).toBe(ErrorCode.InvalidParams);
    }
  });
});

describe("clip.set elements (ADR 0021)", () => {
  const supported = () =>
    context({ clipTypes: async () => new Map([["hyperframes", { validateProps: async () => null, elementStyles: true }]]) });
  async function withTitle(ctx = supported()) {
    return (
      await apply(base(), "clip.add", { track: "t_v", type: "hyperframes", source: "c/index.html", start: 0, duration: 5 }, ctx)
    ).timeline;
  }
  const elementsOf = (timeline: Timeline) => (clipsOf(timeline, "t_v")[0] as { elements?: unknown }).elements;

  it("merges per selector, removes with null and clears with null; an empty map is absent", async () => {
    const ctx = supported();
    let t = await withTitle(ctx);
    t = (await apply(t, "clip.set", { clip: "c_0001", elements: { "#title": { y: -40, scale: 1.2 }, "#logo": { x: 10 } } }, ctx)).timeline;
    expect(elementsOf(t)).toEqual({ "#title": { y: -40, scale: 1.2 }, "#logo": { x: 10 } });
    t = (await apply(t, "clip.set", { clip: "c_0001", elements: { "#title": { x: 5 } } }, ctx)).timeline;
    expect(elementsOf(t)).toEqual({ "#title": { x: 5 }, "#logo": { x: 10 } });
    t = (await apply(t, "clip.set", { clip: "c_0001", elements: { "#title": null } }, ctx)).timeline;
    expect(elementsOf(t)).toEqual({ "#logo": { x: 10 } });
    const cleared = (await apply(t, "clip.set", { clip: "c_0001", elements: null }, ctx)).timeline;
    expect(clipsOf(cleared, "t_v")[0]).not.toHaveProperty("elements");
    const emptied = (await apply(t, "clip.set", { clip: "c_0001", elements: { "#logo": null } }, ctx)).timeline;
    expect(clipsOf(emptied, "t_v")[0]).not.toHaveProperty("elements");
  });

  it("inverse restores the previous elements, or their absence", async () => {
    const ctx = supported();
    const t0 = await withTitle(ctx);
    const set = await apply(t0, "clip.set", { clip: "c_0001", elements: { "#title": { y: 8 } } }, ctx);
    expect(clipsOf((await apply(set.timeline, "timeline.patch", set.inverse.args, ctx)).timeline, "t_v")).toEqual(clipsOf(t0, "t_v"));
    const clear = await apply(set.timeline, "clip.set", { clip: "c_0001", elements: null }, ctx);
    const undone = (await apply(clear.timeline, "timeline.patch", clear.inverse.args, ctx)).timeline;
    expect(elementsOf(undone)).toEqual({ "#title": { y: 8 } });
  });

  it("refuses an adapter without support, unsafe selectors, media clips and bad numbers", async () => {
    const plain = context({ clipTypes: async () => new Map([["hyperframes", { validateProps: async () => null }]]) });
    const unsupported = await withTitle(plain);
    expect((await rejection(apply(unsupported, "clip.set", { clip: "c_0001", elements: { "#a": { x: 1 } } }, plain))).message).toMatch(
      /does not support `elements`/,
    );
    const ctx = supported();
    const t = await withTitle(ctx);
    expect((await rejection(apply(t, "clip.set", { clip: "c_0001", elements: { "a { color: red }": { x: 1 } } }, ctx))).data).toMatchObject({
      field: "elements",
    });
    const media = (await apply(base(), "clip.add", { track: "t_v", asset: "assets/talk.mp4", start: 0 })).timeline;
    expect((await rejection(apply(media, "clip.set", { clip: "c_0001", elements: { "#a": { x: 1 } } }))).message).toMatch(/only adapter clips/);
    expect(() => op("clip.set", { clip: "c_0001", elements: { "#a": { scale: 0 } } })).toThrow();
  });
});
