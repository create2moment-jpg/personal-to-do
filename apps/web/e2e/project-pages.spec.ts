import { expect, type Locator, type Page, test } from "@playwright/test";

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
  await expect(other.locator("[data-sonner-toast]", { hasText: "Next step" }).first()).toContainText(`Next step of “Twin ${s}” was changed elsewhere`);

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
  const password = "office secret 42"; // the same as lock.spec.ts: the specs share one server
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

/** Tab until it has the focus: what somebody without a mouse does. */
async function tabTo(page: Page, target: Locator, key = "Tab") {
  for (let i = 0; i < 90; i++) {
    if (await target.evaluate((e) => e === document.activeElement).catch(() => false)) return;
    await page.keyboard.press(key);
  }
  await expect(target).toBeFocused();
}

test("keyboard only: from the list to the page, next step, a new task, its status, the menu and back", async ({ page }) => {
  const s = uid();
  const p = await post(page, "/api/projects", { name: `Keys ${s}` });
  await post(page, "/api/tasks", { title: `First ${s}`, project_id: p.id });
  await page.goto("/#/projects");
  const card = page.locator(".project-card", { hasText: `Keys ${s}` });
  await expect(card).toBeVisible();
  await tabTo(page, card);
  await page.keyboard.press("Enter");
  const here = page.getByRole("region", { name: `Project Keys ${s}` });
  const next = here.getByLabel("Next step");
  await expect(next).toBeVisible();
  await tabTo(page, next);
  await page.keyboard.type("Send the draft");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await (await page.request.get(`/api/projects/${p.id}/page`)).json()).project.next_step).toBe("Send the draft");
  const task = here.getByRole("button", { name: `First ${s}`, exact: true });
  await tabTo(page, task);
  await page.keyboard.press("i");
  await expect(here.getByRole("group", { name: "In progress" }).getByRole("button", { name: `First ${s}`, exact: true })).toBeFocused();
  await page.keyboard.press("x");
  await expect(here.getByRole("button", { name: "Done 1" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(here.getByRole("group", { name: "Done" })).toContainText(`First ${s}`);
  const menuButton = here.getByRole("button", { name: "Project menu" });
  await tabTo(page, menuButton, "Shift+Tab");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "Project menu" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menuButton).toBeFocused();
});

test("renamed elsewhere while the page is open: the new name arrives without a reload", async ({ page }) => {
  const s = uid();
  const p = await post(page, "/api/projects", { name: `Before ${s}` });
  await page.goto(`/#/project/${p.id}`);
  await expect(page.getByRole("heading", { level: 1, name: `Before ${s}` })).toBeVisible();
  await page.evaluate(() => ((window as unknown as { kept: boolean }).kept = true));
  await page.request.patch(`/api/projects/${p.id}`, { data: { name: `After ${s}` } });
  // coming back to the window
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await expect(page.getByRole("heading", { level: 1, name: `After ${s}` })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("navigation", { name: "Your projects" })).toContainText(`After ${s}`);
  expect(await page.evaluate(() => (window as unknown as { kept?: boolean }).kept)).toBe(true);
});

test("Lock now while the page is open: no text of a locked note in the page, the answers or the browser's storage", async ({ page }) => {
  const password = "office secret 42";
  const status = (await (await page.request.get("/api/lock")).json()) as { configured: boolean };
  await post(page, status.configured ? "/api/lock/unlock" : "/api/lock/setup", { password });
  const s = uid();
  const p = await post(page, "/api/projects", { name: `Open lock ${s}` });
  await post(page, "/api/notes", { title: `Sealed title ${s}`, body: `walruswords${s}`, project_id: p.id, locked: true });
  const later = await post(page, "/api/notes", { title: `Locked later ${s}`, body: `narwhalwords${s}`, project_id: p.id });
  const answers: string[] = [];
  page.on("response", async (r) => r.url().includes("/api/projects/") && answers.push(await r.text().catch(() => "")));
  await page.goto(`/#/project/${p.id}`);
  const notes = page.getByRole("region", { name: "Notes" });
  await expect(notes).toContainText(`Locked later ${s}`);
  await post(page, `/api/notes/${later.id}/lock`, {});
  await page.keyboard.press("Control+k");
  await page.getByPlaceholder(/^Search, or do/).fill("lock");
  await page.getByRole("option", { name: "Lock now" }).click();
  await expect.poll(async () => ((await (await page.request.get("/api/lock")).json()) as { unlocked: boolean }).unlocked).toBe(false);
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await expect(notes.getByLabel("Locked")).toHaveCount(2, { timeout: 15_000 });
  await expect(notes).toContainText(`Sealed title ${s}`); // titles stay, as in the lists
  const stored = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
  for (const words of [`walruswords${s}`, `narwhalwords${s}`]) {
    expect(await page.content()).not.toContain(words);
    expect(answers.join("")).not.toContain(words);
    expect(stored).not.toContain(words);
  }
});

