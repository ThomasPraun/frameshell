import { type ElectronApplication, type Page, expect, test } from "@playwright/test";
import { launch, sandbox } from "./harness.js";

// #736: every sidebar view is in sight at the default width; the sidebar keeps its width when hidden and shown again.
const box = sandbox("demo");
const MOD: "Meta" | "Control" = process.platform === "darwin" ? "Meta" : "Control";

let app: ElectronApplication;
let page: Page;

test.beforeAll(async () => {
  ({ app, page } = await launch(box));
});

test.afterAll(async () => {
  await app?.close();
});

test("every view has its icon in sight, and shows with a click", async () => {
  const names = ["Explorer", "Media", "History", "Plugins", "Angles", "People", "Shoot", "Teleprompter"];
  for (const name of names) await expect(page.getByRole("tab", { name, exact: true })).toBeInViewport({ ratio: 0.9 });
  await page.getByRole("tab", { name: "Teleprompter" }).click();
  await expect(page.getByRole("tab", { name: "Teleprompter" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("teleprompter")).toBeVisible();
  await page.getByRole("tab", { name: "Explorer" }).click();
  await expect(page.getByRole("tree", { name: "Project files" })).toBeVisible();
});

test("the sidebar keeps its width when hidden and shown again", async () => {
  const sidebar = page.locator('[data-panel="sidebar"]');
  const splitter = page.getByRole("separator", { name: "Resize sidebar" });
  const before = (await sidebar.boundingBox())!.width;
  const box = (await splitter.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 200, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  const wide = (await sidebar.boundingBox())!.width;
  // How far it grows depends on the window (the panels beside it keep their minimum); it grows.
  expect(wide).toBeGreaterThan(before + 20);
  await page.keyboard.press(`${MOD}+B`);
  await expect(sidebar).toBeHidden();
  await page.keyboard.press(`${MOD}+B`);
  await expect(sidebar).toBeVisible();
  expect(Math.abs((await sidebar.boundingBox())!.width - wide)).toBeLessThan(2);
});
