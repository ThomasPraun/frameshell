import {
  ErrorCode,
  type OperationName,
  type OperationResult,
  type ResolvedOperationArgs,
  RpcError,
  type SnapReport,
  type TimelinePatch,
} from "@frameshell/protocol";
import { win32 } from "node:path";
import { basename, normalize } from "node:path/posix";
import { isDeepStrictEqual } from "node:util";
import {
  type Angle,
  type AdapterClip,
  type AngleCrop,
  type AnyClip,
  type AnyClipTrack,
  CORE_CLIP_TYPES,
  RESERVED_MIC_IDS,
  type Clip,
  type Grade,
  type LogHint,
  logFootageWarning,
  type ElementAdjust,
  type ClipKey,
  type Marker,
  type Tempo,
  type ClipKeys,
  type ClipTrack,
  type MediaClip,
  type Mic,
  type MulticamGroup,
  type ProgramTrack,
  type ReframeKey,
  SHOT_ANGLE_COUNTS,
  type ShotClip,
  type ShotLayout,
  type TimelineClip,
  TRANSITION_SHAPE_KINDS,
  type TransitionContext,
  type TransitionShapeKind,
  type Timeline,
  type Track,
  type Transform,
  clipHandles,
  clipTime,
  edgeTransitions,
  elementStyles,
  gainAt,
  isShotClip,
  isSchemeRefLabel,
  markerLabelKey,
  findMarker,
  orderedFrameRect,
  describeMarkers,
  keyedValueAt,
  paintStretches,
  placementAt,
  parseTimeline,
  playedShape,
  DIP_DEPTH,
  DIP_FRAMES,
  dipKeyIndexes,
  programGroup,
  reframePointAt,
  scriptRefPathProblem,
  shotSound,
  showsPicture,
  splitScriptRef,
  type ClipFormatOverride,
  type FormatEntry,
  clipInFormat,
  letterboxBars,
} from "@frameshell/schema";
import { formatNotFound } from "../formats.js";
import { dipAt } from "../media/duck.js";
import { DEFAULT_SNAP_WINDOW_S } from "../media/energy.js";
import { directShots } from "../multicam/director.js";
import { FrameGrid } from "./grid.js";
import { applyPatch, diffTimelines, sortClips, sortMarkers } from "./patch.js";
import { NestedTimelineError, clipEnd, nestedClipError } from "./timing.js";

const round4 = (value: number) => Math.round(value * 10000) / 10000;

/**
 * A gain lane without the dips of `track.duck`: a duck key that stands in for another key goes back to being that key
 * (a hand key, or a `music` key it dipped); a duck key of its own goes. Other keys stay.
 */
function restoredKeys(lane: readonly ClipKey[]): ClipKey[] {
  return lane
    .filter((key) => key.auto !== "duck" || key.base !== undefined)
    .map((key): ClipKey => (key.auto === "duck" ? { at: key.at, value: key.base!, ...(key.ease ? { ease: key.ease } : {}), ...(key.baseAuto ? { auto: key.baseAuto } : {}) } : key));
}

/** What the engine needs to know about a media file. */
export interface SourceInfo {
  /** Seconds; null for still images (any length). */
  duration: number | null;
  video: boolean;
  audio: boolean;
  /** Why the picture looks like LOG or HDR footage (ADR 0031); absent when it does not or the source is not probed for it. */
  log?: LogHint | null;
}

/** An adapter-registered clip type as the engine sees it. */
export interface ClipTypeInfo {
  /** Null when `props` are valid, else a human-readable reason. */
  validateProps(props: Record<string, unknown>): Promise<string | null>;
  /** The adapter applies `elements` (ADR 0021); absent means it does not. */
  elementStyles?: boolean;
  /** The adapter applies `motionBlur` (ADR 0041); absent means its clips render sharp. */
  motionBlur?: boolean;
}

/**
 * Where a cut or trim edge lands, before frame snapping. Energy snapping
 * (ADR 0003) plugs in here to move edges into audio pauses.
 */
export interface EditPoint {
  /** Seconds on {@link EditPoint.clock}. */
  time: number;
  /** `timeline` for `cut` and trims by `start`/`end`; `source` for trims by `in`/`out`. */
  clock: "timeline" | "source";
  /** `start`: first kept frame after removed material; `end`: removed material follows. */
  edge: "start" | "end";
  /** Search half-width, seconds: op `snapWindow`, else {@link EditContext.snapWindow}, else {@link DEFAULT_SNAP_WINDOW_S}. */
  window: number;
  /** Clip being trimmed; absent for `cut`, which spans tracks. Shots are never snapped (their sound is not theirs). */
  clip?: Clip;
  /** `cut` only: clips of the tracks being cut, as before the operation; a program track's shots as their angles' sound (`shotSound`). */
  clips?: Clip[];
  /** Earliest allowed result, same clock (op `snapBounds`). The engine clamps a result outside. */
  min?: number;
  /** Latest allowed result, same clock (op `snapBounds`). */
  max?: number;
}

/** A `snapBounds` range; both ends optional. */
type SnapRange = { min?: number | undefined; max?: number | undefined };

/** Where a resolver put an edge. */
export interface EditPointResolution {
  /** Adjusted time, same clock as the request. */
  time: number;
  /** True inside an audio pause; false when none was in reach (speech may be clipped). */
  clean: boolean;
}

/** See {@link EditPoint}. Null: not applicable here (no audio under the edge); the edge stays. */
export type EditPointResolver = (point: EditPoint) => EditPointResolution | null | Promise<EditPointResolution | null>;

/**
 * Everything project-specific an operation may consult. Implemented by the
 * daemon's timeline service; tests pass an in-memory one.
 */
export interface EditContext {
  /** Project frame rate. */
  fps: number;
  /**
   * Probe of a project-relative asset. Throws an actionable `RpcError`
   * (AssetNotFound, InvalidOperation) when missing or not media.
   */
  source(asset: string): Promise<SourceInfo>;
  /** Derived duration of a nested timeline file (project-relative). Throws `NestedTimelineError` when missing, invalid or cyclic. */
  nestedDuration(source: string): Promise<number>;
  /** Adapter clip types loaded for the project; empty when plugins are untrusted. */
  clipTypes(): Promise<ReadonlyMap<string, ClipTypeInfo>>;
  /** Fresh id with prefix `c` (clip), `t` (track), `g` (multicam group) or `m` (marker); the engine retries on collision. */
  newId(prefix: IdPrefix): string;
  /** Edge adjustment seam for `cut` and `clip.trim`. Absent: edges stay. */
  resolveEditPoint?: EditPointResolver;
  /** Project default snap half-width, seconds (`editing.snapWindow`); an op's `snapWindow` overrides it. */
  snapWindow?: number;
  /**
   * Seconds a still image or adapter clip takes when `clip.add` gives no length: one frame in an image
   * project (ADR 0017). Absent: they need one.
   */
  defaultStillDuration?: number;
  /**
   * The project's formats, primary first (`projectFormats`, ADR 0027): an operation's `format` must name one other
   * than the primary. Absent: any format id is taken.
   */
  formats?: readonly FormatEntry[];
}

/** Prefix of a core-generated id: `c` clip, `t` track, `g` multicam group, `m` marker. */
export type IdPrefix = "c" | "t" | "g" | "m";

/** Args of a public operation after param validation and time resolution: time references are seconds (`resolveTimeRefs`). */
export type OperationArgs<K extends OperationName> = ResolvedOperationArgs<K>;

/** Any operation the engine applies: a public verb, or a patch (inverses, reverts). */
export type OperationRequest =
  | { [K in OperationName]: { op: K; args: OperationArgs<K> } }[OperationName]
  | { op: "timeline.patch"; args: TimelinePatch };

/** Outcome of {@link applyOperation}. */
export interface AppliedOperation {
  /** New timeline, revision bumped by one. */
  timeline: Timeline;
  /** Applied right after, restores the input timeline (with canonical clip order). */
  inverse: { op: "timeline.patch"; args: TimelinePatch };
  changes: OperationResult["changes"];
  /** Edges placed by {@link EditContext.resolveEditPoint}, in arg order. */
  snaps: SnapReport[];
  /** Applied anyway, worth fixing (e.g. `cut` inside a generated clip); merged into the result's `warnings`. */
  warnings: string[];
}

/**
 * Validate and apply one operation to `timeline` (SPEC §6.1): snap times to
 * the frame grid, enforce timeline rules on what changed (no overlaps on a
 * track, clips at least one frame long, in/out inside the source, track kind
 * accepts the clip type), bump `revision`, and return the inverse.
 *
 * Pure apart from `context` lookups: `timeline` is not modified. Clip order
 * is normalized (by start) first. Throws `RpcError` InvalidOperation,
 * TrackNotFound, ClipNotFound or whatever `context` throws; messages say
 * what failed, the valid range and a fix.
 */
export async function applyOperation(
  timeline: Timeline,
  request: OperationRequest,
  context: EditContext,
): Promise<AppliedOperation> {
  const before = structuredClone(timeline);
  for (const track of before.tracks) if (track.kind !== "subtitles") sortClips(track);
  if (before.markers) sortMarkers(before.markers);
  const edit = new Edit(before, request.op, context);
  await edit.run(request);
  return edit.finish();
}

/** Layout a shot of `count` angles takes when only its angles are given: 1 `solo`, 2 `two-up`, more `grid`. */
function layoutFor(count: number): ShotLayout {
  return count === 1 ? "solo" : count === 2 ? "two-up" : "grid";
}

/** One operation in progress over a draft copy. */
class Edit {
  readonly draft: Timeline;
  readonly grid: FrameGrid;
  readonly #spans = new Map<string, Promise<number>>();
  readonly snaps: SnapReport[] = [];
  readonly warnings: string[] = [];
  #pending: Pick<SnapReport, "clean" | "window"> | null = null;

  constructor(
    readonly before: Timeline,
    readonly op: string,
    readonly context: EditContext,
  ) {
    this.draft = structuredClone(before);
    this.grid = new FrameGrid(context.fps);
  }

  async run(request: OperationRequest): Promise<void> {
    switch (request.op) {
      case "track.add":
        return this.trackAdd(request.args);
      case "track.remove":
        return this.trackRemove(request.args);
      case "track.set":
        return this.trackSet(request.args);
      case "clip.add":
        return this.clipAdd(request.args);
      case "clip.move":
        return this.clipMove(request.args);
      case "clip.copy":
        return this.clipCopy(request.args);
      case "clip.trim":
        return this.clipTrim(request.args);
      case "clip.split":
        return this.clipSplit(request.args);
      case "clip.remove":
        return this.clipRemove(request.args);
      case "clip.set":
        return this.clipSet(request.args);
      case "cut":
        return this.cut(request.args);
      case "transition.set":
        return this.transitionSet(request.args);
      case "transition.remove":
        return this.transitionRemove(request.args);
      case "clip.key":
        return this.clipKey(request.args);
      case "track.duck":
        return this.trackDuck(request.args);
      case "music.shape":
        return this.musicShape(request.args);
      case "multicam.create":
        return this.multicamCreate(request.args);
      case "multicam.gallery":
        return this.multicamGallery(request.args);
      case "multicam.offset":
        return this.multicamOffset(request.args);
      case "multicam.angle":
        return this.multicamAngle(request.args);
      case "multicam.mic":
        return this.multicamMic(request.args);
      case "multicam.reframe":
        return this.multicamReframe(request.args);
      case "multicam.paint":
        return this.multicamPaint(request.args);
      case "shot.set":
        return this.shotSet(request.args);
      case "multicam.direct":
        return this.multicamDirect(request.args);
      case "marker.add":
        return this.markerAdd(request.args);
      case "marker.set":
        return this.markerSet(request.args);
      case "marker.remove":
        return this.markerRemove(request.args);
      case "tempo.set":
        return this.tempoSet(request.args);
      case "letterbox.set":
        return this.letterboxSet(request.args);
      case "captions.set":
        return this.captionsSet(request.args);
      case "timeline.patch":
        return this.patch(request.args);
    }
  }

  // Tracks

  trackAdd(args: OperationArgs<"track.add">): void {
    const { kind, name, follows, index, style } = args;
    if (kind === "subtitles") {
      if (follows === undefined) {
        throw this.invalid("a subtitle track needs `follows`: the video, audio or program track whose words it shows.", {
          field: "follows",
          hint: `Clip tracks here: ${this.mediaTracks().map((t) => t.id).join(", ") || "none, add one first"}.`,
        });
      }
      this.checkFollows(follows);
    } else {
      this.refuseSubtitleFields(args);
    }
    const count = this.draft.tracks.length;
    if (index !== undefined && index > count) {
      throw this.invalid(`index ${index} is past the top of the stack.`, { field: "index", valid: { min: 0, max: count } });
    }
    const id = this.newId("t");
    const track: Track =
      kind === "subtitles"
        ? { id, kind, ...(name ? { name } : {}), follows: follows!, ...(style && Object.keys(style).length > 0 ? { style } : {}) }
        : { id, kind, ...(name ? { name } : {}), clips: [] };
    this.draft.tracks.splice(index ?? count, 0, track);
  }

  trackSet(args: OperationArgs<"track.set">): void {
    const track = this.track(args.track);
    if (args.format !== undefined) return this.trackSetInFormat(track, args.format, args);
    if (args.reset !== undefined) throw this.invalid("`reset` drops a format's override: give `format` too.", { field: "reset" });
    const { name, follows, style, gaps, index, muted, locked, hidden, behind } = args;
    if (
      name === undefined &&
      follows === undefined &&
      style === undefined &&
      gaps === undefined &&
      index === undefined &&
      muted === undefined &&
      locked === undefined &&
      hidden === undefined &&
      behind === undefined
    ) {
      throw this.invalid("nothing to change.", {
        hint: "Pass `name` or `index`, `muted`, `hidden` or `locked` for clip and program tracks, `behind` for video tracks, or for subtitle tracks `follows`, `style` or `gaps`.",
      });
    }
    if (track.kind !== "subtitles") this.refuseSubtitleFields(args);
    if (track.kind === "subtitles" && muted !== undefined) throw this.invalid("subtitle tracks have no sound to mute.", { field: "muted" });
    if (track.kind === "subtitles" && locked !== undefined) {
      throw this.invalid("subtitle tracks hold no clips to lock; `locked` is for video, audio and program tracks.", { field: "locked" });
    }
    if ((track.kind === "subtitles" || track.kind === "audio") && hidden !== undefined) {
      throw this.invalid(`${track.kind} tracks have no picture to hide; \`hidden\` is for video and program tracks.`, { field: "hidden" });
    }
    if (track.kind !== "video" && behind !== undefined) {
      throw this.invalid(`${track.kind} tracks cannot go behind a subject; \`behind\` is for video tracks.`, { field: "behind" });
    }
    if (track.kind !== "subtitles") {
      // Stored only while true: an unmuted, shown track looks as it did before the fields existed.
      if (muted === true) track.muted = true;
      else if (muted === false) delete track.muted;
      if (locked === true) track.locked = true;
      else if (locked === false) delete track.locked;
      if (track.kind !== "audio") {
        if (hidden === true) track.hidden = true;
        else if (hidden === false) delete track.hidden;
      }
    }
    if (name === null) delete track.name;
    else if (name !== undefined) track.name = name;
    if (index !== undefined) {
      const top = this.draft.tracks.length - 1;
      if (index > top) throw this.invalid(`index ${index} is past the top of the stack.`, { field: "index", valid: { min: 0, max: top } });
      this.draft.tracks.splice(this.draft.tracks.indexOf(track), 1);
      this.draft.tracks.splice(index, 0, track);
    }
    if (track.kind === "video" && behind !== undefined) this.setBehind(track, behind);
    if (track.kind !== "subtitles") return;
    if (follows !== undefined) {
      this.checkFollows(follows);
      track.follows = follows;
    }
    if (style !== undefined) {
      const merged = { ...track.style, ...Object.fromEntries(Object.entries(style).filter(([, value]) => value !== undefined)) };
      if (Object.keys(merged).length > 0) track.style = merged;
    }
    if (gaps !== undefined) {
      const snapped = gaps.map((gap) => ({ from: this.grid.snap(gap.from), to: this.grid.snap(gap.to) }));
      const empty = snapped.find((gap) => gap.to <= gap.from);
      if (empty) throw this.invalid(`gap ${empty.from}-${empty.to} s is empty on the frame grid.`, { field: "gaps", hint: "`to` must be at least one frame after `from`." });
      if (snapped.length > 0) track.gaps = snapped.sort((a, b) => a.from - b.from);
      else delete track.gaps;
    }
  }

