import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const e2e = path.resolve(__dirname, "..", "..", ".e2e", process.env.TRACE_E2E_SLOT ?? "");
const fixtures = path.join(e2e, "fixtures", "phase1");
const shot = async (page: Page, name: string) => {
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(e2e, "screens", `${name}.png`) });
};
test.use({ actionTimeout: 20_000 });

function listen(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("response", (r) => r.status() >= 400 && r.url().includes("/api/") && !(r.status() === 410 && r.url().includes("/thumb?case=")) && errors.push(`${r.status()} ${r.url()}`));
  return errors;
}
const nav = (page: Page, name: RegExp) => page.getByRole("navigation", { name: "Main" }).getByRole("link", { name }).click();

test("from a new project to a finished report", async ({ page }) => {
  test.setTimeout(240_000);
  const errors = listen(page);
  await page.context().route(/tile\.openstreetmap\.org|arcgisonline|openfreemap\.org/, (r) => r.abort());
  await page.goto("/cases");
  await page.getByRole("button", { name: "New project" }).click();
  await page.getByLabel("Project name *").fill("E2E Report");
  await page.getByRole("button", { name: "Create and open" }).click();
  await expect(page).toHaveURL(/\/collect$/);

  // --- nothing pinned yet
  await page.getByTestId("rail-pinned").click();
  const pinned = page.getByTestId("pinned");
  await expect(pinned).toContainText("Nothing pinned yet");
  await shot(page, "p10-01-pinned-empty");
  await pinned.getByRole("button", { name: "Close pinned" }).click();

  // --- import and analysis
  const names = ["gps_riyadh.jpg", "gps_lima.jpg", "near_dup_original.jpg", "video_a.mp4", "hum_50hz.wav"];
  await page.getByTestId("file-input").setInputFiles(names.map((n) => path.join(fixtures, n)));
  await expect(page.getByTestId("import-analysis")).toContainText("Metadata is ready", { timeout: 120_000 });
  await expect(page.getByTestId("rail-timeline")).toContainText(/\d/);

  // --- pin from the details, and a frame from the viewer
  await nav(page, /^Library/);
  await page.getByRole("button", { name: "List view" }).click();
  const list = page.getByTestId("library-list");
  const drawer = page.getByTestId("evidence-drawer");
  for (const n of ["gps_riyadh.jpg", "near_dup_original.jpg"]) {
    await list.getByText(n).click();
    await drawer.getByTestId("pin").click();
    await expect(drawer.getByTestId("pin")).toHaveText(/Unpin/);
    if (n === "gps_riyadh.jpg") await shot(page, "p10-02-drawer-pinned");
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
  }
  await list.getByText("video_a.mp4").click();
  await drawer.getByRole("button", { name: "Open in viewer" }).click();
  const viewer = page.getByTestId("viewer");
  await expect(viewer).toBeVisible();
  await viewer.getByTestId("pin").click();
  await expect(viewer.getByTestId("pin")).toHaveText(/Unpin/);
  await shot(page, "p10-03-viewer-pinned");
  await page.keyboard.press("Escape");
  await expect(viewer).toBeHidden();
  if (await drawer.isVisible()) await page.keyboard.press("Escape");

  // --- the list: section, order, notes
  await expect(page.getByTestId("rail-pinned")).toContainText("3");
  await page.getByTestId("rail-pinned").click();
  const items = pinned.getByTestId("pinned-item");
  await expect(items).toHaveCount(3);
  await pinned.getByRole("button", { name: "New section" }).click();
  await pinned.getByPlaceholder("Name of the section").fill("The street");
  await pinned.getByRole("button", { name: "Add", exact: true }).click();
  const section = pinned.getByTestId("pinned-section");
  await expect(section.getByLabel("Name of the section")).toHaveValue("The street");
  await items.filter({ hasText: "gps_riyadh" }).dragTo(section);
  await expect(section.getByTestId("pinned-item")).toContainText("gps_riyadh.jpg");
  await items.filter({ hasText: "gps_riyadh" }).getByRole("button", { name: /^More for/ }).click();
  await section.getByLabel("Note", { exact: true }).fill("The sign on the left names the street.");
  await section.getByLabel("Note", { exact: true }).blur();
  await section.getByRole("button", { name: "Write a text for the report" }).click();
  await section.getByLabel("Text of the section").fill("Where the first picture was taken.");
  await section.getByLabel("Text of the section").blur();
  await shot(page, "p10-04-pinned");

  // without dragging
  const video = items.filter({ hasText: "video_a" });
  await video.getByRole("button", { name: /^More for/ }).click();
  await video.getByRole("button", { name: /^Move .* down$/ }).click();
  await expect(section.getByTestId("pinned-item")).toHaveCount(2);
  await expect(section.getByTestId("pinned-item").first()).toContainText("video_a");

  // search and filter
  await pinned.getByLabel("Search pinned").fill("sign");
  await expect(items).toHaveCount(1);
  await pinned.getByLabel("Search pinned").fill("");
  await pinned.getByLabel("Show", { exact: true }).selectOption("video");
  await expect(items).toHaveCount(1);
  await pinned.getByLabel("Show", { exact: true }).selectOption("");

  // --- to the board
  const riyadh = items.filter({ hasText: "gps_riyadh" });
  if (!(await riyadh.getByRole("button", { name: "To board" }).isVisible())) await riyadh.getByRole("button", { name: /^More for/ }).click();
  await riyadh.getByRole("button", { name: "To board" }).click();
  await expect(page.getByText("Added to the board").first()).toBeVisible();
  // --- to the timeline
  await riyadh.getByRole("button", { name: "To timeline" }).click();
  const form = page.getByTestId("event-form");
  await expect(form).toBeVisible();
  await form.getByLabel("Event title").fill("Seen from the bridge");
  await shot(page, "p10-05-to-timeline");
  await form.getByRole("button", { name: "Add event" }).click();
  await expect(form).toBeHidden();
  await pinned.getByRole("button", { name: "Close pinned" }).click();
  await nav(page, /^Board/);
  await expect(page.getByTestId("board-card")).toHaveCount(1);
  await page.getByTestId("rail-timeline").click();
  await expect(page).toHaveURL(/\/timeline/);
  await expect(page.getByTestId("timeline-canvas")).toBeVisible();
  await shot(page, "p10-06-timeline");

  // --- the report
  await page.keyboard.press("Control+k");
  await page.getByPlaceholder("Search files, text, screens and actions…").fill("report");
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Make a report" });
  await dialog.getByLabel("Title").fill("The street with the sign");
  await dialog.getByLabel(/^What it is about/).fill("Where and when the first picture was taken.");
  await expect(dialog.getByRole("checkbox", { name: /3 pinned items/ })).toBeChecked();
  await expect(dialog.getByRole("checkbox", { name: /The board/ })).toBeEnabled();
  await expect(dialog.getByRole("checkbox", { name: /List of all files/ })).toBeChecked();
  await shot(page, "p10-07-report");
  await dialog.getByRole("button", { name: "Make the report" }).click();
  await dialog.getByRole("button", { name: "Hide" }).click(); // the work goes on, and its result is still there afterwards
  await page.getByTestId("toaster").getByRole("button", { name: "Open", exact: true }).click({ timeout: 90_000 });
  const ready = page.getByTestId("report-ready");
  await expect(ready).toBeVisible({ timeout: 90_000 });
  await shot(page, "p10-08-report-ready");
  const wait = page.waitForEvent("download");
  await ready.getByRole("link", { name: /^Save .*\.pdf$/ }).click();
  const pdf = path.join(e2e, "screens", "p10-report.pdf");
  await (await wait).saveAs(pdf);
  expect(fs.readFileSync(pdf).subarray(0, 5).toString()).toBe("%PDF-");
  await page.getByRole("button", { name: "Done" }).click();

  // --- the log is whole, with the pins and the report in it
  await nav(page, /^Activity log/);
  await page.getByRole("button", { name: "Check log" }).click();
  await expect(page.getByTestId("verify-result")).toContainText("Log unchanged");

  // --- narrow window: the list lies over the page
  await page.setViewportSize({ width: 1100, height: 760 });
  await page.getByTestId("rail-pinned").click();
  await shot(page, "p10-09-narrow");
  await page.keyboard.press("Escape");
  await expect(pinned).toBeHidden();
  expect(errors, errors.join("\n")).toEqual([]);
});

