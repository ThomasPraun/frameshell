// Package the built app (`out/`) with electron-builder for the host OS. Usage:
//   node scripts/release/package.mjs [--dir | --installer | --store]
// --dir stops at the unpacked app (quick local check, host arch only).
// --installer (Windows, SignPath): builds the installer from the already signed release/win-unpacked (ADR 0051).
// --store (Windows): packs the unpacked app for the Microsoft Store (ADR 0060); it does not touch the installer.
// In GitHub Actions it appends the plan summary to the job summary and writes `executable`, `version`, `signing` and
// (Windows, when an installer was built) `installer` outputs.
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { planRelease } from "./plan.mjs";

const appDir = resolve(import.meta.dirname, "../..");
const platform = /** @type {"darwin" | "linux" | "win32"} */ (process.platform);
const arch = process.arch === "arm64" ? "arm64" : "x64";
const plan = planRelease({
  platform,
  arch,
  env: process.env,
  dirOnly: process.argv.includes("--dir"),
  installer: process.argv.includes("--installer"),
  store: process.argv.includes("--store"),
});

const summaryFile = process.env["GITHUB_STEP_SUMMARY"];
const report = (/** @type {string} */ text) => {
  process.stdout.write(`${text}\n`);
  if (summaryFile) appendFileSync(summaryFile, `${text}\n`);
};

if (plan.errors.length > 0) {
  report(`### Release configuration error\n\n${plan.errors.map((error) => `- ${error}`).join("\n")}\n`);
  process.exit(1);
}
if (plan.summary) report(plan.summary);

const env = { ...process.env, ...plan.env };
let keyDir;
if (plan.appleApiKeyBase64) {
  // electron-builder takes the App Store Connect key as a .p8 file path.
  keyDir = mkdtempSync(join(tmpdir(), "frameshell-notary-"));
  const keyFile = join(keyDir, "AuthKey.p8");
  writeFileSync(keyFile, Buffer.from(plan.appleApiKeyBase64, "base64"), { mode: 0o600 });
  env["APPLE_API_KEY"] = keyFile;
}

/** @param {string} arg */
const shellArg = (arg) => (process.platform === "win32" && /\s/.test(arg) ? `"${arg}"` : arg);
let status;
try {
  status = spawnSync("pnpm", ["exec", "electron-builder", ...plan.args.map(shellArg)], {
    cwd: appDir,
    env,
    stdio: "inherit",
    // pnpm is a .cmd shim on Windows; its shell splits arguments with spaces (the Store publisher name).
    shell: process.platform === "win32",
  }).status;
} finally {
  // Before any exit: the key must not outlive the build.
  if (keyDir) rmSync(keyDir, { recursive: true, force: true });
}
if (status !== 0) process.exit(status ?? 1);

const output = process.env["GITHUB_OUTPUT"];
if (output) {
  const installer = plan.installer ? `installer=${join(appDir, plan.installer)}\n` : "";
  const storePackage = plan.storePackage ? `store_package=${join(appDir, plan.storePackage)}\n` : "";
  appendFileSync(output, `executable=${join(appDir, plan.executable)}\nversion=${plan.version}\nsigning=${plan.signing}\n${installer}${storePackage}`);
}
console.log(`Packaged ${plan.version}; app executable: ${join(appDir, plan.executable)}`);
