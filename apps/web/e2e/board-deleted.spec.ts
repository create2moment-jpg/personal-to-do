import { type APIRequestContext, expect, type Page, test } from "@playwright/test";

// The screen of a deleted board after a reload: only what was edited since the last save is known, and it may be nowhere else.
test.use({ serviceWorkers: "block" });

type Item = { id: string; kind: string; text: string };
const item = (id: string, over: object) => ({ id, kind: "sticky", x: 100, y: 100, w: 180, h: 140, z: 1, text: "", color: "yellow", style: {}, ref_type: null, ref_id: null, from_id: null, to_id: null, ...over });
const kept = (page: Page) => page.locator("[data-sonner-toast]", { hasText: "are kept" });
const gone = (page: Page) => page.getByRole("alert", { name: "Board deleted" });
const items = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/boards/${id}`)).json()) as { items: Item[] }).items;
const copies = (page: Page, id: string) => page.evaluate((b) => Object.keys(localStorage).filter((k) => k.startsWith(`ppos-board-outbox:${b}`)).length, id);

const PASSWORD = "office secret 42"; // the same as lock.spec.ts
async function unlock(request: APIRequestContext) {
  const s = (await (await request.get("/api/lock")).json()) as { configured: boolean };
  await request.post(s.configured ? "/api/lock/unlock" : "/api/lock/setup", { data: { password: PASSWORD } });
}
const boards = async (request: APIRequestContext) => (await (await request.get("/api/boards")).json()) as { id: string; title: string; locked: boolean }[];
/** The password is asked before anything is made. */
async function giveThePassword(page: Page) {
  const dialog = page.getByRole("dialog", { name: "Unlock" });
  await dialog.getByLabel(/^Password/).fill(PASSWORD);
  await dialog.getByRole("button", { name: /Unlock/ }).click();
  await expect(dialog).toBeHidden();
}
test.afterEach(async ({ request }) => void (await request.post("/api/lock/lock")));

/** A board whose copy in this browser holds these edits, deleted meanwhile, as this page finds it after a reload. */
async function deletedWith(page: Page, request: APIRequestContext, edited: ReturnType<typeof item>[], tab = "own", how: { title?: string; locked?: boolean; forGood?: boolean; before?: () => Promise<unknown> } = {}) {
  const { id } = (await (await request.post("/api/boards", { data: { title: how.title ?? `Gone ${Date.now()}` } })).json()) as { id: string };
  if (how.locked) {
    await unlock(request);
    expect((await request.post(`/api/boards/${id}/lock`)).status()).toBe(200);
  }
  expect((await request.delete(`/api/boards/${id}`)).ok()).toBe(true);
  if (how.locked) await request.post("/api/lock/lock");
  if (how.forGood) {
    const t = ((await (await request.get("/api/boards/trash")).json()) as { id: string; deleted_at: string }[]).find((b) => b.id === id)!;
    await request.post("/api/boards/trash/purge", { data: { boards: [{ id, deleted_at: t.deleted_at }] } });
  }
  await how.before?.();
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
  // how to come back is said, now and when the app starts again
  await expect(kept(page)).toBeVisible();
  await page.reload();
  await kept(page).getByRole("button", { name: "Open" }).click({ timeout: 10_000 });
  await expect(gone(page)).toBeVisible();
  await expect(kept(page)).toHaveCount(0);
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

for (const tab of ["own", "deadtab"])
  test(`a board that was locked and deleted meanwhile: the new board is locked too, after the password (${tab === "own" ? "this tab's copy" : "a closed tab's copy"})`, async ({ page, request }) => {
    const title = `Secret ${tab} ${Date.now()}`;
    const id = await deletedWith(page, request, [item("a", { text: "SECRET typed before the lock" })], tab, { title, locked: true });
    await expect(gone(page)).toContainText("can still be read there"); // true: it is said, not hidden
    await expect(page.getByText("SECRET")).toHaveCount(0);
    const before = (await boards(request)).length;
    await gone(page).getByRole("button", { name: "Restore as a new board", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Unlock" });
    await expect(dialog).toBeVisible();
    expect((await boards(request)).length).toBe(before); // nothing was made yet
    await giveThePassword(page);
    await expect(page.locator("[data-item]").filter({ hasText: "SECRET typed" })).toBeVisible();
    const made = (await boards(request)).find((b) => b.title === `${title} (restored)`)!;
    expect(made.locked).toBe(true);
    expect((await items(request, made.id)).map((i) => i.text)).toEqual(["SECRET typed before the lock"]);
    expect(await copies(page, id)).toBe(0);
  });

test("the same board brought back itself: the text is on it, and the readable copy goes", async ({ page, request }) => {
  const id = await deletedWith(page, request, [item("a", { text: "SECRET for the old board" })], "own", { locked: true });
  await gone(page).getByRole("button", { name: "Restore this board" }).click();
  await page.getByRole("region", { name: "Locked board" }).getByRole("button", { name: "Unlock" }).click();
  await giveThePassword(page);
  await expect.poll(async () => (await items(request, id)).map((i) => i.text)).toEqual(["SECRET for the old board"]);
  await expect.poll(() => copies(page, id)).toBe(0);
});

for (const why of ["deleted for good", "list not readable"])
  test(`it is not known whether the board was locked (${why}): that is said, and the locked board comes first`, async ({ page, request }) => {
    await unlock(request); // a lock is set up
    await request.post("/api/lock/lock");
    const before = () => (why === "list not readable" ? page.route("**/api/boards/trash", (r) => r.fulfill({ status: 500, body: "{}" })) : Promise.resolve());
    const id = await deletedWith(page, request, [item("a", { text: "SECRET perhaps" })], "own", { forGood: why === "deleted for good", before });
    await expect(gone(page)).toContainText("can’t tell whether the board was locked");
    await expect(gone(page).getByRole("button", { name: "Restore as a new board without a lock" })).toBeVisible();
    await gone(page).getByRole("button", { name: "Restore as a new locked board" }).click();
    await giveThePassword(page);
    await expect(page.locator("[data-item]").filter({ hasText: "SECRET perhaps" })).toBeVisible();
    const nb = (await page.evaluate(() => location.hash)).split("/").pop()!;
    expect((await boards(request)).find((b) => b.id === nb)?.locked).toBe(true);
    expect(await copies(page, id)).toBe(0);
  });

test("a board without a lock is chosen on purpose", async ({ page, request }) => {
  await unlock(request);
  await deletedWith(page, request, [item("a", { text: "nothing special" })], "own", { forGood: true });
  await gone(page).getByRole("button", { name: "Restore as a new board without a lock" }).click();
  await expect(page.locator("[data-item]").filter({ hasText: "nothing special" })).toBeVisible();
  const nb = (await page.evaluate(() => location.hash)).split("/").pop()!;
  expect((await boards(request)).find((b) => b.id === nb)?.locked).toBe(false);
});

test("a second window offers the older copy while the first has the newest", async ({ page, request, context }) => {
  const id = await deletedWith(page, request, [item("a", { text: "the newest" })], "newer");
  await page.evaluate(([b, i]) => localStorage.setItem(`ppos-board-outbox:${b}:older`, JSON.stringify({ v: 2, at: 0, up: [{ item: i, base: null }], del: [] })), [id, item("b", { text: "the older" })] as const);
  const second = await context.newPage();
  await second.goto(`/#/boards/${id}`);
  await gone(second).getByRole("button", { name: "Restore as a new board", exact: true }).click();
  await expect(second.locator("[data-item]").filter({ hasText: "the older" })).toBeVisible();
  expect(await copies(page, id)).toBe(1);
});

