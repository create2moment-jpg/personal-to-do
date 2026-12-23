import { expect, type Locator, type Page, test } from "@playwright/test";
import { nextWeeks } from "./weeks";

// The Lanes layout of the Week view: status rows x day columns, rows aligned across the days, filling the window.
// Work happens in weeks far in the future (one test, one week) so the shared demo server's own data never changes what is counted.
test.use({ serviceWorkers: "block" });

const addDaysIso = (iso: string, n: number) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const uid = () => Math.random().toString(36).slice(2, 8);
const workspaceToday = async (page: Page) => ((await (await page.request.get("/api/today")).json()) as { day: string }).day;
const mondayOf = (iso: string) => addDaysIso(iso, -((new Date(`${iso}T12:00:00Z`).getUTCDay() + 6) % 7));

async function weekAhead(page: Page, weeks: number): Promise<string> {
  const monday = addDaysIso(mondayOf(await workspaceToday(page)), weeks * 7);
  await page.goto("/#/week");
  await page.waitForLoadState("networkidle");
  await nextWeeks(page, weeks);
  await expect(page.locator(`.wkl-dayhead[data-day="${monday}"]`)).toBeVisible();
  return monday;
}
async function makeTask(page: Page, title: string, extra: Record<string, unknown> = {}) {
  const r = await page.request.post("/api/tasks", { data: { title, ...extra } });
  expect(r.ok()).toBeTruthy();
  return (await r.json()) as { id: string; title: string };
}
const getTask = async (page: Page, id: string) => (await (await page.request.get(`/api/tasks/${id}`)).json()) as { status: string; scheduled_date: string | null };
const cell = (page: Page, day: string, lane: "active" | "planned" | "done") => page.locator(`[data-cell="cell:${day}:${lane}"]`);
const card = (page: Page, id: string) => page.locator(`.wkl-grid [data-task-id="${id}"]`).first();
const reloadAt = async (page: Page, weeks: number) => {
  await page.reload();
  await page.waitForLoadState("networkidle");
  await nextWeeks(page, weeks);
};

async function dragTo(page: Page, from: Locator, to: Locator) {
  const a = (await from.boundingBox())!;
  const b = (await to.boundingBox())!;
  const sx = a.x + Math.min(30, a.width / 2);
  const sy = a.y + a.height / 2;
  const tx = b.x + b.width / 2;
  const ty = b.y + Math.min(b.height / 2, 60);
  await page.mouse.move(sx, sy);
  await page.mouse.down();
  for (let i = 1; i <= 14; i++) await page.mouse.move(sx + ((tx - sx) * i) / 14, sy + ((ty - sy) * i) / 14);
  await page.waitForTimeout(250);
  await page.mouse.up();
  await page.waitForTimeout(500);
}

