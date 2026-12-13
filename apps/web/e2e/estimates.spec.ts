import { expect, type Page, test } from "@playwright/test";

// The default estimate of new tasks and the - / + buttons on a Week card.
test.use({ serviceWorkers: "block" });

const addDaysIso = (iso: string, n: number) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const uid = () => Math.random().toString(36).slice(2, 8);
const mondayOf = (iso: string) => addDaysIso(iso, -((new Date(`${iso}T12:00:00Z`).getUTCDay() + 6) % 7));
const workspaceToday = async (page: Page) => ((await (await page.request.get("/api/today")).json()) as { day: string }).day;
const getTask = async (page: Page, id: string) => (await (await page.request.get(`/api/tasks/${id}`)).json()) as { estimate_minutes: number | null };

async function weekAhead(page: Page, weeks: number): Promise<string> {
  await page.addInitScript(() => { try { localStorage.setItem("ppos.week.prefs.v1", JSON.stringify({ layout: "lanes" })); } catch { /* */ } });
  const monday = addDaysIso(mondayOf(await workspaceToday(page)), weeks * 7);
  await page.goto("/#/week");
  await page.waitForLoadState("networkidle");
  for (let i = 0; i < weeks; i++) {
    await page.getByRole("button", { name: "Next week", exact: true }).click();
    await page.waitForTimeout(100);
  }
  return monday;
}

test("a task added in the Week view starts with the default estimate (30m)", async ({ page }) => {
  const monday = await weekAhead(page, 14);
  const title = `Est ${uid()}`;
  await page.locator(`.wkl-dayhead[data-day="${monday}"]`).getByRole("button", { name: /Add a task on/ }).click();
  await page.getByRole("textbox", { name: /Add a task on/ }).fill(title);
  await page.keyboard.press("Enter");
  const card = page.locator(".wkl-grid .task-card", { hasText: title });
  await expect(card).toBeVisible();
  await expect(card.locator(".duration-chip")).toContainText("30m");
});

test("a typed estimate wins over the default", async ({ page }) => {
  const r = await page.request.post("/api/capture", { data: { text: `Typed ${uid()} ~45m` } });
  expect(((await r.json()) as { task: { estimate_minutes: number } }).task.estimate_minutes).toBe(45);
});

test("+ twice makes 30m into 1h, saved once; it survives a reload; - goes back; Undo restores", async ({ page }) => {
  const monday = await weekAhead(page, 15);
  const title = `Step ${uid()}`;
  const r = await page.request.post("/api/tasks", { data: { title, scheduled_date: addDaysIso(monday, 1), status: "planned", estimate_minutes: 30 } });
  const t = (await r.json()) as { id: string };
  await page.reload();
  await page.waitForLoadState("networkidle");
  for (let i = 0; i < 15; i++) await page.getByRole("button", { name: "Next week", exact: true }).click();
  const card = page.locator(`.wkl-grid [data-task-id="${t.id}"]`).first();
  await expect(card.locator(".duration-chip")).toContainText("30m");
  await card.focus();
  await page.keyboard.press("+");
  await page.keyboard.press("+");
  await expect(card.locator(".duration-chip")).toContainText("1h"); // at once, before the save
  await expect.poll(async () => (await getTask(page, t.id)).estimate_minutes).toBe(60);
  await expect(page.locator("[data-sonner-toast]", { hasText: "Estimate 1h" })).toHaveCount(1); // one save, one toast
  await page.reload();
  await page.waitForLoadState("networkidle");
  for (let i = 0; i < 15; i++) await page.getByRole("button", { name: "Next week", exact: true }).click();
  const again = page.locator(`.wkl-grid [data-task-id="${t.id}"]`).first();
  await expect(again.locator(".duration-chip")).toContainText("1h");
  await again.hover();
  await again.getByRole("button", { name: /Decrease the estimate/ }).click();
  await again.getByRole("button", { name: /Decrease the estimate/ }).click();
  await expect.poll(async () => (await getTask(page, t.id)).estimate_minutes).toBe(30);
  await page.locator("[data-sonner-toast]", { hasText: "Estimate 30m" }).getByRole("button", { name: "Undo" }).click();
  await expect.poll(async () => (await getTask(page, t.id)).estimate_minutes).toBe(60);
});

test("Settings → Tasks: the default can be set, and the one-off gives it to open tasks without one, with Undo", async ({ page }) => {
  await page.request.patch("/api/settings", { data: { default_estimate_minutes: 0 } });
  const a = (await (await page.request.post("/api/tasks", { data: { title: `NoEst ${uid()}` } })).json()) as { id: string };
  await page.request.patch("/api/settings", { data: { default_estimate_minutes: 30 } });
  await page.goto("/#/settings/tasks");
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("combobox", { name: "Default estimate for new tasks" })).toHaveValue("30");
  const btn = page.getByRole("button", { name: /^Give 30m to the \d+ open task/ });
  await btn.click();
  await page.getByRole("button", { name: /^Click again: give 30m/ }).click();
  await expect.poll(async () => (await getTask(page, a.id)).estimate_minutes).toBe(30);
  await page.locator("[data-sonner-toast]", { hasText: "Gave 30m" }).getByRole("button", { name: "Undo" }).click();
  await expect.poll(async () => (await getTask(page, a.id)).estimate_minutes).toBeNull();
});
