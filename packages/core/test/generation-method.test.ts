import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { GenerationProvider, GenerationStatus, GenerationSubmitContext, SubmittedGenerationRequest } from "@frameshell/plugin-api";
import { type DaemonConnection, ErrorCode, type MethodResult, connectToDaemon } from "@frameshell/protocol";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type Daemon, startDaemon } from "../src/index.js";
import { tempDir, uniqueSocketPath } from "./helpers.js";
import { mediaTools, run, testBinaryManager } from "./media-tools.js";
import { installLocalPlugin } from "./plugin-fixture.js";

// Seam under test: `generation.*` (ADR 0054) through a real in-process daemon and a fake service in memory, which
// outlives the daemon like a real one. No network, no account.

const GENERATION_PLUGIN = fileURLToPath(new URL("./fixtures/generation-plugin/", import.meta.url));

let video: Buffer;
beforeAll(async () => {
  const { ffmpeg } = await mediaTools();
  const file = join(tempDir(), "take.mp4");
  await run(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "testsrc=size=160x90:rate=30:duration=1", "-pix_fmt", "yuv420p", file]);
  video = readFileSync(file);
}, 300_000);

/** What the fake service saw and how it answers. */
interface Service {
  price: number | null;
  submits: { request: SubmittedGenerationRequest; key: string }[];
  /** Requests started, by idempotency key: each is a charge. */
  charged: Map<string, string>;
  uploads: string[];
  canceled: string[];
  onSubmit: (answer: { requestId: string }, context: GenerationSubmitContext) => Promise<{ requestId: string } | { refused: string }>;
  status: () => GenerationStatus;
  body: () => Response;
}

let service: Service;
let provider: GenerationProvider;
let daemon: Daemon;
let conn: DaemonConnection;
let root: string;
let dirs: { dataDir: string; configDir: string };

const start = async () => {
  daemon = await startDaemon({
    socketPath: uniqueSocketPath(),
    idleTimeoutMs: Number.POSITIVE_INFINITY,
    generationProviders: [provider],
    generationTuning: { pollMs: [5, 20], fetch: (async () => service.body()) as unknown as typeof fetch },
    dirs,
    binaries: testBinaryManager(),
  });
  conn = await connectToDaemon(daemon.socketPath, { client: "test" });
};
const stop = async () => {
  conn.close();
  await daemon.close();
};

beforeEach(async () => {
  service = {
    price: 0.8,
    submits: [],
    charged: new Map(),
    uploads: [],
    canceled: [],
    onSubmit: async (answer) => answer,
    status: () => ({ state: "done", url: "https://cdn.test/take.mp4?sig=secret" }),
    body: () => new Response(new Uint8Array(video)),
  };
  provider = {
    id: "fake",
    notice: "Fake may train on what you send.",
    idempotentSubmit: true,
    models: () => [
      { id: "big", duration: { min: 4, max: 30, default: 10 }, aspects: ["16:9", "9:16"], resolutions: ["720p"], references: { image: 1, video: 1 }, maxPrompt: 40 },
      { id: "small", duration: { min: 1, max: 5, default: 5 }, aspects: [], resolutions: [], references: {} },
    ],
    estimate: () => (service.price === null ? null : { cost: service.price, currency: "USD" }),
    upload: async ({ path }) => (service.uploads.push(path), `up://${service.uploads.length}`),
    submit: async (request, context) => {
      service.submits.push({ request, key: context.idempotencyKey });
      const requestId = service.charged.get(context.idempotencyKey) ?? `r${service.charged.size + 1}`;
      service.charged.set(context.idempotencyKey, requestId);
      return service.onSubmit({ requestId }, context);
    },
    status: async () => service.status(),
    cancel: async (id) => (service.canceled.push(id), true),
  };
  dirs = { dataDir: tempDir(), configDir: tempDir() };
  await start();
  root = join(tempDir(), "film");
  await conn.request("project.init", { dir: root });
});

afterEach(stop);

type Params = Record<string, unknown>;
const create = (params: Params = {}) => conn.request("generation.create", { cwd: root, name: "opening", prompt: "A cat", ...params });
const refusal = (call: Promise<unknown>) =>
  call.then(() => Promise.reject(new Error("expected a refusal")), (error: { code: number; message: string; data: Record<string, unknown> & { confirmation: string } }) => error);
