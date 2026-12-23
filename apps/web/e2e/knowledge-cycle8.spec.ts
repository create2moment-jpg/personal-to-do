import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// The app's service worker would take over this page's requests, and page.route cannot see those: keep it out of these tests.
test.use({ serviceWorkers: "block" });

// QA cycle 8, notes and Prompt Book: a page whose chapter was deleted elsewhere still saves its text (M8-1), text typed while a
// chapter is being deleted is kept (m8-1), an emoji at the title limit never blocks a save (m8-2), a reload on a deleted page says
// so and shows the text (m8-3), Prompt Book messages say "page" (m8-4), and the polish items.
const stamp = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
type Node = { id: string; title: string; body: string; rev: number; book_id: string; parent_id: string | null; rating: number | null };
const books = async (request: APIRequestContext) => (await (await request.get("/api/books")).json()) as { id: string }[];
const makeNode = async (request: APIRequestContext, kind: string, title: string, body = "", parent_id?: string) =>
  (await (await request.post("/api/book-nodes", { data: { book_id: (await books(request))[0]!.id, kind, title, body, parent_id } })).json()) as Node;
const getNode = async (request: APIRequestContext, id: string) => (await (await request.get(`/api/book-nodes/${id}`)).json()) as Node;
const pagesLike = async (request: APIRequestContext, q: string) => {
  const tree = (await (await request.get(`/api/books/${(await books(request))[0]!.id}/tree`)).json()) as { nodes: { id: string; title: string; parent_id: string | null }[] };
  return tree.nodes.filter((n) => n.title.includes(q));
};
const toast = (page: Page, text: string) => page.locator("[data-sonner-toast]", { hasText: text });
const branch = async (request: APIRequestContext, s: string, body = "Base.") => {
  const ch = await makeNode(request, "chapter", `Chapter ${s}`);
  const sec = await makeNode(request, "section", `Section ${s}`, "", ch.id);
  const pg = await makeNode(request, "page", `Inside ${s}`, body, sec.id);
  return { ch, sec, pg };
};

test("M8-1: a page whose chapter was deleted elsewhere restores with its chapter and saves the text", async ({ page, request }) => {
  const s = stamp();
  const { ch, pg } = await branch(request, s);
  await page.goto(`/#/book/${pg.id}`);
  const body = page.getByRole("textbox", { name: "Prompt text" });
  await expect(body).toHaveValue("Base.");
  await request.delete(`/api/book-nodes/${ch.id}`); // another tab deletes the chapter (and the section and the page with it)
  await body.fill("Base. TYPED-AFTER");
  const banner = page.locator(".note-banner.error", { hasText: "deleted elsewhere" });
  await expect(banner).toBeVisible({ timeout: 10_000 });
  await banner.getByRole("button", { name: "Restore page" }).click();
  await expect(banner).toHaveCount(0);
  await expect.poll(async () => (await getNode(request, pg.id)).body, { timeout: 10_000 }).toBe("Base. TYPED-AFTER");
  expect((await request.get(`/api/book-nodes/${ch.id}`)).status()).toBe(200); // its chapter is back, so the page is where it was
  expect(await pagesLike(request, `Inside ${s} (`)).toHaveLength(0);
});

test("M8-1: 'Save as new page' puts the text at the book root, not 'target does not exist'", async ({ page, request }) => {
  const s = stamp();
  const { ch, pg } = await branch(request, s);
  await page.goto(`/#/book/${pg.id}`);
  const body = page.getByRole("textbox", { name: "Prompt text" });
  await expect(body).toHaveValue("Base.");
  await request.delete(`/api/book-nodes/${ch.id}`);
  await body.fill("Base. KEEP-ME");
  const banner = page.locator(".note-banner.error", { hasText: "deleted elsewhere" });
  await expect(banner).toBeVisible({ timeout: 10_000 });
  await banner.getByRole("button", { name: "Save as new page" }).click();
  await expect(toast(page, "Your text is kept as")).toBeVisible();
  await expect(page.getByText(/target does not exist/)).toHaveCount(0);
  const copies = await pagesLike(request, `Inside ${s} (my copy`);
  expect(copies).toHaveLength(1);
  expect(copies[0]!.parent_id).toBeNull();
  expect((await getNode(request, copies[0]!.id)).body).toBe("Base. KEEP-ME");
});

