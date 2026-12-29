// Preview engine (ADR 0001, SPEC §3.4): decodes proxies and cached clip renders with WebCodecs and composites every
// video layer into an OffscreenCanvas on the audio clock, and feeds program audio from PCM sidecars to the one
// AudioWorklet mixer. Runs in a Worker: main-thread (React) stalls must not freeze the picture.
import type { Backdrop } from "@frameshell/schema";
import { IDENTITY_PLACEMENT, type LayerRect, type PictureCut, type Placement, type Size, layerRect, picturePoint } from "@frameshell/schema/composite";
import { backdropLayer } from "@frameshell/schema/effects";
import { type ResolvedGrain, type ResolvedVignette, grainPhase, grainPlate } from "@frameshell/schema/finish";
import type { BlendMode } from "@frameshell/schema/blend";
import { type ResolvedChromaKey, chromaKeyId, chromaKeyTables } from "@frameshell/schema/chroma-key";
import type { GradeTable } from "@frameshell/schema/grade";
import { type AudioRead, audioReads, renderRead, sourceWindow, stretchKey } from "./audio-plan.js";
import { BackdropPass } from "./backdrop.js";
import { GradePass, type GradeSource, type PictureLook } from "./grade.js";
import { type DecodeStep, type SpanTiming, decodeSteps, joinRuns } from "./decode-plan.js";
import {
  type Anchor,
  type ClockSample,
  type EngineStats,
  type FromEngine,
  type LayerAlpha,
  type ToEngine,
  type ToMixer,
  heardTime,
  programSample,
} from "./engine-protocol.js";
import {
  type AngleSpan,
  type AudioSpan,
  type PartShape,
  type Program,
  type VideoSpan,
  angleLayer,
  firstAudioDifference,
  firstVideoDifference,
  programAt,
  shapedRect,
  spanPlacement,
  spanShape,
} from "./program.js";
import { DropLog } from "./drop-log.js";
import { mediaSrc } from "./media-src.js";
import { type ReadBlock, readAhead, readBlocks } from "./read-ahead.js";
import { StretchChain } from "./time-stretch.js";
import {
  type EncodedPicture,
  type VideoSource,
  isReadWhole,
  mattedPath,
  mattedSource,
  matteOnlyPath,
  matteOnlySource,
  openVideoSource,
  splitMattedPath,
} from "./video-source.js";

/** DedicatedWorkerGlobalScope, as far as the engine uses it (the DOM lib types `self` as Window). */
interface WorkerScope {
  postMessage(message: FromEngine): void;
  onmessage: ((event: MessageEvent<ToEngine>) => void) | null;
  requestAnimationFrame(callback: (time: number) => void): number;
}
const scope = self as unknown as WorkerScope;

/** Decoded frames kept ahead of the playhead per layer (decoder queue included): ~0.4 s at 30 fps, as measured in ADR 0001. */
const MAX_AHEAD = 12;
/** Proxy samples fetched per ranged read: two GOPs. */
const READ_SAMPLES = 30;
/**
 * Encoded pictures read ahead of the decoder per layer (~3 s; ~0.4 MB of the ADR 0001 fixture's proxy). Covers a
 * ranged read the main process answers late on a loaded machine, also across a cut.
 */
const READ_AHEAD = 90;
/** Audio scheduled this far ahead of what is heard. */
const AUDIO_HORIZON_S = 2;
/** Program samples per audio chunk sent to the mixer (0.5 s). */
const AUDIO_CHUNK = 24_000;
/** A live change cuts the audio no sooner than this after what is heard: the mixer renders ahead of the speakers. */
const CUT_MARGIN_S = 0.25;
/** Stats are posted this often. */
const STATS_MS = 1000;

interface Ready {
  from: number;
  to: number;
  /** Null for an alpha-only source: the colour is the frame another layer decoded (ADR 0032, `sharesLayer`). */
  frame: VideoFrame | null;
  /** Alpha of a render or proxy with alpha; null when opaque. */
  alpha: AlphaPlane | null;
}

/** The luma plane of a decoded alpha frame: the alpha of the colour frame, one byte per pixel (ADR 0002). */
interface AlphaPlane {
  data: Uint8Array;
  offset: number;
  stride: number;
  width: number;
  height: number;
}

/** A chunk in the decoders, waiting for its colour (and alpha) frame. */
interface Pending {
  from: number;
  to: number;
  gen: number;
  /** A colour frame is due: false for an alpha-only source. */
  colour: boolean;
  /** An alpha frame is due. */
  alpha: boolean;
  frame: VideoFrame | null;
  /** Copied out of the alpha decoder's frame (so its pool is freed at once); `failed` when the copy failed (drawn opaque). */
  alphaPlane: AlphaPlane | "failed" | null;
}

/** A sidecar read in flight; `limit` (program sample) trims it when a cut or stop overtakes it. */
interface AudioJob {
  limit: number;
}

type Step = { step: DecodeStep; path: string; source: VideoSource; picture: EncodedPicture };

/** What a {@link LayerDecoder} needs from the engine. */
interface LayerHost {
  readonly program: Program | null;
  readonly stats: EngineStats;
  /** Program frame due now (playing) or shown (paused). */
  dueFrame(): number;
  source(path: string): Promise<VideoSource>;
  error(message: string): void;
  queueTick(): void;
}

/**
 * File and timing a span decodes from: a media or shot angle span's proxy (with its matte as alpha on a subject layer,
 * ADR 0032, or the matte alone when the subject draws its plate layer's frame), or a generated span's ready render
 * (one render frame per program frame).
 */
function decodableOf(span: VideoSpan): { path: string; timing: SpanTiming } | null {
  if (span.kind === "media" && span.matte !== undefined) {
    return { path: span.sharesLayer === undefined ? mattedPath(span.proxy, span.matte) : matteOnlyPath(span.matte), timing: span };
  }
  if (span.kind === "media" || span.kind === "angle") return { path: span.proxy, timing: span };
  if (span.kind === "generated" && span.render?.state === "ready") {
    return { path: span.render.file, timing: { start: span.start, end: span.end, in: span.in, speed: span.hold ? 0 : 1 } };
  }
  return null;
}

/** A covering span's crop (source pixels of its probed `size`) in the pixels of its decoded `image`: a proxy is smaller. */
function coverPixels(span: { cover?: LayerRect; size: Size | null }, image: Size): { cover?: LayerRect } {
  if (!span.cover || !span.size) return {};
  const fx = image.width / span.size.width;
  const fy = image.height / span.size.height;
  const { left, top, width, height } = span.cover;
  return { cover: { left: left * fx, top: top * fy, width: width * fx, height: height * fy } };
}

/**
 * The decode pipeline of one video layer: its own `VideoDecoder` (plus one
 * for the alpha plane of renders, proxies with alpha and subject mattes; only that one for a subject drawn from its
 * plate layer's frame), fed the layer's media and rendered spans from a program frame on, keeping up to
 * {@link MAX_AHEAD} decoded frames in program order. A decoder no span ahead needs is closed at the next restart.
 */
