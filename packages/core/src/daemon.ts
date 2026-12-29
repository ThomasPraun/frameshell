import { createRequire } from "node:module";
import { type Server, type Socket, createServer } from "node:net";
import { readFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { coreVersion } from "./version.js";
import {
  type ConfigDoc,
  ErrorCode,
  type EventName,
  type EventParams,
  type HandshakeResult,
  type JobInfo,
  type JsonRpcRequest,
  type MatteStateInfo,
  type MethodName,
  type MethodResult,
  type OpenTransaction,
  PROTOCOL_VERSION,
  type Progress,
  agentAuthor,
  RpcError,
  type ValidatedParams,
  type AppDirs,
  PROPOSAL_WAIT_DEFAULT_S,
  INBOX_WAIT_DEFAULT_S,
  type SnapToKind,
  type TimelineViewName,
  assertSocketPathFits,
  isMethodName,
  methods,
  parseRequest,
  readMessages,
  resolveAppDirs,
  writeMessage,
} from "@frameshell/protocol";
import {
  BUILTIN_FORMATS,
  CREDITS_FILE,
  type CaptionPhrase,
  type DuckSettings,
  type AnyClip,
  type MediaClip,
  type MulticamGroup,
  type ProgramTrack,
  type FormatEntry,
  type ProjectConfig,
  type ShotClip,
  type Timeline,
  type Transcript,
  GRADE_LOOKS,
  REQUIREMENTS_FILE,
  STYLE_FILE,
  USER_STYLES_DIR,
  createTimeline,
  cueTokens,
  findPerson,
  parseProjectConfig,
  parseRequirementsFile,
  parseStyleFile,
  parsePointerTrack,
  isShotClip,
  parseTimeline,
  pictureCut,
  pointerFileOf,
  projectFormats,
  resolveStyle,
  sameAspect,
  followedAssets,
  subtitleTracks,
  subtitleWords,
  DEFAULT_TRANSCRIPTION_PROVIDER,
} from "@frameshell/schema";
import { clipTime, keyedValueAt, placementAt } from "@frameshell/schema/composite";
import { parseCaptionText, readCaptionFile, resolveCaptions } from "./timeline/captions.js";
import { runDoctor } from "./binaries/doctor.js";
import { CreditsService, readCredits } from "./credits/service.js";
import { EncoderCache } from "./encoders/probe.js";
import type { MatteSource } from "./export/compiler.js";
import { ExportService, readTranscriptFile, subjectAssets } from "./export/service.js";
import { BatchService } from "./batch/service.js";
import { findClip } from "./batch/variant.js";
import { EventHub, type EventSink } from "./events.js";
import { canonicalPath, canonicalPathSync, exists, sha256File, writeJsonAtomic, writeTextAtomic } from "./fs-util.js";
import { BinaryManager, type ProjectBinaries, inUse } from "./binaries/manager.js";
import { type JobContext, JobQueue, type JobRequest } from "./jobs/queue.js";
import { listenCleaningStaleSocket } from "./listen.js";
import { cleanupLabel, planTimelineCleanup } from "./cleanup/run.js";
import { musicCandidatesLabel, planMusicCandidates } from "./music/candidates.js";
import { musicPickLabel, planMusicPick } from "./music/pick.js";
import { MUSIC_ENTRY_FADE_MS } from "./music/entry-fade.js";
import { type GridWord, musicGridLabel, planGridMoves } from "./music/grid-moves.js";
import { musicFitLabel, planMusicFit } from "./music/run.js";
import { musicShapeLabel, planMusicShape } from "./music/shape-run.js";
import { type Span, dipCurve, speechStretches, voiceRuns } from "./media/duck.js";
import { BeatsStore, beatsFileOf, formatBeatsFile, ownBeatsFile, resolveBeatsFile, summarizeBeats } from "./media/beats-store.js";
import { EnergyStore } from "./media/energy-store.js";
import { LoudnessStore } from "./media/loudness-store.js";
import { AUDIO_INSPECT_LANES, type AudioFacts, AudioInspector } from "./media/audio-inspect.js";
import { planLevels } from "./media/loudness-plan.js";
import { MediaService } from "./media/service.js";
import { AudioFxService } from "./media/audio-fx.js";
import { probeMedia } from "./media/ffmpeg.js";
import { type TurnsSource, groupTurns } from "./multicam/group-turns.js";
import { MotionStore, groupMotion } from "./multicam/motion.js";
import { humanShots, loadDirectorRules, lowShots, unknownWeights } from "./multicam/direct.js";
import { readJournal, timelinesHolding } from "./history/journal.js";
import { historyElsewhere } from "./history/revert.js";
import { measureAngles, syncReport } from "./multicam/measure.js";
import { analyseGallery } from "./multicam/gallery.js";
import { FACE_SAMPLE_HZ, type FacePoint, type FaceScanner, proposeReframeKeys, yunetWorkerScanner } from "./multicam/faces.js";
import { planReframe, reframeTarget } from "./reframe.js";
import { ZOOM, planZoom, screenShotOf } from "./zoom.js";
import {
  FACE_DETECTION_MODEL,
  FACE_RECOGNITION_MODEL,
  ONNX_RUNTIME_WEB,
  PHOTO_SEGMENTATION_DECODER_MODEL,
  PHOTO_SEGMENTATION_ENCODER_MODEL,
  SPEAKER_EMBEDDING_MODEL,
  VIDEO_MATTE_MODEL,
} from "./binaries/manifest.js";
import { matteKey, mattePaths, readMatteInfo, type MatteInfo } from "./matte/cache.js";
import { computeMatte } from "./matte/job.js";
import type { PlaneSize } from "./matte/refine.js";
import { fullMatteSize } from "./matte/video.js";
import { MATTE_MODEL_PIN } from "./matte/models.js";
import { workerSegmentEngine } from "./segment/engine.js";
import type { SegmentEngine } from "./segment/segmenter.js";
import { MAX_REVERSED_S, freeAssetName, keysFrom, renderReversed, renderStill } from "./media/derive.js";
import { MAX_STABILIZED_S, STABILIZED_HANDLE_S, renderStabilized, transcriptOfStretch } from "./media/stabilize.js";
import { checkMask, cutoutTransform, isMediaClip, renderCutout, resolveMask } from "./segment/cutout.js";
import { SEGMENT_MODEL_PIN, SegmentService } from "./segment/service.js";
import { type GallerySource, galleryReport, planGallery } from "./multicam/gallery-plan.js";
import { projectFormat, type ProjectFormat } from "./media/format.js";
import { ClipRenderer, listTimelineIds } from "./clips/renderer.js";
import { TextFitChecker } from "./clips/text-fit.js";
import { ClipVerifier } from "./clips/verify.js";
import { buildCatalog } from "./plugins/catalog.js";
import { PluginHost } from "./plugins/host.js";
import { type FaceScans, PeopleService, type VoicePrinter } from "./people/service.js";
import { readProjectFaceScans, scanFileFaces, scanProjectFaces } from "./people/scan-run.js";
import { type PeopleScanner, peopleScanWorker } from "./people/scan.js";
import { type VoiceEmbedder, campplusWorkerEmbedder } from "./people/voice-embed.js";
import { computeVoicePrints, voiceKey } from "./people/voices.js";
import { fileUses } from "./file-uses.js";
import { FormatService, builtinFormatInfos, formatInfos, formatNotFound, projectConfigDocument } from "./formats.js";
import { ConfigJournal, readConfigJournal } from "./config/journal.js";
import { applyConfigPatch, configHash, diffConfig } from "./config/patch.js";
import { CONFIG_FILES, ConfigWatcher, DirectConfigEdits } from "./config/direct-edits.js";
import { FORMAT_RULES, formatState, formatsFromState } from "./config/project-doc.js";
import { configReverted } from "./config/revert.js";
import { PROJECT_FILE, ProjectRegistry, readEnclosingProject } from "./projects.js";
import { syncedFolder } from "./synced-folder.js";
import { FileTransactionStore, TransactionTracker, isTouchedTimeline } from "./history/transactions.js";
import { ReviewSwitch } from "./proposals/review-switch.js";
import { IdempotencyCache } from "./idempotency.js";
import { checkScript } from "./scripts/check.js";
import { AGENT_SKILLS_DIR } from "./plugins/skills.js";
import { CORE_SKILL_NAME, installCoreSkill } from "./skills/install.js";
import { coreSkillState, refreshCoreSkill } from "./skills/refresh.js";
import { assembleShoot, planScenes } from "./shoot/assemble.js";
import { ShootService } from "./shoot/service.js";
import {
  type SessionTake,
  ffmpegRangeExtractor,
  readTakeWords,
  standInProvider,
  standInWords,
  takeWordsPath,
  transcribeTake,
  writeSessionTranscripts,
} from "./shoot/session.js";
import { outlineScript } from "./scripts/outline.js";
import { readStyleFile } from "./style/read.js";
import { styleConfigDocument, styleState } from "./style/doc.js";
import { StyleService } from "./style/service.js";
import type { OperationRequest } from "./timeline/engine.js";
import { TimelineService, type TxRef, projectPath, timelinePath } from "./timeline/service.js";
import { FrameGrid } from "./timeline/grid.js";
import { NestedTimelineError, clipEnd, timelineDuration } from "./timeline/timing.js";
import { TimelineWatcher } from "./timeline/watcher.js";
import { energySnapper } from "./timeline/snap.js";
import { snapRequest, tempoGrid } from "./timeline/tempo.js";
import { type GridLoader, type WordLoader, onceWords, resolveTimeRefArg, resolveTimeRefAsync } from "./timeline/time-ref.js";
import { readTimelineWords } from "./transcripts/timeline-words.js";
import { announceTranscription } from "./transcripts/announce.js";
import { BeatsWatcher } from "./media/beats-watcher.js";
import { type AudioExtractor, extractAudioWithFfmpeg } from "./transcripts/audio.js";
import { type Diarizer, diarizeAsset } from "./transcripts/speakers.js";
import { ModelRegistry, notRegistered } from "./transcripts/model-registry.js";
import { type TranscriberTools, providerContext, resolveAsset, resolveTranscript, transcribeAsset } from "./transcripts/transcriber.js";
import { requireLocalTranscription } from "./transcripts/consent.js";
import { sourceTranscripts, verifyExport } from "./transcripts/verify.js";
import { UiBroker } from "./ui/broker.js";
import { AgentTargets } from "./targets/inbox.js";
import { writeContext } from "./context.js";
import { InspectService } from "./inspect/service.js";
import { readNestedFile, resolveNested } from "./timeline/nested.js";
import { compareSound } from "./review/sound-diff.js";
import type { GenerationProvider, SpeechProvider } from "@frameshell/plugin-api";
import { GenerationService, type GenerationServiceOptions } from "./generation/service.js";
import { COMMAND_SPEECH_PROVIDER, commandNotConfigured, readCommandSpeechProvider } from "./voiceover/command.js";
import { type VerifyServices, canceledBeforeStart as voiceoverCanceledBeforeStart, generateVoiceover } from "./voiceover/generate.js";
import { planVoiceoverCaptions, runCaptionsPlan } from "./voiceover/captions.js";
import { planVoiceoverPlacement, runVoiceoverPlan } from "./voiceover/place.js";
import { type SfxRequest, generateSfx } from "./sound/generate.js";
import { allWarnings, planSounds, runPlan } from "./sound/place.js";
import { sectionStarts } from "./sound/music.js";
import { planMusic, runMusicPlacement } from "./sound/music-place.js";
import { generateMusic } from "./sound/music-take.js";
import { ReviewService } from "./review/service.js";
import { RequirementsService } from "./review/requirements-change.js";
import { requirementsConfigDocument, requirementsFromState, requirementsState } from "./review/requirements-doc.js";
import { AnalyzeService } from "./analyze/service.js";
import { ChromaDetector } from "./chroma/detect.js";
import { GradeAnalyzer } from "./grade/analyze.js";
import { ClipComparer } from "./clips/compare.js";
import { scriptLanguage } from "./shoot/language.js";
import { GradeComparer } from "./grade/compare.js";
import { BrandService, type BrandServiceOptions } from "./brand/capture.js";
import { checkCaptureUrl } from "./brand/policy.js";
import { ProvidedCredentials } from "./credentials.js";

/** Version reported in the handshake: the core package's, or the packaged app's release version ({@link coreVersion}). */
export const DAEMON_VERSION: string = coreVersion(dirname(createRequire(import.meta.url).resolve("../package.json")));

/** Five minutes: long enough to span an agent's think time between CLI calls. */
export const DEFAULT_IDLE_TIMEOUT_MS = 5 * 60_000;

/** An ingested asset's content and proxy, and the size of the full-size matte to make too (null: none). */
type MatteReady = { hash: string; proxy: string; full: PlaneSize | null };

/** Options for {@link startDaemon}. */
export interface DaemonOptions {
  /** Unix socket path or Windows pipe name; see `resolveSocketPath`. */
  socketPath: string;
  /**
   * Exit after this long with no connected clients and no queued or running
   * jobs. Counted from start, from each last disconnect and from the end of
   * the last job. `Infinity` disables.
   */
  idleTimeoutMs?: number;
  /** Per-user directories: binaries, global config, trust. Defaults to `resolveAppDirs()`. */
  dirs?: AppDirs;
  /** Native binaries. Defaults to a manager over {@link DaemonOptions.dirs} and the pinned manifest. */
  binaries?: BinaryManager;
  /** Background jobs (ingest) run at once. Default 2: each ffmpeg already uses every core. */
  jobConcurrency?: number;
  /** Audio extraction for `transcribe` and for energy snapping of assets without sidecar. Defaults to ffmpeg from {@link DaemonOptions.binaries}. */
  extractAudio?: AudioExtractor;
  /** Speaker diarization for `transcribe.speakers`. Defaults to sherpa-onnx segments and CAM++ on ONNX Runtime Web from {@link DaemonOptions.binaries}. */
  diarize?: Diarizer;
  /** Face scan of one angle for `multicam.faces`. Defaults to YuNet on ONNX Runtime Web from {@link DaemonOptions.binaries}, in a worker thread. */
  faceScanner?: FaceScanner;
  /** Face scan of one video for `people.scan`. Defaults to YuNet and SFace on ONNX Runtime Web from {@link DaemonOptions.binaries}, in a worker thread. */
  peopleScanner?: PeopleScanner;
  /** Speaker embeddings for `people.suggest` voice prints. Defaults to CAM++ on ONNX Runtime Web from {@link DaemonOptions.binaries}, in a worker thread. */
  voiceEmbedder?: VoiceEmbedder;
  /** Photo segmentation model for `segment.prepare`. Defaults to MobileSAM on ONNX Runtime Web from {@link DaemonOptions.binaries}, in a worker thread. */
  segmentEngine?: SegmentEngine;
  /**
   * End-to-end tests only: takes recorded in the app are "heard" as their scene's words without its last line
   * ({@link standInWords}) instead of being transcribed. Default false.
   */
  shootStandIn?: boolean;
  /**
   * Speech providers built into this daemon (ADR 0034), usable in every project, trusted or not; looked up before
   * plugin providers. `frameshelld` adds the stand-in under `FRAMESHELL_SPEECH_STAND_IN=1`. Default none.
   */
  speechProviders?: readonly SpeechProvider[];
  /**
   * Video generation providers built into this daemon (ADR 0054), looked up before plugin providers. `frameshelld`
   * adds the stand-in under `FRAMESHELL_GENERATION_STAND_IN=1`. Default none.
   */
  generationProviders?: readonly GenerationProvider[];
  /** Tests only: faster status checks and a fake download for generations. */
  generationTuning?: Pick<GenerationServiceOptions, "pollMs" | "fetch">;
  /**
   * Tests only: `matte.prepare` takes whatever is brighter than mid-gray as the subject (`standInMatte`) and
   * names the model `stand-in`, so nothing is downloaded. Default false.
   */
  matteStandIn?: boolean;
  /**
   * Tests only: fake DNS and dial for the brand capture proxy (ADR 0044), so a local fixture site stands for a
   * public one. The address policy itself is never relaxed. Default: the system resolver and real connections.
   */
  brandNetwork?: BrandServiceOptions["network"];
  /** Video segments a render encodes at once. Default: half the cores, 1 to 4. */
  renderParallelism?: number;
  /** Render video segment length in seconds. Default 10. */
  renderSegmentSeconds?: number;
  /**
   * Operations from one terminal session join one transaction until this long
   * passes without one (SPEC §6.2). Default {@link DEFAULT_TX_IDLE_GAP_MS}.
   */
  txIdleGapMs?: number;
  /** Transaction clock in epoch ms (idle gaps, auto-commit deadlines). Default `Date.now`. Tests skew it to pass deadlines without waiting. */
  txNow?: () => number;
  /**
   * Environment `credentials.provide` writes secrets into and the plugins read them from (ADR 0050). Default
   * `process.env`; tests pass a plain object so daemons in one process stay apart.
   */
  env?: Record<string, string | undefined>;
}

/** Running daemon handle. */
export interface Daemon {
  readonly socketPath: string;
  /** Resolves once the daemon has stopped, by idle timeout or {@link Daemon.close}. */
  readonly closed: Promise<void>;
  /** Stop listening, drop clients, release the socket. Idempotent. */
  close(): Promise<void>;
}

/** Per-connection identity from the handshake. */
interface Caller {
  client: string;
  session: string | null;
  /** Agent the client named in its handshake; null = none; undefined = the app's tag of its session decides. */
  agent?: string | null | undefined;
}

/** Per-request services. `progress` sends `progress` notifications for this request; no-op for notifications. */
interface RequestContext {
  progress(update: Progress): void;
  /** This connection, as the target of its event subscriptions. */
  sink: EventSink;
  /** Aborts when this connection closes: work that only this client waits for stops with it. */
  closed: AbortSignal;
}

/** One handler per registry method; params arrive already validated. */
type Handlers = {
  [M in MethodName]: (params: ValidatedParams<M>, caller: Caller, request: RequestContext) => Promise<MethodResult<M>>;
};

/**
 * Methods `binaries.remove` does not wait for: the removal itself, the handshake, and the waits that only block on
 * the person (they hold no download).
 */
const NOT_USING_DOWNLOADS: ReadonlySet<string> = new Set(["handshake", "binaries.remove", "proposal.wait", "inbox.wait"]);

/**
 * Start frameshelld on `socketPath`.
 *
 * Rejects with code `EADDRINUSE` when a live daemon already owns the socket,
 * or `ENAMETOOLONG` when the unix socket path exceeds the OS limit.
 * A stale unix socket left by a crashed daemon is removed first.
 */
export async function startDaemon(options: DaemonOptions): Promise<Daemon> {
  const { socketPath } = options;
  assertSocketPathFits(socketPath);
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  const startedAt = Date.now();
  const clients = new Set<Socket>();
  /**
   * Requests running now, on any connection, that may use a managed download (a frame capture, a clip check, an
   * import's probe): every method but {@link NOT_USING_DOWNLOADS}. `binaries.remove` waits for them as for jobs.
   */
  let requestsRunning = 0;
  const dirs = options.dirs ?? resolveAppDirs();
  const binaries = options.binaries ?? new BinaryManager(dirs);
  const encoderCache = new EncoderCache(binaries.dataDir);
  const models = new ModelRegistry(dirs.configDir);
  /** Binaries, pinned models and this machine's registered models for a transcription provider. */
  const transcriberTools = (overrides: ProjectBinaries): TranscriberTools => ({
    ensureBinary: (name, onProgress) => binaries.ensure(name, overrides, { onProgress }),
    ensureModel: (id, onProgress) => binaries.ensureModel(id, { onProgress }),
    userModel: (id, formats) => models.resolve(id, formats),
  });
  /** Model of a transcription when the caller names none: the project's, else this machine's default. */
  const configuredModel = async (config: ProjectConfig, providerId: string) =>
    config.transcription?.model ?? (await models.defaultFor(providerId));
  /**
   * Throw `ModelNotRegistered` for a model id that is neither registered here nor shipped by provider `providerId`
   * of the project at `dir`. Ids are not checked when the provider cannot be loaded, or does not list its models.
   */
  const checkModelId = async (model: string, providerId: string, dir: string | null) => {
    if ((await models.has(model)) || dir === null) return;
    const provider = await plugins.transcriptionProvider(dir, providerId).catch(() => null);
    if (!provider?.models || provider.models.some((pinned) => pinned.id === model) || provider.defaultModel === model) return;
    throw notRegistered(model, "unknown");
  };
  /**
   * The project's transcription provider for every caller but `transcribe`: refused unless it is local and free, so
   * nothing but a confirmed `transcribe` run ever uploads audio or costs money (ADR 0046 decision 8).
   */
  const localTranscription = async (dir: string, providerId: string, asset: string | null = null) =>
    requireLocalTranscription(await plugins.transcriptionProvider(dir, providerId), providerId, asset);
  const events = new EventHub();
  // Hub key of each root as jobs and media name it (the caller's spelling). `events.subscribe` keys by
  // `canonicalPath`: publishing under the raw root misses subscribers of another spelling (Windows 8.3
  // `RUNNER~1`, symlinks). Resolved synchronously, memoized per root: an event is written in the same tick as
  // its change, so no reply snapshotting a later state can overtake it.
  const hubKeys = new Map<string, string>();
  const publishFor = <E extends EventName>(event: E, root: string, params: EventParams<E>): void => {
    let key = hubKeys.get(root);
    if (key === undefined) hubKeys.set(root, (key = canonicalPathSync(root)));
    events.publish(event, key, params);
  };
  const jobs = new JobQueue({ concurrency: options.jobConcurrency ?? 2, onBusyChange: () => armIdleTimer() });
  jobs.watch(({ job }) => publishFor("job.progress", job.project, { project: job.project, job }));
  // Own queue: an export job waits for clip renders, which must never wait for its slot. One at a time: headless Chrome is heavy.
  const clipJobs = new JobQueue({ concurrency: 1, idPrefix: "j_c", onBusyChange: () => armIdleTimer() });
  clipJobs.watch(({ job }) => publishFor("job.progress", job.project, { project: job.project, job }));
  // Own queue: a generation waits minutes for a service without using this machine.
  const generationJobs = new JobQueue({ concurrency: 4, idPrefix: "j_g", onBusyChange: () => armIdleTimer() });
  generationJobs.watch(({ job }) => publishFor("job.progress", job.project, { project: job.project, job }));
  /** Jobs of every queue, oldest first. */
  const listJobs = (filter: { project: string; active?: boolean }) =>
    [...jobs.list(filter), ...clipJobs.list(filter), ...generationJobs.list(filter)].sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
  const projectBinaries = async (dir: string) => {
    const project = await readEnclosingProject(dir);
    return project ? { dir: project.dir, binaries: project.config.binaries } : undefined;
  };
  /** Root spelled as the project was opened, by canonical path: timeline events carry canonical roots. */
  const openedRoots = new Map<string, string>();
  const matteModel = options.matteStandIn === true ? "stand-in" : MATTE_MODEL_PIN;
  const media = new MediaService({
    binaries,
    jobs,
    matteModel,
    onAssetChanged: (root, path, asset) => publishFor("asset.changed", root, { project: root, path, asset }),
  });
  const audioFx = new AudioFxService({
    jobs,
    hash: (dir, asset) => media.hash(dir, asset),
    hasAudio: async (dir, asset) => (await media.probe(dir, asset)).audio !== null,
    ffmpeg: async (dir) => binaries.ensure("ffmpeg", await projectBinaries(dir)),
    timelines: (dir) => listTimelineIds(dir),
    flattened: async (dir, id) => {
      const parsed = parseTimeline(JSON.parse(await readFile(join(dir, "timelines", `${id}.json`), "utf8")));
      if (!parsed.ok) throw new Error(parsed.error);
      return resolveNested(dir, parsed.value);
    },
  });
  const segmentModel = options.segmentEngine?.model ?? SEGMENT_MODEL_PIN;
  const segmentation = new SegmentService({
    probe: (dir, asset) => media.probe(dir, asset),
    hash: (dir, asset) => media.hash(dir, asset),
    ffmpeg: async (dir, onProgress) => binaries.ensure("ffmpeg", await projectBinaries(dir), { onProgress }),
    engine: async (dir, onProgress) =>
      options.segmentEngine ??
      workerSegmentEngine({
        runtime: await binaries.ensure(ONNX_RUNTIME_WEB, await projectBinaries(dir), { onProgress }),
        encoder: await binaries.ensureModel(PHOTO_SEGMENTATION_ENCODER_MODEL, { onProgress }),
        decoder: await binaries.ensureModel(PHOTO_SEGMENTATION_DECODER_MODEL, { onProgress }),
      }),
  });
  const timelineWatcher = new TimelineWatcher({ onChange: (dir, id): Promise<void> => timelines.reconcile(dir, id) });
  // ADR 0036: hand edits of `formats` and of `style.json` become config operations.
  const configWatcher = new ConfigWatcher({ onChange: (dir, doc): Promise<void> => directConfigEdits.reconcile(dir, doc) });
  // ADR 0029: a beats file written, hand-edited or removed changes the grid of every timeline following that asset.
  const beatsWatcher = new BeatsWatcher({
    onChange: ({ root: dir, file, change, message }) => publishFor("beats.changed", dir, { project: dir, file, change, ...(message !== undefined ? { message } : {}) }),
  });
  /** Skill files updated on their own when a project opened, by canonical root, until `status` reports them. */
  const skillUpdates = new Map<string, string[]>();
  const projects = new ProjectRegistry({
    onOpen: (dir) => {
      // An unedited older copy of the agent skill becomes this version's; never blocks opening.
      void refreshCoreSkill(dir).then(
        (result) => {
          if (result.written.length + result.removed.length > 0) skillUpdates.set(canonicalPathSync(dir), [...result.written, ...result.removed]);
        },
        () => undefined,
      );
      media.attach(dir);
      timelineWatcher.attach(dir);
      configWatcher.attach(dir);
      beatsWatcher.attach(dir);
      const key = canonicalPathSync(dir);
      if (!openedRoots.has(key)) openedRoots.set(key, dir);
      clips.attach(openedRoots.get(key)!);
      void generations.attach(dir).catch(() => {});
    },
    writeTimeline: async (dir, id, content, author = "file") => {
      // The saver's transaction, like any operation of theirs (SPEC §6.2).
      const key = transactionKey(author);
      const tx = transactions.next(key);
      await transactions.touching(key, tx, { root: dir, timeline: id });
      if (await timelines.writeFile(dir, id, content, { author, tx })) await transactions.applied(key, tx);
      await settle(key, tx);
    },
    // ADR 0036: a `formats` change by file.write is a config operation of the writer, like `format add`.
    writeConfig: async (dir, content, author = "file") => {
      const key = transactionKey(author);
      const tx = transactions.next(key);
      await transactions.touching(key, tx, { root: dir, doc: "project" });
      if (await configJournal.serial(dir, () => writeProjectFile(dir, content, author, tx))) await transactions.applied(key, tx);
      await settle(key, tx);
    },
    // ADR 0036: a style.json or requirements.json write that changes a value is a config operation of the writer, like `style set`.
    writeKeyed: async (dir, doc, content, author = "file") => {
      const key = transactionKey(author);
      const tx = transactions.next(key);
      await transactions.touching(key, tx, { root: dir, doc });
      if (await configJournal.serial(dir, () => writeKeyedFile(dir, doc, content, author, tx))) await transactions.applied(key, tx);
      await settle(key, tx);
    },
  });
  const readProjectConfig = async (dir: string) => (await readEnclosingProject(dir))!.config;
  // ADR 0036: every project-config change goes through this journal, so history, revert and tx.abort cover it.
  const configJournal = new ConfigJournal({
    docs: {
      project: projectConfigDocument({ readConfig: readProjectConfig, writeFormats: (dir, list) => projects.writeFormats(dir, list) }),
      style: styleConfigDocument(),
      requirements: requirementsConfigDocument(),
    },
  });
  const directConfigEdits = new DirectConfigEdits({ journal: configJournal, sink: { directConfigEdit: (dir, doc, edit) => timelines.directConfigEdit(dir, doc, edit) } });
  const formats = new FormatService({
    readConfig: readProjectConfig,
    journal: configJournal,
    change: (dir, doc, who, make) => timelines.changeConfig(dir, doc, who, make),
  });
  const styles = new StyleService({
    userDir: join(dirs.configDir, USER_STYLES_DIR),
    journal: configJournal,
    change: (dir, doc, who, make) => timelines.changeConfig(dir, doc, who, make),
  });
  const requirements = new RequirementsService({ journal: configJournal, change: (dir, doc, who, make) => timelines.changeConfig(dir, doc, who, make) });
  /** File and keyed state of each config document a `file.write` replaces whole: the keys of a valid file, none of an invalid one. */
  const KEYED_FILES = {
    style: {
      file: STYLE_FILE,
      state: (raw: unknown) => {
        const parsed = parseStyleFile(raw);
        return styleState(parsed.ok ? parsed.value : null);
      },
    },
    requirements: {
      file: REQUIREMENTS_FILE,
      state: (raw: unknown) => {
        const parsed = parseRequirementsFile(raw);
        return requirementsState(parsed.ok ? parsed.value : null);
      },
    },
  } as const;
  /**
   * `file.write` of `style.json` or `requirements.json` (ADR 0036): a write that changes a value is a `file.write`
   * config operation of `author`, journaled before the file is written as given, or held whole by review mode. A write
   * that changes no value, or that replaces an invalid file (an edit the journal cannot key), is written at once.
   * Caller holds the config journal of `dir`. True when it changed a value.
   */
  const writeKeyedFile = async (dir: string, doc: keyof typeof KEYED_FILES, content: string, author: string, tx: TxRef): Promise<boolean> => {
    const { file } = KEYED_FILES[doc];
    const path = join(dir, file);
    const next = KEYED_FILES[doc].state(JSON.parse(content));
    const current = await configJournal.read(dir, doc).catch((error: unknown) => {
      if (error instanceof RpcError && error.code === ErrorCode.InvalidProjectFile) return null;
      throw error;
    });
    if (current === null || configHash(current) === configHash(next)) {
      await writeTextAtomic(path, content);
      return false;
    }
    await timelines.changeConfig(
      dir,
      doc,
      { author, tx },
      // At once `base` is the file's state; in a proposal, only what the write changed replays on its version.
      async (base, onDisk) => ({ op: "file.write", args: { path: file }, after: base === onDisk ? next : applyConfigPatch(base, diffConfig(onDisk, next), "after") }),
      { write: () => writeTextAtomic(path, content) },
    );
    return true;
  };
  /**
   * `file.write` of `frameshell.json` (ADR 0036): a change of `formats` is a `file.write` config operation of
   * `author`, journaled before the file is written, or held by review mode while the other keys are written at
   * once. Caller holds the config journal of `dir`. True when it changed formats.
   */
  const writeProjectFile = async (dir: string, content: string, author: string, tx: TxRef): Promise<boolean> => {
    const parsed = parseProjectConfig(JSON.parse(content));
    const next = formatState(parsed.ok ? parsed.value.formats : undefined);
    const current = await configJournal.read(dir, "project");
    if (configHash(current) === configHash(next)) {
      await projects.writeConfigText(dir, content);
      return false;
    }
    await timelines.changeConfig(
      dir,
      "project",
      { author, tx },
      // At once `base` is the file's state; in a proposal, only what the write changed replays on its version.
      async (base, file) => ({
        op: "file.write",
        args: { path: PROJECT_FILE },
        after: base === file ? next : applyConfigPatch(base, diffConfig(file, next, FORMAT_RULES), "after", FORMAT_RULES),
      }),
      { write: () => projects.writeConfigText(dir, content), uncovered: () => projects.writeConfigKeepingFormats(dir, content) },
    );
    return true;
  };
  const plugins = new PluginHost({
    dirs,
    pins: projects,
    // Plugins see changes the project watcher cannot (code outside the project): `clips` exists by the time any plugin loads.
    refreshRenders: (root) => void clips.refresh(root).catch(() => {}),
  });
  /** Managed (or project-overridden) ffmpeg for the project around `dir`. */
  const projectFfmpeg = async (dir: string) => {
    const project = await readEnclosingProject(dir);
    return binaries.ensure("ffmpeg", project ? { dir: project.dir, binaries: project.config.binaries } : undefined);
  };
  const energy = new EnergyStore({
    derivedAudio: (dir, rel) => media.derivedAudio(dir, rel),
    ffmpeg: projectFfmpeg,
    extractAudio: options.extractAudio,
  });
  const loudnessStore = new LoudnessStore({
    derivedAudio: (dir, rel) => media.derivedAudio(dir, rel),
    ffmpeg: projectFfmpeg,
    duration: async (dir, rel) => (await media.probe(dir, rel)).duration,
  });
  const audition = new AudioInspector({
    loudness: (dir, rel) => loudnessStore.reading(dir, rel),
    hash: async (dir, rel) => (await media.derivedAudio(dir, rel)).hash,
    duration: async (dir, rel) => (await media.probe(dir, rel)).duration,
    ffmpeg: projectFfmpeg,
  });
  const beats = new BeatsStore({
    derivedAudio: (dir, rel) => media.derivedAudio(dir, rel),
    ffmpeg: projectFfmpeg,
    extractAudio: options.extractAudio,
  });
  const motion = new MotionStore({ ffmpeg: projectFfmpeg });
  const gallery: GallerySource = {
    probe: (dir, asset) => media.probe(dir, asset),
    analyse: async (dir, asset, picture) => analyseGallery(await projectFfmpeg(dir), join(dir, ...asset.split("/")), picture),
  };
  const transactions = new TransactionTracker({
    idleGapMs: options.txIdleGapMs,
    ...(options.txNow ? { now: options.txNow } : {}),
    store: new FileTransactionStore(dirs.dataDir, socketPath),
    // Review mode (ADR 0019 §3): a closed transaction's proposal waits for review.
    onClosed: (_author, tx) => void timelines.ready(tx.id).catch(() => {}),
  });
  await transactions.restore();
  const review = new ReviewSwitch(dirs);
  const people = new PeopleService({
    onChanged: (dir, change, person) => publishFor("people.changed", dir, { project: dir, change, ...(person !== undefined ? { person } : {}) }),
  });
  /** Running `voiceover.generate` calls, by canonical project root: one at a time per project. */
  const voiceoverRuns = new Map<string, Promise<void>>();
  /**
   * Every `voiceover.generate` call in flight (running or waiting its turn), by the same key, with the connection that
   * made it: `voiceover.cancel` stops the calls of its own connection only, never another client's run.
   */
  const voiceoverCalls = new Map<string, Set<{ stop: AbortController; sink: EventSink }>>();
  /** Running `sound.sfx` calls, by canonical project root: one at a time per project, so two calls never write one take. */
  const soundRuns = new Map<string, Promise<void>>();
  /** Run sound work of project `dir` after the sound work already running there: takes are written one at a time. */
  const serialSound = <T>(dir: string, work: () => Promise<T>): Promise<T> => {
    const key = canonicalPathSync(dir);
    const run = (soundRuns.get(key) ?? Promise.resolve()).then(work);
    const settled = run.then(
      () => undefined,
      () => undefined,
    );
    soundRuns.set(key, settled);
    void settled.then(() => {
      if (soundRuns.get(key) === settled) soundRuns.delete(key);
    });
    return run;
  };
  /** Record generated take `file` of project `dir` as own work; true when the ledger holds it now. */
  const creditTake = async (dir: string, file: string) => {
    // Only a project that already keeps a ledger: a project of its own footage gets no export warnings from it (ADR 0038).
    if (!(await exists(join(dir, CREDITS_FILE)))) return false;
    const ledger = await readCredits(dir);
    if (!ledger.assets.some((entry) => entry.asset === file)) await credits.record(dir, [file], { licence: "own", author: "Frameshell sound synth" });
    return true;
  };
  /** One sound effect take of project `dir` (`sound.sfx`): written and imported, or found; its credit recorded when the project keeps a ledger. */
  const makeTake = (dir: string, spec: Pick<SfxRequest, "kind" | "variant" | "seed" | "pitch" | "length">) =>
    generateSfx({
      root: dir,
      ...spec,
      importAssets: (files) => media.import(dir, files, "copy"),
      credit: (file) => creditTake(dir, file),
    });
  /** Aborts provider calls when the daemon stops. */
  const voiceoverAbort = new AbortController();
  /** Transcriptions of takes recorded in the app, by `<root>\0<take>`: `shoot.session.end` waits for them. */
  const takeRuns = new Map<string, Promise<void>>();
  /** Why the last transcription of such a take failed, by the same key; gone once it runs again. */
  const takeFailures = new Map<string, { message: string; dir: string; script: string; take: SessionTake }>();
  const shoots = new ShootService({
    onChanged: (dir, script, change, take) => publishFor("shoot.changed", dir, { project: dir, script, change, ...(take !== undefined ? { take } : {}) }),
    analyzing: (dir, take) => takeRuns.has(`${dir}\0${take}`),
    failure: (dir, take) => takeFailures.get(`${dir}\0${take}`)?.message ?? null,
    transcription: async (dir) => {
      if (options.shootStandIn) return { provider: "stand-in", ready: true, problem: null };
      const provider = (await readEnclosingProject(dir))?.config.transcription?.provider ?? DEFAULT_TRANSCRIPTION_PROVIDER;
      return localTranscription(dir, provider).then(
        () => ({ provider, ready: true, problem: null }),
        (error: unknown) => ({ provider, ready: false, problem: (error as Error).message }),
      );
    },
    assetHash: async (dir, rel) => (await media.list(dir)).find((asset) => asset.path === rel)?.hash ?? null,
    timeline: async (dir, id) => (await exists(timelinePath(dir, id))) ? (await timelines.viewTimeline(dir, id, "current")).timeline : null,
  });
  /** Cached face scans of every file in `assets/`; content hashes come from the media index. */
  const faceScans =
    (dir: string): FaceScans =>
    async () =>
      readProjectFaceScans(
        dir,
        (await media.list(dir)).map((asset) => asset.path),
        async (d, rel) => (await media.derivedAudio(d, rel)).hash,
      );
  /** The face scanner of one project, built when a scan needs it: YuNet + SFace in a worker, the runtime and models fetched on first use. */
  const faceScanner = (dir: string, progress?: (update: Progress) => void) => async (): Promise<PeopleScanner> =>
    options.peopleScanner ??
    peopleScanWorker({
      runtime: await binaries.ensure(ONNX_RUNTIME_WEB, await projectBinaries(dir), { onProgress: progress }),
      detector: await binaries.ensureModel(FACE_DETECTION_MODEL, { onProgress: progress }),
      recognizer: await binaries.ensureModel(FACE_RECOGNITION_MODEL, { onProgress: progress }),
    });
  /** Voice prints of one project for one request; the speaker model is installed only when a print is not cached. */
  const voicePrinter = (dir: string, progress: (update: Progress) => void, cacheOnly = false): VoicePrinter => {
    const embed: VoiceEmbedder =
      options.voiceEmbedder ??
      (async (request) => {
        const project = await projectBinaries(dir);
        return campplusWorkerEmbedder({
          runtime: await binaries.ensure(ONNX_RUNTIME_WEB, project, { onProgress: progress }),
          model: await binaries.ensureModel(SPEAKER_EMBEDDING_MODEL, { onProgress: progress }),
        })(request);
      });
    return (wanted) =>
      computeVoicePrints({
        root: dir,
        wanted,
        embed,
        tools: { ensureBinary: async (name, onProgress) => binaries.ensure(name, await projectBinaries(dir), { onProgress }) },
        media: { derivedAudio: (rel, onProgress) => media.derivedAudio(dir, rel, onProgress) },
        extractAudio: options.extractAudio ?? extractAudioWithFfmpeg,
        progress,
        cacheOnly,
      });
  };
  /** Bytes the voice model (ONNX Runtime Web and CAM++) still has to download; 0 when installed or a test embedder stands in. */
  const voiceDownloadBytes = async (dir: string): Promise<number> => {
    if (options.voiceEmbedder) return 0;
    const runtime = await binaries.locate(ONNX_RUNTIME_WEB, await projectBinaries(dir));
    const model = await binaries.locateModel(SPEAKER_EMBEDDING_MODEL);
    const runtimeBytes = runtime.installed ? 0 : (runtime.pinned?.archives.reduce((sum, archive) => sum + archive.size, 0) ?? 0);
    return runtimeBytes + (model.installed ? 0 : model.pinned.size);
  };
  /** After an operation of `key` in `tx`: a proposal whose transaction is already over (no grouping) is ready. */
  const settle = async (key: string, tx: TxRef) => {
    if (!transactions.isOpen(key, tx)) await timelines.ready(tx.id);
  };

  /** The project's transcription provider as voiceover takes go through it (misread check, captions), like `transcribe`. */
  const takeTranscription = async (dir: string): Promise<VerifyServices> => {
    const config = await readProjectConfig(dir);
    const providerId = config.transcription?.provider ?? DEFAULT_TRANSCRIPTION_PROVIDER;
    return {
      providerId,
      provider: () => localTranscription(dir, providerId),
      model: config.transcription?.model ?? (await models.defaultFor(providerId)),
      language: config.transcription?.language ?? null,
      tools: transcriberTools({ dir, binaries: config.binaries }),
      extractAudio: options.extractAudio,
    };
  };

  /**
   * Run the steps `write` hands to `apply` as one transaction of the caller labelled `label` (joined to the caller's open
   * one, if any). Each step checks the revision its predecessor left: a person's edit in between fails the step
   * instead of writing onto a timeline they have changed.
   */
  const inOneTransaction = async <T extends { revision: number }>(
    op: string,
    at: { dir: string; cwd: string; timeline: string; caller: Caller; revision: number; label: string },
    write: (apply: (step: { op: string; args: object }) => Promise<{ revision: number; warnings: string[]; added: string[] }>) => Promise<T>,
  ): Promise<T & { tx: string }> => {
    const { dir, cwd, timeline, caller } = at;
    const key = authorOf(caller);
    const next = transactions.next(key, { standalone: true });
    const tx = transactions.isOpen(key, next) ? next : { id: next.id, label: at.label };
    await transactions.touching(key, tx, { root: dir, timeline });
    const author = journalAuthorOf(caller);
    try {
      let expected = at.revision;
      const written = await write(async (step) => {
        const request = step as OperationRequest;
        const result = await timelines.apply({
          root: dir,
          cwd,
          timeline,
          request,
          author,
          tx,
          prepare: async (current) => {
            if (current.revision !== expected) {
              throw new RpcError(ErrorCode.StaleRevision, `${op}: timeline ${timeline} changed from revision ${expected} to ${current.revision} while it was written. Check it with timeline show.`, {
                op,
                timeline,
                revision: expected,
                current: current.revision,
              });
            }
            return request;
          },
        });
        expected = result.revision;
        await transactions.applied(key, tx);
        return { revision: result.revision, warnings: result.warnings, added: result.changes.added };
      });
      return { ...written, tx: tx.id };
    } finally {
      await settle(key, tx);
    }
  };

  const replays = new IdempotencyCache();
  /** The beats file that records project-relative `asset`, or null when it was never measured. Throws `InvalidProjectFile` for a broken one. */
  const beatsOf = async (dir: string, asset: string) => (await ownBeatsFile(dir, asset))?.file ?? null;
  /** The words `timeline` plays (cleanup's placement of transcript words), for `word:` time references; a transcript of other content is stale. */
  const wordsOf = (dir: string, timeline: Timeline, fps: number) => readTimelineWords(dir, timeline, fps, (rel) => media.hash(dir, rel));
  /**
   * Word loader for a method that resolves TimeRefs of its own, one per call: however many `word:` references the call
   * holds, the words of one timeline state are read once.
   */
  const wordLoaderFor = (dir: string) => {
    const read = new WeakMap<Timeline, WordLoader>();
    return (loaded: { timeline: Timeline; fps: number }): WordLoader => {
      let load = read.get(loaded.timeline);
      if (!load) read.set(loaded.timeline, (load = onceWords(() => wordsOf(dir, loaded.timeline, loaded.fps))));
      return load;
    };
  };
  /**
   * Beat grid loader for a method that resolves TimeRefs of its own, one per call: however many `beat:`/`bar:`
   * references the call holds, the grid is read once, and again only when a reference reaches further than it did.
   */
  const gridLoaderFor = (dir: string) => {
    let grid: { horizon: number; result: Awaited<ReturnType<typeof tempoGrid>> } | undefined;
    return (loaded: { timeline: Timeline; fps: number }): GridLoader =>
      async (horizon) => {
        if (!grid || grid.horizon < horizon) grid = { horizon, result: await tempoGrid({ fps: loaded.fps, timeline: loaded.timeline, horizon, beatsOf: (asset) => beatsOf(dir, asset) }) };
        return grid.result;
      };
  };
  const timelines = new TimelineService({
    probe: (dir, asset) => media.probe(dir, asset),
    clipTypes: (dir) => plugins.clipTypes(dir),
    resolveEditPoint: (dir, fps) =>
      energySnapper({
        fps,
        hasAudio: async (asset) => (await media.probe(dir, asset)).audio !== null,
        profile: (asset) => energy.profile(dir, asset),
      }),
    // `root` is canonical, the hub's key; each connection gets `project` spelled as it subscribed.
    onChanged: ({ root, timeline, revision, author, changes, warnings }) => {
      events.publish("timeline.changed", root, { project: root, timeline, revision, author, changes, ...(warnings ? { warnings } : {}) });
      // A new or changed generated clip renders in the background (SPEC §6.5).
      const opened = openedRoots.get(root);
      if (opened) void clips.refresh(opened).catch(() => {});
    },
    onRejected: ({ root, ...rejection }) => events.publish("timeline.rejected", root, { project: root, ...rejection }),
    fileTx: () => transactions.next("file"),
    reviewEnabled: (dir) => review.enabled(dir),
    txOpen: (tx) => transactions.isOpenTx(tx),
    config: configJournal,
    beatsOf,
    wordsOf,
    onProposal: ({ root, endsTx, ...change }) => {
      events.publish("proposal.changed", root, { project: root, ...change });
      // A building proposal closed unapplied ends its transaction (ADR 0019 §7).
      if (endsTx) void transactions.drop(transactionKey(change.author), change.tx).catch(() => {});
    },
  });
  const builtInGenerators = options.generationProviders ?? [];
  const generations = new GenerationService({
    dataDir: dirs.dataDir,
    jobs: generationJobs,
    provider: async (dir, id) => builtInGenerators.find((provider) => provider.id === id) ?? plugins.generationProvider(dir, id),
    providers: async (dir) => [...builtInGenerators, ...(await plugins.generationProviders(dir))],
    ensureBinary: async (dir, name) => binaries.ensure(name, await projectBinaries(dir)),
    probe: async (dir, file, signal) => probeMedia(await binaries.ensure("ffprobe", await projectBinaries(dir)), file, signal),
    importAsset: (dir, file) => media.import(dir, [file], "copy"),
    ...options.generationTuning,
  });
  const credits = new CreditsService({ hash: (dir, rel) => media.hash(dir, rel) });
  const exports = new ExportService({
    jobs,
    provenance: (dir, assets) => credits.warnings(dir, assets),
    ffmpeg: async (dir) => {
      const project = await readEnclosingProject(dir);
      return binaries.ensure("ffmpeg", project ? { dir: project.dir, binaries: project.config.binaries } : undefined);
    },
    probe: (dir, asset) => media.probe(dir, asset),
    loadTimeline: (dir, id) => timelines.load(dir, id),
    nestedDuration: (dir, timeline, fps) => timelines.nestedDuration(dir, timeline, fps),
    pluginPresets: async (dir) => (await plugins.presets(dir)).presets,
    encoder: (ffmpeg) => encoderCache.pick(ffmpeg),
    clips: {
      check: (dir, timeline) => clips.check(clipRoot(dir), timeline),
      ensure: (dir, timeline, options) => clips.ensure(clipRoot(dir), timeline, options),
      finals: (dir, timeline, size, stillAt) => clips.finals(clipRoot(dir), timeline, size, stillAt),
    },
    audioFx,
    mattes: {
      prepare: async (dir, assets) => {
        const ready: ({ asset: string } & MatteReady)[] = [];
        for (const asset of assets) {
          const { hash, proxy, media: probe } = await media.ingested(dir, asset);
          if (proxy) ready.push({ asset, hash, proxy, full: probe.video ? fullMatteSize(probe.video) : null });
        }
        return {
          assets: ready.map((one) => one.asset),
          make: async (onProgress, signal) => {
            const found = new Map<string, MatteSource>();
            for (const [index, one] of ready.entries()) {
              const share = (fraction: number) => onProgress?.((index + fraction) / ready.length);
              const made = await makeMatte(dir, one.asset, one, { signal, onProgress: share });
              // A large source's own full-size matte when it has one (ADR 0032 decision 9 as built).
              const [variant, info] = made.full ? (["full", made.full] as const) : (["proxy", made.info] as const);
              found.set(one.asset, { path: join(dir, ...mattePaths(made.key, variant).video.split("/")), width: info.width, height: info.height });
            }
            onProgress?.(1);
            return found;
          },
        };
      },
    },
    ...(options.renderParallelism !== undefined ? { parallelism: options.renderParallelism } : {}),
    ...(options.renderSegmentSeconds !== undefined ? { segmentSeconds: options.renderSegmentSeconds } : {}),
  });
  const batches = new BatchService({
    jobs,
    loadTimeline: (dir, id) => timelines.load(dir, id),
    applyInMemory: (dir, id, loaded, request) => timelines.applyInMemory(dir, id, loaded, request),
    source: (dir, asset) => timelines.source(dir, asset, "batch.render"),
    hasTranscript: async (dir, asset) => (await readTranscriptFile(dir, asset)) !== null,
    resolveTime: (dir, ref, loaded) => resolveTimeRefAsync(ref, loaded.timeline, gridLoaderFor(dir)(loaded), wordLoaderFor(dir)(loaded)),
    duration: async (dir, id, timeline, fps) => {
      try {
        return await timelineDuration(timeline, new FrameGrid(fps), timelines.nestedDuration(dir, id, fps));
      } catch (error) {
        if (error instanceof NestedTimelineError) return null;
        throw error;
      }
    },
    declaredProps: (dir, clip) => timelines.declaredProps(dir, clip),
    planRender: (dir, params, loaded) => exports.planRender(dir, params, loaded),
    // `reviews` is declared below: it is read when a batch asks for a review, not now.
    review: (dir, request) => reviews.run(dir, request),
  });
  const reviews = new ReviewService({
    timelines,
    exports,
    platforms: async (dir) => {
      const shown = await timelines.viewConfig(dir, "style", "current");
      return (await styles.show(dir, shown.state)).style?.platforms.value ?? [];
    },
    musicUnderVoice: async (dir) => {
      const shown = await timelines.viewConfig(dir, "style", "current");
      return ((await styles.show(dir, shown.state)).style ?? resolveStyle(null)).sound.musicUnderVoice;
    },
    ffmpeg: async (dir) => binaries.ensure("ffmpeg", await projectBinaries(dir)),
    ffprobe: async (dir) => binaries.ensure("ffprobe", await projectBinaries(dir)),
    // `clips` and `faceScans` are declared below: they are read when a review runs, not now.
    generated: (dir, timeline, size) => clips.ensure(clipRoot(dir), timeline, { size }),
    faceScans: (dir) => faceScans(dir)(),
    soundProfile: (dir, asset) => energy.profile(dir, asset),
    grid: (dir, loaded, horizon) => gridLoaderFor(dir)(loaded)(horizon),
    pictureSize: async (dir, asset) => {
      const { video } = await media.probe(dir, asset);
      return video ? { width: video.width, height: video.height } : null;
    },
    // The proxy-size matte as `matte.status` finds it, never queued: review measures what export would draw now.
    readyMatte: async (dir, asset) => {
      const found = await matteLookup(dir, asset);
      if ("missing" in found) return found;
      const { info: made, key } = found;
      if (!made) return { missing: `whose matte is not made yet (\`frameshell matte ${asset}\`; review never starts one)` };
      return { path: join(dir, ...mattePaths(key).video.split("/")), width: made.width, height: made.height, fps: made.fps, frames: made.frames };
    },
  });
  const brands = new BrandService({
    chrome: async (dir) => binaries.ensure("chrome-headless-shell", await projectBinaries(dir)),
    credits: (dir, assets, provenance) => credits.record(dir, assets, provenance),
    ...(options.brandNetwork ? { network: options.brandNetwork } : {}),
  });
  const analyses = new AnalyzeService({
    ffmpeg: async (dir) => binaries.ensure("ffmpeg", await projectBinaries(dir)),
    ffprobe: async (dir) => binaries.ensure("ffprobe", await projectBinaries(dir)),
    beats,
    // The project's own transcription provider and model, as `transcribe` takes them; a missing one is the run's `speech.reason`.
    transcribe: async (dir, wav) => {
      const { config } = (await readEnclosingProject(dir))!;
      const providerId = config.transcription?.provider ?? DEFAULT_TRANSCRIPTION_PROVIDER;
      const provider = await localTranscription(dir, providerId);
      const model = await configuredModel(config, providerId);
      const language = config.transcription?.language;
      const heard = await provider.transcribe(wav, { ...(model ? { model } : {}), ...(language ? { language } : {}) }, providerContext(transcriberTools({ dir, binaries: config.binaries }), () => {}).context);
      return { words: heard.words, provider: providerId, model: heard.model, language: heard.language ?? null };
    },
    // A reference outside the project is scanned like an asset (ADR 0020): same worker, same cache keyed by content.
    scanFaces: async (dir, film, signal, onProgress) => {
      const project = await projectBinaries(dir);
      return scanFileFaces(
        dir,
        { path: film.file, hash: film.hash, width: film.width, height: film.height, duration: film.duration, onProgress },
        { scanner: faceScanner(dir), ffmpeg: () => binaries.ensure("ffmpeg", project), signal },
      );
    },
  });
  const chromaDetector = new ChromaDetector({
    ffmpeg: async (dir) => binaries.ensure("ffmpeg", await projectBinaries(dir)),
    probe: (dir, asset) => media.probe(dir, asset),
    resolution: async (dir) => (await readProjectConfig(dir)).resolution,
  });
  const gradeAnalyzer = new GradeAnalyzer({
    ffmpeg: async (dir) => binaries.ensure("ffmpeg", await projectBinaries(dir)),
    probe: (dir, asset) => media.probe(dir, asset),
    // `clips` is built below: the closure runs on a call, after it exists.
    clips: { ensure: (dir, timeline, options) => clips.ensure(clipRoot(dir), timeline, options) },
    nestedClips: async (dir, source) => {
      const nested = await readNestedFile(dir, source);
      return (nested?.tracks ?? []).flatMap((track) => (track.kind === "video" ? track.clips.map((inner) => ({ id: inner.id, type: inner.type, track: track.id })) : []));
    },
  });
  const gradeComparer = new GradeComparer({
    exports,
    ffmpeg: async (dir) => binaries.ensure("ffmpeg", await projectBinaries(dir)),
    nestedDuration: (dir, timeline, fps) => timelines.nestedDuration(dir, timeline, fps),
  });
  const clipComparer = new ClipComparer({
    exports,
    ffmpeg: async (dir) => binaries.ensure("ffmpeg", await projectBinaries(dir)),
  });
  const clips = new ClipRenderer({
    jobs: clipJobs,
    adapters: (dir) => plugins.clipAdapters(dir),
    unavailable: (dir, type) => plugins.clipTypeUnavailable(dir, type),
    timelines: (dir) => listTimelineIds(dir),
    load: (dir, id) => timelines.load(dir, id),
    peek: async (dir, id) => {
      const parsed = parseTimeline(JSON.parse(await readFile(join(dir, "timelines", `${id}.json`), "utf8")));
      if (!parsed.ok) throw new Error(parsed.error);
      return parsed.value;
    },
    format: async (dir) => {
      const config = (await readEnclosingProject(dir))?.config;
      return { fps: config?.fps ?? 30, width: config?.resolution.width ?? 1920, height: config?.resolution.height ?? 1080 };
    },
    formatSizes: async (dir) => {
      const config = (await readEnclosingProject(dir))?.config;
      return config ? projectFormats(config).slice(1) : [];
    },
    probe: async (dir, file, signal) => {
      const probe = await probeMedia(await binaries.ensure("ffprobe", await projectBinaries(dir)), file, signal);
      return { width: probe.video?.width ?? 0, height: probe.video?.height ?? 0, duration: probe.duration };
    },
    ensureBinary: async (dir, name) => binaries.ensure(name, await projectBinaries(dir)),
    beatsOf,
    wordsOf,
  });
  /** One spelling per project for the clip renderer, whatever spelling the caller used: its jobs and cache state are keyed by it. */
  const clipRoot = (dir: string): string => {
    const key = canonicalPathSync(dir);
    if (!openedRoots.has(key)) openedRoots.set(key, dir);
    return openedRoots.get(key)!;
  };
  const inspector = new InspectService({
    timeline: async (dir, id) => {
      const { timeline, fps } = await timelines.load(dir, id);
      return { timeline: await resolveNested(dir, timeline, undefined, fps), fps };
    },
    resolution: async (dir) => (await readEnclosingProject(dir))?.config.resolution ?? { width: 1920, height: 1080 },
    pictureSize: async (dir, asset) => {
      const video = (await media.probe(dir, asset)).video;
      return video ? { width: video.width, height: video.height } : null;
    },
    live: (dir, timeline, clip) => clips.live(clipRoot(dir), timeline, clip),
    chrome: async (dir) => binaries.ensure("chrome-headless-shell", await projectBinaries(dir)),
    imageProject: async (dir) => (await readEnclosingProject(dir))?.config.kind === "image",
    segment: async (dir, asset, point, onProgress) => ({ ...(await segmentation.segment(dir, asset, point, onProgress)), model: segmentModel }),
  });
  const clipVerifier = new ClipVerifier({
    timeline: async (dir, id) => {
      const { timeline, fps } = await timelines.load(dir, id);
      return { timeline: await resolveNested(dir, timeline, undefined, fps), fps };
    },
    live: (dir, timeline, clip) => clips.live(clipRoot(dir), timeline, clip),
    resolution: async (dir) => (await readEnclosingProject(dir))?.config.resolution ?? { width: 1920, height: 1080 },
    chrome: async (dir) => binaries.ensure("chrome-headless-shell", await projectBinaries(dir)),
    ffmpeg: async (dir) => binaries.ensure("ffmpeg", await projectBinaries(dir)),
  });
  const textFit = new TextFitChecker({
    timeline: async (dir, id) => {
      const { timeline, fps } = await timelines.load(dir, id);
      return { timeline: await resolveNested(dir, timeline, undefined, fps), fps };
    },
    live: (dir, timeline, clip, props) => clips.live(clipRoot(dir), timeline, clip, props),
    declaredProps: (dir, clip) => timelines.declaredProps(dir, clip),
    resolution: async (dir) => (await readEnclosingProject(dir))?.config.resolution ?? { width: 1920, height: 1080 },
    chrome: async (dir) => binaries.ensure("chrome-headless-shell", await projectBinaries(dir)),
  });
  /** Transcriptions and export verifies running, per canonical project root: `gc` leaves their WAVs alone meanwhile. */
  const transcriptions = new Map<string, number>();
  /** Runs of `transcribe` so far, for the ids of `transcription.progress`. */
  let transcriptionRuns = 0;
  const transcribing = async <T>(dir: string, work: () => Promise<T>): Promise<T> => {
    const key = canonicalPathSync(dir);
    transcriptions.set(key, (transcriptions.get(key) ?? 0) + 1);
    try {
      return await work();
    } finally {
      const left = transcriptions.get(key)! - 1;
      if (left > 0) transcriptions.set(key, left);
      else transcriptions.delete(key);
    }
  };
  /**
   * Queue the `shoot` job of a take cut in the app: its range of each sound file to PCM, transcribed with the
   * project's provider and model (or the stand-in), then compared, which publishes `shoot.changed` `analyzed`.
   */
  const queueTake = (dir: string, script: string, take: SessionTake): JobInfo => {
    const key = `${dir}\0${take.id}`;
    let finish!: () => void;
    takeRuns.set(key, new Promise<void>((resolve) => (finish = resolve)));
    return jobs.enqueue({
      kind: "shoot",
      project: dir,
      asset: take.asset,
      output: takeWordsPath(dir, take.id),
      run: async (ctx) => {
        takeFailures.delete(key);
        try {
          const { config } = (await readEnclosingProject(dir))!;
          const overrides = { dir, binaries: config.binaries };
          const providerId = options.shootStandIn ? "stand-in" : (config.transcription?.provider ?? DEFAULT_TRANSCRIPTION_PROVIDER);
          const provider = options.shootStandIn
            ? standInProvider(standInWords(await shoots.script(dir, script), take.scene))
            : await localTranscription(dir, providerId, take.asset);
          ctx.update({ step: "transcribe", progress: 0.1 });
          await transcribeTake({
            root: dir,
            take,
            extract: ffmpegRangeExtractor(() => binaries.ensure("ffmpeg", overrides), ctx.signal),
            providerId,
            provider,
            model: await configuredModel(config, providerId),
            // The project's language when set; else the script's own (#742), so whisper does not guess from a few seconds.
            language: config.transcription?.language ?? scriptLanguage(await shoots.script(dir, script)) ?? undefined,
            context: providerContext(transcriberTools(overrides), () => {}).context,
          });
          takeRuns.delete(key);
          await shoots.status(dir, dir, script);
        } catch (error) {
          takeFailures.set(key, { message: (error as Error).message, dir, script, take });
          takeRuns.delete(key);
          publishFor("shoot.changed", dir, { project: dir, script, change: "failed", take: take.id });
          throw error;
        } finally {
          takeRuns.delete(key);
          finish();
        }
      },
    });
  };
  /**
   * The beat grid of timeline `id` on its clock (`tempo.show`, `timeline.show` with `grid`). A beats file that is
   * broken is a `problem`, not a failure: the person is editing it, and the grid comes back when it validates.
   */
  const gridOf = async (dir: string, id: string, view: TimelineViewName, duration: number | null) => {
    const viewed = await timelines.viewTimeline(dir, id, view);
    try {
      // A nominal grid runs a little past the last clip, so a clip dragged past the end still has beats to land on.
      return await tempoGrid({ fps: viewed.fps, timeline: viewed.timeline, horizon: (duration ?? 0) + 30, beatsOf: (asset) => beatsOf(dir, asset) });
    } catch (error) {
      if (error instanceof RpcError && error.code === ErrorCode.InvalidProjectFile) return { grid: null, problem: error.message, reason: "broken-beats" as const };
      throw error;
    }
  };
  /** Run one timeline operation for `caller` in its transaction; params minus `cwd`/`timeline` are the op's args. */
  const operate = async (
    op: OperationRequest["op"],
    params: { cwd: string; timeline: string; [arg: string]: unknown },
    caller: Caller,
    onApplied?: (after: Timeline) => void,
    prepare?: (current: Timeline, request: OperationRequest) => Promise<OperationRequest>,
  ) => {
    const { cwd, timeline, snapTo, ...args } = params;
    const request = { op, args } as OperationRequest;
    const dir = await root(cwd);
    const key = authorOf(caller);
    // `snapTo` (ADR 0029 decision 6) moves the time arguments onto the timeline's beat grid in the operation's turn, after any `prepare`.
    const prepareWith =
      prepare || snapTo
        ? async (current: Timeline): Promise<OperationRequest> => {
            const prepared = prepare ? await prepare(current, request) : request;
            if (!snapTo) return prepared;
            const fps = (await readEnclosingProject(dir))?.config.fps ?? 30;
            return snapRequest(prepared, {
              timeline: current,
              fps,
              snapTo: snapTo as SnapToKind,
              beatsOf: (asset) => beatsOf(dir, asset),
              wordsOf: () => wordsOf(dir, current, fps),
            });
          }
        : undefined;
    const tx = transactions.next(key);
    await transactions.touching(key, tx, { root: dir, timeline });
    const result = await timelines.apply({
      root: dir,
      cwd,
      timeline,
      request,
      author: journalAuthorOf(caller),
      tx,
      ...(onApplied ? { onApplied } : {}),
      ...(prepareWith ? { prepare: prepareWith } : {}),
    });
    await transactions.applied(key, tx);
    await settle(key, tx);
    return result;
  };
  /**
   * The `prepare` of a `track.duck` operation: it measures the speech of the `under` tracks against the timeline the
   * operation applies to, so a voice edited or a proposal rebased meanwhile is heard as it is then. `heard()` gives
   * what was found, after the operation ran.
   */
  const duckPlanner = (dir: string, { under, depth, attackMs, releaseMs, threshold, gap, level }: Omit<ValidatedParams<"track.duck">, "cwd" | "timeline" | "track" | "level"> & { level?: number | undefined }) => {
    /** What the operation keeps in `audio.duck` of the clips it ducks, so a later run (`music.fit` moving a clip) dips the same way. */
    const settings: DuckSettings = { under, depth, attackMs, releaseMs, threshold, gap, ...(level !== undefined ? { level } : {}) };
    const attack = attackMs / 1000;
    const release = releaseMs / 1000;
    let stretches: Span[] = [];
    let warnings: string[] = [];
    const prepare = async (current: Timeline, request: OperationRequest): Promise<OperationRequest> => {
      const heard = await voiceRuns(current, under, { threshold, profile: (asset) => energy.profile(dir, asset) });
      stretches = speechStretches(heard.runs, { gap, attack, release });
      warnings = heard.warnings;
      const curve = dipCurve(stretches, { depth, attack, release });
      return { ...request, args: { ...request.args, curve: curve.length > 0 ? curve : [{ time: 0, dip: 0 }] } } as OperationRequest;
    };
    return { prepare, settings, heard: () => ({ stretches, warnings }) };
  };
  /** The project's `sound.musicUnderVoice`, dB: how far music sits under the voice (the style read path, 12 with no style file). */
  const styleMusicUnderVoice = async (dir: string): Promise<number> => resolveStyle(await readStyleFile(dir)).sound.musicUnderVoice.value;
  /**
   * Duck again over a music clip's track inside a transaction `write` belongs to: with the parameters of the duck that wrote the
   * clip's keys (`audio.duck`), else the defaults of the method. What `music.fit`, `music.shape` and `music.grid` do after they change
   * a ducked clip (after {@link levelAgainStep}).
   */
  const duckAgainStep = async (
    { dir, cwd, timeline }: { dir: string; cwd: string; timeline: string },
    again: { track: string; under: string[]; settings: DuckSettings | null },
    write: (request: OperationRequest, prepare?: (current: Timeline) => Promise<OperationRequest>) => Promise<unknown>,
    warnings: Set<string>,
  ): Promise<void> => {
    const asked = again.settings ?? methods["track.duck"].params.parse({ cwd, timeline, track: again.track, under: again.under });
    const { level, ...rest } = asked;
    const ducking = duckPlanner(dir, { ...rest, ...(level !== undefined ? { level: level === "style" ? await styleMusicUnderVoice(dir) : level } : {}), under: again.under });
    const request = { op: "track.duck", args: { track: again.track, curve: [{ time: 0, dip: 0 }], settings: ducking.settings } } as OperationRequest;
    await write(request, (current) => ducking.prepare(current, request));
    for (const warning of ducking.heard().warnings) warnings.add(warning);
  };
  /**
   * Set the static gain of the clip a fit, shaping or grid move changed from the `level` its duck was run with (`duck --level`),
   * before the music keys and the duck keys are written again: the part of the file it plays and the voice may be other than
   * when the gain was set. Nothing when the duck has no `level` (or the clip has gain keys of its own, which a warning
   * names); `before`, the timeline as planned, says which. `music` marks the keys that a shaping writes again after this step.
   */
  const levelAgainStep = async (
    { dir, fps, before }: { dir: string; fps: number; before: Timeline },
    again: { track: string; clip: string; under: string[]; settings: DuckSettings | null },
    shapeFollows: boolean,
    write: (request: OperationRequest, prepare?: (current: Timeline) => Promise<OperationRequest>) => Promise<unknown>,
    warnings: Set<string>,
  ): Promise<void> => {
    if (again.settings?.level === undefined) return;
    const level = again.settings.level;
    const found = findClip(before, again.clip)?.clip;
    if (!found || !("asset" in found)) return;
    const request = { op: "clip.set", args: { clip: again.clip, gain: found.audio?.gain ?? 0 } } as OperationRequest;
    const ask = (current: Timeline) =>
      planLevels(current, fps, { track: again.track, under: again.under, level, only: new Set([again.clip]), ...(shapeFollows ? { replaced: new Set(["duck", "music"]) } : {}) }, { reading: (asset, range) => loudnessStore.reading(dir, asset, range) });
    // The levels are read from the timeline the `clip.set` applies to: the clip as the earlier steps moved it, the voice as it is then.
    let plan: Awaited<ReturnType<typeof planLevels>> | undefined;
    await write(request, async (current) => {
      plan = await ask(current);
      const gain = plan.clips.find((entry) => entry.clip === again.clip)?.gain;
      return { ...request, args: { clip: again.clip, gain: gain ?? (findClip(current, again.clip)?.clip as { audio?: { gain?: number } } | undefined)?.audio?.gain ?? 0 } } as OperationRequest;
    });
    for (const warning of plan?.warnings ?? []) warnings.add(warning);
    if (plan && plan.voice === null) warnings.add(`${again.clip}'s static gain was not set again from level ${level} dB: there is no voice to measure on ${again.under.join(", ")}.`);
    else if (plan && plan.clips.length > 0) warnings.add(`${again.clip}'s static gain was set again from level ${level} dB (${plan.clips[0]!.gain} dB for ${plan.clips[0]!.loudness} LUFS over the part it plays).`);
  };
  /** Energy envelope and beat-grid hits of an asset: what `music.fit` and `music.candidates` find a final hit with. */
  const hitSources = (dir: string) => ({
    profile: (asset: string) => energy.profile(dir, asset),
    // A grid of other content (the file was replaced) places nothing.
    onsets: async (asset: string) => {
      const file = await beatsOf(dir, asset);
      return file?.assetHash === (await media.derivedAudio(dir, asset)).hash ? (file.onsets ?? null) : null;
    },
  });
  /** StaleRevision when `timeline` is no longer at `revision`: a plan that took seconds (a first measurement) must not be written over a newer timeline. */
  const assertFresh = async (dir: string, timeline: string, caller: Caller, op: string, revision: number, plans: string) => {
    const fresh = (await loadFor(dir, timeline, caller)).timeline.revision;
    if (fresh === revision) return;
    throw new RpcError(ErrorCode.StaleRevision, `${op}: timeline ${timeline} changed from revision ${revision} to ${fresh} while ${plans} was planned. Nothing was changed; run it again.`, {
      op,
      timeline,
      revision,
      current: fresh,
    });
  };
  /**
   * Run `steps` as one transaction labelled `label` (the caller's open one when there is one): `write` applies one
   * operation to `timeline` and returns its result, whose warnings join `warnings`. Returns the revision after the last
   * operation and the transaction id.
   */
  const writeSteps = async (
    { dir, cwd, timeline, caller, label, revision, warnings }: { dir: string; cwd: string; timeline: string; caller: Caller; label: string; revision: number; warnings: Set<string> },
    steps: (write: (request: OperationRequest, prepare?: (current: Timeline) => Promise<OperationRequest>) => Promise<Awaited<ReturnType<typeof timelines.apply>>>) => Promise<void>,
  ): Promise<{ revision: number; tx: string }> => {
    const key = authorOf(caller);
    const next = transactions.next(key, { standalone: true });
    const tx = transactions.isOpen(key, next) ? next : { id: next.id, label };
    await transactions.touching(key, tx, { root: dir, timeline });
    let current = revision;
    try {
      await steps(async (request, prepare) => {
        const result = await timelines.apply({ root: dir, cwd, timeline, request, author: journalAuthorOf(caller), tx, ...(prepare ? { prepare } : {}) });
        await transactions.applied(key, tx);
        current = result.revision;
        for (const warning of result.warnings) warnings.add(warning);
        return result;
      });
    } finally {
      await settle(key, tx);
    }
    return { revision: current, tx: tx.id };
  };
  /** `multicam.create`: measure (or take the known offsets of) the files, then add the group, its program track and first shot. */
  const createGroup = async (
    { cwd, timeline, assets, names, mics, micNames, soundOf, name, offsets, screens }: ValidatedParams<"multicam.create">,
    caller: Caller,
  ): Promise<MethodResult<"multicam.create">> => {
      const dir = await root(cwd);
      const outside = screens?.find((screen) => screen > assets.length);
      if (outside !== undefined) {
        throw new RpcError(ErrorCode.InvalidOperation, `multicam.create: screen ${outside} is not a camera number (1 to ${assets.length}).`, {
          op: "multicam.create",
          reason: "screens",
          field: "screens",
        });
      }
      const measured = await measureAngles({ probe: (d, a) => media.probe(d, a), profile: (d, a) => energy.profile(d, a) }, {
        root: dir,
        cwd,
        assets,
        names,
        mics,
        micNames,
        soundOf,
        offsets,
      });
      const angles = measured.assets.map((asset, i) => ({
        asset,
        ...(names ? { name: names[i]! } : {}),
        offset: measured.plan[i]!.offset,
        ...(measured.soundOf[i] !== undefined ? { mic: measured.soundOf[i]! } : {}),
        ...(screens?.includes(i + 1) ? { screen: true } : {}),
      }));
      const micFiles = measured.mics.map((asset, i) => ({
        asset,
        ...(micNames ? { name: micNames[i]! } : {}),
        offset: measured.plan[measured.assets.length + i]!.offset,
      }));
      // Read from the timeline this operation wrote: a later write by someone else cannot change the answer.
      let written: Timeline | undefined;
      const result = await operate("multicam.create", { cwd, timeline, angles, ...(micFiles.length > 0 ? { mics: micFiles } : {}), ...(name ? { name } : {}) }, caller, (after) => {
        written = after;
      });
      const group = written?.groups?.find((candidate) => result.changes.added.includes(candidate.id));
      const track = written?.tracks.find((candidate) => candidate.kind === "program" && candidate.group === group?.id);
      if (!group || !track || track.kind !== "program") throw new Error("multicam.create: the operation wrote no new group");
      const { sync, warnings } = syncReport(group, measured.plan);
      return { ...result, group: group.id, track: track.id, clip: track.clips[0]!.id, sync, warnings: [...result.warnings, ...warnings] };
    };
  /** `shoot.assemble`. */
  const assemble = async ({ cwd, script, scenes: wanted, snap }: ValidatedParams<"shoot.assemble">, caller: Caller): Promise<MethodResult<"shoot.assemble">> => {
      const dir = await root(cwd);
      const status = await shoots.status(dir, cwd, script);
      const timeline = status.timeline;
      const unknown = (wanted ?? []).filter((slug) => !status.scenes.some((scene) => scene.slug === slug));
      if (unknown.length > 0) {
        throw new RpcError(ErrorCode.InvalidOperation, `shoot.assemble: no scene ${unknown.join(", ")} in ${status.script}; scenes: ${status.scenes.map((scene) => scene.slug).join(", ")}.`, {
          op: "shoot.assemble",
          reason: "unknown scene",
          field: "scenes",
        });
      }
      let created = false;
      if (!(await exists(timelinePath(dir, timeline)))) {
        await timelines.writeFile(dir, timeline, `${JSON.stringify(createTimeline(timeline), null, 2)}\n`);
        created = true;
      }
      const key = authorOf(caller);
      const next = transactions.next(key, { standalone: true });
      const titles = wanted?.length === 1 ? status.scenes.find((scene) => scene.slug === wanted[0])!.title : status.script;
      const tx = transactions.isOpen(key, next) ? next : { id: next.id, label: `Assemble ${titles}` };
      const author = journalAuthorOf(caller);
      let changed = false;
      const warnings: string[] = [];
      await transactions.touching(key, tx, { root: dir, timeline });
      try {
        const outcomes = await assembleShoot(
          planScenes(status),
          wanted ? new Set(wanted) : null,
          new Set(status.takes.map((take) => take.id)),
          {
            load: async () => (await loadFor(dir, timeline, caller)).timeline,
            apply: async (request) => {
              const result = await timelines.apply({ root: dir, cwd, timeline, request, author, tx });
              await transactions.applied(key, tx);
              changed = true;
              warnings.push(...result.warnings);
              return { added: result.changes.added };
            },
            hasVideo: async (asset) => (await media.probe(dir, asset)).video !== null,
          },
          snap,
        );
        return { timeline, created, tx: changed ? tx.id : null, scenes: outcomes, warnings };
      } finally {
        await settle(key, tx);
      }
    };
  /** Media clip `id` of `timeline` and its track, for `op`; refused when it is another kind of clip or its track is locked. */
  const mediaClipOf = (timeline: Timeline, id: string, op: string) => {
    for (const track of timeline.tracks) {
      if (track.kind === "subtitles") continue;
      const clip = (track.clips as AnyClip[]).find((candidate) => candidate.id === id);
      if (!clip) continue;
      const invalid = (reason: string) => new RpcError(ErrorCode.InvalidOperation, `${op}: ${reason}`, { op, reason, field: "clip" });
      if (!isMediaClip(clip)) throw invalid(`${id} is a ${clip.type} clip: only clips that play a media file directly.`);
      if (track.locked) throw invalid(`track ${track.id} is locked: its clips cannot be changed. With the person's agreement: "frameshell track set ${track.id} --unlocked".`);
      return { track, clip };
    }
    throw new RpcError(ErrorCode.ClipNotFound, `${op}: no clip "${id}" in timeline ${timeline.id}. List clip ids with "frameshell timeline show".`, { clip: id });
  };
  /** Import a file made for a clip into `assets/` of `dir`; its project-relative path. */
  const importDerived = async (dir: string, made: { file: string; cleanup(): Promise<void> }): Promise<string> => {
    try {
      return (await media.import(dir, [made.file], "copy")).imported[0]!.asset;
    } finally {
      await made.cleanup();
    }
  };
  /**
   * Make a clip play `asset`, a file made from its own from source second `from` on, in one transaction called `label`
   * (the caller's when one is open). The clip keeps its id, place, length and settings.
   */
  const playDerived = async (swap: { dir: string; cwd: string; timeline: string; caller: Caller; clip: MediaClip; asset: string; from: number; op: string; label: string }) => {
    const { dir, cwd, timeline, caller, clip, asset, from, op, label } = swap;
    const key = authorOf(caller);
    const next = transactions.next(key, { standalone: true });
    const tx = transactions.isOpen(key, next) ? next : { id: next.id, label };
    await transactions.touching(key, tx, { root: dir, timeline });
    try {
      const patch = (current: Timeline): OperationRequest => {
        // The clip as it is now: it may have moved while the file was made, but must still play the same stretch.
        const { track, clip: now } = mediaClipOf(current, clip.id, op);
        if (now.asset !== clip.asset || now.in !== clip.in || now.out !== clip.out) {
          const reason = `${clip.id} was changed while its new file was made. Try again.`;
          throw new RpcError(ErrorCode.InvalidOperation, `${op}: ${reason}`, { op, reason, field: "clip" });
        }
        const formats = now.formats
          ? Object.fromEntries(Object.entries(now.formats).map(([id, own]) => [id, own.keys ? { ...own, keys: keysFrom(own.keys, from) } : own]))
          : undefined;
        const round = (seconds: number) => Math.round(seconds * 1000) / 1000;
        const start = round(now.in - from);
        const changed: MediaClip = {
          ...now,
          asset,
          in: start,
          out: round(start + now.out - now.in),
          ...(now.keys ? { keys: keysFrom(now.keys, from) } : {}),
          ...(formats ? { formats } : {}),
        };
        return { op: "timeline.patch", args: { clips: [{ track: track.id, id: now.id, clip: changed }] } };
      };
      const result = await timelines.apply({
        root: dir,
        cwd,
        timeline,
        request: patch((await loadFor(dir, timeline, caller)).timeline),
        prepare: async (current) => patch(current),
        author: journalAuthorOf(caller),
        tx,
      });
      await transactions.applied(key, tx);
      return result;
    } finally {
      await settle(key, tx);
    }
  };
  /** Per-format overrides of a frame held still: the placement at clip-clock second `at` in place of the keys. */
  const frozenFormats = (formats: NonNullable<MediaClip["formats"]>, at: number): NonNullable<MediaClip["formats"]> =>
    Object.fromEntries(
      Object.entries(formats).map(([id, { keys, ...own }]) => {
        const held = Object.fromEntries(Object.entries(keys ?? {}).map(([prop, list]) => [prop, keyedValueAt(list, at)]));
        return [id, keys ? { ...own, transform: { ...own.transform, ...held } } : own];
      }),
    );
  /** Results of jobs queued by {@link inJob}, by job id: a request that finds one running for its input waits it out. */
  const awaitedJobs = new Map<string, Promise<unknown>>();
  /**
   * Run `work` as a background job of `jobs` and resolve with what it returns:
   * the job (and its writes) goes on if the caller disconnects, `job.list` shows
   * it, and the daemon stays up while it runs. A job of the same kind on the
   * same input already running is waited for, then this one is queued.
   */
  const inJob = async <T>(job: Omit<JobRequest, "run">, work: (ctx: JobContext) => Promise<T>): Promise<T> => {
    for (;;) {
      let settle!: { resolve: (value: T) => void; reject: (error: unknown) => void };
      const done = new Promise<T>((resolve, reject) => (settle = { resolve, reject }));
      const info = jobs.enqueue({
        ...job,
        run: async (ctx) => {
          try {
            settle.resolve(await work(ctx));
          } catch (error) {
            settle.reject(error);
            throw error;
          }
        },
      });
      const running = awaitedJobs.get(info.id);
      if (running) {
        await running.catch(() => {});
        continue;
      }
      awaitedJobs.set(info.id, done);
      const canceled = () => settle.reject(new RpcError(ErrorCode.InternalError, `The daemon stopped before job ${info.id} (${job.kind}) finished.`));
      const stop = jobs.watch(({ job: change }) => {
        if (change.id === info.id && change.state === "canceled") canceled();
      });
      if (info.state === "canceled") canceled();
      try {
        return await done;
      } finally {
        stop();
        awaitedJobs.delete(info.id);
      }
    }
  };
  /**
   * Where the proxy-size matte of project-relative `asset` stands: `missing` says why it cannot be made yet (not an
   * ingested video, a still, a proxy not made yet), else its cache `key`, the `hash` and `proxy` of the ingest, and
   * the matte's `info` when it is made (null when it is not). `readyMatte` (review) and `matte.status` both read it,
   * so they judge the ingest the same way. `known` carries what the caller has read: the asset's listing and the fps.
   */
  const matteLookup = async (
    dir: string,
    asset: string,
    known: { listed?: Awaited<ReturnType<MediaService["list"]>>[number] | undefined; fps?: number | undefined } = {},
  ): Promise<{ missing: string } | { info: MatteInfo | null; key: string; hash: string; proxy: string }> => {
    const listed = known.listed ?? (await media.list(dir)).find((one) => one.path === asset);
    if (listed?.kind !== "media" || listed.state === "failed") return { missing: "which is not an ingested video" };
    if (listed.media?.video?.still === true) return { missing: "a still picture, which has no matte" };
    if (listed.state !== "ready" || listed.hash === null || listed.proxy === null) return { missing: "whose proxy is not made yet" };
    const key = matteKey(listed.hash, matteModel, known.fps ?? (await readEnclosingProject(dir))?.config.fps ?? 30);
    return { info: await readMatteInfo(dir, key, listed.hash), key, hash: listed.hash, proxy: listed.proxy };
  };
  /** Mattes being made, by canonical root and cache key, with whether they were found made already. */
  const matting = new Map<string, Promise<{ info: MatteInfo; full: MatteInfo | null; cached: boolean }>>();
  /**
   * The matte of asset `rel`, ingested as `ready` (ADR 0032), made now when it is missing, with its full-size one
   * when `ready.full` asks for it. Takes no slot of the job queue, so a render job can wait for it; a matte another
   * caller is making is waited for, not made twice.
   */
  const makeMatte = async (
    dir: string,
    rel: string,
    ready: MatteReady,
    deps: { signal?: AbortSignal | undefined; onProgress?: ((fraction: number) => void) | undefined; report?: (update: Progress) => void },
  ): Promise<{ key: string; info: MatteInfo; full: MatteInfo | null; cached: boolean }> => {
    const fps = (await readEnclosingProject(dir))?.config.fps ?? 30;
    const key = matteKey(ready.hash, matteModel, fps);
    const slot = `${canonicalPathSync(dir)}\0${key}`;
    // Settled, the maker may still have failed or been canceled: then the cache decides again.
    for (let running = matting.get(slot); running; running = matting.get(slot)) await running.catch(() => {});
    const tell = deps.report ?? (() => {});
    const run = (async () => {
      const known = await readMatteInfo(dir, key, ready.hash);
      const knownFull = ready.full ? await readMatteInfo(dir, key, ready.hash, "full") : null;
      if (known && (!ready.full || knownFull)) return { info: known, full: knownFull, cached: true };
      const overrides = await projectBinaries(dir);
      const made = await computeMatte(
        dir,
        { asset: rel, hash: ready.hash, proxy: ready.proxy, fps, model: matteModel, proxyMatte: !known, full: knownFull ? null : ready.full },
        {
          ffmpeg: () => binaries.ensure("ffmpeg", overrides, { onProgress: tell }),
          ffprobe: () => binaries.ensure("ffprobe", overrides, { onProgress: tell }),
          files: async () =>
            options.matteStandIn === true
              ? { runtime: null, model: null }
              : {
                  runtime: await binaries.ensure(ONNX_RUNTIME_WEB, overrides, { onProgress: tell }),
                  model: await binaries.ensureModel(VIDEO_MATTE_MODEL, { onProgress: tell }),
                },
          onProgress: deps.onProgress ?? (() => {}),
          report: tell,
          signal: deps.signal ?? new AbortController().signal,
        },
      );
      return { info: known ?? made.proxy!, full: knownFull ?? made.full, cached: false };
    })();
    matting.set(slot, run);
    try {
      return { key, ...(await run) };
    } finally {
      matting.delete(slot);
    }
  };
  /**
   * Queue the `matte` job of asset `rel` (or join the one queued or running) and wait for it: `matte.prepare` and the
   * preview's `matte.status` share it, so a matte is never made twice.
   */
  const matteInJob = (dir: string, rel: string, ready: MatteReady, report?: (update: Progress) => void) =>
    inJob({ kind: "matte", project: dir, asset: rel }, async (ctx) => {
      ctx.update({ step: "matte", progress: 0, cached: false });
      // Made already when a job or an export of the same content finished while this one waited.
      const made = await makeMatte(dir, rel, ready, { signal: ctx.signal, onProgress: (progress) => ctx.update({ progress }), ...(report ? { report } : {}) });
      if (made.cached) ctx.update({ cached: true, progress: 1 });
      return made;
    });
  /** Why the matte of a canonical root and cache key could not be made, for `matte.status`: a changed asset has another key. */
  const matteFailures = new Map<string, string>();
  /** Media facts `multicam.turns` and `multicam.direct` measure turns from. */
  const turnsSource: TurnsSource = {
    probe: (d, a) => media.probe(d, a),
    profile: (d, a) => energy.profile(d, a),
    async transcript(d, a) {
      let found: Awaited<ReturnType<typeof resolveTranscript>>;
      try {
        found = await resolveTranscript(d, a);
      } catch (error) {
        // Both names belong to other assets: this one has no transcript.
        if (error instanceof RpcError && error.code === ErrorCode.TranscriptNameTaken) return null;
        throw error;
      }
      if (!found.previous) return null;
      const { hash } = await media.derivedAudio(d, a);
      return { path: found.rel, transcript: found.previous, stale: hash !== found.previous.assetHash };
    },
  };
  /** Revert `target` on one timeline for `caller`; its own transaction unless an explicit one is open. */
  const revert = async (dir: string, cwd: string, timeline: string, target: string, caller: Caller) => {
    const key = authorOf(caller);
    const tx = transactions.next(key, { standalone: true });
    await transactions.touching(key, tx, { root: dir, timeline });
    const result = await timelines.revert({ root: dir, cwd, timeline, author: journalAuthorOf(caller), tx, target });
    await transactions.applied(key, tx);
    await settle(key, tx);
    return result;
  };
  /** Agent tags the app set per terminal session (`session.tag`), each with the connection that set it. */
  const sessionTags = new Map<string, { agent: string; owner: Caller }>();
  /** Secrets the app handed over (`credentials.provide`), each with the connection that gave it. */
  const credentials = new ProvidedCredentials<Caller>(options.env ?? process.env);
  /** Agent `caller`'s operations run under now: the one it named itself, else the app's tag of its session. */
  const agentOf = (caller: Caller): string | null => {
    if (caller.agent !== undefined) return caller.agent;
    return caller.session ? (sessionTags.get(caller.session)?.agent ?? null) : null;
  };
  /** Journal author of `caller`'s operations: {@link authorOf}, or `agent:<label>:<session>` while an agent runs them. */
  const journalAuthorOf = (caller: Caller): string => {
    const key = authorOf(caller);
    const agent = key === "ui" ? null : agentOf(caller);
    return agent ? agentAuthor(agent, caller.session) : key;
  };
  const root = async (cwd: string) => (await projects.requireEnclosing(cwd)).dir;
  /** Which timeline a read by `caller` shows (ADR 0019 §5): as asked, else the proposal's for its author's terminal, else the file. */
  const viewOf = async (dir: string, caller: Caller, view: TimelineViewName | undefined): Promise<TimelineViewName> => {
    if (view) return view;
    const open = await timelines.proposal(dir);
    return open && transactionKey(open.author) === authorOf(caller) ? "proposal" : "current";
  };
  /** The project's formats as a read with `view` shows them: the open proposal's list when it changes them, else absent (the file's). */
  const viewFormats = async (dir: string, view: TimelineViewName): Promise<{ formats?: FormatEntry[] }> => {
    if (view !== "proposal") return {};
    const { config } = (await readEnclosingProject(dir))!;
    const shown = await timelines.viewConfig(dir, "project", view);
    return shown.proposal ? { formats: formatsFromState(projectFormats(config)[0]!, shown.state) } : {};
  };
  /** Timeline `id` as `caller` sees it by default: its own proposal's version while it builds one. */
  const loadFor = async (dir: string, id: string, caller: Caller) => timelines.viewTimeline(dir, id, await viewOf(dir, caller, undefined));
  /** ProposalState `forbidden` unless `caller` is the app (ADR 0019 §2, §8). */
  const onlyUi = (caller: Caller, what: string, tx: string | null = null) => {
    if (authorOf(caller) === "ui") return;
    throw new RpcError(ErrorCode.ProposalState, `Only the person, in the Frameshell app, can ${what}.`, {
      tx,
      reason: "forbidden",
      conflicts: [],
      hint: "Only the person decides, in the Frameshell app.",
    });
  };
  /** Run a project-config change of `caller` in its transaction (ADR 0036); in review mode it joins the proposal (ADR 0019). */
  const changeConfig = async <T>(dir: string, caller: Caller, doc: ConfigDoc, work: (author: string, tx: TxRef) => Promise<T>): Promise<T> => {
    const key = authorOf(caller);
    const tx = transactions.next(key);
    await transactions.touching(key, tx, { root: dir, doc });
    const result = await work(journalAuthorOf(caller), tx);
    await transactions.applied(key, tx);
    await settle(key, tx);
    return result;
  };
  /** Run `work` holding the config journal of every root in `roots`, in a fixed order so two callers never deadlock. */
  const holdingConfig = <T>(roots: string[], work: () => Promise<T>): Promise<T> => {
    const [first, ...rest] = [...new Set(roots)].sort();
    return first === undefined ? work() : configJournal.serial(first, () => holdingConfig(rest, work));
  };
  /**
   * `revert` of a target the config journal holds (ADR 0036): its config operations, and its operations on
   * `timeline` when that journal holds some too, in one standalone transaction. Config is planned first and
   * written last, so a timeline conflict leaves both untouched; a config write that still throws (invalid file)
   * leaves the timeline reverted. A target that changed other timelines is reverted one timeline at a time: its
   * config goes with the first, later ones skip it, and naming a timeline it never changed is HistoryNotFound.
   * In review mode both wait in one proposal (ADR 0019).
   */
  const revertConfig = async (dir: string, cwd: string, timeline: string, target: string, caller: Caller): Promise<MethodResult<"revert">> => {
    // A hand edit the watcher has not reported yet is journaled first, so the outcome never depends on its timing.
    for (const doc of Object.keys(CONFIG_FILES) as ConfigDoc[]) await directConfigEdits.reconcile(dir, doc);
    const inTimeline = (await readJournal(dir, timeline)).some((entry) => entry.id === target || entry.tx === target);
    if (!inTimeline) {
      const holding = await timelinesHolding(dir, target);
      if (holding.length > 0) throw historyElsewhere(target, timeline, holding);
    } else if (configReverted(await readConfigJournal(dir), target)) {
      return { ...(await revert(dir, cwd, timeline, target, caller)), config: [] };
    }
    const key = authorOf(caller);
    const author = journalAuthorOf(caller);
    const tx = transactions.next(key, { standalone: true });
    const docs = new Set((await readConfigJournal(dir)).filter((entry) => entry.id === target || entry.tx === target).map((entry) => entry.doc));
    for (const doc of docs) await transactions.touching(key, tx, { root: dir, doc });
    if (inTimeline) await transactions.touching(key, tx, { root: dir, timeline });
    const result = await configJournal.serial(dir, async (): Promise<MethodResult<"revert">> => {
      const plans = await configJournal.planRevert(dir, target);
      const reverted = inTimeline ? await timelines.revert({ root: dir, cwd, timeline, author, tx, target }) : null;
      const revision = reverted ? null : (await timelines.load(dir, timeline)).timeline.revision;
      const config = [];
      for (const { doc, current, restored } of plans) {
        // Planned on the file; in review mode the same keys are set on the proposal's version.
        const rules = configJournal.rules(doc);
        const patch = diffConfig(current, restored, rules);
        const revertOf = async (base: typeof current) => ({ op: "revert", args: { target }, after: base === current ? restored : applyConfigPatch(base, patch, "after", rules) });
        config.push((await timelines.changeConfig(dir, doc, { author, tx }, revertOf)).operation);
      }
      if (reverted) return { ...reverted, config };
      // Only config changed: the timeline stays at its revision, and `operation` is the config revert with no timeline inverse.
      const { id, op, args } = config[0]!;
      return {
        timeline,
        revision: revision!,
        operation: { id, op, args, inverse: { op: "timeline.patch", args: {} }, author, tx: tx.id, revisionBefore: revision! },
        changes: { added: [], updated: [], removed: [], range: null },
        snaps: [],
        warnings: [],
        config,
      };
    });
    await transactions.applied(key, tx);
    await settle(key, tx);
    return result;
  };
  /** Open explicit transactions that changed project `dir` (however its root was spelled) or nothing yet. */
  const openTransactions = async (dir: string): Promise<OpenTransaction[]> => {
    const real = await canonicalPath(dir);
    const listed: OpenTransaction[] = [];
    for (const { author, tx, operations, touched, openedAt } of transactions.list()) {
      const here = [];
      for (const where of touched) if ((await canonicalPath(where.root)) === real) here.push(where);
      if (touched.length > 0 && here.length === 0) continue;
      listed.push({
        tx: tx.id,
        label: tx.label,
        author,
        session: author.startsWith("cli:") ? author.slice("cli:".length) : null,
        operations,
        timelines: here.filter(isTouchedTimeline).map((where) => where.timeline),
        openedAt,
        ageMs: openedAt === null ? null : Math.max(0, Date.now() - Date.parse(openedAt)),
      });
    }
    return listed;
  };
  const ui = new UiBroker();
  // ADR 0025: agents outside the app's terminals, and the references the app sends them. Owners are connections' callers.
  const targets = new AgentTargets({
    onChanged: (key, list, read) => events.publish("target.changed", key, { project: key, targets: list, read }),
  });
  /**
   * Target `caller` reads on project `key`: the one it names, else the one it registered as, else the one named
   * after its agent label (a CLI run by an agent whose MCP server registered). Null when none applies.
   */
  const inboxOf = (caller: Caller, key: string, named: string | undefined): string | null => {
    if (named !== undefined) return named;
    const own = targets.targetOf(caller, key);
    if (own !== null) return own;
    const agent = agentOf(caller);
    return agent !== null && targets.has(key, agent) ? agent : null;
  };
  /** Hub key of the project enclosing `cwd`, as `ui.publish` registers windows under. */
  const projectKey = async (cwd: string) => canonicalPath(await root(cwd));
  const identity: HandshakeResult = { protocolVersion: PROTOCOL_VERSION, daemonVersion: DAEMON_VERSION, pid: process.pid };

  let idleTimer: NodeJS.Timeout | undefined;
  let closing: Promise<void> | undefined;
  let resolveClosed!: () => void;
  const closed = new Promise<void>((resolve) => (resolveClosed = resolve));

  const handlers: Handlers = {
    handshake: async ({ client, session, agent }, caller) => {
      caller.client = client;
      caller.session = session ?? null;
      caller.agent = agent;
      return identity;
    },
    "session.tag": async ({ session, agent }, caller) => {
      if (agent === null) sessionTags.delete(session);
      else sessionTags.set(session, { agent, owner: caller });
      return {};
    },
    "credentials.provide": async ({ name, value }, caller) => ({ source: credentials.provide(name, value, caller) }),
    status: async ({ cwd }, caller) => {
      const project = await projects.openEnclosing(cwd);
      let trust = null;
      let skill = null;
      if (project) {
        const pins = await projects.readPins(project.dir);
        trust = { state: await plugins.trustState(project.dir, pins), plugins: pins };
        const key = canonicalPathSync(project.dir);
        skill = { ...(await coreSkillState(project.dir)), updated: skillUpdates.get(key) ?? [] };
        skillUpdates.delete(key);
      }
      return {
        daemon: { ...identity, uptimeMs: Date.now() - startedAt, clients: clients.size, socketPath },
        project,
        trust,
        skill,
        synced: project ? syncedFolder(project.dir) : null,
        openProjects: projects.list(),
        rejections: project ? await timelines.rejections(project.dir) : [],
        jobs: project ? listJobs({ project: project.dir }) : [],
        transactions: project ? await openTransactions(project.dir) : [],
        review: project ? await timelines.review(project.dir) : null,
        caller: { client: caller.client, session: caller.session, agent: agentOf(caller) },
      };
    },
    "project.init": async (params) => {
      let format: ProjectFormat = {};
      if (params.like) {
        const probe = await probeMedia(await binaries.ensure("ffprobe"), params.like).catch((error: unknown) => {
          throw new RpcError(ErrorCode.AssetNotFound, `${params.like} is not a media file ffprobe can read: ${(error as Error).message}`, {
            path: params.like,
          });
        });
        format = projectFormat(probe);
        // A picture keeps its exact size: no codec of an image export needs it even (ADR 0017).
        if (params.kind === "image" && probe.video?.still) format = { ...format, resolution: { width: probe.video.width, height: probe.video.height } };
      }
      if (params.resolution) format = { ...format, resolution: params.resolution };
      return projects.init(params.dir, params.name, params.agentSkill, format, params.kind);
    },
    doctor: async ({ cwd, install, reprobe }) => {
      const found = await readEnclosingProject(cwd);
      const project = found ? { dir: found.dir, binaries: found.config.binaries } : undefined;
      const format = found ? { resolution: found.config.resolution, fps: found.config.fps } : undefined;
      return { ...(await runDoctor(binaries, { project, install, reprobe, encoders: encoderCache, ...(format ? { format } : {}) })), skill: found ? await coreSkillState(found.dir) : null };
    },
    "binaries.remove": async ({ name }) => {
      // Jobs, transcriptions and one-off requests do not say which downloads they use, so any of them blocks a removal.
      if (jobs.busy || clipJobs.busy || generationJobs.busy || transcriptions.size > 0) {
        throw inUse(name, "busy", "Jobs or a transcription are running or queued and may use it. See `frameshell status`; remove it when they finish (`job cancel` stops one).");
      }
      if (requestsRunning > 0) {
        throw inUse(name, "busy", "Another request is running and may use it (a frame capture, a clip check, an import). Try again once it finishes.");
      }
      return binaries.remove(name);
    },
    "skill.update": async ({ cwd, force }) => {
      const dir = await root(cwd);
      if ((await coreSkillState(dir)).state === "absent") {
        const written = (await installCoreSkill(dir)).map((path) => path.slice(`${AGENT_SKILLS_DIR}/${CORE_SKILL_NAME}/`.length));
        return { ...(await coreSkillState(dir)), written, removed: [] };
      }
      return refreshCoreSkill(dir, { force });
    },
    "project.trust": async ({ cwd, decision }) => plugins.setTrust(await root(cwd), decision),
    "plugin.list": async ({ cwd }) => plugins.list(await root(cwd)),
    "plugin.catalog": async ({ cwd }) => {
      const dir = await root(cwd);
      const config = (await readEnclosingProject(dir))?.config;
      const registered = new Set((await models.list()).models.map((model) => model.id));
      const chosenModel = async (provider: string) => {
        const own = (config?.transcription?.provider ?? DEFAULT_TRANSCRIPTION_PROVIDER) === provider ? config?.transcription?.model : undefined;
        const id = own ?? (await models.defaultFor(provider));
        return id === undefined ? undefined : { id, registered: registered.has(id) };
      };
      return buildCatalog({ binaries, project: (await projectBinaries(dir))!, listed: await plugins.list(dir), chosenModel, env: options.env ?? process.env });
    },
    "plugin.install": async ({ cwd, spec }) => {
      const dir = await root(cwd);
      const installed = await plugins.install(dir, spec, cwd);
      // Takes cut while the project had no provider get their words now.
      for (const failed of [...takeFailures.values()]) if (failed.dir === dir) queueTake(dir, failed.script, failed.take);
      return installed;
    },
    "plugin.remove": async ({ cwd, name }) => plugins.remove(await root(cwd), name),
    "plugin.run": async ({ cwd, plugin, command, args }) => plugins.run(await root(cwd), cwd, plugin, command, args),
    "export.presets": async ({ cwd }) => ({ presets: await exports.presets(await root(cwd)) }),
    "format.list": async ({ cwd, view }, caller) => {
      const dir = await root(cwd);
      const { config } = (await readEnclosingProject(dir))!;
      const shown = await timelines.viewConfig(dir, "project", await viewOf(dir, caller, view));
      const formats = formatInfos({ ...config, formats: formatsFromState(projectFormats(config)[0]!, shown.state) });
      return { dir, formats, builtins: builtinFormatInfos(), view: shown.view, proposal: shown.proposal };
    },
    "format.add": async ({ cwd, id, width, height, index }, caller) => {
      const dir = await root(cwd);
      return changeConfig(dir, caller, "project", (author, tx) => formats.add(dir, { id, width, height, index }, author, tx));
    },
    "format.remove": async ({ cwd, id }, caller) => {
      const dir = await root(cwd);
      return changeConfig(dir, caller, "project", (author, tx) => formats.remove(dir, id, author, tx));
    },
    render: async ({ cwd, timeline, preset, quality, out, cover, formats: ids, loop, yes }) =>
      exports.render(await root(cwd), { timeline, preset, quality, out, cover, formats: ids, loop, yes }),
    "batch.cancel": async ({ cwd, file, out }) => batches.cancel(await root(cwd), cwd, { file, out }),
    "batch.render": async ({ cwd, file, out, formats: ids, rows, failed, force, review, dryRun, yes }) =>
      batches.render(await root(cwd), cwd, { file, out, formats: ids, rows, failed, force, review, dryRun, yes }),
    frame: async ({ cwd, timeline, at, out, preset, projectFormat, format, quality, final, yes, view }, caller) => {
      const dir = await root(cwd);
      const { view: shown, proposal, ...loaded } = await timelines.viewTimeline(dir, timeline, await viewOf(dir, caller, view));
      const formats = projectFormat !== undefined ? await viewFormats(dir, shown) : {};
      return { view: shown, proposal, ...(await exports.frame(dir, { timeline, at, out, preset, projectFormat, format, quality, final, yes }, { ...loaded, ...formats })) };
    },
    review: async ({ cwd, timeline, file, from, to, sheets, platform, every, projectFormat, preset, loop, cropAt, pop: popRef, onion, speed, view }, caller) => {
      if (preset !== undefined && file === undefined) {
        throw new RpcError(ErrorCode.InvalidParams, "`preset` checks an exported file against its export plan: pass `file` too.", { issues: [{ path: ["file"], message: "required with `preset`" }] });
      }
      const dir = await root(cwd);
      const reviewView = await viewOf(dir, caller, view);
      // A marker, beat, bar or word names a time of the timeline, also when its exported file is reviewed. Seconds need no
      // timeline, so a file review with no timeline in the project still takes them.
      let pop: number | undefined;
      if (typeof popRef === "string") {
        const loaded = await timelines.viewTimeline(dir, timeline, reviewView);
        pop = await resolveTimeRefArg("review", "pop", popRef, loaded.timeline, gridLoaderFor(dir)(loaded), wordLoaderFor(dir)(loaded));
      } else pop = popRef;
      // A proposal's version of requirements.json is judged when the run looks at the proposal.
      const shownRequirements = reviewView === "proposal" ? await timelines.viewConfig(dir, "requirements", reviewView) : null;
      const proposed = shownRequirements?.proposal ? requirementsFromState(shownRequirements.state) : null;
      return reviews.run(dir, {
        timeline,
        ...(proposed ? { requirements: proposed.file, ...(proposed.error !== undefined ? { requirementsError: proposed.error } : {}) } : {}),
        ...(cropAt ? { cropAt } : {}),
        ...(pop !== undefined ? { pop } : {}),
        ...(onion !== undefined ? { onion } : {}),
        ...(speed !== undefined ? { speed } : {}),
        ...(file ? { file: resolve(cwd, file) } : {}),
        from,
        to,
        sheets,
        platform,
        every,
        projectFormat,
        preset,
        loop,
        view: reviewView,
        ...(projectFormat !== undefined ? await viewFormats(dir, reviewView) : {}),
      });
    },
    analyze: async ({ cwd, file, name, threshold, speech, faces }, _caller, request) => {
      const dir = await root(cwd);
      const path = resolve(cwd, file);
      const inside = relative(dir, path);
      const input = (inside === "" || inside.startsWith("..") || isAbsolute(inside) ? path : inside).split(sep).join("/");
      return inJob({ kind: "analyze", project: dir, asset: input }, async (ctx) => {
        ctx.update({ step: "analyze", progress: 0 });
        return analyses.run(
          dir,
          { file: path, name, threshold, speech, faces },
          {
            signal: ctx.signal,
            progress: (progress) => ctx.update({ progress }),
            // The caller may be gone (the job outlives it): its progress is then dropped.
            stage: (message) => {
              try {
                request.progress({ message, stage: "analyze", values: { file: input } });
              } catch {
                // Connection closed.
              }
            },
          },
        );
      });
    },
    "brand.capture": async ({ cwd, url, sections }, _caller, request) => {
      const dir = await root(cwd);
      const checked = checkCaptureUrl(url);
      if (!checked.ok) throw new RpcError(ErrorCode.InvalidOperation, `brand.capture: ${checked.problem.message}`, { op: "brand.capture", reason: checked.problem.reason, field: "url" });
      const target = checked.url;
      return inJob({ kind: "brand", project: dir, asset: target.href }, async (ctx) => {
        ctx.update({ step: "capture", progress: 0 });
        return brands.capture(dir, target, {
          signal: ctx.signal,
          progress: (progress) => ctx.update({ progress }),
          stage: (message) => {
            try {
              request.progress({ message, stage: "capture", values: { url: target.href } });
            } catch {
              // Connection closed.
            }
          },
        }, sections ? { sections } : {});
      });
    },
    "brand.show": async ({ cwd }) => brands.show(await root(cwd)),
    "brand.importFigma": async ({ cwd, dir: folder }) => {
      const dir = await root(cwd);
      if (/^~(?:[/\\]|$)/.test(folder)) {
        throw new RpcError(ErrorCode.AssetNotFound, `brand.importFigma: ${folder} starts with ~, which the daemon does not expand: pass the folder's absolute path.`, { path: folder });
      }
      return brands.importFigma(dir, resolve(cwd, folder), (await readProjectConfig(dir)).resolution);
    },
    "analyze.diff": async ({ cwd, file, reference, name, lag, maxLag, every, snapshots }, _caller, request) => {
      const dir = await root(cwd);
      const path = resolve(cwd, file);
      const inside = relative(dir, path);
      const input = (inside === "" || inside.startsWith("..") || isAbsolute(inside) ? path : inside).split(sep).join("/");
      return inJob({ kind: "analyze", project: dir, asset: input }, async (ctx) => {
        ctx.update({ step: "analyze", progress: 0 });
        return analyses.diff(
          dir,
          { file: path, reference: resolve(cwd, reference), name, lag, maxLag, every, snapshots },
          {
            signal: ctx.signal,
            progress: (progress) => ctx.update({ progress }),
            stage: (message) => {
              try {
                request.progress({ message, stage: "analyze", values: { file: input } });
              } catch {
                // Connection closed.
              }
            },
          },
        );
      });
    },
    cover: async ({ cwd, timeline, view, ...choice }, caller) => {
      const dir = await root(cwd);
      const { view: shown, proposal, ...loaded } = await timelines.viewTimeline(dir, timeline, await viewOf(dir, caller, view));
      return { view: shown, proposal, ...(await exports.cover(dir, { timeline, ...choice }, loaded)) };
    },
    "export.otio": async ({ cwd, timeline, view, ...choice }, caller) => {
      const dir = await root(cwd);
      const { view: shown, proposal, ...loaded } = await timelines.viewTimeline(dir, timeline, await viewOf(dir, caller, view));
      return { view: shown, proposal, ...(await exports.otio(dir, { timeline, ...choice }, loaded)) };
    },
    "export.premiereXml": async ({ cwd, timeline, view, ...choice }, caller) => {
      const dir = await root(cwd);
      const { view: shown, proposal, ...loaded } = await timelines.viewTimeline(dir, timeline, await viewOf(dir, caller, view));
      return { view: shown, proposal, ...(await exports.premiereXml(dir, { timeline, ...choice }, loaded)) };
    },
    transcribe: async ({ cwd, asset, provider, model, language, yes, confirmation }, _caller, request) => {
      await projects.requireEnclosing(cwd); // Throws ProjectNotFound.
      const { dir, config } = (await readEnclosingProject(cwd))!;
      const providerId = provider ?? config.transcription?.provider ?? DEFAULT_TRANSCRIPTION_PROVIDER;
      const overrides = { dir, binaries: config.binaries };
      const chosenModel = model ?? (await configuredModel(config, providerId));
      // Every subscriber of the project sees this run, not only its caller (#742: a CLI run was invisible in the app).
      const announcer = announceTranscription(
        `t_${++transcriptionRuns}`,
        relative(dir, resolve(cwd, asset)).split(sep).join("/"),
        (update) => publishFor("transcription.progress", dir, { project: dir, ...update }),
        request.progress,
      );
      return transcribing(dir, () => transcribeAsset({
        projectDir: dir,
        asset: resolve(cwd, asset),
        providerId,
        provider: () => plugins.transcriptionProvider(dir, providerId),
        model: chosenModel,
        language: language ?? config.transcription?.language,
        tools: transcriberTools(overrides),
        media: { derivedAudio: (rel, onProgress) => media.derivedAudio(dir, rel, onProgress) },
        extractAudio: options.extractAudio,
        progress: announcer.progress,
        yes,
        confirmation,
        // A text-only cloud model: whisper.cpp times its words here, with this machine's default model (ADR 0046 d11).
        localTiming: async () => ({
          provider: await localTranscription(dir, DEFAULT_TRANSCRIPTION_PROVIDER, asset),
          providerId: DEFAULT_TRANSCRIPTION_PROVIDER,
          model: await models.defaultFor(DEFAULT_TRANSCRIPTION_PROVIDER),
        }),
      })).then(
        (result) => {
          announcer.end();
          return result;
        },
        (error: unknown) => {
          announcer.end(error);
          throw error;
        },
      );
    },
    "transcribe.speakers": async ({ cwd, asset, speakers }, _caller, request) => {
      await projects.requireEnclosing(cwd); // Throws ProjectNotFound.
      const { dir, config } = (await readEnclosingProject(cwd))!;
      const overrides = { dir, binaries: config.binaries };
      return transcribing(dir, () => diarizeAsset({
        projectDir: dir,
        asset: resolve(cwd, asset),
        speakers,
        tools: transcriberTools(overrides),
        media: { derivedAudio: (rel, onProgress) => media.derivedAudio(dir, rel, onProgress) },
        extractAudio: options.extractAudio,
        diarize: options.diarize,
        progress: request.progress,
      }));
    },
    "transcribe.verify": async ({ cwd, export: file, timeline, provider, model, language }, _caller, request) => {
      await projects.requireEnclosing(cwd); // Throws ProjectNotFound.
      const { dir, config } = (await readEnclosingProject(cwd))!;
      const providerId = provider ?? config.transcription?.provider ?? DEFAULT_TRANSCRIPTION_PROVIDER;
      const overrides = { dir, binaries: config.binaries };
      return transcribing(dir, async () => verifyExport({
        projectDir: dir,
        exportFile: resolve(cwd, file),
        timelineId: timeline,
        timeline: (await timelines.load(dir, timeline)).timeline,
        providerId,
        provider: () => localTranscription(dir, providerId, file),
        model: model ?? config.transcription?.model,
        defaultModel: await models.defaultFor(providerId),
        language: language ?? config.transcription?.language,
        tools: transcriberTools(overrides),
        assetHash: async (rel) => (await media.derivedAudio(dir, rel)).hash,
        extractAudio: options.extractAudio,
        progress: request.progress,
      }));
    },
    "model.list": async ({ cwd }) => {
      const listed = await models.list();
      if (!cwd) return { ...listed, providers: [], providersError: null, project: null };
      const found = await readEnclosingProject(cwd);
      if (!found) return { ...listed, providers: [], providersError: `No Frameshell project in ${cwd} or its parents.`, project: null };
      const { dir, config } = found;
      let providers: MethodResult<"model.list">["providers"] = [];
      let providersError: string | null = null;
      try {
        providers = await Promise.all(
          (await plugins.transcriptionProviders(dir)).map(async (provider) => ({
            id: provider.id,
            defaultModel: provider.defaultModel ?? null,
            userModels: provider.userModels
              ? { formats: [...provider.userModels.formats], options: (provider.userModels.options ?? []).map(({ key, values }) => ({ key, values: [...values] })) }
              : null,
            models: await Promise.all(
              (provider.models ?? []).map(async ({ id, managedModel }) => {
                const location = managedModel ? await binaries.locateModel(managedModel).catch(() => null) : null;
                return { id, size: location?.pinned.size ?? null, downloaded: location?.installed ?? false };
              }),
            ),
          })),
        );
      } catch (error) {
        providersError = (error as Error).message;
      }
      const providerId = config.transcription?.provider ?? DEFAULT_TRANSCRIPTION_PROVIDER;
      const own = providers.find((provider) => provider.id === providerId)?.defaultModel ?? null;
      const effective = config.transcription?.model ?? listed.defaults[providerId] ?? own;
      return { ...listed, providers, providersError, project: { dir, provider: providerId, model: config.transcription?.model ?? null, effective } };
    },
    "model.add": async ({ id, file, options: settings }, _caller, request) => models.add(id, file, settings, request.progress),
    "model.remove": async ({ id }) => models.remove(id),
    "model.default": async ({ provider, model, cwd }) => {
      const dir = cwd ? ((await readEnclosingProject(cwd))?.dir ?? null) : null;
      if (model !== null) await checkModelId(model, provider, dir);
      return { provider, model, previous: await models.setDefault(provider, model) };
    },
    "transcription.set": async ({ cwd, provider, model }) => {
      await projects.requireEnclosing(cwd); // Throws ProjectNotFound.
      const { dir, config } = (await readEnclosingProject(cwd))!;
      const providerId = provider ?? config.transcription?.provider ?? DEFAULT_TRANSCRIPTION_PROVIDER;
      if (model !== null) await checkModelId(model, providerId, dir);
      const { model: _previous, ...kept } = config.transcription ?? {};
      const previous = await projects.writeTranscription(dir, { ...kept, provider: providerId, ...(model !== null ? { model } : {}) });
      return { provider: providerId, model, previous: previous?.model ?? null };
    },
    "file.write": ({ path, content }, caller) => projects.writeFile(path, content, journalAuthorOf(caller)),
    "file.uses": ({ path }) => fileUses(path),
    "asset.import": async ({ cwd, files, mode, ...provenance }) => {
      const dir = await root(cwd);
      const result = await media.import(dir, files, mode);
      const recorded = Object.values(provenance).some((value) => value !== undefined);
      if (recorded) await credits.record(dir, [...new Set(result.imported.map((entry) => entry.asset))], provenance);
      return { ...result, imported: result.imported.map((entry) => ({ ...entry, provenance: recorded })) };
    },
    "credits.set": async ({ cwd, asset, ...provenance }) => {
      const dir = await root(cwd);
      const [entry] = await credits.record(dir, [projectPath(dir, cwd, asset, "asset", "credits.set")], provenance);
      return { dir, entry: entry! };
    },
    "credits.check": async ({ cwd }) => credits.check(await root(cwd)),
    "asset.list": async ({ cwd }) => {
      const dir = await root(cwd);
      return { dir, assets: await media.list(dir) };
    },
    gc: async ({ cwd, dryRun }) => {
      const dir = await root(cwd);
      const clipDir = clipRoot(dir);
      const active = [...jobs.list({ project: dir, active: true }), ...clipJobs.list({ project: clipDir, active: true })];
      // A batch between two rows still needs the clip renders of the rows to come (ADR 0040).
      const batching = batches.active(dir);
      const temps = active.length === 0 && !batching;
      const busy = batching || active.some((job) => job.kind === "clip" || job.kind === "render");
      const derived = await media.gc(dir, { dryRun, temps, hashUnknown: true, transcribing: transcriptions.has(canonicalPathSync(dir)), analyzing: active.some((job) => job.kind === "analyze") });
      const cache = await clips.gc(clipDir, { dryRun, temps, busy });
      const proposals = await timelines.gcProposals(dir, dryRun);
      const shootCache = await shoots.gc(dir, { dryRun, temps });
      const baked = await audioFx.gc(dir, { dryRun, temps, busy: batching || active.some((job) => job.kind === "render") });
      const removed = [...derived.removed, ...cache.removed, ...proposals, ...shootCache, ...baked.removed].sort((a, b) =>
        a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
      );
      const skipped = [...derived.skipped, ...cache.skipped, ...baked.skipped];
      if (!temps) skipped.push({ area: "temp", reason: "jobs of this project are running; temp files may be theirs." });
      const bytes = removed.reduce((sum, entry) => sum + entry.bytes, 0);
      return { dir, dryRun, removed, bytes, forgotten: derived.forgotten, skipped };
    },
    "clip.renders": async ({ cwd, timeline, format }) => {
      const dir = await root(cwd);
      if (format === undefined) return clips.status(clipRoot(dir), timeline);
      const config = await readProjectConfig(dir);
      const formats = projectFormats(config);
      const found = formats.find((entry) => entry.id === format);
      if (!found) throw formatNotFound(format, config);
      return clips.status(clipRoot(dir), timeline, found === formats[0] ? undefined : found);
    },
    "clip.live": async ({ cwd, timeline, clip }) => clips.live(clipRoot(await root(cwd)), timeline, clip),
    "clip.textFit": async ({ cwd, timeline, clip, props, at }) =>
      textFit.check(clipRoot(await root(cwd)), { timeline, clip, ...(props ? { props } : {}), ...(at ? { at } : {}) }),
    "clip.verify": async ({ cwd, timeline, clip, probes, tolerance }) => clipVerifier.verify(clipRoot(await root(cwd)), { timeline, clip, probes, tolerance }),
    "chroma.detect": async ({ cwd, timeline, clip, at, x, y, view }, caller) => {
      const dir = await root(cwd);
      const shown = await timelines.viewTimeline(dir, timeline, await viewOf(dir, caller, view));
      return { view: shown.view, proposal: shown.proposal, ...(await chromaDetector.detect(dir, shown.timeline, { timeline, fps: shown.fps, clip, at, x, y })) };
    },
    "grade.analyze": async ({ cwd, timeline, clip, at, from, to, samples, view }, caller) => {
      const dir = await root(cwd);
      const shown = await timelines.viewTimeline(dir, timeline, await viewOf(dir, caller, view));
      const analysis = await gradeAnalyzer.analyze(dir, shown.timeline, { timeline, fps: shown.fps, clip, at, from, to, samples });
      return { view: shown.view, proposal: shown.proposal, ...analysis };
    },
    "grade.looks": async () => ({ looks: GRADE_LOOKS.map(({ name, summary, grade }) => ({ name, summary, grade: { ...grade } })) }),
    "grade.compare": async ({ cwd, timeline, clip, looks, at, out, tileWidth, projectFormat, view }, caller) => {
      const dir = await root(cwd);
      const { view: shown, proposal, ...loaded } = await timelines.viewTimeline(dir, timeline, await viewOf(dir, caller, view));
      const formats = projectFormat !== undefined ? await viewFormats(dir, shown) : {};
      const request = { clip, looks, at, out: out === undefined ? undefined : resolve(cwd, out), tileWidth, projectFormat };
      return { view: shown, proposal, ...(await gradeComparer.compare(dir, { ...loaded, ...formats }, request)) };
    },
    "clip.compare": async ({ cwd, timeline, clip, looks, at, out, tileWidth, projectFormat, final, yes, view }, caller) => {
      const dir = await root(cwd);
      const { view: shown, proposal, ...loaded } = await timelines.viewTimeline(dir, timeline, await viewOf(dir, caller, view));
      const formats = projectFormat !== undefined ? await viewFormats(dir, shown) : {};
      const request = { clip, looks, at, out: out === undefined ? undefined : resolve(cwd, out), tileWidth, projectFormat, final, yes };
      return { view: shown, proposal, ...(await clipComparer.compare(dir, { ...loaded, ...formats }, request)) };
    },
    "audio.bakes": async ({ cwd, timeline, view }, caller) => {
      const dir = await root(cwd);
      const shown = await timelines.viewTimeline(dir, timeline, await viewOf(dir, caller, view));
      const flat = await resolveNested(dir, shown.timeline, undefined, shown.fps);
      return { timeline, revision: shown.timeline.revision, bakes: await audioFx.status(dir, flat, true) };
    },
    "context.write": async ({ cwd, name, content }) => writeContext(await root(cwd), name, content),
    "inspect.point": async ({ cwd, timeline, at, x, y, unit, segment, view }, caller, request) => {
      const dir = await root(cwd);
      const shown = await timelines.viewTimeline(dir, timeline, await viewOf(dir, caller, view));
      const loaded = { timeline: await resolveNested(dir, shown.timeline, undefined, shown.fps), fps: shown.fps };
      const onProgress = (update: Progress) => {
        try {
          request.progress(update);
        } catch {
          // Connection closed.
        }
      };
      return { view: shown.view, proposal: shown.proposal, ...(await inspector.point(dir, { timeline, at, x, y, unit, segment }, loaded, onProgress)) };
    },
    "job.list": async ({ cwd, active }) => {
      const dir = await root(cwd);
      return { dir, jobs: listJobs({ project: dir, active }) };
    },
    "job.cancel": async ({ cwd, job: id }) => {
      const dir = await root(cwd);
      const found = clipJobs.get(id) ?? generationJobs.get(id) ?? jobs.get(id);
      if (!found || canonicalPathSync(found.project) !== canonicalPathSync(dir)) {
        throw new RpcError(ErrorCode.InvalidOperation, `job.cancel: no job ${id} in this project; \`job.list\` shows the current ones.`, { op: "job.cancel", reason: "unknown-job", field: "job" });
      }
      if (found.kind === "generate") return { dir, job: (await generations.cancel(id)) ?? found };
      if (found.kind !== "clip" && found.kind !== "render") {
        throw new RpcError(ErrorCode.InvalidOperation, `job.cancel: ${id} is a ${found.kind} job; only exports (kind render), generated-clip renders (kind clip) and video generations (kind generate) can be canceled.`, { op: "job.cancel", reason: "not-cancelable", field: "job" });
      }
      return { dir, job: (found.kind === "clip" ? clipJobs : jobs).cancel(id) ?? found };
    },
    "events.subscribe": async ({ cwd, events: names }, _caller, request) => {
      const dir = await root(cwd);
      return { dir, events: events.subscribe(request.sink, await canonicalPath(dir), dir, names) };
    },
    "events.unsubscribe": async ({ cwd, events: names }, _caller, request) => {
      const dir = await root(cwd);
      return { dir, events: events.unsubscribe(request.sink, await canonicalPath(dir), names) };
    },
    "script.outline": async ({ cwd, file }, caller) => {
      const dir = await root(cwd);
      // Bars in a heading read the main timeline's tempo; loaded once, and only when a heading asks.
      let main: Promise<(ref: number | string) => Promise<number>> | undefined;
      const plannedTime = (ref: number | string) =>
        (main ??= loadFor(dir, "main", caller).then((loaded) => {
          const grid = gridLoaderFor(dir)(loaded);
          const words = wordLoaderFor(dir)(loaded);
          return (next: number | string) => resolveTimeRefAsync(next, loaded.timeline, grid, words);
        }))
          .then((resolve) => resolve(ref));
      return outlineScript(dir, cwd, file, plannedTime);
    },
    "shoot.status": async ({ cwd, script }) => shoots.status(await root(cwd), cwd, script),
    "shoot.add": async ({ cwd, script, asset, scene, recordedAt }, caller) => shoots.add(await root(cwd), cwd, { script, asset, scene, recordedAt, by: journalAuthorOf(caller) }),
    "shoot.assemble": (params, caller) => assemble(params, caller),
    "shoot.session.cut": async ({ cwd, script, scene, session, start, end, sounds, recordedAt }, caller) => {
      const dir = await root(cwd);
      const cut = await shoots.cut(dir, cwd, { script, scene, session: { id: session, start, end, sounds }, recordedAt, by: journalAuthorOf(caller) });
      const job = queueTake(dir, cut.script, cut.take);
      const status = await shoots.status(dir, cwd, cut.script);
      return { file: cut.file, take: status.takes.find((take) => take.id === cut.take.id)!, job };
    },
    "shoot.session.end": async ({ cwd, script, session, assets, names, mics, micNames, soundOf, offsets, screens, name }, caller) => {
      const dir = await root(cwd);
      const { script: scriptPath, takes } = await shoots.sessionTakes(dir, cwd, script, session);
      const runs = () => Promise.all(takes.map((take) => takeRuns.get(`${dir}\0${take.id}`)));
      await runs();
      // A take whose run failed or was lost (cut as the session ended, a daemon restart) is transcribed again now
      // that its files are finished, so its words reach the transcripts.
      for (const take of takes) if (!takeRuns.has(`${dir}\0${take.id}`) && !(await readTakeWords(dir, take.id))) queueTake(dir, scriptPath, take);
      await runs();
      const transcripts = await writeSessionTranscripts(dir, takes, { hash: (rel) => media.hash(dir, rel) });
      const { timeline } = await shoots.status(dir, cwd, script);
      if (!(await exists(timelinePath(dir, timeline)))) await timelines.writeFile(dir, timeline, `${JSON.stringify(createTimeline(timeline), null, 2)}\n`);
      const warnings: string[] = [];
      let group: string | null = null;
      if (assets.length > 0) {
        const created = await createGroup({ cwd, timeline, assets, names, mics, micNames, soundOf, name, offsets, screens }, caller);
        group = created.group;
        warnings.push(...created.warnings);
        // The session's chosen takes become its shots: the shot over the whole recording would only be cut away.
        await operate("clip.remove", { cwd, timeline, clip: created.clip }, caller);
      }
      await shoots.endSession(dir, cwd, { script, session, group });
      const assembled = await assemble({ cwd, script, snap: true }, caller);
      return { timeline, group, transcripts, tx: assembled.tx, warnings: [...warnings, ...assembled.warnings] };
    },
    "shoot.discard": async ({ cwd, script, take, restore }) => shoots.discard(await root(cwd), cwd, { script, take, restore }),
    "shoot.accept": async ({ cwd, script, take, deviations, undo }, caller) =>
      shoots.accept(await root(cwd), cwd, { script, take, deviations, undo, by: journalAuthorOf(caller) }),
    "shoot.choose": async ({ cwd, script, scene, take }) => shoots.choose(await root(cwd), cwd, { script, scene, take }),
    "script.check": async ({ cwd, file }) => {
      const dir = await root(cwd);
      const names = await people.names(dir).then(
        (found) => ({ people: found }),
        (error: unknown) => ({ people: [], warning: `people.json could not be read, speakers not matched: ${(error as Error).message.split("\n")[0]}` }),
      );
      return checkScript(dir, cwd, file, names);
    },
    "voiceover.generate": async ({ cwd, script, lines, provider, voice, yes, confirmation, verify }, _caller, request) => {
      const dir = await root(cwd);
      const verifyServices = verify ? await takeTranscription(dir) : null;
      // Built in: the daemon's own list, then this machine's `command` provider (global config only, ADR 0034).
      const command = await readCommandSpeechProvider(dirs.configDir);
      const builtIn = new Map([...(options.speechProviders ?? []), ...(command ? [command] : [])].map((speech) => [speech.id, speech] as const));
      const speechProvider = async (id: string): Promise<SpeechProvider> => {
        const own = builtIn.get(id);
        if (own) return own;
        try {
          return await plugins.speechProvider(dir, id);
        } catch (error) {
          if (!(error instanceof RpcError) || error.code !== ErrorCode.SpeechProviderNotFound) throw error;
          const available = [...builtIn.keys(), ...((error.data as { available?: string[] } | undefined)?.available ?? [])];
          if (id === COMMAND_SPEECH_PROVIDER) throw commandNotConfigured(dirs.configDir, available);
          if (builtIn.size === 0) throw error;
          throw new RpcError(ErrorCode.SpeechProviderNotFound, `${error.message} Built in: ${[...builtIn.keys()].join(", ")}.`, { provider: id, available });
        }
      };
      const key = canonicalPathSync(dir);
      const stop = new AbortController();
      const call = { stop, sink: request.sink };
      const calls = voiceoverCalls.get(key) ?? new Set();
      calls.add(call);
      voiceoverCalls.set(key, calls);
      const work = () => {
        if (stop.signal.aborted) throw voiceoverCanceledBeforeStart(provider ?? null);
        return transcribing(dir, () => generateVoiceover({
          root: dir,
          cwd,
          script,
          ...(lines ? { lines } : {}),
          ...(provider ? { provider } : {}),
          ...(voice ? { voice } : {}),
          yes,
          ...(confirmation ? { confirmation } : {}),
          verify: verifyServices,
          speechProvider,
          speechProviders: async () => [
            ...builtIn.keys(),
            ...(await plugins.speechProviders(dir).then((found) => found.map((speech) => speech.id), () => [])),
          ],
          ensureBinary: async (name) => binaries.ensure(name, await projectBinaries(dir)),
          importAssets: (files) => media.import(dir, files, "copy"),
          uses: async (file) => (await fileUses(join(dir, ...file.split("/")))).uses,
          progress: (update) => {
            try {
              request.progress(update);
            } catch {
              // Connection closed.
            }
          },
          signal: AbortSignal.any([voiceoverAbort.signal, stop.signal]),
        }));
      };
      // One run per project at a time: two runs over one script would write the same takes. A call canceled while it
      // waits ends at once, but the calls behind it still wait for the run in front of it.
      const turn = voiceoverRuns.get(key) ?? Promise.resolve();
      const canceledWaiting = new Promise<never>((_resolve, reject) => {
        stop.signal.addEventListener("abort", () => reject(voiceoverCanceledBeforeStart(provider ?? null)), { once: true });
      });
      // A closed connection cancels its own run like `voiceover.cancel` does: same `stop`, same result, takes kept.
      const onClosed = () => stop.abort();
      if (request.closed.aborted) onClosed();
      else request.closed.addEventListener("abort", onClosed, { once: true });
      const run = Promise.race([turn, canceledWaiting]).then(work);
      const none = () => undefined;
      const settled = Promise.all([turn, run.then(none, none)]).then(none);
      voiceoverRuns.set(key, settled);
      void settled.then(() => {
        if (voiceoverRuns.get(key) === settled) voiceoverRuns.delete(key);
      });
      return run.finally(() => {
        request.closed.removeEventListener("abort", onClosed);
        calls.delete(call);
        if (calls.size === 0 && voiceoverCalls.get(key) === calls) voiceoverCalls.delete(key);
      });
    },
    "voiceover.captions": async (params, caller, request) => {
      const { cwd, timeline, dryRun } = params;
      const dir = await root(cwd);
      const plan = await transcribing(dir, async () =>
        planVoiceoverCaptions(params, {
          root: dir,
          load: async () => loadFor(dir, timeline, caller),
          transcription: await takeTranscription(dir),
          hash: (rel) => media.hash(dir, rel),
          progress: (update) => {
            try {
              request.progress(update);
            } catch {
              // Connection closed.
            }
          },
          signal: AbortSignal.any([voiceoverAbort.signal, request.closed]),
        }),
      );
      const report = { timeline, dryRun, script: plan.script, timing: plan.timing, lines: plan.lines, transcripts: plan.transcripts.map((built) => built.rel) };
      if (dryRun) return { ...report, revision: plan.revision, tx: null, track: plan.track, warnings: plan.warnings };
      // The words first: the phrases name their ids, and a subtitle track shows nothing without them.
      for (const built of plan.transcripts) await writeJsonAtomic(built.path, built.transcript);
      const written = await inOneTransaction("voiceover.captions", { dir, cwd, timeline, caller, revision: plan.revision, label: plan.label }, (apply) => runCaptionsPlan(plan, apply));
      return {
        ...report,
        revision: written.revision,
        tx: written.tx,
        track: { ...plan.track, id: written.track },
        warnings: [...new Set([...plan.warnings, ...written.warnings])],
      };
    },
    "voiceover.cancel": async ({ cwd }, _caller, request) => {
      const mine = [...(voiceoverCalls.get(canonicalPathSync(await root(cwd))) ?? [])].filter((call) => call.sink === request.sink);
      for (const call of mine) call.stop.abort();
      return { canceled: mine.length > 0 };
    },
    "voiceover.place": async (params, caller) => {
      const { cwd, timeline, dryRun } = params;
      const dir = await root(cwd);
      const gridOf = gridLoaderFor(dir);
      const wordsOn = wordLoaderFor(dir);
      const plan = await planVoiceoverPlacement(params, {
        root: dir,
        load: async () => loadFor(dir, timeline, caller),
        resolve: (ref, loaded) => resolveTimeRefAsync(ref, loaded.timeline, gridOf(loaded), wordsOn(loaded)),
      });
      const report = { timeline, script: plan.script, track: plan.track, lines: plan.lines, dryRun };
      const planned = plan.clips.map((clip) => ({ line: clip.line, phrase: clip.phrase, file: clip.file, in: clip.in, out: clip.out, start: clip.start, end: clip.end, speed: clip.speed, duration: clip.duration, anchor: clip.anchor }));
      if (dryRun || plan.clips.length === 0) {
        const warnings = !dryRun && plan.remove.length > 0 ? [...plan.warnings, `Nothing was placed, so \`replace\` removed nothing: ${plan.remove.join(", ")} stay on the timeline.`] : plan.warnings;
        return { ...report, revision: plan.revision, tx: null, placed: planned.map((clip) => ({ ...clip, clip: null })), replaced: dryRun ? plan.remove : [], warnings };
      }
      const written = await inOneTransaction("voiceover.place", { dir, cwd, timeline, caller, revision: plan.revision, label: plan.label }, (apply) => runVoiceoverPlan(plan, apply));
      return {
        ...report,
        revision: written.revision,
        tx: written.tx,
        track: { ...plan.track, id: written.track },
        placed: planned.map((clip, index) => ({ ...clip, clip: written.clipIds[index]! })),
        replaced: plan.remove,
        warnings: [...new Set([...plan.warnings, ...written.warnings])],
      };
    },
    "audio.inspect": async ({ cwd, assets, spectrogram }) => {
      const dir = await root(cwd);
      // Resolved first: a path outside the project or missing fails the call; a file that has no sound only skips itself.
      const rels: string[] = [];
      for (const asset of assets) rels.push((await resolveAsset(dir, resolve(cwd, asset))).rel);
      const files = [...new Set(rels)];
      type Read = { item: AudioFacts; skip: null } | { item: null; skip: { asset: string; reason: string } };
      const read: Read[] = new Array(files.length);
      let next = 0;
      // A few files at a time: each one is an ffmpeg decode and, with spectrograms, a worker thread.
      const lane = async () => {
        for (let index = next++; index < files.length; index = next++) {
          const rel = files[index]!;
          read[index] = await audition.inspect(dir, rel, spectrogram).then(
            (item): Read => ({ item, skip: null }),
            (error: unknown): Read => {
              if (error instanceof RpcError && error.code !== ErrorCode.InvalidOperation) throw error;
              return { item: null, skip: { asset: rel, reason: error instanceof Error ? error.message : String(error) } };
            },
          );
        }
      };
      await Promise.all(Array.from({ length: Math.min(AUDIO_INSPECT_LANES, files.length) }, lane));
      return { items: read.flatMap(({ item }) => (item ? [item] : [])), skipped: read.flatMap(({ skip }) => (skip ? [skip] : [])) };
    },
    "generation.models": async ({ cwd }) => generations.models(await root(cwd)),
    "generation.create": async (params) => generations.create(await root(params.cwd), params.cwd, params),
    "generation.list": async ({ cwd }) => generations.list(await root(cwd)),
    "generation.resume": async ({ cwd, id }) => generations.resume(await root(cwd), id),
    "sound.sfx": async ({ cwd, kind, variant, seed, pitch, length }) => {
      const dir = await root(cwd);
      return serialSound(dir, () => makeTake(dir, { kind, variant, seed, pitch, length }));
    },
    "sound.place": async (params, caller) => {
      const { cwd, timeline } = params;
      const dir = await root(cwd);
      const gridOf = gridLoaderFor(dir);
      const wordsOn = wordLoaderFor(dir);
      const plan = await planSounds(params, {
        root: dir,
        timeline,
        load: async () => loadFor(dir, timeline, caller),
        resolve: (ref, loaded) => resolveTimeRefAsync(ref, loaded.timeline, gridOf(loaded), wordsOn(loaded)),
        take: (spec) => serialSound(dir, () => makeTake(dir, spec)),
        sfxUnderVoice: async () => resolveStyle(await readStyleFile(dir)).sound.sfxUnderVoice.value,
      });
      if (plan.sounds.length === 0) {
        return { timeline, revision: plan.revision, tx: null, tracks: [], placed: [], skipped: plan.skipped, generated: plan.generated, warnings: plan.warnings };
      }
      const written = await inOneTransaction("sound.place", { dir, cwd, timeline, caller, revision: plan.revision, label: plan.label }, (apply) => runPlan(plan, apply));
      return {
        timeline,
        revision: written.revision,
        tx: written.tx,
        tracks: written.tracks,
        placed: written.placed,
        skipped: plan.skipped,
        generated: plan.generated,
        warnings: allWarnings(plan, written.warnings),
      };
    },
    "sound.music": async (params, caller) => {
      const { cwd, timeline } = params;
      const dir = await root(cwd);
      const gridOf = gridLoaderFor(dir);
      const wordsOn = wordLoaderFor(dir);
      const plan = await planMusic(params, {
        load: async () => loadFor(dir, timeline, caller),
        duration: async () => (await timelines.show(dir, timeline, await viewOf(dir, caller, undefined))).duration,
        resolve: (ref, loaded) => resolveTimeRefAsync(ref, loaded.timeline, gridOf(loaded), wordsOn(loaded)),
        take: (spec) =>
          serialSound(dir, () => generateMusic({ root: dir, spec, importAssets: (files) => media.import(dir, files, "copy"), credit: (file) => creditTake(dir, file) })),
        musicUnderVoice: () => styleMusicUnderVoice(dir),
      });
      const { take, spec, placement } = plan;
      const facts = {
        file: take.file,
        state: take.state,
        preset: spec.preset,
        bpm: spec.bpm,
        meter: spec.meter,
        bars: take.mark.sections.reduce((sum, section) => sum + section.bars, 0),
        seed: spec.seed,
        chords: [...spec.chords],
        sections: sectionStarts(spec),
        duration: take.grid.duration,
        hitAt: take.grid.hitAt,
        lufs: take.mark.lufs,
        peakDb: take.mark.peakDb,
        beats: take.beats,
        imported: take.imported,
        credited: take.credited,
      };
      if (!placement) return { ...facts, timeline: null, revision: null, tx: null, track: null, clip: null, start: null, gain: null, tempo: null, warnings: plan.warnings };
      const written = await inOneTransaction("sound.music", { dir, cwd, timeline, caller, revision: placement.revision, label: placement.label }, (apply) => runMusicPlacement(placement, take.file, apply));
      return {
        ...facts,
        timeline,
        revision: written.revision,
        tx: written.tx,
        track: written.track,
        clip: written.clip,
        start: placement.start,
        gain: placement.gain,
        tempo: placement.tempo,
        warnings: [...new Set([...plan.warnings, ...written.warnings])],
      };
    },
    "timeline.show": async ({ cwd, timeline, view, grid }, caller) => {
      const dir = await root(cwd);
      const shown = await timelines.show(dir, timeline, await viewOf(dir, caller, view));
      if (!grid) return shown;
      const found = await gridOf(dir, timeline, shown.view, shown.duration);
      return { ...shown, ...(found.grid ? { grid: found.grid } : {}), ...(found.problem ? { gridProblem: found.problem } : {}) };
    },
    "tempo.show": async ({ cwd, timeline, view }, caller) => {
      const dir = await root(cwd);
      const shown = await timelines.show(dir, timeline, await viewOf(dir, caller, view));
      const found = await gridOf(dir, timeline, shown.view, shown.duration);
      return {
        view: shown.view,
        proposal: shown.proposal,
        timeline,
        revision: shown.revision,
        tempo: shown.tempo ?? null,
        grid: found.grid,
        problem: found.problem,
      };
    },
    "tempo.set": (params, caller) => operate("tempo.set", params, caller),
    "letterbox.set": (params, caller) => operate("letterbox.set", params, caller),
    "track.list": async ({ cwd, timeline, view }, caller) => {
      const dir = await root(cwd);
      return timelines.tracks(dir, timeline, await viewOf(dir, caller, view));
    },
    "marker.list": async ({ cwd, timeline, view }, caller) => {
      const dir = await root(cwd);
      return timelines.markers(dir, timeline, await viewOf(dir, caller, view));
    },
    "marker.add": (params, caller) => operate("marker.add", params, caller),
    "marker.set": (params, caller) => operate("marker.set", params, caller),
    "marker.remove": (params, caller) => operate("marker.remove", params, caller),
    "track.add": (params, caller) => operate("track.add", params, caller),
    "track.remove": (params, caller) => operate("track.remove", params, caller),
    "track.set": async (params, caller) => {
      // ADR 0032 decision 6: image projects have no plates.
      if (typeof params.behind === "string" && (await readEnclosingProject(await root(params.cwd)))?.config.kind === "image") {
        throw new RpcError(ErrorCode.InvalidOperation, "track.set: image projects have no video to put a track behind (`behind`).", {
          op: "track.set",
          reason: "image project",
          field: "behind",
        });
      }
      return operate("track.set", params, caller);
    },
    "clip.add": (params, caller) => operate("clip.add", params, caller),
    "clip.move": (params, caller) => operate("clip.move", params, caller),
    "clip.copy": (params, caller) => operate("clip.copy", params, caller),
    "clip.trim": (params, caller) => operate("clip.trim", params, caller),
    "clip.split": (params, caller) => operate("clip.split", params, caller),
    "clip.remove": (params, caller) => operate("clip.remove", params, caller),
    "clip.set": (params, caller) => operate("clip.set", params, caller),
    "transition.set": (params, caller) => operate("transition.set", params, caller),
    "transition.remove": (params, caller) => operate("transition.remove", params, caller),
    "clip.key": (params, caller) => operate("clip.key", params, caller),
    "track.duck": async ({ cwd, timeline, track, under, depth, attackMs, releaseMs, threshold, gap, level }, caller) => {
      const dir = await root(cwd);
      const { timeline: loaded, fps } = await loadFor(dir, timeline, caller);
      const invalid = (reason: string, field: string) => new RpcError(ErrorCode.InvalidOperation, `track.duck: ${reason}`, { op: "track.duck", reason, field });
      const known = (id: string) => {
        const found = loaded.tracks.find((candidate) => candidate.id === id);
        if (!found) throw new RpcError(ErrorCode.TrackNotFound, `track.duck: no track "${id}" in timeline ${timeline}.`, { track: id, available: loaded.tracks.map((t) => t.id) });
        return found;
      };
      const music = known(track);
      if (music.kind !== "audio") throw invalid(`${track} is a ${music.kind} track; ducking writes gain keys on the clips of an audio track.`, "track");
      for (const id of under) {
        const voice = known(id);
        if (id === track) throw invalid(`${id} is the track being ducked; name the tracks with the voice in \`under\`.`, "under");
        if (voice.kind !== "video" && voice.kind !== "audio") {
          throw invalid(`${id} is a ${voice.kind} track; \`under\` takes video and audio tracks (a multicam program track has no sound of its own).`, "under");
        }
      }
      // `"style"`: the number the project's style gives; it is what is kept in `audio.duck` and reported.
      const dB = level === "style" ? await styleMusicUnderVoice(dir) : level;
      const ducking = duckPlanner(dir, { under, depth, attackMs, releaseMs, threshold, gap, level: dB });
      const curve = [{ time: 0, dip: 0 }];
      if (dB === undefined) {
        const result = await operate("track.duck", { cwd, timeline, track, curve, settings: ducking.settings }, caller, undefined, ducking.prepare);
        const heard = ducking.heard();
        return {
          ...result,
          track,
          under,
          stretches: heard.stretches.length,
          speechSeconds: Math.round(heard.stretches.reduce((sum, span) => sum + (span.end - span.start), 0) * 1000) / 1000,
          level: null,
          warnings: [...result.warnings, ...heard.warnings],
        };
      }
      // `level`: the static gain of each clip first, from the loudness of the voice and of the part of each file that plays, then the dip from that level, in one transaction.
      const plan = await planLevels(loaded, fps, { track, under, level: dB }, { reading: (asset, range) => loudnessStore.reading(dir, asset, range) });
      if (plan.voice === null || plan.target === null) {
        throw invalid(`there is no voice to measure on ${under.join(", ")}: \`level\` sets the music under the voice's loudness. ${plan.warnings.join(" ")}`.trim(), "level");
      }
      const { voice: voiceLufs, target, clips: levels } = plan;
      const warnings = new Set(plan.warnings);
      if (levels.length === 0) throw invalid(`no clip of ${track} can be set to a loudness.${[...warnings].length > 0 ? ` ${[...warnings].join(" ")}` : ""}`, "level");
      await assertFresh(dir, timeline, caller, "track.duck", loaded.revision, "the levels");
      let last: Awaited<ReturnType<typeof timelines.apply>> | undefined;
      const request = { op: "track.duck", args: { track, curve, settings: ducking.settings } } as OperationRequest;
      const written = await writeSteps(
        { dir, cwd, timeline, caller, label: `Duck music: ${track} ${dB} dB under the voice`, revision: loaded.revision, warnings },
        async (write) => {
          for (const { clip, gain } of levels) await write({ op: "clip.set", args: { clip, gain } } as OperationRequest);
          last = await write(request, (current) => ducking.prepare(current, request));
        },
      );
      const heard = ducking.heard();
      return {
        ...last!,
        revision: written.revision,
        track,
        under,
        stretches: heard.stretches.length,
        speechSeconds: Math.round(heard.stretches.reduce((sum, span) => sum + (span.end - span.start), 0) * 1000) / 1000,
        level: { under: dB, source: level === "style" ? "style" : "given", voice: voiceLufs, target, clips: levels },
        warnings: [...warnings, ...heard.warnings],
      };
    },
    cut: (params, caller) => operate("cut", params, caller),
    cleanup: async ({ cwd, timeline, pauses, breath, retakes, minConfidence, dryRun, skip }, caller) => {
      const dir = await root(cwd);
      const { timeline: loaded, fps } = await loadFor(dir, timeline, caller);
      const plan = await planTimelineCleanup(
        dir,
        loaded,
        fps,
        { pauses, breath, retakes, minConfidence, skip },
        {
          assetHash: async (rel) => (await media.derivedAudio(dir, rel)).hash,
          profile: (asset) => energy.profile(dir, asset),
          hasAudio: async (asset) => (await media.probe(dir, asset)).audio !== null,
        },
      );
      if (dryRun || plan.candidates.length === 0) return { timeline, revision: loaded.revision, dryRun, applied: false, tx: null, ...plan };
      // The plan can take seconds (first energy profile): cuts at the times of an older timeline would cut the wrong audio.
      const fresh = (await loadFor(dir, timeline, caller)).timeline.revision;
      if (fresh !== loaded.revision) {
        throw new RpcError(ErrorCode.StaleRevision, `cleanup: timeline ${timeline} changed from revision ${loaded.revision} to ${fresh} while the cuts were planned. Nothing was cut; run it again.`, {
          op: "cleanup",
          timeline,
          revision: loaded.revision,
          current: fresh,
        });
      }
      const key = authorOf(caller);
      const next = transactions.next(key, { standalone: true });
      const tx = transactions.isOpen(key, next) ? next : { id: next.id, label: cleanupLabel(plan.candidates) };
      await transactions.touching(key, tx, { root: dir, timeline });
      const warnings = new Set(plan.warnings);
      let revision = loaded.revision;
      try {
        // Last cut first: a cut moves everything after it, so the earlier ones keep their times.
        for (const candidate of [...plan.candidates].sort((a, b) => b.start - a.start)) {
          const request = { op: "cut", args: { from: candidate.start, to: candidate.end, snap: false } } as const;
          const result = await timelines.apply({ root: dir, cwd, timeline, request, author: journalAuthorOf(caller), tx });
          await transactions.applied(key, tx);
          revision = result.revision;
          for (const warning of result.warnings) warnings.add(warning);
        }
      } finally {
        await settle(key, tx);
      }
      return { timeline, revision, dryRun, applied: true, tx: tx.id, ...plan, warnings: [...warnings] };
    },
    "music.fit": async ({ cwd, timeline, clip, end, from, hit, exact, dryRun, skip }, caller) => {
      const dir = await root(cwd);
      const { timeline: loaded, fps } = await loadFor(dir, timeline, caller);
      const { operations, duckAgain, shapeAgain, ...report } = await planMusicFit(loaded, fps, { clip, end, from, hit, exact, skip, dryRun }, {
        loadGrid: (horizon) => tempoGrid({ fps, timeline: loaded, horizon, beatsOf: (asset) => beatsOf(dir, asset) }),
        loadWords: () => wordsOf(dir, loaded, fps),
        ...hitSources(dir),
      });
      if (dryRun || operations.length === 0) return { timeline, revision: loaded.revision, dryRun, applied: false, tx: null, ...report };
      // The plan can take seconds (first energy profile): a clip moved meanwhile would be fitted from stale times.
      await assertFresh(dir, timeline, caller, "music.fit", loaded.revision, "the fit");
      const warnings = new Set(report.warnings);
      const written = await writeSteps({ dir, cwd, timeline, caller, label: musicFitLabel(report), revision: loaded.revision, warnings }, async (write) => {
        for (const { clip: id, ...operation } of operations) await write({ op: operation.op, args: { clip: id, ...operation.args } } as OperationRequest);
        // The part of the file the clip plays changed: its level comes first, the keys are taken from it.
        if (duckAgain) await levelAgainStep({ dir, fps, before: loaded }, duckAgain, shapeAgain !== null, write, warnings);
        // Before the duck: the shaping replaces the clip's duck keys, which the duck then writes again.
        if (shapeAgain?.effects !== undefined) await write({ op: "clip.set", args: { clip: shapeAgain.clip, audioEffects: shapeAgain.effects } } as OperationRequest);
        if (shapeAgain) await write({ op: "music.shape", args: { clip: shapeAgain.clip, curve: shapeAgain.curve, settings: shapeAgain.settings } } as OperationRequest);
        if (duckAgain) await duckAgainStep({ dir, cwd, timeline }, duckAgain, write, warnings);
      });
      return { timeline, revision: written.revision, dryRun, applied: true, tx: written.tx, ...report, warnings: [...warnings] };
    },
    "music.shape": async ({ cwd, timeline, clip, drop, ending, endOnBar, lead, depth, hold, release, fade, build, buildFrom, buildTo, clear, dryRun }, caller) => {
      const dir = await root(cwd);
      const { timeline: loaded, fps } = await loadFor(dir, timeline, caller);
      const { operation, effects, duckAgain, entryFade, noop, ...report } = await planMusicShape(
        loaded,
        { clip, drop, ending, endOnBar, lead, depth, hold, release, fade, build, buildFrom, buildTo, clear, dryRun },
        (horizon) => tempoGrid({ fps, timeline: loaded, horizon, beatsOf: (asset) => beatsOf(dir, asset) }),
        () => wordsOf(dir, loaded, fps),
      );
      const result = { timeline, ...report };
      if (dryRun || noop) return { ...result, revision: loaded.revision, dryRun, applied: false, tx: null };
      await assertFresh(dir, timeline, caller, "music.shape", loaded.revision, "the shaping");
      const warnings = new Set(report.warnings);
      const written = await writeSteps({ dir, cwd, timeline, caller, label: musicShapeLabel(report), revision: loaded.revision, warnings }, async (write) => {
        // The keys are taken from the clip's level: set it from the duck's `level` first.
        if (duckAgain) await levelAgainStep({ dir, fps, before: loaded }, duckAgain, true, write, warnings);
        if (entryFade) await write({ op: "clip.set", args: { clip: operation.clip, audioFadeInMs: MUSIC_ENTRY_FADE_MS } } as OperationRequest);
        if (effects !== undefined) await write({ op: "clip.set", args: { clip: operation.clip, audioEffects: effects } } as OperationRequest);
        await write({ op: "music.shape", args: { clip: operation.clip, curve: operation.curve, ...(operation.settings ? { settings: operation.settings } : {}) } } as OperationRequest);
        if (duckAgain) await duckAgainStep({ dir, cwd, timeline }, duckAgain, write, warnings);
      });
      return { ...result, revision: written.revision, dryRun, applied: true, tx: written.tx, warnings: [...warnings] };
    },
    "music.candidates": async ({ cwd, timeline, assets, end, from, loudness, dryRun }, caller) => {
      const dir = await root(cwd);
      const { timeline: loaded, fps } = await loadFor(dir, timeline, caller);
      const rels: string[] = [];
      for (const asset of assets) rels.push((await resolveAsset(dir, resolve(cwd, asset))).rel);
      const plan = await planMusicCandidates(loaded, fps, { assets: rels, end, from, loudness }, {
        loadGrid: (horizon) => tempoGrid({ fps, timeline: loaded, horizon, beatsOf: (asset) => beatsOf(dir, asset) }),
        loadWords: () => wordsOf(dir, loaded, fps),
        ...hitSources(dir),
        reading: (asset, range) => loudnessStore.reading(dir, asset, range),
        duration: async (asset) => {
          const probed = await media.probe(dir, asset);
          if (probed.duration === null) throw new Error("it has no length");
          return probed.duration;
        },
      });
      if (dryRun) return { timeline, revision: loaded.revision, dryRun, applied: false, tx: null, ...plan };
      // Measuring and fitting can take seconds: new tracks placed from an older timeline could land on a clip moved meanwhile.
      await assertFresh(dir, timeline, caller, "music.candidates", loaded.revision, "the candidates");
      const warnings = new Set(plan.warnings);
      const placed = plan.candidates.map((candidate) => ({ ...candidate }));
      const written = await writeSteps({ dir, cwd, timeline, caller, label: musicCandidatesLabel(plan), revision: loaded.revision, warnings }, async (write) => {
        for (const candidate of placed) {
          const added = await write({ op: "track.add", args: { kind: "audio", name: candidate.name } } as OperationRequest);
          const track = added.changes.added.find((id) => id.startsWith("t_"));
          if (!track) throw new Error("music.candidates: track.add reported no new track");
          candidate.track = track;
          if (candidate.muted) await write({ op: "track.set", args: { track, muted: true } } as OperationRequest);
          const clipAdded = await write({
            op: "clip.add",
            args: {
              track,
              type: "media",
              asset: join(dir, ...candidate.asset.split("/")),
              start: candidate.place.start,
              in: candidate.place.in,
              ...(candidate.gain !== 0 ? { gain: candidate.gain } : {}),
              audioFadeInMs: MUSIC_ENTRY_FADE_MS,
            },
          } as OperationRequest);
          const clipId = clipAdded.changes.added.find((id) => id.startsWith("c_"));
          if (!clipId) throw new Error("music.candidates: clip.add reported no new clip");
          candidate.clip = clipId;
        }
      });
      return { timeline, revision: written.revision, dryRun, applied: true, tx: written.tx, ...plan, candidates: placed, warnings: [...warnings] };
    },
    "music.pick": async ({ cwd, timeline, track, keep, dryRun }, caller) => {
      const dir = await root(cwd);
      const { timeline: loaded } = await loadFor(dir, timeline, caller);
      const { report, requests } = planMusicPick(loaded, { track, keep });
      if (dryRun || requests.length === 0) return { timeline, revision: loaded.revision, dryRun, applied: false, tx: null, ...report };
      // Nothing slow is planned, but a track removed from an older timeline could take a clip the person just edited.
      await assertFresh(dir, timeline, caller, "music.pick", loaded.revision, "the pick");
      const warnings = new Set(report.warnings);
      const written = await writeSteps({ dir, cwd, timeline, caller, label: musicPickLabel(report), revision: loaded.revision, warnings }, async (write) => {
        for (const request of requests) await write(request);
      });
      return { timeline, revision: written.revision, dryRun, applied: true, tx: written.tx, ...report, warnings: [...warnings] };
    },
    "music.grid": async ({ cwd, timeline, to, maxShift, trim, tracks, dryRun, skip }, caller) => {
      const dir = await root(cwd);
      const { timeline: loaded, fps } = await loadFor(dir, timeline, caller);
      const grid = new FrameGrid(fps);
      const nested = timelines.nestedDuration(dir, timeline, fps);
      // Read on the first trimmed clip with sound only: hashing every asset is the slow part.
      let transcripts: ReturnType<typeof sourceTranscripts> | undefined;
      const { requests, duckAgain, shapeAgain, ...plan } = await planGridMoves(loaded, fps, { to, maxShift, trim, tracks, skip, dryRun }, {
        loadGrid: (horizon) => tempoGrid({ fps, timeline: loaded, horizon, beatsOf: (asset) => beatsOf(dir, asset) }),
        apply: (state, request) => timelines.applyInMemory(dir, timeline, { timeline: state, fps }, request),
        end: (clip) => clipEnd(clip, grid, nested),
        words: async (asset): Promise<readonly GridWord[] | "no-transcript" | "stale-transcript"> => {
          transcripts ??= sourceTranscripts(dir, loaded, async (rel) => (await media.derivedAudio(dir, rel)).hash);
          const source = (await transcripts).get(asset);
          if (!source) return "no-transcript";
          if ("unchecked" in source) return source.unchecked;
          const { words, edits } = source.transcript;
          return words.map((word) => ({ text: edits[word.id]?.text ?? word.text, start: word.start, end: word.end }));
        },
        hasAudio: async (asset) => (await media.probe(dir, asset)).audio !== null,
      });
      if (dryRun || requests.length === 0) return { timeline, revision: loaded.revision, dryRun, applied: false, tx: null, ...plan };
      // Probing and reading transcripts can take a moment: trims planned on an older timeline would cut the wrong frames.
      await assertFresh(dir, timeline, caller, "music.grid", loaded.revision, "the grid moves");
      const warnings = new Set(plan.warnings);
      const written = await writeSteps({ dir, cwd, timeline, caller, label: musicGridLabel(plan), revision: loaded.revision, warnings }, async (write) => {
        for (const request of requests) await write(request);
        if (duckAgain) await levelAgainStep({ dir, fps, before: loaded }, duckAgain, shapeAgain !== null, write, warnings);
        // Before the duck: the shaping replaces the clip's duck keys, which the duck then writes again.
        if (shapeAgain?.effects !== undefined) await write({ op: "clip.set", args: { clip: shapeAgain.clip, audioEffects: shapeAgain.effects } } as OperationRequest);
        if (shapeAgain) await write({ op: "music.shape", args: { clip: shapeAgain.clip, curve: shapeAgain.curve, settings: shapeAgain.settings } } as OperationRequest);
        if (duckAgain) await duckAgainStep({ dir, cwd, timeline }, duckAgain, write, warnings);
      });
      return { timeline, revision: written.revision, dryRun, applied: true, tx: written.tx, ...plan, warnings: [...warnings] };
    },
    "multicam.create": (params, caller) => createGroup(params, caller),
    "multicam.gallery": async ({ cwd, timeline, asset, names, name, at, group: into, mic }, caller) => {
      const dir = await root(cwd);
      const plan = await planGallery(gallery, { root: dir, cwd, asset, names, at });
      let written: Timeline | undefined;
      const args = { cwd, timeline, asset: plan.asset, tiles: plan.tiles, ...(name ? { name } : {}), ...(into !== undefined ? { group: into } : {}), ...(mic !== undefined ? { mic } : {}) };
      const result = await operate("multicam.gallery", args, caller, (after) => {
        written = after;
      });
      const whole = written?.groups?.find((candidate) => (into !== undefined ? candidate.id === into : result.changes.added.includes(candidate.id)));
      const track = written?.tracks.find((candidate) => candidate.kind === "program" && candidate.group === whole?.id);
      if (!whole || (into === undefined && track?.kind !== "program")) throw new Error("multicam.gallery: the operation wrote no new group");
      // Into a group, only the tiles are new: the report and the tiles' mic are theirs.
      const tiles = into !== undefined ? whole.angles.slice(-plan.tiles.length) : whole.angles;
      const tileMic = into !== undefined ? (tiles[0]?.mic ?? null) : (whole.mics?.[0]?.id ?? null);
      const group = { ...whole, angles: tiles, mics: (whole.mics ?? []).filter((candidate) => candidate.id === tileMic) };
      const report = galleryReport(group, plan);
      return {
        ...result,
        group: group.id,
        track: track?.id ?? null,
        clip: into !== undefined || track?.kind !== "program" ? null : track.clips[0]!.id,
        mic: tileMic,
        confidence: report.confidence,
        samples: plan.analysis.samples,
        tiles: report.tiles,
        layouts: report.layouts,
        warnings: [...result.warnings, ...report.warnings],
      };
    },
    "multicam.offset": (params, caller) => operate("multicam.offset", params, caller),
    "multicam.angle": (params, caller) => operate("multicam.angle", params, caller),
    "multicam.mic": (params, caller) => operate("multicam.mic", params, caller),
    "multicam.reframe": (params, caller) => operate("multicam.reframe", params, caller),
    "multicam.paint": (params, caller) => operate("multicam.paint", params, caller),
    "shot.set": (params, caller) => operate("shot.set", params, caller),
    "segment.prepare": async ({ cwd, asset }, _caller, request) => {
      const dir = await root(cwd);
      // The model download is for image projects only (ADR 0022 §4).
      if ((await readEnclosingProject(dir))?.config.kind !== "image") {
        throw new RpcError(ErrorCode.InvalidOperation, "segment.prepare: only photos of image projects are segmented.", { op: "segment.prepare", reason: "not an image project", field: "cwd" });
      }
      const { rel } = await resolveAsset(dir, resolve(cwd, asset));
      const prepared = await segmentation.prepare(dir, rel, (update) => {
        try {
          request.progress(update);
        } catch {
          // Connection closed.
        }
      });
      return { asset: prepared.asset, size: { width: prepared.width, height: prepared.height }, hash: prepared.hash, model: segmentModel, cached: prepared.cached };
    },
    "image.cutout": async ({ cwd, timeline, clip: clipId, mask }, caller) => {
      const dir = await root(cwd);
      const project = (await readEnclosingProject(dir))?.config;
      if (project?.kind !== "image") {
        throw new RpcError(ErrorCode.InvalidOperation, "image.cutout: only image projects have photos to cut out of (File > New Image from Frame makes one from a video).", {
          op: "image.cutout",
          reason: "not an image project",
          field: "clip",
        });
      }
      const { timeline: loaded } = await loadFor(dir, timeline, caller);
      const place = loaded.tracks.flatMap((track) => (track.kind === "video" ? track.clips.map((clip) => ({ track, clip })) : [])).find(({ clip }) => clip.id === clipId);
      if (!place) {
        throw new RpcError(ErrorCode.ClipNotFound, `image.cutout: no clip "${clipId}" on a video track of timeline ${loaded.id}. List clip ids with "frameshell timeline show".`, { clip: clipId });
      }
      const { track, clip: photo } = place;
      if (!isMediaClip(photo)) {
        throw new RpcError(ErrorCode.InvalidOperation, `image.cutout: clip ${clipId} is not a still media clip.`, { op: "image.cutout", reason: "not a still image", field: "clip" });
      }
      const picture = (await media.probe(dir, photo.asset)).video;
      if (!picture?.still) {
        throw new RpcError(ErrorCode.InvalidOperation, `image.cutout: ${photo.asset} is not a still image.`, { op: "image.cutout", reason: "not a still image", field: "clip" });
      }
      if (pictureCut(photo)) {
        throw new RpcError(ErrorCode.InvalidOperation, `image.cutout: ${clipId} is rotated or cropped, and the cut-out would not lie over it. Clear it first: "frameshell clip set ${clipId} --rotation 0 --clear-crop".`, {
          op: "image.cutout",
          reason: "the photo is rotated or cropped",
          field: "clip",
        });
      }
      const maskFile = await resolveMask(dir, mask);
      const ffmpeg = await projectFfmpeg(dir);
      const box = await checkMask(ffmpeg, maskFile, picture);
      const stem = basename(photo.asset, extname(photo.asset));
      const rendered = await renderCutout(ffmpeg, join(dir, ...photo.asset.split("/")), maskFile, box, await freeAssetName(dir, stem, "cutout", ".png"));
      let asset: string;
      try {
        asset = (await media.import(dir, [rendered.file], "copy")).imported[0]!.asset;
      } finally {
        await rendered.cleanup();
      }
      // Both operations share one transaction, so one revert undoes the cut-out even from a sessionless client:
      // the caller's explicit one when open, else a labelled one of their own (never an automatic group).
      const key = authorOf(caller);
      const next = transactions.next(key, { standalone: true });
      const tx = transactions.isOpen(key, next) ? next : { id: next.id, label: `Cut out ${stem}` };
      const author = journalAuthorOf(caller);
      const apply = async (op: OperationRequest) => {
        const result = await timelines.apply({ root: dir, cwd, timeline, request: op, author, tx });
        await transactions.applied(key, tx);
        return result;
      };
      await transactions.touching(key, tx, { root: dir, timeline });
      try {
        const index = loaded.tracks.indexOf(track) + 1;
        const added = await apply({ op: "track.add", args: { kind: "video", name: basename(asset, extname(asset)), index } } as OperationRequest);
        const newTrack = added.changes.added[0]!;
        const duration = (photo.out - photo.in) / (photo.speed ?? 1);
        const transform = cutoutTransform(picture, box, project.resolution, photo.transform);
        let result: Awaited<ReturnType<typeof apply>>;
        try {
          result = await apply({ op: "clip.add", args: { track: newTrack, type: "media", asset, start: photo.start, duration, transform } } as OperationRequest);
        } catch (error) {
          // All or nothing: take the new track off again, in the same transaction.
          await timelines.revert({ root: dir, cwd, timeline, author, tx, target: added.operation.id }).catch(() => undefined);
          throw error;
        }
        const dropped = [photo.keys ? "keyframes" : null, photo.fadeIn !== undefined || photo.fadeOut !== undefined ? "fades" : null, photo.dissolve !== undefined ? "dissolve" : null].filter(
          (name) => name !== null,
        );
        const warnings =
          dropped.length > 0 ? [`image.cutout: the photo's ${dropped.join(", ")} were not copied; the cut-out lies over the photo as its static transform places it.`] : [];
        return { ...result, asset, track: newTrack, clip: result.changes.added[0]!, warnings: [...result.warnings, ...warnings] };
      } finally {
        await settle(key, tx);
      }
    },
    "clip.freeze": async ({ cwd, timeline, clip: clipId, at, duration }, caller) => {
      const dir = await root(cwd);
      const invalid = (reason: string, field: string) => new RpcError(ErrorCode.InvalidOperation, `clip.freeze: ${reason}`, { op: "clip.freeze", reason, field });
      const { track, clip } = mediaClipOf((await loadFor(dir, timeline, caller)).timeline, clipId, "clip.freeze");
      const { video } = await media.probe(dir, clip.asset);
      if (track.kind !== "video" || !video || video.still) throw invalid(`${clipId} shows no moving picture to freeze.`, "clip");
      const end = clip.start + (clip.out - clip.in) / (clip.speed ?? 1);
      if (at < clip.start || at >= end) throw invalid(`${at} is not inside ${clipId} (${clip.start}–${Math.round(end * 1000) / 1000}).`, "at");
      const stem = basename(clip.asset, extname(clip.asset));
      const project = (await readEnclosingProject(dir))?.config;
      const still = await renderStill(
        await projectFfmpeg(dir),
        join(dir, ...clip.asset.split("/")),
        clipTime(clip, at),
        video.fps ?? project?.fps ?? 30,
        await freeAssetName(dir, stem, "frame", ".png"),
      );
      const asset = await importDerived(dir, still);
      const key = authorOf(caller);
      const next = transactions.next(key, { standalone: true });
      const tx = transactions.isOpen(key, next) ? next : { id: next.id, label: "Freeze frame" };
      const author = journalAuthorOf(caller);
      const apply = async (request: OperationRequest) => {
        const result = await timelines.apply({ root: dir, cwd, timeline, request, author, tx });
        await transactions.applied(key, tx);
        return result;
      };
      await transactions.touching(key, tx, { root: dir, timeline });
      try {
        const fps = project?.fps ?? 30;
        const inside = Math.round(at * fps) > Math.round(clip.start * fps);
        const split = inside ? await apply({ op: "clip.split", args: { clip: clipId, at } } as OperationRequest) : null;
        const { x, y, scale, opacity } = placementAt(clip, at);
        const content: MediaClip = {
          id: clip.id,
          type: "media",
          asset,
          start: at,
          in: 0,
          out: Math.max(1, Math.round(duration * fps)) / fps,
          transform: { ...clip.transform, x, y, scale, opacity },
          ...(clip.chromaKey ? { chromaKey: clip.chromaKey } : {}),
          ...(clip.grade ? { grade: clip.grade } : {}),
          ...(clip.vignette ? { vignette: clip.vignette } : {}),
          ...(clip.grain ? { grain: clip.grain } : {}),
          ...(clip.blend ? { blend: clip.blend } : {}),
          ...(clip.formats ? { formats: frozenFormats(clip.formats, clipTime(clip, at)) } : {}),
        };
        try {
          const result = await apply({ op: "clip.copy", args: { content, track: track.id, start: inside ? at : clip.start, ripple: true } } as OperationRequest);
          return { ...result, asset, clip: result.changes.added[0]! };
        } catch (error) {
          if (split) await timelines.revert({ root: dir, cwd, timeline, author, tx, target: split.operation.id }).catch(() => undefined);
          throw error;
        }
      } finally {
        await settle(key, tx);
      }
    },
    "clip.reverse": async ({ cwd, timeline, clip: clipId }, caller, request) => {
      const dir = await root(cwd);
      const invalid = (reason: string, field = "clip") => new RpcError(ErrorCode.InvalidOperation, `clip.reverse: ${reason}`, { op: "clip.reverse", reason, field });
      const { clip } = mediaClipOf((await loadFor(dir, timeline, caller)).timeline, clipId, "clip.reverse");
      const { video, audio } = await media.probe(dir, clip.asset);
      if (video?.still) throw invalid(`${clip.asset} is a still picture: it plays the same both ways.`);
      if (video?.alpha) throw invalid(`${clip.asset} has transparency, which the reversed copy would lose.`);
      const length = clip.out - clip.in;
      if (length > MAX_REVERSED_S) throw invalid(`${clipId} plays ${Math.round(length)} s of its file; at most ${MAX_REVERSED_S} s are reversed. Split it first.`);
      const stem = basename(clip.asset, extname(clip.asset));
      const warnings: string[] = [];
      if (video?.colorTransfer === "smpte2084" || video?.colorTransfer === "arib-std-b67") warnings.push(`${clip.asset} is HDR: its reversed copy has 8 bits per colour.`);
      const rendered = await renderReversed(
        await projectFfmpeg(dir),
        {
          path: join(dir, ...clip.asset.split("/")),
          from: clip.in,
          to: clip.out,
          picture: video ? { width: video.width, height: video.height, fps: video.fps ?? (await readEnclosingProject(dir))?.config.fps ?? 30 } : null,
          sound: audio !== null,
        },
        await freeAssetName(dir, stem, "reversed", video ? ".mp4" : ".wav"),
        (fraction) => {
          // The caller may be gone: its progress is then dropped.
          try {
            request.progress({ message: `Reversing ${stem}: ${Math.round(fraction * 100)} %` });
          } catch {
            // Connection closed.
          }
        },
      );
      const asset = await importDerived(dir, rendered);
      const result = await playDerived({ dir, cwd, timeline, caller, clip, asset, from: clip.in, op: "clip.reverse", label: "Reverse clip" });
      return { ...result, asset, clip: clipId, warnings: [...result.warnings, ...warnings] };
    },
    "clip.stabilize": async ({ cwd, timeline, clip: clipId, strength }, caller, request) => {
      const dir = await root(cwd);
      const invalid = (reason: string, field = "clip") => new RpcError(ErrorCode.InvalidOperation, `clip.stabilize: ${reason}`, { op: "clip.stabilize", reason, field });
      const { clip } = mediaClipOf((await loadFor(dir, timeline, caller)).timeline, clipId, "clip.stabilize");
      const { video, audio, duration } = await media.probe(dir, clip.asset);
      if (!video || video.still) throw invalid(`${clipId} shows no moving picture to steady.`);
      if (video.alpha) throw invalid(`${clip.asset} has transparency, which the steady copy would lose.`);
      const length = clip.out - clip.in;
      if (length > MAX_STABILIZED_S) throw invalid(`${clipId} plays ${Math.round(length)} s of its file; at most ${MAX_STABILIZED_S} s are steadied. Split it first.`);
      const stem = basename(clip.asset, extname(clip.asset));
      const warnings: string[] = [];
      if (video.colorTransfer === "smpte2084" || video.colorTransfer === "arib-std-b67") warnings.push(`${clip.asset} is HDR: its steady copy has 8 bits per colour.`);
      const fps = video.fps ?? (await readEnclosingProject(dir))?.config.fps ?? 30;
      // Whole frames before the clip's first one, so the copy shows the frames the clip showed.
      const from = Math.max(0, clip.in - Math.floor(Math.min(clip.in, STABILIZED_HANDLE_S) * fps) / fps);
      const to = Math.max(clip.out, Math.min(duration ?? clip.out, clip.out + STABILIZED_HANDLE_S));
      const source = join(dir, ...clip.asset.split("/"));
      const rendered = await renderStabilized(
        await projectFfmpeg(dir),
        { path: source, from, to, picture: { width: video.width, height: video.height, fps }, sound: audio !== null },
        strength,
        await freeAssetName(dir, stem, "stabilized", ".mp4"),
        (fraction) => {
          // The caller may be gone: its progress is then dropped.
          try {
            request.progress({ message: `Stabilizing ${stem}: ${Math.round(fraction * 100)} %` });
          } catch {
            // Connection closed.
          }
        },
      );
      if (!rendered) throw invalid(`nothing in the picture of ${clipId} can be followed (too plain, dark or blurred), so its shake cannot be measured.`);
      if (rendered.measured < 0.7) warnings.push(`The camera could be followed in only ${Math.round(rendered.measured * 100)} % of the frames: look at the result.`);
      const asset = await importDerived(dir, rendered);
      // Same sound: the words go with the picture, so captions stay.
      const { previous: words } = await resolveTranscript(dir, clip.asset).catch(() => ({ previous: null }));
      if (words && words.asset === clip.asset) {
        if (`sha256:${await sha256File(source)}` !== words.assetHash) warnings.push(`${clip.asset} changed since it was transcribed, so its words were not copied: transcribe ${asset}.`);
        else await writeJsonAtomic((await resolveTranscript(dir, asset)).path, transcriptOfStretch(words, from, to, asset, `sha256:${await sha256File(join(dir, ...asset.split("/")))}`));
      }
      const result = await playDerived({ dir, cwd, timeline, caller, clip, asset, from, op: "clip.stabilize", label: "Stabilize clip" });
      return { ...result, asset, clip: clipId, zoom: Math.round(rendered.zoom * 1000) / 1000, warnings: [...result.warnings, ...warnings] };
    },
    "multicam.faces": async ({ cwd, timeline, group, angles: named, replace }, caller, request) => {
      const dir = await root(cwd);
      const { timeline: loaded } = await loadFor(dir, timeline, caller);
      const found = groupOf(loaded, group, "multicam.faces");
      const chosen = (named ?? found.angles.filter((angle) => angle.screen !== true).map((angle) => angle.id)).map((id) => {
        const angle = found.angles.find((candidate) => candidate.id === id);
        const invalid = (reason: string) =>
          new RpcError(ErrorCode.InvalidOperation, `multicam.faces: ${reason}`, { op: "multicam.faces", reason, field: "angles" });
        if (!angle) throw invalid(`group ${group} has no angle "${id}" (angles: ${found.angles.map((candidate) => candidate.id).join(", ")}).`);
        if (angle.screen === true) throw invalid(`angle ${id} is a screen: screens are never cut, so they take no reframe keys.`);
        return angle;
      });
      const kept = replace === true ? [] : chosen.filter((angle) => angle.reframe).map((angle) => angle.id);
      const todo = chosen.filter((angle) => !kept.includes(angle.id));
      // The caller may be gone (the job outlives it): its progress is then dropped.
      const tell = (update: Progress) => {
        try {
          request.progress(update);
        } catch {
          // Connection closed.
        }
      };
      return inJob({ kind: "faces", project: dir, asset: `timelines/${timeline}.json` }, async (ctx) => {
        const warnings: string[] = [];
        const report: MethodResult<"multicam.faces">["angles"] = [];
        const proposed = new Map<string, { at: number; x: number; y: number }[]>();
        if (todo.length > 0) {
          const project = await projectBinaries(dir);
          const ffmpeg = await binaries.ensure("ffmpeg", project, { onProgress: tell });
          const scan =
            options.faceScanner ??
            yunetWorkerScanner({
              runtime: await binaries.ensure(ONNX_RUNTIME_WEB, project, { onProgress: tell }),
              model: await binaries.ensureModel(FACE_DETECTION_MODEL, { onProgress: tell }),
            });
          ctx.update({ step: "faces", progress: 0 });
          for (const [index, angle] of todo.entries()) {
            const probe = await media.probe(dir, angle.asset);
            if (!probe.video || probe.video.still) {
              warnings.push(`${angle.name} (${angle.asset}) has no moving picture: no keys.`);
              report.push({ angle: angle.id, name: angle.name, samples: 0, faces: 0, keys: 0, operation: null });
              continue;
            }
            const message = `Finding faces in ${angle.name}`;
            const detected = await scan({
              ffmpeg,
              path: join(dir, ...angle.asset.split("/")),
              width: probe.video.width,
              height: probe.video.height,
              duration: probe.duration ?? undefined,
              crop: angle.crop,
              signal: ctx.signal,
              onProgress: (fraction) => {
                ctx.update({ progress: (index + fraction) / todo.length });
                tell({ message, fraction, stage: "faces", values: { angle: angle.name } });
              },
            });
            // Keys sit on the group clock; a file that starts before the group loses what plays before group second 0.
            const keys = detected.keys
              .map((key) => ({ at: Math.round((key.time + angle.offset) * 1000) / 1000, x: key.x, y: key.y }))
              .filter((key) => key.at >= 0);
            if (keys.length > 0) proposed.set(angle.id, keys);
            if (detected.faces === 0) warnings.push(`${angle.name}: no face found in ${detected.samples} frames, so it keeps its framing.`);
            else if (detected.faces < detected.samples / 4) {
              warnings.push(`${angle.name}: a face in only ${detected.faces} of ${detected.samples} frames; check its keys.`);
            }
            report.push({ angle: angle.id, name: angle.name, samples: detected.samples, faces: detected.faces, keys: keys.length, operation: null });
          }
        }
        // Every write joins one transaction, so one revert undoes all angles.
        const author = authorOf(caller);
        const tx = transactions.next(author);
        let revision = loaded.revision;
        let wrote = false;
        for (const entry of report) {
          const keys = proposed.get(entry.angle);
          if (!keys) continue;
          await transactions.touching(author, tx, { root: dir, timeline });
          const reframe = { op: "multicam.reframe" as const, args: { group, angle: entry.angle, keys } };
          const result = await timelines
            .apply({
              root: dir,
              cwd,
              timeline,
              request: reframe,
              author: journalAuthorOf(caller),
              tx,
              // A person may have set keys while faces were being found: theirs stay unless `replace`.
              prepare: async (current) => {
                const now = current.groups?.find((candidate) => candidate.id === group)?.angles.find((angle) => angle.id === entry.angle);
                if (replace !== true && now?.reframe) throw new KeptAngle();
                return reframe;
              },
            })
            .catch((error: unknown) => {
              if (error instanceof KeptAngle) return null;
              throw error;
            });
          if (!result) {
            kept.push(entry.angle);
            entry.keys = 0;
            continue;
          }
          await transactions.applied(author, tx);
          entry.operation = result.operation.id;
          revision = result.revision;
          wrote = true;
        }
        if (wrote) await settle(author, tx);
        return { timeline, revision, group, angles: report, kept, tx: wrote ? tx.id : null, warnings };
      });
    },
    "clip.reframe": async ({ cwd, timeline, clip: clipId, format: formatText, person: personRef, anchor }, caller, request) => {
      const dir = await root(cwd);
      const invalid = (reason: string, field: string) => new RpcError(ErrorCode.InvalidOperation, `clip.reframe: ${reason}`, { op: "clip.reframe", reason, field });
      const config = (await readEnclosingProject(dir))?.config;
      const declared = config ? projectFormats(config) : [];
      const target = reframeTarget(formatText ?? "9x16", declared);
      if (!target) {
        const others = declared.slice(1).map((entry) => entry.id);
        throw invalid(`format "${formatText}" is neither an aspect <width>x<height> (e.g. 9x16) nor a format of the project${others.length > 0 ? ` (${others.join(", ")})` : ""}.`, "format");
      }
      const { frame: format, format: inFormat } = target;
      if (personRef !== undefined && anchor !== undefined) throw invalid("`person` and `anchor` are two ways to place the picture: give one.", "anchor");
      const { timeline: loaded } = await loadFor(dir, timeline, caller);
      const place = loaded.tracks.flatMap((track) => (track.kind === "video" ? track.clips.map((clip) => ({ track, clip })) : [])).find(({ clip }) => clip.id === clipId);
      if (!place) {
        throw new RpcError(ErrorCode.ClipNotFound, `clip.reframe: no clip "${clipId}" on a video track of timeline ${loaded.id}. List clip ids with "frameshell timeline show".`, { clip: clipId });
      }
      const clip = place.clip;
      if (!isMediaClip(clip)) throw invalid(`clip ${clipId} is not a media clip: only footage and photos are reframed.`, "clip");
      if (pictureCut(clip)) throw invalid(`${clip.id} is rotated or cropped, and faces are found on the upright picture. Clear it first: "frameshell clip set ${clip.id} --rotation 0 --clear-crop".`, "clip");
      const probe = await media.probe(dir, clip.asset);
      if (!probe.video) throw invalid(`${clip.asset} has no picture.`, "clip");
      const still = probe.video.still;
      const speed = clip.speed ?? 1;
      const end = clip.start + (clip.out - clip.in) / speed;
      const toTimeline = (source: number) => clip.start + (source - clip.in) / speed;
      const range = still ? undefined : { from: clip.in, to: clip.out };
      const project = config?.resolution ?? { width: 1920, height: 1080 };
      const warnings: string[] = [];
      let samples = 0;
      let faces = 0;
      let follows: "face" | "person" | "anchor" = "face";
      let points: FacePoint[];
      if (anchor !== undefined) {
        follows = "anchor";
        points = [{ time: clip.in, x: anchor, y: 0.5 }];
      } else if (personRef !== undefined) {
        follows = "person";
        const found = await people.faceTrack(dir, personRef, clip.asset, faceScans(dir), range);
        if (!found.scanned) {
          throw invalid(`${clip.asset} has no face scan, so ${found.person.name}'s face is not known there: frameshell people scan ${clip.asset}`, "person");
        }
        samples = still ? 1 : Math.max(1, Math.round((clip.out - clip.in) * FACE_SAMPLE_HZ));
        faces = found.points.length;
        points = proposeReframeKeys(found.points);
        if (faces === 0) warnings.push(`${found.person.name} has no face in ${clip.asset} between ${clip.in} and ${clip.out} s, so the clip keeps its framing (link their face: frameshell people link).`);
      } else {
        if (!probe.video.width || !probe.video.height) throw invalid(`${clip.asset} has no readable picture size.`, "clip");
        const tell = (update: Progress) => {
          try {
            request.progress(update);
          } catch {
            // Connection closed.
          }
        };
        const detected = await inJob({ kind: "faces", project: dir, asset: clip.asset }, async (ctx) => {
          const projectBins = await projectBinaries(dir);
          const ffmpeg = await binaries.ensure("ffmpeg", projectBins, { onProgress: tell });
          const scan =
            options.faceScanner ??
            yunetWorkerScanner({
              runtime: await binaries.ensure(ONNX_RUNTIME_WEB, projectBins, { onProgress: tell }),
              model: await binaries.ensureModel(FACE_DETECTION_MODEL, { onProgress: tell }),
            });
          ctx.update({ step: "faces", progress: 0 });
          const message = `Finding faces in ${basename(clip.asset)}`;
          return scan({
            ffmpeg,
            path: join(dir, ...clip.asset.split("/")),
            width: probe.video!.width,
            height: probe.video!.height,
            duration: probe.duration ?? undefined,
            range,
            signal: ctx.signal,
            onProgress: (fraction) => {
              ctx.update({ progress: fraction });
              tell({ message, fraction, stage: "faces", values: { angle: basename(clip.asset) } });
            },
          });
        });
        samples = detected.samples;
        faces = detected.faces;
        points = detected.keys;
        if (faces === 0) warnings.push(`No face found in ${detected.samples} frames of ${clip.id}, so it keeps its framing (look at a frame, then pass --anchor).`);
        else if (faces < samples / 4) warnings.push(`A face in only ${faces} of ${samples} frames of ${clip.id}; check its keys.`);
      }
      const nothing = (): MethodResult<"clip.reframe"> => ({
        timeline,
        revision: loaded.revision,
        clip: clip.id,
        format: target.aspect,
        inFormat,
        follows,
        samples,
        faces,
        placement: null,
        keys: 0,
        operations: [],
        tx: null,
        warnings,
      });
      if (points.length === 0) return nothing();
      const plan = planReframe({ source: { width: probe.video.width, height: probe.video.height }, project, format }, points, toTimeline);
      if (inFormat === null && !sameAspect(project, format)) {
        // Framed into the clip itself, so the project frame shows it zoomed; a declared format of this aspect frames it alone.
        const shaped = declared.slice(1).find((entry) => sameAspect(entry, format));
        warnings.push(
          shaped
            ? `The project is ${project.width}x${project.height} and the framing went into ${clip.id} itself, so every format shows it (the project frame zoomed). To frame the clip in format ${shaped.id} only, reframe with format ${shaped.id}.`
            : `The project is ${project.width}x${project.height}: its preview shows ${clip.id} zoomed, and only an export in ${target.aspect} shows the framing. To frame it there alone, add a format of that aspect (frameshell format add ${BUILTIN_FORMATS[target.aspect] ? target.aspect : `<id> --size <w>x<h>`}) and reframe with that format id.`,
        );
      }
      const override = inFormat === null ? undefined : clip.formats?.[inFormat];
      const own = inFormat === null ? clip : { transform: override?.transform, keys: override?.keys };
      const had = own.keys?.x || own.keys?.y || own.keys?.scale || own.transform?.x !== undefined || own.transform?.y !== undefined || own.transform?.scale !== undefined;
      if (had) warnings.push(`${clip.id} had its own x, y or scale${inFormat === null ? "" : ` in format ${inFormat}`} (static or keys): replaced.`);
      const there = inFormat === null ? {} : { format: inFormat };
      // Every write joins one transaction, so one revert undoes the framing even from a sessionless client.
      const key = authorOf(caller);
      const next = transactions.next(key, { standalone: true });
      const tx = transactions.isOpen(key, next) ? next : { id: next.id, label: `Reframe ${basename(clip.asset, extname(clip.asset))}` };
      const author = journalAuthorOf(caller);
      const written: string[] = [];
      let revision = loaded.revision;
      const apply = async (op: OperationRequest) => {
        const result = await timelines.apply({ root: dir, cwd, timeline, request: op, author, tx });
        await transactions.applied(key, tx);
        written.push(result.operation.id);
        revision = result.revision;
      };
      await transactions.touching(key, tx, { root: dir, timeline });
      try {
        // In a format the override's transform drops the clip's own keys of x, y and scale there, so only the
        // override's keys are cleared; the clip and the other formats keep their framing.
        for (const prop of ["x", "y", "scale"] as const) {
          if (own.keys?.[prop]) await apply({ op: "clip.key", args: { clip: clip.id, prop, clear: true, ...there } } as OperationRequest);
        }
        await apply({ op: "clip.set", args: { clip: clip.id, transform: { scale: plan.scale, x: plan.x, y: plan.y }, ...there } } as OperationRequest);
        for (const prop of ["x", "y"] as const) {
          if (!plan.moves[prop]) continue;
          for (const point of plan.keys) {
            const time = Math.min(end, Math.max(clip.start, point.time));
            await apply({ op: "clip.key", args: { clip: clip.id, prop, time, value: point[prop], ...(point.ease ? { ease: point.ease } : {}), ...there } } as OperationRequest);
          }
        }
      } catch (error) {
        // All or nothing: take back what was written, in the same transaction.
        for (const id of written.reverse()) await timelines.revert({ root: dir, cwd, timeline, author, tx, target: id }).catch(() => undefined);
        throw error;
      }
      await settle(key, tx);
      return {
        ...nothing(),
        revision,
        placement: { scale: plan.scale, x: plan.x, y: plan.y },
        keys: plan.moves.x || plan.moves.y ? plan.keys.length : 0,
        operations: written,
        tx: tx.id,
      };
    },
    "clip.zoom": async ({ cwd, timeline, clip: clipId, scale: factor, pointer: pointerArg }, caller) => {
      const dir = await root(cwd);
      const invalid = (reason: string, field: string) => new RpcError(ErrorCode.InvalidOperation, `clip.zoom: ${reason}`, { op: "clip.zoom", reason, field });
      const { timeline: loaded } = await loadFor(dir, timeline, caller);
      // A Shoot screen shot (ADR 0049 decision 7): its screen file goes over the shot as a media clip, which is zoomed.
      const screenShot = screenShotOf(loaded, clipId);
      const clip: MediaClip | undefined =
        screenShot?.clip ??
        loaded.tracks
          .flatMap((track) => (track.kind === "video" ? track.clips : []))
          .find((candidate): candidate is MediaClip => candidate.id === clipId && isMediaClip(candidate));
      if (!clip) {
        const found = loaded.tracks.flatMap((track): AnyClip[] => ("clips" in track ? track.clips : [])).find((candidate) => candidate.id === clipId);
        if (found && isShotClip(found)) {
          throw invalid(
            `shot ${clipId} is a ${found.shot} shot: only a \`screen\` shot, or a \`solo\` shot of a screen recording, is zoomed (the screen file goes over it). ` +
              `Place the screen file as a media clip on a video track (frameshell clip add <track> <file> --start <s> --in <s> --out <s>) and zoom that clip.`,
            "clip",
          );
        }
        if (found) throw invalid(`clip ${clipId} is not a media clip: only screen recordings are zoomed.`, "clip");
        throw new RpcError(ErrorCode.ClipNotFound, `clip.zoom: no clip "${clipId}" in timeline ${loaded.id}. List clip ids with "frameshell timeline show".`, { clip: clipId });
      }
      const probe = await media.probe(dir, clip.asset);
      if (!probe.video || probe.video.still) throw invalid(`${clip.asset} has no moving picture to zoom.`, "clip");
      if (pictureCut(clip)) throw invalid(`${clip.id} is rotated or cropped, so pointer positions are not where they were recorded. Clear it first: "frameshell clip set ${clip.id} --rotation 0 --clear-crop".`, "clip");
      if (!probe.video.width || !probe.video.height) throw invalid(`${clip.asset} has no readable picture size.`, "clip");
      const pointerFile = pointerArg === undefined ? join(dir, ...pointerFileOf(clip.asset).split("/")) : resolve(cwd, pointerArg);
      let pointerRel: string;
      try {
        pointerRel = (await resolveAsset(dir, pointerFile)).rel;
      } catch (error) {
        if (!(error instanceof RpcError) || error.code !== ErrorCode.AssetNotFound) throw error;
        throw invalid(
          pointerArg === undefined
            ? `${clip.asset} has no pointer track (${pointerFileOf(clip.asset)}): only screens recorded in Shoot have one. Pass \`pointer\` to read another file of the same shape.`
            : `${pointerArg} does not exist.`,
          "pointer",
        );
      }
      const parsed = parsePointerTrack(await readFile(join(dir, ...pointerRel.split("/")), "utf8").then((text) => JSON.parse(text) as unknown, () => null));
      if (!parsed.ok) throw invalid(`${pointerRel} is not a pointer track: ${parsed.error}`, "pointer");
      const speed = clip.speed ?? 1;
      const config = (await readEnclosingProject(dir))?.config;
      const project = config?.resolution ?? { width: 1920, height: 1080 };
      const scale = factor ?? ZOOM.scale;
      const base = { scale: clip.transform?.scale ?? 1, x: clip.transform?.x ?? 0, y: clip.transform?.y ?? 0 };
      const plan = planZoom(
        { source: { width: probe.video.width, height: probe.video.height }, project },
        parsed.value.samples,
        { from: clip.in, to: clip.out, toTimeline: (source) => clip.start + (source - clip.in) / speed },
        { scale, base },
      );
      const warnings: string[] = [];
      const nothing = (): MethodResult<"clip.zoom"> => ({
        timeline,
        revision: loaded.revision,
        clip: clip.id,
        pointer: pointerRel,
        scale,
        rests: plan.rests,
        zooms: 0,
        keys: 0,
        operations: [],
        tx: null,
        warnings,
      });
      if (plan.keys.length === 0) {
        warnings.push(
          plan.rests === 0
            ? `The pointer never rests in ${clip.id} (0.8 s or more in one spot), so it keeps its framing.`
            : `The pointer rests only at the clip's edges, too briefly to zoom, so ${clip.id} keeps its framing.`,
        );
        return nothing();
      }
      if (!screenShot && (clip.keys?.x || clip.keys?.y || clip.keys?.scale)) warnings.push(`${clip.id} had its own x, y or scale keys: replaced.`);
      // Every write joins one transaction, so one revert undoes the zoom even from a sessionless client.
      const key = authorOf(caller);
      const next = transactions.next(key, { standalone: true });
      const tx = transactions.isOpen(key, next) ? next : { id: next.id, label: `Zoom ${basename(clip.asset, extname(clip.asset))}` };
      const author = journalAuthorOf(caller);
      const written: string[] = [];
      let revision = loaded.revision;
      const apply = async (op: OperationRequest) => {
        const result = await timelines.apply({ root: dir, cwd, timeline, request: op, author, tx });
        await transactions.applied(key, tx);
        written.push(result.operation.id);
        revision = result.revision;
        return result;
      };
      await transactions.touching(key, tx, { root: dir, timeline });
      let target = clip.id;
      try {
        if (screenShot) {
          // Muted: the group already plays every angle's sound under every shot.
          const added = await apply({ op: "track.add", args: { kind: "video", name: "Screen zoom", index: screenShot.index + 1 } } as OperationRequest);
          const placed = await apply({
            op: "clip.add",
            args: { track: added.changes.added[0]!, type: "media", asset: clip.asset, start: clip.start, in: clip.in, out: clip.out, muted: true },
          } as OperationRequest);
          target = placed.changes.added[0]!;
          warnings.push(
            `${clipId} is a shot of the multicam group: its screen file ${clip.asset} was placed over it as ${target} (muted, on a new video track "Screen zoom"), and ${target} is zoomed.`,
          );
        }
        for (const prop of ["x", "y", "scale"] as const) {
          if (!screenShot && clip.keys?.[prop]) await apply({ op: "clip.key", args: { clip: target, prop, clear: true } } as OperationRequest);
        }
        for (const prop of ["scale", "x", "y"] as const) {
          for (const point of plan.keys) {
            await apply({ op: "clip.key", args: { clip: target, prop, time: point.time, value: point[prop], ...(point.ease ? { ease: point.ease } : {}) } } as OperationRequest);
          }
        }
      } catch (error) {
        // All or nothing: take back what was written, in the same transaction.
        for (const id of written.reverse()) await timelines.revert({ root: dir, cwd, timeline, author, tx, target: id }).catch(() => undefined);
        throw error;
      }
      await settle(key, tx);
      return { ...nothing(), clip: target, revision, zooms: plan.zooms, keys: plan.keys.length, operations: written, tx: tx.id };
    },
    "multicam.turns": async ({ cwd, timeline, group }, caller) => {
      const dir = await root(cwd);
      const { timeline: loaded } = await loadFor(dir, timeline, caller);
      const found = groupOf(loaded, group, "multicam.turns");
      const result = await groupTurns(turnsSource, dir, found);
      return { timeline, revision: loaded.revision, group, ...result };
    },
    "captions.set": async ({ cwd, timeline, track: trackId, text, file, from: fromRef, to: toRef, replace }, caller) => {
      const dir = await root(cwd);
      const { timeline: loaded, fps } = await loadFor(dir, timeline, caller);
      const gridOf = gridLoaderFor(dir)({ timeline: loaded, fps });
      const wordsOn = wordLoaderFor(dir)({ timeline: loaded, fps });
      const from = fromRef === undefined ? undefined : await resolveTimeRefArg("captions.set", "from", fromRef, loaded, gridOf, wordsOn);
      const to = toRef === undefined ? undefined : await resolveTimeRefArg("captions.set", "to", toRef, loaded, gridOf, wordsOn);
      const track = loaded.tracks.find((candidate) => candidate.id === trackId);
      const invalid = (message: string, field: string) =>
        new RpcError(ErrorCode.InvalidOperation, `captions.set: ${message}`, { op: "captions.set", reason: field, field });
      if (!track || track.kind !== "subtitles") {
        // The engine names what is wrong with the track.
        await operate("captions.set", { cwd, timeline, track: trackId, phrases: [], replace: false }, caller);
        throw new Error("captions.set: the operation accepted a track that is not a subtitle track");
      }
      if (text !== undefined && file !== undefined) throw invalid("give `text` or `file`, not both.", "file");
      const source = text ?? (file === undefined ? undefined : await readCaptionFile(dir, cwd, file));
      if (source === undefined && replace !== true) {
        throw invalid("give `text` or `file` (the captions, one phrase per line), or `replace: true` alone to clear the phrases.", "text");
      }
      const grid = new FrameGrid(fps);
      const first = from === undefined ? 0 : grid.frame(from);
      const last = to === undefined ? Number.POSITIVE_INFINITY : grid.frame(to);
      const transcripts = new Map<string, Transcript>();
      let phrases: CaptionPhrase[] = [];
      let covered = 0;
      let warnings: string[] = [];
      if (source !== undefined) {
        for (const asset of followedAssets(loaded, track.follows)) {
          const found = await resolveTranscript(dir, asset).then((resolved) => resolved.previous, () => null);
          if (found) transcripts.set(asset, found);
        }
        const shown = subtitleWords(loaded, track.id, (asset) => transcripts.get(asset) ?? null, fps).filter((word) => word.start >= first && word.start < last);
        if (shown.length === 0) {
          throw invalid(
            `track ${track.id} shows no words in that range. Transcribe the assets of ${track.follows} first (\`frameshell transcribe\`), or check \`from\` and \`to\`.`,
            "text",
          );
        }
        const resolved = resolveCaptions(parseCaptionText(source), shown, (word) => word.start / fps);
        phrases = resolved.phrases;
        covered = resolved.words;
        warnings = resolved.warnings;
      }
      let written: Timeline | undefined;
      const result = await operate("captions.set", { cwd, timeline, track: trackId, phrases, replace: replace === true }, caller, (after) => {
        written = after;
      });
      const shown = written ? subtitleTracks(written, (asset) => transcripts.get(asset) ?? null, fps).find((candidate) => candidate.track === trackId) : undefined;
      const cues = (shown?.cues ?? [])
        .filter((cue) => cue.start >= first && cue.start < last)
        .map((cue) => {
          const lead = cueTokens(cue).length - cue.words.length;
          const text = cueTokens(cue)
            .map((token, i) => (cue.keyword !== undefined && i === cue.keyword + lead ? `*${token}*` : token))
            .join(" ");
          return { start: grid.seconds(cue.start), end: grid.seconds(cue.end), text, entry: cue.entry };
        });
      return { ...result, track: trackId, phrases: phrases.length, words: covered, cues: source === undefined ? [] : cues, warnings: [...result.warnings, ...warnings] };
    },
    "multicam.direct": async ({ cwd, timeline, group, template, rules, from: fromRef, to: toRef, replaceHuman }, caller) => {
      const dir = await root(cwd);
      const { timeline: loaded, fps } = await loadFor(dir, timeline, caller);
      const gridOf = gridLoaderFor(dir)({ timeline: loaded, fps });
      const wordsOn = wordLoaderFor(dir)({ timeline: loaded, fps });
      const from = fromRef === undefined ? undefined : await resolveTimeRefArg("multicam.direct", "from", fromRef, loaded, gridOf, wordsOn);
      const to = toRef === undefined ? undefined : await resolveTimeRefArg("multicam.direct", "to", toRef, loaded, gridOf, wordsOn);
      const found = groupOf(loaded, group, "multicam.direct");
      const loadedRules = await loadDirectorRules(dir, cwd, rules, template);
      const measured = await groupTurns(turnsSource, dir, found);
      const turns = measured.turns.map(({ angle, start, end }) => ({ angle, start, end }));
      const screens = loadedRules.rules.screen.motion === null ? null : await groupMotion(motion, dir, found, loadedRules.rules.screen.threshold);
      let written: Timeline | undefined;
      let keep: string[] = [];
      const args = { cwd, timeline, group, from, to, turns, ...(screens ? { motion: screens.motion } : {}), rules: loadedRules.rules, keep };
      // Human shots come from the timeline and journal the operation applies to: measuring turns
      // can take long, and a shot a person sets meanwhile must still be kept.
      const prepare = async (current: Timeline, request: OperationRequest): Promise<OperationRequest> => {
        const program = current.tracks.find((track): track is ProgramTrack => track.kind === "program" && track.group === group);
        keep = replaceHuman === true || !program ? [] : humanShots(await readJournal(dir, timeline), program);
        return { ...request, args: { ...request.args, keep } } as OperationRequest;
      };
      const result = await operate(
        "multicam.direct",
        args,
        caller,
        (after) => {
          written = after;
        },
        prepare,
      );
      const track = written?.tracks.find((candidate): candidate is ProgramTrack => candidate.kind === "program" && candidate.group === group);
      if (!track) throw new Error("multicam.direct: the operation left no program track");
      const grid = new FrameGrid(fps);
      const first = grid.frame(grid.snap(from ?? 0));
      // A shot cut by both ends of the range leaves its tail as a new id after `to`: not a directed shot.
      const end = to === undefined ? Number.POSITIVE_INFINITY : grid.snap(to);
      const last = to === undefined ? Number.POSITIVE_INFINITY : grid.frame(end);
      const added = new Set(track.clips.filter((shot) => result.changes.added.includes(shot.id) && shot.start < end - 1e-6).map((shot) => shot.id));
      const keptIds = new Set(keep);
      const inRange = (shot: ShotClip) => grid.frame(shot.start + shot.out - shot.in) > first && grid.frame(shot.start) < last;
      const unknown = unknownWeights(loadedRules.rules, found);
      const warnings = [
        ...result.warnings,
        ...measured.warnings,
        ...(screens?.warnings ?? []),
        ...(unknown.length > 0 ? [`weights name ${unknown.join(", ")}, not angles of group ${group} (angles: ${found.angles.map((angle) => angle.id).join(", ")}).`] : []),
      ];
      return {
        ...result,
        // The journal keeps every turn; the reply only counts them, so an agent's context is not spent on them.
        operation: { ...result.operation, args: { ...result.operation.args, turns: turns.length } },
        group,
        track: track.id,
        template: loadedRules.template,
        rulesFile: loadedRules.rulesFile,
        shots: added.size,
        kept: track.clips.filter((shot) => keptIds.has(shot.id) && inRange(shot)).map((shot) => shot.id),
        low: lowShots(track, added),
        warnings,
      };
    },
    "tx.begin": async ({ label, autoCommitAfter, cwd }, caller) => {
      const author = authorOf(caller);
      const project = cwd === undefined ? undefined : ((await readEnclosingProject(cwd))?.dir ?? null);
      // A directory in no project has no proposal to wait for.
      if (project !== null) await timelines.assertCanBegin(author, project);
      const autoCommitMs = autoCommitAfter === undefined ? undefined : autoCommitAfter * 1000;
      const tx = await transactions.begin(author, label, { autoCommitMs });
      return { tx: tx.id, label, author };
    },
    "tx.commit": async (_params, caller) => {
      const author = authorOf(caller);
      const { tx, operations } = await transactions.end(author);
      return { tx: tx.id, label: tx.label, author, operations, proposal: await timelines.ready(tx.id) };
    },
    "tx.abort": async (_params, caller) => {
      const author = authorOf(caller);
      const { tx, touched } = transactions.peek(author);
      const configRoots: string[] = [];
      // A config root whose change failed journaled nothing: nothing to undo there.
      for (const where of touched) if (!isTouchedTimeline(where) && (await configJournal.has(where.root, tx.id))) configRoots.push(where.root);
      // A proposal still building holds what the file never got (ADR 0019 §3).
      await timelines.abortProposal(tx.id);
      // All or nothing; a conflict leaves the transaction open to resolve, or to commit instead.
      // In review mode an undo of what reached the file waits as a proposal of its own.
      // Config is planned before the timelines and written after them (ADR 0036).
      const done = await holdingConfig(configRoots, async () => {
        const plans = [];
        for (const dir of new Set(configRoots)) {
          try {
            plans.push({ dir, plans: await configJournal.planRevert(dir, tx.id) });
          } catch (error) {
            if (!(error instanceof RpcError && error.code === ErrorCode.RevertConflict)) throw error;
            throw new RpcError(
              ErrorCode.RevertConflict,
              `Cannot abort ${tx.id}: nothing was undone, because reverting it conflicts in the project config.\n${error.message}\n` +
                "The transaction stays open: resolve the conflict and abort again, or commit it.",
              { ...(error.data as Record<string, unknown>), target: tx.id, timelines: [] },
            );
          }
        }
        const timelineUndo = touched.filter(isTouchedTimeline);
        const config = plans.map(({ dir, plans: planned }) => ({ root: dir, plans: planned }));
        return timelines.revertAll({ author: journalAuthorOf(caller), tx, target: tx.id, timelines: timelineUndo, config });
      });
      await transactions.end(author);
      return { tx: tx.id, label: tx.label, author, ...done };
    },
    history: async ({ cwd, timeline, since }) => timelines.history(await root(cwd), timeline, { since }),
    "history.diff": async ({ cwd, timeline, target }) => {
      const dir = await root(cwd);
      try {
        return await timelines.diff(dir, timeline, target);
      } catch (error) {
        if (!(error instanceof RpcError && error.code === ErrorCode.HistoryNotFound && (await configJournal.has(dir, target)))) throw error;
        const holding = await timelinesHolding(dir, target);
        if (holding.length > 0) throw historyElsewhere(target, timeline, holding);
        // A config-only target (ADR 0036) changed no clips.
        return { timeline, target, clips: [] };
      }
    },
    "history.sound": async ({ cwd, timeline, target }) => {
      const dir = await root(cwd);
      let states: Awaited<ReturnType<typeof timelines.statesAround>>;
      try {
        states = await timelines.statesAround(dir, timeline, target);
      } catch (error) {
        if (!(error instanceof RpcError && error.code === ErrorCode.HistoryNotFound && (await configJournal.has(dir, target)))) throw error;
        const holding = await timelinesHolding(dir, target);
        if (holding.length > 0) throw historyElsewhere(target, timeline, holding);
        // A config-only target (ADR 0036) changed no sound.
        return { timeline, target, tracks: [], unchanged: [], unheard: [] };
      }
      const { before, after, fps } = states;
      const sound = await compareSound({
        before: await resolveNested(dir, before, undefined, fps),
        after: await resolveNested(dir, after, undefined, fps),
        fps,
        profile: (asset) => energy.profile(dir, asset),
      });
      return { timeline, target, ...sound };
    },
    revert: async ({ cwd, timeline, target }, caller) => {
      const dir = await root(cwd);
      if (await configJournal.has(dir, target)) return revertConfig(dir, cwd, timeline, target, caller);
      return { ...(await revert(dir, cwd, timeline, target, caller)), config: [] };
    },
    "review.set": async ({ cwd, enabled }, caller) => {
      onlyUi(caller, "turn review mode on or off");
      const dir = await root(cwd);
      await review.set(await canonicalPath(dir), enabled);
      return { dir, enabled };
    },
    "proposal.diff": async ({ cwd, tx }) => timelines.proposalDiff(await root(cwd), tx),
    "proposal.status": async ({ cwd }) => {
      const dir = await root(cwd);
      return { dir, ...(await timelines.review(dir)) };
    },
    "proposal.wait": async ({ cwd, timeout }, caller) =>
      timelines.waitProposal(await root(cwd), (timeout ?? PROPOSAL_WAIT_DEFAULT_S) * 1000, journalAuthorOf(caller)),
    "proposal.accept": async ({ cwd, tx }, caller) => {
      onlyUi(caller, "accept a proposal", tx);
      return timelines.acceptProposal(await root(cwd), tx);
    },
    "proposal.reject": async ({ cwd, tx }, caller) => {
      onlyUi(caller, "reject a proposal", tx);
      return timelines.rejectProposal(await root(cwd), tx);
    },
    "style.show": async ({ cwd, view }, caller) => {
      const dir = await root(cwd);
      const shown = await timelines.viewConfig(dir, "style", await viewOf(dir, caller, view));
      return { ...(await styles.show(dir, shown.state)), view: shown.view, proposal: shown.proposal };
    },
    "style.set": async ({ cwd, path, value }, caller) => {
      const dir = await root(cwd);
      return changeConfig(dir, caller, "style", (author, tx) => styles.set(dir, path, value, author, tx));
    },
    "style.apply": async ({ cwd, name, replace, analysis, paths }, caller) => {
      const invalid = (field: string, message: string) => new RpcError(ErrorCode.InvalidParams, message, { issues: [{ path: [field], message }] });
      if ((name === undefined) === (analysis === undefined)) throw invalid("name", "style.apply takes `name` (a user style or personality) or `analysis` (an analyze run), one of them.");
      if (analysis !== undefined && replace) throw invalid("replace", "`replace` copies a whole user style; suggestions of an analysis only merge.");
      if (name !== undefined && paths) throw invalid("paths", "`paths` picks suggestions of an `analysis`; a user style applies whole.");
      const dir = await root(cwd);
      if (analysis !== undefined) return changeConfig(dir, caller, "style", (author, tx) => styles.applyAnalysis(dir, analysis, paths, author, tx));
      return changeConfig(dir, caller, "style", (author, tx) => styles.apply(dir, name!, replace === true, author, tx));
    },
    "review.require": async ({ cwd, path, clip, value }, caller) => {
      const dir = await root(cwd);
      return changeConfig(dir, caller, "requirements", (author, tx) => requirements.require(dir, { path, clip, value }, author, tx));
    },
    "review.waive": async ({ cwd, check, clip, reason }, caller) => {
      const dir = await root(cwd);
      return changeConfig(dir, caller, "requirements", (author, tx) => requirements.waive(dir, { check, clip, reason }, author, tx));
    },
    "style.save": async ({ cwd, name, force }) => styles.save(await root(cwd), name, force === true),
    "style.list": async () => styles.list(),
    "people.list": async ({ cwd }) => {
      const dir = await root(cwd);
      return { dir, ...(await people.list(dir)) };
    },
    "people.add": async ({ cwd, name }) => {
      const dir = await root(cwd);
      return { dir, person: await people.add(dir, name) };
    },
    "people.rename": async ({ cwd, person, name }) => {
      const dir = await root(cwd);
      return { dir, ...(await people.rename(dir, person, name)) };
    },
    "people.remove": async ({ cwd, person }) => {
      const dir = await root(cwd);
      return { dir, removed: await people.remove(dir, person) };
    },
    "people.link": async ({ cwd, person, speaker, angle, face }, caller) => {
      const dir = await root(cwd);
      // An agent's confirmation is marked on the link (ADR 0020 §10); a person's own is not.
      const author = journalAuthorOf(caller);
      return { dir, ...(await people.link(dir, person, { speaker, angle, face }, author.startsWith("agent:") ? author : undefined)) };
    },
    "people.unlink": async ({ cwd, person, speaker, angle, face }) => {
      const dir = await root(cwd);
      return { dir, person: await people.unlink(dir, person, { speaker, angle, face }) };
    },
    "people.scan": async ({ cwd, assets, force }, _caller, request) => {
      const dir = await root(cwd);
      // The caller may be gone (the job outlives it): its progress is then dropped.
      const tell = (update: Progress) => {
        try {
          request.progress(update);
        } catch {
          // Connection closed.
        }
      };
      const names = assets ?? (await media.list(dir)).map((asset) => asset.path);
      return inJob({ kind: "people", project: dir, asset: [...names].sort().join(",") }, async (ctx) => {
        ctx.update({ step: "people", progress: 0 });
        const project = await projectBinaries(dir);
        const result = await scanProjectFaces(dir, { assets, force }, {
          listAssets: async () => names,
          probe: (d, rel) => media.probe(d, rel),
          hash: async (d, rel) => (await media.derivedAudio(d, rel)).hash,
          ffmpeg: () => binaries.ensure("ffmpeg", project, { onProgress: tell }),
          scanner: faceScanner(dir, tell),
          onProgress: (progress) => ctx.update({ progress }),
          report: tell,
          signal: ctx.signal,
        });
        return { dir, ...result };
      });
    },
    "matte.prepare": async ({ cwd, asset }, _caller, request) => {
      const dir = await root(cwd);
      const invalid = (reason: string, message: string) => new RpcError(ErrorCode.InvalidOperation, `matte.prepare: ${message}`, { op: "matte.prepare", reason, field: "asset" });
      const project = await readEnclosingProject(dir);
      // ADR 0032 decision 6: no plates in image projects.
      if (project?.config.kind === "image") throw invalid("image project", "image projects have no video to matte.");
      const { rel } = await resolveAsset(dir, resolve(cwd, asset));
      const probe = await media.probe(dir, rel);
      if (!probe.video || probe.video.still) throw invalid("not a video", `${rel} has no moving picture to matte.`);
      // Before the job: the ingest needs a slot of the same queue.
      const ready = await media.ingested(dir, rel);
      if (!ready.proxy) throw invalid("not a video", `${rel} has no moving picture to matte.`);
      const proxy = ready.proxy;
      const fps = project?.config.fps ?? 30;
      const key = matteKey(ready.hash, matteModel, fps);
      const full = fullMatteSize(probe.video);
      const describe = (info: MatteInfo, fullInfo: MatteInfo | null, cached: boolean): MethodResult<"matte.prepare"> => ({
        asset: rel,
        hash: ready.hash,
        model: matteModel,
        matte: mattePaths(key).video,
        size: { width: info.width, height: info.height },
        fps: info.fps,
        frames: info.frames,
        full: fullInfo ? { matte: mattePaths(key, "full").video, size: { width: fullInfo.width, height: fullInfo.height } } : null,
        cached,
        seconds: info.seconds,
      });
      const known = await readMatteInfo(dir, key, ready.hash);
      const knownFull = full ? await readMatteInfo(dir, key, ready.hash, "full") : null;
      if (known && (!full || knownFull)) return describe(known, knownFull, true);
      // The caller may be gone (the job outlives it): its progress is then dropped.
      const tell = (update: Progress) => {
        try {
          request.progress(update);
        } catch {
          // Connection closed.
        }
      };
      const made = await matteInJob(dir, rel, { hash: ready.hash, proxy, full }, tell);
      return describe(made.info, made.full, made.cached);
    },
    "matte.status": async ({ cwd, timeline, view }, caller) => {
      const dir = await root(cwd);
      const shown = await timelines.viewTimeline(dir, timeline, await viewOf(dir, caller, view));
      const flat = await resolveNested(dir, shown.timeline, undefined, shown.fps);
      const listed = new Map((await media.list(dir)).map((info) => [info.path, info]));
      // Not probed yet counts as moving: it is `waiting` until its ingest says.
      const moving = (asset: string) => {
        const info = listed.get(asset);
        if (info?.kind !== "media" || info.state === "failed") return false;
        return info.media === null || (info.media.video !== null && !info.media.video.still);
      };
      const assets = subjectAssets(flat, moving);
      if (assets.length === 0) return { timeline, revision: shown.timeline.revision, mattes: [] };
      const fps = (await readEnclosingProject(dir))?.config.fps ?? 30;
      const canonical = canonicalPathSync(dir);
      const mattes: MatteStateInfo[] = [];
      for (const asset of assets) {
        const base = { asset, matte: null, progress: 0, job: null, error: null };
        const found = await matteLookup(dir, asset, { listed: listed.get(asset)!, fps });
        // Only moving assets get here, so the one thing a lookup can miss is the proxy.
        if ("missing" in found) {
          mattes.push({ ...base, state: "waiting" });
          continue;
        }
        // The preview draws the proxy-size matte only; export makes the full-size one when it needs it.
        const { key } = found;
        const ready = { hash: found.hash, proxy: found.proxy, full: null };
        if (found.info) {
          mattes.push({ ...base, state: "ready", matte: mattePaths(key).video, progress: 1 });
          continue;
        }
        const slot = `${canonical}\0${key}`;
        const failed = matteFailures.get(slot);
        if (failed !== undefined) {
          mattes.push({ ...base, state: "failed", error: failed });
          continue;
        }
        const active = () => jobs.list({ project: dir, active: true }).find((job) => job.kind === "matte" && job.asset === asset);
        if (!active()) {
          // The job's own end, not the promise: a job canceled by the user or a daemon stop is queued again next read.
          matteInJob(dir, asset, ready).catch(() => {});
          const queued = active()?.id;
          const stop = jobs.watch(({ job: change }) => {
            if (change.id !== queued || (change.state !== "done" && change.state !== "failed" && change.state !== "canceled")) return;
            stop();
            if (change.state === "failed") matteFailures.set(slot, change.error ?? "The matte could not be made.");
          });
          if (queued === undefined) stop();
        }
        const job = active();
        mattes.push({ ...base, state: job?.state === "running" ? "making" : "queued", progress: job?.progress ?? 0, job: job?.id ?? null });
      }
      return { timeline, revision: shown.timeline.revision, mattes };
    },
    "beats.measure": async ({ cwd, asset, bpm, resetEdits }, _caller, request) => {
      const dir = await root(cwd);
      const { rel } = await resolveAsset(dir, resolve(cwd, asset));
      const probe = await media.probe(dir, rel);
      if (!probe.audio) {
        throw new RpcError(ErrorCode.InvalidOperation, `beats.measure: ${rel} has no audio to measure.`, { op: "beats.measure", reason: "no audio", field: "asset" });
      }
      return inJob({ kind: "beats", project: dir, asset: rel }, async (ctx) => {
        ctx.update({ step: "beats", progress: 0 });
        // The caller may be gone (the job outlives it): its progress is then dropped.
        try {
          request.progress({ message: `Measuring the beats of ${rel}`, stage: "beats", values: { asset: rel } });
        } catch {
          // Connection closed.
        }
        const started = Date.now();
        // Named before the work: a broken or foreign file fails now, not after a minute of analysis.
        const target = await resolveBeatsFile(dir, rel);
        const measured = await beats.measure(dir, rel, { hint: bpm, signal: ctx.signal, onProgress: (progress) => ctx.update({ progress }) });
        const file = beatsFileOf({ asset: rel, measured, previous: target.previous, keepEdits: !resetEdits });
        await writeTextAtomic(target.path, formatBeatsFile(file));
        return {
          ...summarizeBeats(file, target.rel).summary,
          cached: measured.cached,
          keptEdits: Object.keys(file.edits).length > 0,
          seconds: Math.round((Date.now() - started) / 100) / 10,
        };
      });
    },
    "beats.show": async ({ cwd, asset }) => {
      const dir = await root(cwd);
      const { rel } = await resolveAsset(dir, resolve(cwd, asset));
      const found = await ownBeatsFile(dir, rel);
      if (!found) {
        throw new RpcError(ErrorCode.InvalidOperation, `beats.show: ${rel} has no beat grid yet. Run \`beats.measure\` (CLI: frameshell beats measure ${rel}).`, {
          op: "beats.show",
          reason: "not measured",
          field: "asset",
        });
      }
      const { grid, summary } = summarizeBeats(found.file, found.rel);
      const { hash } = await media.derivedAudio(dir, rel);
      return { ...summary, current: hash === found.file.assetHash, edits: found.file.edits, beats: grid.beats, downbeats: grid.downbeats };
    },
    "people.ranges": async ({ cwd, person, kind, timeline }, caller) => {
      const dir = await root(cwd);
      const { timeline: loaded } = await loadFor(dir, timeline, caller);
      const flat = await resolveNested(dir, loaded);
      const found = await people.ranges(dir, person, kind, flat, (group) => groupTurns(turnsSource, dir, group), faceScans(dir));
      return { dir, person: { id: found.person.id, name: found.person.name }, kind, timeline, spans: found.spans, total: found.total, warnings: found.warnings };
    },
    // Both read transcription WAVs: `transcribing` keeps `gc` off them meanwhile.
    "people.suggest": async ({ cwd, download }, _caller, request) => {
      const dir = await root(cwd);
      const missing = download ? 0 : await voiceDownloadBytes(dir);
      let held = false;
      // Without the download, voices that would need the model are reported as not compared.
      const voices: VoicePrinter =
        missing === 0
          ? voicePrinter(dir, request.progress)
          : async (wanted) => {
              if (wanted.length > 0) held = true;
              return new Map(wanted.map((entry) => [voiceKey(entry), { ok: false, reason: "the voice model is not downloaded yet" }]));
            };
      const found = await transcribing(dir, () => people.suggest(dir, { voices, faces: faceScans(dir), scripts: () => shoots.voices(dir) }));
      return { dir, ...found, ...(held ? { voiceDownload: { bytes: missing } } : {}) };
    },
    "people.tune": async ({ cwd }) => {
      const dir = await root(cwd);
      return people.tune(dir, { voices: voicePrinter(dir, () => {}, true), faces: faceScans(dir) });
    },
    "people.confirm": async ({ cwd, suggestions, reject, person }, caller, request) => {
      const dir = await root(cwd);
      const author = journalAuthorOf(caller);
      const by = author.startsWith("agent:") ? author : undefined;
      return { dir, ...(await transcribing(dir, () => people.confirm(dir, suggestions, { reject, by, person, voices: voicePrinter(dir, request.progress), faces: faceScans(dir), scripts: () => shoots.voices(dir) }))) };
    },
    "target.register": async ({ cwd, client, title, kind }, caller) => {
      const dir = await root(cwd);
      return { dir, target: targets.register(caller, await canonicalPath(dir), { client, title, kind }) };
    },
    "target.unregister": async ({ cwd }, caller) => {
      const dir = await root(cwd);
      targets.unregister(caller, await canonicalPath(dir));
      return { dir };
    },
    "target.list": async ({ cwd }) => {
      const dir = await root(cwd);
      return { dir, targets: targets.list(await canonicalPath(dir)) };
    },
    "inbox.put": async ({ cwd, target, lines }) => {
      const dir = await root(cwd);
      return { dir, ...targets.put(await canonicalPath(dir), target, lines) };
    },
    "inbox.take": async ({ cwd, target }, caller) => {
      const dir = await root(cwd);
      const key = await canonicalPath(dir);
      const id = inboxOf(caller, key, target);
      return { dir, target: id, references: id === null ? [] : targets.take(key, id) };
    },
    "inbox.wait": async ({ cwd, target, timeout }, caller) => {
      const dir = await root(cwd);
      const key = await canonicalPath(dir);
      const id = inboxOf(caller, key, target);
      if (id === null || !targets.has(key, id)) {
        const known = targets.list(key).map((each) => each.id);
        throw new RpcError(
          ErrorCode.InvalidParams,
          id === null
            ? "This connection is no agent target of the project: register first (`frameshell ask --wait` does) or name a `target`."
            : `No agent target \`${id}\` in this project; ${known.length > 0 ? `targets: ${known.join(", ")}` : "none is registered"}.`,
          { issues: [{ path: ["target"], message: id === null ? "required" : "unknown target" }], targets: known },
        );
      }
      return { dir, target: id, references: await targets.wait(caller, key, id, (timeout ?? INBOX_WAIT_DEFAULT_S) * 1000) };
    },
    "ui.state": async ({ cwd }) => ui.state(await projectKey(cwd)),
    "ui.seek": async ({ cwd, at }, caller) => {
      const key = await projectKey(cwd);
      if (typeof at === "number") return ui.command(key, { kind: "seek", at });
      // A name is read on the timeline the app shows, as the person sees it.
      const dir = await root(cwd);
      const loaded = await loadFor(dir, ui.shown(key).timeline, caller);
      return ui.command(key, { kind: "seek", at: await resolveTimeRefArg("ui.seek", "at", at, loaded.timeline, gridLoaderFor(dir)(loaded), wordLoaderFor(dir)(loaded)) });
    },
    "ui.play": async ({ cwd }) => ui.command(await projectKey(cwd), { kind: "play" }),
    "ui.pause": async ({ cwd }) => ui.command(await projectKey(cwd), { kind: "pause" }),
    "ui.select": async ({ cwd, clips, words, range, reveal, points, person }) => {
      // A name is resolved here, so an unknown person fails with the people list, as `people.ranges` would.
      let picked: { id: string; what: "speaks" | "onscreen" } | null = null;
      if (person) {
        const known = await people.list(await root(cwd));
        const found = findPerson(known, person.id);
        if (!found) {
          const names = known.people.map((candidate) => `${candidate.name} (${candidate.id})`).join(", ");
          throw new RpcError(ErrorCode.InvalidOperation, `ui.select: no person "${person.id}"${names ? ` (people: ${names})` : ", the project has no people yet"}.`, {
            op: "ui.select",
            reason: "unknown person",
            field: "person",
          });
        }
        picked = { id: found.id, what: person.what };
      }
      // Points are inspected here, so the app shows exactly what `inspect.point` reports.
      const dir = points.length > 0 ? await root(cwd) : null;
      const inspected = [];
      for (const point of points) {
        const { timeline: _timeline, frame: _frame, pixel: _pixel, ...picked } = await inspector.point(dir!, { timeline: "main", ...point });
        inspected.push(picked);
      }
      return ui.command(await projectKey(cwd), { kind: "select", clips, words, range, reveal, points: inspected, person: picked });
    },
    "ui.openFile": async ({ cwd, file }) => {
      const dir = await root(cwd);
      return ui.command(await canonicalPath(dir), { kind: "openFile", path: projectRelative(dir, file) });
    },
    "ui.showTxDiff": async ({ cwd, timeline, target }) => ui.command(await projectKey(cwd), { kind: "showTxDiff", timeline, target }),
    "ui.publish": async ({ cwd, view, state, focused }, _caller, request) => {
      // Sent on every change: resolve the project once per window and cwd, not per playhead move.
      const known = ui.registered(request.sink, view);
      if (known?.cwd === cwd) {
        ui.publish(request.sink, view, known, state, focused);
        return { dir: known.dir };
      }
      const dir = await root(cwd);
      ui.publish(request.sink, view, { key: await canonicalPath(dir), dir, cwd }, state, focused);
      return { dir };
    },
    "ui.active": async () => ({ dir: ui.active()?.dir ?? null }),
    "ui.reply": async ({ view, id, error, state }, _caller, request) => {
      ui.reply(request.sink, view, id, error, state);
      return {};
    },
    "ui.detach": async ({ view }, _caller, request) => {
      ui.detach(request.sink, view);
      return {};
    },
  };

  const server: Server = createServer((socket) => {
    clients.add(socket);
    armIdleTimer();
    let handshaken = false;
    const caller: Caller = { client: "", session: null };
    const sink: EventSink = { notify: (method, params) => writeMessage(socket, { jsonrpc: "2.0", method, params }) };
    const closedConnection = new AbortController();
    socket.on("error", () => socket.destroy());
    socket.on("close", () => {
      closedConnection.abort();
      events.drop(sink);
      for (const [session, tag] of sessionTags) if (tag.owner === caller) sessionTags.delete(session);
      credentials.drop(caller);
      targets.drop(caller);
      ui.drop(sink);
      clients.delete(socket);
      armIdleTimer();
    });
    readMessages(
      socket,
      (message) => {
        // Never let one bad message reject unhandled: Node would kill the daemon.
        void dispatch(message)
          .then((reply) => {
            if (reply) writeMessage(socket, reply);
          })
          .catch(() => socket.destroy());
      },
      () => writeMessage(socket, errorReply(null, ErrorCode.ParseError, "Parse error: each line must be one JSON value")),
    );

    /** Any JSON value may arrive; shape is checked before any field is trusted. */
    async function dispatch(message: unknown) {
      const id = requestId(message);
      if (!isRequest(message)) return errorReply(id, ErrorCode.InvalidRequest, "Invalid JSON-RPC 2.0 request");
      const request = message;
      try {
        const { method } = request;
        if (method === "handshake") {
          checkProtocolVersion(request.params);
        } else if (!handshaken) {
          throw new RpcError(ErrorCode.HandshakeRequired, "Send `handshake` before any other method");
        }
        if (!isMethodName(method)) throw new RpcError(ErrorCode.MethodNotFound, `Unknown method: ${method}`);
        const { params, idempotencyKey } = parseRequest(method, request.params);
        // Set before the await: a request pipelined behind the handshake is dispatched
        // while the handshake handler is still pending. Invalid params never get here.
        if (method === "handshake") handshaken = true;
        const context: RequestContext = {
          progress: (update) => {
            if (request.id !== undefined) writeMessage(socket, { jsonrpc: "2.0", method: "progress", params: { requestId: request.id, ...update } });
          },
          sink,
          closed: closedConnection.signal,
        };
        const handler = handlers[method] as (p: typeof params, c: Caller, r: RequestContext) => Promise<unknown>;
        const counted = !NOT_USING_DOWNLOADS.has(method);
        if (counted) requestsRunning++;
        let result: unknown;
        try {
          result = await (idempotencyKey === null
            ? handler(params, caller, context)
            : replays.run(authorOf(caller), idempotencyKey, method, params, () => handler(params, caller, context)));
        } finally {
          if (counted) requestsRunning--;
        }
        return request.id === undefined ? undefined : { jsonrpc: "2.0" as const, id, result };
      } catch (error) {
        if (request.id === undefined) return undefined;
        if (error instanceof RpcError) return errorReply(id, error.code, error.message, error.data);
        return errorReply(id, ErrorCode.InternalError, (error as Error).message ?? String(error));
      }
    }
  });

  function armIdleTimer() {
    clearTimeout(idleTimer);
    if (clients.size > 0 || jobs.busy || clipJobs.busy || generationJobs.busy || closing || !Number.isFinite(idleTimeoutMs)) return;
    idleTimer = setTimeout(() => void close(), idleTimeoutMs);
    idleTimer.unref?.();
  }

  function close(): Promise<void> {
    closing ??= (async () => {
      clearTimeout(idleTimer);
      transactions.close();
      await new Promise<void>((resolve) => {
        for (const socket of clients) socket.destroy();
        server.close(() => resolve());
      });
      // Canceled jobs are found again from disk when the project next opens.
      voiceoverAbort.abort();
      generations.stop();
      await generationJobs.close();
      await media.close();
      await segmentation.close();
      await timelineWatcher.close();
      await configWatcher.close();
      await beatsWatcher.close();
      await clips.close();
      await clipJobs.close();
      await jobs.close();
    })().then(resolveClosed);
    return closing;
  }

  await listenCleaningStaleSocket(server, socketPath);
  armIdleTimer();
  return { socketPath, closed, close };
}

/**
 * SPEC §6.2 author of a connection's operations as transactions and replays
 * key them: the app is `ui`, a Frameshell terminal `cli:<session>`, whether
 * or not an agent runs in it (journal authors may say `agent:…`).
 */
function authorOf(caller: Caller): string {
  if (caller.client.startsWith("desktop/")) return "ui";
  return caller.session ? `cli:${caller.session}` : "cli";
}

/** {@link authorOf} key of a journal author: an agent's operations belong to its terminal session's transactions. */
function transactionKey(author: string): string {
  const match = /^agent:[^:]+(?::(.+))?$/.exec(author);
  if (!match) return author;
  return match[1] ? `cli:${match[1]}` : "cli";
}

/** Thrown from `multicam.faces`' prepare step: the angle got keys meanwhile, so nothing is written for it. */
class KeptAngle extends Error {}

/** Group `group` of `timeline`; InvalidOperation for `op` listing the groups there are. */
function groupOf(timeline: Timeline, group: string, op: string): MulticamGroup {
  const found = timeline.groups?.find((candidate) => candidate.id === group);
  if (found) return found;
  const ids = timeline.groups?.map((candidate) => candidate.id).join(", ");
  throw new RpcError(
    ErrorCode.InvalidOperation,
    `${op}: no group "${group}" in this timeline${ids ? ` (groups: ${ids})` : " (it has no multicam groups; make one with `multicam create`)"}.`,
    { op, reason: "unknown group", field: "group", groups: timeline.groups?.map((candidate) => candidate.id) ?? [] },
  );
}

/** `file` (absolute, or relative to the project root) as a project-relative `/`-separated path; OutsideProject beyond `root`. */
function projectRelative(root: string, file: string): string {
  const rel = relative(root, resolve(root, file));
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new RpcError(ErrorCode.OutsideProject, `${file} is not a file inside the project ${root}.`, { path: file });
  }
  return rel.split(sep).join("/");
}

