import { randomBytes } from "node:crypto";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import {
  type CoverResult,
  ErrorCode,
  type EncoderName,
  type ExportOtioResult,
  type ExportPremiereXmlResult,
  type ExportPresetInfo,
  type FrameFormat,
  type FrameResult,
  type MediaProbe,
  type RenderResult,
  RpcError,
} from "@frameshell/protocol";
import {
  BUILTIN_FORMATS,
  BUILTIN_FORMAT_IDS,
  type ExportPreset,
  type FormatEntry,
  type FormatLayout,
  type FormatSource,
  type MulticamGroup,
  type ProjectConfig,
  type ResolvedFormat,
  type ResolvedSubtitleTrack,
  type Size,
  type Timeline,
  type Transcript,
  formatOf,
  primaryFormatId,
  formatTimeline,
  subjectOf,
  programGroup,
  resolveFormat,
  sameAspect,
  scaledCaptions,
  showsPicture,
  followedAssets,
  subtitleTracks,
} from "@frameshell/schema";
import type { ClipEnsureOptions, FinalRenderState } from "../clips/renderer.js";
import { formatNotFound } from "../formats.js";
import type { JobQueue, JobUpdate } from "../jobs/queue.js";
import { runTool } from "../media/ffmpeg.js";
import { assetKindOf } from "../media/kind.js";
import { readEnclosingProject } from "../projects.js";
import { readNestedFile, resolveNestedIn, transformedProgram } from "../timeline/nested.js";
import { resolveTranscript } from "../transcripts/transcriber.js";
import {
  type ExportSource,
  type GeneratedSource,
  LOUDNESS_STATS_FILE,
  type MatteSource,
  type RenderPlan,
  compileFrame,
  compileRender,
  gifStep,
  loudnessAnalysis,
  mixStep,
  muxStep,
  limitedAnalysis,
  LIMITED_STATS_FILE,
  paletteStep,
  parseLoudnessStats,
} from "./compiler.js";
import {
  type CoverLayout,
  COVER_MAX_CHARS,
  coverReadability,
  coverText,
  firstPictureTime,
  hookWordTime,
  layoutCover,
} from "./cover.js";
import { bundledFontMetrics } from "./font-metrics.js";
import { writeFonts } from "./fonts.js";
import { chromaKeyFiles } from "./chroma-key.js";
import { gradeFiles } from "./grade.js";
import { LOUDNESS_PASSES, limiterEngages, settleTrim } from "./true-peak.js";
import { readCaptionTokens } from "../style/captions.js";
import { BUILTIN_PRESETS, DEFAULT_PRESET_ID, fitInside, gifSizeWarning, loudnessTarget } from "./presets.js";
import { renameRetrying, writeTextAtomic } from "../fs-util.js";
import { otioAssetUrl, timelineToOtio } from "./otio.js";
import { premiereAssetUrl, timelineToPremiereXml } from "./premiere-xml.js";
import { loopSeamWarning } from "./seam.js";

/** Options for {@link executeRender}. */
export interface ExecuteRenderOptions {
  ffmpeg: string;
  /** Scratch directory for segments and filter scripts; created, and removed afterwards. */
  workDir: string;
  /** Absolute file to write. Replaced atomically once complete; never left half-written. */
  output: string;
  /** Project directory: where the plan's project font files (`RenderPlan.fonts`) are read. */
  projectDir?: string;
  /** Segments encoded at once. Default: half the cores, 1 to 4 (x264 threads on its own too). */
  parallelism?: number;
  /** Kills every ffmpeg when aborted. */
  signal?: AbortSignal;
  onProgress?: (update: { step: "video" | "mux"; progress: number }) => void;
}

/** Share of overall progress spent encoding video segments; the rest is the mux. */
const VIDEO_SHARE = 0.85;
/** Share of the mux step the loudness re-measures (up to {@link LOUDNESS_PASSES} extra passes) take when they run. */
const REMEASURE_SHARE = 0.5;

/**
 * Run a compiled plan with ffmpeg: video segments in parallel with the
 * audio mix and its loudness measurement, then one mux pass (concat demuxer
 * + normalized audio). Rejects with the failing step's ffmpeg error.
 */
export async function executeRender(plan: RenderPlan, options: ExecuteRenderOptions): Promise<void> {
  const { ffmpeg, workDir, output } = options;
  // Aborted by the caller, or by the first failing step so its siblings stop too.
  const stop = new AbortController();
  const onAbort = () => stop.abort();
  options.signal?.addEventListener("abort", onAbort, { once: true });
  if (options.signal?.aborted) stop.abort();
  const signal = stop.signal;
  const parallelism = options.parallelism ?? defaultParallelism();
  const report = options.onProgress ?? (() => {});
  const partial = join(dirname(output), `.${basename(output)}.partial-${randomBytes(4).toString("hex")}`);
  const run = (args: string[], onProgress?: (seconds: number) => void) =>
    runTool(ffmpeg, args, { cwd: workDir, signal, ...(onProgress ? { onProgress } : {}) }).catch((error: unknown) => {
      stop.abort();
      throw error;
    });
  try {
    await mkdir(workDir, { recursive: true });
    await writeFiles(workDir, plan.files);
    await writeFonts(workDir, plan.fonts, options.projectDir);
    const mix = mixStep(plan);
    const analysis = loudnessAnalysis(plan);
    for (const step of [mix, analysis]) if (step) await writeFiles(workDir, step.files);

    const done = plan.segments.map(() => 0);
    const outFps = rational(plan.fps);
    const videoProgress = () => report({ step: "video", progress: (VIDEO_SHARE * done.reduce((a, b) => a + b, 0)) / plan.frames });
    report({ step: "video", progress: 0 });
    // Audio mix and loudness measurement run alongside the video segments.
    const measuring = mix && analysis ? run(mix.args).then(() => run(analysis.args)) : Promise.resolve("");
    // Settle the measurement even when a segment fails first, so no rejection goes unhandled.
    measuring.catch(() => {});
    await pool(plan.segments, parallelism, async (segment, index) => {
      await run(segment.args, (seconds) => {
        done[index] = Math.min(segment.frames, seconds * outFps);
        videoProgress();
      });
      done[index] = segment.frames;
      videoProgress();
    });
    await measuring;
    const measured = analysis ? parseLoudnessStats(await readFile(join(workDir, LOUDNESS_STATS_FILE), "utf8")) : null;

    // Progress of a stretch (`from`..`to` of `seconds / duration`) of the mux step's `lo`..`hi` share.
    const muxProgress = (from: number, to: number, lo: number, hi: number) => (seconds: number) =>
      report({
        step: "mux",
        progress: VIDEO_SHARE + (1 - VIDEO_SHARE) * (lo + (hi - lo) * (from + (to - from) * Math.min(1, seconds / plan.duration))),
      });
    // The limiter lowers the loudness a little (SPEC §3.5 step 4): measure it again and add the difference back.
    let remeasures = 0;
    const trim =
      measured && plan.container !== "gif" && limiterEngages(measured, plan.loudness, plan.audio.truePeak)
        ? await settleTrim(plan.loudness, async (trimDb) => {
            const pass = remeasures++;
            await run(
              limitedAnalysis(plan, measured, trimDb)!.args,
              muxProgress(pass / LOUDNESS_PASSES, (pass + 1) / LOUDNESS_PASSES, 0, REMEASURE_SHARE),
            );
            const limited = parseLoudnessStats(await readFile(join(workDir, LIMITED_STATS_FILE), "utf8"));
            return limited ? Number(limited.input_i) : null;
          })
        : 0;

    // The re-measures ran only when `remeasures` counted: the encode then fills the rest of the mux step.
    const muxFrom = remeasures > 0 ? REMEASURE_SHARE : 0;
    report({ step: "mux", progress: VIDEO_SHARE + (1 - VIDEO_SHARE) * muxFrom });
    await mkdir(dirname(output), { recursive: true });
    if (plan.container === "gif") {
      // No sound to mix: the palette over every segment, then the GIF through it (ADR 0039).
      await run(paletteStep().args, muxProgress(0, 0.4, muxFrom, 1));
      await run(gifStep(partial).args, muxProgress(0.4, 1, muxFrom, 1));
    } else {
      const mux = muxStep(plan, measured, partial, trim);
      await writeFiles(workDir, mux.files);
      await run(mux.args, muxProgress(0, 1, muxFrom, 1));
    }
    await renameRetrying(partial, output);
  } finally {
    options.signal?.removeEventListener("abort", onAbort);
    await rm(partial, { force: true });
    await rm(workDir, { recursive: true, force: true });
  }
}

