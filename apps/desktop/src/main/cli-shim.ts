import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type CliShimTarget, cliShimName, cliShimScript, storeAliasPath, storePackageFamily } from "@frameshell/protocol";

/**
 * Write a `frameshell` command into `binDir` and return its path. Terminals
 * prepend `binDir` to PATH, so agents get the CLI matching this app without a
 * global install or a system Node. Overwrites: app updates move the runtime.
 * The format is shared with `frameshell doctor`, which reads it back.
 *
 * On Windows the command is `frameshell.cmd` (PowerShell, cmd), plus an
 * extensionless `sh` twin for the Git Bash that agents such as Claude Code run
 * their commands in, which never finds a `.cmd` by its bare name (#743). The
 * twin names the same runtime with `/` separators, which Git Bash runs.
 */
export async function writeCliShim(binDir: string, target: CliShimTarget, platform = process.platform): Promise<string> {
  await mkdir(binDir, { recursive: true });
  const file = join(binDir, cliShimName(platform));
  await writeFile(file, cliShimScript(target, platform));
  if (platform !== "win32") await chmod(file, 0o755);
  else await writeFile(join(binDir, cliShimName("linux")), gitBashShim(target));
  return file;
}

/**
 * What this app's shim runs. The app's own executable and CLI file, except in a Microsoft Store install (ADR 0060):
 * its folder is renamed by every update, which would leave Claude Desktop with a dead command until the app is opened
 * again. There the shim runs the package's alias, and a small file beside it that loads the CLI of the version running.
 */
export async function shimTarget(binDir: string, own: CliShimTarget, env: NodeJS.ProcessEnv, home: string): Promise<CliShimTarget> {
  const family = storePackageFamily(own.runtime);
  if (!family) return own;
  const cliEntry = join(binDir, "frameshell-store.mjs");
  await mkdir(binDir, { recursive: true });
  await writeFile(cliEntry, STORE_ENTRY);
  return { ...own, runtime: storeAliasPath(family, env["LOCALAPPDATA"] || join(home, "AppData", "Local")), cliEntry };
}

const STORE_ENTRY = `// Written by Frameshell: runs the CLI of the installed version.
import { join } from "node:path";
import { pathToFileURL } from "node:url";
await import(pathToFileURL(join(process.resourcesPath, "app.asar", "node_modules", "@frameshell", "cli", "dist", "bin", "frameshell.js")).href);
`;

/** The `sh` shim Git Bash runs on Windows: {@link cliShimScript}'s POSIX form with `/` in the Windows paths. */
export function gitBashShim(target: CliShimTarget): string {
  const slashes = (path: string) => path.replace(/\\/g, "/");
  return cliShimScript({ runtime: slashes(target.runtime), cliEntry: slashes(target.cliEntry) }, "linux");
}
