// What the preview plays, derived from one `timeline.show` and `asset.list`. Pure: shared by the page and the engine worker.
import type { AssetInfo, AudioBakeInfo, ClipRenderInfo, MatteStateInfo, TimelineView } from "@frameshell/protocol";
import type { Angle, Backdrop, Clip, Letterbox, MediaClip, MulticamGroup, ProgramTrack, ShotClip, Timeline, Track, TransitionShape } from "@frameshell/schema";
import {
  type AudioFades,
  type HostFade,
  type LayerRect,
  type NestedTimelines,
  type PictureCut,
  type Placement,
  type Size,
  audioFades,
  dissolveProgress,
  dissolveWeights,
  fadeWeight,
  fixedPlacement,
  flattenTimeline,
  hasPictureKeys,
  hostFades,
  isKeyed,
  isProgramSound,
  movedProgramGroups,
  pictureCut,
  placementAt,
  programGroup,
  shotGroupTime,
  shotLayers,
  shotSound,
  showsPicture,
  soundSamples,
  staticGain,
  subjectOf,
} from "@frameshell/schema/composite";
import { audioEffectsOf, backdropOf, bakeRef } from "@frameshell/schema/effects";
import { type FormatLayout, formatCrop } from "@frameshell/schema/formats";
import { type BlendMode, blendOf } from "@frameshell/schema/blend";
import { type ResolvedChromaKey, chromaKeyOf } from "@frameshell/schema/chroma-key";
import { type ResolvedGrain, type ResolvedVignette, grainOf, letterboxBars, vignetteOf } from "@frameshell/schema/finish";
import { type GradeTable, gradeChainKey, gradeChainOf } from "@frameshell/schema/grade";
import {
  type ClipEdges,
  type FrameRect,
  type ShapePart,
  type TransitionContext,
  GRID_RANKS,
  circleReach,
  clipLength,
  edgeTransitions,
  gridRank,
  gridRows,
  hostShapes,
  shapeAt,
  slatRects,
} from "@frameshell/schema/transitions";
import { sameSourceFrames } from "./decode-plan.js";
import { EDGE_FADE_SAMPLES } from "./mixer.js";

/** Program audio rate: the PCM sidecar rate (SPEC §6.3). */
export const PROGRAM_SAMPLE_RATE = 48_000;

/** Frame size when `frameshell.json` has none. */
const DEFAULT_RESOLUTION: Size = { width: 1920, height: 1080 };

/** Why a stretch of a layer shows a placeholder instead of footage. */
export type PlaceholderReason =
  /** Nested timeline clip whose file cannot be read (missing, invalid, nesting itself). */
  | "timeline"
  /** Proxy not built yet: ingest pending or running. */
  | "ingest"
  /** Ingest failed, or the asset is not in `asset.list` (missing file). */
  | "unavailable"
  /** Shot of a program track inside a nested clip with a transform: shots fill the frame, so they would show in the wrong place. */
  | "multicam"
  /** Subject of a plate (ADR 0032) whose matte is not made yet: the tracks behind the plate show in front of the person meanwhile. */
  | "matte"
  /** Subject of a plate whose proxy has its own alpha (VP9 WebM): export draws it, the preview does not yet. */
  | "matteAlpha";

/** One stretch of a video layer, program frames `[start, end)`. */
export type VideoSpan =
  | {
      kind: "media";
      clip: string;
      start: number;
      end: number;
      /** Project-relative CFR proxy (frame index = sample index). */
      proxy: string;
      /** Source frame (project fps) shown at `start`. */
      in: number;
      /** Source frames per program frame. */
      speed: number;
      /** Source picture size as probed (placement uses it, as export does); null when unknown. */
      size: Size | null;
      placement: Placement;
      /** Keys and edge transitions (ADR 0018); absent: `placement` holds for every frame. */
      motion?: SpanMotion;
      /**
       * On a subject layer (ADR 0032): the project-relative matte of the asset, frame N = proxy frame N, whose luma is the
       * picture's alpha. The span draws only the person, over the tracks behind the plate.
       */
      matte?: string;
      /**
       * On a subject span: the lower layer whose span shows this same source frame of `proxy` on every frame of this one
       * ({@link sharesPlateFrame}). The engine draws that layer's decoded frame and decodes only the matte; absent, the
       * subject decodes the proxy itself.
       */
      sharesLayer?: number;
      /** Source pixels (of `size`) that fill the whole frame of the format shown (ADR 0027, `formatCrop`); absent: placed. */
      cover?: LayerRect;
      /** Crop and turn of the picture inside its layer, as export cuts it (`pictureCut`); absent: whole and upright. */
      cut?: PictureCut;
      /** The clip's chroma key (ADR 0057, `chromaKeyOf`): before the grade; absent: none. */
      chromaKey?: ResolvedChromaKey;
      /** Key of the clip's colour grade table (ADR 0031, {@link tableKey}), a key of {@link Program.grades}; absent: drawn as decoded. */
      grade?: string;
      /** The clip's vignette (ADR 0043, `vignetteOf`): after the grade, on the pixels that show; absent: none. */
      vignette?: ResolvedVignette;
      /** The clip's grain (ADR 0043, `grainOf`): after the vignette, on the pixels that show; absent: none. */
      grain?: ResolvedGrain;
      /** How the clip mixes with what is below it, on an upper track (ADR 0059, `blendOf`); absent: it covers it. */
      blend?: BlendMode;
    }
  | {
      kind: "still";
      clip: string;
      start: number;
      end: number;
      /** Project-relative image file, drawn as is (alpha kept). */
      image: string;
      /** Content hash: a changed file is a new picture. */
      version: string;
      size: Size;
      placement: Placement;
      /** Keys and edge transitions (ADR 0018); absent: `placement` holds for every frame. */
      motion?: SpanMotion;
      /** Source pixels (of `size`) that fill the whole frame of the format shown (ADR 0027, `formatCrop`); absent: placed. */
      cover?: LayerRect;
      /** Crop and turn of the picture inside its layer, as export cuts it (`pictureCut`); absent: whole and upright. */
      cut?: PictureCut;
      /** The clip's chroma key (ADR 0057, `chromaKeyOf`): before the grade; absent: none. */
      chromaKey?: ResolvedChromaKey;
      /** Key of the clip's colour grade table (ADR 0031, {@link tableKey}), a key of {@link Program.grades}; absent: drawn as decoded. */
      grade?: string;
      /** The clip's vignette (ADR 0043, `vignetteOf`): after the grade, on the pixels that show; absent: none. */
      vignette?: ResolvedVignette;
      /** The clip's grain (ADR 0043, `grainOf`): after the vignette, on the pixels that show; absent: none. */
      grain?: ResolvedGrain;
      /** How the clip mixes with what is below it, on an upper track (ADR 0059, `blendOf`); absent: it covers it. */
      blend?: BlendMode;
    }
  | {
      /**
       * Adapter clip (HyperFrames, …): its cached render (SPEC §6.5, VP9 WebM, alpha kept) decoded and composited by
       * the engine like footage. Rendered at the project format, so one render frame per program frame.
       */
      kind: "generated";
      clip: string;
      /** Adapter clip type, e.g. `hyperframes`. */
      type: string;
      start: number;
      end: number;
      /** Render frame shown at `start`: the clip's `in` in frames (render time = composition time). */
      in: number;
      /** Render cache state; null until known. */
      render: LayerRender | null;
      /** Rendered size once ready (placement uses it, as export does); null before. */
      size: Size | null;
      placement: Placement;
      /** Keys and edge transitions (ADR 0018); absent: `placement` holds for every frame. */
      motion?: SpanMotion;
      /** True: render frame `in` shows throughout, a dissolve handle held past the clip's first or last frame (ADR 0018). */
      hold?: true;
      /** The clip's backdrop on an upper track (ADR 0031): what is below is blurred where it shows, as export draws it. */
      glass?: Backdrop;
      /** Key of the render's colour grade table (ADR 0031, {@link tableKey}), graded before its alpha; absent: drawn as decoded. */
      grade?: string;
      /** The clip's vignette (ADR 0043, `vignetteOf`): after the grade, on the pixels that show; absent: none. */
      vignette?: ResolvedVignette;
      /** The clip's grain (ADR 0043, `grainOf`): after the vignette, on the pixels that show; absent: none. */
      grain?: ResolvedGrain;
      /** How the clip mixes with what is below it, on an upper track (ADR 0059, `blendOf`); absent: it covers it. */
      blend?: BlendMode;
    }
  | {
      /** One angle of a multicam shot (ADR 0016): its proxy, cut into the shot's tile ({@link angleLayer}). */
      kind: "angle";
      /** Shot clip id. */
      clip: string;
      start: number;
      end: number;
      /** Project-relative CFR proxy of the angle's asset. */
      proxy: string;
      /** Source frame (project fps) shown at `start`. */
      in: number;
      /** Always 1: shots have no speed. */
      speed: number;
      /** Angle id. */
      angle: string;
      /** Shared by every angle span of one shot. */
      layout: ShotFrame;
    }
  | {
      kind: "placeholder";
      clip: string;
      start: number;
      end: number;
      reason: PlaceholderReason;
      type: string;
      /** Set when it stands in for one angle of a shot: it shows in that angle's tile, not over the whole frame. */
      angle?: { id: string; layout: ShotFrame };
    };

