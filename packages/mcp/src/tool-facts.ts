import type { MethodName } from "@frameshell/protocol";
import type { ToolAnnotations } from "@modelcontextprotocol/server";

/**
 * Methods that leave the project, the machine and the app as they were. Derived files under `.frameshell/` (sheets,
 * caches) do not count. Clients may run these in parallel and without asking, so a method that writes to a path the
 * caller picks (`frame` with `out`) is not one.
 */
export const READ_ONLY: ReadonlySet<MethodName> = new Set<MethodName>([
  "status", "doctor", "plugin.list", "plugin.catalog", "export.presets", "format.list", "review", "analyze", "analyze.diff",
  "inspect.point", "asset.list", "credits.check", "brand.show", "job.list", "clip.renders", "clip.verify", "clip.textFit",
  "chroma.detect", "grade.analyze", "grade.looks", "transcribe.verify", "model.list", "script.outline", "script.check", "audio.inspect",
  "shoot.status", "timeline.show", "track.list", "beats.show", "multicam.turns", "marker.list", "tempo.show", "history",
  "history.diff", "history.sound", "proposal.status", "proposal.wait", "proposal.diff", "style.show", "style.list",
  "people.list", "people.ranges", "people.tune", "ui.state", "generation.models", "generation.list",
]);

/** Methods the registry does not mark `mutating` (a replay is harmless) that still change something. */
export const SIDE_EFFECTS: ReadonlySet<MethodName> = new Set<MethodName>([
  // Write a file where the caller says.
  "frame", "cover", "export.otio", "export.premiereXml", "clip.compare", "grade.compare",
  // Rewrite a transcript, or download a model the first time.
  "transcribe.speakers", "people.scan", "people.suggest", "matte.prepare",
  // Take the references out of the inbox.
  "inbox.take", "inbox.wait",
  // Move what the person sees.
  "ui.seek", "ui.play", "ui.pause", "ui.select", "ui.openFile", "ui.showTxDiff",
]);

/** Methods that delete or overwrite something `revert` cannot bring back. */
const DESTRUCTIVE: ReadonlySet<MethodName> = new Set<MethodName>([
  "binaries.remove", "gc", "model.remove", "plugin.remove", "people.remove", "file.write", "style.save", "shoot.discard", "skill.update",
]);

/** Methods that may reach the internet for their work, beyond Frameshell's own pinned downloads. */
const OPEN_WORLD: ReadonlySet<MethodName> = new Set<MethodName>([
  "brand.capture", "plugin.install", "plugin.run", "transcribe", "voiceover.generate", "generation.create", "generation.resume",
]);

/**
 * Methods that can take minutes: a call from a client with the MCP tasks extension becomes a task when it is not done
 * within the grace period (`tasks.ts`). Quick edits are left out on purpose, so their order never depends on a poll.
 */
export const LONG_RUNNING: ReadonlySet<MethodName> = new Set<MethodName>([
  "render", "batch.render", "review", "analyze", "analyze.diff", "transcribe", "transcribe.verify", "transcribe.speakers",
  "voiceover.generate", "voiceover.captions", "matte.prepare", "beats.measure", "people.scan", "people.suggest",
  "multicam.create", "multicam.gallery", "multicam.faces", "clip.reframe", "clip.reverse", "clip.stabilize", "clip.verify", "clip.compare", "brand.capture",
  "model.add", "plugin.install", "music.candidates", "proposal.wait", "inbox.wait",
]);

/** MCP annotations of the tool of `method`; without one, a composed tool that only reads. */
export function annotationsOf(name: string, method?: MethodName): ToolAnnotations {
  const words = name.replaceAll("_", " ");
  const readOnly = method === undefined || READ_ONLY.has(method);
  return {
    title: words[0]!.toUpperCase() + words.slice(1),
    readOnlyHint: readOnly,
    ...(readOnly ? {} : { destructiveHint: DESTRUCTIVE.has(method!) }),
    openWorldHint: method !== undefined && OPEN_WORLD.has(method),
  };
}
