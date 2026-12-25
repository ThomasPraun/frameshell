import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ErrorCode, RpcError, methodJsonSchemas, methods, parseParams, parseRequest } from "../src/index.js";

describe("method registry areas", () => {
  it("merges every area module into methods with no name declared twice", async () => {
    const dir = new URL("../src/methods/", import.meta.url);
    const areas = readdirSync(dir).filter((file) => file.endsWith(".ts") && file !== "shared.ts");
    const names: string[] = [];
    for (const file of areas) {
      const area = (await import(new URL(file, dir).href)) as Record<string, Record<string, unknown>>;
      for (const entries of Object.values(area)) names.push(...Object.keys(entries));
    }
    expect(names.length).toBe(new Set(names).size);
    expect(names.sort()).toEqual(Object.keys(methods).sort());
  });
});

describe("method registry JSON Schema", () => {
  const schemas = methodJsonSchemas();

  it("covers every declared method", () => {
    expect(Object.keys(schemas).sort()).toEqual(Object.keys(methods).sort());
    expect(Object.keys(schemas)).toEqual(expect.arrayContaining(["handshake", "status", "project.init"]));
  });

  it.each(Object.keys(methods))("%s has a description and object schemas for params and result", (name) => {
    const schema = schemas[name as keyof typeof schemas];
    expect(schema.description.length).toBeGreaterThan(20);
    expect(schema.params).toMatchObject({ $schema: "https://json-schema.org/draft/2020-12/schema", type: "object" });
    expect(schema.result).toMatchObject({ type: "object" });
  });

  it("describes project.init params the way a tool caller needs them", () => {
    expect(schemas["project.init"].params).toMatchObject({
      type: "object",
      additionalProperties: false,
      required: ["dir"],
      properties: {
        dir: { type: "string", description: expect.stringContaining("Absolute") },
        name: { type: "string" },
      },
    });
  });

  it("lets doctor callers omit install and reprobe, which default to report-only and the cached encoder answer", () => {
    expect(schemas.doctor.params).toMatchObject({ required: ["cwd"], properties: { install: { type: "boolean" }, reprobe: { type: "boolean" } } });
    expect(parseParams("doctor", { cwd: process.cwd() })).toEqual({ cwd: process.cwd(), install: false, reprobe: false });
  });

  it("defaults asset.import to copying and job.list to every job", () => {
    const cwd = process.cwd();
    expect(parseParams("asset.import", { cwd, files: [cwd] })).toEqual({ cwd, files: [cwd], mode: "copy" });
    expect(parseParams("job.list", { cwd })).toEqual({ cwd, active: false });
    expect(() => parseParams("asset.import", { cwd, files: [] })).toThrow(/params\.files/);
    expect(() => parseParams("asset.import", { cwd, files: ["relative.mp4"] })).toThrow(/params\.files\.0/);
  });

  it("lists the built-in colour looks with no params, as a read, and lets grade.compare name one", () => {
    expect(schemas["grade.looks"]).toMatchObject({ params: { additionalProperties: false } });
    expect(schemas["grade.looks"].mutating).toBeFalsy();
    expect(parseParams("grade.looks", {})).toEqual({});
    expect(() => parseParams("grade.looks", { cwd: process.cwd() })).toThrow(/cwd/);
    const result = methods["grade.looks"].result.parse({ looks: [{ name: "warm", summary: "Golden.", grade: { temperature: 0.28 } }] });
    expect(result.looks[0]!.name).toBe("warm");
    const look = parseParams("grade.compare", { cwd: process.cwd(), timeline: "main", clip: "c_a", looks: [{ look: "warm", saturation: 1.1 }] }).looks[0]!;
    expect(look).toEqual({ look: "warm", saturation: 1.1 });
    expect(schemas["grade.compare"].params).toMatchObject({ properties: { looks: { items: { properties: { look: { type: "string" } } } } } });
  });

  it("flags only connection plumbing and app-only methods as internal, so tool generators skip them", () => {
    const internal = Object.entries(schemas)
      .filter(([, schema]) => schema.internal)
      .map(([name]) => name);
    expect(internal).toEqual(["handshake", "session.tag", "credentials.provide", "audio.bakes", "matte.status", "clip.live", "context.write", "file.uses", "events.subscribe", "events.unsubscribe", "target.register", "target.unregister", "target.list", "inbox.put", "voiceover.cancel", "shoot.session.cut", "shoot.session.end", "segment.prepare", "review.set", "proposal.accept", "proposal.reject", "ui.publish", "ui.active", "ui.reply", "ui.detach"]);
  });
});

