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
for (const [name, width, height] of [["pc", 1440, 900], ["wide", 1920, 1080], ["tablet", 820, 1180], ["phone", 390, 844], ["small", 320, 640]]) {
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
  await page.getByRole("button", { name: "Left", exact: true }).click();
  check(`${name}: one side of the road at a time`, (await page.getByRole("button", { name: "Right", exact: true }).getAttribute("aria-pressed")) === "false");
  check(`${name}: the answer changes`, !(await page.locator("#best").innerText()).startsWith("Belgium"), await page.locator("#best").innerText());
  await page.getByRole("button", { name: "Right", exact: true }).click();
  await page.locator("#wipe").focus();
  await page.keyboard.press("ArrowRight");
  check(`${name}: the line moves with the keys`, (await page.locator(".pair").evaluate((e) => e.style.getPropertyValue("--cut"))) === "53%");
  for (const img of await page.locator("img").all()) await img.scrollIntoViewIfNeeded();
  await page.waitForTimeout(400);
  check(`${name}: all pictures load`, await page.locator("img").evaluateAll((l) => l.every((i) => i.complete && i.naturalWidth)));
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check(`${name}: nothing sticks out sideways`, over === 0, String(over));
  if (out) {
    await page.evaluate(() => { document.activeElement?.blur(); scrollTo({ top: 0, behavior: "instant" }); });
    await page.screenshot({ path: join(out, `${name}.png`), fullPage: true });
  }
  check(`${name}: no errors`, !errors.length, errors.join(" | "));
  await page.close();
}
await browser.close();
server.close();
process.exit(bad ? 1 : 0);
