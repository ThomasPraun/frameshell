import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  type DaemonConnection,
  type AssetImportResult,
  type DoctorResult,
  ErrorCode,
  type FrameFormat,
  type GcResult,
  type BatchCancelResult,
  type BatchEntry,
  type JobInfo,
  type MethodResult,
  PROPOSAL_WAIT_MAX_S,
  type PluginInfo,
  type Proposal,
  type ProposalConfigChange,
  type Progress,
  type ReviewState,
  RpcError,
  type ScriptCheckResult,
  type ScriptOutlineResult,
  type StatusResult,
  type TranscribeResult,
  type TranscribeSpeakersResult,
  type TranscribeVerifyResult,
  resolveSocketPath,
} from "@frameshell/protocol";
import { ASK_FLAGS, runAsk } from "./ask-command.js";
import { SETUP_FLAGS, runSetup } from "./setup-command.js";
import { connectOrStartDaemon } from "./daemon-client.js";
import { type JobFollower, followJobs } from "./job-follower.js";
import { CREDITS_FLAGS, CREDITS_USAGE, type CreditsInvocation, PROVENANCE_FLAGS, type ProvenanceInput, formatCreditsCheck, formatCreditsSet, parseCredits, provenanceOf } from "./credits-commands.js";
import { PEOPLE_FLAGS, PEOPLE_USAGE, type PeopleInvocation, executePeople, parsePeople } from "./people-commands.js";
import { SHOOT_FLAGS, SHOOT_USAGE, type ShootInvocation, executeShoot, parseShoot } from "./shoot-commands.js";
import { MODEL_FLAGS, MODEL_USAGE, type ModelInvocation, executeModel, parseModel } from "./model-commands.js";
import { BEATS_FLAGS, BEATS_USAGE, type BeatsInvocation, executeBeats, parseBeats } from "./beats-commands.js";
import { BRAND_FLAGS, BRAND_USAGE, type BrandInvocation, executeBrand, parseBrand } from "./brand-commands.js";
import { VOICEOVER_FLAGS, VOICEOVER_USAGE, type VoiceoverInvocation, executeVoiceover, parseVoiceover, shellWord } from "./voiceover-commands.js";
import { GENERATION_FLAGS, GENERATION_USAGE, type GenerationInvocation, executeGeneration, parseGeneration } from "./generation-commands.js";
import { SOUND_FLAGS, SOUND_USAGE, type SoundInvocation, executeSound, parseSound } from "./sound-commands.js";
import { JOB_FLAGS, JOB_USAGE, type JobInvocation, executeJob, formatJob, parseJob } from "./job-commands.js";
import { STYLE_FLAGS, STYLE_USAGE, type StyleInvocation, executeStyle, parseStyle } from "./style-commands.js";
import { EXPORT_FLAGS, EXPORT_USAGE, type ExportInvocation, executeExport, parseExport } from "./export-commands.js";
import { FORMAT_FLAGS, FORMAT_USAGE, type FormatInvocation, executeFormat, parseFormat } from "./format-commands.js";
import { BATCH_FLAGS, BATCH_USAGE, type BatchCancelInvocation, type BatchInvocation, batchOutcome, batchLabel, canceledLine, canceledRows, describeBatch, describeCancel, onInterrupt, parseBatch, waitReviews, watchCanceled } from "./batch-commands.js";
import { ANALYZE_FLAGS, ANALYZE_USAGE, type AnalyzeDiffInvocation, type AnalyzeInvocation, executeAnalyze, parseAnalyze } from "./analyze-commands.js";
import { REVIEW_FLAGS, REVIEW_USAGE, type RequirementsInvocation, type ReviewInvocation, executeRequirements, executeReview, parseReview } from "./review-commands.js";
import { formatPluginCatalog } from "./plugin-catalog.js";
import { type PathCliReport, describeCliPackage, inspectPathCli, label } from "./path-cli.js";
import { resolveAgent, resolveSession } from "./session.js";
import { FormatIdSchema } from "@frameshell/schema";
import {
  TIMELINE_COMMANDS,
  TIMELINE_OPTIONS,
  TIMELINE_USAGE,
  type TimelineInvocation,
  timelineCommandFlags,
  UsageError,
  executeTimeline,
  parseTimelineCommand,
} from "./timeline-commands.js";

/** This CLI's package, and where it comes from (see {@link describeCliPackage}). */
const SELF = describeCliPackage(fileURLToPath(new URL("..", import.meta.url)));

/**
 * Release version, used in `--version` and the handshake client id: the
 * desktop app's when the CLI ships inside it, else the CLI package's.
 */
export const CLI_VERSION: string = SELF.version ?? (createRequire(import.meta.url)("../package.json") as { version: string }).version;

const USAGE = `Usage: frameshell <command> [options]

Commands:
  init [dir] [--name <name>] [--no-skill] [--kind video|image]
                               Scaffold a project in dir (default: current directory) with the agent skill
                               in .claude/skills/frameshell/, AGENTS.md, GEMINI.md and .claude/settings.json
                               (asked first on a terminal; --no-skill: none). --kind image: a still picture,
                               the first frame, exported with \`frame\`; video tracks are its layers
  status [--json]              Show daemon, the enclosing project, jobs, rejected edits, open transactions
  doctor [--install] [--reprobe] [--json]
                               Check binaries, encoders (which H.264 encoder renders use, a speed class
                               and disk estimate) and the frameshell on PATH; exit 1 on problems.
                               --install downloads missing managed binaries first; --reprobe tests the
                               encoders again instead of using the answer cached per machine
  doctor --remove <name> [--json]
                               Delete a managed download to free disk (a package such as ffmpeg or whisper-cpp,
                               or a model id; names and sizes are listed under "Downloads" by \`doctor\`). It
                               downloads again on next use. Refused while it installs or jobs run
  import <file…> [--link] [--wait] [--source-url u --licence id --author name --title t --credit line]
                               Copy files into assets/ and queue proxies, waveforms, thumbnails.
                               --link hard-links instead of copying; --wait blocks until done
                               (exit 1 if any failed). Progress: \`frameshell status\`. A file from an outside
                               source takes --source-url, --licence and --author (one source per call): they are
                               recorded in credits.json, see \`credits\` below
  gc [--dry-run]               Delete regenerable files under .frameshell/ nothing uses any more (derived media
                               of deleted or changed assets, unused clip renders, stale temps).
                               --dry-run lists them without deleting
${CREDITS_USAGE}  plugin install <spec>        Install and pin a plugin: github:<user>/<repo>[#ref], git+<url>[#ref],
                               an npm name[@version], or a local tarball from npm pack (./name-1.0.0.tgz)
  plugin remove <name>         Unpin and uninstall a plugin
  plugin list                  List the project's plugins and what they contribute
  plugin catalog               The official plugins: what each is for, what it needs, what it downloads,
                               and whether this project has it (all optional)
  transcribe <asset>           Write transcripts/<asset>.words.json (word-level, stable word ids).
             [--provider p] [--model m] [--language l] [--yes [--confirmation token]]
                               First run downloads the engine and model (minutes, once). --model: one the
                               provider ships or one registered with \`model add\` (see \`model list\`).
                               A cloud or paid provider (openai) is refused until --yes, which you pass
                               only once the person agreed to upload the asset's audio at the cost shown
  transcribe --verify <export> [--timeline id] [--provider p] [--model m] [--language l]
                               Re-transcribe an export and list the source words lost at cuts,
                               with timeline position and clip; exit 1 if any was lost
  transcribe --speakers <asset> [--people n]
                               Find who says each word of the asset's transcript (speaker diarization,
                               local): speaker ids on its words, names in its speakers list. --people:
                               how many talk, when known. First run downloads the engine (about 95 MB)
${MODEL_USAGE}${FORMAT_USAGE}${BATCH_USAGE}${EXPORT_USAGE}  render [--preset p] [--quality draft|final] [--formats id,id] [--out file] [--timeline id] [--cover-frame [--cover-text word] [--cover-at s] [--cover-color #rrggbb]] [--loop] [--yes]
                               Export a timeline to video (default preset: export.defaultPreset,
                               else youtube-1080p; default file: exports/<timeline>-<preset>.<container>,
                               or exports/<timeline>-<format>.<container> with no --preset when the default
                               preset's aspect is not the project's).
                               --quality draft: 30 fps at most, fast encode for review rounds; final:
                               slow, bt709, AAC 320k. Both use the machine's best working encoder.
                               --formats: one file per format of the project (format list), named
                               exports/<timeline>-<format>.mp4 (with --preset or --out: <file>-<format>.mp4). Waits for the render jobs, printing progress; exit 1 if one fails.
                               --cover-frame makes frame 0 (the thumbnail platforms show) a finished
                               composition: the frame \`cover\` would pick, with its word over it,
                               replaces the first frame only; a warning says when frame 0 is black
                               --loop: a file meant to repeat (title loops, banners). Frames 0 to the
                               last, 2 ms half-sine audio fades at both ends (MP4, MOV); warns when the
                               output fps breaks the cycle, when an end is black, and, once written,
                               when the last frame repeats frame 0 (end the last key a frame earlier).
                               Refused with --cover-frame. Never changes the timeline
                               --preset gif: a silent looping GIF (loop rules always on), each format
                               fitted inside 1200x1200, 30 fps at most, over 350 frames refused,
                               over 15 MB warned; --quality does not apply
                               Blender clips (and other plugins with finals): --quality draft uses
                               their draft render, with a warning; final or no quality renders their
                               final first. Over 5 minutes estimated: refused until --yes, which you
                               pass only after the person agreed to wait
  frame --at <s> --out <file> [--timeline id] [--preset p] [--format png|jpg|webp|<format id>] [--quality 1-100]
        [--final [--yes]]
                               Write the frame showing at <s> seconds as an image, image type from the
                               extension of <file> unless --format png|jpg|webp. --format <format id> (e.g.
                               9x16): lay the frame out as that format of the project. Size: the format's
                               (default the project resolution), or the preset's. A Blender clip shows its
                               draft unless its final is cached; --final renders a final (Cycles) of this
                               one frame first (its whole final when cached). Over 5 minutes estimated:
                               refused until --yes, which you pass only once the person agreed
  cover [--text word] [--at s] [--color #rrggbb] [--out file] [--timeline id] [--preset p] [--format png|jpg|webp|<format id>] [--quality 1-100]
                               Write a cover image: a frame with one big word over it, checked readable at
                               180 px wide (warns when the word is too long). --text alone picks the frame
                               where the word is first spoken; --at picks the frame; neither: the first
                               picture. --format 9x16: in that format of the project (default the primary).
                               Default file: exports/<timeline>-cover.png (another format: <timeline>-<format>-cover.png)
${REVIEW_USAGE}${ANALYZE_USAGE}  inspect --at <s> (--point <x,y> | --px <X,Y>) [--timeline id] [--segment]
                               What a point of the frame shows: the clips under it (topmost first) and, in a
                               generated clip, the element painting it (selector, text, box, styles). --point
                               takes fractions of the frame (0.71,0.14), --px project pixels (1363,151). --segment: on a photo
                               of an image project, also write three mask PNGs of the part under the point
                               (smallest first) to .frameshell/context/ (first use downloads a ~45 MB model)
  proposal status              Review mode (the person's switch) and the open proposal waiting for their review
  proposal wait [--timeout s]  Block until the open proposal is decided (default 300 s, max 3600). Exit code:
                               0 accepted (or nothing to wait for), 3 rejected, 4 stale, 5 aborted, 6 still
                               pending after the timeout (run it again)
  proposal diff [--tx id]      Clips the open proposal adds, removes, moves or changes, per timeline
${JOB_USAGE}${PEOPLE_USAGE}${SHOOT_USAGE}${VOICEOVER_USAGE}${GENERATION_USAGE}${SOUND_USAGE}${BEATS_USAGE}${STYLE_USAGE}${BRAND_USAGE}  matte <asset>                Compute the subject matte of a video (who is in front, frame by frame), locally,
                               and print its path: a grayscale video in .frameshell/cache/mattes/, white = the
                               person. Once per file content; estimated 2 min per minute of video. First run
                               downloads 0.5 MB (plus ONNX Runtime, 33 MB, if face detection never ran)
  skill update [--force]       Update the project's copy of the agent skill (.claude/skills/frameshell) to this
                               version; an edited copy needs --force (files you added stay)
  script outline <file>        Scenes (\`## \` headings) of a Markdown script: anchors for --script-ref,
                               linked clips, frontmatter (title, target_duration, aspect)
  script check <file>          Check a shoot script (\`shoot: true\`): scenes, lines with speaker, spoken
                               words and cues, speakers vs people.json, stale source, warnings
  ask --take [--target id] [--hook]
                               Print what the person sent from the app ("Chat about this") and remove it; nothing
                               when nothing waits or the app is closed (never starts the daemon)
  ask --wait [--as name] [--timeout s]
                               Show this terminal in the app's "Chat about this" menu and block until the person
                               sends something; exit 6 when nothing came. \`frameshell ask --help\` for more
  setup claude-code [--status | --remove] [--command path]
                               Connect Claude Code (user level): the MCP server and a prompt hook that hands it
                               what the person sent from the app; backs up and changes only Frameshell's entries
  setup codex [--status | --remove] [--command path]
                               Connect Codex and the ChatGPT desktop app (~/.codex/config.toml, the
                               [mcp_servers.frameshell] table); same backup, same promise
  setup gemini [--status | --remove] [--command path]
                               Connect Gemini CLI (~/.gemini/settings.json, mcpServers.frameshell)
  mcp                          Serve MCP on stdio for agents: every operation as a typed tool, project
                               files as resources. Register: claude mcp add frameshell -- frameshell mcp
  <plugin> <command> [args…]   Run a plugin-provided command

${TIMELINE_USAGE}
Options:
  --json       Machine-readable output
  --trust      Trust this project's plugins without asking. Plugins run with full access to your machine.
  --help       Show this help
  --version    Show the CLI version
`;

