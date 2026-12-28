// Chroma key of media clips (ADR 0057): the colour of a green or blue screen made transparent, baked into one 3D table
// that export applies with ffmpeg `lut3d` and the preview engine in its WebGL2 pass. Both sample the same numbers.
// No Zod here: the preview engine worker imports this file.
import type { GradeTable } from "./grade.js";

/** Range and default of each chroma key number (ADR 0057). */
export const CHROMA_KEY_LIMITS = {
  tolerance: { min: 0, max: 0.95, default: 0.6 },
  softness: { min: 0, max: 1, default: 0.25 },
  spill: { min: 0, max: 1, default: 1 },
} as const;

/** Lattice points per side of a chroma key's table: fine enough that the edge ramp keeps its shape. */
export const CHROMA_KEY_TABLE_SIZE = 65;

/** Least colour strength (length in the Rec.709 CbCr plane) a key colour needs: greys, black and white select nothing. */
export const MIN_KEY_CHROMA = 0.06;

/** Table entries are written with 6 decimals, as a grade's: the preview uses the numbers ffmpeg parses. */
const TABLE_DECIMALS = 1e6;

/** A clip's `chromaKey` as stored; omitted numbers take {@link CHROMA_KEY_LIMITS} defaults. */
export interface ChromaKeyFields {
  color: string;
  tolerance?: number | undefined;
  softness?: number | undefined;
  spill?: number | undefined;
}

/** A chroma key with every number given. */
export interface ResolvedChromaKey {
  /** The screen's colour, `#rrggbb` in lower case. */
  color: string;
  /** How far from the screen's full colour still counts as screen: 0 only the colour itself, higher also its shadows. */
  tolerance: number;
  /** Width of the ramp from transparent to opaque: 0 a hard edge. */
  softness: number;
  /** How much of the screen's colour is taken out of what stays: 0 none, 1 all. */
  spill: number;
}

/**
 * The chroma key a clip's picture is drawn with: its `chromaKey` with defaults filled in; null for none and for every
 * clip that is not a media clip. Export and the preview both ask this.
 */
export function chromaKeyOf(clip: { type: string; chromaKey?: unknown }): ResolvedChromaKey | null {
  if (clip.type !== "media" || !clip.chromaKey) return null;
  const { color, tolerance, softness, spill } = clip.chromaKey as ChromaKeyFields;
  return {
    color: color.toLowerCase(),
    tolerance: tolerance ?? CHROMA_KEY_LIMITS.tolerance.default,
    softness: softness ?? CHROMA_KEY_LIMITS.softness.default,
    spill: spill ?? CHROMA_KEY_LIMITS.spill.default,
  };
}

/** Canonical text of a chroma key: equal for keys that look alike. */
export function chromaKeyId(key: ResolvedChromaKey): string {
  return `${key.color}/${key.tolerance}/${key.softness}/${key.spill}`;
}

/** Red, green and blue (0 to 1) of `#rrggbb`. */
export function hexRgb(color: string): [number, number, number] {
  const value = Number.parseInt(color.slice(1), 16);
  return [((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255];
}

/** Rec.709 luma and colour difference of an encoded RGB colour (0 to 1 each). */
function split(r: number, g: number, b: number): { y: number; cb: number; cr: number } {
  const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return { y, cb: (b - y) / 1.8556, cr: (r - y) / 1.5748 };
}

/** Colour strength of an RGB colour (0 to 1 each): 0 for a grey; see {@link MIN_KEY_CHROMA}. */
export function keyChroma(rgb: readonly [number, number, number]): number {
  const { cb, cr } = split(...rgb);
  return Math.hypot(cb, cr);
}

/** True when `#rrggbb` has enough colour to key on. */
export function isKeyColor(color: string): boolean {
  return keyChroma(hexRgb(color)) >= MIN_KEY_CHROMA;
}

type Rgb = readonly [number, number, number];

/**
 * How much of a primary or secondary colour stands out in an RGB colour, and the channels that carry it: green is what
 * green has over the larger of the other two, yellow what red and green both have over blue. Zero or less in greys and in
 * hues 60 degrees and more away, so half a face over half a green screen still counts as part screen, and yellow or teal
 * clothes do not.
 */
const AXES: readonly { over: (rgb: Rgb) => number; channels: readonly (0 | 1 | 2)[] }[] = [
  { over: ([r, g, b]) => r - Math.max(g, b), channels: [0] },
  { over: ([r, g, b]) => g - Math.max(r, b), channels: [1] },
  { over: ([r, g, b]) => b - Math.max(r, g), channels: [2] },
  { over: ([r, g, b]) => Math.min(g, b) - r, channels: [1, 2] },
  { over: ([r, g, b]) => Math.min(r, b) - g, channels: [0, 2] },
  { over: ([r, g, b]) => Math.min(r, g) - b, channels: [0, 1] },
];

/**
 * The function that keys one colour (RGB, 0 to 1 each): its alpha, and the colour left once the screen's light is out
 * of it. Its share of the screen is how far the screen's own primary or secondary ({@link AXES}) stands out in it,
 * against the key colour: 1 is the key colour, 0 any grey and any hue well away from it; a shadow on the screen keeps
 * most of it. At `1 - tolerance` and above a colour is transparent, `softness` below that opaque. The spill lowers the
 * channels that stand out to where they no longer do, and leaves every other colour as it is.
 */
export function chromaKeyer(key: ResolvedChromaKey): (r: number, g: number, b: number) => { r: number; g: number; b: number; alpha: number } {
  const screen = hexRgb(key.color);
  const axis = AXES.reduce((best, candidate) => (candidate.over(screen) > best.over(screen) ? candidate : best));
  const strength = Math.max(axis.over(screen), 1e-6);
  const clear = 1 - key.tolerance;
  const opaque = Math.max(0, clear - key.softness);
  return (r, g, b) => {
    const held = Math.max(0, axis.over([r, g, b]));
    const amount = held / strength;
    const alpha = amount >= clear ? 0 : amount <= opaque ? 1 : (clear - amount) / (clear - opaque);
    const left: [number, number, number] = [r, g, b];
    for (const channel of axis.channels) left[channel] -= key.spill * held;
    return { r: left[0], g: left[1], b: left[2], alpha };
  };
}

/** The two tables of a chroma key, on one lattice: the colour left, and the alpha as a grey. */
export interface ChromaKeyTables {
  color: GradeTable;
  alpha: GradeTable;
}

/** The tables of `key` export writes as `.cube` files and the preview uploads: {@link chromaKeyer} at every lattice point. */
export function chromaKeyTables(key: ResolvedChromaKey, size: number = CHROMA_KEY_TABLE_SIZE): ChromaKeyTables {
  const keyed = chromaKeyer(key);
  const color = new Float32Array(size ** 3 * 3);
  const alpha = new Float32Array(size ** 3 * 3);
  const last = size - 1;
  const round = (value: number) => Math.round(value * TABLE_DECIMALS) / TABLE_DECIMALS;
  let n = 0;
  for (let b = 0; b < size; b++) {
    for (let g = 0; g < size; g++) {
      for (let r = 0; r < size; r++) {
        const point = keyed(r / last, g / last, b / last);
        color[n] = round(point.r);
        color[n + 1] = round(point.g);
        color[n + 2] = round(point.b);
        alpha.fill(round(point.alpha), n, n + 3);
        n += 3;
      }
    }
  }
  return { color: { size, data: color }, alpha: { size, data: alpha } };
}