test("the layout switch is Lanes by default, and the choice is remembered", async ({ page }) => {
  await page.goto("/#/week");
  await page.waitForLoadState("networkidle");
  const layout = page.getByRole("group", { name: "Layout", exact: true });
  await expect(layout.getByRole("button", { name: "Lanes" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".wkl-grid")).toBeVisible();
  await layout.getByRole("button", { name: "Cards" }).click();
  await expect(page.locator(".week-grid")).toBeVisible();
  await expect(page.locator(".wkl-grid")).toHaveCount(0);
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(page.locator(".week-grid")).toBeVisible();
  await page.getByRole("group", { name: "Layout", exact: true }).getByRole("button", { name: "Lanes" }).click();
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(page.locator(".wkl-grid")).toBeVisible();
});

test("rows line up across the days, and each row names its status and the week's count", async ({ page }) => {
  const monday = await weekAhead(page, 5);
  const tue = addDaysIso(monday, 1);
  const wed = addDaysIso(monday, 2);
  await makeTask(page, `Lane A ${uid()}`, { scheduled_date: tue, status: "in_progress" });
  await makeTask(page, `Lane B ${uid()}`, { scheduled_date: wed, status: "blocked" });
  await makeTask(page, `Lane C ${uid()}`, { scheduled_date: wed, status: "planned" });
  await makeTask(page, `Lane D ${uid()}`, { scheduled_date: tue, status: "done" });
  await reloadAt(page, 5);
  for (const lane of ["active", "planned", "done"] as const) {
    const a = (await cell(page, monday, lane).boundingBox())!;
    for (let i = 1; i < 5; i++) {
      const b = (await cell(page, addDaysIso(monday, i), lane).boundingBox())!;
      expect(Math.abs(b.y - a.y)).toBeLessThan(1);
      expect(Math.abs(b.height - a.height)).toBeLessThan(1);
    }
  }
  const tops = await Promise.all((["active", "planned", "done"] as const).map(async (l) => (await cell(page, monday, l).boundingBox())!.y));
  expect(tops[0]).toBeLessThan(tops[1]!);
  expect(tops[1]).toBeLessThan(tops[2]!);
  const heads = page.getByRole("rowheader");
  await expect(heads.nth(0)).toContainText("In progress");
  await expect(heads.nth(0)).toContainText("1 blocked");
  await expect(heads.nth(1)).toContainText("Planned");
  await expect(heads.nth(2)).toContainText("Done");
  await expect(cell(page, wed, "active").locator(".wkl-count")).toHaveText("1");
  await expect(cell(page, wed, "active").locator(".task-card.st-blocked")).toHaveCount(1); // blocked sits in the In progress row, with its own look
});

test("dragging a card to another day and row changes its date and status; Undo puts it back", async ({ page }) => {
  const monday = await weekAhead(page, 6);
  const tue = addDaysIso(monday, 1);
  const thu = addDaysIso(monday, 3);
  const t = await makeTask(page, `Mover ${uid()}`, { scheduled_date: tue, status: "planned" });
  await reloadAt(page, 6);
  await expect(card(page, t.id)).toBeVisible();
  await dragTo(page, card(page, t.id), cell(page, thu, "active"));
  await expect.poll(async () => (await getTask(page, t.id)).scheduled_date).toBe(thu);
  expect((await getTask(page, t.id)).status).toBe("in_progress");
  await expect(cell(page, thu, "active").locator(`[data-task-id="${t.id}"]`)).toBeVisible();
  const toast = page.locator("[data-sonner-toast]", { hasText: "Moved to" });
  await expect(toast).toContainText("In progress");
  await toast.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(async () => (await getTask(page, t.id)).scheduled_date).toBe(tue);
  expect((await getTask(page, t.id)).status).toBe("planned");
  // onto the Done row: completed
  await expect(cell(page, tue, "planned").locator(`[data-task-id="${t.id}"]`)).toBeVisible();
  await dragTo(page, card(page, t.id), cell(page, tue, "done"));
  await expect.poll(async () => (await getTask(page, t.id)).status).toBe("done");
});

test("a chip from the tray dropped on a cell plans the task on that day with that status", async ({ page }) => {
  const monday = await weekAhead(page, 7);
  const wed = addDaysIso(monday, 2);
  const title = `Chip ${uid()}`;
  const t = await makeTask(page, title);
  await reloadAt(page, 7);
  await page.getByRole("textbox", { name: "Search new topics" }).fill(title);
  const chip = page.locator(`.wkt-chip[data-task-id="${t.id}"]`);
  await expect(chip).toBeVisible();
  await dragTo(page, chip, cell(page, wed, "active"));
  await expect.poll(async () => (await getTask(page, t.id)).scheduled_date).toBe(wed);
  expect((await getTask(page, t.id)).status).toBe("in_progress");
  await expect(cell(page, wed, "active").locator(`[data-task-id="${t.id}"]`)).toBeVisible();
});

test("the tray collapses, resizes by keyboard and remembers both", async ({ page }) => {
  await page.goto("/#/week");
  await page.waitForLoadState("networkidle");
  const tray = page.getByRole("region", { name: "Unscheduled work" });
  const toggle = tray.getByRole("button", { name: /Unscheduled/ });
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  const sep = tray.getByRole("separator", { name: "Resize the tray" });
  const before = Number(await sep.getAttribute("aria-valuenow"));
  await sep.focus();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await expect(sep).toHaveAttribute("aria-valuenow", String(before + 2));
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(tray.getByRole("button", { name: /Unscheduled/ })).toHaveAttribute("aria-expanded", "false");
  await tray.getByRole("button", { name: /Unscheduled/ }).click();
  await expect(tray.getByRole("separator", { name: "Resize the tray" })).toHaveAttribute("aria-valuenow", String(before + 2));
});

test("a row divider resizes the rows and the heights are remembered", async ({ page }) => {
  // high enough that no row is held at its least height: that one would take its share from the others as the room changes
  await page.setViewportSize({ width: 1440, height: 1400 });
  await page.goto("/#/week");
  await page.waitForLoadState("networkidle");
  const day = (await page.locator(".wkl-dayhead").first().getAttribute("data-day"))!;
  // The rows share the room the day headers and the tray leave them, and that room is not the test's to fix: one more line
  // of chips in the tray takes 28 px from the three rows. A divider sets each row's share, so the shares are compared.
  const heights = () => page.locator(`[data-cell^="cell:${day}:"]`).evaluateAll((cells) => cells.map((c) => c.getBoundingClientRect().height));
  const shares = async () => {
    const h = await heights();
    const sum = h.reduce((a, b) => a + b, 0);
    return h.map((x) => x / sum);
  };
  const offBy = async (want: number[]) => {
    const h = await heights();
    const sum = h.reduce((a, b) => a + b, 0);
    return Math.max(...h.map((x, i) => Math.abs(x - want[i]! * sum))); // px, in the room there is now
  };
  const first = await shares();
  const sep = page.getByRole("separator", { name: "Resize the In progress and Planned rows" });
  await sep.focus();
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowDown");
  await expect.poll(async () => (await shares())[0]).toBeGreaterThan(first[0]! + 0.08);
  const resized = await shares();
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect.poll(() => offBy(resized)).toBeLessThan(2);
  // near its left end: a day divider crosses the middle of the row divider when the columns fall that way
  await sep.dblclick({ position: { x: 40, y: 3 } });
  await expect.poll(() => offBy(first)).toBeLessThan(2);
});

test("Mon–Fri hides the weekend and gives its width to the workdays; 7 days brings it back", async ({ page }) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  const monday = await weekAhead(page, 8);
  await page.getByRole("group", { name: "View options" }).getByLabel("Weekend", { exact: true }).selectOption("show");
  const days = page.getByRole("group", { name: "Days shown" });
  await days.getByRole("button", { name: "7 days" }).click();
  const w7 = (await page.locator(`.wkl-dayhead[data-day="${monday}"]`).boundingBox())!.width;
  await expect(page.locator(`[data-cell="cell:${addDaysIso(monday, 5)}:planned"]`)).toHaveCount(1);
  await days.getByRole("button", { name: "Mon–Fri" }).click();
  await expect(days.getByRole("button", { name: "Mon–Fri" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(`[data-cell="cell:${addDaysIso(monday, 5)}:planned"]`)).toHaveCount(0);
  const w5 = (await page.locator(`.wkl-dayhead[data-day="${monday}"]`).boundingBox())!.width;
  expect(w5).toBeGreaterThan(w7 * 1.2);
  // remembered, and the select follows
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("group", { name: "Days shown" }).getByRole("button", { name: "Mon–Fri" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByLabel("Weekend", { exact: true })).toHaveValue("hide");
});

test("a hidden weekend that holds open work says so", async ({ page }) => {
  const monday = await weekAhead(page, 9);
  await makeTask(page, `Sat ${uid()}`, { scheduled_date: addDaysIso(monday, 5), status: "planned" });
  await reloadAt(page, 9);
  await page.getByRole("group", { name: "Days shown" }).getByRole("button", { name: "Mon–Fri" }).click();
  await expect(page.getByRole("button", { name: /Weekend: 1 task/ })).toBeVisible();
});

for (const [w, h] of [
  [1920, 1080],
  [2560, 1440],
  [3840, 2160],
] as const) {
  test(`the page does not scroll at ${w}x${h}; the grid and tray fill the window`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await page.goto("/#/week");
    await page.waitForLoadState("networkidle");
    await expect(page.locator(".wkl-grid")).toBeVisible();
    const m = await page.evaluate(() => {
      const main = document.getElementById("main")!;
      const grid = document.querySelector(".wkl-grid")!.getBoundingClientRect();
      const tray = document.querySelector(".wkt")!.getBoundingClientRect();
      return { mainScroll: main.scrollHeight - main.clientHeight, docScroll: document.documentElement.scrollHeight - window.innerHeight, gridBottom: grid.bottom, trayBottom: tray.bottom, h: window.innerHeight, gridH: grid.height };
    });
    expect(m.mainScroll).toBeLessThanOrEqual(1);
    expect(m.docScroll).toBeLessThanOrEqual(1);
    expect(m.trayBottom).toBeLessThanOrEqual(m.h);
    expect(m.gridH).toBeGreaterThan(h * 0.4);
  });
}

test("1280x720 stays usable: no page scroll, the grid and a one-row tray are visible", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/#/week");
  await page.waitForLoadState("networkidle");
  await expect(page.locator(".wkl-grid")).toBeVisible();
  const m = await page.evaluate(() => {
    const main = document.getElementById("main")!;
    const body = document.querySelector(".wkt-body")?.getBoundingClientRect();
    return { mainScroll: main.scrollHeight - main.clientHeight, trayH: body?.height ?? 0, bottom: document.querySelector(".wkt")!.getBoundingClientRect().bottom };
  });
  expect(m.mainScroll).toBeLessThanOrEqual(1);
  expect(m.trayH).toBeLessThan(60); // one row of chips
  expect(m.bottom).toBeLessThanOrEqual(720);
  await expect(page.getByRole("group", { name: "Layout", exact: true })).toBeVisible();
  await expect(page.locator(".wkl-dayhead").first()).toBeVisible();
});

test("keyboard: I marks in progress; Space + arrows moves a card across days and rows, and it is announced with day and row", async ({ page }) => {
  const monday = await weekAhead(page, 10);
  const tue = addDaysIso(monday, 1);
  const wed = addDaysIso(monday, 2);
  const t = await makeTask(page, `Keys ${uid()}`, { scheduled_date: tue, status: "planned" });
  await reloadAt(page, 10);
  const c = card(page, t.id);
  await c.focus();
  await page.keyboard.press("i");
  await expect.poll(async () => (await getTask(page, t.id)).status).toBe("in_progress");
  await expect(cell(page, tue, "active").locator(`[data-task-id="${t.id}"]`)).toBeVisible();
  // pick it up, one day right, one row down, drop
  await card(page, t.id).focus();
  await page.waitForTimeout(300); // the card was re-mounted in its new row: let it settle before the drag starts
  await page.keyboard.press("Space");
  await expect(page.locator("[id^='DndLiveRegion']").first()).toContainText(/picked up|is over/i); // dnd-kit follows "picked up" at once with where the card is, so either proves the pick-up
  await page.waitForTimeout(250); // dnd-kit attaches its arrow-key listener a tick after the pick-up: a human is never that fast
  // a key pressed before the listener is there is lost: pressed again until the card is over Wednesday (its number alone
  // could also be found in the card's title)
  await expect(async () => {
    await page.keyboard.press("ArrowRight");
    await expect(page.locator("[id^='DndLiveRegion']").first()).toContainText("Wednesday", { timeout: 2_000 });
  }).toPass({ timeout: 10_000 });
  await expect(page.locator("[id^='DndLiveRegion']").first()).toContainText("In progress");
  await page.keyboard.press("ArrowDown");
  await expect(page.locator("[id^='DndLiveRegion']").first()).toContainText("Planned");
  await page.keyboard.press("Space");
  await expect.poll(async () => (await getTask(page, t.id)).scheduled_date).toBe(wed);
  expect((await getTask(page, t.id)).status).toBe("planned");
});

test("a day's + adds a task on that day, and the day header offers a meeting", async ({ page }) => {
  const monday = await weekAhead(page, 11);
  const title = `Added ${uid()}`;
  await page.locator(`.wkl-dayhead[data-day="${monday}"]`).getByRole("button", { name: /Add a task on/ }).click();
  await page.getByRole("textbox", { name: /Add a task on/ }).fill(title);
  await page.keyboard.press("Enter");
  await expect(page.locator(".wkl-grid .task-card", { hasText: title })).toBeVisible();
  await expect(page.locator(`.wkl-dayhead[data-day="${monday}"]`).getByRole("button", { name: /Add a meeting on/ })).toBeVisible();
});

test("Show menu hides the Topics panel and single segments; Reset layout restores the sizes", async ({ page }) => {
  await page.goto("/#/week");
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("region", { name: "Unscheduled work" })).toBeVisible();
  await page.getByRole("button", { name: "Show", exact: false }).first().click();
  const pop = page.getByRole("group", { name: "Show", exact: true });
  await pop.getByRole("checkbox", { name: "Blocked" }).uncheck();
  await expect(page.getByRole("group", { name: "Topics" }).getByRole("button", { name: /^Blocked/ })).toHaveCount(0);
  await pop.getByRole("checkbox", { name: "Topics panel" }).uncheck();
  await expect(page.getByRole("region", { name: "Unscheduled work" })).toHaveCount(0);
  await expect(page.locator(".wkl-grid")).toBeVisible();
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("region", { name: "Unscheduled work" })).toHaveCount(0);
  await page.getByRole("button", { name: "Show", exact: false }).first().click();
  await page.getByRole("group", { name: "Show", exact: true }).getByRole("checkbox", { name: "Topics panel" }).check();
  await expect(page.getByRole("region", { name: "Unscheduled work" })).toBeVisible();
});

