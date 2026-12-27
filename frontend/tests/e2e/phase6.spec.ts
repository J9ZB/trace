import { expect, test, type Locator, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const e2e = path.resolve(__dirname, "..", "..", ".e2e", process.env.TRACE_E2E_SLOT ?? "");
const fixtures = path.join(e2e, "fixtures", "phase6");

async function shot(page: Page, name: string) {
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(e2e, "screens", `${name}.png`) });
}

const card = (page: Page, text: string) => page.getByTestId("board-card").filter({ hasText: text });
const saved = (page: Page) => expect(page.getByTestId("board-save")).toHaveAttribute("data-state", "saved", { timeout: 15_000 });
const tool = (page: Page, name: string) => page.getByRole("toolbar", { name: "Board tools" }).getByRole("button", { name, exact: true });

async function drag(page: Page, el: Locator, dx: number, dy: number, at = { x: 0.5, y: 0.9 }) {
  const b = (await el.boundingBox())!;
  const [x, y] = [b.x + b.width * at.x, b.y + b.height * at.y];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 5 });
  await page.mouse.move(x + dx, y + dy, { steps: 5 });
  await page.mouse.up();
}

interface BoardJson {
  cards: { id: string; type: string; x: number; y: number; data: Record<string, unknown> }[];
  groups: { id: string; name: string; card_ids: string[] }[];
  edges: { label: string; relation: string; style: string; source_card: string; target_card: string }[];
}
const api = async (page: Page) => (await (await page.request.get("/api/board")).json()) as BoardJson;

test.use({ actionTimeout: 20_000 }); // a blocked click should fail fast, not eat the whole test time

