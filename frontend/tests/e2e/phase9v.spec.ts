import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const e2e = path.resolve(__dirname, "..", "..", ".e2e", process.env.TRACE_E2E_SLOT ?? "");
const root = path.resolve(__dirname, "..", "..", "..");
const made = (name: string) => path.join(e2e, "fixtures", "phase9v", name);
const mug = made("mug.jpg");
const shot = async (page: Page, name: string) => {
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(e2e, "screens", `${name}.png`) });
};

test.use({ actionTimeout: 20_000 });

function watch(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("response", (r) => r.status() >= 400 && r.url().includes("/api/") && !(r.status() === 410 && r.url().includes("/thumb?case=")) && errors.push(`${r.status()} ${r.url()}`));
  return errors;
}

/** The real maker on the real graphics card: about two minutes in Quick. */
test("phase 9V: a 3D model from one picture", async ({ page }) => {
  test.skip(!fs.existsSync(path.join(root, "models", "trellis", "bin", "trellis-cli.exe")), "the 3D maker is not set up on this PC");
  test.setTimeout(420_000);
  const errors = watch(page);
  await page.goto("/cases");
  await page.getByRole("button", { name: /^Photo to 3D model/ }).click();
  await page.getByTestId("question-file").setInputFiles(mug);
  const dialog = page.getByRole("dialog", { name: "Make a 3D model" });
  await expect(dialog.getByTestId("crop-box")).toBeVisible({ timeout: 30_000 });
  await shot(page, "p9v-01-maker");
  await dialog.getByText("Quick", { exact: true }).click();
  await dialog.getByLabel("Triangles").selectOption("10000");
  await expect(dialog.getByText("A good first look.")).toBeVisible();
  await dialog.getByRole("button", { name: "Make 3D model" }).click();
  await expect(dialog.getByTestId("job-progress")).toContainText(/Finding|shape|Starting/i, { timeout: 60_000 });
  await shot(page, "p9v-02-working");

  const win = page.getByTestId("model-window");
  await expect(win).toBeVisible({ timeout: 360_000 });
  await expect(win.getByTestId("model-stage")).toHaveAttribute("data-ready", "1", { timeout: 30_000 });
  await expect(win.getByTestId("model-stats")).toContainText("GLB");
  await expect(win.getByTestId("model-stats"), "the model has no colours").toContainText(/Textures\s*[1-9]/);
  await expect(win.getByTestId("model-guessed")).toBeVisible();
  await expect(win.getByTestId("model-source").locator("img")).toBeVisible();
  await shot(page, "p9v-03-model");
  const box = (await win.getByTestId("model-canvas").boundingBox())!;
  const drag = async (dx: number, dy: number) => {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy, { steps: 8 });
    await page.mouse.up();
  };
  await drag(330, 60);
  await shot(page, "p9v-04-behind");
  await win.getByRole("button", { name: "Wireframe" }).click();
  await win.getByRole("button", { name: "Colours" }).click();
  await shot(page, "p9v-05-wireframe");
  await win.getByRole("button", { name: "Reset" }).click();
  await win.getByLabel("See through").fill("0.6");
  await shot(page, "p9v-06-see-through");
  await win.getByRole("button", { name: "Reset" }).click();
  await win.getByRole("button", { name: "Light line" }).click();
  await win.getByRole("combobox", { name: "Light", exact: true }).selectOption({ label: "From the left" });
  await shot(page, "p9v-06b-light");
  const obj = page.waitForEvent("download");
  await win.getByRole("button", { name: "Save as OBJ" }).click();
  expect((await obj).suggestedFilename()).toMatch(/^model-.*-obj\.zip$/);
  await win.getByRole("button", { name: "Reset" }).click();
  await win.getByRole("button", { name: "Swing" }).click();
  await expect(win.getByRole("button", { name: "Swing" })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await expect(win).toHaveCount(0);

  // it is a normal item now: in the library with its own picture, and it opens again from there
  await page.goto("/library");
  const card = page.getByTestId("library-grid").locator("div.group", { hasText: "mug 3D model.glb" });
  await expect(card.locator("img")).toBeVisible();
  await shot(page, "p9v-07-library");
  await card.getByText("mug 3D model.glb").click();
  await expect(page.getByTestId("evidence-drawer")).toBeVisible();
  await shot(page, "p9v-08-details");
  await page.getByRole("button", { name: "Open in 3D" }).click();
  await expect(win.getByTestId("model-stage")).toHaveAttribute("data-ready", "1", { timeout: 30_000 });
  await win.getByTitle("Open the picture in the viewer").click();
  await expect(page.getByTestId("viewer")).toBeVisible();
  await shot(page, "p9v-09-viewer");
  await page.getByTestId("viewer").getByRole("button", { name: "Make 3D" }).click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("viewer")).toBeVisible(); // Escape closes only what is on top
  expect(errors).toEqual([]);
});