test("M8-1: leaving a page whose chapter was deleted keeps the text as a page at the root (no endless retry)", async ({ page, request }) => {
  const s = stamp();
  const { ch, pg } = await branch(request, s);
  await page.goto(`/#/book/${pg.id}`);
  const body = page.getByRole("textbox", { name: "Prompt text" });
  await expect(body).toHaveValue("Base.");
  await request.delete(`/api/book-nodes/${ch.id}`);
  await body.fill("Base. RESCUED");
  await expect(page.locator(".note-banner.error", { hasText: "deleted elsewhere" })).toBeVisible({ timeout: 10_000 });
  await page.goto("/#/today");
  await expect.poll(async () => (await pagesLike(request, `Inside ${s} (unsaved copy`)).length, { timeout: 15_000 }).toBe(1);
  const [copy] = await pagesLike(request, `Inside ${s} (unsaved copy`);
  expect(copy!.parent_id).toBeNull();
  expect((await getNode(request, copy!.id)).body).toBe("Base. RESCUED");
  await expect(toast(page, "Couldn’t save your text")).toHaveCount(0);
});

test("m8-1: text typed while a chapter delete is in flight comes back with Undo, on the page that was open", async ({ page, request }) => {
  const s = stamp();
  const { ch, pg } = await branch(request, s);
  await page.goto(`/#/book/${pg.id}`);
  const body = page.getByRole("textbox", { name: "Prompt text" });
  await expect(body).toHaveValue("Base.");
  await page.route(new RegExp(`/api/book-nodes/${ch.id}$`), async (route) => {
    if (route.request().method() !== "DELETE") return route.continue();
    await new Promise((r) => setTimeout(r, 1500)); // a slow delete
    return route.continue();
  });
  await page.locator(".toc-row", { hasText: `Chapter ${s}` }).hover();
  await page.getByRole("button", { name: `Delete chapter Chapter ${s}` }).click();
  const dialog = page.getByRole("dialog", { name: `Delete chapter “Chapter ${s}”?` });
  await expect(dialog).toContainText("1 page goes with it"); // p8-4: says how many pages
  await dialog.getByRole("button", { name: "Delete chapter" }).click();
  await body.fill("Base. TYPED-DURING-DELETE");
  await expect(toast(page, `Deleted “Chapter ${s}”`)).toBeVisible({ timeout: 15_000 });
  await toast(page, `Deleted “Chapter ${s}”`).getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(async () => (await getNode(request, pg.id)).body, { timeout: 15_000 }).toBe("Base. TYPED-DURING-DELETE");
  await expect(page).toHaveURL(new RegExp(`#/book/${pg.id}$`)); // p8-4: back on the page that was open
});

test("p8-4: the chapter delete asks first and uses its own icon", async ({ page, request }) => {
  const s = stamp();
  const { ch, pg } = await branch(request, s);
  await page.goto(`/#/book/${pg.id}`);
  await page.locator(".toc-row", { hasText: `Chapter ${s}` }).hover();
  const del = page.getByRole("button", { name: `Delete chapter Chapter ${s}` });
  await expect(del.locator("svg.lucide-folder-x")).toHaveCount(1);
  await del.click();
  await page.getByRole("dialog", { name: `Delete chapter “Chapter ${s}”?` }).getByRole("button", { name: "Cancel" }).click();
  expect((await request.get(`/api/book-nodes/${ch.id}`)).status()).toBe(200); // cancelled: nothing deleted
});

