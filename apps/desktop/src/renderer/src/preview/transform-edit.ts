// Geometry of the preview's on-canvas transform handles. Pure: the panel forwards pointer positions, this says where
// a layer is and what placement a drag makes; boxes come from `layerRect` (shots: `shotLayers`), as the engine and
// export place layers.
import { IDENTITY_PLACEMENT, type PictureCut, type Placement, type Size, layerRect, turnedSize } from "@frameshell/schema/composite";
import type { TimelineEdit } from "../../../shared/api.js";
import { type Program, type VideoSpan, angleLayer, programAt, spanPlacement } from "./program.js";

/** A point or box in fractions of the frame: 0 = left/top edge, 1 = right/bottom edge. */
export interface FrameBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Where a clip's picture shows at a frame. */
export interface LayerBox {
  /** Layer index, 0 = base. */
  layer: number;
  size: Size;
  /** The clip's own placement, what its handles edit (keys, ADR 0018, may move it elsewhere at this frame). */
  placement: Placement;
  /** Where it shows at the frame, in fractions of the frame; may reach outside [0, 1]. With `cut`: its cropped box, upright. */
  box: FrameBox;
  /** Crop and turn of the picture; the turn is about {@link turnOrigin} of `box`. */
  cut?: PictureCut;
  /**
   * The picture covers a format's frame (ADR 0027) with no placement of its own: `placement` is the one that fills the
   * frame, and a drag stores all of it, since covering stops once the clip has a placement there.
   */
  covered?: true;
}

/**
 * Box of `clip` at program frame `frame`, the one its handles move; null when
 * it shows no movable picture then (gap, placeholder, other clip, media of
 * unknown size, a multicam shot: shots fill their tiles). A generated clip
 * whose render is not ready yet takes the project format, the size its
 * render will have, so it can be hit and moved while it renders. `output`:
 * the frame shown, a project format's (ADR 0027); default the project's.
 */
export function layerBox(program: Program, frame: number, clip: string, output: Size = program.resolution): LayerBox | null {
  for (let layer = program.layers.length - 1; layer >= 0; layer--) {
    const span = programAt(program, frame, layer);
    if (!span || span.clip !== clip || span.kind === "angle") continue;
    const found = spanBox(program, span, layer, frame, output);
    if (found) return found;
  }
  return null;
}

/**
 * Box to outline for `clip` at `frame` under `point` (fractions of the
 * frame): its topmost picture holding the point, for a shot the tile of the
 * angle there, else its topmost picture. Unlike {@link layerBox} it covers
 * shots, which have no handles but can be pointed at.
 */
export function pictureBox(program: Program, frame: number, clip: string, point: { x: number; y: number }): LayerBox | null {
  let fallback: LayerBox | null = null;
  for (let layer = program.layers.length - 1; layer >= 0; layer--) {
    const span = programAt(program, frame, layer);
    if (!span || span.clip !== clip) continue;
    const found = spanBox(program, span, layer, frame);
    if (!found) continue;
    if (holds(found, point, program.resolution)) return found;
    fallback ??= found;
  }
  return fallback;
}

/**
 * Where `span` (on `layer`) shows in an `output` frame; null for a placeholder or media of unknown size. A shot's
 * angle shows in its tile; a picture that covers a format's frame (`cover`, ADR 0027) fills it.
 */
function spanBox(program: Program, span: VideoSpan, layer: number, frame: number, output: Size = program.resolution): LayerBox | null {
  if (span.kind === "placeholder") return null;
  const { resolution } = program;
  if (span.kind === "angle") {
    const shown = angleLayer(span, output);
    if (!shown) return null;
    const { tile } = shown;
    const box = { left: tile.left / output.width, top: tile.top / output.height, width: tile.width / output.width, height: tile.height / output.height };
    return { layer, size: shown.source, placement: IDENTITY_PLACEMENT, box };
  }
  const size = span.size ?? (span.kind === "generated" ? resolution : null);
  if (!size) return null;
  if (span.kind !== "generated" && span.cover) {
    // Covering is the fitted picture scaled until it fills the frame: its handles start from that scale, rounded up
    // to 3 decimals so a stored placement still fills it (3.1605 rounded down leaves a pixel row bare).
    const fit = Math.min(output.width / size.width, output.height / size.height);
    const fill = Math.max(output.width / size.width, output.height / size.height);
    const placement = { ...span.placement, scale: Math.ceil(((span.placement.scale * fill) / fit) * 1000 - 1e-6) / 1000 };
    return { layer, size, placement, covered: true, box: frameBox(resolution, size, placement, output) };
  }
  const cut = span.kind === "generated" ? undefined : span.cut;
  return { layer, size, placement: span.placement, box: frameBox(resolution, size, spanPlacement(span, frame, program.fps), output, cut), ...(cut ? { cut } : {}) };
}

/** The point of an upright cropped box its picture turns about, in fractions of the box: the center of the whole picture. */
export function turnOrigin({ crop }: PictureCut): { x: number; y: number } {
  return { x: (0.5 - crop.left) / (1 - crop.left - crop.right), y: (0.5 - crop.top) / (1 - crop.top - crop.bottom) };
}

