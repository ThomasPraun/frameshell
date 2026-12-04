import { z } from "zod";
import { type ConfigDoc, ConfigDocSchema, ConfigPatchEntrySchema } from "./config.js";
import { ProposalDecisionSchema } from "./proposals.js";
import { AuthorSchema, OpIdSchema, OperationRecordObject, TxIdSchema } from "./timeline.js";

/**
 * History and transactions (SPEC §6.2): the journal line format of
 * `.frameshell/history/<timeline>.jsonl` and the results of `history`,
 * `tx.*` and `revert`.
 */

/**
 * One journal line: the operation record plus where it sits in history.
 * The journal is append-only; a revert is a new line with op `revert`.
 */
export const JournalEntrySchema = OperationRecordObject.extend({
  txLabel: z.string().nullable().describe("Label given to `tx.begin`; null for automatic transactions."),
  at: z.string().describe("ISO 8601 time the operation was applied."),
  revision: z.int().describe("Timeline revision after the operation."),
  hashBefore: z
    .string()
    .describe("Content hash of the timeline the operation was applied to; must equal the previous entry's `hash`, else the file changed outside the journal."),
  hash: z.string().describe("Content hash of the timeline the operation wrote. `revert` compares it to the file."),
  proposal: TxIdSchema.optional().describe("Set when the operation was accepted from a proposal (ADR 0019): the proposal's id, its `tx`."),
  warnings: z
    .array(z.string())
    .optional()
    .describe("The operation's `warnings` (applied anyway, worth fixing), kept so `history` and the app show them later (#829); absent when none."),
});

/** See {@link JournalEntrySchema}. */
export type JournalEntry = z.output<typeof JournalEntrySchema>;

/**
 * One line of `.frameshell/history/project.config.jsonl` (ADR 0036): a keyed change of a project-config
 * document, in the transaction it ran in. Undo = write each key's `before` back. `hashBefore`/`hash` chain the
 * document's keyed state like a timeline journal; a break means an edit outside the journal.
 */
export const ConfigJournalEntrySchema = z.object({
  id: OpIdSchema,
  op: z
    .string()
    .describe(
      "`format.add`, `format.remove`, `style.set`, `style.apply`, `file.write` (a `frameshell.json` write that changed " +
        "`formats`, or a `style.json` write that changed a value) or `revert`.",
    ),
  args: z.record(z.string(), z.unknown()),
  author: AuthorSchema,
  tx: TxIdSchema,
  txLabel: z.string().nullable(),
  at: z.string().describe("ISO 8601 time the operation was applied."),
  doc: ConfigDocSchema,
  patch: z.array(ConfigPatchEntrySchema).describe("Every key whose value changed."),
  hashBefore: z.string().describe("Hash of the document's keyed state the operation was applied to."),
  hash: z.string().describe("Hash of the keyed state it wrote."),
  undo: z
    .object({ method: z.string(), params: z.record(z.string(), z.unknown()) })
    .optional()
    .describe("`format.add`/`format.remove`/`style.set`: the call that undoes it."),
  proposal: TxIdSchema.optional().describe("Set when accepted from a proposal (ADR 0019): the proposal's id."),
});

/** See {@link ConfigJournalEntrySchema}. */
export type ConfigJournalEntry = z.output<typeof ConfigJournalEntrySchema>;

/** See {@link ConfigOperationSchema}. */
export interface ConfigOperation {
  id: string;
  op: string;
  args: Record<string, unknown>;
  author: string;
  tx: string;
  at: string;
  doc: ConfigDoc;
  touched: string[];
}

/**
 * A config operation as `revert`, `tx.abort` and `proposal.accept` report it.
 * Typed explicitly: inferred, it pushes the `methods` registry past the declaration size the compiler can print.
 */
