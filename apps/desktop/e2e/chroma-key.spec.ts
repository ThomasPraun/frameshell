// page.evaluate bodies run in the renderer.
/// <reference lib="dom" />
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ElectronApplication, type Page, expect, test } from "@playwright/test";
import { laidOutBox, launch, sandbox } from "./harness.js";
import { blockMean, exportedPixels, previewPixels } from "./frames.js";
import { ffmpegRun, testFfmpeg } from "./media.js";
import { waitForIngest } from "./preview-probe.js";

// Chroma key in the app (ADR 0057): the switch reads the screen's colour, a click on the picture picks another, the
// sliders change one number each, and the engine's WebGL2 pass draws what export's `lut3d` pair does.
const box = sandbox("overlays");
const mainFile = join(box.projectDir, "timelines", "main.json");
const modifier = process.platform === "darwin" ? "Meta" : "Control";
const PERSON = "assets/person.png";
const SEA = "assets/sea.png";
const PLAIN = "assets/plain.png";
/** `frameshell.json` resolution: the preview canvas and the captured frame are the same size. */
const SIZE = { width: 960, height: 540 };
/** Content px of the upper lane's middle: ruler 22, lane 44. */
const UPPER_LANE = 22 + 22;

let app: ElectronApplication;
let page: Page;

const control = () => page.getByTestId("chroma-key-control");
const toggle = () => control().getByRole("button", { name: "Green screen", exact: true });
const clips = () => (JSON.parse(readFileSync(mainFile, "utf8")) as { tracks: { clips: Record<string, unknown>[] }[] }).tracks.flatMap((track) => track.clips ?? []);
const saved = (id = "c_person") => clips().find((clip) => clip["id"] === id)?.["chromaKey"] as Record<string, unknown> | undefined;

async function select(at: number, id: string): Promise<void> {
  const scroller = page.locator(".timeline-scroller");
  const rect = await laidOutBox(scroller);
  const pxPerSecond = (await scroller.evaluate((element) => element.scrollWidth)) / 60;
  await page.mouse.click(rect.x + at * pxPerSecond, rect.y + UPPER_LANE);
  await expect(page.getByTestId("timeline-lanes")).toHaveAttribute("data-selected", id);
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(240_000);
  const ffmpeg = await testFfmpeg();
  const staging = join(box.dataDir, "staging");
  mkdirSync(staging, { recursive: true });
  mkdirSync(join(box.projectDir, "assets"), { recursive: true });
  const make = async (path: string, graph: string) => {
    const file = join(staging, path.split("/").pop()!);
    await ffmpegRun(ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", graph, "-frames:v", "1", "-pix_fmt", "rgb24", file]);
    renameSync(file, join(box.projectDir, path));
  };
  const size = `s=${SIZE.width}x${SIZE.height}`;
  // A screen with a soft-edged box of skin colour in front of it: every step of the edge ramp is in the picture.
  await make(PERSON, `color=c=0x20A050:${size},format=gbrp,drawbox=x=330:y=180:w=300:h=360:c=0xC68642:t=fill,gblur=sigma=6`);
  await make(SEA, `color=c=0x2040C0:${size},format=gbrp`);
  await make(PLAIN, `color=c=0x808080:${size},format=gbrp,drawbox=x=400:y=200:w=160:h=140:c=0x20A050:t=fill`);
  const main = JSON.parse(readFileSync(mainFile, "utf8"));
  const media = (id: string, asset: string, start: number) => ({ id, type: "media", asset, start, in: 0, out: 3 });
  main.tracks = [
    { id: "v1", kind: "video", clips: [media("c_sea", SEA, 0)] },
    { id: "v2", kind: "video", clips: [media("c_person", PERSON, 0), media("c_plain", PLAIN, 3)] },
  ];
  writeFileSync(mainFile, JSON.stringify(main, null, 2));
  // A Linux test machine has no GPU: Chromium draws WebGL2 in software there, so the pass is checked on it too.
  ({ app, page } = await launch(box, process.platform === "linux" ? { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] } : {}));
  for (const asset of [PERSON, SEA, PLAIN]) await waitForIngest(page, asset);
  await expect(page.getByTestId("timeline-lanes")).toHaveAttribute("data-clips", "3");
});

test.afterAll(async () => {
  await app?.close();
});

