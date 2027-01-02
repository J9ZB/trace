// Opens the built website the way Cloudflare serves it (same headers), takes pictures and checks it.
// Run from frontend/:  node ../website/check.mjs <folder for the pictures>
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { readFileSync, existsSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const req = createRequire(process.cwd() + "/package.json");
const { chromium } = req("@playwright/test");
const dist = fileURLToPath(new URL("./dist/", import.meta.url));
const out = process.argv[2];
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".webp": "image/webp", ".jpg": "image/jpeg", ".woff2": "font/woff2" };
const headers = Object.fromEntries(readFileSync(join(dist, "_headers"), "utf8").split("/assets/*")[0].split("\n").filter((l) => l.startsWith("  ")).map((l) => [l.slice(0, l.indexOf(":")).trim(), l.slice(l.indexOf(":") + 1).trim()]));
const server = createServer((q, r) => {
  const path = q.url === "/" ? "/index.html" : q.url.split("?")[0];
  const file = resolve(join(dist, path));
  if (!file.startsWith(resolve(dist)) || !existsSync(file)) return r.writeHead(404).end();
  r.writeHead(200, { ...headers, "content-type": types[extname(file)] ?? "application/octet-stream" }).end(readFileSync(file));
}).listen(4871, "127.0.0.1");
const browser = await chromium.launch();
let bad = 0;
const check = (name, ok, more = "") => { if (!ok) bad++; console.log(ok ? "ok  " : "FAIL", name, more); };
await Promise.all([["pc", 1440, 900], ["wide", 1920, 1080], ["tablet", 820, 1180], ["phone", 390, 844], ["small", 320, 640]].map(async ([name, width, height]) => {
  const page = await browser.newPage({ viewport: { width, height } });
  const errors = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("response", (r) => r.status() >= 400 && errors.push(r.url()));
  await page.goto("http://127.0.0.1:4871/");
  await page.waitForTimeout(1900);
  if (out) await page.screenshot({ path: join(out, `${name}-top.png`) });
  if (out && name === "pc") {
    await page.setViewportSize({ width: 1200, height: 630 });
    await page.screenshot({ path: join(out, "share.png") });
    await page.setViewportSize({ width, height });
  }
  check(`${name}: starts with Belgium`, /^Belgium \d+%$/.test(await page.locator("#best").innerText()), await page.locator("#best").innerText());
  for (const [n, want] of ["Kontaktlinsen", "Austria", "Marktplatz", "49 points"].entries()) {
    const step = page.locator("#walk button").nth(n);
    await step.click();
    await page.waitForTimeout(n > 1 ? 2100 : 800);
    const told = await page.locator("#walk > li > div:visible").allInnerTexts();
    check(`${name}: step ${n + 1}`, told.length === 1 && told[0].includes(want) && (await page.locator(".stage").getAttribute("data-step")) === String(n), n === 1 ? told[0].split("\n").slice(-15).join(" ") : "");
    const clear = await page.evaluate((i) => {
      const s = document.querySelector(".stage").getBoundingClientRect(), b = document.querySelectorAll("#walk button")[i].getBoundingClientRect();
      return b.left >= s.right || b.top >= s.bottom - 2;
    }, n);
    check(`${name}: step ${n + 1} is not under the photo`, clear);
    if (out && (name === "pc" || name === "phone")) await page.locator(".case").screenshot({ path: join(out, `${name}-step${n + 1}.png`) });
  }
  await page.locator("#walk button").first().click();
  await page.waitForTimeout(900); // the page is still scrolling
  await page.getByRole("button", { name: "Left", exact: true }).click();
  check(`${name}: one side of the road at a time`, (await page.getByRole("button", { name: "Right", exact: true }).getAttribute("aria-pressed")) === "false");
  check(`${name}: the answer changes`, !(await page.locator("#best").innerText()).startsWith("Belgium"), await page.locator("#best").innerText());
  await page.getByRole("button", { name: "Right", exact: true }).click();
  await page.locator("#wipe").focus();
  await page.keyboard.press("ArrowRight");
  check(`${name}: the line moves with the keys`, (await page.locator(".pair").evaluate((e) => e.style.getPropertyValue("--cut"))) === "53%");
  if (name === "phone" || name === "small" || name === "tablet") {
    await page.locator("#burger").click();
    check(`${name}: the menu opens`, await page.locator("#menu").isVisible());
    if (out) await page.screenshot({ path: join(out, `${name}-menu.png`) });
    await page.keyboard.press("Escape");
    check(`${name}: and closes`, !(await page.locator("#menu").isVisible()));
  }
  await page.getByRole("button", { name: "Clear all" }).click();
  check(`${name}: clear all`, (await page.locator("#best").innerText()) === "Pick something you see" && (await page.locator("#clues [aria-pressed=true]").count()) === 0);
  await page.locator('#clues [data-id="speech:fr"]').click();
  await page.locator('#clues [data-id="speech:de"]').click();
  await page.locator('#clues [data-id="side:R"]').click();
  await page.locator("#sun-high").scrollIntoViewIfNeeded();
  await page.waitForTimeout(3600);
  // the same place, day and time as in the program's own picture: 42.9 degrees
  check(`${name}: the sun over Giza`, (await page.locator("#sun-high").innerText()) === "The sun is 43\u00b0 high", await page.locator("#sun-more").innerText());
  await page.locator("#time").fill("60");
  check(`${name}: the sun goes down`, (await page.locator("#sun-high").innerText()) === "The sun is down");
  await page.locator("#time").fill("570");
  await page.locator("#spin").focus();
  await page.keyboard.press("Home"); // it turns by itself until you touch it
  await page.keyboard.press("ArrowRight");
  check(`${name}: the model turns`, await page.locator('#model[data-view="1"]').waitFor({ timeout: 10_000 }).then(() => true, () => false));
  await page.locator("#questions summary").first().click();
  await page.waitForTimeout(350);
  check(`${name}: a question opens`, await page.locator("#questions details p").first().isVisible());
  for (const tab of await page.getByRole("tab").all()) {
    await tab.click();
    await page.waitForTimeout(out && (name === "pc" || name === "phone") ? 700 : 150);
    const pic = page.locator("#" + (await tab.getAttribute("aria-controls")) + " img");
    check(`${name}: screen ${await tab.innerText()}`, await pic.evaluate(async (i) => { await i.decode(); return i.currentSrc.includes(innerWidth <= 768 ? "/near-" : "/screen-") && i.naturalWidth > 900; }));
    if (out && (name === "pc" || name === "phone")) await page.locator(".tools").screenshot({ path: join(out, `${name}-${await tab.getAttribute("id")}.png`) });
  }
  await page.getByRole("tab").first().click();
  const folded = page.locator(".groups summary").nth(1);
  const list = page.locator(".groups ul").nth(1);
  if (width <= 768) {
    check(`${name}: the tools start folded`, !(await list.isVisible()));
    await folded.click();
    await page.waitForTimeout(400);
  }
  check(`${name}: the tools can be read`, await list.isVisible());
  const gone = await page.locator('a[href^="#"]').evaluateAll((l) => l.filter((a) => !document.querySelector(a.hash)).length);
  check(`${name}: links on the page lead somewhere`, !gone);
  for (const img of await page.locator("img:visible").all()) await img.scrollIntoViewIfNeeded();
  await page.waitForTimeout(400);
  check(`${name}: all pictures load`, await page.locator("img:visible").evaluateAll((l) => l.every((i) => i.complete && i.naturalWidth)));
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check(`${name}: nothing sticks out sideways`, over === 0, String(over));
  if (out) {
    await page.evaluate(() => { document.activeElement?.blur(); scrollTo({ top: 0, behavior: "instant" }); });
    await page.screenshot({ path: join(out, `${name}.png`), fullPage: true });
  }
  check(`${name}: no errors`, !errors.length, errors.join(" | "));
  await page.close();
}));
await browser.close();
server.close();
process.exit(bad ? 1 : 0);
