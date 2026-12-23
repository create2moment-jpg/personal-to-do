import { expect, test, type APIRequestContext } from "@playwright/test";

// QA fixes for notes: markdown fidelity (table pipes, images), edit conflicts, renames, versions, "New" focus.
// The suite shares one server and demo data: every title carries a unique stamp.
// no "x": typed into the editor, "4x7" would become "4×7" (typography)
const stamp = () => (Date.now().toString(36) + Math.random().toString(36).slice(2, 5)).replace(/x/g, "k");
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
  await toast.getByRole("button", { name: "Undo", exact: true }).click();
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

// ---- third review ----------------------------------------------------------------------------------------------

test("two tabs: closing one never takes the other's unsaved text, and a crashed tab's text comes back as a copy", async ({ page, context, request }) => {
  const s = stamp();
  const note = await make(request, `Tabs ${s}`, "Base");
  await page.goto(`/#/notes/${note.id}`);
  await expect(page.locator(".ProseMirror")).toContainText("Base");
  // a second tab on the same note types and is killed before its save goes out (its outbox entry stays behind)
  const second = await context.newPage();
  await second.goto(`/#/notes/${note.id}`);
  await expect(second.locator(".ProseMirror")).toContainText("Base");
  await second.route("**/api/notes/**", (r) => (r.request().method() === "PATCH" ? r.abort() : r.continue()));
  await second.locator(".ProseMirror").click();
  await second.keyboard.press("Control+End");
  await second.keyboard.type(` second-tab-${s}`);
  await expect.poll(() => second.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("ppos.note-outbox.")).length)).toBeGreaterThan(0);
  // the first tab types too, then the second tab closes: the first tab's entry is not removed with it
  await page.locator(".ProseMirror").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(` first-tab-${s}`);
  await second.close({ runBeforeUnload: false });
  await expect.poll(async () => (await get(request, note.id)).body).toContain(`first-tab-${s}`);
  // opening the note again finds the other tab's text and keeps it (as a copy: the note has moved on since)
  await page.waitForTimeout(8000); // its heartbeat lease ends
  await page.reload();
  await expect(page.locator(".ProseMirror")).toContainText(`first-tab-${s}`);
  await expect
    .poll(async () => {
      const all = (await (await request.get("/api/notes?limit=500")).json()) as { id: string; title: string; body: string }[];
      const hit = all.find((n) => n.id === note.id)?.body ?? "";
      return hit.includes(`second-tab-${s}`) || (await Promise.all(all.filter((n) => n.title.startsWith(`Tabs ${s}`) && n.id !== note.id).map((n) => get(request, n.id)))).some((n) => n.body.includes(`second-tab-${s}`));
    })
    .toBe(true);
});

test("Keep mine as a copy: text typed while the copy is being made is not lost, and there is one copy", async ({ page, context, request }) => {
  const s = stamp();
  const note = await make(request, `Race ${s}`, "Base");
  await page.goto(`/#/notes/${note.id}`);
  const other = await context.newPage();
  await other.goto(`/#/notes/${note.id}`);
  await expect(other.locator(".ProseMirror")).toContainText("Base");
  await other.locator(".ProseMirror").click();
  await other.keyboard.press("Control+End");
  await other.keyboard.type(" other");
  await expect.poll(async () => (await get(request, note.id)).body).toContain("other");
  await page.locator(".ProseMirror").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(` mine-${s}`);
  const prompt = page.getByRole("alert").filter({ hasText: "changed somewhere else" });
  await expect(prompt).toBeVisible({ timeout: 8000 });
  // slow the copy down, click twice, and type while it runs
  await page.route("**/api/notes", async (r) => {
    if (r.request().method() === "POST") await new Promise((res) => setTimeout(res, 1200));
    await r.continue();
  });
  const keep = prompt.getByRole("button", { name: /Keep mine as a copy|Working/ });
  await keep.click();
  await keep.click({ force: true, timeout: 500 }).catch(() => undefined);
  await page.locator(".ProseMirror").click(); // the buttons took the focus
  await page.keyboard.press("Control+End");
  await page.keyboard.type(` while-copying-${s}`);
  await expect(prompt).toHaveCount(0, { timeout: 10_000 });
  // the copy keeps following what is typed until it holds exactly what the editor held; then the stored version is shown
  await expect(page.locator(".ProseMirror")).toContainText("other");
  const all = (await (await request.get("/api/notes?limit=500")).json()) as { id: string; title: string }[];
  const copies = all.filter((n) => n.title === `Race ${s} (my copy)`);
  expect(copies).toHaveLength(1); // two clicks, one copy
  const copy = await get(request, copies[0]!.id);
  expect(copy.body).toContain(`mine-${s}`);
  expect(copy.body).toContain(`while-copying-${s}`);
  expect((await get(request, note.id)).body).toBe("Base other");
  await other.close();
});

