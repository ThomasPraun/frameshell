import { z } from "zod";
import {
  GRADE_ANALYZE_DEFAULT_SAMPLES,
  GRADE_ANALYZE_MAX_SAMPLES,
  GRADE_COMPARE_DEFAULT_TILE_WIDTH,
  GRADE_COMPARE_MAX_LOOKS,
  GRADE_COMPARE_MAX_TILE_WIDTH,
  GRADE_COMPARE_MIN_TILE_WIDTH,
  GradeAnalyzeResultSchema,
  GradeCompareResultSchema,
  GradeLookSchema,
  GradeLooksResultSchema,
} from "../grade.js";
import {
  ClipTextFitResultSchema,
  TEXT_FIT_DEFAULT_FRACTIONS,
  TEXT_FIT_MAX_TIMES,
  TEXT_FIT_SLACK_PX,
  ClipVerifyResultSchema,
  VERIFY_DEFAULT_PROBES,
  VERIFY_DEFAULT_TOLERANCE,
  VERIFY_MAX_PROBES,
} from "../clip-verify.js";
import { ViewedShape } from "../proposals.js";
import { FormatIdSchema } from "@frameshell/schema";
import { TimelineIdSchema } from "../timeline.js";
import {
  type MethodSpec,
  GcEntrySchema,
  GcSkipSchema,
  CwdParam,
  ViewParam,
  JobSchema,
  AudioBakeSchema,
  MatteStateSchema,
  ClipRenderSchema,
} from "./shared.js";

