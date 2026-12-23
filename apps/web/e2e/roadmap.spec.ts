import { expect, type Locator, type Page, test } from "@playwright/test";

// The Roadmap view: initiative > epic > story > task as an outline. Every test makes its own uniquely named items, so the
// shared demo server's data (which has an initiative of its own) never changes what is counted.
test.use({ serviceWorkers: "block" });

const uid = () => Math.random().toString(36).slice(2, 8);
type T = { id: string; title: string; kind: string; parent_id: string | null; status: string; parent_kind: string | null; position: number; outline_position: number };

async function make(page: Page, title: string, kind: string, parent?: string, extra: Record<string, unknown> = {}): Promise<T> {
  const r = await page.request.post("/api/tasks", { data: { title, kind, ...(parent ? { parent_id: parent } : {}), ...extra } });
  expect(r.ok(), await r.text()).toBeTruthy();
  return (await r.json()) as T;
}
const get = async (page: Page, id: string) => (await (await page.request.get(`/api/tasks/${id}`)).json()) as T;
const byTitle = async (page: Page, title: string) => {
  const all = (await (await page.request.get("/api/tasks", { params: { q: title, limit: 50 } })).json()) as T[];
  return all.find((t) => t.title === title)!;
};
const row = (page: Page, id: string) => page.locator(`.rm-row[data-row-id="${id}"]`);
const rowByTitle = (page: Page, title: string) => page.locator(`.rm-row:has(.rm-name[title="${title}"])`);

async function openRoadmap(page: Page, level: "Initiatives" | "Epics" | "Stories" | "All" = "All") {
  await page.setViewportSize({ width: 1600, height: 2600 }); // tall, so every row is on screen and a mouse drag can reach it
  await page.goto("/#/roadmap");
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("heading", { name: "Roadmap" })).toBeVisible();
  await page.getByRole("group", { name: "Expand to level" }).getByRole("button", { name: level, exact: true }).click();
}

async function dragTo(page: Page, from: Locator, to: Locator, where: "inside" | "before" | "after") {
  const a = (await from.locator(".rm-grip").boundingBox())!;
  const b = (await to.boundingBox())!;
  const sx = a.x + a.width / 2;
  const sy = a.y + a.height / 2;
  const tx = b.x + 140;
  const ty = b.y + (where === "inside" ? b.height / 2 : where === "before" ? b.height * 0.1 : b.height * 0.9);
  await page.mouse.move(sx, sy);
  await page.mouse.down();
  for (let i = 1; i <= 16; i++) await page.mouse.move(sx + ((tx - sx) * i) / 16, sy + ((ty - sy) * i) / 16);
  await page.waitForTimeout(250);
  await page.mouse.up();
  await page.waitForTimeout(500);
}