test("day widths: a handle between days resizes them, double-click resets, Reset layout clears it", async ({ page }) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  await page.goto("/#/week");
  await page.waitForLoadState("networkidle");
  const heads = page.locator(".wkl-dayhead");
  const handle = page.getByRole("separator", { name: /Resize Monday and Tuesday/ });
  const before = (await heads.nth(0).boundingBox())!.width;
  const hb = (await handle.boundingBox())!;
  await page.mouse.move(hb.x + hb.width / 2, hb.y + 40);
  await page.mouse.down();
  await page.mouse.move(hb.x + hb.width / 2 + 120, hb.y + 40, { steps: 8 });
  await page.mouse.up();
  const after = (await heads.nth(0).boundingBox())!.width;
  expect(after).toBeGreaterThan(before + 60);
  await page.reload();
  await page.waitForLoadState("networkidle");
  expect((await heads.nth(0).boundingBox())!.width).toBeGreaterThan(before + 60);
  await handle.dblclick();
  await expect.poll(async () => Math.abs((await heads.nth(0).boundingBox())!.width - before)).toBeLessThan(4);
  // keyboard
  await handle.focus();
  await page.keyboard.press("ArrowRight");
  await expect.poll(async () => (await heads.nth(0).boundingBox())!.width).toBeGreaterThan(before + 10);
  await page.getByRole("button", { name: "Show" }).first().click();
  await page.getByRole("button", { name: "Reset layout" }).click();
  await expect.poll(async () => Math.abs((await heads.nth(0).boundingBox())!.width - before)).toBeLessThan(4);
});

