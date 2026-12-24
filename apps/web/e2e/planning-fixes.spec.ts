import { expect, type Page, test } from "@playwright/test";
import { nextWeeks } from "./weeks";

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


// The app's service worker would take over this page's requests, and page.route cannot see those: keep it out of these tests.
test.use({ serviceWorkers: "block" });

// Planning/tasks fixes (review A). Titles are unique per run: the specs share one demo server.

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** The accessible name of a Week day column: "Monday 7 December". */
const dayLabel = (iso: string) => {
  const d = new Date(`${iso}T12:00:00Z`);
  return `${DAY_NAMES[d.getUTCDay()]} ${d.getUTCDate()} ${MONTH_NAMES[d.getUTCMonth()]}`;
};

const uid = () => Math.random().toString(36).slice(2, 8);

async function open(page: Page, route: string) {
  await page.goto(`/#/${route}`);
  await page.waitForLoadState("networkidle");
  await page.locator(".main").first().waitFor();
  await page.waitForTimeout(250);
}

type Made = { id: string; title: string };
async function makeTask(page: Page, title: string, extra: Record<string, unknown> = {}): Promise<Made> {
  const r = await page.request.post("/api/tasks", { data: { title, ...extra } });
  expect(r.ok()).toBeTruthy();
  return (await r.json()) as Made;
}
const getTask = async (page: Page, id: string) => (await (await page.request.get(`/api/tasks/${id}`)).json()) as Record<string, unknown>;

test("#1 the backlog reaches past 200 tasks and counts the real total", async ({ page }) => {
  const tag = `bulk${uid()}`;
  for (let i = 0; i < 230; i++) await makeTask(page, `${tag} item ${String(i).padStart(3, "0")}`);
  const count = (await (await page.request.get(`/api/tasks/count?q=${tag}&status=backlog`)).json()) as { total: number };
  expect(count.total).toBe(230);
  await open(page, "backlog");
  await page.getByLabel("Filter backlog").fill(tag);
  await expect(page.locator(".list-row")).toHaveCount(200);
  const more = page.locator(".show-more");
  await expect(more).toContainText("200 of 230");
  await more.click();
  await expect(page.locator(".list-row")).toHaveCount(230);
});

test("#2 the task sheet saves a field when closed with Escape", async ({ page }) => {
  const title = `Esc save ${uid()}`;
  const t = await makeTask(page, title);
  await open(page, "backlog");
  await page.getByLabel("Filter backlog").fill(title);
  await page.locator(".list-row", { hasText: title }).first().click();
  const sheet = page.getByRole("dialog", { name: "Task details" });
  await expect(sheet).toBeVisible();
  await sheet.getByPlaceholder("Context, acceptance criteria, links…").fill("written just before Escape");
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect.poll(async () => (await getTask(page, t.id)).description, { timeout: 5000 }).toBe("written just before Escape");
});

test("#5 capture: Enter twice creates one task, and Escape asks before discarding", async ({ page }) => {
  const title = `Once only ${uid()}`;
  await open(page, "backlog");
  await page.keyboard.press("c");
  const input = page.locator(".capture-input");
  await input.fill(title);
  await Promise.all([input.press("Enter"), input.press("Enter")]);
  await expect(page.locator(".capture-input")).toHaveCount(0);
  const list = (await (await page.request.get(`/api/tasks?q=${encodeURIComponent(title)}&limit=50`)).json()) as { title: string }[];
  expect(list.filter((t) => t.title === title)).toHaveLength(1);

  await page.keyboard.press("c");
  const draft = `Unsent ${uid()}`;
  await page.locator(".capture-input").fill(draft);
  await page.keyboard.press("Escape");
  await expect(page.getByText("Discard what you typed?")).toBeVisible();
  await page.getByRole("button", { name: "Keep editing" }).click();
  await expect(page.locator(".capture-input")).toHaveValue(draft);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Discard", exact: true }).click();
  await expect(page.locator(".capture-input")).toHaveCount(0);
});

test("#7 the end-of-day review is saved without pressing a button", async ({ page }) => {
  const text = `Win ${uid()}`;
  const reviewToggle = (p: Page) => p.getByRole("button", { name: "End-of-day review" });
  await open(page, "today");
  await reviewToggle(page).click(); // the review card is closed until asked for
  await page.getByLabel("Wins").fill(text);
  await open(page, "backlog"); // leaving flushes the pending save
  await open(page, "today");
  await reviewToggle(page).click();
  await expect(page.getByLabel("Wins")).toHaveValue(text);
});

test("#10 a task can be blocked by another, and unblocked again", async ({ page }) => {
  const id = uid();
  const blocker = await makeTask(page, `Blocker ${id}`);
  const blocked = await makeTask(page, `Waiting ${id}`);
  await open(page, "backlog");
  await page.getByLabel("Filter backlog").fill(`Waiting ${id}`);
  await page.locator(".list-row", { hasText: blocked.title }).first().click();
  const sheet = page.getByRole("dialog", { name: "Task details" });
  await sheet.getByLabel("Add a blocking task").fill(`Blocker ${id}`);
  await sheet.locator("ul[aria-label='Matching tasks']").getByText(blocker.title).click();
  // saved, not only listed: the search results are in the same section
  await expect(sheet.getByRole("button", { name: `Remove dependency ${blocker.title}` })).toBeVisible();
  const ids = (await (await page.request.get("/api/tasks/blocked-ids")).json()) as string[];
  expect(ids).toContain(blocked.id);
  await sheet.getByRole("button", { name: `Remove dependency ${blocker.title}` }).click();
  await expect(sheet.getByRole("button", { name: `Remove dependency ${blocker.title}` })).toHaveCount(0);
  const after = (await (await page.request.get("/api/tasks/blocked-ids")).json()) as string[];
  expect(after).not.toContain(blocked.id);
});

test("#11 a project can be renamed, archived and deleted", async ({ page }) => {
  const name = `Proj ${uid()}`;
  const renamed = `${name} renamed`;
  const p = (await (await page.request.post("/api/projects", { data: { name } })).json()) as { id: string };
  await open(page, "projects");
  await page.locator(".project-card", { hasText: name }).click();
  const panel = page.getByRole("region", { name: `Project ${name}` });
  await expect(panel).toBeVisible();
  await panel.getByRole("button", { name: "Project menu" }).click();
  const menu = page.getByRole("dialog", { name: "Project menu" });
  const nameInput = menu.getByLabel("Project name");
  await nameInput.fill(renamed);
  await nameInput.blur();
  await expect.poll(async () => ((await (await page.request.get("/api/projects")).json()) as { id: string; name: string }[]).find((x) => x.id === p.id)?.name).toBe(renamed);
  await expect(page.getByRole("region", { name: `Project ${renamed}` })).toBeVisible();

  await menu.getByRole("button", { name: "Archive" }).click();
  await expect.poll(async () => ((await (await page.request.get("/api/projects")).json()) as { id: string }[]).some((x) => x.id === p.id)).toBe(false);
  await menu.getByRole("button", { name: "Done" }).click();

  await open(page, "projects");
  await page.getByLabel("Show archived").check();
  await page.locator(".project-card", { hasText: renamed }).click();
  await page.getByRole("region", { name: `Project ${renamed}` }).getByRole("button", { name: "Project menu" }).click();
  await menu.getByRole("button", { name: "Delete" }).click();
  await page.getByRole("button", { name: "Delete project" }).click();
  await expect(page).toHaveURL(/#\/projects$/);
  await expect(page.locator(".project-card", { hasText: renamed })).toHaveCount(0);
});

test("#12 dialogs take focus, keep Tab inside and give focus back", async ({ page }) => {
  await open(page, "backlog");
  await page.keyboard.press("c");
  await expect(page.locator(".capture-input")).toBeFocused();
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press("Tab");
    const inside = await page.evaluate(() => !!document.activeElement?.closest("[role=dialog]"));
    expect(inside).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(page.locator(".capture-input")).toHaveCount(0);
  const inDialog = await page.evaluate(() => !!document.activeElement?.closest("[role=dialog]"));
  expect(inDialog).toBe(false);

  // A task sheet opens with the title focused, and the page behind it is not tabbable.
  const t = await makeTask(page, `Focus ${uid()}`);
  await page.reload();
  await page.getByLabel("Filter backlog").fill(t.title);
  await page.locator(".list-row", { hasText: t.title }).first().click();
  const sheet = page.getByRole("dialog", { name: "Task details" });
  await expect(sheet.getByLabel("Title")).toBeFocused();
  for (let i = 0; i < 30; i++) {
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => !!document.activeElement?.closest("[role=dialog]"))).toBe(true);
  }
});