test("m8-2: an emoji at the title limit never blocks the save of the page", async ({ page, request }) => {
  const s = stamp();
  const title = "x".repeat(298) + "🙂🙂"; // 300 characters, 302 UTF-16 units
  const node = await makeNode(request, "page", title, "Body.");
  expect(node.title).toBe(title);
  await page.goto(`/#/book/${node.id}`);
  const titleField = page.getByRole("textbox", { name: "Page title" });
  await expect(titleField).toHaveValue(title);
  await titleField.press("End");
  await titleField.press("Backspace"); // one emoji less
  await page.getByRole("textbox", { name: "Prompt text" }).fill(`Body. MORE ${s}`);
  await expect.poll(async () => (await getNode(request, node.id)).body, { timeout: 10_000 }).toBe(`Body. MORE ${s}`);
  await expect(page.locator(".sheet-meta")).toContainText("Saved");
  // a paste that is too long is cut by character (never half an emoji) and the page says so (p8-3)
  await titleField.fill("y".repeat(299) + "🙂🙂🙂");
  await expect(page.getByText("The title was cut to 300 characters")).toBeVisible();
  await expect.poll(async () => Array.from((await getNode(request, node.id)).title).length, { timeout: 10_000 }).toBeLessThanOrEqual(300);
  const stored = (await getNode(request, node.id)).title;
  expect(stored).toBe(stored.toWellFormed());
});

test("m8-2: half an emoji is a clear refusal from the server, not a 500", async ({ request }) => {
  const note = await (await request.post("/api/notes", { data: { title: `Half ${stamp()}`, body: "ok" } })).json();
  const r = await request.patch(`/api/notes/${note.id}`, { headers: { "Content-Type": "application/json" }, data: '{"body": "bad \\ud83d end"}' });
  expect(r.status()).toBe(422);
  expect((await r.json()).detail).toContain("emoji");
});

test("m8-3 and m8-4: reloading on a page deleted elsewhere says so, shows the text and offers Restore", async ({ page, request }) => {
  const s = stamp();
  const { ch, pg } = await branch(request, s);
  await page.goto(`/#/book/${pg.id}`);
  const body = page.getByRole("textbox", { name: "Prompt text" });
  await expect(body).toHaveValue("Base.");
  await request.delete(`/api/book-nodes/${ch.id}`);
  await body.fill("Base. UNSAVED-BEFORE-RELOAD");
  await expect(page.locator(".note-banner.error", { hasText: "deleted elsewhere" })).toBeVisible({ timeout: 10_000 });
  page.on("dialog", (d) => void d.accept()); // "leave the page?"
  await page.reload();
  const gone = page.getByRole("article", { name: "Deleted page" });
  await expect(gone).toContainText("This page was deleted");
  await expect(gone).toContainText(`Chapter ${s}`); // it is in the trash with its chapter
  await expect(gone.getByRole("textbox", { name: "Unsaved text" })).toHaveValue("Base. UNSAVED-BEFORE-RELOAD");
  await gone.getByRole("button", { name: "Restore page" }).click();
  await expect(page.getByRole("textbox", { name: "Prompt text" })).toBeVisible();
  await expect.poll(async () => (await getNode(request, pg.id)).body, { timeout: 15_000 }).toBe("Base. UNSAVED-BEFORE-RELOAD");
});

test("m8-4: a failed 'Restore page' says page, and says why", async ({ page, request }) => {
  const s = stamp();
  const node = await makeNode(request, "page", `Purge ${s}`, "base");
  await page.goto(`/#/book/${node.id}`);
  const body = page.getByRole("textbox", { name: "Prompt text" });
  await expect(body).toHaveValue("base");
  await request.delete(`/api/book-nodes/${node.id}`);
  await body.fill("base MINE");
  const banner = page.locator(".note-banner.error", { hasText: "deleted elsewhere" });
  await expect(banner).toBeVisible({ timeout: 10_000 });
  await request.delete(`/api/book-trash/${node.id}`); // purged for good before the button is pressed
  await banner.getByRole("button", { name: "Restore page" }).click();
  const t = toast(page, "removed for good");
  await expect(t).toContainText("page");
  await expect(t).not.toContainText("note");
});

test("p8-5: a page deleted elsewhere is not asked for with 404s again and again", async ({ page, request }) => {
  const s = stamp();
  const node = await makeNode(request, "page", `Quiet ${s}`, "base");
  await page.goto(`/#/book/${node.id}`);
  const body = page.getByRole("textbox", { name: "Prompt text" });
  await expect(body).toHaveValue("base");
  await request.delete(`/api/book-nodes/${node.id}`);
  await body.fill("base TYPED");
  await expect(page.locator(".note-banner.error", { hasText: "deleted elsewhere" })).toBeVisible({ timeout: 10_000 });
  await page.waitForTimeout(1500);
  let notFound = 0;
  page.on("response", (r) => {
    if (r.status() === 404 && r.url().includes("/api/book-nodes/")) notFound++;
  });
  await page.waitForTimeout(10_000); // two or three polls
  expect(notFound).toBe(0);
});