/** What {@link angleLayer} needs to lay a shot out at any frame size, as export does (`shotLayers`). */
export interface ShotFrame {
  shot: ShotClip;
  group: MulticamGroup;
  /** Source picture size by angle asset: probed, or the project resolution while unknown. */
  sizes: Record<string, Size>;
}

/** An angle's picture in an `output`-sized frame: `crop` (source pixels, of `source`) drawn into `tile`. */
export interface AngleLayer {
  tile: LayerRect;
  crop: LayerRect;
  source: Size;
  /** True: black fills the frame behind the tile (`ShotLayer.backdrop`). */
  backdrop: boolean;
}

/** A dissolve a span takes part in (ADR 0018): `half` timeline seconds each side of `at`, the incoming clip's start. */
export interface SpanDissolve {
  /** Timeline second of the cut. */
  at: number;
  /** Timeline seconds on each side of it. */
  half: number;
  /** Its shape (ADR 0030): the pictures move or are cut by `shapeAt` instead of mixing. */
  shape?: TransitionShape;
}

/** Effective edge transitions of a clip as its spans play them (ADR 0018, `edgeTransitions`), timeline seconds. */
export interface EdgeWeights {
  /** The clip's first frame and just after its last: fades are measured from them. */
  start: number;
  end: number;
  /** Seconds of ramp from black (transparent, silence) after `start`, effective; 0 none. */
  fadeIn: number;
  /** Seconds of ramp to black before `end`, effective; 0 none. */
  fadeOut: number;
  /** The dissolve this clip comes in by. */
  dissolveIn?: SpanDissolve;
  /** The dissolve the next clip on the track comes in by: this clip goes out, played on past its end. */
  dissolveOut?: SpanDissolve;
  /** Fades of the nested clips the clip plays inside (`hostFades`), each over its own window. */
  hosts?: HostFade[];
  /** A picture's: the shaped dissolve a nested clip it plays inside comes in by (`hostShapes`), which moves or cuts it. */
  hostShape?: SpanDissolve & { shape: TransitionShape };
}

/** What changes a picture span from frame to frame (ADR 0018); absent: `placement` holds. See {@link spanPlacement}. */
export interface SpanMotion extends EdgeWeights {
  /** The clip when it has picture keys: `placementAt` reads its timing, `transform` and `keys`. */
  keyed?: Clip;
  /**
   * `bottom`: the outgoing clip of a dissolve stays opaque under the incoming one; `upper`: it fades out, or under a
   * wipe or iris shows only where the incoming one does not.
   */
  track: "bottom" | "upper";
}

/** What changes a sound span's gain from sample to sample (ADR 0018); absent: `gain` holds. See `envelopeGain`. */
export interface AudioEnvelope extends EdgeWeights {
  /** The clip when it has `gain` keys (`gainAt`). */
  keyed?: Clip;
  /** Its sample-accurate `audio` fades, in program samples (`audioFadeGain`). */
  fades?: AudioFades;
  /** Program samples per second. */
  rate: number;
}

/** A span drawn with a placement: footage, a still or a clip render. */
export type PlacedSpan = Extract<VideoSpan, { kind: "media" | "still" | "generated" }>;

/** Placement of `span` at program frame `frame`: its keys and edge transitions evaluated as export does (`placementAt`). */
export function spanPlacement(span: PlacedSpan, frame: number, fps: number): Placement {
  const { motion } = span;
  if (!motion) return span.placement;
  const t = frame / fps;
  const base = motion.keyed ? placementAt(motion.keyed, t) : span.placement;
  const weight = edgeWeight(motion, t, motion.track);
  return weight === 1 ? base : { ...base, opacity: base.opacity * weight };
}

/**
 * Factor 0 to 1 of the fades and dissolves of `edges` at timeline second `t`: a picture's opacity, a sound's gain.
 * A shaped dissolve leaves a picture's opacity alone ({@link spanShape} draws it); its sound still crossfades.
 */
export function edgeWeight(edges: EdgeWeights, t: number, kind: "bottom" | "upper" | "sound"): number {
  let weight = fadeWeight(edges, edges.start, edges.end, t, kind === "sound");
  const mixes = (dissolve: SpanDissolve) => kind === "sound" || !dissolve.shape;
  if (edges.dissolveIn && mixes(edges.dissolveIn)) weight *= dissolveWeights(dissolveProgress(edges.dissolveIn.at, edges.dissolveIn.half, t), kind).incoming;
  if (edges.dissolveOut && mixes(edges.dissolveOut)) weight *= dissolveWeights(dissolveProgress(edges.dissolveOut.at, edges.dissolveOut.half, t), kind).outgoing;
  for (const host of edges.hosts ?? []) weight *= fadeWeight(host, host.start, host.end, t, kind === "sound");
  return weight;
}

/**
 * Where `span` draws at program frame `frame` while a shaped dissolve it comes in or goes out by plays (ADR 0030):
 * `shapeAt` of that dissolve, as export draws it. Null outside one: `spanPlacement` alone places it.
 */
export function spanShape(span: PlacedSpan, frame: number, fps: number): PartShape | null {
  const { motion } = span;
  if (!motion) return null;
  const t = frame / fps;
  const playing = (dissolve: SpanDissolve | undefined): dissolve is SpanDissolve & { shape: TransitionShape } =>
    dissolve?.shape !== undefined && t >= dissolve.at - dissolve.half && t < dissolve.at + dissolve.half;
  const comesIn = playing(motion.dissolveIn) ? motion.dissolveIn : playing(motion.hostShape) ? motion.hostShape : null;
  const incoming = comesIn ? shapeAt(comesIn.shape, dissolveProgress(comesIn.at, comesIn.half, t)).incoming : null;
  const outgoing = playing(motion.dissolveOut) ? outgoingPart(span, motion.dissolveOut.shape, dissolveProgress(motion.dissolveOut.at, motion.dissolveOut.half, t)) : null;
  if (!incoming || !outgoing) return incoming ?? outgoing;
  // A clip shorter than both its dissolves: both move it; the incoming one cuts it. Zooms act in turn, the incoming one
  // first and the outgoing one on what it drew: s = s1*s2, shift = t1 + s1*t2 (as export composes them).
  const zoom =
    incoming.zoom && outgoing.zoom
      ? { s: incoming.zoom.s * outgoing.zoom.s, tx: incoming.zoom.tx + incoming.zoom.s * outgoing.zoom.tx, ty: incoming.zoom.ty + incoming.zoom.s * outgoing.zoom.ty }
      : (incoming.zoom ?? outgoing.zoom);
  const { circle, slats, grid } = incoming;
  return {
    dx: incoming.dx + outgoing.dx,
    dy: incoming.dy + outgoing.dy,
    clip: incoming.clip,
    ...(circle ? { circle } : {}),
    ...(slats ? { slats } : {}),
    ...(grid ? { grid } : {}),
    ...(zoom ? { zoom } : {}),
  };
}

/** A {@link ShapePart} as the preview draws it: an uncovered outgoing picture a mask cuts shows outside it. */
export interface PartShape extends ShapePart {
  /** True: it shows outside `circle`, `slats` or `grid` instead of inside (the outgoing clip of an upper track, a subject, ADR 0032). */
  outside?: true;
}

/**
 * The outgoing side of `shape` at progress `f` for `span`. Only the bottom track's outgoing clip is covered by the
 * incoming one; on an upper track, and on a subject (ADR 0032), it shows only where the incoming picture of a mask
 * (wipe, iris, slats, grid) does not: the complement of its strip, circle, slats or cells, as export masks it. A push
 * or a zoom moves the outgoing picture instead.
 */
