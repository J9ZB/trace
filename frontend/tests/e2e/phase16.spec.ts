import { expect, test, type Page } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const e2e = path.resolve(__dirname, "..", "..", ".e2e", process.env.TRACE_E2E_SLOT ?? "");
const shot = async (page: Page, name: string) => {
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(e2e, "screens", `${name}.png`) });
};
const box = (page: Page) => page.getByRole("textbox", { name: "What to look up" });
const go = (page: Page) => page.getByTestId("lookup").getByRole("button", { name: "Look up", exact: true });
const ended = async (page: Page, status = "done") => expect(page.getByTestId("lookup-result")).toHaveAttribute("data-status", status, { timeout: 40_000 });
/** Nothing sticks out at the side. */
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll("[data-testid=lookup] > div")].every((e) => e.scrollWidth <= e.clientWidth))).toBe(true);

test("an email address, from the menu to a saved report", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const sent: string[] = [];
  page.on("request", (r) => r.method() === "POST" && r.url().endsWith("/api/lookup") && sent.push(r.url()));
  await page.goto("/cases");
  await page.getByRole("navigation").getByRole("link", { name: "Look up" }).click();
  await shot(page, "p16-01-start");
  await box(page).fill("dana.smith@sample-market.test");
  await expect(page.getByTestId("kind")).toHaveValue("email");
  await expect(page.getByTestId("source").first()).toBeVisible();
  await expect(page.getByTestId("site-links")).toBeVisible();
  await fits(page);
  await shot(page, "p16-02-email");
  expect(sent).toEqual([]);

  // a source switched off is not asked, and stays off
  const gravatar = page.getByTestId("source").filter({ hasText: "Gravatar" }).getByRole("checkbox");
  await gravatar.uncheck();
  await page.reload();
  await box(page).fill("dana.smith@sample-market.test");
  await expect(gravatar).not.toBeChecked();
  await gravatar.check();
  await go(page).click();
  await ended(page);
  await expect(page.getByTestId(/^found-/).first()).toBeVisible();
  await fits(page);
  await shot(page, "p16-03-email-result");

  await page.getByText("Where this comes from").first().click();
  const raw = page.getByRole("link", { name: "Answer as it came" }).first();
  expect((await page.request.get((await raw.getAttribute("href"))!)).headers()["content-type"]).toContain("text/plain");
  await page.getByTestId("pin").click();
  await expect(page.getByTestId("pin")).toHaveText(/Unpin/);
  await page.getByRole("button", { name: "Send to board" }).click();
  await expect(page.getByText("Added to the board")).toBeVisible();
  await page.getByRole("button", { name: "Save to library" }).click();
  await expect(page.getByText("Saved to the library")).toBeVisible();
  await shot(page, "p16-04-saved");
  expect(errors).toEqual([]);
});

test("a username, the websites that have it and the ones that did not say", async ({ page }) => {
  await page.goto("/cases");
  await page.getByRole("textbox", { name: /Link, place/ }).fill("@samplename");
  await page.getByRole("textbox", { name: /Link, place/ }).press("Enter");
  await expect(page).toHaveURL(/\/lookup\?q=/);
  await expect(page.getByTestId("kind")).toHaveValue("username");
  await shot(page, "p16-05-username");
  await go(page).click();
  await ended(page);
  await expect(page.getByTestId("usernames").getByRole("link", { name: "CodeTown" })).toBeVisible();
  await shot(page, "p16-06-username-result");
});

test("a check that was stopped never says that there is nothing", async ({ page }) => {
  let change: Record<string, unknown> = {};
  await page.route(/\/api\/lookup\/\d+$/, async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const r = await route.fetch();
    const d = await r.json();
    await route.fulfill({ response: r, json: { ...d, status: d.status === "done" ? "stopped" : d.status, sources: [], local: [], username: d.username && { ...d.username, ...change } } });
  });
  const see = async (name: string) => {
    await page.goto("/lookup?kind=username&q=samplename");
    await go(page).click();
    await ended(page, "stopped");
    await fits(page);
    await shot(page, name);
    return expect(page.getByTestId("lookup-result"));
  };
  change = { status: "skipped", found: [], unsure: [], no: 120, done: 120, asked: 550 };
  const some = await see("p16-21-stopped");
  await some.toContainText("Stopped after 120 of 550 websites.");
  await some.toContainText("No page with this name so far");
  await some.not.toContainText("No source knows anything");
  change = { status: "skipped", found: [], unsure: [], no: 0, done: 0, asked: 550 };
  const none = await see("p16-22-stopped-at-once");
  await none.toContainText("It was stopped before anybody answered.");
  await none.not.toContainText("No page with this name");
});

