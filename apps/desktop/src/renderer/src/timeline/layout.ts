// Timeline panel geometry: pure, DOM-free, so it is unit tested and shared by paint and hit testing.
import type { TimelineView } from "@frameshell/protocol";
import {
  type Backdrop,
  type Clip,
  type ElementAdjust,
  type Grade,
  type MarkerColor,
  SHOT_LOW_CONFIDENCE,
  type TransitionShape,
} from "@frameshell/schema";
import { type PictureCut, pictureCut } from "@frameshell/schema/composite";
import { audioEffectsOf, normalizeAudioEffects, type NormalizedAudioEffect } from "@frameshell/schema/effects";
import { type BlendMode, blendOf } from "@frameshell/schema/blend";
import { type ResolvedChromaKey, chromaKeyOf } from "@frameshell/schema/chroma-key";
import { type NormalizedGrade, normalizeGrade } from "@frameshell/schema/grade";
import type { TransitionContext } from "@frameshell/schema/transitions";
import { type ShownGrain, type ShownVignette, shownGrain, shownVignette } from "../finish/model.js";
import { t } from "../i18n.js";
import { type KeyBox, type KeyProp, type TransitionMark, keyBoxes, transitionMarks } from "./transitions.js";
import { type GroupTurn, type LaneMarks, type PaintedMark, TURN_LANE_HEIGHT, laneMarks, shotSpans } from "./turn-lanes.js";

/** Height of the time ruler above the lanes, px. */
export const RULER_HEIGHT = 22;

/** Height of the scene band under the ruler, px; the band exists only while a script scene has a span on the timeline. */
export const SCENE_BAND_HEIGHT = 18;

/** Height of the marker lane right under the ruler, px; the lane exists only while the timeline has markers (ADR 0029). */
export const MARKER_LANE_HEIGHT = 16;

/** A marker within this many px of a point is under it. */
const MARKER_HIT_PX = 6;

/** Lane height per track kind, px. */
export const LANE_HEIGHT = { video: 44, program: 44, audio: 44, subtitles: 28 } as const;

/** Stand-in length of a clip whose end is unknown (nested timeline missing), when no clip follows it. */
const UNKNOWN_LENGTH_S = 2;

/** Labeled ruler ticks are at least this far apart, px. */
const MIN_LABEL_SPACING = 80;

/** Unlabeled ruler ticks are at least this far apart, px. */
const MIN_MINOR_SPACING = 6;

/** Most zoomed in: one frame this wide, px. */
const FRAME_PX_MAX = 24;

/** Angle colours the timeline and inspector cycle through, by an angle's place in its group. */
export const ANGLE_COLOR_COUNT = 6;

/** Track kind as the daemon reports it. */
export type TrackKind = TimelineView["tracks"][number]["kind"];

/** How a clip gets its pictures: from a file, another timeline, an adapter plugin (rendered), or a multicam group's angles. */
export type ClipKind = "media" | "timeline" | "generated" | "shot";

