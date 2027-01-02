import { expect, type Locator, type Page, test } from "@playwright/test";
import { nextWeeks, openShow, setWeekend } from "./weeks";

test.setTimeout(90_000); // most tests walk weeks ahead, one click at a time

// These tests are about the Cards layout of the Week view (the Lanes layout, the default, has its own spec: week-lanes.spec.ts).
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    try {
      if (!localStorage.getItem("ppos.week.prefs.v1")) localStorage.setItem("ppos.week.prefs.v1", JSON.stringify({ layout: "cards" }));
    } catch {
      /* storage blocked */
    }
  });
});


// The redesigned Week view (docs/specs/week-view.md). Titles are unique per run and most tests work in a week far in the
// future (one test, one week), so the shared demo server's own data never changes what they count.
test.use({ serviceWorkers: "block" });

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const dayLabel = (iso: string) => {
  const d = new Date(`${iso}T12:00:00Z`);
  return `${DAY_NAMES[d.getUTCDay()]} ${d.getUTCDate()} ${MONTH_NAMES[d.getUTCMonth()]}`;
};
const addDaysIso = (iso: string, n: number) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const uid = () => Math.random().toString(36).slice(2, 8);
const workspaceToday = async (page: Page) => ((await (await page.request.get("/api/today")).json()) as { day: string }).day;
const mondayOf = (iso: string) => addDaysIso(iso, -((new Date(`${iso}T12:00:00Z`).getUTCDay() + 6) % 7));

async function weekAhead(page: Page, weeks: number): Promise<string> {
  const monday = addDaysIso(mondayOf(await workspaceToday(page)), weeks * 7);
  await page.goto("/#/week");
  await page.waitForLoadState("networkidle");
  await nextWeeks(page, weeks);
  await expect(page.getByRole("region", { name: dayLabel(monday) })).toBeVisible();
  return monday;
}
/** Reload keeps the Week view's preferences but returns to the current week: go back `weeks` ahead. */
async function reloadAt(page: Page, weeks: number) {
  await page.reload();
  await page.waitForLoadState("networkidle");
  await nextWeeks(page, weeks);
}
async function makeTask(page: Page, title: string, extra: Record<string, unknown> = {}) {
  const r = await page.request.post("/api/tasks", { data: { title, ...extra } });
  expect(r.ok()).toBeTruthy();
  return (await r.json()) as { id: string; title: string };
}
const getTask = async (page: Page, id: string) => (await (await page.request.get(`/api/tasks/${id}`)).json()) as Record<string, unknown>;
const card = (page: Page, id: string) => page.locator(`.week-grid [data-task-id="${id}"]`).first();
const opacity = (l: Locator) => l.evaluate((e) => Number(getComputedStyle(e).opacity));
const height = async (l: Locator) => (await l.boundingBox())!.height;

async function dragTo(page: Page, from: Locator, to: { x: number; y: number }) {
  const box = (await from.boundingBox())!;
  const sx = box.x + Math.min(30, box.width / 2);
  const sy = box.y + box.height / 2;
  await page.mouse.move(sx, sy);
  await page.mouse.down();
  for (let i = 1; i <= 14; i++) await page.mouse.move(sx + ((to.x - sx) * i) / 14, sy + ((to.y - sy) * i) / 14);
  await page.waitForTimeout(250);
  await page.mouse.up();
  await page.waitForTimeout(500);
}
const centre = async (l: Locator) => {
  const b = (await l.boundingBox())!;
  const v = l.page().viewportSize()!;
  return { x: b.x + Math.min(b.width, v.width - b.x) / 2, y: Math.max(b.y, 0) + Math.min(b.height, v.height - Math.max(b.y, 0), 200) / 2 + 40 };
};

