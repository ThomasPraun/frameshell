import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { type ElectronApplication, type Page, expect, test } from "@playwright/test";
import { laidOutBox, launch, panelWindow, sandbox } from "./harness.js";

// Review mode (ADR 0019) in the built app: the switch in the History view, an agent's transaction
// waiting as a proposal behind the bar, Before / After on preview and timeline, Accept applying it, Reject
// discarding the next one. The agent is the CLI the test runs, as an `agent:claude` session; real daemon.
const box = sandbox("history");
const mainFile = join(box.projectDir, "timelines", "main.json");
const cliBin = join(import.meta.dirname, "..", "..", "..", "packages", "cli", "dist", "bin", "frameshell.js");
const run = promisify(execFile);

test.describe.configure({ mode: "serial" });

let app: ElectronApplication;
let page: Page;

test.beforeAll(async () => {
  ({ app, page } = await launch(box));
});

test.afterAll(async () => {
  await app?.close();
});

/** One `frameshell` command as the agent session `claude` (author `agent:claude:review-agent`). */
async function agent(...args: string[]): Promise<void> {
  await run(process.execPath, [cliBin, ...args], {
    cwd: box.projectDir,
    env: {
      ...process.env,
      FRAMESHELL_SOCKET: box.socketPath,
      FRAMESHELL_DATA_DIR: box.dataDir,
      FRAMESHELL_CONFIG_DIR: box.configDir,
      FRAMESHELL_SESSION: "review-agent",
      FRAMESHELL_AGENT: "claude",
    },
    timeout: 60_000,
  });
}

const bar = () => page.getByRole("region", { name: "Agent proposal" });
/** The project window's bar while review mode is on and nothing waits (#824). */
const idleBar = () => page.getByRole("status", { name: "Review mode" });
/** Height of the idle bar, so the proposal bar can be held to it (#824). */
let idleHeight = 0;
const lanes = () => page.getByTestId("timeline-lanes");
const clip = (id: string) => page.locator(`li[data-clip="${id}"]`);
const clipIds = () => page.locator("li[data-clip]");
const fileClips = (): string[] =>
  JSON.parse(readFileSync(mainFile, "utf8")).tracks.flatMap((track: { clips: { id: string }[] }) => track.clips.map((entry) => entry.id));

async function click(locator: ReturnType<Page["locator"]>): Promise<void> {
  // A sidebar tab past the strip's edge (#736: narrower strip on macOS fonts) is scrolled into sight first.
  await locator.scrollIntoViewIfNeeded();
  const target = await laidOutBox(locator);
  await page.mouse.click(target.x + target.width / 2, target.y + target.height / 2);
}

test("review mode is off by default: an agent change applies at once and no bar shows", async () => {
  await click(page.getByRole("tab", { name: "History" }));
  await expect(page.getByLabel("Review agent changes before applying")).not.toBeChecked();
  await agent("track", "add", "audio", "--name", "Voice");
  await expect(lanes()).toHaveAttribute("data-revision", "1", { timeout: 30_000 });
  await expect(bar()).toHaveCount(0);
});

test("the switch turns review mode on", async () => {
  await page.getByLabel("Review agent changes before applying").check();
  await expect(page.getByLabel("Review agent changes before applying")).toBeChecked();
  // The bar's slot stays while review mode is on, so a proposal coming and going moves nothing (#824).
  await expect(idleBar()).toContainText("Review mode is on");
  idleHeight = (await laidOutBox(idleBar())).height;
  expect(idleHeight).toBeGreaterThan(0);
});

test("an agent's transaction shows the bar, building and then ready on After", async () => {
  await agent("tx", "begin", "Remove the middle clip");
  await agent("clip", "remove", "c_two");
  await expect(bar()).toHaveAttribute("data-state", "building", { timeout: 30_000 });
  await expect(bar()).toContainText("claude is working…");
  await expect(bar().getByRole("button", { name: "Accept" })).toBeDisabled();
  // A building proposal shows Before, and says so (#824).
  await expect(bar().getByTestId("proposal-viewing")).toContainText("the changes show here once they are ready");
  await expect(idleBar()).toHaveCount(0);
  // Nothing reached the file.
  expect(fileClips()).toContain("c_two");

  await agent("tx", "commit");
  await expect(bar()).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
  await expect(bar()).toContainText("Remove the middle clip");
  await expect(bar()).toContainText("claude proposes changes");
  await expect(bar()).toContainText("1 operation");
  await expect(bar().getByRole("button", { name: "Accept" })).toBeEnabled();
  await expect(bar()).toHaveAttribute("data-side", "after");
  await expect(bar().getByTestId("proposal-viewing")).toHaveCount(0);
  expect((await laidOutBox(bar())).height).toBe(idleHeight);
});