test("phase 6 click-through: build a board, undo, group, connect, reload, export", async ({ page }) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  page.on("console", (m) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("response", (r) => r.status() >= 400 && r.url().includes("/api/board") && errors.push(`${r.status()} ${r.url()}`));
  // the tests must not depend on the internet: every map tile is one local picture
  const tile = readFileSync(path.join(fixtures, "scene_day.png"));
  await page.route("https://tile.openstreetmap.org/**", (r) => r.fulfill({ body: tile, contentType: "image/png", headers: { "access-control-allow-origin": "*" } }));

  await page.goto("/cases");
  await page.getByRole("button", { name: "New project" }).click();
  await page.getByLabel("Project name *").fill("E2E Phase 6");
  await page.getByRole("button", { name: "Create and open" }).click();
  await expect(page).toHaveURL(/\/collect$/);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: /^Board/ }).click();

  // --- empty state, then files straight from the device
  await expect(page.getByText("The board is empty")).toBeVisible();
  await expect(page.getByTestId("board-counts")).toHaveText("0 cards, 0 groups, 0 threads");
  await shot(page, "p6-01-empty");
  await page.getByTestId("board-file-input").setInputFiles(["scene_day.png", "scene_dusk.png", "house.glb"].map((f) => path.join(fixtures, f)));
  await expect(page.getByTestId("board-counts")).toHaveText("3 cards, 0 groups, 0 threads", { timeout: 60_000 });
  await expect(card(page, "scene_day.png").locator("img")).toBeVisible({ timeout: 60_000 });
  await expect(card(page, "scene_day.png")).toContainText("from device");
  await saved(page);

  // --- note, heading, person, link
  await tool(page, "Note").click();
  await page.getByLabel("Note text").fill("## Same window\nThe **left** window is lit in both.\n- check the shadow\n- ملاحظة");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("board-card").filter({ has: page.locator(".board-note h2") })).toContainText("Same window");
  await tool(page, "Text").click();
  await page.getByLabel("Heading text").fill("Where was it taken?");
  await page.keyboard.press("Escape");
  await tool(page, "Person").click();
  await page.getByTestId("person-name").fill("Sample Witness");
  await page.getByTestId("person-role").fill("Took the photos");
  await page.getByTestId("dialog-add").click();
  await tool(page, "Link").click();
  await page.getByTestId("link-url").fill("javascript:alert(1)");
  await expect(page.getByTestId("dialog-add")).toBeDisabled();
  await page.getByTestId("link-url").fill("example.org/post/1");
  await page.getByTestId("dialog-add").click();
  await expect(card(page, "https://example.org/post/1")).toHaveCount(1);

  // --- map point with a saved snapshot
  await tool(page, "Map").click();
  await page.getByTestId("map-lat").fill("25.197197");
  await page.getByTestId("map-lon").fill("55.274376");
  await page.getByTestId("map-label").fill("Viewpoint");
  await shot(page, "p6-02-map-dialog");
  await page.getByTestId("dialog-add").click();
  await expect(card(page, "Viewpoint")).toContainText("25.197197, 55.274376", { timeout: 20_000 });

  await tool(page, "Fit").click();
  await page.waitForTimeout(500);
  await expect(page.getByTestId("board-counts")).toHaveText("8 cards, 0 groups, 0 threads");
  await shot(page, "p6-03-cards");

  // --- move + undo / redo
  await saved(page);
  const at = async (name: string) => { const b = await api(page); return b.cards.find((c) => c.data.name === name || c.data.label === name)!; };
  const before = await at("Viewpoint");
  await drag(page, card(page, "Viewpoint"), 0, 40);
  await saved(page);
  const after = await at("Viewpoint");
  expect(after.y).toBeGreaterThan(before.y);
  expect(Math.abs(after.y % 20)).toBe(0); // snapped
  await page.keyboard.press("Control+z");
  await expect.poll(async () => (await at("Viewpoint")).y).toBe(before.y);
  await page.keyboard.press("Control+y");
  await expect.poll(async () => (await at("Viewpoint")).y).toBe(after.y);

  // --- group two cards by Ctrl+click on their title, then move the frame
  await card(page, "scene_day.png").getByText("scene_day.png").click();
  await card(page, "scene_dusk.png").getByText("scene_dusk.png").click({ modifiers: ["Control"] });
  await page.keyboard.press("Control+g");
  await page.getByTestId("group-name").fill("Environmental clues");
  await expect(page.getByTestId("board-group")).toContainText("Environmental clues – 2 cards");
  await saved(page);
  const g0 = await api(page);
  await drag(page, page.getByTestId("board-group"), 0, -60, { x: 0.5, y: 0.04 });
  await saved(page);
  const g1 = await api(page);
  const members = g0.groups[0].card_ids;
  const dys = members.map((id) => g1.cards.find((c) => c.id === id)!.y - g0.cards.find((c) => c.id === id)!.y);
  expect(dys[0]).toBeLessThan(0);
  expect(dys[1]).toBe(dys[0]);
  for (const c of g1.cards.filter((x) => !members.includes(x.id))) expect(c.y).toBe(g0.cards.find((x) => x.id === c.id)!.y);

  // --- threads: click one card, then the other
  await tool(page, "Thread").click();
  await card(page, "scene_day.png").getByText("scene_day.png").click();
  await card(page, "Viewpoint").getByText("Viewpoint").click();
  await page.getByTestId("thread-relation").selectOption("place");
  await expect(page.getByTestId("thread-label")).toHaveText("Same place");
  await page.getByTestId("thread-label-input").fill("Shot from here");
  await card(page, "Sample Witness").getByText("Sample Witness").click();
  await card(page, "scene_dusk.png").getByText("scene_dusk.png").click();
  await page.getByTestId("thread-relation").selectOption("contradicts");
  await page.keyboard.press("Escape");
  await tool(page, "Move").click();
  await expect(page.getByTestId("board-counts")).toHaveText("8 cards, 1 group, 2 threads");
  await saved(page);

  // --- 3D model: open the live viewer, wireframe, keep the view
  await card(page, "house.glb").getByTestId("card-open").click();
  await expect(page.getByTestId("model-viewer")).toHaveAttribute("data-ready", "1", { timeout: 20_000 });
  await shot(page, "p6-04-model");
  await page.getByTestId("model-viewer").getByRole("button", { name: "Wireframe" }).click();
  await page.waitForTimeout(300);
  await page.getByTestId("model-viewer").getByRole("button", { name: "Keep this view" }).click();
  await expect(card(page, "house.glb").locator("img")).toBeVisible();
  await saved(page);

  // --- a picture opens in the viewer
  await card(page, "scene_day.png").getByTestId("card-open").click();
  await expect(page.getByTestId("viewer")).toBeVisible();
  await page.getByTestId("viewer").getByTestId("send-to-board").click();
  await expect(page.getByText("Added to the board")).toBeVisible();
  await page.getByTestId("viewer").getByRole("button", { name: /^Close/ }).click();
  await expect(page.getByTestId("board-counts")).toHaveText("9 cards, 1 group, 2 threads");

  // --- search, then delete the found card; undo brings it back; delete again
  await tool(page, "Fit").click();
  await page.getByTestId("board-search").fill("example.org");
  await page.keyboard.press("Enter");
  await shot(page, "p6-05-search");
  await page.getByTestId("board-search").fill("");
  await page.getByTestId("board-inspector").getByRole("button", { name: "Delete" }).click();
  await expect(page.getByTestId("board-counts")).toHaveText("8 cards, 1 group, 2 threads");
  await page.getByTestId("board-undo").click();
  await expect(page.getByTestId("board-counts")).toHaveText("9 cards, 1 group, 2 threads");
  await page.getByTestId("board-redo").click();
  await saved(page);

  // --- everything is still there after a reload
  const kept = await api(page);
  await page.reload();
  await expect(page.getByTestId("board-counts")).toHaveText("8 cards, 1 group, 2 threads");
  expect(await api(page)).toEqual(kept);
  expect(kept.edges.map((e) => [e.label, e.relation, e.style]).sort()).toEqual([["Contradicts", "contradicts", "dashed"], ["Shot from here", "place", "solid"]]);
  expect(kept.groups[0].name).toBe("Environmental clues");
  await expect(page.getByTestId("thread-label").filter({ hasText: "Shot from here" })).toBeVisible();
  await tool(page, "Fit").click();
  await shot(page, "p6-06-after-reload");

  // --- copy / paste and multi-select tools
  await page.keyboard.press("Control+a");
  await expect(page.getByTestId("board-inspector")).toContainText("8 items selected");
  await shot(page, "p6-07-multi-select");
  await page.keyboard.press("Control+c");
  await page.keyboard.press("Control+v");
  await expect(page.getByTestId("board-counts")).toHaveText("16 cards, 2 groups, 4 threads");
  await page.keyboard.press("Control+z");
  await expect(page.getByTestId("board-counts")).toHaveText("8 cards, 1 group, 2 threads");

  // --- exports: PNG is a real picture (many colours), SVG and PDF open
  const files: Record<string, string> = {};
  for (const f of ["png", "svg", "pdf"]) {
    await page.getByTestId("board-export").click();
    const dl = page.waitForEvent("download");
    await page.getByTestId(`export-board-${f}`).click();
    files[f] = path.join(e2e, "screens", `p6-export.${f}`);
    await (await dl).saveAs(files[f]);
    await expect(page.getByTestId("board-export")).toBeEnabled();
  }
  const look = await page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement("canvas");
    [c.width, c.height] = [img.width, img.height];
    const g = c.getContext("2d")!;
    g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    const seen = new Set<number>();
    for (let i = 0; i < d.length; i += 4 * 97) seen.add((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]);
    return { w: c.width, h: c.height, colours: seen.size };
  }, readFileSync(files.png).toString("base64"));
  expect(look.w).toBeGreaterThan(800);
  expect(look.colours).toBeGreaterThan(100);
  const svg = readFileSync(files.svg, "utf-8");
  expect(svg).toContain("Environmental clues – 2 cards");
  expect(svg).toContain("Shot from here");
  expect(svg).toContain("data:image/");
  expect(readFileSync(files.pdf).subarray(0, 5).toString()).toBe("%PDF-");

  // --- library dialog
  await tool(page, "From library").click();
  await expect(page.getByTestId("pick-item")).toHaveCount(3);
  await page.getByTestId("pick-item").first().click();
  await shot(page, "p6-08-library-dialog");
  await page.getByTestId("dialog-add").click();
  await expect(page.getByTestId("board-counts")).toHaveText("9 cards, 1 group, 2 threads");
  await saved(page);

  expect(errors, errors.join("\n")).toEqual([]);
});

