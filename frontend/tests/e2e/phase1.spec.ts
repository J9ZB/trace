import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const e2e = path.resolve(__dirname, "..", "..", ".e2e", process.env.TRACE_E2E_SLOT ?? "");
const fixtures = path.join(e2e, "fixtures", "phase1");
async function shot(page: Page, name: string) {
  // lazy thumbnails: wait until every image inside the viewport has finished loading
  await page.waitForFunction(() =>
    [...document.images].filter((i) => { const r = i.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight && r.width > 0; }).every((i) => i.complete),
  );
  await page.screenshot({ path: path.join(e2e, "screens", `${name}.png`), fullPage: true });
}
const nav = (page: Page, name: string) => page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: new RegExp(`^${name}`) }).click();

test.describe.configure({ mode: "serial" });

test("phase 1 click-through: import → auto-analysis → library → drawer → analysis tabs", async ({ page }) => {
  test.setTimeout(180_000);
  const consoleErrors: string[] = [];
  page.on("console", (m) => m.type() === "error" && !/tile\.openstreetmap\.org|Failed to load resource/.test(m.text()) && consoleErrors.push(m.text()));
  page.on("pageerror", (e) => consoleErrors.push(e.message));

  // --- new case
  await page.goto("/cases");
  await page.getByRole("button", { name: "New project" }).click();
  await page.getByLabel("Project name *").fill("E2E Phase 1");
  await page.getByLabel(/^Timezone/).fill("Asia/Riyadh");
  await page.getByRole("button", { name: "Create and open" }).click();
  await expect(page).toHaveURL(/\/collect$/);

  // --- import the phase-1 fixtures; analysis starts automatically
  const files = fs.readdirSync(fixtures).filter((f) => f !== "manifest.json").map((f) => path.join(fixtures, f));
  expect(files.length).toBe(20);
  await page.getByTestId("file-input").setInputFiles(files);
  await expect(page.getByTestId("import-report")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("import-analysis")).toBeVisible();
  await expect(page.getByTestId("import-analysis")).toContainText("Metadata is ready", { timeout: 120_000 });
  await expect(page.getByTestId("analysis-status")).toContainText("Analysis up to date");
  await expect(page.getByTestId("analysis-status")).toContainText("20/20");
  await shot(page, "p1-01-import-analysed");

  // --- library grid
  await page.getByTestId("import-analysis").getByRole("link", { name: "Open Library" }).click();
  await expect(page).toHaveURL(/\/library$/);
  const grid = page.getByTestId("library-grid");
  await expect(grid).toBeVisible();
  await expect(grid.locator(":scope > div")).toHaveCount(20); // one card per item (cards hold an open + a "View" button)
  await expect(grid.locator("img").first()).toBeVisible();
  await shot(page, "p1-02-library-grid");

  // filters: has GPS → 3 images + video_a + video_a_small
  await page.getByRole("main").getByLabel("Location").selectOption("true");
  await expect(page.getByText(/items? \(filtered\)/)).toBeVisible();
  const gpsCount = await grid.locator(":scope > div").count();
  expect(gpsCount).toBeGreaterThanOrEqual(4);
  await page.getByRole("main").getByLabel("Location").selectOption("");
  // camera make is searchable: 3 GPS images + exif_no_offset + 2 thumbnail fixtures carry EXIF "TraceCam"
  await page.getByPlaceholder(/Search name/).fill("TraceCam");
  await expect(grid.locator(":scope > div")).toHaveCount(6);
  await page.getByPlaceholder(/Search name/).fill("gps_");
  await expect(grid.locator(":scope > div")).toHaveCount(3);
  await page.getByPlaceholder(/Search name/).fill("");
  await expect(grid.locator(":scope > div")).toHaveCount(20); // one card per item (cards hold an open + a "View" button)

  // list view with sort by capture time
  await page.getByRole("button", { name: "List view" }).click();
  await page.getByLabel("Sort by").selectOption("captured");
  const list = page.getByTestId("library-list");
  await expect(list.locator("tbody tr")).toHaveCount(20);
  await shot(page, "p1-03-library-list");

  // --- drawer on a GPS image
  await list.getByText("gps_riyadh.jpg").click();
  const drawer = page.getByTestId("evidence-drawer");
  await expect(drawer).toBeVisible();
  await expect(drawer).toContainText("24.7136");
  await expect(drawer).toContainText("TraceCam");
  await shot(page, "p1-04-drawer-overview");
  await drawer.getByRole("tab", { name: "All metadata" }).click();
  await expect(drawer).toContainText("DateTimeOriginal");
  await shot(page, "p1-05-drawer-exiftool");
  await drawer.getByRole("tab", { name: "Hashes" }).click();
  await expect(drawer).toContainText("SHA-256");
  await drawer.getByRole("tab", { name: /History/ }).click();
  await expect(drawer).toContainText("evidence.import");
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();

  // drawer on a video → ffprobe tab
  await list.getByText("video_b.mp4").click();
  await drawer.getByRole("tab", { name: "Video and sound" }).click();
  await expect(drawer).toContainText("h264");
  await shot(page, "p1-06-drawer-ffprobe");
  await page.keyboard.press("Escape");

  // --- analysis dashboard
  await nav(page, "Metadata");
  await expect(page).toHaveURL(/\/analysis$/);
  const tiles = page.getByTestId("stat-tiles");
  await expect(tiles).toContainText("Images");
  await expect(tiles).toContainText("Duplicate groups");
  const clusters = page.getByTestId("dup-clusters");
  await expect(clusters).toBeVisible();
  await expect(clusters).toContainText("near_dup_original.jpg");
  await expect(clusters).toContainText("near_dup_resized_q60.jpg");
  await expect(clusters).toContainText("same_pixels_1.png");
  await expect(clusters).toContainText("video_a_small.mp4");
  await expect(clusters).not.toContainText("distinct_70.jpg");
  await shot(page, "p1-07-analysis-duplicates");
  await clusters.locator("> div").last().scrollIntoViewIfNeeded();
  await shot(page, "p1-07b-analysis-duplicates-lower");
  // identical-pixel pair is reported once, not again as a perceptual cluster
  await expect(clusters.getByText("same_pixels_2.png")).toHaveCount(1);

  // threshold 0 → stricter (near-dup resized/crop drop out of the perceptual cluster)
  const slider = page.getByLabel("Allowed difference");
  await slider.fill("0");
  await expect(page.getByText("0 bits", { exact: true })).toBeVisible();
  await expect(clusters).not.toContainText("near_dup_crop_q70.jpg");
  await shot(page, "p1-08-duplicates-threshold-0");
  await slider.fill("8");

  // image stats
  await page.getByRole("tab", { name: "Images" }).click();
  const imgs = page.getByTestId("image-stats");
  await expect(imgs).toBeVisible();
  await expect(imgs).toContainText("stripped_q75.jpg");
  await expect(imgs.locator("tbody tr", { hasText: "thumb_mismatch.jpg" })).toContainText("yes");
  await shot(page, "p1-09-image-stats");
  const [csv] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "CSV", exact: true }).click()]);
  expect(csv.suggestedFilename()).toMatch(/\.csv$/);

  // video stats
  await page.getByRole("tab", { name: "Videos" }).click();
  const vids = page.getByTestId("video-stats");
  await expect(vids.locator("tbody tr")).toHaveCount(3);
  await expect(vids).toContainText("h264");
  await shot(page, "p1-10-video-stats");

  // GPS
  await page.getByRole("tab", { name: "Locations" }).click();
  await expect(page.getByTestId("gps-map").locator("canvas")).toBeVisible();
  const gpsTable = page.getByTestId("gps-table");
  await expect(gpsTable).toContainText("gps_lima.jpg");
  await expect(gpsTable).toContainText("-12.0464");
  await page.waitForTimeout(1500); // let tiles (if online) render for the screenshot
  await shot(page, "p1-11-gps");

  // summary.md
  await page.getByRole("button", { name: "Open summary" }).click();
  await expect(page.getByTestId("summary-md")).toContainText("Duplicate");
  await shot(page, "p1-12-summary");
  await page.keyboard.press("Escape");

  // re-analyse all → still up to date afterwards
  await page.getByRole("button", { name: "Re-analyse all" }).click();
  await expect(page.getByTestId("analysis-status")).toContainText("Analysis up to date", { timeout: 120_000 });
  await expect(page.getByRole("button", { name: "Analyse now" })).toBeDisabled();

  expect(consoleErrors).toEqual([]);
});
