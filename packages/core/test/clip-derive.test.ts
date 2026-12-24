import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type DaemonConnection, ErrorCode, connectToDaemon, methods } from "@frameshell/protocol";
import type { MediaClip } from "@frameshell/schema";
import { type Daemon, startDaemon } from "../src/index.js";
import { keysFrom } from "../src/media/derive.js";
import { tempDir, uniqueSocketPath } from "./helpers.js";
import { mediaTools, runBuffer, run, testBinaryManager } from "./media-tools.js";

// `clip.freeze`, `clip.reverse` and locked tracks through a real daemon and the managed ffmpeg.
const MEDIA_TIMEOUT = 180_000;
const W = 64;
const H = 36;
let daemon: Daemon;
let conn: DaemonConnection;
let ffmpeg: string;
let dir: string;
let video: string;
let music: string;
let clip: string;
let song: string;

/** Mean luma of the frame of `file` at `at`: the fixture gets 4 levels lighter with every frame. */
async function level(file: string, at: number): Promise<number> {
  const pixels = await runBuffer(ffmpeg, ["-v", "error", "-ss", String(at), "-i", file, "-frames:v", "1", "-vf", "extractplanes=y", "-f", "rawvideo", "-pix_fmt", "gray", "-"]);
  return pixels.reduce((sum, value) => sum + value, 0) / pixels.length;
}

/** RMS of the sound of `file` from `from` for 0.3 s. */
async function loudness(file: string, from: number): Promise<number> {
  const bytes = await runBuffer(ffmpeg, ["-v", "error", "-ss", String(from), "-t", "0.3", "-i", file, "-ac", "1", "-f", "f32le", "-"]);
  const samples = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length - (bytes.length % 4)));
  return Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length);
}

const show = () => conn.request("timeline.show", { cwd: dir, timeline: "main" });
const clipsOf = async (track: string) => (await show()).tracks.find(({ id }) => id === track)!.clips as (MediaClip & { end: number })[];
const code = (work: Promise<unknown>) => work.then(() => null, (error: { code: number }) => error.code);