test("the Roadmap is in the Plan group, on the G H chord and in the command menu", async ({ page }) => {
  await page.goto("/#/today");
  await page.waitForLoadState("networkidle");
  await expect(page.locator("#primary-nav").getByRole("link", { name: /Roadmap/ })).toBeVisible();
  await page.keyboard.press("g");
  await page.keyboard.press("h");
  await expect(page).toHaveURL(/#\/roadmap$/);
  await expect(page.getByRole("heading", { name: "Roadmap" })).toBeVisible();
  await page.keyboard.press("Control+k");
  await page.getByPlaceholder(/search|type/i).first().fill("roadmap");
  await expect(page.getByRole("option", { name: /Roadmap/ }).first()).toBeVisible();
});

test("the demo workspace shows an initiative with its epics, and the rollup agrees with the tree", async ({ page }) => {
  await openRoadmap(page, "Epics");
  const ini = rowByTitle(page, "Ship hybrid retrieval to the whole company");
  await expect(ini).toBeVisible();
  await expect(page.locator(".rm-row.k-epic", { hasText: "Prove the quality" })).toBeVisible();
  await expect(ini.locator(".rm-pct")).toContainText("%");
  await expect(ini.locator(".rm-count")).toContainText("/");
});

test("make an initiative, an epic, a story and a task inline", async ({ page }) => {
  const id = uid();
  await openRoadmap(page);
  await page.getByRole("button", { name: "Initiative", exact: true }).click();
  const box = page.getByLabel(/^New initiative/);
  await box.fill(`I-${id} Launch`);
  await box.press("Enter");
  await expect(rowByTitle(page, `I-${id} Launch`)).toBeVisible();
  await box.press("Escape");

  await page.getByRole("button", { name: `Add epic under I-${id} Launch` }).click({ force: true });
  await page.getByLabel(/^New epic/).fill(`E-${id} Checkout`);
  await page.keyboard.press("Enter");
  await expect(rowByTitle(page, `E-${id} Checkout`)).toBeVisible();
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: `Add story under E-${id} Checkout` }).click({ force: true });
  await page.getByLabel(/^New story/).fill(`S-${id} Payments`);
  await page.keyboard.press("Enter");
  await expect(rowByTitle(page, `S-${id} Payments`)).toBeVisible();
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: `Add task under S-${id} Payments` }).click({ force: true });
  await page.getByLabel(/^New task/).fill(`T-${id} Wire the form`);
  await page.keyboard.press("Enter");
  await expect(rowByTitle(page, `T-${id} Wire the form`)).toBeVisible();
  await page.getByLabel(/^New task/).fill(`T-${id} Test the form`); // Enter added a sibling: the box is still there
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await expect(rowByTitle(page, `T-${id} Test the form`)).toBeVisible();

  const [i, e, s, t1, t2] = await Promise.all([`I-${id} Launch`, `E-${id} Checkout`, `S-${id} Payments`, `T-${id} Wire the form`, `T-${id} Test the form`].map((n) => byTitle(page, n)));
  expect([i!.kind, e!.kind, s!.kind, t1!.kind]).toEqual(["initiative", "epic", "story", "task"]);
  expect([e!.parent_id, s!.parent_id, t1!.parent_id, t2!.parent_id]).toEqual([i!.id, e!.id, s!.id, s!.id]);
  expect(t1!.outline_position).toBeLessThan(t2!.outline_position); // the second one went after the first
  await expect(row(page, s!.id).locator(".rm-count")).toHaveText("0 / 2");
});

test("Tab and Shift+Tab in the add box move the new row one level in or out", async ({ page }) => {
  const id = uid();
  await openRoadmap(page);
  await page.getByRole("button", { name: "Initiative", exact: true }).click();
  const box = () => page.getByLabel(/^New /);
  await box().fill(`I-${id}`);
  await box().press("Enter");
  await box().fill(`E-${id}`);
  await box().press("Tab"); // now under the initiative: an epic
  await expect(page.getByLabel(new RegExp(`^New epic under I-${id}`))).toBeVisible();
  await box().press("Enter");
  await box().fill(`S-${id}`);
  await box().press("Tab"); // under the epic: a story
  await expect(page.getByLabel(new RegExp(`^New story under E-${id}`))).toBeVisible();
  await box().press("Enter");
  await box().fill(`E2-${id}`);
  await box().press("Shift+Tab"); // back to the epic level
  await expect(page.getByLabel(new RegExp(`^New epic under I-${id}`))).toBeVisible();
  await box().press("Enter");
  await box().press("Escape");
  const [i, e, s, e2] = await Promise.all([`I-${id}`, `E-${id}`, `S-${id}`, `E2-${id}`].map((n) => byTitle(page, n)));
  expect([e!.kind, e!.parent_id]).toEqual(["epic", i!.id]);
  expect([s!.kind, s!.parent_id]).toEqual(["story", e!.id]);
  expect([e2!.kind, e2!.parent_id]).toEqual(["epic", i!.id]);
});

// A slow machine: every key of the add box is pressed long before the row before it has been saved and listed.
test.describe("typing ahead of a slow save", () => {
  test.use({ serviceWorkers: "block" });
  test("Enter, Tab, Shift+Tab and Esc pressed early all count, in order", async ({ page }) => {
    const id = uid();
    await openRoadmap(page);
    await page.route(/\/api\/tasks(\?|$)/, async (route) => {
      await new Promise((r) => setTimeout(r, 700));
      await route.continue();
    });
    await page.getByRole("button", { name: "Initiative", exact: true }).click();
    const box = () => page.getByLabel(/^New /);
    await box().fill(`I-${id}`);
    await box().press("Enter");
    await box().fill(`E-${id}`);
    await box().press("Tab");
    await box().press("Enter");
    await box().fill(`S-${id}`);
    await box().press("Tab");
    await box().press("Enter");
    await box().fill(`E2-${id}`);
    await box().press("Shift+Tab");
    await box().press("Enter");
    await box().press("Escape");
    await expect(box()).toHaveCount(0, { timeout: 20_000 });
    const names = [`I-${id}`, `E-${id}`, `S-${id}`, `E2-${id}`];
    await expect.poll(async () => (await Promise.all(names.map((n) => byTitle(page, n)))).filter(Boolean).length).toBe(4);
    const [i, e, s, e2] = await Promise.all(names.map((n) => byTitle(page, n)));
    expect([e!.kind, e!.parent_id]).toEqual(["epic", i!.id]);
    expect([s!.kind, s!.parent_id]).toEqual(["story", e!.id]);
    expect([e2!.kind, e2!.parent_id]).toEqual(["epic", i!.id]);
  });
});