function outgoingPart(span: PlacedSpan, shape: TransitionShape, f: number): PartShape {
  const frame = shapeAt(shape, f);
  if (shape.kind === "push" || shape.kind === "zoom" || span.motion?.track !== "upper") return frame.outgoing;
  const { clip, circle, slats, grid } = frame.incoming;
  if (circle) return { dx: 0, dy: 0, clip: null, circle, outside: true };
  if (slats) return { dx: 0, dy: 0, clip: null, slats, outside: true };
  if (grid) return { dx: 0, dy: 0, clip: null, grid, outside: true };
  return clip ? { dx: 0, dy: 0, clip: complementStrip(clip) } : frame.outgoing;
}

/** The rest of the frame beside `strip`, a wipe's strip along one edge (`shapeAt`). */
function complementStrip([x0, y0, x1, y1]: FrameRect): FrameRect {
  if (x0 > 0) return [0, 0, x0, 1];
  if (x1 < 1) return [x1, 0, 1, 1];
  if (y0 > 0) return [0, 0, 1, y0];
  return [0, y1, 1, 1];
}

/** An iris's circle in output pixels ({@link shapedRect}); `outside`: the picture shows outside it. */
export interface ShapedCircle {
  x: number;
  y: number;
  radius: number;
  outside: boolean;
}

/** The cells a slats or grid shape shows a picture in, in output pixels ({@link shapedRect}); `outside`: it shows between them. */
export interface ShapedCells {
  rects: LayerRect[];
  outside: boolean;
}

/** What {@link shapedRect} gives: where and how large a picture draws, and what cuts it. */
export interface ShapedPlace {
  left: number;
  top: number;
  /** Its size: the placed rectangle's, scaled by a zoom. */
  width: number;
  height: number;
  clip: LayerRect | null;
  circle?: ShapedCircle;
  cells?: ShapedCells;
}

/**
 * Where a picture placed at `rect` in an `output`-sized frame draws under `shape` ({@link spanShape}): its corner moved
 * by the offset, rounded as export rounds it, or scaled about its zoom's pivot, the frame rectangle it may show in
 * (null: anywhere), an iris's circle and the cells of slats or a grid.
 */
export function shapedRect(shape: PartShape, rect: LayerRect, output: Size): ShapedPlace {
  let { width, height } = rect;
  let left = rect.left + Math.floor(shape.dx * output.width + 0.5);
  let top = rect.top + Math.floor(shape.dy * output.height + 0.5);
  if (shape.zoom) {
    // As export sizes and places a zoomed layer: its size rounded, its centre moved by `s * centre + shift`.
    const { s, tx, ty } = shape.zoom;
    width = Math.max(1, Math.floor(rect.width * s + 0.5));
    height = Math.max(1, Math.floor(rect.height * s + 0.5));
    left = Math.floor(s * (rect.left + rect.width / 2) + tx * output.width - width / 2 + 0.5);
    top = Math.floor(s * (rect.top + rect.height / 2) + ty * output.height - height / 2 + 0.5);
  }
  const cells = shapedCells(shape, output);
  const { circle: frameCircle } = shape;
  const circle = frameCircle
    ? {
        circle: {
          x: frameCircle.cx * output.width,
          y: frameCircle.cy * output.height,
          radius: frameCircle.r * circleReach(frameCircle, output.width, output.height),
          outside: shape.outside === true,
        },
      }
    : {};
  const place = { left, top, width, height, ...circle, ...(cells ? { cells } : {}) };
  if (!shape.clip) return { ...place, clip: null };
  const [x0, y0, x1, y1] = shape.clip;
  const clip = { left: x0 * output.width, top: y0 * output.height, width: (x1 - x0) * output.width, height: (y1 - y0) * output.height };
  return { ...place, clip };
}

/** The cells of `shape`'s slats or grid in an `output`-sized frame; undefined when it has neither. */
function shapedCells(shape: PartShape, output: Size): ShapedCells | undefined {
  const pixels = ([x0, y0, x1, y1]: FrameRect): LayerRect => ({ left: x0 * output.width, top: y0 * output.height, width: (x1 - x0) * output.width, height: (y1 - y0) * output.height });
  const outside = shape.outside === true;
  if (shape.slats) return { rects: slatRects(shape.slats).map(pixels), outside };
  if (!shape.grid) return undefined;
  const { count, r } = shape.grid;
  const rows = gridRows(count, output.width, output.height);
  const rects: LayerRect[] = [];
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < count; column++) {
      if (gridRank(column, row) < r * GRID_RANKS) rects.push(pixels([column / count, row / rows, (column + 1) / count, (row + 1) / rows]));
    }
  }
  return { rects, outside };
}

/** Render cache state of a generated clip as the preview needs it (daemon `clip.renders`). */
export type LayerRender =
  | { state: "ready"; file: string }
  | {
      state: "queued" | "rendering" | "failed" | "unavailable";
      progress: number;
      error: string | null;
      /** Cache key being rendered (null when unavailable): the live page of the clip is built for it (ADR 0010). */
      key: string | null;
    };

/** Sound of one media clip, program samples `[start, end)` at {@link PROGRAM_SAMPLE_RATE}. */
export interface AudioSpan {
  clip: string;
  start: number;
  end: number;
  /** Project-relative s16le sidecar, starting at source time 0. */
  sidecar: string;
  channels: number;
  /** Sidecar sample played at `start`. */
  in: number;
  /** Source samples per program sample. */
  speed: number;
  /** Linear gain from the clip's `audio.gain` dB. */
  gain: number;
  /** Gain keys and edge transitions (ADR 0018); absent: `gain` holds for every sample. */
  envelope?: AudioEnvelope;
}

/**
 * The preview's program: every video track not `hidden` as a layer, composited
 * bottom first with each clip's placement, and the sound of every unmuted media
 * clip on every unmuted track, mixed. A program track takes one layer per angle a
 * shot shows at most (one decoder each), its shots laid out by `shotLayers`,
 * and plays every angle's sound under every shot. Nested timelines are
 * flattened first. Timing and placement follow export exactly: clip edges
 * on the project frame grid, sample boundaries rounded from frames (program
 * sound, own or nested: `soundSamples`), layers placed by `layerRect`.
 */
export interface Program {
  fps: number;
  sampleRate: number;
  /** Project resolution: placement offsets are in its pixels. */
  resolution: Size;
  /** Length in frames: end of the last span. */
  frames: number;
  /**
   * One per video track, plus one above a track with a dissolve, and one per
   * angle slot of a program track, bottom first (layer 0 is the bottom picture track).
   * Each sorted, never overlapping; frames outside every span of every
   * layer are black.
   */
  layers: VideoSpan[][];
  /** Sorted by start; spans may overlap (they are mixed). */
  audio: AudioSpan[];
  /**
   * Table of every colour grade a span draws with, by {@link tableKey} (ADR 0031); absent when none does. The player sends
   * the engine only tables it has not had yet (`PreviewPlayer.setProgram`).
   */
  grades?: Record<string, GradeTable>;
  /**
   * The timeline's letterbox (ADR 0043), which `PreviewPanel` draws over every picture and under the captions; absent
   * when none; in a format other than the primary it is that format's own (`formatTimeline` swaps in the timeline's
   * `formats` override, ADR 0027 decision 14), absent without one.
   */
  letterbox?: Letterbox;
}

/** Options of {@link compileProgram}. */
export interface ProgramOptions {
  /** `frameshell.json` resolution. Default 1920x1080. */
  resolution?: Size;
  /** Nested timelines by clip `source` (`timelines/<id>.json`); absent ones show a placeholder. */
  nested?: ReadonlyMap<string, TimelineView>;
  /**
   * Render cache states of generated clips by clip id (`clip.renders`, with `format` for the format shown); absent ones
   * are not known yet.
   */
  renders?: ReadonlyMap<string, ClipRenderInfo>;
  /**
   * Ready bakes of clip audio effects by `bakeRef` of asset and chain (`audio.bakes`, ADR 0031): a clip with effects
   * plays its bake as its sidecar, the dry sidecar while the bake is absent.
   */
  bakes?: ReadonlyMap<string, BakedSound>;
  /**
   * Project-relative ready subject mattes by asset (`matte.status`, ADR 0032): a subject layer draws its plate's person
   * through them; one whose matte is absent shows a {@link PlaceholderReason} `matte` note instead.
   */
  mattes?: ReadonlyMap<string, string>;
  /**
   * The project format shown (ADR 0027, `formatOf`): in one that covers, footage and stills get the `cover` crop export
   * cuts (`formatCrop`). Generated clips are fitted from `renders`: those of the format, made at its size, fill it as
   * export's do. Absent: the primary.
   */
  format?: FormatLayout & Size;
  /**
   * Tables of the colour grade chains of the pictures by `gradeChainKey` (`useGradeTables`, ADR 0031), the ones export
   * applies. A graded clip whose table is absent (its LUT not read yet, or unreadable) is drawn ungraded.
   */
  grades?: ReadonlyMap<string, GradeTable>;
}