/** One clip placed on the timeline, times in timeline seconds. */
export interface ClipBox {
  id: string;
  /** Clip `type` as stored, e.g. `media`, `timeline`, `hyperframes`, `shot`. */
  type: string;
  kind: ClipKind;
  /** What it plays, for its label: file name, nested timeline id, composition name, or a shot's layout and angle ids. */
  name: string;
  start: number;
  /** Derived end; a stand-in when {@link ClipBox.problem} is set. */
  end: number;
  /** Media clips: project-relative asset, for waveform and thumbnails. */
  asset: string | null;
  /** Timeline and generated clips: project-relative `source` (nested timeline file, composition entry); else null. */
  source: string | null;
  /** Source seconds at `start`. */
  in: number;
  /** Source seconds per timeline second. */
  speed: number;
  /** Why the length is unknown (daemon's message), or why a generated clip's render failed; null otherwise. */
  problem: string | null;
  /** Generated clips: their render once `clip.renders` told it (`withRenders`, #746); absent until then and for others. */
  render?: "ready" | "pending" | "failed";
  /**
   * Generated clips whose render failed: why, for the tooltip (`withRenders`). Never {@link ClipBox.problem}, which
   * means an unknown length and turns off trimming and snapping on the clip.
   */
  renderError?: string;
  /** `audio.gain`, dB; 0 when unset. */
  gain: number;
  /** `audio.muted`. */
  muted: boolean;
  /** Its gain keys are a duck under other tracks (`track.duck` stored its settings on the clip, ADR 0037). */
  ducked: boolean;
  /** Stored `audio.effects` of a media clip (ADR 0031) with every number filled, in processing order; empty without any. */
  audioEffects: NormalizedAudioEffect[];
  /** Stored `transform` with defaults filled; null when the clip has none. */
  transform: { x: number; y: number; scale: number; opacity: number } | null;
  /** Crop and turn of a media clip's picture; null when it shows whole and upright. */
  cut: PictureCut | null;
  /** Shots: what they show; null for other clips. */
  shot: ShotBox | null;
  /** Stored `dissolve`, seconds; null when unset. */
  dissolve: number | null;
  /** Stored `shape` of its dissolve (ADR 0030); null when unset. */
  shape: TransitionShape | null;
  /** Stored `fadeIn`, seconds; null when unset. */
  fadeIn: number | null;
  /** Stored `fadeOut`, seconds; null when unset. */
  fadeOut: number | null;
  /** What the clip's transitions play as, at their effective lengths; empty without any. */
  marks: TransitionMark[];
  /** Stored `keys` per property, on the clip's own clock; absent properties have none. */
  keys: Partial<Record<KeyProp, KeyBox[]>>;
  /** Stored `elements` of a generated clip (ADR 0021), by CSS selector; empty without any. */
  elements: Readonly<Record<string, ElementAdjust>>;
  /** Stored `backdrop` of a generated clip (ADR 0031); null without one. */
  backdrop: Backdrop | null;
  /** Stored `grade` of a media, generated or nested timeline clip (ADR 0031) with every number filled; null without one and for shots. */
  grade: NormalizedGrade | null;
  /** Stored `chromaKey` of a media clip (ADR 0057) with every number filled; null without one and for every other clip. */
  chromaKey: ResolvedChromaKey | null;
  /** Stored `vignette` of a media or generated clip (ADR 0043) with every number filled; null without one, for shots and nested timeline clips. */
  vignette: ShownVignette | null;
  /** Stored `grain` of a media or generated clip (ADR 0043) with every number filled, `seed` null while it follows the clip id; null without one, for shots and nested timeline clips. */
  grain: ShownGrain | null;
  /** Stored `blend` of a media or generated clip (ADR 0059); null without one and for every other clip. */
  blend: BlendMode | null;
  /** Ids of the formats the clip has a stored override in (ADR 0027 `formats`), sorted; empty without any. */
  formats: string[];
}

/** One angle a shot shows. */
export interface ShotAngle {
  /** Angle id in the group, as the shot stores it. */
  id: string;
  /** Angle name from the group; the id when the group does not list it. */
  name: string;
  /** Colour slot, 0 to {@link ANGLE_COLOR_COUNT} - 1: the angle's place in its group, so one person keeps one colour. */
  color: number;
}

/** A shot clip's layout and angles, and the director's verdict on it. */
export interface ShotBox {
  /** `solo`, `two-up`, `grid`, `screen` or `pip` as stored. */
  layout: string;
  /** Inset corner of a `pip` shot as stored; null on any other shot, and on a `pip` shot that names none (bottom-right). */
  corner: string | null;
  /** In layout order. */
  angles: ShotAngle[];
  /** Director's confidence, 0 to 1; null on a shot a person chose. */
  confidence: number | null;
  /** Director's reason for the shot; null on a shot a person chose. */
  reason: string | null;
  /** Below `SHOT_LOW_CONFIDENCE`: worth a look. */
  doubtful: boolean;
}

/** One angle's turn lane under a program track. */
export interface TurnLane {
  angle: ShotAngle;
  /** Top edge in content px. */
  top: number;
  height: number;
  /** What the lane draws, on the timeline clock. */
  marks: LaneMarks;
  /** The group's painted stretches of this angle, on the group clock. */
  painted: PaintedMark[];
}