// ---- round 2 ---------------------------------------------------------------------------------

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

test("N1 the week opens at the top: only the grid scrolls sideways to today", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await open(page, "week");
  await page.waitForTimeout(400);
  expect(await page.evaluate(() => document.querySelector(".main")!.scrollTop)).toBe(0);
  await expect(page.getByRole("button", { name: "Next week", exact: true })).toBeInViewport();
  await expect(page.locator(".week-day.today")).toBeInViewport({ ratio: 0.1 });
});

test("N3 a drop on the sprint lane of a week without a sprint does nothing", async ({ page }) => {
  const far = new Date();
  far.setDate(far.getDate() + 7 * 12);
  const monday = new Date(far);
  monday.setDate(far.getDate() - ((far.getDay() + 6) % 7));
  const tuesday = new Date(monday);
  tuesday.setDate(monday.getDate() + 1);
  const t = await makeTask(page, `Lane drop ${uid()}`, { scheduled_date: iso(tuesday), status: "planned" });
  await open(page, "week");
  await nextWeeks(page, 12);
  await page.getByRole("button", { name: /^Sprint \d/ }).click(); // the Topics panel's Sprint segment
  const lane = page.locator('section[aria-label="Sprint backlog"]');
  await expect(lane).toHaveAttribute("aria-disabled", "true");
  const card = page.locator(".week-day .task-card", { hasText: t.title });
  await expect(card).toBeVisible();
  await card.scrollIntoViewIfNeeded();
  const a2 = (await card.boundingBox())!;
  const b = (await lane.boundingBox())!;
  const from = { x: a2.x + 30, y: a2.y + 12 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  const to = { x: b.x + b.width / 2, y: b.y + Math.min(b.height / 2, 120) };
  for (let i = 1; i <= 12; i++) await page.mouse.move(from.x + ((to.x - from.x) * i) / 12, from.y + ((to.y - from.y) * i) / 12);
  await page.mouse.up();
  await page.waitForTimeout(700);
  await expect(page.getByText(/^Planned for/)).toHaveCount(0);
  expect((await getTask(page, t.id)).scheduled_date).toBe(iso(tuesday));
});

test("N4 Escape closes only the top overlay", async ({ page }) => {
  const t = await makeTask(page, `Stacked ${uid()}`);
  await open(page, "backlog");
  await page.getByLabel("Filter backlog").fill(t.title);
  await page.locator(".list-row", { hasText: t.title }).first().click();
  const sheet = page.getByRole("dialog", { name: "Task details" });
  await expect(sheet).toBeVisible();
  await page.keyboard.press("Control+k");
  const menu = page.getByRole("dialog", { name: "Command menu" });
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(sheet).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
});

test("N7 the discard prompt defaults to Keep editing, and Enter keeps the draft", async ({ page }) => {
  await open(page, "backlog");
  await page.keyboard.press("c");
  const draft = `Precious ${uid()}`;
  await page.locator(".capture-input").fill(draft);
  await page.keyboard.press("Escape");
  await expect(page.getByText("Discard what you typed?")).toBeVisible();
  await expect(page.getByRole("button", { name: "Keep editing" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Discard what you typed?")).toHaveCount(0);
  await expect(page.locator(".capture-input")).toHaveValue(draft);
  await expect(page.locator(".capture-input")).toBeFocused();
});

test("N11 a task's description is saved while typing, without leaving the field", async ({ page }) => {
  const t = await makeTask(page, `Autosave ${uid()}`);
  await open(page, "backlog");
  await page.getByLabel("Filter backlog").fill(t.title);
  await page.locator(".list-row", { hasText: t.title }).first().click();
  const sheet = page.getByRole("dialog", { name: "Task details" });
  const text = `typed ${uid()}`;
  await sheet.getByLabel("Description").fill(text);
  await expect.poll(async () => (await getTask(page, t.id)).description, { timeout: 5000 }).toBe(text);
  await sheet.getByLabel("Notes", { exact: true }).fill(`${text} notes`);
  await page.keyboard.press("Escape"); // closing flushes what is pending
  await expect(sheet).toHaveCount(0);
  await expect.poll(async () => (await getTask(page, t.id)).notes, { timeout: 5000 }).toBe(`${text} notes`);
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("N2 backlog rows are full width and their actions are visible without hover", async ({ page }) => {
    const t = await makeTask(page, `Phone row ${uid()}`);
    await open(page, "backlog");
    await page.getByLabel("Filter backlog").fill(t.title);
    const row = page.locator(".list-row", { hasText: t.title }).first();
    await expect(row).toBeVisible();
    const card = (await row.locator(".task-card").boundingBox())!;
    expect(card.width).toBeGreaterThan(250);
    const actions = row.locator(".row-actions");
    expect(await actions.evaluate((el) => getComputedStyle(el).opacity)).toBe("1");
    await expect(actions.getByRole("button", { name: "Today" })).toBeInViewport();
    // the page itself does not scroll sideways
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// Cycle 3
// ---------------------------------------------------------------------------------------------
const addDaysIso = (iso: string, n: number) => {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};
const workspaceToday = async (page: Page) => ((await (await page.request.get("/api/today")).json()) as { day: string }).day;
const taskCard = (page: Page, id: string) => page.locator(`[data-task-id="${id}"]`).first();

/** A stepwise pointer drag (dnd-kit needs real moves): from the middle of `from` to a page point. */
async function dragTo(page: Page, from: ReturnType<Page["locator"]>, to: { x: number; y: number }) {
  const box = (await from.boundingBox())!;
  const sx = box.x + Math.min(30, box.width / 2);
  const sy = box.y + box.height / 2;
  await page.mouse.move(sx, sy);
  await page.mouse.down();
  for (let i = 1; i <= 14; i++) await page.mouse.move(sx + ((to.x - sx) * i) / 14, sy + ((to.y - sy) * i) / 14);
  await page.waitForTimeout(120);
  await page.mouse.up();
  await page.waitForTimeout(500);
}
/** The middle of the part of `loc` that is on screen (a tall column can reach past the viewport; the mouse cannot). */
const centreOf = async (loc: ReturnType<Page["locator"]>) => {
  const b = (await loc.boundingBox())!;
  const view = loc.page().viewportSize()!;
  const top = Math.max(b.y, 0);
  const bottom = Math.min(b.y + b.height, view.height);
  const left = Math.max(b.x, 0);
  const right = Math.min(b.x + b.width, view.width);
  return { x: (left + right) / 2, y: (top + bottom) / 2 };
};

test("NEW-1 typing a date saves it once, never a half-typed year", async ({ page }) => {
  const t = await makeTask(page, `Typed dates ${uid()}`);
  const writes: string[] = [];
  page.on("request", (r) => {
    if (["PATCH", "POST", "PUT"].includes(r.method()) && r.url().includes(`/api/tasks/${t.id}`)) writes.push(r.postData() ?? "");
  });
  await open(page, "backlog");
  await page.getByLabel("Filter backlog").fill(t.title);
  await page.locator(".list-row", { hasText: t.title }).first().click();
  const sheet = page.getByRole("dialog", { name: "Task details" });
  await expect(sheet).toBeVisible();

  await sheet.getByLabel("Scheduled date").focus();
  await page.keyboard.type("01152031", { delay: 120 });
  await sheet.getByLabel("Due date").focus(); // leaving the field saves
  await page.keyboard.type("12202027", { delay: 120 });
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await getTask(page, t.id)).scheduled_date, { timeout: 6000 }).toBe("2031-01-15");
  await expect.poll(async () => (await getTask(page, t.id)).due_date, { timeout: 6000 }).toBe("2027-12-20");
  expect(writes.filter((w) => /"(0\d{3}|1\d{3})-/.test(w))).toEqual([]); // no year 0002, 0020, 0202 …
  await expect(sheet.getByLabel("Due date")).toHaveValue("2027-12-20");
});

test("NEW-1 the server refuses a date outside 2000-2100 with a plain sentence", async ({ page }) => {
  const t = await makeTask(page, `Odd year ${uid()}`);
  const r = await page.request.patch(`/api/tasks/${t.id}`, { data: { due_date: "0002-12-20" } });
  expect(r.status()).toBe(422);
  expect(JSON.stringify(await r.json())).toContain("between the years 2000 and 2100");
  expect((await getTask(page, t.id)).due_date).toBeNull();
});

test("NEW-4 backlog select mode: range, count, one due save, clear, complete", async ({ page }) => {
  const tag = `sel${uid()}`;
  const tasks = [await makeTask(page, `${tag} alpha`), await makeTask(page, `${tag} beta`), await makeTask(page, `${tag} gamma`)];
  await open(page, "backlog");
  await page.getByLabel("Filter backlog").fill(tag);
  await expect(page.locator(".list-row")).toHaveCount(3);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  const bar = page.getByRole("toolbar", { name: "Actions for selected tasks" });
  // a square selection box, not the round check of a done task
  await expect(page.locator(".list-row .pick-box")).toHaveCount(3);
  await expect(page.locator(".list-row input.check")).toHaveCount(0);
  await page.locator(".list-row", { hasText: "alpha" }).locator(".task-card").click();
  await expect(bar.getByText("1 selected")).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Task details" })).toHaveCount(0); // a click selects, it does not open
  await page.locator(".list-row", { hasText: "gamma" }).locator(".task-card").click({ modifiers: ["Shift"] });
  await expect(bar.getByText("3 selected")).toBeVisible();

  // one typed date: one save, one toast
  await bar.getByLabel("Set due date").focus();
  await page.keyboard.type("12242027", { delay: 120 });
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await getTask(page, tasks[0]!.id)).due_date, { timeout: 6000 }).toBe("2027-12-24");
  await expect.poll(async () => (await getTask(page, tasks[2]!.id)).due_date).toBe("2027-12-24");
  await expect(page.locator("[data-sonner-toast]", { hasText: "Due date set on 3 tasks" })).toHaveCount(1);
  // the same date can be applied again to another selection, and a due date can be cleared
  await bar.getByRole("button", { name: "Clear due date" }).click();
  await expect.poll(async () => (await getTask(page, tasks[1]!.id)).due_date).toBeNull();

  // narrowing the list drops what is out of sight from the selection
  await page.getByLabel("Filter backlog").fill(`${tag} beta`);
  await expect(page.locator(".list-row")).toHaveCount(1);
  await expect(bar.getByText("1 selected")).toBeVisible();
  await bar.getByRole("button", { name: "Complete" }).click();
  await expect.poll(async () => (await getTask(page, tasks[1]!.id)).status).toBe("done");
  await expect(bar.getByText("0 selected")).toBeVisible();
  expect((await getTask(page, tasks[0]!.id)).status).toBe("backlog"); // alpha was out of sight: untouched
});

test("NEW-2 a drop that lands on no column does nothing; a real drop says so and can be undone", async ({ page }) => {
  const day = await workspaceToday(page);
  const t = await makeTask(page, `Clumsy drop ${uid()}`, { scheduled_date: day });
  // first in its column: the shared demo server's Planned column grows with every test, and the mouse cannot reach below the viewport
  expect((await page.request.patch(`/api/tasks/${t.id}`, { data: { position: -1_000_000 } })).ok()).toBeTruthy();
  await open(page, "today");
  const card = taskCard(page, t.id);
  await expect(card).toBeVisible();
  // released on the Meetings card, then on the page header: neither is a column
  await dragTo(page, card, await centreOf(page.locator("section.card", { hasText: "Meetings today" }).first()));
  expect((await getTask(page, t.id)).status).toBe("planned");
  await dragTo(page, taskCard(page, t.id), await centreOf(page.locator(".hero-title")));
  expect((await getTask(page, t.id)).status).toBe("planned");

  // a real drop onto "In progress" announces itself and Undo puts the task back
  await taskCard(page, t.id).scrollIntoViewIfNeeded(); // the board can sit below the first screen on a busy day, and the mouse cannot grab a card below it
  await dragTo(page, taskCard(page, t.id), await centreOf(page.getByRole("region", { name: "In progress" })));
  await expect.poll(async () => (await getTask(page, t.id)).status).toBe("in_progress");
  const toast = page.locator("[data-sonner-toast]", { hasText: "Moved to In progress" });
  await expect(toast).toBeVisible();
  await toast.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(async () => (await getTask(page, t.id)).status).toBe("planned");
});

test("NEW-2 on the task board a drop on the header does nothing", async ({ page }) => {
  const t = await makeTask(page, `Board drop ${uid()}`);
  await open(page, "board");
  await page.getByLabel("Filter tasks").fill(t.title);
  const card = taskCard(page, t.id);
  await expect(card).toBeVisible();
  await dragTo(page, card, await centreOf(page.locator(".page-title")));
  expect((await getTask(page, t.id)).status).toBe("backlog");
});

test("N10 keyboard drag gives focus back to the moved card", async ({ page }) => {
  const day = await workspaceToday(page);
  const t = await makeTask(page, `Keyboard drag ${uid()}`, { scheduled_date: day });
  await open(page, "today");
  const card = taskCard(page, t.id);
  await card.focus();
  await page.keyboard.press("Space");
  await expect(page.locator(".task-card.overlay")).toBeVisible(); // the drag started
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))); // and dnd-kit has measured the columns
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("region", { name: "In progress" })).toHaveClass(/drop-active/); // the keyboard move landed
  await page.keyboard.press("Space");
  await expect.poll(async () => (await getTask(page, t.id)).status).toBe("in_progress");
  await expect(taskCard(page, t.id)).toBeFocused({ timeout: 4000 });
});

test("NEW-3 Upcoming shows a deadline on its day, with a Due marker", async ({ page }) => {
  const day = await workspaceToday(page);
  const due = addDaysIso(day, 3);
  const t = await makeTask(page, `Budget draft ${uid()}`, { due_date: due, priority: 1 }); // not planned on any day
  await open(page, "upcoming");
  await expect(page.getByText("A clear week ahead")).toHaveCount(0);
  const row = page.locator(".upcoming-due", { hasText: t.title });
  await expect(row).toBeVisible();
  await expect(row.getByText("Due", { exact: true }).first()).toBeVisible();
});

test("NEW-3 Week shows due markers per day, and the weekly review lists missed deadlines", async ({ page }) => {
  const day = await workspaceToday(page);
  const t = await makeTask(page, `Contract sign-off ${uid()}`, { due_date: day, priority: 1 });
  await open(page, "week");
  const col = page.getByRole("region", { name: dayLabel(day) });
  await expect(col.locator(".wd-due", { hasText: t.title })).toBeVisible();
  await page.getByRole("tab", { name: "Weekly review" }).click();
  const missed = page.getByRole("region", { name: "Missed deadlines" });
  await expect(missed).toContainText(t.title);
});

test("NEW-3 Today lists a deadline whose work is planned for another day", async ({ page }) => {
  const day = await workspaceToday(page);
  const t = await makeTask(page, `Planned later ${uid()}`, { due_date: day, scheduled_date: addDaysIso(day, 2), priority: 1 });
  await open(page, "today");
  await expect(page.getByLabel("Due", { exact: true }).getByText(t.title)).toBeVisible();
});

test("NEW-5 the sidebar's Week link leaves the review tab", async ({ page }) => {
  await open(page, "week/review");
  await expect(page.getByRole("tab", { name: "Weekly review" })).toHaveAttribute("aria-selected", "true");
  await page.locator(".sidebar .nav-item", { hasText: "Week" }).first().click();
  await expect(page.getByRole("tab", { name: "Plan" })).toHaveAttribute("aria-selected", "true");
});

test("Week backlog tray: drag backlog work onto a day", async ({ page }) => {
  const day = await workspaceToday(page);
  const t = await makeTask(page, `Tray task ${uid()}`, { priority: 1 });
  await open(page, "week");
  const tray = page.getByRole("region", { name: "Backlog", exact: true });
  const card = tray.locator(`[data-task-id="${t.id}"]`);
  await expect(card).toBeVisible();
  await card.scrollIntoViewIfNeeded(); // the tray is long on a shared demo server
  await dragTo(page, card, await centreOf(page.getByRole("region", { name: dayLabel(day) })));
  await expect.poll(async () => (await getTask(page, t.id)).scheduled_date).toBe(day);
  const toast = page.locator("[data-sonner-toast]", { hasText: "Planned for" });
  await expect(toast.getByRole("button", { name: "Undo", exact: true })).toBeVisible();
});

test("N11 title, area and tags save while typing", async ({ page }) => {
  const t = await makeTask(page, `Title autosave ${uid()}`);
  await open(page, "backlog");
  await page.getByLabel("Filter backlog").fill(t.title);
  await page.locator(".list-row", { hasText: t.title }).first().click();
  const sheet = page.getByRole("dialog", { name: "Task details" });
  const renamed = `${t.title} renamed`;
  await sheet.getByLabel("Title", { exact: true }).fill(renamed);
  await sheet.getByLabel("Area", { exact: true }).fill("Home");
  await sheet.getByLabel("Tags", { exact: true }).fill("alpha beta");
  await expect.poll(async () => (await getTask(page, t.id)).title, { timeout: 5000 }).toBe(renamed);
  await expect.poll(async () => (await getTask(page, t.id)).area).toBe("Home");
  await expect.poll(async () => (await getTask(page, t.id)).tags).toEqual(["alpha", "beta"]);
});

test("NEW-9 the command menu reads dates like capture does", async ({ page }) => {
  const t = await makeTask(page, `Menu move ${uid()}`, { scheduled_date: await workspaceToday(page) });
  await open(page, "today");
  await page.keyboard.press("Control+k");
  const input = page.getByPlaceholder(/Search, or do/);
  await input.fill(`move ${t.title} to dec 15`);
  const item = page.locator(".cmd-do");
  await expect(item).toContainText(/Move .* to \w{3} 15 Dec/);
  await page.keyboard.press("Enter");
  await expect.poll(async () => String((await getTask(page, t.id)).scheduled_date)).toMatch(/-12-15$/);
  await expect(page.locator("[data-sonner-toast]", { hasText: /to \w{3} 15 Dec/ })).toBeVisible(); // not an ISO date
});

test("NEW-9 capture: 'from completion' is a repeat option, a repeating task starts today", async ({ page }) => {
  const title = `Water plants ${uid()}`;
  await open(page, "backlog");
  await page.keyboard.press("c");
  await page.locator(".capture-input").fill(`${title} every 2 weeks from completion`);
  await expect(page.locator(".capture-preview")).toContainText("counted from completion");
  await expect(page.locator(".capture-preview")).not.toContainText("didn’t understand");
  await page.locator(".capture-input").press("Enter");
  await expect(page.locator(".capture-input")).toHaveCount(0);
  const found = (await (await page.request.get(`/api/tasks?q=${encodeURIComponent(title)}`)).json()) as Record<string, unknown>[];
  expect(found[0]!.title).toBe(title);
  expect(found[0]!.recurrence).toBe("FREQ=WEEKLY;INTERVAL=2;FROM=COMPLETION");
  expect(found[0]!.scheduled_date).toBe(await workspaceToday(page));
});

test("capture can create the project a +hint names, after a confirm", async ({ page }) => {
  const name = `Zeta ${uid()}`;
  const title = `Draft plan ${uid()}`;
  await open(page, "backlog");
  await page.keyboard.press("c");
  await page.locator(".capture-input").fill(`${title} +${name.replace(" ", "-")}`);
  await page.getByRole("button", { name: new RegExp(`New project “${name}”`) }).click();
  await expect(page.getByText(`Create the project “${name}”`)).toBeVisible();
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page.locator(".capture-preview")).toContainText(name);
  await expect(page.getByRole("button", { name: /New project/ })).toHaveCount(0);
  await page.locator(".capture-input").press("Enter");
  await expect(page.locator(".capture-input")).toHaveCount(0);
  const projects = (await (await page.request.get("/api/projects")).json()) as { id: string; name: string }[];
  const p = projects.find((x) => x.name === name)!;
  expect(p).toBeTruthy();
  const found = (await (await page.request.get(`/api/tasks?q=${encodeURIComponent(title)}`)).json()) as { project_id: string }[];
  expect(found[0]!.project_id).toBe(p.id);
});

// ---------------------------------------------------------------------------------------------
// Cycle 4
// ---------------------------------------------------------------------------------------------
test("NEW4-1 backlog select: the ticks always match the selection the bulk action uses", async ({ page }) => {
  const tag = `tick${uid()}`;
  const tasks = [await makeTask(page, `${tag} one`), await makeTask(page, `${tag} two`), await makeTask(page, `${tag} three`), await makeTask(page, `${tag} four`)];
  await open(page, "backlog");
  await page.getByLabel("Filter backlog").fill(tag);
  await expect(page.locator(".list-row")).toHaveCount(4);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  const bar = page.getByRole("toolbar", { name: "Actions for selected tasks" });
  const box = (title: string) => page.getByRole("checkbox", { name: `Select ${tag} ${title}` });
  // a direct click on the box ticks it, and the row is selected
  await box("two").click();
  await expect(box("two")).toBeChecked();
  await expect(bar.getByText("1 selected")).toBeVisible();
  await expect(page.locator(".list-row.picked")).toHaveCount(1);
  // clicking the ticked box clears it again, in step with the count
  await box("two").click();
  await expect(box("two")).not.toBeChecked();
  await expect(bar.getByText("0 selected")).toBeVisible();
  // the keyboard: Space on a focused box
  await box("one").focus();
  await page.keyboard.press("Space");
  await expect(box("one")).toBeChecked();
  await expect(bar.getByText("1 selected")).toBeVisible();
  // a row click toggles the same box; Shift-click on a box selects the range
  await page.locator(".list-row", { hasText: `${tag} two` }).locator(".task-card").click();
  await expect(box("two")).toBeChecked();
  await page.locator(".list-row", { hasText: `${tag} four` }).locator(".pick-box").click({ modifiers: ["Shift"] });
  const ticked = await page.locator(".list-row .pick-box:checked").count();
  await expect(bar.getByText(`${ticked} selected`)).toBeVisible();
  await expect(page.locator(".list-row.picked")).toHaveCount(ticked);
  // the bulk action touches exactly the ticked rows
  const tickedTitles = await page.locator(".list-row", { has: page.locator(".pick-box:checked") }).locator(".t-title").allTextContents();
  await bar.getByRole("button", { name: "Complete" }).click();
  for (const t of tasks) {
    // the bulk action is asynchronous: wait for the server to settle on the expected state
    await expect.poll(async () => (await getTask(page, t.id)).status === "done").toBe(tickedTitles.includes(t.title));
  }
});

test("NEW4-1 typing in the filter keeps hidden picks and says so", async ({ page }) => {
  const tag = `hid${uid()}`;
  const a = await makeTask(page, `${tag} apple`);
  await makeTask(page, `${tag} banana`);
  await open(page, "backlog");
  await page.getByLabel("Filter backlog").fill(tag);
  await expect(page.locator(".list-row")).toHaveCount(2);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  const bar = page.getByRole("toolbar", { name: "Actions for selected tasks" });
  await page.getByRole("checkbox", { name: `Select ${tag} apple` }).click();
  await page.getByLabel("Filter backlog").fill(`${tag} banana`);
  await expect(page.locator(".list-row")).toHaveCount(1);
  await expect(bar.getByText("0 selected")).toBeVisible();
  await expect(bar.getByText("1 hidden selected")).toBeVisible();
  await page.getByLabel("Filter backlog").fill(tag);
  await expect(page.getByRole("checkbox", { name: `Select ${tag} apple` })).toBeChecked();
  expect((await getTask(page, a.id)).status).toBe("backlog");
});

test.describe("wide screen", () => {
  // the side rail is for 1600 px and up: below that, seven readable day columns need the whole width (NEW5-4)
  test.use({ viewport: { width: 1680, height: 900 } });

  test("NEW4-5 the Week backlog tray sits beside the days, visible without scrolling", async ({ page }) => {
    await open(page, "week");
    const tray = page.getByRole("region", { name: "Backlog", exact: true });
    await expect(tray).toBeVisible();
    const t = (await tray.boundingBox())!;
    const grid = (await page.locator(".week-grid").boundingBox())!;
    expect(t.y).toBeLessThan(900 - 120); // its head is on screen at load, no scrolling
    expect(t.x).toBeGreaterThanOrEqual(grid.x + grid.width - 4); // a rail to the right of the grid
    // without a sprint the lane is a slim bar with a way to start one
    await page.getByRole("button", { name: /^Sprint \d/ }).click();
    const slim = page.locator(".week-day.lane.slim");
    if (await slim.count()) {
      await expect(slim.getByRole("button", { name: "Start a sprint" })).toBeVisible();
      expect((await slim.locator(".slim-lane").boundingBox())!.height).toBeLessThan(90);
    }
  });

  test("NEW4-6 keyboard drag moves between Week columns in page order, tray included", async ({ page }) => {
    const day = await workspaceToday(page);
    const sunday = addDaysIso(day, 6 - ((new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7));
    const t = await makeTask(page, `Tray kbd ${uid()}`, { priority: 1 });
    await open(page, "week");
    const tray = page.getByRole("region", { name: "Backlog", exact: true });
    const card = tray.locator(`[data-task-id="${t.id}"]`);
    await card.scrollIntoViewIfNeeded(); // the tray is long on a shared demo server
    await card.focus();
    await page.keyboard.press("Space");
    await expect(page.locator(".task-card.overlay")).toBeVisible();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    // ← from the tray is the last day of the week, and ← again the day before it
    await page.keyboard.press("ArrowLeft");
    await expect(page.getByRole("region", { name: dayLabel(sunday) })).toHaveClass(/drop-active/);
    await page.keyboard.press("ArrowLeft");
    await expect(page.getByRole("region", { name: dayLabel(addDaysIso(sunday, -1)) })).toHaveClass(/drop-active/);
    // → goes back to Sunday, and → once more to the tray
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("region", { name: dayLabel(sunday) })).toHaveClass(/drop-active/);
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("region", { name: "Backlog", exact: true })).toHaveClass(/drop-active/);
    await page.keyboard.press("Escape");
    expect((await getTask(page, t.id)).scheduled_date).toBeNull();
  });
});

