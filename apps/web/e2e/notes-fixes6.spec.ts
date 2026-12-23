import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// The app's service worker would take over this page's requests, and page.route cannot see those: keep it out of these tests.
test.use({ serviceWorkers: "block" });

// QA cycle 6, notes and knowledge: a failed rescue or recovery copy never loses text, one recovery item per outbox
// entry, raw blocks never swallow or glue typed text, the Prompt Book numbers copies on the server and has a trash.
const stamp = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
type Stored = { id: string; title: string; body: string; rev: number; version: number };
type Node = Stored & { book_id: string };
const make = async (request: APIRequestContext, title: string, body: string) => (await (await request.post("/api/notes", { data: { title, body } })).json()) as Stored;
const get = async (request: APIRequestContext, id: string) => (await (await request.get(`/api/notes/${id}`)).json()) as Stored;
const books = async (request: APIRequestContext) => (await (await request.get("/api/books")).json()) as { id: string }[];
const makePage = async (request: APIRequestContext, title: string, body: string) =>
  (await (await request.post("/api/book-nodes", { data: { book_id: (await books(request))[0]!.id, kind: "page", title, body } })).json()) as Node;
const getPage = async (request: APIRequestContext, id: string) => (await (await request.get(`/api/book-nodes/${id}`)).json()) as Node;
const notesLike = async (request: APIRequestContext, q: string) => ((await (await request.get(`/api/notes?q=${encodeURIComponent(q)}&limit=500`)).json()) as Stored[]).filter((n) => n.title.includes(q));
const pagesLike = async (request: APIRequestContext, q: string) => {
  const tree = (await (await request.get(`/api/books/${(await books(request))[0]!.id}/tree`)).json()) as { nodes: { id: string; title: string }[] };
  return tree.nodes.filter((n) => n.title.includes(q));
};
const outboxHas = (page: Page, needle: string) => page.evaluate((n) => Object.entries(localStorage).some(([k, v]) => k.includes("note-outbox") && v.includes(n)), needle);
const TABLE = "| a | b |\n|---|---|\n| 1 | 2 | three |"; // one cell too many for its header: kept as written

test("M6-2: a note closed before its save, whose rescue copy cannot be made, keeps the text and retries until it is stored", async ({ page, request }) => {
  const s = stamp();
  const note = await make(request, `Rescue ${s}`, "Base note.");
  const other = await make(request, `Rescue other ${s}`, "Other.");
  await page.goto(`/#/notes/${note.id}`);
  await expect(page.locator(".ProseMirror")).toContainText("Base note.");
  let release: () => void = () => undefined;
  const held = new Promise<void>((r) => (release = r));
  let refused = 0;
  await page.route(/\/api\/notes(\/|\?|$)/, async (route) => {
    const r = route.request();
    if (r.method() === "PATCH" && r.url().includes(note.id)) {
      await held;
      return route.continue();
    }
    if (r.method() === "POST" && /\/api\/notes(\?|$)/.test(r.url()) && refused < 2) {
      refused++;
      return route.abort("failed");
    }
    return route.continue();
  });
  await page.locator(".ProseMirror").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" TYPED-RESCUE");
  await page.waitForTimeout(900); // the (held) save has started
  await page.goto(`/#/notes/${other.id}`);
  await expect(page.locator(".ProseMirror")).toContainText("Other.");
  await request.patch(`/api/notes/${note.id}`, { data: { body: "Base note. CHANGED-ELSEWHERE", base_rev: note.rev } });
  release(); // the held save is refused (409); the rescue copy fails twice
  await expect(page.locator("[data-sonner-toast]", { hasText: "Couldn’t save your text" })).toBeVisible({ timeout: 10_000 });
  expect(await outboxHas(page, "TYPED-RESCUE")).toBe(true); // nothing was discarded
  // and it is stored once the network lets it through
  await expect.poll(async () => (await notesLike(request, `Rescue ${s} (unsaved copy)`)).length, { timeout: 20_000 }).toBe(1);
  const copy = (await notesLike(request, `Rescue ${s} (unsaved copy)`))[0]!;
  expect((await get(request, copy.id)).body).toBe("Base note. TYPED-RESCUE");
  await expect.poll(() => outboxHas(page, "TYPED-RESCUE"), { timeout: 5000 }).toBe(false);
});

