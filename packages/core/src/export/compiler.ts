import { DEFAULT_FRAME_QUALITY, type EncoderName, ErrorCode, type FrameFormat, RpcError } from "@frameshell/protocol";
import {
  type AdapterClip,
  type Backdrop,
  type CaptionTokens,
  type Clip,
  type ClipEdges,
  type ClipTrack,
  type CropPath,
  type ExportPreset,
  type FormatLayout,
  type LayerRect,
  type MediaClip,
  type MulticamGroup,
  type PictureCut,
  type Placement,
  type ShotClip,
  type ResolvedSubtitleTrack,
  SUBTITLE_FONT,
  type Size,
  type Timeline,
  type Transcript,
  audioEffectsOf,
  audioFades,
  backdropLayer,
  backdropMatrix,
  backdropOf,
  bakeRef,
  gradeChainKey,
  gradeChainOf,
  type TransitionContext,
  type TransitionShape,
  clipHandles,
  edgeTransitions,
  fixedPlacement,
  formatCrop,
  croppedRect,
  hasPictureKeys,
  hostFades,
  hostShapes,
  isKeyed,
  isIdentityPlacement,
  isProgramSound,
  subjectOf,
  layerRect,
  type BlendMode,
  blendOf,
  chromaKeyId,
  chromaKeyOf,
  pictureCut,
  nestingOf,
  placementOf,
  programGroup,
  programSound,
  shotLayers,
  showsPicture,
  turnedSize,
  soundSamples,
  scaledCaptions,
  staticGain,
  subtitleTracks,
  withTrackMutes,
  type Letterbox,
  GRAIN_PERIOD,
  type ResolvedGrain,
  type ResolvedVignette,
  grainOf,
  grainPhase,
  grainPlate,
  letterboxBars,
  vignetteOf,
} from "@frameshell/schema";
import { tierFps, tierVideoArgs } from "../encoders/tiers.js";
import { GIF_MAX_FPS, GIF_MAX_FRAMES } from "./presets.js";
import { SIDECAR_CHANNELS, SIDECAR_SAMPLE_RATE, fpsRational } from "../media/recipe.js";
import { FrameGrid } from "../timeline/grid.js";
import {
  GAIN_FRAME_SAMPLES,
  type Ramp,
  fadeFilters,
  gainExpression,
  gainVolume,
  gridAlpha,
  irisAlpha,
  slatsAlpha,
  keyedOpacity,
  num,
  placementExpressions,
  shapeOffsets,
  shapeProgressExpression,
  wipeAlpha,
  zoomExpressions,
} from "./animation.js";
import { blendedOver } from "./blend.js";
import { assSubtitles } from "./ass.js";
import { truePeakCeiling } from "./true-peak.js";
import { vignettedPicture } from "./vignette.js";
import type { ChromaKeyFile } from "./chroma-key.js";
import { grainedPicture } from "./grain.js";
import { type CoverLayout, assCover } from "./cover.js";

/**
 * Export compiler (SPEC §3.5): timeline → render plan → ffmpeg argument
 * arrays. Pure: no I/O, no clock, no randomness, so plans are golden-tested.
 * Every step runs with the work directory as cwd; plan file names are
 * relative to it, sources and outputs are absolute.
 */

/** What the compiler needs to know about one asset. */
export interface ExportSource {
  /** Absolute path of the original asset (never the proxy: export uses full quality). */
  path: string;
  /** First video stream (`width`x`height` as probed); null for audio-only files. */
  video: { codec: string; still: boolean; width: number; height: number; alpha?: boolean } | null;
  /** True when the file has an audio stream. */
  audio: boolean;
  /** Seconds of material (probed); absent when unknown, then a clip has no handle after its `out` (ADR 0018). */
  duration?: number;
}

/** Cached render of a generated (adapter) clip, from the clip render cache (SPEC §6.5). */
export interface GeneratedSource {
  /** Absolute file: VP9 WebM with alpha, or an opaque render. */
  path: string;
  /** True: VP9 with `alpha_mode=1`, decoded with libvpx so alpha survives (ADR 0002). */
  hasAlpha: boolean;
  /** Rendered size in pixels. */
  width: number;
  height: number;
}

/** Subject matte of one asset (ADR 0032): a grayscale video on the proxy's frame grid, luma = alpha. */
export interface MatteSource {
  /** Absolute file. */
  path: string;
  /** Matte size in pixels (the proxy's); scaled to the source picture before it is applied. */
  width: number;
  height: number;
}

/** Inputs of {@link compileRender}. */
export interface RenderInput {
  timeline: Timeline;
  /** Project fps: the timeline frame grid. */
  fps: number;
  preset: ExportPreset;
  /** Integrated loudness target in LUFS. */
  loudness: number;
  /** Every asset the timeline's media clips name, keyed by project-relative path. */
  sources: ReadonlyMap<string, ExportSource>;
  /** Project resolution (`frameshell.json`): clip transform offsets are in its pixels. */
  resolution: Size;
  /**
   * Transcripts of the assets subtitle tracks follow, keyed by asset path.
   * An asset without one shows no subtitles (and a warning when it has sound).
   */
  transcripts?: ReadonlyMap<string, Transcript>;
  /** The project style's caption values (ADR 0028 decision 11, `readCaptionTokens`); absent: the presets alone. */
  captions?: CaptionTokens;
  /** Render of every generated clip on a video track, by clip id; they composite like footage (SPEC §3.5 step 2). */
  generated?: ReadonlyMap<string, GeneratedSource>;
  /**
   * Absolute bake (`AudioFxService.ensure`) of every media clip with audio effects, by `bakeRef` of asset and chain
   * (ADR 0031): the clip's sound is read from it instead of the asset. A clip whose bake is missing plays dry, with a warning.
   */
  audioFx?: ReadonlyMap<string, string>;
  /**
   * Table file of every colour grade chain the timeline's pictures draw with (media and generated clips, with the grades
   * of the nested clips they play inside), by `gradeChainKey` (ADR 0031): a `.cube` the caller writes into the work
   * directory (`gradeFile`), read by `lut3d`. A graded clip whose table is missing is drawn ungraded, with a warning.
   */
  grades?: ReadonlyMap<string, string>;
  /**
   * Table files of every chroma key the timeline's clips draw with, by `chromaKeyId` (ADR 0057): `.cube` files the caller
   * writes into the work directory (`chromaKeyFiles`). A keyed clip whose tables are missing is drawn whole, with a warning.
   */
  chromaKeys?: ReadonlyMap<string, ChromaKeyFile>;
  /**
   * Subject matte of every moving-picture asset a subject layer plays (`isSubjectClip`, ADR 0032), by asset path. A
   * subject clip whose asset has none is left out, with a warning: the tracks behind its plate stay in front.
   */
  mattes?: ReadonlyMap<string, MatteSource>;
  /** Target video segment length in seconds. Default {@link DEFAULT_SEGMENT_SECONDS}. */
  segmentSeconds?: number;
  /** Layout of the format rendered (`resolveFormat`, ADR 0027). Absent: the primary format's (letterbox, captions as styled). */
  variant?: FormatLayout;
  /**
   * Makes frame 0 a finished composition: it shows the timeline frame at `at` (timeline seconds), with the
   * cover word over it when `layout` is set and no subtitles; every other frame is as it is. Needs the
   * preset's frame rate to equal the project's, else a warning and no change. Absent: frame 0 is the
   * timeline's own, and a warning says when that is black.
   */
  cover?: { at: number; layout: CoverLayout | null };
  /**
   * Encode an H.264 preset at a quality tier with `encoder` instead of the preset's own x264 settings; the
   * tier also caps the frame rate (draft: 30) and sets AAC 320k (final). Other codecs ignore it, with a warning.
   */
  encode?: { encoder: EncoderName; tier: "draft" | "final" };
  /**
   * Export a file meant to repeat (ADR 0039): MP4 and MOV audio gets a {@link LOOP_FADE_SECONDS} half-sine fade at its
   * first and last sample, and the warnings name what weakens the seam. Refused with `cover`, which replaces frame 0.
   */
  loop?: boolean;
}

/** One video segment: encoded on its own, joined by the concat demuxer. */
export interface RenderSegment {
  /** Output file, relative to the work directory. */
  file: string;
  /** Timeline seconds covered: [from, to). */
  from: number;
  to: number;
  /** Output frames the segment holds. */
  frames: number;
  args: string[];
}

/**
 * One item of an audio track, in output samples. A clip item may carry equal-power (`qsin`) `ramps` (fades and
 * crossfades, `start` in samples from the item's start) and `gain`, its gain keys in dB as an expression of `t`
 * (seconds from the item's start), which replaces `gainDb` (ADR 0018).
 */
export type AudioItem =
  | {
      kind: "clip";
      clip: string;
      input: number;
      from: number;
      to: number;
      speed: number;
      gainDb: number;
      samples: number;
      ramps?: Ramp[];
      gain?: string;
      /** Factor (expression of `t`, seconds from the item's start) of the nested clips' fades that began before the item. */
      fade?: string;
    }
  | { kind: "silence"; samples: number };

/** Timeline compiled for export. JSON-serializable. */
export interface RenderPlan {
  timeline: string;
  preset: string;
  /** Output frame rate as an ffmpeg rational, e.g. `30/1`. */
  fps: string;
  width: number;
  height: number;
  /** Output video frames. */
  frames: number;
  /** Timeline seconds rendered. */
  duration: number;
  /** Integrated loudness target, LUFS. */
  loudness: number;
  /** Output container, also the ffmpeg muxer name. */
  container: ExportPreset["container"];
  /** Things the timeline holds that this export does not render. */
  warnings: string[];
  /** True for a loop export: {@link muxStep} fades the audio ends. Absent otherwise, so other plans stay as they were. */
  loop?: true;
  /** Files to write into the work directory before any step runs. */
  files: Record<string, string>;
  /**
   * Font files to copy into `fonts/` of the work directory before any step runs: burned subtitles read them.
   * `SUBTITLE_FONT.file` for the bundled face, else a project-relative font file of the style. Empty when
   * nothing is burned.
   */
  fonts: string[];
  segments: RenderSegment[];
  audio: {
    sampleRate: number;
    /** Output samples; equals the video length exactly. */
    samples: number;
    /**
     * Absolute paths of the audio inputs; items refer to them by index. A `.pcm` input is an audio effects bake:
     * raw s16le at the sidecar's rate and channels, on the source clock (ADR 0031).
     */
    inputs: string[];
    /**
     * One sequence per audible track, each exactly `samples` long; a track whose clips crossfade takes one more
     * sequence for the overlapping ones (mixed like tracks). Empty = silent export.
     */
    tracks: AudioItem[][];
    /** Encoder args of the final audio stream. */
    codec: string[];
    /** Ceiling of the true-peak limiter, dBTP: by codec and bitrate, see `TRUE_PEAK_CEILINGS`. */
    truePeak: number;
  };
}

/** Pass-1 `loudnorm` statistics (its JSON `stats_file`). */
export interface LoudnessMeasurement {
  input_i: string;
  input_tp: string;
  input_lra: string;
  input_thresh: string;
  target_offset: string;
}

/** One ffmpeg invocation: write `files` into the work directory, then run `args` there. */
export interface FfmpegStep {
  args: string[];
  files: Record<string, string>;
}

/** Inputs of {@link compileFrame}. */
export interface FrameInput {
  timeline: Timeline;
  fps: number;
  sources: ReadonlyMap<string, ExportSource>;
  /** See {@link RenderInput.resolution}. */
  resolution: Size;
  /** See {@link RenderInput.transcripts}. */
  transcripts?: ReadonlyMap<string, Transcript>;
  /** See {@link RenderInput.captions}. */
  captions?: CaptionTokens;
  /** See {@link RenderInput.generated}. */
  generated?: ReadonlyMap<string, GeneratedSource>;
  /** See {@link RenderInput.mattes}. */
  mattes?: ReadonlyMap<string, MatteSource>;
  /** See {@link RenderInput.grades}. */
  grades?: ReadonlyMap<string, string>;
  /** See {@link RenderInput.chromaKeys}. */
  chromaKeys?: ReadonlyMap<string, ChromaKeyFile>;
  /** See {@link RenderInput.variant}. */
  variant?: FormatLayout;
  width: number;
  height: number;
  /** Timeline seconds; the frame showing at that time is captured. */
  at: number;
  /** Image to write (absolute, or relative to the work directory). */
  output: string;
  /** Default `png`. */
  format?: FrameFormat;
  /** JPEG and WebP quality, 1 to 100; default {@link DEFAULT_FRAME_QUALITY}. */
  quality?: number;
  /** Marks a cover composition: its word drawn over the frame (none when null), and no subtitles; see {@link CoverLayout}. */
  cover?: CoverLayout | null;
}

/** Single-frame plan (MCP `frame_capture`, `frameshell frame`). */
export interface FramePlan {
  /** Timeline frame captured. */
  frame: number;
  /** Its start time in timeline seconds, 3 decimals. */
  at: number;
  /** Clip on the base video track showing then; null for a gap (black frame). */
  clip: string | null;
  /** Files to write into the work directory (the args' cwd) first. */
  files: Record<string, string>;
  /** Fonts to copy into its `fonts/`; see {@link RenderPlan.fonts}. */
  fonts: string[];
  args: string[];
}

/** Video segment length: long enough to amortize encoder start, short enough to spread over cores. */
export const DEFAULT_SEGMENT_SECONDS = 10;
/** Edge fade at every audio cut; same length as the preview's (SPEC §3.4). */
export const EDGE_FADE_SECONDS = 0.002;
/** Half-sine audio fade at both ends of a loop export (ADR 0039); the fade at every cut, {@link EDGE_FADE_SECONDS}, is equal-power. */
export const LOOP_FADE_SECONDS = 0.002;
/** Decode this much source before a clip's first frame, so the nearest frame is always available. */
const SEEK_PREROLL_SECONDS = 1;
/** Extra source seconds read past a sped-up clip's out point; see `audioGraph`. */
const ATEMPO_TAIL_SECONDS = 0.1;
/** `loudnorm` loudness range target: wide, so linear (single gain) normalization applies to normal speech. */
const LOUDNORM_LRA = 20;
/** `loudnorm` true peak ceiling, dBTP. */
const LOUDNORM_TP = -1;
/** The limiter runs at this multiple of the export's sample rate, so its sample peaks are BS.1770 true peaks. */
const TRUE_PEAK_OVERSAMPLE = 4;
/** Pass-1 statistics file, relative to the work directory. */
export const LOUDNESS_STATS_FILE = "loudness.json";
/** Statistics file of the loudness re-measure after the limiter ({@link limitedAnalysis}), relative to the work directory. */
export const LIMITED_STATS_FILE = "limited.json";
/** Lossless audio mix, relative to the work directory. */
export const MIX_FILE = "mix.wv";
/** Concat demuxer list, relative to the work directory. */
const CONCAT_LIST = "segments.txt";
/** Palette of a GIF export, written by {@link paletteStep}. */
const PALETTE_FILE = "palette.png";
/** Burned subtitles, relative to the work directory. */
export const SUBTITLES_FILE = "subtitles.ass";
/** The cover word, relative to the work directory. */
export const COVER_FILE = "cover.ass";
/** Directory libass loads fonts from, relative to the work directory. */
export const FONTS_DIR = "fonts";

