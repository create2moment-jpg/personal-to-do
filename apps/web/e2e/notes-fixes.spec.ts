import { expect, test, type APIRequestContext } from "@playwright/test";

// QA fixes for notes: markdown fidelity (table pipes, images), edit conflicts, renames, versions, "New" focus.
// The suite shares one server and demo data: every title carries a unique stamp.
const stamp = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
type Stored = { id: string; title: string; body: string; version: number; rev: number };
const make = async (request: APIRequestContext, title: string, body: string) => (await (await request.post("/api/notes", { data: { title, body } })).json()) as Stored;
const get = async (request: APIRequestContext, id: string) => (await (await request.get(`/api/notes/${id}`)).json()) as Stored;

test("a pipe in a table cell survives an edit (escaped as \\|, aliased wikilinks too)", async ({ page, request }) => {
  const s = stamp();
  const body = `| x \\| y | [[Meeting ${s}\\|mtg]] |\n| --- | --- |\n| 1 | 2 |`;
  const note = await make(request, `Pipes ${s}`, body);
  await page.goto(`/#/notes/${note.id}`);
  const cells = page.locator(".ProseMirror td");
  await expect(cells.nth(0)).toContainText("1");
  await cells.nth(1).click();
  await page.keyboard.press("End");
  await page.keyboard.type("Z");
  await expect.poll(async () => (await get(request, note.id)).body).toContain("| 1 | 2Z |");
  const stored = (await get(request, note.id)).body;
  expect(stored).toContain("| x \\| y | [[Meeting " + s + "\\|mtg]] |");
  expect(stored).not.toContain("\\[\\[");
});

test("images stay in the note when it is edited", async ({ page, request }) => {
  const s = stamp();
  const note = await make(request, `Images ${s}`, `![shot ${s}](attachments/shot.png) and text <https://example.com>`);
  await page.goto(`/#/notes/${note.id}`);
  await expect(page.locator(".ProseMirror")).toContainText("and text");
  await page.locator(".ProseMirror").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" more");
  await expect.poll(async () => (await get(request, note.id)).body).toContain(" more");
  expect((await get(request, note.id)).body).toContain(`![shot ${s}](attachments/shot.png)`);
});

test("editing a note that changed elsewhere shows a conflict prompt and never overwrites silently", async ({ page, context, request }) => {
  const s = stamp();
  const note = await make(request, `Conflict ${s}`, "Base text");
  await page.goto(`/#/notes/${note.id}`);
  const other = await context.newPage();
  await other.goto(`/#/notes/${note.id}`);
  await expect(page.locator(".ProseMirror")).toContainText("Base text");
  await expect(other.locator(".ProseMirror")).toContainText("Base text");

  // the other tab saves first
  await other.locator(".ProseMirror").click();
  await other.keyboard.press("Control+End");
  await other.keyboard.type(" from-other-tab");
  await expect.poll(async () => (await get(request, note.id)).body).toContain("from-other-tab");

  // this tab still has the old revision: its save is refused, with a prompt
  await page.locator(".ProseMirror").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" from-this-tab");
  const prompt = page.getByRole("alert").filter({ hasText: "changed somewhere else" });
  await expect(prompt).toBeVisible({ timeout: 8000 });
  expect((await get(request, note.id)).body).toBe("Base text from-other-tab");

  // keep mine as a copy, then the stored version loads
  await prompt.getByRole("button", { name: "Keep mine as a copy" }).click();
  await expect(prompt).toHaveCount(0);
  await expect(page.locator(".ProseMirror")).toContainText("from-other-tab");
  await expect(page.locator(".ProseMirror")).not.toContainText("from-this-tab");
  const copies = (await (await request.get("/api/notes?limit=500")).json()) as { id: string; title: string }[];
  const copy = copies.find((n) => n.title === `Conflict ${s} (my copy)`);
  expect(copy).toBeTruthy();
  expect((await get(request, copy!.id)).body).toContain("from-this-tab");
  await other.close();
});

test("an open pane with nothing unsaved follows a change made elsewhere", async ({ page, request }) => {
  const s = stamp();
  const note = await make(request, `Follow ${s}`, "Before");
  await page.goto(`/#/notes/${note.id}`);
  await expect(page.locator(".ProseMirror")).toContainText("Before");
  await request.patch(`/api/notes/${note.id}`, { data: { body: "After the server change" } });
  await expect(page.locator(".ProseMirror")).toContainText("After the server change", { timeout: 20_000 }); // picked up by the periodic refresh
});

