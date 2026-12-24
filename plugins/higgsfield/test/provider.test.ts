import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GenerationReference, GenerationRequest } from "@frameshell/plugin-api";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MODELS, NOTICE, createHiggsfieldApiProvider } from "../src/index.js";
import { type Answer, type Seen, startStub } from "./stub.js";

const ID = "fake-key-id-0123";
const SECRET = "fake-secret-456789";

let dir: string;
let stub: Awaited<ReturnType<typeof startStub>>;
let answer: (seen: Seen, base: string) => Answer;

beforeEach(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "frameshell-higgsfield-")));
  answer = () => [500];
  stub = await startStub((seen, base) => answer(seen, base));
});

afterEach(async () => {
  await stub.stop();
  rmSync(dir, { recursive: true, force: true });
});

const provider = (env: Record<string, string> = {}, maxWaitMs = 2_000) =>
  createHiggsfieldApiProvider({ env: { HIGGSFIELD_API_KEY: `${ID}:${SECRET}`, FRAMESHELL_HIGGSFIELD_BASE_URL: stub.base, ...env }, maxWaitMs });
const context = () => ({ outDir: dir, signal: new AbortController().signal, ensureBinary: () => Promise.reject(new Error("not used")) });
const submitContext = () => ({ ...context(), idempotencyKey: "0123456789abcdef0123456789abcdef" });
const request = (change: Partial<GenerationRequest> = {}): GenerationRequest => ({ model: "muse-video-2", prompt: "A slow push in", duration: 8, aspect: "16:9", resolution: "720p", references: [], ...change });
const image: GenerationReference = { kind: "image", path: "/p/a.png" };
const video: GenerationReference = { kind: "video", path: "/p/b.mp4" };
const sent = (references: GenerationReference[]) => references.map((reference, index) => ({ ...reference, uri: `https://cdn.example/${index}` }));
const json = (seen: Seen) => JSON.parse(seen.body.toString("utf8")) as unknown;

describe("models", () => {
  it("offers each model once, with its default inside its limits, and says what training does with the files", () => {
    expect(new Set(MODELS.map((model) => model.id)).size).toBe(MODELS.length);
    for (const { id, duration, references, media } of MODELS) {
      expect(duration.default >= duration.min && duration.default <= duration.max, id).toBe(true);
      expect(Object.values(references).some((count) => count > 0), id).toBe(media !== undefined);
    }
    expect(provider().notice).toBe(NOTICE);
  });

  it("shows no endpoint and no price", async () => {
    for (const model of await provider().models()) expect(Object.keys(model).sort().filter((key) => ["text", "media", "videoBilling"].includes(key))).toEqual([]);
  });
});

describe("estimate", () => {
  it("asks the service for the price of the prompt alone, with the key in its header", async () => {
    answer = () => [200, { usd: "0.64" }];
    expect(await provider().estimate(request({ references: [image] }))).toEqual({ cost: 0.64, currency: "USD" });
    expect(stub.requests).toHaveLength(1);
    expect(stub.requests[0]).toMatchObject({ method: "POST", path: "/estimate/meta/muse-video-2.0/text-to-video", headers: { authorization: `Key ${ID}:${SECRET}` } });
    expect(json(stub.requests[0]!)).toEqual({ prompt: "A slow push in", duration: 8, resolution: "720p", aspect_ratio: "16:9" });
  });

  it("says that a reference video can raise the bill", async () => {
    answer = () => [200, { usd: "0.64" }];
    expect(await provider().estimate(request({ references: [video] }))).toMatchObject({ cost: 0.64, mayExceed: expect.stringContaining("higher rate") });
  });

  it("knows no price when the answer has none", async () => {
    for (const body of [{}, { usd: "" }, { usd: "soon" }, "not json"]) {
      answer = () => [200, body];
      expect(await provider().estimate(request())).toBeNull();
    }
  });

  it("refuses before asking what the service would refuse after the upload", async () => {
    const refused = (change: Partial<GenerationRequest>) => Promise.resolve().then(() => provider().estimate(request(change)));
    await expect(refused({ duration: 4.5 })).rejects.toThrow("whole seconds");
    await expect(refused({ references: [{ kind: "video", path: "/p/b.mov" }] })).rejects.toThrow("does not take .mov files");
    await expect(refused({ model: "kling-4.5-frames" })).rejects.toThrow("give the first frame");
    await expect(refused({ model: "minimax-h3", references: [{ kind: "audio", path: "/p/c.wav" }] })).rejects.toThrow("only next to an image or a video");
    expect(stub.requests).toEqual([]);
  });

  it("names the variable for a missing or malformed key, without repeating it", async () => {
    await expect(provider({ HIGGSFIELD_API_KEY: "" }).estimate(request())).rejects.toThrow("HIGGSFIELD_API_KEY is not set");
    const error = await Promise.resolve(provider({ HIGGSFIELD_API_KEY: "just-one-part" }).estimate(request())).catch((caught: Error) => caught);
    expect((error as Error).message).toBe("HIGGSFIELD_API_KEY must be <key id>:<key secret>");
    expect(stub.requests).toEqual([]);
  });

  it("sends the key only over https, except to this computer", async () => {
    await expect(provider({ FRAMESHELL_HIGGSFIELD_BASE_URL: "http://example.com" }).estimate(request())).rejects.toThrow("must start with https://");
    await expect(provider({ FRAMESHELL_HIGGSFIELD_BASE_URL: "http://localhost.example.com" }).estimate(request())).rejects.toThrow("must start with https://");
  });
});

