// Checks the installed Microsoft Store package (ADR 0060) the way a person uses it: starts it as the Start menu does,
// so it runs with its package identity and Windows' private AppData, connects Claude Desktop from its window, closes it,
// and runs the command Claude Desktop would run. CI only (store-check.ps1 installs it and sets STORE_FAMILY).
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const family = process.env["STORE_FAMILY"];
const roaming = process.env["APPDATA"];
assert(process.env["CI"] && family && roaming, "run store-check.ps1 first, in CI");
const DEBUG_PORT = 9333;

// Claude Desktop as its installer leaves it: a settings file of its own.
const claude = join(roaming, "Claude", "claude_desktop_config.json");
mkdirSync(join(roaming, "Claude"), { recursive: true });
writeFileSync(claude, '{\n  "globalShortcut": "Ctrl+Space"\n}\n');

// explorer.exe cannot pass arguments to a packaged app; this is the call the Start menu makes, with them.
const activate = `
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
[ComImport, Guid("2e941141-7f97-4756-ba1d-9decde894a3d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IActivate { int ActivateApplication([MarshalAs(UnmanagedType.LPWStr)] string id, [MarshalAs(UnmanagedType.LPWStr)] string args, int options, out uint pid); }
[ComImport, Guid("45BA127D-10A8-46EA-8AB7-56EA9078943C")] class Manager {}
public static class Start { public static uint App(string id, string args) { uint pid; Marshal.ThrowExceptionForHR(((IActivate)new Manager()).ActivateApplication(id, args, 0, out pid)); return pid; } }
'@
[Start]::App('${family}!Frameshell', '--lang=en --remote-debugging-port=${DEBUG_PORT}')`;
const pid = execFileSync("powershell", ["-NoProfile", "-Command", activate]).toString().trim();
console.log(`Started as ${family}, pid ${pid}`);

const page = await until("the app's window", async () => {
  const targets = /** @type {{ type: string, webSocketDebuggerUrl: string }[]} */ (await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json`)).json());
  return targets.find((target) => target.type === "page");
});
const change = await until("the window's API", () => evaluate(page.webSocketDebuggerUrl, 'window.frameshell.agents.connect("claude-desktop")'));
console.log("Connect Claude Desktop:", JSON.stringify(change));
assert.equal(change.problem, null);

// Read from here, outside the package, as Claude Desktop does.
const settings = JSON.parse(readFileSync(claude, "utf8"));
console.log("Claude Desktop reads:", JSON.stringify(settings));
assert.equal(settings.globalShortcut, "Ctrl+Space");
const server = settings.mcpServers?.frameshell;
assert(server, "Claude Desktop does not see the connection");
for (const backup of change.backups) assert(existsSync(backup), `the backup ${backup} is not where the app says`);
assert(existsSync(join(homedir(), ".frameshell", "data", "desktop", "bin", "frameshell.cmd")), "no `frameshell` command outside the package");

// A Claude Desktop that never wrote its settings: the file Frameshell creates must not stay private to the package.
rmSync(claude);
await evaluate(page.webSocketDebuggerUrl, 'window.frameshell.agents.connect("claude-desktop")');
assert(existsSync(claude), "Claude Desktop does not see the settings file Frameshell created");
console.log("Claude Desktop also sees a settings file Frameshell created");

spawnSync("taskkill", ["/pid", pid, "/t", "/f"]);
await sleep(2000);
const tools = await mcpTools(server);
console.log(`With the app closed, Claude Desktop's command serves ${tools} tools`);
assert(tools > 50);
process.exit(0);

/**
 * Tools the MCP server `entry` lists.
 * @param {{ command: string, args: string[] }} entry
 */
async function mcpTools(entry) {
  const child = spawn(entry.command, entry.args, { stdio: ["pipe", "pipe", "inherit"] });
  let out = "";
  child.stdout.on("data", (chunk) => (out += chunk));
  const say = (/** @type {object} */ message) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const reply = (/** @type {number} */ id) =>
    until(`reply ${id}`, async () => out.split("\n").slice(0, -1).map((line) => JSON.parse(line)).find((message) => message.id === id));
  say({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "store-check", version: "1" } } });
  await reply(1);
  say({ method: "notifications/initialized" });
  say({ id: 2, method: "tools/list" });
  const { result } = await reply(2);
  child.kill();
  return result.tools.length;
}

/**
 * The value of `expression` in a page, awaited.
 * @param {string} url
 * @param {string} expression
 */
async function evaluate(url, expression) {
  const socket = new WebSocket(url);
  await new Promise((done, failed) => {
    socket.onopen = done;
    socket.onerror = () => failed(new Error("no debugger connection"));
  });
  try {
    const answer = new Promise((done) => (socket.onmessage = (event) => done(JSON.parse(event.data))));
    socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
    const { result } = await answer;
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  } finally {
    socket.close();
  }
}

/**
 * Tries `get` until it gives something, for half a minute.
 * @template T
 * @param {string} what
 * @param {() => Promise<T | undefined>} get
 * @returns {Promise<T>}
 */
async function until(what, get) {
  /** @type {unknown} */
  let last;
  for (let i = 0; i < 60; i++) {
    try {
      const value = await get();
      if (value !== undefined) return value;
    } catch (error) {
      last = error;
    }
    await sleep(500);
  }
  throw new Error(`Timed out waiting for ${what}`, { cause: last });
}
