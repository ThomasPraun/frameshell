import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { GenerationRecordSchema, GenerationReferenceKindSchema } from "@frameshell/schema";
import { z } from "zod";
import { readJsonIfExists, writeJsonAtomic } from "../fs-util.js";

const Record = GenerationRecordSchema.shape;

/** A generation the person confirmed on this machine that has not become a take. */
const OpenGenerationSchema = z.strictObject({
  version: z.literal(1),
  id: z.string().regex(/^g_[0-9a-f]{16}$/),
  /** Idempotency key of its submit. */
  key: z.string().regex(/^[0-9a-f]{32}$/),
  /** Canonical project root. */
  root: z.string(),
  name: z.string(),
  asset: Record.asset,
  state: z.enum(["queued", "submitting", "submitted", "unknown", "failed", "canceled"]),
  provider: Record.provider,
  model: Record.model,
  prompt: Record.prompt,
  duration: Record.duration,
  aspect: Record.aspect,
  resolution: Record.resolution,
  /** `uri`: where the provider uploaded it; kept so a repeated submit sends the same params. */
  references: z.array(z.strictObject({ kind: GenerationReferenceKindSchema, path: z.string(), hash: z.string(), uri: z.string().nullable() })),
  cost: Record.cost,
  createdAt: Record.createdAt,
  requestId: z.string().nullable(),
  /** Hash of the file about to be moved to `asset`: tells a restart that the move already happened. */
  landing: z.string().nullable(),
  error: z.string().nullable(),
});

/** See {@link OpenGenerationSchema}. */
export type OpenGeneration = z.output<typeof OpenGenerationSchema>;

/** States with nothing left to do. */
export const SETTLED: ReadonlySet<OpenGeneration["state"]> = new Set(["failed", "canceled"]);

/** How long a generation that made no take is still listed. */
const SETTLED_KEPT_MS = 30 * 24 * 60 * 60_000;

/**
 * Open generations, one file each under the user's data directory. Never in the project: what is written here is
 * sent and paid for without asking again, so a project from someone else must not be able to bring its own.
 */
export class OpenGenerationStore {
  readonly #dir: string;

  constructor(dataDir: string) {
    this.#dir = join(dataDir, "generations");
  }

  /** Open generations of canonical `root`, oldest first. Unreadable files are skipped; old settled ones are deleted. */
  async list(root: string): Promise<OpenGeneration[]> {
    const found: OpenGeneration[] = [];
    for (const file of await readdir(this.#dir).catch(() => [] as string[])) {
      if (!file.endsWith(".json")) continue;
      const parsed = OpenGenerationSchema.safeParse(await readJsonIfExists(join(this.#dir, file)).catch(() => undefined));
      if (!parsed.success) continue;
      const open = parsed.data;
      if (SETTLED.has(open.state) && Date.now() - Date.parse(open.createdAt) > SETTLED_KEPT_MS) await this.remove(open.id);
      else if (open.root === root) found.push(open);
    }
    return found.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
  }

  /** Write `open` before going on: each step is on disk before the next one can charge. */
  async save(open: OpenGeneration): Promise<void> {
    await writeJsonAtomic(join(this.#dir, `${open.id}.json`), open);
  }

  /** Forget generation `id`. */
  async remove(id: string): Promise<void> {
    await rm(join(this.#dir, `${id}.json`), { force: true });
  }
}
