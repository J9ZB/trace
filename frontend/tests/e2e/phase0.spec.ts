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

test("phase 0 click-through: workspace → drop and paste → project → import → duplicates → log verify → export → import archive", async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text()));
  page.on("pageerror", (e) => consoleErrors.push(e.message));
  page.on("response", (r) => r.status() >= 400 && consoleErrors.push(`${r.status()} ${r.url()}`));

  // --- empty state
  await page.goto("/");
  await expect(page).toHaveURL(/\/cases$/);
  await expect(page.getByTestId("current-case-button")).toContainText("My workspace");
  await expect(page.getByTestId("questions")).toBeVisible();
  await shot(page, "01-home-empty");

  // every screen works at once: nothing asks for a project first
  await nav(page, "Activity log");
  await expect(page.getByTestId("log-table")).toBeVisible();

  // a file dropped on a screen without a drop place of its own is stored and opened
  const first = fs.readdirSync(fixtures).filter((f) => f.endsWith(".jpg")).sort()[0];
  const drop = (types: string[]) => page.evaluate(({ types, name, data }) => {
    const dt = new DataTransfer();
    dt.items.add(new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], name, { type: "image/jpeg" }));
    for (const t of types) document.querySelector("main")!.dispatchEvent(new DragEvent(t, { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, { types, name: first, data: fs.readFileSync(path.join(fixtures, first)).toString("base64") });
  await drop(["dragover"]);
  await expect(page.getByTestId("drop-overlay")).toBeVisible();
  await page.screenshot({ path: path.join(e2e, "screens", "02-drop-overlay.png") });
  await expect(page.getByTestId("drop-overlay")).toBeHidden(); // the drag was given up
  await drop(["dragover", "drop"]);
  await expect(page.getByTestId("viewer")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("current-case-button")).toContainText("1 item");
  await page.getByTestId("viewer").getByRole("button", { name: /^Close/ }).first().click();

  // the same file again opens the copy that is already there
  await drop(["drop"]);
  await expect(page.getByText("You already had this file")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("viewer")).toBeVisible();
  await page.getByTestId("viewer").getByRole("button", { name: /^Close/ }).first().click();

  // a screenshot is pasted with Ctrl+V and gets a name with the time
  await page.evaluate(async () => {
    const c = Object.assign(document.createElement("canvas"), { width: 320, height: 200 });
    const g = c.getContext("2d")!;
    g.fillStyle = "#2030a0";
    g.fillRect(0, 0, 320, 200);
    g.fillStyle = "#ffa047";
    g.fillRect(40, 40, 90, 70);
    const blob = await new Promise<Blob>((ok) => c.toBlob((b) => ok(b!), "image/png"));
    const dt = new DataTransfer();
    dt.items.add(new File([blob], "image.png", { type: "image/png" }));
    document.body.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await expect(page.getByTestId("viewer")).toContainText("Pasted 20", { timeout: 30_000 });
  await page.getByTestId("viewer").getByRole("button", { name: /^Close/ }).first().click();

  // a question picks the file and opens the right tool
  await nav(page, "Home");
  await expect(page.getByTestId("contents")).toContainText("In your workspace");
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByRole("button", { name: /^Metadata/ }).click()]);
  await chooser.setFiles(path.join(fixtures, first));
  await expect(page.getByRole("dialog")).toContainText("SHA-256", { timeout: 30_000 });
  await page.keyboard.press("Escape");
  await shot(page, "02b-home-with-files");

  // the big box: coordinates go to the map, plain words say what to do
  await page.getByLabel("Link, place, coordinates, email, username or phone number").fill("the old harbour");
  await page.getByTestId("current-case").getByRole("button", { name: "Open", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("knows no place called");
  consoleErrors.splice(0); // the map search says no to plain words, on purpose
  await page.getByLabel("Link, place, coordinates, email, username or phone number").fill("25.2875, 51.5333");
  await page.getByTestId("current-case").getByRole("button", { name: "Open", exact: true }).click();
  await expect(page).toHaveURL(/\/landmark/);
  await expect(page.getByTestId("found-card")).toContainText("25.287500, 51.533300");

  // --- a project of its own
  await nav(page, "Home");
  await page.getByRole("button", { name: "New project" }).click();
  await page.getByLabel("Project name *").fill("E2E Phase 0");
  await page.getByLabel("Your name").fill("E2E Examiner");
  await page.getByLabel(/^Timezone/).fill("Asia/Riyadh");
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
  await expect(page.getByTestId("current-case-button")).toContainText("20 items");
  await shot(page, "05-import-report");

  // --- same files again → all duplicates
  await page.getByRole("button", { name: "Dismiss" }).first().click();
  await page.getByTestId("file-input").setInputFiles(files);
  await expect(report.getByText("20 duplicates")).toBeVisible({ timeout: 30_000 });
  await shot(page, "06-duplicates");

  // --- log + verify
  await nav(page, "Activity log");
  await expect(page.getByTestId("log-table")).toBeVisible();
  await expect(page.getByTestId("log-table").getByText("evidence.import", { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "Check log" }).click();
  await expect(page.getByTestId("verify-result")).toContainText("Log unchanged");
  await page.getByTestId("log-table").locator("tbody tr").first().click();
  await expect(page.getByRole("dialog")).toContainText("Entry hash");
  await shot(page, "07-log-verified-drawer");
  await page.keyboard.press("Escape");

  // timezone toggle changes labels
  await page.getByRole("radio", { name: "UTC" }).click();
  await expect(page.getByTestId("tz-label")).toContainText("UTC · UTC");
  await expect(page.getByTestId("log-table").locator("tbody tr").first()).toContainText(" UTC");
  await page.getByRole("radio", { name: "Project" }).click();
  await expect(page.getByTestId("log-table").locator("tbody tr").first()).toContainText("UTC+3");

  // --- session edit
  await nav(page, "Project");
  await page.getByLabel("Description").fill("Synthetic fixtures only");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Saved")).toBeVisible();
  await shot(page, "08-session");

  // --- export case
  await nav(page, "Home");
  await expect(page.getByTestId("contents")).toContainText("20");
  await page.getByRole("button", { name: "Export" }).click();
  await expect(page.getByText("Project exported")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("link", { name: "Download" })).toBeVisible();
  await shot(page, "09-case-exported");

  // --- import the archive back via path
  const exportsDir = path.join(e2e, "cases", "e2e-phase-0", "exports");
  const archive = fs.readdirSync(exportsDir).find((f) => f.endsWith(".tracecase"))!;
  await page.getByPlaceholder("Or paste the path of the file").fill(path.join(exportsDir, archive));
  await page.getByRole("button", { name: "Import", exact: true }).click();
  const result = page.getByTestId("import-result");
  await expect(result).toContainText("Project imported", { timeout: 30_000 });
  await expect(result).toContainText("20 items unchanged");
  await shot(page, "10-archive-imported");
  await result.getByRole("button", { name: "Open imported project" }).click();
  await expect(page.getByText("Project opened")).toBeVisible();
  await expect(page.getByTestId("current-case-button")).toContainText("20 items");

  // --- settings / tools
  await nav(page, "Settings");
  await expect(page.getByTestId("prereq-table")).toContainText("ffmpeg");
  await shot(page, "11-settings-tools");

  // --- command palette
  await page.keyboard.press("Control+k");
  await page.getByPlaceholder("Search files, text, screens and actions…").fill("check");
  await shot(page, "12-command-palette");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("verify-result")).toContainText("Log unchanged");

  // --- help
  await nav(page, "Help");
  await expect(page.getByTestId("help-text")).toContainText("Drop a file on any screen");

  // --- back to the workspace, with everything still in it
  await nav(page, "Home");
  await page.getByRole("button", { name: "Back to my workspace" }).click();
  await expect(page.getByTestId("current-case-button")).toContainText("My workspace");
  await expect(page.getByTestId("current-case-button")).toContainText("2 items");

  // a picture that was still on its way when the project changed is refused (410), never answered with another file
  const real = consoleErrors.filter((e) => !/^410 .*\/thumb\?case=|status of 410/.test(e));
  expect(real, real.join("\n")).toEqual([]);
});
