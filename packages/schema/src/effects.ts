// Effects of clips (ADR 0031). Audio: one normalized chain, read by the bake key, the bake filter (core) and the
// preview's bake lookup. Backdrop: one layer description, read by the export graph and the preview engine.
// No Zod here: the preview engine worker imports this file.
import type { AudioEffect, Backdrop, MediaClip } from "./timeline.js";

/** Kinds of {@link AudioEffect}, in no particular order: a clip's list order is the processing order. */
export const AUDIO_EFFECT_KINDS = ["highpass", "denoise", "compressor", "highpassSweep"] as const;

/** Longest `audio.effects` list. */
export const MAX_AUDIO_EFFECTS = 8;

/** Range and default of one effect parameter; the default is the voice chain's number (ADR 0031). */
export interface EffectParamLimit {
  min: number;
  max: number;
  default: number;
}

/**
 * Parameter ranges of every kind. Ranges are the managed ffmpeg's (`highpass`, `afftdn`, `acompressor`),
 * converted to dB and ms; defaults are the voice chain's numbers.
 */
export const AUDIO_EFFECT_LIMITS = {
  highpass: { frequency: { min: 10, max: 1000, default: 85 } },
  denoise: { floor: { min: -80, max: -20, default: -30 }, reduction: { min: 0.01, max: 97, default: 8 } },
  compressor: {
    threshold: { min: -60, max: 0, default: -20 },
    ratio: { min: 1, max: 20, default: 2.5 },
    attack: { min: 0.01, max: 2000, default: 8 },
    release: { min: 0.01, max: 9000, default: 140 },
    makeup: { min: 0, max: 36, default: 2 },
  },
  highpassSweep: { startHz: { min: 10, max: 2000, default: 40 }, endHz: { min: 10, max: 2000, default: 300 } },
} as const satisfies Record<(typeof AUDIO_EFFECT_KINDS)[number], Record<string, EffectParamLimit>>;

/** Shortest and longest window of a `highpassSweep`, seconds of the asset (ADR 0037). */
export const SWEEP_SECONDS = { min: 0.1, max: 30 } as const;
/** Slack on {@link SWEEP_SECONDS}: window ends are rounded to the millisecond, so `5.3 - 5.2` must pass as 0.1. */
export const SWEEP_EPSILON = 1e-6;

/**
 * An {@link AudioEffect} with every parameter given. A build's `auto: "music"` mark stays (an edit that writes the list
 * back must not turn it into a hand-set effect); it does not change the sound, so {@link audioEffectsKey} leaves it out.
 */
export type NormalizedAudioEffect =
  | { kind: "highpass"; frequency: number }
  | { kind: "denoise"; floor: number; reduction: number }
  | { kind: "compressor"; threshold: number; ratio: number; attack: number; release: number; makeup: number }
  | { kind: "highpassSweep"; from: number; to: number; startHz: number; endHz: number; auto?: "music" };

/**
 * The voice chain: high-pass at 85 Hz, light FFT denoise, gentle 2.5:1 compression. `clip set --voice`
 * writes these as explicit entries; they are also every parameter's default.
 */
export const VOICE_CHAIN: readonly NormalizedAudioEffect[] = [
  { kind: "highpass", frequency: 85 },
  { kind: "denoise", floor: -30, reduction: 8 },
  { kind: "compressor", threshold: -20, ratio: 2.5, attack: 8, release: 140, makeup: 2 },
];

/**
 * Named voice chains for a recording's situation (#746): starting points to be checked by ear, written into the clip
 * as explicit entries like {@link VOICE_CHAIN} (`clip set --voice-preset`, the inspector's Voice menu). One table:
 * never a second copy in the app or the CLI.
 * - `clear`: a phone or laptop voice made easier to follow: high-pass a little higher (100 Hz, under a man's
 *   fundamental of about 85-155 Hz only at its bottom), the chain's light denoise, a bit more compression (3:1).
 * - `podcast`: a steady, close voice for long listening: 80 Hz high-pass (keeps the chest), denser compression
 *   (4:1 from -24 dB, fast 5 ms attack) and more makeup, so quiet and loud passages sit closer.
 * - `noisy-room`: steady noise (fan, traffic, room tone) pushed down: the chain's high-pass and compression with
 *   twice the noise reduction (16 dB), at the cost of a slightly processed sound.
 */
