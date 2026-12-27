import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const e2e = path.resolve(__dirname, "..", "..", ".e2e", process.env.TRACE_E2E_SLOT ?? "");
const media = path.join(e2e, "fixtures", "phase1");
const shot = async (page: Page, name: string, fullPage = false) => {
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(e2e, "screens", `${name}.png`), fullPage });
};

test.use({ actionTimeout: 20_000, permissions: ["geolocation", "clipboard-read", "clipboard-write"], geolocation: { latitude: 25.2, longitude: 51.5, accuracy: 30 } });

test("phase 9 click-through: landmark map, capture browser, reverse search", async ({ page, context }) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  const watch = (p: Page) => {
    p.on("console", (m) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("response", (r) => r.status() >= 400 && r.url().includes("/api/") && !(r.status() === 410 && r.url().includes("/thumb?case=")) && errors.push(`${r.status()} ${r.url()}`));
  };
  watch(page);
  // no internet in tests: every map picture is a plain field with a border
  const tile = await context.newPage().then(async (p) => {
    const b64 = await p.evaluate(() => { const c = document.createElement("canvas"); c.width = c.height = 256; const g = c.getContext("2d")!; g.fillStyle = "#7d8468"; g.fillRect(0, 0, 256, 256); g.fillStyle = "#8f9478"; g.fillRect(30, 40, 90, 70); g.fillStyle = "#6a7059"; g.fillRect(150, 120, 80, 100); return c.toDataURL("image/png").split(",")[1]; });
    await p.close();
    return Buffer.from(b64, "base64");
  });
  await context.route(/tile\.openstreetmap\.org|World_Imagery/, (r) => r.fulfill({ contentType: "image/png", body: tile, headers: { "access-control-allow-origin": "*" } }));
  await context.route(/World_Boundaries_and_Places|openfreemap\.org/, (r) => r.fulfill({ status: 200, contentType: "image/png", body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"), headers: { "access-control-allow-origin": "*" } }));

  await page.goto("/cases");
  await page.getByRole("button", { name: "New project" }).click();
  await page.getByLabel("Project name *").fill("E2E Phase 9");
  await page.getByRole("button", { name: "Create and open" }).click();
  await expect(page).toHaveURL(/\/collect$/);
  await page.locator('input[type="file"]').first().setInputFiles(["gps_manama.jpg", "stripped_q95.jpg"].map((f) => path.join(media, f)));
  await expect(page.getByText(/2 (new )?(files|items)/).first()).toBeVisible({ timeout: 30_000 });

  const nav = page.getByRole("navigation", { name: "Main" });
  await nav.getByRole("link", { name: /^Landmark/ }).click();
  const map = page.getByTestId("landmark-map");
  await expect(map).toHaveAttribute("data-ready", "1", { timeout: 20_000 });
  await shot(page, "p9-01-empty");

  // --- search: a map address, words, then a pin from the found place
  const find = page.getByLabel("Find a place");
  const pins = page.getByTestId("pin-list").getByRole("listitem");
  const back = () => page.getByRole("button", { name: "Back to the list" }).click();
  errors.length = 0;
  await find.fill("souq waqif doha");
  await find.press("Enter");
  await expect(page.getByRole("link", { name: "Google Maps", exact: true })).toBeVisible();
  await find.fill("sample market");
  await find.press("Enter");
  await expect(page.getByTestId("found-card")).toContainText("Found by name at OpenStreetMap");
  await expect(page.getByRole("list", { name: "Places found" }).getByRole("listitem")).toHaveCount(2);
  await shot(page, "p9-02-words");
  expect(errors.filter((e) => !/400 .*landmark\/search/.test(e))).toEqual([]);
  errors.length = 0;
  await find.fill("https://www.google.com/maps/place/Souq/@25.2866,51.5320,17z/data=!3m1!4b1!4m5!3m4!1s0x0:0x0!8m2!3d25.2875!4d51.5333");
  await find.press("Enter");
  await expect(page.getByTestId("found-card")).toContainText("25.287500, 51.533300");
  await shot(page, "p9-03-found");
  await page.getByRole("button", { name: "Add pin", exact: true }).click();
  await expect(page.getByTestId("pin-detail")).toBeVisible();
  await page.getByLabel("Name", { exact: true }).fill("Corner shop");
  await page.getByLabel("Note", { exact: true }).fill("Sign matches the photo");
  await page.getByRole("button", { name: "Seen in the picture" }).click();
  await page.getByRole("button", { name: "Colour #ffa047" }).click();
  await expect(page.getByRole("button", { name: "Pin Corner shop" })).toBeVisible();

  // --- a photo, only a part of it
  await page.getByRole("button", { name: "Add a photo" }).click();
  await page.getByTestId("pick-photo").filter({ hasText: "stripped_q95" }).click();
  await expect(page.getByTestId("crop-box")).toBeVisible();
  const box = (await page.getByTestId("crop-box").boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.7, { steps: 4 });
  await page.mouse.up();
  await shot(page, "p9-04-crop");
  await page.getByRole("button", { name: "Use this part" }).click();
  await expect(page.getByTestId("polaroid")).toBeVisible();
  await shot(page, "p9-05-polaroid");
  await page.getByRole("button", { name: /^Close the photo/ }).click();
  await expect(page.getByTestId("polaroid")).toHaveCount(0);
  await back();
  await expect(pins).toHaveCount(1);
  await pins.first().getByRole("button").click();
  await expect(page.getByTestId("polaroid")).toBeVisible();

  // --- second pin with the keyboard and a click, dragged afterwards
  const area = (await map.boundingBox())!;
  const at = (x: number, y: number) => ({ x: area.x + area.width * x, y: area.y + area.height * y });
  const click = async (x: number, y: number) => page.mouse.click(at(x, y).x, at(x, y).y);
  await page.keyboard.press("p");
  await expect(page.getByTestId("draw-bar")).toContainText("Click the place");
  await click(0.75, 0.6);
  await expect(page.getByTestId("pin-detail")).toContainText("Placed by hand");
  const before = await page.getByTestId("pin-place").innerText();
  const p2 = at(0.75, 0.6);
  await page.mouse.move(p2.x, p2.y - 20);
  await page.mouse.down();
  await page.mouse.move(p2.x - 60, p2.y + 20, { steps: 6 });
  await page.mouse.up();
  await expect(page.getByTestId("pin-detail")).toContainText("Moved by hand");
  expect(await page.getByTestId("pin-place").innerText()).not.toBe(before);

  // --- distance: rubber band, then a double click ends it
  await page.keyboard.press("m");
  await click(0.3, 0.8);
  await click(0.45, 0.72);
  await page.mouse.move(at(0.6, 0.85).x, at(0.6, 0.85).y);
  await expect(page.getByTestId("live-length")).toContainText("Total");
  await shot(page, "p9-06-measuring");
  await page.mouse.dblclick(at(0.6, 0.85).x, at(0.6, 0.85).y);
  await expect(page.getByTestId("shape-detail")).toBeVisible();
  await expect(page.getByTestId("shape-detail").locator("tbody tr")).toHaveCount(2);

  // --- area closed on its first point, link between the pins
  await page.keyboard.press("a");
  for (const [x, y] of [[0.2, 0.42], [0.32, 0.4], [0.33, 0.55], [0.21, 0.57]]) await click(x, y);
  await expect(page.getByTestId("draw-bar")).toContainText("m²");
  await click(0.2, 0.42);
  await expect(page.getByTestId("shape-detail")).toContainText("Outline");
  await page.keyboard.press("l");
  await page.getByRole("button", { name: "Pin Corner shop" }).click();
  await page.getByRole("button", { name: /^Pin Pin \d/ }).click();
  await expect(page.getByTestId("shape-detail")).toContainText("Corner shop to");
  await back();
  await page.getByRole("tab", { name: /Measures/ }).click();
  await expect(page.getByTestId("shape-list").getByRole("listitem")).toHaveCount(3);
  await page.getByRole("button", { name: "Show everything" }).click();
  await shot(page, "p9-07-all");

  // --- layers and backgrounds
  await page.getByTestId("layers-button").click();
  await page.getByLabel("Files with a location").check();
  await shot(page, "p9-08-layers");
  await page.getByRole("button", { name: "Streets", exact: true }).click();
  await page.getByRole("button", { name: "Satellite", exact: true }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Where this computer is" }).click();
  await expect(page.getByTestId("found-card")).toContainText("This computer");
  await page.getByRole("button", { name: "Forget this place" }).click();
  await page.getByRole("button", { name: "Show everything" }).click();

  // --- exports
  await page.getByRole("button", { name: "Export", exact: true }).click();
  const menu = page.getByTestId("export-menu");
  for (const [name, ext] of [["Google Earth", "kml"], ["GeoJSON", "geojson"], ["Picture", "png"]]) {
    await menu.getByRole("button", { name: new RegExp(name) }).click();
    await expect(menu.getByRole("status")).toContainText(`.${ext}`, { timeout: 30_000 });
  }
  const [saved] = await Promise.all([page.waitForEvent("download"), menu.getByRole("link", { name: "Save a copy" }).click()]);
  await saved.saveAs(path.join(e2e, "screens", "p9-09-export.png"));
  expect(fs.statSync(path.join(e2e, "screens", "p9-09-export.png")).size).toBeGreaterThan(20_000);
  await page.getByRole("button", { name: "Export", exact: true }).click();

  // --- files with a position become pins; everything goes to the board; a card opens the map again
  await page.getByRole("tab", { name: /Pins/ }).click();
  await page.getByRole("button", { name: /Add 1 file with a location/ }).click();
  await expect(pins).toHaveCount(3);
  await page.getByRole("button", { name: "Pins to board" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Send to board" }).click();
  await expect(page.getByRole("dialog")).toContainText("3 pins added", { timeout: 60_000 });
  await page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).last().click();
  await nav.getByRole("link", { name: /^Board/ }).click();
  await expect(page.getByTestId("map-open")).toHaveCount(3);
  await shot(page, "p9-10-board");
  await page.getByTestId("map-open").first().click();
  await expect(page).toHaveURL(/\/landmark/);
  await expect(page.getByTestId("pin-detail")).toBeVisible({ timeout: 20_000 });

  // --- a file without a position is placed by hand; one with a position is shown there
  await nav.getByRole("link", { name: /^Library/ }).click();
  await page.getByText("stripped_q95.jpg").first().click();
  await page.getByRole("button", { name: "Landmark", exact: true }).click();
  await expect(page.getByTestId("draw-bar")).toContainText("stripped_q95.jpg", { timeout: 20_000 });
  await click(0.5, 0.75);
  await expect(page.getByTestId("pin-detail")).toContainText("stripped_q95.jpg");
  await page.getByRole("button", { name: "Use in Terrain" }).click();
  await expect(page.getByLabel("Latitude")).not.toHaveValue("");
  await nav.getByRole("link", { name: /^Landmark/ }).click();

  // --- second map, own window
  await page.getByTestId("maps-button").click();
  await page.getByLabel("Name of a new map").fill("Second idea");
  await page.getByRole("button", { name: "New map" }).click();
  await expect(page.getByTestId("maps-button")).toContainText("Second idea");
  await expect(pins).toHaveCount(0);
  await page.getByTestId("maps-button").click();
  await shot(page, "p9-11-maps");
  await page.getByRole("button", { name: /^Map 1/ }).click();
  await expect(pins).toHaveCount(4);
  const [own] = await Promise.all([page.waitForEvent("popup"), page.getByRole("button", { name: "Open in its own window" }).click()]);
  watch(own);
  await expect(own.getByTestId("landmark-map")).toHaveAttribute("data-ready", "1", { timeout: 20_000 });
  await expect(own.getByRole("navigation", { name: "Main" })).toHaveCount(0);
  await expect(own.getByTestId("pin-list").getByRole("listitem")).toHaveCount(4);
  await shot(own, "p9-12-own-window");
  await own.close();

  // --- the capture browser, on a page served by the test
  const site = http.createServer((q, r) => {
    if (q.url !== "/" && !q.url?.startsWith("/?")) return void r.writeHead(404).end();
    r.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end("<title>Harbour news</title><h1>Harbour news</h1><p id=a>The blue ferry left the harbour at 14:20 with twelve cars.</p><script>onload=()=>getSelection().selectAllChildren(document.getElementById('a'))</script>");
  });
  await new Promise<void>((ok) => site.listen(0, "127.0.0.1", ok));
  const address = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`;
  await nav.getByRole("link", { name: /^Browser/ }).click();
  await expect(page.getByText("No page is open")).toBeVisible();
  await shot(page, "p9-13-browser-empty");
  await page.getByLabel("Address of a page").fill(address);
  await page.getByRole("button", { name: "Open page" }).click();
  const tabs = page.getByTestId("browser-tabs").getByRole("listitem");
  await expect(tabs.first()).toContainText("Harbour news", { timeout: 30_000 });
  await tabs.first().getByRole("button", { name: "Highlight" }).click();
  await expect(page.getByTestId("highlights")).toContainText("blue ferry");
  await expect(page.getByRole("heading", { name: "Highlights (1)" })).toBeVisible();
  await page.getByTestId("highlights").getByLabel("Note").fill("Time of departure");
  await page.getByTestId("highlights").getByLabel("Note").press("Enter");
  await tabs.first().getByRole("button", { name: "Larger" }).click();
  await expect(tabs.first()).toContainText("110%");
  await tabs.first().getByRole("button", { name: "Record result" }).click();
  await expect(page.getByText("Page recorded", { exact: true })).toBeVisible({ timeout: 45_000 });
  await shot(page, "p9-14-browser", true);
  await page.getByRole("button", { name: "Close the browser" }).click();
  await expect(page.getByText("No page is open")).toBeVisible();
  site.close();

  // --- reverse search: a part of the picture, the clean copy is on the clipboard
  await nav.getByRole("link", { name: /^Library/ }).click();
  await page.getByText("gps_manama.jpg").first().click();
  await page.getByRole("button", { name: "Reverse search" }).click();
  const dialog = page.getByRole("dialog", { name: "Reverse image search" });
  await expect(dialog.getByTestId("crop-box")).toBeVisible();
  await expect(dialog.getByLabel("Yandex Images")).toBeChecked();
  await shot(page, "p9-15-reverse");
  await dialog.getByRole("button", { name: "Copy, use my browser" }).click();
  await expect(dialog.getByRole("status")).toHaveText("The picture is copied.");
  expect(await page.evaluate(async () => (await navigator.clipboard.read())[0].types)).toContain("image/png");
  await shot(page, "p9-16-reverse-ready");
  await dialog.getByRole("button", { name: "Done" }).click();

  // --- everything is still there after a reload, also on a small window
  await nav.getByRole("link", { name: /^Landmark/ }).click();
  await page.setViewportSize({ width: 1024, height: 700 });
  await page.reload();
  await expect(pins).toHaveCount(4, { timeout: 20_000 });
  await shot(page, "p9-17-small");
  expect(errors).toEqual([]);
});