/** Params of {@link ExportService.render}; see the daemon method `render`. */
export interface RenderRequest {
  timeline: string;
  preset?: string | undefined;
  quality?: "draft" | "final" | undefined;
  /** Absolute output file; with `formats`, `-<format>` goes before its extension. */
  out?: string | undefined;
  /**
   * Absolute output path without extension, used when `out` is absent: the preset's container is added. Default
   * `exports/<timeline>-<preset>`; without `preset`, `exports/<timeline>-<format>` for each of `formats`, or when the
   * default preset's aspect is not the project's (#825).
   */
  stem?: string | undefined;
  cover?: CoverChoice | undefined;
  formats?: readonly string[] | undefined;
  /** A file meant to repeat (ADR 0039); refused with `cover`. */
  loop?: boolean | undefined;
  /**
   * The person agreed to wait for the final renders of generated clips this export makes (ADR 0035): without it
   * {@link ExportService.render} refuses when they are estimated over {@link FINAL_CONFIRM_SECONDS} in all.
   */
  yes?: boolean | undefined;
}

/** Above this many seconds of missing final renders in all, a final or untiered export waits for a confirmation (ADR 0035 decision 4). */
export const FINAL_CONFIRM_SECONDS = 5 * 60;

/** A final render an export would make and wait for: the clip, the format it is rendered in, and its estimate. */
export interface DueFinal {
  clip: string;
  type: string;
  format: string;
  /** Estimated seconds; null when the plugin could not say. */
  seconds: number | null;
  /** Batch row (ADR 0040) whose render makes it; absent for a plain `render`. */
  row?: string;
  /** Look-sheet tile (`clip.compare`) whose still makes it (ADR 0035); absent otherwise. */
  look?: string;
}

/** A render validated and compiled by {@link ExportService.planRender}, not queued yet. */
export interface PlannedRender {
  /** What `start` returns, without the jobs. */
  result: Omit<RenderResult, "job" | "renders"> & { renders: Omit<RenderResult["renders"][number], "job">[] };
  /** Placed assets without verified provenance (ADR 0026), also at the end of `result.warnings`. */
  provenance: string[];
  /** Final renders of generated clips the jobs would make and wait for (ADR 0035); empty for a draft export. */
  finals: DueFinal[];
  /** Queue one job per format; synchronous. */
  start(): RenderResult;
}

/** How a cover picks its frame and word; see the `cover` method. */
export interface CoverChoice {
  /** The word drawn over the frame; see the `cover` method. */
  text?: string | undefined;
  /** Timeline seconds. */
  at?: number | undefined;
  /** `#rrggbb`. */
  color?: string | undefined;
}

/**
 * A timeline as a read with a `view` shows it. `formats`: the project's format list when a review-mode
 * proposal changes it (ADR 0036); absent, the file's.
 */
export interface LoadedTimeline {
  timeline: Timeline;
  fps: number;
  formats?: readonly FormatEntry[] | undefined;
}

/** Options for {@link ExportService}. */
export interface ExportServiceOptions {
  jobs: JobQueue;
  /** Absolute ffmpeg for the project rooted at `root` (managed download or its `binaries` override). */
  ffmpeg(root: string): Promise<string>;
  /** ffprobe summary of a project-relative asset; see `MediaService.probe`. */
  probe(root: string, asset: string): Promise<MediaProbe>;
  /** Parsed timeline and project fps; see `TimelineService.load`. */
  loadTimeline(root: string, id: string): Promise<{ timeline: Timeline; fps: number }>;
  /**
   * Warnings about placed assets (project-relative paths) without usable provenance; see
   * `CreditsService.warnings`. Default: none.
   */
  provenance?(root: string, assets: string[]): Promise<string[]>;
  /**
   * Parsed nested timeline file (project-relative `source` of a `timeline`
   * clip); null when missing or invalid. Default: read the file.
   */
  readNested?(root: string, source: string): Promise<Timeline | null>;
  /**
   * Duration of a nested timeline (project-relative `source`) as clips of timeline `timeline` play it; see
   * `TimelineService.nestedDuration`. Absent: a nested clip with no `duration` has no known length in an OTIO export.
   */
  nestedDuration?(root: string, timeline: string, fps: number): (source: string) => Promise<number>;
  /**
   * Transcript of a project-relative asset (subtitle words); null when it
   * has none or it cannot be read. Default: `transcripts/<asset>.words.json`.
   */
  readTranscript?(root: string, asset: string): Promise<Transcript | null>;
  /** Presets contributed by the project's loaded plugins; see `PluginHost.presets`. */
  pluginPresets(root: string): Promise<ExportPresetInfo[]>;
  /**
   * Clip render cache (SPEC §3.5 step 2): `check` fails fast when a generated
   * clip has no adapter; `ensure` renders what is missing and returns every
   * render by clip id. Absent: timelines with generated clips cannot export.
   */
  clips?: {
    check(root: string, timeline: Timeline): Promise<void>;
    /**
     * `size`: render at that frame size (a format other than the primary, ADR 0027); absent: the project resolution.
     * `tier`: `draft` takes the sharp render of a clip with motion blur, `final` or absent the blurred one (ADR 0041).
     */
    ensure(root: string, timeline: Timeline, options?: ClipEnsureOptions): Promise<ReadonlyMap<string, GeneratedSource>>;
    /**
     * Final renders of the clips whose plugin renders finals (ADR 0035), at `size` (absent: the project resolution);
     * with `stillAt`, the finals a still at that time would draw; see `ClipRenderer.finals`. Absent: no clip has one.
     */
    finals?(root: string, timeline: Timeline, size?: { width: number; height: number }, stillAt?: number): Promise<FinalRenderState[]>;
  };
  /**
   * Audio effects bakes (ADR 0031): `needs` lists the bakes a flattened timeline plays, `ensure` bakes what is
   * missing and returns every bake by `bakeRef`. Absent: clips with audio effects export dry, with a warning.
   */
  audioFx?: {
    needs(timeline: Timeline): { ref: string }[];
    ensure(root: string, timeline: Timeline, onProgress?: (fraction: number) => void, signal?: AbortSignal): Promise<ReadonlyMap<string, string>>;
  };
  /**
   * Subject mattes (ADR 0032) of the assets subject layers play. `prepare` runs before any job, since an ingest may
   * need a slot of the shared queue. It returns the `assets` that can get a matte (those with a proxy) and `make`,
   * which makes their mattes still missing without taking a slot (a render job calls it) and returns every matte by
   * asset. Absent: subject layers are left out, with a warning.
   */
  mattes?: {
    prepare(
      root: string,
      assets: readonly string[],
    ): Promise<{ assets: readonly string[]; make(onProgress?: (fraction: number) => void, signal?: AbortSignal): Promise<ReadonlyMap<string, MatteSource>> }>;
  };
  /** H.264 encoder for renders that ask for a quality tier: the first that works on this machine. Absent: x264. */
  encoder?(ffmpeg: string): Promise<EncoderName>;
  /** See {@link ExecuteRenderOptions.parallelism}. */
  parallelism?: number;
  /** Video segment length in seconds; see {@link RenderInput.segmentSeconds}. */
  segmentSeconds?: number;
}