function isRequest(message: unknown): message is JsonRpcRequest {
  if (typeof message !== "object" || message === null || Array.isArray(message)) return false;
  const { jsonrpc, method, id } = message as Record<string, unknown>;
  return jsonrpc === "2.0" && typeof method === "string" && (id === undefined || isValidId(id));
}

function isValidId(id: unknown): id is number | string | null {
  return id === null || typeof id === "string" || typeof id === "number";
}

/** Echoable id, or `null` when the message has none usable (JSON-RPC 2.0 §5). */
function requestId(message: unknown): number | string | null {
  if (typeof message !== "object" || message === null) return null;
  const id = (message as { id?: unknown }).id;
  return isValidId(id) ? id : null;
}

/** Runs before param validation so a future client's handshake still gets the actionable mismatch error. */
function checkProtocolVersion(params: unknown): void {
  const clientVersion = (params as { protocolVersion?: unknown } | null | undefined)?.protocolVersion;
  if (typeof clientVersion !== "number") return; // parseParams reports it.
  if (clientVersion === PROTOCOL_VERSION) return;
  const older = clientVersion < PROTOCOL_VERSION ? "the client (frameshell CLI or app)" : "frameshelld";
  throw new RpcError(
    ErrorCode.IncompatibleProtocol,
    `Protocol mismatch: client speaks v${clientVersion}, frameshelld ${DAEMON_VERSION} (pid ${process.pid}) speaks v${PROTOCOL_VERSION}. ` +
      `Upgrade ${older} so both match. A stale daemon exits after its idle timeout, or stop it with \`kill ${process.pid}\`.`,
    { clientProtocolVersion: clientVersion, daemonProtocolVersion: PROTOCOL_VERSION, daemonVersion: DAEMON_VERSION },
  );
}

function errorReply(id: number | string | null, code: number, message: string, data?: unknown) {
  return { jsonrpc: "2.0" as const, id, error: data === undefined ? { code, message } : { code, message, data } };
}
