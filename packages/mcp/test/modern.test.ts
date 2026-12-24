import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { Client, type ClientOptions, type CallToolResult } from "@modelcontextprotocol/client";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { TasksClientExtension } from "@modelcontextprotocol/client/ext/tasks";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { afterEach, describe, expect, it } from "vitest";
import { type DaemonConnection, ErrorCode, type MethodName, RpcError, methodJsonSchemas, methods } from "@frameshell/protocol";
import { CORE_SKILL_FILES } from "../../core/src/skills/core-skill.js";
import { INSTRUCTIONS_MAX } from "../src/server.js";
import { LONG_RUNNING, READ_ONLY, SIDE_EFFECTS, WORK_SKILLS, serveStdio, workSkillFiles } from "../src/index.js";

// Seam under test: `serveStdio` over real streams, with clients of protocol 2026-07-28 and of earlier revisions,
// against a fake daemon whose methods each test scripts.

type Handler = (params: Record<string, unknown>) => unknown;

const calls: { method: string; params: Record<string, unknown> }[] = [];
let served: Promise<void> | undefined;
/** The server's stdin; ending it is how a client goes away. */
let input: PassThrough | undefined;
let client: Client | undefined;
let emit: Record<string, ((params: never) => void)[]> = {};

const callsOf = (method: string) => calls.filter((call) => call.method === method).map((call) => call.params);

function fakeDaemon(project: string, handlers: Record<string, Handler>): DaemonConnection {
  return {
    request: async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params });
      if (handlers[method]) return handlers[method](params);
      if (method === "status") return { project: { dir: project, timelines: [{ name: "main" }] } };
      if (method === "target.register") return { dir: project, target: {} };
      if (method === "timeline.show") return { revision: 1 };
      if (method === "events.subscribe" || method === "events.unsubscribe") return {};
      throw new Error(`fake daemon has no ${method}`);
    },
    on: (event: string, listener: (params: never) => void) => {
      (emit[event] ??= []).push(listener);
      return () => {};
    },
    closed: new Promise(() => {}),
    close: () => {},
  } as unknown as DaemonConnection;
}

interface Setup {
  era?: "modern" | "legacy";
  handlers?: Record<string, Handler>;
  options?: ClientOptions;
  channel?: boolean;
  /** Answers the person's form; without it the client declares no elicitation. */
  person?: (message: string) => "accept" | "decline" | "cancel";
}

async function connect({ era = "modern", handlers = {}, options = {}, channel, person }: Setup = {}): Promise<Client> {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "frameshell-mcp-modern-")));
  writeFileSync(join(dir, "frameshell.json"), "{}");
  const toServer = (input = new PassThrough());
  const toClient = new PassThrough();
  served = serveStdio({ cwd: dir, connect: async () => fakeDaemon(dir, handlers), skill: CORE_SKILL_FILES, stdin: toServer, stdout: toClient, taskGraceMs: 50, ...(channel ? { channel } : {}) });
  client = new Client(
    { name: "claude-code", version: "2.1.331" },
    { ...options, versionNegotiation: { mode: era === "modern" ? "auto" : "legacy" }, capabilities: person ? { elicitation: { form: {} } } : {} },
  );
  if (person) client.setRequestHandler("elicitation/create", (request) => ({ action: person(request.params.message), content: {} }));
  // JSON lines both ways: the server's stdio transport serves the client's side too.
  await client.connect(new StdioServerTransport(toClient, toServer));
  return client;
}

async function call(name: string, args: Record<string, unknown> = {}): Promise<CallToolResult> {
  return (await client!.callTool({ name, arguments: args })) as CallToolResult;
}
const textOf = (result: CallToolResult) => (result.content[0] as { text: string }).text;

afterEach(async () => {
  await client?.close();
  client = undefined;
  input?.end();
  calls.length = 0;
  emit = {};
});