/** Ask, then confirm that ask, as the person's yes does. */
const confirmed = async (params: Params = {}) => create({ ...params, yes: true, confirmation: (await refusal(create(params))).data.confirmation });
const list = async () => (await conn.request("generation.list", { cwd: root })).takes;
const until = async <T>(read: () => Promise<T | undefined | false>): Promise<T> => {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const value = await read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("timed out");
};
const ended = (job: string) =>
  until(async () => (await conn.request("job.list", { cwd: root })).jobs.find((entry) => entry.id === job && !["queued", "running"].includes(entry.state)));
const finished = async (started: MethodResult<"generation.create">) => ended(started.job.id);
const reference = (name: string, content = "x") => {
  mkdirSync(join(root, "assets"), { recursive: true });
  writeFileSync(join(root, "assets", name), content);
  return `assets/${name}`;
};

describe("generation.create asks first", () => {
  it("names model, length, price, every file and the notice, and sends nothing", async () => {
    const file = reference("cat.png");
    const error = await refusal(create({ references: [file] }));
    expect(error.code).toBe(ErrorCode.ConfirmationRequired);
    expect(error.message).toContain("Generating 10 s of video with big (fake) costs about 0.8000 USD. It sends the prompt and this file to the service: assets/cat.png. Fake may train on what you send.");
    expect(error.data).toMatchObject({ provider: "fake", model: "big", duration: 10, cost: { amount: 0.8, currency: "USD" }, uploads: [file] });
    expect([service.submits, service.uploads, await list()]).toEqual([[], [], []]);
  });

  it("asks for a free one and for one with no price", async () => {
    service.price = 0;
    expect((await refusal(create())).code).toBe(ErrorCode.ConfirmationRequired);
    service.price = null;
    const error = await refusal(create());
    expect(error.message).toContain("may cost money");
    expect(error.data["cost"]).toBeNull();
  });

  it("does not take a yes without the token of the ask", async () => {
    expect((await refusal(create({ yes: true }))).code).toBe(ErrorCode.ConfirmationRequired);
    expect(service.submits).toEqual([]);
  });

  it("asks again when the price or a file changed since", async () => {
    const file = reference("cat.png");
    const { confirmation } = (await refusal(create({ references: [file] }))).data;
    service.price = 0.9;
    const stale = await refusal(create({ references: [file], yes: true, confirmation }));
    expect(stale.code).toBe(ErrorCode.ConfirmationStale);
    writeFileSync(join(root, file), "other");
    expect((await refusal(create({ references: [file], yes: true, confirmation: stale.data.confirmation }))).code).toBe(ErrorCode.ConfirmationStale);
    expect(service.submits).toEqual([]);
  });

  it("refuses what the model does not take, before asking", async () => {
    const image = reference("cat.png");
    const other = reference("dog.png");
    const cases: [Params, string][] = [
      [{ duration: 31 }, "4 to 30 s"],
      [{ aspect: "1:1" }, "16:9, 9:16"],
      [{ model: "small", resolution: "720p" }, "decides its resolution"],
      [{ model: "huge" }, "big, small"],
      [{ prompt: "x".repeat(41) }, "up to 40"],
      [{ references: [image, other] }, "up to 1 image"],
      [{ references: [reference("notes.txt")] }, "not an image"],
      [{ name: "../out" }, "lowercase"],
    ];
    for (const [params, message] of cases) {
      const error = await refusal(create(params));
      expect([error.code, error.message], JSON.stringify(params)).toEqual([ErrorCode.InvalidParams, expect.stringContaining(message)]);
    }
    const outside = join(tempDir(), "secret.png");
    writeFileSync(outside, "x");
    expect((await refusal(create({ references: [outside] }))).code).toBe(ErrorCode.OutsideProject);
    expect((await refusal(create({ references: ["assets/none.png"] }))).code).toBe(ErrorCode.AssetNotFound);
    expect((await refusal(create({ provider: "nope" }))).code).toBe(ErrorCode.GenerationProviderNotFound);
  });
});