class LayerDecoder {
  #decoder: VideoDecoder | null = null;
  #alphaDecoder: VideoDecoder | null = null;
  /** File each decoder is configured for; null after reset or error. */
  #configured: string | null = null;
  #alphaConfigured: string | null = null;
  /** Bumped on every pipeline restart: outputs and reads of older generations are dropped. */
  #gen = 0;
  #seq = 0;
  /** In feed order: entries leave it (for `#ready`) in that order, once complete. */
  readonly #pending = new Map<number, Pending>();
  /** Decoded frames in program order. */
  #ready: Ready[] = [];
  #feeder: AsyncGenerator<Step> | null = null;
  #pumping = false;
  /** Program frame after the last one handed to the decoder. */
  #fedUntil = 0;
  /** Files that cannot be read: their spans are skipped, never waited for. */
  readonly failed = new Set<string>();

  constructor(
    private readonly host: LayerHost,
    readonly layer: number,
  ) {}

  /** Show `frame` next: keep what is decoded from it on, else decode from it. */
  moveTo(frame: number): void {
    const hit = this.#ready.findIndex((r) => r.from <= frame && frame < r.to);
    if (hit >= 0) {
      for (const stale of this.#ready.splice(0, hit)) closeReady(stale);
    } else {
      this.restart(frame, false);
    }
  }

  /** Restart decoding at `frame`, keeping decoded frames before `limit` when `keep`. */
  restart(frame: number, keep: boolean, limit = frame): void {
    this.#gen++;
    this.host.stats.restarts++;
    const kept: Ready[] = [];
    for (const ready of this.#ready) {
      if (keep && ready.from < limit) {
        ready.to = Math.min(ready.to, limit);
        kept.push(ready);
      } else closeReady(ready);
    }
    this.#ready = kept;
    this.#clearPending();
    const program = this.host.program;
    const spans = program?.layers[this.layer] ?? [];
    const ahead = spans.flatMap((span) => (span.end > frame ? (decodableOf(span) ?? []) : []));
    // Every path but a matte alone (`picture: null`) needs the colour decoder.
    this.#decoder = settled(this.#decoder, ahead.some(({ path }) => splitMattedPath(path)?.picture !== null));
    this.#alphaDecoder = settled(this.#alphaDecoder, ahead.length > 0);
    this.#configured = null;
    this.#alphaConfigured = null;
    void this.#feeder?.return(undefined);
    this.#fedUntil = frame;
    this.#feeder = program ? this.#steps(spans, frame, this.#gen) : null;
    void this.pump();
  }

  /**
   * The layer changed from frame `frame` on: keep what is decoded before
   * it, decode the rest again. Frames still in the decoder are lost on reset,
   * so decoding restarts at the first of those if it comes earlier.
   */
  restartKeeping(frame: number): void {
    let from = Math.min(frame, this.#fedUntil);
    for (const pending of this.#pending.values()) if (pending.gen === this.#gen) from = Math.min(from, pending.from);
    this.restart(from, true);
  }

  /** Decoders of this layer not closed. */
  get decoders(): number {
    return [this.#decoder, this.#alphaDecoder].filter((decoder) => decoder !== null && decoder.state !== "closed").length;
  }

  /** Close frames that end at or before `want`. */
  dropBefore(want: number): void {
    while (this.#ready.length > 0 && this.#ready[0]!.to <= want) closeReady(this.#ready.shift()!);
  }

  /** Decoded frame covering `want` (after {@link dropBefore}); null when not decoded yet. */
  frameAt(want: number): Ready | null {
    const head = this.#ready[0];
    return head && head.from <= want ? head : null;
  }

  async pump(): Promise<void> {
    if (this.#pumping || !this.#feeder) return;
    this.#pumping = true;
    const gen = this.#gen;
    const feeder = this.#feeder;
    try {
      while (gen === this.#gen && this.#ready.length + this.#pending.size < MAX_AHEAD) {
        const next = await feeder.next();
        if (gen !== this.#gen) break;
        if (next.done) {
          this.#feeder = null;
          // Some decoders (VP9 in hardware) hold their last frames until flushed: nothing follows to push them out.
          for (const decoder of [this.#decoder, this.#alphaDecoder]) if (decoder?.state === "configured") void decoder.flush().catch(() => undefined);
          break;
        }
        const { step, path, source, picture } = next.value;
        const decoder = source.alphaOnly ? null : this.#decoderFor(path, source);
        const alpha = picture.alpha ? this.#alphaDecoderFor(path, source) : null;
        const timestamp = ++this.#seq;
        this.#pending.set(timestamp, { from: step.from, to: step.to, gen, colour: decoder !== null, alpha: alpha !== null, frame: null, alphaPlane: null });
        this.#fedUntil = Math.max(this.#fedUntil, step.to);
        decoder?.decode(new EncodedVideoChunk({ type: picture.key ? "key" : "delta", timestamp, data: picture.data }));
        if (alpha && picture.alpha) {
          alpha.decode(new EncodedVideoChunk({ type: picture.alpha.key ? "key" : "delta", timestamp, data: picture.alpha.data }));
        }
      }
    } catch (error) {
      if (gen === this.#gen) this.host.error(`Preview decode failed: ${(error as Error).message}`);
    } finally {
      this.#pumping = false;
    }
    if (gen !== this.#gen) void this.pump();
  }

  dispose(): void {
    this.#gen++;
    void this.#feeder?.return(undefined);
    this.#feeder = null;
    for (const ready of this.#ready) closeReady(ready);
    this.#ready = [];
    this.#clearPending();
    for (const decoder of [this.#decoder, this.#alphaDecoder]) if (decoder && decoder.state !== "closed") decoder.close();
    this.#decoder = null;
    this.#alphaDecoder = null;
  }

  /** Decode steps from `from` on, their pictures read ahead of the decoder (spans after a cut included). */
  async *#steps(spans: readonly VideoSpan[], from: number, gen: number): AsyncGenerator<Step> {
    const reads = readAhead(this.#reads(spans, from, gen), (read) => read.source.read(read.block.start, read.block.end), {
      weight: (read) => read.block.steps.length,
      budget: READ_AHEAD,
    });
    for await (const { job, value: pictures } of reads) {
      if (gen !== this.#gen) return;
      const { path, source, block } = job;
      for (const step of block.steps) yield { step, path, source, picture: pictures[step.sample - block.start]! };
    }
  }

  /** The ranged reads of the layer's spans from `from` on, continuous ones joined; unreadable files are skipped (and reported). */
  async *#reads(spans: readonly VideoSpan[], from: number, gen: number): AsyncGenerator<{ path: string; source: VideoSource; block: ReadBlock }> {
    for (const { path, timing } of joinRuns(spans.flatMap((span) => (span.end > from ? (decodableOf(span) ?? []) : [])))) {
      let source: VideoSource;
      try {
        source = await this.host.source(path);
      } catch (error) {
        this.failed.add(path);
        this.host.error(`Cannot read ${path}: ${(error as Error).message}`);
        this.host.queueTick();
        continue;
      }
      if (gen !== this.#gen) return;
      for (const block of readBlocks(decodeSteps(timing, from, source.table), READ_SAMPLES)) yield { path, source, block };
    }
  }

  #decoderFor(path: string, source: VideoSource): VideoDecoder {
    if (!this.#decoder || this.#decoder.state === "closed") {
      this.#decoder = new VideoDecoder({ output: (frame) => this.#onFrame(frame, false), error: (error) => this.#onDecoderError(error) });
      this.#configured = null;
    }
    if (this.#configured !== path) {
      // `prefer-hardware` means hardware only in Chromium; `no-preference` falls back to software (CI, VMs).
      this.#decoder.configure({ ...source.config, hardwareAcceleration: "no-preference", optimizeForLatency: true });
      this.#configured = path;
    }
    return this.#decoder;
  }

  #alphaDecoderFor(path: string, source: VideoSource): VideoDecoder {
    if (!this.#alphaDecoder || this.#alphaDecoder.state === "closed") {
      this.#alphaDecoder = new VideoDecoder({ output: (frame) => this.#onFrame(frame, true), error: (error) => this.#onDecoderError(error) });
      this.#alphaConfigured = null;
    }
    if (this.#alphaConfigured !== path) {
      // Software: frames stay in memory (I420), so the alpha plane is read without a GPU readback.
      this.#alphaDecoder.configure({ ...(source.alphaConfig ?? source.config), hardwareAcceleration: "prefer-software", optimizeForLatency: true });
      this.#alphaConfigured = path;
    }
    return this.#alphaDecoder;
  }

  #onFrame(frame: VideoFrame, alpha: boolean): void {
    const pending = this.#pending.get(frame.timestamp);
    if (!pending || (alpha ? pending.alphaPlane : pending.frame)) {
      frame.close();
      return;
    }
    if (!alpha) {
      this.host.stats.decoded++;
      pending.frame = frame;
      this.#flush();
      return;
    }
    void copyLuma(frame).then(
      (plane) => {
        pending.alphaPlane = plane;
      },
      (error: unknown) => {
        pending.alphaPlane = "failed";
        this.host.error(`Preview alpha: ${(error as Error).message}`);
      },
    ).finally(() => {
      frame.close();
      if (this.#pending.get(frame.timestamp) === pending) this.#flush();
    });
  }

  /** Move complete entries at the head of `#pending` to `#ready`: colour and alpha finish at their own pace. */
  #flush(): void {
    for (const [timestamp, head] of this.#pending) {
      if ((head.colour && !head.frame) || (head.alpha && !head.alphaPlane)) break;
      this.#pending.delete(timestamp);
      if (head.gen !== this.#gen || head.from === head.to) {
        this.host.stats.discarded++;
        head.frame?.close();
      } else {
        const alpha = head.alphaPlane && head.alphaPlane !== "failed" ? head.alphaPlane : null;
        this.#ready.push({ from: head.from, to: head.to, frame: head.frame, alpha });
      }
    }
    void this.pump();
    this.host.queueTick();
  }

  #clearPending(): void {
    for (const pending of this.#pending.values()) pending.frame?.close();
    this.#pending.clear();
  }

  #onDecoderError(error: Error): void {
    this.host.error(`Preview decoder: ${error.message}`);
    for (const decoder of [this.#decoder, this.#alphaDecoder]) if (decoder && decoder.state !== "closed") decoder.close();
    this.#decoder = null;
    this.#alphaDecoder = null;
    // Start over from what is due: a closed decoder decodes nothing more.
    this.restart(this.host.dueFrame(), false);
  }
}

function closeReady(ready: Ready): void {
  ready.frame?.close();
}

/** `decoder` reset for a new decode, or closed (null) when nothing ahead `needs` it: an idle decoder holds its slot. */
function settled(decoder: VideoDecoder | null, needs: boolean): VideoDecoder | null {
  if (!decoder || decoder.state === "closed") return decoder;
  if (!needs) {
    decoder.close();
    return null;
  }
  if (decoder.state === "configured") decoder.reset();
  return decoder;
}

/** The luma plane of `frame` (plane 0 of I420 / NV12, what software VP9 decode gives). */
async function copyLuma(frame: VideoFrame): Promise<AlphaPlane> {
  const data = new Uint8Array(frame.allocationSize());
  const layout = await frame.copyTo(data);
  const luma = layout[0];
  if (!luma) throw new Error("decoded alpha frame has no planes");
  return { data, offset: luma.offset, stride: luma.stride, width: frame.visibleRect?.width ?? frame.codedWidth, height: frame.visibleRect?.height ?? frame.codedHeight };
}

/**
 * Draws a colour frame through its alpha frame (ADR 0002: the alpha plane is
 * the luma of a second VP9 stream). The luma becomes a mask image, scaled
 * with the picture; export's libvpx decode uses the same values.
 */
class AlphaMasker {
  readonly #mask = new OffscreenCanvas(1, 1);
  readonly #maskContext = this.#mask.getContext("2d")!;
  readonly #out = new OffscreenCanvas(1, 1);
  readonly #outContext = this.#out.getContext("2d")!;
  #pixels: ImageData | null = null;

  /** `frame` (a decoded frame, or the bitmap of its grade) with `alpha` applied, `width` x `height` px (the drawn size). */
  apply(frame: CanvasImageSource, alpha: AlphaPlane, width: number, height: number): OffscreenCanvas {
    const { width: w, height: h } = alpha;
    if (!this.#pixels || this.#pixels.width !== w || this.#pixels.height !== h) {
      this.#pixels = new ImageData(w, h);
      this.#mask.width = w;
      this.#mask.height = h;
    }
    const words = new Uint32Array(this.#pixels.data.buffer);
    const bytes = alpha.data;
    // RGBA bytes in memory: white, alpha = luma. Little-endian words put alpha in the top byte.
    for (let y = 0; y < h; y++) {
      const row = alpha.offset + y * alpha.stride;
      const out = y * w;
      for (let x = 0; x < w; x++) words[out + x] = ((bytes[row + x]! << 24) | 0x00ffffff) >>> 0;
    }
    this.#maskContext.putImageData(this.#pixels, 0, 0);
    const outW = Math.max(1, Math.ceil(width));
    const outH = Math.max(1, Math.ceil(height));
    if (this.#out.width !== outW || this.#out.height !== outH) {
      this.#out.width = outW;
      this.#out.height = outH;
    }
    const context = this.#outContext;
    context.globalCompositeOperation = "copy";
    context.drawImage(frame, 0, 0, outW, outH);
    context.globalCompositeOperation = "destination-in";
    context.drawImage(this.#mask, 0, 0, outW, outH);
    context.globalCompositeOperation = "source-over";
    return this.#out;
  }
}

/** A still image as the engine holds it. */
type Still = { state: "loading" } | { state: "ready"; bitmap: ImageBitmap } | { state: "failed" };

/** One picture of a composite: what to draw and where. */
interface Part {
  /** Layer index, 0 = base. */
  layer: number;
  image: CanvasImageSource;
  /** Alpha of `image` (a decoded render or proxy with alpha). */
  alpha: AlphaPlane | null;
  size: Size;
  placement: Placement;
  /**
   * The span's own placement, without keys or transitions: the grain plate is sized from it (ADR 0043 "Units": cells
   * are counted before keys and transition zooms, as export sizes the plate from the unkeyed layer). Absent: `placement`.
   */
  fixed?: Placement;
  /** A shot's angle: drawn cut into its tile instead of placed. */
  angle: AngleSpan | null;
  /** Program frame shown: a reframed angle's cut depends on it. */
  frame: number;
  /** Offset, frame rectangle and circle of a shaped dissolve it plays in (ADR 0030); null outside one. */
  shape?: PartShape | null;
  /** Pixels of `image` that fill the whole frame (a covering span, ADR 0027); absent: placed by `layerRect`. */
  cover?: LayerRect;
  /** Crop and turn of the picture about its layer's center; absent: whole and upright. */
  cut?: PictureCut;
  /** A generated clip's backdrop (ADR 0031): laid on what is drawn so far before the picture. */
  glass?: Backdrop;
  /** The clip's chroma key (ADR 0057): before anything else is done to the picture. */
  chromaKey?: ResolvedChromaKey;
  /** Key of the picture's colour grade in `Program.grades` (ADR 0031): graded right after the key. */
  grade?: string;
  /** The clip's vignette (ADR 0043): after the grade, on the pixels that show (`cover`, else all of them). */
  vignette?: ResolvedVignette;
  /** The clip's grain (ADR 0043): after the vignette, on the pixels that show, its pattern by program frame (`frame`). */
  grain?: ResolvedGrain;
  /** How the picture mixes with what is drawn so far (ADR 0059): the canvas has every mode; absent: it covers it. */
  blend?: BlendMode;
}

/** Keys of `key`'s two tables among the engine's. */
function keyTables(key: ResolvedChromaKey): { color: string; alpha: string } {
  const id = chromaKeyId(key);
  return { color: `${id}/color`, alpha: `${id}/alpha` };
}

/** Turn `context` about the center of `rect`, where a picture is drawn upright and whole, and clip it to what `cut` keeps. */
function cutTo(context: OffscreenCanvasRenderingContext2D, rect: LayerRect, { rotation, crop }: PictureCut): void {
  const [cx, cy] = [rect.left + rect.width / 2, rect.top + rect.height / 2];
  context.translate(cx, cy);
  context.rotate((rotation * Math.PI) / 180);
  context.translate(-cx, -cy);
  context.beginPath();
  context.rect(rect.left + crop.left * rect.width, rect.top + crop.top * rect.height, (1 - crop.left - crop.right) * rect.width, (1 - crop.top - crop.bottom) * rect.height);
  context.clip();
}

class Engine implements LayerHost {
  readonly #canvas: OffscreenCanvas;
  readonly #context: OffscreenCanvasRenderingContext2D;
  readonly #mediaUrl: string;
  #audio: MessagePort | null = null;
  #program: Program | null = null;
  /** Bumped per program: a new program redraws even the same frames (placements may have moved). */
  #programVersion = 0;

  /** Opened proxies and renders by project path. */
  readonly #sources = new Map<string, Promise<VideoSource>>();
  /** One decode pipeline per video layer, bottom first. */
  #layers: LayerDecoder[] = [];
  /** Still images by `path#version`. */
  readonly #stills = new Map<string, Still>();
  readonly #masker = new AlphaMasker();
  readonly #glass = new BackdropPass();
  readonly #grader = new GradePass((reason) => scope.postMessage({ type: "gradeOff", reason }));
  /** Grade tables of the current program's spans by key: a program carries only the ones not sent before. */
  #gradeTables = new Map<string, GradeTable>();

  #anchor: Anchor | null = null;
  #clock: ClockSample | null = null;
  /** First program frame of the current play: shown until the clock reaches it. */
  #playFrom = 0;
  #pausedFrame = 0;
  /** What the canvas holds: a key of the composited pictures, `black`, or `` (must redraw). */
  #drawn = "";
  /** Generated clip left out of the picture while its live page shows instead; null for none. */
  #hidden: string | null = null;
  #shown = Number.NaN;
  /** What the canvas shows, for `alphaAt`: alpha planes and still images only (decoded frames are closed after use). */
  #shownAlpha: { layer: number; size: Size; placement: Placement; cut?: PictureCut; alpha: AlphaPlane | null; bitmap: ImageBitmap | null }[] = [];
  readonly #probe = new OffscreenCanvas(1, 1);
  #tickQueued = false;

  /** Program sample up to which audio has been requested. */
  #audioUntil = 0;
  /** Audio requested from here on fades in here (play start, live cut) unless its clip starts later. */
  #audioFadeFloor = 0;
  readonly #audioJobs = new Set<AudioJob>();
  /** Time stretch of each sped-up span this play reads, by {@link stretchKey}: its reads render in order. */
  #stretches = new Map<string, { chain: StretchChain; tail: Promise<void> }>();

  readonly #drops = new DropLog();
  readonly stats: EngineStats = {
    decoded: 0,
    discarded: 0,
    drawn: 0,
    starved: 0,
    restarts: 0,
    audioChunks: 0,
    decoders: 0,
    decodersPlayed: 0,
    graded: 0,
    dropped: this.#drops.drops,
  };

  constructor(canvas: OffscreenCanvas, mediaUrl: string) {
    this.#canvas = canvas;
    this.#context = canvas.getContext("2d", { alpha: false })!;
    this.#mediaUrl = mediaUrl;
    this.#context.fillStyle = "#000";
    this.#context.fillRect(0, 0, canvas.width, canvas.height);
    setInterval(() => this.#postStats(), STATS_MS);
  }

  #openDecoders(): number {
    return this.#layers.reduce((sum, layer) => sum + layer.decoders, 0);
  }

  #postStats(): void {
    this.stats.decoders = this.#openDecoders();
    this.stats.graded = this.#grader.passes;
    scope.postMessage({ type: "stats", stats: { ...this.stats, dropped: this.#drops.drops } });
  }

  get program(): Program | null {
    return this.#program;
  }

  handle(message: ToEngine): void {
    switch (message.type) {
      case "audio":
        this.#audio = message.port;
        break;
      case "size":
        if (this.#canvas.width !== message.width || this.#canvas.height !== message.height) {
          this.#canvas.width = message.width;
          this.#canvas.height = message.height;
          this.#drawn = "";
          this.queueTick();
        }
        break;
      case "program":
        this.#setProgram(message.program);
        break;
      case "clock":
        this.#clock = message.sample;
        break;
      case "play":
        this.#play(message.anchor, message.clock);
        break;
      case "pause":
        this.#stopAudio();
        this.#anchor = null;
        this.#drops.stop();
        // A play's drops are read right after it stops, not up to a second later.
        this.#postStats();
        this.#moveTo(message.frame);
        break;
      case "seek":
        this.#moveTo(message.frame);
        break;
      case "hide":
        if (this.#hidden !== message.clip) {
          this.#hidden = message.clip;
          this.#drawn = "";
          this.queueTick();
        }
        break;
      case "alphaAt":
        scope.postMessage({ type: "alpha", id: message.id, frame: this.#shown, layers: this.#alphaAt(message.x, message.y) });
        break;
      case "init":
        break;
    }
  }

  // ---------- clock ----------

  #nowSample(): number {
    const program = this.#program!;
    return programSample(this.#anchor!, heardTime(this.#clock!, performance.timeOrigin + performance.now()), program.sampleRate);
  }

  #wantFrame(): number {
    const program = this.#program!;
    let frame = this.#pausedFrame;
    if (this.#anchor && this.#clock) {
      frame = Math.max(this.#playFrom, Math.floor((this.#nowSample() / program.sampleRate) * program.fps + 1e-6));
    }
    return Math.max(0, Math.min(frame, program.frames - 1));
  }

  dueFrame(): number {
    return this.#anchor ? this.#wantFrame() : this.#pausedFrame;
  }

  #play(anchor: Anchor, clock: ClockSample): void {
    const program = this.#program;
    if (!program) return;
    this.#stopAudio();
    this.#clock = clock;
    const from = Math.floor((anchor.sample / program.sampleRate) * program.fps + 1e-6);
    this.#moveTo(from);
    this.#anchor = anchor;
    this.#playFrom = from;
    this.#drops.start(from, program.fps);
    this.stats.decodersPlayed = this.#openDecoders();
    this.#audioUntil = anchor.sample;
    this.#audioFadeFloor = anchor.sample;
    this.#scheduleAudio();
    this.queueTick();
  }

  // ---------- program ----------

  #setProgram(next: Program): void {
    const previous = this.#program;
    const current = previous ? this.dueFrame() : this.#pausedFrame;
    this.#program = next;
    this.#programVersion++;
    this.#drawn = "";
    // The canvas holds the previous program's picture: the next draw announces its frame even when it is the same one.
    this.#shown = Number.NaN;
    this.#shownAlpha = [];
    const used = new Set<string>();
    for (const layer of next.layers) {
      for (const span of layer) {
        const decodable = decodableOf(span);
        if (!decodable) continue;
        used.add(decodable.path);
        void this.source(decodable.path).catch(() => undefined);
      }
    }
    // Renders are held in memory whole: drop the ones no longer played (proxy indexes are small, kept).
    for (const path of this.#sources.keys()) if (!used.has(path) && isReadWhole(path)) this.#sources.delete(path);
    this.#forgetStills(next);
    this.#gradeTables = this.#tablesOf(next);
    // The pass starts with the first program that needs it, so the first graded frame does not wait for it.
    const looks = next.layers.some((layer) => layer.some((span) => ("vignette" in span && span.vignette !== undefined) || ("grain" in span && span.grain !== undefined)));
    this.#grader.prepare(this.#gradeTables, looks);

    while (this.#layers.length > next.layers.length) this.#layers.pop()!.dispose();
    for (const [i, pipeline] of this.#layers.entries()) {
      if (!previous) {
        pipeline.restart(this.#pausedFrame, false);
        continue;
      }
      const video = firstVideoDifference(previous, next, current, i);
      if (video === Infinity) continue;
      if (!this.#anchor && video <= this.#pausedFrame) pipeline.restart(this.#pausedFrame, false);
      else pipeline.restartKeeping(this.#anchor ? Math.max(video, current + 1) : video);
    }
    while (this.#layers.length < next.layers.length) {
      const pipeline = new LayerDecoder(this, this.#layers.length);
      this.#layers.push(pipeline);
      pipeline.restart(current, false);
    }

    if (previous && this.#anchor && this.#audio) {
      const now = this.#nowSample();
      const audio = firstAudioDifference(previous, next, Math.floor(now));
      if (audio < this.#audioUntil) {
        const cut = Math.max(audio, Math.ceil(now + CUT_MARGIN_S * next.sampleRate));
        for (const job of this.#audioJobs) job.limit = Math.min(job.limit, cut);
        this.#post({ type: "cut", at: this.#toContext(cut) });
        this.#audioUntil = cut;
        this.#audioFadeFloor = cut;
      }
    }
    this.queueTick();
  }

  /** Show program frame `frame` while paused (or as the first frame of a play). */
  #moveTo(frame: number): void {
    // The program's end (End key, a play that ran out) shows its last frame, as `#wantFrame` does: decode that one.
    const last = this.#program && this.#program.frames > 0 ? this.#program.frames - 1 : frame;
    this.#pausedFrame = Math.min(frame, last);
    for (const layer of this.#layers) layer.moveTo(this.#pausedFrame);
    this.queueTick();
  }

  // ---------- drawing ----------

  queueTick(): void {
    if (this.#tickQueued) return;
    this.#tickQueued = true;
    scope.requestAnimationFrame(() => this.#tick());
  }

  #tick(): void {
    this.#tickQueued = false;
    const program = this.#program;
    if (!program) return;
    const started = performance.now();
    const playing = this.#anchor !== null && this.#clock !== null;
    if (program.frames > 0) {
      const want = this.#wantFrame();
      if (playing) this.#drops.due(want);
      this.#show(want, playing);
    } else this.#drawBlack();
    if (playing) this.#scheduleAudio();
    for (const layer of this.#layers) void layer.pump();
    if (playing) {
      this.#drops.busy(performance.now() - started);
      this.stats.decodersPlayed = Math.max(this.stats.decodersPlayed, this.#openDecoders());
    }
    if (playing || this.#drawn === "") this.queueTick();
  }

  /**
   * Composite frame `want` once every layer has its picture: while one is
   * still decoding the canvas keeps what it shows (a starved tick when
   * playing), so layers never show out of step. A generated clip whose render
   * is not ready draws nothing (the page shows its render state).
   */
  #show(want: number, playing: boolean): void {
    const program = this.#program!;
    const parts: Part[] = [];
    let key = `v${this.#programVersion}|h${this.#hidden ?? ""}`;
    let complete = true;
    for (const pipeline of this.#layers) {
      pipeline.dropBefore(want);
      const span = programAt(program, want, pipeline.layer);
      if (!span || span.kind === "placeholder" || (span.kind === "generated" && span.clip === this.#hidden)) continue;
      // Keys and transitions (ADR 0018) move or fade a picture from frame to frame, even one that holds.
      const placement = span.kind === "angle" ? IDENTITY_PLACEMENT : spanPlacement(span, want, program.fps);
      const shape = span.kind === "angle" ? null : spanShape(span, want, program.fps);
      if (span.kind !== "angle" && span.motion) key += `|m${pipeline.layer}@${want}`;
      // Grain changes every frame, even on a still or a held frame.
      if (span.kind !== "angle" && span.grain) key += `|g${pipeline.layer}@${want}`;
      if (span.kind === "still") {
        const still = this.#still(span.image, span.version);
        if (still.state === "loading") complete = false;
        else if (still.state === "ready") {
          const cover = coverPixels(span, { width: still.bitmap.width, height: still.bitmap.height });
          const look = { ...(span.chromaKey ? { chromaKey: span.chromaKey } : {}), ...(span.grade ? { grade: span.grade } : {}), ...(span.vignette ? { vignette: span.vignette } : {}), ...(span.grain ? { grain: span.grain } : {}), ...(span.blend ? { blend: span.blend } : {}) };
          parts.push({ layer: pipeline.layer, image: still.bitmap, alpha: null, size: span.size, placement, fixed: span.placement, angle: null, frame: want, shape, ...cover, ...look, ...(span.cut ? { cut: span.cut } : {}) });
          key += `|s${pipeline.layer}:${span.clip}`;
        }
        continue;
      }
      const decodable = decodableOf(span);
      if (!decodable) continue;
      const ready = pipeline.frameAt(want);
      const frame = ready && (ready.frame ?? this.#sharedFrame(span, want));
      if (frame === "failed") continue;
      if (ready && frame) {
        const decoded = { width: frame.displayWidth, height: frame.displayHeight };
        if (span.kind === "angle") {
          // Shots fill opaque tiles: an angle's alpha plane is not used.
          parts.push({ layer: pipeline.layer, image: frame, alpha: null, size: decoded, placement: IDENTITY_PLACEMENT, angle: span, frame: want });
        } else {
          const cover = coverPixels(span, decoded);
          const glass = span.kind === "generated" && span.glass ? { glass: span.glass } : {};
          // A render is graded like footage: its colour before its alpha plane masks it (ADR 0031).
          const chromaKey = span.kind === "media" && span.chromaKey ? { chromaKey: span.chromaKey } : {};
          const grade = span.grade ? { grade: span.grade } : {};
          const vignette = span.vignette ? { vignette: span.vignette } : {};
          const grain = span.grain ? { grain: span.grain } : {};
          const blend = span.blend ? { blend: span.blend } : {};
          parts.push({ layer: pipeline.layer, image: frame, alpha: ready.alpha, size: span.size ?? decoded, placement, fixed: span.placement, angle: null, frame: want, shape, ...cover, ...glass, ...chromaKey, ...grade, ...vignette, ...grain, ...blend, ...(span.kind === "media" && span.cut ? { cut: span.cut } : {}) });
        }
        key += `|f${pipeline.layer}:${ready.from}`;
      } else if (!pipeline.failed.has(decodable.path)) {
        complete = false;
      }
    }
    if (!complete) {
      if (playing && this.#drawn !== "") this.stats.starved++;
      return;
    }
    if (playing) this.#drops.shown(want);
    if (parts.length === 0) {
      this.#drawBlack();
      return;
    }
    this.#shownAlpha = parts.flatMap((part) => (part.angle ? [] : [part])).map((part) => ({
      layer: part.layer,
      size: part.size,
      placement: part.placement,
      ...(part.cut ? { cut: part.cut } : {}),
      alpha: part.alpha,
      bitmap: part.image instanceof ImageBitmap ? part.image : null,
    }));
    if (this.#drawn !== key) {
      this.#composite(parts);
      this.#drawn = key;
      this.stats.drawn++;
    }
    this.#announce(want);
  }

  /**
   * The frame a subject span drawn from its plate (`sharesLayer`, ADR 0032) takes from that layer at `want`:
   * the plate's decoded frame, never its grade's output, so each layer grades, shapes, masks and fades it itself (ADR
   * 0031 order, as export). Null while the plate is still decoding it; `failed` when the plate cannot be read.
   */
  #sharedFrame(span: VideoSpan, want: number): VideoFrame | "failed" | null {
    const layer = span.kind === "media" ? span.sharesLayer : undefined;
    const plate = layer === undefined ? undefined : this.#layers[layer];
    const plateSpan = layer === undefined ? null : programAt(this.#program!, want, layer);
    const path = plateSpan ? decodableOf(plateSpan)?.path : undefined;
    if (!plate || path === undefined) return "failed";
    plate.dropBefore(want);
    const ready = plate.frameAt(want);
    if (ready?.frame) return ready.frame;
    return plate.failed.has(path) ? "failed" : null;
  }

  #drawBlack(): void {
    this.#shownAlpha = [];
    if (this.#drawn !== "black") {
      this.#context.fillStyle = "#000";
      this.#context.fillRect(0, 0, this.#canvas.width, this.#canvas.height);
      this.#drawn = "black";
    }
    this.#announce(-1);
  }

  /**
   * Black, then every part bottom first at its `layerRect`, its cover crop over
   * the whole frame (another format, ADR 0027), or a shot's angle cut into its
   * tile (`shotLayers` at the canvas size); export places layers the same way.
   */
  #composite(parts: readonly Part[]): void {
    const context = this.#context;
    const output = { width: this.#canvas.width, height: this.#canvas.height };
    const project = this.#program!.resolution;
    context.globalAlpha = 1;
    context.fillStyle = "#000";
    context.fillRect(0, 0, output.width, output.height);
    for (const part of parts) {
      if (part.angle) {
        const layer = angleLayer(part.angle, output, part.frame / this.#program!.fps);
        if (!layer) continue;
        // The crop is in probed source pixels; the proxy frame is smaller.
        const fx = part.size.width / layer.source.width;
        const fy = part.size.height / layer.source.height;
        const { crop, tile } = layer;
        context.globalAlpha = 1;
        if (layer.backdrop) {
          context.fillStyle = "#000";
          context.fillRect(0, 0, output.width, output.height);
        }
        context.drawImage(part.image, crop.left * fx, crop.top * fy, crop.width * fx, crop.height * fy, tile.left, tile.top, tile.width, tile.height);
        continue;
      }
      if (part.placement.opacity <= 0) continue;
      const { cover } = part;
      const placed = cover ? { left: 0, top: 0, width: output.width, height: output.height } : layerRect(part.size, output, project, part.placement);
      // A shaped dissolve (ADR 0030) moves or scales the picture and cuts it to a frame rectangle, an iris's circle or
      // the cells of slats or a grid; its own alpha still applies.
      const shaped = part.shape ? shapedRect(part.shape, placed, output) : null;
      const rect = shaped ? { ...placed, left: shaped.left, top: shaped.top, width: shaped.width, height: shaped.height } : placed;
      const cut = shaped !== null && (shaped.clip !== null || shaped.circle !== undefined || shaped.cells !== undefined);
      if (cut) {
        context.save();
        if (shaped.clip) {
          context.beginPath();
          context.rect(shaped.clip.left, shaped.clip.top, shaped.clip.width, shaped.clip.height);
          context.clip();
        }
        if (shaped.circle) {
          const { x, y, radius, outside } = shaped.circle;
          context.beginPath();
          // Outside: the frame with the circle cut out of it (even-odd).
          if (outside) context.rect(0, 0, output.width, output.height);
          context.arc(x, y, radius, 0, 2 * Math.PI);
          context.clip(outside ? "evenodd" : "nonzero");
        }
        if (shaped.cells) {
          const { rects, outside } = shaped.cells;
          context.beginPath();
          if (outside) context.rect(0, 0, output.width, output.height);
          for (const cell of rects) context.rect(cell.left, cell.top, cell.width, cell.height);
          // The cells never overlap, so even-odd cuts them out of the frame exactly.
          context.clip(outside ? "evenodd" : "nonzero");
        }
      }
      if (part.glass) {
        const alpha = part.image instanceof VideoFrame ? part.alpha : null;
        this.#glass.draw(context, backdropLayer(part.glass, output, project), { rect, alpha, opacity: part.placement.opacity });
      }
      // ADR 0057, 0031 and 0043 order: the chroma key, on the picture as decoded, the grade, then the vignette and grain, then alpha, placement and shape.
      const graded = part.chromaKey || part.grade || part.vignette || part.grain ? this.#looked(part, placed, output) : null;
      const image = graded ?? part.image;
      context.globalAlpha = part.placement.opacity;
      context.globalCompositeOperation = part.blend ?? "source-over";
      if (part.cut) {
        context.save();
        cutTo(context, rect, part.cut);
      }
      if (part.alpha && part.image instanceof VideoFrame) {
        // Covering: masked at the picture's own size, so the crop reads the same pixels as without alpha.
        const masked = cover
          ? this.#masker.apply(image, part.alpha, part.image.displayWidth, part.image.displayHeight)
          : this.#masker.apply(image, part.alpha, rect.width, rect.height);
        const from = cover ?? { left: 0, top: 0, width: masked.width, height: masked.height };
        context.drawImage(masked, from.left, from.top, from.width, from.height, rect.left, rect.top, rect.width, rect.height);
      } else if (cover) {
        context.drawImage(image, cover.left, cover.top, cover.width, cover.height, rect.left, rect.top, rect.width, rect.height);
      } else {
        context.drawImage(image, rect.left, rect.top, rect.width, rect.height);
      }
      context.globalCompositeOperation = "source-over";
      graded?.close();
      if (part.cut) context.restore();
      if (cut) context.restore();
    }
    context.globalAlpha = 1;
  }

  /**
   * The tables `next`'s spans draw with: the grades it carries, else those an earlier program brought, and each chroma
   * key's two (`chromaKeyTables`), built here once per key.
   */
  #tablesOf(next: Program): Map<string, GradeTable> {
    const tables = new Map<string, GradeTable>();
    for (const layer of next.layers) {
      for (const span of layer) {
        if ((span.kind === "media" || span.kind === "still") && span.chromaKey) {
          const { color, alpha } = keyTables(span.chromaKey);
          if (!tables.has(color)) {
            const [heldColor, heldAlpha] = [this.#gradeTables.get(color), this.#gradeTables.get(alpha)];
            const made = heldColor && heldAlpha ? { color: heldColor, alpha: heldAlpha } : chromaKeyTables(span.chromaKey);
            tables.set(color, made.color).set(alpha, made.alpha);
          }
        }
        if ((span.kind !== "media" && span.kind !== "still" && span.kind !== "generated") || !span.grade) continue;
        const table = next.grades?.[span.grade] ?? this.#gradeTables.get(span.grade);
        if (table) tables.set(span.grade, table);
      }
    }
    return tables;
  }

  /**
   * `part`'s picture through its chroma key, grade, vignette and grain; null (drawn as it is) when the pass cannot run, or the
   * grade's table is unknown and there is nothing else. `placed`: where it is drawn on the `output` canvas (the whole frame
   * for a covering span); the grain is sized in project pixels from the unkeyed layer (`Part.fixed`) as export does
   * (`grainPlate` of the layer and the source pixels that show).
   */
  #looked(part: Part, placed: LayerRect, output: Size): ImageBitmap | null {
    const image = part.image as GradeSource;
    const [width, height] = image instanceof VideoFrame ? [image.displayWidth, image.displayHeight] : [image.width, image.height];
    const crop = part.cover ?? { left: 0, top: 0, width, height };
    const project = this.#program!.resolution;
    // A covering span fills the frame whatever its keys; any other counts cells on the unkeyed layer, as export does.
    const fixed = part.fixed && !part.cover ? layerRect(part.size, output, project, part.fixed) : placed;
    const layer = { width: (fixed.width * project.width) / output.width, height: (fixed.height * project.height) / output.height };
    // The cover crop is in decoded pixels; export counts the source's own.
    const source = { width: Math.round((crop.width * part.size.width) / width), height: Math.round((crop.height * part.size.height) / height) };
    const look: PictureLook = {
      ...(part.chromaKey ? { chromaKey: keyTables(part.chromaKey) } : {}),
      ...(part.grade ? { grade: part.grade } : {}),
      ...(part.vignette ? { vignette: { vignette: part.vignette, crop } } : {}),
      ...(part.grain ? { grain: { grain: part.grain, crop, phase: grainPhase(part.frame), plate: grainPlate(part.grain.size, layer, source) } } : {}),
    };
    return this.#grader.apply(image, width, height, look);
  }

  /**
   * Alpha at point (`x`, `y`, fractions of the frame) of each picture on the
   * canvas that has alpha there: a render or proxy's alpha plane, a still's
   * own pixels. Opaque pictures and pictures not covering the point are left out.
   */
  #alphaAt(x: number, y: number): LayerAlpha[] {
    const project = this.#program?.resolution;
    if (!project) return [];
    const px = x * project.width;
    const py = y * project.height;
    const layers: LayerAlpha[] = [];
    for (const part of this.#shownAlpha) {
      const at = picturePoint(part.size, layerRect(part.size, project, project, part.placement, part.cut), part.cut, px, py);
      if (!at) continue;
      const { u, v } = at;
      if (part.alpha) {
        const { data, offset, stride, width, height } = part.alpha;
        const value = data[offset + Math.min(height - 1, Math.floor(v * height)) * stride + Math.min(width - 1, Math.floor(u * width))] ?? 255;
        layers.push({ layer: part.layer, alpha: value / 255 });
      } else if (part.bitmap) {
        try {
          const context = this.#probe.getContext("2d", { willReadFrequently: true })!;
          const { width, height } = part.bitmap;
          context.clearRect(0, 0, 1, 1);
          context.drawImage(part.bitmap, Math.min(width - 1, Math.floor(u * width)), Math.min(height - 1, Math.floor(v * height)), 1, 1, 0, 0, 1, 1);
          layers.push({ layer: part.layer, alpha: context.getImageData(0, 0, 1, 1).data[3]! / 255 });
        } catch {
          // A still released meanwhile: counted opaque.
        }
      }
    }
    return layers;
  }

  #announce(frame: number): void {
    if (frame === this.#shown) return;
    this.#shown = frame;
    scope.postMessage({ type: "shown", frame, program: this.#programVersion });
  }

  // ---------- stills ----------

  /** The image of a still span, loading it on first use (the tick that finds it loaded draws it). */
  #still(path: string, version: string): Still {
    const key = `${path}#${version}`;
    const known = this.#stills.get(key);
    if (known) return known;
    const loading: Still = { state: "loading" };
    this.#stills.set(key, loading);
    void (async () => {
      try {
        const response = await fetch(this.#url(path));
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const bitmap = await createImageBitmap(await response.blob());
        if (this.#stills.get(key) !== loading) return bitmap.close();
        this.#stills.set(key, { state: "ready", bitmap });
      } catch (error) {
        if (this.#stills.get(key) !== loading) return;
        this.#stills.set(key, { state: "failed" });
        this.error(`Cannot read ${path}: ${(error as Error).message}`);
      }
      this.#drawn = "";
      this.queueTick();
    })();
    return loading;
  }

  /** Release images `program` no longer shows. */
  #forgetStills(program: Program): void {
    const used = new Set<string>();
    for (const layer of program.layers) for (const span of layer) if (span.kind === "still") used.add(`${span.image}#${span.version}`);
    for (const [key, still] of this.#stills) {
      if (used.has(key)) continue;
      if (still.state === "ready") still.bitmap.close();
      this.#stills.delete(key);
    }
  }

  // ---------- audio ----------

  #toContext(sample: number): number {
    const anchor = this.#anchor!;
    return anchor.frame + (sample - anchor.sample);
  }

  #post(message: ToMixer, transfer: Transferable[] = []): void {
    this.#audio?.postMessage(message, transfer);
  }

  #stopAudio(): void {
    for (const job of this.#audioJobs) job.limit = -Infinity;
    this.#stretches = new Map();
    if (this.#anchor) this.#post({ type: "stop" });
  }

  #scheduleAudio(): void {
    const program = this.#program;
    if (!program || !this.#audio || !this.#anchor || !this.#clock) return;
    const horizon = this.#nowSample() + AUDIO_HORIZON_S * program.sampleRate;
    const end = Math.round((program.frames / program.fps) * program.sampleRate);
    while (this.#audioUntil < horizon && this.#audioUntil < end) {
      const from = this.#audioUntil;
      const to = Math.min(end, from + AUDIO_CHUNK);
      for (const read of audioReads(program.audio, from, to, AUDIO_CHUNK)) void this.#feedAudio(read, this.#anchor, this.#audioFadeFloor);
      this.#audioUntil = to;
    }
  }

  /** The stretch of `span` for the next read of it, which renders after `previous`; call `done` once it has. */
  #stretchTurn(span: AudioSpan): { chain: StretchChain; previous: Promise<void>; done: () => void } {
    const key = stretchKey(span);
    const state = this.#stretches.get(key) ?? { chain: new StretchChain(), tail: Promise.resolve() };
    let done = () => {};
    const next = new Promise<void>((resolve) => (done = resolve));
    const previous = state.tail;
    this.#stretches.set(key, { chain: state.chain, tail: next });
    return { chain: state.chain, previous, done };
  }

  async #feedAudio(read: AudioRead, anchor: Anchor, fadeFloor: number): Promise<void> {
    const job: AudioJob = { limit: Infinity };
    this.#audioJobs.add(job);
    // Reads of a sped-up span fetch in parallel but render in order, so its stretch continues from one to the next.
    const turn = read.span.speed === 1 ? null : this.#stretchTurn(read.span);
    try {
      const { first, count } = sourceWindow(read);
      const bytesPerFrame = 2 * read.span.channels;
      const bytes = await this.fetch(read.span.sidecar, first * bytesPerFrame, (first + count) * bytesPerFrame);
      if (turn) await turn.previous;
      if (job.limit <= read.from || this.#anchor !== anchor) return;
      let data = renderRead(read, new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 1), first, turn?.chain);
      const to = Math.min(read.to, job.limit);
      if (to < read.to) data = data.slice(0, to - read.from);
      const chunk = {
        at: this.#toContext(read.from),
        data,
        fadeFrom: this.#toContext(Math.max(read.span.start, fadeFloor)),
        fadeTo: this.#toContext(Math.min(read.span.end, job.limit)),
      };
      this.stats.audioChunks++;
      this.#post({ type: "chunk", chunk }, [data.buffer]);
    } catch (error) {
      this.error(`Cannot read ${read.span.sidecar}: ${(error as Error).message}`);
    } finally {
      turn?.done();
      this.#audioJobs.delete(job);
    }
  }

  // ---------- media I/O ----------

  /** The proxy or render at `path` (or a proxy and its matte, `mattedPath`, or a matte alone, `matteOnlyPath`), opened once. */
  source(path: string): Promise<VideoSource> {
    let source = this.#sources.get(path);
    if (!source) {
      const matted = splitMattedPath(path);
      const picture = matted?.picture;
      if (matted && picture === null) source = this.source(matted.matte).then(matteOnlySource);
      else if (matted && picture) source = Promise.all([this.source(picture), this.source(matted.matte)]).then(([colour, matte]) => mattedSource(colour, matte));
      else {
        source = openVideoSource(
          path,
          (start, end) => this.fetch(path, start, end),
          async () => {
            const response = await fetch(this.#url(path));
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            return new Uint8Array(await response.arrayBuffer());
          },
        );
      }
      const opened = source;
      source.catch(() => {
        if (this.#sources.get(path) === opened) this.#sources.delete(path);
      });
      this.#sources.set(path, source);
    }
    return source;
  }

  #url(path: string): string {
    return mediaSrc(this.#mediaUrl, path);
  }

  /** Bytes `[start, end)` of a project-relative file; empty past its end. */
  async fetch(path: string, start: number, end: number): Promise<Uint8Array> {
    if (end <= start) return new Uint8Array(0);
    const response = await fetch(this.#url(path), { headers: { Range: `bytes=${start}-${end - 1}` } });
    if (response.status === 416) return new Uint8Array(0);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return new Uint8Array(await response.arrayBuffer());
  }

  error(message: string): void {
    scope.postMessage({ type: "error", message });
  }
}

let engine: Engine | null = null;
scope.onmessage = (event) => {
  const message = event.data;
  if (message.type === "init") engine = new Engine(message.canvas, message.mediaUrl);
  else engine?.handle(message);
};
