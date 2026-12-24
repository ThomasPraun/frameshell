import { readFile } from "node:fs/promises";
import type { BatchManifest, DaemonConnection, JobInfo, MethodName, MethodResult } from "@frameshell/protocol";
import type { CallToolResult } from "@modelcontextprotocol/server";

/** How long a long-running call may take before it is answered with a task. */
export const TASK_GRACE_MS = 1_500;
/** How often a task asks the daemon about its jobs; also the polling hint for the client. */
export const TASK_POLL_MS = 2_000;
/** Failed polls in a row (a daemon restart) before a task gives up following its jobs. */
const MAX_LOST_POLLS = 30;

/** What a followed job reports while it runs. */
export interface FollowOptions {
  daemon: () => Promise<DaemonConnection>;
  cwd: string;
  /** Aborted when the client cancels the task. */
  signal: AbortSignal;
  status: (message: string) => void;
  /** Test seam. Default {@link TASK_POLL_MS}. */
  pollMs?: number;
}

/** What the jobs of a finished call came to: the result with their final state, and whether any failed. */
export interface Followed {
  result: unknown;
  failed: boolean;
}

/**
 * `render` and `batch.render` answer as soon as their jobs are queued. In a task, wait for those jobs, so the task's
 * result is the finished files. Null when `method` queues nothing to wait for. Canceling the task cancels the jobs.
 */
export function followable(method: MethodName | undefined, result: unknown): ((options: FollowOptions) => Promise<Followed>) | null {
  if (method === "render") return (options) => followRender(result as MethodResult<"render">, options);
  if (method === "batch.render") {
    const batch = result as MethodResult<"batch.render">;
    return batch.dryRun || batch.manifest === null ? null : (options) => followBatch(batch, options);
  }
  return null;
}

async function followRender(result: MethodResult<"render">, options: FollowOptions): Promise<Followed> {
  const ids = result.renders.map((render) => render.job.id);
  const stop = () => {
    for (const job of ids) void options.daemon().then((conn) => conn.request("job.cancel", { cwd: options.cwd, job })).catch(() => {});
  };
  const jobs = await poll(options, stop, async (conn) => {
    const { jobs: all } = await conn.request("job.list", { cwd: options.cwd, active: false });
    const mine = ids.map((id) => all.find((job) => job.id === id));
    // The daemon restarted: its jobs are gone and nothing renders them any more.
    if (mine.some((job) => job === undefined)) return { value: mine };
    const jobs = mine as JobInfo[];
    if (jobs.every(ended)) return { value: mine };
    return { message: jobs.map((job, i) => describeJob(job, result.renders[i]!.output)).join("; ") };
  });
  const renders = result.renders.map((render, i) => ({
    ...render,
    job: jobs[i] ?? { ...render.job, state: "failed" as const, error: "The daemon stopped before this render ended; render again." },
  }));
  return { result: { ...result, job: renders[0]!.job, renders }, failed: renders.some(({ job }) => job.state !== "done") };
}

async function followBatch(result: MethodResult<"batch.render">, options: FollowOptions): Promise<Followed> {
  const stop = () =>
    void options.daemon().then((conn) => conn.request("batch.cancel", { cwd: options.cwd, file: result.file, out: result.out })).catch(() => {});
  const manifest = await poll(options, stop, async () => {
    const now = JSON.parse(await readFile(result.manifest!, "utf8")) as BatchManifest;
    if (now.state !== "running") return { value: now };
    const done = now.entries.filter((entry) => entry.status === "done").length;
    return { message: `Rendering the batch: ${done} of ${now.entries.length} files done` };
  });
  // Rows this call did not render keep their earlier entries, failed ones included: they say nothing about this run.
  const asked = new Set(result.entries.filter((entry) => entry.status === "queued" || entry.status === "running").map((entry) => `${entry.row}/${entry.format}`));
  const failed = manifest.entries.some((entry) => asked.has(`${entry.row}/${entry.format}`) && entry.status !== "done");
  return { result: { ...result, state: manifest.state, entries: manifest.entries, jobs: [] }, failed };
}

/** Ask `look` every {@link TASK_POLL_MS} until it has a value; `stop` runs once if the task is canceled first. */
async function poll<T>(
  { daemon, signal, status, pollMs = TASK_POLL_MS }: FollowOptions,
  stop: () => void,
  look: (conn: DaemonConnection) => Promise<{ value: T } | { message: string }>,
): Promise<T> {
  let lost = 0;
  for (;;) {
    if (signal.aborted) {
      stop();
      throw signal.reason;
    }
    try {
      const seen = await look(await daemon());
      if ("value" in seen) return seen.value;
      status(seen.message);
      lost = 0;
    } catch (error) {
      if (++lost >= MAX_LOST_POLLS) throw error;
    }
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, pollMs);
      signal.addEventListener("abort", done, { once: true });
    });
  }
}

function ended(job: JobInfo): boolean {
  return job.state === "done" || job.state === "failed" || job.state === "canceled";
}

function describeJob(job: JobInfo, output: string): string {
  const name = output.split(/[\\/]/).at(-1)!;
  if (job.state === "queued") return `${name}: queued${job.position === null ? "" : `, number ${job.position} in line`} (${job.id})`;
  if (job.state === "running") return `${name}: ${Math.round(job.progress * 100)}%${job.step ? `, ${job.step}` : ""} (${job.id})`;
  return `${name}: ${job.state} (${job.id})`;
}

/** `value` when `work` settles within `ms`, else null while it goes on. A rejection within `ms` rejects. */
export async function settledWithin<T>(work: Promise<T>, ms: number): Promise<{ value: T } | null> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([work.then((value) => ({ value })), new Promise<null>((resolve) => (timer = setTimeout(resolve, ms, null)))]);
  } finally {
    clearTimeout(timer);
  }
}

/** Marks a tool result as failed when a job it waited for failed or was canceled. */
export function asToolResult(text: string, failed: boolean): CallToolResult {
  return { content: [{ type: "text", text }], ...(failed ? { isError: true } : {}) };
}