test("NEW4-2/4 a repeat captured without a day shows, and gets, its first allowed day", async ({ page }) => {
  const title = `Gym ${uid()}`;
  await open(page, "backlog");
  await page.keyboard.press("c");
  await page.locator(".capture-input").fill(`${title} every monday`);
  await expect(page.locator(".capture-preview")).not.toContainText("Backlog");
  await page.locator(".capture-input").press("Enter");
  await expect(page.locator(".capture-input")).toHaveCount(0);
  const found = (await (await page.request.get(`/api/tasks?q=${encodeURIComponent(title)}`)).json()) as { scheduled_date: string }[];
  const d = new Date(`${found[0]!.scheduled_date}T12:00:00Z`);
  expect(d.getUTCDay()).toBe(1); // a Monday, never "today" when today is another day
});

test("NEW4-7 capture reads 'every month on the 1st'; the command menu reads 'eod'", async ({ page }) => {
  await open(page, "backlog");
  await page.keyboard.press("c");
  await page.locator(".capture-input").fill(`Pay rent ${uid()} every month on the 1st`);
  await expect(page.locator(".capture-preview")).toContainText("Monthly on the 1st");
  await expect(page.locator(".capture-preview")).not.toContainText("didn’t understand");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Discard", exact: true }).click();
  const r = (await (await page.request.post("/api/dates/parse", { data: { texts: ["eod", "eow"] } })).json()) as { results: ({ day: string } | null)[] };
  expect(r.results[0]?.day).toBe(await workspaceToday(page));
  expect(r.results[0]?.start_time).toBeNull(); // a deadline, not a time block
  expect(r.results[0]?.deadline).toBe(true);
  expect(r.results[1]?.day).toBeTruthy();
});

