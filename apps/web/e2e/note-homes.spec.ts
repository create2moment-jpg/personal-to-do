import { type APIRequestContext, expect, type Page, test } from "@playwright/test";

// Organised notes: every note has one home, moving always has an Undo, and the page works by keyboard and on a phone.

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
const note = async (request: APIRequestContext, title: string, more: object = {}) => (await (await request.post("/api/notes", { data: { title, ...more } })).json()) as { id: string };
const homeOf = async (request: APIRequestContext, id: string) => {
  const n = await (await request.get(`/api/notes/${id}`)).json();
  return [n.home, n.project_id ?? n.area_id ?? null];
};
const places = (page: Page) => page.getByRole("navigation", { name: "Places for notes" });
const row = (page: Page, title: string) => page.locator(".notes-items .note-item", { hasText: title });
const toast = (page: Page, text: string) => page.locator("[data-sonner-toast]", { hasText: text });

test("make a folder, move notes there by search, drag and keyboard, and undo each", async ({ page, request }) => {
  const s = uid();
  const [a, b] = [await note(request, `Alpha ${s}`, { body: "First line of alpha" }), await note(request, `Bravo ${s}`)];
  await page.goto("/#/notes");
  await places(page).getByRole("button", { name: "New folder", exact: true }).click();
  await page.getByRole("dialog").getByRole("textbox").fill(`Career ${s}`);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: `Career ${s}` })).toBeVisible();
  const area = ((await (await request.get("/api/notes/homes")).json()).areas as { id: string; name: string }[]).find((x) => x.name === `Career ${s}`)!;

  // from the open note: "Move to…" with search
  await page.goto(`/#/notes/${a.id}`);
  await page.getByRole("button", { name: /^Move to… \(now in Inbox\)/ }).click();
  await page.keyboard.type(`career ${s}`);
  await page.keyboard.press("Enter");
  await expect(toast(page, `“Alpha ${s}” moved to Folders › Career ${s}`)).toBeVisible();
  await expect(page.getByRole("button", { name: `Move to… (now in Folders › Career ${s})` })).toBeVisible();
  expect(await homeOf(request, a.id)).toEqual(["area", area.id]);
  await toast(page, `“Alpha ${s}” moved`).getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(() => homeOf(request, a.id)).toEqual(["inbox", null]);

  // the command menu says where a note lives, and moves the open one
  await page.keyboard.press("Control+k");
  await page.keyboard.type(`Alpha ${s}`);
  await expect(page.locator("[cmdk-item]", { hasText: `Alpha ${s}` }).locator(".cmd-hint")).toHaveText("Inbox");
  await page.locator("[cmdk-input]").fill("move this note");
  await page.getByRole("option", { name: "Move this note to…" }).click();
  await expect(page.getByRole("dialog", { name: "Move to" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // drag from the list onto the area
  await places(page).getByRole("button", { name: /^Inbox/ }).click();
  await row(page, `Bravo ${s}`).dragTo(places(page).getByRole("button", { name: `Career ${s}`, exact: true }));
  await expect.poll(() => homeOf(request, b.id)).toEqual(["area", area.id]);
  await expect(row(page, `Bravo ${s}`)).toHaveCount(0);

  // several at once with the keyboard: X marks, M asks where
  await places(page).getByRole("button", { name: "All notes" }).click();
  await page.getByLabel("Filter notes").fill(s);
  await expect(page.locator(".notes-items .note-item")).toHaveCount(2);
  await row(page, `Bravo ${s}`).focus();
  await page.keyboard.press("Home");
  await page.keyboard.press("x");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("x");
  await expect(page.getByRole("group", { name: "Selected notes" })).toContainText("2 selected");
  await page.keyboard.press("m");
  await page.keyboard.type("library");
  await page.keyboard.press("Enter");
  await expect(toast(page, "2 notes moved to Library")).toBeVisible();
  expect(await homeOf(request, a.id)).toEqual(["library", null]);
  await toast(page, "2 notes moved to Library").getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(() => homeOf(request, b.id)).toEqual(["area", area.id]); // each back where it was
  await expect.poll(() => homeOf(request, a.id)).toEqual(["inbox", null]);
});

test("deleting an area asks where its notes go, and Undo brings back folder and notes", async ({ page, request }) => {
  const s = uid();
  const top = await (await request.post("/api/notes/areas", { data: { name: `Team ${s}` } })).json();
  const sub = await (await request.post("/api/notes/areas", { data: { name: `Feedback ${s}`, parent_id: top.id } })).json();
  const n = await note(request, `Kept ${s}`, { home: "area", area_id: sub.id });
  await page.goto("/#/notes");
  await places(page).getByRole("button", { name: `Team ${s}`, exact: true }).hover();
  await places(page).getByRole("button", { name: `More for Team ${s}` }).click();
  await page.getByRole("menuitem", { name: "Delete…" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("No note is deleted");
  await dialog.getByRole("combobox").selectOption({ label: "Library" });
  await dialog.getByRole("button", { name: "Move notes and delete" }).click();
  await expect.poll(() => homeOf(request, n.id)).toEqual(["library", null]);
  await toast(page, `Deleted “Team ${s}”`).getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(() => homeOf(request, n.id)).toEqual(["area", sub.id]);
  await expect(places(page).getByRole("button", { name: new RegExp(`^Feedback ${s}`) })).toBeVisible();
});

test("archiving a project only offers to archive its notes", async ({ page, request }) => {
  const s = uid();
  const p = await (await request.post("/api/projects", { data: { name: `Launch ${s}` } })).json();
  const n = await note(request, `Plan ${s}`, { project_id: p.id });
  expect(await homeOf(request, n.id)).toEqual(["project", p.id]);
  await page.goto("/#/projects");
  await page.locator(".project-card", { hasText: `Launch ${s}` }).click();
  await page.getByRole("region", { name: `Project Launch ${s}` }).getByRole("button", { name: "Project menu" }).click();
  await page.getByRole("dialog", { name: "Project menu" }).getByRole("button", { name: "Archive", exact: true }).click();
  const offer = toast(page, `Archive the 1 note of “Launch ${s}” too?`);
  await expect(offer).toBeVisible();
  expect(await homeOf(request, n.id)).toEqual(["project", p.id]); // nothing happened by itself
  await offer.getByRole("button", { name: "Archive notes" }).click();
  await expect.poll(async () => (await homeOf(request, n.id))[0]).toBe("archive");
  await toast(page, "1 note moved to the Archive").getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(() => homeOf(request, n.id)).toEqual(["project", p.id]);
});

test("moving a note while typing in it loses nothing and makes no conflict", async ({ page, request }) => {
  const s = uid();
  const n = await note(request, `Typing ${s}`, { body: "start" });
  await page.goto(`/#/notes/${n.id}`);
  await page.locator(".tiptap").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" one two");
  await request.post("/api/notes/move", { data: { items: [{ id: n.id, home: "library" }] } }); // e.g. from another tab
  await page.keyboard.type(" three four");
  await expect.poll(async () => (await (await request.get(`/api/notes/${n.id}`)).json()).body).toContain("start one two three four");
  await expect(page.locator(".note-banner")).toHaveCount(0);
  expect(await homeOf(request, n.id)).toEqual(["library", null]);
});

test("own views, sorting and the places are kept", async ({ page, request }) => {
  const s = uid();
  await note(request, `Zulu ${s}`, { tags: [`v${s}`] });
  await note(request, `Able ${s}`, { tags: [`v${s}`] });
  await page.goto("/#/notes");
  await places(page).getByRole("button", { name: "New view" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "Name" }).fill(`Mine ${s}`);
  await dialog.getByLabel("Tags (all of them)").fill(`#v${s}`);
  await dialog.getByRole("button", { name: "Create view" }).click();
  await expect(page.getByRole("heading", { name: `Mine ${s}` })).toBeVisible();
  await expect(page.locator(".notes-items .note-item")).toHaveCount(2);
  await page.getByLabel("Sort notes").selectOption("title");
  await expect(page.locator(".notes-items .note-item").first()).toContainText(`Able ${s}`);
  await page.reload();
  await expect(page.getByRole("heading", { name: `Mine ${s}` })).toBeVisible();
  await expect(page.locator(".notes-items .note-item").first()).toContainText(`Able ${s}`);
  await places(page).getByRole("button", { name: `Mine ${s}`, exact: true }).hover();
  await places(page).getByRole("button", { name: `More for Mine ${s}` }).click();
  await page.getByRole("menuitem", { name: "Remove" }).click();
  await expect(page.getByRole("heading", { name: "All notes" })).toBeVisible();
});

test("the owner's names for the homes are used everywhere", async ({ page, request }) => {
  await page.goto("/#/notes");
  await places(page).getByRole("button", { name: /^Library/ }).hover();
  await places(page).getByRole("button", { name: "More for Library" }).click();
  await page.getByRole("menuitem", { name: "Rename…" }).click();
  await page.getByRole("dialog").getByRole("textbox").fill("Reading room");
  await page.keyboard.press("Enter");
  await expect(places(page).getByRole("button", { name: /^Reading room/ })).toBeVisible();
  await request.put("/api/notes/homes/library/name", { data: { name: "" } }); // back to the standard name
});

test("on a phone: places in a panel, list, note; nothing scrolls sideways", async ({ page, request }) => {
  const s = uid();
  await note(request, `Phone ${s}`, { home: "library", body: "words ".repeat(60) });
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto("/#/notes");
  await expect(places(page)).toBeHidden();
  await page.getByRole("button", { name: "Show places" }).click();
  await page.keyboard.press("Escape"); // the focus is in the panel, so Escape closes it
  await expect(places(page)).toBeHidden();
  await page.getByRole("button", { name: "Show places" }).click();
  await places(page).getByRole("button", { name: /^Library/ }).click();
  await expect(places(page)).toBeHidden();
  await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await row(page, `Phone ${s}`).click();
  await expect(page.locator(".doc-title")).toHaveValue(`Phone ${s}`);
  await expect(page.locator(".notes-sidebar")).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByRole("button", { name: /^Move to…/ }).click();
  await page.keyboard.type("inbox");
  await page.keyboard.press("Enter");
  await expect(toast(page, "moved to Inbox")).toBeVisible();
});

test("a long Shift selection takes every note, also those never on screen", async ({ page, request }) => {
  const s = uid();
  const area = await (await request.post("/api/notes/areas", { data: { name: `Long ${s}` } })).json();
  for (let i = 0; i < 230; i++) await note(request, `L${i} ${s}`, { home: "area", area_id: area.id });
  await page.goto("/#/notes");
  await places(page).locator(`[data-area="${area.id}"] .rail-place`).click();
  await expect(page.locator(".notes-total")).toContainText("230");
  await page.locator(".notes-items .note-item").first().focus();
  await page.keyboard.press("Shift+End");
  await expect(page.getByRole("group", { name: "Selected notes" })).toContainText("230 selected");
});

test("a view of a deleted folder says so and takes another place", async ({ page, request }) => {
  const s = uid();
  const area = async (name: string) => ((await (await request.post("/api/notes/areas", { data: { name } })).json()) as { id: string }).id;
  const [old, other] = [await area(`Old ${s}`), await area(`Other ${s}`)];
  await note(request, `Kept ${s}`, { home: "area", area_id: other });
  await request.post("/api/notes/views", { data: { name: `Mine ${s}`, filter: { home: "area", area_id: old } } });
  await request.post(`/api/notes/areas/${old}/delete`, { data: {} }).then((r) => expect(r.ok()).toBe(true));
  await page.goto("/#/notes");
  await places(page).getByRole("button", { name: `Mine ${s}`, exact: true }).click();
  await expect(page.getByText("This folder is gone.")).toBeVisible();
  await page.getByRole("button", { name: "Choose another" }).click();
  await page.getByRole("dialog").getByLabel("Place").selectOption(`area:${other}`);
  await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  await expect(row(page, `Kept ${s}`)).toBeVisible();
  await expect(page.getByText("This folder is gone.")).toHaveCount(0);
});
