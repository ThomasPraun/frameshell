import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type DaemonConnection, ErrorCode, type JobInfo, connectToDaemon } from "@frameshell/protocol";
import { type Daemon, startDaemon } from "../src/index.js";
import { tempDir, uniqueSocketPath } from "./helpers.js";
import { ffprobeJson, makeClip } from "./media-fixtures.js";
import { mediaTools, runBuffer, testBinaryManager } from "./media-tools.js";

// Daemon wiring: presets, validation before queuing, the render job and frame capture on a 1 s project.
const MEDIA_TIMEOUT = 180_000;

let daemon: Daemon;
let conn: DaemonConnection;
let project: string;
let video = "";

beforeAll(async () => {
  daemon = await startDaemon({ socketPath: uniqueSocketPath(), binaries: testBinaryManager(), idleTimeoutMs: Infinity });
  conn = await connectToDaemon(daemon.socketPath, { client: "test" });
  project = tempDir();
  await conn.request("project.init", { dir: project });
  const footage = join(tempDir(), "take.mp4");
  await makeClip(footage, { durationS: 1 });
  const { imported } = await conn.request("asset.import", { cwd: project, files: [footage] });
  video = (await conn.request("track.add", { cwd: project, kind: "video" })).changes.added[0]!;
  await conn.request("clip.add", { cwd: project, track: video, asset: imported[0]!.asset, start: 0, in: 0, out: 1 });
}, MEDIA_TIMEOUT);

afterAll(async () => {
  conn.close();
  await daemon.close();
});

async function finished(id: string): Promise<JobInfo> {
  for (const deadline = Date.now() + 120_000; Date.now() < deadline; ) {
    const job = (await conn.request("job.list", { cwd: project })).jobs.find((j) => j.id === id);
    if (job && job.state !== "queued" && job.state !== "running") return job;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`job ${id} did not finish`);
}