/** Which program tracks show their turn lanes, and the turns they draw; see {@link layoutTimeline}. */
export interface TurnLaneInput {
  /** Ids of program tracks whose lanes are open. */
  open: ReadonlySet<string>;
  /** Speaking turns by group id, as `multicam.turns` reports them; a group with none yet draws empty lanes. */
  turns: ReadonlyMap<string, readonly GroupTurn[]>;
}

/** One lane, in display order. */
export interface TrackRow {
  id: string;
  kind: TrackKind;
  /** Short label, numbered per kind from the bottom layer: `V1`, `P1`, `A2`, `S1`. */
  label: string;
  name: string | null;
  /** Subtitle tracks: id of the followed track; null otherwise. */
  follows: string | null;
  /** Subtitle tracks: label of the followed track; null otherwise. */
  followsLabel: string | null;
  /** Program tracks: id of the multicam group they show; null otherwise. */
  group: string | null;
  /** The track plays no sound (`track.set` `muted`). */
  muted: boolean;
  /** The track's clips cannot be changed (`track.set` `locked`). */
  locked: boolean;
  /** The track shows no picture (`track.set` `hidden`); its sound still plays. */
  hidden: boolean;
  /** Video tracks: id of the plate this track sits behind the person of (`track.set` `behind`, ADR 0032); null otherwise. */
  behind: string | null;
  /** The bottom picture layer, a video track (the first shown picture track): dip cuts play there (ADR 0030). */
  bottom: boolean;
  /** Program tracks: the group's angles in group order (what the number keys pick); empty otherwise. */
  angles: ShotAngle[];
  /** Top edge in content px (ruler included). */
  top: number;
  /** Height of the clips' band, px. Open turn lanes ({@link TrackRow.lanes}) come under it. */
  height: number;
  /** Program tracks with their turn lanes open: one lane per angle, in group order; empty otherwise. */
  lanes: TurnLane[];
  /** Height of {@link TrackRow.lanes}, px; 0 when there are none. The next row starts after it. */
  lanesHeight: number;
  /** Sorted by start, never overlapping. */
  clips: ClipBox[];
}

/** A script scene placed on the timeline, as the scene band shows it (ADR 0015). */
export interface SceneBox {
  /** Project-relative script, e.g. `scripts/plan.md`. */
  script: string;
  /** Heading slug: the `#anchor` of a `scriptRef`. */
  slug: string;
  /** Heading text. */
  title: string;
  /** Timeline seconds of its first placed word, its earliest linked clip, or the planned start. */
  start: number;
  /** Timeline seconds where its last placed word or its latest linked clip ends, or the planned end. */
  end: number;
  /** Ids of this timeline's clips whose `scriptRef` is the scene; the span is hollow while empty. */
  clips: string[];
  /** What placed the span: its words, its linked clips, or the time range its heading plans (no clip linked yet). */
  source: "words" | "clips" | "planned";
}

/** A timeline marker (ADR 0029) as the marker lane shows it. */
export interface MarkerBox {
  id: string;
  /** Timeline seconds. */
  at: number;
  label: string;
  /** Null: the accent colour. */
  color: MarkerColor | null;
}

/** The timeline's beat grid (ADR 0029) as the panel draws it and drags snap to it. */
export interface GridBox {
  /** Timeline seconds of every beat, increasing; bar starts included. */
  beats: readonly number[];
  /** Timeline seconds of the beats that start a bar. */
  bars: readonly number[];
  bpm: number;
  meter: number;
  /** The music clip the grid rides on; absent for a nominal grid on the timeline clock. */
  clip?: string;
  /** A LOW confidence grid is drawn but never snapped to (`--snap-to` refuses it too). */
  low: boolean;
}

/** Everything the panel draws, derived from one `timeline.show` result. */
export interface TimelineLayout {
  /** Beat grid of the timeline's `tempo`; null draws none. */
  grid: GridBox | null;
  /** Markers by time; empty draws no marker lane. */
  markers: MarkerBox[];
  /** Scene spans in start order; empty draws no band. */
  scenes: SceneBox[];
  /** Top of the scene band, px: under the ruler and the marker lane (when there are markers). */
  sceneTop: number;
  /**
   * Height of the fixed top area, px: the ruler, then the marker lane when there are markers, then the scene band
   * when there are scenes. Lanes start here.
   */
  head: number;
  rows: TrackRow[];
  /** Latest clip end, seconds; stand-in ends included. */
  duration: number;
  /** Content height: ruler plus every lane, px. */
  height: number;
  clipCount: number;
}