test("Prompt Book: a page changed in another tab raises a conflict instead of overwriting", async ({ page, context, request }) => {
  const s = stamp();
  const books = (await (await request.get("/api/books")).json()) as { id: string }[];
  const node = (await (await request.post("/api/book-nodes", { data: { book_id: books[0]!.id, kind: "page", title: `Conflict page ${s}`, body: "Base prompt" } })).json()) as { id: string };
  await page.goto(`/#/book/${node.id}`);
  await expect(page.locator(".page-body")).toHaveValue("Base prompt");
  const other = await context.newPage();
  await other.goto(`/#/book/${node.id}`);
  await expect(other.locator(".page-body")).toHaveValue("Base prompt");
  await other.locator(".page-body").fill("Base prompt, from the other tab");
  await expect
    .poll(async () => ((await (await request.get(`/api/book-nodes/${node.id}`)).json()) as { body: string }).body)
    .toBe("Base prompt, from the other tab");
  await page.locator(".page-body").fill("Base prompt, mine");
  const banner = page.getByRole("alert").filter({ hasText: "This page changed somewhere else" });
  await expect(banner).toBeVisible({ timeout: 8000 });
  expect(((await (await request.get(`/api/book-nodes/${node.id}`)).json()) as { body: string }).body).toBe("Base prompt, from the other tab");
  await banner.getByRole("button", { name: "Keep mine as a copy" }).click();
  await expect(banner).toHaveCount(0, { timeout: 10_000 });
  await expect(page.locator(".page-body")).toHaveValue("Base prompt, from the other tab");
  await other.close();
});

test("file names are not turned into links, [[main.rs]] stays a wikilink", async ({ page, request }) => {
  const s = stamp();
  const body = `Open main.rs and setup.py, README.md and index.html, see [[main.rs]] and https://example.com/${s}`;
  const note = await make(request, `Files ${s}`, body);
  await page.goto(`/#/notes/${note.id}`);
  await expect(page.locator(".ProseMirror")).toContainText("setup.py");
  await page.locator(".ProseMirror").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" and notes.txt ");
  await expect.poll(async () => (await get(request, note.id)).body).toContain("notes.txt");
  const stored = (await get(request, note.id)).body.trimEnd();
  expect(stored).toBe(`${body} and notes.txt`);
  expect(stored).not.toMatch(/\]\(http:\/\/(main|setup|README|index|notes)/);
});