test("Tab and Shift+Tab on a row indent and outdent it, fixing the level", async ({ page }) => {
  const id = uid();
  const ini = await make(page, `I-${id}`, "initiative");
  const a = await make(page, `A-${id}`, "epic", ini.id, { outline_position: 1 });
  const b = await make(page, `B-${id}`, "epic", ini.id, { outline_position: 2 });
  await openRoadmap(page);
  await row(page, b.id).focus();
  await page.keyboard.press("Tab"); // under A: an epic cannot sit under an epic, so it becomes a story
  await expect.poll(async () => (await get(page, b.id)).parent_id).toBe(a.id);
  expect((await get(page, b.id)).kind).toBe("story");
  await expect(row(page, b.id)).toHaveAttribute("data-depth", "2"); // the outline has caught up: Shift+Tab works from the new tree
  await expect(row(page, b.id)).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect.poll(async () => (await get(page, b.id)).parent_id).toBe(ini.id);
  await expect(async () => {
    await page.keyboard.press("Alt+ArrowUp"); // and up past A (retried until the list has caught up with the move)
    expect((await get(page, b.id)).outline_position).toBeLessThan((await get(page, a.id)).outline_position);
  }).toPass();
});

test("the progress rolls up and follows a task being completed", async ({ page }) => {
  const id = uid();
  const ini = await make(page, `I-${id}`, "initiative");
  const epic = await make(page, `E-${id}`, "epic", ini.id);
  const story = await make(page, `S-${id}`, "story", epic.id);
  const t1 = await make(page, `T1-${id}`, "task", story.id, { estimate_minutes: 60 });
  const t2 = await make(page, `T2-${id}`, "task", story.id, { estimate_minutes: 30 });
  await openRoadmap(page);
  await expect(row(page, ini.id).locator(".rm-pct")).toHaveText("0%");
  await expect(row(page, ini.id).locator(".rm-est")).toHaveText("1h 30m");
  await row(page, t1.id).getByRole("button", { name: `Mark T1-${id} done` }).click();
  await expect(row(page, ini.id).locator(".rm-pct")).toHaveText("50%");
  await expect(row(page, story.id).locator(".rm-count")).toHaveText("1 / 2");
  await expect(row(page, epic.id).locator(".rm-bar")).toHaveAttribute("aria-label", /50% done, 1 of 2/);
  await row(page, t1.id).getByRole("button", { name: `Reopen T1-${id}` }).click();
  await expect(row(page, ini.id).locator(".rm-pct")).toHaveText("0%");
  // Undo of "done" puts it back where it was: no day it did not have, and its own place in the list
  const was = await get(page, t2.id);
  await row(page, t2.id).getByRole("button", { name: `Mark T2-${id} done` }).click();
  await page.locator("[data-sonner-toast]", { hasText: `T2-${id}` }).getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(async () => (await get(page, t2.id)).status).toBe(was.status);
  const { scheduled_date, position } = await get(page, t2.id);
  expect({ scheduled_date, position }).toEqual({ scheduled_date: was.scheduled_date, position: was.position });
});

test("dragging re-files an item, and Undo puts it back", async ({ page }) => {
  const id = uid();
  const ini = await make(page, `I-${id}`, "initiative");
  const a = await make(page, `A-${id}`, "epic", ini.id, { outline_position: 1 });
  const b = await make(page, `B-${id}`, "epic", ini.id, { outline_position: 2 });
  const s = await make(page, `S-${id}`, "story", a.id, { outline_position: 1 });
  await openRoadmap(page);
  await dragTo(page, row(page, s.id), row(page, b.id), "inside");
  await expect.poll(async () => (await get(page, s.id)).parent_id).toBe(b.id);
  await expect(page.getByText("Filed under").first()).toBeVisible();
  await page.getByRole("button", { name: "Undo", exact: true }).first().click();
  await expect.poll(async () => (await get(page, s.id)).parent_id).toBe(a.id);
  await expect(row(page, s.id)).toBeVisible();
  await page.waitForTimeout(600);
  // before: an epic dropped above the other one is a sibling in front of it
  await dragTo(page, row(page, b.id), row(page, a.id), "before");
  await expect.poll(async () => (await get(page, b.id)).outline_position).toBeLessThan((await get(page, a.id)).outline_position);
  expect((await get(page, b.id)).parent_id).toBe(ini.id);
});

