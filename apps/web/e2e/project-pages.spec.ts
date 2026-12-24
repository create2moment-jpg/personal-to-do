import { expect, type Page, test } from "@playwright/test";

const uid = () => Math.random().toString(36).slice(2, 8);
async function post<T = { id: string }>(page: Page, url: string, data: object): Promise<T> {
  const r = await page.request.post(url, { data });
  expect(r.ok(), await r.text()).toBe(true);
  return (await r.json()) as T;
}

test("a project's page: next step kept, status changed in place, everything opens its item", async ({ page }) => {
  const s = uid();
  const p = await post(page, "/api/projects", { name: `Atlas ${s}` });
  await page.goto("/#/projects");
  await page.locator(".project-card", { hasText: `Atlas ${s}` }).click();
  await expect(page).toHaveURL(new RegExp(`#/project/${p.id}$`));
  const here = page.getByRole("region", { name: `Project Atlas ${s}` });
  await expect(here.getByText("Nothing here yet")).toBeVisible();
  await expect(here.locator(".pp-card")).toHaveCount(0); // no empty boxes

  const next = here.getByLabel("Next step");
  await next.fill(`Ask Ana ${s}`);
  await next.press("Enter");
  await expect.poll(async () => (await (await page.request.get(`/api/projects/${p.id}/page`)).json()).project.next_step).toBe(`Ask Ana ${s}`);
  await page.reload();
  await expect(next).toHaveValue(`Ask Ana ${s}`);

  await here.getByRole("button", { name: "Add the first task" }).click();
  const add = here.getByPlaceholder("Add a task to this project");
  await expect(add).toBeFocused();
  await add.fill(`Run evals ${s}`);
  await add.press("Enter");
  const card = here.getByRole("group", { name: "Next" }).getByRole("button", { name: `Run evals ${s}`, exact: true });
  await expect(card).toBeVisible();
  await card.focus();
  await page.keyboard.press("i");
  await expect(here.getByRole("group", { name: "In progress" }).getByRole("button", { name: `Run evals ${s}`, exact: true })).toBeVisible();
  await here.getByRole("button", { name: `Change status of Run evals ${s}: now in progress` }).click();
  await page.getByRole("menuitemradio", { name: "Blocked" }).click();
  await expect(here.getByRole("group", { name: "Blocked" }).getByRole("button", { name: `Run evals ${s}`, exact: true })).toBeVisible();

  await here.getByRole("region", { name: "Where I left off" }).getByRole("button", { name: new RegExp(`Run evals ${s}`) }).click();
  await expect(page.getByRole("dialog")).toContainText(`Run evals ${s}`);
  await page.keyboard.press("Escape");

  await here.getByRole("button", { name: "New note" }).click();
  await expect(page).toHaveURL(/#\/notes\//);
  await page.goto(`/#/project/${p.id}`);
  await here.getByRole("button", { name: "New board" }).click();
  await expect(page).toHaveURL(/#\/boards\//);
  await page.goto(`/#/project/${p.id}`);
  await expect(here.getByRole("region", { name: "Notes" })).toContainText("Untitled");
  await expect(here.getByRole("region", { name: "Boards" })).toContainText("Untitled board");
});

test("renamed elsewhere, typed in two windows, deleted, unknown: nothing lost without a word", async ({ page, context }) => {
  const s = uid();
  const p = await post(page, "/api/projects", { name: `Twin ${s}`, kind: "ongoing" });
  await page.goto(`/#/project/${p.id}`);
  const other = await context.newPage();
  await other.goto(`/#/project/${p.id}`);
  await expect(other.getByLabel("Next step")).toHaveValue("");

  await page.getByLabel("Next step").fill(`first window ${s}`);
  await page.getByLabel("Next step").blur();
  await expect.poll(async () => (await (await page.request.get(`/api/projects/${p.id}/page`)).json()).project.next_step).toBe(`first window ${s}`);
  await other.getByLabel("Next step").fill(`second window ${s}`);
  await other.getByLabel("Next step").blur();
  // the second is asked which of the two to keep: neither is gone without a word
  await expect(other.locator("[data-sonner-toast]", { hasText: "Next step" }).first()).toContainText(`first window ${s}`);

  await page.request.patch(`/api/projects/${p.id}`, { data: { name: `Renamed ${s}` } });
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: `Renamed ${s}` })).toBeVisible();

  await page.request.delete(`/api/projects/${p.id}`);
  await page.reload();
  await expect(page.getByText("This project does not exist")).toBeVisible();
  await page.goto("/#/project/nothing-there");
  await expect(page.getByText("This project does not exist")).toBeVisible();
});