test("the browser's storage is full: that is said, the text waits in the page when the board is left, and closing asks", async ({ page, request }) => {
  const { id } = (await (await request.post("/api/boards", { data: { title: `Full ${Date.now()}` } })).json()) as { id: string };
  await request.post(`/api/boards/${id}/changes`, { data: { upserts: [item("a", { text: "Before" })], deletes: [] } });
  await page.goto(`/#/boards/${id}`);
  await page.locator('[data-item="a"]').dblclick();
  await page.evaluate(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k: string, v: string) {
      if (k.startsWith("ppos-board-outbox")) throw new DOMException("full", "QuotaExceededError");
      return set.call(this, k, v);
    };
  });
  await request.delete(`/api/boards/${id}`);
  await page.getByLabel("Edit text").fill("only in this page");
  await page.mouse.click(1500, 900);
  await expect(gone(page)).toContainText("could not keep a copy", { timeout: 15_000 });
  await gone(page).getByRole("button", { name: "All boards" }).click();
  await expect(kept(page)).toHaveCount(0);
  const waits = page.locator("[data-sonner-toast]", { hasText: "Not saved yet" });
  await expect(waits).toContainText("could not keep a copy");
  await expect(waits).not.toContainText("board is locked");
  const asks = () => page.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
  expect(await asks()).toBe(true);
  await waits.getByRole("button", { name: "Open board" }).click();
  await gone(page).getByRole("button", { name: "Restore as a new board", exact: true }).click();
  await expect(page.locator("[data-item]").filter({ hasText: "only in this page" })).toBeVisible();
  await expect.poll(asks).toBe(false);
});

test("a picture whose file is gone is named", async ({ page, request }) => {
  await deletedWith(page, request, [item("a", { text: "beside it" }), item("p", { kind: "image", color: null, text: `${"ab".repeat(32)}.png` })]);
  await gone(page).getByRole("button", { name: "Restore as a new board" }).click();
  await expect(page.getByText("One picture has no file any more")).toBeVisible();
  await expect(page.locator("[data-item]").filter({ hasText: "beside it" })).toBeVisible();
});