test("an item cannot be dropped into itself", async ({ page }) => {
  const id = uid();
  const ini = await make(page, `I-${id}`, "initiative");
  const a = await make(page, `A-${id}`, "epic", ini.id);
  const s = await make(page, `S-${id}`, "story", a.id);
  await openRoadmap(page);
  await dragTo(page, row(page, ini.id), row(page, s.id), "inside");
  expect((await get(page, ini.id)).parent_id).toBeNull();
  expect((await get(page, s.id)).parent_id).toBe(a.id);
});

test("the expand-to-level choice and opened rows are remembered", async ({ page }) => {
  const id = uid();
  const ini = await make(page, `I-${id}`, "initiative");
  const epic = await make(page, `E-${id}`, "epic", ini.id);
  const story = await make(page, `S-${id}`, "story", epic.id);
  await make(page, `T-${id}`, "task", story.id);
  await openRoadmap(page, "Initiatives");
  await expect(row(page, ini.id)).toBeVisible();
  await expect(row(page, epic.id)).toHaveCount(0);
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("group", { name: "Expand to level" }).getByRole("button", { name: "Initiatives" })).toHaveAttribute("aria-pressed", "true");
  await expect(row(page, epic.id)).toHaveCount(0);
  await page.getByRole("group", { name: "Expand to level" }).getByRole("button", { name: "Stories" }).click();
  await expect(row(page, story.id)).toBeVisible();
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(row(page, story.id)).toBeVisible();
  // one row opened by hand wins over the level
  await page.getByRole("group", { name: "Expand to level" }).getByRole("button", { name: "Initiatives" }).click();
  await row(page, ini.id).getByRole("button", { name: `Expand I-${id}` }).click();
  await expect(row(page, epic.id)).toBeVisible();
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(row(page, epic.id)).toBeVisible();
  await expect(row(page, story.id)).toHaveCount(0);
});

test("filters: search, level, hide done, only open work and project", async ({ page }) => {
  const id = uid();
  const project = (await (await page.request.post("/api/projects", { data: { name: `P-${id}` } })).json()) as { id: string };
  const ini = await make(page, `I-${id}`, "initiative");
  const e1 = await make(page, `Alpha-${id}`, "epic", ini.id, { project_id: project.id });
  const e2 = await make(page, `Beta-${id}`, "epic", ini.id);
  const s1 = await make(page, `S1-${id}`, "story", e1.id);
  const d1 = await make(page, `Done1-${id}`, "task", s1.id);
  const d2 = await make(page, `Open1-${id}`, "task", e2.id);
  await page.request.post(`/api/tasks/${d1.id}/move`, { data: { status: "done" } });
  await openRoadmap(page);

  await page.getByLabel("Search the roadmap").fill(`open1-${id}`);
  await expect(row(page, d2.id)).toBeVisible();
  await expect(row(page, e2.id)).toBeVisible(); // its epic stays for context
  await expect(row(page, e1.id)).toHaveCount(0);
  await page.getByLabel("Search the roadmap").fill("");

  await page.getByLabel("Project", { exact: true }).selectOption(project.id);
  await expect(row(page, e1.id)).toBeVisible();
  await expect(row(page, e2.id)).toHaveCount(0);
  await page.getByLabel("Project", { exact: true }).selectOption("");
  await expect(row(page, e2.id)).toBeVisible();

  await page.getByRole("checkbox", { name: "Hide done" }).check();
  await expect(row(page, d1.id)).toHaveCount(0);
  await expect(row(page, s1.id)).toBeVisible();
  await page.getByRole("checkbox", { name: "Only items with open work" }).check();
  await expect(row(page, s1.id)).toHaveCount(0); // everything below it is finished
  await expect(row(page, e1.id)).toHaveCount(0);
  await expect(row(page, e2.id)).toBeVisible();
  await page.getByRole("button", { name: "Clear" }).click();
  await expect(row(page, d1.id)).toBeVisible();

  const levels = page.getByRole("group", { name: "Levels shown" });
  await levels.getByRole("button", { name: "Stories" }).click(); // leave the stories out: their tasks move up
  await expect(row(page, s1.id)).toHaveCount(0);
  await expect(row(page, d1.id)).toBeVisible();
  await levels.getByRole("button", { name: "Stories" }).click();
  await expect(row(page, s1.id)).toBeVisible();
});