test("a restore while the page is open: the typed next step is not saved into the restored data, and that is said", async ({ page }) => {
  // the page is kept from noticing, so that only the server can stop the save (as in restore-gap.spec)
  let state: string | undefined;
  await page.route("**/api/**", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const res = await route.fetch().catch(() => null);
    if (!res) return;
    const { "x-ppos-data": now, ...headers } = res.headers();
    state ??= now;
    await route.fulfill({ response: res, headers: state ? { ...headers, "x-ppos-data": state } : headers }).catch(() => undefined);
  });
  let health: { status: number; body: string } | null = null;
  await page.route("**/api/health", async (route) => {
    if (!health) {
      const res = await route.fetch();
      health = { status: res.status(), body: await res.text() };
    }
    await route.fulfill({ status: health.status, contentType: "application/json", body: health.body });
  });
  const s = uid();
  const p = await post(page, "/api/projects", { name: `Restored ${s}`, next_step: "as backed up" });
  const backup = (await post<{ created: string }>(page, "/api/backup", {})).created;
  await page.goto(`/#/project/${p.id}`);
  const next = page.getByLabel("Next step");
  await expect(next).toHaveValue("as backed up");
  await post(page, "/api/backup/restore", { name: backup, confirm: true });
  await next.fill("typed after the restore");
  await next.blur();
  await expect(page.locator("[data-sonner-toast]", { hasText: "Next step not saved yet: Data was restored" })).toBeVisible();
  await expect(next).toHaveValue("typed after the restore"); // still on screen
  const stored = async () => (await (await page.request.get(`/api/projects/${p.id}/page`)).json()).project.next_step;
  expect(await stored()).toBe("as backed up");
  // after the reload the typed line is not lost: it is sent, as every kept field is
  page.on("dialog", (d) => void d.accept());
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.reload();
  await expect.poll(stored, { timeout: 20_000 }).toBe("typed after the restore");
  await expect(next).toHaveValue("typed after the restore");
});

test("a task dropped on a project says where it went and can be taken back", async ({ page }) => {
  const s = uid();
  const p = await post(page, "/api/projects", { name: `Drop ${s}` });
  const task = await post(page, "/api/tasks", { title: `Carry ${s}` });
  const where = async () => (await (await page.request.get(`/api/tasks/${task.id}`)).json()).project_id as string | null;
  await page.goto("/#/projects");
  const data = await page.evaluateHandle((id) => {
    const d = new DataTransfer();
    d.setData("application/x-ppos-task", id);
    return d;
  }, task.id);
  await page.locator(".project-card", { hasText: `Drop ${s}` }).dispatchEvent("drop", { dataTransfer: data });
  const said = page.locator("[data-sonner-toast]", { hasText: `Moved to Drop ${s}` });
  await expect.poll(where).toBe(p.id);
  await said.getByRole("button", { name: "Undo" }).click();
  await expect.poll(where).toBe(null);
});

test("next step whose project was deleted meanwhile: the message names the project", async ({ page }) => {
  const s = uid();
  const p = await post(page, "/api/projects", { name: `Lost ${s}` });
  await page.goto(`/#/project/${p.id}`);
  await page.getByLabel("Next step").click();
  await page.request.delete(`/api/projects/${p.id}`);
  await page.getByLabel("Next step").fill(`too late ${s}`);
  await page.getByLabel("Next step").blur();
  await expect(page.locator("[data-sonner-toast]", { hasText: `Next step of “Lost ${s}” not saved: it was deleted` })).toBeVisible();
});

