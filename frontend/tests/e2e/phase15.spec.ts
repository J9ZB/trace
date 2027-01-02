import { expect, test, type Page } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const e2e = path.resolve(__dirname, "..", "..", ".e2e", process.env.TRACE_E2E_SLOT ?? "");
const shot = async (page: Page, name: string) => {
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(e2e, "screens", `${name}.png`) });
};

/** The card is on the screen, and says which step it is. */
async function step(page: Page, n: number, of: RegExp) {
  const card = page.getByTestId("tour").getByRole("dialog");
  await expect(card).toContainText(of);
  await expect(card).toHaveCSS("opacity", "1");
  await page.waitForTimeout(350);
  const box = (await card.boundingBox())!;
  const screen = page.viewportSize()!;
  expect(box.x, `step ${n}`).toBeGreaterThanOrEqual(0);
  expect(box.y, `step ${n}`).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width, `step ${n}`).toBeLessThanOrEqual(screen.width);
  expect(box.y + box.height, `step ${n}`).toBeLessThanOrEqual(screen.height);
  return box;
}
/** Steps that light a part of the screen, with the element that has to be there. */
const LIT: Record<number, string> = {
  1: "[data-testid=current-case]", 2: "[data-testid=questions]", 3: "main [role=group][aria-label]",
  7: "[data-testid=where-panel]", 10: "[data-testid=sun-panel]", 13: 'nav a[href="/lookup"]', 15: 'nav a[href="/help"]',
};

test("the whole tour with the keyboard, and back to where it began", async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/settings");
  await page.evaluate(() => localStorage.removeItem("trace.tour"));
  await page.goto("/cases");
  await shot(page, "p15-01-offer");
  await page.getByTestId("tour-offer").getByRole("button", { name: "Start the tour" }).click();
  for (let n = 1; n <= 15; n++) {
    await step(page, n, new RegExp(`${n} of 15`));
    if (LIT[n]) await expect(page.locator(LIT[n]).first(), `step ${n}`).toBeVisible();
    await shot(page, `p15-en-${String(n).padStart(2, "0")}`);
    if (n === 4) { // a screen shortcut does nothing now, and Tab stays in the card
      await page.keyboard.press("9");
      for (let i = 0; i < 5; i++) await page.keyboard.press("Tab");
      expect(await page.evaluate(() => !!document.activeElement?.closest("[data-testid=tour]"))).toBe(true);
    }
    await page.keyboard.press("ArrowRight");
  }
  await expect(page.getByTestId("tour")).toHaveCount(0);
  await expect(page).toHaveURL(/\/cases$/);
  await expect(page.getByTestId("tour-offer")).toHaveCount(0);

  // --- from Help, one step on, and Escape brings the same page back
  await page.goto("/help?page=audio");
  await page.getByRole("button", { name: "Start the tour" }).click();
  await step(page, 1, /1 of 15/);
  await page.keyboard.press("ArrowRight");
  await step(page, 2, /2 of 15/);
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/help\?page=audio$/);

  // --- from the search box
  await page.keyboard.press("Control+k");
  await page.keyboard.type("tour");
  await page.keyboard.press("Enter");
  await step(page, 1, /1 of 15/);
  await page.getByRole("button", { name: "End the tour" }).click();
  await expect(page.getByTestId("tour")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("No thanks is remembered; Arabic in a small window with the mouse", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/settings");
  await page.evaluate(() => localStorage.removeItem("trace.tour"));
  await page.goto("/cases");
  await page.getByRole("button", { name: "No thanks" }).click();
  await expect(page.getByTestId("tour-offer")).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId("questions")).toBeVisible();
  await expect(page.getByTestId("tour-offer")).toHaveCount(0);

  await page.setViewportSize({ width: 1024, height: 680 });
  await page.request.put("/api/system/settings", { data: { language: "ar" } });
  try {
    await page.goto("/help");
    await page.getByRole("button", { name: "ابدأ الجولة" }).click();
    for (let n = 1; n <= 15; n++) {
      await step(page, n, /15/);
      await shot(page, `p15-ar-${String(n).padStart(2, "0")}`);
      await page.getByTestId("tour").getByRole("button", { name: n === 15 ? "تم" : "التالي" }).click();
    }
    await expect(page.getByTestId("tour")).toHaveCount(0);
  } finally {
    await page.request.put("/api/system/settings", { data: { language: "en" } });
  }
});