/**
 * Lay out a timeline the way editors read it: the top picture layer first
 * (the file lists the bottom layer first; program tracks stack among video
 * tracks), then audio, then subtitles. The view's markers add the marker lane under the ruler, `scenes` the band
 * under that; both push the lanes down; `lanes` open a program track's turn lanes under its shots; `transitions` sizes the
 * marks of transitions (without it, material past a clip's edges is unknown, so dissolves read as dips).
 */
export function layoutTimeline(
  view: TimelineView,
  scenes: readonly SceneBox[] = [],
  lanes?: TurnLaneInput,
  transitions?: Pick<TransitionContext, "sourceDuration">,
): TimelineLayout {
  const problems = new Map(view.problems.map((problem) => [problem.clip, problem.message]));
  const labels = new Map<string, string>();
  const counts: Record<TrackKind, number> = { video: 0, program: 0, audio: 0, subtitles: 0 };
  const prefix: Record<TrackKind, string> = { video: "V", program: "P", audio: "A", subtitles: "S" };
  for (const track of view.tracks) labels.set(track.id, `${prefix[track.kind]}${++counts[track.kind]}`);

  const byKind = (kind: TrackKind) => view.tracks.filter((track) => track.kind === kind);
  const pictures = view.tracks.filter((track) => track.kind === "video" || track.kind === "program");
  const bottom = pictures.find((track) => track.hidden !== true);
  const ordered = [...pictures.reverse(), ...byKind("audio"), ...byKind("subtitles")];

  const markers = (view.markers ?? []).map((marker): MarkerBox => ({ id: marker.id, at: marker.at, label: marker.label, color: marker.color ?? null }));
  const sceneTop = RULER_HEIGHT + (markers.length > 0 ? MARKER_LANE_HEIGHT : 0);
  const head = sceneTop + (scenes.length > 0 ? SCENE_BAND_HEIGHT : 0);
  let top = head;
  let duration = view.duration ?? 0;
  let clipCount = 0;
  const rows = ordered.map((track): TrackRow => {
    const group = track.kind === "program" ? view.groups?.find((candidate) => candidate.id === track.group) : undefined;
    const pictured = track.kind === "video" || track.kind === "audio";
    const lowest = track.kind === "video" && track === bottom;
    const marks = pictured ? transitionMarks(track.clips as unknown as Clip[], { fps: view.fps, ...transitions }, lowest) : new Map<string, TransitionMark[]>();
    const clips = track.clips.map((clip, index) => {
      const box = clipBox(clip, track.clips[index + 1]?.start, problems.get(clip.id) ?? null, group, marks.get(clip.id) ?? []);
      duration = Math.max(duration, box.end);
      return box;
    });
    clipCount += clips.length;
    const height = LANE_HEIGHT[track.kind];
    const angles = (group?.angles ?? []).map((angle, index): ShotAngle => ({ id: angle.id, name: angle.name, color: index % ANGLE_COLOR_COUNT }));
    const open = track.kind === "program" && angles.length > 0 && lanes?.open.has(track.id) === true;
    const spans = open ? shotSpans(clips) : [];
    const painted: PaintedMark[] = open ? (group?.painted ?? []) : [];
    const turns = open ? (lanes?.turns.get(track.group ?? "") ?? []) : [];
    const laneRows = open
      ? angles.map(
          (angle, index): TurnLane => ({
            angle,
            top: top + height + index * TURN_LANE_HEIGHT,
            height: TURN_LANE_HEIGHT,
            marks: laneMarks(spans, angle.id, turns, painted),
            painted: painted.filter((mark) => mark.angle === angle.id),
          }),
        )
      : [];
    const lanesHeight = laneRows.length * TURN_LANE_HEIGHT;
    const row: TrackRow = {
      id: track.id,
      kind: track.kind,
      label: labels.get(track.id)!,
      name: track.name,
      follows: track.follows ?? null,
      followsLabel: track.follows ? (labels.get(track.follows) ?? track.follows) : null,
      group: track.kind === "program" ? (track.group ?? null) : null,
      muted: track.muted === true,
      locked: track.locked === true,
      hidden: track.hidden === true,
      behind: track.kind === "video" ? (track.behind ?? null) : null,
      bottom: lowest,
      angles,
      top,
      height,
      lanes: laneRows,
      lanesHeight,
      clips,
    };
    top += height + lanesHeight;
    return row;
  });
  const grid = view.grid && view.grid.beats.length > 0 ? { beats: view.grid.beats, bars: view.grid.bars, bpm: view.grid.bpm, meter: view.grid.meter, low: view.grid.low, ...(view.grid.clip ? { clip: view.grid.clip } : {}) } : null;
  return { grid, markers, scenes: [...scenes], sceneTop, head, rows, duration, height: top, clipCount };
}

