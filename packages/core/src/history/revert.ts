import { isDeepStrictEqual } from "node:util";
import {
  type ConfigJournalEntry,
  ErrorCode,
  type HistoryOperation,
  type HistoryResult,
  type HistoryTransaction,
  type JournalEntry,
  type RevertConflict,
  RpcError,
  type TimelinePatch,
} from "@frameshell/protocol";
import { type Timeline, findMusicClip } from "@frameshell/schema";
import { configOperation } from "../config/journal.js";
import { applyPatch } from "../timeline/patch.js";
import { timelineHash } from "./hash.js";

/**
 * Pure history logic over a journal (SPEC §6.2): what `revert` restores and
 * when it must refuse, and the grouped `history` view. Entity keys are `group:<id>`,
 * `track:<id>`, `clip:<id>`, `marker:<id>` and `order` (track stacking order).
 */

/**
 * Timeline with the target's operations undone: their inverses applied to
 * `current` newest first. `target` is a tx id (all its operations) or an op id.
 *
 * Throws `RpcError` HistoryNotFound when no entry matches, and RevertConflict
 * when an operation outside the target, journaled after the target's first
 * operation, left a different value on a track or clip the target changed
 * (a later change that was itself reverted cancels out), or when the file
 * changed outside the journal since the target (see `journalGap`).
 */
export function planRevert(current: Timeline, entries: JournalEntry[], target: string, timeline: string): Timeline {
  const inTarget = (entry: JournalEntry) => entry.id === target || entry.tx === target;
  const first = entries.findIndex(inTarget);
  if (first === -1) throw historyNotFound(target, timeline);
  const tail = entries.slice(first);
  const gap = journalGap(current, tail);
  if (gap !== null) {
    throw new RpcError(
      ErrorCode.RevertConflict,
      `Cannot revert ${target}: timeline ${timeline} changed outside the journal ${gap}. The journal cannot undo ` +
        "an edit it did not record, and reverting would overwrite it. Edit the timeline forward instead.",
      { target, timeline, conflicts: [], hint: "Edit forward; the journal cannot undo changes it did not record." },
    );
  }

  const keys = new Set(tail.filter(inTarget).flatMap((entry) => patchKeys(entry.inverse.args)));
  // Walk back from `current`: before each target op, the values its later
  // segment of foreign ops left must equal the values right after that op.
  let state = current;
  let anchor = snapshot(state, keys);
  let segment: JournalEntry[] = [];
  const conflicts = new Map<string, { entry: JournalEntry; ids: Set<string> }>();
  let restored = current;
  for (let i = tail.length - 1; i >= 0; i--) {
    const entry = tail[i]!;
    const previous = rewind(state, entry, target, timeline);
    if (!inTarget(entry)) {
      segment.push(entry);
      state = previous;
      continue;
    }
    for (const key of keys) {
      if (isDeepStrictEqual(value(state, key), anchor.get(key))) continue;
      const blamed = segment.filter((other) => relates(other, key, state, current));
      for (const other of blamed.length > 0 ? blamed : segment.slice(0, 1)) {
        const conflict = conflicts.get(other.id) ?? { entry: other, ids: new Set<string>() };
        conflict.ids.add(entityId(key));
        conflicts.set(other.id, conflict);
      }
    }
    // A conflict discards `restored`. Rewinding it anyway can fail (an `order`
    // patch misses a later foreign track) and would hide the conflicting op.
    if (conflicts.size === 0) restored = rewind(restored, entry, target, timeline);
    state = previous;
    anchor = snapshot(state, keys);
    segment = [];
  }
  if (conflicts.size === 0) {
    // A later `tempo.set` follows a clip the target created: undoing the target would leave `tempo.clip` dangling.
    const follows = restored.tempo?.clip;
    if (follows !== undefined && !findMusicClip(restored, follows)) {
      for (const other of tail.filter((entry) => !inTarget(entry) && entry.inverse.args.tempo !== undefined)) conflicts.set(other.id, { entry: other, ids: new Set(["tempo"]) });
    }
  }
  if (conflicts.size > 0) {
    const ordered = [...conflicts.values()].sort((a, b) => tail.indexOf(a.entry) - tail.indexOf(b.entry));
    throw conflictError(target, timeline, ordered);
  }
  return restored;
}

/**
 * Ids of the multicam groups, tracks, clips and markers a patch changes, `tempo` when it replaces the beat grid and
 * `letterbox` when it replaces the bars and `letterbox:<format>` for a format's bars (each named once, in that order).
 */
