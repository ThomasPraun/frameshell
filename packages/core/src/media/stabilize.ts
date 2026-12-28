// A steady copy of a stretch of a video (`clip.stabilize`, ADR 0058): measure how the camera moved, smooth its path,
// and draw every frame where the smooth path has it, enlarged so the picture's edges never show.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { StabilizeStrength } from "@frameshell/protocol";
import type { Transcript } from "@frameshell/schema";
import { type CameraMotion, CameraTracker } from "./camera-motion.js";
import { type DerivedFile, QUIET, derived } from "./derive.js";
import { runTool } from "./ffmpeg.js";
import { readRawFrames } from "./raw-frames.js";

/** Longest stretch `clip.stabilize` renders, seconds. */
export const MAX_STABILIZED_S = 600;
/** Seconds of the source kept before and after the clip's stretch, for dissolves and small trims. */
export const STABILIZED_HANDLE_S = 2;
/** Long side of the pictures the camera is measured on. */
const ANALYSED = 640;

/** Per strength: how long a movement must last to be kept (seconds), and the most the picture is enlarged. */
export const STABILIZE_STRENGTHS: Record<StabilizeStrength, { seconds: number; zoom: number }> = {
  light: { seconds: 0.3, zoom: 1.05 },
  normal: { seconds: 0.8, zoom: 1.12 },
  strong: { seconds: 2, zoom: 1.25 },
};

/** Correction of each frame, in pixels of the picture and radians about its centre, and the enlargement of all of them. */
export interface SteadyPath {
  frames: CameraMotion[];
  zoom: number;
}

/** `values` blurred with a Gaussian of `sigma` frames; a movement at constant speed stays as it is, ends included. */
function blurred(values: Float64Array, sigma: number): Float64Array {
  const last = values.length - 1;
  const reach = Math.ceil(sigma * 3);
  const weights = Float64Array.from({ length: reach + 1 }, (_, i) => Math.exp(-(i * i) / (2 * sigma * sigma)));
  const total = weights.reduce((sum, weight) => sum + 2 * weight, -weights[0]!);
  // Past an end the path goes on as its mirror image through that end.
  const at = (i: number) => {
    if (i < 0) return 2 * values[0]! - values[Math.min(last, -i)]!;
    return i > last ? 2 * values[last]! - values[Math.max(0, 2 * last - i)]! : values[i]!;
  };
  return values.map((value, i) => {
    let sum = weights[0]! * value;
    for (let k = 1; k <= reach; k++) sum += weights[k]! * (at(i - k) + at(i + k));
    return sum / total;
  });
}

/**
 * The correction of each frame of a `width` x `height` picture that moved by `motions` (frame n's is its movement since
 * frame n - 1; null: not measured, taken as still). The path is smoothed in small steps and pulled back after each to
 * what `strength` may enlarge, so it is as smooth as that room allows and bends gently where a jolt needs more.
 */