export const VOICE_PRESETS: Readonly<Record<"clear" | "podcast" | "noisy-room", readonly NormalizedAudioEffect[]>> = {
  clear: [
    { kind: "highpass", frequency: 100 },
    { kind: "denoise", floor: -30, reduction: 8 },
    { kind: "compressor", threshold: -20, ratio: 3, attack: 8, release: 140, makeup: 3 },
  ],
  podcast: [
    { kind: "highpass", frequency: 80 },
    { kind: "denoise", floor: -30, reduction: 8 },
    { kind: "compressor", threshold: -24, ratio: 4, attack: 5, release: 120, makeup: 5 },
  ],
  "noisy-room": [
    { kind: "highpass", frequency: 100 },
    { kind: "denoise", floor: -30, reduction: 16 },
    { kind: "compressor", threshold: -20, ratio: 2.5, attack: 8, release: 140, makeup: 2 },
  ],
};

/** Name of a {@link VOICE_PRESETS} entry. */
export type VoicePresetName = keyof typeof VOICE_PRESETS;

/** Names of {@link VOICE_PRESETS}, in the table's order. */
export const VOICE_PRESET_NAMES = Object.keys(VOICE_PRESETS) as VoicePresetName[];

/** A fresh copy of preset `name`'s chain (safe to edit); null for a name the table does not have. */
export function voicePreset(name: string): NormalizedAudioEffect[] | null {
  return Object.hasOwn(VOICE_PRESETS, name) ? VOICE_PRESETS[name as VoicePresetName].map((effect) => ({ ...effect })) : null;
}

/** True for a `highpassSweep` that `music.shape` wrote (`auto: "music"`): a build, not a hand-set voice effect. */
export const isBuild = (effect: { kind: string; auto?: string | undefined }): boolean => effect.kind === "highpassSweep" && effect.auto === "music";

/**
 * Cutoff in Hz of `effect` at asset second `at`, or null when the filter is out of the signal (before `from`, from
 * `to` on: the build is over and the full range is back). Rises exponentially from `startHz` to `endHz`, so the
 * climb sounds even in pitch. The one evaluator: the bake samples it, tests read it.
 */
export function sweepCutoffAt(effect: Extract<NormalizedAudioEffect, { kind: "highpassSweep" }>, at: number): number | null {
  if (at < effect.from || at >= effect.to) return null;
  const progress = (at - effect.from) / (effect.to - effect.from);
  return effect.startHz * (effect.endHz / effect.startHz) ** progress;
}

/** `effects` with every omitted parameter at its default, fields in a fixed order. */
export function normalizeAudioEffects(effects: readonly AudioEffect[]): NormalizedAudioEffect[] {
  return effects.map((effect): NormalizedAudioEffect => {
    switch (effect.kind) {
      case "highpass":
        return { kind: "highpass", frequency: effect.frequency ?? AUDIO_EFFECT_LIMITS.highpass.frequency.default };
      case "denoise": {
        const limits = AUDIO_EFFECT_LIMITS.denoise;
        return { kind: "denoise", floor: effect.floor ?? limits.floor.default, reduction: effect.reduction ?? limits.reduction.default };
      }
      case "compressor": {
        const limits = AUDIO_EFFECT_LIMITS.compressor;
        return {
          kind: "compressor",
          threshold: effect.threshold ?? limits.threshold.default,
          ratio: effect.ratio ?? limits.ratio.default,
          attack: effect.attack ?? limits.attack.default,
          release: effect.release ?? limits.release.default,
          makeup: effect.makeup ?? limits.makeup.default,
        };
      }
      case "highpassSweep": {
        const limits = AUDIO_EFFECT_LIMITS.highpassSweep;
        return {
          kind: "highpassSweep",
          from: effect.from,
          to: effect.to,
          startHz: effect.startHz ?? limits.startHz.default,
          endHz: effect.endHz ?? limits.endHz.default,
          ...(effect.auto === undefined ? {} : { auto: effect.auto }),
        };
      }
    }
  });
}