const BUILTINS = new Set(["init", "status", "doctor", "import", "credits", "gc", "job", "plugin", "transcribe", "render", "frame", "cover", "review", "analyze", "inspect", "script", "proposal", "people", "shoot", "voiceover", "generation", "sound", "beats", "matte", "style", "brand", "skill", "model", "format", "batch", "export", ...TIMELINE_COMMANDS]);

/** Flags every command accepts. */
export const GLOBAL_FLAGS = ["json", "trust", "help", "version"] as const;

/** Options the parser knows that no timeline command takes (the timeline ones are in `TIMELINE_OPTIONS`). */
const NON_TIMELINE_FLAGS = ["install", "reprobe", "link", "wait", "no-skill", "no-verify", "quality", "provider", "model", "language", "verify", "speakers", "people", "point", "px", "timeout", "tx", "angle", "face", "on-screen", "onscreen", "reject", "segment", "scene", "recorded-at", "undo", "restore", "dtw", "lines", "tempo", "confirmation", "formats", "rows", "failed", "review", "active", "size", ...PROVENANCE_FLAGS, "cover-frame", "cover-text", "cover-at", "cover-color", "loop", "bars", "sections", "chords", "accents", "no-place", "range", "sheets", "platform", "every", "crop-at", "pop", "onion", "reset-edits", "variant", "seed", "pitch", "length", "role", "tier", "cuts", "which", "typing", "rate", "prompt", "prompt-file", "resolution", "reference", "lag", "max-lag", "snapshots", "no-speech", "no-faces", "full", "from-analysis", "only", "absolute-paths"] as const;

/** Flags each built-in, non-timeline command takes besides {@link GLOBAL_FLAGS}; enforced when parsing. */
const BUILTIN_FLAGS: Record<string, readonly string[]> = {
  init: ["name", "no-skill", "kind"],
  status: [],
  doctor: ["install", "reprobe", "remove"],
  import: ["link", "wait", ...PROVENANCE_FLAGS],
  ...CREDITS_FLAGS,
  gc: ["dry-run"],
  ...JOB_FLAGS,
  "plugin install": [],
  "plugin remove": [],
  "plugin list": [],
  "plugin catalog": [],
  transcribe: ["verify", "speakers", "people", "timeline", "provider", "model", "language", "yes", "confirmation"],
  render: ["preset", "formats", "quality", "out", "timeline", "cover-frame", "cover-text", "cover-at", "cover-color", "loop", "yes"],
  frame: ["at", "out", "timeline", "preset", "format", "quality", "final", "yes"],
  cover: ["text", "at", "color", "out", "timeline", "preset", "format", "quality"],
  ...REVIEW_FLAGS,
  ...ANALYZE_FLAGS,
  inspect: ["at", "point", "px", "timeline", "segment"],
  "script outline": [],
  "script check": [],
  "proposal status": [],
  "proposal wait": ["timeout"],
  "proposal diff": ["tx"],
  ...PEOPLE_FLAGS,
  ...SHOOT_FLAGS,
  ...MODEL_FLAGS,
  ...VOICEOVER_FLAGS,
  ...GENERATION_FLAGS,
  ...SOUND_FLAGS,
  ...BEATS_FLAGS,
  ...BRAND_FLAGS,
  matte: [],
  ...STYLE_FLAGS,
  ...FORMAT_FLAGS,
  ...EXPORT_FLAGS,
  ...BATCH_FLAGS,
  "skill update": ["force"],
  ask: ASK_FLAGS,
  "setup claude-code": SETUP_FLAGS,
  "setup codex": SETUP_FLAGS,
  "setup gemini": SETUP_FLAGS,
  mcp: [],
};

/**
 * Every built-in command (`status`, `clip add`, …) and the flags it takes
 * besides {@link GLOBAL_FLAGS}: the CLI surface docs and skills may name.
 * Plugin commands are not included.
 */
export function cliCommands(): ReadonlyMap<string, readonly string[]> {
  return new Map<string, readonly string[]>([...Object.entries(BUILTIN_FLAGS), ...timelineCommandFlags()]);
}

/** Process surface the CLI touches; injected so it can run in-process too. */
export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  cwd: string;
  env: NodeJS.ProcessEnv;
  /**
   * Ask the user one question and resolve with the answer. Omit when no one
   * can answer (no TTY): trust questions then fail with a `--trust` hint.
   */
  prompt?: (question: string) => Promise<string>;
}

type Invocation =
  | { kind: "init"; dir: string | undefined; name: string | undefined; skill: false | undefined; projectKind?: "video" | "image" }
  | { kind: "status" }
  | { kind: "doctor"; install: boolean; reprobe: boolean }
  | { kind: "doctor.remove"; name: string }
  | { kind: "import"; files: string[]; link: boolean; wait: boolean; provenance: ProvenanceInput }
  | { kind: "gc"; dryRun: boolean }
  | { kind: "plugin.install"; spec: string }
  | { kind: "plugin.remove"; name: string }
  | { kind: "plugin.list" }
  | { kind: "plugin.catalog" }
  | { kind: "plugin.run"; plugin: string; command: string; args: string[] }
  | { kind: "transcribe"; asset: string; provider?: string; model?: string; language?: string; yes?: true; confirmation?: string }
  | { kind: "transcribe.verify"; export: string; timeline?: string; provider?: string; model?: string; language?: string }
  | { kind: "transcribe.speakers"; asset: string; speakers?: number }
  | { kind: "render"; timeline?: string; preset?: string; quality?: "draft" | "final"; formats?: string[]; out?: string; cover?: { text?: string; at?: number; color?: string }; loop?: true; yes?: true }
  | { kind: "cover"; text?: string; at?: number; color?: string; out?: string; timeline?: string; preset?: string; projectFormat?: string; format?: FrameFormat; quality?: number }
  | { kind: "frame"; at: number; out: string; timeline?: string; preset?: string; projectFormat?: string; format?: FrameFormat; quality?: number; final?: true; yes?: true }
  | { kind: "inspect"; at: number; point: { x: number; y: number } | null; px: { x: number; y: number } | null; timeline?: string; segment: boolean }
  | { kind: "script.outline"; file: string }
  | { kind: "script.check"; file: string }
  | { kind: "proposal.status" }
  | { kind: "proposal.wait"; timeout?: number }
  | { kind: "proposal.diff"; tx?: string }
  | StyleInvocation
  | JobInvocation
  | ReviewInvocation
  | RequirementsInvocation
  | AnalyzeInvocation
  | AnalyzeDiffInvocation
  | PeopleInvocation
  | CreditsInvocation
  | ShootInvocation
  | ModelInvocation
  | VoiceoverInvocation
  | GenerationInvocation
  | SoundInvocation
  | BeatsInvocation
  | BrandInvocation
  | { kind: "matte"; asset: string }
  | FormatInvocation
  | ExportInvocation
  | BatchInvocation
  | BatchCancelInvocation
  | { kind: "skill.update"; force: boolean }
  | TimelineInvocation;

interface Flags {
  json: boolean;
  trust: boolean;
  install: boolean;
}

/**
 * Run one CLI invocation. Returns the exit code: 0 ok, 1 command failed,
 * 2 usage error (including an unknown plugin command). Never throws.
 */