/** The ready entries of a `matte.status` list, by asset: {@link ProgramOptions.mattes}. */
export function readyMattes(mattes: readonly MatteStateInfo[]): Map<string, string> {
  return new Map(mattes.flatMap((matte) => (matte.state === "ready" && matte.matte !== null ? [[matte.asset, matte.matte] as const] : [])));
}

/** A ready audio effects bake: raw s16le in the sidecar's format and clock. */
export type BakedSound = NonNullable<AssetInfo["sidecar"]>;

/** The ready entries of an `audio.bakes` list, by `bakeRef` of asset and chain: {@link ProgramOptions.bakes}. */
export function readyBakes(bakes: readonly AudioBakeInfo[]): Map<string, BakedSound> {
  const ready = new Map<string, BakedSound>();
  for (const bake of bakes) {
    if (bake.state !== "ready" || bake.file === null) continue;
    ready.set(bakeRef(bake.asset, bake.effects), { path: bake.file, format: "s16le", sampleRate: bake.sampleRate, channels: bake.channels });
  }
  return ready;
}

/** Build the {@link Program} of `view`; `assets` by project-relative path. */
export function compileProgram(view: TimelineView, assets: ReadonlyMap<string, AssetInfo>, options: ProgramOptions = {}): Program {
  const { fps } = view;
  const rate = PROGRAM_SAMPLE_RATE;
  const frame = (seconds: number) => Math.round(seconds * fps);
  const sample = (frames: number) => Math.round((frames / fps) * rate);
  const layers: VideoSpan[][] = [];
  const audio: AudioSpan[] = [];
  const grades: Record<string, GradeTable> = {};
  let frames = 0;

  const resolution = options.resolution ?? DEFAULT_RESOLUTION;
  const resolve = nestedResolver(options.nested);
  const root = asTimeline(view, true);
  const flat = flattenTimeline(root, resolve, fps);
  const moved = movedProgramGroups(root, resolve);
  const context: TransitionContext = { fps, sourceDuration: (clip) => sourceSeconds(clip, assets, options.nested) };

  for (const track of flat.tracks) {
    if (track.kind === "subtitles") continue;
    if (track.kind === "program") {
      const shots = placeShots(track, frame);
      for (const { end } of shots) frames = Math.max(frames, end);
      const group = programGroup(flat, track);
      if (showsPicture(track) && (!group || moved.has(group.id))) {
        layers.push(shots.map(({ shot, start, end }) => ({ kind: "placeholder", clip: shot.id, start, end, reason: group ? "multicam" : "unavailable", type: shot.type })));
      } else if (showsPicture(track) && group) {
        layers.push(...angleSlots(shots, group, assets, fps, resolution));
      }
      if (group) audio.push(...shotAudio(shots, group, assets, rate));
      continue;
    }
    const placed: { clip: Clip; start: number; end: number }[] = [];
    for (const clip of track.clips) {
      const end = endOf(clip);
      if (end === null) continue; // Unknown length (missing nested timeline): nothing to place.
      const start = frame(clip.start);
      placed.push({ clip, start, end: Math.max(start + 1, frame(end)) });
    }
    placed.sort((a, b) => a.start - b.start);
    // A hand-edited file may overlap clips: the later clip wins from its start.
    for (let i = 1; i < placed.length; i++) placed[i - 1]!.end = Math.min(placed[i - 1]!.end, placed[i]!.start);
    const kept = placed.filter((p) => p.end > p.start);
    const edges = edgeTransitions(
      kept.map((p) => p.clip),
      context,
    );
    /** Each half of the dissolve clip `index` comes in by, seconds; 0 without one. */
    const dissolveHalf = (index: number) => {
      const own = kept[index] && edges.get(kept[index].clip.id);
      return own?.mode === "dissolve" ? own.dissolve : 0;
    };

    if (track.kind === "video" && showsPicture(track)) {
      const bottom = layers.length === 0;
      const pictures = kept.map(({ clip, start, end }) => {
        const info = "asset" in clip ? assets.get(clip.asset) : undefined;
        const picture = subjectOf(clip) ? subjectPicture(clip, info, start, end, fps, options.mattes) : pictureOf(clip, info, start, end, fps, options.renders);
        // Nothing is below the bottom track to blur, as in export.
        const glass = bottom || subjectOf(clip) ? null : backdropOf(clip);
        const glazed = glass && picture?.kind === "generated" ? { ...picture, glass } : picture;
        const graded = finished(gradedPicture(glazed, clip, options.grades, grades), clip);
        // Nothing is below the bottom track to mix with, and the person in front of a track behind them shows as filmed, as in export.
        const blend = bottom || subjectOf(clip) ? null : blendOf(clip);
        const mixed = blend && (graded?.kind === "media" || graded?.kind === "still" || graded?.kind === "generated") ? { ...graded, blend } : graded;
        return options.format ? covered(mixed, clip, info, bottom, options.format) : mixed;
      });
      // A subject carries its plate clip's dissolve and shape, as export draws it.
      const plate = kept.map(({ clip }) => subjectOf(clip)?.plate).find((id) => id !== undefined);
      const own = pictureLayers(kept, pictures, edges, context, bottom ? "bottom" : "upper");
      layers.push(...(plate === undefined ? own : own.map((layer) => inSubjectWindows(layer, kept, frame))));
    }

    /** Last sound span of this track and whether it is program sound, for {@link continuesSpan}. */
    let last: { span: AudioSpan; exact: boolean } | null = null;
    kept.forEach(({ clip, start, end }, index) => {
      frames = Math.max(frames, end);
      const info = "asset" in clip ? assets.get(clip.asset) : undefined;
      if (!("asset" in clip) || clip.audio?.muted === true || !info?.sidecar) return;
      const effects = audioEffectsOf(clip);
      const sidecar = (effects && options.bakes?.get(bakeRef(clip.asset, effects))) || info.sidecar;
      const cursor = last?.span.end ?? 0;
      if (isProgramSound(clip)) {
        // Nested program sound, as export places it: exact samples, after the track's previous sound, until the next clip starts.
        const next = kept[index + 1];
        const until = next ? (isProgramSound(next.clip) ? Math.round(next.clip.start * rate) : sample(next.start)) : Number.POSITIVE_INFINITY;
        const span = exactSpan(clip, sidecar, rate, cursor, until);
        if (span.end <= span.start) return;
        if (last?.exact && continuesSpan(last.span, span)) {
          last.span.end = span.end;
          return;
        }
        audio.push(span);
        last = { span, exact: true };
        return;
      }
      // Never before the track's previous sound ends, as in export, except into the handle of a crossfade (ADR 0018).
      const speed = clip.speed ?? 1;
      const planned = sample(start);
      const head = Math.round(dissolveHalf(index) * fps);
      const next = kept[index + 1];
      const tail = next ? Math.round(dissolveHalf(index + 1) * fps) : 0;
      const first = head > 0 ? sample(start - head) : Math.max(cursor, planned);
      const until = sample(tail > 0 ? next!.start + tail : end);
      if (until <= first) return;
      const weights = edgeWeightsOf(clip, edges.get(clip.id), dissolveHalf(index), next && tail > 0 ? { at: next.clip.start, half: dissolveHalf(index + 1) } : undefined, context);
      const envelope = envelopeOf(clip, weights, rate, audioFades(clip.audio, planned, sample(end), rate, { in: head > 0, out: tail > 0 }));
      const span: AudioSpan = {
        clip: clip.id,
        start: first,
        end: until,
        sidecar: sidecar.path,
        channels: sidecar.channels,
        in: Math.round((frame(clip.in) / fps) * sidecar.sampleRate) + Math.round(((first - planned) / rate) * speed * sidecar.sampleRate),
        speed,
        gain: gainOf(clip),
        ...(envelope ? { envelope } : {}),
      };
      audio.push(span);
      last = { span, exact: false };
    });
  }
  audio.sort((a, b) => a.start - b.start);
  return {
    fps,
    sampleRate: rate,
    resolution,
    frames,
    layers: withSharedFrames(layers),
    audio,
    ...(Object.keys(grades).length > 0 ? { grades } : {}),
    ...(view.letterbox ? { letterbox: view.letterbox } : {}),
  };
}