type ClipView = TimelineView["tracks"][number]["clips"][number];
type GroupView = NonNullable<TimelineView["groups"]>[number];

/** Layout names as the user reads them; an unknown one shows as stored. */
export function layoutName(layout: string): string {
  return (t.timeline.layouts as Record<string, string>)[layout] ?? layout;
}

function shotBox(fields: Record<string, unknown>, group: GroupView | undefined): ShotBox {
  const ids = Array.isArray(fields["angles"]) ? (fields["angles"] as unknown[]).filter((angle): angle is string => typeof angle === "string") : [];
  const angles = ids.map((id, index): ShotAngle => {
    const at = group ? group.angles.findIndex((angle) => angle.id === id) : -1;
    return { id, name: at >= 0 ? group!.angles[at]!.name : id, color: (at >= 0 ? at : index) % ANGLE_COLOR_COUNT };
  });
  const confidence = typeof fields["confidence"] === "number" ? (fields["confidence"] as number) : null;
  return {
    layout: typeof fields["shot"] === "string" ? (fields["shot"] as string) : "",
    corner: typeof fields["corner"] === "string" ? (fields["corner"] as string) : null,
    angles,
    confidence,
    reason: typeof fields["reason"] === "string" ? (fields["reason"] as string) : null,
    doubtful: confidence !== null && confidence < SHOT_LOW_CONFIDENCE,
  };
}

function clipBox(clip: ClipView, nextStart: number | undefined, problem: string | null, group: GroupView | undefined, marks: TransitionMark[]): ClipBox {
  const fields = clip as Record<string, unknown>;
  const text = (key: string) => (typeof fields[key] === "string" ? (fields[key] as string) : null);
  const num = (key: string, fallback: number) => (typeof fields[key] === "number" ? (fields[key] as number) : fallback);
  const stored = (key: string) => (typeof fields[key] === "number" ? (fields[key] as number) : null);
  const kind: ClipKind = clip.type === "media" ? "media" : clip.type === "timeline" ? "timeline" : clip.type === "shot" ? "shot" : "generated";
  const asset = kind === "media" ? text("asset") : null;
  const source = text("source");
  let name: string;
  const shot = kind === "shot" ? shotBox(fields, group) : null;
  if (asset) name = baseName(asset);
  else if (shot) name = [layoutName(shot.layout), shot.angles.map((angle) => angle.name).join(", ")].filter(Boolean).join(" · ");
  else if (kind === "timeline" && source) name = baseName(source).replace(/\.json$/, "");
  else if (source) name = /^index\.[a-z]+$/i.test(baseName(source)) ? baseName(parentDir(source)) : baseName(source);
  else name = clip.type;
  const end = clip.end ?? Math.max(nextStart ?? clip.start + UNKNOWN_LENGTH_S, clip.start);
  const audio = (fields["audio"] ?? {}) as { gain?: unknown; muted?: unknown };
  const transform = fields["transform"] as Record<string, unknown> | undefined;
  const part = (key: string, fallback: number) => (typeof transform?.[key] === "number" ? (transform[key] as number) : fallback);
  return {
    id: clip.id,
    type: clip.type,
    kind,
    name,
    start: clip.start,
    end,
    asset,
    source: kind === "media" || kind === "shot" ? null : source,
    in: num("in", 0),
    speed: num("speed", 1),
    problem: clip.end === null ? (problem ?? t.timeline.lengthUnknown) : null,
    gain: typeof audio.gain === "number" ? audio.gain : 0,
    muted: audio.muted === true,
    ducked: fields["duck"] !== undefined && fields["duck"] !== null,
    audioEffects: normalizeAudioEffects(audioEffectsOf(clip) ?? []),
    transform: transform ? { x: part("x", 0), y: part("y", 0), scale: part("scale", 1), opacity: part("opacity", 1) } : null,
    cut: pictureCut(clip as Parameters<typeof pictureCut>[0]),
    shot,
    dissolve: stored("dissolve"),
    shape: typeof fields["shape"] === "object" && fields["shape"] !== null ? (fields["shape"] as TransitionShape) : null,
    fadeIn: stored("fadeIn"),
    fadeOut: stored("fadeOut"),
    marks,
    keys: keyBoxes(fields["keys"]),
    elements: elementsOf(fields["elements"]),
    backdrop: kind === "generated" && typeof fields["backdrop"] === "object" && fields["backdrop"] !== null ? (fields["backdrop"] as Backdrop) : null,
    grade: kind !== "shot" && typeof fields["grade"] === "object" && fields["grade"] !== null ? normalizeGrade(fields["grade"] as Grade) : null,
    chromaKey: kind === "media" ? chromaKeyOf({ type: "media", chromaKey: fields["chromaKey"] }) : null,
    vignette: kind === "media" || kind === "generated" ? shownVignette(fields["vignette"]) : null,
    grain: kind === "media" || kind === "generated" ? shownGrain(fields["grain"]) : null,
    blend: kind === "media" || kind === "generated" ? blendOf({ type: kind, blend: fields["blend"] }) : null,
    formats: typeof fields["formats"] === "object" && fields["formats"] !== null ? Object.keys(fields["formats"]).sort() : [],
  };
}