test("renaming while typing rewrites links once, from the original title to the final one", async ({ page, request }) => {
  const s = stamp();
  await make(request, `PlanX ${s}`, "the first plan");
  const planB = await make(request, `PlanX ${s} B`, "the second plan");
  const linker = await make(request, `Linker ${s}`, `One [[PlanX ${s}]] and two [[PlanX ${s} B]]`);
  await page.goto(`/#/notes/${planB.id}`);
  const title = page.locator(".doc-title");
  await expect(title).toHaveValue(`PlanX ${s} B`);
  await title.click();
  await page.keyboard.press("End");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace"); // "PlanX <s>": the other note's title, half way
  await page.waitForTimeout(1500); // a pause that used to commit this intermediate title
  expect((await get(request, linker.id)).body).toBe(`One [[PlanX ${s}]] and two [[PlanX ${s} B]]`);
  expect((await get(request, planB.id)).title).toBe(`PlanX ${s} B`);
  await page.keyboard.type(" C");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await get(request, linker.id)).body).toBe(`One [[PlanX ${s}]] and two [[PlanX ${s} C]]`);
  expect((await get(request, planB.id)).title).toBe(`PlanX ${s} C`);
});

test("⌘S really saves a version, even inside the two-minute window", async ({ page, request }) => {
  const s = stamp();
  const note = await make(request, `Versions ${s}`, `Original text ${s}`);
  await page.goto(`/#/notes/${note.id}`);
  await page.locator(".ProseMirror").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" plus a bit");
  await expect.poll(async () => (await get(request, note.id)).body).toContain("plus a bit");
  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.locator("[data-sonner-toast]", { hasText: "Version saved" })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Replaced.");
  await expect.poll(async () => (await get(request, note.id)).body).toBe("Replaced.");
  const versions = (await (await request.get(`/api/notes/${note.id}/versions`)).json()) as { body: string }[];
  expect(versions.some((v) => v.body === `Original text ${s} plus a bit`)).toBe(true); // what ⌘S saved is still there
  expect(versions.some((v) => v.body === "Replaced.")).toBe(true);
});

test("New puts the cursor in the title: typing names the note instead of re-pressing the button", async ({ page, request }) => {
  await page.goto("/#/notes");
  const s = stamp();
  await page.locator(".notes-sidebar .btn.primary").click();
  const title = page.locator(".doc-title");
  await expect(title).toBeFocused();
  await page.keyboard.type(`Hello first note ${s}`);
  await page.keyboard.press("Enter");
  await expect(title).toHaveValue(`Hello first note ${s}`);
  await expect.poll(async () => ((await (await request.get("/api/notes?limit=500")).json()) as { title: string }[]).filter((n) => n.title === `Hello first note ${s}`).length).toBe(1);
});

// ---------------------------------------------------------------- round 2

test("a code fence that contains ``` is written with a longer fence and survives an edit", async ({ page, request }) => {
  const s = stamp();
  const body = "How to fence code in a prompt:\n\n````md\n```js\nconsole.log('inner')\n```\n````\n\nDone.";
  const note = await make(request, `Fence ${s}`, body);
  await page.goto(`/#/notes/${note.id}`);
  await expect(page.locator(".ProseMirror pre")).toHaveCount(1);
  await page.locator(".ProseMirror p", { hasText: "Done." }).click();
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  await expect.poll(async () => (await get(request, note.id)).body).toBe(body + "!");
  await page.reload();
  await expect(page.locator(".ProseMirror pre")).toHaveCount(1); // still one block, "Done." is not inside it
  await expect(page.locator(".ProseMirror pre")).not.toContainText("Done.");
});

test("⌘S in a tab that has not caught up is refused, not an overwrite", async ({ page, context, request }) => {
  const s = stamp();
  const note = await make(request, `Stale save ${s}`, "Base line");
  await page.goto(`/#/notes/${note.id}`);
  await expect(page.locator(".ProseMirror")).toContainText("Base line");
  // this tab's periodic refresh keeps answering with the old note (a slow or busy server), so it cannot catch up by itself
  await page.route(`**/api/notes/${note.id}`, (route) => (route.request().method() === "GET" ? route.fulfill({ json: note }) : route.continue()));
  const other = await context.newPage();
  await other.goto(`/#/notes/${note.id}`);
  await other.locator(".ProseMirror").click();
  await other.keyboard.press("Control+End");
  await other.keyboard.type(" second-from-tab2");
  await expect.poll(async () => (await get(request, note.id)).body).toBe("Base line second-from-tab2");

  await page.locator(".ProseMirror").click();
  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.getByRole("alert").filter({ hasText: "changed somewhere else" })).toBeVisible();
  await page.keyboard.type(" after-save");
  expect((await get(request, note.id)).body).toBe("Base line second-from-tab2"); // nothing was overwritten
  await other.close();
});