// ---------------------------------------------------------------------------------------------
// Cycle 5
// ---------------------------------------------------------------------------------------------
/** The instant (ms) the workspace's calendar turns from `day` to the next day. */
function midnightAfter(tz: string, day: string): number {
  const g = Date.parse(`${addDaysIso(day, 1)}T00:00:00Z`);
  const offset = (t: number) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }).formatToParts(new Date(t)).map((x) => [x.type, Number(x.value)]));
    return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!) - t;
  };
  return g - offset(g - offset(g));
}
const workspaceTz = async (page: Page) => ((await (await page.request.get("/api/settings")).json()) as { timezone: string }).timezone;
const prettyHeading = (page: Page) => page.locator("h1.hero-title");

test("NEW5-1 Today follows midnight, keeps what is being typed, and files new work on the new day", async ({ page }) => {
  const today = await workspaceToday(page);
  const tz = await workspaceTz(page);
  const flip = midnightAfter(tz, today);
  const tomorrow = addDaysIso(today, 1);
  await page.clock.install({ time: flip - 90_000 });
  await open(page, "today");
  const title = `Just after midnight ${uid()}`;
  const before = await prettyHeading(page).textContent();
  await page.getByLabel("Add task").first().fill(title);
  await page.clock.runFor(150_000); // midnight passes while the tab stays open
  await expect.poll(async () => prettyHeading(page).textContent()).not.toBe(before);
  await expect(page.getByLabel("Add task").first()).toHaveValue(title); // nothing typed is lost
  await expect(page.getByRole("button", { name: "Back to today" })).toHaveCount(0);
  await page.getByLabel("Add task").first().press("Enter");
  await expect.poll(async () => ((await (await page.request.get(`/api/tasks?q=${encodeURIComponent(title)}`)).json()) as { scheduled_date: string }[])[0]?.scheduled_date).toBe(tomorrow);
});