describe("a price that can grow", () => {
  it("says so in the ask, and asks again when the reason changes", async () => {
    let why = "the service prices the video later";
    provider.estimate = () => ({ cost: 0.8, currency: "USD", mayExceed: why });
    const params = { cwd: root, name: "opening", prompt: "A slow push in" };
    const asked = await conn.request("generation.create", params).catch((error: { message: string; data: { confirmation: string } }) => error);
    expect(asked).toMatchObject({ code: ErrorCode.ConfirmationRequired, message: expect.stringContaining("costs about 0.8000 USD or more: the service prices the video later."), data: { mayExceed: why } });
    why = "another reason";
    const { confirmation } = (asked as { data: { confirmation: string } }).data;
    await expect(conn.request("generation.create", { ...params, yes: true, confirmation })).rejects.toMatchObject({ code: ErrorCode.ConfirmationStale });
    expect(service.submits).toEqual([]);
  });
});

describe("a confirmed generation", () => {
  it("uploads, submits, downloads the take and records how it was made, with no key and no address", async () => {
    const file = reference("cat.png");
    const started = await confirmed({ references: [file], aspect: "9:16" });
    expect(started.take).toMatchObject({ asset: "assets/generated/opening/take-1.mp4", state: "queued", job: started.job.id });
    expect(await finished(started)).toMatchObject({ kind: "generate", state: "done", error: null });
    expect(readFileSync(join(root, started.take.asset))).toEqual(video);
    expect(service.submits).toHaveLength(1);
    expect(service.submits[0]!.request).toMatchObject({ model: "big", duration: 10, aspect: "9:16", resolution: "720p", references: [{ kind: "image", uri: "up://1" }] });
    const text = readFileSync(join(root, "generations.json"), "utf8");
    expect(JSON.parse(text)).toMatchObject({ takes: [{ asset: started.take.asset, provider: "fake", model: "big", prompt: "A cat", requestId: "r1", cost: { amount: 0.8, currency: "USD" }, references: [{ kind: "image", path: file }] }] });
    for (const secret of ["secret", "up://", service.submits[0]!.key]) expect(text).not.toContain(secret);
    expect(await list()).toMatchObject([{ state: "done", id: null }]);
    expect((await conn.request("asset.list", { cwd: root })).assets.map((asset) => asset.path)).toContain(started.take.asset);
    expect(readdirSync(join(root, "assets/generated/opening"))).toEqual(["take-1.mp4"]);
  });

  it("makes a new take of the same request, and never writes over a file", async () => {
    await finished(await confirmed());
    writeFileSync(join(root, "assets/generated/opening/take-2.mp4"), "mine");
    const again = await confirmed();
    expect(again.take.asset).toBe("assets/generated/opening/take-3.mp4");
    writeFileSync(join(root, again.take.asset), "mine too");
    await finished(again);
    expect(readFileSync(join(root, again.take.asset), "utf8")).toBe("mine too");
    expect((await list()).map((take) => take.asset)).toEqual(["assets/generated/opening/take-1.mp4", "assets/generated/opening/take-4.mp4"]);
    expect(service.charged.size).toBe(2);
  });

  it("says why the service refused or failed it, and leaves no take", async () => {
    service.onSubmit = async () => ({ refused: "no balance" });
    expect(await finished(await confirmed())).toMatchObject({ state: "failed", error: "fake refused it: no balance" });
    service.onSubmit = async (answer) => answer;
    service.status = () => ({ state: "failed", error: "moderated, not charged" });
    expect(await finished(await confirmed())).toMatchObject({ state: "failed", error: "fake: moderated, not charged" });
    expect((await list()).map((take) => take.state)).toEqual(["failed", "failed"]);
    expect(existsSync(join(root, "generations.json"))).toBe(false);
  });

  it("does not keep a result that is not a video, and resume asks for it again without a new charge", async () => {
    service.body = () => new Response("<html>");
    const started = await confirmed();
    expect((await finished(started)).state).toBe("failed");
    expect(await list()).toMatchObject([{ state: "submitted", requestId: "r1", error: expect.any(String) }]);
    expect(readdirSync(join(root, "assets/generated/opening"))).toEqual([]);
    // Nothing tries again by itself, however many requests open the project.
    expect((await conn.request("job.list", { cwd: root })).jobs.filter((job) => job.kind === "generate")).toHaveLength(1);
    service.body = () => new Response(new Uint8Array(video));
    const resumed = await conn.request("generation.resume", { cwd: root, id: started.take.id! });
    expect((await ended(resumed.job.id)).state).toBe("done");
    expect(service.submits).toHaveLength(1);
  });

  it("cancels at the service, or says it may still be charged", async () => {
    service.status = () => ({ state: "running", progress: 0.5 });
    const first = await confirmed();
    await until(async () => (await list())[0]!.state === "submitted");
    await conn.request("job.cancel", { cwd: root, job: first.job.id });
    expect((await finished(first)).state).toBe("canceled");
    expect(service.canceled).toEqual(["r1"]);
    expect((await list())[0]!.state).toBe("canceled");

    provider.cancel = async () => false;
    const second = await confirmed();
    await until(async () => (await list())[1]!.state === "submitted");
    await conn.request("job.cancel", { cwd: root, job: second.job.id });
    await finished(second);
    expect((await list())[1]).toMatchObject({ state: "submitted", error: expect.stringContaining("may charge it") });
  });
});