export function touchedIds(patch: TimelinePatch): string[] {
  const ids = [
    ...(patch.groups ?? []).map((entry) => entry.id),
    ...(patch.tracks ?? []).map((entry) => entry.id),
    ...(patch.clips ?? []).map((entry) => entry.id),
    ...(patch.markers ?? []).map((entry) => entry.id),
    ...(patch.tempo !== undefined ? ["tempo"] : []),
    ...(patch.letterbox !== undefined ? ["letterbox"] : []),
    ...Object.keys(patch.formatLetterbox ?? {}).map((id) => `letterbox:${id}`),
  ];
  return [...new Set(ids)];
}

/**
 * `history` view: entries grouped into runs of one transaction, oldest first.
 * Project-config operations (`config.entries`, ADR 0036) are merged in by
 * time with `doc` set; they change no timeline, so both their revisions are
 * the timeline's revision at the time (`config.revision`, the file's now,
 * when no timeline entry follows or precedes them). With `since`, only
 * entries after that transaction's last entry. Throws HistoryNotFound when
 * `since` is in neither journal.
 */
export function historyView(
  entries: JournalEntry[],
  timeline: string,
  since?: string,
  config: { entries: readonly ConfigJournalEntry[]; revision: number } = { entries: [], revision: 0 },
): Omit<HistoryResult, "proposals"> {
  const items: { tx: string; txLabel: string | null; author: string; at: string; operation: HistoryOperation }[] = [];
  let next = 0;
  for (const entry of entries) {
    while (next < config.entries.length && config.entries[next]!.at < entry.at) items.push(configItem(config.entries[next++]!, entry.revisionBefore));
    items.push({
      tx: entry.tx,
      txLabel: entry.txLabel,
      author: entry.author,
      at: entry.at,
      operation: {
        id: entry.id,
        op: entry.op,
        args: entry.args,
        author: entry.author,
        at: entry.at,
        revisionBefore: entry.revisionBefore,
        revision: entry.revision,
        touched: touchedIds(entry.inverse.args),
        ...(entry.warnings && entry.warnings.length > 0 ? { warnings: entry.warnings } : {}),
      },
    });
  }
  while (next < config.entries.length) items.push(configItem(config.entries[next++]!, entries.at(-1)?.revision ?? config.revision));
  let shown = items;
  if (since !== undefined) {
    const found = items.findLastIndex((item) => item.tx === since);
    if (found === -1) {
      throw new RpcError(
        ErrorCode.HistoryNotFound,
        `No transaction ${since} in the history of timeline ${timeline} or in the project config. It may have changed ` +
          "another timeline: pass --timeline.",
        { target: since, timeline },
      );
    }
    shown = items.slice(found + 1);
  }
  const transactions: HistoryTransaction[] = [];
  for (const item of shown) {
    let group = transactions.at(-1);
    if (group?.tx !== item.tx) {
      group = { tx: item.tx, label: item.txLabel, author: item.author, at: item.at, operations: [] };
      transactions.push(group);
    }
    group.operations.push(item.operation);
  }
  return { timeline, revision: entries.at(-1)?.revision ?? null, since: since ?? null, transactions };
}

/** A config journal line as a `history` item at timeline revision `revision`. */
function configItem(entry: ConfigJournalEntry, revision: number) {
  const { tx, ...operation } = configOperation(entry);
  return { tx, txLabel: entry.txLabel, author: entry.author, at: entry.at, operation: { ...operation, revisionBefore: revision, revision } };
}

/** HistoryNotFound for a tx or op id missing from `timeline`'s journal. */
export function historyNotFound(target: string, timeline: string): RpcError {
  return new RpcError(
    ErrorCode.HistoryNotFound,
    `No ${target.startsWith("tx_") ? "transaction" : "operation"} ${target} in the history of timeline ${timeline}. ` +
      "List ids with `frameshell history` (pass --timeline for another timeline).",
    { target, timeline },
  );
}

/** HistoryNotFound for a target missing from `timeline`'s journal but in the journals of timelines `holding`. */
export function historyElsewhere(target: string, timeline: string, holding: readonly string[]): RpcError {
  return new RpcError(
    ErrorCode.HistoryNotFound,
    `No ${target.startsWith("tx_") ? "transaction" : "operation"} ${target} in the history of timeline ${timeline}: it ` +
      `changed timeline ${holding.join(", ")}. Pass --timeline ${holding[0]} to act on it there.`,
    { target, timeline, timelines: [...holding] },
  );
}

