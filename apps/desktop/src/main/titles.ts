// The timeline's Text button: a title made from a HyperFrames template, put over the picture at the playhead with the
// same `hyperframes new` and `clip.add` an agent uses, as one `ui` transaction.
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { MethodResult, TimelineView } from "@frameshell/protocol";
import type { AddedTitle, TitleKind } from "../shared/api.js";
import type { DaemonLink } from "./daemon-link.js";

const PLUGIN = "@frameshell/hyperframes";
/** Clip type and command group of {@link PLUGIN}, and its folder under `compositions/`. */
const TYPE = "hyperframes";

/** Template of each kind of text and the props that take its words, in reading order. */
const TITLES: Record<TitleKind, { template: string; texts: readonly string[]; props?: Record<string, unknown> }> = {
  headline: { template: "kinetic-headline", texts: ["headline"], props: { keyword: "" } },
  "lower-third": { template: "lower-third", texts: ["name", "role"] },
  word: { template: "big-word", texts: ["word"] },
};

/** `value` names a kind of text {@link addTitle} makes. */
export function isTitleKind(value: unknown): value is TitleKind {
  return typeof value === "string" && Object.hasOwn(TITLES, value);
}

/** What {@link addTitle} needs from the app; replaced in tests. */
export interface TitleDeps {
  request: DaemonLink["request"];
  /** Runs `work` with no gesture burst open around it (`TimelineEditor.alone`). */
  alone: <T>(work: () => Promise<T>) => Promise<T>;
  /** Name of a track added for the text, in the app's language. */
  trackName: string;
  /** A project-relative path exists. */
  exists?: (path: string) => boolean;
}

/**
 * Put a text of `kind` on `timeline` at second `at`, saying `texts`, over every picture there. It goes on the top
 * video track when that is an overlay with room, else on a new one. Changes nothing and says what is missing when the
 * project has no HyperFrames plugin it trusts.
 */
export async function addTitle(dir: string, timeline: string, kind: TitleKind, at: number, texts: readonly string[], deps: TitleDeps): Promise<AddedTitle> {
  const { request } = deps;
  const { plugins, trust } = await request("plugin.catalog", { cwd: dir });
  if (!plugins.some((plugin) => plugin.name === PLUGIN && plugin.installed)) return { needs: "install" };
  if (trust !== "trusted") return { needs: "trust" };

  const { template, texts: ids, props } = TITLES[kind];
  const exists = deps.exists ?? ((path: string) => existsSync(join(dir, path)));
  let n = 1;
  while (exists(`compositions/${TYPE}/${kind}-${n}`)) n += 1;
  const made: MethodResult<"plugin.run"> = await request("plugin.run", { cwd: dir, plugin: TYPE, command: "new", args: [`${kind}-${n}`, "--template", template] });
  const { source, duration } = made.data as { source: string; duration: number };

  return deps.alone(async () => {
    await request("tx.begin", { label: "Add text", autoCommitAfter: 30 });
    try {
      const view = await request("timeline.show", { cwd: dir, timeline });
      let track = overlayTrack(view, at, duration);
      if (!track) {
        const added = await request("track.add", { cwd: dir, timeline, kind: "video", name: deps.trackName });
        track = added.changes.added[0]!;
      }
      const words = Object.fromEntries(ids.flatMap((id, index) => (texts[index] === undefined ? [] : [[id, texts[index]]])));
      const result = await request("clip.add", { cwd: dir, timeline, track, type: TYPE, source, start: at, duration, props: { ...props, ...words } });
      await request("tx.commit", {});
      return { clip: result.changes.added[0]! };
    } catch (error) {
      await request("tx.abort", {}).catch(() => undefined);
      throw error;
    }
  });
}

/** The top picture track of `view` when it is an overlay (not the bottom one, not behind a person) free for `duration` from `at`. */
export function overlayTrack(view: TimelineView, at: number, duration: number): string | null {
  const pictures = view.tracks.filter((track) => track.kind === "video" || track.kind === "program");
  const top = pictures.at(-1);
  if (pictures.length < 2 || !top || top.kind !== "video" || top.behind !== undefined || top.hidden === true) return null;
  const half = 0.5 / view.fps;
  const taken = top.clips.some((clip) => clip.start < at + duration - half && (clip.end === null || clip.end > at + half));
  return taken ? null : top.id;
}