test("p8-1: 'Keep mine as a copy' pressed again after a lost answer makes one copy", async ({ page, request }) => {
  const s = stamp();
  const node = await makeNode(request, "page", `Keep ${s}`, "base");
  await page.goto(`/#/book/${node.id}`);
  const body = page.getByRole("textbox", { name: "Prompt text" });
  await expect(body).toHaveValue("base");
  let lost = 0;
  await page.route(/\/api\/book-nodes(\?|$)/, async (route) => {
    if (route.request().method() === "POST" && lost < 1) {
      lost++;
      await route.fetch(); // the server makes the copy, the answer never arrives
      return route.abort("failed");
    }
    return route.continue();
  });
  await request.patch(`/api/book-nodes/${node.id}`, { data: { body: "base THEIRS", base_rev: node.rev } });
  await body.fill("base MINE");
  const banner = page.locator(".note-banner.conflict");
  await expect(banner).toBeVisible({ timeout: 15_000 });
  const keep = banner.getByRole("button", { name: "Keep mine as a copy" });
  await keep.click();
  await expect(toast(page, "")).not.toHaveCount(0);
  await expect(banner.getByRole("button", { name: "Keep mine as a copy" })).toBeEnabled();
  if (await banner.isVisible()) await banner.getByRole("button", { name: "Keep mine as a copy" }).click();
  await expect(banner).toHaveCount(0, { timeout: 10_000 });
  expect(await pagesLike(request, `Keep ${s} (my copy`)).toHaveLength(1);
});

test("p8-7: a rating can be cleared and the stars are one radio group with arrow keys", async ({ page, request }) => {
  const s = stamp();
  const node = await makeNode(request, "page", `Rate ${s}`, "base");
  await page.goto(`/#/book/${node.id}`);
  const group = page.getByRole("radiogroup", { name: "Prompt rating" });
  await group.getByRole("radio", { name: "3 of 5 stars" }).click();
  await expect.poll(async () => (await getNode(request, node.id)).rating).toBe(3);
  await group.getByRole("radio", { name: "3 of 5 stars" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect.poll(async () => (await getNode(request, node.id)).rating).toBe(4);
  await expect(group.getByRole("radio", { name: "4 of 5 stars" })).toBeFocused();
  expect(await group.getByRole("radio").evaluateAll((els) => els.filter((e) => (e as HTMLElement).tabIndex === 0).length)).toBe(1); // one Tab stop
  await group.getByRole("radio", { name: "4 of 5 stars" }).click(); // the chosen star again clears it
  await expect.poll(async () => (await getNode(request, node.id)).rating).toBeNull();
});

test("p8-2: the improve panel names the model as soon as it opens", async ({ page, request }) => {
  const node = await makeNode(request, "page", `Model ${stamp()}`, "write a prompt");
  await page.goto(`/#/book/${node.id}`);
  await page.getByRole("button", { name: "Improve with AI" }).click();
  await expect(page.locator(".improve")).toContainText("fake-llm");
});

test("a model that answers the first check too late is found without opening the page again", async ({ page, request }) => {
  const node = await makeNode(request, "page", `Late ${stamp()}`, "write a prompt");
  let late = true;
  await page.route("**/api/ai/status", async (route) => {
    const r = await route.fetch();
    await route.fulfill({ response: r, json: { ...(await r.json()), ...(late ? { enabled: true, reachable: false } : {}) } });
  });
  await page.goto(`/#/book/${node.id}`);
  await page.getByRole("button", { name: "Improve with AI" }).click();
  await expect(page.locator(".improve")).toContainText("not reachable");
  late = false;
  await expect(page.locator(".improve")).not.toContainText("not reachable", { timeout: 15_000 });
});
