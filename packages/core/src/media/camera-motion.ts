// How the camera moved between two frames, measured in plain TypeScript: ffmpeg's `vidstab` filters are missing from
// the managed macOS build (ADR 0058). Corners are followed from one frame to the next (pyramidal Lucas-Kanade) and the
// movement most of them share is the camera's; people and objects moving on their own are the outliers.

/** Movement of the picture from one frame to the next: rotation `angle` (radians) about the centre, then `x`, `y`. */
export interface CameraMotion {
  x: number;
  y: number;
  angle: number;
}

/** A luma picture and its halvings, full size first. */
interface Level {
  data: Float32Array;
  width: number;
  height: number;
}

const LEVELS = 4;
/** Half the side of the window compared around a corner. */
const REACH = 7;
const CELLS_ACROSS = 16;
const CELLS_DOWN = 10;
/** Distance between the places of a cell tried as its corner. */
const TRY_EVERY = 5;
/** Least mean squared gradient, in the weakest direction, of a corner worth following. */
const MIN_TEXTURE = 4;
/** Farthest a followed corner lies from the shared movement, in analysed pixels. */
const INLIER = 0.6;
const MIN_FOLLOWED = 10;

function pyramid(pixels: Uint8Array, width: number, height: number): Level[] {
  const levels: Level[] = [{ data: Float32Array.from(pixels), width, height }];
  while (levels.length < LEVELS) {
    const above = levels.at(-1)!;
    const [w, h] = [above.width >> 1, above.height >> 1];
    if (Math.min(w, h) < 4 * REACH) break;
    const data = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const at = 2 * y * above.width + 2 * x;
        data[y * w + x] = (above.data[at]! + above.data[at + 1]! + above.data[at + above.width]! + above.data[at + above.width + 1]!) / 4;
      }
    }
    levels.push({ data, width: w, height: h });
  }
  return levels;
}

/** The most followable place of each cell of the picture: strong gradients in both directions. */
function corners({ data, width, height }: Level): { x: number; y: number }[] {
  const found: { x: number; y: number }[] = [];
  const edge = REACH + 2;
  const [cellW, cellH] = [(width - 2 * edge) / CELLS_ACROSS, (height - 2 * edge) / CELLS_DOWN];
  for (let row = 0; row < CELLS_DOWN; row++) {
    for (let column = 0; column < CELLS_ACROSS; column++) {
      let best = MIN_TEXTURE;
      let corner: { x: number; y: number } | null = null;
      for (let y = Math.ceil(edge + row * cellH); y < edge + (row + 1) * cellH; y += TRY_EVERY) {
        for (let x = Math.ceil(edge + column * cellW); x < edge + (column + 1) * cellW; x += TRY_EVERY) {
          let [xx, xy, yy] = [0, 0, 0];
          for (let v = -3; v <= 3; v++) {
            for (let u = -3; u <= 3; u++) {
              const at = (y + v) * width + x + u;
              const gx = (data[at + 1]! - data[at - 1]!) / 2;
              const gy = (data[at + width]! - data[at - width]!) / 2;
              xx += gx * gx;
              xy += gx * gy;
              yy += gy * gy;
            }
          }
          const weakest = (xx + yy - Math.hypot(xx - yy, 2 * xy)) / 98;
          if (weakest > best) {
            best = weakest;
            corner = { x, y };
          }
        }
      }
      if (corner) found.push(corner);
    }
  }
  return found;
}

/**
 * Whole-pixel shift between the smallest pictures of two pyramids that makes them most alike, tried up to a quarter of
 * each side: where following starts, so a jolt farther than a corner's window is not lost.
 */
function overallShift({ data: before, width, height }: Level, { data: after }: Level): { x: number; y: number } {
  const [mostX, mostY] = [width >> 2, height >> 2];
  let best = Infinity;
  let shift = { x: 0, y: 0 };
  for (let dy = -mostY; dy <= mostY; dy++) {
    for (let dx = -mostX; dx <= mostX; dx++) {
      const [left, right, top, bottom] = [Math.max(0, -dx), Math.min(width, width - dx), Math.max(0, -dy), Math.min(height, height - dy)];
      let off = 0;
      for (let y = top; y < bottom; y++) {
        let at = y * width + left;
        const to = dy * width + dx;
        for (let x = left; x < right; x++, at++) off += Math.abs(before[at]! - after[at + to]!);
      }
      // Of shifts about as good, the smaller one: a plain picture says nothing about its shift.
      const score = off / ((right - left) * (bottom - top)) + 0.02 * Math.hypot(dx, dy);
      if (score < best) {
        best = score;
        shift = { x: dx, y: dy };
      }
    }
  }
  return shift;
}