test("settings are kept and help fits the screen", async ({ page }) => {
  test.setTimeout(150_000);
  const errors = listen(page);
  await page.goto("/settings");
  const name = page.getByLabel("Your name");
  await expect(name).toBeVisible();
  await expect(page.getByTestId("tool-ffmpeg")).toContainText("FFmpeg");
  await shot(page, "p10-10-settings");
  const kept = () => page.waitForResponse((r) => r.url().endsWith("/api/system/settings") && r.request().method() === "PUT" && r.ok());
  let saved = kept();
  await name.fill("Rowan");
  await name.blur();
  await saved;
  saved = kept();
  await page.getByLabel(/^Timezone of new projects/).fill("Asia/Tokyo");
  await page.getByLabel(/^Timezone of new projects/).blur();
  await saved;
  saved = kept();
  await page.getByLabel(/^Mains hum/).selectOption("60");
  await saved;
  // a value that cannot be right stays, with the reason
  await page.getByLabel(/^At most/).fill("0");
  await page.getByLabel(/^At most/).blur();
  await expect(page.getByText("Enter a number from 1 to 500")).toBeVisible();
  await page.getByLabel(/^At most/).scrollIntoViewIfNeeded();
  await shot(page, "p10-11-settings-refused");
  await page.getByTestId("tool-ffmpeg").getByRole("button", { name: "Test" }).click();
  await expect(page.getByText("FFmpeg works")).toBeVisible();

  await page.reload();
  await expect(name).toHaveValue("Rowan");
  await expect(page.getByLabel(/^At most/)).not.toHaveValue("0");
  await page.goto("/cases");
  await page.getByRole("button", { name: "New project" }).click();
  await expect(page.getByLabel("Your name")).toHaveValue("Rowan");
  await expect(page.getByLabel(/^Timezone/)).toHaveValue("Asia/Tokyo");

  // --- missing helpers: a line on Home, never a wall
  const strip = page.getByTestId("setup-strip");
  const tools = (await (await page.request.get("/api/system/prereqs")).json()) as { all_ok: boolean };
  if (!tools.all_ok) {
    await strip.scrollIntoViewIfNeeded();
    await shot(page, "p10-12-setup-strip");
    await strip.getByRole("button", { name: "Set it up" }).click();
    await shot(page, "p10-13-setup");
    await page.getByRole("dialog", { name: "Set up Trace" }).getByRole("button", { name: "Done" }).click();
    await expect(strip).toBeHidden();
  }

  // --- help beside the screen, and it follows
  await nav(page, /^Audio/);
  await page.getByTestId("help-button").click();
  const help = page.getByTestId("help-panel");
  await expect(help.getByRole("heading", { level: 1 })).toHaveText("Audio");
  await shot(page, "p10-14-help-panel");
  await nav(page, /^Terrain/);
  await expect(help.getByRole("heading", { level: 1 })).toHaveText("Terrain");
  await help.getByRole("button", { name: "All help" }).click();
  await expect(page).toHaveURL(/\/help\?page=terrain/);
  await expect(help).toBeHidden();
  await shot(page, "p10-15-help");
  await page.getByLabel("Search the help").fill("shadow");
  await page.getByRole("navigation", { name: "Help pages" }).getByRole("button", { name: "Sun and shadow" }).click();
  await expect(page.getByTestId("help-text").getByRole("heading", { level: 1 })).toHaveText("Sun and shadow");
  await page.getByLabel("Search the help").fill("");
  await page.getByRole("button", { name: "What stays on your PC" }).click();
  await shot(page, "p10-16-help-privacy");
  expect(errors, errors.join("\n")).toEqual([]);
});