/** Quiet, overwrite, machine-readable progress on stdout (`runTool` parses it). */
const BASE = ["-hide_banner", "-nostdin", "-loglevel", "error", "-nostats", "-progress", "pipe:1", "-y"];

/** A media clip placed on the timeline frame grid. */
interface Placed {
  clip: MediaClip;
  source: ExportSource;
  /** Timeline frames [start, end). */
  start: number;
  end: number;
  /** Source frame (project fps) of the first frame; may be fractional only through speed. */
  in: number;
  speed: number;
  placement: Placement;
  /** Crop and turn of the clip's picture, done on the source picture before it is scaled ({@link cutFilters}). */
  cut?: PictureCut;
  /** Sound of a program track, own or flattened (`isProgramSound`): placed on exact samples from the clip's seconds, not on frames (`soundSamples`). */
  exact?: true;
  /** The clip after this one on its track, muted or not: an `exact` sound ends where it starts (the later clip wins). */
  next?: Placed;
  /**
   * Set on a multicam angle's picture: the source rectangle cropped out and
   * the output rectangle it fills. Replaces the fit-and-offset of `placement`.
   * `move`: the angle's reframe moves the crop, and `clock` is the group second
   * at timeline second 0 (the shot's `in - start`). `exact`: the angle has a
   * reframe, so its still crop keeps odd edges like the moving one.
   */
  tile?: { crop: LayerRect; rect: LayerRect; backdrop: boolean; exact?: boolean; move?: { path: CropPath; clock: number } };
  /** Effective fades and dissolve of the clip (`edgeTransitions`), when it has any. */
  edges?: ClipEdges;
  /** Frames drawn before `start`: the incoming half of this clip's dissolve, from its handle (ADR 0018 decision 3). */
  lead?: number;
  /** Frames drawn after `end`: the outgoing half of the next clip's dissolve. */
  trail?: number;
  /** On the base track: stays opaque under the next clip's dissolve, which is drawn over it (ADR 0018 decision 9). */
  bottom?: true;
  /** A generated clip's render: frames outside the clip hold its first or last rendered frame (ADR 0018 decision 5). */
  hold?: true;
  /** Absolute bake of the clip's audio effects: its sound is read from it, not from `source` (ADR 0031). */
  sound?: string;
  /**
   * Frames of material past each edge, set where a shaped dissolve may reach further (ADR 0030 decision 1): frames
   * beyond hold the edge frame. Absent: the source has whatever a dissolve asks for.
   */
  reach?: { before: number; after: number };
  /** The shape this clip comes in by (`lead` frames each side of its start). */
  shapeIn?: TransitionShape;
  /** The shape the next clip comes in by (`trail` frames each side of this clip's end). */
  shapeOut?: TransitionShape;
  /**
   * Not covered by the next clip under `shapeOut` (an upper track, a subject): a wipe, iris, slats or grid shows it only where the
   * incoming picture does not, the inverse mask (ADR 0030). On the base track the incoming clip is drawn over it.
   */
  uncover?: true;
  /** The shaped dissolve of a nested clip it plays inside (`hostShapes`): timeline frames `half` each side of `cut`. */
  hostShape?: { shape: TransitionShape; cut: number; half: number };
  /** Source pixels kept when a clip covers the frame of a non-primary format (ADR 0027; not an upper-track source with alpha): scaled to fill it exactly. */
  cover?: LayerRect;
  /**
   * On a subject layer (ADR 0032): the asset's matte, read on the same frames as `source` and multiplied into its
   * alpha first. Opacity, fades and shapes later multiply alpha too, so the result is ADR 0031's order (shape, then matte).
   */
  matte?: ExportSource;
  /** On a subject layer: the only timeline frames [from, to) it is drawn on (`SubjectMark.windows`), sorted. */
  windows?: [number, number][];
  /** A generated clip's glass on an upper track (ADR 0031): what is below it is blurred where it shows, then it is drawn. */
  glass?: Backdrop;
  /** Table files of the clip's chroma key (ADR 0057): its picture is keyed before its grade, at the source's own size. */
  chroma?: ChromaKeyFile;
  /** Table file of the clip's colour grade (ADR 0031): its picture goes through `lut3d` before anything else. */
  grade?: string;
  /** The clip's vignette (ADR 0043): after the grade, on the picture as it shows (its crop), before scale and shape. */
  vignette?: ResolvedVignette;
  /** The clip's grain (ADR 0043): after the vignette, on the picture as it shows, its pattern by timeline frame. */
  grain?: ResolvedGrain;
  /** How the clip mixes with what is below it, on an upper track (ADR 0059); absent: it covers it. */
  blend?: BlendMode;
}

/** Timeline frames [from, to) of a placed clip drawn by one chain: the clip, its handles, or part of them. */
interface Span {
  placed: Placed;
  from: number;
  to: number;
}

/** What export v1 renders of a timeline. */
interface Layout {
  frames: number;
  /** Every clip of the base (first) video track, sorted. */
  base: Placed[];
  /** Untransformed, unkeyed clips of the base track with their tails: they fill the frame, black elsewhere. */
  video: Span[];
  /**
   * Layers composited over the base, bottom first (SPEC §5.3: track order is
   * stacking order): transformed or keyed clips of the base track and the
   * dissolving heads of the others, then every upper video track. Only clips
   * with a picture that is not fully transparent.
   */
  overlays: Span[][];
  /** Clips carrying sound, one list per track (base video track first). */
  audio: Placed[][];
  /** Frames where a multicam shot starts or ends: segments prefer to split there. */
  shotEdges: number[];
  /** Subtitle tracks with at least one cue, in track order. */
  subtitles: ResolvedSubtitleTrack[];
  warnings: string[];
}

/** Output of a video graph. */
interface GraphTarget {
  fps: number;
  width: number;
  height: number;
  pixFmt: string;
  /** Project resolution, for transform offsets. */
  project: Size;
}

/**
 * Compile `timeline` into a render plan. Nested timelines must already be
 * flattened (`flattenTimeline`). Throws `ExportUnsupported` when the
 * timeline is empty or holds what export cannot render (adapter clips
 * without a render, nested timelines left unresolved, a program track whose
 * group is missing).
 */
export function compileRender(input: RenderInput): RenderPlan {
  const { timeline, fps, preset } = input;
  const layout = layoutTimeline(
    timeline,
    fps,
    input.sources,
    preset.video,
    input.transcripts,
    input.generated,
    input.variant,
    input.audioFx,
    input.mattes,
    input.captions,
    input.grades,
    input.chromaKeys,
  );
  const tiered = input.encode && preset.video.codec === "h264" ? input.encode : null;
  const gif = preset.container === "gif";
  const outFps = gif ? Math.min(preset.video.fps ?? fps, GIF_MAX_FPS) : tiered ? tierFps(tiered.tier, preset.video.fps ?? fps) : (preset.video.fps ?? fps);
  // A GIF always repeats (ADR 0039): it has the loop rules whether or not `loop` was asked for.
  const loop = input.loop === true || gif;
  const rate = fpsRational(outFps);
  const { width, height } = preset.video;
  const segmentFrames = Math.max(1, Math.round((input.segmentSeconds ?? DEFAULT_SEGMENT_SECONDS) * fps));
  const edges = [...layout.video.flatMap(({ placed }) => [placed.start, placed.end]), ...layout.shotEdges];
  // A GIF is quantized from RGB: no chroma subsampling on the way.
  const target = { fps, width, height, pixFmt: gif ? "bgr0" : "yuv420p", project: input.resolution };
  const warnings = [...layout.warnings];
  if (input.encode && !tiered) warnings.push(`Quality "${input.encode.tier}" only applies to H.264 presets; ${preset.id} renders as written.`);
  if (loop && input.cover) {
    throw new RpcError(
      ErrorCode.InvalidOperation,
      `${gif ? "A GIF" : "A loop"} cannot have a cover frame: the cover replaces frame 0 and breaks the seam. Render without \`cover\` (\`--cover-frame\`)${gif ? "" : ", or without `loop`"}.`,
      { op: "render", field: gif ? "cover" : "loop", reason: "cover replaces frame 0" },
    );
  }
  if (gif) {
    const total = Math.round((layout.frames / fps) * outFps);
    if (total > GIF_MAX_FRAMES) {
      throw new RpcError(
        ErrorCode.InvalidOperation,
        `A GIF holds at most ${GIF_MAX_FRAMES} frames; this timeline would render ${total} (${seconds(layout.frames, fps)} s at ${Number(outFps.toFixed(3))} fps). ` +
          `Shorten it to ${Number((GIF_MAX_FRAMES / outFps).toFixed(2))} s or less, or export an MP4 or WebM.`,
        { op: "render", field: "preset", reason: "gif frame cap", frames: total, max: GIF_MAX_FRAMES },
      );
    }
  }
  if (loop) warnings.push(...loopWarnings(layout, fps, outFps));
  const requested = input.cover ?? null;
  const choosable = requested !== null && outFps === fps;
  const coverFrame = choosable ? frameAt(input.timeline.id, requested.at, fps, layout.frames) : 0;
  // A cover with no word on frame 0 itself changes nothing.
  const cover = choosable && !(requested.layout === null && coverFrame === 0) ? { frame: coverFrame, layout: requested.layout } : null;
  if (requested && !choosable) warnings.push("The first-frame cover needs the preset's frame rate to equal the project's: frame 0 is left as it is.");
  // A loop refuses a cover, so its black first frame has its own warning.
  const empty = loop ? null : emptyFrame(layout, coverFrame, fps);
  if (empty) {
    const hint = !requested
      ? "Export with a cover frame (`frameshell render --cover-frame`) or start a picture at 0."
      : choosable
        ? "Choose another frame with `at` (`--cover-at`)."
        : "Start a picture at 0.";
    const subject = choosable ? `The cover frame (${requested.at} s)` : "Frame 0";
    warnings.push(`${subject} is ${empty}: platforms use it as the thumbnail. ${hint}`);
  }
  // The cover is a one-frame segment in place of frame 0; the rest of the first segment follows it.
  const bounds = segmentBounds(layout.frames, edges, segmentFrames).flatMap(([from, to]): [number, number][] =>
    cover && from === 0 ? [[0, 1], ...(to > 1 ? ([[1, to]] as [number, number][]) : [])] : [[from, to]],
  );
  const ext = gif ? "mkv" : preset.container;
  const files: Record<string, string> = {};
  if (layout.subtitles.length > 0) files[SUBTITLES_FILE] = assSubtitles(layout.subtitles, { width, height }, fps);
  if (cover?.layout) files[COVER_FILE] = assCover(cover.layout, { width, height });
  const bars = letterboxChain(timeline.letterbox, { width, height }, target.pixFmt);
  const segments: RenderSegment[] = bounds.map(([from, to], index) => {
    const name = `seg-${String(index + 1).padStart(4, "0")}`;
    const outFrames = Math.round((to / fps) * outFps) - Math.round((from / fps) * outFps);
    const showsCover = cover !== null && index === 0;
    const graph = showsCover ? videoGraph(layout, cover.frame, cover.frame + 1, target) : videoGraph(layout, from, to, target);
    const burn = showsCover ? (cover.layout ? burnCover() : "") : burnSubtitles(layout, from, to, fps);
    const tail = `${bars}${burn}${outFps === fps ? "" : `,fps=${rate}`}`;
    files[`${name}.filter`] = `${[...graph.lines.slice(0, -1), `${graph.lines.at(-1)}${tail}[v]`].join(";\n")}\n`;
    return {
      file: `${name}.${ext}`,
      from: seconds(from, fps),
      to: seconds(to, fps),
      frames: outFrames,
      args: [
        ...BASE,
        ...graph.inputs,
        ...["-/filter_complex", `${name}.filter`, "-map", "[v]", "-an", "-frames:v", String(outFrames), "-r", rate],
        ...(tiered ? tierVideoArgs(tiered.encoder, tiered.tier, { width, height, fps: outFps }) : videoCodecArgs(preset)),
        ...["-map_metadata", "-1", "-f", gif ? "matroska" : preset.container, `${name}.${ext}`],
      ],
    };
  });
  files[CONCAT_LIST] = segments.map((segment) => `file '${segment.file}'\n`).join("");

  const audio = preset.audio
    ? {
        ...audioPlan(layout, fps, preset.audio.sampleRate ?? 48_000),
        codec: audioCodecArgs(preset.audio, preset.audio.sampleRate ?? 48_000, tiered?.tier === "final" ? FINAL_AAC_KBPS : undefined),
        truePeak: truePeakCeiling(preset.audio.codec, audioBitrateKbps(preset.audio, tiered?.tier === "final" ? FINAL_AAC_KBPS : undefined)),
      }
    : { sampleRate: 48_000, samples: 0, inputs: [], tracks: [], codec: [], truePeak: truePeakCeiling("pcm") };
  return {
    timeline: timeline.id,
    preset: preset.id,
    fps: rate,
    width,
    height,
    frames: segments.reduce((sum, segment) => sum + segment.frames, 0),
    duration: seconds(layout.frames, fps),
    loudness: input.loudness,
    container: preset.container,
    warnings,
    ...(loop ? { loop: true as const } : {}),
    files,
    fonts: burnedFonts(layout.subtitles, Boolean(cover?.layout)),
    segments,
    audio,
  };
}

/**
 * Audio mix (SPEC §3.5 step 4): the whole mix in one continuous pass, written
 * losslessly (WavPack float) to {@link MIX_FILE}. Loudness is measured and
 * applied on that file, not inside this graph: `loudnorm` fed by a large
 * graph ends early (ffmpeg 9 dropped the last seconds in testing). Null when
 * the export is silent.
 */
export function mixStep(plan: RenderPlan): FfmpegStep | null {
  if (plan.audio.tracks.length === 0) return null;
  const { inputs, lines } = audioGraph(plan.audio);
  return {
    files: { "mix.filter": `${lines.join(";\n")}\n` },
    args: [...BASE, ...inputs, "-/filter_complex", "mix.filter", "-map", "[mix]", "-c:a", "wavpack", "-f", "wv", MIX_FILE],
  };
}