test("the switch reads the screen's colour off the edges and keys it out in one step", async () => {
  await select(1, "c_person");
  await expect(toggle()).toHaveAttribute("aria-pressed", "false");
  await expect(control().getByRole("slider")).toHaveCount(0);
  await toggle().click();
  await expect.poll(() => saved()?.["color"]).toMatch(/^#[12][0-9a-f][9a][0-9a-f][45][0-9a-f]$/);
  expect(Object.keys(saved()!)).toEqual(["color"]);
  await expect(toggle()).toHaveAttribute("aria-pressed", "true");
  await expect(control().getByRole("slider")).toHaveCount(3);
  await expect(control().locator("[title]")).toHaveCount(0);
});

test("the preview draws the keyed picture as export does", async () => {
  const webgl2 = await page.evaluate(() => new OffscreenCanvas(1, 1).getContext("webgl2") !== null);
  test.skip(!webgl2, "no WebGL2 on this machine: the preview draws keyed clips without it");
  const exported = await exportedPixels(box, 0);
  expect(blockMean(exported, SIZE, 40, 40, 20)[2]).toBeGreaterThan(180);
  let last = 255;
  await expect
    .poll(
      async () => {
        const shown = await previewPixels(page, SIZE);
        last = 0;
        for (let i = 0; i < shown.length; i++) last = Math.max(last, Math.abs(shown[i]! - exported[i]!));
        return last;
      },
      { timeout: 20_000, intervals: [250, 500, 1000] },
    )
    // Two 8-bit blends over the track below, rounded each their own way.
    .toBeLessThanOrEqual(3);
  test.info().annotations.push({ type: "preview vs export", description: `max ${last}` });
});

test("a slider changes that number only, and undo takes back one step at a time", async () => {
  const { color } = saved()!;
  await control().getByRole("slider", { name: "Tolerance" }).fill("0.7");
  await expect.poll(() => saved()).toEqual({ color, tolerance: 0.7 });
  await page.keyboard.press(`${modifier}+z`);
  await expect.poll(() => saved()).toEqual({ color });
});

test("picking shows the clip as filmed; the click saves the colour there, Esc saves nothing", async () => {
  const before = saved();
  const pick = control().getByRole("button", { name: "Pick on picture" });
  await pick.click();
  const layer = page.getByTestId("screen-pick");
  await expect(layer).toBeVisible();
  await expect.poll(async () => blockMean(await previewPixels(page, SIZE), SIZE, 40, 40, 20)[1]).toBeGreaterThan(140);
  await page.keyboard.press("Escape");
  await expect(layer).toHaveCount(0);
  expect(saved()).toEqual(before);

  await pick.click();
  const rect = await laidOutBox(layer);
  // The person's own colour, to tell the click from the first reading.
  await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height * 0.7);
  await expect.poll(() => saved()?.["color"]).toMatch(/^#c[67]8[67]4[23]$/);
  await expect(layer).toHaveCount(0);
  await toggle().click();
  await expect.poll(() => saved()).toBeUndefined();
});

test("without a screen along the edges it asks for a click on the picture", async () => {
  await page.getByTestId("timeline-lanes").click({ position: { x: 1, y: 1 } }).catch(() => undefined);
  await select(4, "c_plain");
  // The click on the lane leaves the playhead where it is: bring it over the clip.
  const ruler = await laidOutBox(page.locator(".timeline-scroller"));
  const pxPerSecond = (await page.locator(".timeline-scroller").evaluate((element) => element.scrollWidth)) / 60;
  await page.mouse.click(ruler.x + 4 * pxPerSecond, ruler.y + 8);
  await select(4, "c_plain");
  await toggle().click();
  await expect(page.getByText(/No green or blue screen/)).toBeVisible();
  const layer = page.getByTestId("screen-pick");
  await expect(layer).toBeVisible();
  const rect = await laidOutBox(layer);
  await page.mouse.click(rect.x + 10, rect.y + rect.height - 10);
  await expect(page.getByText(/no strong colour/)).toBeVisible();
  expect(saved("c_plain")).toBeUndefined();
  await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await expect.poll(() => saved("c_plain")?.["color"]).toMatch(/^#(1f|2[01])(9f|a[01])(4f|5[01])$/);
});