/** A board that is open here, not locked, with text that is not saved. */
async function openWith(page: Page, request: APIRequestContext, title: string, text: string) {
  await unlock(request);
  const { id } = (await (await request.post("/api/boards", { data: { title } })).json()) as { id: string };
  await request.post(`/api/boards/${id}/changes`, { data: { upserts: [item("a", { text: "Before" })], deletes: [] } });
  await page.goto(`/#/boards/${id}`);
  await page.locator('[data-item="a"]').dblclick();
  await page.getByLabel("Edit text").fill(text);
  return id;
}
const lockAndDelete = async (request: APIRequestContext, id: string) => {
  await unlock(request);
  expect((await request.post(`/api/boards/${id}/lock`)).status()).toBe(200);
  expect((await request.delete(`/api/boards/${id}`)).ok()).toBe(true);
  await request.post("/api/lock/lock");
};
/** The new board has the text, behind the lock, and nothing readable is left here. */
async function isBehindTheLock(page: Page, request: APIRequestContext, title: string, text: string) {
  const dialog = page.getByRole("dialog", { name: "Unlock" });
  await expect(dialog).toBeVisible();
  expect((await boards(request)).filter((b) => b.title === `${title} (restored)`)).toEqual([]);
  await giveThePassword(page);
  await expect(page.locator("[data-item]").filter({ hasText: text })).toBeVisible();
  const made = (await boards(request)).find((b) => b.title === `${title} (restored)`)!;
  expect(made.locked).toBe(true);
}

test("open here, locked and deleted elsewhere: the new board is locked, and no readable text stays", async ({ page, request }) => {
  const title = `Elsewhere ${Date.now()}`;
  const id = await openWith(page, request, title, "SECRET open here");
  await lockAndDelete(request, id);
  await page.mouse.click(1500, 900);
  await expect(gone(page)).toContainText("because the board is locked", { timeout: 15_000 });
  await expect(page.getByText("SECRET")).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => JSON.stringify({ ...localStorage }).includes("SECRET"))).toBe(false);
  await gone(page).getByRole("button", { name: "Restore as a new board", exact: true }).click();
  await isBehindTheLock(page, request, title, "SECRET open here");
});

test("locked while the screen of the deleted board is up: it is asked again when the button is pressed", async ({ page, request }) => {
  const title = `Again ${Date.now()}`;
  const id = await openWith(page, request, title, "SECRET pressed at once");
  await request.delete(`/api/boards/${id}`);
  await page.mouse.click(1500, 900);
  await expect(gone(page)).toContainText("Your changes here are kept.", { timeout: 15_000 });
  await page.route(`**/api/boards/${id}/revision`, (r) => r.abort()); // this page does not look by itself
  await request.post(`/api/boards/trash/${id}/restore`);
  await lockAndDelete(request, id);
  await gone(page).getByRole("button", { name: "Restore as a new board", exact: true }).click();
  await isBehindTheLock(page, request, title, "SECRET pressed at once");
});

test("open here, deleted for good elsewhere, a lock is set up: the page cannot tell and says so", async ({ page, request }) => {
  const id = await openWith(page, request, `Purged ${Date.now()}`, "SECRET purged");
  await lockAndDelete(request, id);
  const t = ((await (await request.get("/api/boards/trash")).json()) as { id: string; deleted_at: string }[]).find((b) => b.id === id)!;
  await request.post("/api/boards/trash/purge", { data: { boards: [{ id, deleted_at: t.deleted_at }] } });
  await page.mouse.click(1500, 900);
  await expect(gone(page)).toContainText("can’t tell whether the board was locked", { timeout: 15_000 });
  await gone(page).getByRole("button", { name: "Restore as a new locked board" }).click();
  await giveThePassword(page);
  await expect(page.locator("[data-item]").filter({ hasText: "SECRET purged" })).toBeVisible();
});

test("locked and deleted elsewhere: after All boards a reload still asks", async ({ page, request }) => {
  const id = await openWith(page, request, `Behind ${Date.now()}`, "SECRET only here");
  await lockAndDelete(request, id);
  await page.mouse.click(1500, 900);
  await expect(gone(page)).toBeVisible({ timeout: 15_000 });
  await gone(page).getByRole("button", { name: "All boards" }).click();
  await expect(page.locator("[data-sonner-toast]", { hasText: "Not saved yet" })).toBeVisible();
  const asked = page.waitForEvent("dialog");
  void page.evaluate(() => location.reload());
  const d = await asked;
  expect(d.type()).toBe("beforeunload");
  await d.dismiss(); // stay
  await expect(page.locator("[data-sonner-toast]", { hasText: "Not saved yet" })).toBeVisible();
});