test("status strip counts the week; a chip focuses a state and dims the rest, Esc clears", async ({ page }) => {
  const monday = await weekAhead(page, 3);
  const tue = addDaysIso(monday, 1);
  const a = await makeTask(page, `Plain ${uid()}`, { scheduled_date: tue, status: "planned" });
  const b = await makeTask(page, `Working ${uid()}`, { scheduled_date: tue, status: "in_progress" });
  const c = await makeTask(page, `Stuck ${uid()}`, { scheduled_date: tue, status: "blocked" });
  const d = await makeTask(page, `Finished ${uid()}`, { scheduled_date: tue, status: "done" });
  await reloadAt(page, 3);
  await expect(card(page, a.id)).toBeVisible();
  const strip = page.getByRole("group", { name: "Status of this week" });
  await expect(strip.getByRole("button", { name: /In progress/ })).toContainText("1");
  await expect(strip.getByRole("button", { name: /Blocked/ })).toContainText("1");
  await expect(strip.getByRole("button", { name: /Planned/ })).toContainText("1");
  await expect(strip.getByRole("button", { name: /Done/ })).toContainText("1");
  await expect(strip.getByRole("button", { name: /overdue/ })).toHaveCount(0); // a future week has none

  await strip.getByRole("button", { name: /In progress/ }).click();
  await expect(strip.getByRole("button", { name: /In progress/ })).toHaveAttribute("aria-pressed", "true");
  await expect(strip.getByRole("status")).toContainText("Focusing on In progress: 1 task");
  await expect.poll(() => opacity(card(page, b.id))).toBe(1);
  await expect.poll(() => opacity(card(page, a.id))).toBeLessThan(0.5);
  await expect.poll(() => opacity(card(page, c.id))).toBeLessThan(0.5);
  await expect(card(page, a.id)).toBeVisible(); // dimmed, never hidden
  await strip.getByRole("button", { name: /In progress/ }).click(); // again: clear
  await expect.poll(() => opacity(card(page, a.id))).toBe(1);
  await strip.getByRole("button", { name: /Blocked/ }).click();
  await expect.poll(() => opacity(card(page, c.id))).toBe(1);
  await expect.poll(() => opacity(card(page, b.id))).toBeLessThan(0.5);
  await page.keyboard.press("Escape");
  await expect(strip.getByRole("button", { name: /Blocked/ })).toHaveAttribute("aria-pressed", "false");
  await expect.poll(() => opacity(card(page, b.id))).toBe(1);
  void d;
});

test("done work is one small line at the bottom of the day; Hide done hides it, the Done chip keeps counting", async ({ page }) => {
  const monday = await weekAhead(page, 4);
  const wed = addDaysIso(monday, 2);
  const open = await makeTask(page, `Open ${uid()}`, { scheduled_date: wed, status: "planned", estimate_minutes: 30 });
  const done = await makeTask(page, `Closed ${uid()}`, { scheduled_date: wed, status: "done", estimate_minutes: 30 });
  await reloadAt(page, 4);
  const col = page.getByRole("region", { name: dayLabel(wed) });
  await expect(card(page, open.id)).toBeVisible();
  const o = (await card(page, open.id).boundingBox())!;
  const dn = (await card(page, done.id).boundingBox())!;
  expect(dn.y).toBeGreaterThan(o.y + o.height); // below the open work
  expect(dn.height).toBeLessThan(o.height * 0.65); // a single small line
  await expect(col.getByRole("button", { name: /Done · 1/ })).toBeVisible();
  await expect(card(page, done.id)).toHaveAttribute("data-state", "done");
  // fold the group (remembered)
  await col.getByRole("button", { name: /Done · 1/ }).click();
  await expect(card(page, done.id)).toHaveCount(0);
  await reloadAt(page, 4);
  await expect(card(page, open.id)).toBeVisible();
  await expect(card(page, done.id)).toHaveCount(0);
  await col.getByRole("button", { name: /Done · 1/ }).click();
  await expect(card(page, done.id)).toBeVisible();
  // Hide done
  await openShow(page);
  const hide = page.getByRole("button", { name: "Hide done" });
  await hide.click();
  await expect(hide).toHaveAttribute("aria-pressed", "true");
  await expect(card(page, done.id)).toHaveCount(0);
  await expect(col.getByRole("button", { name: /Done ·/ })).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Status of this week" }).getByRole("button", { name: /Done/ })).toContainText("1");
  await hide.click();
  await expect(card(page, done.id)).toBeVisible();
});