/**
 * Loudness pass 1: `loudnorm` in analysis mode over {@link MIX_FILE}, writing
 * {@link LOUDNESS_STATS_FILE}. Runs after {@link mixStep}; null when silent.
 */
export function loudnessAnalysis(plan: RenderPlan): FfmpegStep | null {
  if (plan.audio.tracks.length === 0) return null;
  const loudnorm = `loudnorm=I=${plan.loudness}:TP=${LOUDNORM_TP}:LRA=${LOUDNORM_LRA}:print_format=json:stats_file=${LOUDNESS_STATS_FILE}`;
  return { files: {}, args: [...BASE, "-i", MIX_FILE, "-af", loudnorm, "-f", "null", "-"] };
}

/**
 * The mix as the export hears it, up to the encoder: {@link MIX_FILE} normalized with `measured` (`loudnorm` pass 2,
 * linear when the measurement allows; skipped when null), `trimDb` more gain, then held under `plan.audio.truePeak`
 * by an oversampled limiter. `loudnorm` works at 192 kHz, so the chain resamples back to the export rate.
 */
function limitedChain(plan: RenderPlan, measured: LoudnessMeasurement | null, trimDb: number): string {
  const { sampleRate: rate } = plan.audio;
  const normalize = measured
    ? `loudnorm=I=${plan.loudness}:TP=${LOUDNORM_TP}:LRA=${LOUDNORM_LRA}` +
      `:measured_I=${measured.input_i}:measured_TP=${measured.input_tp}:measured_LRA=${measured.input_lra}` +
      `:measured_thresh=${measured.input_thresh}:offset=${measured.target_offset}:linear=true,`
    : "";
  const trim = trimDb === 0 ? "" : `volume=${trimDb.toFixed(2)}dB,`;
  return `${normalize}${trim}aresample=${rate},${truePeakLimit(rate, plan.audio.truePeak)}`;
}

/**
 * Loudness pass 3: the mix through the same chain as {@link muxStep} (with `trimDb`), then `loudnorm` in analysis
 * mode writing {@link LIMITED_STATS_FILE}: the loudness the limiter leaves, which the export brings back to the
 * target with `trimDb` (`settleTrim`). Null when silent.
 */
export function limitedAnalysis(plan: RenderPlan, measured: LoudnessMeasurement | null, trimDb: number): FfmpegStep | null {
  if (plan.audio.tracks.length === 0) return null;
  const analysis = `loudnorm=I=${plan.loudness}:TP=${LOUDNORM_TP}:LRA=${LOUDNORM_LRA}:print_format=json:stats_file=${LIMITED_STATS_FILE}`;
  return { files: {}, args: [...BASE, "-i", MIX_FILE, "-af", `${limitedChain(plan, measured, trimDb)},${analysis}`, "-f", "null", "-"] };
}

/**
 * Final step: joined video segments (stream copy) plus {@link MIX_FILE} through {@link limitedChain} (`trimDb`: the
 * gain `settleTrim` found, default none), written to `output`. A silent export gets a silent track of the exact
 * length.
 */
export function muxStep(plan: RenderPlan, measured: LoudnessMeasurement | null, output: string, trimDb = 0): FfmpegStep {
  const { sampleRate: rate, samples } = plan.audio;
  const silent = plan.audio.tracks.length === 0;
  const fade = plan.loop && !silent && (plan.container === "mp4" || plan.container === "mov") ? loopFades(rate, samples) : "";
  // Cut to the exact length after the chain.
  const audio = silent
    ? `anullsrc=r=${rate}:cl=stereo,atrim=end_sample=${samples}[a]`
    : `[1:a:0]${limitedChain(plan, measured, trimDb)},atrim=end_sample=${samples}${fade}[a]`;
  return {
    files: {},
    args: [
      ...BASE,
      ...["-f", "concat", "-safe", "0", "-i", CONCAT_LIST],
      ...(silent ? [] : ["-i", MIX_FILE]),
      ...["-filter_complex", audio, "-map", "0:v:0", "-map", "[a]", "-c:v", "copy"],
      ...plan.audio.codec,
      ...["-map_metadata", "-1", "-f", plan.container],
      ...(plan.container === "webm" ? [] : ["-movflags", "+faststart"]),
      output,
    ],
  };
}

/**
 * GIF pass 1 (ADR 0039): one `palettegen stats_mode=diff` over the joined lossless segments, written to
 * {@link PALETTE_FILE}. Runs after every segment is encoded.
 */
export function paletteStep(): FfmpegStep {
  return {
    files: {},
    args: [...BASE, ...["-f", "concat", "-safe", "0", "-i", CONCAT_LIST], ...["-vf", "palettegen=stats_mode=diff", "-frames:v", "1", "-update", "1", PALETTE_FILE]],
  };
}

/**
 * GIF pass 2 (ADR 0039): the joined segments through `paletteuse` (bayer dither scale 5, diff rectangles) into the
 * `gif` muxer, looping forever. The muxer rounds each frame's time to 1/100 s, which gives 4,4,5,4,4,4 at 24 fps.
 */
export function gifStep(output: string): FfmpegStep {
  return {
    files: {},
    args: [
      ...BASE,
      ...["-f", "concat", "-safe", "0", "-i", CONCAT_LIST, "-i", PALETTE_FILE],
      ...["-filter_complex", "[0:v][1:v]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle[v]", "-map", "[v]"],
      ...["-map_metadata", "-1", "-loop", "0", "-f", "gif", output],
    ],
  };
}

/**
 * Oversampled true-peak limiter on audio at `rate`: up to {@link TRUE_PEAK_OVERSAMPLE} x `rate`, `alimiter`
 * at `ceiling` dBTP, back to `rate`. Its input must already be band-limited at `rate` (loudnorm's 192 kHz
 * output limited there let 0.3 dB more through). `level=false` keeps the gain; `latency` keeps it sample-aligned.
 */
function truePeakLimit(rate: number, ceiling: number): string {
  const limit = (10 ** (ceiling / 20)).toFixed(4);
  return `aresample=${rate * TRUE_PEAK_OVERSAMPLE},alimiter=limit=${limit}:level=false:latency=true,aresample=${rate}`;
}

/** Half-sine (`hsin`) fades over the first and last `S = round(0.002 x rate)` samples: the tail of a loop's audio chain. */
function loopFades(rate: number, samples: number): string {
  const length = Math.min(Math.round(LOOP_FADE_SECONDS * rate), Math.floor(samples / 2));
  if (length < 1) return "";
  return `,afade=t=in:curve=hsin:nb_samples=${length},afade=t=out:curve=hsin:start_sample=${samples - length}:nb_samples=${length}`;
}

/**
 * What weakens a loop's seam, as warnings: an output rate that makes the cycle a fraction of a frame, and a first or
 * last frame that is black (a fade from or to black, or no picture), so every pass jumps through it.
 */
function loopWarnings(layout: Layout, fps: number, outFps: number): string[] {
  const warnings: string[] = [];
  const output = (layout.frames * outFps) / fps;
  if (Math.abs(output - Math.round(output)) > 1e-6) {
    warnings.push(
      `Loop: ${layout.frames} frames at ${fps} fps are ${Number(output.toFixed(3))} frames at ${outFps} fps: the cycle is not whole, so the last output frame does not meet frame 0. ` +
        "Render at the project's frame rate, or change the length so that frames x output fps / fps is a whole number.",
    );
  }
  const first = emptyFrame(layout, 0, fps);
  if (first) warnings.push(`Loop: frame 0 is ${first}, so every pass restarts from black. Start the picture at 0 without a fade in.`);
  const last = layout.frames - 1;
  const closing = last > 0 ? emptyFrame(layout, last, fps) : null;
  if (closing) warnings.push(`Loop: the last frame (${last}) is ${closing}, so every pass ends on black. Remove the fade out.`);
  const grained = [...layout.video, ...layout.overlays.flat()].find((span) => span.placed.grain);
  if (grained && layout.frames % GRAIN_PERIOD !== 0) {
    warnings.push(
      `Loop: clip ${grained.placed.clip.id} has grain, whose pattern repeats every ${GRAIN_PERIOD} frames, and ${layout.frames} frames are not a multiple of ${GRAIN_PERIOD}: ` +
        `the grain jumps at the seam. Make the timeline ${Math.max(GRAIN_PERIOD, Math.round(layout.frames / GRAIN_PERIOD) * GRAIN_PERIOD)} frames long, or remove the grain.`,
    );
  }
  return warnings;
}

/**
 * Compile the capture of the one composited frame showing at `at` (every
 * video layer), scaled and letterboxed to `width`x`height`, as PNG. Throws
 * `ExportUnsupported` like {@link compileRender} and `InvalidOperation`
 * when `at` is outside the timeline.
 */
export function compileFrame(input: FrameInput): FramePlan {
  const { fps, width, height } = input;
  const layout = layoutTimeline(
    input.timeline,
    fps,
    input.sources,
    { width, height },
    input.transcripts,
    input.generated,
    input.variant,
    undefined,
    input.mattes,
    input.captions,
    input.grades,
    input.chromaKeys,
  );
  const frame = frameAt(input.timeline.id, input.at, fps, layout.frames);
  const encoding = frameEncoding(input.format ?? "png", input.quality ?? DEFAULT_FRAME_QUALITY);
  const graph = videoGraph(layout, frame, frame + 1, { fps, width, height, pixFmt: encoding.pixFmt, project: input.resolution });
  const clip = layout.base.find((placed) => placed.start <= frame && frame < placed.end);
  const burn = input.cover !== undefined ? (input.cover ? burnCover() : "") : burnSubtitles(layout, frame, frame + 1, fps);
  const bars = letterboxChain(input.timeline.letterbox, { width, height }, encoding.pixFmt);
  const script = input.cover ? { [COVER_FILE]: assCover(input.cover, { width, height }) } : { [SUBTITLES_FILE]: assSubtitles(layout.subtitles, { width, height }, fps) };
  return {
    frame,
    at: seconds(frame, fps),
    clip: clip?.clip.id ?? null,
    files: burn ? script : {},
    fonts: !burn ? [] : input.cover ? burnedFonts([], true) : burnedFonts(layout.subtitles, false),
    args: [
      ...BASE,
      ...graph.inputs,
      ...["-filter_complex", `${graph.lines.join(";")}${bars}${burn}[v]`, "-map", "[v]", "-frames:v", "1"],
      ...encoding.args,
      ...["-f", "image2", "-update", "1", input.output],
    ],
  };
}

/** Timeline frame showing at `at` seconds; `InvalidOperation` with the valid range when outside the `frames` the timeline has. */
function frameAt(timeline: string, at: number, fps: number, frames: number): number {
  const frame = timelineFrame(at, fps);
  if (frame < 0 || frame >= frames) {
    const last = seconds(frames - 1, fps);
    throw new RpcError(ErrorCode.InvalidOperation, `at ${at} s is outside timeline ${timeline} (frames start from 0 to ${last} s).`, {
      op: "frame",
      reason: "out of range",
      field: "at",
      valid: { min: 0, max: last },
    });
  }
  return frame;
}

/** Timeline frame whose span holds `at` seconds; half a millisecond of slack for 3-decimal stored times. */
function timelineFrame(at: number, fps: number): number {
  return Math.floor((at + 0.0005) * fps);
}

/**
 * Frame of `clip`'s render (composition frame at the project fps, file time = composition time) that {@link compileFrame}
 * reads for the frame showing at timeline `at` of the flattened timeline holding it; null when the clip's own span does
 * not hold that frame (a transition handle there holds an edge frame). Placement as {@link asFootage} and `layoutTimeline`
 * give it: speed 1, start on the frame grid, `in` rounded to a frame.
 */
export function generatedFrameAt(clip: AdapterClip, at: number, fps: number): number | null {
  const grid = new FrameGrid(fps);
  const frame = timelineFrame(at, fps);
  const start = grid.frame(clip.start);
  const end = Math.max(start + 1, grid.frame(clip.start + clip.duration));
  if (frame < start || frame >= end) return null;
  return Math.round((clip.in ?? 0) * fps) + frame - start;
}

/**
 * Why `frame` shows no whole picture, or null when one is there: no clip draws at it, or every clip that does is
 * fading in from or out to black (a clip on any track counts, a fade of an upper layer over a visible one does not).
 */
function emptyFrame(layout: Layout, frame: number, fps: number): string | null {
  const drawn = [...layout.video, ...layout.overlays.flat()].filter((span) => span.from <= frame && frame < span.to && span.placed.source.video !== null);
  const fading = (span: Span) => {
    const { placed } = span;
    const fadeIn = Math.round((placed.edges?.fadeIn ?? 0) * fps);
    const fadeOut = Math.round((placed.edges?.fadeOut ?? 0) * fps);
    return (frame >= placed.start && frame < placed.start + fadeIn) || (fadeOut > 0 && frame >= placed.end - fadeOut && frame < placed.end);
  };
  if (drawn.some((span) => !fading(span))) return null;
  if (drawn.length === 0) return frame === 0 ? "black (no picture starts at 0)" : "black (no picture shows there)";
  return frame === 0 ? "black (the first clip fades in from black)" : "black (every picture there is fading in or out)";
}

/**
 * Filter chain appended to a graph's last line that paints the timeline's letterbox bars (ADR 0043,
 * `letterboxBars`, the preview's numbers) on the finished `frame`, before any caption is burned; empty without a
 * letterbox. `drawbox` paints limited-range black, so a full-range (`yuvj`) frame gets its bars in the limited twin.
 */
function letterboxChain(letterbox: Letterbox | undefined, frame: { width: number; height: number }, pixFmt: string): string {
  const bars = letterbox ? letterboxBars(frame, letterbox.aspect) : [];
  if (bars.length === 0) return "";
  const boxes = bars.map((bar) => `drawbox=x=${bar.left}:y=${bar.top}:w=${bar.width}:h=${bar.height}:color=black:t=fill`);
  return pixFmt.startsWith("yuvj") ? `,format=${pixFmt.replace("yuvj", "yuv")},${boxes.join(",")},format=${pixFmt}` : `,${boxes.join(",")}`;
}

/** Filter chain appended to the cover frame's graph: the cover word over the picture. */
function burnCover(): string {
  return `,ass=filename=${COVER_FILE}:fontsdir=${FONTS_DIR}`;
}

