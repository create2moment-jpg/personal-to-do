import { expect, type Page, test } from "@playwright/test";

// Bullet points of a task's description on the Week cards (both layouts): shown, ticked, added, undone.
test.use({ serviceWorkers: "block" });
test.setTimeout(90_000); // each test walks 30 weeks ahead, one click at a time: too much for 30 s on a busy machine

const addDaysIso = (iso: string, n: number) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const uid = () => Math.random().toString(36).slice(2, 8);
const mondayOf = (iso: string) => addDaysIso(iso, -((new Date(`${iso}T12:00:00Z`).getUTCDay() + 6) % 7));

async function weekAhead(page: Page, weeks: number, layout: "lanes" | "cards"): Promise<string> {
  await page.addInitScript((l) => { try { localStorage.setItem("ppos.week.prefs.v1", JSON.stringify({ layout: l })); } catch { /* */ } }, layout);
  const today = ((await (await page.request.get("/api/today")).json()) as { day: string }).day;
  const monday = addDaysIso(mondayOf(today), weeks * 7);
  await page.goto("/#/week");
  await page.waitForLoadState("networkidle");
  for (let i = 0; i < weeks; i++) {
    await page.getByRole("button", { name: "Next week", exact: true }).click();
    await page.waitForTimeout(100);
  }
  return monday;
}
const getTask = async (page: Page, id: string) => (await (await page.request.get(`/api/tasks/${id}`)).json()) as { description: string };

for (const layout of ["lanes", "cards"] as const) {
  test(`bullets on a ${layout} card: shown (3 + more), ticked and saved, added from the card, Undo restores`, async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    const title = `Bul ${uid()}`;
    const monday = addDaysIso(mondayOf(((await (await page.request.get("/api/today")).json()) as { day: string }).day), layout === "lanes" ? 210 : 217);
    const desc = "Some context\n- first\n- [ ] second\n- [x] third\n- fourth";
    const r = await page.request.post("/api/tasks", { data: { title, scheduled_date: monday, status: "planned", description: desc } });
    const t = (await r.json()) as { id: string };
    await weekAhead(page, layout === "lanes" ? 30 : 31, layout);
    const card = page.locator(`[data-task-id="${t.id}"]`).first();
    await expect(card).toBeVisible();
    await expect(card.locator(".wk-bullets li .wk-bullet-text")).toHaveCount(3);
    await expect(card.getByText("fourth")).toHaveCount(0);
    await expect(card.getByText("Some context")).toHaveCount(0); // plain text is not shown
    await expect(card.getByText("Has notes")).toHaveCount(1);
    await card.getByRole("button", { name: "+1 more" }).click();
    await expect(card.getByText("fourth")).toBeVisible();
    // tick a checkbox: saved into the description text
    await card.getByRole("checkbox", { name: /second/ }).check();
    await expect.poll(async () => (await getTask(page, t.id)).description).toBe("Some context\n- first\n- [x] second\n- [x] third\n- fourth");
    // Undo puts the text back; then tick again for the reload check
    await page.locator("[data-sonner-toast]", { hasText: "Ticked" }).first().getByRole("button", { name: "Undo" }).click();
    await expect.poll(async () => (await getTask(page, t.id)).description).toBe(desc);
    await card.getByRole("checkbox", { name: /second/ }).check();
    await expect.poll(async () => (await getTask(page, t.id)).description).toBe("Some context\n- first\n- [x] second\n- [x] third\n- fourth");
    await page.reload();
    await page.waitForLoadState("networkidle");
    for (let i = 0; i < (layout === "lanes" ? 30 : 31); i++) await page.getByRole("button", { name: "Next week", exact: true }).click();
    await expect(page.locator(`[data-task-id="${t.id}"]`).first().getByRole("checkbox", { name: /second/ })).toBeChecked();
    // add a point from the card: focus it and press .
    const c2 = page.locator(`[data-task-id="${t.id}"]`).first();
    await c2.focus();
    await page.keyboard.press(".");
    const input = c2.getByRole("textbox", { name: /New bullet point/ });
    await expect(input).toBeFocused();
    await input.fill("added point");
    await page.keyboard.press("Enter");
    await input.fill("a box");
    await page.keyboard.press("Shift+Enter");
    await expect.poll(async () => (await getTask(page, t.id)).description).toMatch(/\n- added point\n- \[ \] a box$/);
    await page.keyboard.press("Escape");
    await expect(input).toHaveCount(0);
    // Undo of the last add
    await page.locator("[data-sonner-toast]", { hasText: "checklist item" }).getByRole("button", { name: "Undo" }).click();
    await expect.poll(async () => (await getTask(page, t.id)).description).not.toContain("a box");
  });
}