const SIDE = 2 * REACH + 1;
const patch = new Float32Array(SIDE * SIDE);
const patchX = new Float32Array(SIDE * SIDE);
const patchY = new Float32Array(SIDE * SIDE);

/** Where `point` of `from[0]` lies in `to[0]`, or null when it cannot be followed. `start`: the shift of their smallest levels. */
function follow(from: Level[], to: Level[], point: { x: number; y: number }, start: { x: number; y: number }): { x: number; y: number } | null {
  let [dx, dy] = [start.x, start.y];
  for (let level = from.length - 1; level >= 0; level--) {
    const { data: before, width, height } = from[level]!;
    const after = to[level]!.data;
    if (level < from.length - 1) [dx, dy] = [dx * 2, dy * 2];
    // Centre of the pixel on this level.
    const px = (point.x + 0.5) / 2 ** level - 0.5;
    const py = (point.y + 0.5) / 2 ** level - 0.5;
    const [x0, y0] = [Math.floor(px), Math.floor(py)];
    // Too near the edge on a small level: the finer ones decide.
    if (x0 - REACH < 1 || y0 - REACH < 1 || x0 + REACH + 2 >= width || y0 + REACH + 2 >= height) continue;
    const [fx, fy] = [px - x0, py - y0];
    const [w00, w10, w01, w11] = [(1 - fx) * (1 - fy), fx * (1 - fy), (1 - fx) * fy, fx * fy];
    const sample = (at: number) => w00 * before[at]! + w10 * before[at + 1]! + w01 * before[at + width]! + w11 * before[at + width + 1]!;
    let [xx, xy, yy] = [0, 0, 0];
    for (let v = -REACH, n = 0; v <= REACH; v++) {
      for (let u = -REACH; u <= REACH; u++, n++) {
        const at = (y0 + v) * width + x0 + u;
        const gx = (sample(at + 1) - sample(at - 1)) / 2;
        const gy = (sample(at + width) - sample(at - width)) / 2;
        patch[n] = sample(at);
        patchX[n] = gx;
        patchY[n] = gy;
        xx += gx * gx;
        xy += gx * gy;
        yy += gy * gy;
      }
    }
    const determinant = xx * yy - xy * xy;
    if (determinant < 1e-3 * (xx + yy) ** 2 || xx + yy < 1) {
      if (level === 0) return null;
      continue;
    }
    let residual = 0;
    for (let pass = 0; pass < 12; pass++) {
      const [qx, qy] = [px + dx, py + dy];
      const [cx, cy] = [Math.floor(qx), Math.floor(qy)];
      if (cx - REACH < 0 || cy - REACH < 0 || cx + REACH + 1 >= width || cy + REACH + 1 >= height) {
        // Left the picture; on a small level that may be the guess alone.
        if (level === 0) return null;
        break;
      }
      const [ex, ey] = [qx - cx, qy - cy];
      const [v00, v10, v01, v11] = [(1 - ex) * (1 - ey), ex * (1 - ey), (1 - ex) * ey, ex * ey];
      let [bx, by] = [0, 0];
      residual = 0;
      for (let v = -REACH, n = 0; v <= REACH; v++) {
        let at = (cy + v) * width + cx - REACH;
        for (let u = -REACH; u <= REACH; u++, n++, at++) {
          const off = patch[n]! - (v00 * after[at]! + v10 * after[at + 1]! + v01 * after[at + width]! + v11 * after[at + width + 1]!);
          bx += off * patchX[n]!;
          by += off * patchY[n]!;
          residual += Math.abs(off);
        }
      }
      const [stepX, stepY] = [(yy * bx - xy * by) / determinant, (xx * by - xy * bx) / determinant];
      dx += stepX;
      dy += stepY;
      if (Math.hypot(stepX, stepY) < 0.01) break;
    }
    if (level === 0 && residual / patch.length > 20) return null;
  }
  return { x: point.x + dx, y: point.y + dy };
}

