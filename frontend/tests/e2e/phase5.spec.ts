import { expect, test, type Page } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const e2e = path.resolve(__dirname, "..", "..", ".e2e", process.env.TRACE_E2E_SLOT ?? "");
const fixtures = path.join(e2e, "fixtures", "phase5");

async function shot(page: Page, name: string) {
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(e2e, "screens", `${name}.png`) });
}

const boxesOnCanvas = (page: Page) => page.evaluate(() => (window as unknown as { __viewer?: { boxes: number } }).__viewer?.boxes ?? 0);

async function go(page: Page, name: RegExp) {
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name }).click();
}

test("phase 5 click-through: OCR runs after import, English + Arabic search, entities, objects, viewer boxes", async ({ page }) => {
  test.setTimeout(300_000);
  const consoleErrors: string[] = [];
  page.on("console", (m) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && consoleErrors.push(m.text()));
  page.on("pageerror", (e) => consoleErrors.push(e.message));

  // --- case + fixtures; OCR and object detection start by themselves after analysis
  await page.goto("/cases");
  await page.getByRole("button", { name: "New project" }).click();
  await page.getByLabel("Project name *").fill("E2E Phase 5");
  await page.getByRole("button", { name: "Create and open" }).click();
  await expect(page).toHaveURL(/\/collect$/);
  const files = ["sign_en.png", "sign_ar.png", "poster_mixed.jpg", "notext.png", "sign_clip.mp4", "car.jpg", "cat.jpg"];
  await page.getByTestId("file-input").setInputFiles(files.map((f) => path.join(fixtures, f)));
  await expect(page.getByTestId("import-analysis")).toContainText("Metadata is ready", { timeout: 90_000 });

  // --- Texts: wait for the automatic OCR run
  await go(page, /^Text search/);
  await expect(page.getByTestId("ocr-scanbar")).toContainText("All 7 images and videos read for text", { timeout: 120_000 });
  await shot(page, "p5-01-texts-start");

  const search = page.getByTestId("text-search");
  const results = page.getByTestId("search-result");

  // English, prefix match, matching word boxes highlighted on the thumbnail
  await search.fill("harb");
  await expect(results).toHaveCount(1);
  await expect(results.first()).toContainText("sign_en.png");
  // "harb" matches the start of HARBOUR and of harbourgate in the web address
  await expect(results.first().locator("mark")).toHaveText(["HARBOUR", "harbourgate"]);
  await expect(results.first().locator('rect[data-hit="1"]')).toHaveCount(2);
  await shot(page, "p5-02-search-english");

  // Arabic, and the same word typed with ه instead of ة
  await search.fill("مدرسة");
  await expect(results).toHaveCount(1);
  await expect(results.first()).toContainText("sign_ar.png");
  await expect(results.first().locator("mark")).toHaveText(["مدرسة"]);
  await search.fill("مدرسه النور");
  await expect(results).toHaveCount(1);
  await expect(results.first()).toContainText("sign_ar.png");
  await shot(page, "p5-03-search-arabic");

  // a sign that only appears part-way through a video
  await search.fill("exit north");
  await expect(results).toHaveCount(1);
  await expect(results.first()).toContainText("sign_clip.mp4");
  await expect(results.first()).toContainText("frame 41");
  await shot(page, "p5-04-search-video");

  // nothing found
  await search.fill("zebra");
  await expect(page.getByTestId("search-results")).toContainText("Nothing found");

  // entities: phone numbers → click one to search for it
  const ents = page.getByTestId("entities");
  await ents.locator('button[title="Phone numbers"]').click();
  await ents.getByTestId("entity-item").filter({ hasText: "+44 20 7946 0958" }).click();
  await expect(search).toHaveValue('"+44 20 7946 0958"');
  await expect(results).toHaveCount(1);
  await ents.locator('button[title="Plate-like strings"]').click();
  await expect(ents).toContainText("KSA 4821");
  await expect(ents).toContainText("Indicator");
  await shot(page, "p5-05-entities");

  // languages
  await page.getByTestId("ocr-languages").click();
  await expect(page.getByText("Languages", { exact: true })).toBeVisible();
  await shot(page, "p5-06-languages");
  await page.getByRole("button", { name: "Cancel" }).click();

  // open an OCR hit in the viewer: the word boxes are drawn over the image
  await search.fill("market");
  await expect(results).toHaveCount(1);
  await expect(results.first()).toContainText("poster_mixed.jpg");
  await results.first().getByRole("button", { name: "Open in viewer" }).click();
  const viewer = page.getByTestId("viewer");
  await expect(viewer).toBeVisible();
  await expect(viewer.getByTestId("overlay-select")).toHaveValue("ocr");
  await expect.poll(() => boxesOnCanvas(page), { timeout: 15_000 }).toBeGreaterThan(3);
  await page.waitForTimeout(500);
  await shot(page, "p5-07-viewer-ocr-boxes");
  await viewer.getByRole("button", { name: "Close viewer" }).click();

  // --- Objects
  await go(page, /^Objects/);
  await expect(page.getByTestId("objects-scanbar")).toContainText("All 7 images and videos scanned for objects", { timeout: 120_000 });
  const labels = page.getByTestId("label-list");
  await expect(labels).toContainText("car");
  await expect(labels).toContainText("cat");
  await shot(page, "p5-08-objects-all");

  await labels.getByRole("button", { name: /^cat/ }).click();
  const cards = page.getByTestId("object-card");
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText("cat.jpg");
  await shot(page, "p5-09-objects-cat");

  await labels.getByRole("button", { name: /^car/ }).click();
  await expect(cards.filter({ hasText: "car.jpg" })).toHaveCount(1);
  await cards.filter({ hasText: "car.jpg" }).getByRole("button", { name: "Viewer", exact: true }).click();
  await expect(viewer).toBeVisible();
  await expect(viewer.getByTestId("overlay-select")).toHaveValue("objects");
  await expect.poll(() => boxesOnCanvas(page), { timeout: 15_000 }).toBeGreaterThan(0);
  await page.waitForTimeout(500);
  await shot(page, "p5-10-viewer-object-boxes");
  await viewer.getByRole("button", { name: "Close viewer" }).click();

  // similar scenes (indicator with its method)
  await cards.filter({ hasText: "car.jpg" }).getByTestId("similar-button").click();
  const sim = page.getByTestId("similar-panel");
  await expect(sim).toContainText("Indicator");
  await expect(sim.getByTestId("similar-item").first()).toBeVisible();
  await shot(page, "p5-11-similar");

  // confidence filter
  await page.getByRole("button", { name: /^All objects/ }).click();
  const before = await cards.count();
  await page.getByTestId("min-conf").fill("0.9");
  await expect(page.getByText("90%", { exact: true })).toBeVisible();
  await expect.poll(() => cards.count()).toBeLessThan(before);
  await shot(page, "p5-12-objects-90");

  // --- both scans are in the audit log
  await go(page, /^Activity log/);
  await expect(page.locator("body")).toContainText("ocr.run");
  await expect(page.locator("body")).toContainText("objects.run");

  expect(consoleErrors).toEqual([]);
});