/**
 * Exports (SPEC §3.5): resolves preset and sources, compiles the plan up
 * front (so invalid timelines fail the request, not the job) and runs it on
 * the shared job queue. Also captures single frames with the same compiler.
 */
export class ExportService {
  readonly #options: ExportServiceOptions;

  constructor(options: ExportServiceOptions) {
    this.#options = options;
  }

  /** Built-in presets (plugin `null`) followed by plugin ones. */
  async presets(root: string): Promise<ExportPresetInfo[]> {
    const builtins = BUILTIN_PRESETS.map((preset) => ({ ...preset, plugin: null }));
    const ids = new Set(builtins.map((preset) => preset.id));
    // A plugin cannot redefine a built-in id: `youtube-1080p` means the same everywhere.
    const plugins = (await this.#options.pluginPresets(root)).filter((preset) => !ids.has(preset.id));
    return [...builtins, ...plugins];
  }

  /**
   * Validate and compile, then queue one render job per format (`formats`, ADR 0027; default the primary only).
   * Every format is checked and compiled before any job is queued. Returns at once.
   */
  async render(root: string, params: RenderRequest): Promise<RenderResult> {
    const planned = await this.planRender(root, params);
    if (params.yes !== true) confirmFinals(planned.finals);
    return planned.start();
  }

  /**
   * {@link ExportService.render} up to the queue: every format checked and compiled, nothing queued until `start`,
   * which queues the jobs synchronously (a job watcher can queue the next renders). `loaded`: the timeline to render
   * instead of the file (a batch row's variant, ADR 0040); formats still come from `frameshell.json` on disk.
   */
  async planRender(root: string, params: RenderRequest, loaded?: { timeline: Timeline; fps: number }): Promise<PlannedRender> {
    const config = (await readEnclosingProject(root))?.config;
    const project: FormatSource = config ?? { resolution: DEFAULT_RESOLUTION };
    const preset = await this.#preset(root, params.preset ?? config?.export?.defaultPreset ?? DEFAULT_PRESET_ID);
    // A GIF always repeats (ADR 0039): it gets the loop rules without being asked.
    const loop = params.loop === true || preset.container === "gif";
    // Read once: each format resolves its overrides on the same version.
    const source = loaded ?? (await this.#options.loadTimeline(root, params.timeline));
    const { timeline, fps } = await this.#resolved(root, params.timeline, source);
    const resolution = project.resolution;
    const formats = (params.formats ? [...new Set(params.formats)] : [undefined]).map((id) => {
      const found = resolveFormat(timeline, project, id);
      if (!found) throw formatNotFound(id!, project);
      return found.format;
    });
    const layered = generatedClipIds(timeline);
    if (layered.length > 0) await this.#options.clips?.check(root, timeline);
    const sources = await this.#sources(root, timeline);
    const matted = subjectAssets(timeline, (asset) => movingPicture(sources.get(asset)));
    const prepared = matted.length > 0 && this.#options.mattes ? await this.#options.mattes.prepare(root, matted) : null;
    const makeMattes = prepared?.make ?? null;
    // Only the assets that can get one: the plan's warnings name the others, as the final plan does.
    const standInMattes = new Map((prepared?.assets ?? []).map((asset) => [asset, { path: "", ...pictureSize(sources.get(asset)!) }]));
    const encoder = params.quality ? ((await this.#options.encoder?.(await this.#options.ffmpeg(root))) ?? "libx264") : null;
    const captions = await readCaptionTokens(root, timeline);
    const grades = await gradeFiles(root, timeline);
    const chromaKeys = chromaKeyFiles(timeline);
    const shared = {
      timeline,
      fps,
      grades: grades.files,
      chromaKeys: chromaKeys.files,
      ...(params.quality && encoder ? { encode: { encoder, tier: params.quality } } : {}),
      ...(loop ? { loop: true } : {}),
      resolution,
      loudness: loudnessTarget(preset, config?.export?.loudness),
      sources,
      transcripts: await this.#transcripts(root, timeline),
      ...(captions.tokens ? { captions: captions.tokens } : {}),
      ...(this.#options.segmentSeconds !== undefined ? { segmentSeconds: this.#options.segmentSeconds } : {}),
    };
    const baked = this.#options.audioFx?.needs(timeline) ?? [];
    const standInBakes = new Map(baked.map(({ ref }) => [ref, "stand-in.pcm"]));
    const base = params.out ?? `${params.stem ?? join(root, "exports", `${params.timeline}-${preset.id}`)}.${preset.container}`;
    const planned = await Promise.all(formats.map(async (format) => {
      const size = outputSize(preset, format, params.preset !== undefined, "render");
      // The edit as it plays in this format (its overrides); sources, transcripts and sound are every format's.
      const own = format.primary ? timeline : (await this.#resolved(root, params.timeline, source, format)).timeline;
      const cover = params.cover ? await this.#coverFrame(root, own, fps, size, params.cover) : null;
      const input = {
        ...shared,
        timeline: own,
        preset: { ...preset, video: { ...preset.video, ...size } },
        variant: { cover: format.cover, captionScale: format.captionScale },
        ...(cover ? { cover: { at: cover.at, layout: cover.layout } } : {}),
      };
      const renderSize = format.primary ? undefined : { width: format.width, height: format.height };
      // Validated now with stand-in renders and bakes, so a bad timeline fails the request; the job compiles with the real ones.
      const standIn = this.#options.clips
        ? new Map(layered.map((id) => [id, { path: "", hasAlpha: true, width: format.width, height: format.height }]))
        : new Map<string, GeneratedSource>();
      const plan = compileRender({ ...input, generated: standIn, audioFx: standInBakes, mattes: standInMattes });
      // No preset named: the format sets the frame, so the file is named by it, not by a default preset of
      // another aspect (`main-9x16.mp4`, never `main-youtube-1080p-9x16.mp4`; #825).
      const byFormat = params.out === undefined && params.stem === undefined && params.preset === undefined && (params.formats !== undefined || !sameAspect(preset.video, format));
      const output = byFormat ? `${join(root, "exports", `${params.timeline}-${format.id}`)}.${preset.container}` : params.formats ? withSuffix(base, format.id) : base;
      // ADR 0035: a draft export says which clips have a better render; a final one lists the finals it would wait for.
      const finals = layered.length > 0 ? ((await this.#options.clips?.finals?.(root, own, renderSize)) ?? []) : [];
      const drafts = params.quality === "draft" ? finals.map((final) => draftWarning(final)) : [];
      const due = params.quality === "draft" ? [] : finals.flatMap((final) => (final.state === "missing" ? [{ clip: final.clip, type: final.type, format: format.id, seconds: final.seconds }] : []));
      // Before formats a configured default preset of another aspect letterboxed the project into its size.
      const overridden =
        params.preset === undefined && config?.export?.defaultPreset !== undefined && format.primary && preset.video.fit === undefined && !sameAspect(preset.video, format)
          ? [
              `Default preset ${preset.id} (export.defaultPreset) is ${preset.video.width}x${preset.video.height}, another aspect than format ` +
                `${format.id}: rendered at ${size.width}x${size.height} with its codec, bitrate and loudness (ADR 0027). For the preset's ` +
                "size, add and render the format of its aspect (`frameshell format add`).",
            ]
          : [];
      return { format, input, renderSize, plan, output, due, warnings: [...overridden, ...(cover?.warnings ?? []), ...captions.warnings, ...plan.warnings, ...drafts] };
    }));
    const provenance = (await this.#options.provenance?.(root, [...sources.keys()])) ?? [];
    const first = planned[0]!;
    const result: PlannedRender["result"] = {
      format: first.format.id,
      renders: planned.map(({ format, plan, output, warnings }) => ({
        format: format.id,
        output,
        preset: preset.id,
        width: plan.width,
        height: plan.height,
        segments: plan.segments.length,
        warnings,
      })),
      output: first.output,
      preset: preset.id,
      quality: params.quality ?? null,
      encoder: encoder && preset.video.codec === "h264" ? encoder : presetEncoder(preset),
      timeline: params.timeline,
      duration: first.plan.duration,
      width: first.plan.width,
      height: first.plan.height,
      fps: first.plan.fps,
      loudness: first.plan.loudness,
      segments: first.plan.segments.length,
      warnings: [...first.warnings, ...provenance],
    };
    return {
      result,
      provenance,
      finals: planned.flatMap(({ due }) => due),
      start: () => {
        const queued = planned.map(({ format, input, renderSize, plan, output, warnings }) => {
          const job = this.#options.jobs.enqueue({
            kind: "render",
            project: root,
            asset: `timelines/${params.timeline}.json`,
            output,
            run: async (ctx) => {
              let final = plan;
              let generated: ReadonlyMap<string, GeneratedSource> = new Map();
              let audioFx: ReadonlyMap<string, string> = new Map();
              if (layered.length > 0 && this.#options.clips) {
                ctx.update({ step: "clips", progress: 0 });
                generated = await this.#options.clips.ensure(root, input.timeline, {
                  onProgress: (fraction) => ctx.update({ progress: fraction }),
                  size: renderSize,
                  tier: params.quality,
                  waitForFinals: true,
                  onWarning: (warning) => ctx.update({ warning }),
                });
              }
              if (baked.length > 0 && this.#options.audioFx) {
                ctx.update({ step: "audio-fx", progress: 0 });
                audioFx = await this.#options.audioFx.ensure(root, timeline, (fraction) => ctx.update({ progress: fraction }), ctx.signal);
              }
              let mattes: ReadonlyMap<string, MatteSource> = new Map();
              if (makeMattes) {
                ctx.update({ step: "matte", progress: 0 });
                mattes = await makeMattes((fraction) => ctx.update({ progress: fraction }), ctx.signal);
              }
              if (generated.size > 0 || baked.length > 0 || makeMattes) final = compileRender({ ...input, generated, audioFx, mattes });
              const ffmpeg = await this.#options.ffmpeg(root);
              const cache = join(root, ".frameshell", "cache", "render");
              await executeRender({ ...final, files: { ...final.files, ...grades.contents, ...chromaKeys.contents } }, {
                ffmpeg,
                workDir: join(cache, randomBytes(6).toString("hex")),
                output,
                projectDir: root,
                signal: ctx.signal,
                onProgress: (update: JobUpdate) => ctx.update(update),
                ...(this.#options.parallelism !== undefined ? { parallelism: this.#options.parallelism } : {}),
              });
              const bytes = preset.container === "gif" ? await stat(output).then((info) => info.size, () => 0) : 0;
              const sizeWarning = gifSizeWarning(bytes);
              if (sizeWarning) ctx.update({ warning: sizeWarning });
              if (loop) {
                // A diagnostic: a check that cannot run must not fail a render that succeeded.
                const warning = await loopSeamWarning(ffmpeg, output, final.frames, final, join(cache, `seam-${randomBytes(6).toString("hex")}`), ctx.signal).catch(
                  (error: unknown) => (ctx.signal.aborted ? null : `Loop: the seam check could not run: ${(error as Error).message}`),
                );
                if (warning) ctx.update({ warning });
              }
            },
          });
          return { format: format.id, job, output, preset: preset.id, width: plan.width, height: plan.height, segments: plan.segments.length, warnings };
        });
        return { ...result, renders: queued, job: queued[0]!.job };
      },
    };
  }

  /**
   * Capture one composited frame as an image, written atomically to `out`; the format defaults from its extension.
   * `loaded`: the timeline to capture instead of the file (a review-mode proposal's version). `final`: generated clips
   * with windowed finals shown at `at` are drawn from a final (ADR 0035): their whole final when cached, else a
   * final of that frame alone, which waits for the person's confirmation (`yes`) when estimated over
   * {@link FINAL_CONFIRM_SECONDS} or unknown.
   */
  async frame(
    root: string,
    params: {
      timeline: string;
      at: number;
      out: string;
      preset?: string | undefined;
      projectFormat?: string | undefined;
      format?: FrameFormat | undefined;
      quality?: number | undefined;
      final?: boolean | undefined;
      yes?: boolean | undefined;
    },
    loaded?: LoadedTimeline,
  ): Promise<Omit<FrameResult, "view" | "proposal">> {
    const resolved = await this.#frameTimeline(root, params, loaded);
    if (params.final === true && params.yes !== true) {
      confirmFinals(await this.#dueStills(root, resolved, params), { subject: "This frame", draft: "call `frame` without `final` (CLI: no --final)" });
    }
    return this.#capture(root, params, resolved);
  }

  /**
   * The final renders `frame` with `final` at `params.at` would make and wait for (ADR 0035), with their
   * estimates; empty when every clip it would draw from a final has one cached. Never renders.
   */
  async stillFinals(root: string, params: { timeline: string; at: number; projectFormat?: string | undefined }, loaded?: LoadedTimeline): Promise<DueFinal[]> {
    return this.#dueStills(root, await this.#frameTimeline(root, params, loaded), params);
  }

  /** The timeline a `frame` of `params` captures: flattened, in its project format, with `loaded`'s format list. */
  async #frameTimeline(root: string, params: { timeline: string; projectFormat?: string | undefined }, loaded?: LoadedTimeline): Promise<LoadedTimeline> {
    const format = (await this.#formatOf(root, params.projectFormat, loaded?.formats)) ?? undefined;
    return { ...(await this.#resolved(root, params.timeline, loaded, format)), ...(loaded?.formats ? { formats: loaded.formats } : {}) };
  }

  /** Missing still finals of a `frame` at `params.at` of the already resolved timeline; see {@link stillFinals}. */
  async #dueStills(root: string, resolved: LoadedTimeline, params: { at: number; projectFormat?: string | undefined }): Promise<DueFinal[]> {
    const finals = this.#options.clips?.finals;
    if (!finals || generatedClipIds(resolved.timeline).length === 0) return [];
    const { shape } = await this.#frameShape(root, resolved, params.projectFormat);
    const states = await finals(root, resolved.timeline, shape.primary ? undefined : { width: shape.width, height: shape.height }, params.at);
    return states.flatMap((final) => (final.state === "missing" ? [{ clip: final.clip, type: final.type, format: shape.id, seconds: final.seconds }] : []));
  }

  /** Project formats as `resolved` sees them, and the one `projectFormat` names (the primary when absent); FormatNotFound otherwise. */
  async #frameShape(root: string, resolved: LoadedTimeline, projectFormat: string | undefined) {
    const config = (await readEnclosingProject(root))?.config;
    const project: FormatSource = { ...(config ?? { resolution: DEFAULT_RESOLUTION }), ...(resolved.formats ? { formats: resolved.formats } : {}) };
    const found = resolveFormat(resolved.timeline, project, projectFormat);
    if (!found) throw formatNotFound(projectFormat!, project);
    return { project, shape: found.format };
  }

  /**
   * Format `id` of the project at `root` (the primary when absent); null when it has none such (callers refuse it).
   * `formats`: the format list of a review-mode version, in place of the file's.
   */
  async #formatOf(root: string, id: string | undefined, formats?: readonly FormatEntry[]): Promise<ResolvedFormat | null> {
    const config = (await readEnclosingProject(root))?.config;
    return formatOf({ ...(config ?? { resolution: DEFAULT_RESOLUTION }), ...(formats ? { formats } : {}) }, id);
  }

  /**
   * Every subtitle track of `loaded` with its style and cues (frames at the track's `fps`), as export burns them
   * (what `review` marks and measures on its sheets), at the size of project format `projectFormat` (the primary
   * when absent; an unknown one counts as the primary, `frame` refuses it); `loaded`: see {@link ExportService.frame}.
   */
  async resolvedSubtitles(
    root: string,
    loaded: LoadedTimeline,
    projectFormat?: string,
  ): Promise<ResolvedSubtitleTrack[]> {
    const layout = (await this.#formatOf(root, projectFormat, loaded.formats)) ?? undefined;
    const { timeline, fps } = await this.#resolved(root, loaded.timeline.id, loaded, layout);
    const transcripts = await this.#transcripts(root, timeline);
    const { tokens } = await readCaptionTokens(root, timeline);
    return scaledCaptions(subtitleTracks(timeline, (asset) => transcripts.get(asset) ?? null, fps, tokens), layout);
  }

  /**
   * `loaded` as export lays it out in project format `projectFormat` (the primary when absent): nested timelines
   * flattened and the format's overrides applied, with the project's resolution (the unit of clip offsets) and the format's layout. What
   * `review` measures graphics and faces on. Unknown format ids count as the primary, as in {@link ExportService.resolvedSubtitles}.
   */
  async resolvedTimeline(root: string, loaded: LoadedTimeline, projectFormat?: string): Promise<{ timeline: Timeline; fps: number; project: Size; layout: FormatLayout; format: string }> {
    const format = (await this.#formatOf(root, projectFormat, loaded.formats)) ?? undefined;
    const resolved = await this.#resolved(root, loaded.timeline.id, loaded, format);
    const project = (await readEnclosingProject(root))?.config.resolution ?? DEFAULT_RESOLUTION;
    return {
      ...resolved,
      project,
      layout: { cover: format?.cover ?? false, captionScale: format?.captionScale ?? 1 },
      // An unknown `projectFormat` is laid out as the primary, so it is named as the primary.
      format: (format ?? (await this.#formatOf(root, undefined, loaded.formats)))?.id ?? primaryFormatId(project),
    };
  }

  /**
   * Write a cover image (see the `cover` method): the frame chosen by `at`, else by where `text` is first spoken,
   * else the first picture, with `text` drawn over it. `loaded`: see {@link ExportService.frame}.
   */
  async cover(
    root: string,
    params: CoverChoice & {
      timeline: string;
      out?: string | undefined;
      preset?: string | undefined;
      projectFormat?: string | undefined;
      format?: FrameFormat | undefined;
      quality?: number | undefined;
    },
    loaded?: LoadedTimeline,
  ): Promise<Omit<CoverResult, "view" | "proposal">> {
    const shape = params.projectFormat === undefined ? null : await this.#formatOf(root, params.projectFormat, loaded?.formats);
    const size = params.preset
      ? (await this.#preset(root, params.preset)).video
      : shape
        ? { width: shape.width, height: shape.height }
        : ((await readEnclosingProject(root))?.config.resolution ?? DEFAULT_RESOLUTION);
    const resolved = await this.#frameTimeline(root, params, loaded);
    const cover = await this.#coverFrame(root, resolved.timeline, resolved.fps, size, params);
    // A cover of another format than the primary is named by it, beside the primary's (#825).
    const named = shape && !shape.primary ? `${params.timeline}-${shape.id}-cover.png` : `${params.timeline}-cover.png`;
    const out = params.out ?? join(root, "exports", named);
    const shot = await this.#capture(
      root,
      { timeline: params.timeline, at: cover.at, out, preset: params.preset, projectFormat: params.projectFormat, format: params.format, quality: params.quality },
      resolved,
      cover.layout,
    );
    return {
      path: shot.path,
      format: shot.format,
      timeline: shot.timeline,
      frame: shot.frame,
      at: shot.at,
      source: cover.source,
      text: cover.layout?.text ?? null,
      readability: cover.readability,
      width: shot.width,
      height: shot.height,
      warnings: [...cover.warnings, ...shot.warnings],
    };
  }

  /**
   * Write `timeline` as an OpenTimelineIO file (see the `export.otio` method, ADR 0045): derived, read-only, atomic.
   * Refuses an image project with `InvalidOperation`.
   * `loaded`: see {@link ExportService.frame}.
   */
  async otio(
    root: string,
    params: { timeline: string; out?: string | undefined; absolutePaths?: boolean | undefined },
    loaded?: { timeline: Timeline; fps: number },
  ): Promise<Omit<ExportOtioResult, "view" | "proposal">> {
    const out = params.out ?? join(root, "exports", `${params.timeline}.otio`);
    await this.#handoffGuard(root, out, ".otio", "OTIO", "export.otio");
    const { timeline, fps } = loaded ?? (await this.#options.loadTimeline(root, params.timeline));
    const { totals, facts } = await this.#handoffFacts(root, timeline, fps, false);
    const base = { root, outDir: dirname(out), absolute: params.absolutePaths === true };
    const result = timelineToOtio(timeline, {
      fps,
      assetUrl: (asset) => otioAssetUrl(base, asset),
      sourceDuration: (clip) => totals.get(clip.id),
      assetHasSound: (asset) => facts.get(asset)?.silent !== true,
    });
    await writeTextAtomic(out, `${JSON.stringify(result.otio, null, 2)}\n`);
    return { path: out, timeline: timeline.id, fps, tracks: result.tracks, clips: result.clips, markers: result.markers, warnings: result.warnings };
  }

  /**
   * Write `timeline` as a Premiere XML (xmeml) file (see the `export.premiereXml` method, ADR 0047): derived, read-only,
   * atomic. Refuses an image project with `InvalidOperation`.
   * `loaded`: see {@link ExportService.frame}.
   */
  async premiereXml(
    root: string,
    params: { timeline: string; out?: string | undefined },
    loaded?: { timeline: Timeline; fps: number },
  ): Promise<Omit<ExportPremiereXmlResult, "view" | "proposal">> {
    const out = params.out ?? join(root, "exports", `${params.timeline}.xml`);
    const config = await this.#handoffGuard(root, out, ".xml", "Premiere XML", "export.premiereXml");
    const { timeline, fps } = loaded ?? (await this.#options.loadTimeline(root, params.timeline));
    const { totals, facts } = await this.#handoffFacts(root, timeline, fps, true);
    const size = config?.resolution ?? DEFAULT_RESOLUTION;
    const result = timelineToPremiereXml(timeline, {
      fps,
      size,
      assetUrl: (asset) => premiereAssetUrl({ root }, asset),
      sourceDuration: (clip) => totals.get(clip.id),
      assetInfo: (asset) => facts.get(asset),
    });
    await writeTextAtomic(out, result.xml);
    return { path: out, timeline: timeline.id, fps, tracks: result.tracks, clips: result.clips, markers: result.markers, warnings: result.warnings };
  }

  /**
   * The refusals of every editor hand-off file: `out` must end in `ext` (a timeline or project file is never overwritten),
   * and an image project has no cut to hand over. `kind`: the file as the message names it; `op`: the method.
   * Returns the project's config (undefined outside a project), so the caller does not read it again.
   */
  async #handoffGuard(root: string, out: string, ext: string, kind: string, op: string): Promise<ProjectConfig | undefined> {
    if (extname(out).toLowerCase() !== ext) {
      throw new RpcError(
        ErrorCode.InvalidOperation,
        `The ${kind} file must end in ${ext}, got ${basename(out)}: a timeline or project file is never overwritten.`,
        { op, field: "out" },
      );
    }
    const config = (await readEnclosingProject(root))?.config;
    if (config?.kind === "image") {
      throw new RpcError(ErrorCode.InvalidOperation, `${op}: image projects have no cut to hand to an editor; use render or the image export.`, {
        op,
        reason: "image project",
      });
    }
    return config;
  }

  /**
   * What an editor hand-off needs of the timeline's sources: `totals`, the seconds a clip draws from (the handles of a
   * dissolve; a nested timeline's length), and `facts` of each media asset. `wide`: every media asset, not only those
   * of video tracks and tracks with a dissolve.
   */
  async #handoffFacts(root: string, timeline: Timeline, fps: number, wide: boolean): Promise<{ totals: Map<string, number>; facts: Map<string, AssetFacts> }> {
    const nested = this.#options.nestedDuration?.(root, timeline.id, fps);
    const totals = new Map<string, number>();
    const facts = new Map<string, AssetFacts>();
    for (const track of timeline.tracks) {
      if (track.kind === "subtitles" || track.kind === "program") continue;
      const dissolves = track.clips.some((clip) => clip.dissolve !== undefined);
      for (const clip of track.clips) {
        if ("asset" in clip) {
          // The handles a dissolve may use (`edgeTransitions`) come from the length of the source; the sound mirror of a video track needs to know a still has none.
          if (!dissolves && track.kind !== "video" && !wide) continue;
          if (!facts.has(clip.asset)) facts.set(clip.asset, await this.#assetFacts(root, clip.asset));
          const seconds = facts.get(clip.asset)?.seconds;
          if (dissolves && seconds !== undefined) totals.set(clip.id, seconds);
        } else if (nested && clip.type === "timeline" && "source" in clip && clip.source) {
          try {
            totals.set(clip.id, await nested(clip.source));
          } catch {
            // An unreadable nested file leaves the clip without a length: the converter skips it with a warning.
          }
        }
      }
    }
    return { totals, facts };
  }

  /**
   * Which frame a cover shows and how its word is laid out in a `size` picture: `at` as given, else where `text` is
   * first spoken, else the first picture. A word nobody speaks falls back to the first picture with a warning.
   */
  async #coverFrame(
    root: string,
    timeline: Timeline,
    fps: number,
    size: Size,
    choice: CoverChoice,
  ): Promise<{
    at: number;
    source: CoverResult["source"];
    layout: CoverLayout | null;
    readability: CoverResult["readability"];
    warnings: string[];
  }> {
    const text = choice.text === undefined ? "" : coverText(choice.text);
    if (choice.text !== undefined && (text === "" || [...text].length > COVER_MAX_CHARS)) {
      throw new RpcError(
        ErrorCode.InvalidOperation,
        text === "" ? "The cover text has nothing to draw." : `The cover text is ${[...text].length} characters; at most ${COVER_MAX_CHARS}.`,
        { op: "cover", field: "text" },
      );
    }
    const warnings: string[] = [];
    let at = choice.at;
    let source: CoverResult["source"] = "at";
    if (at === undefined && text !== "") {
      const transcripts = await this.#transcripts(root, timeline, "all");
      at = hookWordTime(timeline, (asset) => transcripts.get(asset) ?? null, text, fps) ?? undefined;
      source = "word";
      if (at === undefined) warnings.push(`"${text}" is not spoken in any transcript of timeline ${timeline.id}: the cover uses the first picture. Pass \`at\` to choose the frame.`);
    }
    if (at === undefined) {
      at = firstPictureTime(timeline, fps);
      source = "default";
    }
    if (text === "") return { at, source, layout: null, readability: null, warnings };
    const metrics = await bundledFontMetrics();
    const layout = layoutCover(text, size, metrics, choice.color?.toLowerCase());
    const readability = coverReadability(layout, size, metrics);
    if (!readability.readable) {
      warnings.push(
        `"${text}" is ${readability.capHeight} px tall at ${readability.thumbnailWidth} px wide; ${readability.minCapHeight} px is the least that reads in a grid. Use a shorter word.`,
      );
    }
    return { at, source, layout, readability, warnings };
  }

  /** The `frame` capture of an already resolved timeline; `cover` (even null) marks a cover composition: no subtitles, its word over the picture. */
  async #capture(
    root: string,
    params: {
      timeline: string;
      at: number;
      out: string;
      preset?: string | undefined;
      projectFormat?: string | undefined;
      format?: FrameFormat | undefined;
      quality?: number | undefined;
      final?: boolean | undefined;
    },
    resolved: LoadedTimeline,
    cover?: CoverLayout | null,
  ): Promise<Omit<FrameResult, "view" | "proposal">> {
    const format = params.format ?? frameFormatOf(params.out);
    const { project, shape } = await this.#frameShape(root, resolved, params.projectFormat);
    const resolution = project.resolution;
    const { timeline, fps } = resolved;
    const size = params.preset ? outputSize(await this.#preset(root, params.preset), shape, true, "frame") : { width: shape.width, height: shape.height };
    const partial = join(dirname(params.out), `.${basename(params.out)}.partial-${randomBytes(4).toString("hex")}`);
    const renderSize = shape.primary ? undefined : { width: shape.width, height: shape.height };
    const warnings = new Set<string>();
    const generated =
      generatedClipIds(timeline).length > 0 && this.#options.clips
        ? await this.#options.clips.ensure(root, timeline, {
            size: renderSize,
            onWarning: (warning) => warnings.add(warning),
            ...(params.final === true ? { stillFinalAt: params.at } : {}),
          })
        : new Map();
    const sources = await this.#sources(root, timeline);
    const matted = subjectAssets(timeline, (asset) => movingPicture(sources.get(asset)), params.at);
    // Not in a job: the mattes of the subjects drawn at `at` are made here, as a render job would.
    const mattes = matted.length > 0 && this.#options.mattes ? await (await this.#options.mattes.prepare(root, matted)).make() : new Map<string, MatteSource>();
    const { tokens: captions } = cover === undefined ? await readCaptionTokens(root, timeline) : {};
    const grades = await gradeFiles(root, timeline);
    const chromaKeys = chromaKeyFiles(timeline);
    const plan = compileFrame({
      timeline,
      fps,
      sources,
      grades: grades.files,
      chromaKeys: chromaKeys.files,
      transcripts: await this.#transcripts(root, timeline),
      ...(captions ? { captions } : {}),
      resolution,
      generated,
      mattes,
      variant: { cover: shape.cover, captionScale: shape.captionScale },
      width: size.width,
      height: size.height,
      at: params.at,
      output: partial,
      format,
      ...(params.quality !== undefined ? { quality: params.quality } : {}),
      ...(cover !== undefined ? { cover } : {}),
    });
    const ffmpeg = await this.#options.ffmpeg(root);
    // Scratch cwd for the subtitle script and fonts the args name relatively.
    const workDir = join(root, ".frameshell", "cache", "frame", randomBytes(6).toString("hex"));
    await mkdir(dirname(params.out), { recursive: true });
    try {
      await mkdir(workDir, { recursive: true });
      await writeFiles(workDir, { ...plan.files, ...grades.contents, ...chromaKeys.contents });
      await writeFonts(workDir, plan.fonts, root);
      await runTool(ffmpeg, plan.args, { cwd: workDir });
      await renameRetrying(partial, params.out);
    } finally {
      await rm(partial, { force: true });
      await rm(workDir, { recursive: true, force: true });
    }
    return {
      path: params.out,
      format,
      timeline: params.timeline,
      frame: plan.frame,
      at: plan.at,
      clip: plan.clip,
      projectFormat: shape.id,
      width: size.width,
      height: size.height,
      warnings: [...warnings],
    };
  }

  async #preset(root: string, id: string): Promise<ExportPreset> {
    const presets = await this.presets(root);
    const found = presets.find((preset) => preset.id === id);
    if (found) {
      const { plugin: _plugin, ...preset } = found;
      return preset as ExportPreset;
    }
    const available = presets.map((preset) => preset.id);
    throw new RpcError(
      ErrorCode.PresetNotFound,
      `No export preset "${id}". Available: ${available.join(", ")}. Plugins can add presets (\`frameshell plugin install <spec>\`).`,
      { preset: id, available },
    );
  }

  /**
   * The timeline with its nested timelines flattened (SPEC §3.5 step 1).
   * Unreadable nested files stay as `timeline` clips; the compiler refuses
   * them by name. `format`: as it plays in that format other than the primary (ADR 0027 overrides).
   */
  async #resolved(root: string, id: string, loaded?: { timeline: Timeline; fps: number }, format?: ResolvedFormat): Promise<{ timeline: Timeline; fps: number }> {
    const { timeline: stored, fps } = loaded ?? (await this.#options.loadTimeline(root, id));
    const read = this.#options.readNested ?? readNestedFile;
    const seen = new Map<string, Timeline | null>();
    const shownIn = format && !format.primary ? format.id : undefined;
    const shown = (found: Timeline) => (shownIn === undefined ? found : formatTimeline(found, shownIn));
    const timeline = shown(stored);
    const flat = await resolveNestedIn(
      root,
      stored,
      shownIn,
      async (at, source) => {
        const found = await read(at, source);
        seen.set(source, found);
        return found;
      },
      fps,
    );
    const hit = transformedProgram(timeline, (source) => { const found = seen.get(source); return found ? shown(found) : null; }, [`timelines/${timeline.id}.json`]);
    if (hit) {
      const where = hit.timeline === timeline.id ? "" : ` --timeline ${hit.timeline}`;
      throw new RpcError(
        ErrorCode.ExportUnsupported,
        `Clip ${hit.clip} nests ${hit.source}, which shows multicam shots, and has a transform or keys (x, y, scale or opacity). ` +
          `Shots fill the frame and cannot be placed under a transform. Clear it: \`frameshell clip set ${hit.clip}${where} --x 0 --y 0 --scale 1 --opacity 1\`, ` +
          `and any keys of those: \`frameshell clip key ${hit.clip}${where} --prop <x|y|scale|opacity> --clear\`.`,
        { timeline: hit.timeline, clip: hit.clip },
      );
    }
    return { timeline: flat, fps };
  }

  /**
   * Transcripts of the assets subtitle tracks follow (`"followed"`) or of every media clip (`"all"`), by asset;
   * assets without one are absent.
   */
  async #transcripts(root: string, timeline: Timeline, which: "followed" | "all" = "followed"): Promise<Map<string, Transcript>> {
    const read = this.#options.readTranscript ?? readTranscriptFile;
    const found = new Map<string, Transcript>();
    // A followed program track speaks through its group's angles and mics (ADR 0052).
    const assets =
      which === "followed"
        ? timeline.tracks.flatMap((track) => (track.kind === "subtitles" ? followedAssets(timeline, track.follows) : []))
        : timeline.tracks.flatMap((track) => (track.kind === "subtitles" ? [] : track.clips.flatMap((clip) => (clip.type === "media" && "asset" in clip ? [clip.asset] : []))));
    for (const asset of new Set(assets)) {
      const transcript = await read(root, asset);
      if (transcript) found.set(asset, transcript);
    }
    return found;
  }

  /**
   * What an OTIO export needs of `asset`: its seconds as `edgeTransitions` counts its handles (a still has no end; undefined
   * when it cannot be probed, a missing file) and whether it is silent by kind (a still image, an SVG or font file).
   * A file that cannot be probed is taken to have sound: the editor finds out when it relinks.
   */
  async #assetFacts(root: string, asset: string): Promise<AssetFacts> {
    try {
      const probe = await this.#options.probe(root, asset);
      const still = probe.video?.still === true;
      return {
        seconds: still ? Number.POSITIVE_INFINITY : (probe.duration ?? undefined),
        silent: still,
        ...(probe.video ? { width: probe.video.width, height: probe.video.height } : {}),
        ...(probe.audio ? { audio: { channels: probe.audio.channels, sampleRate: probe.audio.sampleRate } } : {}),
      };
    } catch {
      return { seconds: undefined, silent: assetKindOf(asset) !== "media" };
    }
  }

  /** Probe every asset the timeline's media clips use. Throws AssetNotFound for a missing one. */
  async #sources(root: string, timeline: Timeline): Promise<Map<string, ExportSource>> {
    const sources = new Map<string, ExportSource>();
    for (const track of timeline.tracks) {
      if (track.kind === "subtitles") continue;
      const assets =
        track.kind === "program" ? groupAssets(programGroup(timeline, track)) : track.clips.flatMap((clip) => ("asset" in clip ? [clip.asset] : []));
      for (const asset of assets) {
        if (sources.has(asset)) continue;
        const probe = await this.#options.probe(root, asset);
        sources.set(asset, {
          path: join(root, ...asset.split("/")),
          video: probe.video
            ? {
                codec: probe.video.codec,
                still: probe.video.still,
                width: probe.video.width,
                height: probe.video.height,
                ...(probe.video.alpha ? { alpha: true } : {}),
              }
            : null,
          audio: probe.audio !== null,
          ...(probe.duration !== null ? { duration: probe.duration } : {}),
        });
      }
    }
    return sources;
  }
}

/** What an editor hand-off knows of an asset (`PremiereAssetInfo` is this shape). */
interface AssetFacts {
  seconds: number | undefined;
  silent: boolean;
  width?: number;
  height?: number;
  audio?: { channels: number; sampleRate: number };
}

/** The warning of a draft export for a clip whose plugin renders finals (ADR 0035 decision 4). */
function draftWarning(final: FinalRenderState): string {
  return (
    `Clip ${final.clip} (${final.type}) is exported from its draft render, not its final one: export with quality final ` +
    "(or no quality) for the delivery."
  );
}

/**
 * Throws ConfirmationRequired when the final renders an export (or a batch, `what`) would make are estimated over
 * {@link FINAL_CONFIRM_SECONDS} in all, or a plugin could not estimate one (ADR 0035 decision 4).
 */
export function confirmFinals(due: readonly DueFinal[], what = { subject: "This export", draft: "export with quality draft" }): void {
  if (due.length === 0) return;
  const known = due.every((final) => final.seconds !== null);
  const seconds = due.reduce((sum, final) => sum + (final.seconds ?? 0), 0);
  if (known && seconds <= FINAL_CONFIRM_SECONDS) return;
  const formats = due.some((other) => other.format !== due[0]!.format);
  const each = due
    .map((final) => {
      const where = [final.row, final.look, formats ? final.format : undefined].filter((part) => part !== undefined).join(" ");
      return `${final.type} clip ${final.clip}${where ? ` [${where}]` : ""} ${final.seconds === null ? "unknown" : about(final.seconds)}`;
    })
    .join(", ");
  const hint =
    "Ask the person whether to wait; call again with `yes: true` (CLI `--yes`) only once they agreed, or " +
    `${what.draft} to use the draft renders now (with a warning).`;
  throw new RpcError(
    ErrorCode.ConfirmationRequired,
    `${what.subject} renders the final ${due.length === 1 ? "render" : "renders"} of ${due.length} generated ${due.length === 1 ? "clip" : "clips"} ` +
      `first, estimated at ${known ? about(seconds) : "an unknown time"} on this machine (${each}): more than ${FINAL_CONFIRM_SECONDS / 60} minutes ` +
      `needs the person's confirmation. ${hint}`,
    { finals: due, seconds: known ? seconds : null, limit: FINAL_CONFIRM_SECONDS, hint },
  );
}

/** `about 12 min` / `about 5.1 min` / `about 40 s`: tenths rounded up below 10 minutes, so a total over the limit never reads as it. */
function about(seconds: number): string {
  if (seconds < 90) return `about ${Math.max(1, Math.round(seconds))} s`;
  const minutes = seconds / 60;
  return `about ${minutes < 10 ? Math.ceil(minutes * 10) / 10 : Math.round(minutes)} min`;
}

/** ffmpeg encoder a preset's codec renders with when no quality tier is asked for. */
function presetEncoder(preset: ExportPreset): string {
  return { h264: "libx264", h265: "libx265", vp9: "libvpx-vp9", prores: "prores_ks", gif: "gif" }[preset.video.codec];
}

/** Files of a multicam group: the cameras and the separate mics. */
function groupAssets(group: MulticamGroup | null): string[] {
  return group ? [...group.angles.map((angle) => angle.asset), ...(group.mics ?? []).map((mic) => mic.asset)] : [];
}

/** Image format a `frame` output path asks for by its extension; `png` when it names none. */
export function frameFormatOf(path: string): FrameFormat {
  const ext = extname(path).toLowerCase();
  return ext === ".jpg" || ext === ".jpeg" ? "jpg" : ext === ".webp" ? "webp" : "png";
}

/**
 * Assets the shown subject layers of `timeline` (flattened) play that `moving` says have a moving picture: each needs a
 * matte to export or preview (ADR 0032), in track then time order of its first subject clip. With `at`, only those a
 * subject is drawn with near that timeline second (a frame capture).
 */
export function subjectAssets(timeline: Timeline, moving: (asset: string) => boolean, at?: number): string[] {
  const found = new Set<string>();
  for (const track of timeline.tracks) {
    if (track.kind !== "video" || !showsPicture(track)) continue;
    for (const clip of track.clips) {
      const mark = subjectOf(clip);
      if (!mark || !("asset" in clip) || !moving(clip.asset)) continue;
      const speed = clip.speed ?? 1;
      const time = (source: number) => clip.start + (source - clip.in) / speed;
      // A tenth of a second each side covers the snap of `at` to its frame: a matte too many costs time, one too few drops the subject.
      if (at === undefined || mark.windows.some(([a, b]) => time(a) - 0.1 <= at && at < time(b) + 0.1)) found.add(clip.asset);
    }
  }
  return [...found];
}

/** True for a source with a moving picture (not audio only, not a still). */
function movingPicture(source: ExportSource | undefined): boolean {
  return source?.video !== null && source?.video !== undefined && !source.video.still;
}

/** Picture size of a source with a picture. */
function pictureSize(source: ExportSource): Size {
  return { width: source.video!.width, height: source.video!.height };
}

/** Ids of the generated (adapter) clips on video tracks: each needs a cached render to export. */
function generatedClipIds(timeline: Timeline): string[] {
  return timeline.tracks.flatMap((track) =>
    track.kind === "video" ? track.clips.filter((clip) => clip.type !== "media" && clip.type !== "timeline").map((clip) => clip.id) : [],
  );
}

/**
 * Output size of `format` with `preset` (ADR 0027 decision 4): the format owns the frame, the preset its codec,
 * bitrate and loudness. A preset of the format's aspect sets the size when it was asked for (`explicit`) or the
 * format is the primary one, so exports made before formats existed keep their size. An explicit preset of
 * another aspect is refused; a default one is then rendered at the format's size.
 */
function outputSize(preset: ExportPreset, format: ResolvedFormat, explicit: boolean, op: "render" | "frame"): Size {
  const presetSize = { width: preset.video.width, height: preset.video.height };
  if (preset.video.fit === "inside") return fitInside(presetSize, format);
  if (sameAspect(presetSize, format)) return explicit || format.primary ? presetSize : { width: format.width, height: format.height };
  if (!explicit) return { width: format.width, height: format.height };
  const id = BUILTIN_FORMAT_IDS.find((builtin) => sameAspect(BUILTIN_FORMATS[builtin]!, presetSize)) ?? `${presetSize.width}x${presetSize.height}`;
  const add = BUILTIN_FORMATS[id] ? `frameshell format add ${id}` : `frameshell format add ${id} --size ${id}`;
  throw new RpcError(
    ErrorCode.InvalidOperation,
    `Preset ${preset.id} is ${presetSize.width}x${presetSize.height}, another aspect than format ${format.id} (${format.width}x${format.height}). ` +
      "The format owns the frame; a preset only gives codec, bitrate and loudness. Leave the preset out, pick one of the " +
      `format's aspect, or render the format the preset is made for: \`${add}\`, then ` +
      (op === "render" ? `\`frameshell render --formats ${id}\`.` : `\`frameshell frame --format ${id}\`.`),
    { op, reason: "preset aspect", field: "preset", hint: `Leave the preset out, or add and render format ${id} (\`format.add\`).` },
  );
}

/** `path` with `-<suffix>` before its extension: `exports/main.mp4` → `exports/main-9x16.mp4`. */
function withSuffix(path: string, suffix: string): string {
  const ext = extname(path);
  return `${path.slice(0, path.length - ext.length)}-${suffix}${ext}`;
}

/** Frame size when `frameshell.json` has none (SPEC §5.2 default). */
const DEFAULT_RESOLUTION: Size = { width: 1920, height: 1080 };

/** The asset's transcript file (the one `transcribe` writes); null when missing, broken or owned by another asset. */
export async function readTranscriptFile(root: string, asset: string): Promise<Transcript | null> {
  try {
    return (await resolveTranscript(root, asset)).previous;
  } catch (error) {
    if (error instanceof RpcError) return null;
    throw error;
  }
}

/** Half the cores, 1 to 4: each x264 already threads, and ingest may run alongside. */
function defaultParallelism(): number {
  return Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2)));
}

async function writeFiles(dir: string, files: Record<string, string>): Promise<void> {
  for (const [name, content] of Object.entries(files)) await writeFile(join(dir, name), content);
}

/** Run `work` on every item, at most `limit` at once. Rejects with the first failure, after in-flight work settles. */
export async function pool<T>(items: readonly T[], limit: number, work: (item: T, index: number) => Promise<void>): Promise<void> {
  let next = 0;
  let failure: { error: unknown } | undefined;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (!failure && next < items.length) {
      const index = next++;
      try {
        await work(items[index]!, index);
      } catch (error) {
        failure ??= { error };
      }
    }
  });
  await Promise.all(workers);
  if (failure) throw failure.error;
}

/** `30000/1001` → 29.97. */
function rational(value: string): number {
  const [num, den] = value.split("/").map(Number);
  return num! / (den ?? 1);
}
