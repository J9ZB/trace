import { expect, test, type Page } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const e2e = path.resolve(__dirname, "..", "..", ".e2e", process.env.TRACE_E2E_SLOT ?? "");
const photo = path.join(e2e, "fixtures", "phase8", "skyline.jpg");
const shot = async (page: Page, name: string, fullPage = false) => {
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(e2e, "screens", `${name}.png`), fullPage });
};
const tab = (page: Page, name: string) => page.getByRole("tablist", { name: "Terrain views" }).getByRole("tab", { name }).click();
/** How many different colours the 3D picture has, to be sure it is not blank. */
const colours = async (page: Page) => {
  const png = await page.getByTestId("terrain-3d").locator("canvas").screenshot();
  return page.evaluate(async (b64) => {
    const im = new Image();
    im.src = `data:image/png;base64,${b64}`;
    await im.decode();
    const c = document.createElement("canvas");
    [c.width, c.height] = [im.width, im.height];
    const g = c.getContext("2d")!;
    g.drawImage(im, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    const seen = new Set<number>();
    for (let i = 0; i < d.length; i += 4) seen.add((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]);
    return seen.size;
  }, png.toString("base64"));
};

test.use({ actionTimeout: 20_000 });

test("phase 8 click-through: viewpoints, horizon, map, 3D, skyline comparison, export", async ({ page }) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  page.on("console", (m) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("response", (r) => r.status() >= 400 && r.url().includes("/api/") && !(r.status() === 410 && r.url().includes("/thumb?case=")) && errors.push(`${r.status()} ${r.url()}`));
  // no internet in tests: streets are one grey tile, satellite pictures fail, roads fail
  const grey = await page.context().newPage().then(async (p) => {
    const b64 = await p.evaluate(() => { const c = document.createElement("canvas"); c.width = c.height = 256; const g = c.getContext("2d")!; g.fillStyle = "#cfd3cd"; g.fillRect(0, 0, 256, 256); g.strokeStyle = "#aab"; g.strokeRect(0, 0, 256, 256); return c.toDataURL("image/png").split(",")[1]; });
    await p.close();
    return Buffer.from(b64, "base64");
  });
  await page.route(/tile\.openstreetmap\.org/, (r) => r.fulfill({ contentType: "image/png", body: grey }));
  await page.route(/arcgisonline\.com|openfreemap\.org/, (r) => r.abort());

  await page.goto("/cases");
  await page.getByRole("button", { name: "New project" }).click();
  await page.getByLabel("Project name *").fill("E2E Phase 8");
  await page.getByRole("button", { name: "Create and open" }).click();
  await expect(page).toHaveURL(/\/collect$/);
  await page.locator('input[type="file"]').first().setInputFiles(photo);
  const nav = page.getByRole("navigation", { name: "Main" });
  await nav.getByRole("link", { name: /^Terrain/ }).click();
  await expect(page.getByText("Add one to see the skyline from there")).toBeVisible();
  await expect(page.getByTestId("terrain-map")).toHaveAttribute("data-ready", "1", { timeout: 20_000 });
  await shot(page, "p8-01-empty");

  // --- a cone with a known answer, coordinates pasted as one text
  const list = page.getByTestId("viewpoints").getByRole("listitem");
  const add = async (place: string, name: string) => {
    const n = await list.count();
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await page.getByLabel("Name (optional)").fill(name);
    await page.getByLabel("Latitude").fill(place);
    await page.getByRole("button", { name: "Save and calculate" }).click();
    await expect(list).toHaveCount(n + 1, { timeout: 20_000 });
    await expect(page.getByRole("heading", { name: new RegExp(`Horizon from .* ${name}`) })).toBeVisible({ timeout: 60_000 });
  };
  await add("20, 20", "Cone");
  await expect(page.getByTestId("horizon-chart")).toBeVisible();
  await shot(page, "p8-02-cone", true);

  // wrong input is explained and cannot be saved
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await page.getByLabel("Latitude").fill("95");
  await expect(page.getByText(/Enter a latitude from -85 to 85/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Save and calculate" })).toBeDisabled();
  // pick on the map
  await page.getByRole("button", { name: "Pick on the map" }).click();
  await page.getByTestId("terrain-map").click({ position: { x: 300, y: 220 } });
  await expect(page.getByLabel("Longitude")).not.toHaveValue("");
  expect(Number(await page.getByLabel("Latitude").inputValue())).toBeGreaterThan(18);
  await page.getByRole("button", { name: "Cancel" }).click();

  // --- three candidates among hills
  await add("45.02, 7.02", "North");
  await add("45.00, 7.10", "East");
  await add("44.95, 7.03", "South");
  await page.getByLabel("Show the other viewpoints").check();
  const chart = (await page.getByTestId("horizon-chart").boundingBox())!;
  await page.mouse.move(chart.x + chart.width * 0.45, chart.y + 80);
  await shot(page, "p8-03-hills", true);
  await page.getByRole("button", { name: "Relief" }).click();
  await shot(page, "p8-04-relief");
  await page.getByRole("button", { name: "Satellite" }).click();
  await expect(page.getByText("Some map pictures could not be loaded")).toBeVisible();
  await page.getByRole("button", { name: "Relief" }).click();
  await page.getByText("Table, every 10 degrees").click();
  await expect(page.getByTestId("horizon-table").getByRole("row")).toHaveCount(37);
  await page.getByText("Data, method and limits").click();
  await shot(page, "p8-05-details", true);

  // --- 3D
  await tab(page, "3D");
  await expect(page.getByTestId("terrain-3d")).toHaveAttribute("data-ready", "1", { timeout: 30_000 });
  await page.waitForTimeout(800);
  expect(await colours(page)).toBeGreaterThan(200);
  await page.getByLabel("Look toward").fill("150");
  await shot(page, "p8-06-3d");
  await page.getByLabel("Wireframe").check();
  await page.getByLabel("Heights").fill("2.5");
  await shot(page, "p8-07-3d-wire");
  await page.getByLabel("Light line").check();
  await shot(page, "p8-07b-3d-light");
  await page.getByLabel("Light line").uncheck();
  await page.getByLabel("Wireframe").uncheck();
  await page.getByLabel("Surface").selectOption("satellite");
  await expect(page.getByText("The satellite pictures could not be loaded, so the relief is shown.")).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "Rotate" }).click();
  await page.waitForTimeout(500);
  await page.getByRole("button", { name: "Stop" }).click();
  await page.getByRole("button", { name: "Reset view" }).click();

  // --- the photo was taken at East (B), looking toward 150 degrees
  await tab(page, "Compare with a photo");
  await page.getByTestId("skyline-photo").selectOption({ label: "skyline.jpg" });
  const canvas = page.getByTestId("skyline-canvas");
  await expect(canvas).toBeVisible();
  await expect(page.getByText("Draw along the edge between land and sky")).toBeVisible();
  // by hand: a stroke, undo
  const r = (await canvas.boundingBox())!;
  await page.mouse.move(r.x + 40, r.y + r.height / 2);
  await page.mouse.down();
  await page.mouse.move(r.x + 240, r.y + r.height / 2 - 30, { steps: 5 });
  await page.mouse.up();
  await expect(page.getByText("Not saved yet. Comparing saves it.")).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(canvas).toHaveAttribute("data-columns", "0");
  await page.getByRole("button", { name: "Find skyline" }).click();
  await expect.poll(async () => Number(await canvas.getAttribute("data-columns")), { timeout: 20_000 }).toBeGreaterThan(300);
  await shot(page, "p8-08-skyline");
  // an unsaved drawing survives a visit to another screen
  await nav.getByRole("link", { name: /^Library/ }).click();
  await nav.getByRole("link", { name: /^Terrain/ }).click();
  await tab(page, "Compare with a photo");
  await page.getByTestId("skyline-photo").selectOption({ label: "skyline.jpg" });
  await expect.poll(async () => Number(await canvas.getAttribute("data-columns"))).toBeGreaterThan(300);
  await page.getByRole("button", { name: /^Compare with 4 viewpoints/ }).click();
  const ranking = page.getByTestId("skyline-ranking").getByRole("listitem");
  await expect(ranking).toHaveCount(4, { timeout: 60_000 });
  await expect(ranking.first()).toContainText("East");
  const heading = /toward \w+ ([\d.]+)°/.exec(await ranking.first().innerText())!;
  expect(Math.abs(Number(heading[1]) - 150)).toBeLessThan(1);
  await expect(page.getByTestId("skyline-computed")).toBeAttached();
  await shot(page, "p8-09-ranking", true);
  // still there after a reload
  await page.reload();
  await tab(page, "Compare with a photo");
  await page.getByTestId("skyline-photo").selectOption({ label: "skyline.jpg (skyline drawn)" });
  await expect(ranking.first()).toContainText("East");

  // --- files
  await page.getByRole("button", { name: "CSV" }).click();
  await expect(page.getByTestId("terrain-exports").getByRole("listitem")).toHaveCount(1);
  await page.getByRole("button", { name: "Report", exact: true }).click();
  await expect.poll(() => page.getByTestId("terrain-exports").getByRole("listitem").count(), { timeout: 60_000 }).toBeGreaterThan(1);

  // --- edit and delete make the comparison out of date
  await page.getByRole("button", { name: /^Edit .*North/ }).click();
  await page.getByLabel("Eye height (m)").fill("30");
  await page.getByRole("button", { name: "Save and calculate" }).click();
  await expect(page.getByText("The viewpoints changed after this comparison")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("skyline-computed")).toHaveCount(0); // the old fit is not drawn as if it were current
  await expect(page.getByRole("button", { name: "Report", exact: true })).toBeEnabled({ timeout: 30_000 });
  await page.getByRole("button", { name: "Report", exact: true }).click();
  await expect(page.getByText("The picture is not in the report")).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: /^Delete .*Cone/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await expect(list).toHaveCount(3);
  await page.setViewportSize({ width: 1024, height: 768 });
  await shot(page, "p8-10-small", true);
  expect(errors).toEqual([]);
});