export function steadyPath(motions: readonly (CameraMotion | null)[], { width, height }: { width: number; height: number }, fps: number, strength: StabilizeStrength): SteadyPath {
  const { seconds, zoom: most } = STABILIZE_STRENGTHS[strength];
  const path = (prop: keyof CameraMotion) => {
    let sum = 0;
    return Float64Array.from(motions, (motion) => (sum += motion?.[prop] ?? 0));
  };
  const [x, y, angle] = [path("x"), path("y"), path("angle")];
  let [smoothX, smoothY, smoothAngle] = [x, y, angle];
  const clamp = (value: number, limit: number) => Math.min(limit, Math.max(-limit, value));
  // Turning takes at most half the room, on the side that has least.
  const mostAngle = Math.asin(Math.min(1, ((most - 1) / 2) * Math.min(width / height, height / width)));
  /** Farthest the picture may shift along its side `own` while turned by `turn`. */
  const room = (own: number, other: number, turn: number) => Math.max(0, own - (own * Math.cos(turn) + other * Math.abs(Math.sin(turn))) / most) / 2;
  const steps = 30;
  const sigma = Math.max(0.5, (seconds * fps) / Math.sqrt(steps));
  for (let step = 0; step < steps; step++) {
    smoothAngle = blurred(smoothAngle, sigma).map((value, i) => angle[i]! + clamp(value - angle[i]!, mostAngle));
    smoothX = blurred(smoothX, sigma).map((value, i) => x[i]! + clamp(value - x[i]!, room(width, height, smoothAngle[i]! - angle[i]!)));
    smoothY = blurred(smoothY, sigma).map((value, i) => y[i]! + clamp(value - y[i]!, room(height, width, smoothAngle[i]! - angle[i]!)));
  }
  const frames = motions.map((_, i) => {
    const turn = smoothAngle[i]! - angle[i]!;
    // The room is measured along the source's own sides, which a turned frame's shift is at an angle to.
    const shift = turned({ x: smoothX[i]! - x[i]!, y: smoothY[i]! - y[i]! }, -turn);
    const within = { x: clamp(shift.x, room(width, height, turn)), y: clamp(shift.y, room(height, width, turn)) };
    return { ...turned(within, turn), angle: turn };
  });
  // Only as much enlargement as the frame that moves most needs.
  let zoom = 1;
  for (const frame of frames) {
    const [cos, sin] = [Math.cos(frame.angle), Math.abs(Math.sin(frame.angle))];
    const { x: shiftX, y: shiftY } = turned(frame, -frame.angle);
    zoom = Math.max(zoom, (width * cos + height * sin) / (width - 2 * Math.abs(shiftX)), (height * cos + width * sin) / (height - 2 * Math.abs(shiftY)));
  }
  return { frames, zoom };
}

function turned({ x, y }: { x: number; y: number }, angle: number): { x: number; y: number } {
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  return { x: cos * x - sin * y, y: sin * x + cos * y };
}

/** ffmpeg `perspective` filter that draws each frame of a `width` x `height` picture as `path` has it. */
export function steadyFilter({ frames, zoom }: SteadyPath, width: number, height: number): string {
  // A lookup by frame number as nested halvings: the filter evaluates it for every frame.
  const lookup = (value: (frame: CameraMotion) => number) => {
    const between = (from: number, to: number): string => {
      if (to - from === 1) return value(frames[from]!).toFixed(3);
      const middle = (from + to) >> 1;
      // `in` counts from 1.
      return `if(lt(in,${middle + 1}),${between(from, middle)},${between(middle, to)})`;
    };
    return `'${between(0, frames.length)}'`;
  };
  const corner = (right: number, bottom: number) => (frame: CameraMotion) => {
    const at = turned({ x: ((right - 0.5) * width) / zoom - frame.x, y: ((bottom - 0.5) * height) / zoom - frame.y }, -frame.angle);
    return { x: at.x + width / 2, y: at.y + height / 2 };
  };
  const places = [corner(0, 0), corner(1, 0), corner(0, 1), corner(1, 1)].flatMap((at, i) => [`x${i}=${lookup((frame) => at(frame).x)}`, `y${i}=${lookup((frame) => at(frame).y)}`]);
  return `perspective=${places.join(":")}:interpolation=cubic:sense=source:eval=frame`;
}

/** What {@link renderStabilized} reads: seconds `from` to `to` of `path`. */
export interface StabilizeSource {
  path: string;
  from: number;
  to: number;
  /** Shown size and rate. */
  picture: { width: number; height: number; fps: number };
  sound: boolean;
}

/** A steady copy and what making it found. */
export interface StabilizedFile extends DerivedFile {
  /** How much the picture was enlarged: 1.06 loses 6 %. */
  zoom: number;
  /** Fraction of the frames whose movement could be measured. */
  measured: number;
}