/**
 * Formats of `declared` (ids of the project's formats other than the primary) in which `clip` has an override: the
 * ones the timeline marks. Overrides of the primary or of a removed format are kept but ignored, so not marked.
 */
export function markedFormats(clip: Pick<ClipBox, "formats">, declared: ReadonlySet<string>): string[] {
  return clip.formats.filter((id) => declared.has(id));
}

/** A stored `elements` map as the daemon sent it (already validated); empty when absent. */
function elementsOf(value: unknown): Readonly<Record<string, ElementAdjust>> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, ElementAdjust>) : {};
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function parentDir(path: string): string {
  const cut = path.lastIndexOf("/");
  return cut > 0 ? path.slice(0, cut) : path;
}

/**
 * Clips of one track overlapping [t0, t1), by binary search: clips are sorted
 * and never overlap, so starts and ends both ascend. Keeps paint cost
 * proportional to what is on screen, not to the timeline length.
 */
export function visibleClips(clips: readonly ClipBox[], t0: number, t1: number): ClipBox[] {
  const first = lowerBound(clips, (clip) => clip.end > t0);
  const last = lowerBound(clips, (clip) => clip.start >= t1);
  return clips.slice(first, Math.max(first, last));
}

/** First index where `past` turns true; `past` must be monotonic over `items`. */
export function lowerBound<T>(items: readonly T[], past: (item: T) => boolean): number {
  let lo = 0;
  let hi = items.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (past(items[mid]!)) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** Seconds that must fit on screen fully zoomed out: the timeline plus a quarter, at least a minute. */
function span(duration: number): number {
  return Math.max(duration * 1.25, 60);
}

/** Zoom (px per second) that shows the whole timeline in `width` px. */
export function fitZoom(duration: number, width: number): number {
  return width / span(duration);
}

/** Shortest span {@link fitContentZoom} fits, seconds: a clip of a frame still leaves room around it. */
export const FIT_CONTENT_MIN_SECONDS = 2;

/**
 * Zoom (px per second) that fits the clips themselves in `width` px, with a little room after the last one: what
 * "Zoom to fit" picks, so a 10 s timeline fills the panel instead of the first sixth of the {@link fitZoom} view.
 * Kept inside {@link zoomLimits}.
 */
export function fitContentZoom(duration: number, width: number, fps: number): number {
  const { min, max } = zoomLimits(duration, width, fps);
  return Math.min(max, Math.max(min, width / Math.max(duration * 1.05, FIT_CONTENT_MIN_SECONDS)));
}

/** Zoom range: from the whole timeline in view to one frame {@link FRAME_PX_MAX} px wide. */
export function zoomLimits(duration: number, width: number, fps: number): { min: number; max: number } {
  return { min: fitZoom(duration, width), max: fps * FRAME_PX_MAX };
}

/** Scrollable width of the lanes, px: never less than the viewport. */
export function contentWidth(duration: number, pxPerSecond: number, width: number): number {
  return Math.max(width, span(duration) * pxPerSecond);
}

/** Keep a horizontal scroll offset inside the content. */
export function clampScroll(scrollLeft: number, duration: number, pxPerSecond: number, width: number): number {
  return Math.min(Math.max(0, scrollLeft), contentWidth(duration, pxPerSecond, width) - width);
}

/**
 * Zoom by `factor` around `anchorX` (px from the lanes' left edge): the time
 * under the anchor stays under it. An anchor past `end` (the last clip's end,
 * seconds) anchors at `end`, so zooming in over empty space keeps the clips in
 * view. Scroll is clamped at the start only; the caller clamps the end once the
 * new content width is known.
 */
export function zoomAround(
  viewport: { pxPerSecond: number; scrollLeft: number },
  factor: number,
  anchorX: number,
  limits: { min: number; max: number },
  end = Infinity,
): { pxPerSecond: number; scrollLeft: number } {
  const pointed = (viewport.scrollLeft + anchorX) / viewport.pxPerSecond;
  const time = Math.min(pointed, Math.max(0, end));
  const x = time * viewport.pxPerSecond - viewport.scrollLeft;
  const pxPerSecond = Math.min(limits.max, Math.max(limits.min, viewport.pxPerSecond * factor));
  return { pxPerSecond, scrollLeft: Math.max(0, time * pxPerSecond - x) };
}

/** One labeled ruler tick. */
export interface RulerTick {
  /** Px from the lanes' left edge. */
  x: number;
  label: string;
}

/** Candidate tick steps: frame counts below a second, then seconds. */
const FRAME_STEPS = [1, 2, 5, 10, 15];
const SECOND_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];