test("the proposed cut is visible only in After, marked on the timeline", async () => {
  await expect(clip("c_two")).toHaveCount(0);
  await expect(lanes()).toHaveAttribute("data-diff", "removed:c_two");
  await expect(page.locator(".timeline-diff-legend")).toContainText("1 removed");

  await bar().getByRole("button", { name: "Before" }).click();
  await expect(bar()).toHaveAttribute("data-side", "before");
  await expect(bar().getByTestId("proposal-viewing")).toContainText("without these changes");
  await expect(clip("c_two")).toHaveCount(1);
  await expect(lanes()).not.toHaveAttribute("data-diff", /.+/);
  expect(fileClips()).toContain("c_two");

  await bar().getByRole("button", { name: "After" }).click();
  await expect(clip("c_two")).toHaveCount(0);
});

test("Accept applies the proposal to the timeline file and removes the bar", async () => {
  const before = await laidOutBox(lanes());
  await bar().getByRole("button", { name: "Accept" }).click();
  await expect(bar()).toHaveCount(0);
  // The idle bar takes the slot back: the timeline below did not move (#824).
  await expect(idleBar()).toBeVisible();
  expect((await laidOutBox(lanes())).y).toBe(before.y);
  await expect.poll(fileClips).not.toContain("c_two");
  await expect(clip("c_two")).toHaveCount(0);
  await expect(clipIds()).toHaveCount(3);
});

test("Reject discards the next proposal; the file and the timeline stay as they were", async () => {
  await agent("tx", "begin", "Move the card");
  await agent("clip", "move", "c_card", "--start", "25");
  await agent("tx", "commit");
  await expect(bar()).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
  await expect(bar()).toContainText("Move the card");
  await expect(lanes()).toHaveAttribute("data-diff", "moved:c_card");

  await bar().getByRole("button", { name: "Reject" }).click();
  await expect(bar()).toHaveCount(0);
  await expect(lanes()).not.toHaveAttribute("data-diff", /.+/);
  const card = JSON.parse(readFileSync(mainFile, "utf8")).tracks.flatMap((track: { clips: { id: string; start: number }[] }) => track.clips).find((entry: { id: string }) => entry.id === "c_card");
  expect(card.start).toBe(20);
  await expect(page.locator('li[data-clip="c_card"]')).toHaveText(/00:00:20:00 to 00:00:22:00/);
});

test("the bar shows in detached editor and terminal windows too; Reject there settles it everywhere", async () => {
  // The docked editor is hidden while no file is open.
  await click(page.getByRole("tab", { name: "Explorer" }));
  await page.getByRole("treeitem", { name: "frameshell.json", exact: true }).getByRole("button").first().click();
  const editorOpened = panelWindow(app, "editor");
  await page.getByTestId("editor-detach").click();
  const editor = await editorOpened;
  const terminalOpened = panelWindow(app, "terminal");
  await page.getByTestId("terminal-detach").click();
  const terminal = await terminalOpened;

  await agent("tx", "begin", "Move the card later");
  await agent("clip", "move", "c_card", "--start", "30");
  await agent("tx", "commit");
  const bars = [page, editor, terminal].map((window) => window.getByRole("region", { name: "Agent proposal" }));
  for (const each of bars) await expect(each).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
  await expect(bars[1]!).toContainText("Move the card later");
  await expect(bars[2]!).toContainText("claude proposes changes");

  await bars[2]!.getByRole("button", { name: "Reject" }).click();
  for (const each of bars) await expect(each).toHaveCount(0);

  await editor.close();
  await terminal.close();
  await expect(page.getByTestId("panel-docked-elsewhere")).toHaveCount(0);
});

test("turning review mode off says so and frees the bar's slot (#824)", async () => {
  await click(page.getByRole("tab", { name: "History" }));
  await page.getByLabel("Review agent changes before applying").uncheck();
  await expect(page.getByTestId("status-notice")).toContainText("Review mode is off: agent changes now apply at once.");
  await expect(idleBar()).toHaveCount(0);
});