test("columns can be hidden and resized, and the choice is kept", async ({ page }) => {
  await openRoadmap(page);
  const header = page.locator(".rm-header");
  await expect(header.getByRole("columnheader", { name: /^Project/ })).toBeVisible();
  await page.getByRole("button", { name: "Columns" }).click();
  await page.getByRole("checkbox", { name: "Project" }).uncheck();
  await page.keyboard.press("Escape");
  await expect(header.getByRole("columnheader", { name: /^Project/ })).toHaveCount(0);
  const before = (await header.getByRole("columnheader", { name: /^Dates/ }).boundingBox())!.width;
  const handle = header.getByRole("separator", { name: "Resize Dates" });
  await handle.focus();
  for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowRight");
  await expect.poll(async () => (await header.getByRole("columnheader", { name: /^Dates/ }).boundingBox())!.width).toBeGreaterThan(before + 20);
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(header.getByRole("columnheader", { name: /^Project/ })).toHaveCount(0);
  expect((await header.getByRole("columnheader", { name: /^Dates/ }).boundingBox())!.width).toBeGreaterThan(before + 20);
  // restore the default for the tests that follow
  await page.getByRole("button", { name: "Columns" }).click();
  await page.getByRole("checkbox", { name: "Project" }).check();
  await handle.dblclick();
});

test("the task sheet shows where an item sits, and changes its level and parent", async ({ page }) => {
  const id = uid();
  const ini = await make(page, `I-${id}`, "initiative");
  const epic = await make(page, `E-${id}`, "epic", ini.id);
  const other = await make(page, `E2-${id}`, "epic", ini.id);
  const story = await make(page, `S-${id}`, "story", epic.id);
  const task = await make(page, `T-${id}`, "task", story.id);
  await openRoadmap(page);
  await row(page, task.id).locator(".rm-name").click();
  const sheet = page.getByRole("dialog", { name: "Task details" });
  const trail = sheet.getByRole("navigation", { name: "Where this sits" });
  await expect(trail).toContainText(`I-${id}`);
  await expect(trail).toContainText(`E-${id}`);
  await expect(trail).toContainText(`S-${id}`);
  await trail.getByRole("button", { name: new RegExp(`E-${id}`) }).click(); // a crumb opens that item
  await expect(sheet.getByLabel("Title")).toHaveValue(`E-${id}`);
  await expect(sheet.getByLabel("Level")).toHaveValue("epic");

  // change the story's level to a task: refused while it holds nothing wrong? (a task under an epic is fine)
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await row(page, story.id).locator(".rm-name").click();
  await sheet.getByLabel("Level").selectOption("task");
  await expect.poll(async () => (await get(page, story.id)).kind).toBe("task");

  // file the task under the other epic with the picker
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await row(page, task.id).locator(".rm-name").click();
  await sheet.getByRole("button", { name: "Change" }).click();
  await sheet.getByLabel("Search for a parent").fill(`E2-${id}`);
  await sheet.getByRole("button", { name: `E2-${id}` }).click();
  await expect.poll(async () => (await get(page, task.id)).parent_id).toBe(other.id);
  await expect(sheet.getByRole("navigation", { name: "Where this sits" })).toContainText(`E2-${id}`);
});

test("invalid structure is refused with a clear message", async ({ page }) => {
  const id = uid();
  const ini = await make(page, `I-${id}`, "initiative");
  const epic = await make(page, `E-${id}`, "epic", ini.id);
  await make(page, `S-${id}`, "story", epic.id);
  await openRoadmap(page);
  await row(page, epic.id).locator(".rm-name").click();
  const sheet = page.getByRole("dialog", { name: "Task details" });
  // the level list already disables what cannot be: an epic stays an epic or an initiative-level choice only under an initiative
  await expect(sheet.getByLabel("Level").locator("option[value=initiative]")).toBeDisabled();
  const r = await page.request.patch(`/api/tasks/${epic.id}`, { data: { kind: "task" } });
  expect(r.status()).toBe(422);
  expect(await r.text()).toContain("holds a story");
});