/** Daemon methods: cache cleanup, jobs, clip renders and checks, bakes, mattes, live clips and Ask context. */
export const jobMethods = {
  gc: {
    mutating: true,
    description:
      "Delete regenerable files under `.frameshell/` that nothing uses any more: proxies, PCM sidecars, waveforms, " +
      "thumbnails, energy envelopes, transcription WAVs, voice prints and subject mattes of assets deleted or changed since (or built for an older " +
      "recipe or another fps), clip renders no timeline's generated clip keys, baked audio effects no clip plays, and temp files of interrupted jobs. " +
      "Keyed by the media index: assets whose content is not known yet are hashed first. Never touches `assets/`, " +
      "project files, history or rejected edits, nor anything a running job uses: the clip cache, transcription WAVs " +
      "and temp files are skipped while jobs or transcriptions run (`skipped` says why). Deleted outputs rebuild on " +
      "demand. `dryRun` lists without deleting.",
    params: z.strictObject({
      cwd: CwdParam,
      dryRun: z.boolean().default(false).describe("Only list what would be deleted. Default false."),
    }),
    result: z.object({
      dir: z.string().describe("Project root."),
      dryRun: z.boolean(),
      removed: z.array(GcEntrySchema).describe("Deleted (or, with `dryRun`, deletable) entries, sorted by path."),
      bytes: z.int().describe("Total size of `removed`."),
      forgotten: z
        .array(z.string())
        .describe("Media index entries of files that no longer exist; dropped from the index unless `dryRun`."),
      skipped: z.array(GcSkipSchema).describe("Areas left alone this run, with why; empty when everything was checked."),
    }),
  },
  "job.list": {
    description:
      "Background jobs of the enclosing project (ingest, render), with state and progress. Jobs keep running after the " +
      "caller disconnects. Poll this until every job you care about is `done` or `failed`, or read it once after " +
      "subscribing to `job.progress` and follow the events instead. A `queued` job says its `position` (1 = next) and its " +
      "`priority`: generated-clip renders (`clip` jobs) run one at a time, interactive ones (what the preview, a frame, an " +
      "export or `clip.renders` asks for) before background ones, and a background one still starts after a few " +
      "interactive ones, so a long render never waits forever.",
    params: z.strictObject({
      cwd: CwdParam,
      active: z.boolean().default(false).describe("Only `queued` and `running` jobs. Default false: also finished ones."),
    }),
    result: z.object({
      dir: z.string().describe("Project root."),
      jobs: z.array(JobSchema).describe("Oldest first."),
    }),
  },
  "job.cancel": {
    mutating: true,
    description:
      "Cancel an export (a `render` job from `job.list`) a generated-clip render (a `clip` job) or a video generation (a `generate` job): a queued one is dropped at once and the next one starts, " +
      "a running one is stopped and ends `canceled` (follow `job.progress`, or `job.list`). A canceled export leaves a file already at its `output` as it was; " +
      "`batch.cancel` stops a whole batch. A canceled clip is then `failed` in " +
      "`clip.renders` with the cancel as its error, and the daemon does not render it again until its inputs change; an " +
      "export or `render` that needs it renders it again. A `generate` job the service already has is canceled there when the service can; when it " +
      "cannot, the generation stays `submitted` in `generation.list`, may be charged, and `generation.resume` fetches it. Other kinds of job cannot be canceled (an `ingest` would be " +
      "queued again when the project reopens). Fails with InvalidOperation (data `{ op, reason, field: \"job\" }`; " +
      "`reason`: `unknown-job`, no job of this project has that id (finished ones are dropped after a while), or `not-cancelable`, " +
      "not a `render`, `clip` or `generate` job). Canceling a finished job changes nothing. Example: `{ job: \"j_c7\" }`.",
    params: z.strictObject({
      cwd: CwdParam,
      job: z.string().min(1).describe("Job id from `job.list` or `clip.renders`, e.g. `j_c7`."),
    }),
    result: z.object({
      dir: z.string().describe("Project root."),
      job: JobSchema.describe("The job after the request; `state` is `canceled` for a queued one, still `running` for a running one until it stops."),
    }),
  },
  "clip.renders": {
    description:
      "Render cache state of every generated clip (adapter clips such as `hyperframes`) on a timeline (SPEC §6.5). The " +
      "daemon renders these clips in the background whenever one is added, its props change, or a file its composition " +
      "uses changes; unchanged clips reuse the cache. Use it after `clip.add` of a generated clip to learn when its " +
      "render is ready (`state: \"ready\"`), or follow `job.progress` events of kind `clip`. `render` waits for " +
      "pending clip renders itself. A `failed` clip carries the adapter's `error`: fix the composition, then check " +
      "again. Background renders cover only the primary format; `format` reports the renders at another format's " +
      "size and queues the missing ones (`render --formats` and `frame` in that format make them too). Fails with " +
      "TimelineNotFound, FormatNotFound or InvalidProjectFile.",
    params: z.strictObject({
      cwd: CwdParam,
      timeline: TimelineIdSchema,
      format: FormatIdSchema.optional().describe("Format of the project (`format.list`), e.g. `9x16`. Default: the primary format."),
    }),
    result: z.object({
      timeline: z.string(),
      revision: z.int().describe("Timeline revision the states refer to."),
      clips: z
        .array(ClipRenderSchema)
        .describe("Generated clips on video tracks, with those of nested timelines where they play (as export flattens them), in track then time order."),
    }),
  },
  "clip.verify": {
    description:
      "Check that a generated clip's picture is a pure function of time (ADR 0033), as a motion clip must be: its live page is " +
      "loaded in headless Chrome at the project resolution and `probes` frames are captured at `(i + 0.37) * duration / probes` " +
      "of the clip's played part, each twice. Cold: a fresh page seeks straight to the time. Reseek: one page shows an unrelated " +
      "probe first, then the time. The two captures of a probe must not differ by more than `tolerance` per channel " +
      "(red, green, blue, alpha; default 2 of 255); a bigger difference means the composition keeps state between frames " +
      "(a CSS transition, a timer, a clock, unseeded randomness, a composited layer) and its render would depend on the order " +
      "frames are painted. `ok` is false then, and `worst` names the probe time, the pixel and the page element that paints it. " +
      "`distinct` counts different cold pictures: 1 with several probes (a `warnings` entry says so) means the clip never moves, " +
      "for example a composition whose timeline is not bound to the seek. Reads only: never renders, writes no file. Takes " +
      "seconds to a minute (a page load per probe). Needs the plugin of the clip's type loaded and trusted, and its adapter to " +
      "have a live preview (`hyperframes` does). Example: `{ timeline: \"main\", clip: \"c_1a2b3c\" }`. Fails with ClipNotFound, " +
      "TimelineNotFound, LiveUnavailable (no adapter, no live preview, or the page does not define `window.frameshellLive`), " +
      "OutsideProject, or the Binary* errors when headless Chrome or ffmpeg cannot be fetched.",
    params: z.strictObject({
      cwd: CwdParam,
      timeline: TimelineIdSchema,
      clip: z.string().min(1).describe("Generated clip id as `clip.renders` reports it (`<nested clip>/<clip>` inside a nested timeline)."),
      probes: z
        .int()
        .min(2)
        .max(VERIFY_MAX_PROBES)
        .default(VERIFY_DEFAULT_PROBES)
        .describe(`Frames to capture, evenly spread over the clip. Default ${VERIFY_DEFAULT_PROBES}.`),
      tolerance: z
        .int()
        .min(0)
        .max(255)
        .default(VERIFY_DEFAULT_TOLERANCE)
        .describe(`Largest per-channel difference (of 255) that still counts as the same picture. Default ${VERIFY_DEFAULT_TOLERANCE}.`),
    }),
    result: ClipVerifyResultSchema,
  },
  "clip.textFit": {
    description:
      "Check that every line of text of a generated clip fits (#803): its live page is loaded in headless Chrome at the project resolution, " +
      "seeked to each time in `at` (default: 50, 70 and 90 percent of the clip's played part, where entrances have settled), and every " +
      "visible element with text of its own is measured. `outside`: the text passes the edge of the frame; `overflows`: it passes the box " +
      `of its own element (a button, a card, a line of fixed width). More than ${TEXT_FIT_SLACK_PX} px counts. Use it before a render ` +
      "when the words change, above all for another language: give the translated strings in `props` (the clip's prop ids, as " +
      "`clip.set` `props` takes them) and they are tried for this check only, nothing is written; when it fits, set them with `clip.set`. " +
      "Text that moves in from outside the frame on purpose is reported at a time it is still outside: pass `at` times after it lands. " +
      "Reads only: never renders, writes no file. Takes a few seconds (one page). Needs the plugin of the clip's type loaded and trusted, " +
      "and its adapter to have a live preview (`hyperframes` does). Example: `{ timeline: \"main\", clip: \"c_1a2b3c\", props: { title: \"Pruébalo hoy\" } }`. " +
      "Fails with ClipNotFound, TimelineNotFound, LiveUnavailable, InvalidParams (an `at` outside the clip), OutsideProject, or the Binary* errors.",
    params: z.strictObject({
      cwd: CwdParam,
      timeline: TimelineIdSchema,
      clip: z.string().min(1).describe("Generated clip id as `clip.renders` reports it (`<nested clip>/<clip>` inside a nested timeline)."),
      props: z
        .record(z.string(), z.unknown())
        .optional()
        .describe("Props to try instead of the clip's own, merged over them, for this check only (another language's strings). Nothing is written."),
      at: z
        .array(z.number().min(0))
        .min(1)
        .max(TEXT_FIT_MAX_TIMES)
        .optional()
        .describe(
          `Composition seconds to check (file time of the clip's render, as \`clip.verify\` reports probes). Default: ${TEXT_FIT_DEFAULT_FRACTIONS.map((f) => `${f * 100}%`).join(", ")} of the played part.`,
        ),
    }),
    result: ClipTextFitResultSchema,
  },
  "chroma.detect": {
    description:
      "Read the colour of a green or blue screen off a media clip's SOURCE picture (ADR 0057; before its own chroma key, grade and crop), for " +
      "`clip.set` `chromaKey` `color`. Without a point: the strongest single colour along the picture's edges, where a screen shows around a " +
      "person; `share` says how much of the edges it covers (under about 0.5, check the picture). With `x` and `y` (fractions of the frame in " +
      "the primary format, as in `inspect.point`): the mean of the few pixels the clip shows there. `at` (timeline seconds) picks the frame; " +
      "default the clip's middle. Changes nothing: set the colour with `clip.set`, put a background on a track below, and look with `frame`. " +
      "Example: `{ timeline: \"main\", clip: \"c_1a2b3c\" }`. Fails with ClipNotFound (no such clip on a video track), InvalidOperation " +
      "(data `reason`: `not-media`, `no-picture`, `outside-clip`, `outside-picture` for a point the clip does not cover, `no-screen` when the " +
      "edges hold no strong colour, `grey` when the point has none), TimelineNotFound, AssetNotFound, or the Binary* errors when ffmpeg cannot be fetched.",
    params: z.strictObject({
      cwd: CwdParam,
      timeline: TimelineIdSchema,
      clip: z.string().min(1).describe("Media clip id on a video track, as `timeline.show` reports it."),
      at: z.number().nonnegative().optional().describe("Timeline seconds of the frame to read, inside the clip. Default: its middle."),
      x: z.number().min(0).max(1).optional().describe("Point on the frame, fraction from the left. With `y`."),
      y: z.number().min(0).max(1).optional().describe("Point on the frame, fraction from the top. With `x`."),
      view: ViewParam,
    }),
    result: z.object({
      ...ViewedShape,
      timeline: z.string(),
      clip: z.string(),
      asset: z.string(),
      at: z.number().describe("Timeline seconds of the frame read, 3 decimals."),
      color: z.string().describe("`#rrggbb`, for `chromaKey` `color`."),
      share: z.number().nullable().describe("Share of the picture's edges that colour covers, 0 to 1; null for a point."),
    }),
  },
  "grade.analyze": {
    description:
      "Measure the picture of a media or generated clip and suggest a colour correction (ADR 0031), without changing anything: the clip's SOURCE frames " +
      "(before its own grade, crop and placement) are read through ffmpeg `signalstats` at video levels, and the answer is the " +
      "measured `levels` (luma min, 10th percentile, mean, 90th percentile, max; saturation; warmth; tint), the clip's `current` grade, and a " +
      "`suggestion` in the fields of `clip.set` `grade` (`exposure`, `temperature`, `tint`, `contrast`, `saturation`, absolute numbers for the source: a correction the clip already sets and the source does not need comes back neutral, so applying it replaces the clip's own), " +
      "also as `flags` for `clip set`. Never applied: look at the result, then `clip.set` with `grade` (or `clip set --grade-*`) and check the look with " +
      "`frame`. The correction comes first and the LUT after it (ADR 0031: correct first, then style), so a suggestion leaves the clip's LUT alone. It is a first pass " +
      "from a grey-world reading, bounded (at most 1 stop of exposure, 0.4 of white balance, contrast 0.8 to 1.25, saturation 0.85 to 1.2, nothing " +
      "when the picture is within the targets or has no range) and never pushes the highlights into clipping: judge it by eye, a sunset is meant " +
      "to be warm. Scope: `at` (timeline seconds) measures one frame; `from` and `to` (timeline seconds inside the clip) measure `samples` frames " +
      "spread evenly over that part; with none of them the whole clip, `samples` frames (a still is one frame). Footage tagged or named as LOG or HDR " +
      "gets a warning: its levels are flat by design. A generated clip (hyperframes, blender, ...) is measured from its cached DRAFT render, " +
      "the picture before its own grade (`asset` is null, `kind` `generated`); a missing render is queued and waited for, as `frame` does, " +
      "so the first call can take as long as that render; a render with transparency is refused (`has-alpha`: its levels would count the empty parts as black; transparency is only known once the render exists, so the refusal can follow a render that stays cached), " +
      "and so is a nested timeline (`nested`): analyze a clip inside it. Writes no project file, takes about a second for a few frames. " +
      "Example: `{ timeline: \"main\", clip: \"c_1a2b3c\" }`. Fails with ClipNotFound (no such clip on a video track), InvalidOperation (reason `nested`: a nested timeline; `not-gradable`: a multicam shot; `has-alpha`: a generated clip whose render has transparency; `no-render`: no render came back for a generated clip; " +
      "a frame or range outside the clip, `at` with `from`/`to`, a source with no picture), ClipRenderFailed (a generated clip that cannot be rendered), TimelineNotFound, AssetNotFound, or the Binary* errors when ffmpeg cannot be fetched.",
    params: z.strictObject({
      cwd: CwdParam,
      timeline: TimelineIdSchema,
      clip: z.string().min(1).describe("Media or generated clip id on a video track, as `timeline.show` reports it."),
      at: z.number().nonnegative().optional().describe("Timeline seconds of the one frame to measure, inside the clip. Not with `from` or `to`."),
      from: z.number().nonnegative().optional().describe("Timeline seconds where the measured part starts. Default: the clip's start."),
      to: z.number().nonnegative().optional().describe("Timeline seconds where the measured part ends. Default: the clip's end."),
      samples: z
        .int()
        .min(1)
        .max(GRADE_ANALYZE_MAX_SAMPLES)
        .default(GRADE_ANALYZE_DEFAULT_SAMPLES)
        .describe(`Frames to measure over a range, at the middle of equal parts of it. Default ${GRADE_ANALYZE_DEFAULT_SAMPLES}, at most ${GRADE_ANALYZE_MAX_SAMPLES}.`),
      view: ViewParam,
    }),
    result: z.object({ ...ViewedShape, ...GradeAnalyzeResultSchema.shape }),
  },
  "grade.looks": {
    description:
      "The built-in colour looks (ADR 0031 decision 8): `warm`, `cool`, `filmic`, `punchy`, `faded`, `mono`, each a name, a one-line summary and the " +
      "correction numbers it sets (`exposure`, `temperature`, `tint`, `contrast`, `saturation`; no LUT file, nothing bundled). A look is only numbers: " +
      "keep one by passing them to `clip.set` `grade` (the CLI's `clip set --grade-look <name>` does it), after which the clip holds its own copy; " +
      "see it first on one frame with `grade.compare` (`looks: [{ look: \"warm\" }]`). Judgment, not colour science: a starting point for Rec.709 footage, " +
      "to look at and adjust. Reads a fixed table: needs no project and writes nothing. Example: `{}`.",
    params: z.strictObject({}),
    result: GradeLooksResultSchema,
  },
  "grade.compare": {
    description:
      "Pick a colour look by eye (ADR 0031): render one frame of a media, generated or nested timeline clip under up to " +
      `${GRADE_COMPARE_MAX_LOOKS} candidate \`looks\` next to a neutral baseline and write them as one labelled PNG contact image. ` +
      "Each look is a whole grade in the fields of `clip.set` `grade` (`exposure`, `temperature`, `tint`, `contrast`, `saturation`, `lut`, `lutMix`) plus an optional `name`, " +
      "drawn in place of the clip's own grade (fields left out are neutral, not the clip's); `look` names a built-in look (`grade.looks`) whose numbers it starts " +
      "from, the fields given win (`{ look: \"warm\", saturation: 1.1 }`).Tile 1 is the clip with no grade (`neutral`); tile 2 its " +
      "stored grade (`current`) when it has one; then the looks in order. Every tile is the whole composed frame as `frame` renders it " +
      "(export compiler, layers above, captions), so what you pick is what exports (a generated clip is drawn from its cached render, the draft when its final is not made yet, with that said in `warnings`; the sheet may wait for a missing render, as `frame` does; a nested timeline is drawn flattened, its grade over its own clips'). Never changes the timeline: keep a look with `clip.set` `grade` " +
      "(each tile's `flags` are the `clip set` flags). Correct first (`grade.analyze` suggests a correction: compare it as a look), then style with LUTs. " +
      "`at` (timeline seconds inside the clip) picks the frame, default the clip's middle; `out` the PNG (default " +
      "`.frameshell/grade/compare-<clip>-<frame>.png`, replaced by the next call on that frame); `tileWidth` the width of one tile. Takes about a second per tile. " +
      'Example: `{ timeline: "main", clip: "c_1a2b3c", looks: [{ name: "warm", temperature: 0.25, saturation: 1.1 }, { name: "teal", lut: "luts/teal.cube", lutMix: 0.6 }] }`. ' +
      "Fails with ClipNotFound (no such clip on a video track), InvalidOperation (reason `not-gradable`: a multicam shot; `at` outside the clip), NestedTimelineUnavailable (a nested clip with no `duration` whose timeline file is missing, invalid or cyclic), InvalidParams (a look's LUT " +
      "outside the project, missing or not a 3D `.cube`; a `look` that is not a built-in one, naming the valid ones), FormatNotFound, TimelineNotFound, AssetNotFound, or the Binary* errors when ffmpeg cannot be fetched.",
    params: z.strictObject({
      cwd: CwdParam,
      timeline: TimelineIdSchema,
      clip: z.string().min(1).describe("Media, generated or nested timeline clip id on a video track, as `timeline.show` reports it."),
      looks: z
        .array(GradeLookSchema)
        .min(1)
        .max(GRADE_COMPARE_MAX_LOOKS)
        .describe(`Candidate grades, 1 to ${GRADE_COMPARE_MAX_LOOKS}, drawn in this order after the baseline.`),
      at: z.number().nonnegative().optional().describe("Timeline seconds of the frame, inside the clip. Default: the clip's middle frame."),
      out: z
        .string()
        .regex(/\.png$/i, { message: "must be a `.png` file" })
        .optional()
        .describe("PNG to write, absolute or relative to `cwd`; its folder is created. Default `.frameshell/grade/compare-<clip>-<frame>.png` in the project."),
      tileWidth: z
        .int()
        .min(GRADE_COMPARE_MIN_TILE_WIDTH)
        .max(GRADE_COMPARE_MAX_TILE_WIDTH)
        .default(GRADE_COMPARE_DEFAULT_TILE_WIDTH)
        .describe(
          `Width of one tile, px, ${GRADE_COMPARE_MIN_TILE_WIDTH} to ${GRADE_COMPARE_MAX_TILE_WIDTH}; its height follows the frame. Default ${GRADE_COMPARE_DEFAULT_TILE_WIDTH}.`,
        ),
      projectFormat: FormatIdSchema.optional().describe("Format of the project to lay the frame out in (`format.list`), e.g. `9x16`. Default: the primary format."),
      view: ViewParam,
    }),
    result: z.object({ ...ViewedShape, ...GradeCompareResultSchema.shape }),
  },
  "audio.bakes": {
    // The app's preview only: export bakes what it needs itself, so an agent never has to wait on this.
    internal: true,
    description:
      "Baked sound (ADR 0031) of every media clip with audio effects on a timeline, nested timelines flattened: one entry per asset and " +
      "chain. Bakes neither ready nor failed are queued as background `audio-fx` jobs; the preview plays the dry sidecar until `ready`. " +
      "Fails with TimelineNotFound or InvalidProjectFile.",
    params: z.strictObject({ cwd: CwdParam, timeline: TimelineIdSchema, view: ViewParam }),
    result: z.object({
      timeline: z.string(),
      revision: z.int().describe("Revision of the timeline read (the proposal's with `view: proposal`)."),
      bakes: z.array(AudioBakeSchema).describe("In track then time order of their first clip."),
    }),
  },
  "matte.status": {
    // The app's preview only: export and frame captures make the mattes they need themselves (`matte.prepare` for agents).
    internal: true,
    description:
      "Subject matte (ADR 0032) of every video asset a subject layer of a timeline plays (the plates of tracks `behind` one, nested " +
      "timelines flattened). Mattes neither ready nor failed are queued as background `matte` jobs; the preview draws the plate " +
      "without its subject until `ready`. Fails with TimelineNotFound or InvalidProjectFile.",
    params: z.strictObject({ cwd: CwdParam, timeline: TimelineIdSchema, view: ViewParam }),
    result: z.object({
      timeline: z.string(),
      revision: z.int().describe("Revision of the timeline read (the proposal's with `view: proposal`)."),
      mattes: z.array(MatteStateSchema).describe("One per asset, in track then time order of its first subject clip."),
    }),
  },
  "clip.live": {
    // The app's preview only: a page to load in an iframe is of no use to an agent, so no MCP tool or CLI command.
    internal: true,
    description:
      "Live page of one generated clip (ADR 0010), which the app's preview plays while the clip's render is not ready. " +
      "`clip` is an id as `clip.renders` reports it (`<nested clip>/<clip>` inside a nested timeline). Never writes project " +
      "files. Fails with LiveUnavailable (no adapter, adapter without live preview, or the adapter failed), ClipNotFound, " +
      "TimelineNotFound, OutsideProject (the adapter's page escapes the project).",
    params: z.strictObject({ cwd: CwdParam, timeline: TimelineIdSchema, clip: z.string().min(1).describe("Clip id as `clip.renders` reports it.") }),
    result: z.object({
      clip: z.string(),
      root: z.string().describe("Project-relative, `/`-separated directory the page may load files from."),
      entry: z.string().describe("Project-relative, `/`-separated HTML file inside `root`."),
      head: z.string().describe("Script to insert at the start of the entry's `<head>`; defines `window.frameshellLive`."),
      key: z.string().describe("The clip's render cache key now: when `clip.renders` reports another, ask again."),
      elementCss: z
        .string()
        .optional()
        .describe("Sheet of the clip's `elements` (ADR 0021), which the page's bridge applies; absent when the clip has none."),
      styleCss: z
        .string()
        .optional()
        .describe(
          "The project style's token sheet (ADR 0028), inserted first in the page's `<head>` as the render gets it; absent " +
            "without `style.json` or when the clip's adapter does not apply style tokens.",
        ),
    }),
  },
  "context.write": {
    // The app's Chat about this only: it may not write under `.frameshell/` itself (the daemon is the only writer).
    internal: true,
    description:
      "Write one Chat about this details file (ADR 0011) into `.frameshell/context/`: what a pick or a preview region points at " +
      "(layers, element facts), for the agent to read from the reference line. Regenerable and gitignored; `gc` deletes " +
      "files older than 7 days. Replaces a file of the same name. Fails with OutsideProject when `.frameshell/context` leaves the project.",
    params: z.strictObject({
      cwd: CwdParam,
      name: z
        .string()
        .regex(/^e_\d+_\d+\.json$/)
        .describe("File name `e_<frame>_<n>.json`: program frame of the pick, its place in the selection (1-based)."),
      content: z.string().max(1_000_000).describe("JSON text to write."),
    }),
    result: z.object({ path: z.string().describe("Project-relative path written, e.g. `.frameshell/context/e_0421_1.json`.") }),
  },
} as const satisfies Record<string, MethodSpec>;
