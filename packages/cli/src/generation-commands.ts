import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { type DaemonConnection, ErrorCode, type MethodResult, RpcError, formatCost } from "@frameshell/protocol";
import { UsageError } from "./timeline-commands.js";
import { shellWord } from "./voiceover-commands.js";

/** Help text of the `generation` commands (ADR 0054), in `frameshell --help`. */
export const GENERATION_USAGE = `  generation models            Video generation providers of this project, their models and limits
  generation create <name> (--prompt text | --prompt-file f) [--provider p] [--model m] [--duration s]
                           [--aspect 16:9] [--resolution 720p] [--reference file]… [--yes --confirmation token]
                               Generate one shot into assets/generated/<name>/take-<n>.mp4. It always asks first: without
                               --yes it sends nothing, prints model, length, price and every file that would be uploaded,
                               and the command that confirms it. Run that only once the person agreed; a price or file that
                               changed meanwhile asks again. Returns with a job (\`status\`); each run is a new take
  generation list              Takes made (generations.json: prompt, model, price) and the ones not finished yet
  generation resume <id>       Go on waiting for a generation whose job stopped; charges nothing new
`;

/** Flags each `generation` command takes besides the global ones. */
export const GENERATION_FLAGS: Record<string, readonly string[]> = {
  "generation models": [],
  "generation create": ["prompt", "prompt-file", "provider", "model", "duration", "aspect", "resolution", "reference", "yes", "confirmation"],
  "generation list": [],
  "generation resume": [],
};

type CreateInvocation = {
  kind: "generation.create";
  name: string;
  prompt?: string;
  promptFile?: string;
  provider?: string;
  model?: string;
  duration?: number;
  aspect?: string;
  resolution?: string;
  references: string[];
  yes: boolean;
  confirmation?: string;
};

/** A parsed `generation` command. */
export type GenerationInvocation = { kind: "generation.models" } | { kind: "generation.list" } | { kind: "generation.resume"; id: string } | CreateInvocation;

/** Flag values {@link parseGeneration} reads. */
export interface GenerationOptions {
  prompt?: string | undefined;
  "prompt-file"?: string | undefined;
  provider?: string | undefined;
  model?: string | undefined;
  duration?: string | undefined;
  aspect?: string | undefined;
  resolution?: string | undefined;
  reference?: string[] | undefined;
  yes?: boolean | undefined;
  confirmation?: string | undefined;
}