test("a new text is never looked up as the one before", async ({ page }) => {
  const sent: string[] = [];
  page.on("request", (r) => r.method() === "POST" && r.url().endsWith("/api/lookup") && sent.push(r.postData() ?? ""));
  await page.goto("/lookup");
  await box(page).fill("dana.smith@sample-market.test");
  await expect(go(page)).toBeEnabled();
  await page.route("**/api/lookup/detect", async (route) => { await new Promise((ok) => setTimeout(ok, 1500)); await route.continue(); });
  await box(page).fill("sample-market.test");
  await page.waitForTimeout(900); // the answer about the new text is still on its way
  await expect(go(page)).toBeDisabled();
  await expect(go(page)).toBeEnabled();
  await go(page).click();
  await ended(page);
  expect(sent).toHaveLength(1);
  expect(JSON.parse(sent[0])).toMatchObject({ kind: "domain", text: "sample-market.test" });
});

test("every kind shows who is asked and brings an answer", async ({ page }) => {
  test.setTimeout(240_000);
  for (const [kind, text] of [["domain", "sample-market.test"], ["ip", "8.8.8.8"], ["phone", "+973 1700 0000"], ["aircraft", "A9C-FG"], ["ship", "IMO 9074729"], ["vin", "1HGCM82633A004352"], ["wallet", "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa"], ["place", "48.8584, 2.2945"], ["name", "Sample Market"], ["link", "https://x.com/someone/status/1700000000000000000"], ["cve", "CVE-2021-44228"], ["hash", "d41d8cd98f00b204e9800998ecf8427e"], ["iban", "GB82 WEST 1234 5698 7654 32"], ["vat", "IE6388047V"], ["mac", "00:1A:11:33:44:55"]]) {
    await page.goto(`/lookup?${new URLSearchParams({ kind, q: text })}`);
    await expect(page.getByTestId("kind"), kind).toHaveValue(kind);
    await expect(go(page), kind).toBeEnabled();
    await go(page).click();
    await ended(page);
    await expect(page.locator("dl").first(), kind).toBeVisible();
    await fits(page);
    await shot(page, `p16-kind-${kind}`);
  }
  await page.getByRole("button", { name: "History" }).click();
  await expect(page.getByTestId("past").first()).toContainText("00:1A:11");
  await shot(page, "p16-07-history");
  const many = await page.getByTestId("past").count();
  await page.getByTestId("past").first().getByRole("button").click();
  await page.getByRole("button", { name: "Delete for good" }).click();
  await expect(page.getByTestId("past")).toHaveCount(many - 1);
});

test("a source in trouble is not the same as nothing found", async ({ page }) => {
  await page.goto(`/lookup?${new URLSearchParams({ kind: "domain", q: "broken.test" })}`);
  await go(page).click();
  await ended(page);
  await expect(page.getByTestId("failed").getByRole("listitem").first()).toBeVisible();
  await shot(page, "p16-08-trouble");
});

