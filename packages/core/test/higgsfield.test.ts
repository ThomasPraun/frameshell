import { cpSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type DaemonConnection, ErrorCode, connectToDaemon } from "@frameshell/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Daemon, startDaemon } from "../src/index.js";
import { tempDir, uniqueSocketPath } from "./helpers.js";
import { mediaTools, run, testBinaryManager } from "./media-tools.js";
import { installLocalPlugin } from "./plugin-fixture.js";

// Seam under test: the built official `@frameshell/higgsfield` plugin (`tsc -b` first) loaded by the real PluginHost
// and driven by `generation.create`, against a stub HTTP server. The real API is never called; the key is a fake.
const PLUGIN_DIR = fileURLToPath(new URL("../../../plugins/higgsfield/", import.meta.url));
const SECRET = "fake-secret-core-0123456789";
const VARIABLES = ["HIGGSFIELD_API_KEY", "FRAMESHELL_HIGGSFIELD_BASE_URL"] as const;

describe("generation.create with the higgsfield plugin", () => {
  let daemon: Daemon;
  let conn: DaemonConnection;
  let root: string;
  let paths: string[];
  let stop: () => Promise<void>;
  const dataDir = tempDir();
  const saved = VARIABLES.map((name) => [name, process.env[name]] as const);

  beforeEach(async () => {
    const { ffmpeg } = await mediaTools();
    const file = join(tempDir(), "take.mp4");
    await run(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "testsrc=size=160x90:rate=30:duration=1", "-pix_fmt", "yuv420p", file]);
    const video = readFileSync(file);
    paths = [];
    const server = createServer((req, res) => {
      req.resume().on("end", () => {
        const path = `${req.method} ${req.url}`;
        paths.push(path);
        const base = `http://${req.headers.host}`;
        const answers: Record<string, unknown> = {
          "POST /estimate/meta/muse-video-2.0/text-to-video": { usd: "0.32" },
          "POST /files/generate-upload-url": { public_url: "https://cdn.test/hero.png", upload_url: `${base}/storage`, upload_headers: { "Content-Type": "image/png" } },
          "PUT /storage": {},
          "POST /meta/muse-video-2.0/reference-to-video": { status: "queued", request_id: "r-1" },
          "GET /requests/r-1/status": { status: "completed", request_id: "r-1", video: { url: "https://cdn.test/out.mp4?signature=s" } },
        };
        res.writeHead(path in answers ? 200 : 404, { "Content-Type": "application/json" });
        res.end(JSON.stringify(answers[path] ?? { detail: "not found" }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    stop = () => new Promise<void>((resolve) => (server.closeAllConnections(), server.close(() => resolve())));
    process.env.HIGGSFIELD_API_KEY = `fake-id-core:${SECRET}`;
    process.env.FRAMESHELL_HIGGSFIELD_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    daemon = await startDaemon({
      socketPath: uniqueSocketPath(),
      idleTimeoutMs: Number.POSITIVE_INFINITY,
      dirs: { dataDir, configDir: tempDir() },
      binaries: testBinaryManager(),
      generationTuning: { pollMs: [5, 20], fetch: (async () => new Response(new Uint8Array(video))) as unknown as typeof fetch },
    });
    conn = await connectToDaemon(daemon.socketPath, { client: "test" });
    root = join(tempDir(), "film");
    await conn.request("project.init", { dir: root });
    mkdirSync(join(root, "assets"), { recursive: true });
    writeFileSync(join(root, "assets", "hero.png"), "picture");
    const plugin = join(tempDir(), "higgsfield");
    mkdirSync(plugin);
    for (const entry of ["frameshell-plugin.json", "package.json", "dist", "skills"]) cpSync(join(PLUGIN_DIR, entry), join(plugin, entry), { recursive: true });
    installLocalPlugin(root, plugin, "@frameshell/higgsfield");
    await conn.request("project.trust", { cwd: root, decision: "trust" });
  }, 300_000);

  afterEach(async () => {
    conn.close();
    await daemon.close();
    await stop();
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it("asks with the service's price, and only after the yes uploads, generates and lands the take, writing the key nowhere", async () => {
    const params = { cwd: root, name: "opening", prompt: "The lantern of @Image1 floats", duration: 4, references: ["assets/hero.png"] };
    const asked = await conn.request("generation.create", params).then(
      () => null,
      (error: { code: number; message: string; data: { confirmation: string } }) => error,
    );
    expect(asked).toMatchObject({
      code: ErrorCode.ConfirmationRequired,
      data: { provider: "higgsfield-api", model: "muse-video-2", cost: { amount: 0.32, currency: "USD" }, uploads: ["assets/hero.png"], notice: expect.stringContaining("train") },
    });
    expect(paths).toEqual(["POST /estimate/meta/muse-video-2.0/text-to-video"]);

    await conn.request("generation.create", { ...params, yes: true, confirmation: asked!.data.confirmation });
    const takes = async () => (await conn.request("generation.list", { cwd: root })).takes;
    await expect.poll(async () => (await takes())[0]?.state, { timeout: 20_000 }).toBe("done");
    expect((await takes())[0]).toMatchObject({ asset: "assets/generated/opening/take-1.mp4", requestId: "r-1", cost: { amount: 0.32, currency: "USD" } });
    expect(paths.slice(2)).toEqual(["POST /files/generate-upload-url", "PUT /storage", "POST /meta/muse-video-2.0/reference-to-video", "GET /requests/r-1/status"]);

    const scan = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        return statSync(path).isDirectory() ? scan(path) : readFileSync(path).includes(SECRET) ? [path] : [];
      });
    expect([...scan(root), ...scan(dataDir)]).toEqual([]);
  });
});