export async function runCli(argv: string[], io: CliIo): Promise<number> {
  const firstWord = argv.find((arg) => !arg.startsWith("-"));
  if (firstWord === "mcp") {
    io.stderr("`frameshell mcp` serves MCP over the process's own stdin/stdout; run the `frameshell` binary.\n");
    return 2;
  }
  if (firstWord === "setup") return runSetup(argv.filter((_, index) => index !== argv.indexOf("setup")), io);
  if (firstWord === "ask") return runAsk(argv.filter((_, index) => index !== argv.indexOf("ask")), io);
  let invocation: Invocation;
  let flags: Flags;
  if (firstWord !== undefined && !BUILTINS.has(firstWord)) {
    // Plugin command: every other flag belongs to the plugin, so no strict parsing here.
    flags = { json: argv.includes("--json"), trust: argv.includes("--trust"), install: false };
    const [plugin, command, ...args] = argv.filter((arg) => arg !== "--json" && arg !== "--trust");
    if (plugin === undefined || command === undefined || plugin.startsWith("-") || command.startsWith("-")) {
      io.stderr(`Unknown command: ${argv.join(" ")}\n\n${USAGE}`);
      return 2;
    }
    invocation = { kind: "plugin.run", plugin, command, args };
  } else {
    let parsed;
    try {
      parsed = parseArgs({
        args: argv,
        allowPositionals: true,
        options: {
          ...TIMELINE_OPTIONS,
          json: { type: "boolean", default: false },
          trust: { type: "boolean", default: false },
          install: { type: "boolean", default: false },
          reprobe: { type: "boolean", default: false },
          link: { type: "boolean", default: false },
          wait: { type: "boolean", default: false },
          "dry-run": { type: "boolean", default: false },
          active: { type: "boolean", default: false },
          name: { type: "string", multiple: true },
          "no-skill": { type: "boolean", default: false },
          "no-verify": { type: "boolean", default: false },
          kind: { type: "string" },
          format: { type: "string" },
          quality: { type: "string" },
          provider: { type: "string" },
          model: { type: "string" },
          language: { type: "string" },
          verify: { type: "string" },
          speakers: { type: "string" },
          people: { type: "string" },
          preset: { type: "string" },
          point: { type: "string" },
          px: { type: "string" },
          segment: { type: "boolean", default: false },
          timeout: { type: "string" },
          tx: { type: "string" },
          angle: { type: "string" },
          face: { type: "string" },
          "on-screen": { type: "boolean", default: false },
          onscreen: { type: "boolean", default: false },
          reject: { type: "boolean", default: false },
          person: { type: "string" },
          scene: { type: "string" },
          "recorded-at": { type: "string" },
          undo: { type: "boolean", default: false },
          restore: { type: "boolean", default: false },
          dtw: { type: "string" },
          confirmation: { type: "string" },
          prompt: { type: "string" },
          "prompt-file": { type: "string" },
          resolution: { type: "string" },
          reference: { type: "string", multiple: true },
          lines: { type: "string" },
          tempo: { type: "string" },
          variant: { type: "string" },
          seed: { type: "string" },
          pitch: { type: "string" },
          length: { type: "string" },
          role: { type: "string" },
          tier: { type: "string" },
          cuts: { type: "string" },
          which: { type: "string" },
          typing: { type: "boolean", default: false },
          rate: { type: "string" },
          bars: { type: "string" },
          sections: { type: "string" },
          chords: { type: "string" },
          accents: { type: "string" },
          "no-place": { type: "boolean", default: false },
          "reset-edits": { type: "boolean", default: false },
          // A switch on `clip set` (voice chain), a voice id on `voiceover generate`.
          voice: { type: firstWord === "voiceover" ? "string" : "boolean" },
          yes: { type: "boolean", default: false },
          formats: { type: "string" },
          rows: { type: "string" },
          failed: { type: "boolean", default: false },
          review: { type: "boolean", default: false },
          size: { type: "string" },
          "source-url": { type: "string" },
          licence: { type: "string" },
          author: { type: "string" },
          title: { type: "string" },
          credit: { type: "string" },
          text: { type: "string" },
          color: { type: "string" },
          "cover-frame": { type: "boolean", default: false },
          loop: { type: "boolean", default: false },
          "absolute-paths": { type: "boolean", default: false },
          "cover-text": { type: "string" },
          "cover-at": { type: "string" },
          "cover-color": { type: "string" },
          range: { type: "string" },
          sheets: { type: "string" },
          platform: { type: "string" },
          every: { type: "string" },
          "crop-at": { type: "string" },
          pop: { type: "string" },
          onion: { type: "string" },
          lag: { type: "string" },
          "max-lag": { type: "string" },
          snapshots: { type: "string" },
          "no-speech": { type: "boolean", default: false },
          "no-faces": { type: "boolean", default: false },
          full: { type: "boolean", default: false },
          "from-analysis": { type: "string" },
          only: { type: "string" },
          help: { type: "boolean", default: false },
          version: { type: "boolean", default: false },
        },
      });
    } catch (error) {
      io.stderr(`${(error as Error).message}\n\n${USAGE}`);
      return 2;
    }
    const { positionals } = parsed;
    // Only `multicam create` and `multicam gallery` take `--name` several times (one per angle); elsewhere it is one string.
    const perAngle = positionals[0] === "multicam" && (positionals[1] === "create" || positionals[1] === "gallery");
    const names = parsed.values.name;
    if (!perAngle && names !== undefined && names.length > 1) {
      io.stderr(`--name was given ${names.length} times; \`frameshell ${positionals.slice(0, 2).join(" ")}\` takes one.\n\n${USAGE}`);
      return 2;
    }
    const values = { ...parsed.values, name: perAngle ? names : names?.[0] };
    if (values.version) {
      io.stdout(`${CLI_VERSION}\n`);
      return 0;
    }
    if (values.help || positionals.length === 0) {
      (values.help ? io.stdout : io.stderr)(USAGE);
      return values.help ? 0 : 2;
    }
    flags = { json: values.json, trust: values.trust, install: values.install };
    let builtin: Invocation | null;
    try {
      checkBuiltinFlags(positionals, values);
      builtin = TIMELINE_COMMANDS.has(positionals[0]!) ? parseTimelineCommand(positionals, values) : parseBuiltin(positionals, values as Parameters<typeof parseBuiltin>[1]);
    } catch (error) {
      if (!(error instanceof UsageError)) throw error;
      io.stderr(`${error.message}\n\n${USAGE}`);
      return 2;
    }
    if (!builtin) {
      io.stderr(`Unknown command or wrong arguments: ${positionals.join(" ")}\n\n${USAGE}`);
      return 2;
    }
    invocation = builtin;
  }

  let conn: DaemonConnection | undefined;
  try {
    conn = await connectOrStartDaemon({
      socketPath: resolveSocketPath(io.env),
      client: `cli/${CLI_VERSION}`,
      session: resolveSession(io.env),
      agent: resolveAgent(io.env),
      env: io.env,
    });
    const outcome = { code: 0 };
    const text = await execute(conn, invocation, flags, io, outcome);
    io.stdout(text);
    return outcome.code;
  } catch (error) {
    reportError(error, flags.json, io);
    return error instanceof RpcError && error.code === ErrorCode.CommandNotFound ? 2 : 1;
  } finally {
    conn?.close();
  }
}

/** Reject flags a built-in command does not take, instead of ignoring them. Timeline commands: only the flags of other commands here, their own per command in `parseTimelineCommand`. */
function checkBuiltinFlags(positionals: string[], values: Record<string, unknown>): void {
  const [command, sub] = positionals;
  // `credits` alone checks; `credits set` records.
  const key = command === "credits" ? (sub === "set" ? "credits set" : "credits") : command === "plugin" || command === "script" || command === "proposal" || command === "people" || command === "shoot" || command === "voiceover" || command === "generation" || command === "sound" || command === "beats" || command === "style" || command === "job" || command === "brand" || command === "skill" || command === "model" || command === "format" || command === "export" || (command === "review" && (sub === "require" || sub === "waive")) ? `${command} ${sub ?? ""}` : command!;
  if (TIMELINE_COMMANDS.has(command!)) {
    // Timeline flags are checked per command by `parseTimelineCommand`; these belong to other commands.
    const foreign = NON_TIMELINE_FLAGS.filter((flag) => values[flag] !== undefined && values[flag] !== false);
    if (foreign.length > 0) throw new UsageError(`\`frameshell ${command}\` does not take ${foreign.map((flag) => `--${flag}`).join(", ")}.`);
    return;
  }
  const allowed = BUILTIN_FLAGS[key];
  if (!allowed) return;
  const extra = Object.keys(values).filter(
    (flag) => values[flag] !== undefined && values[flag] !== false && !allowed.includes(flag) && !(GLOBAL_FLAGS as readonly string[]).includes(flag),
  );
  if (extra.length > 0) throw new UsageError(`\`frameshell ${key}\` does not take ${extra.map((flag) => `--${flag}`).join(", ")}.`);
}

/** A `--at`/`--cover-at` value: seconds >= 0, or undefined when the flag is absent. */
function coverAt(flag: string, value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const at = Number(value);
  if (value.trim() === "" || !Number.isFinite(at) || at < 0) throw new UsageError(`--${flag}: expected seconds >= 0, e.g. --${flag} 12.5.`);
  return at;
}

