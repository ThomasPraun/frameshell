// Draws the timeline lanes, clips, ruler and playhead onto a 2D canvas. Pure apart from the context it is given.
import type { ClipDiff } from "@frameshell/protocol";
import type { MarkerColor, TransitionShape } from "@frameshell/schema";
import { keyedValueAt } from "@frameshell/schema/composite";
import { irisCentre, shapeOrigin, shapeStep } from "@frameshell/schema/transitions";
import { t } from "../i18n.js";
import type { CueBox } from "../subtitles/model.js";
import {
  type ClipBox,
  RULER_HEIGHT,
  type ShotBox,
  type TimelineLayout,
  type TrackRow,
  formatDuration,
  lowerBound,
  markedFormats,
  rulerTicks,
  visibleClips,
} from "./layout.js";
import { clipClock, keyTimes } from "./transitions.js";
import type { PaintMode, Span } from "./turn-lanes.js";

/**
 * The slice of `CanvasRenderingContext2D` the painter uses; `Img` is what
 * `drawImage` takes. Kept structural so tests pass a recorder.
 */
export interface Paint2D<Img> {
  fillStyle: string | object;
  strokeStyle: string | object;
  lineWidth: number;
  globalAlpha: number;
  font: string;
  textBaseline: string;
  textAlign: string;
  save(): void;
  restore(): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  closePath(): void;
  rect(x: number, y: number, w: number, h: number): void;
  clip(): void;
  fill(): void;
  stroke(): void;
  setLineDash(segments: number[]): void;
  clearRect(x: number, y: number, w: number, h: number): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  strokeRect(x: number, y: number, w: number, h: number): void;
  fillText(text: string, x: number, y: number): void;
  measureText(text: string): { width: number };
  drawImage(image: Img, dx: number, dy: number, dw: number, dh: number): void;
}

/** Colors and fonts; the panel reads them from the app's CSS custom properties. */
export interface TimelineTheme {
  lane: string;
  ruler: string;
  line: string;
  lineSoft: string;
  text: string;
  textMuted: string;
  textFaint: string;
  accent: string;
  danger: string;
  video: string;
  audio: string;
  subtitles: string;
  /** Multicam angles by colour slot (`ShotAngle.color`); at least one. */
  angles: readonly string[];
  /** Marker colours by name (ADR 0029); a marker without one takes `accent`. */
  markers: Readonly<Record<MarkerColor, string>>;
  /** History diff marks (see {@link PaintInput.diff}); removed clips use `danger`. */
  diffAdded: string;
  diffMoved: string;
  diffChanged: string;
  fontUi: string;
  fontMono: string;
}

/** Same values as `styles.css`; used until (or when) the CSS cannot be read. */
export const DEFAULT_THEME: TimelineTheme = {
  lane: "#1f2023",
  ruler: "#232427",
  line: "#36383c",
  lineSoft: "#2e2f33",
  text: "#dcdcd7",
  textMuted: "#9a9b9e",
  textFaint: "#6b6c70",
  accent: "#e3a53c",
  danger: "#e0675f",
  video: "#7092c4",
  audio: "#6fae8b",
  subtitles: "#b48acb",
  angles: ["#d9895b", "#5bb5c9", "#c9c25b", "#c97bb4", "#7fc97b", "#8f86d9"],
  markers: { red: "#e0675f", orange: "#e08a4f", yellow: "#d9c45b", green: "#6fbf73", blue: "#5b9fd9", purple: "#a98ad9" },
  diffAdded: "#79d39a",
  diffMoved: "#66c2e0",
  diffChanged: "#d7a8e8",
  fontUi: "-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
  fontMono: "Menlo, Consolas, monospace",
};

/** Waveform peaks as ingest writes them: `[min, max]` pairs in -128..127. */
export interface Peaks {
  peaksPerSecond: number;
  peaks: readonly (readonly [number, number])[];
}

/** Thumbnails of one asset; `image` returns null until that JPEG is decoded. */
export interface Thumbnails<Img> {
  /** Seconds between thumbnails; 0 for still images (one thumbnail). */
  interval: number;
  count: number;
  /** Width / height of a thumbnail. */
  aspect: number;
  /** 1-based, as the files are numbered. */
  image(index: number): Img | null;
}

/**
 * Derived media of assets, where ingest produced it. Lookups must be cheap:
 * they run per visible clip per frame, and start loads as a side effect.
 */
export interface MediaLookup<Img> {
  waveform(asset: string): Peaks | null;
  thumbnails(asset: string): Thumbnails<Img> | null;
}

/** One frame's input. */
export interface PaintInput<Img> {
  layout: TimelineLayout;
  /** Canvas size in CSS px, and scroll/zoom of the lanes. */
  viewport: { pxPerSecond: number; scrollLeft: number; scrollTop: number; width: number; height: number };
  fps: number;
  /** Playhead, timeline seconds. */
  playhead: number;
  theme: TimelineTheme;
  media: MediaLookup<Img>;
  /** Ids of selected clips (shared selection store), outlined in the accent color; none when absent. */
  selected?: ReadonlySet<string>;
  /** Clip being dragged: drawn dimmed in place, with its ghost where it would land. */
  drag?: DragGhost;
  /**
   * What the transaction or operation selected in the History panel did
   * (`history.diff`): removed clips as dashed ghosts where they were, added
   * ones framed, moved ones framed with a ghost where they came from,
   * otherwise changed ones framed over a dashed outline of their old extent.
   */
  diff?: readonly ClipDiff[];
  /** Timeline range of selected transcript words: tinted over the lanes, barred on the ruler. */
  range?: { from: number; to: number } | null;
  /** Timeline ranges of a selected person (People panel): drawn in place of {@link PaintInput.range}, each on its own. */
  spans?: readonly { from: number; to: number }[];
  /** Cues of each subtitle track, by track id; a lane without any shows a hint. */
  subtitles?: ReadonlyMap<string, readonly CueBox[]>;
  /** Selected track (shared selection store): its cues are framed in the accent color. */
  selectedTrack?: string | null;
  /** Selected script scene (shared selection store): its span in the scene band is framed in the accent color. */
  selectedScene?: { script: string; slug: string } | null;
  /** A stroke being painted on a turn lane: tinted there until it is released. */
  stroke?: TurnStroke | null;
  /** Ids of the project's formats other than the primary (ADR 0027): clips with an override in one get a corner mark. */
  formats?: ReadonlySet<string>;
}

/** A stroke on a turn lane in progress, as the panel previews it. */
export interface TurnStroke {
  /** Program track id and angle id of the lane. */
  row: string;
  angle: string;
  /** Timeline seconds, either order. */
  from: number;
  to: number;
  /** What release does; "silent" and "measured" are drawn in other colors than speech. */
  mode: PaintMode;
}