/** Pixel format and encoder args of a `frame` image. */
function frameEncoding(format: FrameFormat, quality: number): { pixFmt: string; args: string[] } {
  switch (format) {
    case "png":
      return { pixFmt: "rgb24", args: ["-c:v", "png"] };
    case "jpg":
      // mjpeg's scale runs 2 (best) to 31; full-range 4:4:4 keeps text edges sharp.
      return { pixFmt: "yuvj444p", args: ["-c:v", "mjpeg", "-q:v", String(Math.round(2 + ((100 - quality) * 29) / 99))] };
    case "webp":
      return { pixFmt: "yuv420p", args: ["-c:v", "libwebp", "-quality", String(quality)] };
  }
}

/** Parse the pass-1 stats file; null when the mix is silent (nothing to normalize). */
export function parseLoudnessStats(text: string): LoudnessMeasurement | null {
  const stats = JSON.parse(text) as Record<string, unknown>;
  const pick = (key: keyof LoudnessMeasurement) => {
    const value = stats[key];
    if (typeof value !== "string") throw new Error(`loudnorm stats lack ${key}: ${text}`);
    return value;
  };
  const measured = {
    input_i: pick("input_i"),
    input_tp: pick("input_tp"),
    input_lra: pick("input_lra"),
    input_thresh: pick("input_thresh"),
    target_offset: pick("target_offset"),
  };
  // Silence measures -inf (or the -70 LUFS gate): a gain would be meaningless.
  const integrated = Number(measured.input_i);
  return Number.isFinite(integrated) && integrated > -70 ? measured : null;
}

/** Font files a plan burns with (see {@link RenderPlan.fonts}): each subtitle track's face, and the bundled one for a cover word. */
function burnedFonts(subtitles: readonly ResolvedSubtitleTrack[], cover: boolean): string[] {
  const files = subtitles.map((track) => track.style.font.file ?? SUBTITLE_FONT.file);
  if (cover) files.push(SUBTITLE_FONT.file);
  return [...new Set(files)];
}

/**
 * Place the timeline's clips on the frame grid, resolve subtitle cues, and
 * reject what export cannot render. A generated clip plays its cached render
 * like footage: from its `in` (render time = composition time), for its
 * `duration`, transformed and stacked by its track like any clip. Muted
 * tracks are silent; hidden tracks add no picture layer but still count
 * for the length and play their sound. In a `variant` that covers, media
 * clips that would fill the frame untransformed are cropped to fill it,
 * except sources with alpha on upper tracks: overlays are fitted whole.
 * A subject clip (ADR 0032) is its plate clip drawn through its asset's
 * matte, with the plate's dissolve and shapes when the plate is the base.
 */
function layoutTimeline(
  stored: Timeline,
  fps: number,
  sources: ReadonlyMap<string, ExportSource>,
  output: Size,
  transcripts: ReadonlyMap<string, Transcript> = new Map(),
  generated: ReadonlyMap<string, GeneratedSource> = new Map(),
  variant?: FormatLayout,
  audioFx: ReadonlyMap<string, string> = new Map(),
  mattes: ReadonlyMap<string, MatteSource> = new Map(),
  captions?: CaptionTokens,
  grades: ReadonlyMap<string, string> = new Map(),
  chromaKeys: ReadonlyMap<string, ChromaKeyFile> = new Map(),
): Layout {
  // Flattened timelines have their mutes folded already; a compiler test may pass one that has not.
  const timeline = withTrackMutes(stored);
  const grid = new FrameGrid(fps);
  const warnings: string[] = [];
  /** Assets a subject clip plays without a matte, each warned about once. */
  const unmatted = new Set<string>();
  /** Plate, track behind it and covering track of each warning about a track between them (`SubjectMark.covered`). */
  const betweenWarned = new Set<string>();
  /** Picture layers in track order (SPEC §5.3: track order is stacking order). */
  const pictures: { program: boolean; placed: Placed[] }[] = [];
  const audio: Placed[][] = [];
  const shotEdges: number[] = [];
  const pictureless = new Set<string>();
  let frames = 0;
  /** Clips of one video or audio track on the frame grid, sorted; the later of two overlapping clips wins. */
  const placeTrack = (track: ClipTrack, base = false): Placed[] => {
    const placed: Placed[] = [];
    const context = exportTransitionContext(fps, sources);
    const transitions = trackTransitions(track, context);
    for (const listed of track.clips) {
      const clip = track.kind === "video" ? asFootage(listed, generated) : listed;
      if (clip.type === "timeline" && "source" in clip) {
        throw unsupported(
          timeline.id,
          `Clip ${clip.id} on track ${track.id} nests ${clip.source}, which cannot be read (missing, invalid, or nesting itself). ` +
            `Fix or restore ${clip.source}, or remove the clip to export: \`frameshell clip remove ${clip.id}\`.`,
          { track: track.id, clip: clip.id },
        );
      }
      if (clip.type !== "media" || !("asset" in clip)) {
        throw unsupported(
          timeline.id,
          `Clip ${clip.id} on track ${track.id} is a \`${clip.type}\` clip with no render to export. Install and trust the plugin ` +
            `that renders \`${clip.type}\` clips (\`frameshell plugin list\`), or remove it: \`frameshell clip remove ${clip.id}\`.`,
          { track: track.id, clip: clip.id },
        );
      }
      const render = clip.asset.startsWith(GENERATED) ? generated.get(clip.id) : undefined;
      const backdrop = render ? backdropOf(listed) : null;
      const source = render ? generatedSource(render) : sources.get(clip.asset);
      if (!source) throw new Error(`no export source for ${clip.asset}`);
      const subject = track.kind === "video" ? subjectOf(listed) : null;
      for (const covering of subject?.covered ?? []) {
        const key = `${subject!.plate}\n${subject!.behind}\n${covering}`;
        if (betweenWarned.has(key)) continue;
        betweenWarned.add(key);
        warnings.push(
          `Track ${covering} lies between plate track ${subject!.plate} and track ${subject!.behind}, which is behind its subject: ` +
            `while ${covering} shows a clip there, ${subject!.behind} is drawn in front of the person. Move ${covering} above ${subject!.behind} to keep it in front of both.`,
        );
      }
      const found = subject && source.video && !source.video.still ? mattes.get(clip.asset) : undefined;
      if (subject && !found) {
        if (!unmatted.has(clip.asset)) {
          unmatted.add(clip.asset);
          warnings.push(
            `${clip.asset} has no subject matte (${source.video ? (source.video.still ? "a still picture" : "not made") : "no picture"}): ` +
              `the tracks behind its plate track show in front of it.`,
          );
        }
        continue;
      }
      const matte: ExportSource | undefined = found ? { path: found.path, video: { codec: "h264", still: false, width: found.width, height: found.height }, audio: false } : undefined;
      const speed = clip.speed ?? 1;
      const start = grid.frame(clip.start);
      const end = Math.max(start + 1, grid.frame(clip.start + (clip.out - clip.in) / speed));
      const frameOfSource = (seconds: number) => grid.frame(clip.start + (seconds - clip.in) / speed);
      // Program sound flattened onto an audio track plays at exact samples, like a program track's own.
      const exact = isProgramSound(clip) ? { exact: true as const } : {};
      const edges = transitions?.get(clip.id);
      const effects = audioEffectsOf(clip);
      const sound = effects && source.audio && clip.audio?.muted !== true ? audioFx.get(bakeRef(clip.asset, effects)) : undefined;
      if (effects && source.audio && clip.audio?.muted !== true && sound === undefined) {
        warnings.push(`Clip ${clip.id} has audio effects that are not baked; its sound was exported without them.`);
      }
      const placement = fixedPlacement(clip);
      const picture = track.kind === "video" ? source.video : null;
      const turned = picture ? pictureCut(clip) : null;
      // The listed clip: a generated clip's footage stand-in (`asFootage`) keeps only what places it.
      const look = picture ? gradeChainOf(listed) : null;
      const grade = look ? grades.get(gradeChainKey(look)) : undefined;
      if (look && grade === undefined) warnings.push(`Clip ${clip.id} has a colour grade with no table; it was exported ungraded.`);
      const keyed = picture ? chromaKeyOf(listed) : null;
      const chroma = keyed ? chromaKeys.get(chromaKeyId(keyed)) : undefined;
      if (keyed && !chroma) warnings.push(`Clip ${clip.id} has a chroma key with no table; it was exported with its screen.`);
      const vignette = picture ? vignetteOf(listed) : null;
      const grain = picture ? grainOf(listed) : null;
      // The person in front of a track behind them is drawn as filmed.
      const blend = picture && !matte ? blendOf(listed) : null;
      const cover = formatCrop(variant, clip, { size: picture, generated: render !== undefined, alpha: picture?.alpha === true, base }, output);
      placed.push({
        clip,
        source,
        start,
        end,
        in: Math.round(clip.in * fps),
        speed,
        placement,
        ...(turned ? { cut: turned } : {}),
        ...exact,
        ...(edges ? { edges } : {}),
        ...(render ? { hold: true as const } : {}),
        ...(backdrop ? { glass: backdrop } : {}),
        ...(chroma ? { chroma } : {}),
        ...(grade !== undefined ? { grade } : {}),
        ...(vignette ? { vignette } : {}),
        ...(grain ? { grain } : {}),
        ...(blend ? { blend } : {}),
        ...(sound !== undefined ? { sound } : {}),
        ...(cover ? { cover } : {}),
        ...(matte ? { matte, windows: subject!.windows.map(([a, b]) => [frameOfSource(a), frameOfSource(b)] as [number, number]) } : {}),
      });
      frames = Math.max(frames, end);
    }
    placed.sort((a, b) => a.start - b.start);
    // The engine never overlaps clips, but a hand-edited file may: the later clip wins from its start.
    for (let i = 1; i < placed.length; i++) {
      const before = placed[i - 1]!;
      before.next = placed[i]!;
      if (before.end > placed[i]!.start) before.end = Math.max(before.start, placed[i]!.start);
      // Each half of a dissolve is whole frames: the outgoing clip plays it past the cut, the incoming one before.
      const half = placed[i]!.edges?.mode === "dissolve" ? Math.round(placed[i]!.edges!.dissolve * fps) : 0;
      if (half > 0 && before.end === placed[i]!.start) {
        before.trail = half;
        placed[i]!.lead = half;
        // A shaped dissolve is not cut to the handles (ADR 0030): past them the edge frames hold.
        if (placed[i]!.clip.shape) {
          const frames = (seconds: number) => (Number.isFinite(seconds) ? Math.floor(seconds * fps + 1e-6) : Number.POSITIVE_INFINITY);
          before.reach = { before: before.reach?.before ?? Number.POSITIVE_INFINITY, after: frames(clipHandles(before.clip, context).after) };
          placed[i]!.reach = { before: frames(clipHandles(placed[i]!.clip, context).before), after: Number.POSITIVE_INFINITY };
        }
      }
    }
    return placed.filter((p) => p.end > p.start);
  };
  const audible = (placed: Placed[]) => placed.filter(({ clip, source }) => source.audio && clip.audio?.muted !== true);
  for (const track of timeline.tracks) {
    if (track.kind === "subtitles") continue;
    if (track.kind === "program") {
      const group = programGroup(timeline, track);
      if (!group) {
        throw unsupported(timeline.id, `Program track ${track.id} shows group ${track.group}, which the timeline does not have. Remove the track: \`frameshell track remove ${track.id} --force\`.`, {
          track: track.id,
        });
      }
      if (showsPicture(track)) {
        const layers = placeShots(track.clips, group, { grid, fps, sources, output, pictureless, edges: shotEdges });
        for (const edge of shotEdges) frames = Math.max(frames, edge);
        pictures.push({ program: true, placed: layers });
      } else {
        for (const shot of track.clips) frames = Math.max(frames, grid.frame(shot.start) + 1, grid.frame(shot.start + (shot.out - shot.in)));
      }
      // Every angle's sound plays under every shot, whatever the shot shows.
      for (const sound of programSound(track, group)) audio.push(audible(placeTrack(sound).map((placed) => ({ ...placed, exact: true as const }))));
      continue;
    }
    // The first picture layer is the base when it is a video track; a program track first leaves the base black.
    const placed = placeTrack(track, showsPicture(track) && pictures.length === 0);
    if (showsPicture(track)) pictures.push({ program: false, placed });
    audio.push(audible(placed));
  }
  if (frames === 0) {
    throw unsupported(timeline.id, `Timeline ${timeline.id} has no clips; add some first: \`frameshell clip add <track> <asset>\`.`, {});
  }
  const subtitles = scaledCaptions(subtitleTracks(timeline, (asset) => transcripts.get(asset) ?? null, fps, captions), variant);
  for (const track of subtitles) {
    if (track.unknownPreset !== null) {
      warnings.push(`Subtitle track ${track.track} names unknown style preset "${track.unknownPreset}"; it was rendered as ${track.style.preset}.`);
    }
    // Only assets with sound have words to show.
    const silent = track.missing.filter((asset) => sources.get(asset)?.audio === true);
    if (silent.length > 0) {
      warnings.push(
        `Subtitle track ${track.track} shows no words for ${silent.join(", ")}: no transcript. Run \`frameshell transcribe <asset>\` first.`,
      );
    }
  }
  const baseLayer = pictures[0]?.program === false ? pictures[0].placed : [];
  for (const placed of baseLayer) placed.bottom = true;
  // Nothing is below the base track to blur (ADR 0031).
  for (const placed of baseLayer) {
    if (!placed.glass) continue;
    delete placed.glass;
    warnings.push(`Clip ${placed.clip.id} is on the bottom picture track: nothing is below it, so its backdrop was not drawn.`);
  }
  // Nor to mix with (ADR 0059).
  for (const placed of baseLayer) {
    if (!placed.blend) continue;
    delete placed.blend;
    warnings.push(`Clip ${placed.clip.id} is on the bottom picture track: nothing is below it, so its blend mode was not applied.`);
  }
  // Shapes play on every video track (ADR 0030); a subject takes its plate clip's instead of its own.
  const plates = new Map<string, Placed>();
  for (const layer of pictures) {
    if (layer.program) continue;
    for (const placed of layer.placed) {
      if (placed.matte) continue;
      plates.set(placed.clip.id, placed);
      const { shape } = placed.clip;
      const host = hostShapes(placed.clip)[0];
      if (host) placed.hostShape = { shape: host.shape, cut: Math.round(host.at * fps), half: Math.round(host.half * fps) };
      if (!shape || !placed.lead) continue;
      placed.shapeIn = shape;
      const before = layer.placed.find((candidate) => candidate.next === placed);
      if (!before) continue;
      before.shapeOut = shape;
      if (!before.bottom) before.uncover = true;
    }
  }
  const upper = (baseLayer === pictures[0]?.placed ? pictures.slice(1) : pictures).map((layer) => layer.placed);
  // A subject of a plate clip (same id) takes that clip's shapes; a plain dissolve crossfades the two subjects.
  for (const placed of upper.flat()) {
    const plate = placed.matte ? plates.get(placed.clip.id) : undefined;
    if (!plate) continue;
    if (plate.shapeIn) placed.shapeIn = plate.shapeIn;
    if (plate.shapeOut) {
      // The shape uncovers it (pushed out, or wiped off by the inverse mask): it does not fade too.
      placed.shapeOut = plate.shapeOut;
      placed.uncover = true;
    }
  }
  const visible = ({ placed }: Span) => placed.source.video !== null && (isKeyed(placed.clip, "opacity") || placed.placement.opacity > 0);
  const whole = (placed: Placed): Span => ({ placed, from: placed.start - (placed.lead ?? 0), to: placed.end + (placed.trail ?? 0) });
  /**
   * {@link whole} cut where its masks and zooms end and start (an uncovered outgoing one and a nested clip's too): they
   * cost per pixel or per frame, only the frames they play over get them.
   */
  const wipeSplit = (placed: Placed): Span[] => {
    const { from, to } = whole(placed);
    const host = placed.hostShape;
    const cuts = [
      ...(perFrame(placed.shapeIn) ? [placed.start + (placed.lead ?? 0)] : []),
      ...(perFrame(placed.shapeOut) && (placed.uncover || placed.shapeOut?.kind === "zoom") ? [placed.end - (placed.trail ?? 0)] : []),
      ...(host && perFrame(host.shape) ? [host.cut - host.half, host.cut + host.half] : []),
    ].filter((cut) => cut > from && cut < to);
    const edges = [from, ...[...new Set(cuts)].sort((a, b) => a - b), to];
    return edges.slice(1).map((end, index) => ({ placed, from: edges[index]!, to: end }));
  };
  /** Frames each side of the end of `placed` that a push or zoom moves it out over: then it is a layer, not concatenated. */
  const pushedOut = (placed: Placed) => (placed.shapeOut?.kind === "push" || placed.shapeOut?.kind === "zoom" ? (placed.trail ?? 0) : 0);
  // A base clip filling the frame is concatenated from where its dissolve ends; its dissolving head is a layer over the clip before.
  // One with a chroma key is a layer over black instead: the concatenated base has no alpha.
  const fills = (placed: Placed) => isIdentityPlacement(placed.placement) && !placed.cut && !placed.chroma && !hasPictureKeys(placed.clip);
  const baseLayers = baseLayer.flatMap((placed): Span[] => {
    const lead = placed.lead ?? 0;
    if (!fills(placed)) return wipeSplit(placed);
    const pushed = pushedOut(placed);
    return [
      ...(lead > 0 ? [{ placed, from: placed.start - lead, to: placed.start + lead }] : []),
      ...(pushed > 0 ? [{ placed, from: placed.end - pushed, to: placed.end + pushed }] : []),
    ];
  });
  /** `spans` of `placed` cut to its windows: a subject is drawn only where a track behind its plate shows (ADR 0032). */
  const inWindows = (placed: Placed, spans: Span[]): Span[] =>
    placed.windows
      ? spans.flatMap((span) =>
          placed.windows!.flatMap(([a, b]): Span[] => {
            const from = Math.max(span.from, a);
            const to = Math.min(span.to, b);
            return to > from ? [{ ...span, from, to }] : [];
          }),
        )
      : spans;
  const overlays = [baseLayers, ...upper.map((layer) => layer.flatMap((placed) => inWindows(placed, wipeSplit(placed))))]
    .map((layer) => layer.filter(visible))
    .filter((layer) => layer.length > 0);
  for (const angle of pictureless) {
    warnings.push(`Multicam angle ${angle} has no picture; its tile stays black.`);
  }
  return {
    frames,
    base: baseLayer,
    video: baseLayer
      .filter(fills)
      .map((placed) => ({ placed, from: placed.start + (placed.lead ?? 0), to: placed.end + (placed.trail ?? 0) - 2 * pushedOut(placed) })),
    overlays,
    audio: audio.filter((track) => track.length > 0),
    shotEdges,
    subtitles: subtitles.filter((track) => track.cues.length > 0),
    warnings,
  };
}