/** A placeholder span. */
export type PlaceholderSpan = Extract<VideoSpan, { kind: "placeholder" }>;

/** Placeholders showing at a frame, by where the preview draws them. */
export interface PlaceholdersAt {
  /** The base layer's, over the whole frame; null when layer 0 has none or it stands in for a shot's angle. */
  base: PlaceholderSpan | null;
  /** Angles of a shot with no picture yet, each in its own tile (project pixels). */
  tiles: { span: PlaceholderSpan; layer: number; tile: LayerRect }[];
  /** Upper layers' placeholders, listed small over the picture. */
  notes: { span: PlaceholderSpan; layer: number }[];
}

/**
 * Where the placeholders at program frame `frame` show in an `output`-sized
 * frame (default the project's): a shot's angle never covers the frame, only its tile.
 */
export function placeholdersAt(program: Program, frame: number, output: Size = program.resolution): PlaceholdersAt {
  const found: PlaceholdersAt = { base: null, tiles: [], notes: [] };
  program.layers.forEach((_, layer) => {
    const span = programAt(program, frame, layer);
    if (span?.kind !== "placeholder") return;
    if (span.angle) {
      const shown = angleLayer({ angle: span.angle.id, layout: span.angle.layout }, output);
      if (shown) found.tiles.push({ span, layer, tile: shown.tile });
    } else if (layer === 0) found.base = span;
    else found.notes.push({ span, layer });
  });
  return found;
}

/**
 * The program's letterbox bars (ADR 0043) on a frame of `output` pixels, as fractions of it for the panel's overlay:
 * the pixels export paints with `drawbox` (`letterboxBars`). Empty when the program has no letterbox.
 */
export function letterboxOverlay(program: Program, output: Size): { left: number; top: number; width: number; height: number }[] {
  if (!program.letterbox) return [];
  return letterboxBars(output, program.letterbox.aspect).map((bar) => ({
    left: bar.left / output.width,
    top: bar.top / output.height,
    width: bar.width / output.width,
    height: bar.height / output.height,
  }));
}

/** Span of `layer` (0 = base) at program frame `frame`; null in gaps, past the end and for a missing layer. */
export function programAt(program: Program, frame: number, layer = 0): VideoSpan | null {
  return spanAt(program.layers[layer] ?? [], frame);
}

function spanAt(spans: readonly VideoSpan[], frame: number): VideoSpan | null {
  let lo = 0;
  let hi = spans.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (spans[mid]!.end <= frame) lo = mid + 1;
    else hi = mid;
  }
  const span = spans[lo];
  return span && span.start <= frame ? span : null;
}

/**
 * First program frame at or after `from` whose picture on `layer` differs
 * between `a` and `b` (a layer one of them lacks is empty); Infinity when
 * none does. Frames showing the same source frame of the same proxy, the
 * same image or the same placeholder are equal, wherever they are placed:
 * a placement change needs a redraw, not a new decode.
 */
export function firstVideoDifference(a: Program, b: Program, from: number, layer = 0): number {
  const x = a.layers[layer] ?? [];
  const y = b.layers[layer] ?? [];
  const end = Math.max(a.frames, b.frames);
  for (let frame = Math.max(0, from); frame < end; ) {
    const p = spanAt(x, frame);
    const q = spanAt(y, frame);
    if (!samePicture(p, q)) return frame;
    frame = Math.min(p?.end ?? nextStart(x, frame, end), q?.end ?? nextStart(y, frame, end));
  }
  return Infinity;
}

/**
 * First program sample at or after `from` whose sound may differ between
 * `a` and `b`; Infinity when none does. A span whose only change is its end
 * differs from its fade-out on ({@link EDGE_FADE_SAMPLES}).
 */
export function firstAudioDifference(a: Program, b: Program, from: number): number {
  const envelope = (s: AudioSpan) => (s.envelope ? JSON.stringify(s.envelope) : "");
  const key = (s: AudioSpan) => `${s.start}|${s.end}|${s.sidecar}|${s.channels}|${s.in}|${s.speed}|${s.gain}|${envelope(s)}`;
  const head = (s: AudioSpan) => `${s.start}|${s.sidecar}|${s.channels}|${s.in}|${s.speed}|${s.gain}|${envelope(s)}`;
  const inB = new Set(b.audio.map(key));
  const inA = new Set(a.audio.map(key));
  const onlyA = a.audio.filter((s) => !inB.has(key(s)));
  const onlyB = b.audio.filter((s) => !inA.has(key(s)));
  let first = Infinity;
  for (const s of onlyA) {
    const twin = onlyB.find((t) => head(t) === head(s));
    first = Math.min(first, twin ? Math.min(s.end, twin.end) - EDGE_FADE_SAMPLES : s.start);
  }
  for (const t of onlyB) if (!onlyA.some((s) => head(s) === head(t))) first = Math.min(first, t.start);
  return first === Infinity ? Infinity : Math.max(from, first, 0);
}

function nextStart(spans: readonly VideoSpan[], frame: number, end: number): number {
  const next = spans.find((span) => span.start > frame);
  return next ? next.start : Math.max(end, frame + 1);
}

function samePicture(x: VideoSpan | null, y: VideoSpan | null): boolean {
  if (!x || !y) return x === y;
  if ((x.kind === "media" || x.kind === "angle") && x.kind === y.kind) {
    const matte = (span: VideoSpan) => (span.kind === "media" ? span.matte : undefined);
    // A subject that draws another layer's frame decodes only its matte: changing that is a new decode.
    const shared = (span: VideoSpan) => span.kind === "media" && span.sharesLayer !== undefined;
    return (
      x.proxy === y.proxy &&
      matte(x) === matte(y) &&
      shared(x) === shared(y) &&
      x.speed === y.speed &&
      x.in - x.start * x.speed === y.in - y.start * y.speed
    );
  }
  if (x.kind === "still" && y.kind === "still") return x.image === y.image && x.version === y.version;
  if (x.kind === "generated" && y.kind === "generated") {
    // Not ready yet: nothing drawn either way. Ready: the same file shows the same frames.
    const file = (s: typeof x) => (s.render?.state === "ready" ? s.render.file : null);
    if (file(x) !== file(y)) return false;
    if (file(x) === null) return x.clip === y.clip;
    if (x.hold || y.hold) return x.hold === y.hold && x.in === y.in;
    return x.in - x.start === y.in - y.start;
  }
  return x.kind === "placeholder" && y.kind === "placeholder" && x.reason === y.reason && x.clip === y.clip;
}

/**
 * `view` as a timeline file with its nested timelines flattened (SPEC §3.5
 * step 1), as export resolves it; `nested` = views by clip `source`, absent
 * ones stay unresolved.
 */
export function flattenView(view: TimelineView, nested?: ReadonlyMap<string, TimelineView>): Timeline {
  return flattenTimeline(asTimeline(view, true), nestedResolver(nested));
}

function nestedResolver(nested: ReadonlyMap<string, TimelineView> | undefined): NestedTimelines {
  return (source) => {
    const found = nested?.get(source);
    return found ? asTimeline(found, false) : null;
  };
}

/**
 * `view` as a timeline file for {@link flattenTimeline}: clips as stored.
 * The root keeps its derived `end` (the only length an unreadable nested
 * clip has); nested views drop it, their times move.
 */
function asTimeline(view: TimelineView, root: boolean): Timeline {
  const tracks = view.tracks.map((track): Track => {
    if (track.kind === "subtitles") {
      return {
        id: track.id,
        kind: "subtitles",
        follows: track.follows ?? "",
        ...(track.style ? { style: track.style } : {}),
        ...(track.phrases ? { phrases: track.phrases } : {}),
        ...(track.gaps ? { gaps: track.gaps } : {}),
      };
    }
    const clips = track.clips.map((clip) => {
      if (root) return clip as unknown as Clip;
      const { end: _end, ...stored } = clip;
      return stored as unknown as Clip;
    });
    const state = { ...(track.muted ? { muted: true } : {}), ...(track.hidden ? { hidden: true } : {}) };
    if (track.kind === "program") return { id: track.id, kind: "program", ...state, group: track.group ?? "", clips: clips as unknown as ProgramTrack["clips"] };
    // `behind` (ADR 0032) adds the plate's subject layer when the timeline is flattened.
    const behind = track.kind === "video" && track.behind !== undefined ? { behind: track.behind } : {};
    return { id: track.id, kind: track.kind, ...state, ...behind, clips };
  });
  return { schemaVersion: 1, id: view.timeline, revision: view.revision, tracks, ...(view.groups ? { groups: view.groups } : {}) };
}

