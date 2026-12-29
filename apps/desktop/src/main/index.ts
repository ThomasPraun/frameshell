// Electron main: windows, IPC, terminals, explorer watcher, daemon link (SPEC §3.2).
// Env: FRAMESHELL_DATA_DIR / FRAMESHELL_CONFIG_DIR isolate user dirs (tests); FRAMESHELL_SOCKET picks the daemon;
// FRAMESHELL_PREVIEW_PROBE=1 exposes preview measurement hooks (ADR 0001 harness) and keeps hidden windows at full rate.
// FRAMESHELL_SHOOT_STAND_IN=1 offers one stand-in screen to the Shoot view that captures the app's own page (e2e: real
// screen capture needs an OS permission no test can grant), and a stand-in live recognizer that hears what a test says.
// Args: --project <dir> opens that folder at startup.
import { randomBytes } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { arch, homedir, release, type } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type BaseWindow,
  BrowserWindow,
  Menu,
  clipboard,
  type WebContents,
  app,
  desktopCapturer,
  dialog,
  globalShortcut,
  ipcMain,
  protocol,
  safeStorage,
  screen,
  session,
  shell,
  utilityProcess,
  webContents,
} from "electron";
import { BinaryManager } from "@frameshell/core/binaries";
import { showsDevItems, windowListItems } from "./window-menu.js";
import { createShootShortcut } from "./shoot-shortcut.js";
import { ErrorCode, RpcError, officialPlugin, officialPluginProviding, resolveAppDirs, resolveSocketPath, storePackageFamily } from "@frameshell/protocol";
import type { EventParams, MethodResult, Progress, StabilizeStrength, TimelineRejection, TimelineViewName, UiView } from "@frameshell/protocol";
import { BUILTIN_FORMAT_IDS } from "@frameshell/schema/formats";
import {
  type AssetChange,
  Channel,
  type EditOptions,
  type HistoryCommand,
  type LiveClipPage,
  type MenuCommand,
  type AgentChoice,
  isAiAppId,
  isDesktopAppId,
  type HandoffKind,
  type OpenOutcome,
  type Outcome,
  type ProjectView,
  type ModelProgress,
  type TranscribeProgress,
  type TranscribeRun,
  type VoiceoverProgress,
  type VoiceoverPlaceRun,
  type VoiceoverRun,
  type PeopleChange,
  type PersonTarget,
  type MachineDownloads,
  type PluginsView,
  type TargetsChange,
  type ProposalChange,
  type ShootChange,
  type ReviewEvent,
  SHOOT_ROLES,
  type ShootFinish,
  type ShootRole,
  type ShootSourceSpec,
  type TimelineChange,
  type TimelineEdit,
  type ProjectSetup,
  type AudioOrientation,
  type IdeaBrief,
  type VideoProjectPlan,
  type WelcomeStart,
} from "../shared/api.js";
import { type Dict, LANGUAGES, strings } from "../shared/i18n/index.js";
import { type DetachablePanel, type Layout, normalizeLayout } from "../shared/layout.js";
import { HANDOFF_KINDS, HANDOFFS, isHandoffKind } from "../shared/handoff.js";
import { downloadSize, sizeText } from "../shared/sizes.js";
import {
  type CliInstallHost,
  type CliInstallOutcome,
  cliInstallBlocker,
  installCli,
  systemCliInstallHost,
  uninstallCli,
} from "./cli-install.js";
import { shimTarget, writeCliShim } from "./cli-shim.js";
import { type DiagnosticsInput, buildDiagnostics } from "./diagnostics.js";
import { captureContextFrame } from "./context-frames.js";
import { describeProgress } from "./setup-progress.js";
import { helperDaemonLauncher } from "./daemon-launcher.js";
import { DaemonLink, type LinkSubscription } from "./daemon-link.js";
import { OpenAiKeyStore, STAND_IN_CIPHER } from "./openai-key.js";
import { detectAgents, extraAgentDirs, loginShellPath, startCommand } from "./agent-catalog.js";
import { aiAppStatus, aiApps, aiAppsPlace, changeAiApp } from "./ai-apps.js";
import { type Launcher, openDesktopApp, standInLauncher, systemLauncher } from "./desktop-apps.js";
import { editMenu } from "./edit-menu.js";
import { type LanguageChoice, readLanguageChoice, uiLanguage, writeLanguageChoice } from "./language.js";
import { LayoutStore } from "./layout-store.js";
import { LIVE_SCHEME, LivePages, serveLive } from "./live-protocol.js";
import { MEDIA_SCHEME, MediaRoots, serveMedia } from "./media-protocol.js";
import { PANEL_WINDOW_MIN, type PanelPlacement, PanelWindowStore, cascade, placeOnDisplays, panelWindowRequest } from "./panel-windows.js";
import { type ProjectFiles, openProjectFiles } from "./project-files.js";
import { terminalLaunch } from "./terminal-launch.js";
import { projectBinaries, terminalToolPaths } from "./terminal-tools.js";
import { macWindowList } from "./mac-windows.js";
import { contentProtectionSupport, offDesktopWindows, screenSources, systemAudioSupport } from "./shoot-capture.js";
import { LiveRecognizer, type LiveSource, standInLive } from "./live-recognition.js";
import {
  ChunkWriter,
  type SessionState,
  beginSession,
  ffmpegRemux,
  finishSession,
  isSessionId,
  markScript,
  markStarted,
  recoverable,
  sessionFolder,
  sessionSounds,
  unfinishedSessions,
} from "./shoot-session.js";
import { PointerRecorder, pointerTrack, writePointerTrack } from "./shoot-pointer.js";
import { TimelineEditor } from "./timeline-editor.js";
import { TerminalManager } from "./terminals.js";
import { projectPathOf, trashDetail, trashRefusal } from "./trash.js";
import { type TranscribeAsk, formatLength, runTranscribe, transcribePrice } from "./transcribe-ask.js";
import { type DownloadChoice, chooseDownload } from "./transcription-download.js";
import { APP_TRANSCRIPTION_PROVIDER, canceledRun, missingVoice, placeRefusal, progressOf, runVoiceover, startOf, verifyPlanOf } from "./voiceover.js";
import { UiBridge } from "./ui-bridge.js";
import { frameImageChoices, imageFromFrame } from "./frame-image.js";
import { exportsFolder, imageExportPath } from "./export-paths.js";
import { type ImageLayersDeps, addImageLayers, layerScale } from "./image-layers.js";
import { imageFileSize } from "./image-size.js";
import { type TimelineMediaDeps, addMediaClips, mediaRanges } from "./timeline-media.js";
import { type TitleDeps, addTitle, isTitleKind } from "./titles.js";
import { IMAGE_EXTENSIONS, MEDIA_EXTENSIONS, START_EXTENSIONS, isAudioFile, isImageFile, partitionFiles } from "./media-files.js";
import { launchPaths, pathBatcher } from "./open-paths.js";
import { BRIEF_FILE, briefMarkdown, checkIdea, formatSize, parseBrief, planIdeaProject } from "./idea-project.js";
import { planVideoProject, projectName } from "./video-project.js";
import { replaceClipImage } from "./replace-image.js";
import { type FrameSize, addAudioBackground, renderBackgroundTo } from "./audio-background.js";
import { stopStaleDaemon, versionChanged } from "./stale-daemon.js";
import { UpdatePreferences, updateMode } from "./update-check.js";
import { Updater } from "./updater.js";

// The app's name in native boxes and the Windows taskbar: the package name otherwise (#742). userData is set
// explicitly below, so the name does not move it.
app.setName("Frameshell");
// One resolver for all user-level storage: Electron state (Chromium profile, layouts, recents, CLI shim) is data.
app.setPath("userData", join(resolveAppDirs(process.env).dataDir, "desktop"));
// One packaged app per user data dir: a second launch (Open with, a click in Explorer) hands its files to this one
// Unpackaged builds skip it, so a dev build runs beside the installed app.
const primary = !app.isPackaged || app.requestSingleInstanceLock();
if (!primary) app.quit();

const APP_VERSION = app.getVersion();
const socketPath = resolveSocketPath(process.env);
// Spawning the daemon reuses process.execPath (Electron): run it as plain Node. Spawned from a utility process so it
// never holds this process's stdio handles.
// ADR 0050: the OpenAI key typed in Plugins, encrypted by the OS; e2e has no keyring and uses a stand-in.
const openAiKey = new OpenAiKeyStore(
  join(resolveAppDirs(process.env).configDir, "openai-key.bin"),
  () => (process.env.FRAMESHELL_KEYCHAIN_STAND_IN === "1" ? STAND_IN_CIPHER : safeStorage),
  process.env,
  () => text.plugins.key,
);
const daemon = new DaemonLink({
  socketPath,
  // Every new connection (a restarted daemon too) gets the saved key, in memory only; the environment wins.
  onConnected: async (conn) => {
    await app.whenReady();
    const key = await openAiKey.read();
    if (key !== null) await conn.request("credentials.provide", { name: "OPENAI_API_KEY", value: key });
  },
  client: `desktop/${APP_VERSION}`,
  env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
  launch: helperDaemonLauncher(() =>
    utilityProcess.fork(join(import.meta.dirname, "daemon-spawner.js"), [], {
      stdio: "ignore",
      serviceName: "Frameshell daemon launcher",
    }),
  ),
});
const editor = new TimelineEditor((method, params) => daemon.request(method, params));
// SPEC §7b: each window's state to the daemon, the daemon's navigation commands to the window. Window key = webContents id.
const ui = new UiBridge({
  request: (method, params) => daemon.request(method, params),
  deliver: (view, project, message) => {
    const state = windows.get(Number(view));
    if (!state || state.project?.dir !== project || state.window.webContents.isDestroyed()) return false;
    send(state.window.webContents, Channel.uiCommand, message.id, message.command);
    return true;
  },
});
daemon.on("ui.command", (params) => ui.command(params));
// ADR 0014: the window focused last is the project MCP calls without `cwd` act on; a panel window counts as its project's.
app.on("browser-window-focus", (_event, focused) => {
  lastFocused = focused;
  const state = projectWindowOf(focused);
  if (state) ui.focus(String(state.window.webContents.id));
  void syncKindMenu(state);
  syncReviewMenu(state);
});
daemon.onReconnect(() => ui.resync());
const layouts = new LayoutStore(join(app.getPath("userData"), "layouts"));
/** Detached panels and their windows' placement (ADR 0012): a user decision, global, so in `configDir`. */
const panelWindows = new PanelWindowStore(join(resolveAppDirs(process.env).configDir, "panel-windows.json"));
/** Projects whose synced-folder warning the user dismissed: a user decision, so in `configDir`. */
const syncWarningsFile = join(resolveAppDirs(process.env).configDir, "sync-warnings-dismissed.json");
/** UI language picked in View > Language: a user decision, global, so in `configDir`. */
const languageFile = join(resolveAppDirs(process.env).configDir, "language.json");
let languageChoice: LanguageChoice = readLanguageChoice(languageFile);
/** UI strings in the app's language; set once the app is ready (`app.getLocale()`), English before. */
let text: Dict = strings("en");
/** Update check; its opt-out is a user decision, so in `configDir`. */
const updater = new Updater({
  mode: updateMode({ packaged: app.isPackaged, platform: process.platform, version: APP_VERSION, env: process.env, store: storePackageFamily() !== null }),
  preferences: new UpdatePreferences(join(resolveAppDirs(process.env).configDir, "updates.json")),
  version: APP_VERSION,
  broadcast: (status) => {
    for (const state of windows.values()) send(state.window.webContents, Channel.updatesChanged, status);
  },
  text: () => text.app.updates,
});
/** Placement saves wait for the window to stop moving. */
const PLACEMENT_SAVE_MS = 400;
// A dev build gets its own shim dir: the installed app's shim, which the system-wide `frameshell` links to,
// must keep pointing at the installed app.
const binDir = join(app.getPath("userData"), app.isPackaged ? "bin" : "bin-dev");
const cliShim = join(binDir, process.platform === "win32" ? "frameshell.cmd" : "frameshell");
/** Same dirs as the daemon (spawned with this env): terminals see the binaries it runs. Installs only ffmpeg, for shoot remuxes. */
const binaries = new BinaryManager(resolveAppDirs(process.env));
const recentFile = join(app.getPath("userData"), "recent.json");
const MAX_RECENT = 10;
/** Preview measurement mode: the renderer gets `?probe=1`. */
const PREVIEW_PROBE = process.env["FRAMESHELL_PREVIEW_PROBE"] === "1";
const SHOOT_STAND_IN = process.env["FRAMESHELL_SHOOT_STAND_IN"] === "1";
if (PREVIEW_PROBE) {
  // Real-time measurements: timers, rAF and audio must not slow down when the window loses focus.
  app.commandLine.appendSwitch("disable-background-timer-throttling");
  app.commandLine.appendSwitch("disable-renderer-backgrounding");
  app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
}
/** Base URLs of `frameshell-media://`, one per project shown in a window. */
const mediaRoots = new MediaRoots();
/** Live pages of generated clips (ADR 0010), served under `frameshell-live://`. */
const livePages = new LivePages();