test("in progress and blocked cards are told apart by icon, label and accessible name; a menu and keys change the state", async ({ page }) => {
  const monday = await weekAhead(page, 5);
  const thu = addDaysIso(monday, 3);
  const plain = await makeTask(page, `Plain ${uid()}`, { scheduled_date: thu, status: "planned", priority: 1 });
  const prog = await makeTask(page, `Progress ${uid()}`, { scheduled_date: thu, status: "in_progress" });
  const block = await makeTask(page, `Blocked ${uid()}`, { scheduled_date: thu, status: "blocked" });
  await reloadAt(page, 5);
  const col = page.getByRole("region", { name: dayLabel(thu) });
  await expect(col.getByRole("button", { name: `${prog.title} (in progress)`, exact: true })).toBeVisible();
  await expect(col.getByRole("button", { name: `${block.title} (blocked)`, exact: true })).toBeVisible();
  await expect(col.getByRole("button", { name: plain.title, exact: true })).toBeVisible();
  await expect(card(page, prog.id).locator(".wk-state")).toHaveText("In progress");
  await expect(card(page, block.id).locator(".wk-state")).toHaveText("Blocked");
  await expect(card(page, plain.id).locator(".wk-state")).toHaveCount(0);
  await expect(card(page, plain.id).locator(".wk-prio")).toHaveText("P1");
  // order inside the day: In progress, Blocked, Planned
  const ys = await Promise.all([prog, block, plain].map(async (t) => (await card(page, t.id).boundingBox())!.y));
  expect(ys[0]).toBeLessThan(ys[1]!);
  expect(ys[1]).toBeLessThan(ys[2]!);
  // not colour alone: the blocked card has its own edge and ring, the in-progress one a tint
  const bg = (l: Locator) => l.evaluate((e) => getComputedStyle(e).backgroundColor);
  expect(await bg(card(page, prog.id))).not.toBe(await bg(card(page, plain.id)));
  expect(await bg(card(page, block.id))).not.toBe(await bg(card(page, plain.id)));
  // the status menu
  await card(page, plain.id).hover();
  await page.getByRole("button", { name: new RegExp(`Change status of ${plain.title}`) }).click();
  const menu = page.getByRole("menu", { name: `Status of ${plain.title}` });
  await expect(menu.getByRole("menuitemradio", { name: "Planned" })).toHaveAttribute("aria-checked", "true");
  await menu.getByRole("menuitemradio", { name: "In progress" }).click();
  await expect.poll(async () => (await getTask(page, plain.id)).status).toBe("in_progress");
  // the keyboard path: B blocks, B again plans
  await card(page, plain.id).focus();
  await page.keyboard.press("b");
  await expect.poll(async () => (await getTask(page, plain.id)).status).toBe("blocked");
  await expect(card(page, plain.id)).toHaveAttribute("data-state", "blocked");
  await card(page, plain.id).focus();
  await page.keyboard.press("b");
  await expect.poll(async () => (await getTask(page, plain.id)).status).toBe("planned");
  // the done toggle is still the check
  await card(page, plain.id).getByRole("checkbox", { name: "Mark as done" }).click();
  await expect.poll(async () => (await getTask(page, plain.id)).status).toBe("done");
});