/** What {@link placeShots} needs from the timeline layout in progress. */
interface ShotContext {
  grid: FrameGrid;
  fps: number;
  sources: ReadonlyMap<string, ExportSource>;
  output: Size;
  /** Collects angles (`<group>/<angle>`) whose asset has no picture. */
  pictureless: Set<string>;
  /** Collects the frames where shots start and end. */
  edges: number[];
}

/** Picture size assumed for an angle without a picture, so the layout of the others does not shift. */
const NO_PICTURE: Size = { width: 16, height: 9 };

/**
 * The pictures of a program track's shots as layers, shot by shot: each
 * angle's cropped picture from group time minus its offset, scaled into
 * its tile ({@link shotLayers}). Shots clamp at the next shot's start, like
 * overlapping clips. An angle that has not started yet at the shot's start
 * appears from its first frame; before that its tile shows what is below.
 */
function placeShots(shots: readonly ShotClip[], group: MulticamGroup, context: ShotContext): Placed[] {
  const { grid, fps, sources, output } = context;
  const sorted = [...shots].sort((a, b) => a.start - b.start);
  const out: Placed[] = [];
  sorted.forEach((shot, index) => {
    const start = grid.frame(shot.start);
    let end = Math.max(start + 1, grid.frame(shot.start + (shot.out - shot.in)));
    const next = sorted[index + 1];
    if (next) end = Math.min(end, grid.frame(next.start));
    if (end <= start) return;
    context.edges.push(start, end);
    const sizeOf = (asset: string): Size => {
      const video = sources.get(asset)?.video;
      return video ? { width: video.width, height: video.height } : NO_PICTURE;
    };
    for (const layer of shotLayers(shot, group, output, sizeOf)) {
      const angle = group.angles.find((candidate) => candidate.id === layer.angle)!;
      const source = sources.get(layer.asset);
      if (!source) throw new Error(`no export source for ${layer.asset}`);
      if (!source.video) {
        context.pictureless.add(`${group.id}/${angle.id}`);
        continue;
      }
      const from = shot.in - angle.offset;
      const to = shot.out - angle.offset;
      if (to <= 0) continue;
      const skipped = Math.max(0, -from);
      const first = Math.max(start, grid.frame(shot.start + skipped));
      if (first >= end) continue;
      out.push({
        clip: { id: `${shot.id}/${angle.id}`, type: "media", asset: layer.asset, start: shot.start + skipped, in: from + skipped, out: to },
        source,
        start: first,
        end,
        in: Math.round((from + skipped) * fps),
        speed: 1,
        placement: placementOf(undefined),
        tile: {
          crop: layer.crop,
          rect: layer.tile,
          backdrop: layer.backdrop,
          ...(angle.reframe ? { exact: true } : {}),
          ...(layer.reframe ? { move: { path: layer.reframe, clock: shot.in - shot.start } } : {}),
        },
      });
    }
  });
  return out;
}

/**
 * Filter chain appended to a graph rendering timeline frames [from, to)
 * that burns the subtitle cues showing there; empty when none does. The
 * graph's timestamps start at 0: they are moved to timeline time for the
 * `ass` filter, then back.
 */
function burnSubtitles(layout: Layout, from: number, to: number, fps: number): string {
  const showing = layout.subtitles.some((track) => track.cues.some((cue) => cue.start < to && cue.end > from));
  if (!showing) return "";
  const shift = from === 0 ? "" : `setpts=PTS+${num(from / fps)}/TB,`;
  const back = from === 0 ? "" : ",setpts=PTS-STARTPTS";
  return `,${shift}ass=filename=${SUBTITLES_FILE}:fontsdir=${FONTS_DIR}${back}`;
}

/** Asset prefix of a generated clip standing in as footage; never a real project path (those start with a folder). */
const GENERATED = "generated:";

/** A generated clip with a render, as the media clip playing that render; any other clip unchanged. */
function asFootage(clip: Clip, generated: ReadonlyMap<string, GeneratedSource>): Clip {
  if (clip.type === "media" || clip.type === "timeline" || !generated.has(clip.id)) return clip;
  const adapter = clip as AdapterClip;
  const clipIn = adapter.in ?? 0;
  return {
    id: adapter.id,
    type: "media",
    asset: `${GENERATED}${adapter.id}`,
    start: adapter.start,
    in: clipIn,
    out: clipIn + adapter.duration,
    ...(adapter.transform ? { transform: placementOf(adapter.transform) } : {}),
    // Same clock as the render (from `in`, speed 1), so keys and nested hosts carry over as they are.
    ...(adapter.keys ? { keys: adapter.keys } : {}),
    ...(nestingOf(adapter) ? { nesting: nestingOf(adapter) } : {}),
  } as MediaClip;
}

function generatedSource(render: GeneratedSource): ExportSource {
  // ADR 0002: alpha renders are VP9, which `pieceChain` decodes with libvpx.
  const codec = render.hasAlpha ? "vp9" : "h264";
  return { path: render.path, video: { codec, still: false, width: render.width, height: render.height }, audio: false };
}

function unsupported(timeline: string, message: string, data: { track?: string; clip?: string }): RpcError {
  return new RpcError(ErrorCode.ExportUnsupported, message, { timeline, ...data });
}

/**
 * Split [0, frames) into segments of about `target` frames. A segment ends
 * on a clip edge when one falls in its second half, else mid-clip (video
 * segments are independent encodes, so any frame is a clean boundary).
 */
function segmentBounds(frames: number, edges: number[], target: number): [number, number][] {
  const sorted = [...new Set(edges)].sort((a, b) => a - b);
  const bounds: [number, number][] = [];
  for (let from = 0; from < frames; ) {
    let to = Math.min(frames, from + target);
    if (to < frames) {
      const edge = sorted.filter((e) => e > from + target / 2 && e <= to).at(-1);
      if (edge !== undefined) to = edge;
    }
    bounds.push([from, to]);
    from = to;
  }
  return bounds;
}

/**
 * Filter graph rendering timeline frames [from, to): the base track's
 * untransformed clips (fitted, black between them), then every overlay layer
 * bottom first. One input per clip piece, seeked near its first frame; see
 * {@link pieceChain}. An overlay piece is scaled to its `layerRect` (the
 * preview places layers with the same function), given its opacity as
 * alpha, padded with transparent frames up to its first frame so it lines up
 * with the base frame by frame, and overlaid until it ends. The last line
 * has no output label.
 */
function videoGraph(layout: Layout, from: number, to: number, out: GraphTarget): { inputs: string[]; lines: string[] } {
  const { fps, width, height, pixFmt } = out;
  const rate = fpsRational(fps);
  const fit =
    `scale=${width}:${height}:force_original_aspect_ratio=decrease,` +
    `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,format=${pixFmt}`;
  const inputs: string[] = [];
  const lines: string[] = [];
  const labels: string[] = [];
  const black = (frames: number) => {
    const label = `p${labels.length}`;
    lines.push(`color=c=black:s=${width}x${height}:r=${rate},trim=end_frame=${frames},setsar=1,format=${pixFmt}[${label}]`);
    labels.push(label);
  };
  let cursor = from;
  for (const span of layout.video) {
    const { placed } = span;
    const start = Math.max(span.from, from);
    const end = Math.min(span.to, to);
    if (end <= start) continue;
    if (start > cursor) black(start - cursor);
    cursor = end;
    if (!placed.source.video) {
      black(end - start);
      continue;
    }
    const label = `p${labels.length}`;
    // Fades of the bottom track go to black: nothing is under it.
    const fades = fadeFilters(pictureRamps(placed, start, end, fps, false), false);
    const timed = fades.length > 0 ? [`setpts=PTS+${num(start / fps)}/TB`, ...fades, "setpts=PTS-STARTPTS"] : [];
    const fill = placed.cover ? `scale=${width}:${height},setsar=1,format=${pixFmt}` : fit;
    const cut = placed.cover ? staticCrop(placed.cover, false) : null;
    const rect = placed.cover ? { left: 0, top: 0, width, height } : layerRect(placed.source.video, { width, height }, out.project, placed.placement);
    const looked = lookedChain(placed, gradedChain(placed, start, end, fps, inputs, lines, label), cut, { start, end, rect }, out, label, lines);
    lines.push(`${[looked, fill, ...timed].join(",")}[${label}]`);
    labels.push(label);
  }
  if (to > cursor) black(to - cursor);
  const joined = labels.length === 1 ? `[${labels[0]}]null` : `${labels.map((l) => `[${l}]`).join("")}concat=n=${labels.length}:v=1:a=0`;

  const pieces = layout.overlays.flatMap((layer) =>
    layer.flatMap((span) => {
      const start = Math.max(span.from, from);
      const end = Math.min(span.to, to);
      return end > start ? [{ placed: span.placed, start, end }] : [];
    }),
  );
  if (pieces.length === 0) {
    lines.push(joined);
    return { inputs, lines };
  }
  lines.push(`${joined}[base]`);
  let below = "base";
  pieces.forEach(({ placed, start, end }, n) => {
    const rect = placed.tile?.rect ?? (placed.cover ? { left: 0, top: 0, width, height } : layerRect(placed.source.video!, { width, height }, out.project, placed.placement, placed.cut));
    // Grain is sized on the upright picture, before the turn.
    const upright = placed.cut ? layerRect(placed.source.video!, { width, height }, out.project, placed.placement) : rect;
    const { opacity } = placed.placement;
    const crop = placed.tile?.crop ?? placed.cover;
    const move = placed.tile?.move;
    const motion = placed.tile ? null : layerMotion(placed, start, end, from, out);
    const opacityKeys = !placed.tile && isKeyed(placed.clip, "opacity");
    const fades = placed.tile ? [] : fadeFilters(pictureRamps(placed, start, end, fps, true), true);
    const shape = placed.tile ? null : pieceShape(placed, start, end, rect, from, out);
    // Ramps, keyed scale, keyed opacity and a wipe read timeline seconds: the piece's timestamps move there and back.
    const zoomed = shape?.zoom ? zoomedLayer(placed, shape.zoom, start, end, from, rect, out) : null;
    const timed = motion?.scale !== undefined || zoomed !== null || opacityKeys || fades.length > 0 || shape?.mask !== undefined;
    const picture = placed.matte ? mattedPiece(placed, placed.matte, start, end, fps, inputs, lines, n) : gradedChain(placed, start, end, fps, inputs, lines, `o${n}`);
    const cut = move ? movingCrop(move.path, move.clock + start / fps, (end - start) / fps) : crop ? staticCrop(crop, placed.tile?.exact === true) : null;
    const head = [
      lookedChain(placed, picture, cut, { start, end, rect: upright }, out, `o${n}`, lines),
      ...(placed.cut ? cutFilters(placed.source.video!, placed.cut) : []),
      ...(timed ? [`setpts=PTS+${num(start / fps)}/TB`] : []),
      `${zoomed?.scale ?? motion?.scale ?? `scale=${rect.width}:${rect.height}`},setsar=1,format=rgba`,
      ...(placed.tile?.backdrop ? [`pad=${width}:${height}:${rect.left}:${rect.top}:black`] : []),
    ];
    /** What multiplies the piece's alpha after its picture: opacity (`name` = its keyed mixer), fades, a wipe, then its timing back. */
    const tail = (name: string) => [
      ...(opacityKeys ? [keyedOpacity(placed.clip, start, end, fps, name)] : opacity < 1 ? [`colorchannelmixer=aa=${num(opacity)}`] : []),
      ...fades,
      ...(shape?.mask ? [shape.mask] : []),
      ...(timed ? ["setpts=PTS-STARTPTS"] : []),
      ...(start > from ? [`tpad=start=${start - from}:color=black@0`] : []),
    ];
    const left = placed.tile?.backdrop ? 0 : rect.left;
    const top = placed.tile?.backdrop ? 0 : rect.top;
    const moved = motion?.x !== undefined || zoomed !== null || shape?.x !== undefined || shape?.y !== undefined;
    const axis = (base: string, offset: string | undefined) => (offset === undefined ? base : `${base}+${offset}`);
    const position = moved
      ? `x='${axis(zoomed?.x ?? motion?.x ?? String(left), shape?.x)}':y='${axis(zoomed?.y ?? motion?.y ?? String(top), shape?.y)}':eval=frame`
      : `x=${left}:y=${top}`;
    if (placed.glass) {
      lines.push(`${head.join(",")},split[c${n}][cm${n}]`, `[c${n}]${tail(`o${n}`).join(",") || "null"}[o${n}]`);
      below = backdropUnder(below, placed.glass, n, position, tail(`om${n}`), [start - from, end - from], to - from, out, lines);
    } else {
      lines.push(`${[...head, ...tail(`o${n}`)].join(",")}[o${n}]`);
    }
    const overlay = placed.blend
      ? blendedOver(below, placed.blend, n, position, [start - from, end - from], to - from, { width, height, rate }, lines)
      : `[${below}][o${n}]overlay=${position}:eof_action=pass:format=auto`;
    below = `b${n}`;
    lines.push(n === pieces.length - 1 ? `${overlay},format=${pixFmt}` : `${overlay}[${below}]`);
  });
  return { inputs, lines };
}

