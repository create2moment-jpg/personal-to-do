import { type APIRequestContext, expect, type Page, test } from "@playwright/test";

// The screen of a deleted board after a reload: only what was edited since the last save is known, and it may be nowhere else.
test.use({ serviceWorkers: "block" });

type Item = { id: string; kind: string; text: string };
const item = (id: string, over: object) => ({ id, kind: "sticky", x: 100, y: 100, w: 180, h: 140, z: 1, text: "", color: "yellow", style: {}, ref_type: null, ref_id: null, from_id: null, to_id: null, ...over });
const gone = (page: Page) => page.getByRole("alert", { name: "Board deleted" });
const items = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/boards/${id}`)).json()) as { items: Item[] }).items;
const copies = (page: Page, id: string) => page.evaluate((b) => Object.keys(localStorage).filter((k) => k.startsWith(`ppos-board-outbox:${b}`)).length, id);

/** A board whose copy in this browser holds these edits, deleted meanwhile, as this page finds it after a reload. */
async function deletedWith(page: Page, request: APIRequestContext, edited: ReturnType<typeof item>[], tab = "own") {
  const { id } = (await (await request.post("/api/boards", { data: { title: `Gone ${Date.now()}` } })).json()) as { id: string };
  await request.delete(`/api/boards/${id}`);
  await page.goto("/#/boards");
  await expect(page.getByRole("heading", { name: "Boards" }).first()).toBeVisible();
  await page.evaluate(
    ([b, up, t]) => {
      if (t === "own") sessionStorage.setItem("ppos-tab", "owntab");
      localStorage.setItem(`ppos-board-outbox:${b}:${t === "own" ? "owntab" : t}`, JSON.stringify({ v: 2, at: 1, up: (up as object[]).map((i) => ({ item: i, base: null })), del: [] }));
    },
    [id, edited, tab] as const,
  );
  await page.evaluate((b) => (location.hash = `#/boards/${b}`), id);
  await page.reload();
  await expect(gone(page)).toBeVisible();
  return id;
}

test("the label of an arrow and a comment whose items are not here come on stickies, and nothing is lost silently", async ({ page, request }) => {
  const id = await deletedWith(page, request, [
    item("a", { text: "edited sticky" }),
    item("c", { kind: "connector", text: "edited label", from_id: "a", to_id: "elsewhere" }),
    item("q", { kind: "comment", text: "edited comment", to_id: "elsewhere" }),
  ]);
  await expect(gone(page)).toContainText("only what you changed since the last save");
  await gone(page).getByRole("button", { name: "Restore as a new board" }).click();
  await expect(gone(page)).toHaveCount(0);
  await expect(page.getByText("2 texts are on stickies")).toBeVisible();
  const nb = (await page.evaluate(() => location.hash)).split("/").pop()!;
  expect(nb).not.toBe(id);
  expect((await items(request, nb)).map((i) => `${i.kind} ${i.text}`).sort()).toEqual(["sticky edited comment", "sticky edited label", "sticky edited sticky"]);
  await expect(page.locator("[data-item]").filter({ hasText: "edited label" })).toBeVisible();
  expect(await copies(page, id)).toBe(0);
});

test("a change that cannot arrive is said, and the browser keeps its copy", async ({ page, request }) => {
  const id = await deletedWith(page, request, [item("a", { text: "edited sticky" }), item("c", { kind: "connector", from_id: "a", to_id: "elsewhere" })]);
  await gone(page).getByRole("button", { name: "Restore as a new board" }).click();
  await expect(page.getByText("One change is not on the new board")).toBeVisible();
  expect(await copies(page, id)).toBe(1);
});

test("a save that fails keeps the copy and says so", async ({ page, request }) => {
  const id = await deletedWith(page, request, [item("a", { text: "edited sticky" })]);
  await page.route("**/api/boards/*/changes", (r) => r.abort());
  await gone(page).getByRole("button", { name: "Restore as a new board" }).click();
  await expect(page.getByText(/may hold only a part.*still kept here/)).toBeVisible();
  await expect(gone(page)).toBeVisible();
  expect(await copies(page, id)).toBe(1);
});

test("All boards keeps the copy; only Discard removes it, after asking once", async ({ page, request }) => {
  const id = await deletedWith(page, request, [item("a", { text: "only here" })]);
  await gone(page).getByRole("button", { name: "All boards" }).click();
  await expect(gone(page)).toHaveCount(0);
  expect(await copies(page, id)).toBe(1);
  await page.evaluate((b) => (location.hash = `#/boards/${b}`), id);
  await gone(page).getByRole("button", { name: "Discard my changes" }).click();
  const ask = page.getByRole("dialog", { name: "Discard your changes to this board?" });
  await ask.getByRole("button", { name: "Cancel" }).click();
  expect(await copies(page, id)).toBe(1);
  await gone(page).getByRole("button", { name: "Discard my changes" }).click();
  await ask.getByRole("button", { name: "Discard" }).click();
  await expect(gone(page)).toHaveCount(0);
  expect(await copies(page, id)).toBe(0);
  await page.evaluate((b) => (location.hash = `#/boards/${b}`), id);
  await expect(gone(page)).toBeVisible();
  await expect(gone(page).getByRole("button", { name: /Discard|as a new board/ })).toHaveCount(0);
});

test("the copy of a tab that was closed is offered as well", async ({ page, request }) => {
  const id = await deletedWith(page, request, [item("a", { text: "from a closed tab" })], "deadtab");
  await gone(page).getByRole("button", { name: "Restore as a new board" }).click();
  await expect(page.locator("[data-item]").filter({ hasText: "from a closed tab" })).toBeVisible();
  expect(await copies(page, id)).toBe(0);
});