/** A `--color`/`--cover-color` value: `#rrggbb`, or undefined when the flag is absent. */
function coverColor(flag: string, value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (!/^#[0-9a-fA-F]{6}$/.test(value)) throw new UsageError(`--${flag}: expected a colour like #ffd426.`);
  return value;
}

function parseBuiltin(
  positionals: string[],
  options: {
    name?: string | undefined;
    "no-skill"?: boolean | undefined;
    "no-verify"?: boolean | undefined;
    kind?: string | undefined;
    format?: string | undefined;
    quality?: string | undefined;
    install: boolean;
    reprobe: boolean;
    remove?: boolean | undefined;
    link: boolean;
    wait: boolean;
    "dry-run": boolean;
    active?: boolean | undefined;
    provider?: string | undefined;
    model?: string | undefined;
    language?: string | undefined;
    verify?: string | undefined;
    speakers?: string | undefined;
    people?: string | undefined;
    preset?: string | undefined;
    timeline?: string | undefined;
    out?: string | undefined;
    at?: string | undefined;
    point?: string | undefined;
    px?: string | undefined;
    timeout?: string | undefined;
    tx?: string | undefined;
    speaker?: string | undefined;
    angle?: string | undefined;
    face?: string | undefined;
    "on-screen"?: boolean | undefined;
    onscreen?: boolean | undefined;
    reject?: boolean | undefined;
    person?: string | undefined;
    segment?: boolean | undefined;
    scene?: string | undefined;
    "recorded-at"?: string | undefined;
    undo?: boolean | undefined;
    restore?: boolean | undefined;
    "no-snap"?: boolean | undefined;
    force?: boolean | undefined;
    replace?: boolean | undefined;
    "from-analysis"?: string | undefined;
    only?: string | undefined;
    start?: string | undefined;
    gap?: string | string[] | undefined;
    dtw?: string | undefined;
    lines?: string | undefined;
    tempo?: string | undefined;
    confirmation?: string | undefined;
    prompt?: string | undefined;
    "prompt-file"?: string | undefined;
    resolution?: string | undefined;
    reference?: string[] | undefined;
    bpm?: string | undefined;
    variant?: string | undefined;
    seed?: string | undefined;
    pitch?: string | undefined;
    length?: string | undefined;
    role?: string | undefined;
    tier?: string | undefined;
    cuts?: string | undefined;
    which?: string | undefined;
    typing?: boolean | undefined;
    rate?: string | undefined;
    bars?: string | undefined;
    sections?: string | undefined;
    chords?: string | undefined;
    accents?: string | undefined;
    meter?: string | undefined;
    "no-place"?: boolean | undefined;
    from?: string | undefined;
    to?: string | undefined;
    offset?: string | undefined;
    gain?: string | undefined;
    track?: string | string[] | undefined;
    "reset-edits"?: boolean | undefined;
    voice?: string | boolean | undefined;
    yes?: boolean | undefined;
    final?: boolean | undefined;
    formats?: string | undefined;
    rows?: string | undefined;
    failed: boolean;
    review?: boolean | undefined;
    size?: string | undefined;
    index?: string | undefined;
    "source-url"?: string | undefined;
    licence?: string | undefined;
    author?: string | undefined;
    title?: string | undefined;
    credit?: string | undefined;
    text?: string | undefined;
    color?: string | undefined;
    "cover-frame"?: boolean | undefined;
    "absolute-paths"?: boolean | undefined;
    loop?: boolean | undefined;
    "cover-text"?: string | undefined;
    "cover-at"?: string | undefined;
    "cover-color"?: string | undefined;
    file?: string | undefined;
    range?: string | undefined;
    sheets?: string | undefined;
    every?: string | undefined;
    "crop-at"?: string | undefined;
    pop?: string | undefined;
    onion?: string | undefined;
    speed?: string | undefined;
    threshold?: string | undefined;
    lag?: string | undefined;
    "max-lag"?: string | undefined;
    snapshots?: string | undefined;
    "no-speech"?: boolean | undefined;
    "no-faces"?: boolean | undefined;
    full?: boolean | undefined;
  },
): Invocation | null {
  const [command, ...rest] = positionals;
  if (command === "voiceover") return parseVoiceover(rest, options);
  if (command === "generation") return parseGeneration(rest, options);
  if (command === "sound") return parseSound(rest, options);
  if (command === "beats") return parseBeats(rest, options);
  if (command === "people") return parsePeople(rest, options);
  if (command === "credits") return parseCredits(rest, options);
  if (command === "shoot") return parseShoot(rest, options);
  if (command === "model") return parseModel(rest, options);
  if (command === "matte") return rest.length === 1 ? { kind: "matte", asset: rest[0]! } : null;
  if (command === "style") return parseStyle(rest, options);
  if (command === "job") return parseJob(rest, options);
  if (command === "brand") return parseBrand(rest, options);
  if (command === "format") return parseFormat(rest, options);
  if (command === "export") return parseExport(rest, options);
  if (command === "batch") return parseBatch(rest, options);
  if (command === "review") return parseReview(rest, options);
  if (command === "analyze") return parseAnalyze(rest, options);
  if (command === "skill") return rest.length === 1 && rest[0] === "update" ? { kind: "skill.update", force: options.force === true } : null;
  if (command === "inspect") {
    if (rest.length > 0) return null;
    const at = Number(options.at);
    if (options.at === undefined || options.at.trim() === "" || !Number.isFinite(at) || at < 0) {
      throw new UsageError("`frameshell inspect` needs --at <seconds> (a number >= 0), e.g. --at 12.5.");
    }
    if ((options.point === undefined) === (options.px === undefined)) {
      throw new UsageError("`frameshell inspect` needs one of --point <x,y> (fractions of the frame, e.g. 0.71,0.14) or --px <X,Y> (project pixels).");
    }
    const pair = (flag: "point" | "px", text: string) => {
      const parts = text.split(",").map((part) => Number(part.trim()));
      if (parts.length !== 2 || parts.some((n) => !Number.isFinite(n) || n < 0) || (flag === "point" && parts.some((n) => n > 1))) {
        throw new UsageError(`--${flag} takes two numbers x,y${flag === "point" ? " from 0 to 1" : " >= 0"}, e.g. --${flag} ${flag === "point" ? "0.71,0.14" : "1363,151"}.`);
      }
      return { x: parts[0]!, y: parts[1]! };
    };
    return {
      kind: "inspect",
      at,
      point: options.point !== undefined ? pair("point", options.point) : null,
      px: options.px !== undefined ? pair("px", options.px) : null,
      ...(options.timeline ? { timeline: options.timeline } : {}),
      segment: options.segment === true,
    };
  }
  if (command === "cover") {
    if (rest.length > 0) return null;
    const { preset, timeline, out, text } = options;
    const at = coverAt("at", options.at);
    const color = coverColor("color", options.color);
    // As for `frame`: --format names the image type or, for anything else, a format of the project (#825).
    const format = options.format === "png" || options.format === "jpg" || options.format === "webp" ? options.format : undefined;
    const projectFormat = options.format !== undefined && format === undefined ? options.format : undefined;
    if (projectFormat !== undefined && !FormatIdSchema.safeParse(projectFormat).success) {
      throw new UsageError(`--format: expected png, jpg, webp or a format id of the project (e.g. 9x16), got "${projectFormat}".`);
    }
    const quality = options.quality === undefined ? undefined : Number(options.quality);
    if (quality !== undefined && (!Number.isInteger(quality) || quality < 1 || quality > 100)) {
      throw new UsageError("--quality: expected an integer from 1 to 100.");
    }
    return {
      kind: "cover",
      ...(text !== undefined ? { text } : {}),
      ...(at !== undefined ? { at } : {}),
      ...(color !== undefined ? { color } : {}),
      ...(out ? { out } : {}),
      ...(timeline ? { timeline } : {}),
      ...(preset ? { preset } : {}),
      ...(projectFormat ? { projectFormat } : {}),
      ...(format ? { format } : {}),
      ...(quality !== undefined ? { quality } : {}),
    };
  }
  if (command === "render" || command === "frame") {
    if (rest.length > 0) return null;
    const { preset, timeline, out } = options;
    const common = { ...(timeline ? { timeline } : {}), ...(preset ? { preset } : {}) };
    if (command === "render") {
      const parts = { text: options["cover-text"], at: coverAt("cover-at", options["cover-at"]), color: coverColor("cover-color", options["cover-color"]) };
      if (options["cover-frame"] !== true && Object.values(parts).some((value) => value !== undefined)) {
        throw new UsageError("`frameshell render` takes --cover-text, --cover-at and --cover-color only with --cover-frame.");
      }
      const cover = options["cover-frame"] === true ? Object.fromEntries(Object.entries(parts).filter(([, value]) => value !== undefined)) : null;
      const formats = options.formats?.split(",").map((id) => id.trim()).filter((id) => id !== "");
      if (formats !== undefined && formats.length === 0) throw new UsageError("--formats takes format ids separated by commas, e.g. --formats 16x9,9x16.");
      const { quality } = options;
      if (quality !== undefined && quality !== "draft" && quality !== "final") {
        throw new UsageError(`--quality: expected draft or final, got "${quality}".`);
      }
      return { kind: "render", ...common, ...(quality ? { quality } : {}), ...(formats ? { formats } : {}), ...(out ? { out } : {}), ...(cover ? { cover } : {}), ...(options.loop ? { loop: true as const } : {}), ...(options.yes ? { yes: true as const } : {}) };
    }
    const at = Number(options.at);
    if (options.at === undefined || options.at.trim() === "" || !Number.isFinite(at) || at < 0) {
      throw new UsageError("`frameshell frame` needs --at <seconds> (a number >= 0), e.g. --at 12.5.");
    }
    if (!out) throw new UsageError("`frameshell frame` needs --out <file.png>.");
    if (options.yes && !options.final) throw new UsageError("`frameshell frame` takes --yes only with --final: it agrees to wait for final renders.");
    // --format names the image type or, for anything else, a format of the project (ADR 0027): their ids never clash.
    const image = options.format === "png" || options.format === "jpg" || options.format === "webp" ? options.format : undefined;
    const projectFormat = options.format !== undefined && image === undefined ? options.format : undefined;
    if (projectFormat !== undefined && !FormatIdSchema.safeParse(projectFormat).success) {
      throw new UsageError(`--format: expected png, jpg, webp or a format id of the project (e.g. 9x16), got "${projectFormat}".`);
    }
    const format = image;
    const quality = options.quality === undefined ? undefined : Number(options.quality);
    if (quality !== undefined && (!Number.isInteger(quality) || quality < 1 || quality > 100)) {
      throw new UsageError("--quality: expected an integer from 1 to 100.");
    }
    return {
      kind: "frame",
      at,
      out,
      ...common,
      ...(projectFormat ? { projectFormat } : {}),
      ...(format ? { format } : {}),
      ...(quality !== undefined ? { quality } : {}),
      ...(options.final ? { final: true as const } : {}),
      ...(options.yes ? { yes: true as const } : {}),
    };
  }
  if (command === "transcribe") {
    const { provider, model, language } = options;
    const confirmation = options.confirmation?.trim();
    if (options.confirmation !== undefined && confirmation === "") throw new UsageError("--confirmation: expected the token the ConfirmationRequired refusal printed.");
    if (confirmation !== undefined && !options.yes) throw new UsageError("--confirmation goes with --yes: it binds the confirmation to the ask the person saw.");
    if (options.yes && (options.speakers !== undefined || options.verify !== undefined)) {
      throw new UsageError("--yes goes with `frameshell transcribe <asset>`: only a transcription of an asset may upload audio.");
    }
    if (options.speakers !== undefined) {
      if (rest.length > 0) throw new UsageError("`frameshell transcribe --speakers <asset>` takes the asset as the flag's value, nothing else.");
      if (options.verify !== undefined || provider || model || language || options.timeline) {
        throw new UsageError("`frameshell transcribe --speakers <asset>` takes only --people.");
      }
      const people = options.people === undefined ? undefined : Number(options.people);
      if (people !== undefined && (!Number.isInteger(people) || people < 1 || people > 32)) {
        throw new UsageError(`--people takes how many people talk, a whole number from 1 to 32, got "${options.people}".`);
      }
      return { kind: "transcribe.speakers", asset: options.speakers, ...(people !== undefined ? { speakers: people } : {}) };
    }
    if (options.people !== undefined) throw new UsageError("--people goes with `frameshell transcribe --speakers <asset>`.");
    if (options.verify !== undefined) {
      if (rest.length > 0) throw new UsageError("`frameshell transcribe --verify <export>` takes no asset: it checks the export against every clip.");
      return {
        kind: "transcribe.verify",
        export: options.verify,
        ...(options.timeline ? { timeline: options.timeline } : {}),
        ...(provider ? { provider } : {}),
        ...(model ? { model } : {}),
        ...(language ? { language } : {}),
      };
    }
    if (rest.length !== 1) return null;
    return {
      kind: "transcribe",
      asset: rest[0]!,
      ...(provider ? { provider } : {}),
      ...(model ? { model } : {}),
      ...(language ? { language } : {}),
      ...(options.yes ? { yes: true as const } : {}),
      ...(confirmation !== undefined ? { confirmation } : {}),
    };
  }
  if (command === "proposal") {
    if (rest.length !== 1) return null;
    if (rest[0] === "status") return { kind: "proposal.status" };
    if (rest[0] === "diff") return { kind: "proposal.diff", ...(options.tx ? { tx: options.tx } : {}) };
    if (rest[0] !== "wait") return null;
    if (options.timeout === undefined) return { kind: "proposal.wait" };
    const timeout = Number(options.timeout);
    if (options.timeout.trim() === "" || !Number.isFinite(timeout) || timeout <= 0 || timeout > PROPOSAL_WAIT_MAX_S) {
      throw new UsageError(`--timeout takes seconds from above 0 to ${PROPOSAL_WAIT_MAX_S}, e.g. --timeout 120.`);
    }
    return { kind: "proposal.wait", timeout };
  }
  if (command === "script") {
    if (rest.length !== 2) return null;
    if (rest[0] === "outline") return { kind: "script.outline", file: rest[1]! };
    if (rest[0] === "check") return { kind: "script.check", file: rest[1]! };
    return null;
  }
  if (command === "init" && rest.length <= 1) {
    const projectKind = options.kind;
    if (projectKind !== undefined && projectKind !== "video" && projectKind !== "image") {
      throw new UsageError(`--kind: expected video or image, got "${projectKind}".`);
    }
    return { kind: "init", dir: rest[0], name: options.name, skill: options["no-skill"] ? false : undefined, ...(projectKind ? { projectKind } : {}) };
  }
  if (command === "status" && rest.length === 0) return { kind: "status" };
  if (command === "doctor" && options.remove && rest.length === 1 && !options.install && !options.reprobe) return { kind: "doctor.remove", name: rest[0]! };
  if (command === "doctor" && !options.remove && rest.length === 0) return { kind: "doctor", install: options.install, reprobe: options.reprobe };
  if (command === "import" && rest.length > 0) return { kind: "import", files: rest, link: options.link, wait: options.wait, provenance: provenanceOf(options) };
  if (command === "gc" && rest.length === 0) return { kind: "gc", dryRun: options["dry-run"] };
  if (command !== "plugin") return null;
  const [sub, arg, ...extra] = rest;
  if (extra.length > 0) return null;
  if (sub === "install" && arg) return { kind: "plugin.install", spec: arg };
  if (sub === "remove" && arg) return { kind: "plugin.remove", name: arg };
  if (sub === "list" && !arg) return { kind: "plugin.list" };
  if (sub === "catalog" && !arg) return { kind: "plugin.catalog" };
  return null;
}

/** Runs the invocation and returns what to print on stdout. Sets `outcome.code` when the command succeeded but reports failure. */
async function execute(conn: DaemonConnection, inv: Invocation, flags: Flags, io: CliIo, outcome: { code: number }): Promise<string> {
  const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
  const cwd = io.cwd;
  switch (inv.kind) {
    case "init": {
      const dir = resolve(cwd, inv.dir ?? ".");
      const agentSkill = inv.skill ?? (await offerSkill(io));
      const result = await conn.request("project.init", {
        dir,
        agentSkill,
        ...(inv.name ? { name: inv.name } : {}),
        ...(inv.projectKind ? { kind: inv.projectKind } : {}),
      });
      if (flags.json) return json(result);
      const skillDir = `${SKILL_DIR}/`;
      const skill = result.created.some((path) => path.startsWith(skillDir))
        ? `Agent skill: ${skillDir} (Claude Code and compatible agents load it from there)\n`
        : "";
      return (
        `Created project "${result.project.name}" in ${result.project.dir}\n` +
        result.created
          .filter((path) => !path.startsWith(skillDir))
          .map((path) => `  ${path}\n`)
          .join("") +
        skill
      );
    }
    case "status": {
      const status = await conn.request("status", { cwd });
      return flags.json ? json(status) : formatStatus(status, cwd);
    }
    case "doctor": {
      if (flags.install && !flags.json) io.stderr("Installing missing managed binaries; first download can take minutes...\n");
      const report = await conn.request("doctor", { cwd, install: inv.install, reprobe: inv.reprobe });
      if (report.problems.length > 0) outcome.code = 1;
      // Which `frameshell` this shell runs: only the CLI sees the caller's PATH. Advice, never a problem.
      const command = inspectPathCli(SELF, process.env);
      return flags.json ? json({ ...report, command }) : formatDoctor(report, command);
    }
    case "doctor.remove": {
      const result = await conn.request("binaries.remove", { name: inv.name });
      if (flags.json) return json(result);
      return result.removed
        ? `Removed ${result.name}${result.versions.length > 0 ? ` (${result.versions.join(", ")})` : ""}: freed ${formatBytes(result.bytes)}. It downloads again when something needs it.\n`
        : `${result.name} is not on disk: nothing to remove.\n`;
    }
    case "import": {
      const files = inv.files.map((file) => resolve(cwd, file));
      const follower = inv.wait ? await followJobs(conn, cwd) : undefined;
      const result = await conn.request("asset.import", { cwd, files, mode: inv.link ? "link" : "copy", ...inv.provenance });
      if (!follower) return flags.json ? json(result) : formatImport(result);
      const jobs = await waitForJobs(follower, result.imported.map((entry) => entry.job.id), flags.json ? undefined : io);
      const imported = result.imported.map((entry) => ({ ...entry, job: jobs.get(entry.job.id) ?? entry.job }));
      if (imported.some((entry) => entry.job.state !== "done")) outcome.code = 1;
      return flags.json ? json({ ...result, imported }) : formatImport({ ...result, imported });
    }
    case "credits.check": {
      const result = await conn.request("credits.check", { cwd });
      if (!result.ok) outcome.code = 1;
      return flags.json ? json(result) : formatCreditsCheck(result);
    }
    case "credits.set": {
      const result = await conn.request("credits.set", { cwd, asset: inv.asset, ...inv.provenance });
      return flags.json ? json(result) : formatCreditsSet(result);
    }
    case "gc": {
      const result = await conn.request("gc", { cwd, dryRun: inv.dryRun });
      return flags.json ? json(result) : formatGc(result);
    }
    case "plugin.install": {
      await settleTrust(conn, flags, io);
      const result = await conn.request("plugin.install", { cwd, spec: inv.spec });
      if (flags.json) return json(result);
      const skills = result.skills.length > 0 ? `  agent skills: ${result.skills.join(", ")}\n` : "";
      const warnings = result.warnings.map((warning) => `  warning: ${warning}\n`).join("");
      return `Installed ${result.name} in ${result.dir}\n  pinned: ${result.pin}\n${formatContributions(result.plugin, "  ")}${skills}${warnings}`;
    }
    case "plugin.remove": {
      const result = await conn.request("plugin.remove", { cwd, name: inv.name });
      if (flags.json) return json(result);
      const skills = result.skills.length > 0 ? `  unlinked agent skills: ${result.skills.join(", ")}\n` : "";
      return `Removed ${result.name} (was ${result.pin}) from ${result.dir}\n${skills}`;
    }
    case "plugin.list": {
      await settleTrust(conn, flags, io);
      const result = await conn.request("plugin.list", { cwd });
      return flags.json ? json(result) : formatPluginList(result);
    }
    case "plugin.catalog": {
      const result = await conn.request("plugin.catalog", { cwd });
      return flags.json ? json(result) : formatPluginCatalog(result);
    }
    case "transcribe": {
      await settleTrust(conn, flags, io);
      const { kind: _kind, ...params } = inv;
      const result = await conn
        .request("transcribe", { cwd, ...params }, flags.json ? {} : { onProgress: progressPrinter(io) })
        .catch((error: unknown) => {
          throw withTranscribeConfirmation(error, inv);
        });
      return flags.json ? json(result) : formatTranscribe(result);
    }
    case "matte": {
      const result = await conn.request("matte.prepare", { cwd, asset: inv.asset }, flags.json ? {} : { onProgress: progressPrinter(io) });
      if (flags.json) return json(result);
      const how = result.cached ? "cached" : `made in ${result.seconds} s`;
      const full = result.full ? `  full size for export: ${result.full.matte}, ${result.full.size.width}x${result.full.size.height}\n` : "";
      return `${result.matte}\n  ${result.asset}: ${result.frames} frames at ${result.fps} fps, ${result.size.width}x${result.size.height}, ${result.model}, ${how}\n${full}`;
    }
    case "script.outline": {
      const result = await conn.request("script.outline", { cwd, file: inv.file });
      return flags.json ? json(result) : formatOutline(result);
    }
    case "script.check": {
      const result = await conn.request("script.check", { cwd, file: inv.file });
      return flags.json ? json(result) : formatCheck(result);
    }
    case "review":
      return executeReview(conn, inv, cwd, flags.json, outcome);
    case "review.require":
    case "review.waive":
      return executeRequirements(conn, inv, cwd, flags.json);
    case "analyze":
    case "analyze.diff":
      return executeAnalyze(conn, inv, cwd, flags.json);
    case "job.list":
    case "job.cancel":
      return executeJob(conn, inv, cwd, flags.json);
    case "style.show":
    case "style.set":
    case "style.apply":
    case "style.save":
    case "style.list":
      return executeStyle(conn, inv, cwd, flags.json);
    case "proposal.status": {
      const result = await conn.request("proposal.status", { cwd });
      return flags.json ? json(result) : formatProposalStatus(result);
    }
    case "proposal.wait": {
      const result = await conn.request("proposal.wait", { cwd, ...(inv.timeout !== undefined ? { timeout: inv.timeout } : {}) });
      outcome.code = PROPOSAL_EXIT_CODES[result.outcome];
      return flags.json ? json(result) : formatProposalWait(result);
    }
    case "people.list":
    case "people.add":
    case "people.rename":
    case "people.remove":
    case "people.link":
    case "people.unlink":
    case "people.scan":
      return executePeople(conn, inv, cwd, flags.json, flags.json ? undefined : progressPrinter(io));
    case "shoot.status":
    case "shoot.add":
    case "shoot.accept":
    case "shoot.choose":
    case "shoot.discard":
    case "shoot.assemble":
      return executeShoot(conn, inv, cwd, flags.json);
    case "format.list":
    case "format.add":
    case "format.remove":
      return executeFormat(conn, inv, cwd, flags.json);
    case "export.otio":
    case "export.premiereXml":
      return executeExport(conn, inv, cwd, flags.json);
    case "model.list":
    case "model.add":
    case "model.remove":
    case "model.default":
    case "transcription.set":
      return executeModel(conn, inv, {
        cwd,
        json: flags.json,
        settleTrust: () => settleTrust(conn, flags, io),
        progress: flags.json ? undefined : progressPrinter(io),
      });
    case "sound.sfx":
    case "sound.place":
    case "sound.music":
      return executeSound(conn, inv, cwd, flags.json);
    case "beats.measure":
    case "beats.show":
      return executeBeats(conn, inv, cwd, flags.json, flags.json ? undefined : progressPrinter(io));
    case "brand.capture":
    case "brand.importFigma":
    case "brand.show":
      return executeBrand(conn, inv, cwd, flags.json, flags.json ? undefined : progressPrinter(io));
    case "generation.list":
      return executeGeneration(conn, inv, cwd, flags.json);
    case "generation.models":
    case "generation.create":
    case "generation.resume":
      await settleTrust(conn, flags, io);
      return executeGeneration(conn, inv, cwd, flags.json);
    case "voiceover.place":
      return executeVoiceover(conn, inv, cwd, flags.json, undefined);
    case "voiceover.generate":
    case "voiceover.captions":
      await settleTrust(conn, flags, io);
      return executeVoiceover(conn, inv, cwd, flags.json, flags.json ? undefined : progressPrinter(io));
    case "skill.update": {
      const result = await conn.request("skill.update", { cwd, force: inv.force });
      if (flags.json) return json(result);
      const changed = [...result.written.map((file) => `  wrote ${file}`), ...result.removed.map((file) => `  removed ${file}`)];
      if (changed.length > 0) return `Agent skill ${result.dir} updated:\n${changed.join("\n")}\n`;
      return `${skillLine(result) ?? `Agent skill ${result.dir} is current.`}\n`;
    }
    case "people.ranges":
    case "people.tune":
      return executePeople(conn, inv, cwd, flags.json);
    case "people.suggest":
    case "people.confirm":
      return executePeople(conn, inv, cwd, flags.json, flags.json ? undefined : progressPrinter(io));
    case "proposal.diff": {
      const result = await conn.request("proposal.diff", { cwd, ...(inv.tx ? { tx: inv.tx } : {}) });
      return flags.json ? json(result) : formatProposalDiff(result);
    }
    case "transcribe.speakers": {
      const result = await conn.request(
        "transcribe.speakers",
        { cwd, asset: inv.asset, ...(inv.speakers !== undefined ? { speakers: inv.speakers } : {}) },
        flags.json ? {} : { onProgress: progressPrinter(io) },
      );
      return flags.json ? json(result) : formatSpeakers(result);
    }
    case "transcribe.verify": {
      await settleTrust(conn, flags, io);
      const { kind: _kind, export: file, ...params } = inv;
      const result = await conn.request(
        "transcribe.verify",
        { cwd, export: resolve(cwd, file), ...params },
        flags.json ? {} : { onProgress: progressPrinter(io) },
      );
      if (result.lost.length > 0) outcome.code = 1;
      return flags.json ? json(result) : formatVerify(result);
    }
    case "timeline": {
      // Adapter clips need the project's plugins loaded, which may need a trust decision.
      const { type, props } = inv.params;
      if (props !== undefined || inv.method === "clip.verify" || inv.method === "clip.textFit" || (typeof type === "string" && type !== "media" && type !== "timeline")) {
        await settleTrust(conn, flags, io);
      }
      const long = (inv.method === "multicam.faces" || inv.method === "clip.reframe") && !flags.json;
      return executeTimeline(conn, inv, cwd, flags.json, long ? progressPrinter(io) : undefined, outcome);
    }
    case "render": {
      // Plugin presets load only for trusted projects.
      await settleTrust(conn, flags, io);
      const { kind: _kind, out, ...params } = inv;
      const follower = await followJobs(conn, cwd);
      const result = await conn.request("render", { cwd, ...params, ...(out ? { out: resolve(cwd, out) } : {}) });
      if (!flags.json) {
        for (const [index, render] of result.renders.entries()) {
          const format = params.formats ? ` [${render.format}]` : "";
          io.stderr(
            `Rendering timelines/${result.timeline}.json${format} -> ${render.output}\n` +
              `  ${render.preset}${result.quality ? ` (${result.quality})` : ""} · ${result.encoder} · ${render.width}x${render.height} · ${result.fps} fps · ${result.duration} s · ` +
              `${render.segments} segment(s) · ${result.loudness} LUFS (job ${render.job.id})\n` +
              (index === 0 ? result.warnings : render.warnings).map((warning) => `  warning: ${warning}\n`).join(""),
          );
        }
      }
      const ids = result.renders.map((render) => render.job.id);
      const finished = await waitForJobs(follower, ids, flags.json ? undefined : io);
      const renders = result.renders.map((render) => ({ ...render, job: finished.get(render.job.id) ?? render.job }));
      if (renders.some((render) => render.job.state !== "done")) outcome.code = 1;
      if (flags.json) return json({ ...result, job: renders[0]!.job, renders });
      return renders
        .map((render) => (render.job.state === "done" ? `Rendered ${render.output}\n${render.job.warnings.map((warning) => `  warning: ${warning}\n`).join("")}` : `Render failed: ${render.output}: ${render.job.error ?? render.job.state}\n`))
        .join("");
    }
    case "batch.cancel": {
      const result = await conn.request("batch.cancel", { cwd, file: resolve(cwd, inv.file), ...(inv.out ? { out: resolve(cwd, inv.out) } : {}) });
      return flags.json ? json(result) : describeCancel(result);
    }
    case "batch": {
      // Plugin presets and adapter props schemas load only for trusted projects.
      await settleTrust(conn, flags, io);
      const params = {
        cwd,
        file: resolve(cwd, inv.file),
        ...(inv.out ? { out: resolve(cwd, inv.out) } : {}),
        ...(inv.formats ? { formats: inv.formats } : {}),
        ...(inv.rows ? { rows: inv.rows } : {}),
        ...(inv.failed ? { failed: true } : {}),
        ...(inv.force ? { force: true } : {}),
        ...(inv.review ? { review: true } : {}),
        ...(inv.yes ? { yes: true } : {}),
      };
      if (inv.dryRun) {
        const result = await conn.request("batch.render", { ...params, dryRun: true });
        return flags.json ? json(result) : describeBatch(result);
      }
      const follower = await followJobs(conn, cwd);
      const result = await conn.request("batch.render", { ...params, dryRun: false });
      if (!flags.json) io.stderr(describeBatch(result));
      // Only the renders this call queued; rows it left alone keep their earlier entries.
      const queued = result.entries.filter((entry) => entry.status === "queued" || entry.status === "running");
      const rows = new Map(queued.map((entry) => [entry.output, entry]));
      const last = new Map<string, string>();
      // Ctrl-C asks the daemon to cancel the batch, and another `batch cancel` marks its manifest: either way the rows
      // kept from starting have no job, so waiting for their files would never end.
      const interrupt = onInterrupt();
      const watch = result.manifest ? watchCanceled(result.manifest) : null;
      const stop: { entries?: BatchEntry[]; result?: BatchCancelResult } = {};
      const stopped = Promise.race([
        interrupt.interrupted
          .then(() => conn.request("batch.cancel", { cwd, file: params.file, out: result.out }))
          // A batch that ended already has nothing to cancel: keep waiting for the jobs' last news.
          .then((answer) => void ((stop.result = answer), (stop.entries = answer.entries)), () => new Promise<never>(() => {})),
        (watch?.canceled ?? new Promise<BatchEntry[]>(() => {})).then((entries) => void (stop.entries = entries)),
      ]);
      const finished = await Promise.race([
        follower.waitOutputs([...rows.keys()], (job) => {
          if (flags.json) return;
          const line = `${batchLabel(rows.get(job.output!)!)}: ${formatJob(job)}`;
          if (last.get(job.id) !== line) io.stderr(`${line}\n`);
          last.set(job.id, line);
        }),
        stopped.then(() => new Map<string, JobInfo>()),
      ]).finally(() => {
        interrupt.dispose();
        watch?.stop();
      });
      const rendered = new Set(rows.keys());
      if (stop.entries) {
        // The manifest as the cancel left it: rows never queued are canceled there, and the CLI saw no job of theirs.
        outcome.code = 1;
        const ran = stop.entries.filter((entry) => rendered.has(entry.output));
        const summary = stop.result ? describeCancel(stop.result) : `${canceledLine(params.file, canceledRows(stop.entries))}. Manifest: ${result.manifest}\n`;
        return flags.json ? json({ ...result, entries: stop.entries, state: "canceled", canceled: canceledRows(stop.entries) }) : `${batchOutcome(ran)}${summary}`;
      }
      const entries = result.entries.map((entry) => {
        const job = finished.get(entry.output);
        return job ? { ...entry, job: job.id, status: job.state, error: job.error, startedAt: job.startedAt, finishedAt: job.finishedAt, duration: seconds(job) } : entry;
      });
      // The reviews run after the renders: their verdicts are read from the manifest once it says `done`.
      const reviews = inv.review && result.manifest ? new Map((await waitReviews(result.manifest)).map((entry) => [entry.output, entry.review])) : null;
      const reviewed = reviews ? entries.map((entry) => (reviews.has(entry.output) ? { ...entry, review: reviews.get(entry.output) ?? null } : entry)) : entries;
      // Rows left alone whose earlier renders only get their review now are reported too.
      const pending = new Set(result.entries.filter((entry) => entry.review?.state === "pending").map((entry) => entry.output));
      const ran = reviewed.filter((entry) => rendered.has(entry.output) || pending.has(entry.output));
      if (ran.some((entry) => entry.status !== "done" || entry.review?.verdict === "fail")) outcome.code = 1;
      return flags.json ? json({ ...result, entries: reviewed }) : `${batchOutcome(ran)}${result.manifest ? `Manifest: ${result.manifest}\n` : ""}`;
    }
    case "cover": {
      const { kind: _kind, out, ...params } = inv;
      const result = await conn.request("cover", { cwd, ...params, ...(out ? { out: resolve(cwd, out) } : {}) }).catch((error: unknown) => {
        if (error instanceof RpcError && error.code === ErrorCode.FormatNotFound) {
          throw new RpcError(error.code, `${error.message} --format also takes the image types png, jpg and webp.`, error.data);
        }
        throw error;
      });
      if (flags.json) return json(result);
      const ok = result.readability?.readable !== false;
      return (
        `Wrote ${result.path} (frame ${result.frame} at ${result.at} s, ${result.width}x${result.height}` +
        `${result.text ? `, "${result.text}"` : ""})\n` +
        (result.readability
          ? `${ok ? "Readable" : "Not readable"} at ${result.readability.thumbnailWidth} px wide: capitals ${result.readability.capHeight} px tall (least ${result.readability.minCapHeight}).\n`
          : "") +
        result.warnings.map((warning) => `warning: ${warning}\n`).join("")
      );
    }
    case "frame": {
      const { kind: _kind, out, ...params } = inv;
      const result = await conn.request("frame", { cwd, ...params, out: resolve(cwd, out) }).catch((error: unknown) => {
        // `--format gif` meant an image type more likely than a format of the project.
        if (error instanceof RpcError && error.code === ErrorCode.FormatNotFound) {
          throw new RpcError(error.code, `${error.message} --format also takes the image types png, jpg and webp.`, error.data);
        }
        throw error;
      });
      return flags.json
        ? json(result)
        : `Wrote ${result.path} (frame ${result.frame} at ${result.at} s, ${result.clip ?? "gap"}, ${result.width}x${result.height}` +
            `${params.projectFormat ? `, format ${result.projectFormat}` : ""})\n` +
            result.warnings.map((warning) => `warning: ${warning}\n`).join("");
    }
    case "inspect": {
      const where = inv.point ? { ...inv.point, unit: "fraction" as const } : { ...inv.px!, unit: "pixel" as const };
      const result = await conn.request(
        "inspect.point",
        { cwd, ...(inv.timeline ? { timeline: inv.timeline } : {}), at: inv.at, ...where, ...(inv.segment ? { segment: true } : {}) },
        flags.json || !inv.segment ? {} : { onProgress: progressPrinter(io) },
      );
      return flags.json ? json(result) : describePoint(result);
    }
    case "plugin.run": {
      await settleTrust(conn, flags, io);
      const result = await conn.request("plugin.run", { cwd, plugin: inv.plugin, command: inv.command, args: inv.args });
      if (result.failed) outcome.code = 1;
      if (flags.json) return json(result);
      if (result.output !== null) return result.output.endsWith("\n") ? result.output : `${result.output}\n`;
      return result.data === null || result.data === undefined ? "" : json(result.data);
    }
  }
}

/** `frameshell inspect` for people: the layers under the point, then the element and its parents. */
function describePoint(result: MethodResult<"inspect.point">): string {
  const lines = [`Point ${result.x},${result.y} (${result.pixel.x},${result.pixel.y} px) at ${result.at} s (frame ${result.frame}) of ${result.timeline}`];
  if (result.layers.length === 0) lines.push("  black: no clip there");
  for (const layer of result.layers) {
    const note = layer.clip === result.target ? "seen" : layer.paints ? "under" : "transparent there";
    lines.push(`  ${layer.clip} ${layer.type} (${note})`);
  }
  const [element, ...parents] = result.elements;
  if (element) {
    const file = element.adapter?.["source"];
    const components = element.adapter?.["components"];
    lines.push(`Element of ${result.target}: ${element.selector}${element.text ? ` "${element.text}"` : ""}`);
    lines.push(`  <${element.tag}> ${element.box.width}x${element.box.height} at ${element.box.x},${element.box.y} px`);
    if (typeof file === "string") lines.push(`  file ${file}${element.generated ? " (created by a script: not in this file)" : ""}`);
    if (Array.isArray(components) && components.length > 0) lines.push(`  react ${components.join(" > ")}`);
    const styles = Object.entries(element.styles).filter(([, value]) => value && value !== "none" && value !== "normal");
    if (styles.length > 0) lines.push(`  ${styles.map(([key, value]) => `${key}: ${value}`).join("; ")}`);
    if (parents.length > 0) lines.push(`  inside ${parents.map((parent) => parent.selector.split(" > ").at(-1)).join(" < ")}`);
  } else if (result.unavailable) {
    lines.push(`No element: ${result.unavailable}`);
  }
  if (result.segment) {
    const { asset, size, model, chosen, masks } = result.segment;
    lines.push(`Segments of ${asset} (${size.width}x${size.height} px, ${model}), smallest first:`);
    for (const [index, mask] of masks.entries()) {
      const [x, y, w, h] = mask.bbox;
      lines.push(`  ${mask.mask} bbox ${x},${y} ${w}x${h} px (${Math.round(mask.area * 100)} %) score ${mask.score.toFixed(2)}${index === chosen ? " (chosen)" : ""}`);
    }
  } else if (result.segmentUnavailable) {
    lines.push(`Not segmented: ${result.segmentUnavailable}`);
  }
  return `${lines.join("\n")}\n`;
}

/** Where `project.init` puts the core agent skill. */
const SKILL_DIR = ".claude/skills/frameshell";

/**
 * Ask whether to install the agent skill when someone can answer; the
 * default is yes. Without a terminal (agents, scripts) it is installed.
 */
async function offerSkill(io: CliIo): Promise<boolean> {
  if (!io.prompt) return true;
  const answer = await io.prompt(
    `Install the Frameshell agent skill in ${SKILL_DIR}/? It teaches Claude Code and compatible agents ` +
      "this project's CLI, history and review loop. AGENTS.md and GEMINI.md point other agents at it, and " +
      ".claude/settings.json lets Claude Code run frameshell commands without asking. [Y/n] ",
  );
  return !/^\s*n(o)?\s*$/i.test(answer);
}

/**
 * First load of a project declaring untrusted plugins (SPEC §6.6): `--trust`
 * records trust; otherwise ask once when someone can answer. A `no` is stored
 * too, so the user is not asked again for the same plugin list.
 */
async function settleTrust(conn: DaemonConnection, flags: Flags, io: CliIo): Promise<void> {
  const { trust } = await conn.request("status", { cwd: io.cwd });
  if (!trust || trust.state === "not-required" || trust.state === "trusted") return;
  if (flags.trust) {
    await conn.request("project.trust", { cwd: io.cwd, decision: "trust" });
    return;
  }
  if (trust.state !== "unknown" || !io.prompt) return;
  const listed = Object.entries(trust.plugins)
    .map(([name, pin]) => `  ${name}  ${pin}\n`)
    .join("");
  const answer = await io.prompt(
    `This project declares plugins:\n${listed}` +
      "Plugins run inside frameshelld with full access to your files and network.\n" +
      "Trust this project and load its plugins? [y/N] ",
  );
  const decision = /^\s*y(es)?\s*$/i.test(answer) ? "trust" : "deny";
  await conn.request("project.trust", { cwd: io.cwd, decision });
}

/**
 * Wait until every job in `ids` has finished, following `job.progress`
 * events. Progress lines go to stderr when `io` is given, one per visible
 * change. Returns the final state of each job.
 */
async function waitForJobs(follower: JobFollower, ids: string[], io?: CliIo): Promise<Map<string, JobInfo>> {
  const last = new Map<string, string>();
  return follower.wait(ids, (job) => {
    const line = formatJob(job);
    if (io && last.get(job.id) !== line) io.stderr(`${line}\n`);
    last.set(job.id, line);
  });
}

function formatGc(result: GcResult): string {
  const verb = result.dryRun ? "Would delete" : "Deleted";
  const lines = result.removed.map((entry) => `  ${entry.path}  ${entry.kind} · ${formatBytes(entry.bytes)}`);
  const head =
    result.removed.length === 0
      ? `Nothing to delete in ${result.dir}/.frameshell`
      : `${verb} ${result.removed.length} item(s), ${formatBytes(result.bytes)}:`;
  const forgotten =
    result.forgotten.length > 0 ? [`${result.dryRun ? "Would forget" : "Forgot"} index entries of vanished files: ${result.forgotten.join(", ")}`] : [];
  const skipped = result.skipped.map((skip) => `Kept ${skip.area}: ${skip.reason}`);
  return `${[head, ...lines, ...forgotten, ...skipped].join("\n")}\n`;
}

/** `1.5 MB`-style size, base 1024. */
function formatBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return unit === 0 ? `${value} B` : `${value.toFixed(1)} ${units[unit]}`;
}