  /** `track.set` with `format` (ADR 0027 decision 5): a subtitle track's style in that format, merged field by field. */
  trackSetInFormat(track: Track, format: string, args: OperationArgs<"track.set">): void {
    this.checkFormat(format);
    if (track.kind !== "subtitles") {
      throw this.invalid(`${track.id} is a ${track.kind} track: per format, tracks take only a subtitle \`style\`; set clips with \`clip.set\` and \`format\`.`, {
        field: "format",
      });
    }
    const shared = (["name", "follows", "gaps", "index", "muted", "locked", "hidden", "behind"] as const).filter((field) => args[field] !== undefined);
    if (shared.length > 0) {
      throw this.invalid(`${shared.map((field) => `\`${field}\``).join(", ")} ${shared.length > 1 ? "are" : "is"} shared by every format; set it without \`format\`.`, {
        field: shared[0]!,
        hint: "Per format, a subtitle track takes `style` (and `reset`).",
      });
    }
    // An empty `style`, or `reset` with no style there, would change nothing.
    const styled = args.style !== undefined && Object.keys(defined(args.style)).length > 0;
    if (!styled && (args.reset === undefined || track.formats?.[format] === undefined)) {
      throw this.invalid(`nothing to set in format ${format}.`, { hint: "Pass `style` fields, or `reset: true` to show the captions there as in the primary." });
    }
    const formats = { ...track.formats };
    const style = { ...(args.reset ? {} : formats[format]?.style), ...defined(args.style ?? {}) };
    if (Object.keys(style).length > 0) formats[format] = { style };
    else delete formats[format];
    if (Object.keys(formats).length > 0) track.formats = formats;
    else delete track.formats;
  }

  /**
   * `format` of an operation names a format of the project other than the primary (ADR 0027): FormatNotFound for
   * one the project does not declare, InvalidOperation for the primary, which is the clip or track itself.
   */
  checkFormat(format: string): void {
    const declared = this.context.formats;
    if (!declared) return;
    if (declared[0]?.id === format) {
      throw this.invalid(`${format} is the primary format: change the clip or track itself, without \`format\`.`, {
        field: "format",
        hint: `Other formats: ${declared.slice(1).map((entry) => entry.id).join(", ") || "none, add one with `frameshell format add <id>`"}.`,
      });
    }
    if (!declared.some((entry) => entry.id === format)) throw formatNotFound(format, { resolution: declared[0]!, formats: declared });
  }

  /**
   * `captions.set`: the resolved phrases replace the track's phrases that share a word with them (all of the
   * track's with `replace`). Word ids are checked by the daemon method that resolves them, against the transcript.
   */
  captionsSet(args: OperationArgs<"captions.set">): void {
    const track = this.track(args.track);
    if (track.kind !== "subtitles") {
      throw this.invalid(`${track.id} is a ${track.kind} track; phrases belong on a subtitle track.`, { field: "track" });
    }
    const taken = new Set(args.phrases.flatMap((phrase) => phrase.words.map((id) => `${phrase.asset}\0${id}`)));
    const kept = args.replace ? [] : (track.phrases ?? []).filter((phrase) => !phrase.words.some((id) => taken.has(`${phrase.asset}\0${id}`)));
    const phrases = [...kept, ...args.phrases];
    if (phrases.length > 0) track.phrases = phrases;
    else delete track.phrases;
  }

  /** Put video track `track` behind the subject of `plate` (ADR 0032), which must be a video track below it; null clears it. */
  setBehind(track: ClipTrack, plate: string | null): void {
    if (plate === null) {
      delete track.behind;
      return;
    }
    const found = this.track(plate);
    const lower = this.draft.tracks.slice(0, this.draft.tracks.indexOf(track));
    const plates = lower.filter((candidate) => candidate.kind === "video").map((candidate) => candidate.id);
    const valid = { hint: `Video tracks below ${track.id}: ${plates.join(", ") || "none, add one first"}.` };
    if (found === track) throw this.invalid(`${track.id} cannot go behind its own subject.`, { field: "behind", ...valid });
    if (found.kind !== "video") {
      const kind = { audio: "an audio", program: "a program", subtitles: "a subtitle" }[found.kind];
      throw this.invalid(`the plate must be a video track; ${plate} is ${kind} track.`, { field: "behind", ...valid });
    }
    if (!lower.includes(found)) throw this.invalid(`the plate ${plate} is above ${track.id}; it must be lower in the stack.`, { field: "behind", ...valid });
    track.behind = plate;
  }

  /**
   * Clear `behind` where its plate is gone or no longer a video track below (ADR 0032 decision 8: removed or
   * reordered), with a warning: the operation goes on instead of failing on a flag it did not mean to break. Only
   * a `behind` that held before the operation is cleared: one the operation set wrong is left for the schema to refuse.
   */
  clearStaleBehind(): void {
    const held = (tracks: readonly Track[], index: number): boolean => {
      const track = tracks[index]!;
      const found = tracks.findIndex((candidate) => track.kind === "video" && candidate.id === track.behind);
      return found !== -1 && found < index && tracks[found]!.kind === "video";
    };
    this.draft.tracks.forEach((track, index) => {
      if (track.kind !== "video" || track.behind === undefined) return;
      const plate = track.behind;
      if (held(this.draft.tracks, index)) return;
      const was = this.before.tracks.findIndex((candidate) => candidate.id === track.id);
      const prior = this.before.tracks[was];
      if (prior?.kind !== "video" || prior.behind !== plate || !held(this.before.tracks, was)) return;
      const found = this.draft.tracks.find((candidate) => candidate.id === plate);
      delete track.behind;
      const why = found ? `${plate} is no longer below it` : `${plate} is gone`;
      this.warnings.push(`track ${track.id} no longer sits behind the subject of ${plate}: ${why}. \`revert\` brings it back.`);
    });
  }

  /** `follows` must name an existing video, audio or program track (ADR 0052). */
  checkFollows(follows: string): void {
    const { kind } = this.track(follows);
    if (kind === "subtitles") {
      throw this.invalid(`\`follows\` must name a video, audio or program track; ${follows} is a subtitle track.`, { field: "follows" });
    }
  }

  refuseSubtitleFields(args: { follows?: string | undefined; style?: object | undefined; gaps?: object | undefined }): void {
    if (args.follows !== undefined) throw this.invalid("only subtitle tracks take `follows`.", { field: "follows" });
    if (args.style !== undefined) throw this.invalid("only subtitle tracks take `style`.", { field: "style" });
    if (args.gaps !== undefined) throw this.invalid("only subtitle tracks take `gaps`.", { field: "gaps" });
  }

  trackRemove(args: OperationArgs<"track.remove">): void {
    const track = this.track(args.track);
    const followers = this.draft.tracks.filter((t) => t.kind === "subtitles" && t.follows === track.id);
    if (followers.length > 0) {
      const ids = followers.map((t) => t.id).join(", ");
      throw this.invalid(`subtitle track ${ids} follows ${track.id}.`, { hint: `Remove ${ids} first.` });
    }
    if (track.kind !== "subtitles" && track.clips.length > 0 && !args.force) {
      throw this.invalid(`track ${track.id} has ${track.clips.length} clip(s).`, {
        field: "force",
        hint: "Pass `force: true` (CLI `--force`) to remove it with its clips.",
      });
    }
    this.draft.tracks.splice(this.draft.tracks.indexOf(track), 1);
  }

  // Clips

  async clipAdd(args: OperationArgs<"clip.add">): Promise<void> {
    const target = this.clipTrack(args.track);
    if (target.kind === "program") return this.shotAdd(target, args);
    if (args.shot !== undefined || args.angles !== undefined) {
      throw this.invalid("`shot` and `angles` are for shots on a program track.", { field: args.shot !== undefined ? "shot" : "angles" });
    }
    const track = target;
    const rippled = this.rippleScope(args, track);
    const { type } = args;
    if (type === "shot") {
      throw this.invalid("shot clips belong on a program track, which holds the shots of a multicam group.", {
        field: "type",
        hint: "Use `media` for a file on a video or audio track.",
      });
    }
    if (track.kind === "audio" && args.transform) throw this.invalid("audio tracks take no `transform`.", { field: "transform" });
    if (args.transform) this.checkPictureCut(type, "the new clip", args.transform);
    if (args.scriptRef !== undefined) this.checkScriptRefShape(args.scriptRef);
    const extras = {
      ...(args.transform ? { transform: args.transform } : {}),
      ...(args.gain !== undefined || args.muted !== undefined
        ? { audio: { ...(args.gain !== undefined ? { gain: args.gain } : {}), ...(args.muted !== undefined ? { muted: args.muted } : {}) } }
        : {}),
      ...(args.scriptRef ? { scriptRef: args.scriptRef } : {}),
      ...(args.take ? { take: args.take } : {}),
    };
    if (args.snap === true && type !== "media") {
      throw this.invalid(`only media clips take \`snap\`; ${type} clips have no audio to snap to.`, { field: "snap" });
    }
    if (args.snapBounds !== undefined && args.snap !== true) {
      throw this.invalid("`snapBounds` needs `snap: true`.", { field: "snapBounds" });
    }
    const start = args.start === undefined ? await this.trackEnd(track) : this.grid.snap(args.start);
    const id = this.newId("c");
    let clip: Clip;
    if (type === "media") {
      this.refuse(args, ["source", "props"], "media clips");
      if (!args.asset) throw this.invalid("media clips need `asset`, e.g. `assets/raw-01.mp4`.", { field: "asset" });
      const info = await this.assetFor(track, args.asset);
      const speed = args.speed ?? 1;
      const maxOut = this.maxOut(info);
      const clipIn = this.grid.snap(args.in ?? 0);
      if (clipIn >= maxOut) {
        throw this.invalid(`in ${clipIn} is at or past the end of ${args.asset} (${maxOut} s).`, {
          field: "in",
          valid: { min: 0, max: this.grid.seconds(this.grid.frame(maxOut) - 1) },
        });
      }
      let out: number;
      if (args.out !== undefined) {
        if (args.duration !== undefined) throw this.invalid("pass `out` or `duration`, not both.", { field: "duration" });
        out = this.boundOut(args.out, clipIn, info, args.asset);
      } else if (args.duration !== undefined) {
        out = this.boundOut(clipIn + args.duration * speed, clipIn, info, args.asset);
      } else if (info.duration === null && this.context.defaultStillDuration !== undefined) {
        out = this.boundOut(clipIn + this.context.defaultStillDuration * speed, clipIn, info, args.asset);
      } else if (info.duration === null) {
        throw this.invalid(`${args.asset} is a still image with no length.`, { field: "duration", hint: "Pass `duration` in seconds." });
      } else {
        out = maxOut;
      }
      const media: MediaClip = { id, type, asset: args.asset, start, in: clipIn, out, ...(speed !== 1 ? { speed } : {}), ...extras };
      setAudioFades(media, args.audioFadeInMs, args.audioFadeOutMs);
      if (args.snap === true) await this.snapNewClip(media, info, args, out);
      clip = media;
    } else if (type === "timeline") {
      this.refuse(args, ["asset", "out", "speed", "props", "audioFadeInMs", "audioFadeOutMs"], "timeline clips");
      if (!args.source) throw this.invalid("timeline clips need `source`, e.g. `timelines/intro.json`.", { field: "source" });
      const nested = await this.nestedSource(args.source);
      const clipIn = this.grid.snap(args.in ?? 0);
      const duration = args.duration === undefined ? undefined : this.grid.snap(args.duration);
      this.checkNestedBounds(args.source, nested, clipIn, duration);
      clip = {
        id,
        type,
        source: args.source,
        start,
        ...(clipIn > 0 ? { in: clipIn } : {}),
        ...(duration !== undefined ? { duration } : {}),
        ...extras,
      };
    } else {
      this.refuse(args, ["asset", "out", "speed", "audioFadeInMs", "audioFadeOutMs"], `${type} clips`);
      if (track.kind === "audio") throw this.invalid(`${type} clips render video; use a video track.`, { field: "track" });
      const adapter = await this.adapter(type);
      const duration = args.duration ?? this.context.defaultStillDuration;
      if (duration === undefined) throw this.invalid(`${type} clips need \`duration\` in seconds.`, { field: "duration" });
      const props = args.props ?? {};
      const problem = await adapter.validateProps(props);
      if (problem) throw this.invalid(`invalid props for ${type}: ${problem}`, { field: "props" });
      const clipIn = this.grid.snap(args.in ?? 0);
      clip = {
        id,
        type,
        ...(args.source ? { source: args.source } : {}),
        start,
        ...(clipIn > 0 ? { in: clipIn } : {}),
        duration: this.grid.snap(duration),
        ...(args.props ? { props } : {}),
        ...extras,
      };
    }
    if (args.ripple === true) {
      // Room first, so the new clip is never compared with a clip it pushes away.
      await this.makeRoom(clip, rippled);
    }
    track.clips.push(clip);
  }

  /** Probe of `asset` for a clip of `track`; refused when it lacks the stream the track plays. */
  async assetFor(track: ClipTrack, asset: string): Promise<SourceInfo> {
    const info = await this.context.source(asset);
    if (track.kind === "video" && !info.video) {
      throw this.invalid(`${asset} has no video stream; it belongs on an audio track.`, { field: "track" });
    }
    if (track.kind === "audio" && !info.audio) {
      throw this.invalid(`${asset} has no audio stream; it belongs on a video track.`, { field: "track" });
    }
    return info;
  }

  /** Move clips of `tracks` starting at or after `clip`'s start right by its length, before it joins its track. */
  async makeRoom(clip: AnyClip, tracks: readonly AnyClipTrack[]): Promise<void> {
    const length = this.grid.snap((await this.span(clip)).end - clip.start);
    const from = this.grid.frame(clip.start);
    for (const other of tracks.flatMap(clipsOf)) {
      if (this.grid.frame(other.start) >= from) other.start = this.grid.snap(other.start + length);
    }
    this.rippleMarkers(tracks, (at) => (at >= from ? length : 0));
  }

  /**
   * `clip.add` of a `shot` on a program track: `in`/`out` on the group clock, its layout and angles given or
   * defaulted (a screen and one other angle: `pip`; one angle: `solo`; else `grid`, screens first). The checks
   * every shot edit gets (angles of the group with a picture, not past the group's end, no overlap) run after.
   */
  shotAdd(track: ProgramTrack, args: OperationArgs<"clip.add">): void {
    if (args.type !== "shot") {
      throw this.invalid(`track ${track.id} is a program track: it holds shots only.`, { field: "type", hint: "Pass `type: \"shot\"`, or use a video or audio track." });
    }
    this.refuse(args, ["asset", "source", "speed", "props", "transform", "gain", "muted", "audioFadeInMs", "audioFadeOutMs", "duration"], "shots");
    if (args.snap === true) throw this.invalid("shots take no `snap`.", { field: "snap" });
    if (args.in === undefined || args.out === undefined) throw this.invalid("shots need `in` and `out` on the group clock.", { field: args.in === undefined ? "in" : "out" });
    const group = programGroup(this.draft, track);
    if (!group) throw this.invalid(`program track ${track.id} names no group of this timeline.`, { field: "track" });
    const screens = group.angles.filter((angle) => angle.screen === true).map((angle) => angle.id);
    const angles = args.angles ?? [...screens, ...group.angles.filter((angle) => angle.screen !== true).map((angle) => angle.id)];
    const shot = args.shot ?? (angles.length === 2 && screens.includes(angles[0]!) ? "pip" : angles.length === 1 ? "solo" : "grid");
    const clipIn = this.grid.snap(args.in);
    const out = this.grid.snap(args.out);
    if (out <= clipIn) throw this.invalid(`out ${out} must be after in ${clipIn}.`, { field: "out" });
    if (args.scriptRef !== undefined) this.checkScriptRefShape(args.scriptRef);
    const start = args.start === undefined ? this.grid.snap(Math.max(0, ...track.clips.map((clip) => clip.start + clip.out - clip.in))) : this.grid.snap(args.start);
    if (args.ripple === true) {
      const length = out - clipIn;
      const from = this.grid.frame(start);
      for (const other of track.clips) if (this.grid.frame(other.start) >= from) other.start = this.grid.snap(other.start + length);
      this.rippleMarkers([track], (at) => (at >= from ? length : 0));
    }
    const clip: ShotClip = {
      id: this.newId("c"),
      type: "shot",
      start,
      in: clipIn,
      out,
      shot,
      angles,
      ...(args.scriptRef ? { scriptRef: args.scriptRef } : {}),
      ...(args.take ? { take: args.take } : {}),
    };
    track.clips.push(clip);
  }

  /**
   * `clip.add` with `snap`: move a new media clip's `in` and `out` into audio
   * pauses, on its own source clock, each inside its `snapBounds` range.
   */
  async snapNewClip(clip: MediaClip, info: SourceInfo, args: OperationArgs<"clip.add">, requestedOut: number): Promise<void> {
    const window = args.snapWindow ?? this.context.snapWindow ?? DEFAULT_SNAP_WINDOW_S;
    const bounds = this.snapBounds(args.snapBounds, { in: args.in ?? 0, out: args.out ?? requestedOut });
    const edge = (time: number, side: EditPoint["edge"], range: SnapRange) =>
      this.resolve(true, { time, clock: "source", edge: side, window, clip: structuredClone(clip) }, range);
    clip.in = this.report("in", clip, args.in ?? 0, this.grid.snap(Math.max(0, await edge(clip.in, "start", bounds.in))));
    clip.out = this.report("out", clip, requestedOut, this.boundOut(await edge(clip.out, "end", bounds.out), clip.in, info, clip.asset));
    if (clip.out <= clip.in) {
      throw this.invalid(`in and out snapped into the same pause (in ${clip.in}, out ${clip.out}).`, {
        field: "snap",
        hint: "Take a range that spans speech, or add it without `snap`.",
      });
    }
  }

  clipMove(args: OperationArgs<"clip.move">): void {
    if (args.start === undefined && args.track === undefined) {
      throw this.invalid("nothing to move.", { hint: "Pass `start` (seconds) and/or `track`." });
    }
    const { track, clip } = this.clip(args.clip);
    const target = args.track === undefined ? track : this.landingTrack(track, clip, args.track);
    if (args.start !== undefined) clip.start = this.grid.snap(args.start);
    if (target !== track) {
      track.clips.splice(clipsOf(track).indexOf(clip), 1);
      clipsOf(target).push(clip);
    }
  }

  /** Track `id` as the place of a clip of `track`: same kind, and a shot only on its own program track. */
  landingTrack(track: AnyClipTrack, clip: AnyClip, id: string): AnyClipTrack {
    const target = this.clipTrack(id);
    if (target.kind !== track.kind) {
      throw this.invalid(`${clip.id} is on a ${track.kind} track; ${target.id} is a ${target.kind} track.`, {
        field: "track",
        hint: `Pick a ${track.kind} track: ${this.clipTracks().filter((t) => t.kind === track.kind).map((t) => t.id).join(", ")}.`,
      });
    }
    if (target !== track && target.kind === "program") {
      throw this.invalid(`${clip.id} is a shot of group ${(track as ProgramTrack).group}; ${target.id} shows group ${target.group}.`, {
        field: "track",
        hint: "Shots stay on their program track; move it along the track with `start`.",
      });
    }
    return target;
  }

  async clipCopy(args: OperationArgs<"clip.copy">): Promise<void> {
    if ((args.clip === undefined) === (args.content === undefined)) {
      throw this.invalid("pass `clip` (a clip of the timeline) or `content` (a whole clip), one of them.", { field: "clip" });
    }
    let track: AnyClipTrack;
    let copy: AnyClip;
    let start = args.start;
    if (args.clip !== undefined) {
      const source = this.clip(args.clip);
      track = args.track === undefined ? source.track : this.landingTrack(source.track, source.clip, args.track);
      copy = structuredClone(source.clip);
      start ??= (await this.span(source.clip)).end;
    } else {
      if (args.track === undefined) throw this.invalid("`content` needs `track`.", { field: "track" });
      track = this.clipTrack(args.track);
      copy = structuredClone(args.content!);
      await this.checkContent(track, copy);
    }
    const rippled = this.rippleScope(args, track);
    copy.id = this.newId("c");
    if (!isShotClip(copy)) {
      delete copy.dissolve;
      delete copy.shape;
      await this.clearDip(copy);
    }
    copy.start = this.grid.snap(start ?? copy.start);
    if (args.ripple === true) await this.makeRoom(copy, rippled);
    clipsOf(track).push(copy);
  }

  /** Whether `track` can hold a clip that came whole from outside the timeline, and its sources are there. */
  async checkContent(track: AnyClipTrack, clip: AnyClip): Promise<void> {
    if (track.kind === "program" || isShotClip(clip)) {
      if (track.kind === "program" && isShotClip(clip)) return;
      throw this.invalid(`track ${track.id} is a ${track.kind} track; it cannot hold a ${clip.type} clip.`, {
        field: "track",
        hint: "Shots belong on their program track, other clips on video and audio tracks.",
      });
    }
    if (track.kind === "audio" && clip.transform) throw this.invalid("audio tracks take no `transform`.", { field: "content" });
    if (isMedia(clip)) {
      const info = await this.assetFor(track, clip.asset);
      this.boundOut(clip.out, clip.in, info, clip.asset);
    } else if (!isNested(clip)) {
      if (track.kind === "audio") throw this.invalid(`${clip.type} clips render video; use a video track.`, { field: "track" });
      // A copied clip whose plugin is gone pastes like it moves and splits: only a registered type has props to check.
      const problem = await (await this.context.clipTypes()).get(clip.type)?.validateProps(clip.props ?? {});
      if (problem) throw this.invalid(`invalid props for ${clip.type}: ${problem}`, { field: "content" });
    }
  }

  async clipTrim(args: OperationArgs<"clip.trim">): Promise<void> {
    const { track, clip } = this.clip(args.clip);
    const rippled = this.rippleScope(args, track);
    const before = { start: clip.start, end: args.ripple === true ? (await this.span(clip)).end : 0 };
    const dip = isShotClip(clip) ? null : await this.dipKeys(clip);
    await this.trimEdges(clip, args);
    if (args.ripple === true) await this.rippleTrim(clip, before, rippled);
    // A dip cut lives at the clip's end (ADR 0030): it moves with a trimmed tail.
    if (dip && !isShotClip(clip)) {
      this.dropDip(clip, dip);
      if (!(await this.writeDip(clip))) this.warnings.push(`${clip.id} is one frame long now: its dip cut is gone.`);
    }
  }

  /**
   * Tracks a `ripple` moves: every unlocked clip track, or the `rippleTracks` named
   * plus `own` (the edited clip's track). `rippleTracks` without `ripple` is
   * refused rather than ignored.
   */
  rippleScope(args: { ripple?: boolean | undefined; rippleTracks?: string[] | undefined }, own: AnyClipTrack): AnyClipTrack[] {
    if (args.rippleTracks === undefined) return this.openTracks();
    if (args.ripple !== true) throw this.invalid("`rippleTracks` needs `ripple: true`.", { field: "rippleTracks" });
    const named = new Set<Track>(args.rippleTracks.map((id) => this.clipTrack(id)));
    named.add(own);
    return this.clipTracks().filter((track) => named.has(track));
  }

  /**
   * `clip.trim` and a `clip.set` `speed` with `ripple`: put the clip back at its old left edge, then
   * move clips of the `rippled` tracks by what the trim added or removed:
   * those starting at or after the old end by the whole change, those
   * starting inside the old clip by the head change only (they stay with its
   * old first frame). Clips crossing either point stay. Markers shift the same
   * way and, as in `cut`, those strictly inside removed material are deleted
   * ({@link Edit.trimMarkers}).
   */
  async rippleTrim(clip: AnyClip, before: { start: number; end: number }, rippled: readonly AnyClipTrack[]): Promise<void> {
    const g = this.grid;
    const head = g.snap(before.start - clip.start);
    clip.start = before.start;
    const total = g.snap((await this.span(clip)).end - before.end);
    const [first, last] = [g.frame(before.start), g.frame(before.end)];
    for (const other of rippled.flatMap(clipsOf)) {
      if (other === clip) continue;
      const at = g.frame(other.start);
      if (at >= last) other.start = g.snap(other.start + total);
      else if (at >= first) other.start = g.snap(other.start + head);
    }
    this.trimMarkers(rippled, first, last, head, total);
  }

  /** Move the edges `args` names; with `ripple` the left edge may pass timeline 0, {@link Edit.rippleTrim} puts it back. */
  async trimEdges(clip: AnyClip, args: OperationArgs<"clip.trim">): Promise<void> {
    const ripple = args.ripple === true;
    if (args.in !== undefined && args.start !== undefined) throw this.invalid("pass `in` or `start`, not both.", { field: "start" });
    if (args.out !== undefined && args.end !== undefined) throw this.invalid("pass `out` or `end`, not both.", { field: "end" });
    const head = args.in !== undefined || args.start !== undefined;
    const tail = args.out !== undefined || args.end !== undefined;
    if (!head && !tail) throw this.invalid("nothing to trim.", { hint: "Pass `in`/`start` (head) and/or `out`/`end` (tail)." });
    if (isShotClip(clip)) return this.trimShot(clip, args, head);
    const snap = { enabled: args.snap !== false, window: args.snapWindow ?? this.context.snapWindow ?? DEFAULT_SNAP_WINDOW_S };
    const bounds = this.snapBounds(args.snapBounds, { in: args.in, out: args.out });
    // Bounds are source seconds: only `in` and `out` edges take them.
    const edge = (time: number, clock: EditPoint["clock"], side: EditPoint["edge"]) =>
      this.resolve(
        snap.enabled,
        { time, clock, edge: side, window: snap.window, clip: structuredClone(clip) },
        clock === "source" ? (side === "start" ? bounds.in : bounds.out) : {},
      );
    const span = await this.span(clip);

    if (isMedia(clip)) {
      const speed = clip.speed ?? 1;
      const info = await this.context.source(clip.asset);
      let { start, in: clipIn, out } = clip;
      if (args.in !== undefined) {
        clipIn = this.report("in", clip, args.in, this.grid.snap(await edge(args.in, "source", "start")));
        start = this.grid.snap(clip.start + (clipIn - clip.in) / speed);
      } else if (args.start !== undefined) {
        start = this.report("start", clip, args.start, this.grid.snap(await edge(args.start, "timeline", "start")));
        clipIn = this.grid.ceil(clip.in + (start - clip.start) * speed);
      }
      if (args.out !== undefined) {
        out = this.report("out", clip, args.out, this.boundOut(await edge(args.out, "source", "end"), clipIn, info, clip.asset));
      } else if (args.end !== undefined) {
        const end = this.report("end", clip, args.end, this.grid.snap(await edge(args.end, "timeline", "end")));
        out = this.boundOut(this.grid.floor(clip.in + (end - clip.start) * speed), clipIn, info, clip.asset, "end");
      }
      if (clipIn < 0 || (start < 0 && !ripple)) throw this.headLimit(clip, speed, args.in !== undefined, span.end, out);
      if (out <= clipIn) {
        throw this.invalid(`the clip would be empty (in ${clipIn}, out ${out}).`, {
          field: head ? (args.in !== undefined ? "in" : "start") : args.out !== undefined ? "out" : "end",
          hint: "Keep at least one frame, or remove the clip with `clip.remove`.",
        });
      }
      Object.assign(clip, { start, in: clipIn, out });
      return;
    }

    // Generated and nested clips: composition time runs at speed 1.
    const oldIn = clip.in ?? 0;
    let start = clip.start;
    let clipIn = oldIn;
    if (args.in !== undefined) {
      clipIn = this.report("in", clip, args.in, this.grid.snap(await edge(args.in, "source", "start")));
      start = this.grid.snap(clip.start + (clipIn - oldIn));
    } else if (args.start !== undefined) {
      start = this.report("start", clip, args.start, this.grid.snap(await edge(args.start, "timeline", "start")));
      clipIn = this.grid.snap(oldIn + (start - clip.start));
    }
    let end = span.end;
    if (args.out !== undefined) {
      const out = this.report("out", clip, args.out, this.grid.snap(await edge(args.out, "source", "end")));
      end = this.grid.snap(start + (out - clipIn));
    } else if (args.end !== undefined) {
      end = this.report("end", clip, args.end, this.grid.snap(await edge(args.end, "timeline", "end")));
    }
    if (clipIn < 0 || (start < 0 && !ripple)) throw this.headLimit(clip, 1, args.in !== undefined, span.end, oldIn + (span.end - clip.start));
    const duration = this.grid.snap(end - start);
    if (this.grid.frame(duration) < 1) {
      throw this.invalid("the clip would be shorter than one frame.", { hint: "Remove it with `clip.remove` instead." });
    }
    if (isNested(clip)) this.checkNestedBounds(clip.source, await this.nestedOf(clip), clipIn, duration);
    clip.start = start;
    if (clipIn > 0 || clip.in !== undefined) clip.in = clipIn;
    clip.duration = duration;
  }

  /**
   * {@link Edit.trimEdges} for a shot: `in`/`out` are group-clock seconds at
   * speed 1, `out` at most the group's end. Never snapped: a shot change
   * moves pictures, the sound under it is every angle's.
   */
  async trimShot(clip: ShotClip, args: OperationArgs<"clip.trim">, head: boolean): Promise<void> {
    const g = this.grid;
    if (args.snapBounds !== undefined) throw this.invalid("shots are not snapped; they take no `snapBounds`.", { field: "snapBounds" });
    const span = await this.span(clip);
    let { start, in: clipIn, out } = clip;
    if (args.in !== undefined) {
      clipIn = g.snap(args.in);
      start = g.snap(clip.start + (clipIn - clip.in));
    } else if (args.start !== undefined) {
      start = g.snap(args.start);
      clipIn = g.snap(clip.in + (start - clip.start));
    }
    if (args.out !== undefined) out = g.snap(args.out);
    else if (args.end !== undefined) out = g.snap(clip.in + (g.snap(args.end) - clip.start));
    if (clipIn < 0 || (start < 0 && args.ripple !== true)) throw this.headLimit(clip, 1, args.in !== undefined, span.end, out);
    if (out <= clipIn) {
      throw this.invalid(`the shot would be empty (in ${clipIn}, out ${out}).`, {
        field: head ? (args.in !== undefined ? "in" : "start") : args.out !== undefined ? "out" : "end",
        hint: "Keep at least one frame, or remove the shot with `clip.remove`.",
      });
    }
    Object.assign(clip, { start, in: clipIn, out });
  }

  /** Head trim past source or timeline time 0: error with the valid range of the field used. */
  headLimit(clip: AnyClip, speed: number, bySource: boolean, end: number, out: number): RpcError {
    const g = this.grid;
    const oldIn = clip.in ?? 0;
    const minIn = Math.max(0, oldIn - clip.start * speed);
    return this.invalid("the head cannot extend before source time 0 or timeline time 0.", {
      field: bySource ? "in" : "start",
      valid: bySource
        ? { min: g.ceil(minIn), max: g.seconds(g.frame(out) - 1) }
        : { min: g.ceil(clip.start - (oldIn - minIn) / speed), max: g.seconds(g.frame(end) - 1) },
    });
  }

  async clipSplit(args: OperationArgs<"clip.split">): Promise<void> {
    const { track, clip } = this.clip(args.clip);
    const at = this.grid.snap(args.at);
    const span = await this.span(clip);
    const g = this.grid;
    if (g.frame(at) <= g.frame(clip.start) || g.frame(at) >= g.frame(span.end)) {
      throw this.invalid(`split point ${at} is not inside ${clip.id} (${clip.start}–${span.end}).`, {
        field: "at",
        valid: { min: g.seconds(g.frame(clip.start) + 1), max: g.seconds(g.frame(span.end) - 1) },
      });
    }
    const right = structuredClone(clip);
    right.id = this.newId("c");
    await this.dropTailDip(clip);
    this.trimTail(clip, at);
    this.trimHead(right, at);
    this.dropCutEdgeFields(clip, "tail");
    this.dropCutEdgeFields(right, "head");
    if (!this.isEmpty(clip) && !this.isEmpty(right)) {
      clipsOf(track).push(right);
      if (this.draft.tempo?.clip === clip.id) {
        this.warnings.push(`the timeline's tempo follows ${clip.id}, the left part: its grid stops at the split. Point \`tempo.set\` at ${right.id} to follow the right part.`);
      }
      return;
    }
    throw this.invalid(`splitting ${clip.id} at ${at} leaves an empty part at this speed.`, { field: "at", hint: "Split a frame later or earlier." });
  }

  clipRemove(args: OperationArgs<"clip.remove">): void {
    const { track, clip } = this.clip(args.clip);
    track.clips.splice(clipsOf(track).indexOf(clip), 1);
  }

  async clipSet(args: OperationArgs<"clip.set">): Promise<void> {
    const { track, clip } = this.clip(args.clip);
    if (args.format !== undefined) return this.clipSetInFormat(track, clip, args.format, args);
    const loose = (["hidden", "reset"] as const).find((field) => args[field] !== undefined);
    if (loose) {
      throw this.invalid(`\`${loose}\` belongs to one format: give \`format\` too.`, {
        field: loose,
        hint: loose === "hidden" ? "To hide a clip in every format, remove it or hide its track (`track.set` `hidden`)." : "",
      });
    }
    const { speed, gain, muted, audioFadeInMs, audioFadeOutMs, audioEffects, backdrop, chromaKey, grade, motionBlur, vignette, grain, blend, transform, props, elements, scriptRef } = args;
    if (
      [speed, gain, muted, audioFadeInMs, audioFadeOutMs, audioEffects, backdrop, chromaKey, grade, motionBlur, vignette, grain, blend, transform, props, elements, scriptRef].every(
        (value) => value === undefined,
      )
    ) {
      throw this.invalid("nothing to set.", {
        hint: "Pass at least one of speed, gain, muted, audioFadeInMs, audioFadeOutMs, audioEffects, backdrop, chromaKey, grade, motionBlur, vignette, grain, blend, transform, props, elements, scriptRef.",
      });
    }
    if (args.ripple === true && speed === undefined) throw this.invalid("`ripple` goes with `speed`, the only setting that changes a clip's length.", { field: "ripple" });
    const rippled = this.rippleScope(args, track);
    if (typeof scriptRef === "string") this.checkScriptRefShape(scriptRef);
    if (isShotClip(clip) && (audioEffects !== undefined || backdrop !== undefined || chromaKey !== undefined || grade !== undefined || vignette !== undefined || grain !== undefined || blend !== undefined)) {
      // ADR 0031 decision 5 (and ADR 0043 decision 9): no effects on shots or angles in v1, skipped like transitions on program tracks.
      const effects = { audioEffects, backdrop, chromaKey, grade, vignette, grain, blend };
      const skipped = (Object.keys(effects) as (keyof typeof effects)[]).filter((field) => effects[field] !== undefined).join(" and ");
      this.warnings.push(`${clip.id} is a multicam shot: shots take no effects in this version; ${skipped} skipped.`);
      if ([speed, gain, muted, audioFadeInMs, audioFadeOutMs, transform, props, elements, motionBlur, scriptRef].every((value) => value === undefined)) return;
    }
    if (isShotClip(clip)) {
      const given = (["speed", "gain", "muted", "audioFadeInMs", "audioFadeOutMs", "transform", "props", "elements", "motionBlur"] as const).filter((field) => args[field] !== undefined);
      if (given.length > 0) {
        throw this.invalid(`shots take no ${given.map((f) => `\`${f}\``).join(", ")}; only \`scriptRef\` is set per shot.`, {
          field: given[0]!,
          hint: "A shot plays every angle's sound at the angle's own gain, set on the angle in the timeline's `groups`.",
        });
      }
      if (scriptRef === null) delete clip.scriptRef;
      else if (scriptRef !== undefined) clip.scriptRef = scriptRef;
      return;
    }
    if (speed !== undefined) {
      if (!isMedia(clip)) throw this.invalid(`only media clips take \`speed\`; ${clip.id} is ${clip.type}.`, { field: "speed" });
      const before = { start: clip.start, end: (await this.span(clip)).end };
      if (speed === 1) delete clip.speed;
      else clip.speed = speed;
      if (args.ripple === true) await this.rippleTrim(clip, before, rippled);
    }
    if (gain !== undefined || muted !== undefined) {
      clip.audio = { ...clip.audio, ...(gain !== undefined ? { gain } : {}), ...(muted !== undefined ? { muted } : {}) };
    }
    if (audioFadeInMs !== undefined || audioFadeOutMs !== undefined) {
      if (!isMedia(clip)) {
        throw this.invalid(`only media clips take audio fades; ${clip.id} is ${clip.type}.`, {
          field: audioFadeInMs !== undefined ? "audioFadeInMs" : "audioFadeOutMs",
          hint: "Set them on the media clips inside a nested timeline, or use `transition.set` fades on this clip.",
        });
      }
      setAudioFades(clip, audioFadeInMs, audioFadeOutMs);
    }
    if (audioEffects !== undefined) {
      if (!isMedia(clip)) {
        throw this.invalid(`only media clips take \`audioEffects\`; ${clip.id} is ${clip.type}.`, {
          field: "audioEffects",
          hint: "Set them on the media clips inside a nested timeline; generated clips have no sound of their own.",
        });
      }
      const { effects: _old, ...rest } = clip.audio ?? {};
      const audio = audioEffects === null ? rest : { ...rest, effects: audioEffects };
      if (Object.keys(audio).length === 0) delete clip.audio;
      else clip.audio = audio;
    }
    if (backdrop !== undefined) this.setBackdrop(track, clip, backdrop);
    if (chromaKey !== undefined) this.setChromaKey(track, clip, chromaKey);
    if (grade !== undefined) {
      this.setGrade(track, clip, grade);
      if (grade !== null && isMedia(clip) && clip.grade) await this.warnLogFootage(clip.asset);
    }
    if (motionBlur !== undefined) await this.setMotionBlur(track, clip, motionBlur);
    if (vignette !== undefined) this.setVignette(track, clip, vignette);
    if (grain !== undefined) this.setGrain(track, clip, grain);
    if (blend !== undefined) this.setBlend(track, clip, blend);
    if (transform !== undefined) {
      if (track.kind === "audio") throw this.invalid("audio tracks take no `transform`.", { field: "transform" });
      this.checkPictureCut(clip.type, clip.id, transform);
      clip.transform = { ...clip.transform, ...transform };
    }
    if (props !== undefined) {
      if (isMedia(clip) || isNested(clip)) {
        throw this.invalid(`only adapter clips take \`props\`; ${clip.id} is ${clip.type}.`, { field: "props" });
      }
      const problem = await (await this.adapter(clip.type)).validateProps(props);
      if (problem) throw this.invalid(`invalid props for ${clip.type}: ${problem}`, { field: "props" });
      (clip as { props?: Record<string, unknown> }).props = props;
    }
    if (elements !== undefined) {
      if (isMedia(clip) || isNested(clip)) {
        throw this.invalid(`only adapter clips take \`elements\`; ${clip.id} is ${clip.type}.`, { field: "elements" });
      }
      this.setElements(clip, elements, await this.adapter(clip.type));
    }
    if (scriptRef === null) delete clip.scriptRef;
    else if (scriptRef !== undefined) clip.scriptRef = scriptRef;
  }

  /** `rotation` and `crop` turn and cut a file's picture: generated and nested clips take neither. */
  private checkPictureCut(type: string, clip: string, transform: Transform): void {
    const field = transform.rotation !== undefined ? "rotation" : transform.crop !== undefined ? "crop" : null;
    if (field === null || type === "media") return;
    throw this.invalid(`only media clips take \`transform.${field}\`; ${clip} is ${type}.`, {
      field: "transform",
      hint: type === "timeline" ? "Set it on the media clips inside the nested timeline." : "Turn or crop the picture in the composition itself.",
    });
  }

  /**
   * `clip.set` with `format` (ADR 0027 decision 5): `transform` (merged field by field), `props` (replaced, checked
   * over the clip's own), `elements` (merged per selector) and `hidden` of the clip in that format, after `reset`.
   * Timing and sound are every format's, so they are refused here.
   */
  async clipSetInFormat(track: AnyClipTrack, clip: AnyClip, format: string, args: OperationArgs<"clip.set">): Promise<void> {
    this.checkFormat(format);
    const shared = (["speed", "gain", "muted", "audioFadeInMs", "audioFadeOutMs", "audioEffects", "backdrop", "chromaKey", "grade", "motionBlur", "vignette", "grain", "blend", "scriptRef"] as const).filter(
      (field) => args[field] !== undefined,
    );
    if (shared.length > 0) {
      throw this.invalid(`${shared.map((field) => `\`${field}\``).join(", ")} ${shared.length > 1 ? "are" : "is"} shared by every format; set it without \`format\`.`, {
        field: shared[0]!,
        hint: "Per format: `transform`, `props`, `elements`, `hidden`, and keys with `clip.key` and `format`.",
      });
    }
    const { transform, props, elements, hidden, reset } = args;
    // An empty `transform`, or `reset` with no override there, would change nothing.
    const moved = transform !== undefined && Object.keys(defined(transform)).length > 0;
    if (!moved && [props, elements, hidden].every((value) => value === undefined) && (reset === undefined || !("formats" in clip) || clip.formats?.[format] === undefined)) {
      throw this.invalid(`nothing to set in format ${format}.`, { hint: "Pass `transform`, `props`, `elements` or `hidden`, or `reset: true`." });
    }
    if (isShotClip(clip)) {
      throw this.invalid(`${clip.id} is a multicam shot: shots lay out per format by themselves (angle \`reframe\` keys) and take no per-format override.`, {
        field: "format",
      });
    }
    if (track.kind !== "video") throw this.invalid("audio tracks have no picture to change per format; `format` is for clips on video tracks.", { field: "format" });
    const override: ClipFormatOverride = reset ? {} : { ...clip.formats?.[format] };
    if (transform !== undefined) this.checkPictureCut(clip.type, clip.id, transform);
    if (transform !== undefined && Object.keys(defined(transform)).length > 0) override.transform = { ...override.transform, ...defined(transform) };
    if (props !== undefined || elements !== undefined) {
      const field = props !== undefined ? "props" : "elements";
      if (isMedia(clip) || isNested(clip)) throw this.invalid(`only adapter clips take \`${field}\`; ${clip.id} is ${clip.type}.`, { field });
      const generated = clip as AdapterClip;
      const adapter = await this.adapter(generated.type);
      if (props !== undefined) {
        const problem = await adapter.validateProps({ ...generated.props, ...props });
        if (problem) throw this.invalid(`invalid props for ${generated.type} in format ${format}: ${problem}`, { field: "props" });
        override.props = props;
      }
      if (elements !== undefined) {
        // The same merge and checks as the clip's own elements, on the format's.
        const holder = { ...generated, elements: override.elements } as AdapterClip;
        this.setElements(holder, elements, adapter);
        if (holder.elements) override.elements = holder.elements;
        else delete override.elements;
      }
    }
    if (hidden === true) override.hidden = true;
    else if (hidden === false) delete override.hidden;
    this.writeOverride(clip, format, override);
  }

  /** Store `override` as `clip`'s in `format`; an empty one drops out, and so does an empty `formats`. */
  writeOverride(clip: Clip, format: string, override: ClipFormatOverride): void {
    const formats: Record<string, ClipFormatOverride> = { ...clip.formats };
    if (Object.keys(override).length > 0) formats[format] = override;
    else delete formats[format];
    if (Object.keys(formats).length > 0) clip.formats = formats;
    else delete clip.formats;
  }

  /**
   * Merge `backdrop` field by field into the clip's (ADR 0031; `null` clears). Only generated clips take one; on the
   * timeline's bottom picture track it is stored with a warning, since nothing is below to blur.
   */
  setBackdrop(track: AnyClipTrack, clip: Clip, backdrop: NonNullable<OperationArgs<"clip.set">["backdrop"]> | null): void {
    if (isMedia(clip) || isNested(clip)) {
      throw this.invalid(`only generated clips take \`backdrop\`; ${clip.id} is ${clip.type}.`, {
        field: "backdrop",
        hint: "Put the glass on the generated card above the footage, not on the footage.",
      });
    }
    if (track.kind === "audio") throw this.invalid("audio tracks take no `backdrop`.", { field: "backdrop" });
    if (backdrop === null) {
      delete clip.backdrop;
      return;
    }
    const merged = { ...clip.backdrop, ...backdrop };
    if (merged.blur === undefined) {
      throw this.invalid(`${clip.id} has no backdrop yet: give \`blur\` too.`, { field: "backdrop", hint: "Glass of the motion kit: { blur: 46, saturate: 1.45, dim: 0.55 }." });
    }
    clip.backdrop = { blur: merged.blur, ...(merged.saturate !== undefined ? { saturate: merged.saturate } : {}), ...(merged.dim !== undefined ? { dim: merged.dim } : {}) };
    const bottom = this.draft.tracks.find((candidate) => candidate.kind === "video" || candidate.kind === "program");
    if (bottom === track) {
      this.warnings.push(`${clip.id} is on the bottom picture track ${track.id}: nothing is below it, so its backdrop is not drawn until it moves to an upper track.`);
    }
  }

  /**
   * Merge `grade` field by field into the clip's (ADR 0031; `null` clears, and so does a merge left with no field).
   * Media, generated and nested timeline clips on video tracks take one; the LUT file is read when the clip is drawn or
   * exported, and a LUT path outside the project is refused here, as export would refuse it.
   */
  setGrade(track: AnyClipTrack, clip: Clip, grade: NonNullable<OperationArgs<"clip.set">["grade"]> | null): void {
    if (track.kind === "audio") throw this.invalid("audio tracks take no `grade`: they show no picture.", { field: "grade" });
    const lut = grade?.lut;
    // win32 rules: they take `/x`, `C:\x` and `\\host\x` as absolute.
    if (typeof lut === "string" && (win32.isAbsolute(lut) || normalize(lut.replaceAll("\\", "/")).split("/")[0] === "..")) {
      throw this.invalid(`\`grade.lut\` ${lut} is outside the project; export and the preview read LUTs from the project only.`, {
        field: "grade",
        hint: "Copy the .cube file into the project (e.g. `luts/`) and pass its project-relative path.",
      });
    }
    const merged: Record<string, unknown> = grade === null ? {} : { ...clip.grade };
    for (const [field, value] of Object.entries(grade ?? {})) {
      if (value === null) delete merged[field];
      else if (value !== undefined) merged[field] = value;
    }
    if (Object.keys(merged).length === 0) delete clip.grade;
    else clip.grade = merged as Grade;
  }

  /**
   * Merge `motionBlur` field by field into a generated clip's (ADR 0041; `null` clears, `{}` turns it on with the
   * defaults). Stored with a warning when the clip's plugin does not apply it: that clip renders sharp.
   */
  async setMotionBlur(track: AnyClipTrack, clip: Clip, motionBlur: NonNullable<OperationArgs<"clip.set">["motionBlur"]> | null): Promise<void> {
    if (isMedia(clip) || isNested(clip)) {
      throw this.invalid(`only generated clips take \`motionBlur\`; ${clip.id} is ${clip.type}.`, {
        field: "motionBlur",
        hint: isNested(clip) ? "Blur the generated clips inside the nested timeline." : "Footage carries the blur of the camera that shot it.",
      });
    }
    if (track.kind === "audio") throw this.invalid("audio tracks take no `motionBlur`.", { field: "motionBlur" });
    if (motionBlur === null) {
      delete clip.motionBlur;
      return;
    }
    clip.motionBlur = { ...clip.motionBlur, ...defined(motionBlur) };
    if (!(await this.adapter(clip.type)).motionBlur) {
      this.warnings.push(`the ${clip.type} plugin does not apply motion blur yet: ${clip.id} keeps rendering sharp until it does.`);
    }
  }

  /** Merge `chromaKey` field by field into a media clip's (ADR 0057; `null` clears). The first one needs its `color`. */
  setChromaKey(track: AnyClipTrack, clip: Clip, chromaKey: NonNullable<OperationArgs<"clip.set">["chromaKey"]> | null): void {
    if (!isMedia(clip)) {
      throw this.invalid(`only media clips take \`chromaKey\`; ${clip.id} is ${clip.type}.`, {
        field: "chromaKey",
        hint: isNested(clip) ? "Set it on the media clips inside the nested timeline." : "A composition draws its own transparency.",
      });
    }
    if (track.kind === "audio") throw this.invalid("audio tracks take no `chromaKey`: they show no picture.", { field: "chromaKey" });
    if (chromaKey === null) {
      delete clip.chromaKey;
      return;
    }
    const { color = clip.chromaKey?.color, ...numbers } = defined(chromaKey);
    if (color === undefined) {
      throw this.invalid("`chromaKey` needs the screen's `color` the first time.", {
        field: "chromaKey",
        hint: `Read it off the picture: \`frameshell chroma detect ${clip.id}\` (\`chroma.detect\`).`,
      });
    }
    clip.chromaKey = { ...clip.chromaKey, ...numbers, color };
  }

  /**
   * Merge `vignette` field by field into a media or generated clip's (ADR 0043; `null` clears, `{}` turns it on with the
   * defaults). A nested timeline clip is refused: flattening would give each clip inside its own vignette.
   */
  setVignette(track: AnyClipTrack, clip: Clip, vignette: NonNullable<OperationArgs<"clip.set">["vignette"]> | null): void {
    if (isNested(clip)) {
      throw this.invalid(`nested timeline clips take no \`vignette\`; ${clip.id} is ${clip.type}.`, {
        field: "vignette",
        hint: "Set it on the clips inside the nested timeline, each of which is darkened at its own edges.",
      });
    }
    if (track.kind === "audio") throw this.invalid("audio tracks take no `vignette`: they show no picture.", { field: "vignette" });
    if (vignette === null) {
      delete clip.vignette;
      return;
    }
    clip.vignette = { ...clip.vignette, ...defined(vignette) };
  }

  /**
   * Merge `grain` field by field into a media or generated clip's (ADR 0043; `null` clears, `{}` turns it on with the
   * defaults). A nested timeline clip is refused, as for the vignette.
   */
  setGrain(track: AnyClipTrack, clip: Clip, grain: NonNullable<OperationArgs<"clip.set">["grain"]> | null): void {
    if (isNested(clip)) {
      throw this.invalid(`nested timeline clips take no \`grain\`; ${clip.id} is ${clip.type}.`, {
        field: "grain",
        hint: "Set it on the clips inside the nested timeline that show footage.",
      });
    }
    if (track.kind === "audio") throw this.invalid("audio tracks take no `grain`: they show no picture.", { field: "grain" });
    if (grain === null) {
      delete clip.grain;
      return;
    }
    clip.grain = { ...clip.grain, ...defined(grain) };
  }

  /**
   * Set how a media or generated clip mixes with the picture below it (ADR 0059); `normal` covers it. A nested
   * timeline clip is refused: flattening would mix each clip inside on its own, with the ones under it there too.
   */
  setBlend(track: AnyClipTrack, clip: Clip, blend: NonNullable<OperationArgs<"clip.set">["blend"]>): void {
    if (isNested(clip)) {
      throw this.invalid(`nested timeline clips take no \`blend\`; ${clip.id} is ${clip.type}.`, {
        field: "blend",
        hint: "Set it on the clips inside the nested timeline.",
      });
    }
    if (track.kind === "audio") throw this.invalid("audio tracks take no `blend`: they show no picture.", { field: "blend" });
    if (blend === "normal") {
      delete clip.blend;
      return;
    }
    clip.blend = blend;
    const bottom = this.draft.tracks.find((candidate) => candidate.kind === "video" || candidate.kind === "program");
    if (bottom === track) {
      this.warnings.push(`${clip.id} is on the bottom picture track ${track.id}: nothing is below it to mix with, so its blend mode is not applied until it moves to an upper track.`);
    }
  }

  /**
   * ADR 0031 decision 9: footage that looks like LOG or HDR is graded all the same, with a warning. A source the
   * context cannot read says nothing here: the grade is no less valid, and export reports the file.
   */
  async warnLogFootage(asset: string): Promise<void> {
    let log: LogHint | null | undefined;
    try {
      log = (await this.context.source(asset)).log;
    } catch {
      return;
    }
    if (log) this.warnings.push(logFootageWarning(asset, log));
  }

  /** Merge `elements` per selector (`null` removes one, `null` for all clears); empty ends up absent. */
  setElements(clip: AdapterClip, elements: OperationArgs<"clip.set">["elements"], adapter: ClipTypeInfo): void {
    if (elements === null) {
      delete clip.elements;
      return;
    }
    if (!adapter.elementStyles) {
      throw this.invalid(`the ${clip.type} plugin does not support \`elements\` yet.`, {
        field: "elements",
        hint: "Update the plugin, or change the composition file itself.",
      });
    }
    const merged: Record<string, ElementAdjust> = { ...clip.elements };
    for (const [selector, adjust] of Object.entries(elements ?? {})) {
      if (adjust === null) delete merged[selector];
      else merged[selector] = adjust;
    }
    try {
      elementStyles(merged);
    } catch (error) {
      throw this.invalid((error as Error).message, { field: "elements" });
    }
    if (Object.keys(merged).length === 0) delete clip.elements;
    else clip.elements = merged;
  }

  async cut(args: OperationArgs<"cut">): Promise<void> {
    const g = this.grid;
    const tracks = args.tracks ? args.tracks.map((id) => this.clipTrack(id)) : this.openTracks();
    if (g.frame(args.to) <= g.frame(args.from)) {
      throw this.invalid(`\`to\` (${g.snap(args.to)}) must be after \`from\` (${g.snap(args.from)}) by at least one frame.`, {
        field: "to",
        valid: { min: g.seconds(g.frame(args.from) + 1), max: Number.MAX_SAFE_INTEGER },
      });
    }
    const snap = { enabled: args.snap !== false, window: args.snapWindow ?? this.context.snapWindow ?? DEFAULT_SNAP_WINDOW_S };
    const clips = tracks.flatMap((track): Clip[] => {
      if (track.kind !== "program") return structuredClone(track.clips);
      const group = programGroup(this.draft, track);
      return group ? track.clips.flatMap((shot) => shotSound(shot, group)) : [];
    });
    const resolve = (time: number, edge: EditPoint["edge"]) =>
      this.resolve(snap.enabled, { time, clock: "timeline", edge, window: snap.window, clips });
    const from = this.report("from", null, args.from, g.snap(await resolve(args.from, "end")));
    const to = this.report("to", null, args.to, g.snap(await resolve(args.to, "start")));
    if (g.frame(to) <= g.frame(from)) {
      throw this.invalid(`both edges snapped into the same pause (from ${args.from} -> ${from}, to ${args.to} -> ${to}).`, {
        field: "to",
        hint: "Cut between two different pauses, or pass `snap: false` (CLI `--no-snap`) to cut exactly.",
      });
    }
    const [F, T] = [g.frame(from), g.frame(to)];
    const shift = to - from;
    if (this.coversClipTracks(tracks)) this.cutMarkers(F, T, shift);
    for (const track of tracks) {
      const kept: AnyClip[] = [];
      for (const clip of clipsOf(track)) {
        const S = g.frame(clip.start);
        if (S >= T) {
          // After the range: only moves, so its end is not needed (it may be unknown).
          clip.start = g.snap(clip.start - shift);
          kept.push(clip);
          continue;
        }
        const E = g.frame((await this.span(clip)).end);
        if (E <= F) {
          kept.push(clip);
        } else if (S >= F && E <= T) {
          // Entirely inside the range: removed.
        } else if (S < F && E > T) {
          this.warnInsideGenerated(clip);
          const right = structuredClone(clip);
          right.id = this.newId("c");
          await this.dropTailDip(clip);
          this.trimTail(clip, from);
          this.trimHead(right, to);
          this.dropCutEdgeFields(clip, "tail");
          this.dropCutEdgeFields(right, "head");
          right.start = from;
          for (const part of [clip, right]) if (!this.isEmpty(part)) kept.push(part);
        } else if (S < F) {
          this.warnInsideGenerated(clip);
          await this.dropTailDip(clip);
          this.trimTail(clip, from);
          this.dropCutEdgeFields(clip, "tail");
          if (!this.isEmpty(clip)) kept.push(clip);
        } else {
          this.warnInsideGenerated(clip);
          this.trimHead(clip, to);
          this.dropCutEdgeFields(clip, "head");
          clip.start = from;
          if (!this.isEmpty(clip)) kept.push(clip);
        }
      }
      clipsOf(track).splice(0, track.clips.length, ...kept);
    }
  }

  /**
   * A split or cut makes a new edge: a clip's new tail loses its `fadeOut` and `audio.fadeOutMs`, its new head its
   * `dissolve`, `shape`, `fadeIn` and `audio.fadeInMs`. Keys stay.
   */
  dropCutEdgeFields(clip: AnyClip, edge: "head" | "tail"): void {
    if (isShotClip(clip)) return;
    if (edge === "tail") delete clip.fadeOut;
    else clearIncoming(clip);
    if (isMedia(clip)) setAudioFades(clip, edge === "head" ? 0 : undefined, edge === "tail" ? 0 : undefined);
  }

  // Transitions and keyframes (ADR 0018)

  /** Clips `transition.set` changed; their transition warnings are given even when the issue was already there. */
  readonly #touched = new Set<string>();

  /** Video and audio tracks a transition op targets: `names`, else every one. Program tracks are skipped with a warning. */
  transitionTargets(names: readonly string[] | undefined): ClipTrack[] {
    const tracks = names ? names.map((id) => this.clipTrack(id)) : this.openTracks();
    const skipped = tracks.filter((track) => track.kind === "program");
    if (skipped.length > 0) {
      this.warnings.push(
        `skipped multicam program track${skipped.length === 1 ? "" : "s"} ${skipped.map((t) => t.id).join(", ")}: shots take no transitions yet, they cut hard.`,
      );
    }
    return tracks.filter((track): track is ClipTrack => track.kind !== "program");
  }

  /** The clip starting at timeline second `at` and the clip ending there, on `track`; either may be missing. */
  async edgeAt(track: ClipTrack, at: number): Promise<{ incoming?: Clip; outgoing?: Clip }> {
    const g = this.grid;
    const found: { incoming?: Clip; outgoing?: Clip } = {};
    for (const clip of track.clips) {
      if (g.frame(clip.start) === g.frame(at)) found.incoming = clip;
      else if (g.frame(clip.start) < g.frame(at)) {
        const end = await this.end(clip);
        if (end !== null && g.frame(end) === g.frame(at)) found.outgoing = clip;
      }
    }
    return found;
  }

  /** Edge times of `tracks`, for the error of an `at` that is none. */
  async edgeTimes(tracks: readonly ClipTrack[]): Promise<string> {
    const times = new Set<number>();
    for (const track of tracks) {
      for (const clip of track.clips) {
        times.add(clip.start);
        const end = await this.end(clip);
        if (end !== null) times.add(end);
      }
    }
    const sorted = [...times].sort((a, b) => a - b);
    return sorted.length === 0 ? "The targeted tracks have no clips." : `Clip edges: ${sorted.join(", ")}.`;
  }

  /** Visit the edge at `at` of every targeted track that has one; throws when none has. */
  async eachEdge(
    at: number,
    names: readonly string[] | undefined,
    visit: (edge: { incoming?: Clip; outgoing?: Clip }, track: ClipTrack) => void,
  ): Promise<void> {
    const tracks = this.transitionTargets(names);
    let found = false;
    for (const track of tracks) {
      const edge = await this.edgeAt(track, at);
      if (!edge.incoming && !edge.outgoing) continue;
      found = true;
      visit(edge, track);
    }
    if (!found) {
      throw this.invalid(`no clip edge at ${at} s on ${tracks.length === 0 ? "any video or audio track" : tracks.map((t) => t.id).join(", ")}.`, {
        field: "at",
        hint: await this.edgeTimes(tracks),
      });
    }
  }

  async transitionSet(args: OperationArgs<"transition.set">): Promise<void> {
    const g = this.grid;
    const frame = g.seconds(1);
    const length = Math.max(g.snap(args.duration), frame);
    // A fade at a cut is two halves that sum to `length` in whole frames; the incoming one takes an odd frame.
    const frames = g.frame(length);
    const outgoingHalf = Math.floor(frames / 2);
    const { kind } = args;
    const shaped = isShapeKind(kind);
    // Which kinds take which field (the schema checks the same on a hand edit).
    const takes: Record<"direction" | "origin" | "count", readonly string[]> = { direction: ["wipe", "push", "slats"], origin: ["iris", "zoom"], count: ["slats", "grid"] };
    for (const field of ["direction", "origin", "count"] as const) {
      if (args[field] !== undefined && !takes[field].includes(kind)) {
        throw this.invalid(`\`${field}\` is for ${takes[field].map((name) => `\`${name}\``).join(", ")}; ${article(kind)} has none.`, {
          field,
          ...(kind === "iris" && field === "direction" ? { hint: "An iris opens from `origin`." } : {}),
        });
      }
    }
    if (args.origin !== undefined && !orderedFrameRect(args.origin)) {
      throw this.invalid("`origin` is `[x0, y0, x1, y1]` in fractions of the frame, with x0 <= x1 and y0 <= y1.", { field: "origin" });
    }
    if (kind === "dip-cut") return this.dipCut(args);
    const at = g.snap(args.at);
    const { bottom } = this.bottomVideoTrack();
    let dipped: Clip | undefined;
    await this.eachEdge(at, args.tracks, ({ incoming, outgoing }, track) => {
      for (const clip of [incoming, outgoing]) if (clip) this.#touched.add(clip.id);
      if (incoming) clearIncoming(incoming);
      if (outgoing) delete outgoing.fadeOut;
      if (outgoing && track === bottom) dipped = outgoing;
      if (incoming && outgoing) {
        if (kind === "fade") {
          if (outgoingHalf > 0) outgoing.fadeOut = g.seconds(outgoingHalf);
          incoming.fadeIn = g.seconds(frames - outgoingHalf);
        } else {
          incoming.dissolve = length;
          if (shaped && track.kind === "video") {
            incoming.shape = {
              kind,
              ...(takes.direction.includes(kind) ? { direction: args.direction ?? "left" } : {}),
              ...(args.origin ? { origin: args.origin } : {}),
              ...(args.count !== undefined ? { count: args.count } : {}),
            };
          }
        }
        return;
      }
      if (incoming) incoming.fadeIn = length;
      else outgoing!.fadeOut = length;
      if (shaped && track.kind === "video") {
        this.warnings.push(`${kind} at ${at} s on ${track.id}: no clip is butted there, so it fades ${incoming ? "in" : "out"} instead.`);
      }
    });
    // Replaces a dip cut there too (ADR 0030 decision 4): its keys would darken under the new transition.
    if (dipped) await this.clearDip(dipped);
    if (bottom) await this.warnVariety(bottom);
  }

  /**
   * The bottom picture layer as export and preview stack the tracks (ADR 0030): the first shown picture track, when it
   * is a video track (a program track there leaves none); `note` names it for messages.
   */
  bottomVideoTrack(): { bottom?: ClipTrack; note: string } {
    const first = this.draft.tracks.find(showsPicture);
    const bottom = first?.kind === "video" ? first : undefined;
    const note = bottom ? `the bottom one is ${bottom.id}` : first ? `program track ${first.id} is the bottom picture layer` : "no video track shows a picture";
    return { ...(bottom ? { bottom } : {}), note };
  }

  /**
   * `transition.set kind: "dip-cut"` (ADR 0030 decision 5): a hard cut on the bottom video track, the clip ending at
   * `at` darkened over black by {@link DIP_DEPTH} across its last {@link DIP_FRAMES} frames, written as `opacity` keys.
   * Running it again writes the same keys; sound and other tracks are not touched.
   */
  async dipCut(args: OperationArgs<"transition.set">): Promise<void> {
    const g = this.grid;
    const at = g.snap(args.at);
    const { bottom, note } = this.bottomVideoTrack();
    const named = (args.tracks ?? []).map((id) => this.clipTrack(id));
    const upper = named.filter((track) => track.kind === "video" && track !== bottom).map((track) => track.id);
    if (upper.length > 0) {
      throw this.invalid(
        `a dip cut darkens the bottom video track over black; on ${upper.join(", ")} lowering opacity would show the track below instead (${note}).`,
        { field: "tracks", hint: "Use kind fade on an upper track, or leave `tracks` out." },
      );
    }
    if (!bottom || (named.length > 0 && !named.includes(bottom))) {
      throw this.invalid(`a dip cut plays on the bottom video track: ${bottom ? `${note}, and \`tracks\` leaves it out` : note}.`, { field: "tracks" });
    }
    const ignored = named.filter((track) => track.kind !== "video").map((track) => track.id);
    if (ignored.length > 0) this.warnings.push(`a dip cut leaves sound as it is: ${ignored.join(", ")} not changed.`);
    const { incoming, outgoing } = await this.edgeAt(bottom, at);
    if (!outgoing) {
      throw this.invalid(`no clip ends at ${at} s on ${bottom.id}: a dip cut darkens the clip that ends at the cut.`, {
        field: "at",
        hint: await this.edgeTimes([bottom]),
      });
    }
    for (const clip of [incoming, outgoing]) if (clip) this.#touched.add(clip.id);
    if (incoming) clearIncoming(incoming);
    delete outgoing.fadeOut;
    if (!(await this.writeDip(outgoing))) throw this.invalid(`${outgoing.id} is one frame long: too short to darken before the cut.`, { field: "at" });
    await this.warnVariety(bottom);
  }

  /**
   * Writes a dip cut's two `opacity` keys at `clip`'s current end, replacing keys between them: its level at the first
   * darkened frame, then {@link DIP_DEPTH} less at its last frame. False when the clip is one frame long (nothing written).
   */
  async writeDip(clip: Clip): Promise<boolean> {
    const g = this.grid;
    const { lane, from, last } = await this.dipLane(clip);
    if (from === last) return false;
    const level = placementAt(clip, g.seconds(from)).opacity;
    const half = this.halfFrame(clip);
    const kept = lane.filter((key) => key.at < this.keyAt(clip, from) - half || key.at > this.keyAt(clip, last) + half);
    const dip: ClipKey[] = [
      { at: this.keyAt(clip, from), value: round4(level) },
      { at: this.keyAt(clip, last), value: round4(level * (1 - DIP_DEPTH)) },
    ];
    clip.keys = { ...clip.keys, opacity: [...kept, ...dip].sort((a, b) => a.at - b.at) as [ClipKey, ...ClipKey[]] };
    return true;
  }

  /** Removes the dip cut keys at indexes `dip` ({@link Edit.dipKeys}) from `clip`, dropping empty key lanes. */
  dropDip(clip: Clip, dip: readonly [number, number]): void {
    const lane = clip.keys!.opacity!.filter((_, index) => !dip.includes(index));
    const keys: ClipKeys = { ...clip.keys };
    if (lane.length > 0) keys.opacity = lane as [ClipKey, ...ClipKey[]];
    else delete keys.opacity;
    if (Object.keys(keys).length === 0) delete clip.keys;
    else clip.keys = keys;
  }

  /** Removes the dip cut at `clip`'s end, if it has one; true when it did. */
  async clearDip(clip: Clip): Promise<boolean> {
    const dip = await this.dipKeys(clip);
    if (dip) this.dropDip(clip, dip);
    return dip !== null;
  }

  /**
   * Before a split or cut gives `clip` a new tail: removes the dip cut at its old end. A right part cloned before keeps
   * it, at the same source seconds; the left part's new tail is no cut.
   */
  async dropTailDip(clip: AnyClip): Promise<void> {
    if (!isShotClip(clip)) await this.clearDip(clip);
  }

  /** True when `clip` has `opacity` keys on the frames a dip cut keys (its last {@link DIP_FRAMES} + 1). */
  async endKeys(clip: Clip): Promise<boolean> {
    const { lane, from } = await this.dipLane(clip);
    const start = this.keyAt(clip, from) - this.halfFrame(clip);
    return lane.some((key) => key.at >= start);
  }

  /** Clip-clock second of timeline frame `frame` of `clip`, rounded as `clip.key` rounds a key's `at`. */
  keyAt(clip: Clip, frame: number): number {
    return Math.round(clipTime(clip, this.grid.seconds(frame)) * 1000) / 1000;
  }

  /** Half a frame of timeline time on `clip`'s own clock: keys this close are at one frame. */
  halfFrame(clip: Clip): number {
    return (0.5 / this.context.fps) * (isMedia(clip) ? (clip.speed ?? 1) : 1);
  }

  /** `clip`'s `opacity` keys and the frames a dip cut keys: `from` (full level) and `last`, the clip's last frame. */
  async dipLane(clip: Clip): Promise<{ lane: ClipKey[]; from: number; last: number }> {
    const g = this.grid;
    const last = g.frame((await this.span(clip)).end) - 1;
    return { lane: [...(clip.keys?.opacity ?? [])], from: Math.max(g.frame(clip.start), last - DIP_FRAMES), last };
  }

  /** Indexes in `clip`'s `opacity` keys of the two keys a dip cut wrote at its end; null when it has none. */
  async dipKeys(clip: Clip): Promise<[number, number] | null> {
    if (!clip.keys?.opacity) return null;
    const { lane, from, last } = await this.dipLane(clip);
    if (from === last) return null;
    return dipKeyIndexes(lane, this.keyAt(clip, from), this.keyAt(clip, last), this.halfFrame(clip));
  }

  /**
   * ADR 0030 decision 8: warn when the bottom track's scene cuts break a variety rule: three transitions of one kind in
   * a row, or more than a third hard cuts. A cut between two clips of one asset (a jump cut in one take) is no scene cut.
   */
  async warnVariety(track: ClipTrack): Promise<void> {
    const g = this.grid;
    const sorted = [...track.clips].sort((a, b) => a.start - b.start);
    const cuts: { at: number; kind: string }[] = [];
    for (let i = 1; i < sorted.length; i++) {
      const before = sorted[i - 1]!;
      const clip = sorted[i]!;
      const end = await this.end(before);
      if (end === null || g.frame(end) !== g.frame(clip.start)) continue;
      if ("asset" in before && "asset" in clip && before.asset === clip.asset) continue;
      const mixed = clip.shape?.kind ?? (clip.dissolve !== undefined ? "dissolve" : clip.fadeIn !== undefined || before.fadeOut !== undefined ? "fade" : null);
      const kind = mixed ?? ((await this.dipKeys(before)) ? "dip cut" : "cut");
      cuts.push({ at: clip.start, kind });
    }
    for (let i = 2; i < cuts.length; i++) {
      const run = cuts.slice(i - 2, i + 1);
      if (run[0]!.kind === "cut" || !run.every((cut) => cut.kind === run[0]!.kind)) continue;
      const kind = run[0]!.kind;
      this.warnings.push(
        `variety: the cuts at ${run.map((cut) => cut.at).join(", ")} s on ${track.id} are all ${kind === "slats" ? kind : /(sh|s)$/.test(kind) ? `${kind}es` : `${kind}s`}; ` +
          "never three of a kind in a row. Pick each by why the picture changes.",
      );
      break;
    }
    const hard = cuts.filter((cut) => cut.kind === "cut").length;
    if (cuts.length >= 3 && hard * 3 > cuts.length) {
      this.warnings.push(`variety: ${hard} of ${cuts.length} scene cuts on ${track.id} are hard cuts; at most a third should be.`);
    }
  }

  async transitionRemove(args: OperationArgs<"transition.remove">): Promise<void> {
    const at = this.grid.snap(args.at);
    let cleared = false;
    const { bottom } = this.bottomVideoTrack();
    let dipped: Clip | undefined;
    await this.eachEdge(at, args.tracks, ({ incoming, outgoing }, track) => {
      if (incoming && (incoming.dissolve !== undefined || incoming.fadeIn !== undefined || incoming.shape !== undefined)) cleared = true;
      if (outgoing && outgoing.fadeOut !== undefined) cleared = true;
      if (incoming) clearIncoming(incoming);
      if (outgoing) delete outgoing.fadeOut;
      if (outgoing && track === bottom) dipped = outgoing;
    });
    // A dip cut is keys on the clip ending at the cut (ADR 0030 decision 5): they go with it.
    if (dipped && (await this.clearDip(dipped))) cleared = true;
    if (!cleared && dipped && (await this.endKeys(dipped))) {
      this.warnings.push(
        `no transition at ${at} s; the opacity keys at the end of ${dipped.id} are no dip cut (edited after it, or set by hand) and stay: ` +
          "change them with `clip.key`.",
      );
    } else if (!cleared) this.warnings.push(`no transition at ${at} s: nothing to remove.`);
  }

  async clipKey(args: OperationArgs<"clip.key">): Promise<void> {
    const { clip: id, prop, time, value, ease, remove, clear, format } = args;
    const { track, clip } = this.clip(id);
    if (isShotClip(clip)) {
      throw this.invalid(`${clip.id} is a shot; shots take no keyframes yet.`, { field: "clip", hint: "Key a clip on a video or audio track." });
    }
    if (track.kind === "audio" && prop !== "gain") {
      throw this.invalid(`audio tracks take only \`gain\` keys, not \`${prop}\`.`, { field: "prop" });
    }
    if (format !== undefined) {
      this.checkFormat(format);
      if (prop === "gain") throw this.invalid("sound is shared by every format: key `gain` without `format`.", { field: "prop" });
    }
    // In a format the keys read and written are that format's (ADR 0027): its own, else the clip's.
    const shown = format === undefined ? clip : clipInFormat(clip, format);
    if (clear === true) {
      if ([time, value, ease, remove].some((given) => given !== undefined)) {
        throw this.invalid("`clear` removes every key of the property and takes no other field.", { field: "clear" });
      }
      if (format !== undefined && prop !== "gain") this.writeFormatKeys(clip, format, prop, []);
      else if (clip.keys) {
        delete clip.keys[prop];
        if (Object.keys(clip.keys).length === 0) delete clip.keys;
      }
      return;
    }
    if (time === undefined) throw this.invalid("give the key `time` (timeline seconds), or `clear: true`.", { field: "time" });
    const g = this.grid;
    const t = g.snap(time);
    const end = (await this.span(clip)).end;
    if (g.frame(t) < g.frame(clip.start) || g.frame(t) > g.frame(end)) {
      throw this.invalid(`time ${t} is outside ${clip.id} (${clip.start}–${end}).`, { field: "time", valid: { min: clip.start, max: end } });
    }
    const speed = isMedia(clip) ? (clip.speed ?? 1) : 1;
    const at = Math.round(clipTime(clip, t) * 1000) / 1000;
    const keys: ClipKey[] = [...(shown.keys?.[prop] ?? [])];
    // Half a frame of timeline time, on the clip's own clock.
    const half = (0.5 / this.context.fps) * speed;
    const found = keys.findIndex((key) => Math.abs(key.at - at) < half);
    if (remove === true) {
      if (value !== undefined || ease !== undefined) throw this.invalid("`remove` takes no `value` or `ease`.", { field: "remove" });
      if (found < 0) {
        const where = keys.map((key) => g.snap(clip.start + (key.at - (clip.in ?? 0)) / speed));
        throw this.invalid(`${clip.id} has no \`${prop}\` key at ${t} s.`, {
          field: "time",
          hint: where.length > 0 ? `Keys at: ${where.join(", ")}.` : "It has none.",
        });
      }
      keys.splice(found, 1);
    } else {
      const now = prop === "gain" ? gainAt(clip, t) : placementAt(shown, t)[prop];
      const next = Math.round((value ?? now) * 10000) / 10000;
      if (prop === "scale" && next <= 0) throw this.invalid("`scale` must be above 0.", { field: "value" });
      if (prop === "opacity" && (next < 0 || next > 1)) throw this.invalid("`opacity` is 0 to 1.", { field: "value" });
      const kept = ease ?? keys[found]?.ease;
      const key: ClipKey = { at: found >= 0 ? keys[found]!.at : at, value: next, ...(kept && kept !== "linear" ? { ease: kept } : {}) };
      if (found >= 0) keys[found] = key;
      else keys.splice(keys.filter((other) => other.at < at).length, 0, key);
    }
    if (format !== undefined && prop !== "gain") return this.writeFormatKeys(clip, format, prop, keys);
    const all: ClipKeys = { ...clip.keys };
    if (keys.length === 0) delete all[prop];
    else all[prop] = keys as [ClipKey, ...ClipKey[]];
    if (Object.keys(all).length === 0) delete clip.keys;
    else clip.keys = all;
  }

  /** `keys` as `clip`'s picture keys of `prop` in `format`; none: the format follows the clip's own keys of it again. */
  writeFormatKeys(clip: Clip, format: string, prop: "x" | "y" | "scale" | "opacity", keys: readonly ClipKey[]): void {
    const override: ClipFormatOverride = { ...clip.formats?.[format] };
    const picture: NonNullable<ClipFormatOverride["keys"]> = { ...override.keys };
    if (keys.length === 0) delete picture[prop];
    else picture[prop] = keys as [ClipKey, ...ClipKey[]];
    if (Object.keys(picture).length > 0) override.keys = picture;
    else delete override.keys;
    this.writeOverride(clip, format, override);
  }

  /**
   * `track.duck`: write the dip `curve` into the `gain` keys of every clip of audio track `args.track` (ADR 0018).
   * Keys marked `auto: "duck"` from an earlier run go; keys without the mark stay and set the level the dip is
   * taken from, and a hand key inside a dip is dipped too (it keeps its level in `base` for the next run). A clip the
   * dip never touches ends with no duck keys. `args.settings` (what the method was asked) goes to `audio.duck` of each clip that gets duck keys.
   */
  async trackDuck(args: OperationArgs<"track.duck">): Promise<void> {
    const track = this.clipTrack(args.track);
    if (track.kind !== "audio") {
      throw this.invalid(`${track.id} is a ${track.kind} track; ducking writes gain keys on the clips of an audio track.`, {
        field: "track",
        hint: `Audio tracks: ${this.mediaTracks().filter((t) => t.kind === "audio").map((t) => t.id).join(", ") || "none"}.`,
      });
    }
    const curve = args.curve;
    let ducked = 0;
    for (const clip of track.clips.filter((candidate): candidate is Clip => !isShotClip(candidate))) {
      // Music keys are part of the level the dip is taken from, like hand keys: they stay and are dipped too.
      const hand = restoredKeys(clip.keys?.gain ?? []);
      const kept: ClipKeys = { ...clip.keys };
      delete kept.gain;
      const speed = isMedia(clip) ? (clip.speed ?? 1) : 1;
      const end = (await this.span(clip)).end;
      const lane = clip.audio?.muted === true ? hand : this.duckLane(clip, hand, curve, end, speed);
      const keyed = lane.some((key) => key.auto === "duck");
      if (keyed) ducked++;
      // The settings stay with the keys they wrote: a clip no dip touches ends with neither.
      if (keyed && args.settings) clip.audio = { ...clip.audio, duck: structuredClone(args.settings) };
      else if (clip.audio?.duck) {
        const { duck: _duck, ...rest } = clip.audio;
        if (Object.keys(rest).length > 0) clip.audio = rest;
        else delete clip.audio;
      }
      if (lane.length > 0) kept.gain = lane as [ClipKey, ...ClipKey[]];
      if (Object.keys(kept).length === 0) delete clip.keys;
      else clip.keys = kept;
    }
    if (ducked === 0) this.warnings.push(`no clip of ${track.id} lies under speech: no duck keys written.`);
  }

  /**
   * Gain lane of one clip after ducking: its level (`hand` keys, else `audio.gain`) minus the dip at each point of
   * `curve` inside it, at its start and end, and at every hand key. A hand key where the dip is on comes back dipped
   * (`auto: "duck"`, level in `base`); one outside any dip stays as it is. The hand keys alone when no dip touches the clip.
   */
  duckLane(clip: Clip, hand: readonly ClipKey[], curve: readonly { time: number; dip: number }[], end: number, speed: number, mark: "duck" | "music" = "duck"): ClipKey[] {
    const g = this.grid;
    const dipPoints = curve.map((point) => ({ time: point.time, dip: point.dip }));
    const timeOf = (at: number) => clip.start + (at - (clip.in ?? 0)) / speed;
    const times = [clip.start, ...dipPoints.filter((point) => point.time > clip.start && point.time < end).map((point) => point.time), end];
    if (times.every((t) => dipAt(dipPoints, t) <= 0) && hand.every((key) => dipAt(dipPoints, timeOf(key.at)) <= 0)) return [...hand];
    // A hand key within half a frame of a curve point takes that point's place.
    const half = (0.5 / this.context.fps) * speed;
    const keys: ClipKey[] = [];
    let lastFrame = -1;
    for (const time of times) {
      const t = g.snap(time);
      const at = Math.round(clipTime(clip, t) * 1000) / 1000;
      if (hand.some((other) => Math.abs(other.at - at) < half)) continue;
      const level = keyedValueAt(hand, at) ?? clip.audio?.gain ?? 0;
      const key: ClipKey = { at, value: round4(level - dipAt(dipPoints, time)), auto: mark };
      // Two points in one frame (a ramp shorter than a frame): the later one wins.
      if (g.frame(t) === lastFrame) keys[keys.length - 1] = key;
      else keys.push(key);
      lastFrame = g.frame(t);
    }
    for (const key of hand) {
      // A shaping leaves hand keys as they are; only a duck dips them.
      if (mark === "music") {
        keys.push(key);
        continue;
      }
      const dip = dipAt(dipPoints, timeOf(key.at));
      keys.push(
        dip > 0
          ? { at: key.at, value: round4(key.value - dip), ...(key.ease ? { ease: key.ease } : {}), auto: "duck", base: key.value, ...(key.auto === "music" ? { baseAuto: "music" as const } : {}) }
          : key,
      );
    }
    return keys.sort((a, b) => a.at - b.at);
  }

  /**
   * `music.shape`: write the dip `curve` into the `gain` keys of music clip `args.clip`, marked `auto: "music"`. Keys with
   * that mark from an earlier run go, and so do duck keys (they are taken from a level that is changing; the method runs the
   * duck again over the result); keys without a mark stay and set the level the dip is taken from, and a hand key inside a dip
   * stays as it is (a warning names it). An empty curve removes the clip's music keys. `args.settings` goes to `audio.shape`
   * of a clip that ends with music keys.
   */
  async musicShape(args: OperationArgs<"music.shape">): Promise<void> {
    const { track, clip } = this.clip(args.clip);
    if (track.kind !== "audio" || isShotClip(clip) || !isMedia(clip)) {
      throw this.invalid(`${clip.id} is not a media clip of an audio track: shaping writes gain keys on music.`, { field: "clip", hint: "Name a media clip of an audio track." });
    }
    // Duck keys over a hand key give the hand key back; every other mark goes.
    const hand = restoredKeys(clip.keys?.gain ?? []).filter((key) => key.auto === undefined);
    const speed = clip.speed ?? 1;
    const end = (await this.span(clip)).end;
    const lane = clip.audio?.muted === true || args.curve.length === 0 ? hand : this.duckLane(clip, hand, args.curve, end, speed, "music");
    const keyed = lane.some((key) => key.auto === "music");
    const inside = hand.filter((key) => {
      const time = clip.start + (key.at - (clip.in ?? 0)) / speed;
      return keyed && dipAt(args.curve, time) > 0;
    });
    if (inside.length > 0) {
      this.warnings.push(`${clip.id} has ${inside.length === 1 ? "a gain key" : `${inside.length} gain keys`} of its own inside the shaped dips (${inside.map((key) => `${key.at} s`).join(", ")} of the file): ${inside.length === 1 ? "it stays" : "they stay"} as set.`);
    }
    const kept: ClipKeys = { ...clip.keys };
    delete kept.gain;
    if (lane.length > 0) kept.gain = lane as [ClipKey, ...ClipKey[]];
    if (Object.keys(kept).length === 0) delete clip.keys;
    else clip.keys = kept;
    if (keyed && args.settings) clip.audio = { ...clip.audio, shape: structuredClone(args.settings) };
    else if (clip.audio?.shape) {
      const { shape: _shape, ...rest } = clip.audio;
      if (Object.keys(rest).length > 0) clip.audio = rest;
      else delete clip.audio;
    }
    if (args.curve.length > 0 && !keyed) this.warnings.push(`no dip touches ${clip.id}: no music keys written.`);
  }

  /**
   * Warn when a transition plays shorter or differently than requested (ADR 0018 decision 4): for clips of `tracks`
   * whose issue is new in this operation, and for clips `transition.set` touched.
   */
  async warnTransitions(tracks: readonly AnyClipTrack[]): Promise<void> {
    const hasTransition = (clip: Clip) => clip.dissolve !== undefined || clip.fadeIn !== undefined || clip.fadeOut !== undefined;
    const given = new Set(this.warnings);
    for (const track of tracks) {
      if (track.kind === "program") continue;
      const old = this.before.tracks.find((candidate) => candidate.id === track.id);
      const oldClips = old && (old.kind === "video" || old.kind === "audio") ? old.clips : [];
      if (![...track.clips, ...oldClips].some(hasTransition)) continue;
      const context = await this.transitionContext([...track.clips, ...oldClips]);
      const now = transitionIssues(track.clips, context);
      const was = transitionIssues(oldClips, context);
      for (const [clipId, issues] of now) {
        for (const issue of issues) {
          if (given.has(issue) || (!this.#touched.has(clipId) && was.get(clipId)?.includes(issue))) continue;
          given.add(issue);
          this.warnings.push(issue);
        }
      }
    }
  }

  /** What {@link edgeTransitions} needs: project fps and the length of each clip's material (asset or nested timeline). */
  async transitionContext(clips: readonly Clip[]): Promise<TransitionContext> {
    const durations = new Map<string, number | undefined>();
    for (const clip of clips) {
      if (durations.has(clip.id)) continue;
      try {
        if (isMedia(clip)) {
          const info = await this.context.source(clip.asset);
          durations.set(clip.id, info.duration ?? Number.POSITIVE_INFINITY);
        } else if (isNested(clip)) {
          durations.set(clip.id, await this.nestedOf(clip));
        }
      } catch {
        durations.set(clip.id, undefined);
      }
    }
    return { fps: this.context.fps, sourceDuration: (clip) => durations.get(clip.id) };
  }

  /**
   * ADR 0015 decision 5: a cut that trims or splits an adapter clip slices its composition
   * mid-way. Clips removed whole and cuts on a clip's edge are not warned.
   */
  warnInsideGenerated(clip: AnyClip): void {
    if (CORE_CLIP_TYPES.some((type) => type === clip.type)) return;
    const ref = clip.scriptRef ? `, scriptRef ${clip.scriptRef}` : "";
    this.warnings.push(
      `cut falls inside ${clip.type} clip ${clip.id}${ref}: its composition is trimmed or split. ` +
        "Edit the audio before building visuals; re-place the clip against its script scene afterwards.",
    );
  }

  // Multicam

  /**
   * One multicam group from `args.angles` and `args.mics` (offsets already
   * measured), its program track on top, and one shot over the cameras' whole
   * length: `grid`, or `solo` for a single camera. A mic runs on past the
   * cameras without extending the group.
   */
  async multicamCreate(args: OperationArgs<"multicam.create">): Promise<void> {
    const seen = new Set<string>();
    const angles: Angle[] = [];
    const mics: Mic[] = [];
    const givenMics = args.mics ?? [];
    let end = 0;
    for (const given of args.angles) {
      if (seen.has(given.asset)) {
        throw this.invalid(`${given.asset} is listed twice.`, { field: "angles", hint: "Give each person's file once." });
      }
      seen.add(given.asset);
      const info = await this.context.source(given.asset);
      if (!info.video || info.duration === null) {
        throw this.invalid(`${given.asset} has no moving picture; a multicam angle needs a video file.`, {
          field: "angles",
          hint: "Audio-only files and still images cannot be angles; give them as mics.",
        });
      }
      if (given.mic !== undefined && given.mic !== null && given.mic >= givenMics.length) {
        throw this.invalid(`angle ${given.asset} takes mic ${given.mic}, but there are ${givenMics.length} mic(s).`, {
          field: "angles",
          hint: "`mic` is a 0-based index into `mics`.",
        });
      }
      const name = given.name ?? basename(given.asset).replace(/\.[^.]*$/, "");
      const offset = Math.round(given.offset * 1000) / 1000;
      angles.push({ id: this.angleId(name, angles), name, asset: given.asset, offset, ...(given.screen ? { screen: true } : {}) });
      end = Math.max(end, offset + info.duration);
    }
    const taken: { id: string }[] = [...angles, ...RESERVED_MIC_IDS.map((id) => ({ id }))];
    for (const given of givenMics) {
      if (seen.has(given.asset)) {
        throw this.invalid(`${given.asset} is listed twice.`, { field: "mics", hint: "A file is one angle or one mic; a camera's own sound needs no mic." });
      }
      seen.add(given.asset);
      const info = await this.context.source(given.asset);
      if (!info.audio) throw this.invalid(`${given.asset} has no sound; a mic needs an audio stream.`, { field: "mics" });
      const name = given.name ?? basename(given.asset).replace(/\.[^.]*$/, "");
      const mic: Mic = { id: this.angleId(name, taken), name, asset: given.asset, offset: Math.round(given.offset * 1000) / 1000 };
      mics.push(mic);
      taken.push(mic);
    }
    args.angles.forEach((given, index) => {
      if (given.mic === undefined) return;
      angles[index]!.mic = given.mic === null ? null : mics[given.mic]!.id;
    });
    const last = this.grid.floor(end);
    if (this.grid.frame(last) < 1) throw this.invalid(`the files add up to less than one frame (${end} s).`, { field: "angles" });
    const id = this.newId("g");
    const group: MulticamGroup = { id, ...(args.name ? { name: args.name } : {}), angles, ...(mics.length > 0 ? { mics } : {}) };
    const track: ProgramTrack = {
      id: this.newId("t"),
      kind: "program",
      name: args.name ?? "Multicam",
      group: id,
      clips: [{ id: this.newId("c"), type: "shot", start: 0, in: 0, out: last, shot: angles.length === 1 ? "solo" : "grid", angles: angles.map((angle) => angle.id) }],
    };
    this.draft.groups = [...(this.draft.groups ?? []), group];
    this.draft.tracks.push(track);
    this.warnings.push(...groupLeavesBehind(this.draft.tracks, track, [...angles, ...mics].map((source) => source.asset)));
  }

  /**
   * One multicam group from the tiles of one gallery recording (see the
   * `multicam.gallery` method): one angle per tile, each a crop of `args.asset`
   * at offset 0, and its program track with one `grid` shot over the file. The
   * file's sound plays once, through one mic every angle takes; a silent file
   * gives silent angles and no mic. With `args.group`, the tiles join that
   * group instead (see {@link Edit.galleryIntoGroup}).
   */
  async multicamGallery(args: OperationArgs<"multicam.gallery">): Promise<void> {
    const info = await this.context.source(args.asset);
    if (!info.video || info.duration === null) {
      throw this.invalid(`${args.asset} has no moving picture; a gallery recording needs a video file.`, { field: "asset" });
    }
    if (args.group !== undefined) return this.galleryIntoGroup(args, args.group);
    const angles = this.tileAngles(args, [], 0);
    const mics: Mic[] = [];
    if (info.audio) {
      const taken: { id: string }[] = [...angles, ...RESERVED_MIC_IDS.map((id) => ({ id }))];
      mics.push({ id: this.angleId("Call", taken), name: "Call", asset: args.asset, offset: 0 });
    }
    for (const angle of angles) angle.mic = mics[0]?.id ?? null;
    const last = this.grid.floor(info.duration);
    if (this.grid.frame(last) < 1) throw this.invalid(`${args.asset} is shorter than one frame (${info.duration} s).`, { field: "asset" });
    const id = this.newId("g");
    const group: MulticamGroup = { id, ...(args.name ? { name: args.name } : {}), angles, ...(mics.length > 0 ? { mics } : {}) };
    const track: ProgramTrack = {
      id: this.newId("t"),
      kind: "program",
      name: args.name ?? "Multicam",
      group: id,
      clips: [{ id: this.newId("c"), type: "shot", start: 0, in: 0, out: last, shot: "grid", angles: angles.map((angle) => angle.id) }],
    };
    this.draft.groups = [...(this.draft.groups ?? []), group];
    this.draft.tracks.push(track);
  }

  /**
   * The tiles of a call recorded as one angle of `groupId` (a Shoot session's call window, ADR 0024 decision 8) as
   * more angles of that group: at that angle's offset, heard through `args.mic` (default that angle's own sound).
   * Tracks, shots and mics stay as they are, so the session's program track keeps its shots.
   */
  galleryIntoGroup(args: OperationArgs<"multicam.gallery">, groupId: string): void {
    const { group } = this.group(groupId);
    const window = group.angles.find((angle) => angle.asset === args.asset && angle.crop === undefined) ?? group.angles.find((angle) => angle.asset === args.asset);
    if (!window) {
      throw this.invalid(`group ${group.id} has no angle playing ${args.asset}.`, {
        field: "group",
        hint: `Angles: ${group.angles.map((angle) => `${angle.id} (${angle.asset})`).join(", ")}. Without \`group\` the tiles make a new group.`,
      });
    }
    if (typeof args.mic === "string" && !group.mics?.some((mic) => mic.id === args.mic)) {
      throw this.invalid(`group ${group.id} has no mic "${args.mic}".`, { field: "mic", hint: `Mics: ${group.mics?.map((mic) => mic.id).join(", ") || "none"}.` });
    }
    const taken: { id: string }[] = [...group.angles, ...(group.mics ?? []), ...RESERVED_MIC_IDS.map((id) => ({ id }))];
    const tiles = this.tileAngles(args, taken, window.offset);
    const cropKey = (angle: Angle) => (["left", "top", "right", "bottom"] as const).map((side) => angle.crop?.[side] ?? 0).join(",");
    const there = new Set(group.angles.filter((angle) => angle.asset === args.asset).map(cropKey));
    const twin = tiles.find((tile) => there.has(cropKey(tile)));
    if (twin) {
      throw this.invalid(`group ${group.id} already has an angle of ${args.asset} cut like ${twin.name}: its tiles were added before.`, {
        field: "group",
        hint: "Rename or fix the existing tiles with `multicam.angle` instead of adding them again.",
      });
    }
    const mic = args.mic !== undefined ? args.mic : window.mic;
    for (const tile of tiles) if (mic !== undefined) tile.mic = mic;
    group.angles.push(...tiles);
  }

  /** One angle per tile of `args`, ids clear of `taken`, at `offset`. */
  tileAngles(args: OperationArgs<"multicam.gallery">, taken: readonly { id: string }[], offset: number): Angle[] {
    const angles: Angle[] = [];
    args.tiles.forEach((tile, index) => {
      const name = tile.name ?? `Tile ${index + 1}`;
      const crop: AngleCrop = {};
      for (const side of ["left", "top", "right", "bottom"] as const) {
        const value = tile.crop[side];
        if (value !== undefined && value !== 0) crop[side] = Math.round(value * 10000) / 10000;
      }
      this.checkCrop(crop, `tile ${index + 1}`, "tiles");
      angles.push({ id: this.angleId(name, [...taken, ...angles]), name, asset: args.asset, offset, ...(Object.keys(crop).length > 0 ? { crop } : {}) });
    });
    return angles;
  }

  /** InvalidOperation when `crop` of `what` leaves no picture: left + right or top + bottom reach 1. */
  checkCrop(crop: AngleCrop, what: string, field: string): void {
    for (const [a, b] of [
      ["left", "right"],
      ["top", "bottom"],
    ] as const) {
      const sum = (crop[a] ?? 0) + (crop[b] ?? 0);
      if (sum >= 1) {
        throw this.invalid(`the crop of ${what} would cut its whole picture: ${a} + ${b} = ${Number(sum.toFixed(4))}.`, {
          field,
          hint: `Keep ${a} + ${b} below 1 (fractions of the picture).`,
        });
      }
    }
  }

  /** Set one angle's offset; shots left past the group's new end are refused by {@link Edit.checkShots}. */
  multicamOffset(args: OperationArgs<"multicam.offset">): void {
    const { angle } = this.angle(args.group, args.angle);
    angle.offset = Math.round(args.offset * 1000) / 1000;
  }

  /** Name, crop, sound, mic, screen flag and transcript speaker of one angle; fields not given keep their value, defaults are not stored. */
  multicamAngle(args: OperationArgs<"multicam.angle">): void {
    const { group, angle } = this.angle(args.group, args.angle);
    const { name, crop, gain, muted, mic, screen, speaker } = args;
    if ([name, crop, gain, muted, mic, screen, speaker].every((value) => value === undefined)) {
      throw this.invalid("nothing to set.", { hint: "Pass at least one of name, crop, gain, muted, mic, screen, speaker. To fix sync use `multicam.offset`." });
    }
    if (mic !== undefined) {
      if (mic === "camera") delete angle.mic;
      else if (mic === "none") {
        angle.mic = null;
        delete angle.audio;
      } else {
        if (!group.mics?.some((candidate) => candidate.id === mic)) {
          const ids = group.mics?.map((candidate) => candidate.id);
          throw this.invalid(`group ${group.id} has no mic "${mic}".`, {
            field: "mic",
            hint: `${ids && ids.length > 0 ? `Mics: ${ids.join(", ")}` : "The group has no mics"}; or \`camera\` for the angle's own sound, \`none\` for no sound.`,
          });
        }
        angle.mic = mic;
        delete angle.audio;
      }
    }
    if ((gain !== undefined || muted !== undefined) && angle.mic !== undefined) {
      throw this.invalid(`angle ${angle.id} takes its sound from ${angle.mic === null ? "no one" : `mic ${angle.mic}`}, so it has no gain or mute of its own.`, {
        field: gain !== undefined ? "gain" : "muted",
        hint: angle.mic === null ? "Set `mic: \"camera\"` to hear its file again." : `Use multicam.mic on ${angle.mic}.`,
      });
    }
    if (name !== undefined) angle.name = name;
    if (speaker === null) delete angle.speaker;
    else if (speaker !== undefined) angle.speaker = speaker;
    if (screen === true) angle.screen = true;
    else if (screen === false) delete angle.screen;
    if (crop === null) delete angle.crop;
    else if (crop !== undefined) {
      const merged: AngleCrop = { ...angle.crop };
      for (const side of ["left", "top", "right", "bottom"] as const) {
        const value = crop[side];
        if (value === undefined) continue;
        if (value === 0) delete merged[side];
        else merged[side] = Math.round(value * 10000) / 10000;
      }
      this.checkCrop(merged, `angle ${angle.id} (group ${group.id})`, "crop");
      if (Object.keys(merged).length === 0) delete angle.crop;
      else angle.crop = merged;
    }
    if (gain !== undefined || muted !== undefined) {
      const audio = { ...angle.audio, ...(gain !== undefined ? { gain } : {}), ...(muted !== undefined ? { muted } : {}) };
      if (audio.gain === 0) delete audio.gain;
      if (audio.muted === false) delete audio.muted;
      if (Object.keys(audio).length === 0) delete angle.audio;
      else angle.audio = audio;
    }
  }

  /**
   * Layout and angles of one shot (see the `shot.set` method). The shot
   * becomes one a person chose: the director's `confidence` and `reason` go.
   */
  shotSet(args: OperationArgs<"shot.set">): void {
    const { track, clip } = this.clip(args.clip);
    if (!isShotClip(clip) || track.kind !== "program") {
      throw this.invalid(`${clip.id} is a ${clip.type} clip; only shots of a program track have a layout and angles.`, {
        field: "clip",
        hint: "Use `clip.set` for other clips.",
      });
    }
    if (args.shot === undefined && args.angles === undefined && args.corner === undefined) {
      throw this.invalid("nothing to set.", { hint: "Pass `shot` (the layout), `angles`, `corner`, or several." });
    }
    const group = programGroup(this.draft, track);
    if (!group) throw this.invalid(`program track ${track.id} names no group of this timeline.`, { field: "clip" });
    const known = group.angles.map((angle) => angle.id);
    const fits = (layout: ShotLayout, count: number) => count >= SHOT_ANGLE_COUNTS[layout][0] && count <= SHOT_ANGLE_COUNTS[layout][1];
    const takes = (layout: ShotLayout) => {
      const [min, max] = SHOT_ANGLE_COUNTS[layout];
      return min === max ? `exactly ${min} angle${min === 1 ? "" : "s"}` : `${min} or more angles`;
    };
    let angles: string[];
    let layout: ShotLayout;
    if (args.angles !== undefined) {
      const given = args.angles;
      const unknown = given.find((id) => !known.includes(id));
      if (unknown !== undefined) {
        throw this.invalid(`group ${group.id} has no angle "${unknown}".`, { field: "angles", hint: `Angles: ${known.join(", ")}.` });
      }
      const repeated = given.find((id, index) => given.indexOf(id) !== index);
      if (repeated !== undefined) throw this.invalid(`angle "${repeated}" is listed twice.`, { field: "angles", hint: "Show each angle once." });
      angles = [...given];
      layout = args.shot ?? (fits(clip.shot, angles.length) ? clip.shot : layoutFor(angles.length));
      if (!fits(layout, angles.length)) {
        throw this.invalid(`a ${layout} shot takes ${takes(layout)}; got ${angles.length}.`, { field: "angles" });
      }
    } else {
      layout = args.shot ?? clip.shot;
      const [min, max] = SHOT_ANGLE_COUNTS[layout];
      angles = clip.angles.slice(0, max);
      let fill = known;
      if (layout !== clip.shot && (layout === "screen" || layout === "pip")) {
        // The screen leads, people fill the rest: `pip` shows the screen with a person in it.
        const screens = group.angles.filter((angle) => angle.screen === true).map((angle) => angle.id);
        const lead = angles.find((id) => screens.includes(id)) ?? screens[0];
        if (lead !== undefined) angles = [lead, ...angles.filter((id) => id !== lead)].slice(0, max);
        fill = [...known.filter((id) => !screens.includes(id)), ...screens];
      }
      for (const id of fill) if (angles.length < min && !angles.includes(id)) angles.push(id);
      if (angles.length < min) {
        throw this.invalid(`a ${layout} shot takes ${takes(layout)}; group ${group.id} has ${known.length}.`, {
          field: "shot",
          hint: "Add angles to the group, or pick a layout that takes fewer.",
        });
      }
    }
    if (args.corner !== undefined && layout !== "pip") {
      throw this.invalid(`a ${layout} shot has no corner; only a pip shot's inset does.`, { field: "corner", hint: "Set `shot: \"pip\"` with it." });
    }
    clip.shot = layout;
    clip.angles = angles;
    if (layout !== "pip") delete clip.corner;
    else if (args.corner !== undefined) clip.corner = args.corner;
    delete clip.confidence;
    delete clip.reason;
  }

  /**
   * Rule-based shots over the program track of `args.group` (see the
   * `multicam.direct` method). Each shot overlapping the range, except those
   * in `keep`, gives up its group time to the director: parts outside the range
   * stay, and back-to-back parts that play on in the group are directed as one
   * stretch. An empty track is directed over the whole group, timeline = group clock.
   */
  async multicamDirect(args: OperationArgs<"multicam.direct">): Promise<void> {
    const group = this.draft.groups?.find((candidate) => candidate.id === args.group);
    if (!group) {
      const ids = (this.draft.groups ?? []).map((candidate) => candidate.id);
      throw this.invalid(`no multicam group "${args.group}" in timeline ${this.draft.id}.`, {
        field: "group",
        hint: ids.length > 0 ? `Groups: ${ids.join(", ")}.` : "There are none; make one with `frameshell multicam create`.",
      });
    }
    const track = this.draft.tracks.find((candidate): candidate is ProgramTrack => candidate.kind === "program" && candidate.group === group.id);
    if (!track) {
      throw this.invalid(`group ${group.id} has no program track to direct.`, {
        field: "group",
        hint: "Add one by editing the timeline file, or make the group again with `frameshell multicam create`.",
      });
    }
    const g = this.grid;
    const from = g.snap(args.from ?? 0);
    const to = args.to === undefined ? Number.POSITIVE_INFINITY : g.snap(args.to);
    if (to <= from) throw this.invalid(`\`to\` (${to} s) must be after \`from\` (${from} s).`, { field: "to" });
    const angles = [];
    let groupEnd = 0;
    for (const angle of group.angles) {
      const info = await this.context.source(angle.asset);
      angles.push({ id: angle.id, picture: info.video, ...(angle.screen ? { screen: true } : {}) });
      groupEnd = Math.max(groupEnd, info.duration === null ? Number.POSITIVE_INFINITY : angle.offset + info.duration);
    }
    if (!angles.some((angle) => angle.picture)) {
      throw this.invalid(`no angle of group ${group.id} has a picture to show.`, { field: "group", hint: "Angles need a video stream." });
    }
    const round = (seconds: number) => Math.round(seconds * 1000) / 1000;
    const keep = new Set(args.keep);
    const kept: ShotClip[] = [];
    const spans: { start: number; in: number; out: number }[] = [];
    const taken = new Set<string>();
    /** A shot in the range was left alone because a person chose it. */
    let chosen = false;
    const freshId = () => {
      for (;;) {
        const id = this.newId("c");
        if (!taken.has(id)) {
          taken.add(id);
          return id;
        }
      }
    };
    if (track.clips.length === 0) {
      const last = Math.min(to, g.floor(groupEnd));
      if (last <= from) {
        throw this.invalid(`the range starts at ${from} s, at or past the end of group ${group.id} (${g.floor(groupEnd)} s).`, {
          field: "from",
          valid: { min: 0, max: g.floor(groupEnd) },
        });
      }
      spans.push({ start: from, in: from, out: last });
    }
    for (const shot of track.clips) {
      const end = round(shot.start + shot.out - shot.in);
      const outside = g.frame(end) <= g.frame(from) || g.frame(shot.start) >= g.frame(to);
      if (outside || keep.has(shot.id)) {
        if (!outside) chosen = true;
        kept.push(shot);
        continue;
      }
      const head = shot.start < from - 1e-9 ? { ...shot, out: round(shot.in + from - shot.start) } : null;
      const tail = end > to + 1e-9 ? { ...shot, id: head ? freshId() : shot.id, start: to, in: round(shot.in + to - shot.start) } : null;
      if (head) kept.push(head);
      if (tail) kept.push(tail);
      const start = Math.max(shot.start, from);
      const span = { start, in: round(shot.in + start - shot.start), out: round(shot.in + Math.min(end, to) - shot.start) };
      const previous = spans.at(-1);
      if (previous && g.frame(previous.start + previous.out - previous.in) === g.frame(span.start) && g.frame(previous.out) === g.frame(span.in)) {
        previous.out = span.out;
      } else {
        spans.push(span);
      }
    }
    if (spans.length === 0) {
      const reason = chosen ? "every shot there is one a person chose" : "the program track has no shot there";
      throw this.invalid(`nothing to direct between ${from} and ${to === Number.POSITIVE_INFINITY ? "the end" : `${to} s`}: ${reason}.`, {
        field: chosen ? "replaceHuman" : "from",
        hint: chosen
          ? "Pick a range with shots the director chose, or pass `replaceHuman: true` to redo the people's shots too."
          : "Pick a range with shots on the program track (`timeline.show` lists them).",
      });
    }
    const directed: ShotClip[] = [];
    for (const span of spans) {
      const shots = directShots({
        angles,
        turns: args.turns,
        ...(args.motion ? { motion: args.motion } : {}),
        rules: args.rules,
        from: span.in,
        to: span.out,
        snap: (time) => round(span.in + g.snap(time - span.in)),
      });
      for (const shot of shots) {
        directed.push({
          id: freshId(),
          type: "shot",
          start: round(span.start + shot.in - span.in),
          in: shot.in,
          out: shot.out,
          shot: shot.shot,
          angles: shot.angles,
          ...(shot.corner ? { corner: shot.corner } : {}),
          confidence: shot.confidence,
          reason: shot.reason,
        });
      }
    }
    track.clips = [...kept, ...directed];
  }

  /**
   * Set, replace or remove one key of an angle's `reframe` (see the
   * `multicam.reframe` method), clear them all, or replace them all with `keys`. A key in the same frame of
   * the group clock as the one given is the one replaced or removed.
   */
  multicamReframe(args: OperationArgs<"multicam.reframe">): void {
    const { group, angle } = this.angle(args.group, args.angle);
    const { at, time, x, y, remove, clear, keys: given } = args;
    if (given !== undefined) {
      if ([at, time, x, y, remove, clear].some((value) => value !== undefined)) {
        throw this.invalid("`keys` replaces every key and takes no other field.", { field: "keys" });
      }
      angle.reframe = this.frameKeys(given);
      return;
    }
    if (clear === true) {
      if ([at, time, x, y, remove].some((value) => value !== undefined)) {
        throw this.invalid("`clear` removes every key and takes no other field.", { field: "clear" });
      }
      delete angle.reframe;
      return;
    }
    if ((at === undefined) === (time === undefined)) {
      throw this.invalid("give the key time as `at` (group seconds) or `time` (timeline seconds), one of them.", { field: at === undefined ? "at" : "time" });
    }
    const second = Math.round((at ?? this.groupSecondAt(group, time!)) * 1000) / 1000;
    const keys = [...(angle.reframe ?? [])];
    const half = 0.5 / this.context.fps;
    const found = keys.findIndex((key) => Math.abs(key.at - second) < half);
    if (remove === true) {
      if (x !== undefined || y !== undefined) throw this.invalid("`remove` takes no `x` or `y`.", { field: "remove" });
      if (found < 0) {
        throw this.invalid(`angle ${angle.id} (group ${group.id}) has no reframe key at group second ${second}.`, {
          field: at === undefined ? "time" : "at",
          hint: keys.length > 0 ? `Keys at group seconds: ${keys.map((key) => key.at).join(", ")}.` : "It has none.",
        });
      }
      keys.splice(found, 1);
    } else {
      if (x === undefined && y === undefined) {
        throw this.invalid("nothing to set.", { hint: "Pass `x` and/or `y`, `remove: true` or `clear: true`." });
      }
      const now = reframePointAt({ crop: angle.crop, reframe: keys }, second);
      const key: ReframeKey = { at: found >= 0 ? keys[found]!.at : second, x: round4(x ?? now.x), y: round4(y ?? now.y) };
      if (found >= 0) keys[found] = key;
      else keys.splice(keys.filter((other) => other.at < second).length, 0, key);
    }
    if (keys.length === 0) delete angle.reframe;
    else angle.reframe = keys;
  }

  /** `keys` rounded like single keys and sorted by `at`; of keys in one frame of the group clock, the last given stays. */
  frameKeys(keys: readonly ReframeKey[]): ReframeKey[] {
    const half = 0.5 / this.context.fps;
    const sorted: ReframeKey[] = [];
    for (const key of keys) {
      const rounded = { at: Math.round(key.at * 1000) / 1000, x: round4(key.x), y: round4(key.y) };
      const same = sorted.findIndex((other) => Math.abs(other.at - rounded.at) < half);
      if (same >= 0) sorted.splice(same, 1);
      sorted.splice(sorted.filter((other) => other.at < rounded.at).length, 0, rounded);
    }
    return sorted;
  }

  /**
   * Mark a range of the group clock as spoken or silent for an angle, or back to measured
   * (see the `multicam.paint` method); `alone` silences the other angles that can speak.
   */
  multicamPaint(args: OperationArgs<"multicam.paint">): void {
    const { group } = this.group(args.group);
    const { angle: id, speaking, alone } = args;
    const start = Math.round(args.start * 1000) / 1000;
    const end = Math.round(args.end * 1000) / 1000;
    if (end <= start) {
      throw this.invalid(`the range ${start}-${end} is empty: \`end\` must be after \`start\`.`, { field: "end" });
    }
    if (alone === true && speaking !== true) throw this.invalid("`alone` goes with `speaking: true`.", { field: "alone" });
    if (id === undefined) {
      if (speaking !== null) {
        throw this.invalid("name the angle to mark as speaking or silent.", { field: "angle", hint: `Angles: ${group.angles.map((angle) => angle.id).join(", ")}.` });
      }
    } else {
      const { angle } = this.angle(args.group, id);
      if (speaking === true && angle.screen === true) {
        throw this.invalid(`angle ${angle.id} is a screen, and screens are never speakers.`, { field: "angle", hint: "Mark a person's angle instead." });
      }
    }
    const order = group.angles.map((angle) => angle.id);
    let painted = group.painted ?? [];
    const targets = id === undefined ? order : [id];
    for (const angle of targets) painted = paintStretches(painted, { angle, start, end, speaking }, order);
    if (alone === true) {
      for (const other of group.angles) {
        if (other.id === id || other.screen === true || other.mic === null) continue;
        painted = paintStretches(painted, { angle: other.id, start, end, speaking: false }, order);
      }
    }
    if (painted.length === 0) delete group.painted;
    else group.painted = painted;
  }

  /** Group second `group`'s program track plays at timeline second `time`; InvalidOperation in a gap. */
  groupSecondAt(group: MulticamGroup, time: number): number {
    const track = this.draft.tracks.find((candidate): candidate is ProgramTrack => candidate.kind === "program" && candidate.group === group.id);
    const shot = track?.clips.find((candidate) => candidate.start <= time && time < candidate.start + (candidate.out - candidate.in));
    if (!shot) {
      throw this.invalid(`no shot of group ${group.id} plays at timeline second ${time}.`, {
        field: "time",
        hint: "Pick a time inside a shot of its program track, or give the group second as `at`.",
      });
    }
    return shot.in + (time - shot.start);
  }

  /** Offset, name and sound of one mic; fields not given keep their value, defaults are not stored. */
  multicamMic(args: OperationArgs<"multicam.mic">): void {
    const { group } = this.group(args.group);
    const mic = group.mics?.find((candidate) => candidate.id === args.mic);
    if (!mic) {
      const ids = group.mics?.map((candidate) => candidate.id);
      throw this.invalid(`group ${group.id} has no mic "${args.mic}".`, {
        field: "mic",
        hint: ids && ids.length > 0 ? `Mics: ${ids.join(", ")}.` : "The group has no mics; make it again with `frameshell multicam create --mic-file`.",
      });
    }
    const { name, offset, gain, muted } = args;
    if ([name, offset, gain, muted].every((value) => value === undefined)) {
      throw this.invalid("nothing to set.", { hint: "Pass at least one of name, offset, gain, muted." });
    }
    if (name !== undefined) mic.name = name;
    if (offset !== undefined) mic.offset = Math.round(offset * 1000) / 1000;
    if (gain !== undefined || muted !== undefined) {
      const audio = { ...mic.audio, ...(gain !== undefined ? { gain } : {}), ...(muted !== undefined ? { muted } : {}) };
      if (audio.gain === 0) delete audio.gain;
      if (audio.muted === false) delete audio.muted;
      if (Object.keys(audio).length === 0) delete mic.audio;
      else mic.audio = audio;
    }
  }

  /** Group `groupId` in the draft; InvalidOperation naming the ids there are. */
  group(groupId: string): { group: MulticamGroup } {
    const group = this.draft.groups?.find((candidate) => candidate.id === groupId);
    if (!group) {
      const ids = (this.draft.groups ?? []).map((candidate) => candidate.id);
      throw this.invalid(`no multicam group "${groupId}" in timeline ${this.draft.id}.`, {
        field: "group",
        hint: ids.length > 0 ? `Groups: ${ids.join(", ")}.` : "There are none; make one with `frameshell multicam create`.",
      });
    }
    return { group };
  }

  /** Group `groupId` and its angle `angleId` in the draft; InvalidOperation naming the ids there are. */
  angle(groupId: string, angleId: string): { group: MulticamGroup; angle: Angle } {
    const { group } = this.group(groupId);
    const angle = group.angles.find((candidate) => candidate.id === angleId);
    if (!angle) {
      throw this.invalid(`group ${group.id} has no angle "${angleId}".`, {
        field: "angle",
        hint: group.mics?.some((mic) => mic.id === angleId)
          ? `${angleId} is a mic: use multicam.mic.`
          : `Angles: ${group.angles.map((candidate) => candidate.id).join(", ")}.`,
      });
    }
    return { group, angle };
  }

  /** Angle id from a name: lowercase letters, digits, `-` and `_`; a number is appended on a clash. */
  angleId(name: string, taken: readonly { id: string }[]): string {
    const base = name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "angle";
    let id = base;
    for (let n = 2; taken.some((angle) => angle.id === id); n++) id = `${base}-${n}`;
    return id;
  }

  patch(args: TimelinePatch): void {
    for (const { marker } of args.markers ?? []) {
      if (marker && this.grid.snap(marker.at) !== marker.at) {
        throw this.invalid(`marker ${marker.id} ("${marker.label}") is at ${marker.at} s, off the frame grid (1/${this.context.fps} s).`, {
          field: "markers",
          hint: `Use ${this.grid.snap(marker.at)}, or let \`marker.set\` snap it.`,
        });
      }
    }
    let next: Timeline;
    try {
      next = applyPatch(this.draft, args);
    } catch (error) {
      throw this.invalid((error as Error).message);
    }
    this.draft.tracks = next.tracks;
    if (next.groups) this.draft.groups = next.groups;
    else delete this.draft.groups;
    if (next.markers) this.draft.markers = next.markers;
    else delete this.draft.markers;
    if (next.tempo) this.draft.tempo = next.tempo;
    else delete this.draft.tempo;
    if (next.letterbox) this.draft.letterbox = next.letterbox;
    else delete this.draft.letterbox;
    if (next.formats) this.draft.formats = next.formats;
    else delete this.draft.formats;
  }

  // Letterbox (ADR 0043)

  letterboxSet(args: OperationArgs<"letterbox.set">): void {
    const { aspect, clear, format } = args;
    if (format !== undefined) this.checkFormat(format);
    const where = format === undefined ? "the timeline" : `format ${format}`;
    const current = format === undefined ? this.draft.letterbox : this.draft.formats?.[format]?.letterbox;
    if (clear === true) {
      if (aspect !== undefined) throw this.invalid("`clear` removes the letterbox: pass it without `aspect`.", { field: "clear" });
      if (!current) this.warnings.push(`${where} has no letterbox: nothing to clear.`);
      this.writeLetterbox(format, undefined);
      return;
    }
    if (aspect === undefined) throw this.invalid("nothing to set.", { hint: "Pass `aspect` (2.39, 1.85, 1.3333 for 4:3) or `clear: true`." });
    const shown = format === undefined ? this.context.formats?.[0] : this.context.formats?.find((entry) => entry.id === format);
    if (shown && letterboxBars(shown, aspect).length === 0) {
      this.warnings.push(`the frame (${shown.width}x${shown.height}) already has aspect ${aspect}: no bars show.`);
    }
    if (format === undefined && shown && this.context.formats!.length > 1) {
      this.warnings.push(`bars show in the primary format (${shown.id}) only: the other formats re-block without bars, unless you set them with \`format\`.`);
    }
    this.writeLetterbox(format, { aspect });
  }

  /** Writes (or, with undefined, removes) the letterbox of the primary format, or of format `format`'s override in `formats`. */
  writeLetterbox(format: string | undefined, letterbox: { aspect: number } | undefined): void {
    if (format === undefined) {
      if (letterbox) this.draft.letterbox = letterbox;
      else delete this.draft.letterbox;
      return;
    }
    const formats = { ...this.draft.formats };
    if (letterbox) formats[format] = { ...formats[format], letterbox };
    else delete formats[format];
    if (Object.keys(formats).length > 0) this.draft.formats = formats;
    else delete this.draft.formats;
  }

  // Tempo (ADR 0029)

  tempoSet(args: OperationArgs<"tempo.set">): void {
    const { clip, bpm, offset, meter, clear } = args;
    if (clear === true) {
      if (clip !== undefined || bpm !== undefined || offset !== undefined || meter !== undefined) {
        throw this.invalid("`clear` removes the tempo: pass it without `clip`, `bpm`, `offset` or `meter`.", { field: "clear" });
      }
      if (!this.draft.tempo) this.warnings.push("the timeline has no tempo: nothing to clear.");
      delete this.draft.tempo;
      return;
    }
    if (clip === undefined && bpm === undefined) {
      throw this.invalid("nothing to set.", { hint: "Pass `clip` (a music clip with a measured grid) or `bpm` (a nominal grid), or `clear: true`." });
    }
    if (bpm === undefined && (offset !== undefined || meter !== undefined)) {
      throw this.invalid("`offset` and `meter` belong to a nominal grid: pass `bpm` too.", { field: offset !== undefined ? "offset" : "meter" });
    }
    if (clip !== undefined) {
      const { track, clip: found } = this.clip(clip);
      if (found.type !== "media" || (track.kind !== "video" && track.kind !== "audio")) {
        throw this.invalid(`${clip} is not a media clip of a video or audio track: the grid comes from the beats of a music file.`, {
          field: "clip",
          hint: "Pick the clip that plays the music.",
        });
      }
    }
    // A nominal offset on the timeline clock sits on the frame grid; on a clip it is source time, snapped when mapped.
    const tempo: Tempo = {
      ...(clip !== undefined ? { clip } : {}),
      ...(bpm !== undefined ? { bpm } : {}),
      ...(offset !== undefined && offset !== 0 ? { offset: clip === undefined ? this.grid.snap(offset) : Math.round(offset * 1000) / 1000 } : {}),
      ...(meter !== undefined && meter !== 4 ? { meter } : {}),
    };
    this.draft.tempo = tempo;
  }

  /**
   * A `tempo` that follows a clip this operation removed (`clip.remove`, `track.remove`, a `cut` over it) is cleared
   * with a warning, so removing the music never leaves a dangling reference. A `timeline.patch` is left alone: the
   * schema refuses a patch that dangles it.
   */
  clearOrphanTempo(): void {
    const follows = this.draft.tempo?.clip;
    if (follows === undefined || this.op === "timeline.patch") return;
    const present = this.draft.tracks.some((track) => track.kind !== "subtitles" && track.clips.some((candidate) => candidate.id === follows));
    if (present) return;
    delete this.draft.tempo;
    this.warnings.push(`the timeline's tempo followed clip ${follows}, which is gone: tempo cleared. \`revert\` brings it back.`);
  }

  // Markers (ADR 0029)

  markerAdd(args: OperationArgs<"marker.add">): void {
    this.claimLabel(args.label, null);
    const marker: Marker = { id: this.newId("m"), at: this.grid.snap(args.at), label: args.label, ...(args.color ? { color: args.color } : {}) };
    this.draft.markers = [...(this.draft.markers ?? []), marker];
  }

  markerSet(args: OperationArgs<"marker.set">): void {
    const marker = this.marker(args.marker);
    if (args.at === undefined && args.label === undefined && args.color === undefined) {
      throw this.invalid(`nothing to change on marker ${marker.id} ("${marker.label}").`, { hint: "Pass `at`, `label` or `color` (null clears it)." });
    }
    if (args.at !== undefined) marker.at = this.grid.snap(args.at);
    if (args.label !== undefined) {
      this.claimLabel(args.label, marker.id);
      marker.label = args.label;
    }
    if (args.color === null) delete marker.color;
    else if (args.color !== undefined) marker.color = args.color;
  }

  markerRemove(args: OperationArgs<"marker.remove">): void {
    const marker = this.marker(args.marker);
    this.draft.markers = this.draft.markers!.filter((other) => other !== marker);
  }

  /** The draft's marker with id `ref`, else with label `ref` ignoring case; InvalidOperation listing the markers when none. */
  marker(ref: string): Marker {
    const found = findMarker(this.draft.markers, ref);
    if (found) return found;
    const known = describeMarkers(this.draft.markers);
    throw this.invalid(`no marker "${ref}" in timeline ${this.draft.id}.`, {
      field: "marker",
      hint: known ? `Markers: ${known}.` : "It has no markers: add one with `marker.add`.",
    });
  }

  /** Refuse `label` when another marker than `self` holds it, ignoring case. */
  claimLabel(label: string, self: string | null): void {
    if (isSchemeRefLabel(label)) {
      throw this.invalid(`label "${label}" must not look like a beat or bar reference (\`beat:8\`, \`bar:2\`) or a word one (\`word:…\`): it would shadow it.`, {
        field: "label",
        hint: "Pick another label.",
      });
    }
    const holder = this.draft.markers?.find((marker) => marker.id !== self && markerLabelKey(marker.label) === markerLabelKey(label));
    if (!holder) return;
    throw this.invalid(`label "${label}" is already marker ${holder.id} ("${holder.label}" at ${holder.at} s); labels are unique ignoring case.`, {
      field: "label",
      hint: `Pick another label, or move that marker with \`marker.set\` { marker: "${holder.id}", at }.`,
    });
  }

  /** True when `tracks` are every unlocked video, audio and program track: only then do markers ripple with them. */
  coversClipTracks(tracks: readonly AnyClipTrack[]): boolean {
    const named = new Set(tracks);
    return this.openTracks().every((track) => named.has(track));
  }

  /**
   * Move markers like clip starts of a ripple over `tracks`, by `shift(frame)` seconds; nothing moves unless the
   * ripple covers every clip track. A marker never goes before timeline 0.
   */
  rippleMarkers(tracks: readonly AnyClipTrack[], shift: (frame: number) => number): void {
    if (!this.draft.markers || !this.coversClipTracks(tracks)) return;
    for (const marker of this.draft.markers) {
      const by = shift(this.grid.frame(marker.at));
      if (by !== 0) marker.at = Math.max(0, this.grid.snap(marker.at + by));
    }
  }

  /**
   * `cut` of frames [`from`, `to`) on every clip track: markers after it move left by `shift`, markers strictly inside
   * are deleted (with a warning naming them). A marker on the first cut frame stays: it marks the new edit point.
   */
  cutMarkers(from: number, to: number, shift: number): void {
    if (!this.draft.markers) return;
    const kept: Marker[] = [];
    const dropped: Marker[] = [];
    for (const marker of this.draft.markers) {
      const at = this.grid.frame(marker.at);
      if (at >= to) marker.at = this.grid.snap(marker.at - shift);
      if (at > from && at < to) dropped.push(marker);
      else kept.push(marker);
    }
    this.dropMarkers(kept, dropped, "cut range");
  }

  /**
   * Markers of a ripple `clip.trim` of the clip that spanned frames [`first`, `last`): `head` and `total` are the
   * seconds the head and the whole clip grew (negative: shrank). Removed material acts like a `cut` ({@link Edit.cutMarkers}):
   * markers strictly inside it are deleted, one on its first frame stays, later ones shift. Added material shifts
   * markers at or after its start. Nothing moves unless the ripple covers every clip track.
   */
  trimMarkers(tracks: readonly AnyClipTrack[], first: number, last: number, head: number, total: number): void {
    if (!this.draft.markers || !this.coversClipTracks(tracks)) return;
    const g = this.grid;
    const headRemoved = Math.max(0, -g.frame(head));
    const tailRemoved = Math.max(0, -(g.frame(total) - g.frame(head)));
    const kept: Marker[] = [];
    const dropped: Marker[] = [];
    for (const marker of this.draft.markers) {
      const at = g.frame(marker.at);
      if ((at > first && at < first + headRemoved) || (at > last - tailRemoved && at < last)) {
        dropped.push(marker);
        continue;
      }
      kept.push(marker);
      const by = at >= last ? total : at >= first && !(headRemoved > 0 && at === first) ? head : 0;
      if (by !== 0) marker.at = Math.max(0, g.snap(marker.at + by));
    }
    this.dropMarkers(kept, dropped, "removed material");
  }

  /** Keep `kept` as the draft's markers when `dropped` is not empty, and warn naming the dropped ones. */
  dropMarkers(kept: Marker[], dropped: Marker[], where: string): void {
    if (dropped.length === 0) return;
    this.draft.markers = kept;
    const names = dropped.map((marker) => `"${marker.label}" (${marker.id} at ${marker.at} s)`).join(", ");
    this.warnings.push(`removed marker${dropped.length === 1 ? "" : "s"} ${names}: inside the ${where}. \`revert\` brings ${dropped.length === 1 ? "it" : "them"} back.`);
  }

  // Finishing

  /** Check rules on what changed, then build the result. */
  async finish(): Promise<AppliedOperation> {
    this.clearStaleBehind();
    this.clearOrphanTempo();
    for (const track of this.draft.tracks) if (track.kind !== "subtitles") sortClips(track);
    this.checkLocks();
    if (this.draft.markers) sortMarkers(this.draft.markers);
    if (this.draft.markers?.length === 0) delete this.draft.markers;
    const forward = diffTimelines(this.before, this.draft);
    const changedGroups = new Set((forward.groups ?? []).map((entry) => entry.id));
    const changedTracks = new Set([
      ...(forward.tracks ?? []).filter((entry) => entry.track).map((entry) => entry.id),
      ...(forward.clips ?? []).map((entry) => entry.track),
    ]);
    const checked = this.draft.tracks.filter(
      (track): track is AnyClipTrack =>
        track.kind !== "subtitles" && (changedTracks.has(track.id) || (track.kind === "program" && changedGroups.has(track.group))),
    );
    for (const track of checked) await this.checkTrack(track);
    const parsed = parseTimeline(this.draft);
    if (!parsed.ok) throw this.invalid(`the result would not be a valid timeline:\n${parsed.error}`);
    // After the schema: shots name angles of their group.
    for (const track of checked) if (track.kind === "program") await this.checkShots(track);
    await this.warnTransitions(checked);

    const inverse = diffTimelines(this.draft, this.before);
    const changes = await this.changes(forward);
    const timeline = { ...this.draft, revision: this.before.revision + 1 };
    return { timeline, inverse: { op: "timeline.patch", args: inverse }, changes, snaps: this.snaps, warnings: this.warnings };
  }

  /**
   * Clips of one track: at least one frame each, none overlapping. Clips are
   * sorted. A clip whose end is unknown (nested timeline unavailable) passes
   * only when this operation provably kept it valid: content unchanged, and
   * the next clip no closer than before (see {@link Edit.lengthBound}).
   */
  async checkTrack(track: AnyClipTrack): Promise<void> {
    const g = this.grid;
    let previous: { clip: AnyClip; end: number; known: boolean } | null = null;
    for (const clip of clipsOf(track)) {
      const known = await this.end(clip);
      let end: number;
      if (known !== null) {
        end = known;
        if (g.frame(end) - g.frame(clip.start) < 1) {
          throw this.invalid(`${clip.id} would be shorter than one frame (1/${this.context.fps} s).`, {
            hint: "Make it longer, or remove it with `clip.remove`.",
          });
        }
      } else {
        const bound = this.lengthBound(clip);
        if (bound === null) await this.span(clip); // throws the actionable error
        end = clip.start + bound!;
      }
      if (previous && g.frame(clip.start) < g.frame(previous.end)) {
        if (!previous.known) await this.span(previous.clip); // unknown length: overlap cannot be ruled out
        const [a, b] = [previous, { clip, end }];
        throw this.invalid(
          `${a.clip.id} (${a.clip.start}–${a.end}) and ${b.clip.id} (${b.clip.start}–${b.end}) would overlap on track ${track.id}.`,
          {
            hint:
              `Clips on one track cannot overlap: start the later one at ${a.end} or after, ` +
              "trim one of them, or use another track (`track.add`).",
          },
        );
      }
      previous = { clip, end, known: known !== null };
    }
  }

  /**
   * Shots of a program track against its group's media: every shown angle
   * has a picture, and no shot plays past the group's end (the latest angle
   * end, `offset` + asset length). Angle assets must be readable media.
   */
  async checkShots(track: ProgramTrack): Promise<void> {
    const group = programGroup(this.draft, track);
    if (!group) return;
    const g = this.grid;
    let end = 0;
    const pictures = new Map<string, boolean>();
    for (const angle of group.angles) {
      const info = await this.context.source(angle.asset);
      pictures.set(angle.id, info.video);
      end = Math.max(end, info.duration === null ? Number.POSITIVE_INFINITY : angle.offset + info.duration);
    }
    const last = g.floor(end);
    for (const shot of track.clips) {
      const blind = shot.angles.find((id) => pictures.get(id) === false);
      if (blind !== undefined) {
        const angle = group.angles.find((candidate) => candidate.id === blind)!;
        throw this.invalid(`shot ${shot.id} shows angle ${blind}, but ${angle.asset} has no video stream.`, {
          hint: `Show angles with a picture (group ${group.id}: ${group.angles.filter((a) => pictures.get(a.id)).map((a) => a.id).join(", ") || "none"}).`,
        });
      }
      if (shot.out > last + 1e-9) {
        throw this.invalid(`shot ${shot.id} plays group ${group.id} to ${shot.out} s, past its end (${last} s).`, {
          field: "out",
          valid: { min: g.seconds(g.frame(shot.in) + 1), max: last },
        });
      }
    }
  }

  async changes(forward: TimelinePatch): Promise<OperationResult["changes"]> {
    const before = indexIds(this.before);
    const after = indexIds(this.draft);
    const added: string[] = [];
    const updated: string[] = [];
    const removed: string[] = [];
    const touched: AnyClip[] = [];
    const seen = new Set<string>();
    const sort = (id: string, existedBefore: boolean, existsAfter: boolean) => {
      // A clip moving between tracks appears twice in the patch (delete + upsert).
      if (seen.has(id)) return;
      seen.add(id);
      if (!existedBefore) added.push(id);
      else if (!existsAfter) removed.push(id);
      else updated.push(id);
    };
    // Markers paint nothing and play nothing: they leave `range` alone.
    for (const { id } of forward.markers ?? []) sort(id, before.markers.has(id), after.markers.has(id));
    for (const { id } of forward.groups ?? []) {
      sort(id, before.groups.has(id), after.groups.has(id));
      // A group's angles are the sound and pictures of its shots.
      for (const timeline of [this.before, this.draft]) {
        for (const track of timeline.tracks) if (track.kind === "program" && track.group === id) touched.push(...track.clips);
      }
    }
    for (const { id } of forward.tracks ?? []) {
      sort(id, before.tracks.has(id), after.tracks.has(id));
      for (const side of [before.tracks.get(id), after.tracks.get(id)]) {
        if (side && side.kind !== "subtitles") touched.push(...side.clips);
      }
    }
    for (const { id } of forward.clips ?? []) {
      sort(id, before.clips.has(id), after.clips.has(id));
      for (const clip of [before.clips.get(id), after.clips.get(id)]) if (clip) touched.push(clip);
    }
    let range: { from: number; to: number | null } | null = null;
    for (const clip of touched) {
      // Unknown end (nested timeline unavailable): bounded by the next clip before this operation, else open.
      const known = await this.end(clip);
      const bound = known === null ? this.lengthBound(clip) : null;
      const end = known ?? (bound !== null && Number.isFinite(bound) ? this.grid.snap(clip.start + bound) : null);
      if (range === null) range = { from: clip.start, to: end };
      else range = { from: Math.min(range.from, clip.start), to: range.to === null || end === null ? null : Math.max(range.to, end) };
    }
    return { added, updated, removed, range };
  }

  // Helpers

  /**
   * Timeline end of `clip` on the grid. Throws NestedTimelineUnavailable
   * naming the clip, its track and the fix when its nested timeline is
   * missing, invalid or cyclic.
   */
  async span(clip: AnyClip): Promise<{ end: number }> {
    try {
      return { end: await clipEnd(clip, this.grid, this.#nested) };
    } catch (error) {
      throw this.nestedError(clip, error);
    }
  }

  /** Like {@link Edit.span}, but null when the nested timeline is unavailable. */
  async end(clip: AnyClip): Promise<number | null> {
    try {
      return await clipEnd(clip, this.grid, this.#nested);
    } catch (error) {
      if (error instanceof NestedTimelineError) return null;
      throw error;
    }
  }

  /** Duration of the timeline nested by an existing clip; errors name the clip. */
  async nestedOf(clip: TimelineClip): Promise<number> {
    try {
      return await this.#nested(clip.source);
    } catch (error) {
      throw this.nestedError(clip, error);
    }
  }

  /** Duration of a `source` arg (`clip.add`); errors blame the arg. */
  async nestedSource(source: string): Promise<number> {
    try {
      return await this.#nested(source);
    } catch (error) {
      if (!(error instanceof NestedTimelineError)) throw error;
      if (error.reason === "cycle") {
        throw this.invalid(`${error.message}. Nested timelines cannot form a cycle.`, { field: "source" });
      }
      if (error.reason === "missing" && error.chain.length === 1) {
        const available = error.available;
        throw new RpcError(
          ErrorCode.TimelineNotFound,
          `${this.op}: no timeline file ${source}` +
            (available.length > 0 ? `; timelines: ${available.join(", ")} (pass the id, e.g. \`${available[0]}\`).` : "."),
          { timeline: source, path: source, available: [...available] },
        );
      }
      throw this.invalid(`${source} has no derivable length: ${error.message}.`, {
        field: "source",
        hint: `Fix ${error.broken} first.`,
      });
    }
  }

  /** Wrap a nested timeline failure of an existing clip in an actionable error; rethrow anything else. */
  nestedError(clip: AnyClip, error: unknown): unknown {
    if (!(error instanceof NestedTimelineError)) return error;
    const track = [this.draft, this.before]
      .flatMap((timeline) => timeline.tracks)
      .find((t) => t.kind !== "subtitles" && t.clips.some((c) => c.id === clip.id));
    return nestedClipError(error, { timeline: this.draft.id, track: track?.id ?? "?", clip, op: this.op });
  }

  /**
   * Upper bound of the length of a clip with unknown end, from the timeline
   * before this operation: the gap to the next clip on its old track
   * (Infinity when last). Valid only while its content is unchanged, so
   * null when the clip is new or anything but `start` changed.
   */
  lengthBound(clip: AnyClip): number | null {
    for (const track of this.before.tracks) {
      if (track.kind === "subtitles") continue;
      const index = track.clips.findIndex((c) => c.id === clip.id);
      if (index < 0) continue;
      const old = track.clips[index]!;
      if (JSON.stringify({ ...old, start: 0 }) !== JSON.stringify({ ...clip, start: 0 })) return null;
      const next = track.clips[index + 1];
      return next ? next.start - old.start : Number.POSITIVE_INFINITY;
    }
    return null;
  }

  /** Nested durations, looked up once per operation (failures too). */
  readonly #nested = (source: string): Promise<number> => {
    let duration = this.#spans.get(source);
    if (duration === undefined) {
      duration = this.context.nestedDuration(source);
      this.#spans.set(source, duration);
    }
    return duration;
  };

  /**
   * Run `point` through the context's resolver unless snapping is off. The
   * resolution waits in `#pending` until {@link Edit.report} pairs it with
   * the final grid time.
   */
  async resolve(enabled: boolean, point: EditPoint, bounds: SnapRange = {}): Promise<number> {
    this.#pending = null;
    if (!enabled || !this.context.resolveEditPoint) return point.time;
    const resolution = await this.context.resolveEditPoint({
      ...point,
      ...(bounds.min !== undefined ? { min: bounds.min } : {}),
      ...(bounds.max !== undefined ? { max: bounds.max } : {}),
    });
    if (!resolution) return point.time;
    this.#pending = { clean: resolution.clean, window: point.window };
    return this.clampToGrid(resolution.time, bounds);
  }

  /**
   * `time` on the frame grid inside `bounds`: the nearest in-range frame when
   * the resolver ignored them. A range narrower than a frame keeps `min`.
   */
  clampToGrid(time: number, bounds: SnapRange): number {
    const g = this.grid;
    if (bounds.min === undefined && bounds.max === undefined) return time;
    let value = g.snap(time);
    if (bounds.max !== undefined && value > bounds.max + 1e-9) value = g.floor(bounds.max);
    if (bounds.min !== undefined && value < bounds.min - 1e-9) value = g.ceil(bounds.min);
    return value;
  }

  /**
   * Check op `snapBounds` against the edges requested: a range needs its
   * edge, `min <= max`, and the requested time inside it.
   */
  snapBounds(
    bounds: { in?: SnapRange | undefined; out?: SnapRange | undefined } | undefined,
    requested: { in: number | undefined; out: number | undefined },
  ): { in: SnapRange; out: SnapRange } {
    for (const field of ["in", "out"] as const) {
      const range = bounds?.[field];
      if (!range) continue;
      const time = requested[field];
      if (time === undefined) throw this.invalid(`\`snapBounds.${field}\` needs \`${field}\`.`, { field: "snapBounds" });
      const min = range.min ?? 0;
      const max = range.max ?? Number.POSITIVE_INFINITY;
      if (min > max) throw this.invalid(`\`snapBounds.${field}\` has min ${min} past max ${max}.`, { field: "snapBounds" });
      if (time < min - 1e-9 || time > max + 1e-9) {
        throw this.invalid(`${field} ${time} lies outside its \`snapBounds\`.`, { field: "snapBounds", valid: { min, max } });
      }
    }
    return { in: bounds?.in ?? {}, out: bounds?.out ?? {} };
  }

  /** Record the last resolved edge as a snap of `field`; returns `applied`. */
  report(field: SnapReport["field"], clip: AnyClip | null, requested: number, applied: number): number {
    if (this.#pending) this.snaps.push({ field, clip: clip?.id ?? null, requested, applied, ...this.#pending });
    this.#pending = null;
    return applied;
  }

  /** Keep `clip` up to timeline time `at` (a grid time inside it). */
  trimTail(clip: AnyClip, at: number): void {
    if (isMedia(clip) || isShotClip(clip)) {
      clip.out = this.grid.floor(clip.in + (at - clip.start) * speedOf(clip));
    } else {
      clip.duration = this.grid.snap(at - clip.start);
    }
  }

  /** Drop `clip` before timeline time `at` (a grid time inside it); start moves to `at`. */
  trimHead(clip: AnyClip, at: number): void {
    const delta = at - clip.start;
    if (isMedia(clip) || isShotClip(clip)) {
      clip.in = this.grid.ceil(clip.in + delta * speedOf(clip));
    } else {
      clip.in = this.grid.snap((clip.in ?? 0) + delta);
      if (clip.duration !== undefined) clip.duration = this.grid.snap(clip.duration - delta);
    }
    clip.start = this.grid.snap(at);
  }

  isEmpty(clip: AnyClip): boolean {
    if (isMedia(clip) || isShotClip(clip)) return clip.out <= clip.in;
    return clip.duration !== undefined && this.grid.frame(clip.duration) < 1;
  }

  /** Last frame boundary of a source, on the grid; unbounded for stills. */
  maxOut(info: SourceInfo): number {
    return info.duration === null ? Number.POSITIVE_INFINITY : this.grid.floor(info.duration);
  }

  /**
   * Snap a requested source `out` and keep it inside the source. A value
   * within the source's own duration that snaps one frame past the grid end
   * is clamped (asking for the full length always works).
   */
  boundOut(raw: number, clipIn: number, info: SourceInfo, asset: string, field: "out" | "end" = "out"): number {
    const maxOut = this.maxOut(info);
    const out = this.grid.snap(raw);
    if (out <= maxOut) return out;
    if (info.duration !== null && raw <= info.duration + 0.0005) return maxOut;
    throw this.invalid(`out ${out} is past the end of ${asset} (${maxOut} s on the ${this.context.fps} fps grid).`, {
      field,
      valid: { min: this.grid.seconds(this.grid.frame(clipIn) + 1), max: maxOut },
    });
  }

  checkNestedBounds(source: string, nested: number, clipIn: number, duration: number | undefined): void {
    const g = this.grid;
    const end = g.floor(nested);
    if (g.frame(clipIn) >= g.frame(end)) {
      throw this.invalid(`in ${clipIn} is at or past the end of ${source} (${end} s).`, {
        field: "in",
        valid: { min: 0, max: g.seconds(g.frame(end) - 1) },
      });
    }
    if (duration !== undefined && g.frame(clipIn + duration) > g.frame(end)) {
      throw this.invalid(`in + duration (${g.snap(clipIn + duration)}) is past the end of ${source} (${end} s).`, {
        field: "duration",
        valid: { min: g.seconds(1), max: g.snap(end - clipIn) },
      });
    }
  }

  async trackEnd(track: AnyClipTrack): Promise<number> {
    let end = 0;
    for (const clip of track.clips) end = Math.max(end, (await this.span(clip)).end);
    return end;
  }

  async adapter(type: string): Promise<ClipTypeInfo> {
    const types = await this.context.clipTypes();
    const adapter = types.get(type);
    if (adapter) return adapter;
    const available = ["media", "timeline", ...types.keys()].join(", ");
    throw this.invalid(`clip type "${type}" is not registered (available: ${available}).`, {
      field: "type",
      hint: "Install and trust the plugin that provides it: `frameshell plugin install <spec>`, then `frameshell plugin list`.",
    });
  }

  /** Reject args that do not apply to this clip type. */
  refuse(args: Record<string, unknown>, fields: string[], what: string): void {
    const given = fields.filter((field) => args[field] !== undefined);
    if (given.length > 0) {
      throw this.invalid(`${what} take no ${given.map((f) => `\`${f}\``).join(", ")}.`, { field: given[0]! });
    }
  }

  track(id: string): Track {
    const track = this.draft.tracks.find((candidate) => candidate.id === id);
    if (track) return track;
    const available = this.draft.tracks.map((candidate) => candidate.id);
    throw new RpcError(
      ErrorCode.TrackNotFound,
      `${this.op}: no track "${id}" in timeline ${this.draft.id}` +
        (available.length > 0 ? ` (tracks: ${available.join(", ")}).` : ". It has no tracks yet: add one with `track add`."),
      { track: id, available },
    );
  }

  clipTrack(id: string): AnyClipTrack {
    const track = this.track(id);
    if (track.kind !== "subtitles") return track;
    throw this.invalid(`${id} is a subtitle track; its words come from ${track.follows}, it holds no clips.`, {
      field: "track",
      hint: `Clip tracks: ${this.clipTracks().map((t) => t.id).join(", ") || "none"}.`,
    });
  }

  /** Video, audio and program tracks, in stacking order. */
  clipTracks(): AnyClipTrack[] {
    return this.draft.tracks.filter((track): track is AnyClipTrack => track.kind !== "subtitles");
  }

  /** {@link Edit.clipTracks} that are not locked: what an operation over "every track" reaches. */
  openTracks(): AnyClipTrack[] {
    return this.clipTracks().filter((track) => track.locked !== true);
  }

  /** Refuse an operation that changed, moved or removed clips of a locked track. Patches pass: they undo and redo. */
  checkLocks(): void {
    if (this.op === "timeline.patch") return;
    for (const before of this.before.tracks) {
      if (before.kind === "subtitles" || before.locked !== true) continue;
      const after = this.draft.tracks.find((track) => track.id === before.id);
      if (after && after.kind !== "subtitles" && isDeepStrictEqual(after.clips, before.clips)) continue;
      throw this.invalid(`track ${before.id}${before.name ? ` ("${before.name}")` : ""} is locked: its clips cannot be changed.`, {
        field: "track",
        hint: `A person locked it to protect it. With their agreement: \`frameshell track set ${before.id} --unlocked\`.`,
      });
    }
  }

  /** Video and audio tracks, in stacking order. */
  mediaTracks(): ClipTrack[] {
    return this.draft.tracks.filter((track): track is ClipTrack => track.kind === "video" || track.kind === "audio");
  }

  clip(id: string): { track: AnyClipTrack; clip: AnyClip } {
    for (const track of this.clipTracks()) {
      const clip = clipsOf(track).find((candidate) => candidate.id === id);
      if (clip) return { track, clip };
    }
    throw new RpcError(
      ErrorCode.ClipNotFound,
      `${this.op}: no clip "${id}" in timeline ${this.draft.id}. List clip ids with \`frameshell timeline show\`.`,
      { clip: id },
    );
  }

  newId(prefix: IdPrefix): string {
    // Ids removed by this same operation stay taken: one id never names two things in one change.
    const taken = [indexIds(this.draft), indexIds(this.before)];
    for (let attempt = 0; attempt < 100; attempt++) {
      const id = this.context.newId(prefix);
      if (taken.every(({ tracks, clips, groups, markers }) => !tracks.has(id) && !clips.has(id) && !groups.has(id) && !markers.has(id))) return id;
    }
    throw new Error(`could not generate a free ${prefix}_ id`);
  }

  /** Refuse a `scriptRef` that can never name a project file (absolute, `..`); a missing script is only warned about later. */
  checkScriptRefShape(ref: string): void {
    const problem = scriptRefPathProblem(splitScriptRef(ref).path);
    if (problem) {
      throw this.invalid(`scriptRef "${ref}" ${problem}.`, {
        field: "scriptRef",
        hint: "Use a project-relative script path, plus `#scene` for one scene, e.g. `scripts/script.md#intro` (see `frameshell script outline`).",
      });
    }
  }

  /** `Unsupported`: a valid request this version cannot carry out yet. */
  unsupported(reason: string, data: { feature: string; hint: string }): RpcError {
    return new RpcError(ErrorCode.Unsupported, `${this.op}: ${reason} ${data.hint}`, { op: this.op, ...data });
  }

  invalid(reason: string, extra: { field?: string; valid?: { min: number; max: number }; hint?: string } = {}): RpcError {
    const range = extra.valid
      ? ` Valid${extra.field ? ` ${extra.field}` : ""}: ${extra.valid.min}${extra.valid.max === Number.MAX_SAFE_INTEGER || extra.valid.max === Number.POSITIVE_INFINITY ? " or more" : ` to ${extra.valid.max}`} s.`
      : "";
    const hint = extra.hint ? ` ${extra.hint}` : "";
    return new RpcError(ErrorCode.InvalidOperation, `${this.op}: ${reason}${range}${hint}`, {
      op: this.op,
      reason,
      ...extra,
    });
  }
}

/** Why each clip's requested `dissolve`, `fadeIn` and `fadeOut` play shorter or differently, by clip id; texts hold no positions. */
function transitionIssues(clips: readonly Clip[], context: TransitionContext): Map<string, string[]> {
  const edges = edgeTransitions(clips, context);
  const frame = 1 / context.fps;
  const asRequested = (seconds: number) => Math.round(seconds * context.fps) * frame;
  const round3 = (seconds: number) => Math.round(seconds * 1000) / 1000;
  const issues = new Map<string, string[]>();
  const sorted = [...clips].sort((a, b) => a.start - b.start);
  for (const clip of clips) {
    const edge = edges.get(clip.id);
    if (!edge) continue;
    const found: string[] = [];
    const shape = playedShape(clip);
    if (shape && edge.mode === "dissolve") {
      // ADR 0030 decision 1: past a handle the edge frame holds.
      const previous = sorted[sorted.indexOf(clip) - 1]!;
      const held = [
        ...(clipHandles(previous, context).after < edge.dissolve - frame / 2 ? [`${previous.id}'s last frame`] : []),
        ...(clipHandles(clip, context).before < edge.dissolve - frame / 2 ? ["its own first frame"] : []),
      ];
      if (held.length > 0) {
        found.push(`${clip.id}: ${shape.kind} holds ${held.join(" and ")} for part of it: no spare source around the cut. Trim the neighbours less to play motion there.`);
      }
    }
    if (clip.dissolve !== undefined) {
      if (edge.mode === "dip") {
        found.push(`${clip.id}: dissolve of ${clip.dissolve} s plays as a dip through black: no spare source around the cut, or a clip too short. Trim the neighbours less, or shorten it.`);
      } else if (edge.mode === "fade-in") {
        found.push(`${clip.id}: dissolve plays as a fade in: no clip ends where it starts. Butt the clips again to restore it.`);
      } else if (edge.dissolveLength < asRequested(clip.dissolve) - frame / 2) {
        found.push(`${clip.id}: dissolve shortened from ${clip.dissolve} s to ${round3(edge.dissolveLength)} s: not enough source around the cut, or a clip too short.`);
      }
    }
    if (clip.fadeIn !== undefined && edge.fadeIn < asRequested(clip.fadeIn) - frame / 2) {
      found.push(`${clip.id}: fade in shortened from ${clip.fadeIn} s to ${round3(edge.fadeIn)} s: a fade takes at most half its clip.`);
    }
    if (clip.fadeOut !== undefined && edge.fadeOut < asRequested(clip.fadeOut) - frame / 2) {
      found.push(`${clip.id}: fade out shortened from ${clip.fadeOut} s to ${round3(edge.fadeOut)} s: a fade takes at most half its clip.`);
    }
    if (found.length > 0) issues.set(clip.id, found);
  }
  return issues;
}

/**
 * Set `clip`'s sample-accurate sound fades (`audio.fadeInMs`, `audio.fadeOutMs`): a number sets one, 0 removes it,
 * undefined keeps it. An `audio` left empty goes.
 */
function setAudioFades(clip: MediaClip, fadeInMs: number | undefined, fadeOutMs: number | undefined): void {
  if (fadeInMs === undefined && fadeOutMs === undefined) return;
  const audio = { ...clip.audio };
  for (const [key, ms] of [["fadeInMs", fadeInMs], ["fadeOutMs", fadeOutMs]] as const) {
    if (ms === 0) delete audio[key];
    else if (ms !== undefined) audio[key] = ms;
  }
  if (Object.keys(audio).length === 0) delete clip.audio;
  else clip.audio = audio;
}

/** Clear what a clip comes in by: its `dissolve`, the dissolve's `shape`, its `fadeIn`. */
function clearIncoming(clip: Clip): void {
  delete clip.dissolve;
  delete clip.shape;
  delete clip.fadeIn;
}

/** True for a `transition.set` kind that is a shape ({@link TRANSITION_SHAPE_KINDS}). */
function isShapeKind(kind: string): kind is TransitionShapeKind {
  return (TRANSITION_SHAPE_KINDS as readonly string[]).includes(kind);
}

/** `kind` of `transition.set` with its article, for messages: "a wipe", "an iris", "a slats shape". */
function article(kind: string): string {
  if (kind === "slats") return "a slats shape";
  return `${/^[aeiou]/.test(kind) ? "an" : "a"} ${kind === "dip-cut" ? "dip cut" : kind}`;
}

/** Adapter `type` is any string, so `clip.type === "media"` alone does not narrow. */
function isMedia(clip: AnyClip): clip is MediaClip {
  return clip.type === "media";
}

function isNested(clip: AnyClip): clip is TimelineClip {
  return clip.type === "timeline";
}

/** `value` without its `undefined` members: what a merge of given fields keeps. */
function defined<V extends object>(value: V): { [K in keyof V]?: Exclude<V[K], undefined> } {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as { [K in keyof V]?: Exclude<V[K], undefined> };
}

/** Source seconds per timeline second; shots run at 1. */
function speedOf(clip: MediaClip | ShotClip): number {
  return isShotClip(clip) ? 1 : (clip.speed ?? 1);
}

/**
 * `track.clips` typed as any clip, for code that moves clips without caring
 * about their kind; {@link Edit.finish} validates kinds against tracks.
 */
function clipsOf(track: AnyClipTrack): AnyClip[] {
  return track.clips;
}

function indexIds(timeline: Timeline): { tracks: Map<string, Track>; clips: Map<string, AnyClip>; groups: Set<string>; markers: Set<string> } {
  const tracks = new Map<string, Track>();
  const clips = new Map<string, AnyClip>();
  for (const track of timeline.tracks) {
    tracks.set(track.id, track);
    if (track.kind !== "subtitles") for (const clip of track.clips) clips.set(clip.id, clip);
  }
  return {
    tracks,
    clips,
    groups: new Set((timeline.groups ?? []).map((group) => group.id)),
    markers: new Set((timeline.markers ?? []).map((marker) => marker.id)),
  };
}

/** Effects of a media clip that a multicam shot does not take (ADR 0031 decision 5, ADR 0043 decision 9), by name. */
function shotlessEffects(clip: Clip): string[] {
  if (clip.type !== "media") return [];
  const names: string[] = [];
  if ("chromaKey" in clip && clip.chromaKey) names.push("chroma key");
  if (clip.grade) names.push("grade");
  if (clip.vignette) names.push("vignette");
  if (clip.grain) names.push("grain");
  if (clip.blend) names.push("blend mode");
  const audio = clip.audio;
  if (audio && "effects" in audio && audio.effects && audio.effects.length > 0) names.push("audio effects");
  if (clip.dissolve !== undefined || clip.fadeIn !== undefined || clip.fadeOut !== undefined) names.push("transition");
  return names;
}

/**
 * What a new multicam group made from `assets` leaves behind (#823, ADR 0052): the effects on clips of other tracks
 * that play those files, which its shots do not carry, and the subtitle tracks that follow such a track, which can
 * follow the new program track instead. One warning each.
 */
export function groupLeavesBehind(tracks: readonly Track[], program: Extract<Track, { kind: "program" }>, assets: readonly string[]): string[] {
  const files = new Set(assets);
  const warnings: string[] = [];
  const sources = new Set<string>();
  for (const track of tracks) {
    if (track.kind !== "video" && track.kind !== "audio") continue;
    const playing = track.clips.filter((clip) => clip.type === "media" && "asset" in clip && files.has(clip.asset));
    if (playing.length === 0) continue;
    sources.add(track.id);
    const effects = playing.flatMap((clip) => {
      const names = shotlessEffects(clip);
      return names.length > 0 ? [`${clip.id} (${names.join(", ")})`] : [];
    });
    if (effects.length > 0) {
      warnings.push(
        `the group's shots do not use the effects on ${track.id}: ${effects.join("; ")}. Shots take no effects in this version; ` +
          `they stay on those clips, which play only if ${track.id} stays visible and unmuted.`,
      );
    }
  }
  for (const track of tracks) {
    if (track.kind !== "subtitles" || !sources.has(track.follows)) continue;
    warnings.push(
      `subtitle track ${track.id} follows ${track.follows}, not the group: its words keep ${track.follows}'s times, off by each angle's offset. ` +
        `\`frameshell track set ${track.id} --follows ${program.id}\` makes it follow the program track (ADR 0052).`,
    );
  }
  return warnings;
}