/**
 * Ruler ticks for the visible range: labeled ones at round times at least
 * {@link MIN_LABEL_SPACING} px apart, unlabeled ones dividing them.
 * Labels carry frames only when ticks fall between whole seconds.
 */
export function rulerTicks(
  viewport: { pxPerSecond: number; scrollLeft: number; width: number },
  fps: number,
): { major: RulerTick[]; minor: number[] } {
  const { pxPerSecond, scrollLeft, width } = viewport;
  // Steps in frames, so tick times are exact frame counts.
  const steps = [...FRAME_STEPS.filter((frames) => frames < fps), ...SECOND_STEPS.map((seconds) => seconds * fps)];
  const pxPerFrame = pxPerSecond / fps;
  const major = steps.find((frames) => frames * pxPerFrame >= MIN_LABEL_SPACING) ?? steps[steps.length - 1]!;
  const minor = [...steps]
    .reverse()
    .find((frames) => frames < major && major % frames === 0 && major / frames >= 4 && frames * pxPerFrame >= MIN_MINOR_SPACING);

  const firstFrame = scrollLeft / pxPerFrame;
  const lastFrame = (scrollLeft + width) / pxPerFrame;
  const x = (frame: number) => frame * pxPerFrame - scrollLeft;
  const withFrames = major % fps !== 0;
  const ticks: RulerTick[] = [];
  for (let k = Math.ceil(firstFrame / major - 1e-9); k * major <= lastFrame + 1e-9; k++) {
    const frame = k * major;
    const label = formatTimecode(frame / fps, fps);
    ticks.push({ x: round(x(frame)), label: withFrames ? label : label.slice(0, 8) });
  }
  const minors: number[] = [];
  if (minor !== undefined) {
    for (let k = Math.ceil(firstFrame / minor - 1e-9); k * minor <= lastFrame + 1e-9; k++) {
      if ((k * minor) % major !== 0) minors.push(round(x(k * minor)));
    }
  }
  return { major: ticks, minor: minors };
}

