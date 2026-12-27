import { expect, test, type Page } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const e2e = path.resolve(__dirname, "..", "..", ".e2e", process.env.TRACE_E2E_SLOT ?? "");
const fx = (p: string) => path.join(e2e, "fixtures", p);
const SCREENS = ["cases", "collect", "library", "analysis", "texts", "objects", "board", "timeline", "audio", "terrain", "landmark", "browser", "session", "settings", "log"];
const SIZES = [{ width: 1440, height: 900 }, { width: 1024, height: 768 }];

test.use({ actionTimeout: 20_000 });

/** Through the menu, like a person: no full reload for every screen. */
async function open(page: Page, screen: string) {
  await page.getByRole("navigation", { name: "Main" }).locator(`a[href="/${screen}"]`).click();
  await expect(page).toHaveURL(new RegExp(`/${screen}`));
}

async function waitJobs(page: Page) {
  await expect.poll(async () => {
    const r = await (await page.request.get("/api/jobs")).json();
    const jobs = (Array.isArray(r) ? r : r.items ?? r.jobs) as { status: string }[];
    return jobs.filter((j) => ["queued", "running", "pending"].includes(j.status)).length;
  }, { timeout: 90_000 }).toBe(0);
}

/** Every visible piece of text with less than 4.5:1 contrast (3:1 when large). Disabled controls do not count. */
const lowContrast = (page: Page) => page.evaluate(() => {
  const cv = document.createElement("canvas");
  cv.width = cv.height = 1;
  const g = cv.getContext("2d", { willReadFrequently: true })!;
  const seen = new Map<string, number[]>();
  const rgba = (c: string) => {
    if (!seen.has(c)) {
      g.clearRect(0, 0, 1, 1);
      g.fillStyle = c;
      g.fillRect(0, 0, 1, 1);
      const d = g.getImageData(0, 0, 1, 1).data;
      seen.set(c, [d[0], d[1], d[2], d[3] / 255]);
    }
    return seen.get(c)!;
  };
  const over = (a: number[], b: number[]) => [0, 1, 2].map((i) => a[i] * a[3] + b[i] * (1 - a[3]));
  const lum = (c: number[]) => {
    const [r, gr, b] = c.map((v) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * gr + 0.0722 * b;
  };
  const bad = new Map<string, string>();
  let checked = 0;
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) {
    const text = walk.currentNode.textContent!.trim();
    const el = walk.currentNode.parentElement!;
    if (!text || el.closest("script,style,option,[disabled],[aria-disabled=true],.pointer-events-none")) continue;
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    if (!r.width || !r.height || r.width <= 1 || st.visibility === "hidden") continue;
    const chain: HTMLElement[] = [];
    for (let e: HTMLElement | null = el; e; e = e.parentElement) chain.push(e);
    let bg = [25, 25, 25];
    let alpha = 1;
    for (const e of chain.reverse()) {
      const s = getComputedStyle(e);
      // the lamp is a gradient: test against its brightest colour
      bg = e.classList.contains("lamp") ? rgba("#2f3ce0").slice(0, 3) : over(rgba(s.backgroundColor), bg);
      alpha *= Number(s.opacity);
    }
    if (alpha < 0.05) continue; // hidden until hover
    const ink = rgba(st.color);
    const fg = over([ink[0], ink[1], ink[2], ink[3] * alpha], bg);
    const [a, b] = [lum(fg), lum(bg)];
    const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    const px = parseFloat(st.fontSize);
    const need = px >= 24 || (px >= 18.66 && Number(st.fontWeight) >= 700) ? 3 : 4.5;
    checked++;
    if (ratio < need) bad.set(`${ratio.toFixed(2)} "${text.slice(0, 40)}" on rgb(${bg.map(Math.round)}) .${String(el.className).slice(0, 80)}`, "");
  }
  return { checked, bad: [...bad.keys()] };
});

/** Things that stick out of the window or push it sideways. */
const overflow = (page: Page) => page.evaluate(() => {
  const main = document.querySelector("main")!;
  return { page: document.documentElement.scrollWidth - innerWidth, main: main.scrollWidth - main.clientWidth };
});