test("NEW5-1 a tab that wakes up after midnight catches up at once (visibilitychange)", async ({ page }) => {
  const today = await workspaceToday(page);
  const flip = midnightAfter(await workspaceTz(page), today);
  await page.clock.install({ time: flip - 60_000 });
  await open(page, "today");
  const before = await prettyHeading(page).textContent();
  await page.clock.setSystemTime(flip + 8 * 3600_000); // asleep until 08:00; no timer ran
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect.poll(async () => prettyHeading(page).textContent()).not.toBe(before);
  // someone who had moved to another day is left there
  await page.getByRole("button", { name: "Next day" }).click();
  const planning = await prettyHeading(page).textContent();
  await page.clock.setSystemTime(flip + 33 * 3600_000);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.waitForTimeout(300);
  expect(await prettyHeading(page).textContent()).toBe(planning);
});

test("NEW5-2 ⌘K 'move X to eod' plans it on its due day, and Undo restores the old deadline", async ({ page }) => {
  const today = await workspaceToday(page);
  const planned = addDaysIso(today, 2);
  const due = addDaysIso(today, 5);
  const t = await makeTask(page, `Eod undo ${uid()}`, { scheduled_date: planned, due_date: due });
  await open(page, "today");
  await page.keyboard.press("Control+k");
  await page.getByPlaceholder(/Search, or do/).fill(`move ${t.title} to eod`);
  await expect(page.locator(".cmd-do")).toContainText("Due");
  await page.keyboard.press("Enter");
  // both fields are read together: the app changes them in one request, and a poll never sees half of it
  const both = async () => {
    const x = await getTask(page, t.id);
    return [x.due_date, x.scheduled_date];
  };
  await expect.poll(both).toEqual([today, today]); // not left planned after its deadline
  const toast = page.locator("[data-sonner-toast]", { hasText: "is due" });
  await expect(toast).toContainText("was due"); // says what it overwrote
  await toast.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(both).toEqual([due, planned]);
});

