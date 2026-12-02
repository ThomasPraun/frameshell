import { ErrorCode, RpcError } from "@frameshell/protocol";
import { type ProgramTrack, type Timeline, createTimeline } from "@frameshell/schema";
import { describe, expect, it } from "vitest";
import { type EditContext, type OperationRequest, type SourceInfo, applyOperation, applyPatch } from "../src/index.js";

// `multicam.create` and `multicam.offset` through the engine: group, program track and grid shot in one operation, and its inverse.

const SOURCES: Record<string, SourceInfo> = {
  "assets/ana.mp4": { duration: 20, video: true, audio: true },
  "assets/ben.mp4": { duration: 18, video: true, audio: true },
  "assets/Ben Two.mov": { duration: 18, video: true, audio: true },
  "assets/mic.wav": { duration: 20, video: false, audio: true },
  "assets/Lav Ben.wav": { duration: 25, video: false, audio: true },
  "assets/mute.mp4": { duration: 10, video: true, audio: false },
  "assets/still.png": { duration: null, video: true, audio: false },
};

function context(): EditContext {
  let next = 0;
  return {
    fps: 30,
    source: async (asset) => {
      const info = SOURCES[asset];
      if (!info) throw new RpcError(ErrorCode.AssetNotFound, `${asset} not found`, { path: asset });
      return info;
    },
    nestedDuration: async () => 0,
    clipTypes: async () => new Map(),
    newId: (prefix) => `${prefix}_${String(++next).padStart(4, "0")}`,
  };
}

const create = (angles: { asset: string; name?: string; offset: number }[], extra: { name?: string } = {}) =>
  ({ op: "multicam.create", args: { angles, ...extra } }) as OperationRequest;

async function rejection(promise: Promise<unknown>): Promise<RpcError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof RpcError) return error;
    throw error;
  }
  throw new Error("expected a rejection");
}

const BASE = (): Timeline => ({ ...createTimeline("main"), tracks: [{ id: "t_v", kind: "video", clips: [] }] });