test("M6-2: the same for a Prompt Book page", async ({ page, request }) => {
  const s = stamp();
  const pg = await makePage(request, `Rescue page ${s}`, "Base page.");
  const other = await makePage(request, `Rescue other page ${s}`, "Other.");
  await page.goto(`/#/book/${pg.id}`);
  const field = page.locator("textarea.page-body");
  await expect(field).toHaveValue("Base page.");
  let release: () => void = () => undefined;
  const held = new Promise<void>((r) => (release = r));
  let refused = 0;
  await page.route(/\/api\/book-nodes/, async (route) => {
    const r = route.request();
    if (r.method() === "PATCH" && r.url().includes(pg.id)) {
      await held;
      return route.continue();
    }
    if (r.method() === "POST" && /book-nodes$/.test(r.url()) && refused < 2) {
      refused++;
      return route.abort("failed");
    }
    return route.continue();
  });
  await field.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" TYPED-PAGE");
  await page.waitForTimeout(900);
  await page.goto(`/#/book/${other.id}`);
  await expect(page.locator("textarea.page-body")).toHaveValue("Other.");
  await request.patch(`/api/book-nodes/${pg.id}`, { data: { body: "Base page. CHANGED-ELSEWHERE", base_rev: pg.rev } });
  release();
  await expect(page.locator("[data-sonner-toast]", { hasText: "Couldn’t save your text" })).toBeVisible({ timeout: 10_000 });
  expect(await outboxHas(page, "TYPED-PAGE")).toBe(true);
  await expect.poll(async () => (await pagesLike(request, `Rescue page ${s} (unsaved copy)`)).length, { timeout: 20_000 }).toBe(1);
  const copy = (await pagesLike(request, `Rescue page ${s} (unsaved copy)`))[0]!;
  expect((await getPage(request, copy.id)).body).toBe("Base page. TYPED-PAGE");
});

test("a recovery copy that fails is retried and the note says so instead of Saved; the panel's Open runs the recovery again", async ({ page, request }) => {
  const s = stamp();
  const note = await make(request, `Recover copy ${s}`, "Base.");
  await page.goto("/#/today");
  await page.evaluate(
    ([id, at]) => localStorage.setItem(`ppos.note-outbox.${id}.deadtab`, JSON.stringify({ pending: { body: "Base. MINE-RECOVER" }, known: "Base.", at })),
    [note.id, Date.now() - 60_000] as const,
  );
  await request.patch(`/api/notes/${note.id}`, { data: { body: "Base. OTHER-TAB", base_rev: note.rev } }); // so the entry cannot simply be put back
  let blocked = true;
  await page.route(/\/api\/notes(\?|$)/, (route) => (route.request().method() === "POST" && blocked ? route.abort("internetdisconnected") : route.continue()));
  await page.goto(`/#/notes/${note.id}`);
  await expect(page.locator(".ProseMirror")).toContainText("OTHER-TAB");
  await expect(page.locator(".save-indicator")).not.toContainText(/^Saved/, { timeout: 8000 }); // never "Saved" while the text sits only in this browser
  await expect(page.locator(".save-indicator")).toContainText("earlier text is waiting");
  await expect(page.getByRole("alert").filter({ hasText: "not saved on the server yet" })).toBeVisible();
  expect(await outboxHas(page, "MINE-RECOVER")).toBe(true);
  blocked = false;
  await page.getByRole("button", { name: "Retry now" }).click();
  await expect.poll(async () => (await notesLike(request, `Recover copy ${s} (unsaved copy)`)).length, { timeout: 10_000 }).toBe(1);
  await expect(page.locator(".save-indicator")).toContainText("Saved");
  await expect.poll(() => outboxHas(page, "MINE-RECOVER")).toBe(false);
});

