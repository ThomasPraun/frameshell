import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type DaemonConnection, ErrorCode, connectToDaemon } from "@frameshell/protocol";
import { BLEND_MODES, type BlendMode, blendLevel } from "@frameshell/schema";
import { type Daemon, startDaemon } from "../src/index.js";
import { blendExpression } from "../src/export/blend.js";
import { tempDir, uniqueSocketPath } from "./helpers.js";
import { mediaTools, run, runBuffer, testBinaryManager } from "./media-tools.js";

// Blend modes (ADR 0059): the export's `lut2` against `blendLevel` at every pair of levels, then clips through a real
// daemon and the managed ffmpeg. Preview against export: apps/desktop/e2e/blend-mode.spec.ts.
const MEDIA_TIMEOUT = 240_000;
const [W, H] = [320, 180];
let ffmpeg: string;

beforeAll(async () => {
  ({ ffmpeg } = await mediaTools());
}, MEDIA_TIMEOUT);

describe("blendExpression (real ffmpeg)", () => {
  it.each(BLEND_MODES)("%s gives the level of `blendLevel` for every pair of levels", async (mode) => {
    const level = blendExpression(mode);
    const ramp = (axis: string) => `color=black:s=256x256,format=gbrp,geq=r='${axis}':g='${axis}':b='${axis}',trim=end_frame=1`;
    const pixels = await runBuffer(ffmpeg, [
      ...["-v", "error", "-filter_complex", `${ramp("X")}[x];${ramp("Y")}[y];[x][y]lut2=c0='${level}':c1='${level}':c2='${level}'`],
      ...["-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
    ]);
    let worst = 0;
    for (let above = 0; above < 256; above++) {
      for (let below = 0; below < 256; below++) worst = Math.max(worst, Math.abs(pixels[(above * 256 + below) * 3]! - 255 * blendLevel(mode, below / 255, above / 255)));
    }
    expect(worst).toBeLessThanOrEqual(0.501);
  });
});

describe("clip blend mode (real ffmpeg)", () => {
  const BELOW = [200, 100, 50];
  const ABOVE = [120, 180, 60];
  let daemon: Daemon;
  let conn: DaemonConnection;
  let project: string;
  let bottom: string;
  let top: string;
  let base: string;
  let clip: string;

  const set = (id: string, fields: object) => conn.request("clip.set", { cwd: project, clip: id, ...fields });
  /** RGB of the exported frame at `at`, at each point. */
  async function frame(at: number, ...points: [number, number][]) {
    const out = join(project, ".frameshell", "test-frame.png");
    await conn.request("frame", { cwd: project, timeline: "main", at, out });
    const pixels = await runBuffer(ffmpeg, ["-v", "error", "-i", out, "-vf", `scale=${W}:${H}:flags=neighbor`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
    return points.map(([x, y]) => [...pixels.subarray((y * W + x) * 3, (y * W + x) * 3 + 3)]);
  }
  const near = (got: number[], want: number[], within = 5) => got.forEach((value, c) => expect(Math.abs(value - want[c]!), `${got} against ${want}`).toBeLessThanOrEqual(within));
  const mix = (mode: BlendMode, below: number[], above: number[], opacity = 1) => below.map((level, c) => level + opacity * (255 * blendLevel(mode, level / 255, above[c]! / 255) - level));

  beforeAll(async () => {
    daemon = await startDaemon({ socketPath: uniqueSocketPath(), dirs: { dataDir: tempDir(), configDir: tempDir() }, binaries: testBinaryManager(), idleTimeoutMs: Infinity });
    conn = await connectToDaemon(daemon.socketPath, { client: "test" });
    project = tempDir();
    await conn.request("project.init", { dir: project });
    const files = tempDir();
    const hex = (rgb: number[]) => `0x${rgb.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
    for (const [name, colour] of [["below.mp4", BELOW], ["above.mp4", ABOVE]] as const) {
      await run(ffmpeg, [
        ...["-v", "error", "-f", "lavfi", "-i", `color=c=${hex([...colour])}:s=${W}x${H}:r=10:d=3,format=gbrp,scale=out_color_matrix=bt709:out_range=tv`],
        ...["-c:v", "libx264", "-crf", "8", "-pix_fmt", "yuv420p", "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", join(files, name)],
      ]);
    }
    await run(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "sine=d=1", join(files, "tone.wav")]);
    await conn.request("asset.import", { cwd: project, files: ["below.mp4", "above.mp4", "tone.wav"].map((name) => join(files, name)) });
    bottom = (await conn.request("track.add", { cwd: project, kind: "video" })).changes.added[0]!;
    top = (await conn.request("track.add", { cwd: project, kind: "video" })).changes.added[0]!;
    base = (await conn.request("clip.add", { cwd: project, track: bottom, asset: "assets/below.mp4", start: 0, in: 0, out: 3 })).changes.added[0]!;
    // Half size, in the middle, over the base's second second.
    clip = (await conn.request("clip.add", { cwd: project, track: top, asset: "assets/above.mp4", start: 1, in: 0, out: 1, transform: { scale: 0.5 } })).changes.added[0]!;
  }, MEDIA_TIMEOUT);

  afterAll(async () => {
    conn.close();
    await daemon.close();
  });

  it("mixes only where the clip shows, by its opacity, and `normal` covers again", async () => {
    // H.264 gives each colour back a few levels off, by platform, and a mode can double that: mix what each clip really shows.
    await set(clip, { blend: "normal" });
    const [above, below] = (await frame(1.5, [160, 90], [10, 10])) as [number[], number[]];
    near(above, ABOVE, 10);
    near(below, BELOW);
    for (const mode of ["multiply", "screen", "overlay", "soft-light"] as const) {
      await set(clip, { blend: mode });
      const [inside, outside] = await frame(1.5, [160, 90], [10, 10]);
      near(inside!, mix(mode, below, above), 2);
      near(outside!, below, 0);
    }
    await set(clip, { blend: "multiply", transform: { opacity: 0.5 } });
    near((await frame(1.5, [160, 90]))[0]!, mix("multiply", below, above, 0.5), 2);
    near((await frame(0.5, [160, 90]))[0]!, BELOW);
    await set(clip, { blend: "normal", transform: { opacity: 1 } });
    near((await frame(1.5, [160, 90]))[0]!, ABOVE);
  }, MEDIA_TIMEOUT);

  it("mixes in a whole export too, before, during and after the clip", async () => {
    await set(clip, { blend: "screen" });
    const out = join(project, "exports", "blend.mp4");
    const { job } = await conn.request("render", { cwd: project, timeline: "main", out });
    await expect
      .poll(async () => (await conn.request("job.list", { cwd: project })).jobs.find(({ id }) => id === job.id)?.state, { timeout: 120_000, interval: 100 })
      .toBe("done");
    const at = async (t: number) => [...(await runBuffer(ffmpeg, ["-v", "error", "-ss", String(t), "-i", out, "-frames:v", "1", "-vf", "crop=2:2:iw/2:ih/2,scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]))];
    near(await at(0.5), BELOW);
    // Encoded twice, so further off than a captured frame.
    near(await at(1.5), mix("screen", BELOW, ABOVE), 10);
    near(await at(2.5), BELOW);
  }, MEDIA_TIMEOUT);

  it("warns on the bottom track and draws the clip as it is; refuses sound", async () => {
    const { warnings } = await set(base, { blend: "multiply" });
    expect(warnings.join()).toContain(`${base} is on the bottom picture track`);
    near((await frame(0.5, [160, 90]))[0]!, BELOW);
    await set(base, { blend: "normal" });
    const audio = (await conn.request("track.add", { cwd: project, kind: "audio" })).changes.added[0]!;
    const sound = (await conn.request("clip.add", { cwd: project, track: audio, asset: "assets/tone.wav", start: 0 })).changes.added[0]!;
    await expect(set(sound, { blend: "screen" })).rejects.toMatchObject({ code: ErrorCode.InvalidOperation });
  }, MEDIA_TIMEOUT);
});