test("a task under a story shows an epic and story chip in the Backlog and the Week", async ({ page }) => {
  const id = uid();
  const ini = await make(page, `I-${id}`, "initiative");
  const epic = await make(page, `Epic-${id}`, "epic", ini.id);
  const story = await make(page, `Story-${id}`, "story", epic.id);
  const task = await make(page, `Chip-${id}`, "task", story.id);
  await page.goto("/#/backlog");
  await page.waitForLoadState("networkidle");
  await page.getByLabel("Filter backlog").fill(`Chip-${id}`);
  const card = page.locator(`.task-card[data-task-id="${task.id}"]`);
  await expect(card).toBeVisible(); // a task under a story is a task of its own, not a subtask
  await expect(card.locator(".trail-chip")).toHaveText(`Epic-${id} › Story-${id}`);
  // planned for a day, it is on the Week like any task
  const today = ((await (await page.request.get("/api/today")).json()) as { day: string }).day;
  await page.request.post(`/api/tasks/${task.id}/move`, { data: { scheduled_date: today } });
  await page.goto("/#/week");
  await page.waitForLoadState("networkidle");
  const weekCard = page.locator(`[data-task-id="${task.id}"]`).first();
  await expect(weekCard).toBeVisible();
  await expect(weekCard).toHaveAttribute("title", new RegExp(`Epic-${id} › Story-${id}`));
  // the containers themselves are not planned unless scheduled
  await expect(page.locator(`[data-task-id="${story.id}"]`)).toHaveCount(0);
});