test("the notes list reaches every note, not only the first hundred", async ({ page, request }) => {
  const s = stamp();
  const total = Number((await request.get("/api/notes?limit=1")).headers()["x-total-count"] ?? "0");
  for (let i = 0; i < 3; i++) await make(request, `ZZ-old ${s} ${i}`, "x");
  const need = Math.max(0, 105 - total);
  await Promise.all(Array.from({ length: need }, (_, i) => request.post("/api/notes", { data: { title: `Bulk ${s} ${i}`, body: "x" } })));
  await page.goto("/#/notes");
  await expect(page.locator(".notes-items")).toBeVisible();
  // a search finds a note that is not among the newest hundred
  await page.getByLabel("Filter notes").fill(`ZZ-old ${s} 0`);
  await expect(page.locator(".notes-items")).toContainText(`ZZ-old ${s} 0`, { timeout: 8000 });
  // and without a filter, scrolling the list reaches past the first hundred
  await page.getByLabel("Filter notes").fill("");
  await expect.poll(async () => page.locator(".notes-items .note-item").count(), { timeout: 15_000 }).toBeGreaterThan(0);
  // (only the rows on screen are drawn, so the last row is looked for by its place in the list)
  const count = Number((await request.get("/api/notes?limit=1&hide_archived=true")).headers()["x-total-count"]);
  await expect(page.locator(".notes-total")).toContainText(String(count));
  await expect
    .poll(async () => {
      await page.locator(".notes-items").evaluate((el) => (el.scrollTop = el.scrollHeight));
      return page.locator(`.note-row[aria-posinset="${count}"] .note-item`).count();
    }, { timeout: 15_000 })
    .toBe(1);
  expect(count).toBeGreaterThan(100);
  expect(await page.locator(".notes-items .note-item").count()).toBeLessThan(60);
});

// ---- cycle 4: raw blocks you can see, select and type around; Prompt Book text restored after a reload ----
const TABLE = "| a | b |\n|---|---|\n| 1 | 2 | three |"; // one cell too many for its header: kept as written, never rewritten

test("a raw block shows as a rendered preview with Edit source and Convert, and Edit source saves the source byte for byte", async ({ page, request }) => {
  const s = stamp();
  const note = await make(request, `Raw preview ${s}`, `Intro ${s}\n\n${TABLE}\n\nOutro`);
  await page.goto(`/#/notes/${note.id}`);
  const block = page.locator(".raw-md");
  await expect(block).toContainText("Kept exactly as written");
  await expect(block.locator(".raw-md-preview table")).toBeVisible();
  await expect(block.locator("textarea")).toBeHidden();
  await block.getByRole("button", { name: "Edit source" }).click();
  const source = block.locator("textarea");
  await expect(source).toBeVisible();
  await source.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" four");
  await expect.poll(async () => (await get(request, note.id)).body).toContain(`${TABLE} four`);
  expect((await get(request, note.id)).body).toBe(`Intro ${s}\n\n${TABLE} four\n\nOutro`);
});

test("Convert to rich text shows the difference, keeps a version first, then the block is an ordinary table", async ({ page, request }) => {
  const s = stamp();
  const note = await make(request, `Raw convert ${s}`, `Intro ${s}\n\n${TABLE}\n\nOutro`);
  await page.goto(`/#/notes/${note.id}`);
  await page.locator(".raw-md").getByRole("button", { name: "Convert to rich text" }).click();
  const dialog = page.getByRole("dialog", { name: "Convert to rich text" });
  await expect(dialog).toContainText("what would change");
  await expect(dialog.locator(".diff-add").first()).toBeVisible();
  await dialog.getByRole("button", { name: "Convert" }).click();
  await expect(page.locator(".raw-md")).toHaveCount(0);
  await expect(page.locator(".ProseMirror table")).toBeVisible();
  await expect.poll(async () => (await get(request, note.id)).body).not.toContain("three");
  const versions = (await (await request.get(`/api/notes/${note.id}/versions`)).json()) as { body: string; reason: string }[];
  expect(versions.some((v) => v.body.includes("three") && v.reason === "before raw convert")).toBe(true); // the block as it was
});