/** Where a dragged clip would land, as the panel previews it (see `edit.ts` `dragPreview`). */
export interface DragGhost {
  clip: string;
  /** Track id the ghost is on. */
  row: string;
  start: number;
  end: number;
  /** The daemon would refuse it (overlap): drawn in the danger color. */
  blocked: boolean;
  /** Snap target the ghost's edge sits on, seconds: a guide line across the lanes; null when free. */
  guide: number | null;
  /** Other selected clips moving along (group move): dimmed in place, each with its own ghost. */
  others?: readonly { clip: string; row: string; start: number; end: number }[];
}

/** Clip body inset from its lane, px. */
const CLIP_INSET_Y = 3;
/** Turn bar inset from its lane, px. */
const TURN_INSET_Y = 3;
/** Opacity of a turn bar. */
const TURN_ALPHA = 0.7;
/** Opacity of the stroke being painted. */
const STROKE_ALPHA = 0.4;
/** Labels need this much clip width, px. */
const MIN_LABEL_WIDTH = 28;
/** Tint of a selected range over the lanes: the selection must not hide the clips under it. */
const RANGE_ALPHA = 0.12;
/** Height of the ruler bar marking a selected range, px. */
const RANGE_BAR = 3;
/** A dragged clip stays visible in place, faded, until the daemon applies the move. */
const DRAGGED_ALPHA = 0.35;
/** Clips of a hidden track are drawn faded: they play their sound but show no picture. */
const HIDDEN_TRACK_ALPHA = 0.5;
/** Lines over a locked track: its clips stay readable. */
const LOCKED_HATCH_ALPHA = 0.35;
/** Stand-in length of a diff place whose end is unknown, s (as `layout.ts` does for clips). */
const DIFF_UNKNOWN_LENGTH_S = 2;
/** Half the width of a key diamond, px. */
const KEY_RADIUS = 4;
/** Shade over the part of a clip a fade darkens. */
const FADE_SHADE = "rgba(0, 0, 0, 0.45)";
/** Opacity of the band over a dissolve, and of the lines drawn on transition marks. */
const DISSOLVE_ALPHA = 0.22;
const MARK_LINE_ALPHA = 0.85;
/** Side of the corner flag on a doubtful shot, px. */
const DOUBT_MARK = 8;
/** Tag drawn in a diff mark's corner, so marks read without relying on color. */
const DIFF_GLYPHS: Record<ClipDiff["change"], string> = { added: "+", removed: "\u2212", moved: "\u2194", changed: "~" };

/**
 * Paint one frame. Returns how many clips were drawn (culling is observable)
 * and how many of them showed derived media, a waveform or a thumbnail.
 */
export function paintTimeline<Img>(ctx: Paint2D<Img>, input: PaintInput<Img>): { clipsDrawn: number; mediaDrawn: number } {
  const { layout, viewport, theme } = input;
  const { width, height, pxPerSecond, scrollLeft, scrollTop } = viewport;
  const colors = palette(theme);
  const t0 = scrollLeft / pxPerSecond;
  const t1 = (scrollLeft + width) / pxPerSecond;
  let clipsDrawn = 0;
  let mediaDrawn = 0;

  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = theme.lane;
  ctx.fillRect(0, 0, width, height);

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, layout.head, width, height - layout.head);
  ctx.clip();
  if (layout.grid) paintGridLines(ctx, input, t0, t1);
  layout.rows.forEach((row, index) => {
    const top = row.top - scrollTop;
    const extent = row.height + row.lanesHeight;
    if (top + extent < layout.head || top > height) return;
    if (index % 2 === 1) {
      ctx.fillStyle = colors.laneAlt;
      ctx.fillRect(0, top, width, extent);
    }
    ctx.fillStyle = theme.lineSoft;
    ctx.fillRect(0, top + extent - 1, width, 1);
    if (row.kind === "subtitles") {
      clipsDrawn += paintSubtitleLane(ctx, input, row, top, t0, t1);
      return;
    }
    const rowAlpha = row.hidden ? HIDDEN_TRACK_ALPHA : 1;
    for (const clip of visibleClips(row.clips, t0, t1)) {
      const dragged = input.drag?.clip === clip.id || !!input.drag?.others?.some((other) => other.clip === clip.id);
      ctx.globalAlpha = rowAlpha * (dragged ? DRAGGED_ALPHA : 1);
      if (paintClip(ctx, input, row, clip, top, colors)) mediaDrawn++;
      ctx.globalAlpha = 1;
      clipsDrawn++;
    }
    if (row.locked) {
      ctx.globalAlpha = LOCKED_HATCH_ALPHA;
      paintHatch(ctx, 0, width, top, row.height, theme.textFaint);
      ctx.globalAlpha = 1;
    }
    paintTransitions(ctx, input, row, top, t0, t1);
    if (row.lanes.length > 0) paintTurnLanes(ctx, input, row, scrollTop, t0, t1, colors);
  });
  if (input.diff) paintDiff(ctx, input, input.diff);
  if (input.drag) paintDrag(ctx, input, input.drag);
  const marks = selectionMarks(input);
  for (const mark of marks) {
    ctx.fillStyle = withAlpha(theme.accent, RANGE_ALPHA);
    ctx.fillRect(mark.x, layout.head, mark.w, height - layout.head);
  }
  ctx.restore();

  paintRuler(ctx, input);
  if (layout.grid) paintGridTicks(ctx, input, t0, t1);
  if (layout.markers.length > 0) paintMarkers(ctx, input);
  if (layout.scenes.length > 0) paintScenes(ctx, input);
  for (const mark of marks) {
    ctx.fillStyle = theme.accent;
    ctx.fillRect(mark.x, RULER_HEIGHT - RANGE_BAR, mark.w, RANGE_BAR);
  }
  paintPlayhead(ctx, input);
  return { clipsDrawn, mediaDrawn };
}

interface Palette {
  laneAlt: string;
  kind: Record<"video" | "audio", { fill: string; edge: string; full: string; hatch: string }>;
  /** Per angle colour slot: stripe fill and full colour. */
  angles: { fill: string; full: string }[];
  dangerFill: string;
}

const palettes = new WeakMap<TimelineTheme, Palette>();

/** Alpha variants of the theme, built once per theme instead of per clip per frame. */
function palette(theme: TimelineTheme): Palette {
  let cached = palettes.get(theme);
  if (!cached) {
    const kind = (color: string) => ({
      fill: withAlpha(color, 0.2),
      edge: withAlpha(color, 0.55),
      full: color,
      hatch: withAlpha(color, 0.14),
    });
    cached = {
      laneAlt: "rgba(255, 255, 255, 0.012)",
      kind: { video: kind(theme.video), audio: kind(theme.audio) },
      angles: theme.angles.map((color) => ({ fill: withAlpha(color, 0.32), full: color })),
      dangerFill: withAlpha(theme.danger, 0.16),
    };
    palettes.set(theme, cached);
  }
  return cached;
}

