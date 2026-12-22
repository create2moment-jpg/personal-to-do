import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// "Empty trash" removes exactly what the dialog said, in this notes list / this book / the backlog, and says so correctly.
test.use({ serviceWorkers: "block" });

const stamp = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
const toast = (page: Page, text: string) => page.locator("[data-sonner-toast]", { hasText: text });
const total = async (request: APIRequestContext, path: string) => ((await (await request.get(path)).json()) as { total: number }).total;

test("notes: Empty trash asks, removes what it showed, and the toast reads as plain text", async ({ page, request }) => {
  const s = stamp();
  for (const t of ["a", "b"]) {
    const n = (await (await request.post("/api/notes", { data: { title: `Trash ${t} ${s}`, body: "x" } })).json()) as { id: string };
    await request.delete(`/api/notes/${n.id}`);
  }
  const before = await total(request, "/api/notes/trash");
  await page.goto("/#/notes");
  await page.getByRole("button", { name: "Deleted notes" }).click();
  await expect(page.getByText(`Trash a ${s}`)).toBeVisible();
  await page.getByRole("button", { name: "Empty trash" }).click();
  await expect(page.getByRole("dialog", { name: "Empty the trash?" })).toContainText(`${before} ${before === 1 ? "note" : "notes"}`);
  await page.getByRole("dialog", { name: "Empty the trash?" }).getByRole("button", { name: "Empty trash" }).click();
  await expect(toast(page, `Deleted ${before} ${before === 1 ? "note" : "notes"} for good`)).toBeVisible();
  await expect(toast(page, "{r.removed")).toHaveCount(0); // never the raw code
  expect(await total(request, "/api/notes/trash")).toBe(0);
});

test("a book's Empty trash leaves every other book's trash alone", async ({ page, request }) => {
  const s = stamp();
  const mk = async (title: string) => (await (await request.post("/api/books", { data: { title } })).json()) as { id: string };
  const a = await mk(`Book A ${s}`);
  const b = await mk(`Book B ${s}`);
  const page_ = async (book: string, title: string) =>
    (await (await request.post("/api/book-nodes", { data: { book_id: book, kind: "page", title, body: "t" } })).json()) as { id: string };
  const live = await page_(a.id, `Live ${s}`);
  const gone = await page_(a.id, `Gone in A ${s}`);
  const other = await page_(b.id, `Gone in B ${s}`);
  await request.delete(`/api/book-nodes/${gone.id}`);
  await request.delete(`/api/book-nodes/${other.id}`);

  await page.goto(`/#/book/${live.id}`);
  await page.getByRole("button", { name: "Deleted pages" }).click();
  await expect(page.getByText(`Gone in A ${s}`)).toBeVisible();
  await expect(page.getByText(`Gone in B ${s}`)).toHaveCount(0);
  await page.getByRole("button", { name: "Empty trash" }).click();
  await page.getByRole("dialog", { name: "Empty the trash?" }).getByRole("button", { name: "Empty trash" }).click();
  await expect(toast(page, "Deleted 1 page for good")).toBeVisible();
  expect(await total(request, `/api/book-trash?book_id=${a.id}`)).toBe(0);
  expect(await total(request, `/api/book-trash?book_id=${b.id}`)).toBe(1); // untouched, still restorable
});

test("pages of a deleted book are listed, can be restored into Recovered pages, or removed", async ({ page, request }) => {
  const s = stamp();
  const mk = async (title: string) => (await (await request.post("/api/books", { data: { title } })).json()) as { id: string };
  const keep = await mk(`Keep ${s}`);
  const lost = await mk(`Lost ${s}`);
  const post = async (book: string, title: string) =>
    (await (await request.post("/api/book-nodes", { data: { book_id: book, kind: "page", title, body: "t" } })).json()) as { id: string };
  const live = await post(keep.id, `Live ${s}`);
  const orphan = await post(lost.id, `Orphan ${s}`);
  await request.delete(`/api/book-nodes/${orphan.id}`);
  await request.delete(`/api/books/${lost.id}`);

  await page.goto(`/#/book/${live.id}`);
  await page.getByRole("button", { name: "Deleted pages" }).click();
  await expect(page.getByText("From deleted books")).toBeVisible();
  await expect(page.getByText(`Orphan ${s}`)).toBeVisible();
  await page.getByRole("button", { name: `Restore “Orphan ${s}”` }).click();
  await expect(toast(page, `Restored “Orphan ${s}”`)).toBeVisible();
  const books = (await (await request.get("/api/books")).json()) as { id: string; title: string }[];
  expect(books.some((x) => x.title === "Recovered pages")).toBe(true);
});

test("tasks: Empty trash in the backlog sends the number it showed and reads as plain text", async ({ page, request }) => {
  const s = stamp();
  const t = (await (await request.post("/api/tasks", { data: { title: `Trash task ${s}` } })).json()) as { id: string };
  await request.delete(`/api/tasks/${t.id}`);
  const before = ((await (await request.get("/api/tasks/trash?limit=1")).json()) as { total: number }).total;
  await page.goto("/#/backlog");
  await page.getByText(/Recently deleted/).first().click();
  await page.getByRole("button", { name: "Empty trash" }).click();
  await expect(page.getByRole("dialog", { name: "Empty the trash?" })).toContainText(`${before} ${before === 1 ? "task" : "tasks"}`);
  await page.getByRole("dialog", { name: "Empty the trash?" }).getByRole("button", { name: "Empty trash" }).click();
  await expect(toast(page, `Deleted ${before} ${before === 1 ? "task" : "tasks"} for good`)).toBeVisible();
  expect(((await (await request.get("/api/tasks/trash?limit=1")).json()) as { total: number }).total).toBe(0);
});