test("the lock closes while the page is open: no locked text in the page or the answer", async ({ page }) => {
  const s = uid();
  const password = "correct horse battery";
  const status = (await (await page.request.get("/api/lock")).json()) as { configured: boolean };
  if (!status.configured) await post(page, "/api/lock/setup", { password });
  else await post(page, "/api/lock/unlock", { password });
  const p = await post(page, "/api/projects", { name: `Sealed ${s}` });
  await post(page, "/api/notes", { title: `Locked title ${s}`, body: `zebrawords${s}`, project_id: p.id, locked: true });
  const answers: string[] = [];
  page.on("response", async (r) => r.url().includes(`/projects/${p.id}/page`) && answers.push(await r.text().catch(() => "")));
  await page.goto(`/#/project/${p.id}`);
  await expect(page.getByRole("region", { name: "Notes" })).toContainText(`Locked title ${s}`);
  await page.request.post("/api/lock/lock");
  await page.reload();
  await expect(page.getByRole("region", { name: "Notes" })).toContainText(`Locked title ${s}`);
  expect(await page.content()).not.toContain(`zebrawords${s}`);
  expect(answers.join("")).not.toContain(`zebrawords${s}`);
});

test("a task is planned from its status menu, and done ones open from one quiet line", async ({ page }) => {
  const s = uid();
  const p = await post(page, "/api/projects", { name: `Planner ${s}` });
  const t = await post(page, "/api/tasks", { title: `Plan me ${s}`, project_id: p.id });
  await post(page, "/api/tasks", { title: `Old work ${s}`, project_id: p.id, status: "done" });
  await page.goto(`/#/project/${p.id}`);
  const here = page.getByRole("region", { name: `Project Planner ${s}` });
  const planned = async () => ((await (await page.request.get(`/api/tasks/${t.id}`)).json()) as { scheduled_date: string | null }).scheduled_date;

  const menuButton = here.getByRole("button", { name: new RegExp(`Change status of Plan me ${s}`) });
  await menuButton.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("menuitem", { name: "Today" }).click();
  await expect.poll(planned).not.toBeNull();
  await expect(page.locator("[data-sonner-toast]", { hasText: "Planned for" })).toBeVisible();
  await menuButton.click();
  await page.getByRole("menuitem", { name: "Another day…" }).click();
  await expect(page.getByRole("group", { name: "Plan for" }).getByRole("menuitem")).toHaveCount(8);
  await page.keyboard.press("Escape");

  await expect(here.getByText(`Old work ${s}`)).toHaveCount(1); // only in "where I left off"
  const line = here.getByRole("button", { name: "Done 1" });
  await line.click();
  await expect(here.getByRole("group", { name: "Done" }).getByRole("button", { name: `Old work ${s} (done)` })).toBeVisible();
});

test("a new project is ongoing unless said otherwise", async ({ page }) => {
  const s = uid();
  await page.goto("/#/projects");
  await expect(page.getByText("Your streams of work, grouped by area.")).toBeVisible();
  await page.getByRole("button", { name: "New project" }).click();
  await expect(page.getByRole("button", { name: "Ongoing" })).toHaveAttribute("aria-pressed", "true");
  await page.getByPlaceholder("Project name").fill(`Stream ${s}`);
  await page.getByRole("button", { name: "Create" }).click();
  const kind = async () => ((await (await page.request.get("/api/projects")).json()) as { name: string; kind: string }[]).find((x) => x.name === `Stream ${s}`)?.kind;
  await expect.poll(kind).toBe("ongoing");
});