function formatImport(result: AssetImportResult): string {
  return result.imported
    .map(({ source, asset, copied, job, provenance }) => {
      const how = copied ? `imported from ${source}` : "already in assets/";
      return `${asset}  ${how}\n  ${formatJob(job)}\n${provenance ? "  provenance recorded in credits.json\n" : ""}`;
    })
    .join("");
}

/** `42s`, `5m 3s`, `2h 10m`, `3d 4h`: coarse, for ages. */
function duration(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  return `${Math.floor(s / 86_400)}d ${Math.floor((s % 86_400) / 3600)}h`;
}

/** Seconds a job ran; null until it ended. */
function seconds(job: JobInfo): number | null {
  return job.startedAt && job.finishedAt ? (Date.parse(job.finishedAt) - Date.parse(job.startedAt)) / 1000 : null;
}

/**
 * Progress lines on stderr: one per new message, plus every 10 % of a step,
 * so logs and agent terminals stay readable.
 */
function progressPrinter(io: CliIo): (progress: Progress) => void {
  let lastMessage = "";
  let lastDecile = -1;
  return ({ message, fraction }) => {
    const decile = fraction === undefined ? -1 : Math.floor(fraction * 10);
    if (message === lastMessage && decile === lastDecile) return;
    io.stderr(`${message}${fraction === undefined ? "" : ` ${Math.round(fraction * 100)}%`}\n`);
    lastMessage = message;
    lastDecile = decile;
  };
}