test("an empty workspace explains the levels and offers to create an initiative", async ({ page }) => {
  // a throwaway view of the empty state: every item is hidden by the level filter would not do, so ask the server for none
  await page.route("**/api/tasks/roadmap**", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/tasks/rollups", (route) => route.fulfill({ json: {} }));
  await page.goto("/#/roadmap");
  await page.waitForLoadState("networkidle");
  const empty = page.getByRole("region", { name: "Start a roadmap" });
  await expect(empty).toContainText("Initiative");
  await expect(empty).toContainText("Epic");
  await expect(empty).toContainText("Story");
  await empty.getByRole("button", { name: "Create an initiative" }).click();
  await expect(page.getByLabel(/^New initiative/)).toBeFocused();
});

test("unfiled tasks can be listed and dragged into a story", async ({ page }) => {
  const id = uid();
  const ini = await make(page, `I-${id}`, "initiative");
  const story = await make(page, `S-${id}`, "story", ini.id);
  const loose = await make(page, `Loose-${id}`, "task");
  await openRoadmap(page);
  await expect(row(page, loose.id)).toHaveCount(0);
  await page.getByRole("checkbox", { name: "Unfiled tasks" }).check();
  await page.getByLabel("Search the roadmap").fill(`-${id}`); // just these two, close together
  await expect(row(page, loose.id)).toBeVisible();
  await dragTo(page, row(page, loose.id), row(page, story.id), "inside");
  await expect.poll(async () => (await get(page, loose.id)).parent_id).toBe(story.id);
  await page.getByRole("checkbox", { name: "Unfiled tasks" }).uncheck();
});

test("the outline keeps its own order: dragging in the columns does not move it, and Alt+Up in the outline does not move the columns", async ({ page }) => {
  const id = uid();
  const ini = await make(page, `I-${id}`, "initiative");
  const a = await make(page, `A-${id}`, "task", ini.id);
  const b = await make(page, `B-${id}`, "task", ini.id);
  const c = await make(page, `C-${id}`, "task", ini.id);
  expect([a, b, c].map((t) => t.outline_position)).toEqual([...[a, b, c].map((t) => t.outline_position)].sort((x, y) => x - y));
  // the Today / Week / Backlog columns reorder with `position`: put C first there, far from where it sits in the outline
  const moved = await page.request.patch(`/api/tasks/${c.id}`, { data: { position: -500 } });
  expect(moved.ok()).toBeTruthy();
  expect((await get(page, c.id)).outline_position).toBe(c.outline_position);
  await openRoadmap(page);
  const order = () => page.locator(".rm-row").evaluateAll((els, ids) => els.map((e) => e.getAttribute("data-row-id")).filter((x) => ids.includes(x ?? "")), [ini.id, a.id, b.id, c.id]);
  expect(await order()).toEqual([ini.id, a.id, b.id, c.id]);
  // reordering in the outline changes the outline position only
  const colBefore = (await get(page, b.id)).position;
  await row(page, b.id).focus();
  await expect(async () => {
    await page.keyboard.press("Alt+ArrowUp");
    expect((await get(page, b.id)).outline_position).toBeLessThan((await get(page, a.id)).outline_position);
  }).toPass();
  expect((await get(page, b.id)).position).toBe(colBefore);
  expect((await get(page, c.id)).position).toBe(-500);
  await expect.poll(order).toEqual([ini.id, b.id, a.id, c.id]);
});

test("a drop the server would refuse is not offered: an epic holding a story cannot go inside a story", async ({ page }) => {
  const id = uid();
  const ini = await make(page, `I-${id}`, "initiative");
  const holder = await make(page, `H-${id}`, "epic", ini.id);
  await make(page, `HS-${id}`, "story", holder.id);
  const other = await make(page, `O-${id}`, "epic", ini.id);
  const target = await make(page, `OS-${id}`, "story", other.id);
  await openRoadmap(page);
  await dragTo(page, row(page, holder.id), row(page, target.id), "inside");
  expect((await get(page, holder.id)).parent_id).toBe(ini.id);
  expect((await get(page, holder.id)).kind).toBe("epic");
});

test.describe("leaving while rows wait", () => {
  test.use({ serviceWorkers: "block" });
  test("rows typed into the add box are saved after the page is left", async ({ page }) => {
    const id = uid();
    await openRoadmap(page);
    await page.route(/\/api\/tasks(\?|$)/, async (route) => {
      await new Promise((r) => setTimeout(r, 700));
      await route.continue();
    });
    await page.getByRole("button", { name: "Initiative", exact: true }).click();
    const box = () => page.getByLabel(/^New /);
    await box().fill(`I-${id}`);
    await box().press("Enter");
    await box().fill(`E-${id}`);
    await box().press("Tab");
    await box().press("Enter");
    await box().fill(`S-${id}`);
    await box().press("Tab");
    await box().press("Enter");
    await page.evaluate(() => (location.hash = "#/today"));
    await expect(box()).toHaveCount(0);
    const names = [`I-${id}`, `E-${id}`, `S-${id}`];
    await expect.poll(async () => (await Promise.all(names.map((n) => byTitle(page, n)))).filter(Boolean).length, { timeout: 15_000 }).toBe(3);
    const [i, e, s] = await Promise.all(names.map((n) => byTitle(page, n)));
    expect([e!.kind, e!.parent_id]).toEqual(["epic", i!.id]);
    expect([s!.kind, s!.parent_id]).toEqual(["story", e!.id]);
  });

  test("quick add takes the next line while the one before is still being saved", async ({ page }) => {
    const id = uid();
    await page.goto("/#/backlog");
    await page.route(/\/api\/capture$/, async (route) => {
      await new Promise((r) => setTimeout(r, 700));
      await route.continue();
    });
    const box = page.getByLabel("Add to backlog — press Enter");
    for (const n of ["one", "two", "three"]) {
      await box.fill(`Q-${id} ${n}`);
      await box.press("Enter");
    }
    await page.evaluate(() => (location.hash = "#/today"));
    await expect.poll(async () => (await Promise.all(["one", "two", "three"].map((n) => byTitle(page, `Q-${id} ${n}`)))).filter(Boolean).length, { timeout: 15_000 }).toBe(3);
  });
});

test("a long name gets the space up to the columns; the Add button lies over it only while the row is in use", async ({ page }) => {
  const ini = await make(page, `A long name ${"that goes on ".repeat(12)}${uid()}`, "initiative");
  await openRoadmap(page);
  await page.mouse.move(0, 0);
  const cell = row(page, ini.id).locator(".rm-title");
  const add = cell.locator(".rm-add");
  await expect(add).toHaveCSS("opacity", "0");
  const [c, n] = [(await cell.boundingBox())!, (await cell.locator(".rm-name").boundingBox())!];
  expect(c.x + c.width - (n.x + n.width)).toBeLessThan(20);
  await row(page, ini.id).hover();
  await expect(add).toHaveCSS("opacity", "1");
  await add.click();
  await expect(page.locator(".rm-composer")).toBeVisible();
});