test("the tools that ask nobody", async ({ page }) => {
  await page.goto("/lookup?tab=tools");
  await page.getByLabel("Exactly these words in this order").fill("annual report");
  await page.getByLabel("Only on this website").fill("example.com");
  await page.getByLabel("File type").selectOption("pdf");
  await expect(page.getByTestId("query")).toHaveText('"annual report" site:example.com filetype:pdf');
  await shot(page, "p16-10-query");
  await page.getByRole("button", { name: /^Possible email/ }).click();
  await page.getByLabel("Full name").fill("Dana Smith");
  await page.getByLabel("Website of the company").fill("sample-market.test");
  await page.getByRole("button", { name: "Show addresses" }).click();
  await expect(page.getByTestId("addresses")).toContainText("dana.smith@sample-market.test");
  await shot(page, "p16-11-addresses");
  await page.getByRole("button", { name: /^Email headers/ }).click();
  await page.getByRole("textbox", { name: "Email headers" }).fill(["Received: from relay.sample.test (relay.sample.test [203.0.113.9]) by mx.receiver.test; Tue, 2 Apr 2024 10:00:05 +0000", "Received: from laptop (unknown [198.51.100.7]) by relay.sample.test; Tue, 2 Apr 2024 10:00:00 +0000", "Authentication-Results: mx.receiver.test; spf=fail; dkim=pass", "From: Dana <dana@sample.test>", "Reply-To: other@elsewhere.test", "Date: Tue, 2 Apr 2024 13:00:00 +0300", "Subject: Hello", "", "text"].join("\n"));
  await expect(page.getByTestId("hop")).toHaveCount(2);
  await shot(page, "p16-12-mail");
  await page.getByRole("button", { name: /^Coordinates/ }).click();
  await page.getByRole("textbox", { name: "Coordinates" }).fill("48.8584, 2.2945");
  await expect(page.getByTestId("forms")).toContainText("31U DQ");
  await shot(page, "p16-13-coordinates");
  await page.getByRole("button", { name: /^Decode/ }).click();
  await page.getByRole("textbox", { name: "Text to decode" }).fill("SGVsbG8gZnJvbSBUcmFjZQ==");
  await expect(page.getByTestId("tool-decode")).toContainText("Hello from Trace");
  await shot(page, "p16-14-decode");
  await page.getByRole("button", { name: /^QR codes/ }).click();
  await page.getByTestId("code-file").setInputFiles({ name: "no.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64") });
  await expect(page.getByText("No code could be read")).toBeVisible();
  await page.getByRole("button", { name: "Websites" }).click();
  await page.getByRole("searchbox").fill("ships");
  await expect(page.getByTestId("site").filter({ hasText: "MarineTraffic" })).toBeVisible();
  await page.getByRole("searchbox").fill("");
  await fits(page);
  await shot(page, "p16-15-websites");
});

test("in Arabic, from right to left", async ({ page }) => {
  test.setTimeout(120_000);
  await page.request.put("/api/system/settings", { data: { language: "ar" } });
  try {
    for (const [kind, text] of [["email", "dana.smith@sample-market.test"], ["domain", "sample-market.test"], ["ship", "IMO 9074729"], ["iban", "GB82 WEST 1234 5698 7654 32"]]) {
      await page.goto(`/lookup?${new URLSearchParams({ kind, q: text })}`);
      await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
      await expect(page.getByTestId("kind")).toHaveValue(kind);
      const start = page.getByTestId("lookup").locator("button.btn-primary").first();
      await expect(start).toBeEnabled();
      await shot(page, `p16-ar-${kind}-ask`);
      await start.click();
      await ended(page);
      // every label of an answer is a word of Trace, so it is Arabic; only names and short codes stay
      const labels = await page.locator("[data-testid=lookup-result] dt").allInnerTexts();
      expect(labels.length, kind).toBeGreaterThan(0);
      expect(labels.filter((x) => x.trim() && !/[\u0600-\u06ff]/.test(x) && !/^[A-Z0-9 -]+$/.test(x.trim())), kind).toEqual([]);
      await fits(page);
      await shot(page, `p16-ar-${kind}`);
    }
    for (const tab of ["tools", "websites", "history"]) {
      await page.goto(`/lookup?tab=${tab}`);
      await page.waitForTimeout(400);
      await fits(page);
      await shot(page, `p16-ar-${tab}`);
    }
  } finally {
    await page.request.put("/api/system/settings", { data: { language: "en" } });
  }
});

test("the 12-hour clock is used everywhere and is kept", async ({ page }) => {
  await page.goto("/log");
  const first = page.getByText(/\d\d:\d\d:\d\d/).first();
  await expect(first).not.toContainText(/AM|PM/);
  await page.getByTestId("clock-toggle").click();
  await expect(first).toContainText(/AM|PM/);
  await page.goto("/timeline");
  await expect(page.getByTestId("clock-toggle")).toHaveText("12 h");
  await shot(page, "p16-20-clock");
  await page.getByTestId("clock-toggle").click();
  await expect(page.getByTestId("clock-toggle")).toHaveText("24 h");
});