/** True when the picture of `shown` covers `point` (fractions of an `output` frame). */
function holds({ box, cut }: LayerBox, point: { x: number; y: number }, output: Size): boolean {
  let { x, y } = point;
  if (cut && cut.rotation !== 0) {
    // Turned back about the picture's center, in pixels: the frame is not square.
    const origin = turnOrigin(cut);
    const [cx, cy] = [(box.left + origin.x * box.width) * output.width, (box.top + origin.y * box.height) * output.height];
    const angle = (cut.rotation * Math.PI) / 180;
    const [dx, dy] = [x * output.width - cx, y * output.height - cy];
    x = (cx + dx * Math.cos(angle) + dy * Math.sin(angle)) / output.width;
    y = (cy + dy * Math.cos(angle) - dx * Math.sin(angle)) / output.height;
  }
  return x >= box.left && x < box.left + box.width && y >= box.top && y < box.top + box.height;
}

/** Opacity `span` shows with at `frame`: its keys and transitions applied (ADR 0018); a shot's angle is opaque. */
function shownOpacity(program: Program, span: Exclude<VideoSpan, { kind: "placeholder" }>, frame: number): number {
  return span.kind === "angle" ? 1 : spanPlacement(span, frame, program.fps).opacity;
}

/** Hit kind and clip type of a picture span: a shot's angle is footage of a `shot` clip. */
function hitKind(span: Exclude<VideoSpan, { kind: "placeholder" }>): Pick<LayerHit, "kind" | "type"> {
  if (span.kind === "generated") return { kind: "generated", type: span.type };
  if (span.kind === "angle") return { kind: "media", type: "shot" };
  return { kind: span.kind, type: "media" };
}

/**
 * Box of a `size` picture placed with `placement` (offsets in `resolution` pixels), in fractions of an `output`
 * frame: a project format's (ADR 0027), default the project's. With `cut`: the box its crop leaves, before the turn.
 */
export function frameBox(resolution: Size, size: Size, placement: Placement, output: Size = resolution, cut?: PictureCut): FrameBox {
  const rect = layerRect(size, output, resolution, placement);
  const { left, top, right, bottom } = cut?.crop ?? { left: 0, top: 0, right: 0, bottom: 0 };
  return {
    left: (rect.left + left * rect.width) / output.width,
    top: (rect.top + top * rect.height) / output.height,
    width: ((1 - left - right) * rect.width) / output.width,
    height: ((1 - top - bottom) * rect.height) / output.height,
  };
}

/** One layer under a point of the frame (ADR 0011). */
export interface LayerHit {
  /** Clip id; inside a nested timeline `<nested clip>/<clip>`. */
  clip: string;
  /** Layer index, 0 = base. */
  layer: number;
  kind: "media" | "still" | "generated";
  /** Clip type: `media` for footage and stills, `shot` for a multicam shot's angle, the adapter type (e.g. `hyperframes`) for generated clips. */
  type: string;
  /**
   * The layer's picture covers the point: inside its box, not fully
   * transparent there (its opacity, and its alpha when known), so the user
   * sees it, or sees it blended, at that pixel.
   */
  paints: boolean;
}

/**
 * Alpha at least this strong (alpha × opacity, 0-1) counts as painting the
 * pixel: fainter than this, what the user sees there is the layer below.
 */
export const PAINT_MIN = 0.05;

/**
 * Every layer whose box holds `point` (fractions of the frame) at `frame`,
 * topmost first. `alphaOf` gives a layer's alpha at the point, 0-1, when the
 * engine knows it (pictures with alpha); absent means opaque inside its box.
 * The target the user points at is the first hit that {@link LayerHit.paints}.
 * `output`: the frame shown, as {@link layerBox} takes it.
 */
export function layersAt(
  program: Program,
  frame: number,
  point: { x: number; y: number },
  alphaOf: (layer: number) => number | undefined = () => undefined,
  output: Size = program.resolution,
): LayerHit[] {
  const hits: LayerHit[] = [];
  for (let layer = program.layers.length - 1; layer >= 0; layer--) {
    const span = programAt(program, frame, layer);
    if (!span || span.kind === "placeholder") continue;
    const found = spanBox(program, span, layer, frame, output);
    if (!found) continue;
    if (!holds(found, point, output)) continue;
    const strength = shownOpacity(program, span, frame) * (alphaOf(layer) ?? 1);
    hits.push({ clip: span.clip, layer, ...hitKind(span), paints: strength >= PAINT_MIN });
  }
  return hits;
}

/** Clip whose picture is topmost at `point` (fractions of the frame) at `frame`; null over black. See {@link layersAt}. */
export function layerAt(
  program: Program,
  frame: number,
  point: { x: number; y: number },
  alphaOf?: (layer: number) => number | undefined,
  output?: Size,
): string | null {
  return layersAt(program, frame, point, alphaOf, output).find((hit) => hit.paints)?.clip ?? null;
}