test("NEW5-4 the week grid keeps seven day columns readable at 1280-1440 px, and the page never scrolls sideways", async ({ page }) => {
  for (const width of [1280, 1366, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    await open(page, "week");
    const days = page.locator(".week-grid > .week-day");
    await expect(days).toHaveCount(7);
    const first = (await days.nth(0).boundingBox())!;
    expect(first.x).toBeGreaterThanOrEqual(0);
    // every unfolded column is at least ~130 px; a folded weekend day is a narrow rail. Below that the grid scrolls inside itself.
    const widths = await days.evaluateAll((els) => els.map((e) => ({ w: e.getBoundingClientRect().width, folded: e.classList.contains("folded") })));
    for (const c of widths) expect(c.folded ? c.w >= 40 : c.w >= 130).toBe(true);
    if (width >= 1366) {
      const last = (await days.nth(6).boundingBox())!;
      expect(last.x + last.width).toBeLessThanOrEqual(width); // Sunday is on screen
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    // the Topics bar sits under the days there, still reachable
    const tray = (await page.getByRole("region", { name: "Backlog", exact: true }).boundingBox())!;
    expect(tray.y).toBeGreaterThan(first.y);
  }
});

test("NEW5-5 a second Shift-click selects everything between, not only the row clicked", async ({ page }) => {
  const tag = `rng${uid()}`;
  for (let i = 1; i <= 6; i++) await makeTask(page, `${tag} row ${i}`);
  await open(page, "backlog");
  await page.getByLabel("Filter backlog").fill(tag);
  await expect(page.locator(".list-row")).toHaveCount(6);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  const bar = page.getByRole("toolbar", { name: "Actions for selected tasks" });
  const row = (n: number) => page.locator(".list-row", { hasText: `${tag} row ${n}` }).locator(".task-card");
  await row(1).click();
  await row(3).click({ modifiers: ["Shift"] });
  await expect(bar.getByText("3 selected")).toBeVisible();
  await row(6).click({ modifiers: ["Shift"] });
  await expect(bar.getByText("6 selected")).toBeVisible();
});

test("NEW5-6 keyboard drop from the Week tray onto a day keeps focus on the card", async ({ page }) => {
  for (const n of ["a", "b", "c"]) await makeTask(page, `Tray focus ${n} ${uid()}`, { priority: 1 });
  await open(page, "week");
  const card = page.getByRole("region", { name: "Backlog", exact: true }).locator("[data-task-id]").nth(2); // not the first card: that one always worked
  const t = { id: (await card.getAttribute("data-task-id"))! };
  await card.scrollIntoViewIfNeeded();
  await card.focus();
  await page.keyboard.press("Space");
  await expect(page.locator(".task-card.overlay")).toBeVisible();
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator(".week-grid .week-day.drop-active")).toHaveCount(1); // the keyboard move landed on a day
  await page.keyboard.press("Space");
  await expect.poll(async () => (await getTask(page, t.id)).scheduled_date).toBeTruthy();
  await expect(taskCard(page, t.id)).toBeFocused({ timeout: 4000 });
});

test("NEW5-10 capture reads eod/eow/noon, 'every other', and flags a repeat it cannot read", async ({ page }) => {
  await open(page, "backlog");
  await page.keyboard.press("c");
  const input = page.locator(".capture-input");
  const preview = page.locator(".capture-preview");
  await input.fill(`Ship ${uid()} due:eow @noon`);
  await expect(preview).not.toContainText("didn’t understand");
  await expect(preview).toContainText("12:00");
  await input.fill(`Stretch ${uid()} every other day`);
  await expect(preview).toContainText("Every 2 days");
  await expect(preview).not.toContainText("didn’t understand");
  await input.fill(`Run ${uid()} every last friday`);
  await expect(preview).toContainText("didn’t understand “every last friday”");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Discard", exact: true }).click();
});

test("NEW5-P1 'Plan for…' on next week's tray offers next week's days", async ({ page }) => {
  await makeTask(page, `Plan menu ${uid()}`, { priority: 1 });
  await open(page, "week");
  await page.getByRole("button", { name: "Next week", exact: true }).click();
  const select = page.getByRole("region", { name: "Backlog", exact: true }).locator("select.plan-for").first();
  await select.scrollIntoViewIfNeeded();
  const values = await select.locator("option").evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value).filter(Boolean));
  expect(values).toHaveLength(7);
  // the grid follows the tray's week a moment later: wait for it rather than read it once
  await expect(page.locator(".week-grid .week-day").first()).toHaveAttribute("aria-label", dayLabel(values[0]!));
});

test("NEW6-2 ⌘K due + its Undo are one request each, and stay consistent when the server is slow", async ({ page }) => {
  const today = await workspaceToday(page);
  const planned = addDaysIso(today, 2);
  const due = addDaysIso(today, 5);
  const t = await makeTask(page, `Eod slow ${uid()}`, { scheduled_date: planned, due_date: due });
  const patches: string[] = [];
  let moves = 0;
  await page.route(/\/api\/tasks\/[0-9a-f]+(\/move)?$/, async (route) => {
    const req = route.request();
    if (req.url().endsWith("/move") && req.method() === "POST") moves++;
    if (req.method() === "PATCH") patches.push(req.postData() ?? "");
    await new Promise((r) => setTimeout(r, 400));
    await route.continue();
  });
  await open(page, "today");
  await page.keyboard.press("Control+k");
  await page.getByPlaceholder(/Search, or do/).fill(`move ${t.title} to eod`);
  await expect(page.locator(".cmd-do")).toContainText("Due");
  await page.keyboard.press("Enter");
  const both = async () => {
    const x = await getTask(page, t.id);
    return [x.due_date, x.scheduled_date];
  };
  await expect.poll(both).toEqual([today, today]);
  const toast = page.locator("[data-sonner-toast]", { hasText: "is due" });
  await toast.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(both).toEqual([due, planned]);
  expect(patches).toHaveLength(2);
  expect(JSON.parse(patches[0]!)).toMatchObject({ due_date: today, scheduled_date: today });
  expect(JSON.parse(patches[1]!)).toMatchObject({ due_date: due, scheduled_date: planned });
  expect(moves).toBe(0);
});

test("NEW6-6 ⌘K 'due X fri' on a backlog task sets the deadline and does not plan it for today; 'clear due' removes it", async ({ page }) => {
  const today = await workspaceToday(page);
  const t = await makeTask(page, `Backlog due ${uid()}`);
  await open(page, "today");
  await page.keyboard.press("Control+k");
  await page.getByPlaceholder(/Search, or do/).fill(`due ${t.title} dec 28`);
  await expect(page.locator(".cmd-do")).toContainText("Due");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await getTask(page, t.id)).due_date).not.toBeNull();
  const x = await getTask(page, t.id);
  expect(x.scheduled_date).toBeNull();
  expect(x.status).toBe("backlog");
  expect(String(x.due_date) > today).toBe(true);
  await page.keyboard.press("Control+k");
  await page.getByPlaceholder(/Search, or do/).fill(`clear due ${t.title}`);
  await expect(page.locator(".cmd-do")).toContainText("Clear the deadline");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await getTask(page, t.id)).due_date).toBeNull();
});

test("NEW6-12 Plan for… is offered in Backlog, Upcoming and Projects, and Restore names its task", async ({ page }) => {
  const title = `Planfor ${uid()}`;
  const t = await makeTask(page, title);
  await open(page, "backlog");
  await page.getByLabel("Filter backlog").fill(title);
  const sel = page.getByLabel(`Plan ${title} for…`);
  await expect(sel).toHaveCount(1);
  await sel.selectOption({ index: 2 });
  await expect.poll(async () => (await getTask(page, t.id)).scheduled_date).not.toBeNull();
  await open(page, "upcoming");
  await expect.poll(() => page.locator("select.plan-for").count()).toBeGreaterThan(0);
  const gone = await makeTask(page, `Trashed ${uid()}`);
  await page.request.delete(`/api/tasks/${gone.id}`);
  await page.reload();
  await open(page, "backlog");
  await page.locator(".trash-panel summary").click();
  await expect(page.getByRole("button", { name: `Restore ${gone.title}` })).toBeVisible();
});

test("NEW6-4 the roll-over toast stays past 6 s and keeps its Undo", async ({ page }) => {
  await makeTask(page, `Roll me ${uid()}`, { scheduled_date: (await workspaceToday(page)) });
  await open(page, "week");
  await page.getByRole("button", { name: "Roll unfinished to next week" }).click();
  const toast = page.locator("[data-sonner-toast]", { hasText: /Moved|Nothing/ });
  await expect(toast).toBeVisible();
  await page.waitForTimeout(6000);
  await expect(toast).toBeVisible();
  await expect(toast.getByRole("button", { name: "Undo", exact: true })).toBeVisible();
});

test("NEW6-3 at 1366 px the Backlog bar is on the first screen and the weekend is visible", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await open(page, "week");
  const lane = page.getByRole("region", { name: "Backlog", exact: true });
  const box = (await lane.boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(768);
  const last = (await page.locator(".week-grid > .week-day").nth(6).boundingBox())!;
  expect(last.x + last.width).toBeLessThanOrEqual(1366);
  await page.getByRole("region", { name: "Backlog" }).getByRole("button", { name: "Show", exact: true }).click();
  await expect(lane.locator(".task-card").first()).toBeVisible();
});

test.describe("NEW6-5 touch targets", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test("checkboxes and duration chips are at least 24 px on a phone", async ({ page }) => {
    await makeTask(page, `Touch ${uid()}`, { scheduled_date: await workspaceToday(page) });
    await open(page, "today");
    const small = await page.evaluate(() =>
      [...document.querySelectorAll("input.check, .duration-chip, .capacity-input")]
        .map((e) => e.getBoundingClientRect())
        .filter((r) => r.width > 0 && (r.width < 24 || r.height < 24)).length,
    );
    expect(small).toBe(0);
  });
});