test("Ctrl+K opens a project by name, and , and . go along the row in a fixed order", async ({ page }) => {
  const s = uid();
  await post(page, "/api/projects", { name: `Kestrel ${s}` });
  await page.goto("/#/today");
  await page.waitForLoadState("networkidle");
  await page.keyboard.press("Control+k");
  await page.keyboard.type(`Kestrel ${s}`);
  await expect(page.getByRole("group", { name: "Projects" }).getByRole("option", { name: new RegExp(`Kestrel ${s}`) })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: `Kestrel ${s}` })).toBeVisible();

  await expect(page.getByRole("dialog")).toHaveCount(0);
  const names = ((await (await page.request.get("/api/projects")).json()) as { name: string }[]).map((p) => p.name);
  const row = page.getByRole("navigation", { name: "Your projects" });
  await expect(row.locator(".pp-tab > span:last-child")).toHaveText(names);
  const at = names.indexOf(`Kestrel ${s}`);
  const title = page.getByRole("heading", { level: 1 });
  await page.keyboard.press(".");
  await expect(title).toHaveText(names[(at + 1) % names.length]!);
  await expect(row.locator(".pp-tab > span:last-child")).toHaveText(names); // the row does not move
  await page.keyboard.press(",");
  await expect(title).toHaveText(`Kestrel ${s}`);
  // not while something is written, and "[" is still the sidebar's
  await page.getByLabel("Next step").click();
  await page.keyboard.type("a. b, c");
  await expect(page.getByLabel("Next step")).toHaveValue("a. b, c");
  await expect(title).toHaveText(`Kestrel ${s}`);
  await page.goto("/#/settings/shortcuts");
  await expect(page.getByText("Project page: previous project").first()).toBeVisible();
});

test("side by side: a column a project, every line opens its item, more than four scroll sideways", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  const s = uid();
  const p = await post(page, "/api/projects", { name: `Column ${s}`, next_step: `Ring Bo ${s}` });
  await post(page, "/api/tasks", { title: `Moving ${s}`, project_id: p.id, status: "in_progress" });
  await post(page, "/api/tasks", { title: `Held ${s}`, project_id: p.id, status: "blocked" });
  await page.goto("/#/projects");
  await page.getByRole("button", { name: "Side by side" }).click();
  await expect(page).toHaveURL(/#\/projects\/side-by-side$/);
  const col = page.getByRole("region", { name: `Column ${s}` });
  await col.scrollIntoViewIfNeeded();
  await expect(col).toContainText(`Ring Bo ${s}`);
  await expect(col).toContainText("active just now");
  await expect(col.getByRole("group", { name: "Blocked" })).toContainText(`Held ${s}`);
  const widths = await page.locator(".pp-sbs-col").evaluateAll((all) => all.map((e) => e.getBoundingClientRect()));
  expect(widths.length).toBeGreaterThan(4);
  expect(widths[3]!.right).toBeLessThanOrEqual(1366); // four fit
  expect(widths[4]!.right).toBeGreaterThan(1366 - 60); // the fifth is further along
  expect(await page.evaluate(() => document.querySelector("#main")!.scrollWidth <= document.querySelector("#main")!.clientWidth)).toBe(true); // the columns scroll, not the page
  await col.getByRole("button", { name: `Moving ${s}` }).click();
  await expect(page.getByRole("dialog")).toContainText(`Moving ${s}`);
  await page.keyboard.press("Escape");
  await col.getByRole("link", { name: `Column ${s}` }).click();
  await expect(page.getByRole("heading", { level: 1, name: `Column ${s}` })).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#/projects/side-by-side");
  const boxes = await page.locator(".pp-sbs-col").evaluateAll((all) => all.slice(0, 2).map((e) => e.getBoundingClientRect()));
  expect(boxes[1]!.top).toBeGreaterThanOrEqual(boxes[0]!.bottom); // one below the other
});
