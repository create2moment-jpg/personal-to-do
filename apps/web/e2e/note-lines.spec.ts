import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const PASSWORD = "office secret 42";

const make = async (request: APIRequestContext, title: string, body = "") =>
  (await (await request.post("/api/notes", { data: { title, body } })).json()) as { id: string; title: string };
const bodyOf = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/notes/${id}`)).json()) as { body: string }).body;

async function capture(page: Page, text: string) {
  if (!(await page.getByRole("dialog", { name: "Quick capture" }).isVisible())) {
    await page.getByRole("heading", { level: 1 }).waitFor(); // the keys are heard once the page is up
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
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  // the answer waits for the editor's save and the server: on a busy machine that takes longer than the usual 5 s
  await expect(page.getByText("Line taken out again")).toBeVisible({ timeout: 30_000 });
  await expect.poll(journal).not.toContain(word);
});

test("note lines: Undo says at once that it is at work, and the same message gives the answer", async ({ page, request }) => {
  await page.goto("/");
  const word = `held${Date.now()}`;
  await capture(page, `log: ${word}`);
  await expect(where(page)).toContainText("Log");
  await page.keyboard.press("Enter");
  let release = () => {};
  const held = new Promise<void>((done) => (release = done));
  await page.route("**/api/note-lines/undo", async (route) => {
    await held;
    await route.continue();
  });
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  const waiting = page.locator("[data-sonner-toast]", { hasText: "Taking the line out" });
  await expect(waiting).toBeVisible();
  await expect(waiting.getByRole("button", { name: "Close toast" })).toHaveCount(0); // closing it would swallow the answer
  release();
  const answer = page.locator("[data-sonner-toast]", { hasText: "Line taken out again" });
  await expect(answer).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Taking the line out")).toHaveCount(0);
  await expect(answer).toHaveCount(0, { timeout: 15_000 }); // and it goes by itself, as before
});

test("note lines: an Undo whose answer is lost does not claim that nothing happened", async ({ page }) => {
  await page.goto("/");
  await capture(page, `log: lost${Date.now()}`);
  await expect(where(page)).toContainText("Log");
  await page.keyboard.press("Enter");
  await page.route("**/api/note-lines/undo", async (route) => {
    await route.fetch(); // the server does it, the page never hears
    await route.abort();
  });
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.getByText("No answer came: the line may have been taken out. Look at the note.")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Open", exact: true })).toBeVisible();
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
  // nothing for the locked note is left in the browser
  expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("ppos:capture:")))).toEqual([]);
});


const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const count = (text: string, part: string) => text.split(part).length - 1;
/** Would closing the tab ask first? */
const asksToLeave = (page: Page) =>
  page.evaluate(() => {
    const e = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(e);
    return e.defaultPrevented;
  });

test("note lines: two lines typed ahead of a slow save both arrive, in order", async ({ page, request }) => {
  const title = `Slow ${Date.now()}`;
  const note = await make(request, title, "start\n");
  await page.route("**/api/note-lines", async (route) => {
    await wait(700);
    await route.continue();
  });
  await page.goto(`/#/notes/${note.id}`); // the note is open in this window too
  await expect(page.locator(".ProseMirror")).toContainText("start");
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("Control+k");
  await page.getByPlaceholder(/^Search, or do/).fill(`>${title}: first`);
  await page.getByRole("option", { name: /Add a line to a note/ }).click();
  await expect(where(page)).toContainText(title);
  await page.keyboard.press("Enter");
  await page.getByLabel("Capture text").fill(`>${title}: second`);
  await page.keyboard.press("Enter");
  await expect.poll(() => bodyOf(request, note.id), { timeout: 10_000 }).toBe("start\n\n- first\n- second\n");
  await closed(page);
  await expect(page.locator(".ProseMirror")).toContainText("second");

  // two first lines of a day, the same way: one heading, both lines
  const word = `twice${Date.now()}`;
  await capture(page, `log: ${word} one`);
  await expect(where(page)).toContainText("Log");
  await page.keyboard.press("Enter");
  await page.getByLabel("Capture text").fill(`log: ${word} two`);
  await page.keyboard.press("Enter");
  await closed(page);
  const titles = (await (await request.get("/api/notes/titles")).json()) as { id: string; kind: string }[];
  const journal = await bodyOf(request, titles.find((n) => n.kind === "journal")!.id);
  expect(count(journal, word)).toBe(2);
  expect(journal.indexOf(`${word} one`)).toBeLessThan(journal.indexOf(`${word} two`));
});

