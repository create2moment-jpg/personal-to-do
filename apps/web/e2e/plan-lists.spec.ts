import { expect, test } from "@playwright/test";

const uid = () => Math.random().toString(36).slice(2, 7);

test("a colour in the estimate bar shows only that project, and again all", async ({ page, request }) => {
  const name = `Bar ${uid()}`;
  const project = (await (await request.post("/api/projects", { data: { name } })).json()) as { id: string };
  await request.post("/api/tasks", { data: { title: `${name} inside`, project_id: project.id, estimate_minutes: 45 } });
  await request.post("/api/tasks", { data: { title: `${name} outside`, estimate_minutes: 15 } });
  await page.goto("/#/backlog");
  await page.getByLabel("Filter backlog").fill(name);
  await expect(page.locator(".list-row")).toHaveCount(2);
  await page.getByRole("button", { name: `Show ${name}, 1 task` }).click();
  await expect(page.locator(".list-row")).toHaveCount(1);
  await expect(page.getByLabel("Project", { exact: true })).toHaveValue(project.id);
  await page.getByRole("button", { name: `Show all projects again, not only ${name}` }).click();
  await expect(page.locator(".list-row")).toHaveCount(2);
});

test("a day tile brings its day into view", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 500 });
  await page.goto("/#/upcoming");
  const last = page.locator(".upcoming-day").nth(6);
  await expect(last).not.toBeInViewport();
  await page.getByRole("group", { name: "The next seven days" }).getByRole("button").nth(6).click();
  await expect(last).toBeInViewport();
  await expect(last).toBeFocused();
});

test("a day asked for while the days above still load is in view at the end", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 500 });
  let go = () => {};
  const held = new Promise<void>((r) => (go = r));
  await page.route(/\/api\/today\?/, async (route) => {
    await held;
    await route.continue();
  });
  await page.goto("/#/upcoming");
  const last = page.locator(".upcoming-day").nth(6);
  await page.getByRole("group", { name: "The next seven days" }).getByRole("button").nth(6).click();
  await expect(last).toBeFocused();
  go();
  await page.waitForLoadState("networkidle");
  await expect(last).toBeInViewport();
});