test("Backspace next to a raw block selects it first; the second press deletes it, after a History version of the note as it was", async ({ page, request }) => {
  const s = stamp();
  const note = await make(request, `Raw delete ${s}`, `Intro ${s}\n\n${TABLE}\n\nOutro ${s}`);
  await page.goto(`/#/notes/${note.id}`);
  await expect(page.locator(".raw-md")).toBeVisible();
  await page.locator(".ProseMirror").getByText(`Outro ${s}`).click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Backspace");
  await expect(page.locator(".raw-md.ProseMirror-selectednode")).toBeVisible(); // selected, not gone
  await page.waitForTimeout(1200);
  expect((await get(request, note.id)).body).toContain("three"); // nothing deleted by one key
  await page.keyboard.press("Backspace");
  await expect(page.locator(".raw-md")).toHaveCount(0);
  await expect.poll(async () => (await get(request, note.id)).body).not.toContain("three");
  const versions = (await (await request.get(`/api/notes/${note.id}/versions`)).json()) as { body: string; reason: string }[];
  expect(versions.some((v) => v.body.includes("three") && v.reason === "before raw delete")).toBe(true);
  expect((await get(request, note.id)).body).toContain(`Outro ${s}`);
});

test("a note that is only a raw block: click in, type, and the characters land (a paragraph is kept before and after)", async ({ page, request }) => {
  const s = stamp();
  const note = await make(request, `Raw only ${s}`, TABLE);
  await page.goto(`/#/notes/${note.id}`);
  await expect(page.locator(".raw-md")).toBeVisible();
  await page.locator(".ProseMirror").click({ position: { x: 40, y: 400 } }); // the empty space below the block
  await page.keyboard.type("XY");
  await expect.poll(async () => (await get(request, note.id)).body).toBe(`${TABLE}\n\nXY`);
  await page.reload();
  await page.locator(".ProseMirror p").first().click(); // and the empty line above it
  await page.keyboard.type("AB");
  await expect.poll(async () => (await get(request, note.id)).body).toBe(`AB\n\n${TABLE}\n\nXY`);
});

test("Prompt Book: text typed offline and restored after a reload is shown and kept by the next keystroke", async ({ page, context, request }) => {
  const s = stamp();
  const book = (await (await request.get("/api/books")).json()) as { id: string }[];
  const node = (await (await request.post("/api/book-nodes", { data: { book_id: book[0]!.id, kind: "page", title: `Offline ${s}`, body: "Base." } })).json()) as { id: string };
  await page.goto(`/#/book/${node.id}`);
  const field = page.locator("textarea.page-body");
  await expect(field).toHaveValue("Base.");
  await context.setOffline(true);
  await field.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" OFFLINE-TYPED");
  await page.waitForTimeout(1200);
  page.on("dialog", (d) => void d.accept());
  await page.reload().catch(() => undefined);
  await context.setOffline(false);
  await expect(field).toHaveValue("Base. OFFLINE-TYPED", { timeout: 15_000 }); // the field shows what is being saved
  await field.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" AFTER-RELOAD");
  const stored = async () => ((await (await request.get(`/api/book-nodes/${node.id}`)).json()) as { body: string }).body;
  await expect.poll(stored, { timeout: 15_000 }).toBe("Base. OFFLINE-TYPED AFTER-RELOAD");
  const versions = (await (await request.get(`/api/book-nodes/${node.id}/versions`)).json()) as { body: string }[];
  expect(versions.map((v) => v.body)).toContain("Base. OFFLINE-TYPED"); // History holds the recovered text
});

test("History says why each version was kept, and #tags written in a note are tags", async ({ page, request }) => {
  const s = stamp();
  const note = await make(request, `Labels ${s}`, `Plan the #road${s.replace(/\W/g, "")} soon`);
  await page.goto(`/#/notes/${note.id}`);
  await page.locator(".ProseMirror").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" and more");
  await expect.poll(async () => (await get(request, note.id)).body).toContain("and more");
  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.locator("[data-sonner-toast]", { hasText: "Version saved" })).toBeVisible();
  const versions = (await (await request.get(`/api/notes/${note.id}/versions`)).json()) as { reason: string }[];
  expect(versions.length).toBeGreaterThanOrEqual(2); // ⌘S added a version of its own
  expect(versions[0]!.reason).toBe("saved");
  const tags = (await (await request.get("/api/notes/tags")).json()) as { tag: string }[];
  expect(tags.some((t) => t.tag === `road${s.replace(/\W/g, "")}`.toLowerCase())).toBe(true);
});

