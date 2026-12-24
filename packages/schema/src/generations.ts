import { z } from "zod";
import { SCHEMA_VERSION, type ParseResult, formatIssues } from "./common.js";

/** Canonical `$schema` URL for a project's `generations.json`. */
export const GENERATIONS_SCHEMA_URL = `https://frameshell.dev/schema/v${SCHEMA_VERSION}/generations.json`;

/** Project-relative path of the ledger of generated takes (ADR 0054). */
export const GENERATIONS_FILE = "generations.json";

/** Name of a shot: the folder of its takes under `assets/generated/`. */
export const GENERATION_NAME = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

/** Kind of a file sent along with a prompt. */
export const GenerationReferenceKindSchema = z.enum(["image", "video", "audio"]);

const HashSchema = z.string().regex(/^sha256:[0-9a-f]{64}$/, "must look like `sha256:<64 hex digits>`");

/** How one generated take was made. */
export const GenerationRecordSchema = z.strictObject({
  asset: z
    .string()
    .regex(/^assets\/generated\/[^\\]+$/, "must be a project-relative path under `assets/generated/`")
    .describe("The take, e.g. `assets/generated/opening/take-1.mp4`."),
  hash: HashSchema.describe("Content of the take when it was written."),
  provider: z.string().min(1).describe("Generation provider id."),
  model: z.string().min(1).describe("Model id of that provider."),
  prompt: z.string().min(1),
  duration: z.number().positive().describe("Length asked for, seconds; the file says what came back."),
  aspect: z.string().nullable().describe("Aspect asked for; null when the model decides."),
  resolution: z.string().nullable().describe("Resolution asked for; null when the model decides."),
  references: z
    .array(z.strictObject({ kind: GenerationReferenceKindSchema, path: z.string().min(1).describe("Project-relative."), hash: HashSchema }))
    .describe("Files sent along, in the order given, with the content they had."),
  requestId: z.string().min(1).describe("The service's id of the request."),
  cost: z
    .strictObject({ amount: z.number().min(0), currency: z.string().min(1) })
    .nullable()
    .describe("Estimate the person confirmed, in the service's own unit; null when it gave none."),
  createdAt: z.iso.datetime().describe("When the person confirmed it."),
});

/**
 * Zod model of `generations.json` (ADR 0054): how each generated take was made, one entry per file. Written by the
 * daemon when a take lands; holds no key and no address of the service.
 */
export const GenerationsFileSchema = z.strictObject({
  $schema: z.string().optional(),
  schemaVersion: z.literal(SCHEMA_VERSION),
  takes: z.array(GenerationRecordSchema).default([]),
});

/** Validated `generations.json` content. */
export type GenerationsFile = z.output<typeof GenerationsFileSchema>;

/** One take of a {@link GenerationsFile}. */
export type GenerationRecord = GenerationsFile["takes"][number];

/** A ledger with no takes, as the daemon writes it first. */
export function createGenerationsFile(): GenerationsFile {
  return { $schema: GENERATIONS_SCHEMA_URL, schemaVersion: SCHEMA_VERSION, takes: [] };
}

/** Validate unknown input as `generations.json`. Never throws. */
export function parseGenerationsFile(input: unknown): ParseResult<GenerationsFile> {
  const result = GenerationsFileSchema.safeParse(input);
  return result.success ? { ok: true, value: result.data } : { ok: false, error: formatIssues(result.error) };
}