/** house.glb with a texture that lives on a web server */
function glbWithOutsideTexture(): Buffer {
  const src = readFileSync(path.join(fixtures, "house.glb"));
  const n = src.readUInt32LE(12);
  const json = JSON.parse(src.subarray(20, 20 + n).toString());
  json.images = [{ uri: "http://outside.example/leak.png" }];
  json.textures = [{ source: 0 }];
  json.materials[0].pbrMetallicRoughness = { baseColorTexture: { index: 0 } };
  let text = Buffer.from(JSON.stringify(json));
  text = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, " ")]);
  const head = Buffer.from(src.subarray(0, 20));
  head.writeUInt32LE(text.length, 12);
  const out = Buffer.concat([head, text, src.subarray(20 + n)]);
  out.writeUInt32LE(out.length, 8);
  return out;
}

test("phase 6 offline: a 3D file cannot contact other servers, map cards say when tiles are missing", async ({ page }) => {
  test.setTimeout(150_000); // the PC can be busy with something else
  const outside: string[] = [];
  page.on("request", (r) => r.url().includes("outside.example") && outside.push(r.url()));
  await page.route("https://tile.openstreetmap.org/**", (r) => r.abort());
  await page.goto("/cases");
  await page.getByRole("button", { name: "New project" }).click();
  await page.getByLabel("Project name *").fill("E2E Phase 6 offline");
  await page.getByRole("button", { name: "Create and open" }).click();
  await expect(page).toHaveURL(/\/collect$/);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: /^Board/ }).click();

  await page.getByTestId("board-file-input").setInputFiles({ name: "crafted.glb", mimeType: "model/gltf-binary", buffer: glbWithOutsideTexture() });
  await card(page, "crafted.glb").getByTestId("card-open").click({ timeout: 40_000 });
  await expect(page.getByTestId("model-viewer")).toHaveAttribute("data-ready", "1", { timeout: 20_000 });
  await page.waitForTimeout(500);
  expect(outside).toEqual([]);

  const fill = async (label: string) => {
    await tool(page, "Map").click();
    await page.getByTestId("map-lat").fill("25.197197");
    await page.getByTestId("map-lon").fill("55.274376");
    await page.getByTestId("map-label").fill(label);
    await page.waitForTimeout(800); // the tiles have already failed once before saving
    await page.getByTestId("dialog-add").click();
  };
  await fill("No internet");
  await expect(card(page, "No internet")).toContainText("no map tiles (offline)", { timeout: 15_000 });
  await shot(page, "p6-09-offline");

  // tiles that never answer: Cancel while the save is waiting must not add a card
  await page.unroute("https://tile.openstreetmap.org/**");
  await page.route("https://tile.openstreetmap.org/**", () => undefined);
  await fill("Cancelled");
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.waitForTimeout(8500);
  await expect(card(page, "Cancelled")).toHaveCount(0);
});