/** Parse `generation <sub> …`; null when the shape is wrong. Throws `UsageError` for a bad flag value. */
export function parseGeneration(rest: string[], options: GenerationOptions): GenerationInvocation | null {
  const [sub, ...args] = rest;
  if ((sub === "models" || sub === "list") && args.length === 0) return { kind: `generation.${sub}` };
  if (args.length !== 1) return null;
  if (sub === "resume") return { kind: "generation.resume", id: args[0]! };
  if (sub !== "create") return null;
  const { prompt, provider, model, aspect, resolution, confirmation } = options;
  const promptFile = options["prompt-file"];
  if ((prompt === undefined) === (promptFile === undefined)) throw new UsageError("generation create: give the prompt with --prompt or --prompt-file, one of them.");
  const duration = options.duration === undefined ? undefined : Number(options.duration);
  if (duration !== undefined && !(Number.isFinite(duration) && duration > 0)) throw new UsageError("--duration: expected seconds above 0, e.g. --duration 8.");
  if ((options.yes === true) !== (confirmation !== undefined)) throw new UsageError("--yes and --confirmation go together: the token says which ask the person agreed to.");
  return {
    kind: "generation.create",
    name: args[0]!,
    ...(prompt !== undefined ? { prompt } : {}),
    ...(promptFile !== undefined ? { promptFile } : {}),
    ...(provider !== undefined ? { provider } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(duration !== undefined ? { duration } : {}),
    ...(aspect !== undefined ? { aspect } : {}),
    ...(resolution !== undefined ? { resolution } : {}),
    references: options.reference ?? [],
    yes: options.yes === true,
    ...(confirmation !== undefined ? { confirmation } : {}),
  };
}

/** Run a parsed `generation` command and return its stdout text. */
export async function executeGeneration(conn: DaemonConnection, inv: GenerationInvocation, cwd: string, json: boolean): Promise<string> {
  const print = <T>(result: T, text: (result: T) => string) => (json ? `${JSON.stringify(result, null, 2)}\n` : text(result));
  switch (inv.kind) {
    case "generation.models":
      return print(await conn.request("generation.models", { cwd }), formatModels);
    case "generation.list":
      return print(await conn.request("generation.list", { cwd }), ({ takes }) => (takes.length === 0 ? "No generated takes.\n" : takes.map(formatTake).join("")));
    case "generation.resume":
      return print(await conn.request("generation.resume", { cwd, id: inv.id }), formatStarted);
    case "generation.create": {
      const { kind: _kind, prompt: typed, promptFile, ...params } = inv;
      const prompt = typed ?? (await readFile(resolve(cwd, promptFile!), "utf8").catch(() => {
        throw new UsageError(`--prompt-file: ${promptFile} cannot be read.`);
      }));
      const result = await conn.request("generation.create", { cwd, prompt, ...params }).catch((error: unknown) => {
        throw withConfirmation(error, inv);
      });
      return print(result, formatStarted);
    }
  }
}

/** The refusal with the command that confirms it: people read only the message, which does not hold the token. */
function withConfirmation(error: unknown, inv: CreateInvocation): unknown {
  if (!(error instanceof RpcError) || (error.code !== ErrorCode.ConfirmationRequired && error.code !== ErrorCode.ConfirmationStale)) return error;
  const token = (error.data as { confirmation?: unknown } | undefined)?.confirmation;
  if (typeof token !== "string") return error;
  const command = confirmGenerationCommand(inv, token);
  return new RpcError(error.code, `${error.message}\n${command ? `Once the person agreed: ${command}` : `Once the person agreed, run the same command with --yes --confirmation ${token}`}`, error.data);
}

/** The same `generation create` with the yes to ask `token`; null when a word cannot be quoted alike in every shell (a prompt with line breaks). */
export function confirmGenerationCommand(inv: CreateInvocation, token: string, platform: NodeJS.Platform = process.platform): string | null {
  const flags: [string, string | undefined][] = [
    ["--prompt", inv.prompt],
    ["--prompt-file", inv.promptFile],
    ["--provider", inv.provider],
    ["--model", inv.model],
    ["--duration", inv.duration?.toString()],
    ["--aspect", inv.aspect],
    ["--resolution", inv.resolution],
    ...inv.references.map((file): [string, string] => ["--reference", file]),
  ];
  const parts = ["frameshell", "generation", "create", inv.name];
  for (const [flag, text] of flags) {
    if (text === undefined) continue;
    const word = shellWord(text, platform);
    if (word === null) return null;
    parts.push(flag, word);
  }
  return [...parts, "--yes", "--confirmation", token].join(" ");
}

function formatModels({ providers }: MethodResult<"generation.models">): string {
  if (providers.length === 0) return "No video generation provider: install a plugin that provides one with `frameshell plugin install <spec>`.\n";
  return providers
    .map((provider) => {
      const lines = [provider.id, ...(provider.notice ? [`  ${provider.notice}`] : []), ...(provider.error ? [`  cannot list its models: ${provider.error}`] : [])];
      for (const model of provider.models) {
        const takes = (["image", "video", "audio"] as const).filter((kind) => model.references[kind] > 0).map((kind) => `${model.references[kind]} ${kind}`);
        const facts = [`${model.duration.min}-${model.duration.max} s`, model.aspects.join(" "), model.resolutions.join(" "), takes.length > 0 ? `references up to ${takes.join(", ")}` : "no references"];
        lines.push(`  ${model.id}  ${facts.filter((fact) => fact !== "").join(" · ")}`);
      }
      return `${lines.join("\n")}\n`;
    })
    .join("");
}

function formatTake(take: MethodResult<"generation.list">["takes"][number]): string {
  const facts = [take.state, `${take.provider}/${take.model}`, `${take.duration} s`, take.cost ? formatCost(take.cost) : "price unknown", ...(take.id ? [take.id] : [])];
  return `${take.asset}  ${facts.join(" · ")}\n  ${take.prompt.replace(/\s+/g, " ")}\n${take.error ? `  ${take.error}\n` : ""}`;
}

function formatStarted({ take, job }: MethodResult<"generation.create">): string {
  return `${take.asset}  generating with ${take.provider}/${take.model} (job ${job.id}, generation ${take.id}). Follow it with \`frameshell status\`.\n`;
}
