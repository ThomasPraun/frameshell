import { readFile, stat } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";

/** The person's key: `Authorization: Key <id>:<secret>`. */
export interface ApiKey {
  id: string;
  secret: string;
}

/** The service answered with an error, so what was asked did not happen. */
export class RefusedError extends Error {
  override readonly name = "RefusedError";
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const BODY_LIMIT = 300;
const CALL_TIMEOUT_MS = 60_000;
const UPLOAD_TIMEOUT_MS = 15 * 60_000;
/** Our own limit: the file is read into memory, because storage needs its length up front. */
const UPLOAD_LIMIT_BYTES = 512 * 1024 * 1024;

/** What {@link HiggsfieldApi} needs. */
export interface ApiOptions {
  fetch: typeof fetch;
  base: string;
  key: ApiKey;
  /** Longest wait a 429 answer may ask for before its one repeat, ms. */
  maxWaitMs: number;
}

/** JSON calls to the Higgsfield API. Every error text is scrubbed of the key and of addresses. */
export class HiggsfieldApi {
  constructor(private readonly options: ApiOptions) {}

  /**
   * One call. Throws {@link RefusedError} for an answer that is an error, and a plain error when there was no answer.
   * A 429 is repeated once after the pause it asks for: nothing was accepted.
   */
  async call(method: "GET" | "POST", path: string, signal: AbortSignal, body?: unknown, headers: Record<string, string> = {}): Promise<unknown> {
    const { key, base, maxWaitMs } = this.options;
    for (let attempt = 0; ; attempt++) {
      const response = await this.#send(`${base}/${path}`, CALL_TIMEOUT_MS, signal, {
        method,
        headers: { Authorization: `Key ${key.id}:${key.secret}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await response.text().catch((error: unknown) => {
        throw this.#lost(error, signal);
      });
      if (response.ok) return parse(text);
      const pause = Number(response.headers.get("retry-after") ?? 1) * 1000;
      if (response.status === 429 && attempt === 0 && pause <= maxWaitMs) {
        await sleep(pause, undefined, { signal });
        continue;
      }
      throw new RefusedError(response.status, this.#refusal(response.status, text));
    }
  }

  /** Send a file to the storage address the API gave, with the headers it gave and never the key. */
  async put(url: string, file: string, headers: Record<string, string>, signal: AbortSignal): Promise<void> {
    const { size } = await stat(file);
    if (size > UPLOAD_LIMIT_BYTES) throw new Error(`the file has ${Math.round(size / 1e6)} MB; the limit is ${Math.round(UPLOAD_LIMIT_BYTES / 1e6)} MB`);
    const response = await this.#send(url, UPLOAD_TIMEOUT_MS, signal, { method: "PUT", headers, body: await readFile(file) });
    await response.body?.cancel().catch(() => {});
    if (!response.ok) throw new Error(`Higgsfield's storage refused the file (HTTP ${response.status})`);
  }

  async #send(url: string, timeout: number, signal: AbortSignal, init: RequestInit): Promise<Response> {
    try {
      // A redirect could take the key or the file to another server.
      return await this.options.fetch(url, { ...init, redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]) });
    } catch (error) {
      throw this.#lost(error, signal);
    }
  }

  #lost(error: unknown, signal: AbortSignal): Error {
    if (signal.aborted) return error as Error;
    const code = (error as { cause?: { code?: unknown } } | null)?.cause?.code;
    return new Error(`could not reach Higgsfield: ${this.scrub(error instanceof Error ? error.message : String(error))}${typeof code === "string" ? ` (${code})` : ""}`);
  }

  #refusal(status: number, text: string): string {
    const detail = this.scrub(detailOf(text));
    const said = detail ? `: ${detail}` : "";
    switch (status) {
      case 401:
        return "Higgsfield rejected the key (HTTP 401): check HIGGSFIELD_API_KEY";
      case 403:
        return `Higgsfield refused it (HTTP 403), usually for lack of API balance, which is separate from the credits of a plan: see console.higgsfield.ai${said}`;
      case 429:
        return `Higgsfield's queue for this account is full (HTTP 429): try later${said}`;
      case 423:
      case 503:
        return `Higgsfield has the model blocked or not ready (HTTP ${status}): try later or another model${said}`;
      default:
        return `Higgsfield ${status >= 500 ? "had a server error" : "refused the request"} (HTTP ${status})${said}`;
    }
  }

  /** Take the key and every address out of `text`, then cut it short. A signed address gives access to the file. */
  scrub(text: string): string {
    const { id, secret } = this.options.key;
    let clean = text.split(secret).join("[key]").split(id).join("[key]");
    clean = clean.replace(/https?:\/\/[^\s"'<>]+/gi, "[address]");
    return clean.length > BODY_LIMIT ? `${clean.slice(0, BODY_LIMIT)}...` : clean;
  }
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** `detail` of an error body: a text, `{ message }`, or the list of a failed validation. */
function detailOf(text: string): string {
  const detail = (parse(text) as { detail?: unknown } | null)?.detail;
  if (typeof detail === "string") return detail.trim();
  if (Array.isArray(detail)) {
    return detail
      .map((issue: { loc?: unknown[]; msg?: unknown }) => [issue?.loc?.at(-1), issue?.msg].filter((part) => part !== undefined).join(": "))
      .join("; ");
  }
  const message = (detail as { message?: unknown } | null | undefined)?.message;
  return typeof message === "string" ? message.trim() : text.trim();
}
