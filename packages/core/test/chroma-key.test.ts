import { mkdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type DaemonConnection, ErrorCode, connectToDaemon, methods } from "@frameshell/protocol";
import { type MediaClip, type Timeline, hexRgb } from "@frameshell/schema";
import { type Daemon, screenColor, startDaemon } from "../src/index.js";
import { tempDir, uniqueSocketPath } from "./helpers.js";
import { mediaTools, run, runBuffer, testBinaryManager } from "./media-tools.js";

// Chroma key (ADR 0057) through a real daemon and the managed ffmpeg: the screen's colour read off the picture, the
// clip setting, and the exported frame. The evaluator itself: packages/schema/test/chroma-key.test.ts.
const MEDIA_TIMEOUT = 240_000;
const W = 320;
const H = 180;
const SCREEN = "0x20A050";
const SKIN = "0xC68642";

describe("screenColor", () => {
  const paint = (color: (x: number, y: number) => [number, number, number]) => {
    const rgb = new Uint8Array(40 * 30 * 3);
    for (let y = 0; y < 30; y++) for (let x = 0; x < 40; x++) rgb.set(color(x, y), (y * 40 + x) * 3);
    return rgb;
  };

  it("finds the hue most of the edges share, whatever stands in the middle", () => {
    const found = screenColor(paint((x, y) => (x > 12 && x < 28 && y > 6 ? [200, 30, 30] : [30, 160 + (x % 3), 80])), 40, 30)!;
    expect(found.share).toBe(1);
    expect(hexRgb(found.color).map((v) => Math.round(v * 255))).toEqual([30, expect.closeTo(161, 0), 80]);
  });

  it("finds none in a grey room, or when a colour covers little of the edges", () => {
    expect(screenColor(paint(() => [120, 120, 124]), 40, 30)).toBeNull();
    expect(screenColor(paint((x) => (x < 1 ? [30, 160, 80] : [120, 120, 124])), 40, 30)).toBeNull();
  });
});