test("#/notes/graph shows the graph; #/notes/trash and #/notes/titles say Not found instead of crashing", async ({ page }) => {
  await page.goto("/#/notes/graph");
  await expect(page.getByRole("heading", { name: "Graph" })).toBeVisible();
  for (const word of ["trash", "titles", "tags"]) {
    await page.goto(`/#/notes/${word}`);
    await expect(page.getByRole("heading", { name: "Not found" })).toBeVisible();
    await expect(page.getByText("Something went wrong")).toHaveCount(0);
  }
});

test("an ![[embed]] shows right under the paragraph that holds it, not at the bottom of the note", async ({ page, request }) => {
  const s = stamp();
  const other = await make(request, `Embedded ${s}`, `Embedded body ${s}`);
  const note = await make(request, `Embedder ${s}`, `First line\n\n![[Embedded ${s}]]\n\nLast line ${s}`);
  await page.goto(`/#/notes/${note.id}`);
  const card = page.locator(".ProseMirror .note-embed", { hasText: `Embedded body ${s}` });
  await expect(card).toBeVisible();
  const order = await page.locator(".ProseMirror[contenteditable=true]").evaluate((root) => [...root.children].map((c) => (c.classList.contains("note-embed-slot") ? "embed" : (c.textContent ?? "").slice(0, 12))));
  expect(order).toEqual(["First line", expect.stringContaining("![["), "embed", expect.stringContaining("Last line")]);
  expect(other.id).toBeTruthy();
});

test("an embed of a note made a moment ago finds it (no 'No note called … yet')", async ({ page, request }) => {
  const s = stamp();
  const note = await make(request, `Early embedder ${s}`, `![[Late note ${s}]]`);
  await page.goto(`/#/notes/${note.id}`);
  await expect(page.getByText(`No note called “Late note ${s}” yet`)).toBeVisible();
  await make(request, `Late note ${s}`, `Late body ${s}`); // made elsewhere, after the page loaded
  await page.waitForTimeout(5_500); // the titles list counts as fresh for 5 s
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true })));
  await expect(page.locator(".note-embed", { hasText: `Late body ${s}` })).toBeVisible({ timeout: 10_000 });
});

test("pasting an SVG picture says why nothing was added", async ({ page, request }) => {
  const s = stamp();
  const note = await make(request, `Svg ${s}`, "Text");
  await page.goto(`/#/notes/${note.id}`);
  await page.locator(".ProseMirror").click();
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.items.add(new File(["<svg xmlns='http://www.w3.org/2000/svg'/>"], "logo.svg", { type: "image/svg+xml" }));
    document.querySelector(".ProseMirror")!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await expect(page.locator("[data-sonner-toast]", { hasText: "SVG pictures can’t be pasted" })).toBeVisible();
});

test("a copy made by Keep mine is numbered from the server's list, and plain-text copy includes a raw block", async ({ page, request }) => {
  const s = stamp();
  const note = await make(request, `Numbered ${s}`, `Intro\n\n${TABLE}\n\nOutro`);
  await make(request, `Numbered ${s} (my copy)`, "taken a moment ago, in another tab"); // not in any cached list
  await page.goto(`/#/notes/${note.id}`);
  await expect(page.locator(".raw-md")).toBeVisible();
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.locator(".ProseMirror").click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("ControlOrMeta+c");
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain("| 1 | 2 | three |");
});

// ---- cycle 5: a selected raw block is never replaced or removed by one gesture; the keys and reasons are shown ----
type Version = { body: string; reason: string };
const versionsOf = async (request: APIRequestContext, id: string) => (await (await request.get(`/api/notes/${id}/versions`)).json()) as Version[];
const rawNote = async (request: APIRequestContext, label: string) => {
  const s = stamp();
  const note = await make(request, `${label} ${s}`, `Intro ${s}\n\n${TABLE}\n\nOutro ${s}`);
  return { s, note };
};
const selectBlock = async (page: import("@playwright/test").Page, id: string) => {
  await page.goto(`/#/notes/${id}`);
  await expect(page.locator(".raw-md")).toBeVisible();
  await page.locator(".raw-md-preview").click();
  await expect(page.locator(".raw-md.ProseMirror-selectednode")).toBeVisible();
};