test("note lines: a lost answer, Enter again, and the line stands there once", async ({ page, request }) => {
  const title = `Lost ${Date.now()}`;
  const note = await make(request, title, "start\n");
  let lose = true;
  await page.route("**/api/note-lines", async (route) => {
    if (!lose) return route.continue();
    lose = false;
    await route.fetch(); // it arrives
    await route.abort(); // the answer does not
  });
  await page.goto("/");
  await capture(page, `>${title}: only once`);
  await expect(where(page)).toContainText(title);
  await page.keyboard.press("Enter");
  // refused as far as this window knows: the line is in the box, and leaving asks
  await expect(page.getByLabel("Capture text")).toHaveValue(`>${title}: only once`);
  await expect(page.getByText("it may have been added")).toBeVisible();
  expect(await asksToLeave(page)).toBe(true);
  await expect(where(page)).toContainText(title);
  await page.keyboard.press("Enter");
  await expect(page.getByText("It was added after all")).toBeVisible();
  await closed(page);
  expect(count(await bodyOf(request, note.id), "only once")).toBe(1);
  expect(await asksToLeave(page)).toBe(false);
});

test("note lines: a refused line is never gone without a trace", async ({ page, request }) => {
  const title = `Refused ${Date.now()}`;
  const note = await make(request, title, "start\n");
  await page.route("**/api/note-lines", async (route) => {
    await wait(800);
    await route.fulfill({ status: 422, json: { detail: "no room" } });
  });
  await page.goto("/");
  await capture(page, `>${title}: keep me`);
  await expect(where(page)).toContainText(title);
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Capture text")).toHaveValue("");
  await page.keyboard.press("Escape"); // the box is closed before the answer
  await closed(page);
  await expect(page.getByText(`Not added: “>${title}: keep me”`)).toBeVisible();
  expect(await asksToLeave(page)).toBe(true);
  await page.unroute("**/api/note-lines");
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await expect(page.getByLabel("Capture text")).toHaveValue(`>${title}: keep me`);
  await expect(where(page)).toContainText(title);
  await page.keyboard.press("Enter");
  await expect.poll(() => bodyOf(request, note.id)).toContain("keep me");
});

test("note lines: what the preview showed is what is written, or nothing", async ({ page, request }) => {
  const title = `Shown ${Date.now()}`;
  const note = await make(request, title, "start\n");
  await page.goto("/");
  await capture(page, `>${title} #Later: x marks`);
  await where(page).getByRole("button", { name: "Add the heading “Later”" }).click();
  await expect(where(page).getByRole("button", { name: "Add the heading “Later”" })).toHaveCount(0);
  await expect(where(page)).toContainText("new heading “Later”");
  await request.patch(`/api/notes/${note.id}`, { data: { body: "start\n\n## Later\n\nby someone else\n" } });
  await page.keyboard.press("Enter");
  await expect(page.getByText("Where the line goes has changed")).toBeVisible();
  await expect(where(page)).not.toContainText("new heading");
  expect(await bodyOf(request, note.id)).not.toContain("x marks");
  await page.keyboard.press("Enter");
  await expect.poll(() => bodyOf(request, note.id)).toContain("x marks");
});

test("note lines: Undo right after typing in the note takes the line out and keeps the typing", async ({ page, request }) => {
  const title = `Typing ${Date.now()}`;
  const note = await make(request, title, "start\n");
  await page.goto(`/#/notes/${note.id}`);
  const editor = page.locator(".ProseMirror");
  await expect(editor).toContainText("start");
  await page.keyboard.press("Control+k");
  await page.getByPlaceholder(/^Search, or do/).fill(`>${title}: undo me`);
  await page.getByRole("option", { name: /Add a line to a note/ }).click();
  await expect(where(page)).toContainText(title);
  await page.keyboard.press("Enter");
  await expect(editor).toContainText("undo me");
  await editor.getByText("start").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" and typed after");
  await page.locator("[data-sonner-toast]").getByRole("button", { name: "Undo", exact: true }).click(); // not saved yet
  await expect(page.getByText("Line taken out again")).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => bodyOf(request, note.id)).toContain("typed after");
  expect(await bodyOf(request, note.id)).not.toContain("undo me");
  await expect(editor).not.toContainText("undo me");
});