/**
 * Clips whose visible box meets the rectangle `rect` (fractions of the
 * frame, `x0 <= x1`, `y0 <= y1`) at `frame`, topmost first, each once (a
 * shot at its topmost angle in the rectangle). Layers at opacity 0 are left out.
 */
export function layersIn(program: Program, frame: number, rect: { x0: number; y0: number; x1: number; y1: number }): LayerHit[] {
  const hits: LayerHit[] = [];
  for (let layer = program.layers.length - 1; layer >= 0; layer--) {
    const span = programAt(program, frame, layer);
    if (!span || span.kind === "placeholder" || hits.some((hit) => hit.clip === span.clip)) continue;
    const found = spanBox(program, span, layer, frame);
    if (!found || shownOpacity(program, span, frame) < PAINT_MIN) continue;
    const { left, top, width, height } = found.box;
    if (rect.x1 <= left || rect.x0 >= left + width || rect.y1 <= top || rect.y0 >= top + height) continue;
    hits.push({ clip: span.clip, layer, ...hitKind(span), paints: true });
  }
  return hits;
}

/** One handle drag, pointer positions in CSS px relative to the frame's top left corner. */
export interface PlacementDrag {
  /** Body: move. Corner: scale about the layer's center. */
  kind: "move" | "scale";
  start: Placement;
  from: { x: number; y: number };
  to: { x: number; y: number };
  /** Frame size on screen, CSS px. */
  frame: Size;
  /** Project resolution: placement offsets are in its pixels. */
  project: Size;
}

/** Smallest scale a corner drag makes: the layer never vanishes under the pointer. */
const MIN_SCALE = 0.01;

/**
 * Placement after a drag: moves are whole project pixels, scales three
 * decimals, never below {@link MIN_SCALE}. Opacity is untouched.
 */
export function dragPlacement(drag: PlacementDrag): Placement {
  const { start, from, to, frame, project } = drag;
  const px = project.width / frame.width;
  const py = project.height / frame.height;
  if (drag.kind === "move") {
    return { ...start, x: Math.round(start.x + (to.x - from.x) * px), y: Math.round(start.y + (to.y - from.y) * py) };
  }
  const cx = frame.width / 2 + start.x / px;
  const cy = frame.height / 2 + start.y / py;
  const before = Math.hypot(from.x - cx, from.y - cy);
  const after = Math.hypot(to.x - cx, to.y - cy);
  const scale = before === 0 ? start.scale : Math.max(MIN_SCALE, Math.round(start.scale * (after / before) * 1000) / 1000);
  return { ...start, scale };
}

/** A free turn within this many degrees of a quarter turn takes it. */
const QUARTER_PULL = 4;

/**
 * Degrees (whole, above -180 and up to 180) after a drag of the turn handle from `from` to `to` around the layer's
 * center, from `rotation`. Near a quarter turn it takes it; `steps` (Shift) turns by 15 degrees.
 */
export function dragRotation(drag: Omit<PlacementDrag, "kind">, rotation: number, steps: boolean): number {
  const { start, from, to, frame, project } = drag;
  const cx = frame.width / 2 + (start.x * frame.width) / project.width;
  const cy = frame.height / 2 + (start.y * frame.height) / project.height;
  const turned = rotation + ((Math.atan2(to.y - cy, to.x - cx) - Math.atan2(from.y - cy, from.x - cx)) * 180) / Math.PI;
  const quarter = Math.round(turned / 90) * 90;
  return wrapDegrees(steps ? Math.round(turned / 15) * 15 : Math.abs(turned - quarter) <= QUARTER_PULL ? quarter : Math.round(turned));
}

/** `degrees` as the same turn above -180 and up to 180. */
export function wrapDegrees(degrees: number): number {
  const turn = ((degrees % 360) + 360) % 360;
  return turn > 180 ? turn - 360 : turn;
}

/**
 * Scale that keeps a `size` picture whole in a `frame` when turned by `rotation` degrees: 1 upright. Relative to the
 * upright fit, as `transform.scale` is.
 */
export function turnedFit(size: Size, frame: Size, rotation: number): number {
  const box = turnedSize(size, rotation);
  const fit = (picture: Size) => Math.min(frame.width / picture.width, frame.height / picture.height);
  return Math.floor((fit(box) / fit(size)) * 1000) / 1000;
}

/**
 * The `clip.set` that turns `before` into `after`, naming only changed fields; null when nothing changed. `format`:
 * a project format other than the primary (ADR 0027), whose override it sets instead of the clip.
 */
export function placementEdit(clip: string, before: Placement, after: Placement, format?: string): TimelineEdit | null {
  const transform: Partial<Placement> = {};
  for (const key of ["x", "y", "scale", "opacity"] as const) if (after[key] !== before[key]) transform[key] = after[key];
  return Object.keys(transform).length === 0 ? null : { op: "clip.set", args: { clip, transform, ...(format !== undefined ? { format } : {}) } };
}
