import { join } from "node:path";
import { ErrorCode, type MediaProbe, type MethodResult, RpcError } from "@frameshell/protocol";
import { MIN_KEY_CHROMA, type Size, type Timeline, keyChroma, layerRect, pictureCut, picturePoint, placementAt } from "@frameshell/schema";
import { readRawFrames } from "../media/raw-frames.js";

// `chroma.detect` (ADR 0057): the colour of a green or blue screen, read off a clip's source picture. Reads only.

/** Size the whole picture is read at to find its screen, px: each pixel is the mean of an area, so noise is out. */
const EDGE_WIDTH = 160;
const EDGE_HEIGHT = 90;
/** Share of the width at each side, and of the height at the top, that counts as the picture's edges; a person stands on the bottom one. */
const EDGE_BAND = 0.1;
/** Hues the edge pixels are counted in. */
const HUES = 36;
/** Least colour strength of a pixel that can be screen: well above a tinted wall's. */
const SCREEN_CHROMA = 0.1;
/** Least share of the edges one colour must cover to be taken for a screen. */
const MIN_SHARE = 0.2;
/** Side of the square of source pixels averaged at a point. */
const POINT_SIDE = 9;
/** Source frame rate assumed when the probe has none. */
const FALLBACK_FPS = 30;
/** Distance kept from the clip's last frame, source seconds. */
const END_GUARD_S = 0.001;

/** What {@link ChromaDetector} needs from the daemon. */
export interface ChromaDetectorOptions {
  /** Absolute path of the managed ffmpeg. */
  ffmpeg(root: string): Promise<string>;
  /** Probe of a project file. */
  probe(root: string, asset: string): Promise<MediaProbe>;
  /** Project resolution. */
  resolution(root: string): Promise<Size>;
}

/** Which clip, frame and point to read. */
export interface ChromaDetectRequest {
  /** Timeline id, echoed. */
  timeline: string;
  /** Project frame rate. */
  fps: number;
  clip: string;
  /** Timeline seconds; the clip's middle when absent. */
  at?: number | undefined;
  /** Point of the frame, fractions; both or none. */
  x?: number | undefined;
  y?: number | undefined;
}

const invalid = (reason: string, message: string, field: string, valid?: { from: number; to: number }) =>
  new RpcError(ErrorCode.InvalidOperation, `chroma.detect: ${message}`, { op: "chroma.detect", reason, field, ...(valid ? { valid } : {}) });

/** `#rrggbb` of a colour in bytes. */
export function hexOf(rgb: readonly number[]): string {
  return `#${rgb.map((value) => Math.min(255, Math.max(0, Math.round(value))).toString(16).padStart(2, "0")).join("")}`;
}

/**
 * The screen's colour of a `width` x `height` RGB picture: of the pixels along its left, right and top edges, the hue
 * most of them share, as the mean of that hue's pixels (its neighbours included), with the share of the edges they are.
 * Null when no strong colour covers enough of them.
 */
export function screenColor(rgb: Uint8Array, width: number, height: number): { color: string; share: number } | null {
  const side = Math.max(1, Math.round(width * EDGE_BAND));
  const top = Math.max(1, Math.round(height * EDGE_BAND));
  const bins = Array.from({ length: HUES }, () => ({ count: 0, sum: [0, 0, 0] as [number, number, number] }));
  let edges = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (y >= top && x >= side && x < width - side) continue;
      edges++;
      const at = (y * width + x) * 3;
      const pixel: [number, number, number] = [rgb[at]!, rgb[at + 1]!, rgb[at + 2]!];
      const [r, g, b] = pixel.map((value) => value / 255) as [number, number, number];
      if (keyChroma([r, g, b]) < SCREEN_CHROMA) continue;
      // Hue on the RGB wheel, in turns.
      const angle = Math.atan2(Math.sqrt(3) * (g - b), 2 * r - g - b) / (2 * Math.PI);
      const bin = bins[Math.floor((angle - Math.floor(angle)) * HUES) % HUES]!;
      bin.count++;
      for (let c = 0; c < 3; c++) bin.sum[c]! += pixel[c]!;
    }
  }
  const around = (hue: number) => [bins[(hue + HUES - 1) % HUES]!, bins[hue]!, bins[(hue + 1) % HUES]!];
  const count = (hue: number) => around(hue).reduce((sum, bin) => sum + bin.count, 0);
  let best = 0;
  for (let hue = 1; hue < HUES; hue++) if (count(hue) > count(best)) best = hue;
  const pixels = count(best);
  if (pixels < edges * MIN_SHARE) return null;
  const mean = [0, 1, 2].map((c) => around(best).reduce((sum, bin) => sum + bin.sum[c]!, 0) / pixels);
  return { color: hexOf(mean), share: pixels / edges };
}

