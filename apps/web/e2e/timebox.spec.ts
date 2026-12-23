import { expect, test } from "@playwright/test";

/** The day where the workspace is: between 23:00 and midnight UTC it is not the runner's. */
const iso = (zone: string, d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(d);

// put back after the test, also when it timed out
let before: { workdays: number[]; work_start: string; work_end: string; timezone: string } | undefined;
test.afterEach(async ({ request }) => {
  if (before) await request.patch("/api/settings", { data: { workdays: before.workdays, work_start: before.work_start, work_end: before.work_end } });
});

test("timeline: place a task in a free slot, remove it, fill free time and apply", async ({ page, request }) => {
  before = await (await request.get("/api/settings")).json();
  // every day is a working day for this test
  await request.patch("/api/settings", { data: { workdays: [0, 1, 2, 3, 4, 5, 6], work_start: "00:00", work_end: "23:59" } });
  // tomorrow: the whole day is ahead, so the result does not depend on when the suite runs
  const tomorrow = iso(before!.timezone, new Date(Date.now() + 86_400_000));
  const task = await (await request.post("/api/tasks", { data: { title: "Timebox me", scheduled_date: tomorrow, estimate_minutes: 15 } })).json();
  await page.goto("/#/today");
  await page.getByRole("button", { name: "Next day" }).click();
  const tl = page.getByRole("region", { name: "Day timeline" });
  await expect(tl).toContainText("free");
  await tl.locator(".tl-free").first().click();
  await page.getByRole("menuitem", { name: /Timebox me/ }).click();
  const box = tl.locator(".tl-block.task", { hasText: "Timebox me" });
  await expect(box).toBeVisible();
  const boxed = await (await request.get(`/api/tasks/${task.id}`)).json();
  expect(boxed.timebox_start).toMatch(/^\d\d:\d\d$/);
  await expect(page.locator(".task-card .t-time", { hasText: boxed.timebox_start }).first()).toBeVisible();

  await box.hover(); // the remove button shows on hover or keyboard focus
  await tl.getByRole("button", { name: "Remove the time from Timebox me" }).click();
  await expect(box).toHaveCount(0);
  await expect(tl.locator(".tl-chip", { hasText: "Timebox me" })).toBeVisible();

  await tl.getByRole("button", { name: "Fill my free time" }).click();
  await expect(tl.locator(".tl-block.proposed", { hasText: "Timebox me" })).toBeVisible();
  await tl.getByRole("button", { name: /^Apply/ }).click();
  await expect(box).toBeVisible();
  await expect(tl.locator(".tl-block.proposed")).toHaveCount(0);
});

test("timeline: meetings at the same time lie side by side", async ({ page, request }) => {
  const { timezone } = await (await request.get("/api/settings")).json();
  const day = iso(timezone, new Date(Date.now() + 86_400_000));
  const start_at = `${day}T10:00:00Z`;
  const ids: string[] = [];
  for (const title of ["Lane one", "Lane two"]) ids.push((await (await request.post("/api/meetings", { data: { title, start_at, minutes: 60 } })).json()).id);
  await page.goto("/#/today");
  await page.getByRole("button", { name: "Next day" }).click();
  const at = async (title: string) => (await page.locator(".tl-block.meeting", { hasText: title }).boundingBox())!;
  await expect(page.locator(".tl-block.meeting", { hasText: "Lane two" })).toBeVisible();
  const [a, b] = [await at("Lane one"), await at("Lane two")].sort((p, q) => p.y - q.y) as [{ y: number; height: number; x: number }, { y: number; height: number; x: number }];
  expect(Math.abs(a.x - b.x)).toBeLessThan(1);
  expect(a.y + a.height).toBeLessThanOrEqual(b.y + 0.5);
  expect(a.height).toBeGreaterThan(14);
  for (const id of ids) await request.delete(`/api/meetings/${id}`);
});