/** A followed corner: where it was and where it is, both from the centre of the picture. */
interface Pair {
  ax: number;
  ay: number;
  bx: number;
  by: number;
}

/** Rotation, scale and shift that best take the `a` side of `pairs` to the `b` side (least squares). */
function fit(pairs: Pair[]): { c: number; s: number; x: number; y: number } | null {
  let [max, may, mbx, mby] = [0, 0, 0, 0];
  for (const { ax, ay, bx, by } of pairs) {
    max += ax;
    may += ay;
    mbx += bx;
    mby += by;
  }
  const n = pairs.length;
  [max, may, mbx, mby] = [max / n, may / n, mbx / n, mby / n];
  let [spread, dot, cross] = [0, 0, 0];
  for (const { ax, ay, bx, by } of pairs) {
    const [ux, uy, vx, vy] = [ax - max, ay - may, bx - mbx, by - mby];
    spread += ux * ux + uy * uy;
    dot += ux * vx + uy * vy;
    cross += ux * vy - uy * vx;
  }
  if (spread < 1) return null;
  const [c, s] = [dot / spread, cross / spread];
  return { c, s, x: mbx - (c * max - s * may), y: mby - (s * max + c * may) };
}

/** The movement most of `pairs` share and how many do; null when no movement has enough of them behind it. */
function shared(pairs: Pair[]): { motion: CameraMotion; agreeing: number } | null {
  if (pairs.length < MIN_FOLLOWED) return null;
  const inliers = (model: NonNullable<ReturnType<typeof fit>>) =>
    pairs.filter(({ ax, ay, bx, by }) => Math.hypot(model.c * ax - model.s * ay + model.x - bx, model.s * ax + model.c * ay + model.y - by) < INLIER);
  let best: Pair[] = [];
  // Two corners give a movement; the same picks every run, so a file always gives the same result.
  let seed = 1;
  const pick = () => (seed = (seed * 48271) % 2147483647) % pairs.length;
  for (let round = 0; round < 80; round++) {
    const model = fit([pairs[pick()]!, pairs[pick()]!]);
    // A camera neither turns nor zooms much between two frames: such a pair followed something else.
    if (!model || Math.abs(model.s) > 0.2 || Math.abs(model.c - 1) > 0.2) continue;
    const agreeing = inliers(model);
    if (agreeing.length > best.length) best = agreeing;
  }
  if (best.length < Math.max(MIN_FOLLOWED, pairs.length / 4)) return null;
  let model = fit(best);
  if (model) model = fit(inliers(model)) ?? model;
  return model && { motion: { x: model.x, y: model.y, angle: Math.atan2(model.s, model.c) }, agreeing: best.length };
}

/**
 * Measures the camera frame by frame: give {@link next} the luma pictures of a video in order, each `width` x `height`.
 */
export class CameraTracker {
  #last: Level[] | null = null;

  constructor(
    readonly width: number,
    readonly height: number,
  ) {}

  /**
   * How the picture moved since the frame before, in analysed pixels. Null for the first frame and when nothing can be
   * followed: a plain wall, a cut, a frame lost to blur.
   */
  next(pixels: Uint8Array): CameraMotion | null {
    const now = pyramid(pixels, this.width, this.height);
    const before = this.#last;
    this.#last = now;
    if (!before) return null;
    const [cx, cy] = [(this.width - 1) / 2, (this.height - 1) / 2];
    const places = corners(before[0]!);
    const from = (start: { x: number; y: number }) =>
      shared(
        places.flatMap((corner) => {
          const to = follow(before, now, corner, start);
          return to ? [{ ax: corner.x - cx, ay: corner.y - cy, bx: to.x - cx, by: to.y - cy }] : [];
        }),
      );
    const still = from({ x: 0, y: 0 });
    // Most frames move little and nearly every corner agrees; else a jolt may have been missed.
    if (still && still.agreeing > places.length * 0.7) return still.motion;
    const shift = overallShift(before.at(-1)!, now.at(-1)!);
    const shifted = shift.x === 0 && shift.y === 0 ? null : from(shift);
    return (shifted && shifted.agreeing > (still?.agreeing ?? 0) ? shifted : still)?.motion ?? null;
  }
}
