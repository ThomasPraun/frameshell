import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { gitBashShim, shimTarget, writeCliShim } from "../src/main/cli-shim.js";

// The built CLI: `pnpm test` runs `tsc -b` first.
const cliEntry = fileURLToPath(import.meta.resolve("@frameshell/cli/frameshell"));
const cliVersion = (JSON.parse(readFileSync(join(cliEntry, "../../../package.json"), "utf8")) as { version: string })
  .version;

describe("writeCliShim", () => {
  it("writes a `frameshell` command that runs the bundled CLI with the given runtime", async () => {
    const binDir = join(mkdtempSync(join(tmpdir(), "frameshell-shim-")), "bin with space");
    const shim = await writeCliShim(binDir, { runtime: process.execPath, cliEntry });
    // Windows: run the .cmd through cmd.exe, quoted verbatim because the path has a space.
    const result =
      process.platform === "win32"
        ? spawnSync("cmd.exe", ["/d", "/s", "/c", `""${shim}" --version"`], {
            encoding: "utf8",
            windowsVerbatimArguments: true,
          })
        : spawnSync(shim, ["--version"], { encoding: "utf8" });
    expect(result.stderr).toBe("");
    expect(result.stdout.trim()).toBe(cliVersion);
  });

  it("runs a Microsoft Store install through its alias, whatever version is installed (ADR 0060)", async () => {
    const binDir = join(mkdtempSync(join(tmpdir(), "frameshell-shim-")), "bin");
    const own = { runtime: "C:\\Program Files\\WindowsApps\\X.Frameshell_1.21.0.0_x64__abc\\app\\Frameshell.exe", cliEntry: "C:\\Program Files\\WindowsApps\\cli.js" };
    const target = await shimTarget(binDir, own, { LOCALAPPDATA: "C:\\L" }, "C:\\Users\\ana");
    expect(target).toEqual({ runtime: "C:\\L\\Microsoft\\WindowsApps\\X.Frameshell_abc\\frameshell-desktop.exe", cliEntry: join(binDir, "frameshell-store.mjs") });
    expect(readFileSync(target.cliEntry, "utf8")).toContain("process.resourcesPath");

    const plain = { runtime: process.execPath, cliEntry };
    expect(await shimTarget(binDir, plain, {}, "/home/ana")).toBe(plain);
  });

  it("writes an sh twin beside the .cmd on Windows, for the Git Bash agents run commands in (#743)", async () => {
    const binDir = mkdtempSync(join(tmpdir(), "frameshell-shim-"));
    const target = { runtime: "C:\\Program Files\\Frameshell\\Frameshell.exe", cliEntry: "C:\\Program Files\\Frameshell\\resources\\cli.js" };
    const shim = await writeCliShim(binDir, target, "win32");
    expect(shim).toBe(join(binDir, "frameshell.cmd"));
    expect(readFileSync(join(binDir, "frameshell"), "utf8")).toBe(
      "#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec 'C:/Program Files/Frameshell/Frameshell.exe' 'C:/Program Files/Frameshell/resources/cli.js' \"$@\"\n",
    );
    expect(gitBashShim({ runtime: "/usr/bin/node", cliEntry: "/opt/cli.js" })).toContain("exec '/usr/bin/node' '/opt/cli.js'");
  });

  it("is idempotent", async () => {
    const binDir = mkdtempSync(join(tmpdir(), "frameshell-shim-"));
    const first = await writeCliShim(binDir, { runtime: process.execPath, cliEntry });
    const second = await writeCliShim(binDir, { runtime: process.execPath, cliEntry });
    expect(second).toBe(first);
  });
});