/** One angle of a multicam shot in the preview. */
export type AngleSpan = Extract<VideoSpan, { kind: "angle" }>;

/**
 * Where the angle of `span` shows in an `output`-sized frame, and which of
 * its source pixels fill it at timeline second `seconds` (`shotLayers`, as
 * export lays shots out: a reframed angle's cut moves over time; default the
 * shot's start); null when its shot does not show that angle.
 */
export function angleLayer(span: Pick<AngleSpan, "angle" | "layout">, output: Size, seconds = span.layout.shot.start): AngleLayer | null {
  const { shot, group, sizes } = span.layout;
  const size = (asset: string) => sizes[asset] ?? output;
  const layer = shotLayers(shot, group, output, size, shotGroupTime(shot, seconds)).find((candidate) => candidate.angle === span.angle);
  return layer ? { tile: layer.tile, crop: layer.crop, source: size(layer.asset), backdrop: layer.backdrop } : null;
}

/** A shot as the preview plays it: program frames `[start, end)`. */
interface PlacedShot {
  /** `out` cut where an overlapping later shot starts. */
  shot: ShotClip;
  start: number;
  end: number;
}

/** Shots of `track` in program frames, sorted; an overlapping later shot (a hand-edited file) wins from its start. */
function placeShots(track: ProgramTrack, frame: (seconds: number) => number): PlacedShot[] {
  const placed = track.clips
    .map((shot): PlacedShot => {
      const start = frame(shot.start);
      return { shot, start, end: Math.max(start + 1, frame(shot.start + shot.out - shot.in)) };
    })
    .sort((a, b) => a.start - b.start);
  for (let i = 1; i < placed.length; i++) {
    const previous = placed[i - 1]!;
    const next = placed[i]!;
    if (previous.end <= next.start) continue;
    previous.end = next.start;
    previous.shot = { ...previous.shot, out: Math.min(previous.shot.out, previous.shot.in + (next.shot.start - previous.shot.start)) };
  }
  return placed.filter((p) => p.end > p.start);
}

/**
 * Picture layers of a program track: one per angle slot, as many as the most
 * angles one shot shows (at least one). An angle keeps its slot from shot to
 * shot while it is shown, so a layout change goes on decoding it with no
 * restart; a newly shown angle takes a slot the previous shot left free.
 */
function angleSlots(shots: readonly PlacedShot[], group: MulticamGroup, assets: ReadonlyMap<string, AssetInfo>, fps: number, resolution: Size): VideoSpan[][] {
  const sizes: Record<string, Size> = {};
  for (const angle of group.angles) {
    const video = assets.get(angle.asset)?.media?.video;
    sizes[angle.asset] = video ? { width: video.width, height: video.height } : resolution;
  }
  const slots: VideoSpan[][] = [[]];
  let held: (string | null)[] = [];
  for (const placed of shots) {
    const shown = placed.shot.angles.filter((id) => group.angles.some((angle) => angle.id === id));
    const next = held.map((id) => (id !== null && shown.includes(id) ? id : null));
    for (const id of shown) {
      if (next.includes(id)) continue;
      const free = next.indexOf(null);
      if (free >= 0) next[free] = id;
      else next.push(id);
    }
    // Slots paint bottom first: a pip inset (second angle) must sit above its screen (first angle).
    if (placed.shot.shot === "pip") {
      const [screen, inset] = [next.indexOf(shown[0] ?? ""), next.indexOf(shown[1] ?? "")];
      if (screen > inset && inset >= 0) [next[screen], next[inset]] = [next[inset]!, next[screen]!];
    }
    held = next;
    while (slots.length < next.length) slots.push([]);
    const layout: ShotFrame = { shot: placed.shot, group, sizes };
    next.forEach((id, slot) => {
      const angle = id === null ? undefined : group.angles.find((candidate) => candidate.id === id);
      const span = angle ? angleSpan(placed, angle, layout, assets.get(angle.asset), fps) : null;
      if (span) slots[slot]!.push(span);
    });
  }
  return slots;
}

/** The picture of `angle` under `placed`: its proxy, a placeholder while it has none, null for no picture. */
function angleSpan(placed: PlacedShot, angle: Angle, layout: ShotFrame, info: AssetInfo | undefined, fps: number): VideoSpan | null {
  const { shot, start, end } = placed;
  const placeholder = (reason: PlaceholderReason): VideoSpan => ({ kind: "placeholder", clip: shot.id, start, end, reason, type: shot.type, angle: { id: angle.id, layout } });
  if (!info || info.media?.video?.still) return placeholder("unavailable");
  if (!info.proxy) {
    if (info.state === "pending" || info.state === "processing") return placeholder("ingest");
    return info.state === "ready" && info.media && !info.media.video ? null : placeholder("unavailable");
  }
  // Source time = group time - offset. An asset that starts after the shot shows from its time 0 on.
  let first = start;
  let sourceIn = Math.round((shot.in - angle.offset) * fps);
  if (sourceIn < 0) {
    first = start - sourceIn;
    sourceIn = 0;
  }
  if (first >= end) return null;
  return { kind: "angle", clip: shot.id, start: first, end, proxy: info.proxy, in: sourceIn, speed: 1, angle: angle.id, layout };
}

/**
 * Sound of a program track: every angle's `shotSound` under each shot, in
 * exact samples rather than frames, so the mics of one room stay aligned with
 * each other. An angle's sound that runs on unbroken across a shot change
 * stays one span: the mixer fades span edges, and shots switch pictures only.
 */
function shotAudio(shots: readonly PlacedShot[], group: MulticamGroup, assets: ReadonlyMap<string, AssetInfo>, rate: number): AudioSpan[] {
  const spans: AudioSpan[] = [];
  const last = new Map<string, AudioSpan>();
  for (const { shot } of shots) {
    for (const clip of shotSound(shot, group)) {
      const sidecar = assets.get(clip.asset)?.sidecar;
      if (clip.audio?.muted === true || !sidecar) continue;
      const span = exactSpan(clip, sidecar, rate);
      if (span.end <= span.start) continue;
      // `shotSound` names its clips `<shot>/<angle>`.
      const angle = clip.id.slice(shot.id.length + 1);
      const previous = last.get(angle);
      if (previous !== undefined && continuesSpan(previous, span)) {
        previous.end = span.end;
        continue;
      }
      spans.push(span);
      last.set(angle, span);
    }
  }
  return spans;
}

/** A clip of one track in program frames `[start, end)`. */
interface PlacedClip {
  clip: Clip;
  start: number;
  end: number;
}

/**
 * Picture layers of one video track: its spans, plus a second layer just
 * above when a clip comes in by a dissolve (ADR 0018 decision 10). The
 * incoming clip's first half of frames, from its handle before the cut,
 * plays on that layer (its own decoder, primed by read-ahead) while the
 * outgoing clip plays on past its end into its handle on the main layer.
 */
function pictureLayers(
  kept: readonly PlacedClip[],
  pictures: readonly (PlacedSpan | PlaceholderSpan | null)[],
  edges: ReadonlyMap<string, ClipEdges>,
  context: TransitionContext,
  track: SpanMotion["track"],
): VideoSpan[][] {
  const { fps } = context;
  // Only a picture can dissolve in: a clip still ingesting (placeholder) or with no picture cuts.
  const halves = kept.map(({ clip }, i) => {
    const own = edges.get(clip.id);
    const picture = pictures[i];
    return own?.mode === "dissolve" && picture && picture.kind !== "placeholder" ? own.dissolve : 0;
  });
  const main: VideoSpan[] = [];
  const slot: VideoSpan[] = [];
  // Shapes play on every video track and on subjects (ADR 0030), as export draws them.
  const shapeOf = (clip: Clip) => (clip.shape ? { shape: clip.shape } : {});
  kept.forEach(({ clip }, i) => {
    const picture = pictures[i];
    if (!picture) return;
    const next = kept[i + 1];
    const outHalf = next ? halves[i + 1]! : 0;
    const out = outHalf > 0 ? { at: next!.clip.start, half: outHalf, ...shapeOf(next!.clip) } : undefined;
    const weights = edgeWeightsOf(clip, edges.get(clip.id), halves[i]!, out, context, shapeOf(clip).shape, true);
    let span = picture.kind === "placeholder" ? picture : withMotion(picture, clip, weights, track);
    const head = Math.round(halves[i]! * fps);
    if (head > 0 && span.kind !== "placeholder") {
      slot.push(...headPieces(span, head));
      span = shifted(span, head);
    }
    const tail = outHalf > 0 ? next!.start + Math.round(outHalf * fps) : span.end;
    if (span.kind === "generated" && tail > span.end) {
      // The render is clip-length: its last frame holds (ADR 0018 decision 5).
      if (span.end > span.start) main.push(span);
      main.push({ ...span, start: span.end, end: tail, in: span.in + (span.end - span.start) - 1, hold: true });
      return;
    }
    if (tail > span.end) span = { ...span, end: tail };
    if (span.end > span.start) main.push(span);
  });
  return slot.length > 0 ? [main, slot] : [main];
}