/** `#rrggbb` plus alpha as `rgba()`; other notations pass through opaque. */
function withAlpha(color: string, alpha: number): string {
  const hex = /^#([0-9a-f]{6})$/i.exec(color.trim())?.[1];
  if (!hex) return color;
  const channel = (at: number) => parseInt(hex.slice(at, at + 2), 16);
  return `rgba(${channel(0)}, ${channel(2)}, ${channel(4)}, ${alpha})`;
}

/**
 * The turn lanes of a program row: each angle's turns in its colour, what a person painted marked on them (spoken
 * stretches framed and topped in the text colour, silenced ones hatched), and a stroke in progress.
 */
function paintTurnLanes<Img>(ctx: Paint2D<Img>, input: PaintInput<Img>, row: TrackRow, scrollTop: number, t0: number, t1: number, colors: Palette): void {
  const { pxPerSecond, scrollLeft, width } = input.viewport;
  const { theme } = input;
  const x = (time: number) => time * pxPerSecond - scrollLeft;
  const visible = (spans: readonly Span[]) => spans.filter((span) => span.end > t0 && span.start < t1);
  for (const lane of row.lanes) {
    const top = lane.top - scrollTop;
    const y = top + TURN_INSET_Y;
    const h = lane.height - 2 * TURN_INSET_Y;
    const color = colors.angles[lane.angle.color % colors.angles.length]!;
    ctx.fillStyle = theme.lineSoft;
    ctx.fillRect(0, top, width, 1);
    for (const span of visible(lane.marks.turns)) {
      const left = Math.max(x(span.start), -2);
      const right = Math.min(Math.max(x(span.end), left + 1), width + 2);
      ctx.fillStyle = color.full;
      ctx.globalAlpha = TURN_ALPHA;
      ctx.fillRect(left, y, right - left, h);
      ctx.globalAlpha = 1;
    }
    for (const span of visible(lane.marks.silenced)) {
      const left = Math.max(x(span.start), -2);
      const right = Math.min(Math.max(x(span.end), left + 1), width + 2);
      ctx.save();
      ctx.beginPath();
      ctx.rect(left, y, right - left, h);
      ctx.clip();
      paintHatch(ctx, left, right, y, h, theme.danger);
      ctx.restore();
      ctx.strokeStyle = theme.danger;
      ctx.lineWidth = 1;
      ctx.strokeRect(left + 0.5, y + 0.5, Math.max(0, right - left - 1), h - 1);
    }
    for (const span of visible(lane.marks.spoken)) {
      const left = Math.max(x(span.start), -2);
      const right = Math.min(Math.max(x(span.end), left + 1), width + 2);
      ctx.strokeStyle = theme.text;
      ctx.lineWidth = 1;
      ctx.strokeRect(left + 0.5, y + 0.5, Math.max(0, right - left - 1), h - 1);
      ctx.fillStyle = theme.text;
      ctx.fillRect(left, y, right - left, 2);
    }
    const stroke = input.stroke;
    if (stroke && stroke.row === row.id && stroke.angle === lane.angle.id) {
      const [from, to] = stroke.from <= stroke.to ? [stroke.from, stroke.to] : [stroke.to, stroke.from];
      ctx.fillStyle = stroke.mode === "silent" ? theme.danger : stroke.mode === "measured" ? theme.textMuted : theme.accent;
      ctx.globalAlpha = STROKE_ALPHA;
      ctx.fillRect(x(from), top + 1, Math.max(1, x(to) - x(from)), lane.height - 1);
      ctx.globalAlpha = 1;
    }
  }
}

/** Returns true when derived media (thumbnails, waveform) was drawn. */
function paintClip<Img>(ctx: Paint2D<Img>, input: PaintInput<Img>, row: TrackRow, clip: ClipBox, top: number, colors: Palette): boolean {
  const { pxPerSecond, scrollLeft, width } = input.viewport;
  const theme = input.theme;
  const kind = colors.kind[row.kind === "audio" ? "audio" : "video"];
  // Half-pixel gap on each side keeps back-to-back clips apart.
  const x0 = clip.start * pxPerSecond - scrollLeft + 0.5;
  const x1 = clip.end * pxPerSecond - scrollLeft - 0.5;
  // Off-screen parts are cut: huge coordinates at deep zoom are slow and imprecise.
  const left = Math.max(x0, -2);
  const right = Math.min(Math.max(x1, x0 + 1), width + 2);
  const y = top + CLIP_INSET_Y;
  const h = row.height - 2 * CLIP_INSET_Y;
  const w = right - left;

  ctx.fillStyle = clip.problem ? colors.dangerFill : kind.fill;
  ctx.fillRect(left, y, w, h);
  if (clip.shot) paintShot(ctx, clip.shot, left, w, y, h, colors);

  ctx.save();
  ctx.beginPath();
  ctx.rect(left, y, w, h);
  ctx.clip();
  let media = false;
  if (clip.asset && row.kind === "video") media = paintThumbnails(ctx, input, clip, x0, left, right, y, h);
  if (clip.asset && row.kind === "audio") media = paintWaveform(ctx, input, clip, left, right, y, h, clip.muted || row.muted ? theme.textFaint : kind.edge);
  // A generated clip is hatched until its render is ready (#746): rendering, ready and failed no longer look alike.
  if ((clip.kind === "generated" && clip.render !== "ready") || clip.problem) paintHatch(ctx, left, right, y, h, clip.problem || clip.render === "failed" ? colors.dangerFill : kind.hatch);
  // A muted clip is shaded over its whole body (#757): the label badge alone was easy to miss.
  if (clip.muted) {
    ctx.fillStyle = withAlpha(theme.lane, MUTED_ALPHA);
    ctx.fillRect(left, y, w, h);
  }
  if (!clip.muted && clip.keys.gain && clip.keys.gain.length > 0) paintGainCurve(ctx, input, clip, left, right, y, h);
  ctx.restore();

  if (clip.kind === "timeline" && w > 6) {
    // Nested timeline: an inner frame reads as "a stack of clips".
    ctx.strokeStyle = kind.edge;
    ctx.lineWidth = 1;
    ctx.strokeRect(left + 2.5, y + 4.5, Math.max(0, w - 5), h - 7);
  }
  // Tally strip along the top in the track color (a shot's stripes carry their own), then the outline.
  if (!clip.shot) {
    ctx.fillStyle = clip.problem ? theme.danger : kind.full;
    ctx.fillRect(left, y, w, 2);
  }
  ctx.strokeStyle = clip.problem ? theme.danger : kind.edge;
  ctx.lineWidth = 1;
  if (clip.problem) ctx.setLineDash([3, 2]);
  ctx.strokeRect(left + 0.5, y + 0.5, Math.max(0, w - 1), h - 1);
  if (clip.problem) ctx.setLineDash([]);
  if (input.selected?.has(clip.id)) {
    // Selected: a 2 px accent frame inside the clip, over the outline, so neighbours stay apart.
    ctx.strokeStyle = theme.accent;
    ctx.lineWidth = 2;
    ctx.strokeRect(left + 1, y + 1, Math.max(0, w - 2), h - 2);
  }

  if (clip.shot?.doubtful && w > DOUBT_MARK * 2) {
    // Doubtful director's shot: a corner flag, so a run of them reads at a glance.
    ctx.fillStyle = theme.danger;
    ctx.beginPath();
    ctx.moveTo(left + w - DOUBT_MARK, y);
    ctx.lineTo(left + w, y);
    ctx.lineTo(left + w, y + DOUBT_MARK);
    ctx.closePath();
    ctx.fill();
  }

  const formatMark = input.formats !== undefined && w > FORMAT_MARK.width * 3 && markedFormats(clip, input.formats).length > 0;
  if (formatMark) paintFormatMark(ctx, left + w, y, theme);
  if (w >= MIN_LABEL_WIDTH) paintLabel(ctx, clip, left, w, y, theme, formatMark ? FORMAT_MARK.width + FORMAT_MARK.inset : 0);
  paintKeys(ctx, input, clip, left, right, y + h - KEY_RADIUS - 3);
  return media;
}

