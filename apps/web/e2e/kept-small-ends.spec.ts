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