/** Three decimals; `+ 0` turns -0 into 0. */
function round(value: number): number {
  return Math.round(value * 1000) / 1000 + 0;
}

/** `hh:mm:ss:ff` at `fps`, the notation of the preview's timecode. */
export function formatTimecode(seconds: number, fps: number): string {
  const rate = Math.round(fps);
  const total = Math.round(Math.max(0, seconds) * fps);
  const frames = total % rate;
  const whole = Math.floor(total / rate);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(Math.floor(whole / 3600))}:${two(Math.floor(whole / 60) % 60)}:${two(whole % 60)}:${two(frames)}`;
}

/** Compact clip length: `4.5s` under a minute, else `m:ss` or `h:mm:ss`. */
export function formatDuration(seconds: number): string {
  if (seconds < 60) return `${(Math.round(seconds * 10) / 10).toFixed(1)}s`;
  const whole = Math.round(seconds);
  const two = (n: number) => String(n).padStart(2, "0");
  const h = Math.floor(whole / 3600);
  const m = Math.floor(whole / 60) % 60;
  return h > 0 ? `${h}:${two(m)}:${two(whole % 60)}` : `${m}:${two(whole % 60)}`;
}

/** Scroll and zoom of the lanes canvas. */
export interface LaneViewport {
  pxPerSecond: number;
  /** Horizontal offset, px. */
  scrollLeft: number;
  /** Vertical offset of the lanes under the fixed ruler, px. */
  scrollTop: number;
}

/**
 * Scene span under a point of the canvas (`x` from the lanes' left edge, `y`
 * from the top); null outside the band. The band is fixed: vertical scroll
 * does not move it. Where spans overlap, the one drawn last (latest start) wins.
 */
export function sceneAt(layout: TimelineLayout, viewport: LaneViewport, x: number, y: number): SceneBox | null {
  if (y < layout.sceneTop || y >= layout.head) return null;
  const time = (x + viewport.scrollLeft) / viewport.pxPerSecond;
  return layout.scenes.findLast((scene) => time >= scene.start && time < scene.end) ?? null;
}

/** True when `y` (from the canvas top) is on the marker lane; the lane is fixed like the ruler. */
export function onMarkerLane(layout: TimelineLayout, y: number): boolean {
  return y >= RULER_HEIGHT && y < layout.sceneTop;
}

/**
 * Marker under a point of the canvas on the ruler or the marker lane (`x` from the lanes' left edge, `y` from the
 * top): the nearest one within a few px; null elsewhere.
 */
export function markerAt(layout: TimelineLayout, viewport: LaneViewport, x: number, y: number): MarkerBox | null {
  if (y < 0 || y >= layout.sceneTop) return null;
  let best: MarkerBox | null = null;
  for (const marker of layout.markers) {
    const distance = Math.abs(marker.at * viewport.pxPerSecond - viewport.scrollLeft - x);
    if (distance <= MARKER_HIT_PX && (!best || distance < Math.abs(best.at * viewport.pxPerSecond - viewport.scrollLeft - x))) best = marker;
  }
  return best;
}

/** Empty layout, before the first `timeline.show`: the ruler alone. */
export const EMPTY_LAYOUT: TimelineLayout = {
  grid: null,
  markers: [],
  scenes: [],
  sceneTop: RULER_HEIGHT,
  head: RULER_HEIGHT,
  rows: [],
  duration: 0,
  height: RULER_HEIGHT,
  clipCount: 0,
};

/**
 * Clip under a point of the canvas (`x` from the lanes' left edge, `y` from
 * the top, ruler included); null over the ruler and scene band, gaps and empty lanes.
 */
export function clipAt(layout: TimelineLayout, viewport: LaneViewport, x: number, y: number): { row: TrackRow; clip: ClipBox } | null {
  if (y < layout.head) return null;
  const contentY = y + viewport.scrollTop;
  const row = layout.rows.find((candidate) => contentY >= candidate.top && contentY < candidate.top + candidate.height);
  if (!row) return null;
  const time = (x + viewport.scrollLeft) / viewport.pxPerSecond;
  const clip = visibleClips(row.clips, time, time + 1e-9)[0];
  return clip ? { row, clip } : null;
}