/** Size of the format-override mark, px: a portrait frame, as a 9:16 canvas reads. */
const FORMAT_MARK = { width: 6, height: 9, inset: 4 };

/** A clip with a per-format override (ADR 0027): a small frame in its top-right corner, under the tally strip. */
function paintFormatMark<Img>(ctx: Paint2D<Img>, right: number, y: number, theme: TimelineTheme): void {
  const x = Math.round(right - FORMAT_MARK.inset - FORMAT_MARK.width) + 0.5;
  const top = Math.round(y + FORMAT_MARK.inset) + 0.5;
  ctx.fillStyle = theme.lane;
  ctx.fillRect(x - 1, top - 1, FORMAT_MARK.width + 2, FORMAT_MARK.height + 2);
  ctx.strokeStyle = theme.text;
  ctx.lineWidth = 1;
  ctx.strokeRect(x, top, FORMAT_MARK.width, FORMAT_MARK.height);
}

/** How much a muted clip is shaded with the lane colour, 0..1. */
const MUTED_ALPHA = 0.55;
/** Loudest gain the curve draws, dB: its top edge. Quieter than {@link GAIN_FLOOR_DB} sits on the bottom edge. */
const GAIN_CEIL_DB = 12;
const GAIN_FLOOR_DB = -40;
/** Spacing of the curve's samples, px. */
const GAIN_STEP_PX = 3;

/** Height of a gain in dB inside a clip of height `h`, from its top: 0 dB a quarter down, louder above, quieter below. */
export function gainY(db: number, h: number): number {
  const clamped = Math.min(GAIN_CEIL_DB, Math.max(GAIN_FLOOR_DB, db));
  return ((GAIN_CEIL_DB - clamped) / (GAIN_CEIL_DB - GAIN_FLOOR_DB)) * h;
}

/**
 * The volume a clip's gain keys play, as a line across it (#757): the keys were only diamonds, so a duck or a fade
 * made with keys did not read as a volume change. Between keys it follows the shared evaluator `keyedValueAt`.
 */
function paintGainCurve<Img>(ctx: Paint2D<Img>, input: PaintInput<Img>, clip: ClipBox, left: number, right: number, y: number, h: number): void {
  const { pxPerSecond, scrollLeft } = input.viewport;
  const keys = clip.keys.gain ?? [];
  ctx.beginPath();
  for (let x = left; x <= right + GAIN_STEP_PX; x += GAIN_STEP_PX) {
    const at = Math.min(x, right);
    const db = keyedValueAt(keys, clipClock(clip, (at + scrollLeft) / pxPerSecond)) ?? clip.gain;
    const cy = y + gainY(db, h);
    if (x === left) ctx.moveTo(at, cy);
    else ctx.lineTo(at, cy);
  }
  ctx.strokeStyle = input.theme.accent;
  ctx.lineWidth = 1.5;
  ctx.stroke();
}

