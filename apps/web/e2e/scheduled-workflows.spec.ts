import { expect, test } from "@playwright/test";

// the schedule is switched off after the test, also when it timed out
test.afterEach(async ({ request }) => {
  const set = (await (await request.get("/api/workflows/schedules")).json()).plan_week;
  if (set?.enabled) await request.put("/api/workflows/schedules/plan_week", { data: { enabled: false, weekday: set.weekday, at_time: set.at_time } });
});

test("scheduled workflows prepare a proposal you review; nothing is applied", async ({ page, request }) => {
  await page.goto("/#/workflows");
  const card = page.getByRole("article", { name: "Plan my week" });
  await card.getByLabel("Prepare plan week on a schedule").check();
  // today where the workspace is: between 23:00 and midnight UTC it is not the runner's day
  const { timezone } = await (await request.get("/api/settings")).json();
  const day = new Intl.DateTimeFormat("en-US", { timeZone: timezone, weekday: "short" }).format(new Date());
  const weekday = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(day);
  await card.getByLabel("Day").selectOption(String(weekday));
  await card.getByLabel("Time").fill("00:00");
  await expect.poll(async () => (await (await request.get("/api/workflows/schedules")).json()).plan_week).toMatchObject({ enabled: true, weekday, at_time: "00:00" });

  await page.reload();
  const toast = page.locator("[data-sonner-toast]", { hasText: "is ready to review" });
  await expect(toast).toHaveCount(1, { timeout: 10_000 });
  await toast.getByRole("button", { name: "Review" }).click();
  const run = page.getByRole("region", { name: /^Proposal: Plan for the week/ });
  await expect(run).toContainText("Prepared on schedule");
  await expect(run.locator(".chip", { hasText: "proposed" })).toBeVisible();

  await page.reload();
  await page.waitForTimeout(1500);
  await expect(page.locator("[data-sonner-toast]", { hasText: "is ready to review" })).toHaveCount(0); // once a day
  await page.getByRole("article", { name: "Plan my week" }).getByLabel("Prepare plan week on a schedule").uncheck();
});
