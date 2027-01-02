import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const e2e = path.resolve(__dirname, "..", "..", ".e2e", process.env.TRACE_E2E_SLOT ?? "");
const file = (n: string) => path.join(e2e, "fixtures", "phase1", n);
const FILES = ["gps_riyadh.jpg", "gps_lima.jpg", "hum_50hz.wav", "video_a.mp4"];
const SCREENS = ["cases", "collect", "library", "analysis", "texts", "objects", "audio", "landmark", "where", "terrain", "sun", "board", "timeline", "browser", "practice", "lookup", "session", "log", "settings", "help"];
/** names that are the same in every language: products, formats, units, keys, and the files of this test */
const NAMES = new RegExp([
  "Trace\\w*", "English", "Python", "FFmpeg", "FFprobe", "ExifTool", "Tesseract", "Chromium", "yt-dlp", "WebView2?", "React Flow( attribution)?", "MapLibre", "Leaflet", "OpenStreetMap",
  "Google( (Maps|Earth|Lens))?", "Street View", "Bing", "Yandex", "TinEye", "Esri", "Instagram", "TikTok", "Facebook", "Twitter", "Telegram", "YouTube", "Reddit", "Sofia Santos", "GeoGuessr", "Mapillary", "Wikimapia",
  "HTML", "CSV", "PNG", "PDF", "JSONL?", "KML", "GeoJSON", "JPE?G", "MP4", "WAV", "ZIP", "GLB", "URL", "GPS", "EXIF", "SHA-?256", "MD5", "OSINT", "UTC", "GMT", "PCM", "aac", "eng", "ara",
  "k?Hz", "dB\\w*", "Ctrl", "Shift", "Enter", "Esc", "Delete", "Backspace", "Hann", "Magma", "Lavc", "libx264", "h264", "Synth", "trace-fixture-gen", "DateTimeOriginal", "OffsetTimeOriginal",
  "E2E [\\w ]+", "Asia/\\w+", "America/\\w+", "[\\w-]+\\.(jpg|wav|mp4|json|db|exe|md|pdf)",
].map((n) => `(?<![A-Za-z])${n}(?![A-Za-z])`).join("|"), "gi");

function listen(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => m.type() === "error" && !/Failed to load resource|AJAXError: Failed to fetch/.test(m.text()) && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(e.message));
  return errors;
}

/** What a reader would still see in English, and what sticks out of the page. */
async function leftovers(page: Page): Promise<string[]> {
  const found = await page.evaluate(() => {
    const out: string[] = [];
    const seen = (e: Element) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== "hidden"; };
    // raw values: log entries, paths, tags, codes
    const raw = (e: Element) => !!e.closest("code, pre, kbd, .mono, table[data-testid=log-table], [data-testid=log-table], option, .maplibregl-ctrl-attrib");
    const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) {
      const e = texts.currentNode.parentElement;
      if (e && !/^(SCRIPT|STYLE)$/.test(e.tagName) && seen(e) && !raw(e)) out.push((texts.currentNode as Text).data);
    }
    for (const e of document.querySelectorAll("[aria-label], [title], [placeholder]"))
      if (!raw(e)) for (const a of ["aria-label", "title", "placeholder"]) out.push(e.getAttribute(a) ?? "");
    if (document.documentElement.scrollWidth > innerWidth + 1) out.push(`the page is ${document.documentElement.scrollWidth} px wide`);
    return out;
  });
  return [...new Set(found)].filter((t) => !/[\u0600-\u06ff]/.test(t) && !/^[A-Z]:[\\/]/.test(t.trim()) && /[A-Za-z]{3,}/.test(t.replace(NAMES, ""))).map((t) => t.trim().slice(0, 120));
}

test.use({ actionTimeout: 20_000 });

test.afterAll(async ({ request }) => {
  await request.put("/api/system/settings", { data: { language: "en" } });
});