/**
 * A `ConfirmationRequired` or `ConfirmationStale` refusal of `transcribe` with the command that confirms it: the same
 * asset, provider, model and language plus `--yes --confirmation <token>` (JSON keeps the token in `data`).
 */
function withTranscribeConfirmation(error: unknown, inv: Extract<Invocation, { kind: "transcribe" }>): unknown {
  if (!(error instanceof RpcError) || (error.code !== ErrorCode.ConfirmationRequired && error.code !== ErrorCode.ConfirmationStale)) return error;
  const token = (error.data as { confirmation?: unknown } | undefined)?.confirmation;
  if (typeof token !== "string") return error;
  const command = transcribeConfirmCommand(inv, token);
  return command === null ? error : new RpcError(error.code, `${error.message}\nOnce the person confirmed: ${command}`, error.data);
}

/** The `transcribe` command of `inv` confirmed with `token`; null when a word cannot be quoted alike in sh and PowerShell. */
function transcribeConfirmCommand(
  inv: Extract<Invocation, { kind: "transcribe" }>,
  token: string,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const parts = ["frameshell", "transcribe"];
  const flags: [string | null, string | undefined][] = [
    [null, inv.asset],
    ["--provider", inv.provider],
    ["--model", inv.model],
    ["--language", inv.language],
  ];
  for (const [flag, text] of flags) {
    if (text === undefined) continue;
    const word = shellWord(text, platform);
    if (word === null) return null;
    parts.push(...(flag === null ? [word] : [flag, word]));
  }
  parts.push("--yes", "--confirmation", token);
  return parts.join(" ");
}

