import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { type MediaClip, type Timeline, flattenTimeline, layerRect, pictureCut, picturePoint, placementAt } from "@frameshell/schema";
import { type ExportSource, compileFrame } from "../src/index.js";
import { runTool } from "../src/media/ffmpeg.js";
import { tempDir } from "./helpers.js";
import { mediaTools, run, runBuffer } from "./media-tools.js";

// Export side of crop and rotation: the managed ffmpeg's frame against `picturePoint`, which the preview hits layers with.
const MEDIA_TIMEOUT = 180_000;
const W = 320;
const H = 180;
const PICTURE = { width: 160, height: 120 };
const AT = 0.5;
/** Quadrants of the picture: top left, top right, bottom left, bottom right. */
const COLOURS = [
  [255, 0, 0],
  [0, 255, 0],
  [0, 0, 255],
  [255, 255, 0],
] as const;

let root: string;
let ffmpeg: string;

beforeAll(async () => {
  root = tempDir();
  ({ ffmpeg } = await mediaTools());
  mkdirSync(join(root, "assets"), { recursive: true });
  const pixels = Buffer.alloc(PICTURE.width * PICTURE.height * 3);
  for (let y = 0; y < PICTURE.height; y++) {
    for (let x = 0; x < PICTURE.width; x++) pixels.set(COLOURS[(y < PICTURE.height / 2 ? 0 : 2) + (x < PICTURE.width / 2 ? 0 : 1)]!, (y * PICTURE.width + x) * 3);
  }
  writeFileSync(join(root, "quads.rgb"), pixels);
  const raw = ["-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${PICTURE.width}x${PICTURE.height}`, "-i", join(root, "quads.rgb")];
  await run(ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", ...raw, "-frames:v", "1", join(root, "assets", "quads.png")]);
}, MEDIA_TIMEOUT);

const timelineOf = (clip: Partial<MediaClip>): Timeline => ({
  schemaVersion: 1,
  id: "main",
  revision: 1,
  tracks: [{ id: "v1", kind: "video", clips: [{ id: "c_a", type: "media", asset: "assets/quads.png", start: 0, in: 0, out: 1, ...clip } as MediaClip] }],
});

async function exported(timeline: Timeline): Promise<Buffer> {
  const work = join(root, "work", String(Math.random()).slice(2));
  mkdirSync(work, { recursive: true });
  const out = join(work, "frame.png");
  const source: ExportSource = { path: join(root, "assets", "quads.png"), video: { codec: "png", still: true, ...PICTURE }, audio: false };
  const sources = new Map([["assets/quads.png", source]]);
  const plan = compileFrame({ timeline, fps: 30, sources, resolution: { width: W, height: H }, width: W, height: H, at: AT, output: out });
  await runTool(ffmpeg, plan.args, { cwd: work });
  return runBuffer(ffmpeg, ["-hide_banner", "-loglevel", "error", "-i", out, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
}

/** Pixels of the exported frame that differ from the picture `picturePoint` finds there, away from edges of colour. */
async function wrong(timeline: Timeline): Promise<string[]> {
  const frame = await exported(timeline);
  const track = timeline.tracks[0]!;
  const clip = (track.kind === "video" ? track.clips[0] : null) as MediaClip;
  const size = { width: W, height: H };
  const cut = pictureCut(clip);
  const rect = layerRect(PICTURE, size, size, placementAt(clip, AT), cut);
  const colourAt = (x: number, y: number): readonly number[] => {
    const at = picturePoint(PICTURE, rect, cut, x, y);
    return at ? COLOURS[(at.v < 0.5 ? 0 : 2) + (at.u < 0.5 ? 0 : 1)]! : [0, 0, 0];
  };
  const found: string[] = [];
  for (let y = 4; y < H - 4; y += 3) {
    for (let x = 4; x < W - 4; x += 3) {
      const want = colourAt(x + 0.5, y + 0.5);
      const near = [-3, 0, 3].every((dy) => [-3, 0, 3].every((dx) => colourAt(x + 0.5 + dx, y + 0.5 + dy) === want || String(colourAt(x + 0.5 + dx, y + 0.5 + dy)) === String(want)));
      if (!near) continue;
      const got = [...frame.subarray((y * W + x) * 3, (y * W + x) * 3 + 3)];
      if (got.some((value, channel) => Math.abs(value - want[channel]!) > 24)) found.push(`${x},${y}: ${got.join("/")} not ${want.join("/")}`);
    }
  }
  return found.slice(0, 5);
}

describe("crop and rotation in the export", () => {
  it.each<[string, Partial<MediaClip>]>([
    ["a quarter turn", { transform: { rotation: 90 } }],
    ["a quarter turn back", { transform: { rotation: -90, scale: 0.75 } }],
    ["upside down", { transform: { rotation: 180 } }],
    ["a free turn, moved and scaled", { transform: { rotation: 30, scale: 0.6, x: 40, y: -20 } }],
    ["a crop", { transform: { crop: { left: 0.25, bottom: 0.4 } } }],
    ["a crop turned", { transform: { rotation: -45, scale: 0.7, crop: { top: 0.1, right: 0.3 } } }],
    ["a turn under scale and position keys", { transform: { rotation: 20 }, keys: { scale: [{ at: 0, value: 0.4 }, { at: 1, value: 0.8 }], x: [{ at: 0, value: -60 }, { at: 1, value: 20 }] } }],
  ])("%s", async (_name, clip) => {
    expect(await wrong(timelineOf(clip))).toEqual([]);
  }, MEDIA_TIMEOUT);

  it("stays on a clip played inside a scaled nested clip", () => {
    const nested = { ...timelineOf({ transform: { rotation: 90, crop: { left: 0.2 } } }), id: "inner" };
    const host = { id: "c_n", type: "timeline", source: "timelines/inner.json", start: 0, duration: 1, transform: { scale: 0.5 } };
    const outer = { schemaVersion: 1, id: "main", revision: 1, tracks: [{ id: "v1", kind: "video", clips: [host] }] } as unknown as Timeline;
    const track = flattenTimeline(outer, () => nested).tracks[0]!;
    expect(track.kind === "video" && track.clips[0]!.transform).toMatchObject({ scale: 0.5, rotation: 90, crop: { left: 0.2 } });
  });
});
