import { expect, type Page, test } from "@playwright/test";

// Planning/tasks fixes (review A). Titles are unique per run: the specs share one demo server.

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
  await expect(sheet.locator(".deps")).toContainText(blocker.title);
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
  const nameInput = panel.getByLabel("Project name");
  await nameInput.fill(renamed);
  await nameInput.blur();
  await expect.poll(async () => ((await (await page.request.get("/api/projects")).json()) as { id: string; name: string }[]).find((x) => x.id === p.id)?.name).toBe(renamed);

  await page.getByRole("region", { name: `Project ${renamed}` }).getByRole("button", { name: "Archive" }).click();
  await expect.poll(async () => ((await (await page.request.get("/api/projects")).json()) as { id: string }[]).some((x) => x.id === p.id)).toBe(false);

  await page.getByLabel("Show archived").check();
  await page.locator(".project-card", { hasText: renamed }).click();
  await page.getByRole("region", { name: `Project ${renamed}` }).getByRole("button", { name: "Delete" }).click();
  await page.getByRole("button", { name: "Delete project" }).click();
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
  for (let i = 0; i < 12; i++) {
    await page.getByRole("button", { name: "Next week", exact: true }).click();
    await page.waitForTimeout(120);
  }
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
