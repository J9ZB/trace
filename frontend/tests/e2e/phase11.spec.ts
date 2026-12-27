import { expect, test, type Page } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const e2e = path.resolve(__dirname, "..", "..", ".e2e", process.env.TRACE_E2E_SLOT ?? "");
const file = (n: string) => path.join(e2e, "fixtures", "phase11", n);
const shot = async (page: Page, name: string) => {
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(e2e, "screens", `${name}.png`) });
};
test.use({ actionTimeout: 20_000 });

function listen(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => m.type() === "error" && !/Failed to load resource|AJAXError: Failed to fetch/.test(m.text()) && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("response", (r) => r.status() >= 400 && r.url().includes("/api/") && !(r.status() === 410 && r.url().includes("/thumb?case=")) && errors.push(`${r.status()} ${r.url()}`));
  return errors;
}
const nav = (page: Page, name: RegExp) => page.getByRole("navigation", { name: "Main" }).getByRole("link", { name }).click();
/** the map pictures come from the internet, which a test must not need */
const offline = (page: Page) => page.context().route(/tile\.openstreetmap\.org|arcgisonline|openfreemap\.org/, (r) => r.abort());

async function project(page: Page, name: string) {
  await page.goto("/cases");
  await page.getByRole("button", { name: "New project" }).click();
  await page.getByLabel("Project name *").fill(name);
  await page.getByRole("button", { name: "Create and open" }).click();
  await expect(page).toHaveURL(/\/collect$/);
}

test("what a file says about itself, and wide pictures", async ({ page }) => {
  test.setTimeout(240_000);
  const errors = listen(page);
  await offline(page);
  await project(page, "E2E Marks");
  await page.getByTestId("file-input").setInputFiles(["turn_1.jpg", "turn_2.jpg", "turn_3.jpg", "pan.mp4", "with_zip.jpg", "made_by_ai.png"].map(file));
  await expect(page.getByTestId("import-analysis")).toContainText("Metadata is ready", { timeout: 120_000 });
  await nav(page, /^Library/);
  await page.getByRole("button", { name: "List view" }).click();
  const list = page.getByTestId("library-list");
  const drawer = page.getByTestId("evidence-drawer");
  const marks = drawer.getByTestId("file-marks");

  await list.getByText("made_by_ai.png").click();
  await expect(marks).toContainText(/AI/);
  await shot(page, "p11-01-ai");
  await page.keyboard.press("Escape");
  await list.getByText("with_zip.jpg").click();
  await expect(marks).toContainText(/zip/i);
  await marks.getByRole("button", { name: /Extract/ }).click();
  await expect(list).toContainText(/\.zip/);
  await expect(drawer.getByRole("heading", { level: 2 })).toHaveText(/\.zip$/); // the new item opens
  await shot(page, "p11-02-zip");
  await page.keyboard.press("Escape");

  // --- a slow answer leaves alone what was opened meanwhile
  await page.route("**/take-out", async (r) => { await new Promise((ok) => setTimeout(ok, 3000)); await r.continue(); });
  await list.getByText("with_zip.jpg").click();
  await marks.getByRole("button", { name: /Extract/ }).click();
  await page.keyboard.press("Escape");
  await list.getByText("turn_2.jpg").click();
  await expect(page.getByText("It is already in the Library")).toBeVisible();
  await expect(drawer.getByRole("heading", { level: 2 })).toHaveText("turn_2.jpg");
  await page.unroute("**/take-out");
  await page.keyboard.press("Escape");

  // --- three photos
  await list.getByText("turn_1.jpg").click();
  await drawer.locator("textarea").fill("Shop sign: +974 4412 3456, www.shop.qa, 25.00 QR");
  await drawer.getByRole("button", { name: "Save note" }).click();
  await drawer.getByRole("button", { name: "Wide picture" }).click();
  const dialog = page.getByRole("dialog", { name: "Make a wide picture" });
  await expect(dialog.getByRole("button", { name: "Make wide picture" })).toBeDisabled();
  for (const n of ["turn_2.jpg", "turn_3.jpg"]) {
    await dialog.getByRole("button", { name: "Add a picture" }).click();
    await page.getByTestId("pick-photo").filter({ hasText: n }).click();
    await expect(dialog.getByTestId("wide-pictures")).toContainText(n);
  }
  await shot(page, "p11-03-wide-dialog");
  await dialog.getByRole("button", { name: "Make wide picture" }).click();
  const viewer = page.getByTestId("viewer");
  await expect(viewer).toBeVisible({ timeout: 60_000 });
  await expect(viewer.getByText(/^(Opening|Processing)…$/)).toHaveCount(0);
  await expect(viewer.getByText("0 × 0 px")).toHaveCount(0);
  await shot(page, "p11-04-wide-picture");
  await page.keyboard.press("Escape");
  if (await drawer.isVisible()) await page.keyboard.press("Escape");

  // --- a video
  await list.getByText("pan.mp4", { exact: true }).click();
  await drawer.getByRole("button", { name: "Wide picture" }).click();
  await dialog.getByLabel("From second").fill("9");
  await expect(dialog.getByRole("button", { name: "Make wide picture" })).toBeDisabled();
  await dialog.getByLabel("From second").fill("0.5");
  await shot(page, "p11-05-wide-video");
  await dialog.getByRole("button", { name: "Make wide picture" }).click();
  await expect(viewer).toBeVisible({ timeout: 60_000 });
  await expect(viewer.getByText(/^(Opening|Processing)…$/)).toHaveCount(0);
  await expect(viewer.getByText("0 × 0 px")).toHaveCount(0);
  await shot(page, "p11-06-wide-from-video");
  await page.keyboard.press("Escape");
  if (await drawer.isVisible()) await page.keyboard.press("Escape");

  // --- the note became clues
  await nav(page, /^Find location/);
  const found = page.getByTestId("found-clues");
  await expect(found.getByRole("listitem")).toHaveCount(3);
  await shot(page, "p11-07-found");
  while (await found.isVisible()) await found.getByRole("button", { name: /^Use/ }).first().click();
  const clues = page.getByTestId("clues");
  await expect(clues.getByRole("listitem")).toHaveCount(3);
  for (const b of await clues.getByRole("button", { name: /: maybe$/ }).all()) await expect(b).toBeVisible();
  while (await clues.getByRole("button", { name: /: maybe$/ }).count()) await clues.getByRole("button", { name: /: maybe$/ }).first().click();
  await expect(page.getByTestId("where-count")).toContainText("Qatar");
  await expect(page.getByTestId("where-world").locator("circle")).toHaveCount(1);
  await shot(page, "p11-08-found-used");
  expect(errors).toEqual([]);
});