/**
 * The backdrop of overlay piece `n` (ADR 0031) laid on `below`; returns the new label below the piece. The mask is the
 * piece's own alpha cut at its layer's `threshold` (stream `[cm<n>]`, split off before opacity), then faded,
 * wiped and placed like the piece itself, so glass fades with its card. What is below is blurred (`gblur`), put
 * through {@link backdropMatrix} (saturate, then the scrim) and drawn back over itself through that mask. Blur and
 * matrix run only on the segment frames [`on[0]`, `on[1]`) the piece covers: elsewhere the mask is empty.
 */
function backdropUnder(
  below: string,
  backdrop: Backdrop,
  n: number,
  position: string,
  maskTail: readonly string[],
  on: [number, number],
  frames: number,
  out: GraphTarget,
  lines: string[],
): string {
  const { width, height } = out;
  const layer = backdropLayer(backdrop, out, out.project);
  const matrix = backdropMatrix(layer);
  const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const enable = on[0] > 0 || on[1] < frames ? `:enable='between(n,${on[0]},${on[1] - 1})'` : "";
  const mixer = matrix.every((value, i) => value === identity[i])
    ? []
    : [`colorchannelmixer=${MIXER_COEFFICIENTS.map((name, i) => `${name}=${num(matrix[i]!)}`).join(":")}${enable}`];
  const look = ["format=gbrp", ...(layer.sigma > 0 ? [`${backdropBlur(layer.sigma)}${enable}`] : []), ...mixer, "format=rgba"];
  lines.push(
    `[cm${n}]${[`lutrgb=a='gt(val,${layer.threshold})*255'`, ...maskTail].join(",")}[om${n}]`,
    `color=c=black@0:s=${width}x${height}:r=${fpsRational(out.fps)},format=rgba,trim=end_frame=${frames}[cv${n}]`,
    `[cv${n}][om${n}]overlay=${position}:eof_action=pass:format=rgb,alphaextract[bm${n}]`,
    `[${below}]split[bk${n}][bb${n}]`,
    `[bb${n}]${look.join(",")}[bg${n}]`,
    `[bg${n}][bm${n}]alphamerge[ba${n}]`,
    `[bk${n}][ba${n}]overlay=0:0:format=auto[k${n}]`,
  );
  return `k${n}`;
}

/**
 * The `gblur` of a backdrop at Gaussian `sigma` (output pixels). Default `steps=1` peaks 1.77x a Gaussian; 3 passes
 * give 1.15x, near the canvas `blur()` of the preview (shape test in export-render), at ~8 ms per pass per 1080p frame.
 */
export function backdropBlur(sigma: number): string {
  return `gblur=sigma=${num(sigma)}:steps=3`;
}

/** `colorchannelmixer` options of a row-major 3 x 3 RGB matrix, in order. */
const MIXER_COEFFICIENTS = ["rr", "rg", "rb", "gr", "gg", "gb", "br", "bg", "bb"] as const;

/**
 * {@link pieceChain} of a subject piece with `matte` as its alpha (ADR 0032): the matte read on the same frames (it
 * follows the proxy's grid, so frame n is source second n / fps like `pieceChain` picks), its luma scaled to the
 * source picture and merged in, multiplied with the picture's own alpha (the source's, a chroma key's) when it has one. Pushes the chains of both
 * inputs to `lines` and returns the start of the piece's chain.
 */
function mattedPiece(placed: Placed, matte: ExportSource, start: number, end: number, fps: number, inputs: string[], lines: string[], n: number): string {
  const { width, height } = placed.source.video!;
  const plate = gradedChain(placed, start, end, fps, inputs, lines, `o${n}`);
  // `extractplanes` keeps the luma bytes as they are: the matte is full range, a gray conversion would rescale it.
  lines.push(`${pieceChain({ ...placed, source: matte }, start, end, fps, inputs)},extractplanes=y,scale=${width}:${height}[sm${n}]`);
  if (!placed.source.video!.alpha && !placed.chroma) {
    lines.push(`${plate}[sp${n}]`);
    return `[sp${n}][sm${n}]alphamerge`;
  }
  lines.push(`${plate},format=rgba,split[sp${n}][sk${n}]`, `[sk${n}]alphaextract[sa${n}]`, `[sa${n}][sm${n}]blend=all_mode=multiply[sm${n}x]`);
  return `[sp${n}][sm${n}x]alphamerge`;
}

/**
 * Effective fades and dissolves of a track's clips that have any (`edgeTransitions`, ADR 0018 decision 4); null when
 * no clip asks for one, so timelines without transitions compile as before.
 */
function trackTransitions(track: ClipTrack, context: TransitionContext): Map<string, ClipEdges> | null {
  if (!track.clips.some((clip) => clip.dissolve !== undefined || clip.fadeIn !== undefined || clip.fadeOut !== undefined)) return null;
  const edges = edgeTransitions(track.clips, context);
  for (const [id, edge] of edges) if (edge.fadeIn === 0 && edge.fadeOut === 0 && edge.dissolve === 0) edges.delete(id);
  return edges;
}

/** What {@link edgeTransitions} needs about export sources: still images have unlimited handles. */
function exportTransitionContext(fps: number, sources: ReadonlyMap<string, ExportSource>): TransitionContext {
  const sourceDuration = (clip: Clip) => {
    if (!("asset" in clip)) return undefined;
    const source = sources.get(clip.asset);
    return source?.video?.still ? Number.POSITIVE_INFINITY : source?.duration;
  };
  return { fps, sourceDuration };
}

/**
 * Linear ramps (timeline seconds) multiplying `placed`'s picture on timeline frames [start, end): its fades
 * (`fadeWeight`) and, drawn as a layer (`layer`), its dissolve weights (`dissolveWeights`): the incoming clip rises
 * over its dissolve, the outgoing one falls unless it is on the bottom track; then the fades of the nested clips
 * it plays inside (`hostFades`). A ramp that leaves those frames as they are is left out. Ramps sit on the frame
 * grid, as the clip does.
 */
function pictureRamps(placed: Placed, start: number, end: number, fps: number, layer: boolean): Ramp[] {
  const ramps: Ramp[] = [];
  const add = (type: Ramp["type"], first: number, frames: number) => {
    const touched = type === "in" ? start < first + frames : end - 1 > first;
    if (frames > 0 && touched) ramps.push({ type, start: first / fps, length: frames / fps });
  };
  const fadeIn = Math.round((placed.edges?.fadeIn ?? 0) * fps);
  const fadeOut = Math.round((placed.edges?.fadeOut ?? 0) * fps);
  // A shape moves or masks the incoming picture instead of raising its opacity (ADR 0030).
  const lead = layer && !placed.shapeIn ? (placed.lead ?? 0) : 0;
  const trail = layer && !placed.bottom && !placed.shapeOut ? (placed.trail ?? 0) : 0;
  add("in", placed.start - lead, 2 * lead);
  add("in", placed.start, fadeIn);
  add("out", placed.end - fadeOut, fadeOut);
  add("out", placed.end - trail, 2 * trail);
  for (const host of hostFades(placed.clip, true)) {
    const hostOut = Math.round(host.fadeOut * fps);
    add("in", Math.round(host.start * fps), Math.round(host.fadeIn * fps));
    add("out", Math.round(host.end * fps) - hostOut, hostOut);
  }
  return ramps;
}

/** True when keys move `placed`'s layer: its `x`, `y` or `scale`, its own or a host's. */
function moves(placed: Placed): boolean {
  return isKeyed(placed.clip, "x") || isKeyed(placed.clip, "y") || isKeyed(placed.clip, "scale");
}

/**
 * Keyed placement of a layer piece on timeline frames [start, end) of a graph starting at frame `from`
 * (`placementAt` and `layerRect` as expressions, hosts composed): `scale` with `eval=frame` reading the piece's
 * timeline seconds, `overlay` x/y (unquoted) reading the graph's. Null when no `x`, `y` or `scale` keys move the clip.
 */
function layerMotion(placed: Placed, start: number, end: number, from: number, out: GraphTarget): { scale?: string; x: string; y: string } | null {
  const { clip } = placed;
  if (!moves(placed)) return null;
  const { fps, width, height } = out;
  const video = placed.source.video!;
  const first = start / fps;
  const last = (end - 1) / fps;
  const fit = Math.min(width / video.width, height / video.height);
  const time = from === 0 ? "t" : `(${num(from / fps)}+t)`;
  const { x, y } = layerOrigin(placed, time, first, last, out, ["overlay_w", "overlay_h"]);
  if (!isKeyed(clip, "scale")) return { x, y };
  const factor = placementExpressions(clip, "t", first, last).scale;
  const box = turnedSize(video, placed.cut?.rotation ?? 0);
  const side = (fitted: number) => `'max(1,floor(${num(fitted)}*(${factor})+0.5))'`;
  return { scale: `scale=w=${side(box.width * fit)}:h=${side(box.height * fit)}:eval=frame`, x, y };
}

/**
 * Top-left corner, in output pixels, of a keyed layer at timeline second `time` (an expression), valid for timeline
 * seconds [`first`, `last`]; `own` names the layer's width and height in the expression's filter.
 */
function layerOrigin(placed: Placed, time: string, first: number, last: number, out: GraphTarget, own: [string, string]): { x: string; y: string } {
  const { width, height, project } = out;
  const at = placementExpressions(placed.clip, time, first, last);
  const axis = (value: string, size: number, projectSize: number, side: string) => `floor(${num(size / 2)}+(${value})*${size}/${projectSize}-${side}/2+0.5)`;
  return { x: axis(at.x, width, project.width, own[0]), y: axis(at.y, height, project.height, own[1]) };
}

/**
 * What a shaped dissolve (ADR 0030, `shapeAt`) does to a piece on timeline frames [start, end) of a graph starting at
 * frame `from`: `x`/`y`, a push's pixel offsets as `overlay` expressions of the graph's `t`; `mask`, a wipe, iris, slats
 * or grid `geq` on the incoming layer (and the inverse on an uncovered outgoing one), reading the frame time `T` as
 * timeline seconds; `zoom`, a zoom's scale and pixel shift (as {@link zoomExpressions}, composed) at a given time
 * expression. A nested clip's shape (`hostShape`) moves or cuts its clips as an incoming picture. Null when none applies.
 */
function pieceShape(placed: Placed, start: number, end: number, rect: LayerRect, from: number, out: GraphTarget): PieceShape | null {
  const { fps, width, height } = out;
  const time = from === 0 ? "t" : `(${num(from / fps)}+t)`;
  const xs: string[] = [];
  const ys: string[] = [];
  let mask: string | undefined;
  const zooms: ((time: string) => { s: string; tx: string; ty: string })[] = [];
  const side = (shape: TransitionShape | undefined, cut: number, half: number, which: "incoming" | "outgoing") => {
    if (!shape || half <= 0 || end <= cut - half || start >= cut + half) return;
    const progress = (at: string) => shapeProgressExpression(cut / fps, half / fps, at);
    if (shape.kind === "zoom") {
      zooms.push((at) => zoomExpressions(shape, which, progress(at), width, height));
    } else if (shape.kind === "push") {
      const offsets = shapeOffsets(shape, which, progress(time), width, height);
      if (offsets.x) xs.push(offsets.x);
      if (offsets.y) ys.push(offsets.y);
    } else if (which === "incoming" || placed.uncover) {
      // A keyed layer moves: its corner is an expression of the frame time and the frame's own size.
      const corner = moves(placed) ? layerOrigin(placed, "T", start / fps, (end - 1) / fps, out, ["W", "H"]) : { x: num(rect.left), y: num(rect.top) };
      // The base's outgoing clip is covered by the incoming one; an upper track's or a subject's is uncovered.
      const alpha = maskAlpha(shape)(shape, progress("T"), corner.x, corner.y, width, height, which === "outgoing");
      mask = mask ? `${mask},${alpha}` : alpha;
    }
  };
  side(placed.shapeIn, placed.start, placed.lead ?? 0, "incoming");
  side(placed.shapeOut, placed.end, placed.trail ?? 0, "outgoing");
  if (placed.hostShape) side(placed.hostShape.shape, placed.hostShape.cut, placed.hostShape.half, "incoming");
  if (xs.length === 0 && ys.length === 0 && mask === undefined && zooms.length === 0) return null;
  // Zooms in turn: the earlier one acts on what the later one drew (M1 after M2), so scale = s1*s2 and shift = tx1 + s1*tx2.
  const zoom =
    zooms.length === 0
      ? undefined
      : (at: string) =>
          zooms.map((one) => one(at)).reduce((total, next) => ({ s: `${total.s}*${next.s}`, tx: `${total.tx}+${total.s}*(${next.tx})`, ty: `${total.ty}+${total.s}*(${next.ty})` }));
  return { ...(xs.length > 0 ? { x: xs.join("+") } : {}), ...(ys.length > 0 ? { y: ys.join("+") } : {}), ...(mask ? { mask } : {}), ...(zoom ? { zoom } : {}) };
}

