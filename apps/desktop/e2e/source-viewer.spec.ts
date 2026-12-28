import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type ElectronApplication, type Page, expect, test } from "@playwright/test";
import { laidOutBox, launch, sandbox } from "./harness.js";
import { addBarcodeAsset, waitForIngest } from "./preview-probe.js";

// The Media view and the source viewer: open a video from its thumbnail, mark a stretch, put it on the timeline; then
// J, K and L over the preview.
const box = sandbox("overlays");
const mainFile = join(box.projectDir, "timelines", "main.json");
const TAKE = "assets/take.mp4";

let app: ElectronApplication;
let page: Page;

const clips = () => JSON.parse(readFileSync(mainFile, "utf8")).tracks[0].clips as { asset: string; start: number; in: number; out: number; speed?: number }[];
const time = () => page.getByTestId("source-time");

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(240_000);
  await addBarcodeAsset(box, "take.mp4", 6);
  ({ app, page } = await launch(box));
  await waitForIngest(page, TAKE);
});

test.afterAll(async () => {
  await app?.close();
});

test("the Media view shows the video's thumbnail and length; a click opens it to mark", async () => {
  await page.getByRole("tab", { name: "Media" }).click();
  const card = page.locator(`[data-testid="media-card"][data-path="${TAKE}"]`);
  await expect.poll(() => card.locator("img").evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await expect(card).toContainText("6.0 s");
  await page.getByRole("searchbox", { name: "Search media" }).fill("nothing like it");
  await expect(card).toHaveCount(0);
  await page.getByRole("searchbox", { name: "Search media" }).fill("");
  await card.click();
  await expect(page.getByTestId("source-viewer")).toHaveAttribute("data-path", TAKE);
});

test("I and O mark a stretch, and only that goes on the timeline", async () => {
  const before = clips().length;
  await expect(page.locator(".source-picture video")).toHaveJSProperty("readyState", 4);
  await page.keyboard.press("Shift+ArrowRight");
  await expect(time()).toHaveText("00:00:01:00");
  await page.keyboard.press("i");
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("o");
  await expect(page.getByTestId("source-range")).toHaveText("00:00:02:00 marked");
  await page.getByTestId("editor-add-to-timeline").click();
  await expect.poll(() => clips().length).toBe(before + 1);
  expect(clips().at(-1)).toMatchObject({ asset: TAKE, in: 1, out: 3 });
});

test("Insert at playhead opens the clip there and moves the rest", async () => {
  const before = clips().length;
  const preview = await laidOutBox(page.locator(".preview-stage"));
  await page.mouse.click(preview.x + 4, preview.y + 4);
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+ArrowRight");
  await expect(page.getByTestId("playhead")).toHaveText("00:00:01:00");
  await page.getByTestId("source-insert").click();
  await expect.poll(() => clips().length).toBe(before + 2);
  expect(clips().find((clip) => clip.start === 1)).toMatchObject({ asset: TAKE, in: 1, out: 3 });
  expect(clips().some((clip) => clip.start === 3)).toBe(true);
});

test("J, K and L in the source viewer play back, stop and play", async () => {
  await page.getByTestId("source-scrub").click();
  await page.getByTestId("source-mark-in").focus();
  await page.keyboard.press("j");
  await expect(page.locator(".source-actions")).toContainText("-1×");
  await page.keyboard.press("l");
  await page.keyboard.press("l");
  await expect(page.locator(".source-actions")).toContainText("2×");
  await page.keyboard.press("k");
  const stopped = await time().textContent();
  await page.waitForTimeout(300);
  await expect(time()).toHaveText(stopped!);
});

test("J, K and L over the preview run the timeline", async () => {
  const preview = await laidOutBox(page.locator(".preview-stage"));
  await page.mouse.click(preview.x + 4, preview.y + 4);
  await page.keyboard.press("End");
  await page.keyboard.press("j");
  await page.keyboard.press("j");
  await expect(page.getByTestId("preview-shuttle")).toHaveText("-2×");
  await page.keyboard.press("k");
  await expect(page.getByTestId("preview-shuttle")).toHaveCount(0);
});

/** Click the clip playing at second `at` on V1, the lane under V3 and V2. */
async function clickClip(at: number, button: "left" | "right"): Promise<void> {
  const lanes = await laidOutBox(page.locator(".timeline-scroller"));
  const width = await page.locator(".timeline-scroller").evaluate((element) => element.scrollWidth);
  await page.mouse.click(lanes.x + (at * width) / 60, lanes.y + 22 + 2 * 44 + 22, { button });
}

test("a clip plays backwards and one of its frames is held, from its menu", async () => {
  await clickClip(2, "left");
  // Half speed: 1 to 5 s, wide enough in a small window that its middle is no edge (that menu offers transitions).
  await page.getByRole("button", { name: "0.5×" }).click();
  await expect.poll(() => clips().find((clip) => clip.start === 1)?.speed).toBe(0.5);
  await clickClip(3, "right");
  await page.getByRole("menuitem", { name: "Play backwards" }).click();
  await expect.poll(() => clips().find((clip) => clip.start === 1)?.asset, { timeout: 60_000 }).toBe("assets/take-reversed-1.mp4");
  await clickClip(3, "right");
  await page.getByRole("menuitem", { name: "Freeze this frame" }).click();
  await expect.poll(() => clips().filter((clip) => clip.asset?.endsWith("-frame-1.png")).length, { timeout: 60_000 }).toBe(1);
  await expect(page.locator(".clip-inspector")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => clips().some((clip) => clip.asset?.endsWith(".png"))).toBe(false);
});

test("a clip's shake is taken out from its settings and its menu", async () => {
  const asset = () => clips().find((clip) => clip.start === 1)?.asset;
  const before = asset();
  await clickClip(3, "left");
  await page.getByTestId("clip-stabilize").getByRole("button", { name: "Light" }).click();
  await expect.poll(asset, { timeout: 60_000 }).toMatch(/-stabilized-1\.mp4$/);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(asset).toBe(before);
  await clickClip(3, "right");
  await page.getByRole("menuitem", { name: "Stabilize" }).click();
  await expect.poll(asset, { timeout: 60_000 }).toMatch(/-stabilized-2\.mp4$/);
});