test("a stale answer from the periodic refresh does not put old text back or raise a false conflict", async ({ page, request }) => {
  const s = stamp();
  const note = await make(request, `Slow get ${s}`, "Start.");
  await page.goto(`/#/notes/${note.id}`);
  await expect(page.locator(".ProseMirror")).toContainText("Start.");
  await page.route(`**/api/notes/${note.id}`, (route) => (route.request().method() === "GET" ? route.fulfill({ json: note }) : route.continue()));
  await page.locator(".ProseMirror").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" typed-here");
  await expect.poll(async () => (await get(request, note.id)).body).toBe("Start. typed-here");
  await page.waitForTimeout(9000); // a refresh answers with the older note meanwhile
  await expect(page.locator(".ProseMirror")).toContainText("Start. typed-here");
  await page.keyboard.type(" more");
  await expect.poll(async () => (await get(request, note.id)).body).toBe("Start. typed-here more");
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("headings 4 to 6 survive an edit", async ({ page, request }) => {
  const s = stamp();
  const note = await make(request, `Deep ${s}`, "# Top\n\n#### Deep heading\n\ntext");
  await page.goto(`/#/notes/${note.id}`);
  await expect(page.locator(".ProseMirror h4")).toHaveText("Deep heading");
  await page.locator(".ProseMirror p", { hasText: "text" }).click();
  await page.keyboard.press("End");
  await page.keyboard.type("Z");
  await expect.poll(async () => (await get(request, note.id)).body).toContain("textZ");
  expect((await get(request, note.id)).body).toBe("# Top\n\n#### Deep heading\n\ntextZ");
});

test("typing after a link does not extend the link", async ({ page, request }) => {
  const s = stamp();
  const note = await make(request, `Link end ${s}`, "Read [the guide](https://example.org/g)");
  await page.goto(`/#/notes/${note.id}`);
  await expect(page.locator(".ProseMirror a")).toHaveText("the guide");
  await page.locator(".ProseMirror").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" before Friday.");
  await expect.poll(async () => (await get(request, note.id)).body).toBe("Read [the guide](https://example.org/g) before Friday.");
});

test("display maths keeps its lines, % comments and leading - + #", async ({ page, request }) => {
  const s = stamp();
  const body = "Intro\n\n$$\na = b % comment\n+ c\n- d\n$$\n\nAfter.";
  const note = await make(request, `Maths ${s}`, body);
  await page.goto(`/#/notes/${note.id}`);
  await page.locator(".ProseMirror p", { hasText: "After." }).click();
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  await expect.poll(async () => (await get(request, note.id)).body).toBe(body + "!");
});

test("Shift+Enter lines that start with # or - stay text after a reload", async ({ page, request }) => {
  const s = stamp();
  const note = await make(request, `Breaks ${s}`, "Start");
  await page.goto(`/#/notes/${note.id}`);
  await page.locator(".ProseMirror").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("# not a heading");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("- not a list");
  await expect.poll(async () => (await get(request, note.id)).body).toBe("Start\n\\# not a heading\n\\- not a list");
  await page.reload();
  await expect(page.locator(".ProseMirror")).toContainText("# not a heading");
  await expect(page.locator(".ProseMirror h1")).toHaveCount(0);
  await expect(page.locator(".ProseMirror ul")).toHaveCount(0);
});

test("below 860px Notes is a list first, then a note with a Back button", async ({ page, request }) => {
  const s = stamp();
  const note = await make(request, `Phone ${s}`, "Body on a phone");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#/notes");
  await expect(page.locator(".notes-sidebar")).toBeVisible();
  await expect(page.locator(".doc-title")).toHaveCount(0);
  await page.locator(".note-item", { hasText: `Phone ${s}` }).click();
  await expect(page.locator(".doc-title")).toHaveValue(`Phone ${s}`);
  await expect(page.locator(".notes-sidebar")).toBeHidden();
  await page.getByRole("button", { name: "Back to the notes list" }).click();
  await expect(page.locator(".notes-sidebar")).toBeVisible();
  await expect(page.locator(".note-item", { hasText: `Phone ${s}` })).toBeVisible();
  expect(note.id).toBeTruthy();
});

