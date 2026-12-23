import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const make = async (request: APIRequestContext, title: string, body: string) =>
  (await (await request.post("/api/notes", { data: { title, body } })).json()) as { id: string; rev: number };
const bodyOf = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/notes/${id}`)).json()) as { body: string }).body;
const titled = async (request: APIRequestContext, title: string) =>
  ((await (await request.get("/api/notes/titles")).json()) as { title: string }[]).filter((n) => n.title.startsWith(title)).length;

/** What two pages that crashed leave behind: the same text, typed on top of the same note. */
const crashed = (page: Page, id: string, known: string, body: string, rev: number) =>
  page.evaluate(
    ([id, known, body, rev]) => {
      for (const tab of ["gone1", "gone2"]) localStorage.setItem(`ppos.note-outbox.${id}.${tab}`, JSON.stringify({ pending: { body }, known, rev, at: Date.now() - 60_000 }));
    },
    [id, known, body, rev] as const,
  );
const left = (page: Page, id: string) => page.evaluate((id) => Object.keys(localStorage).filter((k) => k.startsWith(`ppos.note-outbox.${id}.`)).length, id);

test("two crashed pages with the same text: it is put back, without a copy", async ({ page, request }) => {
  const title = `Twice ${Date.now()}`;
  const note = await make(request, title, "start\n");
  await page.goto("/#/today");
  await crashed(page, note.id, "start\n", "start\ntyped\n", note.rev);
  await page.goto(`/#/notes/${note.id}`);
  await expect.poll(() => bodyOf(request, note.id)).toContain("typed");
  await expect.poll(() => left(page, note.id)).toBe(0);
  expect(await titled(request, title)).toBe(1);
});

test("two crashed pages with the same text on a note that changed since: one copy", async ({ page, request }) => {
  const title = `Moved ${Date.now()}`;
  const note = await make(request, title, "start\n");
  await request.patch(`/api/notes/${note.id}`, { data: { body: "other\n" } });
  await page.goto("/#/today");
  await crashed(page, note.id, "start\n", "start\ntyped\n", note.rev);
  await page.goto(`/#/notes/${note.id}`);
  await expect.poll(() => left(page, note.id)).toBe(0);
  expect(await titled(request, title)).toBe(2);
  expect(await bodyOf(request, note.id)).toBe("other\n");
});

const PASSWORD = "office secret 42"; // the same as lock.spec.ts

// the specs share one server: others expect to find the lock closed
test.afterEach(async ({ request }) => {
  await request.post("/api/lock/lock");
});

async function lockOpen(request: APIRequestContext) {
  const s = (await (await request.get("/api/lock")).json()) as { configured: boolean };
  await request.post(s.configured ? "/api/lock/unlock" : "/api/lock/setup", { data: { password: PASSWORD } });
}

test("a locked note says when text typed earlier is waiting", async ({ page, request }) => {
  await lockOpen(request);
  const note = await make(request, `Waiting ${Date.now()}`, "secret\n");
  await request.post(`/api/notes/${note.id}/lock`);
  await request.post("/api/lock/lock");
  await page.goto("/#/today");
  await crashed(page, note.id, "secret\n", "secret\ntyped\n", note.rev);
  await page.goto(`/#/notes/${note.id}`);
  await expect(page.getByRole("region", { name: "Locked note" })).toContainText("Text you typed earlier is waiting");
});

test("two crashed pages with the same text on a locked note: one copy at unlock", async ({ page, request }) => {
  await lockOpen(request);
  const title = `Shut ${Date.now()}`;
  const note = await make(request, title, "start\n");
  await request.patch(`/api/notes/${note.id}`, { data: { body: "other\n" } });
  await request.post(`/api/notes/${note.id}/lock`);
  const door = await make(request, `Door ${Date.now()}`, "x\n");
  await request.post(`/api/notes/${door.id}/lock`);
  await request.post("/api/lock/lock");
  await page.goto("/#/today");
  await crashed(page, note.id, "start\n", "start\ntyped\n", note.rev);
  await page.goto(`/#/notes/${door.id}`);
  await page.getByRole("button", { name: "Unlock" }).click();
  const dialog = page.getByRole("dialog").filter({ has: page.getByLabel("Password") });
  await dialog.getByLabel("Password").fill(PASSWORD);
  await dialog.getByRole("button", { name: "Unlock" }).click();
  await expect.poll(() => left(page, note.id)).toBe(0);
  expect(await titled(request, title)).toBe(2);
});

test("two crashed pages with the same text on a Prompt Book page that changed since: one copy", async ({ page, request }) => {
  const title = `Page ${Date.now()}`;
  const book = ((await (await request.post("/api/books", { data: { title: `Book ${Date.now()}` } })).json()) as { id: string }).id;
  const node = (await (await request.post("/api/book-nodes", { data: { book_id: book, kind: "page", title, body: "start\n" } })).json()) as { id: string; rev: number };
  await request.patch(`/api/book-nodes/${node.id}`, { data: { body: "other\n" } });
  await page.goto("/#/today");
  await crashed(page, `book:${node.id}`, "start\n", "start\ntyped\n", node.rev);
  const pages = async () => JSON.stringify(await (await request.get(`/api/books/${book}/tree`)).json()).split(`"title":"${title}`).length - 1;
  await page.goto(`/#/book/${node.id}`);
  await expect.poll(() => left(page, `book:${node.id}`)).toBe(0);
  expect(await pages()).toBe(2);
});
