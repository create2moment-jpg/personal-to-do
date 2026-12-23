import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// The app's service worker would take over this page's requests, and page.route cannot see those: keep it out of these tests.
test.use({ serviceWorkers: "block" });

// QA cycle 7, notes and knowledge: a long title never blocks a save, the trash sheet is always fresh, a page deleted
// elsewhere can be restored (and the banner clears when someone else restores it), chapters can be deleted from the
// contents, a failed delete says so, and a retried copy is never made twice.
const stamp = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
type Node = { id: string; title: string; body: string; rev: number; book_id: string };
const books = async (request: APIRequestContext) => (await (await request.get("/api/books")).json()) as { id: string }[];
const makeNode = async (request: APIRequestContext, kind: string, title: string, body = "", parent_id?: string) =>
  (await (await request.post("/api/book-nodes", { data: { book_id: (await books(request))[0]!.id, kind, title, body, parent_id } })).json()) as Node;
const getNode = async (request: APIRequestContext, id: string) => (await (await request.get(`/api/book-nodes/${id}`)).json()) as Node;
const pagesLike = async (request: APIRequestContext, q: string) => {
  const tree = (await (await request.get(`/api/books/${(await books(request))[0]!.id}/tree`)).json()) as { nodes: { id: string; title: string }[] };
  return tree.nodes.filter((n) => n.title.includes(q));
};
const toast = (page: Page, text: string) => page.locator("[data-sonner-toast]", { hasText: text });

test("M7-1: a long page title never blocks the body, and a refused save is said out loud, not 'retrying'", async ({ page, request }) => {
  const s = stamp();
  const node = await makeNode(request, "page", `Long ${s}`, "start");
  await page.goto(`/#/book/${node.id}`);
  const title = page.getByRole("textbox", { name: "Page title" });
  await expect(title).toHaveValue(`Long ${s}`);
  const longTitle = "L".repeat(400);
  await title.fill(longTitle); // a paste: the field cuts it, and the save would cut it too
  await page.getByRole("textbox", { name: "Prompt text" }).fill("start BODY-AFTER-LONG-TITLE");
  await expect.poll(async () => (await getNode(request, node.id)).body, { timeout: 10_000 }).toBe("start BODY-AFTER-LONG-TITLE");
  expect((await getNode(request, node.id)).title.length).toBeLessThanOrEqual(300);
  await expect(page.getByText("Not saved — retrying")).toHaveCount(0);

  // any other refusal (422) is shown with its reason and the page does not claim to retry
  await page.route(/\/api\/book-nodes\/[^/]+$/, (route) => (route.request().method() === "PATCH" ? route.fulfill({ status: 422, contentType: "application/json", body: JSON.stringify({ detail: "refused for a test reason" }) }) : route.continue()));
  await page.getByRole("textbox", { name: "Prompt text" }).fill("start BODY-AFTER-LONG-TITLE more");
  const alert = page.locator(".note-banner.error", { hasText: "This page is not saved" });
  await expect(alert).toContainText("refused for a test reason");
  await expect(page.getByText("Not saved — retrying")).toHaveCount(0);
  await expect(page.locator(".sheet-meta")).toContainText("Not saved");
  await page.unroute(/\/api\/book-nodes\/[^/]+$/);
  await page.getByRole("button", { name: "Retry" }).click();
  await expect.poll(async () => (await getNode(request, node.id)).body, { timeout: 10_000 }).toBe("start BODY-AFTER-LONG-TITLE more");
});

