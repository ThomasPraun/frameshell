// `generation.*` (ADR 0054): ask → open generation on disk → upload → submit → poll → download → take in assets/generated/
// → ledger. Every step is saved before the next, so a restart goes on from where it was and never pays twice.
import { createHash, randomBytes } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readdir, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { GenerationContext, GenerationModel, GenerationProvider, GenerationReferenceKind, GenerationRequest } from "@frameshell/plugin-api";
import { type Cost, ErrorCode, type JobInfo, type MediaProbe, type MethodResult, RpcError, type ValidatedParams, formatCost } from "@frameshell/protocol";
import { GENERATIONS_FILE, type GenerationRecord, type GenerationsFile, createGenerationsFile, parseGenerationsFile } from "@frameshell/schema";
import { canonicalPath, canonicalPathSync, exists, readJsonIfExists, renameRetrying, sha256File, writeJsonAtomic } from "../fs-util.js";
import type { JobContext, JobQueue } from "../jobs/queue.js";
import { SerialByRoot } from "../serial-by-root.js";
import { type DownloadOptions, downloadTake } from "./download.js";
import { type OpenGeneration, OpenGenerationStore, SETTLED } from "./open-store.js";

/** Project-relative folder of generated takes, one folder per shot. */
export const GENERATED_DIR = "assets/generated";

/** What may be sent along, by extension. */
const REFERENCE_KINDS: Readonly<Record<string, GenerationReferenceKind>> = {
  ".png": "image", ".jpg": "image", ".jpeg": "image", ".webp": "image", ".gif": "image",
  ".mp4": "video", ".mov": "video", ".webm": "video", ".mkv": "video",
  ".wav": "audio", ".mp3": "audio", ".m4a": "audio", ".aac": "audio", ".flac": "audio", ".ogg": "audio",
};

/**
 * How long after the person's yes something may still be sent without asking: past it prices and intentions may have
 * changed, and no service says how long it remembers an idempotency key.
 */
const SEND_WITHIN_MS = 60 * 60_000;
const SUBMIT_TRIES = 3;
/** Failed status checks in a row before the job stops; the generation stays open. */
const STATUS_TRIES = 10;
/** Longest one job waits for the service, so a request that never ends does not keep the daemon up. */
const WAIT_LIMIT_MS = 3 * 60 * 60_000;

/** Options of {@link GenerationService}. */
export interface GenerationServiceOptions {
  dataDir: string;
  /** A queue of its own: a job waits minutes for a service without using this machine. */
  jobs: JobQueue;
  /** Throws `GenerationProviderNotFound`, `ProjectNotTrusted` or `InvalidPlugin`. */
  provider(root: string, id: string): Promise<GenerationProvider>;
  /** Every provider the project can use. */
  providers(root: string): Promise<GenerationProvider[]>;
  ensureBinary(root: string, name: string): Promise<string>;
  probe(root: string, file: string, signal: AbortSignal): Promise<MediaProbe>;
  /** Import a take already under `assets/`. */
  importAsset(root: string, file: string): Promise<unknown>;
  /** Tests only: first and longest pause between status checks, ms. */
  pollMs?: readonly [number, number];
  /** Tests only: answers downloads without a network. */
  fetch?: DownloadOptions["fetch"];
}

type CreateParams = ValidatedParams<"generation.create">;
type Take = MethodResult<"generation.list">["takes"][number];

/** Runs video generations and keeps their ledger; the only writer of `generations.json`. */
export class GenerationService {
  readonly #options: GenerationServiceOptions;
  readonly #open: OpenGenerationStore;
  readonly #serial = new SerialByRoot();
  /** Job on each open generation, by generation id. */
  readonly #running = new Map<string, string>();
  /** Canonical roots whose open generations went on already. */
  readonly #attached = new Set<string>();
  readonly #stop = new AbortController();

  constructor(options: GenerationServiceOptions) {
    this.#options = options;
    this.#open = new OpenGenerationStore(options.dataDir);
  }