test("the weekend folds to a rail, unfolds on open work, and a folded day still takes a drop", async ({ page }) => {
  const monday = await weekAhead(page, 6);
  const sat = addDaysIso(monday, 5);
  const sun = addDaysIso(monday, 6);
  const mon = await makeTask(page, `Monday ${uid()}`, { scheduled_date: monday, status: "planned" });
  await reloadAt(page, 6);
  const satCol = page.getByRole("region", { name: dayLabel(sat) });
  const sunCol = page.getByRole("region", { name: dayLabel(sun) });
  await expect(satCol).toHaveClass(/folded/);
  await expect(sunCol).toHaveClass(/folded/);
  expect((await satCol.boundingBox())!.width).toBeLessThan(80); // a rail
  const monW = (await page.getByRole("region", { name: dayLabel(monday) }).boundingBox())!.width;
  expect(monW).toBeGreaterThan(165); // 12rem minimum
  // view option: show, then fold again
  await setWeekend(page, "show");
  await expect(satCol).not.toHaveClass(/folded/);
  await setWeekend(page, "auto");
  await expect(satCol).toHaveClass(/folded/);
  // a click on the rail opens it
  await satCol.getByRole("button", { name: /^Show Saturday/ }).click();
  await expect(satCol).not.toHaveClass(/folded/);
  await reloadAt(page, 6);
  await expect(satCol).toHaveClass(/folded/);
  // drop on the folded Sunday: the day unfolds, the task is planned there
  // hovering a folded day opens it and the columns shift: aim again at the opened day before the drop
  {
    const from = (await card(page, mon.id).boundingBox())!;
    const target = await centre(sunCol);
    await page.mouse.move(from.x + Math.min(30, from.width / 2), from.y + from.height / 2);
    await page.mouse.down();
    for (let i = 1; i <= 14; i++) await page.mouse.move(from.x + 30 + ((target.x - from.x - 30) * i) / 14, from.y + from.height / 2 + ((target.y - from.y - from.height / 2) * i) / 14);
    await expect(sunCol).not.toHaveClass(/folded/);
    const opened = await centre(sunCol);
    await page.mouse.move(opened.x, opened.y, { steps: 5 });
    await page.waitForTimeout(250);
    await page.mouse.up();
  }
  await expect.poll(async () => (await getTask(page, mon.id)).scheduled_date).toBe(sun);
  await expect(sunCol).not.toHaveClass(/folded/); // it holds open work now
  await expect(card(page, mon.id)).toBeVisible();
  // fold forces it, the badge counts
  await setWeekend(page, "fold");
  await expect(sunCol).toHaveClass(/folded/);
  await expect(sunCol.locator(".wk-badge")).toHaveText("1");
  await setWeekend(page, "auto");
});

test("hiding the weekend leaves Mon-Fri, and says when a hidden day holds work", async ({ page }) => {
  const monday = await weekAhead(page, 7);
  const sat = addDaysIso(monday, 5);
  await makeTask(page, `Weekend work ${uid()}`, { scheduled_date: sat, status: "planned" });
  await reloadAt(page, 7);
  const days = page.locator(".week-grid > .week-day");
  await expect(days).toHaveCount(7);
  await setWeekend(page, "hide");
  await expect(days).toHaveCount(5);
  await expect(page.getByRole("region", { name: dayLabel(sat) })).toHaveCount(0);
  const note = page.getByRole("button", { name: /Weekend: [1-9]\d* tasks?/ });
  await expect(note).toBeVisible();
  const widths = await days.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().width));
  expect(Math.min(...widths)).toBeGreaterThan(150);
  await note.click(); // shows it for now; the setting stays
  await expect(days).toHaveCount(7);
  await openShow(page);
  await expect(page.getByLabel("Weekend", { exact: true })).toHaveValue("hide");
  await reloadAt(page, 7); // hidden again
  await expect(days).toHaveCount(5);
  await setWeekend(page, "auto");
  await expect(days).toHaveCount(7);
  await expect(page.getByRole("button", { name: /Weekend: / })).toHaveCount(0);
});