describe("chroma key (real ffmpeg)", () => {
  let daemon: Daemon;
  let conn: DaemonConnection;
  let project: string;
  let ffmpeg: string;
  let back: string;
  let front: string;
  let clip: string;

  const read = async () => JSON.parse(await readFile(join(project, "timelines", "main.json"), "utf8")) as Timeline;
  const stored = async (id: string) => (await read()).tracks.flatMap((track): { id: string }[] => ("clips" in track ? track.clips : [])).find((entry: { id: string }) => entry.id === id) as MediaClip;
  const set = (id: string, fields: object) => conn.request("clip.set", { cwd: project, clip: id, ...fields } as never);
  /** RGB of the exported frame at 0.5 s, at each point. */
  async function frame(...points: [number, number][]): Promise<number[][]> {
    const out = join(project, ".frameshell", "test-frame.png");
    await conn.request("frame", { cwd: project, timeline: "main", at: 0.5, out } as never);
    const pixels = await runBuffer(ffmpeg, ["-hide_banner", "-loglevel", "error", "-i", out, "-vf", `scale=${W}:${H}:flags=neighbor`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
    return points.map(([x, y]) => [...pixels.subarray((y * W + x) * 3, (y * W + x) * 3 + 3)]);
  }
  const near = (got: number[], want: number[], within = 8) => got.forEach((value, c) => expect(Math.abs(value - want[c]!), `${got} against ${want}`).toBeLessThanOrEqual(within));

  beforeAll(async () => {
    ({ ffmpeg } = await mediaTools());
    daemon = await startDaemon({ socketPath: uniqueSocketPath(), dirs: { dataDir: tempDir(), configDir: tempDir() }, binaries: testBinaryManager(), idleTimeoutMs: Infinity });
    conn = await connectToDaemon(daemon.socketPath, { client: "test" });
    project = tempDir();
    await conn.request("project.init", { dir: project });
    const footage = tempDir();
    mkdirSync(footage, { recursive: true });
    const make = (graph: string, name: string) =>
      run(ffmpeg, [
        ...["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", graph],
        ...["-c:v", "libx264", "-crf", "12", "-pix_fmt", "yuv420p", "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", join(footage, name)],
      ]);
    // A screen, darker on its right quarter as a shadow, with a skin-coloured box in the middle down to the bottom.
    const shadow = `drawbox=x=240:y=0:w=80:h=${H}:c=0x146434:t=fill`;
    await make(`color=c=${SCREEN}:s=${W}x${H}:r=10:d=2,format=gbrp,${shadow},drawbox=x=110:y=60:w=100:h=120:c=${SKIN}:t=fill,scale=out_color_matrix=bt709:out_range=tv`, "screen.mp4");
    await make(`color=c=0x2040C0:s=${W}x${H}:r=10:d=2,format=gbrp,scale=out_color_matrix=bt709:out_range=tv`, "sea.mp4");
    await make(`color=c=0x808080:s=${W}x${H}:r=10:d=2,format=gbrp,scale=out_color_matrix=bt709:out_range=tv`, "grey.mp4");
    await conn.request("asset.import", { cwd: project, files: ["screen.mp4", "sea.mp4", "grey.mp4"].map((name) => join(footage, name)) });
    back = (await conn.request("track.add", { cwd: project, kind: "video" })).changes.added[0]!;
    front = (await conn.request("track.add", { cwd: project, kind: "video" })).changes.added[0]!;
    await conn.request("clip.add", { cwd: project, track: back, asset: "assets/sea.mp4", start: 0 });
    clip = (await conn.request("clip.add", { cwd: project, track: front, asset: "assets/screen.mp4", start: 0 })).changes.added[0]!;
  }, MEDIA_TIMEOUT);

  afterAll(async () => {
    conn.close();
    await daemon.close();
  });

  it(
    "reads the screen off the edges, or the colour at a point as the clip is placed",
    async () => {
      const edges = await conn.request("chroma.detect", { cwd: project, timeline: "main", clip });
      expect(methods["chroma.detect"].result.safeParse(edges).success).toBe(true);
      expect(edges).toMatchObject({ clip, asset: "assets/screen.mp4", at: 1, view: "current" });
      expect(edges.share).toBeGreaterThan(0.9);
      const [r, g, b] = hexRgb(edges.color);
      expect(g).toBeGreaterThan(Math.max(r, b) + 0.15);

      const point = await conn.request("chroma.detect", { cwd: project, timeline: "main", clip, x: 0.05, y: 0.1, at: 0.5 });
      expect(point.share).toBeNull();
      near(hexRgb(point.color).map((v) => v * 255), [0x20, 0xa0, 0x50], 4);

      // Half size in the middle: the frame's centre-left is the clip's own left edge, and outside it there is nothing.
      await set(clip, { transform: { scale: 0.5 } });
      const placed = await conn.request("chroma.detect", { cwd: project, timeline: "main", clip, x: 0.27, y: 0.3 });
      near(hexRgb(placed.color).map((v) => v * 255), [0x20, 0xa0, 0x50], 4);
      await expect(conn.request("chroma.detect", { cwd: project, timeline: "main", clip, x: 0.05, y: 0.1 })).rejects.toMatchObject({ code: ErrorCode.InvalidOperation, data: { reason: "outside-picture" } });
      await set(clip, { transform: { scale: 1 } });
    },
    MEDIA_TIMEOUT,
  );

  it(
    "says why it cannot: a grey picture, a time outside the clip, an unknown clip",
    async () => {
      const grey = (await conn.request("clip.add", { cwd: project, track: front, asset: "assets/grey.mp4", start: 5 })).changes.added[0]!;
      const detect = (params: object) => conn.request("chroma.detect", { cwd: project, timeline: "main", clip: grey, ...params } as never);
      await expect(detect({})).rejects.toMatchObject({ data: { reason: "no-screen" } });
      await expect(detect({ x: 0.5, y: 0.5 })).rejects.toMatchObject({ data: { reason: "grey" } });
      await expect(detect({ x: 0.5 })).rejects.toMatchObject({ data: { reason: "half-point" } });
      await expect(detect({ at: 1 })).rejects.toMatchObject({ data: { reason: "outside-clip" } });
      await expect(detect({ clip: "c_none" })).rejects.toMatchObject({ code: ErrorCode.ClipNotFound });
      await conn.request("clip.remove", { cwd: project, clip: grey });
    },
    MEDIA_TIMEOUT,
  );

  it("merges field by field, needs a colour first, and refuses what takes none", async () => {
    await expect(set(clip, { chromaKey: { tolerance: 0.5 } })).rejects.toMatchObject({ code: ErrorCode.InvalidOperation });
    await expect(set(clip, { chromaKey: { color: "#808080" } })).rejects.toThrow(/grey/);
    await set(clip, { chromaKey: { color: "#20a050" } });
    await set(clip, { chromaKey: { tolerance: 0.7 } });
    expect((await stored(clip)).chromaKey).toEqual({ color: "#20a050", tolerance: 0.7 });
    await set(clip, { chromaKey: null });
    expect((await stored(clip)).chromaKey).toBeUndefined();
  });

  it(
    "exports the track below through the screen and its shadow, and the person as filmed",
    async () => {
      const points: [number, number][] = [[20, 20], [290, 100], [160, 120]];
      const [screen, , person] = await frame(...points);
      near(screen!, [0x20, 0xa0, 0x50]);
      await set(clip, { chromaKey: { color: "#20a050" } });
      const [through, shadow, kept] = await frame(...points);
      near(through!, [0x20, 0x40, 0xc0]);
      near(shadow!, [0x20, 0x40, 0xc0]);
      near(kept!, person!, 3);
    },
    MEDIA_TIMEOUT,
  );

  it(
    "keys before the grade, under opacity, and leaves black on the bottom track",
    async () => {
      // A grade that turns the picture grey would leave no screen to find, were it applied first.
      await set(clip, { grade: { saturation: 0 }, transform: { opacity: 0.5 } });
      const [through, person] = await frame([20, 20], [160, 120]);
      near(through!, [0x20, 0x40, 0xc0]);
      expect(person![2]! - person![0]!).toBeGreaterThan(50);
      await set(clip, { grade: null, transform: { opacity: 1 } });

      await conn.request("track.set", { cwd: project, track: back, hidden: true } as never);
      const [bottom, kept] = await frame([20, 20], [160, 120]);
      near(bottom!, [0, 0, 0], 2);
      near(kept!, [0xc6, 0x86, 0x42]);
      await conn.request("track.set", { cwd: project, track: back, hidden: false } as never);
    },
    MEDIA_TIMEOUT,
  );

  it(
    "keeps the key on a frozen frame",
    async () => {
      const still = await conn.request("clip.freeze", { cwd: project, timeline: "main", clip, at: 1 } as never) as { clip: string };
      expect((await stored(still.clip)).chromaKey).toEqual({ color: "#20a050" });
    },
    MEDIA_TIMEOUT,
  );

  it(
    "multiplies its alpha with the source's own, and renders through a dissolve of two keyed clips",
    async () => {
      const files = tempDir();
      // The left half of the still is transparent already: neither its screen nor its colour may come back.
      const still = `color=c=${SCREEN}:s=${W}x${H},format=gbrap,drawbox=x=0:y=60:w=${W}:h=120:c=${SKIN}:t=fill,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(lt(X,${W / 2}),0,255)',format=rgba`;
      await run(ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", still, "-frames:v", "1", join(files, "half.png")]);
      const fresh = tempDir();
      await conn.request("project.init", { dir: fresh });
      const [sea, screen] = ["sea.mp4", "screen.mp4"].map((name) => join(project, "assets", name));
      await conn.request("asset.import", { cwd: fresh, files: [join(files, "half.png"), sea!, screen!] });
      const below = (await conn.request("track.add", { cwd: fresh, kind: "video" })).changes.added[0]!;
      const above = (await conn.request("track.add", { cwd: fresh, kind: "video" })).changes.added[0]!;
      await conn.request("clip.add", { cwd: fresh, track: below, asset: "assets/sea.mp4", start: 0 });
      const add = async (asset: string, start: number, fields: object) => {
        const id = (await conn.request("clip.add", { cwd: fresh, track: above, asset, start, ...fields } as never)).changes.added[0]!;
        await conn.request("clip.set", { cwd: fresh, clip: id, chromaKey: { color: "#20a050" } });
        return id;
      };
      await add("assets/half.png", 0, { duration: 1 });
      await add("assets/screen.mp4", 1, { in: 0.5, out: 1.5 });
      const shown = async (at: number, ...points: [number, number][]) => {
        const out = join(files, `at-${at}.png`);
        await conn.request("frame", { cwd: fresh, timeline: "main", at, out } as never);
        const pixels = await runBuffer(ffmpeg, ["-hide_banner", "-loglevel", "error", "-i", out, "-vf", `scale=${W}:${H}:flags=neighbor`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
        return points.map(([x, y]) => [...pixels.subarray((y * W + x) * 3, (y * W + x) * 3 + 3)]);
      };
      const blue = [0x20, 0x40, 0xc0];
      const [left, right, skin] = await shown(0.4, [40, 120], [280, 20], [280, 120]);
      near(left!, blue);
      near(right!, blue);
      near(skin!, [0xc6, 0x86, 0x42]);

      await conn.request("transition.set", { cwd: fresh, timeline: "main", at: 1, kind: "dissolve", duration: 0.4 } as never);
      const [behind, both] = await shown(1, [40, 20], [180, 120]);
      near(behind!, blue);
      expect(both![0]).toBeGreaterThan(0x90);
    },
    MEDIA_TIMEOUT,
  );
});