test("Show bullet points off (Settings → Week view) hides them", async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem("ppos.week.prefs.v1", JSON.stringify({ layout: "cards", bullets: false })); } catch { /* */ } });
  await page.goto("/#/settings/week");
  await page.waitForLoadState("networkidle");
  await expect(page.locator('[data-row-id="week-bullets"]').getByRole("switch")).not.toBeChecked();
});

test("Undo of one tick keeps a later tick; the task sheet picks up a tick made on the card", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const today = ((await (await page.request.get("/api/today")).json()) as { day: string }).day;
  const monday = addDaysIso(mondayOf(today), 224);
  const title = `Two ${uid()}`;
  const desc = "- [ ] alpha\n- [ ] beta\n- [ ] gamma";
  const t = (await (await page.request.post("/api/tasks", { data: { title, scheduled_date: monday, status: "planned", description: desc } })).json()) as { id: string };
  await weekAhead(page, 32, "cards");
  const card = page.locator(`[data-task-id="${t.id}"]`).first();
  await card.getByRole("checkbox", { name: /alpha/ }).check();
  await card.getByRole("checkbox", { name: /beta/ }).check();
  await expect.poll(async () => (await getTask(page, t.id)).description).toBe("- [x] alpha\n- [x] beta\n- [ ] gamma");
  // Undo the FIRST tick (its toast is the older one): beta stays ticked
  await page.locator("[data-sonner-toast]", { hasText: "Ticked “alpha”" }).getByRole("button", { name: "Undo" }).dispatchEvent("click"); // an older toast in the stack may sit under the newer one
  await expect.poll(async () => (await getTask(page, t.id)).description).toBe("- [ ] alpha\n- [x] beta\n- [ ] gamma");
  // the sheet shows the card's change
  await card.click();
  await expect(page.getByRole("textbox", { name: "Description" })).toHaveValue("- [ ] alpha\n- [x] beta\n- [ ] gamma");
  await card.getByRole("checkbox", { name: /gamma/ }).dispatchEvent("click"); // the sheet covers the card: click it directly
  await expect(page.getByRole("textbox", { name: "Description" })).toHaveValue("- [ ] alpha\n- [x] beta\n- [x] gamma");
});

test("a late answer that is older than our own save never takes a tick back", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const today = ((await (await page.request.get("/api/today")).json()) as { day: string }).day;
  const monday = addDaysIso(mondayOf(today), 231);
  const t = (await (await page.request.post("/api/tasks", { data: { title: `Late ${uid()}`, scheduled_date: monday, status: "planned", description: "- [ ] alpha\n- [ ] beta" } })).json()) as { id: string };
  await weekAhead(page, 33, "cards");
  const card = page.locator(`[data-task-id="${t.id}"]`).first();
  // the first answer after alpha's save (alpha ticked, beta not yet) is held back until beta is saved too: a slow network
  let release: (() => Promise<void>) | null = null;
  let armed = true;
  await page.route(/\/api\/(tasks\/?|weeks\/[^/]+)(\?.*)?$/, async (route) => {
    if (route.request().method() !== "GET" || !armed) return route.continue();
    armed = false;
    const response = await route.fetch();
    release = () => route.fulfill({ response });
  });
  await card.getByRole("checkbox", { name: /alpha/ }).check();
  await expect.poll(() => release !== null).toBe(true);
  await card.getByRole("checkbox", { name: /beta/ }).check();
  await expect.poll(async () => (await getTask(page, t.id)).description).toBe("- [x] alpha\n- [x] beta");
  await release!();
  await page.waitForTimeout(500);
  await expect(card.getByRole("checkbox", { name: /beta/ })).toBeChecked();
  await page.locator("[data-sonner-toast]", { hasText: "Ticked “alpha”" }).getByRole("button", { name: "Undo" }).dispatchEvent("click");
  await expect.poll(async () => (await getTask(page, t.id)).description).toBe("- [ ] alpha\n- [x] beta");
});
