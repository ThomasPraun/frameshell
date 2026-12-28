import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type DaemonConnection, ErrorCode, connectToDaemon, methods } from "@frameshell/protocol";
import type { MediaClip, Transcript } from "@frameshell/schema";
import { type Daemon, startDaemon } from "../src/index.js";
import { type CameraMotion, CameraTracker } from "../src/media/camera-motion.js";
import { STABILIZE_STRENGTHS, steadyPath } from "../src/media/stabilize.js";
import { tempDir, uniqueSocketPath } from "./helpers.js";
import { mediaTools, run, runBuffer, testBinaryManager } from "./media-tools.js";

// `clip.stabilize` through a real daemon and the managed ffmpeg, on a still scene filmed by a made-up shaky camera.
const MEDIA_TIMEOUT = 180_000;
const [W, H, FPS] = [320, 180, 25];
let daemon: Daemon;
let conn: DaemonConnection;
let ffmpeg: string;
let shaky: string;
let dir: string;
let clip: string;

/** Shake of frame `n` in pixels and radians: fast and uneven, as a hand's. */
const SHAKE = "3.5*sin(n*2.1)+2.5*sin(n*3.4+1)";
const SHAKE_Y = "3*sin(n*2.6)+2*sin(n*1.7+2)";
const TURN = "0.006*sin(n*2.3)";
/** Pixels per frame the camera pans on purpose. */
const PAN = 0.8;

/** Movement between the frames of `file`, from second `from` for `seconds`. */
async function movement(file: string, from: number, seconds: number): Promise<(CameraMotion | null)[]> {
  const pixels = await runBuffer(ffmpeg, ["-v", "error", "-ss", String(from), "-t", String(seconds), "-i", file, "-vf", "format=gray", "-f", "rawvideo", "-"]);
  const tracker = new CameraTracker(W, H);
  return Array.from({ length: pixels.length / (W * H) }, (_, i) => tracker.next(pixels.subarray(i * W * H, (i + 1) * W * H))).slice(1);
}

const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
/** How much `moves` change from one frame to the next: the shake, whatever the pan. */
const roughness = (moves: (CameraMotion | null)[], prop: keyof CameraMotion) =>
  Math.sqrt(mean(moves.slice(1).map((move, i) => (move![prop] - moves[i]![prop]) ** 2)));

const clips = async () => (await conn.request("timeline.show", { cwd: dir, timeline: "main" })).tracks[0]!.clips as (MediaClip & { end: number })[];
const refusal = (work: Promise<unknown>) => work.then(() => null, (error: { code: number }) => error.code);

beforeAll(async () => {
  daemon = await startDaemon({ socketPath: uniqueSocketPath(), dirs: { dataDir: tempDir(), configDir: tempDir() }, binaries: testBinaryManager(), idleTimeoutMs: Infinity });
  conn = await connectToDaemon(daemon.socketPath, { client: "desktop/test" });
  ({ ffmpeg } = await mediaTools());
  const files = tempDir();
  shaky = join(files, "walk.mp4");
  await run(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "mandelbrot=s=640x360:maxiter=150", "-frames:v", "1", join(files, "scene.png")]);
  await run(ffmpeg, [
    ...["-v", "error", "-loop", "1", "-framerate", String(FPS), "-t", "4", "-i", join(files, "scene.png"), "-f", "lavfi", "-i", "sine=440:d=4"],
    ...["-vf", `rotate='${TURN}',crop=${W}:${H}:x='100+${PAN}*n+${SHAKE}':y='90+${SHAKE_Y}'`, "-c:v", "libx264", "-crf", "10", "-pix_fmt", "yuv420p", "-c:a", "aac", shaky],
  ]);
}, MEDIA_TIMEOUT);

afterAll(async () => {
  conn.close();
  await daemon.close();
});

beforeEach(async () => {
  dir = tempDir();
  await conn.request("project.init", { dir });
  const config = join(dir, "frameshell.json");
  writeFileSync(config, JSON.stringify({ ...(JSON.parse(readFileSync(config, "utf8")) as object), fps: FPS }));
  await conn.request("asset.import", { cwd: dir, files: [shaky] });
  const track = (await conn.request("track.add", { cwd: dir, kind: "video" })).changes.added[0]!;
  clip = (await conn.request("clip.add", { cwd: dir, track, asset: "assets/walk.mp4", start: 1, in: 0.4, out: 3.6 })).changes.added[0]!;
}, MEDIA_TIMEOUT);