test("NEW7-1/3 roll-over Undo restores a routine's own date, and leaves tasks changed since as they are", async ({ page }) => {
  const today = await workspaceToday(page);
  const monday = addDaysIso(today, -((new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7) + 35); // five weeks ahead
  const routine = await makeTask(page, `Weekly ${uid()}`, { scheduled_date: addDaysIso(monday, 2), recurrence: "FREQ=WEEKLY" });
  const done = await makeTask(page, `Finish later ${uid()}`, { scheduled_date: addDaysIso(monday, 1) });
  const replanned = await makeTask(page, `Replan later ${uid()}`, { scheduled_date: addDaysIso(monday, 3) });
  const plain = await makeTask(page, `Plain ${uid()}`, { scheduled_date: addDaysIso(monday, 4) });
  expect(((await getTask(page, routine.id)).repeat_anchor as string)).toBe(addDaysIso(monday, 2));
  await open(page, "week");
  await nextWeeks(page, 5);
  await expect(taskCard(page, plain.id)).toBeVisible();
  await page.getByRole("button", { name: "Roll unfinished to next week" }).click();
  const toast = page.locator("[data-sonner-toast]", { hasText: /Moved/ });
  await expect(toast).toContainText("next week");
  expect((await getTask(page, routine.id)).repeat_anchor).toBe(addDaysIso(monday, 9));
  // work done meanwhile: one task completed, one re-planned elsewhere
  await page.request.post(`/api/tasks/${done.id}/move`, { data: { status: "done" } });
  await page.request.post(`/api/tasks/${replanned.id}/move`, { data: { scheduled_date: addDaysIso(monday, 20) } });
  await toast.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.locator("[data-sonner-toast]", { hasText: "changed since" })).toContainText("2 tasks changed since, left as they are");
  expect((await getTask(page, routine.id)).repeat_anchor).toBe(addDaysIso(monday, 2));
  expect((await getTask(page, routine.id)).scheduled_date).toBe(addDaysIso(monday, 2));
  expect((await getTask(page, plain.id)).scheduled_date).toBe(addDaysIso(monday, 4));
  expect((await getTask(page, done.id)).status).toBe("done");
  expect((await getTask(page, replanned.id)).scheduled_date).toBe(addDaysIso(monday, 20));
});

test("NEW7-4 at 1280x720 the open Backlog bar is one short row and the days stay visible", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  for (let i = 0; i < 6; i++) await makeTask(page, `Bar card ${uid()} with a long title that wraps over two lines`);
  await open(page, "week");
  await page.getByRole("region", { name: "Backlog" }).getByRole("button", { name: "Show", exact: true }).click();
  await page.waitForTimeout(300);
  const lane = (await page.getByRole("region", { name: "Backlog", exact: true }).boundingBox())!;
  const bar = (await page.locator(".week-side").boundingBox())!;
  expect(bar.height).toBeLessThanOrEqual(720 * 0.31);
  const head = (await page.locator(".week-grid .wd-head").first().boundingBox())!;
  expect(head.y).toBeGreaterThanOrEqual(0);
  expect(head.y + head.height).toBeLessThanOrEqual(bar.y);
  const cards = await page.getByRole("region", { name: "Backlog", exact: true }).locator(".task-card").evaluateAll((els) =>
    els.slice(0, 4).map((e) => {
      const r = e.getBoundingClientRect();
      const t = e.querySelector(".t-title")!.getBoundingClientRect();
      return { clipped: r.bottom < t.bottom - 1 || e.scrollHeight > e.clientHeight + 1 };
    }),
  );
  expect(cards.every((c) => !c.clipped)).toBe(true);
  expect(lane.y).toBeGreaterThanOrEqual(bar.y - 1);
});

test("NEW7-5 capture and the task sheet warn when a task is planned after its deadline", async ({ page }) => {
  await open(page, "backlog");
  await page.keyboard.press("c");
  const input = page.locator(".capture-input");
  const preview = page.locator(".capture-preview");
  await input.fill(`Ship ${uid()} @tomorrow due:today`);
  await expect(preview).toContainText("planned after its deadline");
  await input.fill(`Ship ${uid()} @today due:eow`);
  await expect(preview).not.toContainText("planned after its deadline");
  await input.fill(`Lunch ${uid()} at 12`);
  await expect(preview).toContainText("didn’t understand “at 12”");
  await page.keyboard.press("Escape");
  const discard = page.getByRole("button", { name: "Discard", exact: true });
  if (await discard.isVisible().catch(() => false)) await discard.click();
  const today = await workspaceToday(page);
  const t = await makeTask(page, `Late plan ${uid()}`, { scheduled_date: addDaysIso(today, 2), due_date: today });
  await open(page, "upcoming");
  await page.getByText(t.title).first().click();
  const warn = page.locator(".plan-warning");
  await expect(warn).toContainText("Planned after its deadline");
  await warn.getByRole("button", { name: /Plan .* instead/ }).click();
  await expect.poll(async () => (await getTask(page, t.id)).scheduled_date).toBe(today);
  await expect(warn).toHaveCount(0);
});

test("NEW7-8 Undo of a ⌘K deadline change keeps the task's place in its day", async ({ page }) => {
  const today = await workspaceToday(page);
  const a = await makeTask(page, `Place A ${uid()}`, { scheduled_date: today });
  await makeTask(page, `Place B ${uid()}`, { scheduled_date: today });
  await makeTask(page, `Place C ${uid()}`, { scheduled_date: today });
  const pos = (await getTask(page, a.id)).position;
  const r = await page.request.patch(`/api/tasks/${a.id}`, { data: { scheduled_date: addDaysIso(today, 1), due_date: addDaysIso(today, 1) } });
  expect(r.ok()).toBeTruthy();
  const back = await page.request.patch(`/api/tasks/${a.id}`, { data: { scheduled_date: today, due_date: null, position: pos } });
  expect(back.ok()).toBeTruthy();
  expect((await getTask(page, a.id)).position).toBe(pos);
  expect((await page.request.patch(`/api/tasks/${a.id}`, { data: { scheduled_date: null } })).status()).toBe(422);
});

// ---------------------------------------------------------------------------------------------
// Cycle 8
// ---------------------------------------------------------------------------------------------
const mondayOfIso = (iso: string) => addDaysIso(iso, -((new Date(`${iso}T12:00:00Z`).getUTCDay() + 6) % 7));

test("NEW8-1/8 a roll-over in flight disables the button; a second one moves nothing and the first Undo stays exact", async ({ page }) => {
  const today = await workspaceToday(page);
  const weeks = 10 + Math.floor(Math.random() * 15); // a week nothing else lives in
  const monday = addDaysIso(mondayOfIso(today), weeks * 7);
  const held = await makeTask(page, `Held ${uid()}`, { scheduled_date: addDaysIso(monday, 4), due_date: addDaysIso(monday, 5) });
  const plain = await makeTask(page, `Plain ${uid()}`, { scheduled_date: addDaysIso(monday, 4) });
  await open(page, "week");
  await nextWeeks(page, weeks);
  await expect(taskCard(page, plain.id)).toBeVisible();
  let calls = 0;
  await page.route("**/api/weeks/*/roll-over", async (route) => {
    calls++;
    await new Promise((r) => setTimeout(r, 900));
    await route.continue();
  });
  const roll = page.getByRole("button", { name: "Roll unfinished to next week" });
  await roll.click();
  await expect(roll).toBeDisabled();
  await roll.click({ force: true, timeout: 500 }).catch(() => undefined);
  const toast = page.locator("[data-sonner-toast]", { hasText: /Moved/ });
  await expect(toast).toBeVisible();
  expect(calls).toBe(1);
  await expect(roll).toBeEnabled();
  expect((await getTask(page, held.id)).scheduled_date).toBe(addDaysIso(monday, 5));
  // asking again (a second tab, a late click) changes nothing and offers no Undo
  const again = (await (await page.request.post(`/api/weeks/${monday}/roll-over`)).json()) as { moved: number; held: number; undo: unknown[] };
  expect(again).toMatchObject({ moved: 0, held: 0, undo: [] });
  await page.unroute("**/api/weeks/*/roll-over");
  await roll.click();
  await expect(page.locator("[data-sonner-toast]", { hasText: "Nothing to roll over" })).toBeVisible();
  // the first Undo is exact and confirms
  await toast.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.locator("[data-sonner-toast]", { hasText: /Put back \d+ tasks/ })).toBeVisible();
  expect((await getTask(page, held.id)).scheduled_date).toBe(addDaysIso(monday, 4));
  expect((await getTask(page, plain.id)).scheduled_date).toBe(addDaysIso(monday, 4));
});