test("the recovery panel's Open on a note that is already open looks for its waiting text again", async ({ page, request }) => {
  const s = stamp();
  const note = await make(request, `Open again ${s}`, "Base.");
  await page.goto(`/#/notes/${note.id}`);
  await expect(page.locator(".ProseMirror")).toContainText("Base.");
  await page.evaluate(
    ([id, at]) => {
      localStorage.setItem(`ppos.note-outbox.${id}.deadtab`, JSON.stringify({ pending: { body: "Base. LEFT-BEHIND" }, known: "Base.", at }));
    },
    [note.id, Date.now() - 60_000] as const,
  );
  await page.goto("/#/today");
  await page.reload();
  const notice = page.getByRole("region", { name: "Unsaved text from an earlier session" });
  await expect(notice).toContainText(`Open again ${s}`);
  await page.goto(`/#/notes/${note.id}`); // the note opens and recovers by itself on mount
  await expect.poll(async () => (await get(request, note.id)).body, { timeout: 10_000 }).toBe("Base. LEFT-BEHIND");
  // plant another entry while the note is open, then press Open on the panel's row
  await expect(page.locator(".save-indicator")).toContainText("Saved");
  await page.evaluate(
    ([id, at]) => localStorage.setItem(`ppos.note-outbox.${id}.deadtab2`, JSON.stringify({ pending: { body: "Base. LEFT-BEHIND AND MORE" }, known: "Base. LEFT-BEHIND", at })),
    [note.id, Date.now() - 60_000] as const,
  );
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("ppos:recover", { detail: { scope: location.hash.split("/").pop() } })));
  await expect.poll(async () => (await get(request, note.id)).body, { timeout: 10_000 }).toBe("Base. LEFT-BEHIND AND MORE");
});

test("M6-3: a note typed in two tabs keeps both texts when the panel saves it as a new note; rows go away; a deleted Prompt Book page can be recovered", async ({ page, request }) => {
  const s = stamp();
  const two = await make(request, `Two tabs ${s}`, "Base two.");
  await request.delete(`/api/notes/${two.id}`);
  const doomed = await makePage(request, `Doomed page ${s}`, "Base page.");
  await request.delete(`/api/book-nodes/${doomed.id}`);
  const planted = (id: string, owner: string, body: string) => ({ key: `ppos.note-outbox.${id}.${owner}`, value: JSON.stringify({ pending: { body }, known: "Base.", at: Date.now() - 60_000 }) });
  const rows = [planted(two.id, "deadX", `Base two. FROM-TAB-X ${s}`), planted(two.id, "deadY", `Base two. FROM-TAB-Y ${s}`), planted(`book:${doomed.id}`, "deadP", `Base page. PAGE-TEXT ${s}`)];
  await page.goto("/#/today");
  await page.evaluate((r) => r.forEach((x) => localStorage.setItem(x.key, x.value)), rows);
  await page.reload();
  const notice = page.getByRole("region", { name: "Unsaved text from an earlier session" });
  await expect(notice).toContainText(`Two tabs ${s}`);
  await notice.locator("li", { hasText: `Two tabs ${s}` }).getByRole("button", { name: "Save as a new note" }).click();
  await expect.poll(async () => (await notesLike(request, `Two tabs ${s} (recovered`)).length).toBe(2);
  const bodies = await Promise.all((await notesLike(request, `Two tabs ${s} (recovered`)).map((n) => get(request, n.id).then((x) => x.body)));
  expect(bodies.sort()).toEqual([`Base two. FROM-TAB-X ${s}`, `Base two. FROM-TAB-Y ${s}`]);
  await expect(notice.locator("li", { hasText: `Two tabs ${s}` })).toHaveCount(0); // the row is gone, not stuck with disabled buttons
  expect(await outboxHas(page, "FROM-TAB-")).toBe(false);
  // the deleted page: remembered by its title, text can be saved as a new page
  const row = notice.locator("li", { hasText: `Doomed page ${s}` });
  await expect(row).toContainText("in the trash");
  await row.getByRole("button", { name: "Save as a new Prompt Book page" }).click();
  await expect.poll(async () => (await pagesLike(request, `Doomed page ${s} (recovered)`)).length).toBe(1);
  const made = (await pagesLike(request, `Doomed page ${s} (recovered)`))[0]!;
  expect((await getPage(request, made.id)).body).toBe(`Base page. PAGE-TEXT ${s}`);
});