export const ConfigOperationSchema: z.ZodType<ConfigOperation> = z.object({
  id: OpIdSchema,
  op: z.string(),
  args: z.record(z.string(), z.unknown()),
  author: AuthorSchema,
  tx: TxIdSchema,
  at: z.string(),
  doc: ConfigDocSchema,
  touched: z.array(z.string()).describe("Keys it changed, e.g. `format:9x16`."),
});

/** One operation as `history` lists it: the journal line without its inverse, plus the ids it touched. */
export const HistoryOperationSchema = z.object({
  id: OpIdSchema,
  op: z.string().describe("Operation name, e.g. `clip.trim`, or `revert`."),
  args: z.record(z.string(), z.unknown()),
  author: AuthorSchema,
  at: z.string(),
  revisionBefore: z.int(),
  revision: z.int(),
  touched: z
    .array(z.string())
    .describe("Ids of the multicam groups, tracks and clips this operation changed; for a config operation its keys, e.g. `format:9x16`."),
  doc: ConfigDocSchema.optional().describe(
    "Set on a project-config operation (ADR 0036), which changes no timeline: listed in every timeline's history, " +
      "`revisionBefore` = `revision` = the timeline's revision at the time.",
  ),
  warnings: z
    .array(z.string())
    .optional()
    .describe(
      "What the operation warned when it ran (e.g. effects a new multicam group leaves behind); absent when none or " +
        "journaled before protocol 195.",
    ),
});

/** Consecutive-in-time operations of one transaction, oldest first. */
export const HistoryTransactionSchema = z.object({
  tx: TxIdSchema,
  label: z.string().nullable().describe("Label from `tx begin`; null for automatic grouping."),
  author: AuthorSchema.describe("Author of the transaction's first operation."),
  at: z.string().describe("ISO 8601 time of its first operation."),
  operations: z.array(HistoryOperationSchema),
});

/** Result of `history`. */
export const HistoryResultSchema = z.object({
  timeline: z.string(),
  revision: z.int().nullable().describe("Revision after the last journaled operation; null when the journal is empty."),
  since: TxIdSchema.nullable().describe("The `since` transaction; only operations journaled after its last one are listed."),
  transactions: z.array(HistoryTransactionSchema).describe("Oldest first."),
  proposals: z
    .array(ProposalDecisionSchema)
    .describe(
      "Review mode (ADR 0019): proposals that changed this timeline and were decided, oldest first; with `since`, the " +
        "decision of that transaction and later ones. Tells an agent what became of its last proposal. Empty when none.",
    ),
});

/** See {@link HistoryResultSchema}. */
export type HistoryResult = z.output<typeof HistoryResultSchema>;
/** See {@link HistoryTransactionSchema}. */
export type HistoryTransaction = z.output<typeof HistoryTransactionSchema>;
/** See {@link HistoryOperationSchema}. */
export type HistoryOperation = z.output<typeof HistoryOperationSchema>;

/** A transaction as `tx.begin`, `tx.commit` and `tx.abort` report it. */
export const TransactionInfoSchema = z.object({
  tx: TxIdSchema,
  label: z.string(),
  author: AuthorSchema,
});

/** An explicit transaction still open (`tx begin` without commit or abort), as `status` lists it. */
export const OpenTransactionSchema = z.object({
  tx: TxIdSchema,
  label: z.string(),
  author: AuthorSchema,
  session: z
    .string()
    .nullable()
    .describe(
      "Terminal session of a `cli:<session>` author; null for other authors. A shell that closed with it open " +
        "can still end it: `FRAMESHELL_SESSION=<session> frameshell tx commit` (or `tx abort`).",
    ),
  operations: z.int().describe("Operations applied in it so far, every timeline."),
  timelines: z.array(z.string()).describe("Ids of the project's timelines it changed, e.g. `main`."),
  openedAt: z.string().nullable().describe("ISO 8601 time of `tx begin`; null when not recorded (opened by an older daemon)."),
  ageMs: z.number().nullable().describe("Milliseconds since `openedAt`; null when unknown."),
});