/** Canonical text of a chain: equal for chains that process alike (omitted parameters = their defaults). */
export function audioEffectsKey(effects: readonly AudioEffect[]): string {
  return JSON.stringify(
    normalizeAudioEffects(effects).map((effect) => {
      if (effect.kind !== "highpassSweep") return effect;
      const { auto: _auto, ...sound } = effect;
      return sound;
    }),
  );
}

/** The audio effects of a media clip; null for other clips and an absent or empty list. */
export function audioEffectsOf(clip: { type: string; audio?: unknown }): readonly AudioEffect[] | null {
  if (clip.type !== "media") return null;
  const effects = (clip as MediaClip).audio?.effects;
  return effects && effects.length > 0 ? effects : null;
}

/**
 * Lookup key of the bake of `asset` through `effects`: export and preview find a clip's baked sound by it.
 * One bake serves every clip of the same asset and chain.
 */
export function bakeRef(asset: string, effects: readonly AudioEffect[]): string {
  return `${asset}\n${audioEffectsKey(effects)}`;
}

/** Range of each {@link Backdrop} number; `saturate` and `dim` default to no change. */
export const BACKDROP_LIMITS = {
  blur: { min: 0, max: 200 },
  saturate: { min: 0, max: 4, default: 1 },
  dim: { min: 0, max: 1, default: 0 },
} as const;

/**
 * Glass of the motion kit: backdrop blur 46 px, saturate 1.45, a dark scrim of 0.55 (0.72 over bright
 * footage). The default of the style's `glass`; never applied to a clip unless asked (`clip set --glass`).
 */
export const GLASS: Readonly<{ blur: number; saturate: number; dim: number }> = { blur: 46, saturate: 1.45, dim: 0.55 };

/**
 * Alpha (0 to 255) above which a clip's pixel gets the backdrop (ADR 0031 decision 2): a pane of glass at 15 % alpha
 * blurs as much as an opaque one. Soft shadows above it are blurred under too.
 */
export const BACKDROP_ALPHA_THRESHOLD = 8;

/** A clip's backdrop as export and the preview draw it at one output size. */
export interface BackdropLayer {
  /** Gaussian sigma in output pixels: `blur` scaled by the output's short side over the project's. */
  sigma: number;
  /** Saturation factor (CSS `saturate()`). */
  saturate: number;
  /** Black scrim alpha over the blurred backdrop, 0 to 1. */
  dim: number;
  /** See {@link BACKDROP_ALPHA_THRESHOLD}. */
  threshold: number;
}

/** The backdrop of an adapter clip; null for other clips and clips without one. */
export function backdropOf(clip: { type: string; backdrop?: unknown }): Backdrop | null {
  if (clip.type === "media" || clip.type === "timeline" || clip.type === "shot") return null;
  return (clip as { backdrop?: Backdrop }).backdrop ?? null;
}

/**
 * {@link BackdropLayer} of `backdrop` drawn at `output` size in a project of `project` size: the blur is in project
 * pixels, so it scales with the short side (a vertical format of a landscape project keeps its sigma).
 */
export function backdropLayer(backdrop: Backdrop, output: Size, project: Size): BackdropLayer {
  const scale = Math.min(output.width, output.height) / Math.min(project.width, project.height);
  return {
    sigma: Math.round(backdrop.blur * scale * 1000) / 1000,
    saturate: backdrop.saturate ?? BACKDROP_LIMITS.saturate.default,
    dim: backdrop.dim ?? BACKDROP_LIMITS.dim.default,
    threshold: BACKDROP_ALPHA_THRESHOLD,
  };
}

/**
 * Row-major 3 x 3 RGB matrix of the backdrop's colour step: the CSS `saturate()` matrix (Filter Effects 1, on
 * gamma-encoded RGB as Chromium's canvas applies it), then the scrim as a factor of `1 - dim` (black at `dim` alpha).
 */
export function backdropMatrix(layer: Pick<BackdropLayer, "saturate" | "dim">): number[] {
  const s = layer.saturate;
  const keep = 1 - layer.dim;
  // prettier-ignore
  const matrix = [
    0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s,
    0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s,
    0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s,
  ];
  return matrix.map((value) => Math.round(value * keep * 1e6) / 1e6);
}

interface Size {
  width: number;
  height: number;
}