function formatTranscribe(result: TranscribeResult): string {
  const facts = [
    `${result.words} words`,
    `${result.provider} ${result.model}`,
    ...(result.language ? [result.language] : []),
    ...(result.device ? [result.device] : []),
    `${result.seconds.toFixed(1)} s`,
  ];
  const lines = [`Transcribed ${result.asset} -> ${result.transcript}`, `  ${facts.join(" · ")}`];
  if (result.audioSource !== result.asset) lines.push(`  audio from ${result.audioSource}`);
  if (result.keptEdits > 0 || result.droppedEdits.length > 0) {
    const dropped = result.droppedEdits.length > 0 ? `; dropped ${result.droppedEdits.length} (${result.droppedEdits.join(", ")})` : "";
    lines.push(`  kept ${result.keptEdits} human edit${result.keptEdits === 1 ? "" : "s"}${dropped}`);
  }
  if (result.recoveredWords > 0) lines.push(`  recovered ${result.recoveredWords} word${result.recoveredWords === 1 ? "" : "s"} hidden in long words`);
  if (result.speechInside.length > 0) {
    lines.push(`  warning: ${result.speechInside.join(", ")} hide${result.speechInside.length === 1 ? "s" : ""} untranscribed speech; never cut inside`);
  }
  if (result.modelHash) lines.push(`  model file ${result.modelHash}`);
  lines.push(...result.warnings.map((warning) => `  warning: ${warning}`));
  return `${lines.join("\n")}\n`;
}

function formatSpeakers(result: TranscribeSpeakersResult): string {
  const lines = [`Speakers of ${result.asset} -> ${result.transcript}`, `  ${result.speakers.length} speaker${result.speakers.length === 1 ? "" : "s"} · ${result.segments} segments · ${result.seconds.toFixed(1)} s`];
  for (const speaker of result.speakers) lines.push(`  ${speaker.id}  ${speaker.name}  ${speaker.words} words, ${speaker.seconds.toFixed(1)} s`);
  if (result.corrections > 0) lines.push(`  kept ${result.corrections} human speaker correction${result.corrections === 1 ? "" : "s"}`);
  if (result.unassigned > 0) lines.push(`  ${result.unassigned} word${result.unassigned === 1 ? "" : "s"} outside any speech segment: no speaker`);
  return `${lines.join("\n")}\n`;
}