describe("protocol eras", () => {
  it("speaks 2026-07-28 to a client that has it, and the initialize handshake to one that does not", async () => {
    await connect();
    expect(client!.getNegotiatedProtocolVersion()).toBe("2026-07-28");
    expect(client!.getInstructions()).toContain("`frameshell://skill`");
    await client!.close();
    await connect({ era: "legacy" });
    expect(client!.getNegotiatedProtocolVersion()).not.toBe("2026-07-28");
    expect((await client!.listTools()).tools.length).toBeGreaterThan(100);
  });

  it("registers a modern client as an agent target from its first request", async () => {
    await connect();
    await client!.listTools();
    await expect.poll(() => callsOf("target.register").length).toBe(1);
    expect(callsOf("target.register")[0]).toMatchObject({ client: "claude-code" });
  });

  it("stays on the earlier protocol in channel mode, which Claude Code needs for channel events", async () => {
    await connect({ channel: true, handlers: { "inbox.wait": () => new Promise(() => {}) } });
    expect(client!.getNegotiatedProtocolVersion()).not.toBe("2026-07-28");
    expect(client!.getServerCapabilities()?.experimental).toEqual({ "claude/channel": {} });
  });

  it("ends when the client goes away", async () => {
    await connect();
    input!.end();
    await expect(Promise.race([served!.then(() => "ended"), new Promise((resolve) => setTimeout(resolve, 3_000, "still up"))])).resolves.toBe("ended");
  });
});