test("Cards fill the window height at 3840x2160 with the weekend hidden; the height handle shortens the days", async ({ page }) => {
  await page.addInitScript(() => { try { if (!localStorage.getItem("ppos.week.prefs.v1")) localStorage.setItem("ppos.week.prefs.v1", JSON.stringify({ layout: "cards", weekend: "hide" })); } catch { /* */ } });
  await page.setViewportSize({ width: 3840, height: 2160 });
  await page.goto("/#/week");
  await page.waitForLoadState("networkidle");
  const days = page.locator(".week-grid > .week-day");
  await expect(days).toHaveCount(5);
  const h = (await days.first().boundingBox())!;
  expect(h.y + h.height).toBeGreaterThan(2160 * 0.8);
  expect(await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight + 2)).toBe(true);
  const handle = page.getByRole("separator", { name: "Resize the height of the days" });
  await handle.focus();
  for (let i = 0; i < 6; i++) await page.keyboard.press("ArrowUp");
  await expect.poll(async () => (await days.first().boundingBox())!.height).toBeLessThan(h.height - 100);
  await handle.dblclick();
  await expect.poll(async () => (await days.first().boundingBox())!.height).toBeGreaterThan(h.height - 10);
});

test("a tray chip dropped back on the tray changes nothing (an In progress task is not sent to the backlog)", async ({ page }) => {
  const t = await makeTask(page, `Chip ${uid()}`, { status: "in_progress" });
  await page.goto("/#/week");
  await page.waitForLoadState("networkidle");
  await page.getByRole("group", { name: "Topics" }).getByRole("button", { name: /^In progress/ }).click();
  const chip = page.locator(`.wkt-chip[data-task-id="${t.id}"]`);
  await expect(chip).toBeVisible();
  const b = (await chip.boundingBox())!;
  await page.mouse.move(b.x + 20, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + 40, b.y + b.height / 2 + 2, { steps: 4 });
  await page.mouse.move(b.x + 60, b.y + b.height / 2, { steps: 4 });
  await page.mouse.up();
  await page.waitForTimeout(600);
  expect((await getTask(page, t.id)).status).toBe("in_progress");
});
