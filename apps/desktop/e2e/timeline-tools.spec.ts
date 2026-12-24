// page.evaluate bodies run in the renderer.
/// <reference lib="dom" />
import { type ElectronApplication, type Page, expect, test } from "@playwright/test";
import { launch, sandbox } from "./harness.js";

// Editing by hand from what is on screen: the toolbar over the lanes, the blade, closing a gap, and the editing keys
// with the focus outside the lanes. Generated `titles` clips need no media or plugin.
const box = sandbox("editing");

test.describe.configure({ mode: "serial" });

let app: ElectronApplication;
let page: Page;

test.beforeAll(async () => {
  ({ app, page } = await launch(box));
});

test.afterAll(async () => {
  await app?.close();
});

/** Timeline span the fitted zoom shows while the timeline is under 48 s (`layout.ts`). */
const FIT_SPAN_S = 60;
/** Content px of the middle of V1: ruler, V2 above it (44 px each). */
const V1_MIDDLE = 22 + 44 + 22;

const lanes = () => page.getByTestId("timeline-lanes");
const tool = (name: string) => page.getByTestId("timeline-tools").getByRole("button", { name, exact: true });

async function at(time: number, y: number): Promise<{ x: number; y: number }> {
  const scroller = page.locator(".timeline-scroller");
  await expect.poll(() => scroller.evaluate((element) => element.clientWidth)).toBeGreaterThan(0);
  const rect = (await scroller.boundingBox())!;
  const width = await scroller.evaluate((element) => element.scrollWidth);
  return { x: rect.x + (time * width) / FIT_SPAN_S, y: rect.y + y };
}

async function click(time: number, y: number, button: "left" | "right" = "left"): Promise<void> {
  const point = await at(time, y);
  await page.mouse.click(point.x, point.y, { button });
}

test("Split cuts at the playhead and Undo takes it back, both from the toolbar", async () => {
  await click(7, 8);
  await tool("Split").click();
  await expect(lanes()).toHaveAttribute("data-clips", "5");
  await tool("Undo").click();
  await expect(lanes()).toHaveAttribute("data-clips", "4");
});

test("S splits with the focus on the preview's buttons, and types in a text field", async () => {
  await click(7, 8);
  await page.getByRole("button", { name: "Next frame" }).click();
  await page.keyboard.press("s");
  await expect(lanes()).toHaveAttribute("data-clips", "5");
  await tool("Undo").click();
  await expect(lanes()).toHaveAttribute("data-clips", "4");

  await page.locator('.track-head[data-track="v1"]').click({ button: "right" });
  await page.getByRole("menuitem", { name: "Rename track" }).click();
  await page.getByTestId("track-rename-input").press("s");
  await expect(page.getByTestId("track-rename-input")).toHaveValue("s");
  await page.keyboard.press("Escape");
  await expect(lanes()).toHaveAttribute("data-clips", "4");
});

test("the blade cuts the clip under the pointer, and Escape goes back to selecting", async () => {
  await tool("Cut with a click").click();
  const point = await at(8, V1_MIDDLE);
  await page.mouse.move(point.x, point.y);
  await expect(page.getByTestId("timeline-blade")).toBeVisible();
  await page.mouse.click(point.x, point.y);
  await expect(lanes()).toHaveAttribute("data-clips", "5");
  await expect(lanes()).toHaveAttribute("data-selected", "");
  await page.keyboard.press("Escape");
  await expect(tool("Cut with a click")).toHaveAttribute("aria-pressed", "false");
  await click(8.5, V1_MIDDLE);
  await expect(lanes()).not.toHaveAttribute("data-selected", "");
  await expect(lanes()).toHaveAttribute("data-clips", "5");
  await tool("Undo").click();
  await expect(lanes()).toHaveAttribute("data-clips", "4");
});

test("the gap between two clips closes from its menu", async () => {
  await click(11, V1_MIDDLE, "right");
  await page.getByRole("menuitem", { name: "Close gap (2.0s)" }).click();
  // c_three moved from 12 to 10 s: 11.5 s is now inside it.
  await expect(async () => {
    await click(11.5, V1_MIDDLE);
    await expect(lanes()).toHaveAttribute("data-selected", "c_three", { timeout: 1000 });
  }).toPass();
});

test("? lists the shortcuts, and keys do not edit behind the dialog", async () => {
  await page.keyboard.press("?");
  const dialog = page.getByTestId("shortcuts-dialog");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Delete");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(lanes()).toHaveAttribute("data-clips", "4");
});

test("Ctrl+C, Ctrl+X and Ctrl+V copy, cut and paste clips at the playhead", async () => {
  await click(11.5, V1_MIDDLE);
  await page.keyboard.press("ControlOrMeta+c");
  await click(20, 8);
  await page.keyboard.press("ControlOrMeta+v");
  await expect(lanes()).toHaveAttribute("data-clips", "5");
  // The pasted clip starts at the playhead and is selected: cut it, and paste it further on.
  await expect(lanes()).not.toHaveAttribute("data-selected", "c_three");
  await page.keyboard.press("ControlOrMeta+x");
  await expect(lanes()).toHaveAttribute("data-clips", "4");
  await click(16, 8);
  await page.keyboard.press("ControlOrMeta+v");
  await expect(lanes()).toHaveAttribute("data-clips", "5");
  await click(16.5, V1_MIDDLE);
  await expect(lanes()).not.toHaveAttribute("data-selected", "");
  for (const left of ["4", "5", "4"]) {
    await tool("Undo").click();
    await expect(lanes()).toHaveAttribute("data-clips", left);
  }
});

test("the clip menu and the toolbar duplicate, and an empty lane pastes at the pointer", async () => {
  await click(11.5, V1_MIDDLE);
  await tool("Duplicate").click();
  await expect(lanes()).toHaveAttribute("data-clips", "5");
  await tool("Undo").click();
  await expect(lanes()).toHaveAttribute("data-clips", "4");

  await click(11.5, V1_MIDDLE, "right");
  await page.getByRole("menuitem", { name: "Copy clip" }).click();
  await click(30, V1_MIDDLE, "right");
  await page.getByRole("menuitem", { name: "Paste clip here" }).click();
  await expect(lanes()).toHaveAttribute("data-clips", "5");
  await tool("Undo").click();
  await expect(lanes()).toHaveAttribute("data-clips", "4");
});

test("Text says which plugin makes it and opens Plugins when the project has none", async () => {
  await tool("Text").click();
  await page.getByRole("menuitem", { name: "Name and role" }).click();
  await expect(page.getByText("install it from Plugins")).toBeVisible();
  await expect(page.getByRole("tab", { name: "Plugins" })).toHaveAttribute("aria-selected", "true");
  await expect(lanes()).toHaveAttribute("data-clips", "4");
});