test("the whole program in Arabic, from right to left", async ({ page, request }) => {
  test.setTimeout(300_000);
  const errors = listen(page);
  await page.context().route(/tile\.openstreetmap\.org|arcgisonline|openfreemap\.org/, (r) => r.abort());
  await page.goto("/cases");
  await page.getByRole("button", { name: "New project" }).click();
  await page.getByLabel("Project name *").fill("مشروع التجربة");
  await page.getByRole("button", { name: "Create and open" }).click();
  await expect(page).toHaveURL(/\/collect$/);
  await page.getByTestId("file-input").setInputFiles(FILES.map(file));
  await expect(page.getByTestId("import-analysis")).toContainText("Metadata is ready", { timeout: 120_000 });

  // --- the switch
  const html = page.locator("html");
  await page.goto("/settings");
  await expect(html).toHaveAttribute("dir", "ltr");
  await page.getByRole("radio", { name: "العربية" }).click();
  await expect(html).toHaveAttribute("dir", "rtl");
  await expect(html).toHaveAttribute("lang", "ar");
  await page.reload();
  await expect(page.getByRole("heading", { name: "الإعدادات", level: 1 })).toBeVisible();
  await expect(html).toHaveAttribute("dir", "rtl");
  // a window that never saw the choice asks the server for it
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(html).toHaveAttribute("dir", "rtl");

  // --- every screen, wide and narrow
  const left: string[] = [];
  for (const [width, height] of [[1440, 900], [1024, 768]]) {
    await page.setViewportSize({ width, height });
    for (const s of SCREENS) {
      await page.goto(`/${s}`);
      await expect(page.locator("main")).toContainText(/[\u0600-\u06ff]/);
      await page.waitForTimeout(500);
      await page.screenshot({ path: path.join(e2e, "screens", `p12-${s}-${width}.png`) });
      left.push(...(await leftovers(page)).map((t) => `${s} ${width}: ${t}`));
    }
  }
  expect(left).toEqual([]);

  // --- the menu is on the right, and the audio tools and the viewer have their words
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/audio");
  const menu = await page.getByRole("navigation").first().boundingBox();
  expect(menu!.x).toBeGreaterThan(1000);
  await page.locator("main").getByText("hum_50hz.wav").first().click();
  await page.getByRole("tab", { name: "تعديل" }).waitFor();
  for (const t of await page.locator("header [role=tab]").all()) {
    await t.click();
    left.push(...(await leftovers(page)).map((x) => `audio tools: ${x}`));
  }
  // --- what somebody wrote stays as it was written, also when it reads like a sentence of Trace
  const ex = await (await request.post("/api/practice", { data: { title: "Water tower" } })).json();
  const task = await (await request.post(`/api/practice/${ex.id}/tasks`, { data: { question: "Police station", kind: "coordinates" } })).json();
  const typed = { saw: "Police station", means: "Water tower", checked: "3 files", source: "Railway line", confidence: "low" };
  expect((await request.post(`/api/practice/tasks/${task.tasks?.at(-1)?.id ?? task.id}/clues`, { data: typed })).ok()).toBe(true);
  await page.goto("/practice");
  await page.locator("main").getByText("Water tower").first().click();
  const clue = page.getByTestId("clue");
  await expect(clue).toContainText("Police station");
  await clue.getByRole("button", { name: "تعديل" }).click();
  await expect(page.getByRole("textbox", { name: "المصدر" })).toHaveValue("Railway line");
  const [saved] = await Promise.all([page.waitForRequest((r) => r.method() === "PATCH" && r.url().includes("/clues/")), page.getByRole("button", { name: "حفظ الدليل" }).click()]);
  expect(saved.postDataJSON()).toMatchObject(typed);
  await expect(clue).toContainText("Railway line");

  await page.goto("/library");
  await page.locator("[data-testid=library-grid] button").filter({ hasText: "gps_riyadh.jpg" }).first().dblclick();
  const viewer = page.getByTestId("viewer");
  await viewer.getByRole("button", { name: "تدوير" }).click();
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(e2e, "screens", "p12-viewer.png") });
  const before = (await viewer.boundingBox())!;
  await page.mouse.move(before.x + before.width - 5, before.y + before.height - 5);
  await page.mouse.down();
  await page.mouse.move(before.x + before.width - 125, before.y + before.height - 65, { steps: 5 });
  await page.mouse.up();
  const after = (await viewer.boundingBox())!;
  expect(Math.round(before.width - after.width)).toBeCloseTo(120, -1);
  expect(Math.round(before.height - after.height)).toBeCloseTo(60, -1);
  left.push(...(await leftovers(page)).map((x) => `viewer: ${x}`));
  expect(left).toEqual([]);

  // --- the report
  const job = await (await request.post("/api/report", { data: { title: "تقرير" } })).json();
  const made = path.join(e2e, "cases");
  const report = () => fs.readdirSync(made, { recursive: true }).map(String).filter((f) => /report-[^\\/]*\.md$/.test(f)).map((f) => path.join(made, f)).filter((f) => fs.readFileSync(f, "utf8").includes("تقرير"));
  expect(job.id).toBeTruthy();
  await expect.poll(() => report().length, { timeout: 90_000 }).toBe(1);
  expect(fs.readFileSync(report()[0], "utf8")).toContain("بصمة");

  // --- and back
  await page.goto("/settings");
  await page.getByRole("radio", { name: "English" }).click();
  await expect(html).toHaveAttribute("dir", "ltr");
  await expect(page.getByRole("heading", { name: "Settings", level: 1 })).toBeVisible();
  expect(errors).toEqual([]);
});
