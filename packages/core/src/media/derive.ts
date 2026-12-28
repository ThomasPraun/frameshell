// New files made from a stretch of an asset: one frame as a still (`clip.freeze`) and a stretch played backwards
// (`clip.reverse`). Written to a temp folder; the caller imports them into `assets/`, so the source is never changed.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ClipKey, ClipKeys } from "@frameshell/schema";
import { keyedValueAt } from "@frameshell/schema/composite";
import { exists } from "../fs-util.js";
import { runTool } from "./ffmpeg.js";

/** Longest stretch `clip.reverse` renders, seconds: its sound is held in memory whole. */
export const MAX_REVERSED_S = 600;
/** Decoded picture `reverse` may hold at once: 256 MB, 20 frames of 4K. */
const MAX_CHUNK_BYTES = 256_000_000;
/** ffmpeg arguments of every render here: errors only, never a question. */
export const QUIET = ["-hide_banner", "-loglevel", "error", "-nostdin", "-y"];

/** A rendered file in its own temp folder; `cleanup` deletes the folder. */
export interface DerivedFile {
  file: string;
  cleanup(): Promise<void>;
}

/** First `<stem>-<kind>-<n><extension>` (n from 1) that is not in `assets/` of `projectDir`. */
export async function freeAssetName(projectDir: string, stem: string, kind: string, extension: string): Promise<string> {
  for (let n = 1; ; n++) {
    const name = `${stem}-${kind}-${n}${extension}`;
    if (!(await exists(join(projectDir, "assets", name)))) return name;
  }
}

/** Render a file called `name` in a temp folder of its own, deleted when `render` fails. */
export async function derived(name: string, render: (file: string, dir: string) => Promise<void>): Promise<DerivedFile> {
  const dir = await mkdtemp(join(tmpdir(), "frameshell-derive-"));
  const cleanup = () => rm(dir, { recursive: true, force: true });
  try {
    const file = join(dir, name);
    await render(file, dir);
    return { file, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

/** The frame of `source` nearest to its second `at`, at full size, as a PNG called `name`. `fps`: the source's rate. */
export function renderStill(ffmpeg: string, source: string, at: number, fps: number, name: string): Promise<DerivedFile> {
  // Seeking keeps the first frame at or after the time: half a frame earlier makes that the nearest one.
  const seek = Math.max(0, at - 0.5 / fps);
  return derived(name, (file) => runTool(ffmpeg, [...QUIET, "-ss", String(seek), "-i", source, "-map", "0:v:0", "-frames:v", "1", file]).then(() => undefined));
}

/** What {@link renderReversed} reads: seconds `from` to `to` of `path`. */
export interface ReversedSource {
  path: string;
  from: number;
  to: number;
  /** Shown size and rate; null for a file with sound only. */
  picture: { width: number; height: number; fps: number } | null;
  sound: boolean;
}

/**
 * `source`'s stretch played backwards, picture and sound, as a file called `name` (`.mp4`, or `.wav` for sound only).
 * ffmpeg's `reverse` holds every decoded frame, so the picture is reversed in short pieces, last piece first, kept
 * nearly lossless and joined in one final encode. `onProgress` gets fractions of the picture's pieces.
 */
export function renderReversed(ffmpeg: string, source: ReversedSource, name: string, onProgress: (fraction: number) => void = () => {}): Promise<DerivedFile> {
  const { path, from, to, picture, sound } = source;
  const length = to - from;
  return derived(name, async (file, dir) => {
    const audio = join(dir, "sound.wav");
    if (sound) {
      await runTool(ffmpeg, [...QUIET, "-ss", String(from), "-t", String(length), "-i", path, "-map", "0:a:0", "-af", `apad=whole_dur=${length},areverse`, "-c:a", picture ? "pcm_f32le" : "pcm_s24le", picture ? audio : file]);
    }
    if (!picture) return;
    const { fps } = picture;
    const frames = Math.max(1, Math.ceil(length * fps - 1e-6));
    const size = Math.max(1, Math.min(120, Math.floor(MAX_CHUNK_BYTES / (picture.width * picture.height * 1.5))));
    const first = Math.max(0, to - frames / fps);
    const pieces: string[] = [];
    for (let end = frames; end > 0; end -= size) {
      const start = Math.max(0, end - size);
      const count = end - start;
      const piece = `piece-${pieces.length}.mkv`;
      // A quarter frame early, so rounding never drops the piece's first frame; `fps` then puts every frame on the grid.
      const seek = Math.max(0, first + (start - 0.25) / fps);
      const chain = `fps=${fps}:start_time=0,tpad=stop_mode=clone:stop=${count},trim=end_frame=${count},reverse,setpts=N/(${fps}*TB)`;
      await runTool(ffmpeg, [
        ...QUIET,
        ...["-ss", String(seek), "-t", String((count + 1) / fps), "-i", path, "-map", "0:v:0", "-vf", chain, "-fps_mode", "passthrough"],
        ...["-c:v", "libx264", "-preset", "ultrafast", "-crf", "8", "-pix_fmt", "yuv420p", join(dir, piece)],
      ]);
      pieces.push(piece);
      onProgress((frames - start) / frames);
    }
    const list = join(dir, "pieces.txt");
    await writeFile(list, pieces.map((piece) => `file '${piece}'\n`).join(""));
    await runTool(ffmpeg, [
      ...[...QUIET, "-f", "concat", "-safe", "0", "-i", list, ...(sound ? ["-i", audio] : []), "-map", "0:v:0", ...(sound ? ["-map", "1:a:0"] : [])],
      // Matroska rounds times to milliseconds: number the frames again.
      ...["-vf", `setpts=N/(${fps}*TB)`, "-r", String(fps), "-c:v", "libx264", "-preset", "veryfast", "-crf", "16", "-pix_fmt", "yuv420p"],
      ...[...(sound ? ["-c:a", "aac", "-b:a", "256k"] : []), "-movflags", "+faststart", file],
    ]);
  });
}

/** `keys` of a clip whose clock now starts at 0 where it was `from`: the same moves at the same moments of the clip. */
export function keysFrom<Keys extends Partial<ClipKeys>>(keys: Keys, from: number): Keys {
  const moved = Object.entries(keys).flatMap(([prop, list]: [string, ClipKey[] | undefined]) => {
    if (!list) return [];
    const kept = list.filter((key) => key.at >= from).map((key) => ({ ...key, at: Math.round((key.at - from) * 1000) / 1000 }));
    // Keys the trim left before the clip's first frame still shape it: their value there becomes a key of its own.
    if (kept.length < list.length && kept[0]?.at !== 0) kept.unshift({ at: 0, value: keyedValueAt(list, from)! });
    return [[prop, kept]];
  });
  return Object.fromEntries(moved) as Keys;
}