test("notes: Overwrite with mine keeps the other window's text in History", async ({ page, context, request }) => {
  const title = `Two windows ${Date.now()}`;
  const note = await make(request, title, "start\n");
  const other = await context.newPage();
  await page.goto(`/#/notes/${note.id}`);
  await expect(page.locator(".ProseMirror")).toContainText("start");
  // this window does not hear of the other one's save
  await page.route(`**/api/notes/${note.id}`, (route) => (route.request().method() === "GET" ? route.abort() : route.continue()));
  await other.goto(`/#/notes/${note.id}`);
  await other.locator(".ProseMirror").click();
  await other.keyboard.press("End");
  await other.keyboard.type(" words of the other window");
  await expect.poll(() => bodyOf(request, note.id)).toContain("other window");
  await page.locator(".ProseMirror").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" mine");
  await page.getByRole("button", { name: "Overwrite with mine" }).click();
  await expect.poll(() => bodyOf(request, note.id)).toContain("start mine");
  const versions = (await (await request.get(`/api/notes/${note.id}/versions`)).json()) as { body: string; reason: string }[];
  expect(versions.find((v) => v.reason === "before overwrite")?.body).toContain("words of the other window");
  await other.close();
});

test("note lines: a key belongs to one sent line, not to its words, and nothing of it is stored", async ({ page, request }) => {
  const title = `Again ${Date.now()}`;
  const note = await make(request, title, "start\n");
  let lose = true;
  await page.route("**/api/note-lines", async (route) => {
    if (!lose) return route.continue();
    lose = false;
    await route.fetch(); // it arrives
    await wait(600);
    await route.abort(); // the answer does not
  });
  await page.goto("/");
  await capture(page, `>${title}: same words`);
  await expect(where(page)).toContainText(title);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape"); // closed before the failure is known
  await closed(page);
  await expect(page.getByText(`It may have been added: “>${title}: same words”`)).toBeVisible();
  // typed anew, the same words are a new line
  await capture(page, `>${title}: same words`);
  await expect(where(page)).toContainText(title);
  await page.keyboard.press("Enter");
  await expect.poll(async () => count(await bodyOf(request, note.id), "same words")).toBe(2);
  await closed(page);
  // the waiting one, opened from its message and sent again, is not written a third time
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await expect(page.getByLabel("Capture text")).toHaveValue(`>${title}: same words`);
  await expect(where(page)).toContainText(title);
  await page.keyboard.press("Enter");
  await expect(page.getByText("It was added after all")).toBeVisible();
  expect(count(await bodyOf(request, note.id), "same words")).toBe(2);
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
  expect(stored).not.toContain("same words");
  expect(stored).not.toContain("line-keys");
});

test("note lines: a key pressed just before Undo is saved", async ({ page, request }) => {
  const title = `Quick undo ${Date.now()}`;
  const note = await make(request, title, "start\n");
  await page.goto(`/#/notes/${note.id}`);
  const editor = page.locator(".ProseMirror");
  await expect(editor).toContainText("start");
  await page.keyboard.press("Control+k");
  await page.getByPlaceholder(/^Search, or do/).fill(`>${title}: take me back`);
  await page.getByRole("option", { name: /Add a line to a note/ }).click();
  await expect(where(page)).toContainText(title);
  await page.keyboard.press("Enter");
  await expect(editor).toContainText("take me back");
  await editor.getByText("start").click();
  await page.keyboard.press("End");
  const undo = page.locator("[data-sonner-toast]").getByRole("button", { name: "Undo", exact: true });
  await expect(undo).toBeVisible();
  // the typing and the click in the same instant
  await undo.evaluate((button: HTMLElement) => {
    document.execCommand("insertText", false, " last words");
    button.click();
  });
  await expect(page.getByText("Line taken out again")).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => bodyOf(request, note.id)).toContain("start last words");
  expect(await bodyOf(request, note.id)).not.toContain("take me back");
  await expect(editor).toContainText("start last words");
  await expect(page.getByText("changed somewhere else")).toHaveCount(0);
});