/** See {@link OpenTransactionSchema}. */
export type OpenTransaction = z.output<typeof OpenTransactionSchema>;

/** An operation that blocks a revert: it came later and changed what the revert would restore. */
export const RevertConflictSchema = z.object({
  id: OpIdSchema,
  op: z.string(),
  author: AuthorSchema,
  tx: TxIdSchema,
  ids: z.array(z.string()).describe("Track and clip ids both operations changed; config keys (e.g. `format:9x16`) for a config revert."),
});

/** See {@link RevertConflictSchema}. */
export type RevertConflict = z.output<typeof RevertConflictSchema>;

/** Where a clip sits: track and timeline seconds. */
export const ClipPlaceSchema = z.object({
  track: z.string(),
  start: z.number(),
  end: z.number().nullable().describe("Derived end; null when a nested timeline's length cannot be derived."),
});

/** One clip a transaction or operation changed, as `history.diff` reports it. */
export const ClipDiffSchema = z.object({
  clip: z.string(),
  change: z
    .enum(["added", "removed", "moved", "changed"])
    .describe("`moved`: other track or start, same length. `changed`: anything else (trim, speed, gain, props)."),
  before: ClipPlaceSchema.nullable().describe("Right before the target's first operation on the clip; null when added."),
  after: ClipPlaceSchema.nullable().describe("Right after the target's last operation on the clip; null when removed."),
});

/** Result of `history.diff`. */
export const HistoryDiffResultSchema = z.object({
  timeline: z.string(),
  target: z.string().describe("The transaction or operation id asked for."),
  clips: z.array(ClipDiffSchema).describe("In the order the target first changed them; clips changed and then restored are left out."),
});

/** See {@link ClipPlaceSchema}. */
export type ClipPlace = z.output<typeof ClipPlaceSchema>;
/** See {@link ClipDiffSchema}. */
export type ClipDiff = z.output<typeof ClipDiffSchema>;
/** See {@link HistoryDiffResultSchema}. */
export type HistoryDiffResult = z.output<typeof HistoryDiffResultSchema>;

/** One stretch of a track whose sound a transaction changed, as `history.sound` reports it. */
export const HistorySoundRangeSchema = z.object({
  from: z.number().describe("Timeline seconds, as the timeline is right after the target."),
  to: z.number(),
  kind: z.enum(["added", "removed", "level"]).describe("`added`: silent before, heard after. `removed`: heard before, silent after. `level`: heard on both sides, at another level."),
  change: z.number().describe("Median level move in dB over the range (after minus before; silence counts as -60 dBFS)."),
  largest: z.number().describe("Biggest level move in dB in the range, with its sign."),
});

/** One track whose sound a transaction changed. */
export const HistorySoundTrackSchema = z.object({
  track: z.string().describe("Track id; a program's sound track is `<track>/<inner track>`."),
  name: z.string(),
  ranges: z.array(HistorySoundRangeSchema).describe("Changed stretches in time order (at most 20)."),
  more: z.number().int().describe("Changed stretches past the listed ones."),
});

/** Result of `history.sound`. */
export const HistorySoundResultSchema = z.object({
  timeline: z.string(),
  target: z.string().describe("The transaction or operation id asked for."),
  tracks: z.array(HistorySoundTrackSchema).describe("Tracks whose sound changed, by track id."),
  unchanged: z.array(z.string()).describe("Ids of the tracks heard before or after whose sound did not change."),
  unheard: z.array(z.string()).describe("Assets that could not be decoded: their clips are not compared."),
});

/** See {@link HistorySoundRangeSchema}. */
export type HistorySoundRange = z.output<typeof HistorySoundRangeSchema>;
/** See {@link HistorySoundTrackSchema}. */
export type HistorySoundTrack = z.output<typeof HistorySoundTrackSchema>;
/** See {@link HistorySoundResultSchema}. */
export type HistorySoundResult = z.output<typeof HistorySoundResultSchema>;
