import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ElectronApplication, type Page, expect, test } from "@playwright/test";
import { laidOutBox, launch, sandbox } from "./harness.js";
import { exportedPixels, previewPixels } from "./frames.js";
import { ffmpegRun, testFfmpeg } from "./media.js";
import { waitForIngest } from "./preview-probe.js";

// Blend modes in the app (ADR 0059): the menu saves the mode, and the canvas mixes every one as export's `lut2` does.
const box = sandbox("overlays");
const mainFile = join(box.projectDir, "timelines", "main.json");
const BELOW = "assets/below.png";
const ABOVE = "assets/above.png";
/** `frameshell.json` resolution: the preview canvas and the captured frame are the same size. */
const SIZE = { width: 960, height: 540 };
const MODES = ["multiply", "darken", "color-burn", "screen", "lighten", "color-dodge", "overlay", "soft-light", "hard-light", "difference"];

let app: ElectronApplication;
let page: Page;

const menu = () => page.getByTestId("clip-blend");
const saved = (id: string) =>
  (JSON.parse(readFileSync(mainFile, "utf8")) as { tracks: { clips: { id: string; blend?: string }[] }[] }).tracks.flatMap((track) => track.clips).find((clip) => clip.id === id)?.blend;

/** Click the clip of `lane` (0 = upper) one second in. */
async function select(lane: number, id: string): Promise<void> {
  const scroller = page.locator(".timeline-scroller");
  const rect = await laidOutBox(scroller);
  const pxPerSecond = (await scroller.evaluate((element) => element.scrollWidth)) / 60;
  await page.mouse.click(rect.x + pxPerSecond, rect.y + 22 + lane * 44 + 22);
  await expect(page.getByTestId("timeline-lanes")).toHaveAttribute("data-selected", id);
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(240_000);
  const ffmpeg = await testFfmpeg();
  const staging = join(box.dataDir, "staging");
  mkdirSync(staging, { recursive: true });
  mkdirSync(join(box.projectDir, "assets"), { recursive: true });
  // Ramps across and down: between them, levels of every kind meet in the picture.
  const make = async (path: string, geq: string) => {
    const file = join(staging, path.split("/").pop()!);
    const graph = `color=black:s=${SIZE.width}x${SIZE.height},format=gbrp,geq=${geq}`;
    await ffmpegRun(ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", graph, "-frames:v", "1", "-pix_fmt", "rgb24", file]);
    renameSync(file, join(box.projectDir, path));
  };
  await make(BELOW, "r='255*X/W':g='255*(1-X/W)':b='128'");
  await make(ABOVE, "r='255*Y/H':g='255*Y/H':b='255*X/W'");
  const main = JSON.parse(readFileSync(mainFile, "utf8"));
  const media = (id: string, asset: string, transform?: object) => ({ id, type: "media", asset, start: 0, in: 0, out: 3, ...(transform ? { transform } : {}) });
  main.tracks = [
    { id: "v1", kind: "video", clips: [media("c_below", BELOW)] },
    { id: "v2", kind: "video", clips: [media("c_above", ABOVE, { opacity: 0.8 })] },
  ];
  writeFileSync(mainFile, JSON.stringify(main, null, 2));
  ({ app, page } = await launch(box));
  for (const asset of [BELOW, ABOVE]) await waitForIngest(page, asset);
  await expect(page.getByTestId("timeline-lanes")).toHaveAttribute("data-clips", "2");
});

test.afterAll(async () => {
  await app?.close();
});

test("the preview mixes every mode as export does", async () => {
  test.setTimeout(180_000);
  await select(0, "c_above");
  await expect(menu()).toHaveValue("normal");
  for (const mode of MODES) {
    await menu().selectOption(mode);
    await expect.poll(() => saved("c_above")).toBe(mode);
    const exported = await exportedPixels(box, 0);
    await expect
      .poll(
        async () => {
          const shown = await previewPixels(page, SIZE);
          let sum = 0;
          let far = 0;
          for (let i = 0; i < shown.length; i++) {
            const off = Math.abs(shown[i]! - exported[i]!);
            sum += off;
            if (off > 6) far++;
          }
          // Burn and dodge are steep near black and white, where one level of rounding below shows as many above.
          return sum / shown.length < 1.5 && far / shown.length < 0.02;
        },
        { message: mode, timeout: 20_000, intervals: [100, 250, 500] },
      )
      .toBe(true);
  }
});

test("Normal takes it off, and the lowest track has nothing to mix with", async () => {
  await menu().selectOption("normal");
  await expect.poll(() => saved("c_above")).toBeUndefined();
  await page.keyboard.press(`${process.platform === "darwin" ? "Meta" : "Control"}+z`);
  await expect.poll(() => saved("c_above")).toBe("difference");
  await select(1, "c_below");
  await expect(menu()).toBeDisabled();
});