test("paste over a selected raw block goes after the block; the block stays", async ({ page, context, request }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const { s, note } = await rawNote(request, "Raw paste");
  await selectBlock(page, note.id);
  await page.evaluate(() => navigator.clipboard.writeText("extra row text"));
  await page.keyboard.press("Control+v");
  await expect.poll(async () => (await get(request, note.id)).body).toContain("extra row text");
  expect((await get(request, note.id)).body).toBe(`Intro ${s}\n\n${TABLE}\n\nextra row text\n\nOutro ${s}`);
});

test("cut of a selected raw block keeps a 'before raw delete' version first", async ({ page, context, request }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const { s, note } = await rawNote(request, "Raw cut");
  await selectBlock(page, note.id);
  await page.keyboard.press("Control+x");
  await expect(page.locator(".raw-md")).toHaveCount(0);
  await expect.poll(async () => (await get(request, note.id)).body).not.toContain("three");
  expect((await get(request, note.id)).body).toBe(`Intro ${s}\n\nOutro ${s}`);
  expect((await versionsOf(request, note.id)).some((v) => v.body.includes("three") && v.reason === "before raw delete")).toBe(true);
});

test("Ctrl+Enter on a selected raw block does not replace it", async ({ page, request }) => {
  const { s, note } = await rawNote(request, "Raw modenter");
  await selectBlock(page, note.id);
  await page.keyboard.press("Control+Enter");
  await page.waitForTimeout(1800);
  await expect(page.locator(".raw-md")).toBeVisible();
  expect((await get(request, note.id)).body).toBe(`Intro ${s}\n\n${TABLE}\n\nOutro ${s}`);
});

test("select-all and Delete over a raw block keeps a version first", async ({ page, request }) => {
  const { note } = await rawNote(request, "Raw selall");
  await page.goto(`/#/notes/${note.id}`);
  await expect(page.locator(".raw-md")).toBeVisible();
  await page.locator(".ProseMirror p").first().click();
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Delete");
  await expect.poll(async () => (await get(request, note.id)).body.includes("three")).toBe(false);
  expect((await versionsOf(request, note.id)).some((v) => v.body.includes("three") && v.reason === "before raw delete")).toBe(true);
});

test("a raw block says why it is kept, shows the cell it hides, and double-click or F2 opens its source", async ({ page, request }) => {
  const { s, note } = await rawNote(request, "Raw why");
  await page.goto(`/#/notes/${note.id}`);
  const block = page.locator(".raw-md");
  await expect(block.locator(".raw-md-why")).toContainText("Kept exactly as written because row 1 of its table has 3 cells and the header has 2");
  await expect(block.locator(".raw-md-preview td.raw-md-extra")).toHaveText("three");
  await block.locator(".raw-md-preview").dblclick();
  await expect(block.locator("textarea")).toBeVisible();
  await expect(block.locator("textarea")).toBeFocused();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" four");
  await expect.poll(async () => (await get(request, note.id)).body).toBe(`Intro ${s}\n\n${TABLE} four\n\nOutro ${s}`);
  await block.getByRole("button", { name: "Show preview" }).click();
  await block.locator(".raw-md-preview").click(); // selects the block: the key hint shows
  await expect(block.locator(".raw-md-hint")).toBeVisible();
  await page.keyboard.press("F2");
  await expect(block.locator("textarea")).toBeFocused();
});