/**
 * `spans` of a subject layer (ADR 0032) cut to the program frames each clip's `SubjectMark.windows` cover, as export
 * cuts them: the person is drawn again only while a track behind the plate shows a clip.
 */
function inSubjectWindows(spans: readonly VideoSpan[], kept: readonly PlacedClip[], frame: (seconds: number) => number): VideoSpan[] {
  const windows = new Map(
    kept.map(({ clip }) => {
      const speed = "speed" in clip ? (clip.speed ?? 1) : 1;
      const clipIn = "in" in clip && typeof clip.in === "number" ? clip.in : 0;
      const at = (source: number) => frame(clip.start + (source - clipIn) / speed);
      return [clip.id, (subjectOf(clip)?.windows ?? []).map(([a, b]) => [at(a), at(b)] as const)] as const;
    }),
  );
  return spans.flatMap((span) =>
    (windows.get(span.clip) ?? []).flatMap(([a, b]): VideoSpan[] => {
      const start = Math.max(span.start, a);
      const end = Math.min(span.end, b);
      if (end <= start) return [];
      return [span.kind === "media" ? { ...span, start, end, in: span.in + (start - span.start) * span.speed } : { ...span, start, end }];
    }),
  );
}

/** Spans of the frames `span` plays before its start and first `head` frames: the incoming side of a dissolve. */
function headPieces(span: PlacedSpan, head: number): VideoSpan[] {
  const piece = { start: span.start - head, end: span.start + head };
  if (span.kind === "media") return [{ ...span, ...piece, in: span.in - head * span.speed }];
  if (span.kind === "still") return [{ ...span, ...piece }];
  // A render starts at the clip's first frame: that frame holds before it (ADR 0018 decision 5).
  return [
    { ...span, start: piece.start, end: span.start, hold: true },
    { ...span, start: span.start, end: piece.end },
  ];
}

/** `span` from `head` frames after its start on. */
function shifted(span: PlacedSpan, head: number): PlacedSpan {
  const start = span.start + head;
  if (span.kind === "media") return { ...span, start, in: span.in + head * span.speed };
  if (span.kind === "generated") return { ...span, start, in: span.in + head };
  return { ...span, start };
}

/** `picture` with the {@link SpanMotion} of `clip`'s picture keys and edge transitions; as is without either. */
function withMotion(picture: PlacedSpan, clip: Clip, weights: EdgeWeights, track: SpanMotion["track"]): PlacedSpan {
  const keyed = hasPictureKeys(clip);
  if (!keyed && !hasEdges(weights)) return picture;
  return { ...picture, motion: { ...weights, track, ...(keyed ? { keyed: clip } : {}) } };
}

/** The {@link AudioEnvelope} of `clip`'s sound: its `gain` keys, edge transitions and audio `fades`; null without any. */
function envelopeOf(clip: Clip, weights: EdgeWeights, rate: number, fades: AudioFades | null = null): AudioEnvelope | null {
  const keyed = isKeyed(clip, "gain");
  if (!keyed && !hasEdges(weights) && !fades) return null;
  return { ...weights, ...(keyed ? { keyed: clip } : {}), ...(fades ? { fades } : {}), rate };
}

/**
 * The {@link EdgeWeights} of `clip` from its effective edges, the dissolve it comes in by (shaped by `shape`) and the
 * one it goes out by. `picture`: a nested clip's shaped dissolve moves or cuts it instead of fading it in.
 */
function edgeWeightsOf(
  clip: Clip,
  own: ClipEdges | undefined,
  inHalf: number,
  out: SpanDissolve | undefined,
  context: TransitionContext,
  shape?: TransitionShape,
  picture = false,
): EdgeWeights {
  const hosts = hostFades(clip, picture);
  const host = picture ? hostShapes(clip)[0] : undefined;
  return {
    start: clip.start,
    end: clip.start + clipLength(clip, context),
    fadeIn: own?.fadeIn ?? 0,
    fadeOut: own?.fadeOut ?? 0,
    ...(inHalf > 0 ? { dissolveIn: { at: clip.start, half: inHalf, ...(shape ? { shape } : {}) } } : {}),
    ...(out ? { dissolveOut: out } : {}),
    ...(hosts.length > 0 ? { hosts } : {}),
    ...(host ? { hostShape: host } : {}),
  };
}

function hasEdges(weights: EdgeWeights): boolean {
  return (
    weights.fadeIn > 0 ||
    weights.fadeOut > 0 ||
    weights.dissolveIn !== undefined ||
    weights.dissolveOut !== undefined ||
    weights.hosts !== undefined ||
    weights.hostShape !== undefined
  );
}

/**
 * Seconds of material `clip` draws from, for its handles: the asset's duration, unlimited for a still, a nested
 * timeline's duration (from `nested`, views by `source`); unknown otherwise.
 */
export function sourceSeconds(clip: Clip, assets: ReadonlyMap<string, AssetInfo>, nested?: ReadonlyMap<string, TimelineView>): number | undefined {
  if (clip.type === "timeline") return "source" in clip && clip.source ? (nested?.get(clip.source)?.duration ?? undefined) : undefined;
  if (!("asset" in clip)) return undefined;
  const media = assets.get(clip.asset)?.media;
  if (media?.video?.still) return Number.POSITIVE_INFINITY;
  return media?.duration ?? undefined;
}

/** Linear gain of the clip's `audio.gain` dB, plus the nested clips' it plays inside (`staticGain`). */
function gainOf(clip: Clip): number {
  return 10 ** (staticGain(clip) / 20);
}

/**
 * Program sound `clip` (own or nested, `isProgramSound`) at exact samples
 * ({@link soundSamples}), started no earlier than `from` and ended by `until`.
 */
function exactSpan(clip: MediaClip, sidecar: NonNullable<AssetInfo["sidecar"]>, rate: number, from = 0, until = Number.POSITIVE_INFINITY): AudioSpan {
  const samples = soundSamples(clip, rate, sidecar.sampleRate);
  const start = Math.max(samples.start, from);
  return {
    clip: clip.id,
    start,
    end: Math.min(samples.end, until),
    sidecar: sidecar.path,
    channels: sidecar.channels,
    in: samples.in + Math.round(((start - samples.start) / rate) * sidecar.sampleRate),
    speed: 1,
    gain: gainOf(clip),
  };
}

/** True when `span` plays on unbroken from `previous` (same file and gain, no gap, no jump): one span, no edge fade. */
function continuesSpan(previous: AudioSpan, span: AudioSpan): boolean {
  return (
    previous.sidecar === span.sidecar &&
    previous.gain === span.gain &&
    Math.abs(span.start - previous.end) <= 1 &&
    Math.abs(span.in - (previous.in + (span.start - previous.start))) <= 1
  );
}

/** Timeline seconds just after the clip's last frame; null when unknown (unreadable nested timeline). */
function endOf(clip: Clip): number | null {
  if ("asset" in clip) return clip.start + (clip.out - clip.in) / (clip.speed ?? 1);
  if (clip.duration !== undefined) return clip.start + clip.duration;
  const derived = (clip as { end?: unknown }).end;
  return typeof derived === "number" ? derived : null;
}

