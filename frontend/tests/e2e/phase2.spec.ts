import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const e2e = path.resolve(__dirname, "..", "..", ".e2e", process.env.TRACE_E2E_SLOT ?? "");
const fixtures = path.join(e2e, "fixtures", "phase2");
async function shot(page: Page, name: string) {
  await page.waitForFunction(() =>
    [...document.images].filter((i) => { const r = i.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight && r.width > 0; }).every((i) => i.complete),
  );
  await page.screenshot({ path: path.join(e2e, "screens", `${name}.png`), fullPage: true });
}
const nav = (page: Page, name: string) => page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: new RegExp(`^${name}`) }).click();

/** Serves the synthetic capture site; /go redirects to /index.html so the redirect chain is exercised. */
function serveSite(root: string): Promise<{ url: string; close: () => void }> {
  const types: Record<string, string> = { ".html": "text/html; charset=utf-8", ".png": "image/png", ".mp4": "video/mp4" };
  const server = http.createServer((req, res) => {
    const p = (req.url ?? "/").split("?")[0];
    if (p === "/go") {
      res.writeHead(302, { Location: "/index.html" });
      res.end();
      return;
    }
    const file = path.join(root, p === "/" ? "index.html" : decodeURIComponent(p.slice(1)));
    if (!file.startsWith(root) || !fs.existsSync(file)) {
      res.writeHead(404);
      res.end("not found");
      return;
    }
    res.writeHead(200, { "Content-Type": types[path.extname(file)] ?? "application/octet-stream", "X-Trace-Test": "yes" });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() })));
}

test.describe.configure({ mode: "serial" });