function formatOutline(outline: ScriptOutlineResult): string {
  const { meta, scenes } = outline;
  const header = [
    outline.path,
    ...(meta.title !== null ? [`"${meta.title}"`] : []),
    ...(meta.targetDuration !== null ? [`target ${meta.targetDuration} s`] : []),
    ...(meta.aspect !== null ? [meta.aspect] : []),
    `${scenes.length} scene${scenes.length === 1 ? "" : "s"}`,
  ].join(" · ");
  const lines = [header];
  if (outline.clips.length > 0) lines.push(`  whole script  clips: ${outline.clips.map(({ timeline, clip }) => `${timeline}/${clip}`).join(", ")}`);
  if (scenes.length === 0) lines.push("  (no scenes: add `## ` headings)");
  const width = (values: string[]) => Math.max(0, ...values.map((value) => value.length));
  const [slugW, titleW, lineW] = [
    width(scenes.map((scene) => `#${scene.slug}`)),
    width(scenes.map((scene) => scene.title)),
    width(scenes.map((scene) => String(scene.line))),
  ];
  for (const scene of scenes) {
    const clips = scene.clips.length > 0 ? `clips: ${scene.clips.map(({ timeline, clip }) => `${timeline}/${clip}`).join(", ")}` : "no clips";
    const words = `${scene.words} word${scene.words === 1 ? "" : "s"}`;
    lines.push(`  ${`#${scene.slug}`.padEnd(slugW)}  ${scene.title.padEnd(titleW)}  line ${String(scene.line).padEnd(lineW)}  ${words}  ${clips}`);
    if (scene.wordRange) {
      const placed = scene.span.filter(({ source }) => source === "words").map(({ timeline, start, end }) => `${timeline} ${start.toFixed(2)}-${end.toFixed(2)} s`);
      lines.push(`    spoken ${scene.wordRange.transcript ? `${scene.wordRange.transcript} ` : ""}${scene.wordRange.from}..${scene.wordRange.to}  ${placed.length > 0 ? placed.join(", ") : "not on a timeline"}`);
    }
    const elsewhere = scene.span.filter(({ source }) => source !== "words");
    if (elsewhere.length > 0) {
      const where = elsewhere.map(({ timeline, start, end, source }) => `${timeline} ${start.toFixed(2)}-${end.toFixed(2)} s${source === "planned" ? " (planned, no clip yet)" : " (from its clips)"}`);
      lines.push(`    placed ${where.join(", ")}`);
    }
  }
  if (outline.unresolved.length > 0) {
    lines.push("Unresolved refs:", ...outline.unresolved.map(({ timeline, clip, scriptRef }) => `  ${timeline}/${clip} -> ${scriptRef}`));
  }
  if (outline.warnings.length > 0) lines.push("Warnings:", ...outline.warnings.map((warning) => `  ${warning}`));
  return `${lines.join("\n")}\n`;
}

function formatCheck(check: ScriptCheckResult): string {
  const { meta, shoot, scenes } = check;
  const header = [
    check.path,
    ...(meta.title !== null ? [`"${meta.title}"`] : []),
    shoot.shoot ? `shoot, follow ${shoot.follow}` : "not a shoot script",
    `${scenes.length} scene${scenes.length === 1 ? "" : "s"}`,
  ].join(" · ");
  const lines = [header];
  if (check.source) {
    const state = !check.source.found ? "not found" : check.source.stale === null ? `hash ${check.source.hash}` : check.source.stale ? "STALE" : "up to date";
    lines.push(`  source ${check.source.path}  ${state}`);
  }
  if (check.speakers.length > 0) {
    const who = check.speakers.map((speaker) => `${speaker.name}${speaker.person ? ` (${speaker.person})` : ""} ${speaker.lines} line${speaker.lines === 1 ? "" : "s"}`);
    lines.push(`  speakers ${who.join(", ")}`);
  }
  for (const scene of scenes) {
    const expected = scene.expected !== null ? `  expected ${scene.expected} s` : "";
    lines.push(`  #${scene.slug}  ${scene.title}  line ${scene.line}  ${scene.words} word${scene.words === 1 ? "" : "s"}${expected}`);
    for (const line of scene.lines) {
      const cues = line.cues.map((cue) => `[${cue.label}${cue.text !== null ? `: ${cue.text}` : ""}]`).join(" ");
      const said = [line.text, cues].filter((part) => part !== "").join("  ");
      lines.push(`    ${String(line.line).padStart(4)}  ${line.speaker !== null ? `${line.speaker}: ` : ""}${said}`);
    }
  }
  lines.push(check.warnings.length > 0 ? "Warnings:" : "Clean: no warnings.", ...check.warnings.map((warning) => `  ${warning}`));
  return `${lines.join("\n")}\n`;
}

function formatVerify(result: TranscribeVerifyResult): string {
  const seconds = (value: number) => `${value.toFixed(3)} s`;
  const where = (word: TranscribeVerifyResult["lost"][number]) => {
    const cut = word.cut ? ` · ${word.cut.edge} cut at ${seconds(word.cut.at)}${word.clipped ? ", clipped" : ""}` : "";
    return `  ${seconds(word.at)}  "${word.text}"  clip ${word.clip} (track ${word.track})${cut} · ${word.word} · confidence ${word.confidence.toFixed(2)}`;
  };
  const lines = [
    `Verified ${result.export} against timeline ${result.timeline} (revision ${result.revision}): ` +
      `${result.expected} words expected, ${result.heard} heard, agreement ${result.confidence.toFixed(2)}`,
    `  ${result.provider} ${result.model}${result.language ? ` · ${result.language}` : ""} · ${result.seconds.toFixed(1)} s`,
  ];
  lines.push(result.lost.length === 0 ? "No words lost at cuts." : `Lost at cuts (${result.lost.length}):`);
  for (const word of result.lost) lines.push(where(word));
  if (result.uncertain.length > 0) {
    lines.push(`Uncertain, check by ear (${result.uncertain.length}):`);
    for (const word of result.uncertain) {
      lines.push(`${where(word)} · ${word.reason}${word.heardAs === null ? "" : ` (heard "${word.heardAs}")`}`);
    }
  }
  for (const clip of result.unchecked) {
    const why = clip.reason === "no-transcript" ? "no transcript" : "transcript is stale";
    lines.push(`Not checked: clip ${clip.clip} (${clip.asset}): ${why}; run \`frameshell transcribe ${clip.asset}\``);
  }
  for (const warning of result.warnings) lines.push(`warning: ${warning}`);
  return `${lines.join("\n")}\n`;
}

/** Exit code of `frameshell proposal wait` per outcome; 1 and 2 stay failure and usage error. */
const PROPOSAL_EXIT_CODES: Record<MethodResult<"proposal.wait">["outcome"], number> = {
  accepted: 0,
  none: 0,
  rejected: 3,
  stale: 4,
  aborted: 5,
  pending: 6,
};

/** `1 operation` / `3 operations`. */
function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function formatProposal(proposal: Proposal): string {
  const label = proposal.label ? ` "${proposal.label}"` : "";
  const what = proposal.state === "building" ? "building (its transaction is open)" : "ready, waiting for the person's review";
  const changes = [...proposal.timelines, ...(proposal.config.length > 0 ? [`formats (${proposal.config.map(configChangeText).join(", ")})`] : [])];
  return `${proposal.tx}${label} by ${proposal.author} · ${what} · ${plural(proposal.operations, "operation")} on ${changes.join(", ")} · open ${duration(proposal.ageMs)}`;
}

/** One config key a proposal changes (ADR 0036), e.g. `+ 9x16 1080x1920`, `- 1x1`. */
function configChangeText(change: ProposalConfigChange): string {
  const format = /^format:(.+)$/.exec(change.key)?.[1];
  const size = (value: unknown) => {
    const { width, height } = value as { width: number; height: number };
    return `${width}x${height}`;
  };
  if (format === undefined) return `${change.key}: ${JSON.stringify(change.before)} -> ${JSON.stringify(change.after)}`;
  if (change.before === null) return `+ ${format} ${size(change.after)}`;
  if (change.after === null) return `- ${format}`;
  return `${format} ${size(change.before)} -> ${size(change.after)}`;
}

/** Review mode line of `status` and `proposal status`. */
function reviewLine(review: ReviewState): string {
  if (review.proposal) return `Review mode: ${review.enabled ? "on" : "off"} · proposal ${formatProposal(review.proposal)}`;
  return `Review mode: ${review.enabled ? "on: your changes wait as proposals for the person to accept" : "off: your changes apply at once"}`;
}

function formatProposalStatus(result: MethodResult<"proposal.status">): string {
  const lines = [reviewLine(result)];
  if (result.decisions.length > 0) {
    lines.push("Last decisions:");
    for (const d of result.decisions) {
      const conflicts = d.conflicts.length > 0 ? ` (conflicts: ${d.conflicts.join(", ")})` : "";
      lines.push(`  ${d.at}  ${d.tx}${d.label ? ` "${d.label}"` : ""} by ${d.author}: ${d.outcome}${conflicts}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

const WAIT_NEXT: Record<MethodResult<"proposal.wait">["outcome"], string> = {
  accepted: "The person accepted it: its changes are in the timeline. Continue.",
  rejected: "The person rejected it: nothing was applied. Ask what to change, or adjust.",
  stale: "The person changed the same clips or formats meanwhile: nothing was applied. Read the timeline (or `format list`) again and redo the change.",
  aborted: "Its transaction was aborted: nothing was applied.",
  pending: "Still waiting for the person. Run `frameshell proposal wait` again.",
  none: "No proposal is open and none was decided yet. Nothing to wait for.",
};

function formatProposalWait(result: MethodResult<"proposal.wait">): string {
  const head = result.tx === null ? "No proposal" : `Proposal ${result.tx}${result.label ? ` "${result.label}"` : ""}`;
  const conflicts = result.conflicts.length > 0 ? ` (conflicts: ${result.conflicts.join(", ")})` : "";
  return `${head}: ${result.outcome}${conflicts}\n${WAIT_NEXT[result.outcome]}\n`;
}

function formatProposalDiff(result: MethodResult<"proposal.diff">): string {
  if (result.tx === null || result.timelines.length + result.config.length === 0) return "No proposal is open.\n";
  const place = (at: { track: string; start: number; end: number | null } | null) => (at ? `${at.track} ${at.start}–${at.end ?? "?"} s` : "");
  const lines = [`Proposal ${result.tx}:`];
  for (const timeline of result.timelines) {
    lines.push(`Timeline ${timeline.timeline} · ${plural(timeline.clips.length, "clip")}`);
    for (const clip of timeline.clips) {
      const move = clip.before && clip.after ? `${place(clip.before)} -> ${place(clip.after)}` : place(clip.before ?? clip.after);
      lines.push(`  ${clip.change.padEnd(7)} ${clip.clip}  ${move}`);
    }
  }
  if (result.config.length > 0) {
    lines.push(`Formats (frameshell.json) · ${plural(result.config.length, "change")}`);
    for (const change of result.config) lines.push(`  ${configChangeText(change)}`);
  }
  return `${lines.join("\n")}\n`;
}

function formatStatus(status: StatusResult, cwd: string): string {
  const { daemon, project, trust } = status;
  const lines = [
    `frameshelld ${daemon.daemonVersion} · protocol v${daemon.protocolVersion} · pid ${daemon.pid} · ` +
      `up ${(daemon.uptimeMs / 1000).toFixed(1)}s · ${daemon.clients} client${daemon.clients === 1 ? "" : "s"}`,
    project
      ? `Project: ${project.name} (${project.dir}) · schema v${project.schemaVersion}`
      : `Project: none in ${cwd}. Run \`frameshell init\` to create one.`,
  ];
  if (status.synced) {
    lines.push(
      `Warning: the project is in a ${status.synced.service} folder (${status.synced.root}). Its .frameshell/ ` +
        "(proxies, renders, history, often several GB) syncs too, and syncing can corrupt the history. " +
        "Move the project out of that folder.",
    );
  }
  if (status.review?.enabled || status.review?.proposal) lines.push(reviewLine(status.review));
  if (trust && trust.state !== "not-required") {
    const count = Object.keys(trust.plugins).length;
    lines.push(`Plugins: ${count} declared, ${trustLabel(trust.state)}`);
  }
  if (status.skill) {
    const line = skillLine(status.skill);
    if (line) lines.push(line);
    if (status.skill.updated.length > 0) lines.push(`Agent skill: updated to this version (${status.skill.updated.length} file${status.skill.updated.length === 1 ? "" : "s"}).`);
  }
  // Active jobs and failures matter; finished ones are noise.
  const shown = status.jobs.filter((job) => job.state !== "done" && job.state !== "canceled");
  const active = status.jobs.filter((job) => job.state === "queued" || job.state === "running").length;
  if (status.jobs.length > 0) {
    lines.push(`Jobs: ${active} active, ${status.jobs.length - active} finished`);
    for (const job of shown) lines.push(`  ${formatJob(job)}`);
  }
  if (status.rejections.length > 0) {
    lines.push(`Rejected direct edits (${status.rejections.length}):`);
    for (const r of status.rejections) {
      const revisions = [r.revision === null ? "unreadable revision" : `revision ${r.revision}`];
      if (r.current !== null) revisions.push(`current ${r.current}`);
      const reason = r.reason === "unknown" ? "unknown reason" : r.reason;
      lines.push(`  ${r.at}  ${r.timeline}: ${reason} (${revisions.join(", ")}), kept at ${r.preserved}`);
      if (r.reason === "invalid") lines.push(`    ${r.message.split("\n").join("\n    ")}`);
    }
    lines.push("  Delete a kept file once handled to drop it from this list.");
  }
  if (status.transactions.length > 0) {
    lines.push(`Open transactions (${status.transactions.length}):`);
    for (const t of status.transactions) {
      const age = t.ageMs === null ? "open since unknown" : `open ${duration(t.ageMs)}`;
      const where = t.timelines.length > 0 ? ` · timelines ${t.timelines.join(", ")}` : "";
      const ops = `${t.operations} operation${t.operations === 1 ? "" : "s"}`;
      lines.push(`  ${t.tx} ${JSON.stringify(t.label)} · ${t.author} · ${ops} · ${age}${where}`);
    }
    lines.push("  End one left by a closed shell: FRAMESHELL_SESSION=<session> frameshell tx commit (or tx abort).");
  }
  return `${lines.join("\n")}\n`;
}

function formatDoctor(report: DoctorResult, command: PathCliReport): string {
  const lines = [`Platform ${report.platform} · data dir ${report.dataDir}`, "", "Command:"];
  lines.push(`  this CLI      ${label(command.self)}`);
  if (command.path) {
    const target = command.target && command.target !== command.path ? ` → ${command.target}` : "";
    const runs = command.same ? "this CLI" : command.cli ? label(command.cli) : "unknown";
    lines.push(`  on PATH       ${command.path}${target} · ${runs}`);
  } else {
    lines.push("  on PATH       none");
  }
  for (const note of command.notes) lines.push(`  note: ${note}`);
  lines.push("", "Binaries:");
  for (const binary of report.binaries) {
    // Managed package with no build for this platform (today Blender, the person's own install): found at a standard path or through `binaries`.
    const notInstalled = binary.source === "managed" && !binary.pinned ? `not installed, set binaries.${binary.name}` : "not installed";
    const state = binary.installed ? (binary.version ?? "not runnable") : notInstalled;
    const pinned = binary.pinned;
    const gpu = pinned?.accelerator ? `, ${pinned.accelerator}` : "";
    const pin = pinned ? ` · pinned ${pinned.version} (${pinned.license}, ${pinned.origin}${gpu})` : "";
    const found = binary.found === "path" ? " (found on PATH)" : binary.found === "standard" ? " (found at its standard install path)" : "";
    lines.push(`  ${binary.name.padEnd(8)} ${state} · ${binary.source}${found}${binary.path ? ` · ${binary.path}` : ""}${pin}`);
  }
  if (report.codecs.length > 0) {
    lines.push("", "Codecs:");
    for (const codec of report.codecs) {
      const state = !codec.compiled
        ? "no"
        : codec.works === null
          ? "yes"
          : codec.works
            ? "yes (test encode ok)"
            : "compiled, test encode failed";
      lines.push(`  ${`${codec.name} ${codec.kind}`.padEnd(28)} ${codec.label.padEnd(24)} ${state}`);
    }
  }
  if (report.encoders) {
    lines.push("", "Video encoder:");
    for (const candidate of report.encoders.candidates) {
      const state = !candidate.compiled ? "not in this ffmpeg" : candidate.works ? `works (${candidate.ms} ms)` : "listed but fails a test encode";
      lines.push(`  ${candidate.name.padEnd(20)} ${state}${candidate.name === report.encoders.picked ? "  <- used for renders" : ""}`);
    }
    lines.push(`  tested ${report.encoders.probedAt}${report.encoders.cached ? " (cached; --reprobe tests again)" : ""}`);
  }
  if (report.downloads.length > 0) {
    lines.push("", "Downloads on disk (`frameshell doctor --remove <name>` frees one):");
    for (const download of report.downloads) lines.push(`  ${download.name.padEnd(32)} ${formatBytes(download.bytes).padStart(10)}  ${download.kind}${download.versions.length > 0 ? ` · ${download.versions.join(", ")}` : ""}`);
  }
  const { profile } = report;
  lines.push(
    "",
    `Machine: ${profile.class} (${profile.cpuCores} cores, ${profile.memoryGb} GB). Suggested: proxies ${profile.proxyShortSide}p, drafts ${profile.draftShortSide}p.`,
    `  A master intermediate at ${profile.resolution.width}x${profile.resolution.height} ${profile.fps} fps takes up to ${profile.masterMbPerMinute} MB per minute.`,
  );
  if (report.skill) lines.push("", skillLine(report.skill) ?? `Agent skill: ${report.skill.dir} is current.`);
  lines.push("", report.problems.length === 0 ? "No problems found." : "Problems:");
  for (const problem of report.problems) lines.push(`  - ${problem}`);
  return `${lines.join("\n")}\n`;
}

/** What to say about the project's copy of the agent skill; null when it is current. */
function skillLine(skill: { state: string; dir: string; edited: string[] }): string | null {
  if (skill.state === "edited") {
    return `Agent skill: ${skill.dir} has edits (${skill.edited.join(", ")}), so it was not updated to this version. \`frameshell skill update --force\` replaces Frameshell's files; files you added stay.`;
  }
  if (skill.state === "outdated") return `Agent skill: ${skill.dir} is an older version; it updates when the project opens, or run \`frameshell skill update\`.`;
  if (skill.state === "absent") return `Agent skill: none in this project; \`frameshell skill update\` writes it.`;
  return null;
}

function trustLabel(state: string): string {
  if (state === "trusted") return "trusted";
  if (state === "denied") return "not trusted (denied; pass --trust to load them)";
  return "not trusted (pass --trust to load them)";
}

function formatPluginList(result: MethodResult<"plugin.list">): string {
  if (result.plugins.length === 0) {
    return `No plugins in ${result.dir}. Install one with \`frameshell plugin install <spec>\`.\n`;
  }
  const header = `Plugins in ${result.dir} (${trustLabel(result.trust)}):\n`;
  return (
    header +
    result.plugins
      .map((plugin) => {
        const version = plugin.version ? ` ${plugin.version}` : "";
        const line = `  ${plugin.name}${version}  ${plugin.status}  ${plugin.pin}\n`;
        const error = plugin.error ? `    error: ${plugin.error.replace(/\n/g, "\n    ")}\n` : "";
        return line + error + formatContributions(plugin, "    ");
      })
      .join("")
  );
}

function formatContributions(plugin: PluginInfo, indent: string): string {
  const c = plugin.contributes;
  if (!c) return "";
  const rows: Array<[string, string[]]> = [
    ["commands", c.commands],
    ["export presets", c.exportPresets],
    ["clip types", c.clipTypes],
    ["transcription providers", c.transcriptionProviders],
    ["speech providers", c.speechProviders],
    ["generation providers", c.generationProviders],
    ["skills", c.skills],
  ];
  return rows
    .filter(([, items]) => items.length > 0)
    .map(([label, items]) => `${indent}${label}: ${items.join(", ")}\n`)
    .join("");
}

function reportError(error: unknown, json: boolean, io: CliIo): void {
  const payload =
    error instanceof RpcError
      ? { code: error.code, message: error.message, ...(error.data === undefined ? {} : { data: error.data }) }
      : { message: (error as Error)?.message ?? String(error) };
  io.stderr(json ? `${JSON.stringify({ error: payload }, null, 2)}\n` : `frameshell: ${payload.message}\n`);
}