test("Topics panel: New, Sprint, In progress, Blocked and Done segments; drag a new topic onto a day", async ({ page }) => {
  const today = await workspaceToday(page);
  const fresh = await makeTask(page, `Fresh topic ${uid()}`, { priority: 2 });
  const prog = await makeTask(page, `Unplanned progress ${uid()}`, { status: "in_progress" });
  const blocked = await makeTask(page, `Waiting thing ${uid()}`, { status: "blocked" });
  const fin = await makeTask(page, `Finished now ${uid()}`, { scheduled_date: today });
  await page.request.post(`/api/tasks/${fin.id}/move`, { data: { status: "done" } });
  await page.goto("/#/week");
  await page.waitForLoadState("networkidle");
  const seg = (name: RegExp) => page.getByRole("group", { name: "Topics" }).getByRole("button", { name });
  // New: newest first, with the "created this week" dot
  const newest = page.getByRole("region", { name: "Backlog", exact: true }).locator("[data-task-id]").first();
  await expect(newest).toHaveAttribute("data-task-id", fresh.id);
  await expect(newest.locator(".wk-newdot")).toBeVisible();
  await expect(seg(/^New/)).toHaveAttribute("aria-pressed", "true");
  // In progress: includes work that is on no day
  await seg(/^In progress/).click();
  const prp = page.getByRole("region", { name: "In progress" });
  await expect(prp.locator(`[data-task-id="${prog.id}"]`)).toContainText("Not planned for a day");
  await seg(/^Blocked/).click();
  await expect(page.getByRole("region", { name: "Blocked" }).locator(`[data-task-id="${blocked.id}"]`)).toBeVisible();
  await seg(/^Done/).click();
  const dp = page.getByRole("region", { name: "Done" });
  await expect(dp.locator(`[data-task-id="${fin.id}"]`)).toHaveAttribute("data-state", "done");
  await expect(dp.locator(".topics-day-head").first()).toBeVisible();
  // counts, and the choice is remembered
  await expect(seg(/^Done/)).toContainText(/\d+/);
  await page.reload();
  await expect(seg(/^Done/)).toHaveAttribute("aria-pressed", "true");
  await seg(/^New/).click();
  // drag from New onto a day
  const target = page.getByRole("region", { name: dayLabel(today) });
  const src = page.getByRole("region", { name: "Backlog", exact: true }).locator(`[data-task-id="${fresh.id}"]`);
  await expect(src).toBeVisible();
  await dragTo(page, src, await centre(target));
  await expect.poll(async () => (await getTask(page, fresh.id)).scheduled_date).toBe(today);
  await expect(card(page, fresh.id)).toBeVisible();
  void blocked;
});

test("objectives are a row of pills; Edit opens the editor", async ({ page }) => {
  await weekAhead(page, 8);
  const row = page.getByRole("group", { name: "Weekly objectives" });
  await row.getByRole("button", { name: "Set this week's objectives" }).click();
  const text = `Ship ${uid()}`;
  await page.getByLabel("Objective 1", { exact: true }).fill(text);
  await page.getByLabel("Objective 1", { exact: true }).blur();
  await page.getByRole("button", { name: "Done editing" }).click();
  await expect(row).toContainText(text);
  expect(await row.locator(".wk-pill").count()).toBe(1);
  const tick = row.getByRole("checkbox", { name: new RegExp(text) });
  await expect(tick).toHaveAttribute("aria-checked", "false");
  await tick.click();
  await expect(tick).toHaveAttribute("aria-checked", "true");
  await row.getByRole("button", { name: "Edit objectives" }).click();
  await expect(page.getByLabel("Objective 1 done")).toBeChecked();
  await expect(page.getByLabel("Objective 1", { exact: true })).toHaveValue(text);
});

