import { expect, test, type Page } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const e2e = path.resolve(__dirname, "..", "..", ".e2e", process.env.TRACE_E2E_SLOT ?? "");
const fixtures = path.join(e2e, "fixtures", "phase7");
const FILES = ["tones.wav", "harmonic.wav", "enf50.wav", "spliced.wav", "upsampled_8k_to_44k1.wav", "stereo.wav", "clip_with_sound.mp4"];

async function shot(page: Page, name: string) {
  await expect(page.getByTestId("audio-busy")).toHaveCount(0, { timeout: 30_000 });
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(e2e, "screens", `${name}.png`) });
}

const ribbon = (page: Page, name: string) => page.getByRole("tablist", { name: "Audio tools" }).getByRole("tab", { name, exact: true }).click();
const side = (page: Page, name: RegExp) => page.getByRole("tablist", { name: "Side panel" }).getByRole("tab", { name }).click();
const pick = async (page: Page, name: string) => {
  await page.getByLabel("Recording", { exact: true }).selectOption({ label: name });
  await expect(page.getByTestId("spectrogram")).toBeVisible({ timeout: 30_000 });
};
async function analyse(page: Page, button: string, kind: string) {
  await ribbon(page, "Analyse");
  await page.getByTestId("ribbon").getByRole("button", { name: button }).click();
  await expect(page.getByTestId(`result-${kind}`).first()).toBeVisible({ timeout: 60_000 });
}
async function drag(page: Page, a: [number, number], b: [number, number]) {
  const r = (await page.getByTestId("spectrogram").boundingBox())!;
  const [x, y, w, h] = [r.x + 64, r.y, r.width - 64, r.height - 24]; // the plot inside its axes
  await page.mouse.move(x + a[0] * w, y + a[1] * h);
  await page.mouse.down();
  await page.mouse.move(x + ((a[0] + b[0]) / 2) * w, y + ((a[1] + b[1]) / 2) * h, { steps: 4 });
  await page.mouse.move(x + b[0] * w, y + b[1] * h, { steps: 4 });
  await page.mouse.up();
}
/** Mean brightness of the drawn picture, to be sure it is not blank. */
const bright = (page: Page) =>
  page.getByTestId("spectrogram").evaluate((c: HTMLCanvasElement) => {
    const d = c.getContext("2d")!.getImageData(80, 40, c.width - 100, c.height - 80).data;
    const seen = new Set<number>();
    for (let i = 0; i < d.length; i += 4) seen.add((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]);
    return seen.size;
  });

test.use({ actionTimeout: 20_000 });