/**
 * `source`'s stretch without the shake of the hand, as an MP4 called `name`, same size, rate and sound. `onProgress`
 * gets fractions of the whole. Null when almost nothing in the picture can be followed.
 */
export async function renderStabilized(
  ffmpeg: string,
  source: StabilizeSource,
  strength: StabilizeStrength,
  name: string,
  onProgress: (fraction: number) => void = () => {},
): Promise<StabilizedFile | null> {
  const { path, from, to, picture, sound } = source;
  const { fps } = picture;
  const length = to - from;
  const count = Math.max(1, Math.round(length * fps));
  // libx264 needs even sides.
  const [width, height] = [picture.width & ~1, picture.height & ~1];
  // Both passes number the same frames: a rate that varies becomes a steady one first.
  const seek = Math.max(0, from - 0.25 / fps);
  const span = { from: seek, to: seek + (count + 1) / fps };
  const frames = `fps=${fps}:start_time=0,tpad=stop_mode=clone:stop=${count},trim=end_frame=${count},crop=${width}:${height}:0:0`;

  const shrink = Math.min(1, ANALYSED / Math.max(width, height));
  const [w, h] = [Math.round(width * shrink), Math.round(height * shrink)];
  const tracker = new CameraTracker(w, h);
  const motions: (CameraMotion | null)[] = [];
  for await (const pixels of readRawFrames(ffmpeg, path, `${frames},scale=${w}:${h}:flags=area,format=gray`, w * h, span)) {
    const motion = tracker.next(pixels);
    motions.push(motion && { x: (motion.x * width) / w, y: (motion.y * height) / h, angle: motion.angle });
    if (motions.length % 15 === 0) onProgress((0.4 * motions.length) / count);
  }
  const measured = motions.filter((motion) => motion !== null).length / Math.max(1, motions.length - 1);
  if (measured < 0.1) return null;
  const steady = steadyPath(motions, { width, height }, fps, strength);

  const made = await derived(name, async (file, dir) => {
    const script = join(dir, "steady.txt");
    await writeFile(script, `${frames},${steadyFilter(steady, width, height)},setpts=N/(${fps}*TB)`);
    await runTool(
      ffmpeg,
      [
        ...[...QUIET, "-progress", "pipe:1", "-ss", String(seek), "-t", String(span.to - span.from), "-i", path],
        ...(sound ? ["-ss", String(from), "-t", String(length), "-i", path] : []),
        // Read from a file: one number per corner and frame is too long for a command line.
        ...["-map", "0:v:0", "-/filter:v", script, "-r", String(fps), "-c:v", "libx264", "-preset", "veryfast", "-crf", "16", "-pix_fmt", "yuv420p"],
        ...(sound ? ["-map", "1:a:0", "-af", `aresample=async=1:first_pts=0,apad=whole_dur=${length}`, "-c:a", "aac", "-b:a", "256k"] : []),
        ...["-movflags", "+faststart", file],
      ],
      { onProgress: (seconds) => onProgress(0.4 + 0.6 * Math.min(1, seconds / length)) },
    );
  });
  return { ...made, zoom: steady.zoom, measured };
}

/**
 * `transcript` for `asset`, a copy of seconds `from` to `to` of its file with the same sound: the words said there with
 * their ids, corrections and speakers, on the copy's clock.
 */
export function transcriptOfStretch(transcript: Transcript, from: number, to: number, asset: string, assetHash: string): Transcript {
  const onCopy = (at: number) => Math.round((Math.min(to, Math.max(from, at)) - from) * 1000) / 1000;
  const words = transcript.words.filter((word) => word.end > from && word.start < to).map((word) => ({ ...word, start: onCopy(word.start), end: onCopy(word.end) }));
  const kept = new Set(words.map(({ id }) => id));
  return { ...transcript, asset, assetHash, words, edits: Object.fromEntries(Object.entries(transcript.edits).filter(([id]) => kept.has(id))) };
}