test("leading-space paragraphs stay paragraphs, and Ctrl+End then typing in a note that ends with a raw block lands in the note", async ({ page, request }) => {
  const s = stamp();
  const note = await make(request, `Endraw ${s}`, `Intro ${s}\n\n${TABLE}\n\n B013`);
  await page.goto(`/#/notes/${note.id}`);
  await expect(page.locator(".raw-md")).toHaveCount(1); // the table; " B013" is a paragraph
  await page.locator(".ProseMirror").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" Z1 Z2");
  await expect.poll(async () => (await get(request, note.id)).body).toBe(`Intro ${s}\n\n${TABLE}\n\nB013 Z1 Z2`);
  await page.reload();
  await expect(page.locator(".raw-md")).toHaveCount(1);
  // a note whose last block is the raw table
  const tail = await make(request, `Endraw tail ${s}`, `Intro ${s}\n\n${TABLE}`);
  await page.goto(`/#/notes/${tail.id}`);
  await expect(page.locator(".raw-md")).toHaveCount(1);
  await page.locator(".ProseMirror").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("After");
  await expect.poll(async () => (await get(request, tail.id)).body).toBe(`Intro ${s}\n\n${TABLE}\n\nAfter`);
});

test("typing over a selected raw block is never dropped: it goes into a new paragraph after it; Enter is a new line, F2 opens the source, Esc leaves it", async ({ page, request }) => {
  const s = stamp();
  const note = await make(request, `Selected raw ${s}`, `Intro ${s}\n\n${TABLE}\n\nOutro ${s}`);
  await page.goto(`/#/notes/${note.id}`);
  const block = page.locator(".raw-md");
  await block.locator(".raw-md-preview").click(); // selects the block
  await page.keyboard.type("Typed over");
  await expect.poll(async () => (await get(request, note.id)).body).toBe(`Intro ${s}\n\n${TABLE}\n\nTyped over\n\nOutro ${s}`);
  // Enter: a new line after the block, not the table's last row
  await block.locator(".raw-md-preview").click();
  await page.keyboard.press("Enter");
  await page.keyboard.type("Line");
  await expect.poll(async () => (await get(request, note.id)).body).toContain(`${TABLE}\n\nLine`);
  expect((await get(request, note.id)).body).not.toContain("three |Line");
  // F2 opens the source, Esc leaves it with the block selected
  await block.locator(".raw-md-preview").click();
  await page.keyboard.press("F2");
  await expect(block.locator("textarea")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(block.locator("textarea")).toBeHidden();
  await expect(page.locator(".ProseMirror")).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.type("Next");
  await expect.poll(async () => (await get(request, note.id)).body).toContain("Next");
  expect((await get(request, note.id)).body).toContain(TABLE + "\n\n"); // the table itself is untouched
});

test("clicking a raw block's header buttons never leaves the focus on them: a space typed next is a space, and closing the source returns to the note", async ({ page, request }) => {
  const s = stamp();
  const note = await make(request, `Header buttons ${s}`, `Intro ${s}\n\n${TABLE}\n\nOutro ${s}`);
  await page.goto(`/#/notes/${note.id}`);
  const block = page.locator(".raw-md");
  await block.getByRole("button", { name: "Edit source" }).click();
  await expect(block.locator("textarea")).toBeFocused();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" one two");
  await expect.poll(async () => (await get(request, note.id)).body).toContain("three | one two");
  await block.getByRole("button", { name: "Show preview" }).click(); // closing the source: the cursor is back in the note, the button has no focus
  await expect(block.locator("textarea")).toBeHidden();
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe("BUTTON");
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" three four");
  await expect.poll(async () => (await get(request, note.id)).body).toContain(`Outro ${s} three four`);
  expect((await get(request, note.id)).body).toContain("three | one two\n\n"); // nothing was glued into the table
});

