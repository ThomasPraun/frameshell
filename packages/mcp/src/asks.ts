import { createHash, randomBytes } from "node:crypto";
import { type DaemonConnection, ErrorCode, type MethodName, RpcError } from "@frameshell/protocol";
import {
  CLIENT_CAPABILITIES_META_KEY,
  type ClientCapabilities,
  type InputRequest,
  type InputRequiredResult,
  type Server,
  type ServerContext,
  createRequestStateCodec,
  inputRequired,
  inputResponse,
} from "@modelcontextprotocol/server";

/** Key of the one question a call may carry. */
export const CONFIRM_KEY = "confirm";

/** What a question was about, sealed in the request state that comes back with the answer. */
interface AskState {
  /** Fingerprint of the tool and the arguments the model sent. */
  call: string;
  /** `decision`: may the tool run at all. `run`: the daemon's ConfirmationRequired, answered with `yes`. */
  about: "decision" | "run";
  /** Token of the exact ask the person saw, when the daemon gave one. */
  confirmation?: string;
}

/** Signs request state for this process: one stdio server answers every round of a call. */
export const askCodec = createRequestStateCodec<AskState>({ key: randomBytes(32), ttlSeconds: 3600 });

/** The person's answer to a question of this call; `none` on the first round. */
export type Answer = { kind: "none" } | { kind: "mismatch" } | { kind: "accept" | "decline" | "cancel"; about: AskState["about"]; confirmation?: string };

/** Identity of a call: the same tool with the same arguments, whatever the key order. */
export function callFingerprint(tool: string, args: Record<string, unknown>): string {
  const canonical = JSON.stringify([tool, args], (_key, value: unknown) =>
    value !== null && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))) : value,
  );
  return createHash("sha256").update(canonical).digest("hex");
}

/** Whether this request's client can show the person a form. */
export function canAsk(server: Server, ctx: ServerContext): boolean {
  const envelope = ctx.mcpReq.envelope as Record<string, unknown> | undefined;
  const declared = envelope ? (envelope[CLIENT_CAPABILITIES_META_KEY] as ClientCapabilities | undefined) : server.getClientCapabilities();
  const elicitation = declared?.elicitation;
  // An empty object declares forms (the 2025-06-18 shape); one with only `url` does not.
  return elicitation !== undefined && (elicitation.form !== undefined || elicitation.url === undefined);
}

/** Read the answer this round carries for the call `call`. */
export function readAnswer(ctx: ServerContext, call: string): Answer {
  const response = inputResponse(ctx.mcpReq.inputResponses, CONFIRM_KEY);
  if (response.kind !== "elicit") return { kind: "none" };
  const state = ctx.mcpReq.requestState<AskState>();
  if (!state || state.call !== call) return { kind: "mismatch" };
  return { kind: response.action, about: state.about, ...(state.confirmation === undefined ? {} : { confirmation: state.confirmation }) };
}

/** A form with nothing to fill in: accepting it is the yes. */
export function confirmForm(message: string): InputRequest {
  return inputRequired.elicit({ message, requestedSchema: { type: "object", properties: {} } });
}

/** Answer the call with a question to the person; the client calls again with what they said. */
export async function ask(message: string, state: AskState): Promise<InputRequiredResult> {
  return inputRequired({ inputRequests: { [CONFIRM_KEY]: confirmForm(message) }, requestState: await askCodec.mint(state) });
}

/** Token of a refusal that waits for the person's yes (`ConfirmationRequired`, `ConfirmationStale`), or null for any other error. */
export function confirmationOf(error: unknown): { message: string; confirmation?: string } | null {
  if (!(error instanceof RpcError) || (error.code !== ErrorCode.ConfirmationRequired && error.code !== ErrorCode.ConfirmationStale)) return null;
  const token = (error.data as { confirmation?: unknown } | undefined)?.confirmation;
  return { message: forPerson(error.message), ...(typeof token === "string" ? { confirmation: token } : {}) };
}

/** The refusal without its instructions to the agent, which start at "Ask the person" or "Show the person". */
function forPerson(message: string): string {
  const facts = message.replace(/\s*(?:Ask|Show) the person [\s\S]*$/, "").trim();
  return `${facts || message}\n\nGo ahead?`;
}

/**
 * The question to put to the person before `method` runs, or null when it needs none. These decisions are theirs
 * alone (code with full access to the machine, a large download thrown away) and have no undo; what `revert` or a
 * new render brings back is never asked about.
 */
export async function decisionQuestion(method: MethodName | undefined, args: Record<string, unknown>, daemon: () => Promise<DaemonConnection>): Promise<string | null> {
  if (method === "project.trust") {
    if (args["decision"] !== "trust") return null;
    const { dir, plugins } = await (await daemon()).request("plugin.list", { cwd: String(args["cwd"]) });
    const names = plugins.map((plugin) => plugin.name).join(", ");
    return `Trust the plugins of ${dir}?\n\nPlugins: ${names || "none listed"}. Trusted plugins run with full access to this computer.`;
  }
  if (method === "plugin.install") {
    return `Install the plugin ${String(args["spec"])} into this project?\n\nIt is downloaded now, and plugins run with full access to this computer.`;
  }
  if (method === "binaries.remove") {
    return `Delete the download ${String(args["name"])} from this computer?\n\nFrameshell downloads it again the next time something needs it.`;
  }
  return null;
}