/** Reads the colour of a screen off a media clip's source; never writes. */
export class ChromaDetector {
  readonly #options: ChromaDetectorOptions;

  constructor(options: ChromaDetectorOptions) {
    this.#options = options;
  }

  /** The screen's colour of clip `request.clip` of `timeline` (top level, on a video track). Throws `ClipNotFound` or `InvalidOperation`. */
  async detect(root: string, timeline: Timeline, request: ChromaDetectRequest): Promise<Omit<MethodResult<"chroma.detect">, "view" | "proposal">> {
    const clip = timeline.tracks.flatMap((track) => (track.kind === "video" ? track.clips : [])).find((candidate) => candidate.id === request.clip);
    if (!clip) {
      throw new RpcError(ErrorCode.ClipNotFound, `chroma.detect: no clip "${request.clip}" on a video track of timeline ${timeline.id}. List clip ids with "frameshell timeline show".`, { clip: request.clip });
    }
    if (!("asset" in clip)) throw invalid("not-media", `only media clips take a chroma key; ${clip.id} is ${clip.type}.`, "clip");
    if ((request.x === undefined) !== (request.y === undefined)) throw invalid("half-point", "a point needs both `x` and `y`.", request.x === undefined ? "x" : "y");
    const { video } = await this.#options.probe(root, clip.asset);
    if (!video) throw invalid("no-picture", `${clip.asset} has no picture.`, "clip");
    const speed = clip.speed ?? 1;
    const end = clip.start + (clip.out - clip.in) / speed;
    const slack = 0.5 / request.fps;
    if (request.at !== undefined && (request.at < clip.start - slack || request.at > end + slack)) {
      const valid = { from: round(clip.start), to: round(end) };
      throw invalid("outside-clip", `\`at\` ${request.at} is outside clip ${clip.id}, which plays from ${valid.from} to ${valid.to} s of the timeline.`, "at", valid);
    }
    const at = Math.max(clip.start, Math.min(end - slack, request.at ?? (clip.start + end) / 2));
    const last = clip.out - 1 / (video.fps || FALLBACK_FPS) - END_GUARD_S;
    const second = Math.max(0, Math.min(last, clip.in + (at - clip.start) * speed));
    const read = async (filter: string, width: number, height: number): Promise<Uint8Array> => {
      const range = video.still ? undefined : { from: second, to: second + 1 };
      for await (const frame of readRawFrames(await this.#options.ffmpeg(root), join(root, ...clip.asset.split("/")), `${filter},format=rgb24`, width * height * 3, range)) return frame;
      throw invalid("no-frame", `ffmpeg read no picture from ${clip.asset} at source second ${round(second)}.`, "clip");
    };
    const found = { timeline: request.timeline, clip: clip.id, asset: clip.asset, at: round(at) };
    if (request.x === undefined || request.y === undefined) {
      const screen = screenColor(await read(`scale=${EDGE_WIDTH}:${EDGE_HEIGHT}:flags=area`, EDGE_WIDTH, EDGE_HEIGHT), EDGE_WIDTH, EDGE_HEIGHT);
      if (!screen) throw invalid("no-screen", `no strong colour runs along the edges of ${clip.asset}: give the point of the screen with \`x\` and \`y\`.`, "clip");
      return { ...found, color: screen.color, share: round(screen.share) };
    }
    const resolution = await this.#options.resolution(root);
    const cut = pictureCut(clip);
    const rect = layerRect(video, resolution, resolution, placementAt(clip, at), cut);
    const point = picturePoint(video, rect, cut, request.x * resolution.width, request.y * resolution.height);
    if (!point) throw invalid("outside-picture", `clip ${clip.id} shows nothing at ${request.x},${request.y}.`, "x");
    const side = Math.min(POINT_SIDE, video.width, video.height);
    const corner = (fraction: number, size: number) => Math.max(0, Math.min(size - side, Math.floor(fraction * size) - (side >> 1)));
    const pixels = await read(`format=rgb24,crop=${side}:${side}:${corner(point.u, video.width)}:${corner(point.v, video.height)}`, side, side);
    const mean = [0, 1, 2].map((c) => pixels.reduce((sum, value, index) => (index % 3 === c ? sum + value : sum), 0) / (side * side)) as [number, number, number];
    if (keyChroma([mean[0] / 255, mean[1] / 255, mean[2] / 255]) < MIN_KEY_CHROMA) {
      throw invalid("grey", `the picture is ${hexOf(mean)} there, too close to grey to key on: pick a point on the screen.`, "x");
    }
    return { ...found, color: hexOf(mean), share: null };
  }
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}
