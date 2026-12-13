import { expect, type Page, test } from "@playwright/test";

// The browser's time zone differs from the workspace's by a whole day (Pago Pago is UTC-11, Kiritimati UTC+14):
// "today" must be the workspace's day from the very first render, with and without a remembered zone.
test.use({ serviceWorkers: "block", timezoneId: "Pacific/Pago_Pago" });

const WORKSPACE_ZONE = "Pacific/Kiritimati";

async function withZone(page: Page, run: () => Promise<void>) {
  const before = ((await (await page.request.get("/api/settings")).json()) as { timezone: string }).timezone;
  await page.request.patch("/api/settings", { data: { timezone: WORKSPACE_ZONE } });
  try {
    await run();
  } finally {
    await page.request.patch("/api/settings", { data: { timezone: before } });
  }
}
const workspaceDay = async (page: Page) => ((await (await page.request.get("/api/today")).json()) as { day: string }).day;
const browserDay = (page: Page) => page.evaluate(() => new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()));

test("Week highlights the workspace's today, on a first run (no remembered zone) and after a reload (remembered)", async ({ page }) => {
  await withZone(page, async () => {
    const day = await workspaceDay(page);
    expect(day).not.toBe(await browserDay(page)); // the premise of the test
    await page.goto("/#/week");
    await expect(page.locator(`.wkl-dayhead.today[data-day="${day}"]`)).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("ppos.tz"))).toBe(WORKSPACE_ZONE);
    await page.reload();
    await expect(page.locator(`.wkl-dayhead.today[data-day="${day}"]`)).toBeVisible();
    await page.waitForTimeout(1500);
    await expect(page.locator("[data-sonner-toast]", { hasText: /showing today|new day/i })).toHaveCount(0);
  });
});

test("Today shows the workspace's day", async ({ page }) => {
  await withZone(page, async () => {
    const day = await workspaceDay(page);
    await page.goto("/#/today");
    await page.waitForLoadState("networkidle");
    await expect(page.locator(".main h1").first()).toContainText(String(Number(day.slice(8))));
  });
});
