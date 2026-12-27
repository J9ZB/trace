import { expect, test, type Page } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const e2e = path.resolve(__dirname, "..", "..", ".e2e", process.env.TRACE_E2E_SLOT ?? "");
const shot = async (page: Page, name: string) => {
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(e2e, "screens", `${name}.png`) });
};
test.use({ actionTimeout: 20_000 });

function listen(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("response", (r) => r.status() >= 400 && r.url().includes("/api/") && errors.push(`${r.status()} ${r.url()}`));
  return errors;
}
async function project(page: Page, name: string) {
  await page.goto("/cases");
  await page.getByRole("button", { name: "New project" }).click();
  await page.getByLabel("Project name *").fill(name);
  await page.getByRole("button", { name: "Create and open" }).click();
  await expect(page).toHaveURL(/\/collect$/);
}
const share = async (page: Page, country: RegExp) => Number((await page.getByTestId("where-rank").getByRole("button", { name: country }).innerText()).match(/([\d.]+)\s*%/)![1]);

test("several languages and currencies give a percentage for every country", async ({ page }) => {
  test.setTimeout(180_000);
  const errors = listen(page);
  await project(page, "E2E Country");
  await page.goto("/where");
  const speech = page.getByTestId("pick-speech");
  const clues = page.getByTestId("clues");

  // --- several languages, all of them shown in the box
  await speech.getByRole("combobox").fill("fren");
  await shot(page, "p13-01-search");
  await speech.getByRole("option", { name: "French", exact: true }).click();
  await speech.getByRole("combobox").fill("germ");
  await speech.getByRole("option", { name: "German", exact: true }).click();
  await speech.getByRole("combobox").press("Escape");
  for (const n of ["French", "German"]) await expect(speech.getByRole("button", { name: `Remove ${n}` })).toBeVisible();
  await expect(clues.getByRole("listitem")).toHaveCount(2);
  await expect(page.getByTestId("where-count")).toContainText("%");
  const both = await share(page, /Switzerland/);
  await shot(page, "p13-02-two-languages");

  // --- "one of these" is one clue, and weaker
  await speech.getByRole("radio", { name: "It is one of these" }).click();
  await expect(clues.getByRole("listitem")).toHaveCount(1);
  const rank = page.getByTestId("where-rank");
  expect((await rank.innerText()).includes("Switzerland") ? await share(page, /Switzerland/) : 0).toBeLessThan(both);
  await speech.getByRole("radio", { name: "All of these are there" }).click();

  // --- a currency by its code decides it
  const money = page.getByTestId("pick-money");
  await money.getByRole("combobox").fill("CHF");
  await money.getByRole("combobox").press("Enter");
  await money.getByRole("combobox").press("Escape");
  await expect(page.getByTestId("where-count")).toContainText("Switzerland");
  await rank.getByRole("button", { name: /Switzerland/ }).click();
  await expect(page.getByTestId("where-card")).toContainText("French");
  await shot(page, "p13-03-switzerland");
  await page.getByTestId("where-card").getByRole("button", { name: "Close" }).click();

  // --- sure clues that contradict each other: Trace says which one to doubt
  await page.getByTestId("where-panel").getByRole("button", { name: "Left", exact: true }).click();
  await expect(page.getByTestId("where-count")).toHaveText("No country fits every sure clue");
  await shot(page, "p13-04-contradiction");
  await page.getByTestId("where-mend").getByRole("button").first().click();
  await expect(rank).toBeVisible();

  // --- everything is still there after closing and opening
  const before = await page.getByTestId("where-count").innerText();
  await page.reload();
  await expect(page.getByTestId("where-count")).toHaveText(before);
  expect(errors).toEqual([]);
});

test("words from a sign, road signs and codes", async ({ page }) => {
  test.setTimeout(180_000);
  const errors = listen(page);
  await project(page, "E2E Words");
  await page.goto("/where");
  const words = page.getByTestId("read-words");
  await words.getByLabel("Words from a sign").fill("Uwaga! Teren prywatny, wstęp surowo wzbroniony");
  await words.getByRole("button", { name: "Find out" }).click();
  await words.getByRole("button", { name: "Use Polish" }).click();
  await expect(page.getByTestId("pick-speech").getByRole("button", { name: "Remove Polish" })).toBeVisible();
  await expect(page.getByTestId("where-count")).toContainText("Poland");
  await shot(page, "p13-05-words");

  // what to look at next: pressing an answer adds it
  const next = page.getByTestId("where-next");
  const n = await page.getByTestId("clues").getByRole("listitem").count();
  if (await next.getByRole("button").count()) {
    await next.getByRole("button").first().click();
    await expect(page.getByTestId("clues").getByRole("listitem")).toHaveCount(n + 1);
  }
  await page.getByRole("button", { name: "Remove all" }).click();

  const road = page.getByTestId("more-road");
  await road.locator("summary").click();
  await road.getByRole("button", { name: "Yellow diamond" }).click();
  await shot(page, "p13-06-road");
  const codes = page.getByTestId("more-codes");
  await codes.locator("summary").click();
  await codes.getByLabel("Kind of code").selectOption({ label: "Aircraft registration" });
  await codes.getByRole("textbox", { name: "Aircraft registration" }).fill("A7-BCD");
  await codes.getByRole("textbox", { name: "Aircraft registration" }).press("Enter");
  await expect(page.getByTestId("clues").getByRole("button", { name: /: maybe$/ })).toHaveCount(1); // an aircraft travels
  await shot(page, "p13-07-codes");
  await page.getByRole("radio", { name: "Compare the top 3" }).click();
  await expect(page.getByTestId("where-compare").getByRole("columnheader")).toHaveCount(3);
  await shot(page, "p13-08-compare");
  await page.setViewportSize({ width: 1100, height: 700 });
  await shot(page, "p13-09-small");
  expect(errors).toEqual([]);
});
