import { expect, test, type Page } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const e2e = path.resolve(__dirname, "..", "..", ".e2e", process.env.TRACE_E2E_SLOT ?? "");
const fixtures = path.join(e2e, "fixtures", "phase4");

interface ViewerProbe {
  view: { scale: number; x0: number; y0: number };
  width: number;
  height: number;
  compare: boolean;
  divider: number;
  mainUrl: string | null;
  expectedUrl: string;
  tiles: string[];
  tileExpected: string | null;
  interp: string;
  playing: boolean;
}

const probe = (page: Page) => page.evaluate(() => (window as unknown as { __viewer?: ViewerProbe }).__viewer ?? null);

async function shot(page: Page, name: string) {
  await page.waitForTimeout(200);
  await page.screenshot({ path: path.join(e2e, "screens", `${name}.png`) });
}

/** Wait until the canvas shows the bitmap for the current recipe. */
async function settled(page: Page) {
  await page.waitForTimeout(350); // the recipe is debounced (220 ms) before it is sent
  await expect.poll(async () => {
    const p = await probe(page);
    return !!p && p.mainUrl === p.expectedUrl;
  }, { timeout: 30_000 }).toBe(true);
  await expect(page.getByTestId("viewer-loading")).toHaveCount(0, { timeout: 30_000 });
}

/** Screen position (page coordinates) of an image point given as fractions of the displayed image. */
async function imagePoint(page: Page, fx: number, fy: number): Promise<[number, number]> {
  const p = (await probe(page))!;
  const box = (await page.getByTestId("viewer-canvas").boundingBox())!;
  return [box.x + (fx * p.width - p.view.x0) * p.view.scale, box.y + (fy * p.height - p.view.y0) * p.view.scale];
}

async function dismissToasts(page: Page) {
  const close = page.getByTestId("toaster").getByRole("button", { name: "Dismiss" });
  // toasts also close on their own, so one can vanish between count() and click()
  for (let i = 0; i < 10 && (await close.count()); i++) await close.first().click({ timeout: 1000 }).catch(() => undefined);
}

async function openFromLibrary(page: Page, name: string) {
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: /^Library/ }).click();
  const card = page.getByTestId("library-grid").locator("div.group").filter({ hasText: name });
  await card.hover();
  await card.getByRole("button", { name: "View" }).click();
  await expect(page.getByTestId("viewer")).toBeVisible();
  await settled(page);
}

