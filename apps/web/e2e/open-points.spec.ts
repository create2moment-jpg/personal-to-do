import { expect, type Page, test } from "@playwright/test";

// Every unticked checklist line of the notes in one list (B-121): a tick there is a save of the note.
test.use({ serviceWorkers: "block" });

const note = async (page: Page, body: string) => {
  const title = `Points ${Date.now()}${Math.random()}`;
  const n = await (await page.request.post("/api/notes", { data: { title, body } })).json();
  return { id: n.id as string, title };
};
const stored = async (page: Page, id: string) => (await (await page.request.get(`/api/notes/${id}`)).json()) as { body: string; rev: number };
const list = (page: Page) => page.locator(".open-points");
const toast = (page: Page, text: string) => page.locator("[data-sonner-toast]").filter({ hasText: text });

test("listed, ticked with one letter, made a task, and reached from the command menu", async ({ page }) => {
  const stamp = Date.now();
  const n = await note(page, `## Actions\n\n- [ ] send figures ${stamp}\n- [ ] book room ${stamp}\n- [x] done ${stamp}\n`);
  await page.goto("/#/notes");
  await expect(page.getByRole("textbox", { name: "Filter notes" })).toBeVisible(); // the app is up and hears keys
  await page.keyboard.press("Control+k");
  await page.getByRole("dialog").getByRole("combobox").fill("open points");
  await page.getByRole("option", { name: "Open points" }).click();
  await expect(page).toHaveURL(/#\/notes\/open-points$/);
  await page.getByRole("searchbox", { name: "Filter open points" }).fill(`${stamp}`);
  await expect(list(page).locator("li")).toHaveCount(2);
  await expect(list(page).getByRole("button", { name: n.title })).toBeVisible();

  await list(page).getByRole("checkbox", { name: `Tick: send figures ${stamp}` }).click();
  await expect(list(page).locator("li")).toHaveCount(1);
  expect((await stored(page, n.id)).body).toBe(`## Actions\n\n- [x] send figures ${stamp}\n- [ ] book room ${stamp}\n- [x] done ${stamp}\n`);

  await list(page).getByRole("button", { name: `Make a task: book room ${stamp}` }).press("Enter");
  await expect(toast(page, "Task made")).toContainText("tied to this line");
  await expect.poll(async () => (await stored(page, n.id)).body).toContain(`- [ ] book room ${stamp} [task](#/task/`);
  // ticking a tied line completes the task; the note is not written
  const rev = (await stored(page, n.id)).rev;
  await list(page).getByRole("checkbox", { name: `Tick: book room ${stamp}` }).click();
  await expect(toast(page, "Completed")).toBeVisible();
  await expect(list(page).locator("li")).toHaveCount(0);
  expect((await stored(page, n.id)).rev).toBe(rev);
});

test("nothing is written for a note with text another window has not saved", async ({ page, context }) => {
  const stamp = Date.now();
  const n = await note(page, `- [ ] held ${stamp}\n\nEnd\n`);
  await page.goto("/#/notes/open-points");
  const box = list(page).getByRole("checkbox", { name: `Tick: held ${stamp}` });
  await expect(box).toBeVisible();

  const other = await context.newPage();
  await other.route(`**/api/notes/${n.id}`, (r) => (r.request().method() === "PATCH" ? r.abort() : r.continue()));
  await other.goto(`/#/notes/${n.id}`);
  const editor = other.locator(".note-body .ProseMirror");
  await editor.getByText("End", { exact: true }).click();
  await other.keyboard.press("End");
  await other.keyboard.type(" of it");
  await other.waitForTimeout(600); // the browser copy is written a moment after typing

  await box.click();
  await expect(toast(page, "not saved yet")).toBeVisible();
  expect((await stored(page, n.id)).body).toBe(`- [ ] held ${stamp}\n\nEnd\n`);
});

test("opening a point goes to its line", async ({ page }) => {
  const stamp = Date.now();
  const filler = Array.from({ length: 60 }, (_, i) => `paragraph ${i}`).join("\n\n");
  await note(page, `- [ ] first ${stamp}\n\n${filler}\n\n- [ ] far down ${stamp}\n`);
  await page.goto("/#/notes/open-points");
  await list(page).getByRole("button", { name: `far down ${stamp}`, exact: true }).click();
  await expect(page.locator(".note-body .ProseMirror").getByText(`far down ${stamp}`)).toBeInViewport();
});

test("a double click makes one task, and Undo leaves neither task nor link", async ({ page }) => {
  const stamp = Date.now();
  const before = `- [ ] once ${stamp}\n`;
  const n = await note(page, before);
  await page.goto("/#/notes/open-points");
  await list(page).getByRole("button", { name: `Make a task: once ${stamp}` }).dblclick();
  await expect(toast(page, `Task made: once ${stamp}`)).toHaveCount(1);
  const tasks = async () => ((await (await page.request.get(`/api/tasks?q=${stamp}`)).json()) as { title: string }[]).filter((t) => t.title.includes(String(stamp)));
  expect(await tasks()).toHaveLength(1);
  await toast(page, `Task made: once ${stamp}`).getByRole("button", { name: "Undo", exact: true }).click();
  await expect(list(page).getByRole("button", { name: `Make a task: once ${stamp}` })).toBeVisible();
  expect(((await (await page.request.get(`/api/notes/${n.id}`)).json()) as { body: string }).body).toBe(before);
  expect(await tasks()).toHaveLength(0);
});

test.describe("locked", () => {
  const password = "office secret 42"; // the same as lock.spec.ts
  test.afterEach(async ({ request }) => void (await request.post("/api/lock/lock")));

  test("a note locked in another window leaves the list", async ({ page, context }) => {
    const stamp = Date.now();
    const { configured } = (await (await page.request.get("/api/lock")).json()) as { configured: boolean };
    await page.request.post(configured ? "/api/lock/unlock" : "/api/lock/setup", { data: { password } });
    const n = await note(page, `- [ ] secret ${stamp}\n`);
    await page.goto("/#/notes/open-points");
    await expect(list(page).getByText(`secret ${stamp}`)).toBeVisible();
    const other = await context.newPage();
    await other.goto(`/#/notes/${n.id}`);
    await other.getByRole("button", { name: "Lock", exact: true }).click();
    await expect(toast(other, "Note locked")).toBeVisible();
    // the list of open points, and the first words in the list of notes beside it
    await expect(page.getByText(`secret ${stamp}`)).toHaveCount(0, { timeout: 5_000 });
  });

  test("its first words leave the list of notes of another window at once", async ({ page, context }) => {
    const stamp = Date.now();
    const { configured } = (await (await page.request.get("/api/lock")).json()) as { configured: boolean };
    await page.request.post(configured ? "/api/lock/unlock" : "/api/lock/setup", { data: { password } });
    const n = await note(page, `first words ${stamp}\n`);
    await page.goto("/#/notes");
    const previews = page.locator(".n-preview");
    await expect(previews.filter({ hasText: `first words ${stamp}` })).toHaveCount(1);
    const other = await context.newPage();
    await other.goto(`/#/notes/${n.id}`);
    await other.getByRole("button", { name: "Lock", exact: true }).click();
    await expect(toast(other, "Note locked")).toBeVisible();
    await expect(previews.filter({ hasText: `first words ${stamp}` })).toHaveCount(0, { timeout: 3_000 });
  });
});
