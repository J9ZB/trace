import { expect, test, type Page } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const e2e = path.resolve(__dirname, "..", "..", ".e2e", process.env.TRACE_E2E_SLOT ?? "");
const fixtures = path.join(e2e, "fixtures", "phase3");

async function shot(page: Page, name: string) {
  await page.waitForTimeout(150); // let the canvas draw its next frame
  await page.screenshot({ path: path.join(e2e, "screens", `${name}.png`), fullPage: true });
}
const nav = (page: Page, name: string) => page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: new RegExp(`^${name}`) }).click();

/** Wait until the canvas has redrawn after the last change and has stopped moving (the side panel resizes it). */
async function settled(page: Page) {
  const read = () => page.evaluate(async () => {
    for (let i = 0; i < 2; i++) await new Promise(requestAnimationFrame);
    return JSON.stringify([window.__timeline?.hits() ?? [], window.__timeline?.ticks() ?? []]);
  });
  let prev = "";
  await expect.poll(async () => {
    const cur = await read();
    const stable = cur === prev && !cur.endsWith(",[]]");
    prev = cur;
    return stable;
  }, { intervals: [150] }).toBe(true);
}

/** The centre of a drawn timeline item on the page, with nothing lying over it. */
async function itemPoint(page: Page, match: (key: string) => boolean): Promise<[number, number]> {
  await expect.poll(() => page.evaluate(() => window.__timeline?.hits().length ?? 0)).toBeGreaterThan(0);
  await settled(page);
  const hits = await page.evaluate(() => window.__timeline!.hits());
  const h = hits.find((x) => match(x.key));
  expect(h, `item not drawn; drawn: ${hits.map((x) => x.key).join(",")}`).toBeTruthy();
  const box = (await page.getByTestId("timeline-canvas").boundingBox())!;
  const [px, py] = [box.x + h!.x + h!.w / 2, box.y + h!.y + h!.h / 2];
  // toasts float over the top-right of the page; dismiss them if they cover the item
  const covered = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.getAttribute("data-testid") !== "timeline-canvas", [px, py]);
  if (covered) {
    const close = page.getByTestId("toaster").getByRole("button", { name: "Dismiss" });
    // toasts also close on their own, so one can vanish between count() and click()
    for (let i = 0; i < 10 && (await close.count()); i++) await close.first().click({ timeout: 1000 }).catch(() => undefined);
  }
  return [px, py];
}

async function clickItem(page: Page, match: (key: string) => boolean) {
  await page.mouse.click(...(await itemPoint(page, match)));
}

async function importCsv(page: Page, file: string, tz = "Asia/Qatar") {
  await page.getByRole("button", { name: "Import events" }).click();
  await page.getByTestId("events-csv-input").setInputFiles(path.join(fixtures, file));
  await page.getByLabel("CSV timezone").fill(tz);
  await page.getByRole("button", { name: "Import", exact: true }).click();
}

test.describe.configure({ mode: "serial" });

