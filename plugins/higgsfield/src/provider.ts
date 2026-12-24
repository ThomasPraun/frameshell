import { extname } from "node:path";
import type { GenerationProvider, GenerationReference, GenerationReferenceKind, GenerationRequest, SubmittedGenerationRequest } from "@frameshell/plugin-api";
import { type ApiKey, HiggsfieldApi, RefusedError } from "./api.js";
import { type HiggsfieldModel, MODELS } from "./models.js";

/** Id of the provider: `--provider higgsfield-api`. */
export const PROVIDER_ID = "higgsfield-api";
/** Environment variable that holds the person's API key, `<key id>:<key secret>`. The only place it is ever read from. */
export const KEY_VARIABLE = "HIGGSFIELD_API_KEY";
/** Environment variable that points at another server speaking the same API (a local stand-in). */
export const BASE_URL_VARIABLE = "FRAMESHELL_HIGGSFIELD_BASE_URL";
/** Real API address. */
export const DEFAULT_BASE_URL = "https://api.higgsfield.ai";
/** Said with every ask (https://docs.higgsfield.ai/docs/enterprise/model-training.md). */
export const NOTICE =
  "Higgsfield may train its models on what is sent and generated unless the account turned on \"Exclude data from training\" (console.higgsfield.ai, Settings).";

/** File types the upload endpoint takes (https://docs.higgsfield.ai/docs/concepts/file-uploads.md). */
const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".wav": "audio/wav",
  ".mp4": "video/mp4",
};
const LIST_FIELDS = { image: "image_urls", video: "video_urls", audio: "audio_urls" } as const satisfies Record<GenerationReferenceKind, string>;

/** What {@link createHiggsfieldApiProvider} takes; every part defaults to the real thing, tests inject their own. */
export interface HiggsfieldApiOptions {
  /** HTTP client. Default `globalThis.fetch`. */
  fetch?: typeof fetch;
  /** Where the key and the address are read from, on every call. Default `process.env`. */
  env?: Readonly<Record<string, string | undefined>>;
  /** Longest pause a busy answer may ask for before its one repeat, ms. Default 60 s. */
  maxWaitMs?: number;
}

/**
 * The `higgsfield-api` generation provider (ADR 0054): shots from the documented video models of the Higgsfield API,
 * paid from the API balance of the person's account.
 */