test("a new board that cannot be filed leaves no unfiled board", async ({ page }) => {
  const s = uid();
  const p = await post(page, "/api/projects", { name: `Fail ${s}` });
  await post(page, "/api/tasks", { title: `There ${s}`, project_id: p.id });
  await page.goto(`/#/project/${p.id}`);
  await expect(page.getByRole("region", { name: `Project Fail ${s}` })).toBeVisible();
  const count = async () => ((await (await page.request.get("/api/boards")).json()) as unknown[]).length;
  const before = await count();
  await page.request.delete(`/api/projects/${p.id}`);
  await page.getByRole("button", { name: "New board" }).click();
  await expect(page.locator("[data-sonner-toast]").first()).toBeVisible();
  expect(await count()).toBe(before);
});

const isoIn = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

test("meetings, their open points and the people met are on the page, and each opens", async ({ page }) => {
  const s = uid();
  const p = await post(page, "/api/projects", { name: `Mentoring ${s}` });
  const past = await post<{ meeting: { id: string } }>(page, "/api/meetings/schedule", { title: `Review ${s}`, day: isoIn(-3), start_time: "10:00", minutes: 30, people: [`Ana ${s}`], project_id: p.id });
  const note = await post<{ note_id: string }>(page, `/api/meetings/${past.meeting.id}/note`, {});
  const held = (await (await page.request.get(`/api/notes/${note.note_id}`)).json()) as { rev: number };
  expect((await page.request.patch(`/api/notes/${note.note_id}`, { data: { body: `- [ ] Send figures ${s}\n`, base_rev: held.rev } })).ok()).toBe(true);
  const coming = await post<{ meeting: { id: string } }>(page, "/api/meetings/schedule", { title: `Plan ${s}`, day: isoIn(3), start_time: "11:00", minutes: 30 });

  // the form puts the other meeting in the project
  await page.goto(`/#/project/${p.id}`);
  const here = page.getByRole("region", { name: `Project Mentoring ${s}` });
  await expect(here.getByRole("group", { name: "Next meetings" })).toHaveCount(0);
  const last = here.getByRole("group", { name: "Last meetings" });
  await expect(last).toContainText(`Review ${s}`);
  await expect(last.getByRole("list", { name: `Open points of Review ${s}` })).toContainText(`Send figures ${s}`);
  expect((await page.request.patch(`/api/meetings/${coming.meeting.id}`, { data: {} })).ok()).toBe(true);
  await page.goto("/#/meetings");
  await page.getByRole("tab", { name: "Meetings & calls" }).click();
  const weekday = (new Date(isoIn(0)).getUTCDay() + 6) % 7; // Monday is 0
  if (weekday + 3 > 6) await page.getByRole("button", { name: "Next week" }).click(); // the page shows one week at a time
  await page.getByRole("button", { name: `Edit Plan ${s}` }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Project").selectOption(p.id);
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await page.goto(`/#/project/${p.id}`);
  await expect(here.getByRole("group", { name: "Next meetings" })).toContainText(`Plan ${s}`);

  await last.getByRole("button", { name: new RegExp(`^Review ${s}`) }).click();
  await expect(page.getByRole("dialog").getByLabel("Project")).toHaveValue(p.id);
  await page.keyboard.press("Escape");
  await here.getByRole("region", { name: "People" }).getByRole("button", { name: `Ana ${s}` }).click();
  await expect(page).toHaveURL(/#\/people\//);
});

test("activity by week: bars, a week opened, and both copied as text", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const s = uid();
  const p = await post(page, "/api/projects", { name: `Weeks ${s}` });
  await page.goto(`/#/project/${p.id}`);
  const here = page.getByRole("region", { name: `Project Weeks ${s}` });
  await expect(here.getByRole("region", { name: "Activity by week" })).toHaveCount(0); // nothing to show

  const task = await post(page, "/api/tasks", { title: `Ship ${s}`, project_id: p.id });
  expect((await page.request.patch(`/api/tasks/${task.id}`, { data: { status: "done" } })).ok()).toBe(true);
  await page.reload();
  const activity = here.getByRole("region", { name: "Activity by week" });
  const weeks = activity.getByRole("table", { name: "The last twelve weeks" });
  await expect(weeks.getByRole("columnheader").getByRole("button")).toHaveCount(12);
  await expect(weeks.getByRole("row", { name: /Tasks done/ }).getByRole("cell").last()).toHaveText("1");
  await weeks.getByRole("columnheader").getByRole("button").last().click();
  const opened = activity.getByRole("region", { name: /^Week of/ });
  await expect(opened.getByRole("group", { name: "Tasks done" })).toContainText(`Ship ${s}`);
  await opened.getByRole("button", { name: "Copy as text" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain(`Tasks done (1)\n- Ship ${s}`);
  await activity.getByRole("button", { name: "Copy all twelve weeks" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toMatch(new RegExp(`^Weeks ${s}\n\nWeek of [^]*Ship ${s}[^]*Nothing recorded`));
  await opened.getByRole("button", { name: new RegExp(`Ship ${s}`) }).click();
  await expect(page.getByRole("dialog")).toContainText(`Ship ${s}`);
});

test("+project in quick capture files the meeting", async ({ page }) => {
  const s = uid();
  const p = await post(page, "/api/projects", { name: `Quick ${s}` });
  await page.goto(`/#/project/${p.id}`);
  await expect(page.getByLabel("Next step")).toBeVisible();
  await page.keyboard.press("c");
  const box = page.getByRole("dialog");
  await box.getByRole("textbox").first().fill(`meeting: Sync ${s} @tomorrow @15:00 +quick-${s}`);
  await expect(box).toContainText(`Quick ${s}`);
  await box.getByRole("textbox").first().press("Enter");
  await expect.poll(async () => (await (await page.request.get(`/api/projects/${p.id}/page`)).json()).meetings_next.map((m: { title: string }) => m.title)).toEqual([`Sync ${s}`]);
});

test("changing a series' project says that past meetings changed too", async ({ page }) => {
  const s = uid();
  const p = await post(page, "/api/projects", { name: `Series ${s}` });
  await post(page, "/api/meetings/schedule", { title: `Weekly ${s}`, day: isoIn(1), start_time: "10:00", minutes: 30, recurrence: { freq: "weekly" } });
  await page.goto("/#/meetings");
  await page.getByRole("tab", { name: "Recurring" }).click();
  await page.getByRole("button", { name: `Edit Weekly ${s}` }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Project").selectOption(p.id);
  await dialog.getByRole("button", { name: /Save/ }).click();
  await expect(page.locator("[data-sonner-toast]", { hasText: "Series updated" })).toContainText("the project changed for them too");
});

test("people stand under the boards on a wide screen, and after the meetings on a phone", async ({ page }) => {
  const s = uid();
  const p = await post(page, "/api/projects", { name: `Wide ${s}` });
  await post(page, "/api/meetings/schedule", { title: `Met ${s}`, day: isoIn(-2), start_time: "10:00", minutes: 30, people: [`Ana ${s}`], project_id: p.id });
  await post(page, "/api/boards", { title: `Sketch ${s}`, project_id: p.id });
  await page.goto(`/#/project/${p.id}`);
  const box = async (name: string) => (await page.getByRole("region", { name: `Project Wide ${s}` }).getByRole("region", { name, exact: true }).boundingBox())!;
  for (const width of [1366, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(async () => (await box("People")).x - (await box("Boards")).x).toBe(0);
    expect((await box("People")).y).toBeGreaterThan((await box("Boards")).y);
    // On a laptop the meetings are a band below both columns; with three columns they stand in the first.
    const [met, now] = [await box("Meetings"), await box("Now")];
    if (width === 1366) expect(met.width).toBeGreaterThan(now.width * 1.5);
    else expect(met.x + met.width).toBeLessThan(now.x);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(async () => (await box("Meetings")).y < (await box("People")).y).toBe(true);
  expect((await box("People")).y).toBeLessThan((await box("Boards")).y);
});