test("phase 3 click-through: timeline lanes, flags, timezone, events, exports, 2,000 items at 60 fps", async ({ page }) => {
  test.setTimeout(240_000);
  const consoleErrors: string[] = [];
  page.on("console", (m) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && consoleErrors.push(m.text()));
  page.on("pageerror", (e) => consoleErrors.push(e.message));

  // --- case + two EXIF-dated photos
  await page.goto("/cases");
  await page.getByRole("button", { name: "New project" }).click();
  await page.getByLabel("Project name *").fill("E2E Phase 3");
  await page.getByLabel(/^Timezone/).fill("Asia/Qatar");
  await page.getByRole("button", { name: "Create and open" }).click();
  await expect(page).toHaveURL(/\/collect$/);
  await page.getByRole("radio", { name: "Project" }).click();
  await page.getByTestId("file-input").setInputFiles([path.join(fixtures, "late_capture.jpg"), path.join(fixtures, "early_capture.jpg")]);
  await expect(page.getByTestId("import-analysis")).toContainText("Metadata is ready", { timeout: 60_000 });

  // --- a manual post at 2024-05-10 11:00 Qatar (08:00Z) with both photos attached (same files → linked, not copied)
  await page.getByRole("tab", { name: "Add a post" }).click();
  await page.getByLabel("Platform").selectOption("x");
  await page.getByLabel("Handle").fill("timeline.subject");
  await page.getByLabel("Post text").fill("Two photos from the square #timeline");
  await page.getByLabel("Posted at").fill("2024-05-10T11:00:00");
  await page.getByLabel("Post timezone").fill("Asia/Qatar");
  await page.getByTestId("manual-files").setInputFiles([path.join(fixtures, "late_capture.jpg"), path.join(fixtures, "early_capture.jpg")]);
  await page.getByRole("button", { name: "Save post" }).click();
  await expect(page.getByTestId("manual-saved")).toContainText("2 attachment", { timeout: 30_000 });

  // --- timeline: 2 media + 1 post, capture-after-post flagged
  await nav(page, "Timeline");
  await expect(page.getByTestId("timeline-canvas")).toBeVisible();
  await expect(page.getByTestId("timeline-range")).toContainText("3 items");
  await expect(page.getByTestId("timeline-range")).toContainText("from 2024-05-09 10:00:00 UTC+3");
  await expect(page.getByTestId("timeline-range")).toContainText("to 2024-05-10 12:00:00 UTC+3, span 1 d 2 h");
  await expect(page.getByTestId("timeline-flags")).toContainText("1 item taken after posting");
  await shot(page, "p3-01-timeline-small");

  // hovering the connector end shows the gap; clicking the late photo shows the flag in the side panel
  const panel = page.getByTestId("timeline-panel");
  // the media with the later capture time is drawn further right: that is the flagged one
  const media = (await page.evaluate(() => window.__timeline!.hits())).filter((h) => h.key.startsWith("ev:")).sort((a, b) => b.x - a.x);
  const [lateKey, earlyKey] = [media[0].key, media[1].key];
  await clickItem(page, (k) => k === lateKey);
  await expect(panel).toContainText("taken 1 h after posting");
  await expect(panel).toContainText("which cannot be right");
  await expect(panel).toContainText("EXIF DateTimeOriginal");
  const [hx, hy] = await itemPoint(page, (k) => k === lateKey);
  await page.mouse.move(hx - 2, hy);
  await page.mouse.move(hx, hy);
  await expect(page.getByTestId("timeline-tooltip")).toContainText("Taken 1 h after it was posted");
  await shot(page, "p3-02-flag-selected");
  await clickItem(page, (k) => k === earlyKey);
  await expect(panel).toContainText("posted 1 d 1 h after it was taken");

  // --- by post time: both photos move to the post time
  await page.getByRole("radio", { name: "By time posted" }).click();
  await expect(page.getByTestId("timeline-range")).toContainText("from 2024-05-09 10:00:00 UTC+3"); // range still covers the capture times
  // the canvas redraws on its next frame, so wait for the new positions: both items, stacked at the same time
  await expect.poll(() => page.evaluate(() => {
    const xs = window.__timeline!.hits().filter((h) => h.key.startsWith("ev:")).map((h) => Math.round(h.x));
    return { items: xs.length, places: new Set(xs).size };
  })).toEqual({ items: 2, places: 1 });
  await shot(page, "p3-03-by-post-time");
  await page.getByRole("radio", { name: "By time taken" }).click();

  // --- external events from CSV (mixed timezones)
  await importCsv(page, "events_small.csv");
  await expect(page.getByTestId("timeline-range")).toContainText("7 items");
  await expect(page.getByTestId("timeline-range")).toContainText("from 2024-05-02 12:00:00 UTC+3"); // 09:00Z protest
  await clickItem(page, (k) => k.startsWith("event:"));
  await expect(panel).toContainText("Event");

  // --- timezone switch shifts every label by the offset
  const tickCheck = async (offsetH: number) => {
    await settled(page);
    const list = await page.evaluate(() => window.__timeline!.ticks());
    expect(list.length).toBeGreaterThan(2);
    for (const t of list.filter((x) => /^\d\d:\d\d$/.test(x.label))) {
      expect(t.label).toBe(new Date(t.t + offsetH * 3_600_000).toISOString().slice(11, 16));
    }
  };
  await page.getByRole("button", { name: "24 h" }).and(page.locator(":not([data-testid=clock-toggle])")).click();
  await tickCheck(3);
  await page.getByRole("radiogroup", { name: "Display timezone" }).getByRole("radio", { name: /^UTC/ }).click();
  await expect(page.getByTestId("timeline-range")).toContainText("from 2024-05-02 09:00:00 UTC to 2024-05-10 09:00:00 UTC");
  await expect.poll(async () => (await page.evaluate(() => window.__timeline!.ticks())).some((t) => /^\d\d:\d\d$/.test(t.label))).toBe(true);
  await tickCheck(0);
  await shot(page, "p3-04-utc-24h");
  await page.getByRole("radiogroup", { name: "Display timezone" }).getByRole("radio", { name: /^Project/ }).click();
  await expect(page.getByTestId("timeline-range")).toContainText("UTC+3");
  await tickCheck(3);
  await page.getByRole("button", { name: "Fit" }).click();

  // --- new event, rename, delete
  await page.getByRole("button", { name: "New event" }).click();
  const form = page.getByTestId("event-form");
  await form.getByLabel("Event title").fill("Examiner call");
  await form.getByLabel("Event start").fill("2024-05-07T15:00");
  await form.getByLabel("Event end").fill("2024-05-07T18:30");
  await form.getByRole("button", { name: "Add event" }).click();
  await expect(page.getByTestId("timeline-range")).toContainText("8 items");
  await expect.poll(() => page.evaluate(() => window.__timeline!.hits().filter((h) => h.key.startsWith("event:")).length)).toBe(5);
  const evKey = await page.evaluate(() => window.__timeline!.hits().map((h) => h.key).filter((k) => k.startsWith("event:")).sort((a, b) => Number(b.split(":")[1]) - Number(a.split(":")[1]))[0]);
  await clickItem(page, (k) => k === evKey);
  await expect(panel).toContainText("Examiner call");
  await expect(panel).toContainText("2024-05-07 15:00:00 UTC+3");
  await page.getByRole("toolbar").getByRole("button", { name: "Rename" }).click();
  await form.getByLabel("Event title").fill("Examiner call (renamed)");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(panel).toContainText("Examiner call (renamed)");
  await shot(page, "p3-05-event-selected");
  await page.getByRole("toolbar").getByRole("button", { name: "Delete" }).click();
  await expect(page.getByTestId("timeline-range")).toContainText("7 items");

  // --- remove a media item from the timeline and restore it
  await clickItem(page, (k) => k.startsWith("ev:"));
  await page.getByRole("button", { name: "Hide", exact: true }).click();
  await expect(page.getByTestId("timeline-range")).toContainText("6 items");
  await page.getByRole("button", { name: /Show hidden \(1\)/ }).click();
  await expect(page.getByTestId("timeline-range")).toContainText("7 items");

  // --- exports: CSV, JSON (with the until marker), PNG
  await page.getByRole("group", { name: "Export" }).getByRole("button", { name: "CSV" }).click();
  const exp = page.getByTestId("timeline-exported");
  await expect(exp).toContainText(".csv");
  const csvUrl = await exp.getByRole("link", { name: "Download" }).getAttribute("href");
  const csv = (await (await page.request.get(csvUrl!)).text()).replace(/^\uFEFF/, "");
  const lines = csv.trim().split("\n");
  expect(lines[0]).toBe("key,lane,kind,placed_utc,time_utc,time_end_utc,time_source,weak,post_time_utc,gap_seconds,flag,title,text,evidence_id,sha256,post_id,event_id,account");
  expect(lines).toHaveLength(8);
  expect(csv).toContain("capture_after_post");

  await page.getByRole("button", { name: "Fit" }).click();
  await page.getByRole("button", { name: "End line" }).click();
  await expect(page.getByTestId("timeline-until")).toBeVisible();
  // drag the marker's handle (on the axis, 75 % across) to 40 % across: before the photos and the post
  {
    const close = page.getByTestId("toaster").getByRole("button", { name: "Dismiss" });
    // toasts also close on their own, so one can vanish between count() and click()
    for (let i = 0; i < 10 && (await close.count()); i++) await close.first().click({ timeout: 1000 }).catch(() => undefined);
    const cb = (await page.getByTestId("timeline-canvas").boundingBox())!;
    const inner = cb.width - 96;
    const hy = cb.y + 40 - 9;
    await page.mouse.move(cb.x + 96 + inner * 0.75, hy);
    await page.mouse.down();
    await page.mouse.move(cb.x + 96 + inner * 0.6, hy, { steps: 4 });
    await page.mouse.move(cb.x + 96 + inner * 0.4, hy, { steps: 4 });
    await page.mouse.up();
  }
  await expect(page.getByTestId("timeline-until")).toContainText(": 4 of 7 items");
  await page.getByRole("group", { name: "Export" }).getByRole("button", { name: "JSON" }).click();
  await expect(exp).toContainText(".json");
  const doc = await (await page.request.get((await exp.getByRole("link", { name: "Download" }).getAttribute("href"))!)).json();
  const untilText = (await page.getByTestId("timeline-until").textContent())!;
  const before = Number(untilText.match(/: ([\d,]+) of/)![1].replace(/,/g, ""));
  expect(doc.count).toBe(before);
  expect(doc.count).toBeLessThan(7);
  expect(doc.items.every((i: { placed_utc: string }) => i.placed_utc <= doc.until)).toBe(true);
  await shot(page, "p3-06-until-marker");
  await page.getByRole("button", { name: "Remove end line" }).click();

  await page.getByRole("group", { name: "Export" }).getByRole("button", { name: "PNG" }).click();
  await expect(exp).toContainText(".png");
  const pngUrl = (await exp.getByRole("link", { name: "Download" }).getAttribute("href"))!;
  const colours = await page.evaluate(async (u) => {
    const img = new Image();
    img.src = u;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.width;
    c.height = img.height;
    const ctx = c.getContext("2d")!;
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    const set = new Set<number>();
    for (let i = 0; i < d.length; i += 4 * 97) set.add((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]);
    return { w: img.width, h: img.height, colours: set.size };
  }, pngUrl);
  expect(colours.w).toBeGreaterThan(800);
  expect(colours.colours).toBeGreaterThan(30); // not blank

  await page.getByRole("button", { name: "Legend" }).click();
  await expect(page.getByTestId("timeline-legend")).toContainText("Taken after posting");
  await shot(page, "p3-07-legend-exported");
  await page.getByRole("button", { name: "Legend" }).click();

  // --- 2,000 synthetic events: smooth panning
  await importCsv(page, "events_2000.csv", "UTC");
  await expect(page.getByTestId("timeline-range")).toContainText("2,007 items", { timeout: 30_000 });
  await page.getByRole("button", { name: "Fit" }).click();
  await shot(page, "p3-08-2000-fit");

  const measure = async () =>
    page.evaluate(async () => {
      const c = document.querySelector<HTMLCanvasElement>("[data-testid=timeline-canvas]")!;
      const r = c.getBoundingClientRect();
      const y = r.top + 200;
      const s = window.__timelineStats!;
      const draws0 = s.draws;
      const ms0 = s.totalMs;
      s.maxMs = 0;
      const opts = (x: number, buttons: number) => ({ clientX: x, clientY: y, pointerId: 7, buttons, bubbles: true, pointerType: "mouse" });
      c.dispatchEvent(new PointerEvent("pointerdown", opts(r.left + 900, 1)));
      const frames: number[] = [];
      let x = r.left + 900;
      await new Promise<void>((done) => {
        let last = performance.now();
        const step = (now: number) => {
          frames.push(now - last);
          last = now;
          x += frames.length < 90 ? -6 : 6;
          c.dispatchEvent(new PointerEvent("pointermove", opts(x, 1)));
          if (frames.length < 180) requestAnimationFrame(step);
          else done();
        };
        requestAnimationFrame(step);
      });
      c.dispatchEvent(new PointerEvent("pointerup", opts(x, 0)));
      const sorted = frames.slice(5).sort((a, b) => a - b);
      const avg = sorted.reduce((a, b) => a + b, 0) / sorted.length;
      return {
        fps: 1000 / avg,
        p95: sorted[Math.floor(sorted.length * 0.95)],
        draws: s.draws - draws0,
        avgDrawMs: (s.totalMs - ms0) / Math.max(1, s.draws - draws0),
        maxDrawMs: s.maxMs,
        visible: s.visible,
        items: s.items,
      };
    });

  const all = await measure(); // everything in view
  await page.getByRole("button", { name: "24 h" }).and(page.locator(":not([data-testid=clock-toggle])")).click();
  const day = await measure(); // dense 24 h window
  console.log("pan perf (fit-all):", JSON.stringify(all));
  console.log("pan perf (24 h):", JSON.stringify(day));
  for (const r of [all, day]) {
    expect(r.items).toBe(2007);
    expect(r.draws).toBeGreaterThanOrEqual(170); // redrawn on (almost) every frame while panning
    expect(r.fps).toBeGreaterThanOrEqual(55);
    expect(r.p95).toBeLessThan(25);
    expect(r.avgDrawMs).toBeLessThan(8); // half a 60 fps frame budget
  }
  await shot(page, "p3-09-2000-24h");

  // the minimap drags the view
  const before24 = await page.evaluate(() => window.__timeline!.ticks()[0]?.t);
  const cb = (await page.getByTestId("timeline-canvas").boundingBox())!;
  await page.mouse.click(cb.x + cb.width - 60, cb.y + cb.height - 22);
  await expect.poll(() => page.evaluate(() => window.__timeline!.ticks()[0]?.t)).not.toBe(before24);

  expect(consoleErrors).toEqual([]);
});