describe("multicam.create", () => {
  it("adds the group, a program track on top and one grid shot over the whole length, with an inverse", async () => {
    const before = BASE();
    const applied = await applyOperation(
      before,
      create([
        { asset: "assets/ana.mp4", name: "Ana", offset: 0 },
        { asset: "assets/ben.mp4", name: "Ben", offset: 2.5 },
      ]),
      context(),
    );
    expect(applied.timeline.groups).toEqual([
      {
        id: "g_0001",
        angles: [
          { id: "ana", name: "Ana", asset: "assets/ana.mp4", offset: 0 },
          { id: "ben", name: "Ben", asset: "assets/ben.mp4", offset: 2.5 },
        ],
      },
    ]);
    // Ben ends at 2.5 + 18 = 20.5 s, later than Ana (20 s).
    expect(applied.timeline.tracks.map((track) => track.id)).toEqual(["t_v", "t_0002"]);
    expect(applied.timeline.tracks[1]).toEqual({
      id: "t_0002",
      kind: "program",
      name: "Multicam",
      group: "g_0001",
      clips: [{ id: "c_0003", type: "shot", start: 0, in: 0, out: 20.5, shot: "grid", angles: ["ana", "ben"] }],
    });
    expect(applied.changes.added).toEqual(["g_0001", "t_0002"]);
    expect(applied.timeline.revision).toBe(before.revision + 1);

    const restored = applyPatch(applied.timeline, applied.inverse.args);
    expect(restored.groups).toBeUndefined();
    expect(restored.tracks).toEqual(before.tracks);
  });

  it("names angles after the files by default, keeps ids unique and names the group and track", async () => {
    const { timeline } = await applyOperation(
      BASE(),
      create([{ asset: "assets/ben.mp4", offset: 0 }, { asset: "assets/Ben Two.mov", name: "ben", offset: 0 }], { name: "Podcast" }),
      context(),
    );
    expect(timeline.groups![0]).toMatchObject({
      name: "Podcast",
      angles: [{ id: "ben", name: "ben" }, { id: "ben-2", name: "ben" }],
    });
    expect(timeline.tracks.at(-1)).toMatchObject({ name: "Podcast" });
  });

  it("makes a second group beside the first, each with its own program track", async () => {
    const files = [{ asset: "assets/ana.mp4", offset: 0 }, { asset: "assets/ben.mp4", offset: 0 }];
    const first = await applyOperation(BASE(), create(files), context());
    const ctx = context();
    ctx.newId = (prefix) => `${prefix}_x${Math.random().toString(16).slice(2, 8)}`;
    const second = await applyOperation(first.timeline, create(files), ctx);
    expect(second.timeline.groups).toHaveLength(2);
    expect(second.timeline.tracks.filter((track) => track.kind === "program")).toHaveLength(2);
  });

  it("refuses a file twice, a file without a picture and a still image, saying how to fix it", async () => {
    const twice = await rejection(applyOperation(BASE(), create([{ asset: "assets/ana.mp4", offset: 0 }, { asset: "assets/ana.mp4", offset: 0 }]), context()));
    expect(twice).toMatchObject({ code: ErrorCode.InvalidOperation, message: expect.stringContaining("listed twice") });
    for (const asset of ["assets/mic.wav", "assets/still.png"]) {
      const error = await rejection(applyOperation(BASE(), create([{ asset: "assets/ana.mp4", offset: 0 }, { asset, offset: 0 }]), context()));
      expect(error.message).toContain(`${asset} has no moving picture`);
    }
    const missing = await rejection(applyOperation(BASE(), create([{ asset: "assets/ana.mp4", offset: 0 }, { asset: "assets/nope.mp4", offset: 0 }]), context()));
    expect(missing.code).toBe(ErrorCode.AssetNotFound);
  });

  it("warns about effects the shots leave behind and subtitles that follow the old track (#823, ADR 0052)", async () => {
    const before: Timeline = {
      ...createTimeline("main"),
      tracks: [
        {
          id: "t_v",
          kind: "video",
          clips: [
            { id: "c_a", type: "media", asset: "assets/ana.mp4", start: 0, in: 0, out: 5, speed: 1, grade: { exposure: 0.5 }, vignette: {}, fadeIn: 0.5 },
            { id: "c_b", type: "media", asset: "assets/ana.mp4", start: 5, in: 5, out: 8, speed: 1 },
            { id: "c_m", type: "media", asset: "assets/mute.mp4", start: 8, in: 0, out: 2, speed: 1, grain: {} },
          ],
        },
        { id: "t_a", kind: "audio", clips: [{ id: "c_v", type: "media", asset: "assets/ben.mp4", start: 0, in: 0, out: 5, speed: 1, audio: { effects: [{ kind: "highpass" }] } }] },
        { id: "t_s", kind: "subtitles", follows: "t_v" },
      ],
    };
    const applied = await applyOperation(
      before,
      create([
        { asset: "assets/ana.mp4", name: "Ana", offset: 0 },
        { asset: "assets/ben.mp4", name: "Ben", offset: 0.4 },
      ]),
      context(),
    );
    const program = applied.timeline.tracks.find((track) => track.kind === "program")!;
    expect(applied.warnings).toEqual([
      expect.stringMatching(/^the group's shots do not use the effects on t_v: c_a \(grade, vignette, transition\)\. /),
      expect.stringMatching(/^the group's shots do not use the effects on t_a: c_v \(audio effects\)\. /),
      `subtitle track t_s follows t_v, not the group: its words keep t_v's times, off by each angle's offset. ` +
        `\`frameshell track set t_s --follows ${program.id}\` makes it follow the program track (ADR 0052).`,
    ]);
    // Nothing is moved or rewritten.
    expect(applied.timeline.tracks.filter((track) => track.kind !== "program")).toEqual(before.tracks);
  });

  it("warns about nothing when no track plays the group's files", async () => {
    const applied = await applyOperation(BASE(), create([{ asset: "assets/ana.mp4", offset: 0 }]), context());
    expect(applied.warnings).toEqual([]);
  });

  it("makes a solo shot for a single camera and keeps the screen mark of an angle", async () => {
    const angles = [{ asset: "assets/ben.mp4", name: "Screen", offset: 0.5, screen: true }];
    const applied = await applyOperation(BASE(), { op: "multicam.create", args: { angles } } as OperationRequest, context());
    expect(applied.timeline.groups![0]!.angles).toEqual([{ id: "screen", name: "Screen", asset: "assets/ben.mp4", offset: 0.5, screen: true }]);
    const program = applied.timeline.tracks.find((track) => track.kind === "program") as ProgramTrack;
    expect(program.clips).toEqual([expect.objectContaining({ shot: "solo", angles: ["screen"], out: 18.5 })]);
  });

  it("adds shots to a program track with clip.add: pip for a screen and a camera by default, take and scriptRef kept", async () => {
    const angles = [
      { asset: "assets/ana.mp4", name: "Camera", offset: 0 },
      { asset: "assets/ben.mp4", name: "Screen", offset: 0, screen: true },
    ];
    const created = await applyOperation(BASE(), { op: "multicam.create", args: { angles } } as OperationRequest, context());
    const program = created.timeline.tracks.find((track) => track.kind === "program") as ProgramTrack;
    const emptied = await applyOperation(created.timeline, { op: "clip.remove", args: { clip: program.clips[0]!.id } } as OperationRequest, context());
    const add = (args: Record<string, unknown>) => applyOperation(emptied.timeline, { op: "clip.add", args: { track: program.id, ...args } } as OperationRequest, context());
    const added = await add({ type: "shot", in: 2, out: 5, start: 0, take: "k_1a2b3c", scriptRef: "scripts/launch.md#hook" });
    const shots = (added.timeline.tracks.find((track) => track.kind === "program") as ProgramTrack).clips;
    expect(shots).toEqual([expect.objectContaining({ type: "shot", start: 0, in: 2, out: 5, shot: "pip", angles: ["screen", "camera"], take: "k_1a2b3c", scriptRef: "scripts/launch.md#hook" })]);
    const solo = await add({ type: "shot", in: 0, out: 1, angles: ["camera"] });
    expect((solo.timeline.tracks.find((track) => track.kind === "program") as ProgramTrack).clips[0]).toMatchObject({ shot: "solo", angles: ["camera"] });
    expect(await rejection(add({ type: "media", asset: "assets/ana.mp4" }))).toMatchObject({ message: expect.stringContaining("holds shots only") });
    expect(await rejection(add({ type: "shot", in: 0, out: 30 }))).toMatchObject({ message: expect.stringContaining("past its end") });
    expect(await rejection(add({ type: "shot", in: 1 }))).toMatchObject({ message: expect.stringContaining("need `in` and `out`") });
  });
});

describe("multicam.offset", () => {
  async function grouped() {
    const { timeline } = await applyOperation(
      BASE(),
      create([{ asset: "assets/ana.mp4", name: "Ana", offset: 0 }, { asset: "assets/ben.mp4", name: "Ben", offset: 1 }]),
      context(),
    );
    return timeline;
  }
  const shotEnd = (timeline: Timeline) => (timeline.tracks.find((t) => t.kind === "program") as ProgramTrack).clips[0]!.out;

  it("sets one angle's offset (3 decimals) and the inverse restores it", async () => {
    const before = await grouped();
    expect(shotEnd(before)).toBe(20);
    const applied = await applyOperation(before, { op: "multicam.offset", args: { group: "g_0001", angle: "ben", offset: 1.4237 } }, context());
    expect(applied.timeline.groups![0]!.angles[1]!.offset).toBe(1.424);
    expect(applied.changes.updated).toContain("g_0001");
    expect(applyPatch(applied.timeline, applied.inverse.args).groups).toEqual(before.groups);
  });

  it("refuses an offset that leaves the initial shot past the group's end", async () => {
    const { timeline } = await applyOperation(
      BASE(),
      create([{ asset: "assets/ana.mp4", offset: 0 }, { asset: "assets/ben.mp4", offset: 5 }]),
      context(),
    );
    expect(shotEnd(timeline)).toBe(23);
    const error = await rejection(applyOperation(timeline, { op: "multicam.offset", args: { group: "g_0001", angle: "ben", offset: 0 } }, context()));
    expect(error).toMatchObject({ code: ErrorCode.InvalidOperation, message: expect.stringContaining("past its end (20 s)") });
  });

  it("explains an unknown group or angle", async () => {
    const before = await grouped();
    const group = await rejection(applyOperation(before, { op: "multicam.offset", args: { group: "g_nope", angle: "ben", offset: 1 } }, context()));
    expect(group.message).toContain("Groups: g_0001");
    const angle = await rejection(applyOperation(before, { op: "multicam.offset", args: { group: "g_0001", angle: "zoe", offset: 1 } }, context()));
    expect(angle.message).toContain("Angles: ana, ben");
  });
});

describe("multicam.create with separate mics", () => {
  const mics = [
    { asset: "assets/mic.wav", name: "Ana lav", offset: 3 },
    { asset: "assets/Lav Ben.wav", offset: 0.5 },
  ];
  const withMics = (angles: { asset: string; name?: string; offset: number; mic?: number | null }[], micFiles = mics) =>
    ({ op: "multicam.create", args: { angles, mics: micFiles } }) as OperationRequest;

  it("adds the mics with their own offsets, maps angles to them, and ends the group with the cameras", async () => {
    const before = BASE();
    const applied = await applyOperation(
      before,
      withMics([
        { asset: "assets/ana.mp4", name: "Wide", offset: 0, mic: null },
        { asset: "assets/ben.mp4", name: "Ana", offset: 1, mic: 0 },
        { asset: "assets/Ben Two.mov", name: "Ben", offset: 0, mic: 1 },
        { asset: "assets/mute.mp4", name: "Ben close", offset: 0, mic: 1 },
      ]),
      context(),
    );
    const group = applied.timeline.groups![0]!;
    expect(group.angles.map((angle) => [angle.id, angle.mic])).toEqual([
      ["wide", null],
      ["ana", "ana-lav"],
      ["ben", "lav-ben"],
      ["ben-close", "lav-ben"],
    ]);
    expect(group.mics).toEqual([
      { id: "ana-lav", name: "Ana lav", asset: "assets/mic.wav", offset: 3 },
      { id: "lav-ben", name: "Lav Ben", asset: "assets/Lav Ben.wav", offset: 0.5 },
    ]);
    // The longest camera ends at 20 s; the mic, which runs to 25.5 s, does not stretch the shot.
    expect(applied.timeline.tracks.at(-1)).toMatchObject({ clips: [{ out: 20, angles: ["wide", "ana", "ben", "ben-close"] }] });
    const restored = applyPatch(applied.timeline, applied.inverse.args);
    expect(restored.groups).toBeUndefined();
  });

  it("leaves `mic` off angles without one (their own sound) and refuses a mic index that does not exist", async () => {
    const plain = await applyOperation(BASE(), withMics([{ asset: "assets/ana.mp4", offset: 0 }, { asset: "assets/ben.mp4", offset: 0 }]), context());
    expect(plain.timeline.groups![0]!.angles.map((angle) => "mic" in angle)).toEqual([false, false]);
    const bad = await rejection(
      applyOperation(BASE(), withMics([{ asset: "assets/ana.mp4", offset: 0, mic: 2 }, { asset: "assets/ben.mp4", offset: 0 }]), context()),
    );
    expect(bad).toMatchObject({ code: ErrorCode.InvalidOperation, message: expect.stringContaining("takes mic 2, but there are 2 mic(s)") });
  });

  it("refuses a mic without sound, a file that is both camera and mic, and reserved names get another id", async () => {
    const silent = await rejection(
      applyOperation(
        BASE(),
        withMics([{ asset: "assets/ana.mp4", offset: 0 }, { asset: "assets/ben.mp4", offset: 0 }], [{ asset: "assets/mute.mp4", offset: 0 }]),
        context(),
      ),
    );
    expect(silent.message).toContain("has no sound");
    const twice = await rejection(
      applyOperation(BASE(), withMics([{ asset: "assets/ana.mp4", offset: 0 }, { asset: "assets/ben.mp4", offset: 0 }], [{ asset: "assets/ana.mp4", offset: 0 }]), context()),
    );
    expect(twice.message).toContain("listed twice");
    const named = await applyOperation(
      BASE(),
      withMics([{ asset: "assets/ana.mp4", offset: 0 }, { asset: "assets/ben.mp4", offset: 0 }], [{ asset: "assets/mic.wav", name: "None", offset: 0 }]),
      context(),
    );
    expect(named.timeline.groups![0]!.mics![0]!.id).toBe("none-2");
  });
});