/** What a shaped dissolve does to one piece ({@link pieceShape}). */
interface PieceShape {
  x?: string;
  y?: string;
  mask?: string;
  zoom?: (time: string) => { s: string; tx: string; ty: string };
}

/**
 * Size and position of a piece under a zoom (ADR 0030): `scale` with `eval=frame` reading the piece's timeline seconds
 * (its size times the zoom's scale, with its own keyed scale), `overlay` x/y (unquoted) reading the graph's time: the
 * layer's centre goes where the zoom's map puts it, `s*centre + shift`.
 */
function zoomedLayer(placed: Placed, zoom: NonNullable<PieceShape["zoom"]>, start: number, end: number, from: number, rect: LayerRect, out: GraphTarget): { scale: string; x: string; y: string } {
  const { fps, width, height, project } = out;
  const time = from === 0 ? "t" : `(${num(from / fps)}+t)`;
  const keyed = moves(placed);
  const at = placementExpressions(placed.clip, time, start / fps, (end - 1) / fps);
  const centre = (value: string, size: number, projectSize: number, own: number) => (keyed ? `(${num(size / 2)}+(${value})*${size}/${projectSize})` : `(${num(own)})`);
  const grown = zoom("t");
  const sized = (fitted: number) => {
    const factor = isKeyed(placed.clip, "scale") ? `(${placementExpressions(placed.clip, "t", start / fps, (end - 1) / fps).scale})*` : "";
    return `'max(1,floor(${num(fitted)}*${factor}(${grown.s})+0.5))'`;
  };
  const video = placed.source.video!;
  const box = turnedSize(video, placed.cut?.rotation ?? 0);
  const fit = Math.min(width / video.width, height / video.height);
  const [w0, h0] = isKeyed(placed.clip, "scale") ? [box.width * fit, box.height * fit] : [rect.width, rect.height];
  const moved = zoom(time);
  const place = (cx: string, shift: string, own: string) => `floor((${moved.s})*${cx}+(${shift})-${own}/2+0.5)`;
  return {
    scale: `scale=w=${sized(w0)}:h=${sized(h0)}:eval=frame`,
    x: place(centre(at.x, width, project.width, rect.left + rect.width / 2), moved.tx, "overlay_w"),
    y: place(centre(at.y, height, project.height, rect.top + rect.height / 2), moved.ty, "overlay_h"),
  };
}

/** True when `shape` needs work on every frame it plays over: a per-pixel mask or a zoom's scale (a push is only an offset). */
function perFrame(shape: TransitionShape | undefined): boolean {
  return shape !== undefined && shape.kind !== "push";
}

/** The `geq` alpha of a shape that cuts the picture with a per-pixel mask (everything but push and zoom). */
function maskAlpha(shape: TransitionShape): typeof wipeAlpha {
  return shape.kind === "iris" ? irisAlpha : shape.kind === "slats" ? slatsAlpha : shape.kind === "grid" ? gridAlpha : wipeAlpha;
}

/**
 * Filters that crop and turn a `source`-sized picture: what is cut off turns transparent, so the picture keeps its
 * center and size, and the frame grows to its {@link turnedSize}. Quarter turns move pixels without resampling them.
 */
function cutFilters(source: Size, cut: PictureCut): string[] {
  const { left, top, width, height } = croppedRect(source, cut.crop);
  const whole = width === source.width && height === source.height;
  const box = turnedSize(source, cut.rotation);
  const turn =
    cut.rotation === 0
      ? []
      : cut.rotation === 90
        ? ["transpose=clock"]
        : cut.rotation === -90
          ? ["transpose=cclock"]
          : cut.rotation === 180
            ? ["hflip", "vflip"]
            : [`rotate=a=${num(cut.rotation)}*PI/180:ow=${box.width}:oh=${box.height}:c=black@0`];
  return ["format=rgba", ...(whole ? [] : [`crop=${width}:${height}:${left}:${top}`, `pad=${source.width}:${source.height}:${left}:${top}:black@0`]), ...turn];
}

/**
 * `crop` filter cutting `crop`. Chroma subsampling rounds an odd edge down;
 * `exact` keeps it, only when asked and needed so unreframed output stays as it was.
 */
function staticCrop(crop: LayerRect, exact: boolean): string {
  const odd = crop.left % 2 !== 0 || crop.top % 2 !== 0;
  return `crop=${crop.width}:${crop.height}:${crop.left}:${crop.top}${exact && odd ? ":exact=1" : ""}`;
}

/**
 * `crop` filter cutting `path` ({@link cropAt} in `@frameshell/schema`) for a
 * piece whose first frame shows group second `from` and that lasts `length`
 * seconds: the group second is `from + t` (piece timestamps start at 0), the
 * edges are the same straight lines between keys, rounded and clamped. Keys
 * outside the piece are left out but for the one on each side. `exact`
 * keeps odd edges, which chroma subsampling would otherwise round down.
 */
function movingCrop(path: CropPath, from: number, length: number): string {
  const to = from + length;
  const before = path.keys.filter((key) => key.at <= from).at(-1);
  const after = path.keys.find((key) => key.at >= to);
  const keys = [...(before ? [before] : []), ...path.keys.filter((key) => key.at > from && key.at < to), ...(after && after !== before ? [after] : [])];
  const group = `(${num(from)}+t)`;
  const edge = (value: (key: CropPath["keys"][number]) => number, size: number, [lo, hi]: readonly [number, number]) => {
    if (lo === hi) return String(lo);
    const at = (index: number) => num(keys[index]!.at);
    const v = (index: number) => value(keys[index]!);
    let line = num(v(keys.length - 1));
    for (let index = keys.length - 2; index >= 0; index--) {
      const slope = (v(index + 1) - v(index)) / (keys[index + 1]!.at - keys[index]!.at);
      line = `if(lt(${group},${at(index + 1)}),${num(v(index))}+${num(slope)}*(${group}-${at(index)}),${line})`;
    }
    if (keys.length > 1) line = `if(lt(${group},${at(0)}),${num(v(0))},${line})`;
    return `'clip(round(${line}-${num(size / 2)}),${lo},${hi})'`;
  };
  const x = edge((key) => key.x, path.width, path.left);
  const y = edge((key) => key.y, path.height, path.top);
  return `crop=w=${path.width}:h=${path.height}:x=${x}:y=${y}:exact=1`;
}

/**
 * Start of the filter chain yielding exactly frames [start, end) of
 * `placed`, timestamps from 0 at the output rate; its input args are
 * appended to `inputs`. The piece's timestamps are shifted so its first
 * frame is at 0 and divided by the speed; `fps` then picks the source frame
 * nearest to every output frame (the proxy clock: frame n = source n / fps,
 * SPEC §6.3) and `trim` keeps exactly the piece's frames.
 */
function pieceChain(placed: Placed, start: number, end: number, fps: number, inputs: string[]): string {
  // Frames [lo, hi) have material; outside, the edge frame holds.
  const lo = placed.start - (placed.hold ? 0 : (placed.reach?.before ?? Number.POSITIVE_INFINITY));
  const hi = placed.end + (placed.hold ? 0 : (placed.reach?.after ?? Number.POSITIVE_INFINITY));
  if (start >= lo && end <= hi) return sourceChain(placed, start, end, fps, inputs);
  // A render holds its first and last frame for the handles, and a shaped dissolve the frames past its handles:
  // draw what there is (one edge frame at least), clone the rest.
  const frames = end - start;
  if (end <= lo) return `${sourceChain(placed, lo, lo + 1, fps, inputs)},tpad=start=${frames - 1}:start_mode=clone`;
  if (start >= hi) return `${sourceChain(placed, hi - 1, hi, fps, inputs)},tpad=stop=${frames - 1}:stop_mode=clone`;
  const first = Math.max(start, lo);
  const last = Math.min(end, hi);
  const pad = [...(first > start ? [`start=${first - start}:start_mode=clone`] : []), ...(end > last ? [`stop=${end - last}:stop_mode=clone`] : [])];
  return `${sourceChain(placed, first, last, fps, inputs)},tpad=${pad.join(":")}`;
}

/**
 * `picture` (a graded chain) cut by `crop` (a `crop` filter, null for none), then darkened by the clip's vignette and
 * grained (ADR 0043 order: grade, vignette, grain) on the picture as it shows; the plates' lines go to `lines`, named
 * after `label`. In `gbrap` from before the crop, so the crop keeps odd edges and the plates' size is the crop's.
 */
function lookedChain(placed: Placed, picture: string, crop: string | null, piece: LookedPiece, out: GraphTarget, label: string, lines: string[]): string {
  if ((!placed.vignette && !placed.grain) || placed.tile) return crop ? `${picture},${crop}` : picture;
  const rate = fpsRational(out.fps);
  const size = placed.cover ?? placed.source.video!;
  let chain = [picture, "format=gbrap", ...(crop ? [crop] : [])].join(",");
  if (placed.vignette) chain = vignettedPicture(chain, size, placed.vignette, rate, label, lines);
  if (placed.grain) {
    // Grain cells are project pixels of the layer as placed (keys and zooms aside), whatever the source's size.
    const layer = { width: (piece.rect.width * out.project.width) / out.width, height: (piece.rect.height * out.project.height) / out.height };
    const plate = grainPlate(placed.grain.size, layer, size);
    chain = grainedPicture(chain, size, plate, placed.grain, rate, grainPhase(piece.start), piece.end - piece.start, label, lines);
  }
  return chain;
}

/** Where a piece given to {@link lookedChain} plays: timeline frames [start, end) and its layer in output pixels. */
interface LookedPiece {
  start: number;
  end: number;
  rect: LayerRect;
}

/**
 * {@link pieceChain}, then the clip's chroma key (ADR 0057) and its colour grade (ADR 0031) at the source's own size,
 * before crop, scale, alpha and shape, as the preview keys and grades the decoded picture before it places it. `lut3d`
 * on 8-bit RGBA: the preview's shader samples the same tables the same way (`applyGradeTable`). The conversion to RGB
 * is ffmpeg's automatic one. A key's branches go to `lines`, named after `label`.
 */
function gradedChain(placed: Placed, start: number, end: number, fps: number, inputs: string[], lines: string[], label: string): string {
  let chain = pieceChain(placed, start, end, fps, inputs);
  if (placed.chroma) chain = keyedPicture(chain, placed.chroma, placed.source.video!.alpha === true, label, lines);
  return placed.grade === undefined ? chain : `${chain},format=rgba,lut3d=file=${placed.grade}:interp=trilinear`;
}

/**
 * `picture` through the two tables of a chroma key: one gives the colour left, the other its alpha as a grey, which is
 * merged in, multiplied with the picture's own alpha when it has one (`alpha`).
 */
function keyedPicture(picture: string, key: ChromaKeyFile, alpha: boolean, label: string, lines: string[]): string {
  const name = (part: string) => `${label}k${part}`;
  lines.push(
    `${picture},format=rgba,split=${alpha ? 3 : 2}[${name("c")}][${name("m")}]${alpha ? `[${name("s")}]` : ""}`,
    `[${name("c")}]lut3d=file=${key.color}:interp=trilinear[${name("d")}]`,
    `[${name("m")}]lut3d=file=${key.alpha}:interp=trilinear,extractplanes=g[${name("a")}]`,
  );
  if (alpha) lines.push(`[${name("s")}]alphaextract[${name("t")}]`, `[${name("a")}][${name("t")}]blend=all_mode=multiply[${name("b")}]`);
  return `[${name("d")}][${name(alpha ? "b" : "a")}]alphamerge`;
}

/** {@link pieceChain} reading only the source: frames past the source's end repeat its last one. */
function sourceChain(placed: Placed, start: number, end: number, fps: number, inputs: string[]): string {
  const rate = fpsRational(fps);
  const frames = end - start;
  const video = placed.source.video!;
  const index = inputs.filter((arg) => arg === "-i").length;
  let shift: number;
  if (video.still) {
    inputs.push("-loop", "1", "-framerate", rate, "-t", num(frames / fps + SEEK_PREROLL_SECONDS), "-i", placed.source.path);
    shift = 0;
  } else {
    // Source frame (project fps) shown at the piece's first frame.
    const first = placed.in + (start - placed.start) * placed.speed;
    const seekFrame = Math.max(0, Math.floor(first - SEEK_PREROLL_SECONDS * fps));
    shift = (first - seekFrame) / fps;
    const length = shift + (frames * placed.speed) / fps + SEEK_PREROLL_SECONDS;
    // ADR 0002: the native vp9 decoder drops alpha; libvpx keeps it.
    const decoder = video.codec === "vp9" ? ["-c:v", "libvpx-vp9"] : [];
    inputs.push(...decoder, "-ss", num(seekFrame / fps), "-t", num(length), "-i", placed.source.path);
  }
  const speed = placed.speed === 1 ? "" : `/${num(placed.speed)}`;
  // A tail handle may reach the last frame of a stream a little shorter than the probed duration.
  const tail = end > placed.end && !video.still ? `,tpad=stop=${end - placed.end}:stop_mode=clone` : "";
  return `[${index}:v:0]setpts=(PTS-${num(shift)}/TB)${speed},fps=${rate}:start_time=0${tail},trim=end_frame=${frames},setpts=PTS-STARTPTS`;
}

/**
 * Audio items per track in output samples. Boundaries are rounded from
 * frame times once, so every track sums to exactly the video length. A clip
 * whose dissolve overlaps the clip before it (ADR 0018 decision 3) goes to
 * another sequence of its track, so both play through the crossfade.
 */