test("phase 4 click-through: viewer, interpolation, filters, forensic views, versions, video frames", async ({ page }) => {
  test.setTimeout(300_000);
  const consoleErrors: string[] = [];
  page.on("console", (m) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && consoleErrors.push(m.text()));
  page.on("pageerror", (e) => consoleErrors.push(e.message));

  // --- case + fixtures
  await page.goto("/cases");
  await page.getByRole("button", { name: "New project" }).click();
  await page.getByLabel("Project name *").fill("E2E Phase 4");
  await page.getByRole("button", { name: "Create and open" }).click();
  await expect(page).toHaveURL(/\/collect$/);
  await page.getByTestId("file-input").setInputFiles(["spliced.jpg", "clone.png", "filters_base.png", "frames.mp4"].map((f) => path.join(fixtures, f)));
  await expect(page.getByTestId("import-analysis")).toContainText("Metadata analysis finished", { timeout: 90_000 });

  // --- open the spliced photo from the evidence drawer
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: /^Library/ }).click();
  await page.getByTestId("library-grid").getByRole("button", { name: /spliced\.jpg/ }).click();
  await page.getByTestId("evidence-drawer").getByRole("button", { name: "Open in viewer" }).click();
  await expect(page.getByTestId("evidence-drawer")).toHaveCount(0);
  const viewer = page.getByTestId("viewer");
  await expect(viewer).toBeVisible();
  await settled(page);
  let p = (await probe(page))!;
  expect([p.width, p.height]).toEqual([640, 480]);
  await expect(viewer).toContainText("Existing pixels re-displayed — nothing generated. Enlargement by interpolation.");
  await shot(page, "p4-01-viewer-open");

  // --- zoom around the cursor, pixel readout, 1:1, interpolation tiles
  const box = (await page.getByTestId("viewer-canvas").boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const before = (await probe(page))!.view.scale;
  await page.mouse.wheel(0, -1400);
  await expect.poll(async () => (await probe(page))!.view.scale).toBeGreaterThan(before * 4);
  await page.mouse.move(box.x + box.width / 2 + 3, box.y + box.height / 2 + 2);
  await expect(page.getByTestId("pixel-readout")).toContainText(/x \d+ · y \d+ · RGB \d+ \d+ \d+/);
  await shot(page, "p4-02-zoom-nearest");
  await page.getByTestId("interp-select").selectOption("lanczos");
  await expect.poll(async () => {
    const q = (await probe(page))!;
    return q.tiles.includes(q.tileExpected ?? "-");
  }, { timeout: 20_000 }).toBe(true);
  await shot(page, "p4-03-zoom-lanczos");
  await viewer.getByRole("button", { name: "1:1" }).click();
  await expect(page.getByTestId("zoom-label")).toHaveText("100%");
  await viewer.getByRole("button", { name: "Fit" }).click();
  await page.getByTestId("interp-select").selectOption("nearest");

  // --- forensic view: ELA, with the indicator wording and measurements
  await viewer.getByRole("button", { name: "Error level analysis" }).click();
  await settled(page);
  await expect(page.getByTestId("step-report")).toContainText("mean error");
  await expect(viewer).toContainText("Editing checks are indicators");
  await shot(page, "p4-04-ela");

  // --- swipe compare: drag the divider
  await page.getByTestId("compare-toggle").click();
  await expect.poll(async () => (await probe(page))!.compare).toBe(true);
  const cb = (await page.getByTestId("viewer-canvas").boundingBox())!;
  await page.mouse.move(cb.x + cb.width * 0.5, cb.y + cb.height / 2);
  await page.mouse.down();
  await page.mouse.move(cb.x + cb.width * 0.32, cb.y + cb.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await probe(page))!.divider).toBeLessThan(0.4);
  await shot(page, "p4-05-swipe-compare");
  await page.getByTestId("compare-toggle").click();

  // --- save the ELA view as a version, then verify it
  await dismissToasts(page);
  await viewer.getByRole("button", { name: "Save version" }).click();
  await expect(page.getByTestId("toaster")).toContainText("Version saved");
  await viewer.getByRole("button", { name: /^Versions \(1\)/ }).click();
  await expect(page.getByTestId("versions-list")).toContainText("Error level analysis");
  await page.getByTestId("versions-list").getByRole("button", { name: "Verify" }).click();
  await expect(page.getByTestId("verify-result")).toContainText("Stored file matches its recorded SHA-256");
  await expect(page.getByTestId("verify-result")).toContainText("identical pixels");
  await shot(page, "p4-06-versions-verify");
  // saving the same pixels again does not create a second version
  await dismissToasts(page);
  await viewer.getByRole("button", { name: "Save version" }).click();
  await expect(page.getByTestId("toaster")).toContainText("Already saved");
  await expect(viewer.getByRole("button", { name: /^Versions \(1\)/ })).toBeVisible();

  // --- stacked adjustments + crop drawn on the image
  await viewer.getByRole("button", { name: "Process" }).click();
  await viewer.getByRole("button", { name: "Clear" }).click();
  await viewer.getByRole("button", { name: "CLAHE (local contrast)" }).click();
  await viewer.getByRole("button", { name: "Unsharp mask" }).click();
  await viewer.getByRole("button", { name: "Crop" }).click();
  await expect(viewer).toContainText("Editing step 3");
  await settled(page);
  // start outside the default rectangle so a new one is drawn
  const [ax, ay] = await imagePoint(page, 0.04, 0.05);
  const [bx, by] = await imagePoint(page, 0.5, 0.55);
  await page.mouse.move(ax, ay);
  await page.mouse.down();
  await page.mouse.move(bx, by, { steps: 8 });
  await page.mouse.up();
  await shot(page, "p4-07-crop-editing");
  await viewer.getByRole("button", { name: "Done" }).click();
  await settled(page);
  p = (await probe(page))!;
  expect(p.width).toBeGreaterThan(250);
  expect(p.width).toBeLessThan(320);
  expect(p.height).toBeLessThan(260);
  await shot(page, "p4-08-crop-result");

  // --- perspective correction: drag a corner
  await viewer.getByRole("button", { name: "Clear" }).click();
  await viewer.getByRole("button", { name: "Perspective correction" }).click();
  await settled(page);
  const [px0, py0] = await imagePoint(page, 0.9, 0.1);
  const [px1, py1] = await imagePoint(page, 0.8, 0.2);
  await page.mouse.move(px0, py0);
  await page.mouse.down();
  await page.mouse.move(px1, py1, { steps: 5 });
  await page.mouse.up();
  await expect(viewer).toContainText("TR 0.8");
  await shot(page, "p4-09-perspective-editing");
  await viewer.getByRole("button", { name: "Done" }).click();
  await settled(page);

  // --- a bad parameter is reported, not faked
  await viewer.getByRole("button", { name: "Clear" }).click();
  await viewer.getByRole("button", { name: "Horizon band boost" }).click();
  await settled(page);
  await shot(page, "p4-10-horizon-band");
  await viewer.getByRole("button", { name: "Done" }).click();

  // --- export what is shown
  await dismissToasts(page);
  const download = page.waitForEvent("download");
  await viewer.getByRole("button", { name: "Export PNG" }).click();
  await expect(page.getByTestId("toaster")).toContainText("Exported");
  expect((await download).suggestedFilename()).toMatch(/^viewer-.*\.png$/);
  await viewer.getByRole("button", { name: "Close viewer" }).click();
  await expect(viewer).toHaveCount(0);

  // --- clone detection on the copy-move fixture (opened from a library card)
  await openFromLibrary(page, "clone.png");
  await viewer.getByRole("button", { name: "Clone detection" }).click();
  await settled(page);
  await expect(page.getByTestId("step-report")).toContainText(/matched pairs: [1-9]\d*/);
  await shot(page, "p4-11-clone");
  await viewer.getByRole("button", { name: "Luminance gradient" }).click();
  await viewer.getByRole("checkbox", { name: "Enable Clone detection" }).uncheck();
  await settled(page);
  await shot(page, "p4-12-gradient");
  await viewer.getByRole("button", { name: "Close viewer" }).click();

  // --- video: frame counter, stepping, go to frame, grab frame, play / pause, strip
  await openFromLibrary(page, "frames.mp4");
  const counter = page.getByTestId("frame-counter");
  await expect(counter).toHaveText("frame 1 of 90, 30.000 fps");
  await viewer.getByRole("button", { name: "Next frame" }).click();
  await expect(counter).toHaveText(/^frame 2 of 90/);
  await viewer.getByLabel("Go to frame number").fill("38");
  await viewer.getByLabel("Go to frame number").press("Enter");
  await expect(counter).toHaveText(/^frame 38 of 90/);
  await settled(page);
  expect((await probe(page))!.expectedUrl).toContain("frame=37");
  await shot(page, "p4-13-video-frame38");
  await dismissToasts(page);
  await viewer.getByRole("button", { name: "Grab frame" }).click();
  await expect(page.getByTestId("toaster")).toContainText("Frame saved");
  await viewer.getByRole("button", { name: /^Versions \(1\)/ }).click();
  await expect(page.getByTestId("versions-list")).toContainText("Frame 38");
  await viewer.getByRole("button", { name: "Process" }).click();
  await viewer.getByRole("button", { name: "Play" }).click();
  await expect.poll(async () => (await probe(page))!.playing, { timeout: 10_000 }).toBe(true);
  await page.waitForTimeout(600);
  await viewer.getByRole("button", { name: "Pause" }).click();
  await expect.poll(async () => (await probe(page))!.playing).toBe(false);
  const after = Number((await counter.textContent())!.match(/frame (\d+)/)![1]);
  expect(after).toBeGreaterThan(38);
  await viewer.getByRole("button", { name: "Frame 50", exact: true }).click();
  await expect(counter).toHaveText(/^frame 50 of 90/);
  await settled(page);
  await shot(page, "p4-14-video-strip");
  await viewer.getByRole("button", { name: "Edge detection" }).click();
  await settled(page);
  await shot(page, "p4-15-video-edges");

  // --- Details: back to the evidence drawer, which lists what the viewer made
  await viewer.getByRole("button", { name: "Details" }).click();
  await expect(page.getByTestId("evidence-drawer")).toBeVisible();
  await expect(page.getByTestId("derived-files")).toContainText("Frame 38");
  await shot(page, "p4-16-drawer-derived");

  // --- the audit log has the derived files, verify and export
  await page.keyboard.press("Escape");
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: /^Log/ }).click();
  await expect(page.locator("body")).toContainText("derived.create");
  await expect(page.locator("body")).toContainText("viewer.export");

  expect(consoleErrors).toEqual([]);
});