/** Diamonds at the times a clip's properties have keys, along its bottom edge. */
function paintKeys<Img>(ctx: Paint2D<Img>, input: PaintInput<Img>, clip: ClipBox, left: number, right: number, cy: number): void {
  const { pxPerSecond, scrollLeft } = input.viewport;
  for (const time of keyTimes(clip)) {
    const cx = time * pxPerSecond - scrollLeft;
    if (cx < left - KEY_RADIUS || cx > right + KEY_RADIUS) continue;
    ctx.beginPath();
    ctx.moveTo(cx, cy - KEY_RADIUS);
    ctx.lineTo(cx + KEY_RADIUS, cy);
    ctx.lineTo(cx, cy + KEY_RADIUS);
    ctx.lineTo(cx - KEY_RADIUS, cy);
    ctx.closePath();
    ctx.fillStyle = input.theme.text;
    ctx.fill();
    ctx.strokeStyle = input.theme.lane;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
}

/**
 * The transitions of a row's clips at their effective lengths, over the clips: a dissolve as a crossed band
 * straddling the cut (a shaped one as a band with its kind's sign, {@link shapeSign}), a fade as a shaded wedge inside
 * its clip (dark at the edge, clear toward the middle), a dip cut as a shaded strip ending in a line at the cut.
 */
function paintTransitions<Img>(ctx: Paint2D<Img>, input: PaintInput<Img>, row: TrackRow, top: number, t0: number, t1: number): void {
  const { pxPerSecond, scrollLeft, width } = input.viewport;
  const y = top + CLIP_INSET_Y;
  const h = row.height - 2 * CLIP_INSET_Y;
  for (const clip of visibleClips(row.clips, t0, t1)) {
    for (const mark of clip.marks) {
      const x0 = mark.from * pxPerSecond - scrollLeft;
      const x1 = Math.max(mark.to * pxPerSecond - scrollLeft, x0 + 2);
      if (x1 < 0 || x0 > width) continue;
      ctx.beginPath();
      if (mark.kind === "dissolve") {
        ctx.rect(x0, y, x1 - x0, h);
        ctx.fillStyle = withAlpha(input.theme.text, DISSOLVE_ALPHA);
        ctx.fill();
        ctx.beginPath();
        if (mark.shape) {
          shapeSign(ctx, mark.shape, x0, y, x1 - x0, h);
        } else {
          ctx.moveTo(x0, y + h);
          ctx.lineTo(x1, y);
          ctx.moveTo(x0, y);
          ctx.lineTo(x1, y + h);
        }
      } else if (mark.kind === "dip-cut") {
        ctx.rect(x0, y, x1 - x0, h);
        ctx.fillStyle = FADE_SHADE;
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(x1, y);
        ctx.lineTo(x1, y + h);
      } else {
        const fadeIn = mark.side === "in";
        ctx.moveTo(fadeIn ? x0 : x1, y);
        ctx.lineTo(fadeIn ? x0 : x1, y + h);
        ctx.lineTo(fadeIn ? x1 : x0, y);
        ctx.closePath();
        ctx.fillStyle = FADE_SHADE;
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(x0, fadeIn ? y + h : y);
        ctx.lineTo(x1, fadeIn ? y : y + h);
      }
      ctx.strokeStyle = withAlpha(input.theme.text, MARK_LINE_ALPHA);
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }
}

/**
 * The sign of a shaped dissolve's kind (ADR 0030) inside its band at `x`, `y` (`w` x `h` px), as a path to stroke: a
 * wipe is its straight edge with an arrowhead the way it travels, a push two arrowheads, an iris a diamond around the
 * point it opens from, a zoom a square inside a larger one around its origin's centre, slats three parallel edges
 * with an arrowhead, a grid a hash. Signs fit the smaller side of the band, so a short band still reads.
 */
function shapeSign<Img>(ctx: Paint2D<Img>, shape: TransitionShape, x: number, y: number, w: number, h: number): void {
  const size = Math.max(2, Math.min(w, h) / 2 - 2);
  if (shape.kind === "iris") {
    const [ox, oy] = irisCentre(shape);
    const cx = x + w * ox;
    const cy = y + h * oy;
    ctx.moveTo(cx, cy - size);
    ctx.lineTo(cx + size, cy);
    ctx.lineTo(cx, cy + size);
    ctx.lineTo(cx - size, cy);
    ctx.closePath();
    return;
  }
  if (shape.kind === "zoom") {
    const [x0, y0, x1, y1] = shapeOrigin(shape);
    const cx = x + (w * (x0 + x1)) / 2;
    const cy = y + (h * (y0 + y1)) / 2;
    for (const half of [size, size / 2]) {
      ctx.moveTo(cx - half, cy - half);
      ctx.lineTo(cx + half, cy - half);
      ctx.lineTo(cx + half, cy + half);
      ctx.lineTo(cx - half, cy + half);
      ctx.closePath();
    }
    return;
  }
  if (shape.kind === "grid") {
    const third = size / 3;
    for (const at of [-third, third]) {
      ctx.moveTo(x + w / 2 + at, y + h / 2 - size);
      ctx.lineTo(x + w / 2 + at, y + h / 2 + size);
      ctx.moveTo(x + w / 2 - size, y + h / 2 + at);
      ctx.lineTo(x + w / 2 + size, y + h / 2 + at);
    }
    return;
  }
  const [ux, uy] = shapeStep(shape);
  const cx = x + w / 2;
  const cy = y + h / 2;
  /** An arrowhead pointing the way the shape travels, its tip `ahead` px past the centre. */
  const head = (ahead: number) => {
    const tipX = cx + ux * ahead;
    const tipY = cy + uy * ahead;
    const back = size / 2;
    ctx.moveTo(tipX - ux * back - uy * back, tipY - uy * back - ux * back);
    ctx.lineTo(tipX, tipY);
    ctx.lineTo(tipX - ux * back + uy * back, tipY - uy * back + ux * back);
  };
  if (shape.kind === "push") {
    head(size / 2);
    head(0);
    return;
  }
  // A wipe: its edge across the band, the arrowhead on the side it moves to; slats: three edges side by side.
  const edges = shape.kind === "slats" ? [-size / 2, 0, size / 2] : [0];
  for (const at of edges) {
    if (ux !== 0) {
      ctx.moveTo(cx + at, y);
      ctx.lineTo(cx + at, y + h);
    } else {
      ctx.moveTo(x, cy + at);
      ctx.lineTo(x + w, cy + at);
    }
  }
  head(size);
}

/**
 * A shot's angles as horizontal stripes in their colours, top to bottom in
 * layout order (a solo shot is one colour), each with a full-colour edge on top.
 */
function paintShot<Img>(ctx: Paint2D<Img>, shot: ShotBox, left: number, w: number, y: number, h: number, colors: Palette): void {
  const count = Math.max(1, shot.angles.length);
  shot.angles.forEach((angle, index) => {
    const color = colors.angles[angle.color % colors.angles.length]!;
    const top = y + Math.round((h * index) / count);
    const bottom = y + Math.round((h * (index + 1)) / count);
    ctx.fillStyle = color.fill;
    ctx.fillRect(left, top, w, bottom - top);
    ctx.fillStyle = color.full;
    ctx.fillRect(left, top, w, index === 0 ? 2 : 1);
  });
}

/** History diff marks, over the clips; see {@link PaintInput.diff}. */
function paintDiff<Img>(ctx: Paint2D<Img>, input: PaintInput<Img>, diff: readonly ClipDiff[]): void {
  const { theme } = input;
  const color: Record<ClipDiff["change"], string> = {
    added: theme.diffAdded,
    removed: theme.danger,
    moved: theme.diffMoved,
    changed: theme.diffChanged,
  };
  for (const mark of diff) {
    const tint = color[mark.change];
    const { before, after } = mark;
    const moved = before && after && (before.track !== after.track || before.start !== after.start || before.end !== after.end);
    if (before && (mark.change === "removed" || moved)) {
      const box = diffBox(input, before);
      if (box) {
        ctx.fillStyle = withAlpha(tint, mark.change === "removed" ? 0.14 : 0.08);
        ctx.fillRect(box.left, box.y, box.w, box.h);
        if (mark.change === "removed") paintHatch(ctx, box.left, box.left + box.w, box.y, box.h, withAlpha(tint, 0.22));
        ctx.setLineDash([4, 3]);
        ctx.strokeStyle = tint;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(box.left + 0.5, box.y + 0.5, Math.max(0, box.w - 1), box.h - 1);
        ctx.setLineDash([]);
        if (mark.change === "removed") paintDiffTag(ctx, input, box, DIFF_GLYPHS.removed, tint);
      }
    }
    if (after) {
      const box = diffBox(input, after);
      if (!box) continue;
      if (mark.change === "added") {
        ctx.fillStyle = withAlpha(tint, 0.12);
        ctx.fillRect(box.left, box.y, box.w, box.h);
      }
      ctx.strokeStyle = tint;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(box.left + 0.5, box.y + 0.5, Math.max(0, box.w - 1), box.h - 1);
      paintDiffTag(ctx, input, box, DIFF_GLYPHS[mark.change], tint);
    }
  }
}

/** Clip-sized box of a diff place in view coordinates; null when its track is not shown. */
function diffBox<Img>(
  input: PaintInput<Img>,
  place: NonNullable<ClipDiff["before"]>,
): { left: number; y: number; w: number; h: number } | null {
  const row = input.layout.rows.find((candidate) => candidate.id === place.track);
  if (!row || row.kind === "subtitles") return null;
  const { pxPerSecond, scrollLeft, scrollTop, width } = input.viewport;
  const end = place.end ?? place.start + DIFF_UNKNOWN_LENGTH_S;
  const x0 = place.start * pxPerSecond - scrollLeft + 0.5;
  const x1 = end * pxPerSecond - scrollLeft - 0.5;
  const left = Math.max(x0, -2);
  const right = Math.min(Math.max(x1, x0 + 1), width + 2);
  return { left, y: row.top - scrollTop + CLIP_INSET_Y, w: right - left, h: row.height - 2 * CLIP_INSET_Y };
}

/** Small filled tag in the box's bottom-right corner with the change's glyph. */
function paintDiffTag<Img>(
  ctx: Paint2D<Img>,
  input: PaintInput<Img>,
  box: { left: number; y: number; w: number; h: number },
  glyph: string,
  color: string,
): void {
  const size = 12;
  if (box.w < size + 4) return;
  const x = box.left + box.w - size - 2;
  const y = box.y + box.h - size - 2;
  ctx.fillStyle = color;
  ctx.fillRect(x, y, size, size);
  ctx.font = `700 10px ${input.theme.fontUi}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "center";
  ctx.fillStyle = input.theme.lane;
  ctx.fillText(glyph, x + size / 2, y + size / 2 + 0.5);
}

/** Ghost of a drag: a clip-sized frame on each landing lane, and the snap guide it sits on. */
function paintDrag<Img>(ctx: Paint2D<Img>, input: PaintInput<Img>, drag: DragGhost): void {
  const { layout, theme } = input;
  const { pxPerSecond, scrollLeft, scrollTop, width, height } = input.viewport;
  for (const ghost of [drag, ...(drag.others ?? [])]) {
    const row = layout.rows.find((candidate) => candidate.id === ghost.row);
    if (!row) continue;
    const x0 = ghost.start * pxPerSecond - scrollLeft + 0.5;
    const x1 = ghost.end * pxPerSecond - scrollLeft - 0.5;
    const left = Math.max(x0, -2);
    const right = Math.min(Math.max(x1, x0 + 1), width + 2);
    const y = row.top - scrollTop + CLIP_INSET_Y;
    const h = row.height - 2 * CLIP_INSET_Y;
    const color = drag.blocked ? theme.danger : theme.accent;
    ctx.fillStyle = withAlpha(color, 0.16);
    ctx.fillRect(left, y, right - left, h);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(left + 0.5, y + 0.5, Math.max(0, right - left - 1), h - 1);
  }
  if (drag.guide !== null) {
    ctx.fillStyle = theme.accent;
    ctx.fillRect(Math.round(drag.guide * pxPerSecond - scrollLeft), layout.head, 1, height - layout.head);
  }
}

/** Name, then length (or why it is unknown) while it fits; sticks to the left edge of the view. */
function paintLabel<Img>(ctx: Paint2D<Img>, clip: ClipBox, left: number, w: number, y: number, theme: TimelineTheme, reserve: number): void {
  const textX = Math.max(left, 0) + 6;
  // `reserve`: px kept free at the right end for a corner mark.
  const room = left + w - textX - 4 - reserve;
  if (room <= 8) return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(textX, y, room, 20);
  ctx.clip();
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.font = `600 11px ${theme.fontUi}`;
  ctx.fillStyle = theme.text;
  ctx.fillText(clip.name, textX, y + 11);
  const nameWidth = ctx.measureText(clip.name).width;
  const detail = clip.problem ? t.timeline.lengthUnknownShort : [formatDuration(clip.end - clip.start), ...clipBadges(clip)].join(", ");
  ctx.font = `10px ${theme.fontMono}`;
  if (nameWidth + 8 + ctx.measureText(detail).width <= room) {
    ctx.fillStyle = clip.problem ? theme.danger : theme.textMuted;
    ctx.fillText(detail, textX + nameWidth + 8, y + 11);
  }
  ctx.restore();
}

/** Filmstrip: tiles anchored at the clip start, each showing the source time at its left edge. */
function paintThumbnails<Img>(
  ctx: Paint2D<Img>,
  input: PaintInput<Img>,
  clip: ClipBox,
  x0: number,
  left: number,
  right: number,
  y: number,
  h: number,
): boolean {
  const strip = input.media.thumbnails(clip.asset!);
  if (!strip || strip.count === 0) return false;
  let drawn = false;
  const tile = h * strip.aspect;
  const { pxPerSecond } = input.viewport;
  ctx.save();
  ctx.globalAlpha = 0.5;
  for (let k = Math.max(0, Math.floor((left - x0) / tile)); x0 + k * tile < right; k++) {
    const source = clip.in + ((k * tile) / pxPerSecond) * clip.speed;
    const index = strip.interval > 0 ? Math.min(strip.count, Math.floor(source / strip.interval + 1e-6) + 1) : 1;
    const image = strip.image(index);
    if (!image) continue;
    ctx.drawImage(image, x0 + k * tile, y, tile, h);
    drawn = true;
  }
  ctx.restore();
  return drawn;
}

/** Non-default audio and transform settings, short, for the clip label. */
export function clipBadges(clip: ClipBox): string[] {
  const badges: string[] = [];
  if (clip.muted) badges.push(t.timeline.muted);
  else if (clip.ducked) badges.push(t.timeline.ducked);
  else if (clip.gain !== 0) badges.push(`${clip.gain > 0 ? "+" : ""}${Number(clip.gain.toFixed(1))} dB`);
  const tr = clip.transform;
  if (tr && (tr.x !== 0 || tr.y !== 0 || tr.scale !== 1)) badges.push(`${Math.round(tr.scale * 100)}%`);
  if (clip.cut && clip.cut.rotation !== 0) badges.push(`${Math.round(clip.cut.rotation)}°`);
  if (tr && tr.opacity !== 1) badges.push(t.timeline.opacity(Math.round(tr.opacity * 100)));
  if (clip.shot?.doubtful && clip.shot.confidence !== null) badges.push(t.timeline.doubtful(Math.round(clip.shot.confidence * 100)));
  return badges;
}

/**
 * One bar per pixel column: min/max of the peaks under it, mirrored around
 * the middle, scaled by the clip's gain (what the mix hears); a muted clip
 * shows a flat line.
 */
function paintWaveform<Img>(
  ctx: Paint2D<Img>,
  input: PaintInput<Img>,
  clip: ClipBox,
  left: number,
  right: number,
  y: number,
  h: number,
  color: string,
): boolean {
  const wave = input.media.waveform(clip.asset!);
  if (!wave || wave.peaks.length === 0) return false;
  const { pxPerSecond, scrollLeft } = input.viewport;
  const mid = y + 2 + (h - 2) / 2;
  const scale = clip.muted ? 0 : (((h - 6) / 2 / 128) * 10 ** (clip.gain / 20));
  const sourceAt = (x: number) => clip.in + ((x + scrollLeft) / pxPerSecond - clip.start) * clip.speed;
  const last = wave.peaks.length - 1;
  ctx.fillStyle = color;
  for (let x = Math.floor(left); x < right; x++) {
    const from = Math.max(0, Math.floor(sourceAt(x) * wave.peaksPerSecond));
    if (from > last) break;
    const to = Math.min(last, Math.max(from, Math.ceil(sourceAt(x + 1) * wave.peaksPerSecond) - 1));
    let low = 0;
    let high = 0;
    for (let i = from; i <= to; i++) {
      const peak = wave.peaks[i]!;
      if (peak[0] < low) low = peak[0];
      if (peak[1] > high) high = peak[1];
    }
    const top = mid - high * scale;
    ctx.fillRect(x, top, 1, Math.max(1, (high - low) * scale));
  }
  return true;
}

/** Diagonal hatch: rendered-by-plugin clips, and clips whose length is unknown. */
function paintHatch<Img>(ctx: Paint2D<Img>, left: number, right: number, y: number, h: number, color: string): void {
  const step = 7;
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.beginPath();
  for (let x = Math.floor(left / step) * step - h; x < right; x += step) {
    ctx.moveTo(x, y + h);
    ctx.lineTo(x + h, y);
  }
  ctx.stroke();
}

/** Cues of a subtitle lane as blocks with their words, or a hint when it has none. Returns the cues drawn. */
function paintSubtitleLane<Img>(ctx: Paint2D<Img>, input: PaintInput<Img>, row: TrackRow, top: number, t0: number, t1: number): number {
  const { theme } = input;
  const { pxPerSecond, scrollLeft, width } = input.viewport;
  const cues = input.subtitles?.get(row.id) ?? [];
  ctx.font = `11px ${theme.fontUi}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  if (cues.length === 0) {
    ctx.fillStyle = theme.textFaint;
    ctx.fillText(t.timeline.wordsShowHere(row.followsLabel ?? t.timeline.followedTrack), 8, top + row.height / 2);
    return 0;
  }
  const y = top + CLIP_INSET_Y;
  const h = row.height - 2 * CLIP_INSET_Y;
  const selected = input.selectedTrack === row.id;
  let drawn = 0;
  for (const cue of cues) {
    if (cue.end < t0 || cue.start > t1) continue;
    drawn++;
    const x0 = cue.start * pxPerSecond - scrollLeft + 0.5;
    const x1 = cue.end * pxPerSecond - scrollLeft - 0.5;
    const left = Math.max(x0, -2);
    const right = Math.min(Math.max(x1, x0 + 1), width + 2);
    const w = right - left;
    ctx.fillStyle = withAlpha(theme.subtitles, 0.2);
    ctx.fillRect(left, y, w, h);
    ctx.strokeStyle = selected ? theme.accent : withAlpha(theme.subtitles, 0.55);
    ctx.lineWidth = selected ? 2 : 1;
    ctx.strokeRect(left + (selected ? 1 : 0.5), y + (selected ? 1 : 0.5), Math.max(0, w - (selected ? 2 : 1)), h - (selected ? 2 : 1));
    if (w < MIN_LABEL_WIDTH / 2) continue;
    ctx.save();
    ctx.beginPath();
    ctx.rect(left + 3, y, Math.max(0, w - 6), h);
    ctx.clip();
    ctx.fillStyle = theme.text;
    ctx.fillText(cue.text, Math.max(left, 0) + 4, y + h / 2);
    ctx.restore();
  }
  return drawn;
}

function paintRuler<Img>(ctx: Paint2D<Img>, input: PaintInput<Img>): void {
  const { theme, viewport, fps } = input;
  const { width } = viewport;
  ctx.fillStyle = theme.ruler;
  ctx.fillRect(0, 0, width, RULER_HEIGHT);
  ctx.fillStyle = theme.lineSoft;
  ctx.fillRect(0, RULER_HEIGHT - 1, width, 1);
  const ticks = rulerTicks(viewport, fps);
  ctx.fillStyle = theme.line;
  for (const x of ticks.minor) ctx.fillRect(Math.round(x), RULER_HEIGHT - 5, 1, 4);
  ctx.font = `10px ${theme.fontMono}`;
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  for (const tick of ticks.major) {
    const x = Math.round(tick.x);
    ctx.fillStyle = theme.line;
    ctx.fillRect(x, 0, 1, RULER_HEIGHT - 1);
    ctx.fillStyle = theme.textFaint;
    ctx.fillText(tick.label, x + 4, 4);
  }
}

/** Closest two beats (or bars) are drawn, px; a denser level is left out so a zoomed-out grid stays a grid, not a wash. */
const GRID_MIN_SPACING_PX = 6;
/** Opacity of a beat's and of a bar's line across the lanes: bars stronger (ADR 0029). */
const BEAT_LINE_ALPHA = 0.07;
const BAR_LINE_ALPHA = 0.2;
/** Height of a beat's and of a bar's tick at the bottom of the ruler, px. */
const BEAT_TICK = 3;
const BAR_TICK = 8;

/**
 * What the beat grid draws at this zoom: the beats and bars in view, each level only while its marks are at least
 * {@link GRID_MIN_SPACING_PX} apart (bars still show when the beats are too dense).
 */
function visibleGrid<Img>(input: PaintInput<Img>, t0: number, t1: number): { beats: number[]; bars: number[] } {
  const grid = input.layout.grid!;
  const { pxPerSecond } = input.viewport;
  const within = (times: readonly number[]) => {
    const out: number[] = [];
    for (let index = lowerBound(times, (at) => at >= t0 - 1 / pxPerSecond); index < times.length && times[index]! <= t1 + 1 / pxPerSecond; index++) out.push(times[index]!);
    return out;
  };
  const beatPx = (60 / grid.bpm) * pxPerSecond;
  const barPx = beatPx * grid.meter;
  const bars = barPx >= GRID_MIN_SPACING_PX ? within(grid.bars) : [];
  // A bar start is drawn as a bar, not also as a beat.
  const isBar = new Set(bars);
  const beats = beatPx >= GRID_MIN_SPACING_PX ? within(grid.beats).filter((time) => !isBar.has(time)) : [];
  return { beats, bars };
}

/** The beat grid across the lanes (ADR 0029): a faint line per beat and a stronger one per bar, under the clips. */
function paintGridLines<Img>(ctx: Paint2D<Img>, input: PaintInput<Img>, t0: number, t1: number): void {
  const { layout, theme, viewport } = input;
  const { pxPerSecond, scrollLeft, height } = viewport;
  const { beats, bars } = visibleGrid(input, t0, t1);
  ctx.fillStyle = theme.textMuted;
  for (const [times, alpha] of [[beats, BEAT_LINE_ALPHA], [bars, BAR_LINE_ALPHA]] as const) {
    ctx.globalAlpha = alpha;
    for (const time of times) ctx.fillRect(Math.round(time * pxPerSecond - scrollLeft), layout.head, 1, height - layout.head);
  }
  ctx.globalAlpha = 1;
}

/** Ticks on the bottom edge of the ruler: short for a beat, tall for the start of a bar. */
function paintGridTicks<Img>(ctx: Paint2D<Img>, input: PaintInput<Img>, t0: number, t1: number): void {
  const { theme, viewport } = input;
  const { pxPerSecond, scrollLeft } = viewport;
  const { beats, bars } = visibleGrid(input, t0, t1);
  ctx.fillStyle = theme.accent;
  ctx.globalAlpha = 0.55;
  for (const time of beats) ctx.fillRect(Math.round(time * pxPerSecond - scrollLeft), RULER_HEIGHT - 1 - BEAT_TICK, 1, BEAT_TICK);
  ctx.globalAlpha = 1;
  for (const time of bars) ctx.fillRect(Math.round(time * pxPerSecond - scrollLeft), RULER_HEIGHT - 1 - BAR_TICK, 1, BAR_TICK);
}

/** Opacity of a marker's line across the lanes: a guide for the eye, under clips' outlines in weight. */
const MARKER_LINE_ALPHA = 0.45;
/** Width of a marker's flag on the marker lane, px. */
const MARKER_FLAG = 7;

/**
 * The marker lane under the ruler (ADR 0029): a flag per marker in its colour with its label to the right (cut
 * where the next marker starts), and a faint line down the lanes so a drag can be aimed at it.
 */
function paintMarkers<Img>(ctx: Paint2D<Img>, input: PaintInput<Img>): void {
  const { layout, theme, viewport } = input;
  const { pxPerSecond, scrollLeft, width, height } = viewport;
  const top = RULER_HEIGHT;
  const h = layout.sceneTop - RULER_HEIGHT;
  ctx.fillStyle = theme.ruler;
  ctx.fillRect(0, top, width, h);
  ctx.fillStyle = theme.lineSoft;
  ctx.fillRect(0, layout.sceneTop - 1, width, 1);
  ctx.font = `10px ${theme.fontUi}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  const xs = layout.markers.map((marker) => Math.round(marker.at * pxPerSecond - scrollLeft));
  layout.markers.forEach((marker, index) => {
    const x = xs[index]!;
    const next = xs.slice(index + 1).find((other) => other > x) ?? Number.POSITIVE_INFINITY;
    if (x < -MARKER_FLAG && next < 0) return;
    if (x > width + MARKER_FLAG) return;
    const color = marker.color ? theme.markers[marker.color] : theme.accent;
    ctx.globalAlpha = MARKER_LINE_ALPHA;
    ctx.fillStyle = color;
    ctx.fillRect(x, layout.head, 1, height - layout.head);
    ctx.globalAlpha = 1;
    ctx.fillRect(x, top, 1, h - 1);
    ctx.beginPath();
    ctx.moveTo(x + 1, top + 2);
    ctx.lineTo(x + 1 + MARKER_FLAG, top + 2 + MARKER_FLAG / 2);
    ctx.lineTo(x + 1, top + 2 + MARKER_FLAG);
    ctx.closePath();
    ctx.fill();
    const textX = x + MARKER_FLAG + 4;
    const room = Math.min(next, width) - textX - 4;
    if (room <= 8) return;
    ctx.save();
    ctx.beginPath();
    ctx.rect(textX, top, room, h);
    ctx.clip();
    ctx.fillStyle = theme.text;
    ctx.fillText(marker.label, textX, top + h / 2);
    ctx.restore();
  });
}

/** Gap kept between neighbouring scene spans, px. */
const SCENE_GAP = 1;

/**
 * The scene band under the ruler (ADR 0015): a span per script scene with the
 * heading as label. A scene with a clip linked to it is filled; one without is
 * hollow (dashed), still waiting for its footage or composition. A `planned`
 * span (storyboard time range, no clip yet) has the longer dash.
 */
function paintScenes<Img>(ctx: Paint2D<Img>, input: PaintInput<Img>): void {
  const { layout, theme, viewport } = input;
  const { pxPerSecond, scrollLeft, width } = viewport;
  const top = layout.sceneTop;
  const h = layout.head - layout.sceneTop;
  ctx.fillStyle = theme.ruler;
  ctx.fillRect(0, top, width, h);
  ctx.fillStyle = theme.lineSoft;
  ctx.fillRect(0, layout.head - 1, width, 1);
  ctx.font = `10px ${theme.fontUi}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  const chosen = input.selectedScene;
  for (const scene of layout.scenes) {
    const x0 = scene.start * pxPerSecond - scrollLeft + SCENE_GAP / 2;
    const x1 = scene.end * pxPerSecond - scrollLeft - SCENE_GAP / 2;
    if (x1 < 0 || x0 > width) continue;
    const left = Math.max(x0, -2);
    const w = Math.max(1, Math.min(x1, width + 2) - left);
    const y = top + 2;
    const boxH = h - 5;
    const filled = scene.clips.length > 0;
    const selected = !!chosen && chosen.script === scene.script && chosen.slug === scene.slug;
    if (filled) {
      ctx.fillStyle = withAlpha(theme.video, 0.3);
      ctx.fillRect(left, y, w, boxH);
    }
    ctx.strokeStyle = selected ? theme.accent : filled ? withAlpha(theme.video, 0.7) : theme.textFaint;
    ctx.lineWidth = selected ? 2 : 1;
    if (!filled) ctx.setLineDash(scene.source === "planned" ? [6, 3] : [3, 2]);
    ctx.strokeRect(left + 0.5, y + 0.5, Math.max(0, w - 1), boxH - 1);
    if (!filled) ctx.setLineDash([]);
    const textX = Math.max(left, 0) + 5;
    const room = left + w - textX - 3;
    if (room <= 8) continue;
    ctx.save();
    ctx.beginPath();
    ctx.rect(textX, y, room, boxH);
    ctx.clip();
    ctx.fillStyle = filled ? theme.text : theme.textMuted;
    ctx.fillText(scene.title, textX, y + boxH / 2);
    ctx.restore();
  }
}

/** Visible px spans of the selection: each of {@link PaintInput.spans}, else {@link PaintInput.range}. */
function selectionMarks<Img>(input: PaintInput<Img>): { x: number; w: number }[] {
  const ranges = input.spans && input.spans.length > 0 ? input.spans : input.range ? [input.range] : [];
  const { pxPerSecond, scrollLeft, width } = input.viewport;
  const marks: { x: number; w: number }[] = [];
  for (const { from, to } of ranges) {
    const x0 = Math.max(0, Math.round(from * pxPerSecond - scrollLeft));
    const x1 = Math.min(width, Math.round(to * pxPerSecond - scrollLeft));
    if (x1 >= 0 && x0 <= width) marks.push({ x: x0, w: Math.max(1, x1 - x0) });
  }
  return marks;
}

function paintPlayhead<Img>(ctx: Paint2D<Img>, input: PaintInput<Img>): void {
  const { pxPerSecond, scrollLeft, width, height } = input.viewport;
  const x = Math.round(input.playhead * pxPerSecond - scrollLeft);
  if (x < -6 || x > width + 6) return;
  ctx.fillStyle = input.theme.accent;
  ctx.fillRect(x, 0, 1, height);
  ctx.beginPath();
  ctx.moveTo(x - 5, 0);
  ctx.lineTo(x + 6, 0);
  ctx.lineTo(x + 0.5, 7);
  ctx.closePath();
  ctx.fill();
}