describe("UI state and navigation methods (SPEC §7b)", () => {
  const schemas = methodJsonSchemas();
  const cwd = process.cwd();

  it("declares every model-facing UI method, taking the project from cwd", () => {
    for (const name of ["ui.state", "ui.seek", "ui.play", "ui.pause", "ui.select", "ui.openFile", "ui.showTxDiff"] as const) {
      expect(schemas[name].internal, name).toBe(false);
      expect(schemas[name].mutating, name).toBe(false);
      expect(schemas[name].params, name).toMatchObject({ required: expect.arrayContaining(["cwd"]) });
    }
  });

  it("lets ui.state answer { connected: false } without the app", () => {
    expect(methods["ui.state"].result.parse({ connected: false })).toEqual({ connected: false });
  });

  it("defaults ui.select to clearing what is omitted and revealing the first clip", () => {
    expect(parseParams("ui.select", { cwd, clips: ["c_1"] })).toEqual({ cwd, clips: ["c_1"], words: [], range: null, reveal: true, points: [], person: null });
    expect(parseParams("ui.select", { cwd, person: { id: "Juan" } })).toMatchObject({ person: { id: "Juan", what: "speaks" } });
    expect(() => parseParams("ui.select", { cwd, range: { from: 3, to: 2 } })).toThrow(/params\.range\.to/);
  });

  it("takes ids, not free text, for the History entry to show", () => {
    expect(parseParams("ui.showTxDiff", { cwd, target: "tx_0000000a" })).toEqual({ cwd, timeline: "main", target: "tx_0000000a" });
    expect(() => parseParams("ui.showTxDiff", { cwd, target: "latest" })).toThrow(/params\.target/);
  });
});

describe("parseParams", () => {
  it("returns validated params, defaults filled in, when valid", () => {
    const dir = process.cwd(); // Absolute on every platform.
    expect(parseParams("project.init", { dir, name: "Talk" })).toEqual({ dir, name: "Talk", agentSkill: true });
  });

  it("throws InvalidParams listing every bad field with its path", () => {
    let caught: unknown;
    try {
      parseParams("project.init", { dir: 1, name: 2 });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(RpcError);
    expect(caught).toMatchObject({
      code: ErrorCode.InvalidParams,
      message: expect.stringMatching(/project\.init[\s\S]*params\.dir[\s\S]*params\.name/),
      data: { issues: [{ path: ["dir"] }, { path: ["name"] }] },
    });
  });
});

describe("idempotency keys", () => {
  const schemas = methodJsonSchemas();
  const mutating = Object.entries(schemas)
    .filter(([, schema]) => schema.mutating)
    .map(([name]) => name);

  it("flags every method that changes a project or daemon state, and no read", () => {
    expect(mutating).toEqual(
      expect.arrayContaining([
        "file.write",
        "clip.move",
        "clip.copy",
        "clip.trim",
        "clip.split",
        "clip.remove",
        "cut",
        "marker.add",
        "marker.set",
        "marker.remove",
        "revert",
        "tx.begin",
        "tx.commit",
        "tx.abort",
      ]),
    );
    for (const read of ["status", "timeline.show", "track.list", "marker.list", "history", "asset.list", "job.list", "script.outline", "handshake"]) {
      expect(mutating).not.toContain(read);
    }
  });

  it("keeps the key out of tool schemas: it is transport plumbing, not an argument", () => {
    for (const name of mutating) expect(JSON.stringify(schemas[name as keyof typeof schemas].params)).not.toContain("idempotencyKey");
  });

  it("splits the key off a mutating method's params before validating them", () => {
    const cwd = process.cwd();
    expect(parseRequest("clip.remove", { cwd, clip: "c_1", idempotencyKey: "k-0123456789" })).toEqual({
      params: { cwd, timeline: "main", clip: "c_1" },
      idempotencyKey: "k-0123456789",
    });
    expect(parseRequest("clip.remove", { cwd, clip: "c_1" })).toEqual({ params: { cwd, timeline: "main", clip: "c_1" }, idempotencyKey: null });
  });

  it("refuses a malformed key, and a key on a method that reads", () => {
    const cwd = process.cwd();
    expect(() => parseRequest("clip.remove", { cwd, clip: "c_1", idempotencyKey: "" })).toThrow(/params\.idempotencyKey/);
    expect(() => parseRequest("timeline.show", { cwd, idempotencyKey: "k-0123456789" })).toThrow(RpcError);
  });
});