// Before ready: fetch() from renderer workers, range streaming and CORS need a privileged scheme. Live pages resolve
// relative URLs (standard) and load module scripts, fonts and media from an opaque origin (CORS).
protocol.registerSchemesAsPrivileged([
  { scheme: MEDIA_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
  { scheme: LIVE_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
]);

/** Per-window state; a window shows at most one project. */
interface WindowState {
  window: BrowserWindow;
  project: ProjectView | null;
  files: ProjectFiles | null;
  /**
   * Daemon `timeline.changed`, `timeline.rejected`, `asset.changed` and `clip`
   * job `job.progress` of the shown project, forwarded to the renderer: nothing
   * there polls the daemon.
   */
  daemonEvents: LinkSubscription[];
  terminals: TerminalManager;
  /** Live page URL per clip id issued to this window; revoked when re-issued or the project closes. */
  live: Map<string, string>;
  /**
   * The `--project` open started with the window. The page loads meanwhile (a cold daemon can take many seconds)
   * and `project.current` awaits this, so the renderer shows its boot screen, never a premature welcome screen.
   */
  opening: Promise<unknown>;
  /**
   * Detached panel windows (ADR 0012): `about:blank` documents the project
   * renderer draws a panel into, with the panel each shows. Several may show
   * the same panel kind: one per detached terminal tab. They have no preload
   * and never send IPC; the menu routes their commands to this window.
   */
  panels: Map<BrowserWindow, DetachablePanel>;
  /** Folder the window was created to open; unset for a window made to show the welcome screen. */
  startDir: string | undefined;
  /** Videos the OS asked to open, waiting for the welcome screen to take them; null when none. */
  offered: VideoProjectPlan | null;
  /** A File menu "New …" the welcome screen still has to start (#740); null when none. */
  welcomeStart: WelcomeStart | null;
  /**
   * The project window is closing or reloading: its panel windows close
   * with it but stay detached, so they open again with the project.
   */
  closingPanels: boolean;
  /** Shoot session recording in this window (ADR 0024), with the project it records into; null when none. */
  shoot: { root: string; session: SessionState; pointer?: PointerRecorder } | null;
  /** `display_id` of the screen the window's last `getDisplayMedia` captured; null for a window or the stand-in. */
  capturedDisplay: string | null;
  /** Sessions of the shown project finished without an End since it opened (crash recovery), oldest first. */
  recoveredShoots: ShootFinish[];
  /** What the window's next `getDisplayMedia` captures (`shoot.pickScreen`); null denies it. */
  pickedScreen: { id: string | null; systemAudio: boolean } | null;
}
const windows = new Map<number, WindowState>();
/** Project window state of each detached panel window, by the panel window's webContents id. */
const panelOwners = new Map<number, WindowState>();
/** The app is quitting: windows close in any order, panel windows before their project window too. */
let quitting = false;
/** Shells of closed windows still exiting; the app waits for them before it quits. */
const exitingShells = new Set<Promise<void>>();
/** Windows that finished entering full screen (`enter-full-screen` fires after macOS's animation, not at its start). */
const fullScreenSettled = new WeakSet<BrowserWindow>();
app.on("browser-window-created", (_event, window) => {
  window.on("enter-full-screen", () => fullScreenSettled.add(window));
  window.on("leave-full-screen", () => fullScreenSettled.delete(window));
});

function createWindow(projectDir?: string): BrowserWindow {
  const window = new BrowserWindow({
    width: 1600,
    height: 1000,
    minWidth: 960,
    minHeight: 600,
    show: false,
    title: "Frameshell",
    backgroundColor: "#1d1e20",
    ...(process.platform === "darwin" ? { titleBarStyle: "hiddenInset" as const } : {}),
    webPreferences: {
      preload: join(import.meta.dirname, "../preload/index.cjs"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      // This renderer also drives its detached panel windows (ADR 0012): hidden or minimized, it must not slow them down.
      backgroundThrottling: false,
    },
  });
  const contents = window.webContents;
  const state: WindowState = {
    window,
    project: null,
    files: null,
    daemonEvents: [],
    live: new Map(),
    opening: Promise.resolve(),
    panels: new Map(),
    startDir: projectDir,
    offered: null,
    welcomeStart: null,
    closingPanels: false,
    shoot: null,
    recoveredShoots: [],
    pickedScreen: null,
    capturedDisplay: null,
    terminals: new TerminalManager({
      onData: (id, data) => send(contents, Channel.terminalData, id, data),
      onExit: (id, code) => send(contents, Channel.terminalExit, id, code),
      onAgent: (id, session, agent) => {
        send(contents, Channel.terminalAgent, id, agent);
        // History names the agent (SPEC §6.2). Daemon unreachable: the link tags again once it reconnects.
        if (session) daemon.tagSession(session, agent).catch(() => undefined);
      },
    }),
  };
  windows.set(contents.id, state);
  rebuildMenuSoon();
  window.on("focus", rebuildMenuSoon);

  // Links (xterm web links) open in the browser; the app window never navigates away. The one popup allowed is a
  // detached panel's blank window (ADR 0012), sandboxed like this one, without a preload.
  contents.setWindowOpenHandler(({ url, frameName }) => {
    const panel = panelWindowRequest(url, frameName);
    if (panel) return { action: "allow", overrideBrowserWindowOptions: panelWindowOptions(state, panel) };
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  contents.on("did-create-window", (child, { url, frameName }) => {
    const panel = panelWindowRequest(url, frameName);
    if (panel) adoptPanelWindow(state, panel, child);
    else child.destroy();
  });
  contents.on("will-navigate", (event) => event.preventDefault());
  // A reload drops the documents the panel windows show: close them, still detached, and the new page opens them again.
  contents.on("did-start-navigation", ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) {
      closePanelWindows(state);
      abandonShoot(state);
    }
  });
  contents.on("render-process-gone", () => abandonShoot(state));
  contents.on("did-finish-load", () => (state.closingPanels = false));
  window.once("ready-to-show", () => window.show());
  window.on("close", () => closePanelWindows(state));
  window.on("closed", () => {
    abandonShoot(state);
    const exiting = state.terminals.killAll();
    exitingShells.add(exiting);
    void exiting.then(() => exitingShells.delete(exiting));
    void state.files?.close();
    for (const subscription of state.daemonEvents) void subscription.unsubscribe();
    if (state.project) mediaRoots.revoke(state.project.mediaUrl);
    revokeLive(state);
    ui.detach(String(contents.id));
    windows.delete(contents.id);
    rebuildMenuSoon();
  });

  const fail = (error: unknown) => dialog.showErrorBox("Frameshell", String((error as Error)?.message ?? error));
  // Open failures show as the welcome screen (outcome `error`); only a throw is unexpected.
  if (projectDir) state.opening = openInWindow(state, projectDir).catch(fail);
  const devUrl = process.env["ELECTRON_RENDERER_URL"];
  const query: Record<string, string> = PREVIEW_PROBE ? { probe: "1" } : {};
  const load = devUrl
    ? window.loadURL(`${devUrl}${PREVIEW_PROBE ? "?probe=1" : ""}`)
    : window.loadFile(join(import.meta.dirname, "../renderer/index.html"), { query });
  load.catch(fail);
  return window;
}

/**
 * Options of a detached panel's window: where it was on these displays, else centred on the primary display;
 * shifted when windows of the same panel are already open (terminal tabs).
 */
function panelWindowOptions(state: WindowState, panel: DetachablePanel): Electron.BrowserWindowConstructorOptions {
  const displays = screen.getAllDisplays();
  const placed = placeOnDisplays(panelWindows.placement(panel, displays)?.bounds, displays, screen.getPrimaryDisplay());
  const bounds = cascade(placed, [...state.panels.values()].filter((open) => open === panel).length);
  return {
    ...bounds,
    minWidth: PANEL_WINDOW_MIN.width,
    minHeight: PANEL_WINDOW_MIN.height,
    title: "Frameshell",
    backgroundColor: "#1d1e20",
    autoHideMenuBar: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  };
}

/**
 * Register a detached panel's window under its project window: menu
 * commands from it reach the project, it closes with the project, and its
 * placement is saved as it moves. Closed on its own, it docks its panel back.
 */
function adoptPanelWindow(state: WindowState, panel: DetachablePanel, child: BrowserWindow): void {
  const childId = child.webContents.id;
  state.panels.set(child, panel);
  panelOwners.set(childId, state);
  void panelWindows.setDetached(panel, true);
  if (panelWindows.placement(panel, screen.getAllDisplays())?.fullScreen) child.setFullScreen(true);
  if (state.shoot) child.setContentProtection(true);
  child.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  child.webContents.on("will-navigate", (event) => event.preventDefault());

  // The newest placement waits PLACEMENT_SAVE_MS for the window to settle. It is taken when the window changes, since
  // a closed window can no longer be read, and written at once when the window closes inside that delay.
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: PanelPlacement | undefined;
  const write = () => {
    clearTimeout(timer);
    if (pending) void panelWindows.place(panel, screen.getAllDisplays(), pending);
    pending = undefined;
  };
  const save = () => {
    if (child.isDestroyed() || child.isMinimized()) return;
    pending = { bounds: child.getNormalBounds(), fullScreen: child.isFullScreen() };
    clearTimeout(timer);
    timer = setTimeout(write, PLACEMENT_SAVE_MS);
  };
  child.on("move", save);
  child.on("resize", save);
  child.on("enter-full-screen", save);
  child.on("leave-full-screen", save);
  child.on("closed", () => {
    write();
    panelOwners.delete(childId);
    state.panels.delete(child);
    // A newer window of the same panel may have replaced this one (a quick dock and detach): the panel stays detached.
    if ([...state.panels.values()].includes(panel)) return;
    if (!quitting && !state.closingPanels) void panelWindows.setDetached(panel, false);
  });
}

/** Close a project window's panel windows, keeping their panels detached for the next time the project opens. */
function closePanelWindows(state: WindowState): void {
  state.closingPanels = true;
  for (const child of state.panels.keys()) if (!child.isDestroyed()) child.close();
}

/** The project window a window belongs to: itself, or the owner of a detached panel window. */
function projectWindowOf(base: BaseWindow | null | undefined): WindowState | undefined {
  const window = base ? BrowserWindow.fromId(base.id) : null;
  if (!window || window.isDestroyed()) return undefined;
  return windows.get(window.webContents.id) ?? panelOwners.get(window.webContents.id);
}

function send(contents: WebContents, channel: string, ...args: unknown[]): void {
  if (!contents.isDestroyed()) contents.send(channel, ...args);
}

/** Forward the daemon's progress of a call that may first download a model (segmentation, voices) to the window that asked. */
function modelProgressTo(contents: WebContents, channel: string): (progress: Progress) => void {
  return ({ stage, fraction }) =>
    send(contents, channel, { download: stage === "binary-download" || stage === "model-download", fraction: fraction ?? null } satisfies ModelProgress);
}

/** Resolve `dir` to its project through the daemon and attach it to the window. */
async function openInWindow(state: WindowState, dir: string): Promise<OpenOutcome> {
  let status;
  try {
    status = await daemon.request("status", { cwd: dir });
  } catch (error) {
    return { status: "error", message: (error as Error).message };
  }
  if (!status.project) return { status: "not-a-project", dir };
  const project: ProjectView = {
    dir: status.project.dir,
    name: status.project.name,
    daemon: { version: status.daemon.daemonVersion, pid: status.daemon.pid, socketPath: status.daemon.socketPath },
    mediaUrl: mediaRoots.issue(status.project.dir),
    synced: status.synced && !(await readDismissedSync()).includes(status.project.dir) ? status.synced : null,
  };
  await state.files?.close();
  await Promise.all(state.daemonEvents.splice(0).map((subscription) => subscription.unsubscribe()));
  // The renderer publishes the new project's state once it shows it.
  ui.detach(String(state.window.webContents.id));
  const contents = state.window.webContents;
  state.files = await openProjectFiles(project.dir, (paths) => send(contents, Channel.filesChanged, paths));
  // Subscribed before the renderer first reads the timeline, so no change falls in between. The daemon
  // watches timeline files itself (SPEC §6.4): direct edits arrive here too, as author `file`.
  const subscriptions = await Promise.all([
    daemon.subscribe("timeline.changed", project.dir, {
      onEvent: ({ timeline, revision, author }) =>
        send(contents, Channel.timelineChanged, { timeline, revision, author } satisfies TimelineChange),
      onResync: () => send(contents, Channel.timelineChanged, { timeline: null } satisfies TimelineChange),
    }),
    daemon.subscribe("timeline.rejected", project.dir, {
      onEvent: ({ project: _project, ...rejection }) =>
        send(contents, Channel.timelineRejected, rejection satisfies TimelineRejection),
    }),
    // Review mode (ADR 0019): every window of the project shows the proposal bar.
    daemon.subscribe("proposal.changed", project.dir, {
      onEvent: ({ project: _project, ...change }) => send(contents, Channel.reviewChanged, { proposal: change satisfies ProposalChange } satisfies ReviewEvent),
      onResync: () => send(contents, Channel.reviewChanged, { resync: true } satisfies ReviewEvent),
    }),
    daemon.subscribe("asset.changed", project.dir, {
      onEvent: ({ path, asset }) => send(contents, Channel.mediaChanged, { path, asset } satisfies AssetChange),
      onResync: () => send(contents, Channel.mediaChanged, { path: null } satisfies AssetChange),
    }),
    // Generated clip renders (SPEC §6.5): the preview shows their progress, then plays them.
    daemon.subscribe("job.progress", project.dir, {
      onEvent: ({ job }) => {
        if (job.kind === "clip") send(contents, Channel.clipsJob, job);
        else if (job.kind === "render") send(contents, Channel.timelineExportJob, job);
        else if (job.kind === "people") send(contents, Channel.peopleScanJob, job);
      },
      onResync: () => {
        send(contents, Channel.clipsJob, null);
        send(contents, Channel.timelineExportJob, null);
        send(contents, Channel.peopleScanJob, null);
      },
    }),
    // Shoot (ADR 0023): the Shoot view follows takes, analyses and decisions by anyone.
    daemon.subscribe("shoot.changed", project.dir, {
      onEvent: ({ project: _project, ...change }) => send(contents, Channel.shootChanged, change satisfies ShootChange),
      onResync: () => send(contents, Channel.shootChanged, null),
    }),
    // People (ADR 0020): the People panel follows changes by anyone, agents included.
    daemon.subscribe("people.changed", project.dir, {
      onEvent: ({ project: _project, ...change }) => send(contents, Channel.peopleChanged, change satisfies PeopleChange),
      onResync: () => send(contents, Channel.peopleChanged, null),
    }),
    // ADR 0029: a beats file written or hand-edited changes the grid the timeline shows: every timeline reads again.
    daemon.subscribe("beats.changed", project.dir, {
      onEvent: () => send(contents, Channel.timelineChanged, { timeline: null } satisfies TimelineChange),
      onResync: () => send(contents, Channel.timelineChanged, { timeline: null } satisfies TimelineChange),
    }),
    // #742: a transcription the app did not start (CLI, agent, Transcript view) shows in the status bar too.
    daemon.subscribe("transcription.progress", project.dir, {
      onEvent: (update) => showOtherTranscription(project.dir, update),
      onResync: () => {
        if (!otherTranscriptions.has(project.dir)) return;
        otherTranscriptions.delete(project.dir);
        setups.delete(project.dir);
        for (const state of windows.values()) {
          if (state.project?.dir === project.dir) send(state.window.webContents, Channel.projectSetupChanged, null);
        }
      },
    }),
    // ADR 0025: "Chat about this" lists the agents outside the app's terminals and says when they read.
    daemon.subscribe("target.changed", project.dir, {
      onEvent: ({ project: _project, ...change }) => send(contents, Channel.agentsTargetsChanged, change satisfies TargetsChange),
      onResync: () => send(contents, Channel.agentsTargetsChanged, null),
    }),
  ]).catch(() => []); // Daemon unreachable: `timeline.show` fails too and the panel says so.
  state.daemonEvents = subscriptions;
  if (state.project) mediaRoots.revoke(state.project.mediaUrl);
  revokeLive(state);
  state.project = project;
  state.recoveredShoots = [];
  state.window.setTitle(`${project.name} — Frameshell`);
  rebuildMenuSoon();
  void recoverShoots(state, project.dir);
  if (BrowserWindow.getFocusedWindow() === state.window) void syncKindMenu(state);
  void readReview(project.dir).then(() => BrowserWindow.getFocusedWindow() === state.window && syncReviewMenu(state));
  await rememberRecent(project.dir);
  return { status: "opened", project };
}

/** Stop serving every live page issued to the window. */
function revokeLive(state: WindowState): void {
  for (const url of state.live.values()) livePages.revoke(url);
  state.live.clear();
}

/** Window to open a folder in: this one while it shows the welcome screen, else a new one. */
async function openFromWindow(state: WindowState, dir: string): Promise<OpenOutcome> {
  if (!state.project) return openInWindow(state, dir);
  const existing = [...windows.values()].find((other) => other.project?.dir === dir);
  if (existing) existing.window.focus();
  else createWindow(dir);
  return { status: "cancelled" };
}

async function readDismissedSync(): Promise<string[]> {
  try {
    const list: unknown = JSON.parse(await readFile(syncWarningsFile, "utf8"));
    return Array.isArray(list) ? list.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

async function dismissSync(dir: string): Promise<void> {
  const list = [...new Set([...(await readDismissedSync()), dir])];
  await mkdir(dirname(syncWarningsFile), { recursive: true });
  await writeFile(syncWarningsFile, JSON.stringify(list, null, 2));
}

async function readRecent(): Promise<string[]> {
  try {
    const list = JSON.parse(await readFile(recentFile, "utf8")) as unknown;
    return Array.isArray(list) ? list.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

async function rememberRecent(dir: string): Promise<void> {
  const list = [dir, ...(await readRecent()).filter((item) => item !== dir)].slice(0, MAX_RECENT);
  await mkdir(app.getPath("userData"), { recursive: true });
  await writeFile(recentFile, JSON.stringify(list, null, 2));
}

async function forgetRecent(dir: string): Promise<string[]> {
  const list = (await readRecent()).filter((item) => item !== dir);
  await mkdir(app.getPath("userData"), { recursive: true });
  await writeFile(recentFile, JSON.stringify(list, null, 2));
  return list;
}

async function pickFolder(window: BrowserWindow): Promise<string | undefined> {
  const result = await dialog.showOpenDialog(window, {
    title: text.app.dialogs.openFolder,
    properties: ["openDirectory", "createDirectory"],
  });
  return result.canceled ? undefined : result.filePaths[0];
}

async function pickImage(window: BrowserWindow): Promise<string | undefined> {
  const result = await dialog.showOpenDialog(window, {
    title: text.app.dialogs.chooseImage,
    properties: ["openFile"],
    filters: [{ name: text.app.dialogs.images, extensions: [...IMAGE_EXTENSIONS] }],
  });
  return result.canceled ? undefined : result.filePaths[0];
}

/** Size of an image made from a frame, asked in a message box: the offered sizes and the video's own; undefined when cancelled. */
async function pickFrameImageSize(window: BrowserWindow, dir: string): Promise<FrameSize | undefined> {
  const said = text.app.dialogs;
  const config = await projectConfig(dir);
  const own = config.resolution ?? { width: 1920, height: 1080 };
  const choices = frameImageChoices(own);
  const label = { thumbnail: said.thumbnailSize, own: said.videoSize(own.width, own.height), square: said.squareSize, vertical: said.verticalSize };
  const { response } = await dialog.showMessageBox(window, {
    type: "question",
    message: said.imageFromFrame,
    detail: said.imageFromFrameDetail,
    buttons: [...choices.map((choice) => label[choice.kind]), said.cancel],
    defaultId: 0,
    cancelId: choices.length,
    noLink: true,
  });
  return choices[response]?.size;
}

/** Where to save an exported image, starting at `defaultPath`; the format follows the extension chosen. */
async function pickImageExport(window: BrowserWindow, defaultPath: string): Promise<string | undefined> {
  const said = text.app.dialogs;
  const result = await dialog.showSaveDialog(window, {
    title: said.exportImage,
    defaultPath,
    filters: [
      { name: said.png, extensions: ["png"] },
      { name: said.jpeg, extensions: ["jpg", "jpeg"] },
      { name: said.webp, extensions: ["webp"] },
    ],
  });
  return result.canceled ? undefined : result.filePath;
}

/** Where to save an exported video (MP4), starting at `defaultPath`. */
async function pickVideoExport(window: BrowserWindow, defaultPath: string): Promise<string | undefined> {
  const said = text.app.dialogs;
  const result = await dialog.showSaveDialog(window, { title: said.exportVideo, defaultPath, filters: [{ name: said.videoFile, extensions: ["mp4"] }] });
  return result.canceled ? undefined : result.filePath;
}

/** Where to save an editor hand-off file of `kind`, starting at `defaultPath`. */
async function pickHandoffExport(window: BrowserWindow, kind: HandoffKind, defaultPath: string): Promise<string | undefined> {
  const said = text.app.dialogs;
  const [title, name] = kind === "otio" ? [said.exportOtio, said.otioFile] : [said.exportPremiere, said.premiereFile];
  const result = await dialog.showSaveDialog(window, { title, defaultPath, filters: [{ name, extensions: [HANDOFFS[kind].extension] }] });
  return result.canceled ? undefined : result.filePath;
}

async function pickVideos(window: BrowserWindow): Promise<string[]> {
  const result = await dialog.showOpenDialog(window, {
    title: text.app.dialogs.chooseVideos,
    properties: ["openFile", "multiSelections"],
    filters: [
      { name: text.app.dialogs.videos, extensions: [...START_EXTENSIONS] },
      { name: text.app.dialogs.allFiles, extensions: ["*"] },
    ],
  });
  return result.canceled ? [] : result.filePaths;
}

/** Create the project a video plan names, or open it when it already exists (ADR 0013). */
async function createFromVideos(
  state: WindowState,
  request: Pick<VideoProjectPlan, "files" | "parent" | "name">,
  mode: "copy" | "link",
  transcribe: boolean,
  orientation: AudioOrientation = "landscape",
): Promise<OpenOutcome> {
  try {
    // Planned again: the folder may have appeared since the renderer showed the plan.
    const plan = await planVideoProject(request.files, { parent: request.parent, name: request.name });
    let assets: string[] = [];
    if (!plan.existing) {
      // The project takes the first video's size, frame rate and sample rate; the defaults when ffprobe
      // cannot read it, so an odd file never blocks the project. Audio alone has no picture: the chosen frame (ADR 0015).
      // Pictures make an image project the size of the first one (ADR 0017).
      const like = plan.files.find((file) => !isAudioFile(file)) ?? plan.files[0];
      const resolution = plan.audioOnly ? AUDIO_FRAMES[orientation] : undefined;
      const kind = plan.imageOnly ? ({ kind: "image" } as const) : {};
      await daemon
        .request("project.init", { dir: plan.dir, name: plan.name, like, ...kind, ...(resolution && { resolution }) })
        .catch(() => daemon.request("project.init", { dir: plan.dir, name: plan.name, ...kind, ...(resolution && { resolution }) }));
      const { imported } = await daemon.request("asset.import", { cwd: plan.dir, files: plan.files, mode });
      assets = imported.map((item) => item.asset);
      if (plan.imageOnly) await addImageLayers(plan.dir, "main", assets, await imageLayerDeps(plan.dir));
      else await placeOnTimeline(plan.dir, assets);
    }
    const opened = await openFromWindow(state, plan.dir);
    if (transcribe && assets.length > 0 && !plan.imageOnly) {
      const background = plan.audioOnly ? { title: plan.name, size: AUDIO_FRAMES[orientation] } : undefined;
      void setUpTranscription(plan.dir, assets, background);
    } else if (plan.audioOnly && assets.length > 0) {
      // Audio without a transcript gets no background or subtitles: say why the picture stays empty.
      reportSetup(plan.dir, { message: text.app.setup.transcriptionSkippedAudio, detail: null, fraction: null, state: "done" });
    }
    return opened;
  } catch (error) {
    return { status: "error", message: (error as Error).message };
  }
}

/** Files this app exported (videos, images, hand-off files): the ones "Show in folder" may reveal (#738, #749). */
const written = new Set<string>();

/** Folder new ideas go in unless the person picks another: the OS videos folder. */
function ideaParent(parent?: string): string {
  return parent ?? app.getPath("videos");
}

/**
 * Create the empty project of an idea and open it. The first format sets the project's size, the other
 * ones go in with `format.add`, so they are journaled like any format change (ADR 0027, 0036). The brief is
 * kept in the project as {@link BRIEF_FILE} (#752), written by the daemon: it outlives a restart, and the agent reads it.
 */
async function createFromIdea(state: WindowState, raw: IdeaBrief, parent?: string): Promise<OpenOutcome> {
  try {
    const brief = checkIdea(raw, text.welcome);
    const plan = await planIdeaProject({ parent: ideaParent(parent), name: brief.name }, text.welcome.untitledVideo);
    const [primary, ...others] = brief.formats;
    await daemon.request("project.init", { dir: plan.dir, name: plan.name, resolution: formatSize(primary ?? "16x9") });
    for (const id of others) await daemon.request("format.add", { cwd: plan.dir, id });
    await daemon.request("file.write", { path: join(plan.dir, BRIEF_FILE), content: briefMarkdown(brief) });
    return await openFromWindow(state, plan.dir);
  } catch (error) {
    return { status: "error", message: (error as Error).message };
  }
}

/** The `frameshell.json` fields main reads; empty when the file is missing. */
async function projectConfig(dir: string): Promise<{ resolution?: FrameSize; kind?: string }> {
  return JSON.parse(await readFile(join(dir, "frameshell.json"), "utf8").catch(() => "{}")) as { resolution?: FrameSize; kind?: string };
}

/** Menu items of video projects only (ADR 0017): an image project's window disables them. */
const VIDEO_MENU_ITEMS = ["view-transcript", "view-shoot", "view-teleprompter", "image-from-frame", "export-video", ...HANDOFF_KINDS.map((kind) => HANDOFFS[kind].menuId)];

/** Enable the video-only menu items for the project in `state`'s window, the focused one. */
async function syncKindMenu(state: WindowState | undefined): Promise<void> {
  const config = state?.project ? await projectConfig(state.project.dir).catch(() => ({ kind: undefined })) : {};
  const video = config.kind !== "image";
  for (const id of VIDEO_MENU_ITEMS) {
    const item = Menu.getApplicationMenu()?.getMenuItemById(id);
    if (item) item.enabled = video;
  }
}

/** Review mode switch per project root, as the daemon last said; drives the File menu's checkmark. */
const reviewSwitch = new Map<string, boolean>();

/** `proposal.status` of the project at `dir`; remembers its switch for the menu. */
async function readReview(dir: string): Promise<MethodResult<"proposal.status">> {
  const status = await daemon.request("proposal.status", { cwd: dir });
  reviewSwitch.set(status.dir, status.enabled);
  return status;
}

/** Turn review mode on or off for the project at `dir` (as `ui`) and tell every window of it. */
async function setReview(dir: string, enabled: boolean): Promise<void> {
  const set = await daemon.request("review.set", { cwd: dir, enabled });
  reviewSwitch.set(set.dir, set.enabled);
  for (const state of windows.values()) {
    if (state.project?.dir !== dir) continue;
    send(state.window.webContents, Channel.reviewChanged, { enabled: set.enabled } satisfies ReviewEvent);
    if (BrowserWindow.getFocusedWindow() === state.window) syncReviewMenu(state);
  }
}

/** Check the File menu's review item when the focused window's project has review mode on. */
function syncReviewMenu(state: WindowState | undefined): void {
  const item = Menu.getApplicationMenu()?.getMenuItemById("review-mode");
  if (!item) return;
  item.enabled = Boolean(state?.project);
  item.checked = state?.project ? (reviewSwitch.get(state.project.dir) ?? false) : false;
}

/** What {@link addImageLayers} needs, for the project at `dir`: its frame size, and image sizes read from the files' headers. */
async function imageLayerDeps(dir: string): Promise<ImageLayersDeps> {
  const config = await projectConfig(dir);
  return {
    request: (method, params) => daemon.request(method, params),
    alone: (work) => editor.alone(work),
    resolution: config.resolution ?? { width: 1920, height: 1080 },
    // PNG, JPEG, GIF and WebP alike (nativeImage reads PNG and JPEG only); an unreadable one fits the frame.
    imageSize: (asset) => imageFileSize(join(dir, ...asset.split("/"))),
  };
}

/** Frame size of a project made from audio alone (ADR 0015). */
const AUDIO_FRAMES = {
  landscape: { width: 1920, height: 1080 },
  portrait: { width: 1080, height: 1920 },
} as const;

/**
 * Put the videos among `assets` one after another on a new video track of the
 * main timeline, and the audio files on a new audio track (A1, ADR 0015), as
 * one `ui` transaction, so a single undo takes them off. A file that
 * cannot be placed (unreadable, or a picture, which has no length) is skipped; the rest still go in.
 */
async function placeOnTimeline(dir: string, assets: string[]): Promise<void> {
  await editor.alone(async () => {
    await daemon.request("tx.begin", { label: "Place the media", autoCommitAfter: 30 });
    try {
      for (const kind of ["video", "audio"] as const) {
        const group = assets.filter((asset) => !isImageFile(asset) && isAudioFile(asset) === (kind === "audio"));
        if (group.length === 0) continue;
        const name = kind === "video" ? "Video" : "Audio";
        const track = await daemon.request("track.add", { cwd: dir, timeline: "main", kind, name });
        const id = track.changes.added[0];
        if (!id) continue;
        for (const asset of group) await daemon.request("clip.add", { cwd: dir, timeline: "main", track: id, asset }).catch(() => undefined);
      }
    } finally {
      await daemon.request("tx.commit", {}).catch(() => undefined);
    }
  });
}

/** Official transcription plugin a project made from videos gets. */
const TRANSCRIPTION_PLUGIN = officialPluginProviding("transcription-provider", APP_TRANSCRIPTION_PROVIDER)!.name;
/** Model whisper-cpp uses when nobody names one; twin of `DEFAULT_MODEL` in `plugins/whisper-cpp/src/provider.ts`. */
const WHISPER_DEFAULT_MODEL = "large-v3-turbo-q5_0";

/** Install {@link TRANSCRIPTION_PLUGIN} into the project at `dir` unless it is there. */
async function ensureTranscriptionPlugin(dir: string): Promise<void> {
  const { plugins } = await daemon.request("plugin.list", { cwd: dir });
  if (!plugins.some((plugin) => plugin.name === TRANSCRIPTION_PLUGIN)) {
    await daemon.request("plugin.install", { cwd: dir, spec: TRANSCRIPTION_PLUGIN });
  }
}

/** Bytes the photo model (Pick in image projects, ADR 0022) still downloads: MobileSAM's encoder and decoder. */
async function segmentDownload(): Promise<number> {
  let bytes = 0;
  for (const id of SEGMENT_MODELS) {
    const model = await binaries.locateModel(id).catch(() => null);
    if (model && !model.installed) bytes += model.pinned.size;
  }
  return bytes;
}

/** Managed model ids of photo segmentation (`docs/binaries.md` "Photo segmentation"). */
const SEGMENT_MODELS = ["mobilesam-encoder", "mobilesam-decoder"] as const;

/**
 * Bytes a new project still downloads before it transcribes with the built-in provider: `whisper-cli` and the default
 * model, from the machine's global binaries (#742). The project form shows it next to its "Transcribe" box.
 */
async function newProjectTranscriptionDownload(): Promise<number> {
  const tool = await binaries.locate("whisper-cli");
  const toolBytes = tool.installed ? 0 : (tool.pinned?.archives.reduce((total, archive) => total + archive.size, 0) ?? 0);
  const model = await binaries.locateModel(`ggml-${WHISPER_DEFAULT_MODEL}`).catch(() => null);
  return toolBytes + (model && !model.installed ? model.pinned.size : 0);
}

/** Bytes whisper-cpp still downloads in the project at `dir` before it transcribes: `whisper-cli` and its model. */
async function transcriptionDownload(dir: string): Promise<number> {
  const tool = await binaries.locate("whisper-cli", { dir, binaries: await projectBinaries(dir) });
  const toolBytes = tool.installed ? 0 : (tool.pinned?.archives.reduce((total, archive) => total + archive.size, 0) ?? 0);
  const { project } = await daemon.request("model.list", { cwd: dir });
  // A model registered with `model add` is a file already on this machine.
  const model = await binaries.locateModel(`ggml-${project?.effective ?? WHISPER_DEFAULT_MODEL}`).catch(() => null);
  return toolBytes + (model && !model.installed ? model.pinned.size : 0);
}
/** The `transcription.progress` run the status bar shows, by project dir, while it is one the app did not start itself. */
const otherTranscriptions = new Map<string, string>();

/**
 * Show a `transcribe` run of the project at `dir` in its status bar, unless a setup of the app is running there (that
 * setup already shows its own run, with its own words). One run at a time: a second one waits until the first ends.
 */
function showOtherTranscription(dir: string, update: EventParams<"transcription.progress">): void {
  const shown = otherTranscriptions.get(dir);
  if (shown === undefined && setups.get(dir)?.state === "running") return;
  if (shown !== undefined && shown !== update.id) return;
  const said = text.app.setup;
  const name = update.asset.split("/").pop() ?? update.asset;
  if (update.state === "running") {
    otherTranscriptions.set(dir, update.id);
    reportSetup(dir, { message: `${name}: ${describeProgress(update, said.progress)}`, detail: null, fraction: update.fraction ?? null, state: "running" });
    return;
  }
  otherTranscriptions.delete(dir);
  reportSetup(
    dir,
    update.state === "done"
      ? { message: said.transcribed(name), detail: null, fraction: null, state: "done" }
      : { message: said.transcribeFailed(name), detail: update.message, fraction: null, state: "failed" },
  );
}

/** Setup of each project created from videos, by project dir, while it runs and as it ended. */
const setups = new Map<string, ProjectSetup>();

function reportSetup(dir: string, setup: ProjectSetup): void {
  setups.set(dir, setup);
  for (const state of windows.values()) {
    if (state.project?.dir === dir) send(state.window.webContents, Channel.projectSetupChanged, setup);
  }
}

/**
 * Ask in a native box before `transcribe` sends audio to a cloud or paid provider (ADR 0046 decision 10): the ask is the
 * daemon's own. The box says the audio is uploaded, not only the cost, since that is also what the person agrees to.
 * True when the person chose to upload; nothing is remembered, so the next run asks again.
 */
async function confirmTranscription(parent: BrowserWindow | null | undefined, ask: TranscribeAsk): Promise<boolean> {
  const said = text.app.dialogs;
  const sent = ask.remote ? said.transcribeAskUploads(ask.provider) : said.transcribeAskMayLeave(ask.provider);
  const kind = transcribePrice(ask);
  const price =
    kind === "free" ? said.transcribeAskCostFree : kind === "unknown" || ask.cost === null ? said.transcribeAskCostUnknown : said.transcribeAskCostKnown(ask.cost, ask.provider);
  const options: Electron.MessageBoxOptions = {
    type: "warning",
    message: said.transcribeAskTitle(ask.provider, ask.asset, formatLength(ask.seconds)),
    detail: `${ask.changed ? `${said.transcribeAskChanged}\n\n` : ""}${sent} ${price}\n\n${said.transcribeAskNoConsent}`,
    buttons: [said.transcribeUpload, said.cancel],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  };
  const { response } = await (parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options));
  return response === 0;
}

/**
 * Ask in a native box before a new project downloads transcription: the size, and that it runs on this machine. Closing
 * the box skips; nothing is downloaded unless the person chose it.
 */
async function askDownload(parent: BrowserWindow | null | undefined, bytes: number): Promise<DownloadChoice> {
  const said = text.app.dialogs;
  const options: Electron.MessageBoxOptions = {
    type: "question",
    message: said.transcribeDownloadTitle,
    detail: said.transcribeDownloadDetail(downloadSize(bytes)),
    buttons: [said.transcribeDownloadYes, said.transcribeDownloadSkip],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  };
  const { response } = await (parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options));
  return response === 0 ? "transcribe" : "skip";
}

/** `transcribe` of `asset` in project `cwd`, asking the person first when the provider is cloud or paid; null when they declined. */
function transcribeConfirmed(
  cwd: string,
  asset: string,
  parent: BrowserWindow | null | undefined,
  onProgress: (update: Progress) => void,
  onAsk?: () => void,
): Promise<MethodResult<"transcribe"> | null> {
  return runTranscribe(
    (confirmed) =>
      daemon.request("transcribe", { cwd, asset, yes: confirmed !== null, ...(confirmed ? { confirmation: confirmed.confirmation } : {}) }, { onProgress }),
    (ask) => {
      onAsk?.();
      return confirmTranscription(parent, ask);
    },
  );
}

/**
 * Install the transcription plugin into the new project at `dir` and
 * transcribe `assets`, in the background, reporting each step. When
 * transcription still has to be downloaded, the person is asked first and
 * may skip: the project stays as it is, without a transcript. The
 * user created the project, so the plugin is trusted as `plugin.install`
 * trusts it. Fails softly: the project stays usable and the agent can retry.
 * With `background` (a project made from audio), the transcript is followed by
 * the built-in background and subtitles (ADR 0015).
 */
async function setUpTranscription(dir: string, assets: string[], background?: { title: string; size: FrameSize }): Promise<void> {
  const name = (asset: string) => asset.split("/").pop() ?? asset;
  const running = (message: string, fraction: number | null = null) =>
    reportSetup(dir, { message, detail: null, fraction, state: "running" });
  // Said in the user's terms; the daemon's message goes to the tooltip.
  const said = text.app.setup;
  let failure = said.downloadFailed;
  try {
    running(said.starting);
    // The form asked already (its "Transcribe" box, with the download size): one question, never a second box (#742).
    const parent = [...windows.values()].find((state) => state.project?.dir === dir)?.window;
    await ensureTranscriptionPlugin(dir);
    for (const asset of assets) {
      failure = said.transcribeFailed(name(asset));
      running(said.transcribing(name(asset)));
      const done = await transcribeConfirmed(
        dir,
        asset,
        parent,
        (update) => running(`${name(asset)}: ${describeProgress(update, said.progress)}`, update.fraction ?? null),
        () => running(said.waitingForAnswer(name(asset))),
      );
      if (!done) {
        // The person said no to the upload: a soft stop, not a failure. The rest (more assets, the background) waits for them.
        reportSetup(dir, { message: said.transcribeDeclined(name(asset)), detail: null, fraction: null, state: "done" });
        return;
      }
    }
    if (background) {
      failure = said.backgroundFailed;
      running(said.addingBackground);
      await addAudioBackground(dir, background.title, background.size, {
        request: (method, params, options) => daemon.request(method, params, options),
        alone: (work) => editor.alone(work),
        render: renderBackgroundTo,
      });
    }
    reportSetup(dir, { message: said.transcribed(assets.map(name).join(", ")), detail: null, fraction: null, state: "done" });
  } catch (error) {
    reportSetup(dir, { message: failure, detail: (error as Error).message, fraction: null, state: "failed" });
  }
}

/** Focus the window showing project `dir`; else open it in the welcome window; else in a new window. */
function showProject(dir: string): void {
  const existing = [...windows.values()].find((state) => state.project?.dir === dir || state.startDir === dir);
  if (existing) {
    existing.window.focus();
    return;
  }
  const welcome = welcomeWindow();
  if (!welcome) {
    createWindow(dir);
    return;
  }
  // Reloaded: the new page's `project.current` waits for this open, as at a `--project` start.
  welcome.startDir = dir;
  welcome.opening = openInWindow(welcome, dir).catch(() => undefined);
  welcome.window.webContents.reload();
  welcome.window.focus();
}

/** A window on the welcome screen with nothing pending: where what the OS opens goes first. */
function welcomeWindow(): WindowState | undefined {
  return [...windows.values()].find((state) => !state.project && !state.startDir && !state.offered && !state.welcomeStart);
}

/**
 * Show the welcome screen (#740): in a window already on it, else a new one; with `start`, it begins that way of
 * making a project at once (File > New Project from Video…, New Video from an Idea…).
 */
function showWelcome(start: WelcomeStart | null): void {
  const target = welcomeWindow() ?? windows.get(createWindow().webContents.id);
  if (!target) return;
  if (start) {
    target.welcomeStart = start;
    send(target.window.webContents, Channel.projectStartOffered);
  }
  if (target.window.isMinimized()) target.window.restore();
  target.window.focus();
}

/**
 * Open what the OS handed the app: folders as projects; videos as a
 * project made from them, offered on a welcome screen for confirmation, or
 * opened at once when their project exists already (ADR 0013). Other files are ignored.
 */
async function openPaths(paths: string[]): Promise<void> {
  const files: string[] = [];
  for (const path of paths) {
    const info = await stat(path).catch(() => null);
    if (info?.isDirectory()) showProject(path);
    else if (info?.isFile()) files.push(path);
  }
  const { accepted } = await partitionFiles(files, START_EXTENSIONS);
  if (accepted.length === 0) return;
  const plan = await planVideoProject(accepted).catch(() => null);
  if (!plan) return;
  if (plan.existing) {
    showProject(plan.dir);
    return;
  }
  const target = welcomeWindow() ?? windows.get(createWindow().webContents.id);
  if (!target) return;
  target.offered = plan;
  send(target.window.webContents, Channel.projectVideosOffered);
  target.window.focus();
}

const openLater = pathBatcher((paths) => void openPaths(paths), 500);
/** `open-file` paths from before the app was ready: they replace the empty startup window. */
const earlyOpens: string[] = [];
let ready = false;
// macOS: Open with, a drop on the Dock icon, `open -a Frameshell clip.mp4`. May fire before `ready`.
app.on("open-file", (event, path) => {
  event.preventDefault();
  if (ready) openLater(path);
  else earlyOpens.push(path);
});
app.on("second-instance", (_event, argv, workingDirectory) => {
  const paths = launchPaths(argv, 1, workingDirectory);
  if (paths.length > 0) {
    // Explorer starts one process per file of a multi-file "Edit with Frameshell": gather them into one project.
    for (const path of paths) openLater(path);
    return;
  }
  const [any] = windows.values();
  if (any) any.window.focus();
  else createWindow();
});

function stateOf(sender: WebContents): WindowState {
  const state = windows.get(sender.id) ?? panelOwners.get(sender.id);
  if (!state) throw new Error("IPC from an unknown window");
  return state;
}

/** The window's project, once its startup open settled: the page loads, and may ask, before a cold daemon answers. */
async function requireProject(state: WindowState): Promise<{ project: ProjectView; files: ProjectFiles }> {
  await state.opening;
  if (!state.project || !state.files) throw new Error("No project is open in this window");
  return { project: state.project, files: state.files };
}

/** Run `work`, turning a throw into `{ ok: false, error }` for the renderer. */
async function outcome<T>(work: () => Promise<T>): Promise<Outcome<T>> {
  try {
    return { ok: true, value: await work() };
  } catch (error) {
    return { ok: false, error: (error as Error).message ?? String(error) };
  }
}

/** A speech provider as the person reads it: the official plugin's title when one provides it, else its id. */
function speechProviderName(id: string): string {
  const official = officialPluginProviding("speech-provider", id);
  return (official && text.plugins.about[official.name]?.title) || id;
}

/**
 * Voiceover in the app (ADR 0034 decisions 20 and 22): generate with progress and Cancel, the misread check only where it
 * needs no download nobody agreed to, and place the takes on the main timeline. The renderer shows it all; the cost
 * of a paid provider is asked here in a native box, and `yes` goes to the daemon only after the person confirms it.
 */
function registerVoiceoverIpc(): void {
  const dirOf = async (sender: WebContents) => (await requireProject(stateOf(sender))).project.dir;
  ipcMain.handle(Channel.voiceoverVerifyPlan, (event) =>
    outcome(async () => {
      const dir = await dirOf(event.sender);
      const { project } = await daemon.request("model.list", { cwd: dir });
      const provider = project?.provider ?? APP_TRANSCRIPTION_PROVIDER;
      const { plugins } = await daemon.request("plugin.list", { cwd: dir });
      const pluginInstalled = plugins.some((plugin) => plugin.name === TRANSCRIPTION_PLUGIN);
      const bytes = provider === APP_TRANSCRIPTION_PROVIDER && pluginInstalled ? await transcriptionDownload(dir) : 0;
      return verifyPlanOf({ provider, pluginInstalled, bytes });
    }),
  );
  ipcMain.handle(Channel.voiceoverGenerate, (event, path: string, verify: boolean, provider: unknown) =>
    outcome(async (): Promise<VoiceoverRun> => {
      const dir = await dirOf(event.sender);
      const said = text.app.dialogs;
      const parent = BrowserWindow.fromWebContents(event.sender);
      const box = (options: Electron.MessageBoxOptions) => (parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options));
      try {
        const result = await runVoiceover(
          (confirmed) =>
            daemon.request(
              "voiceover.generate",
              {
                cwd: dir,
                script: path,
                yes: confirmed !== null,
                ...(confirmed ? { confirmation: confirmed.confirmation } : {}),
                verify,
                ...(typeof provider === "string" && provider !== "" ? { provider } : {}),
              },
              { onProgress: (update) => send(event.sender, Channel.voiceoverProgress, progressOf(update)) },
            ),
          async (ask) => {
            send(event.sender, Channel.voiceoverProgress, { stage: "confirm", line: null, fraction: null, place: null } satisfies VoiceoverProgress);
            const { response } = await box({
              type: "warning",
              message: said.voiceoverCostTitle(speechProviderName(ask.provider), ask.lines),
              detail: `${ask.changed ? `${said.voiceoverCostChanged}\n\n` : ""}${ask.cost === null ? said.voiceoverCostUnknown : said.voiceoverCostKnown(ask.cost)}`,
              buttons: [said.voiceoverGenerate, said.cancel],
              defaultId: 1,
              cancelId: 1,
              noLink: true,
            });
            return response === 0;
          },
        );
        return result ? { status: "done", result } : { status: "declined" };
      } catch (error) {
        const stopped = canceledRun(error);
        if (stopped) return { status: "canceled", kept: stopped.kept };
        const voice = missingVoice(error);
        if (voice) return { status: "no-voice", missing: voice.missing, available: voice.available.map((id) => ({ id, name: speechProviderName(id) })) };
        throw error;
      }
    }),
  );
  ipcMain.handle(Channel.voiceoverCancel, (event) => outcome(async () => (await daemon.request("voiceover.cancel", { cwd: await dirOf(event.sender) })).canceled));
  ipcMain.handle(Channel.voiceoverMarkers, (event) =>
    outcome(async () => {
      const view = await daemon.request("timeline.show", { cwd: await dirOf(event.sender), timeline: "main" }).catch(() => null);
      return (view?.markers ?? []).map((marker) => marker.label);
    }),
  );
  ipcMain.handle(Channel.voiceoverPlace, (event, path: string, start: string, replace: boolean) =>
    outcome(async () => {
      const at = startOf(start);
      try {
        const result = await daemon.request("voiceover.place", { cwd: await dirOf(event.sender), timeline: "main", script: path, ...(at !== undefined ? { start: at } : {}), replace });
        return { status: "placed", result } satisfies VoiceoverPlaceRun;
      } catch (error) {
        const reason = placeRefusal(error);
        if (reason.kind === "other") throw error;
        return { status: "refused", reason } satisfies VoiceoverPlaceRun;
      }
    }),
  );
}

/** The transcript view's model picker: thin daemon requests for the window's project, plus the file dialog. */
function registerModelIpc(): void {
  const dirOf = async (sender: WebContents) => (await requireProject(stateOf(sender))).project.dir;
  ipcMain.handle(Channel.modelsList, (event) => outcome(async () => daemon.request("model.list", { cwd: await dirOf(event.sender) })));
  // The transcript view's Transcribe button: whisper.cpp asks before its first download (as a new project does, #756),
  // a cloud or paid provider asks before uploading, both in a native box.
  ipcMain.handle(Channel.transcribeRun, (event, asset: string) =>
    outcome(async (): Promise<TranscribeRun> => {
      const cwd = await dirOf(event.sender);
      const parent = BrowserWindow.fromWebContents(event.sender);
      const { project } = await daemon.request("model.list", { cwd });
      if ((project?.provider ?? APP_TRANSCRIPTION_PROVIDER) === APP_TRANSCRIPTION_PROVIDER) {
        const choice = await chooseDownload(await transcriptionDownload(cwd), (bytes) => askDownload(parent, bytes));
        if (choice === "skip") return { status: "declined" };
        await ensureTranscriptionPlugin(cwd);
      }
      const done = await transcribeConfirmed(cwd, asset, parent, (update) =>
        send(event.sender, Channel.transcribeProgress, { asset, message: describeProgress(update, text.app.setup.progress), fraction: update.fraction ?? null } satisfies TranscribeProgress),
      );
      return done ? { status: "done" } : { status: "declined" };
    }),
  );
  ipcMain.handle(Channel.modelsUse, (event, model: string | null) =>
    outcome(async () => daemon.request("transcription.set", { cwd: await dirOf(event.sender), model })),
  );
  ipcMain.handle(Channel.modelsPickFile, async (event) => {
    const result = await dialog.showOpenDialog(stateOf(event.sender).window, {
      title: text.models.chooseFile,
      // Every file stays pickable: whisper.cpp models often end in `.bin`; the daemon reads the format from the bytes.
      filters: [{ name: text.models.fileFilter, extensions: ["bin", "gguf", "onnx", "ggml"] }, { name: "*", extensions: ["*"] }],
      properties: ["openFile"],
    });
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });
  ipcMain.handle(Channel.modelsAdd, (_event, id: string, file: string, options: Record<string, string>) =>
    outcome(async () => daemon.request("model.add", { id, file, options })),
  );
}

/**
 * The Plugins view: the official catalog of the window's project, install and remove, the trust decision, and this
 * machine's managed downloads. Removals ask in a native box first; only official plugins install from here.
 */
function registerPluginsIpc(): void {
  const dirOf = async (sender: WebContents) => (await requireProject(stateOf(sender))).project.dir;
  const confirm = async (sender: WebContents, message: string, detail: string) => {
    const parent = BrowserWindow.fromWebContents(sender);
    const said = text.plugins.confirm;
    const options: Electron.MessageBoxOptions = { type: "warning", message, detail, buttons: [said.remove, said.cancel], defaultId: 1, cancelId: 1, noLink: true };
    const { response } = await (parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options));
    return response === 0;
  };
  ipcMain.handle(Channel.pluginsRead, (event) =>
    outcome(async (): Promise<PluginsView> => {
      const cwd = await dirOf(event.sender);
      const catalog = await daemon.request("plugin.catalog", { cwd });
      if (catalog.trust === "not-required") return { catalog, declared: [] };
      const { plugins } = await daemon.request("plugin.list", { cwd });
      return { catalog, declared: plugins };
    }),
  );
  ipcMain.handle(Channel.pluginsInstall, (event, name: string) =>
    outcome(async () => {
      if (!officialPlugin(name)) throw new Error(`${name} is not an official plugin: install it from a terminal.`);
      return daemon.request("plugin.install", { cwd: await dirOf(event.sender), spec: name });
    }),
  );
  ipcMain.handle(Channel.pluginsRemove, (event, name: string) =>
    outcome(async () => {
      const cwd = await dirOf(event.sender);
      const title = text.plugins.about[name]?.title ?? name;
      if (!(await confirm(event.sender, text.plugins.confirm.removePlugin(title), text.plugins.confirm.removePluginDetail))) return false;
      await daemon.request("plugin.remove", { cwd, name });
      return true;
    }),
  );
  ipcMain.handle(Channel.pluginsTrust, (event, decision: "trust" | "deny") =>
    outcome(async () => daemon.request("project.trust", { cwd: await dirOf(event.sender), decision: decision === "trust" ? "trust" : "deny" })),
  );
  ipcMain.handle(Channel.pluginsDownloads, (event) =>
    outcome(async (): Promise<MachineDownloads> => {
      const { dataDir, downloads, binaries } = await daemon.request("doctor", { cwd: await dirOf(event.sender) });
      return { dataDir, downloads, binaries };
    }),
  );
  ipcMain.handle(Channel.pluginsKeyState, () => outcome(() => openAiKey.state()));
  ipcMain.handle(Channel.pluginsSaveKey, (_event, key: unknown) =>
    outcome(async () => {
      if (typeof key !== "string") throw new Error(text.plugins.key.empty);
      await openAiKey.save(key);
      const saved = await openAiKey.read();
      if (saved !== null) await daemon.request("credentials.provide", { name: "OPENAI_API_KEY", value: saved });
      return openAiKey.state();
    }),
  );
  ipcMain.handle(Channel.pluginsRemoveKey, () =>
    outcome(async () => {
      await openAiKey.remove();
      await daemon.request("credentials.provide", { name: "OPENAI_API_KEY", value: null });
      return openAiKey.state();
    }),
  );
  ipcMain.handle(Channel.pluginsRemoveDownload, (event, name: string, bytes: number) =>
    outcome(async () => {
      if (!(await confirm(event.sender, text.plugins.confirm.removeDownload(name, sizeText(bytes)), text.plugins.confirm.removeDownloadDetail))) return null;
      return daemon.request("binaries.remove", { name });
    }),
  );
}

/** The People panel's calls (ADR 0020): thin daemon requests for the window's project, made by the app (no `by`). */
function registerPeopleIpc(): void {
  const dirOf = async (sender: WebContents) => (await requireProject(stateOf(sender))).project.dir;
  ipcMain.handle(Channel.peopleList, (event) => outcome(async () => daemon.request("people.list", { cwd: await dirOf(event.sender) })));
  ipcMain.handle(Channel.peopleAdd, (event, name: string) =>
    outcome(async () => daemon.request("people.add", { cwd: await dirOf(event.sender), name })),
  );
  ipcMain.handle(Channel.peopleRename, (event, person: string, name: string) =>
    outcome(async () => daemon.request("people.rename", { cwd: await dirOf(event.sender), person, name })),
  );
  ipcMain.handle(Channel.peopleRemove, (event, person: string) =>
    outcome(async () => daemon.request("people.remove", { cwd: await dirOf(event.sender), person })),
  );
  ipcMain.handle(Channel.peopleLink, (event, person: string, target: PersonTarget) =>
    outcome(async () => daemon.request("people.link", { cwd: await dirOf(event.sender), person, ...target })),
  );
  ipcMain.handle(Channel.peopleUnlink, (event, person: string, target: PersonTarget) =>
    outcome(async () => daemon.request("people.unlink", { cwd: await dirOf(event.sender), person, ...target })),
  );
  ipcMain.handle(Channel.peopleScan, (event) => outcome(async () => daemon.request("people.scan", { cwd: await dirOf(event.sender) })));
  // The app downloads the voice model only when the person asks for it (`download`), with progress.
  ipcMain.handle(Channel.peopleSuggest, (event, download: boolean) =>
    outcome(async () =>
      daemon.request(
        "people.suggest",
        { cwd: await dirOf(event.sender), download },
        download ? { onProgress: modelProgressTo(event.sender, Channel.peopleSuggestProgress) } : {},
      ),
    ),
  );
  ipcMain.handle(Channel.peopleConfirm, (event, suggestions: string[], options: { reject?: boolean; person?: string }) =>
    outcome(async () =>
      daemon.request("people.confirm", {
        cwd: await dirOf(event.sender),
        suggestions,
        reject: options.reject === true,
        ...(options.person ? { person: options.person } : {}),
      }),
    ),
  );
  ipcMain.handle(Channel.peopleRanges, (event, person: string, kind: "speaks" | "onscreen") =>
    outcome(async () => daemon.request("people.ranges", { cwd: await dirOf(event.sender), person, kind, timeline: "main" })),
  );
}

/** Appends recorded chunks of every window's shoot session. */
const shootChunks = new ChunkWriter();
/** Sessions recording now, `<project root>\0<id>`: crash recovery leaves them alone. */
const activeShoots = new Set<string>();

/** {@link finishSession}'s app side for the project rooted at `root`. */
function shootDeps(root: string) {
  return {
    request: daemon.request.bind(daemon) as DaemonLink["request"],
    alone: <T>(work: () => Promise<T>) => editor.alone(work),
    remux: ffmpegRemux(async () => binaries.ensure("ffmpeg", { dir: root, binaries: await projectBinaries(root) })),
  };
}

/** Keep the project window and its panel windows out of screen captures while it records (ADR 0024 decision 7). */
/** The global End shortcut, held while a window records (#744). */
const shootShortcut = createShootShortcut(globalShortcut);

function protectShoot(state: WindowState, on: boolean): void {
  for (const window of [state.window, ...state.panels.keys()]) if (!window.isDestroyed()) window.setContentProtection(on);
}

/** The window's recording ended without an End (reload, crash, close): finish it as a crash recovery would. */
function abandonShoot(state: WindowState): void {
  const shoot = state.shoot;
  if (!shoot) return;
  state.shoot = null;
  protectShoot(state, false);
  shootShortcut.release(state);
  void savePointer(shoot)
    .then(() => shootChunks.flushed())
    .then(() => finishSession(shoot.root, shoot.session.id, true, shootDeps(shoot.root)))
    .then((finish) => {
      if (state.project?.dir !== shoot.root) return;
      state.recoveredShoots.push(finish);
      send(state.window.webContents, Channel.shootRecoveredChanged, finish);
    })
    .catch(() => undefined) // The state file stays: the next open retries.
    .finally(() => activeShoots.delete(`${shoot.root}\0${shoot.session.id}`));
}

/** Finish the project's sessions a crash left unfinished (ADR 0024 decision 3), one at a time; failures retry next open. */
async function recoverShoots(state: WindowState, root: string): Promise<void> {
  for (const id of await unfinishedSessions(root)) {
    const key = `${root}\0${id}`;
    if (activeShoots.has(key) || !(await recoverable(root, id))) continue;
    activeShoots.add(key);
    try {
      const finish = await finishSession(root, id, true, shootDeps(root));
      if (state.project?.dir !== root) continue;
      state.recoveredShoots.push(finish);
      send(state.window.webContents, Channel.shootRecoveredChanged, finish);
    } catch {
      // Daemon unreachable or a file locked: the state file stays for the next open.
    } finally {
      activeShoots.delete(key);
    }
  }
}

/** Screen-clock start (wall-clock ms) of each pointer recorder's screen file. */
const pointerStarts = new WeakMap<PointerRecorder, number>();

/** Bounds of the display `displayId` names (`desktopCapturer` `display_id`); the only display when the id is empty. */
function capturedBounds(displayId: string | null): Electron.Rectangle | null {
  if (displayId === null) return null;
  const displays = screen.getAllDisplays();
  const found = displays.find((display) => String(display.id) === displayId) ?? (displayId === "" && displays.length === 1 ? displays[0] : undefined);
  return found?.bounds ?? null;
}

/** Stop the session's pointer recorder and write its track next to the screen file; a failure only loses the track. */
async function savePointer(shoot: { root: string; session: SessionState; pointer?: PointerRecorder }): Promise<void> {
  const recorder = shoot.pointer;
  const screenSource = shoot.session.sources.find((source) => source.role === "screen");
  const start = recorder ? pointerStarts.get(recorder) : undefined;
  if (!recorder || !screenSource || start === undefined) return;
  recorder.stop();
  await writePointerTrack(shoot.root, sessionFolder(shoot.session.id), screenSource.file, pointerTrack(recorder.readings, start, recorder.bounds)).catch(() => undefined);
}

/** The window's recording session `id`; throws for any other id, so the renderer can only write its own files. */
function shootOf(state: WindowState, id: unknown): NonNullable<WindowState["shoot"]> {
  if (!isSessionId(id) || state.shoot?.session.id !== id) throw new Error("No such shoot session is recording in this window.");
  return state.shoot;
}

/** macOS windows the last Shoot list offered beyond `desktopCapturer` (`offDesktopWindows`), by id: their names. */
const offDesktopOffered = new Map<string, string>();

/**
 * `getDisplayMedia` of a project window: only what its Shoot view picked just before (`shoot.pickScreen`), else
 * refused. The stand-in captures the asking page itself.
 */
async function answerDisplayMedia(
  request: Electron.DisplayMediaRequestHandlerHandlerRequest,
  callback: (streams: Electron.Streams) => void,
): Promise<void> {
  const contents = request.frame ? webContents.fromFrame(request.frame) : undefined;
  const state = contents ? (windows.get(contents.id) ?? panelOwners.get(contents.id)) : undefined;
  const pick = state?.pickedScreen ?? null;
  if (state) {
    state.pickedScreen = null;
    state.capturedDisplay = null;
  }
  if (!pick || !request.frame) return callback({});
  if (SHOOT_STAND_IN) return callback({ video: request.frame });
  try {
    const sources = await desktopCapturer.getSources({ types: ["screen", "window"], thumbnailSize: { width: 0, height: 0 } });
    const listed = pick.id ? sources.find((candidate) => candidate.id === pick.id) : sources.find((candidate) => candidate.id.startsWith("screen:"));
    // Chromium captures a window on another Space by its id alone; desktopCapturer just does not list it.
    const awayName = pick.id ? offDesktopOffered.get(pick.id) : undefined;
    const away = pick.id && awayName !== undefined ? { id: pick.id, name: awayName } : undefined;
    const source = listed ?? away;
    if (!source) return callback({});
    // Only a whole screen gets a pointer track: a window moves under the pointer (ADR 0049).
    if (state && listed?.id.startsWith("screen:")) state.capturedDisplay = listed.display_id;
    callback(pick.systemAudio ? { video: source, audio: "loopback" } : { video: source });
  } catch {
    callback({});
  }
}

/** The Shoot view's calls (ADR 0024): sources, session files appended here, the group made through the daemon. */
/** Project whose `binaries` overrides and transcription language the live recognizer follows: the last to warm it. */
let liveProject: string | null = null;
/** The teleprompter's live recognizer (ADR 0024 decision 5); one whisper-server for the app. */
const live: LiveSource = SHOOT_STAND_IN
  ? standInLive()
  : new LiveRecognizer({
      server: async (progress) =>
        binaries.ensure("whisper-server", liveProject ? { dir: liveProject, binaries: await projectBinaries(liveProject) } : undefined, {
          onProgress: (report) => progress(report.fraction ?? null),
        }),
      model: (id, progress) => binaries.ensureModel(id, { onProgress: (report) => progress(report.fraction ?? null) }),
      missing: async (id) => {
        const server = await binaries.locate("whisper-server", liveProject ? { dir: liveProject, binaries: await projectBinaries(liveProject) } : undefined);
        const model = await binaries.locateModel(id);
        const serverBytes = server.installed ? 0 : (server.pinned?.archives.reduce((total, archive) => total + archive.size, 0) ?? 0);
        return serverBytes + (model.installed ? 0 : model.pinned.size);
      },
      choiceFile: join(resolveAppDirs(process.env).dataDir, "shoot", "live-model.json"),
    });

function registerLiveIpc(): void {
  // The windows that warmed it: a project window, whose renderer also draws its detached teleprompter.
  const watchers = new Set<WebContents>();
  live.onStatus((status) => {
    for (const contents of watchers) if (!contents.isDestroyed()) send(contents, Channel.shootLiveStatus, status);
  });
  live.onHeard((heard) => {
    for (const contents of watchers) if (!contents.isDestroyed()) send(contents, Channel.shootLiveHeard, heard);
  });
  ipcMain.handle(Channel.shootLiveWarm, async (event, install: unknown) => {
    if (!watchers.has(event.sender)) {
      watchers.add(event.sender);
      event.sender.once("destroyed", () => watchers.delete(event.sender));
    }
    try {
      const { project } = await requireProject(stateOf(event.sender));
      liveProject = project.dir;
      return await live.warm(await transcriptionLanguage(project.dir), install === true);
    } catch (error) {
      return { state: "unavailable", model: null, detail: (error as Error).message, progress: null };
    }
  });
  ipcMain.on(Channel.shootLiveAudio, (_event, samples: unknown) => {
    if (!ArrayBuffer.isView(samples)) return;
    live.audio(new Int16Array(samples.buffer.slice(samples.byteOffset, samples.byteOffset + (samples.byteLength & ~1))));
  });
  ipcMain.on(Channel.shootLiveReset, () => live.reset());
  app.on("will-quit", () => live.dispose());
}

/** `transcription.language` of the project's `frameshell.json`; `auto` (whisper detects it) without one. */
async function transcriptionLanguage(dir: string): Promise<string> {
  try {
    const config = JSON.parse(await readFile(join(dir, "frameshell.json"), "utf8")) as { transcription?: { language?: unknown } };
    const language = config.transcription?.language;
    return typeof language === "string" && /^[a-z]{2,3}$/i.test(language) ? language.toLowerCase() : "auto";
  } catch {
    return "auto";
  }
}

function registerShootIpc(): void {
  ipcMain.handle(Channel.shootSupport, () =>
    outcome(async () => ({
      systemAudio: systemAudioSupport(process.platform, process.getSystemVersion()),
      contentProtection: contentProtectionSupport(process.platform),
    })),
  );
  ipcMain.handle(Channel.shootScreens, () =>
    outcome(async () => {
      if (SHOOT_STAND_IN) return [{ id: "stand-in", name: "Stand-in screen", kind: "screen" as const, thumbnail: "" }];
      const own = new Set(BrowserWindow.getAllWindows().map((window) => window.getMediaSourceId()));
      const [sources, all] = await Promise.all([
        desktopCapturer.getSources({ types: ["screen", "window"], thumbnailSize: { width: 320, height: 180 } }),
        macWindowList(),
      ]);
      const offered = screenSources(sources, own, offDesktopWindows(all, process.pid));
      offDesktopOffered.clear();
      for (const source of offered) if (source.offDesktop) offDesktopOffered.set(source.id, source.name);
      return offered;
    }),
  );
  ipcMain.handle(Channel.shootPickScreen, (event, id: unknown, systemAudio: unknown) =>
    outcome(async () => {
      stateOf(event.sender).pickedScreen = { id: typeof id === "string" ? id : null, systemAudio: systemAudio === true };
    }),
  );
  ipcMain.handle(Channel.shootBegin, (event, sources: ShootSourceSpec[]) =>
    outcome(async () => {
      const state = stateOf(event.sender);
      const { project } = await requireProject(state);
      if (state.shoot) throw new Error("A shoot is already recording in this window.");
      const specs = (Array.isArray(sources) ? sources : []).flatMap((spec) =>
        SHOOT_ROLES.includes(spec?.role) && typeof spec.mime === "string" && typeof spec.label === "string"
          ? [{ role: spec.role, mime: spec.mime, label: spec.label.slice(0, 120) || spec.role }]
          : [],
      );
      const created = await beginSession(project.dir, specs);
      state.shoot = { root: project.dir, session: created };
      activeShoots.add(`${project.dir}\0${created.id}`);
      protectShoot(state, true);
      return created.id;
    }),
  );
  ipcMain.handle(Channel.shootStarted, (event, id: unknown, starts: Partial<Record<ShootRole, number>>, origin: unknown) =>
    outcome(async () => {
      const state = stateOf(event.sender);
      const shoot = shootOf(state, id);
      await markStarted(shoot.root, shoot.session.id, starts ?? {});
      for (const source of shoot.session.sources) {
        const start = starts?.[source.role];
        if (typeof start === "number" && Number.isFinite(start)) source.start = start;
      }
      const bounds = capturedBounds(stateOf(event.sender).capturedDisplay);
      if (bounds && typeof origin === "number" && Number.isFinite(origin) && typeof starts?.screen === "number" && !shoot.pointer) {
        shoot.pointer = new PointerRecorder(bounds, () => screen.getCursorScreenPoint(), () => performance.timeOrigin + performance.now());
        pointerStarts.set(shoot.pointer, origin + starts.screen);
      }
      // Ends the session from any app, even with Frameshell's windows hidden from captures.
      return shootShortcut.hold(state, () => {
        if (!state.window.isDestroyed()) send(state.window.webContents, Channel.shootEndRequested);
      });
    }),
  );
  ipcMain.handle(Channel.shootChunk, (event, id: unknown, role: ShootRole, data: Uint8Array) =>
    outcome(async () => {
      const shoot = shootOf(stateOf(event.sender), id);
      if (!(data instanceof Uint8Array)) throw new Error("A chunk is bytes.");
      await shootChunks.append(shoot.root, shoot.session, role, data);
    }),
  );
  ipcMain.handle(Channel.shootEnd, (event, id: unknown) =>
    outcome(async () => {
      const state = stateOf(event.sender);
      const shoot = shootOf(state, id);
      state.shoot = null;
      protectShoot(state, false);
      shootShortcut.release(state);
      try {
        await savePointer(shoot);
        await shootChunks.flushed();
        return await finishSession(shoot.root, shoot.session.id, false, shootDeps(shoot.root));
      } finally {
        activeShoots.delete(`${shoot.root}\0${shoot.session.id}`);
      }
    }),
  );
  ipcMain.handle(Channel.shootRecovered, (event) => outcome(async () => [...stateOf(event.sender).recoveredShoots]));
  ipcMain.handle(Channel.shootCut, (event, id: unknown, take: { script: string; scene: string; start: number; end: number; recordedAt: string }) =>
    outcome(async () => {
      const shoot = shootOf(stateOf(event.sender), id);
      await markScript(shoot.root, shoot.session.id, take.script);
      shoot.session.script = take.script;
      const result = await daemon.request("shoot.session.cut", {
        cwd: shoot.root,
        script: take.script,
        scene: take.scene,
        session: shoot.session.id,
        start: take.start,
        end: take.end,
        sounds: sessionSounds(shoot.session),
        recordedAt: take.recordedAt,
      });
      return result.take.id;
    }),
  );
  const dirOf = async (sender: WebContents) => (await requireProject(stateOf(sender))).project.dir;
  ipcMain.handle(Channel.shootCheck, (event, script: string) => outcome(async () => daemon.request("script.check", { cwd: await dirOf(event.sender), file: script })));
  ipcMain.handle(Channel.shootStatus, (event, script: string) => outcome(async () => daemon.request("shoot.status", { cwd: await dirOf(event.sender), script })));
  ipcMain.handle(Channel.shootTranscriptionDownload, (event) => outcome(async () => transcriptionDownload(await dirOf(event.sender))));
  ipcMain.handle(Channel.shootInstallTranscription, (event) => outcome(async () => ensureTranscriptionPlugin(await dirOf(event.sender))));
  ipcMain.handle(Channel.shootAccept, (event, script: string, take: string, options: { deviations?: string[]; undo?: boolean }) =>
    outcome(async () =>
      daemon.request("shoot.accept", {
        cwd: await dirOf(event.sender),
        script,
        take,
        ...(options?.deviations ? { deviations: options.deviations } : {}),
        undo: options?.undo === true,
      }),
    ),
  );
  ipcMain.handle(Channel.shootDiscard, (event, script: string, take: string, restore: boolean) =>
    outcome(async () => daemon.request("shoot.discard", { cwd: await dirOf(event.sender), script, take, restore })),
  );
  ipcMain.handle(Channel.shootChoose, (event, script: string, scene: string, take: string | null) =>
    outcome(async () => daemon.request("shoot.choose", { cwd: await dirOf(event.sender), script, scene, take })),
  );
  ipcMain.handle(Channel.shootAssemble, (event, script: string) =>
    outcome(async () => editor.alone(async () => daemon.request("shoot.assemble", { cwd: await dirOf(event.sender), script }))),
  );
  ipcMain.handle(Channel.shootGallery, (event, finish: ShootFinish) =>
    outcome(async () => {
      const cwd = await dirOf(event.sender);
      if (!finish?.group || !finish.timeline || !finish.screen) throw new Error("This shoot has no screen angle in a multicam group.");
      const { timeline, group, screen, system } = finish;
      const shown = await daemon.request("timeline.show", { cwd, timeline });
      const mic = shown.groups?.find((candidate) => candidate.id === group)?.mics?.find((candidate) => candidate.asset === system)?.id;
      return editor.alone(() => daemon.request("multicam.gallery", { cwd, timeline, asset: screen, group, ...(mic ? { mic } : {}) }));
    }),
  );
  ipcMain.handle(Channel.shootSpeakers, (event, asset: string) =>
    outcome(async () => {
      const cwd = await dirOf(event.sender);
      try {
        return await daemon.request("transcribe.speakers", { cwd, asset });
      } catch (error) {
        // No transcript yet (a session without takes) or a stale one: transcribe, then find the speakers.
        const reason = error instanceof RpcError && error.code === ErrorCode.InvalidOperation ? (error.data as { reason?: string } | undefined)?.reason : undefined;
        if (reason !== "no transcript" && reason !== "stale transcript") throw error;
        const done = await transcribeConfirmed(cwd, asset, BrowserWindow.fromWebContents(event.sender), () => undefined);
        if (!done) throw new Error(text.app.dialogs.transcribeNotStarted, { cause: error });
        return daemon.request("transcribe.speakers", { cwd, asset });
      }
    }),
  );
}

function registerIpc(): void {
  ipcMain.on(Channel.lang, (event) => (event.returnValue = uiLanguage(languageChoice, app.getLocale())));
  ipcMain.handle(Channel.agentsDetect, () => findAgents());
  ipcMain.handle(Channel.agentsInstallCli, () => cliCommand(installCli));
  ipcMain.handle(Channel.agentsApps, () => aiApps(aiAppsAt));
  ipcMain.handle(Channel.agentsConnect, (_event, id: unknown) => {
    if (!isAiAppId(id)) throw new Error(`not an AI app: ${String(id)}`);
    return changeAiApp(id, true, aiAppsAt);
  });
  ipcMain.handle(Channel.agentsDisconnect, (_event, id: unknown) => {
    if (!isAiAppId(id)) throw new Error(`not an AI app: ${String(id)}`);
    return changeAiApp(id, false, aiAppsAt);
  });
  ipcMain.handle(Channel.agentsShowFile, async (_event, id: unknown, file: unknown) => {
    if (!isAiAppId(id)) throw new Error(`not an AI app: ${String(id)}`);
    // Only a settings file the app's own status names: the renderer never picks a path to reveal.
    const status = await aiAppStatus(id, aiAppsAt);
    if (typeof file === "string" && status.files.includes(file)) shell.showItemInFolder(file);
  });
  ipcMain.handle(Channel.agentsOpenApp, (_event, id: unknown, phrase: unknown) => {
    if (!isDesktopAppId(id)) throw new Error(`not a desktop AI app: ${String(id)}`);
    return openDesktopApp(id, typeof phrase === "string" ? phrase : "", {
      platform: process.platform,
      launch: appLauncher,
      copy: (text) => clipboard.writeText(text),
    });
  });
  ipcMain.handle(Channel.agentsTargets, (event) =>
    outcome(async () => (await daemon.request("target.list", { cwd: (await requireProject(stateOf(event.sender))).project.dir })).targets),
  );
  ipcMain.handle(Channel.agentsSend, (event, id: string, lines: string[]) =>
    outcome(async () => daemon.request("inbox.put", { cwd: (await requireProject(stateOf(event.sender))).project.dir, target: id, lines })),
  );
  ipcMain.handle(Channel.projectCurrent, async (event) => {
    const state = stateOf(event.sender);
    await state.opening;
    return state.project;
  });
  ipcMain.handle(Channel.projectRecent, () => readRecent());
  ipcMain.handle(Channel.projectForgetRecent, (_event, dir: string) => forgetRecent(dir));
  ipcMain.handle(Channel.projectRevealRecent, async (_event, dir: string) => {
    // Only folders main put in the list: the renderer cannot point the file manager anywhere else.
    if ((await readRecent()).includes(dir)) shell.showItemInFolder(dir);
  });
  ipcMain.handle(Channel.projectDismissSync, async (event) => {
    const state = stateOf(event.sender);
    const { project } = await requireProject(state);
    await dismissSync(project.dir);
    state.project = { ...project, synced: null };
  });
  ipcMain.handle(Channel.projectOpen, (event, dir: string) => openFromWindow(stateOf(event.sender), dir));
  ipcMain.handle(Channel.projectOpenFolder, async (event): Promise<OpenOutcome> => {
    const state = stateOf(event.sender);
    const dir = await pickFolder(state.window);
    return dir ? openFromWindow(state, dir) : { status: "cancelled" };
  });
  ipcMain.handle(Channel.projectInit, async (event, dir: string): Promise<OpenOutcome> => {
    try {
      await daemon.request("project.init", { dir });
    } catch (error) {
      return { status: "error", message: (error as Error).message };
    }
    return openFromWindow(stateOf(event.sender), dir);
  });

  ipcMain.handle(Channel.projectTranscriptionDownload, () => outcome(newProjectTranscriptionDownload));
  ipcMain.handle(Channel.projectTakeStart, (event) => {
    const state = stateOf(event.sender);
    const start = state.welcomeStart;
    state.welcomeStart = null;
    return start;
  });
  ipcMain.handle(Channel.projectTakeOffered, (event) => {
    const state = stateOf(event.sender);
    const plan = state.offered;
    state.offered = null;
    return plan;
  });
  ipcMain.handle(Channel.projectChooseVideos, (event) =>
    outcome(async () => {
      const files = await pickVideos(stateOf(event.sender).window);
      if (files.length === 0) return null;
      const { accepted, refused } = await partitionFiles(files, START_EXTENSIONS);
      return { plan: accepted.length > 0 ? await planVideoProject(accepted) : null, refused };
    }),
  );
  ipcMain.handle(Channel.projectPlanVideos, (_event, files: string[], place?: { parent?: string; name?: string }) =>
    outcome(async () => {
      const { accepted, refused } = await partitionFiles(files, START_EXTENSIONS);
      return { plan: accepted.length > 0 ? await planVideoProject(accepted, place) : null, refused };
    }),
  );
  ipcMain.handle(Channel.projectChooseParent, async (event) => {
    const result = await dialog.showOpenDialog(stateOf(event.sender).window, {
      title: text.app.dialogs.chooseParent,
      properties: ["openDirectory", "createDirectory"],
    });
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });
  ipcMain.handle(
    Channel.projectFromVideos,
    (event, plan: Pick<VideoProjectPlan, "files" | "parent" | "name">, mode: "copy" | "link", options?: { transcribe?: boolean; orientation?: AudioOrientation }) =>
      createFromVideos(
        stateOf(event.sender),
        plan,
        mode === "link" ? "link" : "copy",
        options?.transcribe === true,
        options?.orientation === "portrait" ? "portrait" : "landscape",
      ),
  );
  ipcMain.handle(Channel.projectPlanIdea, (_event, place?: { parent?: string; name?: string }) =>
    outcome(() => planIdeaProject({ parent: ideaParent(place?.parent), name: place?.name ?? "" }, text.welcome.untitledVideo)),
  );
  ipcMain.handle(Channel.projectFromIdea, (event, brief: IdeaBrief, parent?: string) => createFromIdea(stateOf(event.sender), brief, parent));
  ipcMain.handle(Channel.projectAddFormat, (event, id: unknown) =>
    outcome(async () => {
      if (typeof id !== "string" || !BUILTIN_FORMAT_IDS.includes(id)) throw new Error(`Not a built-in format: ${String(id)}`);
      await daemon.request("format.add", { cwd: (await requireProject(stateOf(event.sender))).project.dir, id });
    }),
  );
  ipcMain.handle(Channel.projectReadIdea, async (event) => {
    const dir = stateOf(event.sender).project?.dir;
    if (!dir) return null;
    const content = await readFile(join(dir, BRIEF_FILE), "utf8").catch(() => null);
    return content === null ? null : parseBrief(content);
  });
  ipcMain.handle(Channel.projectSetup, async (event) => {
    const { project } = await requireProject(stateOf(event.sender));
    return setups.get(project.dir) ?? null;
  });

  ipcMain.handle(Channel.mediaImport, (event, paths: string[]) =>
    outcome(async () => {
      const { project } = await requireProject(stateOf(event.sender));
      const { accepted, refused } = await partitionFiles(paths, MEDIA_EXTENSIONS);
      if (accepted.length === 0) return { imported: [], refused };
      const result = await daemon.request("asset.import", { cwd: project.dir, files: accepted, mode: "copy" });
      return { imported: result.imported.map((item) => item.asset), refused };
    }),
  );
  ipcMain.handle(Channel.mediaChoose, (event) =>
    outcome(async () => {
      const state = stateOf(event.sender);
      const { project } = await requireProject(state);
      const picked = await dialog.showOpenDialog(state.window, {
        title: text.media.chooseMedia,
        properties: ["openFile", "multiSelections"],
        filters: [{ name: text.media.mediaFiles, extensions: [...START_EXTENSIONS] }],
      });
      if (picked.canceled || picked.filePaths.length === 0) return [];
      const { imported } = await daemon.request("asset.import", { cwd: project.dir, files: picked.filePaths, mode: "copy" });
      return imported.map((item) => item.asset);
    }),
  );

    ipcMain.handle(Channel.filesTree, async (event) => (await requireProject(stateOf(event.sender))).files.tree());
  ipcMain.handle(Channel.filesRead, async (event, path: string) =>
    (await requireProject(stateOf(event.sender))).files.read(path),
  );
  ipcMain.handle(Channel.filesWrite, async (event, path: string, content: string) => {
    try {
      const { project } = await requireProject(stateOf(event.sender));
      // A timeline save is a `ui` operation: it must not join an open nudge burst's transaction.
      await editor.alone(() => daemon.request("file.write", { path: join(project.dir, path), content }));
      return {};
    } catch (error) {
      return { error: (error as Error).message };
    }
  });

  ipcMain.handle(Channel.filesTrash, (event, path: string) =>
    outcome(async () => {
      const { project } = await requireProject(stateOf(event.sender));
      const said = text.app.dialogs;
      const config = JSON.parse(await readFile(join(project.dir, "frameshell.json"), "utf8")) as { main?: string };
      const parent = BrowserWindow.fromWebContents(event.sender);
      const box = (options: Electron.MessageBoxOptions) => (parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options));
      const refused = trashRefusal(path, config.main ?? "timelines/main.json", said);
      if (refused) {
        await box({ type: "info", message: refused, buttons: [said.ok], noLink: true });
        return false;
      }
      const absolute = projectPathOf(project.dir, path);
      const { uses } = await daemon.request("file.uses", { path: absolute });
      const bin = said.trashBin(process.platform === "win32");
      const { response } = await box({
        type: uses.length > 0 ? "warning" : "question",
        message: said.trashTitle(basename(absolute), bin),
        detail: trashDetail(uses, bin, said),
        buttons: [said.moveToTrash(bin), said.cancel],
        defaultId: uses.length > 0 ? 1 : 0,
        cancelId: 1,
        noLink: true,
      });
      if (response !== 0) return false;
      await shell.trashItem(absolute);
      return true;
    }),
  );
  registerVoiceoverIpc();
  // Only a file this app just exported: the renderer never names an arbitrary path to open in the file manager.
  ipcMain.handle(Channel.exportsReveal, (_event, path: string) => {
    if (written.has(String(path))) shell.showItemInFolder(String(path));
  });
  ipcMain.handle(Channel.filesReveal, async (event, path: string) => {
    const { project } = await requireProject(stateOf(event.sender));
    shell.showItemInFolder(projectPathOf(project.dir, path));
  });
  ipcMain.handle(Channel.filesCopyPath, async (event, path: string) => {
    const { project } = await requireProject(stateOf(event.sender));
    clipboard.writeText(projectPathOf(project.dir, path));
  });

  ipcMain.handle(Channel.terminalCreate, async (event, size: { cols: number; rows: number }) => {
    const state = stateOf(event.sender);
    const { project } = await requireProject(state);
    const session = `term-${randomBytes(4).toString("hex")}`;
    const launch = terminalLaunch({
      platform: process.platform,
      env: process.env,
      projectDir: project.dir,
      socketPath,
      session,
      binDir,
      tools: await terminalToolPaths(binaries, project.dir),
    });
    const { id, shell: shellName } = state.terminals.create(launch, size);
    return { id, session, shell: shellName };
  });
  ipcMain.handle(Channel.terminalAttach, (event, id: string) => stateOf(event.sender).terminals.attach(id));
  ipcMain.handle(Channel.terminalList, (event) => stateOf(event.sender).terminals.list());
  ipcMain.on(Channel.terminalWrite, (event, id: string, data: string) => stateOf(event.sender).terminals.write(id, data));
  ipcMain.handle(Channel.terminalClipboardHasText, async () => (await clipboard.readText()) !== "");
  ipcMain.on(Channel.terminalResize, (event, id: string, cols: number, rows: number) =>
    stateOf(event.sender).terminals.resize(id, cols, rows),
  );
  ipcMain.on(Channel.terminalKill, (event, id: string) => stateOf(event.sender).terminals.kill(id));

  ipcMain.handle(Channel.timelineShow, (event, timeline: string, view?: TimelineViewName) =>
    outcome(async () => {
      const { project } = await requireProject(stateOf(event.sender));
      // `grid`: the beat grid of the timeline's tempo (ADR 0029), which the panel draws and drags snap to.
      return daemon.request("timeline.show", { cwd: project.dir, timeline, grid: true, ...(view ? { view } : {}) });
    }),
  );
  ipcMain.handle(Channel.reviewStatus, (event) => outcome(async () => readReview((await requireProject(stateOf(event.sender))).project.dir)));
  ipcMain.handle(Channel.reviewSet, (event, enabled: boolean) =>
    outcome(async () => setReview((await requireProject(stateOf(event.sender))).project.dir, enabled === true)),
  );
  ipcMain.handle(Channel.reviewAccept, (event, tx: string) =>
    outcome(async () => void (await daemon.request("proposal.accept", { cwd: (await requireProject(stateOf(event.sender))).project.dir, tx }))),
  );
  ipcMain.handle(Channel.reviewReject, (event, tx: string) =>
    outcome(async () => void (await daemon.request("proposal.reject", { cwd: (await requireProject(stateOf(event.sender))).project.dir, tx }))),
  );
  ipcMain.handle(Channel.reviewDiff, (event) =>
    outcome(async () => daemon.request("proposal.diff", { cwd: (await requireProject(stateOf(event.sender))).project.dir })),
  );
  ipcMain.handle(Channel.timelineEdit, (event, timeline: string, edits: TimelineEdit[], options?: EditOptions) =>
    outcome(async () => editor.apply((await requireProject(stateOf(event.sender))).project.dir, timeline, edits, options ?? {})),
  );
  ipcMain.handle(Channel.timelineReplaceImage, (event, timeline: string, clip: string) =>
    outcome(async () => {
      const state = stateOf(event.sender);
      const { project } = await requireProject(state);
      const file = await pickImage(state.window);
      if (!file) return false;
      const config = await projectConfig(project.dir);
      const resolution = config.resolution ?? { width: 1920, height: 1080 };
      await replaceClipImage(project.dir, String(timeline), String(clip), file, {
        request: (method, params) => daemon.request(method, params),
        apply: (edits, label) => editor.apply(project.dir, String(timeline), edits, { label }),
        // An image project's layer shows the new picture at its own size, as a new layer would (#751).
        ...(config.kind === "image" && { scaleOf: async (path: string) => layerScale(await imageFileSize(path), resolution) }),
      });
      return true;
    }),
  );
  ipcMain.handle(Channel.timelineAddImages, (event, timeline: string) =>
    outcome(async () => {
      const state = stateOf(event.sender);
      const { project } = await requireProject(state);
      const picked = await dialog.showOpenDialog(state.window, {
        title: text.app.dialogs.chooseImages,
        properties: ["openFile", "multiSelections"],
        filters: [{ name: text.app.dialogs.images, extensions: [...IMAGE_EXTENSIONS] }],
      });
      if (picked.canceled || picked.filePaths.length === 0) return null;
      const { imported } = await daemon.request("asset.import", { cwd: project.dir, files: picked.filePaths, mode: "copy" });
      return addImageLayers(project.dir, String(timeline), imported.map((item) => item.asset), await imageLayerDeps(project.dir));
    }),
  );
  ipcMain.handle(Channel.timelineAddLayers, (event, timeline: string, assets: string[]) =>
    outcome(async () => {
      const { project } = await requireProject(stateOf(event.sender));
      return addImageLayers(project.dir, String(timeline), Array.isArray(assets) ? assets.map(String) : [], await imageLayerDeps(project.dir));
    }),
  );
  ipcMain.handle(Channel.timelineAddMedia, (event, timeline: string, assets: string[], target?: { track?: unknown; start: number; insert?: unknown }, ranges?: unknown) =>
    outcome(async () => {
      const { project } = await requireProject(stateOf(event.sender));
      const aim =
        target && Number.isFinite(target.start)
          ? { ...(typeof target.track === "string" ? { track: target.track } : {}), start: Math.max(0, target.start), insert: target.insert === true }
          : undefined;
      const deps: TimelineMediaDeps = { request: (method, params) => daemon.request(method, params), alone: (work) => editor.alone(work) };
      return addMediaClips(project.dir, String(timeline), Array.isArray(assets) ? assets.map(String) : [], deps, aim, mediaRanges(ranges));
    }),
  );
  ipcMain.handle(Channel.timelineAddTitle, (event, timeline: string, kind: unknown, at: unknown, texts: unknown) =>
    outcome(async () => {
      const { project } = await requireProject(stateOf(event.sender));
      if (!isTitleKind(kind)) throw new Error(`No kind of text "${String(kind)}".`);
      const start = typeof at === "number" && Number.isFinite(at) ? Math.max(0, at) : 0;
      const deps: TitleDeps = { request: (method, params) => daemon.request(method, params), alone: (work) => editor.alone(work), trackName: text.timeline.textTool };
      return addTitle(project.dir, String(timeline), kind, start, Array.isArray(texts) ? texts.map(String) : [], deps);
    }),
  );
  ipcMain.handle(Channel.timelineCutOut, (event, timeline: string, clip: string, mask: string) =>
    outcome(async () => {
      const { project } = await requireProject(stateOf(event.sender));
      const cut = await editor.alone(() => daemon.request("image.cutout", { cwd: project.dir, timeline: String(timeline), clip: String(clip), mask: String(mask) }));
      return cut.clip;
    }),
  );
  ipcMain.handle(Channel.timelineFreeze, (event, timeline: string, clip: string, at: number) =>
    outcome(async () => {
      const { project } = await requireProject(stateOf(event.sender));
      const still = await editor.alone(() => daemon.request("clip.freeze", { cwd: project.dir, timeline: String(timeline), clip: String(clip), at: Number(at) }));
      return still.clip;
    }),
  );
  ipcMain.handle(Channel.timelineDetectScreen, (event, timeline: string, clip: string, at?: number, point?: { x: number; y: number }) =>
    outcome(async () => {
      const { project } = await requireProject(stateOf(event.sender));
      try {
        const screen = await daemon.request("chroma.detect", {
          cwd: project.dir,
          timeline: String(timeline),
          clip: String(clip),
          ...(at === undefined ? {} : { at: Number(at) }),
          ...(point ? { x: Number(point.x), y: Number(point.y) } : {}),
        });
        return screen.color;
      } catch (error) {
        const reason = error instanceof RpcError ? (error.data as { reason?: unknown } | undefined)?.reason : undefined;
        if (reason === "no-screen" || reason === "grey" || reason === "outside-picture") return null;
        throw error;
      }
    }),
  );
  ipcMain.handle(Channel.timelineReverse, (event, timeline: string, clip: string) =>
    outcome(async () => {
      const { project } = await requireProject(stateOf(event.sender));
      // Not in the edit queue: making the copy may take a minute, and the person goes on editing.
      await editor.settle();
      await daemon.request("clip.reverse", { cwd: project.dir, timeline: String(timeline), clip: String(clip) });
    }),
  );
  ipcMain.handle(Channel.timelineStabilize, (event, timeline: string, clip: string, strength: StabilizeStrength) =>
    outcome(async () => {
      const { project } = await requireProject(stateOf(event.sender));
      // Not in the edit queue, like a reversed copy.
      await editor.settle();
      const { zoom } = await daemon.request("clip.stabilize", { cwd: project.dir, timeline: String(timeline), clip: String(clip), strength });
      return zoom;
    }),
  );
  ipcMain.handle(Channel.timelineExportImage, (event, timeline: string) =>
    outcome(async () => {
      const state = stateOf(event.sender);
      const { project } = await requireProject(state);
      const picked = await pickImageExport(state.window, join(await exportsFolder(project.dir), `${projectName(project.name)}.png`));
      if (!picked) return null;
      const out = imageExportPath(picked);
      if (!out) throw new Error(text.app.dialogs.imageExtension(extname(picked)));
      const { path } = await daemon.request("frame", { cwd: project.dir, timeline: String(timeline), at: 0, out });
      written.add(path);
      return path;
    }),
  );
  ipcMain.handle(Channel.timelineExportHandoff, (event, kind: string, timeline: string) =>
    outcome(async () => {
      if (!isHandoffKind(kind)) throw new Error(`Unknown export kind: ${String(kind)}`);
      const state = stateOf(event.sender);
      const { project } = await requireProject(state);
      const name = String(timeline);
      const out = await pickHandoffExport(state.window, kind, join(await exportsFolder(project.dir), `${name}.${HANDOFFS[kind].extension}`));
      if (!out) return null;
      // The daemon writes the file: the app never writes project files, and OTIO's relative media paths start from the folder picked.
      const params = { cwd: project.dir, timeline: name, out };
      const { path, warnings } = await daemon.request(HANDOFFS[kind].method, params);
      written.add(path);
      return { path, warnings };
    }),
  );
  // File > Export video… and the preview's Export video button (#738): main asks where, the daemon renders in the background.
  ipcMain.handle(Channel.timelineExportVideo, (event, timeline: string) =>
    outcome(async () => {
      const state = stateOf(event.sender);
      const { project } = await requireProject(state);
      const name = String(timeline);
      const base = name === "main" ? projectName(project.name) : `${projectName(project.name)}-${name}`;
      const chosen = await pickVideoExport(state.window, join(project.dir, "exports", `${base}.mp4`));
      if (!chosen) return null;
      const out = extname(chosen) ? chosen : `${chosen}.mp4`;
      const { job, output, warnings } = await daemon.request("render", { cwd: project.dir, timeline: name, out });
      written.add(output);
      return { job, output, warnings };
    }),
  );
  ipcMain.handle(Channel.projectImageFromFrame, (event, timeline: string, at: number) =>
    outcome(async () => {
      const state = stateOf(event.sender);
      const { project } = await requireProject(state);
      const size = await pickFrameImageSize(state.window, project.dir);
      if (!size) return null;
      const dir = await imageFromFrame(project, String(timeline), Math.max(0, Number(at) || 0), size, {
        request: (method, params) => daemon.request(method, params),
        layers: imageLayerDeps,
        tempDir: app.getPath("temp"),
        folderName: text.app.dialogs.frameImageFolder,
      });
      createWindow(dir);
      return dir;
    }),
  );
  ipcMain.handle(Channel.timelineSettle, (event) =>
    outcome(async () => {
      await requireProject(stateOf(event.sender));
      return editor.settle();
    }),
  );
  ipcMain.handle(Channel.timelineUndo, (event, timeline: string) =>
    outcome(async () => editor.undo((await requireProject(stateOf(event.sender))).project.dir, timeline)),
  );
  ipcMain.handle(Channel.timelineRedo, (event, timeline: string) =>
    outcome(async () => editor.redo((await requireProject(stateOf(event.sender))).project.dir, timeline)),
  );
  ipcMain.handle(Channel.historyList, (event, timeline: string) =>
    outcome(async () => daemon.request("history", { cwd: (await requireProject(stateOf(event.sender))).project.dir, timeline })),
  );
  ipcMain.handle(Channel.historyDiff, (event, timeline: string, target: string) =>
    outcome(async () =>
      daemon.request("history.diff", { cwd: (await requireProject(stateOf(event.sender))).project.dir, timeline, target }),
    ),
  );
  ipcMain.handle(Channel.historyRevert, (event, timeline: string, target: string) =>
    outcome(async () => editor.revert((await requireProject(stateOf(event.sender))).project.dir, timeline, target)),
  );
  ipcMain.on(Channel.uiPublish, (event, view: UiView) => {
    const { project } = stateOf(event.sender);
    if (project) ui.publish(String(event.sender.id), project.dir, view);
  });
  ipcMain.on(Channel.uiReply, (event, id: string, error: string | null, view: UiView) =>
    ui.reply(String(event.sender.id), id, error, view),
  );
  ipcMain.handle(Channel.mediaAssets, (event) =>
    outcome(async () => {
      const { project } = await requireProject(stateOf(event.sender));
      return (await daemon.request("asset.list", { cwd: project.dir })).assets;
    }),
  );
  ipcMain.handle(Channel.mediaBakes, (event, timeline: string, view?: TimelineViewName) =>
    outcome(async () => {
      const { project } = await requireProject(stateOf(event.sender));
      return daemon.request("audio.bakes", { cwd: project.dir, timeline, ...(view ? { view } : {}) });
    }),
  );
  ipcMain.handle(Channel.mediaMattes, (event, timeline: string, view?: TimelineViewName) =>
    outcome(async () => {
      const { project } = await requireProject(stateOf(event.sender));
      return daemon.request("matte.status", { cwd: project.dir, timeline, ...(view ? { view } : {}) });
    }),
  );
  ipcMain.handle(Channel.mediaInspect, (event, assets: string[]) =>
    outcome(async () => {
      const { project } = await requireProject(stateOf(event.sender));
      return daemon.request("audio.inspect", { cwd: project.dir, assets, spectrogram: true });
    }),
  );
  ipcMain.handle(Channel.clipsRenders, (event, timeline: string, format?: string) =>
    outcome(async () =>
      daemon.request("clip.renders", { cwd: (await requireProject(stateOf(event.sender))).project.dir, timeline, ...(typeof format === "string" ? { format } : {}) }),
    ),
  );
  ipcMain.handle(Channel.multicamTurns, (event, timeline: string, group: string) =>
    outcome(async () => daemon.request("multicam.turns", { cwd: (await requireProject(stateOf(event.sender))).project.dir, timeline, group })),
  );
  registerPeopleIpc();
  registerModelIpc();
  registerPluginsIpc();
  registerShootIpc();
  registerLiveIpc();
  ipcMain.handle(Channel.scriptsOutline, (event, file: string) =>
    outcome(async () => daemon.request("script.outline", { cwd: (await requireProject(stateOf(event.sender))).project.dir, file })),
  );
  ipcMain.handle(Channel.clipsLive, (event, timeline: string, clip: string) =>
    outcome(async (): Promise<LiveClipPage> => {
      const state = stateOf(event.sender);
      const { project } = await requireProject(state);
      const page = await daemon.request("clip.live", { cwd: project.dir, timeline, clip });
      // The project may have changed while the daemon answered: never serve a page of a project the window left.
      if (state.project !== project) throw new Error("The project changed while its live page loaded");
      const url = livePages.issue({
        project: project.dir,
        root: page.root,
        entry: page.entry,
        head: page.head,
        ...(page.elementCss ? { elementCss: page.elementCss } : {}),
        ...(page.styleCss ? { styleCss: page.styleCss } : {}),
      });
      const previous = state.live.get(clip);
      if (previous) livePages.revoke(previous);
      state.live.set(clip, url);
      return { url, key: page.key };
    }),
  );
  ipcMain.handle(Channel.mediaRead, (event, path: string) =>
    outcome(async () => (await requireProject(stateOf(event.sender))).files.readMedia(path)),
  );

  ipcMain.handle(Channel.contextWriteDetails, (event, name: string, content: string) =>
    outcome(async () => {
      const { project } = await requireProject(stateOf(event.sender));
      return (await daemon.request("context.write", { cwd: project.dir, name, content })).path;
    }),
  );
  ipcMain.handle(Channel.contextCaptureFrame, (event, at: number) =>
    outcome(async () =>
      captureContextFrame((method, params) => daemon.request(method, params), (await requireProject(stateOf(event.sender))).project.dir, at),
    ),
  );

  ipcMain.handle(Channel.segmentPrepare, (event, assets: string[]) =>
    outcome(async () => {
      const state = stateOf(event.sender);
      const { project } = await requireProject(state);
      // The photo model downloads once, on the person's yes, with its size (#751); the e2e stand-in needs none.
      const missing = process.env["FRAMESHELL_SEGMENT_STAND_IN"] === "1" ? 0 : await segmentDownload();
      const said = text.app.dialogs;
      if (missing > 0) {
        const { response } = await dialog.showMessageBox(state.window, {
          type: "question",
          message: said.pickDownloadTitle,
          detail: said.pickDownloadDetail(downloadSize(missing)),
          buttons: [said.pickDownloadYes, said.cancel],
          defaultId: 0,
          cancelId: 1,
          noLink: true,
        });
        if (response !== 0) throw new Error(said.pickDownloadDeclined);
      }
      const onProgress = modelProgressTo(event.sender, Channel.segmentProgress);
      try {
        for (const asset of assets) await daemon.request("segment.prepare", { cwd: project.dir, asset }, { onProgress });
      } catch (error) {
        // A failed download reads as one sentence; the daemon's message (a long URL) goes to the log.
        if (missing === 0) throw error;
        console.warn("segment.prepare:", (error as Error).message);
        throw new Error(said.pickDownloadFailed, { cause: error });
      }
    }),
  );
  ipcMain.handle(Channel.segmentPoint, (event, at: number, x: number, y: number) =>
    outcome(async () => {
      const { project } = await requireProject(stateOf(event.sender));
      const result = await daemon.request(
        "inspect.point",
        { cwd: project.dir, timeline: "main", at, x, y, unit: "fraction", segment: true },
        { onProgress: modelProgressTo(event.sender, Channel.segmentProgress) },
      );
      return { segment: result.segment ?? null, unavailable: result.segmentUnavailable ?? null };
    }),
  );

  ipcMain.handle(Channel.layoutLoad, async (event): Promise<Layout> => {
    const state = stateOf(event.sender);
    await state.opening;
    return state.project ? layouts.load(state.project.dir) : normalizeLayout(undefined);
  });
  ipcMain.on(Channel.layoutSave, (event, layout: unknown) => {
    const { project } = stateOf(event.sender);
    if (project) void layouts.save(project.dir, normalizeLayout(layout));
  });
  ipcMain.handle(Channel.panelsDetached, () => panelWindows.detached());
  ipcMain.handle(Channel.panelsFullScreenSettled, async (event, panel: DetachablePanel | null) => {
    const window = panel
      ? [...stateOf(event.sender).panels].find(([, shown]) => shown === panel)?.[0]
      : BrowserWindow.fromWebContents(event.sender);
    if (!window || window.isDestroyed() || !window.isFullScreen() || fullScreenSettled.has(window)) return;
    await new Promise<void>((resolve) => {
      window.once("enter-full-screen", () => resolve());
      window.once("closed", () => resolve());
    });
  });
  ipcMain.handle(Channel.updatesStatus, () => updater.status());
  ipcMain.on(Channel.updatesRestart, () => void updater.restart());
  ipcMain.on(Channel.updatesDismiss, () => updater.dismiss());
}

function buildMenu(): void {
  const openFolder = async () => {
    const state = projectWindowOf(BrowserWindow.getFocusedWindow());
    if (!state) {
      createWindow();
      return;
    }
    const dir = await pickFolder(state.window);
    if (dir) await openFromWindow(state, dir);
  };
  // Aimed at the focused window (as the menu click reports it): each window has its own project and editor tabs.
  // A detached panel's window is its project's.
  const command = (name: MenuCommand, focused: BaseWindow | undefined) => {
    const state = projectWindowOf(focused ?? BrowserWindow.getFocusedWindow());
    if (state) send(state.window.webContents, Channel.menuCommand, name);
  };
  const said = text.app.menu;
  const mac = process.platform === "darwin";
  const updateItems: Electron.MenuItemConstructorOptions[] = [
    { id: "check-updates", label: said.checkUpdates, click: () => void updater.checkFromMenu() },
    {
      id: "auto-updates",
      label: said.autoUpdates,
      type: "checkbox",
      checked: updater.automatic,
      click: (item) => void updater.setAutomatic(item.checked),
    },
  ];
  // Roles get explicit labels: Electron words them in English whatever the language.
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(mac
      ? [
          {
            label: app.name,
            submenu: [
              { role: "about" as const, label: said.about },
              { type: "separator" as const },
              ...updateItems,
              { type: "separator" as const },
              { role: "services" as const, label: said.services },
              { type: "separator" as const },
              { role: "hide" as const, label: said.hide },
              { role: "hideOthers" as const, label: said.hideOthers },
              { role: "unhide" as const, label: said.showAll },
              { type: "separator" as const },
              { role: "quit" as const, label: said.quit },
            ],
          },
        ]
      : []),
    {
      label: said.file,
      submenu: [
        { label: said.openFolder, accelerator: "CmdOrCtrl+O", click: () => void openFolder() },
        { id: "new-from-video", label: said.newFromVideo, accelerator: "CmdOrCtrl+N", click: () => showWelcome("video") },
        { id: "new-from-idea", label: said.newFromIdea, click: () => showWelcome("idea") },
        { label: said.newWindow, accelerator: "CmdOrCtrl+Shift+N", click: () => createWindow() },
        { type: "separator" },
        {
          id: "image-from-frame",
          label: said.imageFromFrame,
          accelerator: "CmdOrCtrl+Shift+S",
          click: (_item, focused) => command("imageFromFrame", focused),
        },
        { id: "export-video", label: said.exportVideo, accelerator: "CmdOrCtrl+E", click: (_item, focused) => command("exportVideo", focused) },
        ...HANDOFF_KINDS.map((kind) => ({
          id: HANDOFFS[kind].menuId,
          label: kind === "otio" ? said.exportOtio : said.exportPremiere,
          click: (_item: Electron.MenuItem, focused: BaseWindow | undefined) => command(HANDOFFS[kind].command, focused),
        })),
        { id: "review-mode", label: said.reviewMode, type: "checkbox", checked: false, click: (_item, focused) => command("toggleReview", focused) },
        { type: "separator" },
        { label: said.installCli, click: () => void cliCommand(installCli) },
        { label: said.uninstallCli, click: () => void cliCommand(uninstallCli) },
        { type: "separator" },
        mac ? { role: "close", label: said.close } : { role: "quit", label: said.exit },
      ],
    },
    editMenu(process.platform, (history: HistoryCommand, focused) => {
      // No focused window (app in the background, a test driving the menu): the only project window, if there is just one.
      const all = [...windows.values()];
      const target = projectWindowOf(focused ?? BrowserWindow.getFocusedWindow()) ?? (all.length === 1 ? all[0] : undefined);
      if (target) send(target.window.webContents, Channel.timelineHistoryCommand, history);
    }, said),
    {
      label: said.view,
      submenu: [
        { id: "view-transcript", label: said.transcript, accelerator: "CmdOrCtrl+Shift+T", click: (_item, focused) => command("showTranscript", focused) },
        { id: "view-shoot", label: said.shoot, accelerator: "CmdOrCtrl+Alt+R", click: (_item, focused) => command("showShoot", focused) },
        { id: "view-teleprompter", label: said.teleprompter, accelerator: "CmdOrCtrl+Alt+P", click: (_item, focused) => command("showTeleprompter", focused) },
        { id: "view-terminal", label: said.terminal, accelerator: "CmdOrCtrl+\\", registerAccelerator: false, click: (_item, focused) => command("toggleTerminal", focused) },
        { type: "separator" },
        {
          label: said.language,
          submenu: [
            { id: "language-system", label: said.systemLanguage, type: "radio", checked: languageChoice === "system", click: () => void setLanguage("system") },
            ...LANGUAGES.map(({ id, name }) => ({
              id: `language-${id}`,
              label: name,
              type: "radio" as const,
              checked: languageChoice === id,
              click: () => void setLanguage(id),
            })),
          ],
        },
        { type: "separator" },
        ...(showsDevItems(app.isPackaged, process.env)
          ? [
              { role: "reload" as const, label: said.reload },
              { role: "forceReload" as const, label: said.forceReload },
              { role: "toggleDevTools" as const, label: said.devTools },
              { type: "separator" as const },
            ]
          : []),
        { role: "resetZoom", label: said.resetZoom },
        { role: "zoomIn", label: said.zoomIn },
        { role: "zoomOut", label: said.zoomOut },
        { type: "separator" },
        { role: "togglefullscreen", label: said.fullScreen },
      ],
    },
    {
      role: "windowMenu",
      label: said.window,
      submenu: [
        { role: "minimize", label: said.minimize },
        { role: "zoom", label: said.zoom },
        ...(mac ? [{ type: "separator" as const }, { role: "front" as const, label: said.front }] : [{ role: "close" as const, label: said.close }]),
        // macOS lists the windows itself.
        ...(mac ? [] : windowListItems(listedWindows(), focusWindow)),
      ],
    },
    {
      ...(mac ? { role: "help" as const } : {}),
      label: said.help,
      submenu: [
        { id: "help-welcome", label: said.welcome, click: () => showWelcome(null) },
        { id: "help-shortcuts", label: said.shortcuts, click: (_item, focused) => command("showShortcuts", focused) },
        { id: "help-copy-diagnostics", label: said.copyDiagnostics, click: () => void copyDiagnostics() },
        { id: "help-report-problem", label: said.reportProblem, click: () => void shell.openExternal(BUG_REPORT_URL) },
        // macOS has them in the app menu.
        ...(mac ? [] : [{ type: "separator" as const }, ...updateItems]),
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  void syncKindMenu(projectWindowOf(menuWindow()));
  syncReviewMenu(projectWindowOf(menuWindow()));
}

/** The window the focus event named last; set before `getFocusedWindow()` says so on some window managers. */
let lastFocused: BrowserWindow | undefined;

/**
 * The window the menu follows: the one focused last, else the one Electron reports focused. A rebuild right after a
 * focus event must not read the window that just lost focus (#754: the video-only items followed the wrong window).
 */
function menuWindow(): BrowserWindow | null {
  return lastFocused && !lastFocused.isDestroyed() ? lastFocused : BrowserWindow.getFocusedWindow();
}

/** Open project windows for the Window menu, in opening order. */
function listedWindows() {
  const focused = menuWindow();
  return [...windows.entries()]
    .filter(([, state]) => !state.window.isDestroyed())
    .map(([id, state]) => ({ id, name: state.project?.name ?? state.window.getTitle(), focused: state.window === focused }));
}

/** Bring window `id` (its `webContents.id`) to the front. */
function focusWindow(id: number): void {
  const window = windows.get(id)?.window;
  if (!window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.focus();
}

/** Rebuild the menu once the current event is done: the Window menu follows windows opening, closing and focusing. */
let menuRebuild: NodeJS.Immediate | undefined;
function rebuildMenuSoon(): void {
  if (menuRebuild || !app.isReady()) return;
  menuRebuild = setImmediate(() => {
    menuRebuild = undefined;
    buildMenu();
  });
}

/**
 * Agent CLIs of the agent guide, searched on the app's PATH, the login shell's (what the app's terminals
 * get) and the usual install folders. Started by path: the one found runs, whatever the terminal's PATH holds.
 */
async function findAgents(): Promise<AgentChoice[]> {
  const platform = process.platform;
  const delimiter = platform === "win32" ? ";" : ":";
  const appPath = process.env["PATH"] ?? "";
  const shellPath = platform === "win32" ? appPath : await loginShellPath(process.env["SHELL"] || "/bin/zsh", appPath);
  const dirs = [...new Set([...appPath.split(delimiter), ...shellPath.split(delimiter), ...extraAgentDirs(platform, homedir(), process.env)])];
  const found = await detectAgents(dirs, platform);
  return found.map((agent) => (agent.path ? { ...agent, command: startCommand(agent.path, platform) } : agent));
}

/** The AI apps of "Connect your AI", told to run the stable shim so app updates keep them working. */
const aiAppsAt = aiAppsPlace(process.env, { command: cliShim, platform: process.platform });
/** Starts the desktop AI apps; e2e records instead of launching (`FRAMESHELL_OPEN_APP_STAND_IN`, `desktop-apps.ts`). */
const appLauncher: Launcher = process.env["FRAMESHELL_OPEN_APP_STAND_IN"]
  ? standInLauncher(process.env["FRAMESHELL_OPEN_APP_STAND_IN"], process.env["FRAMESHELL_OPEN_APP_STAND_IN_MISSING"] === "1")
  : systemLauncher(
      (url) => shell.openExternal(url),
      (url) => app.getApplicationNameForProtocol(url),
    );

/**
 * Switch the UI language: save the choice, rebuild the menus, and reload the project windows so the
 * renderer reads the new language. Terminals outlive the reload (ADR 0012): the reloaded terminal panel shows them
 * again (`terminals.list`), agents in them still running; panel windows reopen with their project.
 */
async function setLanguage(choice: LanguageChoice): Promise<void> {
  languageChoice = choice;
  await writeLanguageChoice(languageFile, choice);
  const next = strings(uiLanguage(choice, app.getLocale()));
  const changed = next !== text;
  text = next;
  buildMenu();
  if (changed) for (const state of windows.values()) state.window.webContents.reload();
}

const BUG_REPORT_URL = "https://github.com/ThomasPraun/frameshell/issues/new?template=bug.yml";

/** Help > Copy Diagnostics: puts the report on the clipboard, then offers to open the bug form. No telemetry. */
async function copyDiagnostics(): Promise<void> {
  const parent = BrowserWindow.getFocusedWindow() ?? undefined;
  const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
  const dirs = resolveAppDirs(process.env);
  const state = projectWindowOf(parent ?? null);
  const [daemonStatus, doctor, project] = await Promise.all([
    daemon.request("status", { cwd: dirs.dataDir }).then(
      (status) => ({ daemonVersion: status.daemon.daemonVersion, protocolVersion: status.daemon.protocolVersion }),
      (error: unknown) => ({ error: message(error) }),
    ),
    withTimeout(daemon.request("doctor", { cwd: state?.project?.dir ?? dirs.dataDir }), 20_000).catch((error: unknown) => ({ error: message(error) })),
    state?.project
      ? daemon.request("status", { cwd: state.project.dir }).then(
          (status) =>
            status.project
              ? {
                  dir: status.project.dir,
                  schemaVersion: status.project.schemaVersion,
                  jobs: status.jobs,
                  rejections: status.rejections.length,
                  transactions: status.transactions.length,
                  openProjects: status.openProjects.length,
                  synced: status.synced,
                }
              : null,
          (error: unknown) => ({ error: message(error) }),
        )
      : Promise.resolve(null),
  ]);
  const input: DiagnosticsInput = {
    appVersion: APP_VERSION,
    versions: { electron: process.versions.electron ?? "", chrome: process.versions.chrome ?? "", node: process.versions.node },
    os: { platform: type(), release: release(), arch: arch() },
    home: homedir(),
    dataDir: dirs.dataDir,
    daemon: daemonStatus,
    doctor,
    project,
  };
  clipboard.writeText(buildDiagnostics(input));
  const said = text.app.diagnostics;
  const options: Electron.MessageBoxOptions = {
    type: "info",
    message: said.copied,
    detail: said.copiedDetail,
    buttons: [said.reportButton, said.closeButton],
    defaultId: 0,
    cancelId: 1,
  };
  const { response } = await (parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options));
  if (response === 0) await shell.openExternal(BUG_REPORT_URL);
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out after ${ms / 1000} s`)), ms);
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/** Runs the File menu's install or uninstall of the system-wide CLI and reports the outcome in a message box. */
async function cliCommand(action: (shim: string, host: CliInstallHost) => Promise<CliInstallOutcome>) {
  const parent = BrowserWindow.getFocusedWindow() ?? undefined;
  const box = (options: Electron.MessageBoxOptions) =>
    parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options);
  const said = text.app.cli;
  const host = systemCliInstallHost({
    home: homedir(),
    text: said,
    confirmReplace: async (link, target) =>
      (
        await box({
          type: "question",
          message: said.replace,
          detail: said.replaceDetail(link, target),
          buttons: [said.replaceButton, said.cancel],
          defaultId: 0,
          cancelId: 1,
        })
      ).response === 0,
  });
  const blocker = action === installCli ? cliInstallBlocker(process.platform, process.execPath, process.env, said, binDir) : undefined;
  if (blocker) {
    await box({ type: "warning", message: said.cannotInstall, detail: blocker });
    return;
  }
  try {
    const outcome = await action(cliShim, host);
    await box({ type: "info", message: outcome.message, ...(outcome.detail ? { detail: outcome.detail } : {}) });
  } catch (error) {
    await box({ type: "error", message: said.failed, detail: (error as Error).message });
  }
}

function projectArg(argv: string[]): string | undefined {
  const index = argv.indexOf("--project");
  if (index !== -1) return argv[index + 1];
  return argv.find((arg) => arg.startsWith("--project="))?.slice("--project=".length);
}

app.whenReady().then(async () => {
  if (!primary) return;
  const cliEntry = fileURLToPath(import.meta.resolve("@frameshell/cli/frameshell"));
  // The shim points at this app's daemon even when its caller drops TMPDIR (Claude Desktop runs MCP servers so).
  const own = { runtime: process.execPath, cliEntry, ...(process.platform === "win32" ? {} : { socket: socketPath }) };
  await writeCliShim(binDir, await shimTarget(binDir, own, process.env, homedir()));
  protocol.handle(MEDIA_SCHEME, (request) => serveMedia(request, mediaRoots));
  protocol.handle(LIVE_SCHEME, (request) => serveLive(request, livePages));
  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => void answerDisplayMedia(request, callback));
  await panelWindows.load();
  text = strings(uiLanguage(languageChoice, app.getLocale()));
  await updater.load();
  // First start after an update: a daemon of the old version may still run (SPEC §13 "version skew after
  // update"). Packaged only: a dev build shares userData with the installed app and would stop its daemon.
  if (app.isPackaged && (await versionChanged(join(app.getPath("userData"), "last-version"), APP_VERSION))) {
    await stopStaleDaemon({ socketPath, client: `desktop/${APP_VERSION}`, cwd: homedir() }).catch(() => undefined);
  }
  registerIpc();
  buildMenu();
  updater.start();
  const startDir = projectArg(process.argv);
  const opened = [...launchPaths(process.argv, app.isPackaged ? 1 : 2, process.cwd()), ...earlyOpens];
  ready = true;
  if (startDir || opened.length === 0) createWindow(startDir);
  if (opened.length > 0) await openPaths(opened);
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("before-quit", () => (quitting = true));

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

/** The quit already waited for {@link TimelineEditor.settle}: the next `will-quit` closes the daemon link and lets the app exit. */
let editorSettled = false;

app.on("will-quit", (event) => {
  if (exitingShells.size > 0) {
    // Quit once closed windows' shells are gone: see TerminalManager.killAll.
    event.preventDefault();
    void Promise.all(exitingShells).then(() => app.quit());
    return;
  }
  if (editorSettled) {
    daemon.close();
    return;
  }
  // Wait, up to 500 ms, for an open nudge burst's transaction to commit; the daemon's auto-commit covers one that outruns it.
  event.preventDefault();
  const settled = Promise.race([editor.settle().catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 500))]);
  void settled.then(() => {
    editorSettled = true;
    // Next task, not this one: with nothing to settle this runs while Electron still handles the prevented quit,
    // which ignores a nested `app.quit()` and leaves the app running.
    setImmediate(() => app.quit());
  });
});