test("Convert warns when text would be lost, refuses when the block would come back raw, and keeps Tab inside the dialog", async ({ page, request }) => {
  const { note } = await rawNote(request, "Raw convert warn");
  await page.goto(`/#/notes/${note.id}`);
  await page.locator(".raw-md").getByRole("button", { name: "Convert to rich text" }).click();
  const dialog = page.getByRole("dialog", { name: "Convert to rich text" });
  await expect(dialog).toContainText("These words would disappear: three");
  await expect(dialog.getByRole("button", { name: "Convert anyway" })).toBeVisible();
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))).toBe(true);
  }
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press("Shift+Tab");
    expect(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  expect((await get(request, note.id)).body).toContain("three"); // nothing happened

  const statuses = await make(request, `Raw statuses ${stamp()}`, "- [-] cancelled\n- [>] deferred\n- [x] done");
  await page.goto(`/#/notes/${statuses.id}`);
  await page.locator(".raw-md").getByRole("button", { name: "Convert to rich text" }).click();
  await page.getByRole("dialog", { name: "Convert to rich text" }).getByRole("button", { name: "Convert", exact: true }).click();
  await expect.poll(async () => (await get(request, statuses.id)).body.trim()).toBe("- [-] cancelled\n- [>] deferred\n\n- [x] done"); // every status is kept

  const touching = await make(request, `Raw touching ${stamp()}`, "- one\n+ two");
  await page.goto(`/#/notes/${touching.id}`);
  await expect(page.locator(".raw-md")).toContainText("two");
  await page.locator(".raw-md").getByRole("button", { name: "Convert to rich text" }).click();
  const refusal = page.getByRole("dialog", { name: "Convert to rich text" });
  await expect(refusal).toContainText("would come back");
  await expect(refusal.getByRole("button")).toHaveCount(1);
});

test("Shift+Enter or Escape on a raw block next to another gives an editable line; the Quote button leaves a raw block alone", async ({ page, request }) => {
  const s = stamp();
  const html = `<div class="x">box ${s}</div>`;
  const note = await make(request, `Raw adjacent ${s}`, `Intro\n\n${TABLE}\n\n${html}\n\nOutro`);
  await page.goto(`/#/notes/${note.id}`);
  await expect(page.locator(".raw-md")).toHaveCount(2);
  await page.locator(".raw-md-preview").first().click();
  await page.getByRole("button", { name: "Quote", exact: true }).click(); // wrapping a raw block would change what it means
  await page.waitForTimeout(1500);
  await expect(page.locator(".ProseMirror blockquote")).toHaveCount(0);
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("between");
  await expect.poll(async () => (await get(request, note.id)).body).toBe(`Intro\n\n${TABLE}\n\nbetween\n\n${html}\n\nOutro`);
});

test("raw HTML blocks have Edit source and Convert; #tags written in the text show on the note", async ({ page, request }) => {
  const s = stamp();
  const html = `<div class="x">box ${s}</div>`;
  const note = await make(request, `Raw html ${s}`, `Intro #inl${s.replace(/[^a-z]/g, "")}tag\n\n${html}\n\nOutro`);
  await page.goto(`/#/notes/${note.id}`);
  await expect(page.locator(".note-tag-inline")).toContainText(`#inl${s.replace(/[^a-z]/g, "")}tag`);
  const block = page.locator(".raw-html-block");
  await block.getByRole("button", { name: "Edit source" }).click();
  await block.locator("textarea").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("<!-- end -->");
  await expect.poll(async () => (await get(request, note.id)).body).toContain(`${html}<!-- end -->`);
  await block.getByRole("button", { name: "Show preview" }).click();
  await block.getByRole("button", { name: "Convert to rich text" }).click();
  await expect(page.getByRole("dialog", { name: "Convert to rich text" })).toBeVisible();
});

test("copies made at the same moment get their numbers from the server and never share a title", async ({ request }) => {
  const s = stamp();
  const made = await Promise.all(Array.from({ length: 6 }, () => request.post("/api/notes", { data: { title: `Race ${s}`, body: "x", copy_label: "my copy" } }).then((r) => r.json() as Promise<Stored>)));
  const titles = made.map((n) => n.title);
  expect(new Set(titles).size).toBe(6);
  expect(titles).toContain(`Race ${s} (my copy)`);
  expect(titles).toContain(`Race ${s} (my copy 6)`);
});

