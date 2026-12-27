import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const e2e = path.resolve(__dirname, "..", "..", ".e2e", process.env.TRACE_E2E_SLOT ?? "");
const photo = path.join(e2e, "fixtures", "phase9p", "shadow.jpg");
const shot = async (page: Page, name: string) => {
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(e2e, "screens", `${name}.png`) });
};

test.use({ actionTimeout: 20_000 });

async function prepare(page: Page, name: string): Promise<string[]> {
  const errors: string[] = [];
  page.on("console", (m) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("response", (r) => r.status() >= 400 && r.url().includes("/api/") && !(r.status() === 410 && r.url().includes("/thumb?case=")) && errors.push(`${r.status()} ${r.url()}`));
  // no internet in tests: every map picture is a plain field
  const b64 = await page.evaluate(() => { const c = document.createElement("canvas"); c.width = c.height = 256; const g = c.getContext("2d")!; g.fillStyle = "#7d8468"; g.fillRect(0, 0, 256, 256); g.fillStyle = "#8f9478"; g.fillRect(30, 40, 90, 70); g.fillStyle = "#6a7059"; g.fillRect(150, 120, 80, 100); return c.toDataURL("image/png").split(",")[1]; });
  const cors = { "access-control-allow-origin": "*" };
  await page.context().route(/tile\.openstreetmap\.org|World_Imagery/, (r) => r.fulfill({ contentType: "image/png", body: Buffer.from(b64, "base64"), headers: cors }));
  await page.context().route(/World_Boundaries_and_Places|openfreemap\.org/, (r) => r.fulfill({ contentType: "image/png", body: Buffer.from(CLEAR, "base64"), headers: cors }));
  await page.goto("/cases");
  await page.getByRole("button", { name: "New project" }).click();
  await page.getByLabel("Project name *").fill(name);
  await page.getByRole("button", { name: "Create and open" }).click();
  await expect(page).toHaveURL(/\/collect$/);
  return errors;
}
const nav = (page: Page, name: RegExp) => page.getByRole("navigation", { name: "Main" }).getByRole("link", { name }).click();
/** foot, top, end of the shadow and the horizon, from scripts/make_fixtures.py */
const POINTS = [[0.348245, 0.66254], [0.342632, 0.317114], [0.567546, 0.581161], [0.05, 0.356751], [0.95, 0.356751]];
/** one see-through pixel */
const CLEAR = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNgAAIAAAUAAen63NgAAAAASUVORK5CYII=";
const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

test("the time and the place come back out of a photo of a shadow", async ({ page }) => {
  test.setTimeout(180_000);
  const errors = await prepare(page, "E2E Sun");
  await nav(page, /^Sun/);
  await expect(page.getByTestId("sun-map")).toHaveAttribute("data-ready", "1", { timeout: 20_000 });
  await expect(page.getByTestId("sun-result")).toContainText("Choose the place");
  await shot(page, "p9p-01-empty");

  // --- where is the sun
  await page.getByLabel("Place", { exact: true }).fill("30.0444, 31.2357");
  await page.getByLabel("Place", { exact: true }).press("Enter");
  await expect(page.getByLabel("Timezone there")).toHaveValue("Africa/Cairo");
  await page.getByLabel("Date", { exact: true }).fill("2025-03-20");
  await page.getByLabel("Time", { exact: true }).fill("08:30");
  await expect(page.getByTestId("sun-answer")).toHaveText("31.3° high");
  await expect(page.getByTestId("sun-result")).toContainText("110.6°");
  await expect(page.getByTestId("sundial")).toBeVisible();
  await shot(page, "p9p-02-sun");
  const slider = page.getByTestId("day-chart");
  await slider.focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByLabel("Time", { exact: true })).not.toHaveValue("08:30");

  // --- drawn on the map
  await page.getByRole("radio", { name: /What time was it/ }).click();
  await page.getByRole("button", { name: "Draw the shadow on the satellite map" }).click();
  const area = (await page.getByTestId("sun-map").boundingBox())!;
  await page.mouse.click(area.x + area.width / 2, area.y + area.height / 2);
  await page.mouse.move(area.x + area.width / 2 - 90, area.y + area.height / 2 - 20, { steps: 3 });
  await shot(page, "p9p-03-drawing");
  await page.mouse.click(area.x + area.width / 2 - 90, area.y + area.height / 2 - 20);
  await expect(page.getByLabel("Shadow points to (°)")).toHaveValue(/^2[789]\d\.\d$/);
  await expect(page.getByLabel("Shadow length")).not.toHaveValue("");
  await page.getByLabel("Shadow points to (°)").fill("");

  // --- from two lengths
  await page.getByLabel("Object height").fill("1.8");
  await page.getByLabel("Shadow length").fill("2.955");
  await expect(page.getByTestId("sun-answer")).toContainText(" or ");
  await shot(page, "p9p-04-lengths");
  await page.getByLabel("Shadow points to (°)").fill("290.6");
  await expect(page.getByTestId("sun-answer")).toHaveText(/^08:(29|30|31)$/);

  // --- marked on the photo
  await page.getByRole("radio", { name: "On a photo" }).click();
  await page.locator("body").evaluate(async (body, b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], "shadow.jpg", { type: "image/jpeg" }));
    body.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
  }, fs.readFileSync(photo).toString("base64"));
  // the viewer opens with it, and leads back here
  await page.getByRole("button", { name: "Sun", exact: true }).click({ timeout: 30_000 });
  const marks = page.getByTestId("photo-marks");
  await expect(marks).toBeVisible();
  await expect(page.getByLabel("View angle, side to side (°)")).toHaveValue(/^65\.\d/);
  const box = (await marks.boundingBox())!;
  const mark = async (x: number, y: number) => page.mouse.click(box.x + x * box.width, box.y + y * box.height);
  for (const [x, y] of POINTS) await mark(x, y);
  await expect(page.getByTestId("photo-measured")).toContainText(/Sun 3[01]\.\d° high/);
  await page.getByLabel("Camera looked towards (°)").fill("250");
  await page.mouse.move(box.x + POINTS[0][0] * box.width, box.y + POINTS[0][1] * box.height);
  await shot(page, "p9p-05-marks");
  await page.getByRole("button", { name: "Done" }).click();
  const found = page.getByTestId("sun-answer");
  await expect(found).toHaveText(/^\d\d:\d\d$/);
  // marked on a small screen picture, one pixel there is more than one of the photo
  expect(Math.abs(minutes(await found.innerText()) - 510)).toBeLessThanOrEqual(4);
  await shot(page, "p9p-06-time");
  await page.getByLabel("Name of this check").fill("The post");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByTestId("sun-saved")).toContainText("The post");

  // --- the day is not known
  await page.getByLabel("The day is not known").check();
  await expect(page.getByTestId("sun-calendar")).toBeVisible();
  await expect(found).toContainText("days possible");
  await page.getByText("Show the days as a list").click();
  await shot(page, "p9p-07-year");

  // --- which places
  await page.getByRole("radio", { name: /Where could it be/ }).click();
  await page.getByLabel("Date", { exact: true }).fill("2025-03-20");
  await page.getByLabel("Time", { exact: true }).fill("08:30");
  await expect(found).toHaveText("Inside the red");
  await expect(page.getByTestId("place-fits")).toContainText("fits.");
  await shot(page, "p9p-08-places");
  const chart = page.locator(".maplibregl-canvas");
  await chart.hover();
  for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, -400); await page.waitForTimeout(200); }
  await page.waitForTimeout(800);
  await shot(page, "p9p-09-places-close");

  // --- a saved check comes back, also after a reload
  await page.reload();
  await page.getByTestId("sun-saved").getByRole("button", { name: /The post/ }).first().click();
  await expect(found).toHaveText(/^08:\d\d$/);
  await page.getByRole("button", { name: "Use as a clue in an exercise" }).click();
  await expect(page.getByText("There is no exercise with a question yet", { exact: false })).toBeVisible();
  await page.getByRole("link", { name: "Open Practice" }).click();
  await expect(page).toHaveURL(/practice/);
  expect(errors).toEqual([]);
});