/**
 * Where the journal from `tail`'s first entry on fails to account for every
 * change up to `current`, as a phrase for error messages; null when it does:
 * each entry applied to what the previous one wrote (hash and revision), and
 * the file is what the last one wrote. A gap is an unjournaled edit (a hand
 * edit made while no daemon watched, a journal append that failed): it has
 * no inverse, so replaying inverses over it would silently drop it.
 */
export function journalGap(current: Timeline, tail: JournalEntry[]): string | null {
  for (let i = 1; i < tail.length; i++) {
    const [previous, entry] = [tail[i - 1]!, tail[i]!];
    if (entry.hashBefore !== previous.hash || entry.revisionBefore !== previous.revision) {
      return `between ${previous.id} (revision ${previous.revision}) and ${entry.id} (revision ${entry.revisionBefore})`;
    }
  }
  const last = tail.at(-1)!;
  if (timelineHash(current) !== last.hash || current.revision !== last.revision) {
    return `after ${last.id} (file at revision ${current.revision}, history ends at ${last.revision})`;
  }
  return null;
}

function patchKeys(patch: TimelinePatch): string[] {
  return [
    ...(patch.groups ?? []).map((entry) => `group:${entry.id}`),
    ...(patch.tracks ?? []).map((entry) => `track:${entry.id}`),
    ...(patch.clips ?? []).map((entry) => `clip:${entry.id}`),
    ...(patch.markers ?? []).map((entry) => `marker:${entry.id}`),
    ...(patch.tempo !== undefined ? ["tempo"] : []),
    ...(patch.letterbox !== undefined ? ["letterbox"] : []),
    ...Object.keys(patch.formatLetterbox ?? {}).map((id) => `letterbox:${id}`),
    ...(patch.order ? ["order"] : []),
  ];
}

/** The id an entity key names; `order` stands for itself. */
function entityId(key: string): string {
  return key.replace(/^(clip|track|group|marker):/, "");
}

/** Tracks a patch writes into: whole tracks and the tracks of its clip entries. */
function patchTracks(patch: TimelinePatch): Set<string> {
  return new Set([...(patch.tracks ?? []).map((entry) => entry.id), ...(patch.clips ?? []).map((entry) => entry.track)]);
}

/** State before `entry`, from the state right after it. */
function rewind(state: Timeline, entry: JournalEntry, target: string, timeline: string): Timeline {
  try {
    return applyPatch(state, entry.inverse.args);
  } catch (error) {
    throw new RpcError(
      ErrorCode.RevertConflict,
      `Cannot revert ${target}: the history of timeline ${timeline} no longer matches the file at ${entry.id} ` +
        `(${(error as Error).message}). Edit forward instead of reverting.`,
      { target, timeline, conflicts: [], hint: "Edit forward; the journal and the file disagree." },
    );
  }
}

function value(timeline: Timeline, key: string): unknown {
  if (key === "order") return timeline.tracks.map((track) => track.id);
  if (key === "tempo") return timeline.tempo ?? null;
  if (key === "letterbox") return timeline.letterbox ?? null;
  if (key.startsWith("letterbox:")) return timeline.formats?.[key.slice("letterbox:".length)]?.letterbox ?? null;
  const [kind, id] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)];
  if (kind === "track") return timeline.tracks.find((track) => track.id === id) ?? null;
  if (kind === "group") return timeline.groups?.find((group) => group.id === id) ?? null;
  if (kind === "marker") return timeline.markers?.find((marker) => marker.id === id) ?? null;
  for (const track of timeline.tracks) {
    if (track.kind === "subtitles") continue;
    const clip = track.clips.find((candidate) => candidate.id === id);
    if (clip) return { track: track.id, clip };
  }
  return null;
}

function snapshot(timeline: Timeline, keys: Set<string>): Map<string, unknown> {
  return new Map([...keys].map((key) => [key, value(timeline, key)]));
}

/** Whether foreign `entry` could have changed `key`: directly, or by rewriting the track holding it. */
function relates(entry: JournalEntry, key: string, ...states: Timeline[]): boolean {
  return patchRelates(entry.inverse.args, key, states);
}

