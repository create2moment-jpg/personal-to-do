import { expect, test } from "@playwright/test";

test("people: with nobody chosen, a tile for everyone opens their page", async ({ page, request }) => {
  const name = `Tile ${Date.now()}`;
  const p = await (await request.post("/api/people-overview", { data: { name } })).json();
  await page.goto("/#/people");
  await page.getByRole("list", { name: "Everyone" }).getByRole("button", { name }).click();
  await expect(page).toHaveURL(new RegExp(`#/people/${p.id}`));
  await expect(page.getByRole("heading", { name })).toBeVisible();
});

test("projects: a tile is filled by the share that is done", async ({ page, request }) => {
  const name = `Fill ${Date.now()}`;
  const project = await (await request.post("/api/projects", { data: { name } })).json();
  await request.post("/api/tasks", { data: { title: `${name} open`, project_id: project.id } });
  const done = await (await request.post("/api/tasks", { data: { title: `${name} done`, project_id: project.id } })).json();
  await request.patch(`/api/tasks/${done.id}`, { data: { status: "done" } });
  await page.goto("/#/projects");
  const tile = page.locator(".project-card", { hasText: name });
  await expect(tile).toContainText("1 open");
  await expect(tile.locator(".project-fill")).toHaveAttribute("style", "height: 50%;");
});

test("assistant: before a question the hints wait with the box; a result moves it up", async ({ page }) => {
  await page.goto("/#/ai");
  const resting = page.locator(".assistant-page.resting");
  await expect(resting.getByRole("button", { name: "Plan my day" })).toBeVisible();
  await resting.getByRole("button", { name: "What are my goals?" }).click();
  await expect(page.getByLabel("Ask the assistant")).toHaveValue("What are my goals?");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByRole("region", { name: "Search results" })).toBeVisible();
  await expect(resting).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Plan my day" })).toHaveCount(1);
});

test("reviews: with none open the tiles are the list, by keyboard too; the list stands beside an open one", async ({ page }) => {
  await page.goto("/#/reviews");
  const tile = page.locator(".review-tile").first();
  await expect(tile).toBeVisible();
  await expect(page.locator(".reviews-layout .notes-items")).toBeHidden();
  await expect(page.getByRole("button", { name: "Dialogues", exact: true })).toBeVisible();
  await tile.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".review-doc .page-title")).toBeVisible();
  await expect(page.locator(".reviews-layout .note-item").first()).toBeVisible();
});

test("meetings: a row of time with people opens that person", async ({ page, request }) => {
  const name = `Bar ${Date.now()}`;
  const call = await request.post("/api/meetings", { data: { title: `${name} call`, kind: "call", start_at: new Date(Date.now() - 3_600_000).toISOString(), minutes: 600, people: [name] } });
  expect(call.ok()).toBeTruthy();
  await page.goto("/#/meetings");
  await page.getByRole("button", { name: new RegExp(name) }).click();
  await expect(page).toHaveURL(/#\/people\/.+/);
  await expect(page.getByRole("heading", { name })).toBeVisible();
});

test("insights: what a chart counts is read from its button, by keyboard", async ({ page, request }) => {
  const done = await (await request.post("/api/tasks", { data: { title: `Counted ${Date.now()}` } })).json();
  await request.patch(`/api/tasks/${done.id}`, { data: { status: "done" } });
  await page.goto("/#/analytics");
  const about = page.getByRole("button", { name: "What “Tasks completed per week” shows" });
  const words = page.getByRole("tooltip").filter({ hasText: "Top-level tasks marked done" });
  await expect(words).toBeHidden();
  await about.focus();
  await expect(words).toBeVisible();
  await expect(about).toHaveAccessibleDescription("Top-level tasks marked done");
  await page.keyboard.press("Escape");
  await expect(words).toBeHidden();
});

test("week: a day says its load in words beside the bar, and the moved view switches are in Show", async ({ page }) => {
  await page.goto("/#/week");
  await expect(page.locator(".wkl-dayhead .wk-load-text").first()).toHaveText(/\d.*\/.*\d/);
  const options = page.getByRole("group", { name: "View options" });
  await expect(options.getByRole("button", { name: "Hide done" })).toHaveCount(0);
  await options.getByRole("button", { name: "Show", exact: true }).click();
  const menu = page.getByRole("group", { name: "Show", exact: true });
  await expect(menu.getByRole("group", { name: "Density" })).toBeVisible();
  await expect(menu.getByRole("button", { name: "Hide done" })).toBeVisible();
  await expect(menu.getByLabel("Weekend", { exact: true })).toBeVisible();
});

test("today: a day off with nothing on it keeps meetings and timeline to one line until opened", async ({ page, request }) => {
  const before = await (await request.get("/api/settings")).json();
  // a working week that leaves out the weekday far ahead that is looked at
  const day = new Date(Date.parse(`${(await (await request.get("/api/today")).json()).day}T12:00:00Z`) + 300 * 86_400_000).toISOString().slice(0, 10);
  const off = (new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7;
  await request.patch("/api/settings", { data: { workdays: [0, 1, 2, 3, 4, 5, 6].filter((d) => d !== off) } });
  try {
    await page.goto(`/#/today/${day}`);
    const timeline = page.getByRole("region", { name: "Day timeline" });
    await expect(timeline.getByRole("button", { name: /Timeline/ })).toHaveAttribute("aria-expanded", "false");
    await expect(timeline.getByRole("button", { name: "Fill my free time" })).toBeVisible();
    await expect(timeline.locator(".tl-strip")).toHaveCount(0);
    await timeline.getByRole("button", { name: /Timeline/ }).click();
    await expect(timeline.locator(".tl-strip")).toBeVisible();
  } finally {
    await request.patch("/api/settings", { data: { workdays: before.workdays } });
  }
});