test("from what you see to the country, the spot and the day", async ({ page }) => {
  test.setTimeout(240_000);
  const errors = listen(page);
  await offline(page);
  await page.goto("/where");
  const panel = page.getByTestId("where-panel");
  await expect(page.getByTestId("where-world")).toBeVisible();
  await shot(page, "p11-10-country-empty");

  // --- which country
  await panel.getByRole("button", { name: "Right", exact: true }).click();
  await panel.getByRole("button", { name: "Socket type G" }).click();
  const letters = page.getByTestId("pick-script");
  await letters.getByRole("combobox").fill("arab");
  await letters.getByRole("option", { name: "Arabic", exact: true }).click();
  await page.keyboard.press("Escape");
  await shot(page, "p11-11-country-some");
  await panel.getByLabel("Web address").fill("https://www.shop.qa/en");
  await panel.getByLabel("Web address").press("Enter");
  await expect(page.getByTestId("where-count")).toContainText("Qatar");
  await page.getByTestId("where-rank").getByRole("button", { name: /Qatar/ }).click();
  await expect(page.getByTestId("where-card")).toBeVisible();
  await shot(page, "p11-12-country-one");
  await panel.getByRole("button", { name: ".qa: sure" }).click();
  await expect(page.getByTestId("where-rank").getByRole("listitem").nth(5)).toBeVisible(); // other countries are possible again
  await shot(page, "p11-13-country-maybe");
  await panel.getByRole("button", { name: "Use as a clue in an exercise" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await shot(page, "p11-14-clue");
  await page.keyboard.press("Escape");

  // --- what stands together
  await panel.getByRole("radio", { name: /Nearby places/ }).click();
  const map = page.getByTestId("where-map");
  await expect(map).toHaveAttribute("data-ready", "1", { timeout: 20_000 });
  await panel.getByLabel("Move the map to").fill("25.2925, 51.5380");
  await panel.getByLabel("Move the map to").press("Enter");
  await panel.getByLabel("Type of place 1").selectOption({ label: "Mosque" });
  await panel.getByLabel("Type of place 2").selectOption({ label: "Football pitch" });
  await panel.getByLabel("Metres to place 2").fill("100");
  await expect(page.getByTestId("near-area")).toContainText("km²");
  await panel.getByRole("button", { name: "Search this area" }).click();
  await expect(page.getByTestId("near-count")).toHaveText("1 place");
  await expect(page.getByTestId("near-list")).toContainText("First Mosque");
  await shot(page, "p11-15-near");
  await page.getByTestId("near-list").getByText("First Mosque").click();
  await shot(page, "p11-16-near-one");

  // --- what the sky was like
  await panel.getByRole("radio", { name: /Past weather/ }).click();
  await expect(map).toHaveAttribute("data-ready", "1", { timeout: 20_000 });
  await panel.getByLabel("Place").fill("25.3, 51.5");
  await panel.getByLabel("Place").press("Enter");
  await expect(page.getByTestId("sky-place")).toContainText("25.3");
  await panel.getByLabel("Day", { exact: true }).fill("2024-05-10");
  await panel.getByRole("button", { name: "Show the sky" }).click();
  await expect(page.getByTestId("weather-summary")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("sky-status")).toContainText("Satellite picture");
  await shot(page, "p11-17-sky");
  await panel.getByLabel("First day").fill("2024-03-01");
  await panel.getByLabel("Last day").fill("2024-05-31");
  await panel.getByLabel("Sky", { exact: true }).selectOption("cloudy");
  await panel.getByRole("button", { name: "Find the days" }).click();
  await expect(page.getByTestId("days-count")).toContainText("3 days possible");
  await page.getByTestId("days-count").scrollIntoViewIfNeeded();
  await shot(page, "p11-18-days");

  // the smallest window, and the help page
  await page.setViewportSize({ width: 1100, height: 700 });
  await shot(page, "p11-19-small");
  expect(errors).toEqual([]);
});
