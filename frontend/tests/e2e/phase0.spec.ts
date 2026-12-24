import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const e2e = path.resolve(__dirname, "..", "..", ".e2e", process.env.TRACE_E2E_SLOT ?? "");
const fixtures = path.join(e2e, "fixtures", "basic");
const shot = (page: Page, name: string) => page.screenshot({ path: path.join(e2e, "screens", `${name}.png`), fullPage: true });
const nav = (page: Page, name: string) => page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: new RegExp(`^${name}`) }).click();

test.describe.configure({ mode: "serial" });

test("phase 0 click-through: case → import → duplicates → log verify → export → import archive", async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text()));
  page.on("pageerror", (e) => consoleErrors.push(e.message));

  // --- empty state
  await page.goto("/");
  await expect(page).toHaveURL(/\/cases$/);
  await expect(page.getByText("No cases yet")).toBeVisible();
  await expect(page.getByTestId("current-case-button")).toContainText("No case open");
  await shot(page, "01-cases-empty");

  // guarded screen without a case
  await nav(page, "Log");
  await expect(page.getByText("No case is open")).toBeVisible();
  await shot(page, "02-no-case-guard");

  // --- create a case
  await nav(page, "Cases");
  await page.getByRole("button", { name: "New case" }).click();
  await page.getByLabel("Case name *").fill("E2E Phase 0");
  await page.getByLabel("Examiner name").fill("E2E Examiner");
  await page.getByLabel("Case timezone").fill("Asia/Riyadh");
  await shot(page, "03-new-case-form");
  await page.getByRole("button", { name: "Create and open" }).click();
  await expect(page).toHaveURL(/\/collect$/);
  await expect(page.getByTestId("current-case-button")).toContainText("E2E Phase 0");
  await shot(page, "04-collect-empty");

  // --- import 20 fixtures through the file picker
  const files = fs.readdirSync(fixtures).map((f) => path.join(fixtures, f));
  expect(files).toHaveLength(20);
  await page.getByTestId("file-input").setInputFiles(files);
  const report = page.getByTestId("import-report");
  await expect(report).toBeVisible({ timeout: 30_000 });
  await expect(report.getByText("20 files imported")).toBeVisible();
  await expect(page.getByTestId("current-case-button")).toContainText("20 evidence items");
  await shot(page, "05-import-report");

  // --- same files again → all duplicates
  await page.getByRole("button", { name: "Dismiss" }).first().click();
  await page.getByTestId("file-input").setInputFiles(files);
  await expect(report.getByText("20 duplicates")).toBeVisible({ timeout: 30_000 });
  await shot(page, "06-duplicates");

  // --- log + verify
  await nav(page, "Log");
  await expect(page.getByTestId("log-table")).toBeVisible();
  await expect(page.getByTestId("log-table").getByText("evidence.import", { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "Verify chain" }).click();
  await expect(page.getByTestId("verify-result")).toContainText("Chain intact");
  await page.getByTestId("log-table").locator("tbody tr").first().click();
  await expect(page.getByRole("dialog")).toContainText("Entry hash");
  await shot(page, "07-log-verified-drawer");
  await page.keyboard.press("Escape");

  // timezone toggle changes labels
  await page.getByRole("radio", { name: "UTC" }).click();
  await expect(page.getByTestId("tz-label")).toContainText("UTC · UTC");
  await expect(page.getByTestId("log-table").locator("tbody tr").first()).toContainText(" UTC");
  await page.getByRole("radio", { name: "Case" }).click();
  await expect(page.getByTestId("log-table").locator("tbody tr").first()).toContainText("UTC+3");

  // --- session edit
  await nav(page, "Session");
  await page.getByLabel("Description / scope").fill("Synthetic fixtures only");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Case information saved")).toBeVisible();
  await shot(page, "08-session");

  // --- export case
  await nav(page, "Cases");
  await expect(page.getByTestId("current-case")).toContainText("20");
  await page.getByRole("button", { name: "Export" }).click();
  await expect(page.getByText("Case exported")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("link", { name: "Download" })).toBeVisible();
  await shot(page, "09-case-exported");

  // --- import the archive back via path
  const exportsDir = path.join(e2e, "cases", "e2e-phase-0", "exports");
  const archive = fs.readdirSync(exportsDir).find((f) => f.endsWith(".tracecase"))!;
  await page.getByPlaceholder("Or paste the archive's path on this PC…").fill(path.join(exportsDir, archive));
  await page.getByRole("button", { name: "Import", exact: true }).click();
  const result = page.getByTestId("import-result");
  await expect(result).toContainText("Archive verified and imported", { timeout: 30_000 });
  await expect(result).toContainText("20 evidence items matched recorded SHA-256");
  await shot(page, "10-archive-imported");
  await result.getByRole("button", { name: "Open imported case" }).click();
  await expect(page.getByTestId("current-case-button")).toContainText("20 evidence items");

  // --- settings / tools
  await nav(page, "Settings");
  await expect(page.getByTestId("prereq-table")).toContainText("ffmpeg");
  await shot(page, "11-settings-tools");

  // --- command palette
  await page.keyboard.press("Control+k");
  await page.getByPlaceholder("Type a command or screen…").fill("verify");
  await shot(page, "12-command-palette");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("verify-result")).toContainText("Chain intact");

  // --- dev build: future screen placeholder is clearly marked
  await nav(page, "Landmark");
  await expect(page.getByText("Coming in phase 9")).toBeVisible();

  expect(consoleErrors, consoleErrors.join("\n")).toEqual([]);
});