test("phase 2 click-through: export import → posts → drawers → capture → manual post → session", async ({ page }) => {
  test.setTimeout(240_000);
  const consoleErrors: string[] = [];
  page.on("console", (m) => m.type() === "error" && !/tile\.openstreetmap\.org|Failed to load resource/.test(m.text()) && consoleErrors.push(m.text()));
  page.on("pageerror", (e) => consoleErrors.push(e.message));
  const site = await serveSite(path.join(fixtures, "capture_site"));

  try {
    // --- new case
    await page.goto("/cases");
    await page.getByRole("button", { name: "New case" }).click();
    await page.getByLabel("Case name *").fill("E2E Phase 2");
    await page.getByLabel("Case timezone").fill("Asia/Qatar");
    await page.getByRole("button", { name: "Create and open" }).click();
    await expect(page).toHaveURL(/\/collect$/);
    await expect(page.getByTestId("subject-card")).toContainText("No subject account");

    // --- Facebook export zip
    await page.getByRole("tab", { name: "Facebook export" }).click();
    await expect(page).toHaveURL(/tab=facebook/);
    await page.getByTestId("export-zip-input").setInputFiles(path.join(fixtures, "facebook_export.zip"));
    const report = page.getByTestId("export-report");
    await expect(report).toBeVisible({ timeout: 60_000 });
    await expect(report).toContainText("@trace.fixture.remi");
    await expect(report).toContainText("Trace Fixture Rémi"); // mojibake repaired
    await expect(report.getByText("New posts", { exact: true }).locator("..")).toContainText("10");
    await expect(report.getByText("Missing media", { exact: true }).locator("..")).toContainText("1");
    await expect(report).toContainText("Café au lait ☕ — مرحبا بالعالم 🌍");
    await expect(page.getByTestId("import-analysis")).toContainText("Metadata analysis finished", { timeout: 120_000 });
    await shot(page, "p2-01-facebook-report");

    // --- posts in the Library
    await report.getByRole("link", { name: "Open posts in Library" }).click();
    await expect(page).toHaveURL(/\/library\?view=posts&account=\d+/);
    const posts = page.getByTestId("posts-list");
    await expect(posts.getByTestId("post-card")).toHaveCount(10);
    await expect(posts.getByTestId("post-card").first()).toContainText("Café au lait");
    await shot(page, "p2-02-library-posts");

    await page.getByLabel("Search posts").fill("souq");
    await expect(posts.getByTestId("post-card")).toHaveCount(1);
    await expect(posts.getByTestId("post-card")).toContainText("Souq Waqif");
    await page.getByLabel("Search posts").fill("");
    await page.getByLabel("Media", { exact: true }).selectOption("true");
    await expect(posts.getByTestId("post-card")).toHaveCount(6);
    await page.getByLabel("Media", { exact: true }).selectOption("false");
    await expect(posts.getByTestId("post-card")).toHaveCount(4); // three text posts + the post whose only photo is missing
    await page.getByLabel("Media", { exact: true }).selectOption("");

    // --- post drawer: photo post with export metadata
    await posts.getByTestId("post-card").filter({ hasText: "Two photos from the market" }).getByRole("button").first().click();
    const pd = page.getByTestId("post-drawer");
    await expect(pd).toBeVisible();
    await expect(pd.getByTestId("post-text")).toHaveText("Two photos from the market");
    await expect(pd.getByTestId("post-media")).toHaveCount(2);
    await expect(pd.getByTestId("post-media").first()).toContainText("taken");
    await expect(pd).toContainText("what the platform export recorded");
    await shot(page, "p2-03-post-drawer");

    // --- from the post into the evidence drawer: provenance section
    await pd.getByTestId("post-media").first().getByRole("button").click();
    const ed = page.getByTestId("evidence-drawer");
    await expect(ed).toBeVisible();
    const prov = ed.getByTestId("evidence-provenance");
    await expect(prov).toContainText("@trace.fixture.remi");
    // this photo is in the post and in the album, so it links to both
    await expect(prov.getByTestId("evidence-post-link")).toHaveCount(2);
    await expect(prov.getByTestId("evidence-post-link").first()).toContainText("Two photos from the market");
    await expect(prov).toContainText("Recorded by the platform export");
    await expect(ed).toContainText("Facebook export media_metadata taken_timestamp");
    await shot(page, "p2-04-evidence-provenance");
    await page.keyboard.press("Escape");
    await expect(ed).toBeHidden();
    // the first drawer's layer is released after its close transition; a second Escape then closes the post drawer
    await expect(async () => {
      await page.keyboard.press("Escape");
      await expect(pd).toBeHidden({ timeout: 300 });
    }).toPass({ timeout: 5_000 });

    // --- Media view filtered to the account
    await page.getByRole("tab", { name: /^Media/ }).click();
    await expect(page).toHaveURL(/\/library\?account=\d+$/);
    await expect(page.getByText(/item.* match the filters/)).toBeVisible();

    // --- Instagram export from the extracted folder
    await nav(page, "Collect");
    await page.getByRole("tab", { name: "Instagram / TikTok export" }).click();
    await page.getByRole("radio", { name: "Instagram" }).click();
    await page.getByTestId("export-folder-input").setInputFiles(path.join(fixtures, "instagram_export"));
    await expect(report).toBeVisible({ timeout: 60_000 });
    await expect(report).toContainText("@trace_fixture_ig");
    await expect(report.getByText("New posts", { exact: true }).locator("..")).toContainText("4");
    await shot(page, "p2-05-instagram-report");

    // --- URL capture of the local fixture site through a redirect, with media download
    await page.getByRole("tab", { name: "URL capture" }).click();
    await page.getByLabel("URL", { exact: true }).fill(`${site.url}/go`);
    await page.getByLabel("Subject account").selectOption({ label: "Facebook · @trace.fixture.remi (Trace Fixture Rémi)" });
    await page.getByRole("button", { name: "Capture", exact: true }).click();
    const card = page.getByTestId("capture-card").first();
    await expect(card).toBeVisible({ timeout: 90_000 });
    await expect(card).toContainText("Trace capture fixture");
    await expect(card).toContainText(`${site.url}/index.html`);
    await expect(card).toContainText("200");
    await expect(card).toContainText("1 redirect");
    for (const b of ["Screenshot (PNG)", "HTML", "MHTML archive", "capture.json"]) await expect(card.getByRole("button", { name: b, exact: true })).toBeVisible();
    await shot(page, "p2-06-capture");
    await card.getByRole("button", { name: "MHTML archive" }).click();
    await expect(ed).toBeVisible();
    await expect(ed.getByTestId("evidence-provenance")).toContainText("MHTML archive of");
    await expect(ed).toContainText(/[0-9a-f]{64}/);
    await page.keyboard.press("Escape");

    // --- manual post entry with a screenshot attachment
    await page.getByRole("tab", { name: "Manual post entry" }).click();
    await page.getByLabel("Platform").selectOption("x");
    await page.getByLabel("Handle").fill("@manual.subject");
    await page.getByLabel("Display name").fill("Manual Subject");
    await page.getByLabel("Post URL").fill("https://x.com/manual.subject/status/1");
    await page.getByLabel("Post text").fill("Seen on screen — نص يدوي");
    await page.getByLabel("Posted at").fill("2024-05-02T21:30:00");
    await page.getByLabel("Post timezone").fill("Asia/Qatar");
    await page.getByTestId("manual-files").setInputFiles(path.join(fixtures, "capture_site", "pic.png"));
    await page.getByRole("button", { name: "Save post" }).click();
    const saved = page.getByTestId("manual-saved");
    await expect(saved).toBeVisible({ timeout: 30_000 });
    await expect(saved).toContainText("@manual.subject");
    await expect(saved).toContainText("2024-05-02T18:30:00"); // 21:30 in Qatar (UTC+3) stored as UTC
    await expect(saved).toContainText("1 attachment");
    await shot(page, "p2-07-manual-post");

    // --- captures view in the Library
    await nav(page, "Library");
    await page.getByRole("tab", { name: /^Captures/ }).click();
    await expect(page.getByTestId("captures-list").getByTestId("capture-card")).toHaveCount(1);
    await expect(page.getByRole("tab", { name: /^Captures/ })).toContainText("1");
    await shot(page, "p2-08-library-captures");

    // --- Session: subject accounts and an examination session
    await nav(page, "Session");
    const rows = page.getByTestId("account-row");
    await expect(rows).toHaveCount(3);
    await expect(rows.filter({ hasText: "@trace.fixture.remi" })).toContainText("10 posts");
    await expect(rows.filter({ hasText: "@trace.fixture.remi" })).toContainText("1 capture");
    await rows.filter({ hasText: "@trace.fixture.remi" }).getByRole("button", { name: "Set as current" }).click();
    await expect(rows.filter({ hasText: "@trace.fixture.remi" })).toContainText("current subject");
    await expect(page.getByTestId("subject-card")).toContainText("@trace.fixture.remi");

    await page.getByRole("button", { name: "Add account" }).click();
    const form = page.getByTestId("account-form");
    await form.getByLabel("Account platform").selectOption("tiktok");
    await form.getByLabel("Account handle").fill("@added.by.hand");
    await form.getByRole("button", { name: "Add account" }).click();
    await expect(rows).toHaveCount(4);

    await page.getByLabel("Session notes").fill("E2E review");
    await page.getByRole("button", { name: "Start session" }).click();
    await expect(page.getByTestId("exam-session")).toContainText("running");
    await expect(page.getByTestId("exam-session")).toContainText("@trace.fixture.remi");
    await shot(page, "p2-09-session-running");
    await page.getByRole("button", { name: "Stop session" }).click();
    await expect(page.getByTestId("exam-session").locator("table")).toContainText("E2E review");
    await shot(page, "p2-10-session");

    // --- audit log contains the new actions and the chain verifies
    await nav(page, "Log");
    await expect(page.getByTestId("log-table")).toBeVisible();
    const actions = await page.getByLabel("Action").locator("option").allTextContents();
    for (const a of ["platform.import", "capture.create", "post.create", "account.create", "session.start", "session.stop", "case.current_account"]) expect(actions).toContain(a);
    await page.getByLabel("Action").selectOption("platform.import");
    await expect(page.getByTestId("log-table").locator("tbody tr")).toHaveCount(2);
    await page.getByRole("button", { name: "Verify chain" }).click();
    await expect(page.getByTestId("verify-result")).toContainText("Chain intact");
    await shot(page, "p2-11-log");

    expect(consoleErrors).toEqual([]);
  } finally {
    site.close();
  }
});