/** Whether `patch` could change entity `key`: directly, or by rewriting the track holding it. */
function patchRelates(patch: TimelinePatch, key: string, states: Timeline[]): boolean {
  if (patchKeys(patch).includes(key)) return true;
  if (key === "order") return (patch.tracks ?? []).length > 0;
  // `tempo` and the clip it follows depend on each other: a tempo change relates to that clip, and a change of that clip to the tempo.
  const followed = states.map((state) => state.tempo?.clip).filter((clip) => clip !== undefined);
  if (key === "tempo") return followed.some((clip) => (patch.clips ?? []).some((entry) => entry.id === clip));
  if (patch.tempo !== undefined && key.startsWith("clip:") && followed.includes(key.slice("clip:".length))) return true;
  if (key.startsWith("track:")) return patchTracks(patch).has(key.slice("track:".length));
  if (key === "letterbox" || key.startsWith("letterbox:") || key.startsWith("group:") || key.startsWith("marker:")) return false;
  const holders = states.map((state) => (value(state, key) as { track: string } | null)?.track).filter((track) => track !== undefined);
  return holders.some((track) => (patch.tracks ?? []).some((entry) => entry.id === track));
}

/**
 * Ids two sets of changes both touch, as `planRevert` decides it (review mode
 * rebase, ADR 0019): an entity key of one side that a patch of the other
 * side could change. `states` are the timelines holding the clips, to find
 * a clip's track. Sorted; `order` stands for the track order.
 */
export function overlappingIds(ours: TimelinePatch[], theirs: TimelinePatch[], states: Timeline[]): string[] {
  const hits = new Set<string>();
  const check = (side: TimelinePatch[], other: TimelinePatch[]) => {
    for (const key of new Set(side.flatMap(patchKeys))) {
      if (other.some((patch) => patchRelates(patch, key, states))) hits.add(entityId(key));
    }
  };
  check(ours, theirs);
  check(theirs, ours);
  return [...hits].sort();
}

/** `found` oldest first. */
function conflictError(target: string, timeline: string, found: { entry: JournalEntry; ids: Set<string> }[]): RpcError {
  const conflicts: RevertConflict[] = found.map(({ entry, ids }) => ({
    id: entry.id,
    op: entry.op,
    author: entry.author,
    tx: entry.tx,
    ids: [...ids].sort(),
  }));
  const lines = conflicts.map((c) => `  ${c.id} ${c.op} by ${c.author} (${c.tx}) changed ${c.ids.join(", ")}`);
  const newestFirst = [...conflicts].reverse().map((c) => c.id);
  return new RpcError(
    ErrorCode.RevertConflict,
    `Cannot revert ${target} on timeline ${timeline}: later operations changed the same tracks or clips:\n${lines.join("\n")}\n` +
      `Revert them first (newest first: ${newestFirst.join(", ")}), or edit forward instead.`,
    { target, timeline, conflicts, hint: `Revert ${newestFirst.join(", ")} first, newest first.` },
  );
}

/** A timeline `tx.abort` could not revert, with the RevertConflict `planRevert` threw for it. */
export interface TimelineRevertFailure {
  root: string;
  timeline: string;
  error: RpcError;
}

/**
 * RevertConflict for a `tx.abort` refused on one or more timelines: says nothing
 * was undone and lists each timeline's conflicts. `data.conflicts` flattens them
 * (as for a one-timeline revert); `data.timelines` keeps them per timeline.
 */
export function abortConflictError(target: string, failures: TimelineRevertFailure[]): RpcError {
  const timelines = failures.map(({ root, timeline, error }) => {
    const data = error.data as { conflicts?: RevertConflict[]; hint?: string } | undefined;
    return { root, timeline, conflicts: data?.conflicts ?? [], hint: data?.hint ?? "" };
  });
  const names = timelines.map((entry) => entry.timeline).join(", ");
  return new RpcError(
    ErrorCode.RevertConflict,
    `Cannot abort ${target}: nothing was undone, because reverting it conflicts on timeline${failures.length > 1 ? "s" : ""} ${names}.\n` +
      `${failures.map(({ error }) => error.message).join("\n")}\n` +
      "The transaction stays open: resolve every conflict and abort again, or commit it.",
    {
      target,
      timeline: timelines[0]!.timeline,
      conflicts: timelines.flatMap((entry) => entry.conflicts),
      timelines,
      hint: timelines.map((entry) => `${entry.timeline}: ${entry.hint}`).join(" "),
    },
  );
}
