import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { confirmGenerationCommand, parseGeneration } from "../src/generation-commands.js";

// Black-box: built CLI and a daemon it auto-starts with FRAMESHELL_GENERATION_STAND_IN=1 (a test pattern, free).
const cliBin = fileURLToPath(new URL("../dist/bin/frameshell.js", import.meta.url));
const binaries = process.env["FRAMESHELL_TEST_BINARIES_DIR"] || fileURLToPath(new URL("../../../.cache/test-binaries", import.meta.url));
const socketPath =
  process.platform === "win32" ? `\\\\.\\pipe\\frameshell-generation-test-${randomUUID().slice(0, 8)}` : join(realpathSync(tmpdir()), `fs-gen-${randomUUID().slice(0, 8)}.sock`);
let project: string;
let configDir: string;
let daemonPid: number | undefined;

function frameshell(args: string[], cwd = project) {
  const result = spawnSync(process.execPath, [cliBin, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, FRAMESHELL_SOCKET: socketPath, FRAMESHELL_IDLE_TIMEOUT_MS: "1500", FRAMESHELL_DATA_DIR: binaries, FRAMESHELL_CONFIG_DIR: configDir, FRAMESHELL_GENERATION_STAND_IN: "1" },
  });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

beforeAll(() => {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), "frameshell-generation-")));
  configDir = join(parent, "config");
  project = join(parent, "film");
  expect(frameshell(["init", project, "--no-skill"], parent).code).toBe(0);
  daemonPid = (JSON.parse(frameshell(["status", "--json"]).stdout) as { daemon: { pid: number } }).daemon.pid;
});

afterAll(async () => {
  for (let i = 0; daemonPid && i < 100; i++) {
    try {
      process.kill(daemonPid, 0);
    } catch {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
});

describe("frameshell generation", () => {
  it("lists the models, asks with the command that confirms, and generates once it is run", async () => {
    expect(frameshell(["generation", "models"]).stdout).toContain("test-pattern  1-30 s · 16:9 9:16 · references up to 4 image, 2 video, 1 audio");
    const args = ["generation", "create", "opening", "--prompt", "A slow push in", "--duration", "1"];
    const asked = frameshell(args);
    expect([asked.code, asked.stdout]).toEqual([1, ""]);
    expect(asked.stderr).toContain("Generating 1 s of video with test-pattern (stand-in) costs about 0 USD.");
    expect(asked.stderr).toMatch(/Once the person agreed: frameshell generation create opening --prompt 'A slow push in' --duration 1 --yes --confirmation [0-9a-f]{32}/);
    const token = /--confirmation ([0-9a-f]{32})/.exec(asked.stderr)![1]!;
    const started = frameshell([...args, "--yes", "--confirmation", token]);
    expect(started.stdout).toContain("assets/generated/opening/take-1.mp4  generating with stand-in/test-pattern");
    for (let i = 0; i < 200 && !frameshell(["generation", "list"]).stdout.includes("done"); i++) await new Promise((resolve) => setTimeout(resolve, 100));
    expect(frameshell(["generation", "list"]).stdout).toBe("assets/generated/opening/take-1.mp4  done · stand-in/test-pattern · 1 s · 0 USD\n  A slow push in\n");
    expect(existsSync(join(project, "assets", "generated", "opening", "take-1.mp4"))).toBe(true);
  }, 120_000);

  it("needs one prompt, and the token with --yes", () => {
    expect(() => parseGeneration(["create", "a"], {})).toThrow("--prompt or --prompt-file");
    expect(() => parseGeneration(["create", "a"], { prompt: "x", "prompt-file": "y" })).toThrow("one of them");
    expect(() => parseGeneration(["create", "a"], { prompt: "x", yes: true })).toThrow("go together");
    expect(parseGeneration(["create"], { prompt: "x" })).toBeNull();
  });

  it("gives no command to copy when the prompt has a line break", () => {
    const inv = parseGeneration(["create", "a"], { prompt: "one\ntwo" });
    expect(confirmGenerationCommand(inv as Parameters<typeof confirmGenerationCommand>[0], "t", "linux")).toBeNull();
  });
});