test("m7-1 and m7-2: the trash sheet is fresh after delete and Undo, and a failed delete says so", async ({ page, request }) => {
  const s = stamp();
  const node = await makeNode(request, "page", `Fresh ${s}`, "fresh");
  await page.goto(`/#/book/${node.id}`);
  await expect(page.getByRole("textbox", { name: "Page title" })).toHaveValue(`Fresh ${s}`);
  await page.getByRole("button", { name: "Deleted pages" }).click();
  await expect(page.getByText(/kept until you empty the trash/)).toBeVisible();
  await page.keyboard.press("Escape");

  // the delete fails: the toast says the delete failed and nothing is deleted
  await page.route(/\/api\/book-nodes\/[^/]+$/, (route) => (route.request().method() === "DELETE" ? route.abort("failed") : route.continue()));
  await page.getByRole("button", { name: "Delete page" }).click();
  await expect(toast(page, `Couldn’t delete “Fresh ${s}”`)).toContainText("Nothing was deleted");
  expect((await request.get(`/api/book-nodes/${node.id}`)).status()).toBe(200);
  await page.unroute(/\/api\/book-nodes\/[^/]+$/);

  await page.getByRole("button", { name: "Delete page" }).click();
  await expect(toast(page, `Deleted “Fresh ${s}”`)).toBeVisible();
  await page.getByRole("button", { name: "Deleted pages" }).click();
  const restore = page.getByRole("button", { name: `Restore “Fresh ${s}”` }); // named after its page
  await expect(restore).toBeVisible();
  await page.keyboard.press("Escape");
  await toast(page, `Deleted “Fresh ${s}”`).getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(async () => (await request.get(`/api/book-nodes/${node.id}`)).status()).toBe(200);
  await page.getByRole("button", { name: "Deleted pages" }).click();
  await expect(page.getByRole("button", { name: `Restore “Fresh ${s}”` })).toHaveCount(0); // not listed after Undo
});

test("m7-3: a page deleted elsewhere can be restored from its banner, and the text is written once", async ({ page, request }) => {
  const s = stamp();
  const node = await makeNode(request, "page", `Gone ${s}`, "base");
  await page.goto(`/#/book/${node.id}`);
  const body = page.getByRole("textbox", { name: "Prompt text" });
  await expect(body).toHaveValue("base");
  await request.delete(`/api/book-nodes/${node.id}`);
  await body.fill("base TYPED-AFTER-DELETE");
  const banner = page.locator(".note-banner.error", { hasText: "deleted elsewhere" });
  await expect(banner).toBeVisible({ timeout: 10_000 });
  await banner.getByRole("button", { name: "Restore page" }).click();
  await expect(banner).toHaveCount(0);
  await expect.poll(async () => (await getNode(request, node.id)).body, { timeout: 10_000 }).toBe("base TYPED-AFTER-DELETE");
  expect(await pagesLike(request, `Gone ${s} (unsaved copy`)).toHaveLength(0);
  await expect(body).toHaveValue("base TYPED-AFTER-DELETE");
});

test("m7-3: the banner clears by itself when the page is restored elsewhere, and leaving writes no second copy", async ({ page, request }) => {
  const s = stamp();
  const node = await makeNode(request, "page", `Back ${s}`, "base");
  await page.goto(`/#/book/${node.id}`);
  const body = page.getByRole("textbox", { name: "Prompt text" });
  await expect(body).toHaveValue("base");
  await request.delete(`/api/book-nodes/${node.id}`);
  await body.fill("base TYPED-ONCE");
  const banner = page.locator(".note-banner.error", { hasText: "deleted elsewhere" });
  await expect(banner).toBeVisible({ timeout: 10_000 });
  await request.post(`/api/book-trash/${node.id}/restore`); // another tab brings it back
  await expect(banner).toHaveCount(0, { timeout: 15_000 });
  await expect.poll(async () => (await getNode(request, node.id)).body, { timeout: 10_000 }).toBe("base TYPED-ONCE");
  await page.goto("/#/today");
  await page.waitForTimeout(1500);
  expect(await pagesLike(request, `Back ${s} (unsaved copy`)).toHaveLength(0);
});

test("m7-4: a chapter is deleted from the contents with its pages, and Undo brings it all back", async ({ page, request }) => {
  const s = stamp();
  const ch = await makeNode(request, "chapter", `Chapter ${s}`);
  const sec = await makeNode(request, "section", `Section ${s}`, "", ch.id);
  const pg = await makeNode(request, "page", `Inside ${s}`, "inner text", sec.id);
  await page.goto(`/#/book/${pg.id}`);
  await expect(page.getByRole("textbox", { name: "Prompt text" })).toHaveValue("inner text");
  const toc = page.getByRole("tree", { name: "Table of contents" });
  await page.locator(".toc-row", { hasText: `Chapter ${s}` }).hover();
  await page.getByRole("button", { name: `Delete chapter Chapter ${s}` }).click();
  await page.getByRole("dialog", { name: `Delete chapter “Chapter ${s}”?` }).getByRole("button", { name: "Delete chapter" }).click(); // cycle 8: asks first
  await expect(toast(page, `Deleted “Chapter ${s}”`)).toBeVisible();
  await expect(toc).not.toContainText(`Chapter ${s}`);
  expect(await pagesLike(request, s)).toHaveLength(0);
  await page.getByRole("button", { name: "Deleted pages" }).click();
  await expect(page.getByRole("button", { name: `Restore “Chapter ${s}”` })).toBeVisible();
  await page.keyboard.press("Escape");
  await toast(page, `Deleted “Chapter ${s}”`).getByRole("button", { name: "Undo", exact: true }).click();
  await expect(toc).toContainText(`Inside ${s}`);
  expect((await getNode(request, pg.id)).body).toBe("inner text");
  expect(await pagesLike(request, s)).toHaveLength(3);
});