test("an exercise goes from new to its write-up and survives a reload", async ({ page }) => {
  test.setTimeout(180_000);
  const errors = await prepare(page, "E2E Practice");
  await nav(page, /^Practice/);
  await expect(page.getByRole("heading", { name: "Can you solve it?" })).toBeVisible();
  await shot(page, "p9p-10-empty");
  await page.getByLabel(/Exercise number/).fill("7");
  await page.getByRole("button", { name: "Start" }).click();
  await expect(page.getByRole("heading", { name: "OSINT exercise 007" })).toBeVisible();
  await expect(page.getByTestId("exercise")).toContainText("By Sofia Santos");
  await shot(page, "p9p-11-new");
  await page.getByRole("button", { name: "Where was this taken?" }).click();
  await page.getByRole("button", { name: "Add question" }).click();
  await expect(page.getByTestId("question")).toHaveText("Where was this taken?");
  await page.getByTestId("exercise-input").setInputFiles(photo);
  await expect(page.getByTestId("exercise-file")).toHaveCount(1, { timeout: 30_000 });
  await expect(page).toHaveURL(/practice/); // it stays with the exercise instead of opening

  // --- a clue on a part of the picture
  await page.getByRole("button", { name: "Add clue" }).click();
  await page.getByLabel("What do you see?").fill("A dark post on sand");
  await page.getByLabel("What does it tell you?").fill("Its shadow gives the height of the sun");
  await page.getByRole("button", { name: "Mark the part" }).click();
  await page.getByTestId("pick-photo").first().click();
  await expect(page.getByTestId("crop-box")).toBeVisible();
  const crop = (await page.getByTestId("crop-box").boundingBox())!;
  await page.mouse.move(crop.x + crop.width * 0.1, crop.y + crop.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(crop.x + crop.width * 0.6, crop.y + crop.height * 0.95, { steps: 4 });
  await page.mouse.up();
  await page.getByRole("button", { name: "Use this part" }).click();
  await page.getByLabel("Source").fill("https://example.org/posts");
  await page.getByRole("radio", { name: "Very sure" }).first().click();
  await shot(page, "p9p-12-clue");
  await page.getByRole("button", { name: "Save clue" }).click();
  await expect(page.getByTestId("clue")).toContainText("A dark post on sand");

  // --- ideas
  for (const t of ["Cairo", "Tunis"]) {
    await page.getByLabel("New idea").fill(t);
    await page.getByLabel("New idea").press("Enter");
    await expect(page.getByTestId("idea").filter({ hasText: t })).toBeVisible();
  }
  const cairo = page.getByTestId("idea").filter({ hasText: "Cairo" });
  const tunis = page.getByTestId("idea").filter({ hasText: "Tunis" });
  await cairo.getByLabel(/^For: add/).fill("The sun height fits");
  await cairo.getByLabel(/^For: add/).press("Enter");
  await expect(cairo).toContainText("The sun height fits");
  await tunis.getByRole("combobox").selectOption("rejected");
  await tunis.getByLabel("Why can it not be this?").fill("The sun was lower there");
  await tunis.getByRole("button", { name: "Rule it out" }).click();
  await expect(tunis).toContainText("Ruled out: The sun was lower there");

  // --- a hint and an answer, by a click and by typing
  await page.getByLabel("What the hint told you").fill("It is in Africa");
  await page.getByRole("button", { name: "Note it" }).click();
  await expect(page.getByTestId("answer")).toContainText("It is in Africa");
  await expect(page.getByTestId("place-map")).toHaveAttribute("data-ready", "1", { timeout: 20_000 });
  await page.getByTestId("place-map").click({ position: { x: 120, y: 120 } });
  await expect(page.getByLabel("Answer", { exact: true })).not.toHaveValue("");
  await page.getByLabel("Answer", { exact: true }).fill("30.0500, 31.2400");
  await page.getByLabel("Answer", { exact: true }).press("Enter");
  await page.getByTestId("answer").getByRole("radio", { name: "Fairly sure" }).click();
  await expect(page.getByTestId("answer").getByRole("radio", { name: "Fairly sure" })).toHaveAttribute("aria-checked", "true");
  await shot(page, "p9p-13-ideas");
  await page.reload();
  await expect(page.getByLabel("Answer", { exact: true })).toHaveValue("30.050000, 31.240000");
  await expect(page.getByTestId("clue")).toHaveCount(1);
  await expect(page.getByTestId("idea")).toHaveCount(2);
  await page.getByRole("button", { name: "Lock my answer" }).click();
  await page.getByRole("button", { name: /Press again/ }).click();
  await expect(page.getByTestId("answer")).toContainText("Locked");
  await page.getByLabel("What it really is").fill("30.0444, 31.2357");
  await page.getByLabel(/What do you take from it/).fill("Check the sun first.");
  await page.getByRole("button", { name: "Compare" }).click();
  await expect(page.getByTestId("result")).toContainText(/7\d\d m away/);
  await shot(page, "p9p-14-result");

  // --- a second question: a name, judged by yourself
  await page.getByRole("button", { name: "Another question" }).click();
  await page.getByRole("button", { name: "What or who is this?" }).click();
  await page.getByRole("button", { name: "Add question" }).click();
  await page.getByLabel("Answer", { exact: true }).fill("A gate post");
  await page.getByLabel("Answer", { exact: true }).press("Enter");
  await page.getByRole("button", { name: "Lock my answer" }).click();
  await page.getByRole("button", { name: /Press again/ }).click();
  await page.getByLabel("What it really is").fill("A mooring post");
  await page.getByRole("radio", { name: "Partly right" }).click();
  await page.getByRole("button", { name: "Compare" }).click();
  await expect(page.getByTestId("result")).toContainText("Partly right");

  // --- the write-up
  await page.getByRole("button", { name: "Write-up" }).click();
  await page.getByRole("button", { name: "Make the write-up" }).click();
  const files = page.getByTestId("writeup-files").getByRole("link");
  await expect(files).toHaveCount(2, { timeout: 60_000 });
  await shot(page, "p9p-15-writeup");
  for (let i = 0; i < 2; i++) {
    const [d] = await Promise.all([page.waitForEvent("download"), files.nth(i).click()]);
    const to = path.join(e2e, "screens", `p9p-writeup${path.extname(d.suggestedFilename())}`);
    await d.saveAs(to);
    expect(fs.statSync(to).size).toBeGreaterThan(500);
  }
  expect(fs.readFileSync(path.join(e2e, "screens", "p9p-writeup.md"), "utf8")).toContain("A dark post on sand");
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(page.getByTestId("result")).toBeVisible();
  await page.getByRole("button", { name: "All exercises" }).click();
  await expect(page.getByTestId("exercise-row")).toContainText("Checked");
  await expect(page.getByTestId("progress")).toContainText("Place");
  await shot(page, "p9p-16-list");

  // --- a length with its time gives a speed on the map
  await nav(page, /^Landmark/);
  await expect(page.getByTestId("landmark-map")).toHaveAttribute("data-ready", "1", { timeout: 20_000 });
  await page.keyboard.press("m");
  const map = (await page.getByTestId("landmark-map").boundingBox())!;
  await page.mouse.click(map.x + map.width * 0.6, map.y + map.height * 0.5);
  await page.mouse.click(map.x + map.width * 0.7, map.y + map.height * 0.5);
  await page.keyboard.press("Enter");
  await page.getByLabel("Hours", { exact: true }).fill("10");
  await page.getByLabel("Hours", { exact: true }).press("Enter");
  await expect(page.getByTestId("speed")).toContainText("km/h");
  await shot(page, "p9p-17-speed");
  expect(errors).toEqual([]);
});