test("phase 9V: compare two pictures, name the phone, open a reflection, mains map", async ({ page }) => {
  test.setTimeout(240_000);
  const errors = watch(page);
  await page.goto("/cases");
  await page.getByRole("button", { name: /^Compare pictures/ }).click();
  await page.getByTestId("question-file").setInputFiles(made("wall-a.jpg"));
  const win = page.getByTestId("compare-window");
  await expect(win.getByRole("heading", { name: "Compare it with" })).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => page.getByAltText("Picture A").evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
  await shot(page, "p9v-20-choose");
  await win.getByTestId("compare-file").setInputFiles(made("wall-b.jpg"));
  const stage = win.getByTestId("compare-stage");
  await expect(stage).toHaveAttribute("data-ready", "1", { timeout: 30_000 });
  await shot(page, "p9v-21-before");
  await win.getByRole("button", { name: "Line up" }).click();
  await expect(win.getByTestId("line-note")).toContainText("high confidence");
  await expect(stage).toHaveAttribute("data-lined", "1");
  const box = (await stage.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 200);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.4, box.y + 200, { steps: 5 });
  await page.mouse.up();
  await expect(win.getByRole("slider")).toHaveAttribute("aria-valuenow", "40");
  await shot(page, "p9v-22-across");
  const saved = page.waitForEvent("download");
  await win.getByRole("button", { name: "Save picture" }).click();
  await (await saved).saveAs(path.join(e2e, "screens", "p9v-23-saved.png"));
  for (const [name, file] of [["Difference", "24-difference"], ["Side by side", "25-side"], ["Blend", "26-blend"], ["Slide down", "27-down"]]) {
    await win.getByRole("button", { name }).click();
    await shot(page, `p9v-${file}`);
  }
  await win.getByRole("button", { name: "Changes", exact: true }).click();
  await expect(win.getByTestId("changed-share")).toContainText("% of the picture is different");
  await expect.poll(() => win.getByTestId("changes").evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
  await shot(page, "p9v-27b-changes");
  const marked = page.waitForEvent("download");
  await win.getByRole("button", { name: "Save picture" }).click();
  await (await marked).saveAs(path.join(e2e, "screens", "p9v-27c-changes-saved.png"));
  await win.getByRole("button", { name: "Blink" }).click();
  await win.getByRole("button", { name: "Swap A and B" }).click();
  await expect(stage).toHaveAttribute("data-ready", "1");
  await page.keyboard.press("Escape");
  await expect(win).toHaveCount(0);

  // a screenshot names the phones it can come from
  await page.getByRole("button", { name: /^Metadata/ }).click();
  await page.getByTestId("question-file").setInputFiles(made("chat.png"));
  const drawer = page.getByTestId("evidence-drawer");
  await expect(drawer.getByTestId("screen-match")).toContainText("iPhone", { timeout: 30_000 });
  await drawer.getByTestId("screen-match").scrollIntoViewIfNeeded();
  await shot(page, "p9v-28-phone");
  await page.keyboard.press("Escape");

  // a mirror ball becomes a flat picture that can be turned
  await page.getByRole("button", { name: /^Photo and video viewer/ }).click();
  await page.getByTestId("question-file").setInputFiles(made("ball.jpg"));
  const viewer = page.getByTestId("viewer");
  await expect(viewer).toBeVisible({ timeout: 30_000 });
  await viewer.getByRole("button", { name: /Flatten a reflection/ }).click();
  const recipe = viewer.locator("aside");
  for (const [label, value] of [["Left", "0.25"], ["Top", "0.17"], ["Width", "0.5"], ["Height", "0.66"]])
    await recipe.getByRole("slider", { name: label, exact: true }).fill(value);
  await expect(viewer.getByText("Processing")).toHaveCount(0, { timeout: 20_000 });
  await shot(page, "p9v-29-circle");
  await viewer.getByRole("button", { name: "Done", exact: true }).click();
  await expect(viewer.getByTestId("step-report")).toContainText(/output size: 1\d\d\d/, { timeout: 15_000 });
  await shot(page, "p9v-30-flat");
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: /^Audio analysis/ }).click();
  await page.getByTestId("question-file").setInputFiles(path.join(e2e, "fixtures", "phase7", "enf60.wav"));
  await expect(page).toHaveURL(/audio/, { timeout: 30_000 });
  await page.getByRole("tab", { name: "Analyse" }).click({ timeout: 30_000 });
  await page.getByRole("button", { name: /Mains hum|ENF/i }).first().click();
  await page.getByRole("button", { name: "Where is it 60 Hz?" }).click({ timeout: 40_000 });
  const map = page.getByTestId("mains-map");
  await expect(map.locator("path").nth(100)).toBeVisible();
  await shot(page, "p9v-31-mains");
  await page.getByLabel("Go to a country").selectOption({ label: "Bahrain" });
  await expect(page.getByTestId("mains-place")).toHaveText("Bahrain: 50 Hz");
  await page.getByRole("button", { name: "All", exact: true }).click();
  await shot(page, "p9v-32-gulf");
  expect(errors).toEqual([]);
});