function audioPlan(layout: Layout, fps: number, sampleRate: number): Omit<RenderPlan["audio"], "codec" | "truePeak"> {
  const at = (frame: number) => Math.round((frame / fps) * sampleRate);
  const samples = at(layout.frames);
  const inputs: string[] = [];
  /** One sequence of a track; `joinable` is its last item when that is a program sound, with its start sample, for joining the next shot to it. */
  interface Lane {
    items: AudioItem[];
    cursor: number;
    joinable: { item: Extract<AudioItem, { kind: "clip" }>; start: number } | null;
  }
  const tracks = layout.audio.flatMap((track) => {
    const lanes: Lane[] = [{ items: [], cursor: 0, joinable: null }];
    /** First sample of `placed`, as this plan places it. */
    const startOf = (placed: Placed) => (placed.exact ? soundSamples(placed.clip, sampleRate).start : at(placed.start));
    for (const placed of track) {
      const lead = placed.lead ?? 0;
      const trail = placed.trail ?? 0;
      const exact = placed.exact ? soundSamples(placed.clip, sampleRate) : null;
      // Program sound: exact samples of the clip's seconds, clamped to the video's length, the previous item and the next clip.
      // Any other clip: frame samples, never before the previous item ends, so a track never outlasts the video.
      const planned = exact ? exact.start : at(placed.start - lead);
      let lane = lanes[0]!;
      if (lead > 0) {
        lane = lanes.find((candidate) => candidate.cursor <= planned) ?? { items: [], cursor: 0, joinable: null };
        if (!lanes.includes(lane)) lanes.push(lane);
      }
      const { cursor } = lane;
      const start = Math.min(samples, Math.max(cursor, planned));
      const end = exact ? Math.min(samples, exact.end, placed.next ? startOf(placed.next) : samples) : at(placed.end + trail);
      if (end <= start) continue;
      const skipped = start - planned;
      // Source samples the head handle reads before the clip's `in`.
      const head = Math.round((at(placed.start) - planned) * placed.speed);
      const from = exact ? exact.in + skipped : Math.round((placed.in / fps) * sampleRate) - head + Math.round(skipped * placed.speed);
      const sourceSamples = exact
        ? end - start
        : Math.round(((placed.end + trail - placed.start) / fps) * placed.speed * sampleRate) + head - Math.round(skipped * placed.speed);
      const path = placed.sound ?? placed.source.path;
      let input = inputs.indexOf(path);
      if (input === -1) input = inputs.push(path) - 1;
      const previous = lane.joinable;
      // A sound running on across a shot change stays one item: shots switch pictures, the edge fade belongs to real cuts (as in the preview).
      if (
        exact &&
        previous &&
        start - cursor <= 1 &&
        previous.item.input === input &&
        previous.item.gainDb === staticGain(placed.clip) &&
        Math.abs(from - previous.item.to) <= 1
      ) {
        previous.item.samples = end - previous.start;
        previous.item.to = previous.item.from + previous.item.samples;
        lane.cursor = end;
        continue;
      }
      if (start > cursor) lane.items.push({ kind: "silence", samples: start - cursor });
      const { ramps, fade } = soundRamps(placed, start, fps, at, sampleRate);
      const gainKeys = !exact && isKeyed(placed.clip, "gain");
      const item: Extract<AudioItem, { kind: "clip" }> = {
        kind: "clip",
        clip: placed.clip.id,
        input,
        from,
        to: from + sourceSamples,
        speed: placed.speed,
        gainDb: gainKeys ? 0 : staticGain(placed.clip),
        samples: end - start,
        ...(ramps.length > 0 ? { ramps } : {}),
        ...(gainKeys ? { gain: gainExpression(placed.clip, `(${num(start / sampleRate)}+t)`, start / sampleRate, end / sampleRate) } : {}),
        ...(fade ? { fade } : {}),
      };
      lane.items.push(item);
      lane.joinable = exact ? { item, start } : null;
      lane.cursor = end;
    }
    return lanes.map((lane) => (samples > lane.cursor ? [...lane.items, { kind: "silence" as const, samples: samples - lane.cursor }] : lane.items));
  });
  return { sampleRate, samples, inputs, tracks };
}

/**
 * Equal-power ramps of `placed`'s sound, in samples from its item's first sample `first` (`fadeWeight` and
 * `dissolveWeights` with `sound`): the incoming crossfade over its dissolve, its fades, the outgoing
 * crossfade under the next clip's dissolve, its sample-accurate `audio` fades, and the fades of the nested clips it
 * plays inside (`hostFades`); those that began before the item come back as `fade` instead. `at` puts a timeline frame
 * on the sample grid.
 */
function soundRamps(placed: Placed, first: number, fps: number, at: (frame: number) => number, rate: number): { ramps: Ramp[]; fade?: string } {
  const ramps: Ramp[] = [];
  // Host fades that began before the item: `afade` cannot start before its input, so they become a `volume` factor of `t`.
  const factors: string[] = [];
  /** Ramp over timeline samples `[from, to)`. */
  const addSamples = (type: Ramp["type"], from: number, to: number) => {
    // An item clamped later by the one before it (hand-edited overlap) starts its ramp where it starts.
    const start = Math.max(first, from);
    if (to > start) ramps.push({ type, start: start - first, length: to - start });
  };
  /** Ramp over timeline frames `[from, to)`. */
  const add = (type: Ramp["type"], from: number, to: number) => addSamples(type, at(from), at(to));
  const lead = placed.lead ?? 0;
  const trail = placed.trail ?? 0;
  add("in", placed.start - lead, placed.start + lead);
  add("in", placed.start, placed.start + Math.round((placed.edges?.fadeIn ?? 0) * fps));
  add("out", placed.end - Math.round((placed.edges?.fadeOut ?? 0) * fps), placed.end);
  add("out", placed.end - trail, placed.end + trail);
  // Sample-accurate fades (`audio.fadeInMs`/`fadeOutMs`): `audioFadeGain` is the preview's twin of these two ramps.
  const fades = placed.exact ? null : audioFades(placed.clip.audio, at(placed.start), at(placed.end), rate, { in: lead > 0, out: trail > 0 });
  if (fades) {
    addSamples("in", fades.start, fades.start + fades.fadeIn);
    addSamples("out", fades.end - fades.fadeOut, fades.end);
  }
  const quarter = num(Math.PI / 2);
  const addHost = (type: Ramp["type"], from: number, to: number) => {
    if (at(to) <= at(from) || at(from) >= first) return add(type, from, to);
    if (at(to) <= first) return;
    const length = num((at(to) - at(from)) / rate);
    factors.push(
      type === "in"
        ? `sin(${quarter}*min(1,(t+${num((first - at(from)) / rate)})/${length}))`
        : `sin(${quarter}*max(0,(${num((at(to) - first) / rate)}-t)/${length}))`,
    );
  };
  for (const host of hostFades(placed.clip)) {
    const hostStart = Math.round(host.start * fps);
    const hostEnd = Math.round(host.end * fps);
    addHost("in", hostStart, hostStart + Math.round(host.fadeIn * fps));
    addHost("out", hostEnd - Math.round(host.fadeOut * fps), hostEnd);
  }
  return factors.length > 0 ? { ramps, fade: factors.join("*") } : { ramps };
}

/**
 * One continuous audio graph (SPEC §3.5 step 4) ending in `[mix]`: every
 * input decoded once on the source clock (same filter as the PCM sidecar;
 * a mono bake is spread to both channels at full level), split per clip,
 * `atrim` to the clip's source samples, `atempo` for speed, padded or cut to its exact timeline length, a short fade at both edges so
 * no cut clicks, tracks concatenated and mixed.
 */
function audioGraph(audio: RenderPlan["audio"]): { inputs: string[]; lines: string[] } {
  const { sampleRate: rate } = audio;
  const format = `aformat=sample_fmts=fltp:sample_rates=${rate}:channel_layouts=stereo`;
  const uses = audio.inputs.map(() => 0);
  for (const item of audio.tracks.flat()) if (item.kind === "clip") uses[item.input]!++;
  const lines = audio.inputs.map((path, input) => {
    const outs = Array.from({ length: uses[input]! }, (_, n) => `[i${input}c${n}]`).join("");
    const spread = isBake(path) && SIDECAR_CHANNELS === 1 ? "pan=stereo|c0=c0|c1=c0," : "";
    return `[${input}:a:0]${spread}aresample=${rate}:async=1:first_pts=0,${format},asplit=${uses[input]}${outs}`;
  });
  const taken = audio.inputs.map(() => 0);
  const trackLabels = audio.tracks.map((items, t) => {
    const labels = items.map((item, n) => {
      const label = `t${t}i${n}`;
      if (item.kind === "silence") {
        lines.push(`anullsrc=r=${rate}:cl=stereo,atrim=end_sample=${item.samples},${format}[${label}]`);
        return label;
      }
      const fade = Math.max(1, Math.min(Math.round(EDGE_FADE_SECONDS * rate), Math.floor(item.samples / 2)));
      // atempo returns up to a few ms less than asked: feed it more source, cut the output to length.
      const tail = item.speed === 1 ? 0 : Math.round(ATEMPO_TAIL_SECONDS * rate * item.speed);
      const chain = [
        `atrim=start_sample=${Math.max(0, item.from)}:end_sample=${item.to + tail}`,
        "asetpts=PTS-STARTPTS",
        // A shaped dissolve reaching before the source's first sample (its picture holds, ADR 0030) hears silence there.
        ...(item.from < 0 ? [`adelay=delays=${-item.from}S:all=1`] : []),
        ...tempo(item.speed),
        ...(item.gain !== undefined || item.fade !== undefined
          ? [`asetnsamples=n=${GAIN_FRAME_SAMPLES}:p=0`, gainVolume(item.gain ?? num(item.gainDb), item.fade)]
          : item.gainDb === 0
            ? []
            : [`volume=${num(item.gainDb)}dB`]),
        `apad=whole_len=${item.samples}`,
        `atrim=end_sample=${item.samples}`,
        ...(item.ramps ?? []).map((ramp) => `afade=t=${ramp.type}:ss=${ramp.start}:ns=${ramp.length}:curve=qsin`),
        `afade=t=in:ss=0:ns=${fade}`,
        `afade=t=out:ss=${item.samples - fade}:ns=${fade}`,
      ];
      lines.push(`[i${item.input}c${taken[item.input]!++}]${chain.join(",")}[${label}]`);
      return label;
    });
    const track = `t${t}`;
    lines.push(`${labels.map((l) => `[${l}]`).join("")}concat=n=${labels.length}:v=0:a=1[${track}]`);
    return track;
  });
  if (trackLabels.length === 0) {
    lines.push(`anullsrc=r=${rate}:cl=stereo,atrim=end_sample=${audio.samples},${format}[mix]`);
  } else if (trackLabels.length === 1) {
    lines.push(`[${trackLabels[0]}]anull[mix]`);
  } else {
    lines.push(`${trackLabels.map((l) => `[${l}]`).join("")}amix=inputs=${trackLabels.length}:duration=longest:normalize=0[mix]`);
  }
  const raw = ["-f", "s16le", "-ar", String(SIDECAR_SAMPLE_RATE), "-ac", String(SIDECAR_CHANNELS)];
  const inputs = audio.inputs.flatMap((path) => (isBake(path) ? [...raw, "-i", path] : ["-vn", "-i", path]));
  return { inputs, lines };
}

/** True for an audio effects bake input (`AUDIO_FX_DIR`): raw PCM, which ffmpeg cannot probe. */
function isBake(path: string): boolean {
  return path.endsWith(".pcm");
}

/** `atempo` chain for `speed`; each stage accepts 0.5 to 100. */
function tempo(speed: number): string[] {
  if (speed === 1) return [];
  const stages: string[] = [];
  let rest = speed;
  while (rest < 0.5) {
    stages.push("atempo=0.5");
    rest /= 0.5;
  }
  while (rest > 100) {
    stages.push("atempo=100");
    rest /= 100;
  }
  stages.push(`atempo=${num(rest)}`);
  return stages;
}

function videoCodecArgs(preset: ExportPreset): string[] {
  const { codec, crf, bitrateKbps } = preset.video;
  const rate =
    crf !== undefined
      ? ["-crf", String(crf), ...(bitrateKbps ? ["-maxrate", `${bitrateKbps}k`, "-bufsize", `${bitrateKbps * 2}k`] : [])]
      : bitrateKbps
        ? ["-b:v", `${bitrateKbps}k`]
        : [];
  switch (codec) {
    case "h264":
      return ["-c:v", "libx264", "-preset", "medium", "-profile:v", "high", "-pix_fmt", "yuv420p", ...rate];
    case "h265":
      return ["-c:v", "libx265", "-preset", "medium", "-tag:v", "hvc1", "-pix_fmt", "yuv420p", ...rate];
    case "vp9":
      // Constant quality in libvpx needs -b:v 0 unless a bitrate is set.
      return ["-c:v", "libvpx-vp9", "-row-mt", "1", "-pix_fmt", "yuv420p", ...(bitrateKbps ? [] : ["-b:v", "0"]), ...rate];
    case "prores":
      return ["-c:v", "prores_ks", "-profile:v", "3", "-pix_fmt", "yuv422p10le"];
    case "gif":
      // Lossless temp for the palette passes (ADR 0039): compression noise would defeat the GIF's diff rectangles.
      return ["-c:v", "ffv1", "-level", "3", "-pix_fmt", "bgr0"];
  }
}

/** AAC bitrate of a `final` export. */
const FINAL_AAC_KBPS = 320;

/** The bitrate the encoder gets: `aacKbps` replaces the preset's own AAC bitrate. */
function audioBitrateKbps(audio: NonNullable<ExportPreset["audio"]>, aacKbps?: number): number | undefined {
  return audio.codec === "aac" && aacKbps ? aacKbps : audio.bitrateKbps;
}

/** `aacKbps` replaces the preset's own AAC bitrate. */
function audioCodecArgs(audio: NonNullable<ExportPreset["audio"]>, rate: number, aacKbps?: number): string[] {
  const { codec } = audio;
  const bitrateKbps = audioBitrateKbps(audio, aacKbps);
  const bitrate = bitrateKbps ? ["-b:a", `${bitrateKbps}k`] : [];
  switch (codec) {
    case "aac":
      return ["-c:a", "aac", ...bitrate, "-ar", String(rate)];
    case "opus":
      return ["-c:a", "libopus", ...bitrate, "-ar", String(rate)];
    case "pcm":
      return ["-c:a", "pcm_s16le", "-ar", String(rate)];
  }
}

/** Frame start in stored seconds (3 decimals). */
function seconds(frame: number, fps: number): number {
  return Math.round((frame / fps) * 1000) / 1000;
}