  /** `generation.models`. */
  async models(root: string): Promise<MethodResult<"generation.models">> {
    const providers = await this.#options.providers(root);
    return {
      providers: await Promise.all(
        providers.map(async (provider) => {
          const base = { id: provider.id, notice: provider.notice ?? null };
          try {
            return { ...base, error: null, models: (await provider.models()).map(describeModel) };
          } catch (error) {
            return { ...base, error: messageOf(error), models: [] };
          }
        }),
      ),
    };
  }

  /** `generation.create`: see its registry entry. */
  async create(root: string, cwd: string, params: CreateParams): Promise<MethodResult<"generation.create">> {
    const provider = await this.#choose(root, params.provider);
    const model = await this.#model(provider, params.model);
    const files = await Promise.all(params.references.map((file) => resolveReference(root, cwd, file)));
    const settings = checkLimits(provider.id, model, params, files);
    const request: GenerationRequest = {
      model: model.id,
      prompt: params.prompt,
      ...settings,
      references: files.map(({ kind, path }) => ({ kind, path: join(root, ...path.split("/")) })),
    };
    const { cost, mayExceed } = await this.#estimate(provider, request);
    requireConfirmation(provider, request, files, cost, mayExceed, params);

    return this.#serial.run(root, async () => {
      const canonical = await canonicalPath(root);
      const open: OpenGeneration = {
        version: 1,
        id: `g_${randomBytes(8).toString("hex")}`,
        key: randomBytes(16).toString("hex"),
        root: canonical,
        name: params.name,
        asset: takePath(params.name, await this.#nextTake(root, canonical, params.name)),
        state: "queued",
        provider: provider.id,
        model: model.id,
        prompt: params.prompt,
        ...settings,
        references: files.map((file) => ({ ...file, uri: null })),
        cost,
        createdAt: new Date().toISOString(),
        requestId: null,
        landing: null,
        error: null,
      };
      await this.#open.save(open);
      const job = this.#enqueue(root, open);
      return { dir: root, take: openTake(open, job.id), job };
    });
  }

  /** `generation.list`. Throws `InvalidProjectFile` for an unreadable ledger. */
  async list(root: string): Promise<MethodResult<"generation.list">> {
    const ledger = await readGenerations(root);
    const open = await this.#open.list(await canonicalPath(root));
    return { dir: root, takes: [...ledger.takes.map(doneTake), ...open.map((entry) => openTake(entry, this.#running.get(entry.id) ?? null))] };
  }

  /** `generation.resume`. */
  async resume(root: string, id: string): Promise<MethodResult<"generation.resume">> {
    const refuse = (reason: string, message: string) => new RpcError(ErrorCode.InvalidOperation, `generation.resume: ${message}`, { op: "generation.resume", reason, field: "id" });
    const open = (await this.#open.list(await canonicalPath(root))).find((entry) => entry.id === id);
    if (!open) throw refuse("unknown-generation", `no open generation ${id} in this project; \`generation.list\` shows them.`);
    if (SETTLED.has(open.state)) throw refuse("over", `${id} is ${open.state}: there is nothing to wait for. Ask for a new take with \`generation.create\`.`);
    if (open.state === "unknown" && !((await this.#options.provider(root, open.provider)).idempotentSubmit && sendable(open))) {
      throw refuse("unknown-outcome", `the service never said whether it took ${id}, and sending it again could charge twice. Check the account at ${open.provider}, then ask for a new take if it is not there.`);
    }
    const job = this.#enqueue(root, open);
    return { dir: root, take: openTake(open, job.id), job };
  }

  /** Go on with the open generations of a project, once per daemon: a project counts as opened on every request, and a job that failed since is the person's to resume. */
  async attach(root: string): Promise<void> {
    const key = canonicalPathSync(root);
    if (this.#attached.has(key)) return;
    this.#attached.add(key);
    await this.#serial.run(root, async () => {
      for (const open of await this.#open.list(key)) {
        if (!this.#stop.signal.aborted && open.state !== "unknown" && !SETTLED.has(open.state)) this.#enqueue(root, open);
      }
    });
  }

  /** Cancel `generate` job `id`; undefined when it is not one. */
  async cancel(id: string): Promise<JobInfo | undefined> {
    const before = this.#options.jobs.get(id);
    const after = this.#options.jobs.cancel(id);
    if (before?.state === "queued" && after?.state === "canceled") {
      const generation = [...this.#running].find(([, job]) => job === id)?.[0];
      const open = (await this.#open.list(await canonicalPath(before.project))).find((entry) => entry.id === generation);
      if (generation) this.#running.delete(generation);
      // A resumed job can wait for a slot with its request already at the service: only what was not sent ends here.
      if (open?.state === "queued") await this.#open.save({ ...open, state: "canceled" });
    }
    return after;
  }

  /** The daemon is closing: jobs stop where they are and go on when the project opens again. */
  stop(): void {
    this.#stop.abort();
  }

  async #choose(root: string, id: string | undefined): Promise<GenerationProvider> {
    if (id !== undefined) return this.#options.provider(root, id);
    const providers = await this.#options.providers(root);
    if (providers.length === 1) return providers[0]!;
    if (providers.length === 0) {
      throw new RpcError(ErrorCode.GenerationProviderNotFound, "No video generation provider in this project: `frameshell plugin catalog` lists the official one, what it needs and costs. The person chooses.", { provider: null, available: [] });
    }
    const available = providers.map((provider) => provider.id);
    throw invalidParam("provider", `Name a generation provider (available: ${available.join(", ")}).`);
  }

  async #model(provider: GenerationProvider, id: string | undefined): Promise<GenerationModel> {
    const models = await providerCall(provider, () => provider.models());
    const model = id === undefined ? models[0] : models.find((candidate) => candidate.id === id);
    if (!model) throw invalidParam("model", id === undefined ? `${provider.id} offers no model.` : `${provider.id} has no model "${id}" (models: ${models.map((known) => known.id).join(", ") || "none"}).`);
    return model;
  }

  async #estimate(provider: GenerationProvider, request: GenerationRequest): Promise<{ cost: Cost | null; mayExceed: string | null }> {
    const estimate = await providerCall(provider, () => provider.estimate(request));
    if (estimate === null) return { cost: null, mayExceed: null };
    if (!Number.isFinite(estimate.cost) || estimate.cost < 0) throw failed(provider, `it priced the shot at ${estimate.cost}`);
    return { cost: { amount: estimate.cost, currency: estimate.currency }, mayExceed: estimate.mayExceed ?? null };
  }

  /** First take number of shot `name` that no file, ledger entry or open generation has. Call inside `#serial`. */
  async #nextTake(root: string, canonical: string, name: string): Promise<number> {
    const folder = `${GENERATED_DIR}/${name}/`;
    const files = (await readdir(join(root, ...GENERATED_DIR.split("/"), name)).catch(() => [] as string[])).map((file) => folder + file);
    const recorded = (await readGenerations(root)).takes.map((take) => take.asset);
    const open = (await this.#open.list(canonical)).filter((entry) => !SETTLED.has(entry.state)).map((entry) => entry.asset);
    const numbers = [...files, ...recorded, ...open]
      .filter((path) => path.startsWith(folder))
      .map((path) => Number(/^take-(\d+)\./i.exec(path.slice(folder.length))?.[1] ?? 0));
    return Math.max(0, ...numbers) + 1;
  }

  #enqueue(root: string, open: OpenGeneration): JobInfo {
    const running = this.#running.get(open.id);
    const active = running === undefined ? undefined : this.#options.jobs.get(running);
    if (active && (active.state === "queued" || active.state === "running")) return active;
    const job = this.#options.jobs.enqueue({
      kind: "generate",
      project: root,
      asset: open.asset,
      output: join(root, ...open.asset.split("/")),
      run: (ctx) => this.#run(root, open, ctx).finally(() => this.#running.delete(open.id)),
    });
    this.#running.set(open.id, job.id);
    return job;
  }

  async #run(root: string, open: OpenGeneration, ctx: JobContext): Promise<void> {
    const save = async (change: Partial<OpenGeneration>) => {
      Object.assign(open, change);
      await this.#open.save(open);
    };
    const outDir = await mkdtemp(join(tmpdir(), "frameshell-generation-"));
    const context = (signal: AbortSignal): GenerationContext => ({ outDir, signal, ensureBinary: (name) => this.#options.ensureBinary(root, name) });
    let provider: GenerationProvider | undefined;
    try {
      if (await this.#landed(root, open)) return;
      provider = await this.#options.provider(root, open.provider);
      if (open.requestId === null) await this.#submit(root, provider, open, ctx, context, save);
      ctx.signal.throwIfAborted();
      ctx.update({ step: "generate" });
      const result = await this.#wait(provider, open, ctx, context(ctx.signal), save);
      ctx.update({ step: "download", progress: 0.9 });
      await this.#land(root, open, result, outDir, ctx, save);
    } catch (error) {
      if (this.#stop.signal.aborted || SETTLED.has(open.state) || open.state === "unknown") throw error;
      if (!ctx.signal.aborted) {
        await save({ error: messageOf(error) });
        throw error;
      }
      if (open.requestId === null) await save({ state: "canceled", error: null });
      else if (await this.#cancelAtService(provider, open.requestId, context(this.#stop.signal))) await save({ state: "canceled", error: null });
      else await save({ error: "You stopped waiting, but the service did not cancel it and may charge it. `generation resume` fetches the take." });
      throw error;
    } finally {
      await rm(outDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async #submit(
    root: string,
    provider: GenerationProvider,
    open: OpenGeneration,
    ctx: JobContext,
    context: (signal: AbortSignal) => GenerationContext,
    save: (change: Partial<OpenGeneration>) => Promise<void>,
  ): Promise<void> {
    const sentBefore = open.state !== "queued";
    const unknown = async (why: string): Promise<never> => {
      const error = `${why} It may or may not be running and charged: check the account at ${provider.id} before asking again.`;
      await save({ state: "unknown", error });
      throw new Error(error);
    };
    const over = async (error: string): Promise<never> => {
      await save({ state: "failed", error });
      throw new Error(error);
    };
    if (sentBefore && !provider.idempotentSubmit) await unknown("Frameshell stopped while the request was being sent.");
    if (!sendable(open)) {
      if (sentBefore) await unknown("Frameshell stopped while the request was being sent, too long ago to send it again safely.");
      await over("Not sent: too long passed since the person confirmed it. Nothing was charged; ask again.");
    }
    for (const reference of open.references) {
      const path = join(root, ...reference.path.split("/"));
      if ((await hashOf(path).catch(() => null)) !== reference.hash) {
        const changed = `${reference.path} changed since the person confirmed it.`;
        if (sentBefore) await unknown(changed);
        await over(`Not sent: ${changed} Nothing was charged; ask again.`);
      }
    }
    if (provider.upload) {
      ctx.update({ step: "upload" });
      for (const [index, reference] of open.references.entries()) {
        if (reference.uri !== null) continue;
        const uri = await provider.upload({ kind: reference.kind, path: join(root, ...reference.path.split("/")) }, context(ctx.signal));
        await save({ references: open.references.map((entry, at) => (at === index ? { ...entry, uri } : entry)) });
      }
    }
    ctx.signal.throwIfAborted();
    ctx.update({ step: "generate" });
    await save({ state: "submitting", error: null });
    const { model, prompt, duration, aspect, resolution } = open;
    const references = open.references.map(({ kind, path, uri }) => ({ kind, path: join(root, ...path.split("/")), uri }));
    for (let attempt = 1; ; attempt++) {
      let answer;
      try {
        // Not the job's signal: a cancel in the middle of a submit would leave its outcome unknown.
        answer = await provider.submit({ model, prompt, duration, aspect, resolution, references }, { ...context(this.#stop.signal), idempotencyKey: open.key });
      } catch (error) {
        if (this.#stop.signal.aborted) throw error;
        if (!provider.idempotentSubmit || attempt === SUBMIT_TRIES) await unknown(`${provider.id} did not answer: ${messageOf(error)}.`);
        await sleep(this.#poll[0] * attempt, undefined, { signal: this.#stop.signal });
        continue;
      }
      if ("refused" in answer) await over(`${provider.id} refused it: ${answer.refused}`);
      else await save({ state: "submitted", requestId: answer.requestId });
      return;
    }
  }

  get #poll(): readonly [number, number] {
    return this.#options.pollMs ?? [2_000, 10_000];
  }

  /** Poll until the service is done; throws once it failed or cannot be reached. */
  async #wait(provider: GenerationProvider, open: OpenGeneration, ctx: JobContext, context: GenerationContext, save: (change: Partial<OpenGeneration>) => Promise<void>): Promise<{ url: string } | { file: string }> {
    const deadline = Date.now() + WAIT_LIMIT_MS;
    let failures = 0;
    for (let pause = this.#poll[0]; ; pause = Math.min(pause * 1.5, this.#poll[1])) {
      try {
        const status = await provider.status(open.requestId!, context);
        failures = 0;
        if (status.state === "done") return status;
        if (status.state === "failed" || status.state === "canceled") {
          const error = status.state === "failed" ? `${provider.id}: ${status.error}` : `${provider.id} canceled it.`;
          await save({ state: status.state, error });
          throw new Error(error);
        }
        if (status.state === "running" && status.progress !== undefined) ctx.update({ progress: 0.9 * status.progress });
      } catch (error) {
        if (ctx.signal.aborted || SETTLED.has(open.state)) throw error;
        if (++failures === STATUS_TRIES) throw new Error(`${provider.id} cannot be reached: ${messageOf(error)}. The service has the request; \`generation resume\` asks again.`, { cause: error });
      }
      if (Date.now() > deadline) throw new Error(`${provider.id} has not finished after ${WAIT_LIMIT_MS / 3_600_000} hours. \`generation resume\` asks again.`);
      await sleep(pause, undefined, { signal: ctx.signal });
    }
  }

  /** Bring the result in as the take: hidden name first, so neither the media watcher nor a reader sees half a file. */
  async #land(root: string, open: OpenGeneration, result: { url: string } | { file: string }, outDir: string, ctx: JobContext, save: (change: Partial<OpenGeneration>) => Promise<void>): Promise<void> {
    const folder = join(root, ...GENERATED_DIR.split("/"), open.name);
    const partial = join(folder, `.${open.id}.partial`);
    await mkdir(folder, { recursive: true });
    try {
      if ("url" in result) {
        await downloadTake(result.url, partial, { signal: ctx.signal, progress: (fraction) => ctx.update({ progress: 0.9 + 0.09 * fraction }), ...(this.#options.fetch ? { fetch: this.#options.fetch } : {}) });
      } else {
        const inside = relative(await realpath(outDir), await realpath(result.file));
        if (inside.startsWith("..") || isAbsolute(inside)) throw new Error(`${open.provider} returned a file outside its own folder.`);
        await copyFile(result.file, partial);
      }
      const probe = await this.#options.probe(root, partial, ctx.signal);
      if (!probe.video || probe.video.still) throw new Error(`${open.provider} returned a file that is not a video.`);
      const hash = await hashOf(partial);
      await this.#serial.run(root, async () => {
        const taken = await exists(join(root, ...open.asset.split("/")));
        await save({ landing: hash, ...(taken ? { asset: takePath(open.name, await this.#nextTake(root, open.root, open.name)) } : {}) });
        await renameRetrying(partial, join(root, ...open.asset.split("/")));
        await this.#record(root, open, hash);
      });
      await this.#options.importAsset(root, join(root, ...open.asset.split("/")));
    } finally {
      await rm(partial, { force: true }).catch(() => {});
    }
  }

  /** Finish a take whose file was already in place when the daemon stopped. */
  async #landed(root: string, open: OpenGeneration): Promise<boolean> {
    const { landing } = open;
    const file = join(root, ...open.asset.split("/"));
    if (landing === null || (await hashOf(file).catch(() => null)) !== landing) return false;
    await this.#serial.run(root, () => this.#record(root, open, landing));
    await this.#options.importAsset(root, file);
    return true;
  }

  /** Put `open` in the ledger and forget it. Call inside `#serial`. */
  async #record(root: string, open: OpenGeneration, hash: string): Promise<void> {
    const { asset, provider, model, prompt, duration, aspect, resolution, cost, createdAt } = open;
    const references = open.references.map(({ kind, path, hash: content }) => ({ kind, path, hash: content }));
    const take: GenerationRecord = { asset, hash, provider, model, prompt, duration, aspect, resolution, references, requestId: open.requestId!, cost, createdAt };
    const ledger = await readGenerations(root);
    await writeJsonAtomic(join(root, GENERATIONS_FILE), { ...ledger, takes: [...ledger.takes.filter((entry) => entry.asset !== asset), take] });
    await this.#open.remove(open.id);
  }

  async #cancelAtService(provider: GenerationProvider | undefined, requestId: string, context: GenerationContext): Promise<boolean> {
    if (!provider?.cancel) return false;
    return provider.cancel(requestId, context).catch(() => false);
  }
}

/** `generations.json`, or an empty ledger when there is none. Throws `InvalidProjectFile`. */
export async function readGenerations(root: string): Promise<GenerationsFile> {
  const path = join(root, GENERATIONS_FILE);
  const invalid = (details: string) => new RpcError(ErrorCode.InvalidProjectFile, `Invalid ${path}:\n${details}`, { path, details });
  let raw: unknown;
  try {
    raw = await readJsonIfExists(path);
  } catch (error) {
    throw invalid(messageOf(error));
  }
  if (raw === undefined) return createGenerationsFile();
  const parsed = parseGenerationsFile(raw);
  if (!parsed.ok) throw invalid(parsed.error);
  return parsed.value;
}

interface ReferenceFile {
  kind: GenerationReferenceKind;
  /** Project-relative. */
  path: string;
  hash: string;
}

/** A reference as given, checked: a media file whose real place is inside the project, since it leaves the computer. */
async function resolveReference(root: string, cwd: string, file: string): Promise<ReferenceFile> {
  const candidates = isAbsolute(file) ? [file] : [resolve(cwd, file), resolve(root, file)];
  let real: string | null = null;
  for (const candidate of candidates) real ??= (await stat(candidate).catch(() => null))?.isFile() ? await realpath(candidate) : null;
  if (real === null) throw new RpcError(ErrorCode.AssetNotFound, `Reference ${file} is not a file of this project.`, { path: file });
  const rel = relative(await realpath(root), real);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new RpcError(ErrorCode.OutsideProject, `Reference ${file} is outside the project ${root}: import it first.`, { path: file });
  }
  const kind = REFERENCE_KINDS[extname(real).toLowerCase()];
  if (!kind) throw invalidParam("references", `${file} is not an image, video or audio file (${Object.keys(REFERENCE_KINDS).join(", ")}).`);
  return { kind, path: rel.split(sep).join("/"), hash: await hashOf(real) };
}

/** The request's settings with the model's defaults; throws `InvalidParams` for what the model does not take. */
function checkLimits(provider: string, model: GenerationModel, params: CreateParams, files: readonly ReferenceFile[]): Pick<GenerationRequest, "duration" | "aspect" | "resolution"> {
  const name = `${model.id} (${provider})`;
  const duration = params.duration ?? model.duration.default;
  if (duration < model.duration.min || duration > model.duration.max) {
    throw invalidParam("duration", `${name} makes ${model.duration.min} to ${model.duration.max} s, not ${duration}.`);
  }
  const pick = (field: "aspect" | "resolution", options: readonly string[]): string | null => {
    const asked = params[field];
    if (asked === undefined) return options[0] ?? null;
    if (!options.includes(asked)) throw invalidParam(field, options.length > 0 ? `${name} has no ${field} ${asked} (it has: ${options.join(", ")}).` : `${name} decides its ${field} by itself: leave it out.`);
    return asked;
  };
  if (model.maxPrompt !== undefined && params.prompt.length > model.maxPrompt) {
    throw invalidParam("prompt", `${name} takes prompts of up to ${model.maxPrompt} characters; this one has ${params.prompt.length}.`);
  }
  for (const kind of ["image", "video", "audio"] as const) {
    const count = files.filter((file) => file.kind === kind).length;
    const most = model.references[kind] ?? 0;
    if (count > most) throw invalidParam("references", `${name} takes ${most === 0 ? "no" : `up to ${most}`} ${kind} references; ${count} given.`);
  }
  return { duration, aspect: pick("aspect", model.aspects), resolution: pick("resolution", model.resolutions) };
}

/** Throws the ask unless the call carries the person's yes to exactly this one. */
function requireConfirmation(provider: GenerationProvider, request: GenerationRequest, files: readonly ReferenceFile[], cost: Cost | null, mayExceed: string | null, params: CreateParams): void {
  const { model, prompt, duration, aspect, resolution } = request;
  const notice = provider.notice ?? null;
  const confirmation = createHash("sha256")
    .update(JSON.stringify([params.name, provider.id, model, prompt, duration, aspect, resolution, files.map((file) => [file.path, file.hash]), cost ? [cost.amount, cost.currency] : null, mayExceed, notice]))
    .digest("hex")
    .slice(0, 32);
  if (params.yes && params.confirmation === confirmation) return;
  const uploads = files.map((file) => file.path);
  const facts = [
    `Generating ${duration} s of video with ${model} (${provider.id}) ${cost ? `costs about ${formatCost(cost)}${mayExceed === null ? "" : ` or more: ${mayExceed}`}` : "may cost money: the provider gives no price"}.`,
    uploads.length > 0 ? `It sends the prompt and ${uploads.length === 1 ? "this file" : "these files"} to the service: ${uploads.join(", ")}.` : "It sends the prompt to the service, and no files.",
    ...(notice ? [notice] : []),
  ].join(" ");
  const data = { provider: provider.id, model, duration, cost, mayExceed, uploads, notice, confirmation };
  if (params.yes && params.confirmation !== undefined) {
    const hint = "Show the person the new ask; pass its `confirmation` with `yes` once they agree.";
    throw new RpcError(ErrorCode.ConfirmationStale, `The request, a file or the price changed since the person confirmed: nothing was sent. ${facts} ${hint}`, { ...data, hint });
  }
  throw new RpcError(ErrorCode.ConfirmationRequired, `${facts} Ask the person to confirm, then call again with \`yes\` and this \`confirmation\` (CLI \`--yes --confirmation\`).`, data);
}

const takePath = (name: string, take: number) => `${GENERATED_DIR}/${name}/take-${take}.mp4`;
const sendable = (open: OpenGeneration) => Date.now() - Date.parse(open.createdAt) < SEND_WITHIN_MS;
const hashOf = async (path: string) => `sha256:${await sha256File(path)}`;
const messageOf = (error: unknown) => (error as Error)?.message ?? String(error);

function describeModel(model: GenerationModel): MethodResult<"generation.models">["providers"][number]["models"][number] {
  const { image = 0, video = 0, audio = 0 } = model.references;
  return {
    id: model.id,
    label: model.label ?? null,
    duration: { ...model.duration },
    aspects: [...model.aspects],
    resolutions: [...model.resolutions],
    references: { image, video, audio },
    maxPrompt: model.maxPrompt ?? null,
  };
}

function doneTake(take: GenerationRecord): Take {
  const { hash: _hash, references, ...rest } = take;
  return { ...rest, id: null, state: "done", references: references.map(({ kind, path }) => ({ kind, path })), error: null, job: null };
}

function openTake(open: OpenGeneration, job: string | null): Take {
  const { id, asset, state, provider, model, prompt, duration, aspect, resolution, cost, requestId, createdAt, error } = open;
  const references = open.references.map(({ kind, path }) => ({ kind, path }));
  return { id, asset, state, provider, model, prompt, duration, aspect, resolution, references, cost, requestId, createdAt, error, job };
}

function invalidParam(field: string, message: string): RpcError {
  return new RpcError(ErrorCode.InvalidParams, message, { issues: [{ path: [field], message }] });
}

function failed(provider: GenerationProvider, details: string): RpcError {
  return new RpcError(ErrorCode.GenerationFailed, `${provider.id} failed, and nothing was sent to generate: ${details}`, { provider: provider.id, details });
}

/** A provider call before anything is sent; its failure reaches the caller as `GenerationFailed`. */
async function providerCall<T>(provider: GenerationProvider, call: () => Promise<T> | T): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof RpcError) throw error;
    throw failed(provider, messageOf(error));
  }
}