test("p7-1: a copy request whose answer is lost is retried without making a second copy", async ({ page, request }) => {
  const s = stamp();
  const node = await makeNode(request, "page", `Dup ${s}`, "base");
  const other = await makeNode(request, "page", `Dup other ${s}`, "other");
  await page.goto(`/#/book/${node.id}`);
  await expect(page.getByRole("textbox", { name: "Prompt text" })).toHaveValue("base");
  let lost = 0;
  await page.route(/\/api\/book-nodes(\?|$)/, async (route) => {
    if (route.request().method() === "POST" && lost < 1) {
      lost++;
      await route.fetch(); // the server makes the copy, the answer never arrives
      return route.abort("failed");
    }
    return route.continue();
  });
  let release: () => void = () => undefined;
  const held = new Promise<void>((r) => (release = r));
  await page.route(new RegExp(`/api/book-nodes/${node.id}$`), async (route) => {
    if (route.request().method() === "PATCH") {
      await held;
      return route.continue();
    }
    return route.continue();
  });
  await page.getByRole("textbox", { name: "Prompt text" }).fill("base TYPED-DUP");
  await page.waitForTimeout(900);
  await page.goto(`/#/book/${other.id}`);
  await expect(page.getByRole("textbox", { name: "Page title" })).toHaveValue(`Dup other ${s}`);
  await request.patch(`/api/book-nodes/${node.id}`, { data: { body: "base CHANGED-ELSEWHERE", base_rev: node.rev } });
  release();
  await expect.poll(async () => (await pagesLike(request, `Dup ${s} (unsaved copy`)).length, { timeout: 30_000 }).toBeGreaterThanOrEqual(1);
  await page.waitForTimeout(6000); // the retry has had its turn
  const copies = await pagesLike(request, `Dup ${s} (unsaved copy`);
  expect(copies).toHaveLength(1);
  expect((await getNode(request, copies[0]!.id)).body).toBe("base TYPED-DUP");
});

test("m7-5 and m7-6: waiting text of a purged page keeps its title, and a row goes when the page takes its text back", async ({ page, request }) => {
  const s = stamp();
  const gone = await makeNode(request, "page", `Purged ${s}`, "base");
  const kept = await makeNode(request, "page", `Kept ${s}`, "base");
  await request.delete(`/api/book-nodes/${gone.id}`);
  await request.delete(`/api/book-trash/${gone.id}`); // purged for good
  await page.addInitScript(
    ([goneId, keptId, goneLabel, keptLabel]) => {
      if (localStorage.getItem("seeded")) return;
      localStorage.setItem("seeded", "1");
      localStorage.setItem(`ppos.note-outbox.book:${goneId}.deadtab`, JSON.stringify({ pending: { body: "WAITING-GONE" }, label: goneLabel, known: "base", at: 1 }));
      localStorage.setItem(`ppos.note-outbox.book:${keptId}.deadtab`, JSON.stringify({ pending: { body: "base WAITING-KEPT" }, label: keptLabel, known: "base", at: 2 }));
    },
    [gone.id, kept.id, `Purged ${s}`, `Kept ${s}`],
  );
  await page.goto("/#/today");
  const notice = page.getByRole("region", { name: "Unsaved text from an earlier session" });
  await expect(notice).toContainText(`Purged ${s}`); // not "an untitled page"
  await expect(notice).not.toContainText("untitled page");
  await expect(notice).toContainText(`Kept ${s}`);
  await page.evaluate((id) => (location.hash = `#/book/${id}`), kept.id); // the page is opened some other way: it puts its text back itself
  await expect.poll(async () => (await getNode(request, kept.id)).body, { timeout: 15_000 }).toBe("base WAITING-KEPT");
  await expect(notice).not.toContainText(`Kept ${s}`); // its row is gone
  await expect(notice).toContainText(`Purged ${s}`);
});