test("a refetch from another tab never overwrites the raw source field the cursor is in", async ({ page, context, request }) => {
  const s = stamp();
  const note = await make(request, `Source focus ${s}`, `Intro ${s}\n\n${TABLE}\n\nOutro ${s}`);
  await page.goto(`/#/notes/${note.id}`);
  const block = page.locator(".raw-md");
  await block.locator(".raw-md-preview").dblclick();
  await expect(block.locator("textarea")).toBeFocused();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" mine ");
  await expect.poll(async () => (await get(request, note.id)).body).toContain("three | mine");
  const other = await context.newPage();
  await other.goto(`/#/notes/${note.id}`);
  await expect(other.locator(".raw-md")).toHaveCount(1);
  await other.locator(".ProseMirror p").last().click();
  await other.keyboard.press("Control+End");
  await other.keyboard.type(" from the other tab");
  await expect.poll(async () => (await get(request, note.id)).body).toContain("from the other tab");
  await page.waitForTimeout(9500); // longer than the refetch interval
  await expect(block.locator("textarea")).toBeFocused();
  await page.keyboard.type("more");
  expect(await block.locator("textarea").inputValue()).toContain("three | mine more"); // the space just typed is still there: the words did not glue
  await block.locator("textarea").blur();
});

test("Prompt Book: copies are numbered by the server and a deleted page can be undone or restored from the trash", async ({ page, request }) => {
  const s = stamp();
  const book = (await books(request))[0]!.id;
  const made = await Promise.all(Array.from({ length: 6 }, () => request.post("/api/book-nodes", { data: { book_id: book, kind: "page", title: `PB race ${s}`, body: "x", copy_label: "unsaved copy" } }).then((r) => r.json() as Promise<Node>)));
  expect(new Set(made.map((n) => n.title)).size).toBe(6);
  expect(made.map((n) => n.title)).toContain(`PB race ${s} (unsaved copy 6)`);

  const pg = await makePage(request, `Trash me ${s}`, "Keep this text.");
  await page.goto(`/#/book/${pg.id}`);
  const field = page.locator("textarea.page-body");
  await expect(field).toHaveValue("Keep this text.");
  await field.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" Last words");
  await page.getByRole("button", { name: "Delete page" }).click();
  await expect(page.locator("[data-sonner-toast]", { hasText: `Deleted “Trash me ${s}”` })).toBeVisible();
  expect((await request.get(`/api/book-nodes/${pg.id}`)).status()).toBe(404);
  await page.locator("[data-sonner-toast]").getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(async () => (await getPage(request, pg.id)).body).toBe("Keep this text. Last words"); // typed text was stored before the delete
  await expect(page.locator("textarea.page-body")).toHaveValue("Keep this text. Last words");
  // from the trash list
  await request.delete(`/api/book-nodes/${pg.id}`);
  await page.getByRole("button", { name: "Deleted pages" }).click();
  await page.getByRole("dialog").or(page.locator(".sheet")).getByRole("button", { name: "Restore" }).first().click();
  await expect.poll(async () => (await request.get(`/api/book-nodes/${pg.id}`)).status()).toBe(200);
});

test("polish: an empty upload says \"The file is empty\"; deleting the raw block that began a note leaves no blank first line", async ({ page, request }) => {
  await page.goto("/#/knowledge");
  await page.locator('input[type="file"]').setInputFiles({ name: "nothing.txt", mimeType: "text/plain", buffer: Buffer.from("") });
  await expect(page.locator("[data-sonner-toast]", { hasText: "The file is empty" })).toBeVisible();
  page.on("pageerror", () => undefined);

  const s = stamp();
  const note = await make(request, `Lead raw ${s}`, `${TABLE}\n\nOutro ${s}`);
  await page.goto(`/#/notes/${note.id}`);
  await page.locator(".raw-md-preview").click();
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace"); // the second press deletes it
  await expect.poll(async () => (await get(request, note.id)).body).toBe(`Outro ${s}`);
});