describe("tool annotations", () => {
  it("classifies every public method that the registry does not mark mutating", () => {
    for (const [method, schema] of Object.entries(methodJsonSchemas())) {
      if (schema.internal) continue;
      const name = method as MethodName;
      const mutating = (methods[name] as { mutating?: boolean }).mutating === true;
      const listed = Number(READ_ONLY.has(name)) + Number(SIDE_EFFECTS.has(name));
      expect(listed, `${method}: ${mutating ? "mutating, so in neither list" : "add it to READ_ONLY or SIDE_EFFECTS in tool-facts.ts"}`).toBe(mutating ? 0 : 1);
    }
    for (const method of [...READ_ONLY, ...SIDE_EFFECTS, ...LONG_RUNNING]) expect(methods, method).toHaveProperty([method]);
  });

  it("tells clients what a tool may do", async () => {
    await connect();
    const byName = new Map((await client!.listTools()).tools.map((tool) => [tool.name, tool]));
    expect(byName.get("timeline_show")!.annotations).toMatchObject({ title: "Timeline show", readOnlyHint: true });
    expect(byName.get("clip_add")!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(byName.get("gc")!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(byName.get("frame_capture")!.annotations).toMatchObject({ readOnlyHint: false });
  });
});

describe("instructions", () => {
  it("fit what Claude Code shows the model, the skill named first", async () => {
    await connect({ channel: true, handlers: { "inbox.wait": () => new Promise(() => {}) } });
    const instructions = client!.getInstructions()!;
    expect(instructions.length).toBeLessThanOrEqual(INSTRUCTIONS_MAX);
    // Claude Code before 2.1.296 shows 2,048 characters: how to work must be in them.
    expect(instructions.slice(0, 200)).toContain("`frameshell://skill`");
    expect(instructions.slice(0, 2048)).toContain("`tx_begin`");
  });

  it("name only tools that exist", async () => {
    await connect();
    const names = (await client!.listTools()).tools.map((tool) => tool.name);
    const quoted = [...client!.getInstructions()!.matchAll(/`([a-z]+(?:_[a-z]+)*)(_\*)?`/g)];
    const words = new Set(["since", "cwd", "yes", "tx", "frameshell"]);
    for (const [, name, group] of quoted) {
      if (words.has(name!)) continue;
      expect(names.some((tool) => (group ? tool.startsWith(`${name}_`) : tool === name)), name + (group ?? "")).toBe(true);
    }
  });
});

describe("skills extension", () => {
  it("serves the core skill and one per kind of work, each verified by the client", async () => {
    await connect();
    const skills = new SkillsClient(client!);
    expect(skills.supported).toBe(true);
    const { skills: listed } = await skills.list();
    const names = listed.map((skill) => skill.frontmatter.name);
    expect(names.sort()).toEqual(["frameshell", ...WORK_SKILLS.map((skill) => skill.name)].sort());
    for (const skill of listed) expect((await skills.read(skill)).body!.length, String(skill.frontmatter.name)).toBeGreaterThan(200);
  });

  it("builds every work skill from a file the core skill has, its links pointing at files that exist", () => {
    const files = workSkillFiles(CORE_SKILL_FILES);
    for (const { name, source } of WORK_SKILLS) {
      expect(CORE_SKILL_FILES[source], source).toBeDefined();
      for (const [, path] of files[`${name}/SKILL.md`]!.matchAll(/\]\(skill:\/\/([^)#]+)/g)) expect(files, `${name} links ${path}`).toHaveProperty([path!]);
    }
  });

  it("lists the skill files next to Frameshell's own resources", async () => {
    await connect();
    const uris = (await client!.listResources()).resources.map((resource) => resource.uri);
    expect(uris).toEqual(expect.arrayContaining(["frameshell://status", "frameshell://skill"]));
    expect((await client!.readResource({ uri: "skill://make-reel/SKILL.md" })).contents[0]).toMatchObject({ text: expect.stringContaining("name: make-reel") });
  });
});

describe("resource updates on 2026-07-28", () => {
  it("reach a client that listens to the timeline", async () => {
    await connect();
    const updated: string[] = [];
    client!.setNotificationHandler("notifications/resources/updated", (note) => void updated.push(note.params.uri));
    await client!.listResources();
    await client!.listen({ resourceSubscriptions: ["frameshell://timelines/main"] });
    expect(Object.keys(emit)).toContain("timeline.changed");
    const project = callsOf("events.subscribe")[0]!["cwd"];
    for (const listener of emit["timeline.changed"]!) (listener as (params: unknown) => void)({ project, timeline: "main", revision: 2 });
    await expect.poll(() => updated).toContain("frameshell://timelines/main");
  });
});

describe("tasks", () => {
  const renderJob = (state: string, progress = 0) => ({ id: "j_1", kind: "render", state, progress, position: null, step: null, error: null });
  const render = { "render": () => ({ job: renderJob("queued"), renders: [{ output: "/x/main.mp4", job: renderJob("queued") }] }) };
  const withTasks = async (setup: Setup) => {
    const tasks = new TasksClientExtension();
    await connect({ ...setup, options: { extensions: [tasks] } });
    return tasks;
  };

  it("answers at once when the work is quick", async () => {
    const tasks = await withTasks({ handlers: { "transcribe.verify": () => ({ ok: true }) } });
    const outcome = await tasks.callTool({ name: "transcribe_verify", arguments: { file: "a.mp4" } });
    expect(outcome.kind).toBe("result");
  });

  it("turns slow work into a task that ends with the tool's own result", async () => {
    const tasks = await withTasks({ handlers: { "transcribe.verify": () => new Promise((resolve) => setTimeout(resolve, 200, { ok: true })) } });
    const outcome = await tasks.callTool({ name: "transcribe_verify", arguments: { file: "a.mp4" } });
    if (outcome.kind !== "task") throw new Error("expected a task");
    const done = await tasks.waitFor(outcome.task.taskId, { pollIntervalMs: 50 });
    expect(done.status).toBe("completed");
    expect(JSON.stringify(done)).toContain("{\\\"ok\\\":true}");
  });

  it("follows an export to its end, reporting the percentage", async () => {
    let looks = 0;
    const tasks = await withTasks({ handlers: { ...render, "job.list": () => ({ jobs: [++looks === 1 ? renderJob("running", 0.42) : renderJob("done", 1)] }) } });
    const outcome = await tasks.callTool({ name: "render", arguments: {} });
    if (outcome.kind !== "task") throw new Error("expected a task");
    const messages: (string | undefined)[] = [];
    const done = await tasks.waitFor(outcome.task.taskId, { pollIntervalMs: 50, onUpdate: (task) => void messages.push(task.statusMessage) });
    expect(messages.some((message) => message?.includes("main.mp4: 42%"))).toBe(true);
    expect(JSON.stringify(done)).toContain('\\"state\\":\\"done\\"');
  });

  it("cancels the export's job when the task is canceled", async () => {
    const tasks = await withTasks({ handlers: { ...render, "job.list": () => ({ jobs: [renderJob("running", 0.1)] }), "job.cancel": () => ({}) } });
    const outcome = await tasks.callTool({ name: "render", arguments: {} });
    if (outcome.kind !== "task") throw new Error("expected a task");
    await tasks.cancel(outcome.task.taskId);
    await expect.poll(() => callsOf("job.cancel")).toMatchObject([{ job: "j_1" }]);
    expect((await tasks.get(outcome.task.taskId)).status).toBe("cancelled");
  });

  it("asks the person inside a task when the daemon wants a yes late", async () => {
    const priced: Handler = async (params) => {
      await new Promise((resolve) => setTimeout(resolve, 150));
      if (params["yes"] !== true) throw new RpcError(ErrorCode.ConfirmationRequired, "This costs $0.10. Ask the person to confirm.", { confirmation: "tok" });
      return { placed: 1 };
    };
    const tasks = await withTasks({ handlers: { "voiceover.generate": priced }, person: () => "accept" });
    const outcome = await tasks.callTool({ name: "voiceover_generate", arguments: { script: "scripts/a.md" } });
    if (outcome.kind !== "task") throw new Error("expected a task");
    const asked: string[] = [];
    const done = await tasks.waitFor(outcome.task.taskId, {
      pollIntervalMs: 50,
      onUpdate: async (task) => {
        if (task.status !== "input_required" || asked.length > 0) return;
        for (const [key, request] of Object.entries(task.inputRequests)) {
          asked.push((request.params as { message: string }).message);
          await tasks.update(task.taskId, { [key]: { action: "accept", content: {} } });
        }
      },
    });
    expect(asked).toEqual(["This costs $0.10.\n\nGo ahead?"]);
    expect(done.status).toBe("completed");
    expect(callsOf("voiceover.generate").at(-1)).toMatchObject({ yes: true, confirmation: "tok" });
  });

  it("leaves clients without the extension as they were: render answers with its job", async () => {
    await connect({ handlers: render });
    expect(textOf(await call("render"))).toContain('"state":"queued"');
  });
});

describe.each(["modern", "legacy"] as const)("questions to the person (%s client)", (era) => {
  const trust: Record<string, Handler> = {
    "plugin.list": () => ({ dir: "/x/film", plugins: [{ name: "blender" }] }),
    "project.trust": () => ({ trusted: true }),
  };
  const priced: Record<string, Handler> = {
    "voiceover.generate": (params) => {
      if (params["yes"] !== true) throw new RpcError(ErrorCode.ConfirmationRequired, "This costs $0.10. Ask the person to confirm, then call again with `yes`.", { confirmation: "tok" });
      return { placed: 1 };
    },
  };

  it("asks before trusting plugins, and does it on their yes", async () => {
    const asked: string[] = [];
    await connect({ era, handlers: trust, person: (message) => (asked.push(message), "accept") });
    const result = await call("project_trust", { decision: "trust" });
    expect(result.isError, textOf(result)).toBeFalsy();
    expect(asked).toEqual([expect.stringContaining("Trust the plugins of /x/film?")]);
    expect(asked[0]).toContain("blender");
    expect(callsOf("project.trust")).toHaveLength(1);
  });

  it.each([["decline", /said no/], ["cancel", /Nobody answered/]] as const)("does nothing when they %s", async (action, message) => {
    await connect({ era, handlers: trust, person: () => action });
    const result = await call("project_trust", { decision: "trust" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(message);
    expect(callsOf("project.trust")).toHaveLength(0);
  });

  it("puts a cost to the person and repeats the call with their yes", async () => {
    const asked: string[] = [];
    await connect({ era, handlers: priced, person: (message) => (asked.push(message), "accept") });
    expect(textOf(await call("voiceover_generate", { script: "scripts/a.md" }))).toContain('"placed":1');
    expect(asked).toEqual(["This costs $0.10.\n\nGo ahead?"]);
    expect(callsOf("voiceover.generate").at(-1)).toMatchObject({ yes: true, confirmation: "tok" });
  });

  it("gives the model the daemon's refusal when a cost question is closed, or the client cannot ask", async () => {
    await connect({ era, handlers: priced, person: () => "cancel" });
    expect(textOf(await call("voiceover_generate", { script: "scripts/a.md" }))).toMatch(/^ConfirmationRequired: .*Ask the person/s);
    await client!.close();
    await connect({ era, handlers: { ...priced, ...trust } });
    expect(textOf(await call("voiceover_generate", { script: "scripts/a.md" }))).toMatch(/^ConfirmationRequired: .*Ask the person/s);
    expect((await call("project_trust", { decision: "trust" })).isError).toBeFalsy();
  });
});