describe("clip.stabilize", () => {
  it("takes the shake out and keeps the pan, the clip's place and its words, and one revert undoes it", async () => {
    const words: Transcript = {
      schemaVersion: 1,
      asset: "assets/walk.mp4",
      assetHash: `sha256:${createHash("sha256").update(readFileSync(shaky)).digest("hex")}`,
      provider: "test",
      model: "test",
      words: [{ id: "w_000001", text: "helo", start: 1, end: 1.5 }],
      edits: { w_000001: { text: "hello" } },
      nextWordId: 2,
    };
    mkdirSync(join(dir, "transcripts"), { recursive: true });
    writeFileSync(join(dir, "transcripts", "walk.words.json"), JSON.stringify(words));
    await conn.request("clip.key", { cwd: dir, clip, prop: "opacity", time: 2, value: 0.5 });

    const result = await conn.request("clip.stabilize", { cwd: dir, clip });
    expect(methods["clip.stabilize"].result.parse(result)).toEqual(result);
    expect(result).toMatchObject({ asset: "assets/walk-stabilized-1.mp4", clip, warnings: [] });
    expect(result.zoom).toBeGreaterThan(1.01);
    expect(result.zoom).toBeLessThanOrEqual(1.125);
    // The whole file fits in the 2 s kept on each side: same clock.
    expect(await clips()).toMatchObject([{ id: clip, asset: result.asset, start: 1, end: 4.2, in: 0.4, out: 3.6, keys: { opacity: [{ at: 1.4, value: 0.5 }] } }]);

    const file = join(dir, result.asset);
    const [before, after] = [await movement(shaky, 0.4, 3.2), await movement(file, 0.4, 3.2)];
    for (const prop of ["x", "y", "angle"] as const) expect(roughness(after, prop)).toBeLessThan(roughness(before, prop) / 8);
    // The scene goes left while the camera pans right.
    expect(mean(after.map((move) => move!.x))).toBeCloseTo(-PAN * result.zoom, 0);

    const copy = JSON.parse(readFileSync(join(dir, "transcripts", "walk-stabilized-1.words.json"), "utf8")) as Transcript;
    expect(copy).toMatchObject({ asset: result.asset, words: words.words, edits: words.edits });
    expect(copy.assetHash).toBe(`sha256:${createHash("sha256").update(readFileSync(file)).digest("hex")}`);

    await conn.request("revert", { cwd: dir, timeline: "main", target: result.operation.tx });
    expect(await clips()).toMatchObject([{ id: clip, asset: "assets/walk.mp4", in: 0.4, out: 3.6 }]);
  }, MEDIA_TIMEOUT);

  it("refuses a picture with nothing to follow, and leaves no file", async () => {
    const plain = join(tempDir(), "wall.mp4");
    await run(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", `color=gray:s=${W}x${H}:r=${FPS}:d=1`, "-c:v", "libx264", "-pix_fmt", "yuv420p", plain]);
    copyFileSync(plain, join(dir, "assets", "wall.mp4"));
    const track = (await conn.request("track.add", { cwd: dir, kind: "video" })).changes.added[0]!;
    const wall = (await conn.request("clip.add", { cwd: dir, track, asset: "assets/wall.mp4", start: 0, in: 0, out: 1 })).changes.added[0]!;
    expect(await refusal(conn.request("clip.stabilize", { cwd: dir, clip: wall }))).toBe(ErrorCode.InvalidOperation);
    expect(await refusal(conn.request("clip.stabilize", { cwd: dir, clip: "c_nope" }))).toBe(ErrorCode.ClipNotFound);
    expect(existsSync(join(dir, "assets", "wall-stabilized-1.mp4"))).toBe(false);
  }, MEDIA_TIMEOUT);
});

describe("CameraTracker", () => {
  /** A made-up scene at any point: blobs of several sizes. */
  const scene = (x: number, y: number) => 128 + 40 * Math.sin(x / 9 + 2 * Math.sin(y / 23)) + 40 * Math.sin(y / 7 + 3 * Math.sin(x / 31)) + 25 * Math.sin((x + y) / 4.3);
  const film = (shot: (x: number, y: number) => number) => Uint8Array.from({ length: W * H }, (_, i) => shot(i % W, Math.floor(i / W)));

  it("measures a jolt of a tenth of the picture, and takes no notice of something else that moves", () => {
    const passing = (x: number, y: number, left: number) => x > left && x < left + 90 && y > 40 && y < 150;
    const tracker = new CameraTracker(W, H);
    expect(tracker.next(film((x, y) => (passing(x, y, 60) ? scene(x * 1.3 + 700, y) : scene(x, y))))).toBeNull();
    const motion = tracker.next(film((x, y) => (passing(x, y, 74) ? scene((x - 14) * 1.3 + 700, y) : scene(x - 32.5, y + 12))))!;
    expect(motion.x).toBeCloseTo(32.5, 0);
    expect(motion.y).toBeCloseTo(-12, 0);
    expect(Math.abs(motion.angle)).toBeLessThan(0.01);
  });

  it("measures nothing across a cut", () => {
    const tracker = new CameraTracker(W, H);
    tracker.next(film(scene));
    expect(tracker.next(film((x, y) => scene(y * 1.7 + 900, x * 0.6)))).toBeNull();
  });
});

describe("steadyPath", () => {
  const size = { width: 1920, height: 1080 };

  it("never shows past the picture's edges nor enlarges more than the strength allows, whatever the jolt", () => {
    const motions = Array.from({ length: 200 }, (_, n) => ({ x: n === 90 ? 700 : 6 * Math.sin(n * 2), y: n === 120 ? -500 : 4 * Math.cos(n * 3), angle: n === 100 ? 0.3 : 0 }));
    for (const strength of ["light", "normal", "strong"] as const) {
      const { frames, zoom } = steadyPath(motions, size, 30, strength);
      expect(zoom).toBeLessThanOrEqual(STABILIZE_STRENGTHS[strength].zoom + 1e-9);
      for (const { x, y, angle } of frames) {
        for (const [cx, cy] of [[-960, -540], [960, -540], [-960, 540], [960, 540]] as const) {
          const [px, py] = [cx / zoom - x, cy / zoom - y];
          expect(Math.abs(Math.cos(angle) * px + Math.sin(angle) * py)).toBeLessThanOrEqual(960.001);
          expect(Math.abs(-Math.sin(angle) * px + Math.cos(angle) * py)).toBeLessThanOrEqual(540.001);
        }
      }
    }
  });

  it("leaves a steady pan and a still camera as they are", () => {
    for (const x of [0, 5]) {
      const { frames, zoom } = steadyPath(Array.from({ length: 100 }, () => ({ x, y: 0, angle: 0 })), size, 30, "strong");
      expect(zoom).toBeCloseTo(1, 1);
      expect(Math.max(...frames.slice(10, 90).map((frame) => Math.abs(frame.x)))).toBeLessThan(6);
    }
  });
});