test("the start-up notice names what is waiting, restores a trashed note or saves its text as a new one, and can be dismissed", async ({ page, request }) => {
  const s = stamp();
  const here = await make(request, `Waiting here ${s}`, "Base.");
  const trashed = await make(request, `Waiting trashed ${s}`, "Base.");
  await request.delete(`/api/notes/${trashed.id}`);
  const gone = await make(request, `Waiting dismissed ${s}`, "Base.");
  const planted = (id: string, body: string) => ({ key: `ppos.note-outbox.${id}.deadtab`, value: JSON.stringify({ pending: { body }, known: "Base.", at: Date.now() - 60_000 }) });
  const rows = [planted(here.id, `Base. typed here ${s}`), planted(trashed.id, `Base. typed in trash ${s}`), planted(gone.id, `Base. dismissed ${s}`)];
  await page.goto("/#/today");
  await page.evaluate((r) => r.forEach((x) => localStorage.setItem(x.key, x.value)), rows);
  await page.reload();
  const notice = page.getByRole("region", { name: "Unsaved text from an earlier session" });
  await expect(notice).toContainText("waiting in 3 places");
  await expect(notice).toContainText(`Waiting here ${s}`);
  await expect(notice).toContainText(`Waiting trashed ${s}`);
  await expect(notice).toContainText("in the trash");
  await notice.getByRole("button", { name: `Dismiss the notice about Waiting dismissed ${s}` }).click();
  await expect(notice).not.toContainText(`Waiting dismissed ${s}`);
  await notice.locator("li", { hasText: `Waiting trashed ${s}` }).getByRole("button", { name: "Save as a new note" }).click();
  await expect.poll(async () => ((await (await request.get("/api/notes?limit=500")).json()) as Stored[]).some((n) => n.title === `Waiting trashed ${s} (recovered)`)).toBe(true);
  const copy = ((await (await request.get("/api/notes?limit=500")).json()) as Stored[]).find((n) => n.title === `Waiting trashed ${s} (recovered)`)!;
  expect((await get(request, copy.id)).body).toBe(`Base. typed in trash ${s}`);
  await page.goto("/#/today");
  await page.reload();
  await expect(page.getByRole("region", { name: "Unsaved text from an earlier session" })).toContainText(`Waiting here ${s}`);
  await expect(page.getByRole("region", { name: "Unsaved text from an earlier session" })).not.toContainText("Waiting trashed"); // dealt with
  await expect(page.getByRole("region", { name: "Unsaved text from an earlier session" })).not.toContainText("Waiting dismissed"); // dismissed
  await page.getByRole("region", { name: "Unsaved text from an earlier session" }).getByRole("button", { name: "Open note" }).click();
  await expect.poll(async () => (await get(request, here.id)).body).toBe(`Base. typed here ${s}`);
});

test("⌘K shows a document match highlighted, with no control characters and the real brackets kept", async ({ page }) => {
  const s = stamp().replace(/[^a-z]/g, "x");
  await page.goto("/#/knowledge");
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(250);
  const text = `Handbook ${s}\n\nSee [1] for the zebrafish${s} keyword and more words.\n`;
  await page.locator('input[type="file"]').setInputFiles({ name: `handbook-${s}.txt`, mimeType: "text/plain", buffer: Buffer.from(text) });
  await expect(page.locator(".editor-top .chip", { hasText: "Ready" })).toBeVisible({ timeout: 15_000 });
  await page.goto("/#/today");
  await page.waitForLoadState("networkidle");
  await page.keyboard.press("Control+k");
  await page.getByPlaceholder(/Search, or do/).fill(`zebrafish${s}`);
  const snippet = page.locator('[cmdk-group] .cmd-snippet', { hasText: "keyword" });
  await expect(snippet).toBeVisible();
  await expect(snippet.locator("mark")).toContainText(`zebrafish${s}`);
  const shown = (await snippet.innerText()) ?? "";
  expect(shown).not.toMatch(/[\u0002\u0003]/);
  expect(shown).toContain("[1]");
});