/** Mean colour of the film at `at`. */
const seen = async (at: number) => {
  const out = join(dir, `at-${at}.png`);
  await conn.request("frame", { cwd: dir, timeline: "main", at, out });
  const pixels = await runBuffer(ffmpeg, ["-v", "error", "-i", out, "-vf", "scale=1:1:flags=area", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
  return [...pixels];
};

async function sameColour(a: number, b: number): Promise<void> {
  const [one, other] = [await seen(a), await seen(b)];
  for (const [channel, value] of one.entries()) expect(Math.abs(value - other[channel]!)).toBeLessThanOrEqual(2);
}

beforeAll(async () => {
  daemon = await startDaemon({ socketPath: uniqueSocketPath(), dirs: { dataDir: tempDir(), configDir: tempDir() }, binaries: testBinaryManager(), idleTimeoutMs: Infinity });
  conn = await connectToDaemon(daemon.socketPath, { client: "desktop/test" });
  ({ ffmpeg } = await mediaTools());
}, MEDIA_TIMEOUT);

afterAll(async () => {
  conn.close();
  await daemon.close();
});

beforeEach(async () => {
  const files = tempDir();
  // 2 s at 25 fps: luma 20 + 4 per frame; silent first second, a tone in the second one.
  await run(ffmpeg, [
    ...["-v", "error", "-f", "lavfi", "-i", `color=black:s=${W}x${H}:r=25:d=2,format=yuv420p,geq=lum='20+4*N':cb=90:cr=180,setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709`],
    ...["-f", "lavfi", "-i", "sine=440:d=2,volume='if(lt(t,1),0,1)':eval=frame", "-c:v", "libx264", "-crf", "4", "-c:a", "aac", join(files, "ramp.mp4")],
  ]);
  await run(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "sine=220:d=6", join(files, "song.wav")]);
  dir = tempDir();
  await conn.request("project.init", { dir });
  const config = join(dir, "frameshell.json");
  writeFileSync(config, JSON.stringify({ ...(JSON.parse(readFileSync(config, "utf8")) as object), fps: 25 }));
  await conn.request("asset.import", { cwd: dir, files: [join(files, "ramp.mp4"), join(files, "song.wav")] });
  video = (await conn.request("track.add", { cwd: dir, kind: "video" })).changes.added[0]!;
  music = (await conn.request("track.add", { cwd: dir, kind: "audio" })).changes.added[0]!;
  clip = (await conn.request("clip.add", { cwd: dir, track: video, asset: "assets/ramp.mp4", start: 1, in: 0.4, out: 1.6 })).changes.added[0]!;
  song = (await conn.request("clip.add", { cwd: dir, track: music, asset: "assets/song.wav", start: 0, in: 0, out: 6 })).changes.added[0]!;
}, MEDIA_TIMEOUT);

describe("clip.freeze", () => {
  it("holds the frame shown between the two halves of the clip, moves later clips and leaves music across it alone", async () => {
    await conn.request("clip.set", { cwd: dir, clip, transform: { scale: 0.5, x: 10 } });
    const later = (await conn.request("clip.add", { cwd: dir, track: video, asset: "assets/ramp.mp4", start: 4, in: 0, out: 1 })).changes.added[0]!;
    // Source second 0.4 + 0.6 = 1.0: frame 25.
    const result = await conn.request("clip.freeze", { cwd: dir, clip, at: 1.6, duration: 1.61 });
    expect(methods["clip.freeze"].result.parse(result)).toEqual(result);
    expect(result.asset).toBe("assets/ramp-frame-1.png");
    const [head, still, tail, after] = await clipsOf(video);
    expect(head).toMatchObject({ id: clip, start: 1, end: 1.6 });
    expect(still).toMatchObject({ id: result.clip, asset: result.asset, start: 1.6, end: 3.2, transform: { scale: 0.5, x: 10 } });
    expect(tail).toMatchObject({ start: 3.2, in: 1, out: 1.6 });
    expect(after).toMatchObject({ id: later, start: 5.6 });
    expect(await clipsOf(music)).toMatchObject([{ id: song, start: 0, end: 6 }]);

    // In the film the still looks like the frame it came from: same colour, no jump.
    await sameColour(2, 3.2);

    await conn.request("revert", { cwd: dir, timeline: "main", target: result.operation.tx });
    expect(await clipsOf(video)).toMatchObject([{ id: clip, start: 1, out: 1.6 }, { id: later, start: 4 }]);
  }, MEDIA_TIMEOUT);

  it("puts the still before the clip at its first frame, and refuses a time outside it and a clip without picture", async () => {
    const { clip: still } = await conn.request("clip.freeze", { cwd: dir, clip, at: 1 });
    expect(await clipsOf(video)).toMatchObject([{ id: still, start: 1, end: 3 }, { id: clip, start: 3 }]);
    await sameColour(2, 3);
    expect(await code(conn.request("clip.freeze", { cwd: dir, clip, at: 9 }))).toBe(ErrorCode.InvalidOperation);
    expect(await code(conn.request("clip.freeze", { cwd: dir, clip: song, at: 1 }))).toBe(ErrorCode.InvalidOperation);
    expect(await code(conn.request("clip.freeze", { cwd: dir, clip: "c_nope", at: 1 }))).toBe(ErrorCode.ClipNotFound);
  }, MEDIA_TIMEOUT);
});

describe("clip.reverse", () => {
  it("plays the clip's stretch backwards, picture and sound, in the same place, and one revert undoes it", async () => {
    await conn.request("clip.set", { cwd: dir, clip, speed: 2 });
    const result = await conn.request("clip.reverse", { cwd: dir, clip });
    expect(methods["clip.reverse"].result.parse(result)).toEqual(result);
    expect(result).toMatchObject({ asset: "assets/ramp-reversed-1.mp4", clip });
    expect(await clipsOf(video)).toMatchObject([{ id: clip, asset: result.asset, start: 1, end: 1.6, in: 0, out: 1.2, speed: 2 }]);

    // Source frames 10 to 39, last first: frame n of the copy is frame 39 - n.
    const file = join(dir, result.asset);
    for (const n of [0, 1, 14, 29]) expect(Math.abs((await level(file, n / 25)) - (20 + 4 * (39 - n)))).toBeLessThan(2.5);
    // The tone, in the source's second half, now comes first.
    expect(await loudness(file, 0.1)).toBeGreaterThan(0.05);
    expect(await loudness(file, 0.8)).toBeLessThan(0.01);

    await conn.request("revert", { cwd: dir, timeline: "main", target: result.operation.tx });
    expect(await clipsOf(video)).toMatchObject([{ id: clip, asset: "assets/ramp.mp4", in: 0.4, out: 1.6 }]);
  }, MEDIA_TIMEOUT);

  it("reverses a sound", async () => {
    const result = await conn.request("clip.reverse", { cwd: dir, clip: song });
    expect(result.asset).toBe("assets/song-reversed-1.wav");
    expect(await clipsOf(music)).toMatchObject([{ id: song, asset: result.asset, start: 0, end: 6 }]);
  }, MEDIA_TIMEOUT);

  it("keeps a key's moment on the timeline", () => {
    expect(keysFrom({ x: [{ at: 2, value: 1 }, { at: 3, value: 5, ease: "in" }] }, 2)).toEqual({ x: [{ at: 0, value: 1 }, { at: 1, value: 5, ease: "in" }] });
    expect(keysFrom({ x: [{ at: 1, value: 0 }, { at: 3, value: 10 }] }, 2)).toEqual({ x: [{ at: 0, value: 5 }, { at: 1, value: 10 }] });
  });
});

describe("a locked track", () => {
  it("refuses edits of its clips, stays put in cuts and ripples over every track, and opens again", async () => {
    await conn.request("track.set", { cwd: dir, track: music, locked: true });
    expect((await show()).tracks.find(({ id }) => id === music)).toMatchObject({ locked: true });
    for (const work of [
      () => conn.request("clip.move", { cwd: dir, clip: song, start: 1 }),
      () => conn.request("clip.set", { cwd: dir, clip: song, gain: -3 }),
      () => conn.request("clip.remove", { cwd: dir, clip: song }),
      () => conn.request("clip.reverse", { cwd: dir, clip: song }),
      () => conn.request("track.remove", { cwd: dir, track: music, force: true }),
      () => conn.request("cut", { cwd: dir, from: 1, to: 2, tracks: [music] }),
    ]) {
      expect(await code(work())).toBe(ErrorCode.InvalidOperation);
    }
    expect(existsSync(join(dir, "assets", "song-reversed-1.wav"))).toBe(false);
    await conn.request("cut", { cwd: dir, from: 0, to: 0.4, snap: false });
    expect(await clipsOf(video)).toMatchObject([{ id: clip, start: 0.6 }]);
    expect(await clipsOf(music)).toMatchObject([{ id: song, start: 0, end: 6 }]);
    await conn.request("track.set", { cwd: dir, track: music, locked: false });
    await conn.request("clip.move", { cwd: dir, clip: song, start: 1 });
    expect(await clipsOf(music)).toMatchObject([{ start: 1 }]);
  });
});