describe("render and frame methods", () => {
  it("lists the built-in presets", async () => {
    const { presets } = await conn.request("export.presets", { cwd: project });
    expect(presets.map((p) => [p.id, p.plugin, p["video"]])).toEqual([
      ["youtube-1080p", null, expect.objectContaining({ codec: "h264", width: 1920, height: 1080 })],
      ["youtube-1440p", null, expect.objectContaining({ width: 2560, height: 1440 })],
      ["vertical-1080x1920", null, expect.objectContaining({ width: 1080, height: 1920 })],
      ["gif", null, expect.objectContaining({ codec: "gif", fit: "inside" })],
    ]);
  });

  it("rejects an unknown preset before queuing anything, listing the available ones", async () => {
    await expect(conn.request("render", { cwd: project, preset: "dvd" })).rejects.toMatchObject({
      code: ErrorCode.PresetNotFound,
      data: { preset: "dvd", available: ["youtube-1080p", "youtube-1440p", "vertical-1080x1920", "gif"] },
    });
    expect((await conn.request("job.list", { cwd: project })).jobs.filter((j) => j.kind === "render")).toEqual([]);
  });

  it("rejects an empty timeline as ExportUnsupported", async () => {
    await conn.request("file.write", {
      path: join(project, "timelines", "empty.json"),
      content: JSON.stringify({ schemaVersion: 1, id: "empty", revision: 0, tracks: [] }),
    });
    await expect(conn.request("render", { cwd: project, timeline: "empty" })).rejects.toMatchObject({
      code: ErrorCode.ExportUnsupported,
    });
  });

  it(
    "renders the main timeline as a job to exports/<timeline>-<preset>.mp4",
    async () => {
      const result = await conn.request("render", { cwd: project, preset: "youtube-1440p" });
      const output = join(project, "exports", "main-youtube-1440p.mp4");
      expect(result).toMatchObject({
        output,
        preset: "youtube-1440p",
        timeline: "main",
        duration: 1,
        width: 2560,
        height: 1440,
        fps: "30/1",
        loudness: -17,
        warnings: [],
        job: { kind: "render", asset: "timelines/main.json", output },
      });
      const job = await finished(result.job.id);
      expect(job).toMatchObject({ state: "done", error: null, progress: 1 });
      const { streams } = (await ffprobeJson(output, ["-show_entries", "stream=codec_type,codec_name,width,height,duration"])) as {
        streams: { codec_type: string; codec_name: string; width?: number; height?: number; duration: string }[];
      };
      expect(streams.map((s) => [s.codec_type, s.codec_name])).toEqual([
        ["video", "h264"],
        ["audio", "aac"],
      ]);
      expect(streams[0]).toMatchObject({ width: 2560, height: 1440 });
      expect(Number(streams[0]!.duration)).toBeCloseTo(1, 2);
      // No scratch files left behind.
      const scratch = join(project, ".frameshell", "cache", "render");
      expect(existsSync(scratch) ? readdirSync(scratch) : []).toEqual([]);
    },
    MEDIA_TIMEOUT,
  );

  it(
    "renders a draft and a final with the encoder doctor reports, the final tagged bt709",
    async () => {
      const { encoders } = await conn.request("doctor", { cwd: project });
      expect(encoders?.picked).not.toBeNull();
      const stream = async (output: string) => {
        const { streams } = (await ffprobeJson(output, ["-select_streams", "v:0", "-show_entries", "stream=codec_name,color_space,avg_frame_rate"])) as {
          streams: { codec_name: string; color_space?: string; avg_frame_rate: string }[];
        };
        return streams[0]!;
      };
      const draft = await conn.request("render", { cwd: project, quality: "draft", out: join(tempDir(), "draft.mp4") });
      expect(draft).toMatchObject({ quality: "draft", encoder: encoders!.picked, fps: "30/1" });
      expect((await finished(draft.job.id)).state).toBe("done");
      expect(await stream(draft.output)).toMatchObject({ codec_name: "h264", avg_frame_rate: "30/1" });
      const final = await conn.request("render", { cwd: project, quality: "final", out: join(tempDir(), "final.mp4") });
      expect(final).toMatchObject({ quality: "final", encoder: encoders!.picked });
      expect((await finished(final.job.id)).state).toBe("done");
      expect(await stream(final.output)).toMatchObject({ codec_name: "h264", color_space: "bt709" });
    },
    MEDIA_TIMEOUT,
  );

  it(
    "cancels an export, leaving no file of it",
    async () => {
      const { job } = await conn.request("render", { cwd: project, out: join(project, "exports", "stopped.mp4") });
      expect((await conn.request("job.cancel", { cwd: project, job: job.id })).job).toMatchObject({ id: job.id, kind: "render" });
      expect(await finished(job.id)).toMatchObject({ state: "canceled" });
      expect(readdirSync(join(project, "exports")).filter((file) => file.includes("stopped"))).toEqual([]);
    },
    MEDIA_TIMEOUT,
  );

  it("reports the preset's own encoder when no quality is asked for", async () => {
    const result = await conn.request("render", { cwd: project, out: join(tempDir(), "plain.mp4") });
    expect(result).toMatchObject({ quality: null, encoder: "libx264" });
    await finished(result.job.id);
  });

  it(
    "captures a frame as PNG at the project resolution",
    async () => {
      const out = join(tempDir(), "shots", "half.png");
      const result = await conn.request("frame", { cwd: project, at: 0.5, out });
      expect(result).toMatchObject({ path: out, frame: 15, at: 0.5, width: 1920, height: 1080, timeline: "main" });
      const png = readFileSync(out);
      expect(png.subarray(1, 4).toString("latin1")).toBe("PNG");
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1920, 1080]);
    },
    MEDIA_TIMEOUT,
  );

  it(
    "writes JPEG and WebP as the extension or `format` asks, quality trading size",
    async () => {
      const dir = tempDir();
      const jpeg = await conn.request("frame", { cwd: project, at: 0.5, out: join(dir, "half.jpg") });
      expect(jpeg.format).toBe("jpg");
      expect([...readFileSync(jpeg.path).subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
      const webp = await conn.request("frame", { cwd: project, at: 0.5, out: join(dir, "half.img"), format: "webp" });
      const riff = readFileSync(webp.path);
      expect([riff.subarray(0, 4).toString("latin1"), riff.subarray(8, 12).toString("latin1")]).toEqual(["RIFF", "WEBP"]);
      const small = await conn.request("frame", { cwd: project, at: 0.5, out: join(dir, "small.jpg"), quality: 5 });
      expect(readFileSync(small.path).length).toBeLessThan(readFileSync(jpeg.path).length);
    },
    MEDIA_TIMEOUT,
  );

  it("refuses a frame past the end with the valid range", async () => {
    await expect(conn.request("frame", { cwd: project, at: 5, out: join(tempDir(), "x.png") })).rejects.toMatchObject({
      code: ErrorCode.InvalidOperation,
      data: { op: "frame", valid: { min: 0, max: 0.967 } },
    });
  });

  it(
    "flattens nested timelines: a timeline clip exports the clips it plays",
    async () => {
      const main = await conn.request("timeline.show", { cwd: project });
      const inner = main.tracks[0]!.clips[0]!.id;
      // Plays main from 0.5 s for 0.4 s, half size, from 0.2 s.
      const outer = {
        schemaVersion: 1,
        id: "outer",
        revision: 0,
        tracks: [
          {
            id: "v1",
            kind: "video",
            clips: [{ id: "c_nest", type: "timeline", source: "timelines/main.json", start: 0.2, in: 0.5, duration: 0.4, transform: { scale: 0.5 } }],
          },
        ],
      };
      await conn.request("file.write", { path: join(project, "timelines", "outer.json"), content: JSON.stringify(outer) });
      const shot = await conn.request("frame", { cwd: project, timeline: "outer", at: 0.3, out: join(tempDir(), "nested.png") });
      // The nested clip's clips land on its track, renamed after it.
      expect(shot).toMatchObject({ frame: 9, clip: `c_nest/${inner}` });
      const result = await conn.request("render", { cwd: project, timeline: "outer" });
      expect(result).toMatchObject({ duration: 0.6, timeline: "outer" });
      expect((await finished(result.job.id)).state).toBe("done");

      outer.tracks[0]!.clips[0]!.source = "timelines/gone.json";
      await conn.request("file.write", { path: join(project, "timelines", "outer.json"), content: JSON.stringify(outer) });
      await expect(conn.request("render", { cwd: project, timeline: "outer" })).rejects.toMatchObject({
        code: ErrorCode.ExportUnsupported,
        message: expect.stringContaining("timelines/gone.json"),
      });
    },
    MEDIA_TIMEOUT,
  );

  it(
    "burns a subtitle track's words from the asset's transcript file into frames, where its style puts them",
    async () => {
      const { ffmpeg } = await mediaTools();
      /** Rows (0-1079) where a 1920x1080 frame at 0.5 s differs from `before`. */
      const shot = async (name: string) => {
        const out = join(tempDir(), `${name}.png`);
        await conn.request("frame", { cwd: project, at: 0.5, out });
        return runBuffer(ffmpeg, ["-hide_banner", "-loglevel", "error", "-i", out, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
      };
      const changedRows = (a: Buffer, b: Buffer) => {
        const rows = new Set<number>();
        for (let i = 0; i < a.length; i++) if (Math.abs(a[i]! - b[i]!) > 40) rows.add(Math.floor(i / (1920 * 3)));
        return [...rows].sort((x, y) => x - y);
      };
      const plain = await shot("plain");
      const transcript = {
        schemaVersion: 1,
        asset: "assets/take.mp4",
        assetHash: `sha256:${"c".repeat(64)}`,
        provider: "test",
        model: "test",
        words: [{ id: "w_000001", text: "hola", start: 0.3, end: 0.7 }],
        edits: {},
      };
      await conn.request("file.write", { path: join(project, "transcripts", "take.words.json"), content: JSON.stringify(transcript) });
      const track = (await conn.request("track.add", { cwd: project, kind: "subtitles", follows: video })).changes.added[0]!;

      const bottom = changedRows(plain, await shot("bottom"));
      expect(bottom.length).toBeGreaterThan(20);
      // big-keyword: 70 px text whose line box ends 12 % above the bottom edge.
      expect(bottom[0]).toBeGreaterThan(1080 * 0.7);
      expect(bottom.at(-1)).toBeLessThan(1080 * 0.9);

      await conn.request("track.set", { cwd: project, track, style: { position: "top" } });
      const top = changedRows(plain, await shot("top"));
      expect(top[0]).toBeGreaterThan(1080 * 0.1);
      expect(top.at(-1)).toBeLessThan(1080 * 0.3);
      expect(readdirSync(join(project, ".frameshell", "cache", "frame"))).toEqual([]);
    },
    MEDIA_TIMEOUT,
  );
});