export function createHiggsfieldApiProvider(options: HiggsfieldApiOptions = {}): GenerationProvider {
  const env = () => options.env ?? process.env;
  const base = () => {
    const address = (env()[BASE_URL_VARIABLE]?.trim() || DEFAULT_BASE_URL).replace(/\/+$/, "");
    if (!/^https:\/\//i.test(address) && !isLocal(address)) throw new Error(`${BASE_URL_VARIABLE} must start with https:// (http:// only for this computer)`);
    return address;
  };
  const api = () => new HiggsfieldApi({ fetch: options.fetch ?? globalThis.fetch, base: base(), key: readKey(env()[KEY_VARIABLE]), maxWaitMs: options.maxWaitMs ?? 60_000 });
  return {
    id: PROVIDER_ID,
    notice: NOTICE,
    idempotentSubmit: true,
    models: () => MODELS.map(({ text: _text, media: _media, videoBilling: _videoBilling, ...model }) => model),

    async estimate(request) {
      const model = modelOf(request.model);
      checkRequest(model, request);
      // The endpoints with references want addresses of uploaded files, and nothing is uploaded before the person's yes.
      const answer = (await api().call("POST", `estimate/${model.text}`, AbortSignal.timeout(60_000), settings(request))) as { usd?: unknown } | null;
      const usd = typeof answer?.usd === "string" && answer.usd.trim() !== "" ? Number(answer.usd) : answer?.usd;
      if (typeof usd !== "number" || !Number.isFinite(usd)) return null;
      return { cost: usd, currency: "USD", ...mayExceed(model, request.references) };
    },

    async upload(reference, context) {
      const client = api();
      const contentType = contentTypeOf(reference.path);
      const answer = (await client.call("POST", "files/generate-upload-url", context.signal, { content_type: contentType })) as {
        public_url?: unknown;
        upload_url?: unknown;
        upload_headers?: Record<string, string>;
      } | null;
      const { public_url: address, upload_url: target } = answer ?? {};
      if (!isSafeAddress(address) || !isSafeAddress(target)) throw new Error("Higgsfield gave no usable address to upload the file to");
      await client.put(target, reference.path, { "Content-Type": contentType, ...answer?.upload_headers }, context.signal);
      return address;
    },

    async submit(request, context) {
      const model = modelOf(request.model);
      let answer: unknown;
      try {
        answer = await api().call("POST", endpointOf(model, request), context.signal, { ...settings(request), ...media(model, request) }, { "Idempotency-Key": context.idempotencyKey });
      } catch (error) {
        // A 5xx may come after the request was accepted, and a used key means that it was: both leave the outcome open.
        if (error instanceof RefusedError && error.status < 500 && !/idempotency-key/i.test(error.message)) return { refused: error.message };
        throw error;
      }
      const id = (answer as { request_id?: unknown } | null)?.request_id;
      if (typeof id !== "string" || id === "") throw new Error("Higgsfield took the request but gave no request id");
      return { requestId: id };
    },

    async status(requestId, context) {
      const answer = (await api().call("GET", `requests/${encodeURIComponent(requestId)}/status`, context.signal)) as {
        status?: unknown;
        error?: unknown;
        video?: { url?: unknown };
      } | null;
      switch (answer?.status) {
        case "queued":
          return { state: "queued" };
        case "in_progress":
          return { state: "running" };
        case "canceled":
          return { state: "canceled" };
        case "nsfw":
          return { state: "failed", error: "its content filter stopped the shot; it was not charged" };
        case "failed":
          return { state: "failed", error: `${typeof answer.error === "string" && answer.error ? api().scrub(answer.error) : "the generation failed"}; it was not charged` };
        case "completed":
          if (typeof answer.video?.url !== "string") return { state: "failed", error: "it finished without a video; check the account to see whether it was charged" };
          return { state: "done", url: answer.video.url };
        default:
          throw new Error("Higgsfield gave a status Frameshell does not know");
      }
    },

    async cancel(requestId, context) {
      try {
        await api().call("POST", `requests/${encodeURIComponent(requestId)}/cancel`, context.signal);
        return true;
      } catch (error) {
        // 400: it already started, so it runs to the end and is charged.
        if (error instanceof RefusedError && error.status === 400) return false;
        throw error;
      }
    },
  };
}

function readKey(value: string | undefined): ApiKey {
  const key = value?.trim();
  if (!key) throw new Error(`${KEY_VARIABLE} is not set: create a key at console.higgsfield.ai and set it as <key id>:<key secret>`);
  const [id, secret, ...rest] = key.split(":");
  if (!id || !secret || rest.length > 0 || /\s/.test(key)) throw new Error(`${KEY_VARIABLE} must be <key id>:<key secret>`);
  return { id, secret };
}

function modelOf(id: string): HiggsfieldModel {
  const model = MODELS.find((candidate) => candidate.id === id);
  if (!model) throw new Error(`no model "${id}"`);
  return model;
}

/** Refuse before the ask what the service would refuse after the upload. */
function checkRequest(model: HiggsfieldModel, { duration, references }: GenerationRequest): void {
  if (!Number.isInteger(duration)) throw new Error(`${model.id} makes whole seconds; ${duration} was asked for`);
  for (const { path } of references) contentTypeOf(path);
  if (model.media?.as === "frames" && references.length === 0) throw new Error(`${model.id} starts from a picture: give the first frame as a reference`);
  if (model.id === "minimax-h3" && references.length > 0 && references.every(({ kind }) => kind === "audio")) {
    throw new Error("minimax-h3 takes audio references only next to an image or a video");
  }
}

function contentTypeOf(path: string): string {
  const type = CONTENT_TYPES[extname(path).toLowerCase()];
  if (!type) throw new Error(`Higgsfield does not take ${extname(path) || "such"} files (it takes ${Object.keys(CONTENT_TYPES).join(", ")}): convert the reference first`);
  return type;
}

function mayExceed(model: HiggsfieldModel, references: readonly GenerationReference[]): { mayExceed?: string } {
  if (!references.some(({ kind }) => kind === "video")) return {};
  return { mayExceed: `the estimate is without the reference video, because Higgsfield prices it once uploaded; ${model.videoBilling ?? "it may bill the video too"}` };
}

function settings({ prompt, duration, aspect, resolution }: Pick<GenerationRequest, "prompt" | "duration" | "aspect" | "resolution">): Record<string, unknown> {
  return { prompt, duration, ...(resolution === null ? {} : { resolution }), ...(aspect === null ? {} : { aspect_ratio: aspect }) };
}

const endpointOf = (model: HiggsfieldModel, { references }: SubmittedGenerationRequest) => (references.length > 0 && model.media ? model.media.endpoint : model.text);

function media(model: HiggsfieldModel, { references }: SubmittedGenerationRequest): Record<string, unknown> {
  if (references.length === 0) return {};
  if (model.media?.as === "frames") {
    const [first, last] = references;
    return { image_url: first!.uri, ...(last ? { end_image_url: last.uri } : {}) };
  }
  // Unused lists are left out: several models refuse an empty one.
  const lists: Record<string, (string | null)[]> = {};
  for (const { kind, uri } of references) (lists[LIST_FIELDS[kind]] ??= []).push(uri);
  return lists;
}

const isLocal = (address: string) => /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/i.test(address);
const isSafeAddress = (address: unknown): address is string => typeof address === "string" && (/^https:\/\//i.test(address) || isLocal(address));