describe("a lost answer", () => {
  it("is sent again with the same key when the service promises one charge", async () => {
    let lost = 2;
    service.onSubmit = async (answer) => {
      if (lost-- > 0) throw new Error("socket hang up");
      return answer;
    };
    expect((await finished(await confirmed())).state).toBe("done");
    expect(new Set(service.submits.map((submit) => submit.key)).size).toBe(1);
    expect([service.submits.length, service.charged.size]).toEqual([3, 1]);
  });

  it("is never sent again when it does not", async () => {
    (provider as { idempotentSubmit?: boolean }).idempotentSubmit = false;
    service.onSubmit = async () => {
      throw new Error("socket hang up");
    };
    const started = await confirmed();
    expect((await finished(started)).state).toBe("failed");
    expect(await list()).toMatchObject([{ state: "unknown", error: expect.stringContaining("check the account") }]);
    await expect(conn.request("generation.resume", { cwd: root, id: started.take.id! })).rejects.toMatchObject({ code: ErrorCode.InvalidOperation });
    expect(service.submits).toHaveLength(1);
  });
});

describe("a daemon that stops", () => {
  const reopen = async () => {
    await stop();
    await start();
    await conn.request("status", { cwd: root });
  };

  it("goes on with the same request when the project opens again", async () => {
    service.status = () => ({ state: "running" });
    await confirmed();
    await until(async () => (await list())[0]!.state === "submitted");
    service.status = () => ({ state: "done", url: "https://cdn.test/take.mp4" });
    await reopen();
    expect(await until(async () => (await list()).find((take) => take.state === "done"))).toMatchObject({ requestId: "r1" });
    expect([service.submits.length, service.canceled]).toEqual([1, []]);
  }, 60_000);

  it("in the middle of a submit pays once", async () => {
    service.onSubmit = (_answer, { signal }) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("stopped"))));
    await confirmed();
    await until(async () => service.submits.length === 1);
    service.onSubmit = async (answer) => answer;
    await reopen();
    await until(async () => (await list()).find((take) => take.state === "done"));
    expect([service.submits.length, service.charged.size]).toEqual([2, 1]);
  }, 60_000);

  it("finds nothing to pay for in a project folder: open generations live with the user", async () => {
    service.status = () => ({ state: "running" });
    await confirmed();
    await until(async () => (await list())[0]!.state === "submitted");
    expect(existsSync(join(root, "generations.json"))).toBe(false);
    expect(readdirSync(join(dirs.dataDir, "generations"))).toHaveLength(1);
  });
});

describe("generation.models", () => {
  it("lists built-in and plugin providers, and one that fails with its error", async () => {
    installLocalPlugin(root, GENERATION_PLUGIN, "generation-plugin");
    await conn.request("project.trust", { cwd: root, decision: "trust" });
    provider.models = () => {
      throw new Error("no key");
    };
    const { providers } = await conn.request("generation.models", { cwd: root });
    expect(providers).toMatchObject([
      { id: "fake", error: "no key", models: [] },
      { id: "paid-shots", error: null, models: [{ id: "one", references: { image: 0, video: 0, audio: 0 } }] },
    ]);
    expect((await refusal(create())).message).toContain("available: fake, paid-shots");
    expect((await refusal(create({ provider: "paid-shots" }))).message).toContain("0.3200 USD");
  }, 60_000);
});