test("below 860px Knowledge and the Prompt Book are list-then-detail too", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#/knowledge");
  await expect(page.locator(".knowledge-layout .notes-sidebar")).toBeVisible();
  await page.goto("/#/book");
  await expect(page.locator(".book-toc")).toBeVisible();
});

test("deleting a note goes to the trash: Undo and the Deleted notes list bring it back", async ({ page, request }) => {
  const s = stamp();
  const note = await make(request, `Trash ${s}`, "Keep me safe");
  await page.goto(`/#/notes/${note.id}`);
  await expect(page.locator(".ProseMirror")).toContainText("Keep me safe");
  await page.getByRole("button", { name: "Delete note" }).click(); // no confirmation: the toast undoes it
  const toast = page.locator("[data-sonner-toast]", { hasText: `Deleted “Trash ${s}”` });
  await expect(toast).toBeVisible();
  expect((await request.get(`/api/notes/${note.id}`)).status()).toBe(404);
  await toast.getByRole("button", { name: "Undo" }).click();
  await expect.poll(async () => (await request.get(`/api/notes/${note.id}`)).status()).toBe(200);
  await expect(page.locator(".ProseMirror")).toContainText("Keep me safe");

  // and from the Deleted notes list
  await page.getByRole("button", { name: "Delete note" }).click();
  await expect.poll(async () => (await request.get(`/api/notes/${note.id}`)).status()).toBe(404);
  await page.getByRole("button", { name: "Deleted notes" }).click();
  const sheet = page.getByRole("dialog", { name: "Deleted notes" });
  await sheet.locator(".trash-row", { hasText: `Trash ${s}` }).getByRole("button", { name: "Restore" }).click();
  await expect.poll(async () => (await request.get(`/api/notes/${note.id}`)).status()).toBe(200);
  expect((await get(request, note.id)).body).toBe("Keep me safe");
});

test("a note deleted in another tab while you type: say so, keep the text, offer Save as new note / Restore", async ({ page, request }) => {
  const s = stamp();
  const note = await make(request, `Gone ${s}`, "First line");
  await page.goto(`/#/notes/${note.id}`);
  await expect(page.locator(".ProseMirror")).toContainText("First line");
  await request.delete(`/api/notes/${note.id}`);
  await page.locator(".ProseMirror").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(` typed after the delete ${s}`);
  const banner = page.getByRole("alert").filter({ hasText: "This note was deleted elsewhere" });
  await expect(banner).toBeVisible({ timeout: 8000 });
  await expect(page.locator(".save-indicator")).toContainText("deleted elsewhere");

  // Restore: the note is back and the typed text is saved on top of it
  await banner.getByRole("button", { name: "Restore" }).click();
  await expect.poll(async () => (await get(request, note.id)).body).toBe(`First line typed after the delete ${s}`);
  await expect(banner).toHaveCount(0);

  // and "Save as new note" when it is gone again
  await request.delete(`/api/notes/${note.id}`);
  await page.keyboard.type(" and more");
  await expect(banner).toBeVisible({ timeout: 8000 });
  await banner.getByRole("button", { name: "Save as new note" }).click();
  await expect(page.locator("[data-sonner-toast]", { hasText: "Your text is kept as" })).toBeVisible();
  const all = (await (await request.get("/api/notes?limit=500")).json()) as { id: string; title: string }[];
  const copy = all.find((n) => n.title === `Gone ${s}`);
  expect(copy).toBeTruthy();
  expect((await get(request, copy!.id)).body).toContain("and more");
});

test("a picture pasted into a note is stored as a file and linked, not embedded as text", async ({ page, request }) => {
  const s = stamp();
  const note = await make(request, `Picture ${s}`, "Before");
  await page.goto(`/#/notes/${note.id}`);
  await page.locator(".ProseMirror").click();
  await page.keyboard.press("Control+End");
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  await page.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const file = new File([bytes], "shot.png", { type: "image/png" });
    const dt = new DataTransfer();
    dt.items.add(file);
    document.querySelector(".ProseMirror")!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  }, png.toString("base64"));
  await expect.poll(async () => (await get(request, note.id)).body).toMatch(/!\[shot\]\(\/api\/notes\/files\/[0-9a-f]{64}\.png\)/);
  expect((await get(request, note.id)).body.length).toBeLessThan(200); // not a data: URL
});