function pictureOf(
  clip: Clip,
  info: AssetInfo | undefined,
  start: number,
  end: number,
  fps: number,
  renders: ReadonlyMap<string, ClipRenderInfo> | undefined,
): PlacedSpan | PlaceholderSpan | null {
  const placeholder = (reason: PlaceholderReason): PlaceholderSpan => ({ kind: "placeholder", clip: clip.id, start, end, reason, type: clip.type });
  if (clip.type !== "media" && clip.type !== "timeline") return generatedOf(clip, start, end, fps, renders?.get(clip.id));
  if (!("asset" in clip)) return placeholder("timeline");
  if (!info) return placeholder("unavailable");
  const video = info.media?.video;
  const placement = fixedPlacement(clip);
  const size = video ? { width: video.width, height: video.height } : null;
  const turned = pictureCut(clip);
  const cut = turned ? { cut: turned } : {};
  if (video?.still && size) return { kind: "still", clip: clip.id, start, end, image: clip.asset, version: info.hash ?? "", size, placement, ...cut };
  if (info.proxy) {
    return { kind: "media", clip: clip.id, start, end, proxy: info.proxy, in: Math.round(clip.in * fps), speed: clip.speed ?? 1, size, placement, ...cut };
  }
  if (info.state === "pending" || info.state === "processing") return placeholder("ingest");
  if (info.state === "ready" && info.media && !info.media.video) return null; // Audio only: black picture, as in export.
  return placeholder("unavailable");
}

/**
 * Picture of a subject clip (ADR 0032): its plate clip's proxy drawn through the asset's matte; a `matte` note while the
 * matte is not ready. Null where export draws no subject either: no proxy (the plate shows its own placeholder), a still,
 * audio only. A proxy with its own alpha (VP9 WebM) has no subject in the preview yet: a `matteAlpha` note.
 */
function subjectPicture(
  clip: Clip,
  info: AssetInfo | undefined,
  start: number,
  end: number,
  fps: number,
  mattes: ReadonlyMap<string, string> | undefined,
): PlacedSpan | PlaceholderSpan | null {
  if (!("asset" in clip) || !info?.proxy || !info.media?.video || info.media.video.still) return null;
  if (info.proxy.endsWith(".webm")) return { kind: "placeholder", clip: clip.id, start, end, reason: "matteAlpha", type: clip.type };
  const matte = mattes?.get(clip.asset);
  if (matte === undefined) return { kind: "placeholder", clip: clip.id, start, end, reason: "matte", type: clip.type };
  const picture = pictureOf(clip, info, start, end, fps, undefined);
  return picture?.kind === "media" ? { ...picture, matte } : null;
}

/**
 * True when the subject span `subject` (ADR 0032) can draw the frame `plate`'s layer decodes instead of decoding the
 * proxy itself: `plate` is the same clip's picture without a matte, from the same proxy at the same speed, and shows the
 * same source frame on every frame of `subject`. Grade, placement, shape and opacity stay per layer, so they never
 * matter; anything else (another clip, `in` or speed, a span that starts later or ends sooner) does not share.
 */
export function sharesPlateFrame(subject: VideoSpan, plate: VideoSpan): boolean {
  return (
    subject.kind === "media" &&
    subject.matte !== undefined &&
    plate.kind === "media" &&
    plate.matte === undefined &&
    plate.clip === subject.clip &&
    plate.proxy === subject.proxy &&
    plate.speed === subject.speed &&
    plate.start <= subject.start &&
    subject.end <= plate.end &&
    sameSourceFrames(subject, plate, subject.start, subject.end)
  );
}

/** `layers` with each subject span that {@link sharesPlateFrame} with a span of a lower layer pointed at that layer. */
function withSharedFrames(layers: VideoSpan[][]): VideoSpan[][] {
  return layers.map((spans, index) =>
    spans.map((span) => {
      if (span.kind !== "media" || span.matte === undefined) return span;
      for (let lower = 0; lower < index; lower++) {
        const plate = spanAt(layers[lower]!, span.start);
        if (plate && sharesPlateFrame(span, plate)) return { ...span, sharesLayer: lower };
      }
      return span;
    }),
  );
}

/**
 * `picture` with the key of the table of `clip`'s grade chain (its own grade, then its nested hosts', `gradeChainOf`)
 * when `tables` holds it, which is added to `used`; as given for other pictures, clips without a grade, and a table
 * not ready (drawn ungraded meanwhile). Media, stills and generated renders, as export grades them.
 */
function gradedPicture(
  picture: PlacedSpan | PlaceholderSpan | null,
  clip: Clip,
  tables: ReadonlyMap<string, GradeTable> | undefined,
  used: Record<string, GradeTable>,
): PlacedSpan | PlaceholderSpan | null {
  if (picture?.kind !== "media" && picture?.kind !== "still" && picture?.kind !== "generated") return picture;
  const chain = gradeChainOf(clip);
  const table = chain ? tables?.get(gradeChainKey(chain)) : undefined;
  if (!chain || !table) return picture;
  const key = tableKey(gradeChainKey(chain), table);
  used[key] = table;
  return { ...picture, grade: key };
}

/**
 * `picture` with `clip`'s chroma key (ADR 0057), vignette and grain (ADR 0043), as export draws them: media, stills and
 * generated renders (which take no key); others as given.
 */
function finished(picture: PlacedSpan | PlaceholderSpan | null, clip: Clip): PlacedSpan | PlaceholderSpan | null {
  if (picture?.kind !== "media" && picture?.kind !== "still" && picture?.kind !== "generated") return picture;
  const vignette = vignetteOf(clip);
  const grain = grainOf(clip);
  const chromaKey = picture.kind === "generated" ? null : chromaKeyOf(clip);
  return vignette || grain || chromaKey ? { ...picture, ...(chromaKey ? { chromaKey } : {}), ...(vignette ? { vignette } : {}), ...(grain ? { grain } : {}) } : picture;
}

const tableSerials = new WeakMap<GradeTable, number>();
let lastTableSerial = 0;

/**
 * Key of `table`, the table of the grade whose `gradeKey` is `grade`: a new table object (its LUT file edited) gets a
 * new key, so the engine uploads it instead of keeping the old texture under the same `gradeKey`.
 */
export function tableKey(grade: string, table: GradeTable): string {
  let serial = tableSerials.get(table);
  if (serial === undefined) tableSerials.set(table, (serial = ++lastTableSerial));
  return `${grade}#${serial}`;
}

/**
 * `program` carrying only the grade tables whose key is not in `held` (the engine has them: a 65-point table is
 * 3.3 MB, too much to copy to the worker on every revision). Keys name one table each ({@link tableKey}).
 */
export function withNewTables(program: Program, held: ReadonlySet<string>): Program {
  const { grades, ...rest } = program;
  const fresh = Object.entries(grades ?? {}).filter(([key]) => !held.has(key));
  return fresh.length > 0 ? { ...rest, grades: Object.fromEntries(fresh) } : rest;
}

/** `program` with `clip`'s picture as filmed, its chroma key left out: what the person picks the screen's colour on. */
export function withoutChromaKey(program: Program, clip: string): Program {
  const plain = (span: VideoSpan): VideoSpan => {
    if ((span.kind !== "media" && span.kind !== "still") || span.clip !== clip || !span.chromaKey) return span;
    const { chromaKey: _, ...rest } = span;
    return rest;
  };
  return { ...program, layers: program.layers.map((layer) => layer.map(plain)) };
}

/** `picture` with the source pixels it keeps to cover `format`'s frame, as export cuts them (`formatCrop`). */
function covered(picture: PlacedSpan | PlaceholderSpan | null, clip: Clip, info: AssetInfo | undefined, base: boolean, format: FormatLayout & Size) {
  if (picture?.kind !== "media" && picture?.kind !== "still") return picture;
  const crop = formatCrop(format, clip, { size: picture.size, generated: false, alpha: info?.media?.video?.alpha === true, base }, format);
  return crop ? { ...picture, cover: crop } : picture;
}

function generatedOf(clip: Clip, start: number, end: number, fps: number, info: ClipRenderInfo | undefined): PlacedSpan {
  // A clip with motion blur plays its sharp draft until the blurred final is ready (ADR 0041 decision 11).
  const final = info?.final?.state === "ready" && info.final.file ? info.final : null;
  const ready = final ?? (info?.state === "ready" && info.file ? info : null);
  const render: LayerRender | null = ready
    ? { state: "ready", file: ready.file! }
    : info && info.state !== "ready"
      ? { state: info.state, progress: info.progress, error: info.error, key: info.key }
      : null;
  const size = ready && ready.width && ready.height ? { width: ready.width, height: ready.height } : null;
  const clipIn = "in" in clip && typeof clip.in === "number" ? clip.in : 0;
  return { kind: "generated", clip: clip.id, type: clip.type, start, end, in: Math.round(clipIn * fps), render, size, placement: fixedPlacement(clip) };
}