test("density: Compact makes cards shorter, one line titles, and is remembered", async ({ page }) => {
  const monday = await weekAhead(page, 9);
  const t = await makeTask(page, `A rather long title that needs more than one line in a narrow column ${uid()}`, { scheduled_date: addDaysIso(monday, 1), estimate_minutes: 45, priority: 2 });
  await reloadAt(page, 9);
  const c = card(page, t.id);
  await expect(c).toBeVisible();
  const comfy = await height(c);
  const titleLines = async () => c.locator(".t-title").evaluate((e) => Math.round(e.getBoundingClientRect().height / parseFloat(getComputedStyle(e).lineHeight)));
  expect(await titleLines()).toBeLessThanOrEqual(2); // never 3 or 4 lines
  await openShow(page);
  const compact = page.getByRole("group", { name: "Density" }).getByRole("button", { name: "Compact" });
  await compact.click();
  await expect(compact).toHaveAttribute("aria-pressed", "true");
  expect(await height(c)).toBeLessThan(comfy);
  expect(await titleLines()).toBe(1);
  await reloadAt(page, 9);
  await openShow(page);
  await expect(page.getByRole("group", { name: "Density" }).getByRole("button", { name: "Compact" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("group", { name: "Density" }).getByRole("button", { name: "Comfortable" }).click();
  expect(Math.abs((await height(card(page, t.id))) - comfy)).toBeLessThan(2);
});

/** Expand a day's meetings line when it is collapsed (other series may share the day). */
async function openMeetings(col: Locator) {
  const t = col.locator(".wd-meet-toggle");
  if ((await t.count()) && (await t.getAttribute("aria-expanded")) === "false") await t.click();
}

test("add a weekly meeting from a day header: it shows on this week and the next", async ({ page, request }) => {
  const monday = await weekAhead(page, 10);
  const wed = addDaysIso(monday, 2);
  const title = `E2E weekly sync ${uid()}`;
  await page.getByRole("button", { name: `Add a meeting on ${dayLabel(wed)}` }).click();
  const dialog = page.getByRole("dialog", { name: "New meeting" });
  await expect(dialog).toBeVisible();
  // the repeat choices are there at once, and the time is a real half-hour
  for (const name of ["Every day", "Every weekday", "Every 2 weeks"]) await expect(dialog.getByRole("button", { name })).toBeVisible();
  await expect(dialog.getByLabel("Start time")).toHaveValue(/^\d\d:(00|30)$/);
  await dialog.getByPlaceholder(/Team stand-up/).fill(title);
  await dialog.getByRole("button", { name: "Every week on Wed" }).click();
  await expect(dialog.getByRole("button", { name: "Every week on Wed" })).toHaveAttribute("aria-pressed", "true");
  await dialog.getByRole("button", { name: "Add meeting" }).click();
  const col = page.getByRole("region", { name: dayLabel(wed) });
  await expect(col.locator(".wd-meeting, .wd-meet-toggle").first()).toBeVisible(); // at once, no reload
  await openMeetings(col);
  await expect(col.getByText(title)).toBeVisible();
  await page.getByRole("button", { name: "Next week", exact: true }).click();
  const next = page.getByRole("region", { name: dayLabel(addDaysIso(wed, 7)) });
  await expect(next.locator(".wd-meeting, .wd-meet-toggle").first()).toBeVisible();
  await openMeetings(next);
  await expect(next.getByText(title)).toBeVisible();
  const series = (await (await request.get("/api/meeting-series")).json()) as { title: string; series_key: string }[];
  const mine = series.find((s) => s.title === title);
  expect(mine).toBeTruthy();
  await request.delete(`/api/meeting-series/${encodeURIComponent(mine!.series_key)}`);
});

test("a click on the empty part of a meetings line opens the dialog on that day; capture adds a meeting from the Week view", async ({ page, request }) => {
  const monday = await weekAhead(page, 11);
  const tue = addDaysIso(monday, 1);
  for (const [i, start] of ["08:00", "11:00"].entries())
    expect((await request.post("/api/meetings/schedule", { data: { title: `E2E two ${i} ${uid()}`, day: tue, start_time: start, minutes: 30, people: [], topic: null, location: null, kind: "meeting", recurrence: null } })).ok()).toBeTruthy();
  await reloadAt(page, 11);
  const col = page.getByRole("region", { name: dayLabel(tue) });
  const toggle = col.locator(".wd-meet-toggle");
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(col.locator(".wd-meeting")).toHaveCount(0); // collapsed
  await col.locator(".wd-meet-empty").click({ force: true });
  const dialog = page.getByRole("dialog", { name: "New meeting" });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('input[type="date"]')).toHaveValue(tue);
  await page.keyboard.press("Escape");
  await toggle.click();
  await expect(col.getByText(/E2E two 0/)).toBeVisible();
  await expect(col.getByText(/E2E two 1/)).toBeVisible();
  // capture, from the Week view
  const title = `E2E week capture ${uid()}`;
  await page.keyboard.press("c");
  await page.getByLabel("Capture text").fill(`meeting: ${title} @${tue} @09:30 ~20m weekly`);
  await expect(page.locator(".capture-preview")).toContainText("Recurring meeting");
  await page.getByLabel("Capture text").press("Enter");
  await expect.poll(async () => ((await (await request.get("/api/meeting-series")).json()) as { title: string }[]).some((s) => s.title === title)).toBe(true);
  const series = (await (await request.get("/api/meeting-series")).json()) as { title: string; series_key: string }[];
  await request.delete(`/api/meeting-series/${encodeURIComponent(series.find((s) => s.title === title)!.series_key)}`);
});

test("focus mode hides the sidebar, the gadget dock and Topics; Esc, the toggle and the button at the top left leave it", async ({ page }) => {
  await weekAhead(page, 1);
  const sidebar = page.locator("nav.sidebar");
  await expect(sidebar).toBeVisible();
  await expect(page.getByRole("region", { name: "Backlog", exact: true })).toBeVisible();
  const before = (await page.locator(".week-grid").boundingBox())!.width;
  await page.getByRole("button", { name: "Focus", exact: true }).click();
  await expect(sidebar).toBeHidden();
  await expect(page.locator("aside.rail")).toBeHidden();
  await expect(page.getByRole("region", { name: "Backlog", exact: true })).toHaveCount(0);
  expect((await page.locator(".week-grid").boundingBox())!.width).toBeGreaterThan(before + 250);
  await expect(page.locator(".shell")).toHaveAttribute("data-focus", "true");
  // remembered
  await page.reload();
  await expect(page.locator(".week-grid")).toBeVisible(); // the app runs again: a hidden sidebar alone is also true of an empty page
  await expect(sidebar).toBeHidden();
  // navigation stays reachable
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("dialog", { name: "Command menu" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Command menu" })).toHaveCount(0);
  await expect(sidebar).toBeHidden(); // that Escape closed the menu, not the mode
  await page.keyboard.press("Escape");
  await expect(sidebar).toBeVisible();
  // the backslash shortcut, and the button where the menu was
  await page.keyboard.press("\\");
  await expect(sidebar).toBeHidden();
  await page.getByRole("button", { name: "Show menu" }).click();
  await expect(sidebar).toBeVisible();
  // g t still goes to Today from focus mode
  await page.keyboard.press("\\");
  await page.keyboard.press("g");
  await page.keyboard.press("t");
  await expect(page).toHaveURL(/#\/today/);
  await expect(sidebar).toBeVisible(); // focus mode is the Week view's: other views keep their sidebar
  await page.keyboard.press("?");
  await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toContainText("focus mode");
  await page.keyboard.press("Escape");
  await page.goto("/#/week");
  await expect(sidebar).toBeHidden(); // Week is open again, still in focus mode: only now does the key belong to it
  await page.keyboard.press("\\");
  await expect(sidebar).toBeVisible();
});

test("the weekly review always has the side menu, also when Week was left in focus mode", async ({ page }) => {
  await weekAhead(page, 1);
  const sidebar = page.locator("nav.sidebar");
  await page.getByRole("button", { name: "Focus", exact: true }).click();
  await expect(sidebar).toBeHidden();
  const back = (await page.getByRole("button", { name: "Show menu" }).boundingBox())!;
  expect(back.x).toBeLessThan(120);
  expect(back.y).toBeLessThan(120);
  await page.getByRole("tab", { name: "Weekly review" }).click();
  await expect(sidebar).toBeVisible();
  await page.keyboard.press("\\");
  await expect(page.getByRole("heading", { name: "Reflect" })).toBeVisible();
  await expect(sidebar).toBeVisible();
  await page.getByRole("tab", { name: "Plan", exact: true }).click();
  await expect(sidebar).toBeVisible();
});

test("the Topics panel collapses on its own", async ({ page }) => {
  await weekAhead(page, 1);
  const lane = page.getByRole("region", { name: "Backlog", exact: true });
  await expect(lane).toBeVisible();
  const before = (await page.locator(".week-grid").boundingBox())!.width;
  await page.getByRole("button", { name: "Collapse the Topics panel" }).click();
  await expect(lane).toHaveCount(0);
  expect((await page.locator(".week-grid").boundingBox())!.width).toBeGreaterThan(before + 150);
  await page.reload();
  await expect(lane).toHaveCount(0);
  await page.getByRole("button", { name: /Show the Topics panel/ }).click();
  await expect(lane).toBeVisible();
});

test.describe("a 4K monitor", () => {
  test.use({ viewport: { width: 2560, height: 1440 } });
  test("the week uses the full width, the weekend is open and the Topics panel is wider", async ({ page }) => {
    await weekAhead(page, 12);
    const grid = (await page.locator(".week-grid").boundingBox())!;
    expect(grid.width).toBeGreaterThan(1700); // no max-width cap
    const days = page.locator(".week-grid > .week-day");
    await expect(days).toHaveCount(7);
    expect(await days.evaluateAll((els) => els.every((e) => !e.classList.contains("folded")))).toBe(true); // wide: the weekend unfolds in auto
    expect((await page.getByRole("region", { name: "Backlog", exact: true }).boundingBox())!.width).toBeGreaterThan(330);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
});

test.describe("a small laptop", () => {
  test.use({ viewport: { width: 1280, height: 720 } });
  test("stays workable, and Focus mode gives workday columns of 200 px or more", async ({ page }) => {
    await weekAhead(page, 13);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await expect(page.getByRole("region", { name: "Backlog", exact: true })).toBeVisible();
    await page.keyboard.press("\\");
    const widths = await page.locator(".week-grid > .week-day:not(.folded)").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().width));
    expect(widths.length).toBe(5);
    expect(Math.min(...widths)).toBeGreaterThanOrEqual(200);
  });
});

test.describe("phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test("days stack, the page never scrolls sideways and touch targets are at least 24 px", async ({ page }) => {
    const monday = await weekAhead(page, 2);
    const t = await makeTask(page, `Phone card with a fairly long title to wrap ${uid()}`, { scheduled_date: monday, status: "in_progress", priority: 1, estimate_minutes: 30, tags: ["alpha", "beta"] });
    await reloadAt(page, 2);
    await expect(card(page, t.id)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    const a = (await page.getByRole("region", { name: dayLabel(monday) }).boundingBox())!;
    const b = (await page.getByRole("region", { name: dayLabel(addDaysIso(monday, 1)) }).boundingBox())!;
    expect(b.y).toBeGreaterThan(a.y + a.height - 2); // stacked, not side by side
    expect(Math.abs(a.x - b.x)).toBeLessThan(2);
    const small = await page.evaluate(() =>
      [...document.querySelectorAll(".week-v2 input.check, .week-v2 .wk-chip, .week-v2 .wk-status-btn, .week-v2 .seg, .week-v2 .wd-add-meeting")]
        .map((e) => e.getBoundingClientRect())
        .filter((r) => r.width > 0 && (r.width < 24 || r.height < 24)).length,
    );
    expect(small).toBe(0);
  });
});
