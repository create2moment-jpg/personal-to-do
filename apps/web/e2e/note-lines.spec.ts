import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const PASSWORD = "office secret 42";

const make = async (request: APIRequestContext, title: string, body = "") =>
  (await (await request.post("/api/notes", { data: { title, body } })).json()) as { id: string; title: string };
const bodyOf = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/notes/${id}`)).json()) as { body: string }).body;

async function capture(page: Page, text: string) {
  if (!(await page.getByRole("dialog", { name: "Quick capture" }).isVisible())) {
    await page.locator("body").click({ position: { x: 5, y: 5 } });
    await page.keyboard.press("c");
  }
  await page.getByLabel("Capture text").fill(text);
}
const closed = (page: Page) => expect(page.getByRole("dialog", { name: "Quick capture" })).toBeHidden();
const where = (page: Page) => page.getByRole("group", { name: "Where the line goes" });

test.afterEach(async ({ request }) => {
  await request.post("/api/lock/lock");
});

test("note lines: log goes under today's heading with the time, and Undo takes it out", async ({ page, request }) => {
  await page.goto("/");
  const word = `ferry${Date.now()}`;
  await capture(page, `log: booked the ${word}`);
  await expect(where(page)).toContainText("Log");
  await expect(where(page)).toContainText("last");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Line added", { exact: true })).toBeVisible();
  const journal = async () => {
    const hits = (await (await request.get("/api/notes/titles")).json()) as { id: string; kind: string }[];
    return bodyOf(request, hits.find((n) => n.kind === "journal")!.id);
  };
  await expect.poll(journal).toMatch(new RegExp(`## Log\\n\\n(.*\\n)*- \\d\\d:\\d\\d booked the ${word}`));
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("Line taken out again")).toBeVisible();
  await expect.poll(journal).not.toContain(word);
});

test("note lines: a note and a heading are picked; missing ones are offered, not made", async ({ page, request }) => {
  const title = `Calls ${Date.now()}`;
  const note = await make(request, title, "## Open\n\n- one\n\n## Done\n\n- two\n");
  await page.goto("/");
  await capture(page, `>${title} #open: ring Ana`);
  await expect(where(page)).toContainText("heading “Open”");
  await where(page).getByRole("button", { name: "First" }).click();
  await expect(where(page)).toContainText("first");
  await page.keyboard.press("Enter");
  await closed(page);
  await expect.poll(() => bodyOf(request, note.id)).toBe("## Open\n\n- ring Ana\n- one\n\n## Done\n\n- two\n");

  // the list of headings chooses too
  await capture(page, `>${title}: ring Ben`);
  await where(page).getByRole("combobox", { name: "Under heading" }).selectOption({ label: "Done" });
  await expect(where(page)).toContainText("heading “Done”");
  await page.keyboard.press("Enter");
  await closed(page);
  await expect.poll(() => bodyOf(request, note.id)).toContain("- two\n- ring Ben");

  // a heading that is not there: Enter does nothing until it is asked for
  await capture(page, `>${title} #Later: ring Cy`);
  await expect(where(page)).toContainText("has no heading “Later”");
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Capture text")).toHaveValue(`>${title} #Later: ring Cy`);
  expect(await bodyOf(request, note.id)).not.toContain("ring Cy");
  await where(page).getByRole("button", { name: "Add the heading “Later”" }).click();
  await expect(where(page)).toContainText("new heading “Later”");
  await page.keyboard.press("Enter");
  await closed(page);
  await expect.poll(() => bodyOf(request, note.id)).toContain("## Later\n\n- ring Cy");

  // a note that is not there
  const other = `Shopping ${Date.now()}`;
  await capture(page, `>${other}: milk`);
  await expect(where(page)).toContainText(`There is no note called “${other}”`);
  await page.keyboard.press("Enter");
  await where(page).getByRole("button", { name: `Create the note “${other}”` }).click();
  await expect(where(page)).toContainText("(new)");
  await page.keyboard.press("Enter");
  await closed(page);
  await expect(page.getByText(`${other} · the whole note`)).toBeVisible();

  // the last targets, and a suggestion while the name is half typed
  await capture(page, ">");
  await expect(where(page).getByRole("group", { name: "Used last" }).getByRole("button", { name: title })).toBeVisible();
  await capture(page, `>${title.slice(0, 8)}`);
  await where(page).getByRole("group", { name: "Notes" }).getByRole("button", { name: title }).click();
  await expect(page.getByLabel("Capture text")).toHaveValue(`>${title}: `);
});

test("note lines: Ctrl+K opens the same preview, and text in an open editor is kept", async ({ page, request }) => {
  const title = `Running ${Date.now()}`;
  const note = await make(request, title, "start\n");
  await page.goto(`/#/notes/${note.id}`);
  const editor = page.locator(".ProseMirror");
  await editor.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" typed just now");
  // no wait: the editor has not saved it yet
  await page.keyboard.press("Control+k");
  await page.getByPlaceholder(/^Search, or do/).fill(`>${title}: from the menu`);
  await page.getByRole("option", { name: new RegExp(`Add a line to a note: ${title}`) }).click();
  await expect(where(page)).toContainText(title);
  await page.keyboard.press("Enter");
  await expect(editor).toContainText("from the menu");
  await expect(editor).toContainText("typed just now");
  await expect.poll(() => bodyOf(request, note.id)).toContain("typed just now");
  expect(await bodyOf(request, note.id)).toContain("from the menu");
  // the editor goes on from the new text: no conflict
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" and on");
  await expect.poll(() => bodyOf(request, note.id)).toContain("and on");
  expect(await bodyOf(request, note.id)).toContain("from the menu");
  await expect(page.getByText("changed somewhere else")).toHaveCount(0);
});

test("note lines: a locked note is offered only while the lock is open", async ({ page, request }) => {
  const title = `Salary ${Date.now()}`;
  const note = await make(request, title, "secret\n");
  await request.post("/api/lock/setup", { data: { password: PASSWORD } });
  await request.post("/api/lock/unlock", { data: { password: PASSWORD } });
  expect((await request.post(`/api/notes/${note.id}/lock`)).ok()).toBeTruthy();
  await request.post("/api/lock/lock");
  await page.goto("/");
  await capture(page, `>${title.slice(0, 9)}`);
  await expect(where(page)).toContainText("Name a note");
  await expect(where(page).getByRole("button", { name: title })).toHaveCount(0);
  await capture(page, `>${title}: more`);
  await expect(where(page)).toContainText("is locked");
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog").filter({ has: page.getByRole("button", { name: "Unlock" }) }).last();
  await dialog.getByLabel("Password").fill(PASSWORD);
  await dialog.getByRole("button", { name: "Unlock" }).click();
  await expect(where(page)).toContainText("the whole note");
  await page.keyboard.press("Enter");
  await expect.poll(() => bodyOf(request, note.id)).toContain("more");
  expect(await page.evaluate(() => localStorage.getItem("ppos-line-targets") ?? "")).not.toContain(note.id);
});