describe("upload", () => {
  it("puts the file at the address it was given, with its headers and without the key", async () => {
    const file = join(dir, "a.png");
    writeFileSync(file, "picture");
    answer = (seen, base) =>
      seen.method === "PUT" ? [200] : [200, { public_url: "https://cdn.example/a.png", upload_url: `${base}/storage?signature=s`, upload_headers: { "Content-Type": "image/png", "x-amz-tagging": "retention=temporary" } }];
    expect(await provider().upload!({ kind: "image", path: file }, context())).toBe("https://cdn.example/a.png");
    const [asked, put] = stub.requests;
    expect(json(asked!)).toEqual({ content_type: "image/png" });
    expect(put).toMatchObject({ method: "PUT", path: "/storage?signature=s", headers: { "content-type": "image/png", "x-amz-tagging": "retention=temporary", "content-length": "7" } });
    expect(put!.headers.authorization).toBeUndefined();
    expect(put!.body.toString()).toBe("picture");
  });

  it("does not send a file to an unsafe address, nor name the address when storage refuses it", async () => {
    const file = join(dir, "a.png");
    writeFileSync(file, "picture");
    answer = () => [200, { public_url: "https://cdn.example/a.png", upload_url: "http://storage.example/a" }];
    await expect(provider().upload!({ kind: "image", path: file }, context())).rejects.toThrow("no usable address");
    answer = (seen, base) => (seen.method === "PUT" ? [403] : [200, { public_url: "https://cdn.example/a.png", upload_url: `${base}/storage?signature=s` }]);
    await expect(provider().upload!({ kind: "image", path: file }, context())).rejects.toThrow(/^Higgsfield's storage refused the file \(HTTP 403\)$/);
  });
});

describe("submit", () => {
  const accepted = (): Answer => [200, { status: "queued", request_id: "r-1" }];

  it("sends the prompt to the text endpoint with the idempotency key", async () => {
    answer = accepted;
    expect(await provider().submit(request() as never, submitContext())).toEqual({ requestId: "r-1" });
    expect(stub.requests[0]).toMatchObject({ path: "/meta/muse-video-2.0/text-to-video", headers: { "idempotency-key": submitContext().idempotencyKey } });
  });

  it("sends references as lists in the order given, and only the lists it uses", async () => {
    answer = accepted;
    await provider().submit({ ...request(), references: sent([image, video, image]) }, submitContext());
    expect(stub.requests[0]!.path).toBe("/meta/muse-video-2.0/reference-to-video");
    expect(json(stub.requests[0]!)).toMatchObject({ image_urls: ["https://cdn.example/0", "https://cdn.example/2"], video_urls: ["https://cdn.example/1"] });
    expect(json(stub.requests[0]!)).not.toHaveProperty("audio_urls");
  });

  it("sends the pictures of a frames model as its first and last frame", async () => {
    answer = accepted;
    await provider().submit({ ...request({ model: "kling-4.5-frames", aspect: null, resolution: "480p" }), references: sent([image, image]) }, submitContext());
    expect(stub.requests[0]!.path).toBe("/kling-video/v4.5-preview/image-to-video");
    expect(json(stub.requests[0]!)).toEqual({ prompt: "A slow push in", duration: 8, resolution: "480p", image_url: "https://cdn.example/0", end_image_url: "https://cdn.example/1" });
  });

  it("reports a refusal, which charges nothing, with what the person can do", async () => {
    const refusal = async (...given: Answer) => {
      answer = () => given;
      return provider().submit(request() as never, submitContext());
    };
    expect(await refusal(403, { detail: "Not enough credits" })).toEqual({ refused: expect.stringMatching(/balance.*Not enough credits/) });
    expect(await refusal(422, { detail: [{ loc: ["body", "duration"], msg: "too long" }] })).toEqual({ refused: expect.stringContaining("duration: too long") });
    expect(await refusal(401, { detail: "Invalid credentials" })).toEqual({ refused: expect.stringContaining("HIGGSFIELD_API_KEY") });
  });

  it("leaves the outcome open when the answer is lost, unclear or says the key was used", async () => {
    const outcomes: Answer[] = [[500, { detail: "boom" }], [503], [200, {}], [422, { detail: "Idempotency-Key was already used with different request parameters" }]];
    for (const given of outcomes) {
      answer = () => given;
      await expect(provider().submit(request() as never, submitContext())).rejects.toThrow();
    }
    await stub.stop();
    await expect(provider().submit(request() as never, submitContext())).rejects.toThrow("could not reach Higgsfield");
  });

  it("waits once when the queue is full, and gives up when the wait is long", async () => {
    let calls = 0;
    answer = () => (++calls === 1 ? [429, { detail: { message: "Too many" } }, { "Retry-After": "0" }] : accepted());
    expect(await provider().submit(request() as never, submitContext())).toEqual({ requestId: "r-1" });
    answer = () => [429, { detail: { message: "Too many" } }, { "Retry-After": "600" }];
    expect(await provider().submit(request() as never, submitContext())).toEqual({ refused: expect.stringContaining("queue") });
  });

  it("keeps the key and addresses out of every error", async () => {
    answer = () => [400, { detail: `bad ${SECRET} of ${ID} at https://storage.example/x?signature=s` }];
    expect(await provider().submit(request() as never, submitContext())).toEqual({ refused: "Higgsfield refused the request (HTTP 400): bad [key] of [key] at [address]" });
  });

  it("follows no redirect with the key", async () => {
    answer = (_seen, base) => [307, undefined, { Location: `${base}/elsewhere` }];
    await expect(provider().submit(request() as never, submitContext())).rejects.toThrow("could not reach Higgsfield");
    expect(stub.requests).toHaveLength(1);
  });
});

describe("status and cancel", () => {
  it("maps each state of a request", async () => {
    const status = async (body: unknown) => {
      answer = () => [200, body];
      return provider().status("r-1", context());
    };
    expect(await status({ status: "queued" })).toEqual({ state: "queued" });
    expect(await status({ status: "in_progress" })).toEqual({ state: "running" });
    expect(await status({ status: "canceled" })).toEqual({ state: "canceled" });
    expect(await status({ status: "nsfw" })).toMatchObject({ state: "failed", error: expect.stringContaining("not charged") });
    expect(await status({ status: "failed", error: "Generation failed" })).toEqual({ state: "failed", error: "Generation failed; it was not charged" });
    expect(await status({ status: "completed", video: { url: "https://cdn.example/v.mp4" } })).toEqual({ state: "done", url: "https://cdn.example/v.mp4" });
    await expect(status({ status: "new-state" })).rejects.toThrow("does not know");
    expect(stub.requests[0]).toMatchObject({ method: "GET", path: "/requests/r-1/status" });
  });

  it("cancels what has not started, and says so when it already did", async () => {
    answer = () => [202];
    expect(await provider().cancel!("r-1", context())).toBe(true);
    answer = () => [400, { detail: "already started" }];
    expect(await provider().cancel!("r-1", context())).toBe(false);
  });
});