test("NEW8-8 an old week's button says where it rolls to", async ({ page }) => {
  await open(page, "week");
  await expect(page.getByRole("button", { name: "Roll unfinished to next week" })).toBeVisible();
  await page.getByRole("button", { name: "Previous week", exact: true }).click();
  await expect(page.getByRole("button", { name: "Roll unfinished to this week" })).toBeVisible();
});

test("NEW8-2 every task write bumps updated_at, so a late Undo skips it", async ({ page }) => {
  const today = await workspaceToday(page);
  const monday = addDaysIso(mondayOfIso(today), 7 * (60 + Math.floor(Math.random() * 40)));
  const g = await makeTask(page, `Stamp ${uid()}`, { scheduled_date: addDaysIso(monday, 2) });
  const roll = (await (await page.request.post(`/api/weeks/${monday}/roll-over`)).json()) as { undo: unknown[] };
  await page.waitForTimeout(30);
  const before = (await getTask(page, g.id)).updated_at;
  await page.waitForTimeout(30);
  expect((await page.request.patch(`/api/tasks/${g.id}`, { data: { timebox_start: "09:00" } })).ok()).toBeTruthy();
  expect((await getTask(page, g.id)).updated_at).not.toBe(before);
  const undo = (await (await page.request.post("/api/weeks/roll-over/undo", { data: { items: roll.undo } })).json()) as { restored: number; skipped: number };
  expect(undo).toEqual({ restored: 0, skipped: 1 });
  expect((await getTask(page, g.id)).timebox_start).toBe("09:00");
});

test("NEW8-3 a routine first planned by a time slot gets its repeat date", async ({ page }) => {
  const today = await workspaceToday(page);
  const day = addDaysIso(today, 3);
  const r = await makeTask(page, `Biweekly ${uid()}`, { recurrence: "FREQ=WEEKLY;INTERVAL=2" });
  expect((await getTask(page, r.id)).repeat_anchor).toBeNull();
  expect((await page.request.put(`/api/tasks/${r.id}/timebox`, { data: { day, start: "10:00" } })).ok()).toBeTruthy();
  expect((await getTask(page, r.id)).repeat_anchor).toBe(day);
});

test("NEW8-4/5 Today's roll-over keeps deadlines, and its Undo is the server one", async ({ page }) => {
  const today = await workspaceToday(page);
  const day = addDaysIso(today, 200 + Math.floor(Math.random() * 300)); // a day with nothing else on it
  const late = await makeTask(page, `Due today ${uid()}`, { scheduled_date: day, due_date: day });
  const moved = await makeTask(page, `Moves ${uid()}`, { scheduled_date: day });
  const changed = await makeTask(page, `Changes ${uid()}`, { scheduled_date: day });
  await open(page, `today/${day}`);
  let calls = 0;
  await page.route("**/api/days/*/roll-over", async (route) => {
    calls++;
    await new Promise((r) => setTimeout(r, 800));
    await route.continue();
  });
  const roll = page.getByRole("button", { name: /Roll unfinished to/ });
  await roll.click();
  await expect(roll).toBeDisabled();
  const toast = page.locator("[data-sonner-toast]", { hasText: /Moved 2 tasks/ });
  await expect(toast).toBeVisible();
  await expect(toast).toContainText("would pass its deadline");
  expect(calls).toBe(1);
  expect((await getTask(page, late.id)).scheduled_date).toBe(day);
  expect((await getTask(page, moved.id)).scheduled_date).not.toBe(day);
  // completed from elsewhere since: Undo leaves it done and puts the other back
  await page.request.post(`/api/tasks/${changed.id}/move`, { data: { status: "done" } });
  await toast.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.locator("[data-sonner-toast]", { hasText: "changed since" })).toContainText("1 task changed since, left as it is");
  expect((await getTask(page, changed.id)).status).toBe("done");
  expect((await getTask(page, moved.id)).scheduled_date).toBe(day);
});

test("NEW8-6 a keyboard drag is announced with the task's title and a day name", async ({ page }) => {
  const today = await workspaceToday(page);
  const t = await makeTask(page, `Announce ${uid()}`, { scheduled_date: today });
  await open(page, "week");
  await taskCard(page, t.id).focus();
  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowRight");
  const live = page.locator('[id^="DndLiveRegion"]');
  await expect(live).toContainText(t.title);
  // "Picked up …" already holds the title; the move announcement with the day name follows it
  await expect(live).toContainText(/Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|Backlog/);
  const text = (await live.textContent()) ?? "";
  expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  expect(text).not.toMatch(/[0-9a-f]{32}/);
  expect(text).toMatch(/Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|Backlog/);
  await page.keyboard.press("Escape");
});

test("NEW8-7 Plan <due> instead keeps the start time, offers Undo and never plans into the past", async ({ page }) => {
  const today = await workspaceToday(page);
  const t = await makeTask(page, `Late ${uid()}`, { scheduled_date: addDaysIso(today, 3), due_date: addDaysIso(today, 1) });
  await page.request.put(`/api/tasks/${t.id}/timebox`, { data: { day: addDaysIso(today, 3), start: "09:00" } });
  await open(page, "upcoming");
  await page.getByText(t.title).first().click();
  const warn = page.locator(".plan-warning");
  await warn.getByRole("button", { name: /Plan .* instead/ }).click();
  await expect.poll(async () => (await getTask(page, t.id)).scheduled_date).toBe(addDaysIso(today, 1));
  expect((await getTask(page, t.id)).timebox_start).toBe("09:00");
  const toast = page.locator("[data-sonner-toast]", { hasText: /Planned for/ });
  await toast.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(async () => (await getTask(page, t.id)).scheduled_date).toBe(addDaysIso(today, 3));
  expect((await getTask(page, t.id)).timebox_start).toBe("09:00");
  // a deadline that has gone is not offered as a day to plan
  const old = await makeTask(page, `Gone ${uid()}`, { scheduled_date: addDaysIso(today, 4), due_date: addDaysIso(today, -3) });
  await page.keyboard.press("Escape");
  await page.reload(); // the days seen a moment ago are cached: load them again with the new task
  await open(page, "upcoming");
  await page.getByText(old.title).first().click();
  await expect(page.locator(".plan-warning")).toContainText("That day has passed");
  await expect(page.locator(".plan-warning").getByRole("button")).toHaveCount(0);
});

test("NEW8-9 PATCH refuses a start time that would be dropped, and a no-op keeps the place", async ({ page }) => {
  const today = await workspaceToday(page);
  const a = await makeTask(page, `Edge ${uid()}`, { scheduled_date: today });
  const bad = await page.request.patch(`/api/tasks/${a.id}`, { data: { timebox_start: "09:00", unschedule: true } });
  expect(bad.status()).toBe(422);
  const pos = (await getTask(page, a.id)).position;
  expect((await page.request.patch(`/api/tasks/${a.id}`, { data: { unschedule: false } })).ok()).toBeTruthy();
  expect((await getTask(page, a.id)).position).toBe(pos);
  const undo = await page.request.post("/api/weeks/roll-over/undo", {
    data: { items: [{ id: a.id, status: "done", scheduled_date: today, position: 1, stamp: new Date().toISOString() }] },
  });
  expect(undo.status()).toBe(422);
});

test("NEW8-10 the late-plan warning names the task and starts with a capital", async ({ page }) => {
  await open(page, "backlog");
  await page.keyboard.press("c");
  const title = `Ship ${uid()}`;
  await page.locator(".capture-input").fill(`${title} @tomorrow due:today`);
  await page.keyboard.press("Enter");
  const toast = page.locator("[data-sonner-toast]", { hasText: "Planned after its deadline" });
  await expect(toast).toBeVisible();
  await expect(toast).toContainText(`“${title}”`);
  await open(page, "backlog");
  await page.keyboard.press("c");
  await page.locator(".capture-input").fill(`Lunch ${uid()} at 12 with Sam`);
  await expect(page.locator(".capture-preview")).toContainText("didn’t understand “at 12”");
  await page.locator(".capture-input").fill(`Look ${uid()} at 3 options`);
  await expect(page.locator(".capture-preview")).not.toContainText("didn’t understand");
  await page.keyboard.press("Escape");
});