test("phase 7D: every screen at two sizes, contrast, keys, jobs and reduced motion", async ({ page }) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route(/https:\/\/.*(tile|openstreetmap|arcgis)/, (r) => r.abort());

  const post = async (url: string, data: unknown) => {
    const r = await page.request.post(url, { data });
    expect(r.ok(), `${url}: ${await r.text()}`).toBe(true);
    return r.json();
  };
  await post("/api/cases", { name: "Harbour photos", description: "Design check", timezone_default: "Asia/Riyadh", examiner_name: "E2E Examiner" });
  await post("/api/evidence/import-paths", { paths: ["phase1", "phase3/early_capture.jpg", "phase3/late_capture.jpg", "phase5", "phase7", "phase4/frames.mp4"].map(fx) });
  await waitJobs(page);
  await post("/api/collect/platform-export", { platform: "facebook", path: fx("phase2/facebook_export.zip") });
  await waitJobs(page);

  // --- every built screen at both sizes
  const problems: string[] = [];
  let checked = 0;
  await page.goto("/cases");
  for (const size of SIZES) {
    await page.setViewportSize(size);
    for (const s of SCREENS) {
      await open(page, s);
      await page.waitForTimeout(1000);
      await page.screenshot({ path: path.join(e2e, "screens", `d-${size.width}-${s}.png`) });
      const c = await lowContrast(page);
      checked += c.checked;
      problems.push(...c.bad.map((b) => `${size.width} ${s} contrast ${b}`));
      if (s === "timeline") {
        const bottom = await page.getByTestId("timeline-canvas").evaluate((e) => e.getBoundingClientRect().bottom);
        const bar = await page.getByTestId("tz-label").evaluate((e) => e.closest("footer")!.getBoundingClientRect().top);
        if (bottom > bar) problems.push(`${size.width} timeline: the overview bar is ${Math.round(bottom - bar)} px below the window`);
      }
      const o = await overflow(page);
      if (o.page > 0 || o.main > 0) problems.push(`${size.width} ${s} is wider than the window: ${JSON.stringify(o)}`);
    }
  }
  console.log(`contrast: ${checked} texts checked`);
  expect(checked).toBeGreaterThan(1000);
  expect.soft(problems.join("\n")).toBe("");

  // --- keyboard: numbers open screens, but not while typing; ? lists the shortcuts
  await page.setViewportSize(SIZES[0]);
  await page.goto("/cases");
  await page.keyboard.press("3");
  await expect(page).toHaveURL(/\/library/);
  await page.getByPlaceholder(/Search name/).fill("4");
  await page.getByPlaceholder(/Search name/).press("2");
  await expect(page).toHaveURL(/\/library/);
  await page.getByPlaceholder(/Search name/).blur();
  await page.keyboard.press("?");
  await expect(page.getByTestId("shortcuts")).toBeVisible();
  await page.screenshot({ path: path.join(e2e, "screens", "d-shortcuts.png") });
  await page.keyboard.press("2"); // a dialog is open: stay here
  await expect(page).toHaveURL(/\/library/);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("shortcuts")).toBeHidden();

  // --- jobs dock
  await page.getByTestId("job-tray").getByRole("button").first().click();
  await expect(page.getByRole("region", { name: "Jobs" })).toBeVisible();
  await page.screenshot({ path: path.join(e2e, "screens", "d-jobs.png") });

  // --- the lamp sweeps once, and stands still when the PC asks for less motion
  const moving = () => page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running").map((a) => (a as CSSAnimation).animationName ?? "transition"));
  await page.goto("/cases");
  await expect(page.locator(".lamp").first()).toBeVisible();
  expect(await page.locator(".lamp").first().evaluate((e) => getComputedStyle(e).animationName)).toBe("lamp-sweep");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.reload();
  for (const s of SCREENS) {
    await open(page, s);
    await page.waitForTimeout(150);
    expect(await moving(), s).toEqual([]);
    const timed = await page.evaluate(() => [...document.querySelectorAll("*")].filter((e) => {
      const c = getComputedStyle(e);
      return c.animationName !== "none" || c.transitionDuration.split(",").some((d) => parseFloat(d) > 0.001);
    }).length);
    expect(timed, `${s}: elements that could still move`).toBe(0);
  }
  expect(errors).toEqual([]);
});

test("changing case: no window, picture or list of the old case stays", async ({ page }) => {
  test.setTimeout(90_000);
  const make = async (name: string, file: string) => {
    const r = await page.request.post("/api/cases", { data: { name, description: "", timezone_default: "UTC", examiner_name: "E2E" } });
    expect(r.ok()).toBe(true);
    expect((await page.request.post("/api/evidence/import-paths", { data: { paths: [fx(file)] } })).ok()).toBe(true);
    await waitJobs(page);
  };
  await make("Switch second", "phase3/late_capture.jpg");
  await make("Switch first", "phase4/clone.png");

  const strip = page.getByRole("list", { name: "Newest files" }).locator("img");
  const picture = () => strip.evaluate(async (i: HTMLImageElement) => { await i.decode(); return [i.src, i.naturalWidth, i.naturalHeight]; });
  await page.goto("/cases");
  await expect(strip).toHaveCount(1);
  const before = await picture();
  await page.getByRole("button", { name: "Open clone.png" }).click();
  await page.getByTestId("evidence-drawer").getByRole("button", { name: "Open in viewer" }).click();
  await expect(page.getByTestId("viewer")).toBeVisible();

  await page.keyboard.press("Control+k");
  await page.keyboard.type("Open project Switch second");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: "Switch second" })).toBeVisible();
  await expect(page.getByTestId("viewer")).toBeHidden();
  await expect(page.getByRole("button", { name: "Open late_capture.jpg" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Open clone.png" })).toHaveCount(0);
  const after = await picture();
  expect(after[0]).not.toBe(before[0]);
  const bytes = await page.evaluate(async (u) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", await (await fetch(u)).arrayBuffer()))].join(), after[0] as string);
  const fresh = await page.evaluate(async () => [...new Uint8Array(await crypto.subtle.digest("SHA-256", await (await fetch("/api/evidence/1/thumb", { cache: "no-store" })).arrayBuffer()))].join());
  expect(bytes).toBe(fresh);
});