test("phase 7 click-through: view, play, measure, draw, edit, analyse, compare, export", async ({ page }) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  page.on("console", (m) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("response", (r) => r.status() >= 400 && r.url().includes("/api/audio") && errors.push(`${r.status()} ${r.url()}`));

  await page.goto("/cases");
  await page.getByRole("button", { name: "New project" }).click();
  await page.getByLabel("Project name *").fill("E2E Phase 7");
  await page.getByRole("button", { name: "Create and open" }).click();
  await expect(page).toHaveURL(/\/collect$/);
  const main = page.getByRole("navigation", { name: "Main" });
  await main.getByRole("link", { name: /^Audio Lab/ }).click();
  await expect(page.getByText("No sound yet")).toBeVisible();
  await page.screenshot({ path: path.join(e2e, "screens", "p7-01-empty.png") });
  await page.getByRole("button", { name: "Import files" }).click();
  await page.locator('input[type="file"]').first().setInputFiles(FILES.map((f) => path.join(fixtures, f)));
  await main.getByRole("link", { name: /^Audio Lab/ }).click();
  await expect(page.getByTestId("audio-items").getByRole("listitem")).toHaveCount(FILES.length, { timeout: 90_000 });
  await page.screenshot({ path: path.join(e2e, "screens", "p7-02-list.png") });

  // --- view
  await page.getByRole("button", { name: /harmonic\.wav/ }).click();
  await expect(page.getByTestId("spectrogram")).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => bright(page), { timeout: 30_000 }).toBeGreaterThan(50);
  await shot(page, "p7-03-harmonic");
  await page.getByLabel("Frequency", { exact: true }).selectOption("log");
  await page.getByLabel("Colours").selectOption("viridis");
  await page.getByRole("button", { name: "Grid" }).click();
  await shot(page, "p7-04-log-viridis");
  await page.getByLabel("Frequency", { exact: true }).selectOption("linear");
  await page.getByLabel("Colours").selectOption("magma");

  // --- cursor readout and playback
  const plot = page.getByTestId("spectrogram");
  await plot.hover({ position: { x: 300, y: 200 } });
  await expect(page.getByTestId("readout")).toContainText("dBFS");
  await plot.click({ position: { x: 200, y: 100 } });
  const before = await page.getByTestId("clock").innerText();
  await page.keyboard.press("Space");
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  await expect.poll(() => page.getByTestId("clock").innerText()).not.toBe(before);
  await page.keyboard.press("Space");
  await expect(page.getByRole("button", { name: "Play", exact: true })).toBeVisible();

  // --- harmonics
  await analyse(page, "Harmonics", "harmonics");
  await expect(page.getByTestId("result-harmonics")).toContainText("217.4");
  await shot(page, "p7-05-harmonics");
  await side(page, /^Spectrum/);
  await expect(page.getByTestId("spectrum-panel")).toContainText("Hz");
  await shot(page, "p7-06-spectrum");

  // --- drawings
  await page.getByRole("button", { name: "Measure Δt and Δf" }).click();
  await drag(page, [0.2, 0.8], [0.5, 0.5]);
  await page.getByRole("button", { name: "Box" }).click();
  await drag(page, [0.6, 0.3], [0.8, 0.6]);
  await page.getByRole("button", { name: "Note", exact: true }).click();
  await plot.click({ position: { x: 400, y: 60 } });
  await page.getByRole("textbox", { name: "Note" }).fill("Quiet part");
  await page.getByRole("button", { name: "Add note" }).click();
  await side(page, /^Drawings/);
  await expect(page.getByTestId("mark-row")).toHaveCount(3);
  await expect(page.getByLabel("Label of note")).toHaveValue("Quiet part");
  await shot(page, "p7-07-drawings");
  await page.getByRole("button", { name: "Eraser" }).click();
  await plot.click({ position: { x: 400, y: 60 } });
  await expect(page.getByTestId("mark-row")).toHaveCount(2);

  // --- selection, loop, zoom, edit with undo and redo
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await drag(page, [0.92, 0.75], [0.9999, 0.95]); // a loop that reaches the very end keeps playing
  await page.getByTestId("selection").getByRole("button", { name: "Loop" }).click();
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await page.waitForTimeout(4000);
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  await page.getByRole("button", { name: "Pause" }).click();
  await page.getByTestId("selection").getByRole("button", { name: "Loop" }).click();
  await page.keyboard.press("Escape");
  await drag(page, [0.25, 0.75], [0.5, 0.95]);
  await expect(page.getByTestId("selection")).toBeVisible();
  await page.getByTestId("selection").getByRole("button", { name: "Loop" }).click();
  await ribbon(page, "Edit");
  await page.getByTestId("ribbon").getByRole("button", { name: "Apply" }).click();
  await expect(page.getByTestId("edit-step")).toHaveCount(1, { timeout: 30_000 });
  await expect(page.getByTestId("audio-lab")).toContainText("(edited)");
  await shot(page, "p7-08-edited");
  await page.keyboard.press("Control+z");
  await expect(page.getByTestId("edit-step")).toHaveCount(0);
  await page.keyboard.press("Control+y");
  await expect(page.getByTestId("edit-step")).toHaveCount(1);
  await page.reload();
  await expect(page.getByTestId("audio-lab")).toContainText("(edited)", { timeout: 30_000 });
  await ribbon(page, "Edit");
  await page.getByRole("button", { name: "Back to original" }).click();
  await expect(page.getByTestId("edit-step")).toHaveCount(0);

  // --- forensic analyses
  await pick(page, "enf50.wav");
  await ribbon(page, "Analyse");
  await page.getByLabel("Mains hum", { exact: true }).selectOption("0"); // the settings can say 50 or 60
  await analyse(page, "Mains hum (ENF)", "enf");
  await page.getByTestId("enf-reference").setInputFiles(path.join(fixtures, "enf50_reference.csv"));
  await expect(page.getByTestId("result-enf_compare")).toContainText("Best match", { timeout: 60_000 });
  await analyse(page, "Statistics", "statistics");
  await shot(page, "p7-09-enf");
  await pick(page, "spliced.wav");
  await analyse(page, "Edit points", "edits");
  await expect(page.getByTestId("result-edits")).toContainText("0:14.0");
  await shot(page, "p7-10-edit-points");
  await pick(page, "upsampled_8k_to_44k1.wav");
  await analyse(page, "Resampling check", "resampling");
  await expect(page.getByTestId("result-resampling")).toContainText("8 kHz");
  await analyse(page, "AI signs", "ai");
  await analyse(page, "Recording environment", "environment");
  await shot(page, "p7-11-resampling-ai");

  // --- compare
  await pick(page, "tones.wav");
  await ribbon(page, "Compare");
  await page.getByLabel("B", { exact: true }).selectOption({ label: "stereo.wav" });
  await expect(page.getByTestId("spectrogram-b")).toBeVisible();
  await page.getByLabel("Add track").selectOption({ label: "clip_with_sound.mp4" });
  await expect(page.getByTestId("track-lane")).toBeVisible();
  await page.waitForTimeout(1500);
  await shot(page, "p7-12-compare");
  await page.getByRole("button", { name: "Difference" }).click();
  await shot(page, "p7-13-difference");
  await page.getByRole("button", { name: "Overlay" }).click();
  await shot(page, "p7-14-overlay");
  await page.getByRole("button", { name: "Only A" }).click();

  // --- exports
  await analyse(page, "Statistics", "statistics");
  await ribbon(page, "Export");
  await page.getByRole("button", { name: "Picture (PNG)" }).click();
  await expect(page.getByTestId("audio-exports").getByRole("listitem")).toHaveCount(1, { timeout: 30_000 });
  await page.getByRole("button", { name: "Sound (WAV)" }).click();
  await expect(page.getByTestId("audio-exports").getByRole("listitem")).toHaveCount(2, { timeout: 30_000 });
  await page.getByRole("button", { name: /^Report/ }).click();
  await expect(page.getByTestId("audio-exports").getByRole("listitem")).toHaveCount(5, { timeout: 60_000 });
  await shot(page, "p7-15-exports");

  // --- from the library
  await main.getByRole("link", { name: /^Library/ }).click();
  await page.getByText("clip_with_sound.mp4").first().click();
  await page.getByRole("button", { name: "Open in Audio Lab" }).click();
  await expect(page).toHaveURL(/\/audio\?id=\d+/);
  await expect(page.getByTestId("spectrogram")).toBeVisible({ timeout: 30_000 });
  await shot(page, "p7-16-video-sound");

  expect(errors, errors.join("\n")).toEqual([]);
});
