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
