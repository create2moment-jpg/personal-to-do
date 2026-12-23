import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const LONG = "We should review the quarterly deployment pipeline results with the whole platform team before Friday and agree who owns the follow ups";

async function board(request: APIRequestContext, title: string, upserts: object[] = []): Promise<string> {
  const b = await (await request.post("/api/boards", { data: { title } })).json();
  if (upserts.length) await request.post(`/api/boards/${b.id}/changes`, { data: { upserts } });
  return b.id as string;
}
const sticky = (id: string, text: string, extra: object = {}) => ({ id, kind: "sticky", x: 100, y: 100, w: 180, h: 140, text, color: "yellow", ...extra });
const canvas = (page: Page) => page.getByRole("application", { name: "Board canvas" });

test("B-051: a long sticky shrinks to fit, a huge one shows a sign, Grow to fit shows it all as one undo step", async ({ page, request }) => {
  const id = await board(request, `Fit ${Date.now().toString(36)}`, [sticky("short", "Short note", { x: 20 }), sticky("long", LONG, { x: 260 }), sticky("huge", LONG.repeat(14), { x: 500 })]);
  await page.goto(`/#/boards/${id}`);
  const text = (name: string) => page.locator(`[data-item="${name}"] .b-text`);
  await expect(text("short")).toHaveAttribute("data-fit", "15");
  const fitted = Number(await text("long").getAttribute("data-fit"));
  expect(fitted).toBeLessThan(15);
  expect(fitted).toBeGreaterThanOrEqual(10);
  // nothing is clipped: the text is no taller than its box
  const dims = await text("long").evaluate((el) => ({ scroll: el.scrollHeight, client: el.clientHeight }));
  expect(dims.scroll).toBeLessThanOrEqual(dims.client + 1);
  await expect(page.locator('[data-item="long"] .b-more')).toHaveCount(0);
  await expect(page.locator('[data-item="huge"] .b-more')).toBeVisible();

  // opening the board wrote nothing: no edit, no new revision
  const before = await (await request.get(`/api/boards/${id}`)).json();
  await page.waitForTimeout(1500);
  const after = await (await request.get(`/api/boards/${id}`)).json();
  expect(after.board.version).toBe(before.board.version);

  // double-click shows every word, scrollable
  await page.locator('[data-item="huge"]').dblclick();
  const editor = page.getByLabel("Edit text");
  await expect(editor).toHaveText(LONG.repeat(14));
  expect(await editor.evaluate((el) => getComputedStyle(el).overflowY)).toBe("auto");
  await page.keyboard.press("Escape");

  // Grow to fit
  await page.locator('[data-item="huge"]').click();
  await page.getByRole("button", { name: "Grow to fit" }).click();
  await expect(page.locator('[data-item="huge"] .b-more')).toHaveCount(0);
  const h = (await page.locator('[data-item="huge"]').boundingBox())!.height;
  expect(h).toBeGreaterThan(140);
  await expect(page.locator(".board-save")).toHaveText("Saved", { timeout: 10_000 });
  await page.locator(".board-stage").click({ position: { x: 900, y: 700 } });
  await page.keyboard.press("Control+z"); // one step puts the size back
  await expect.poll(async () => (await page.locator('[data-item="huge"]').boundingBox())!.height).toBeLessThan(150);
  await expect(page.locator('[data-item="huge"] .b-more')).toBeVisible();
});

test("B-051: the export and the note preview use the same fitting", async ({ page, request }) => {
  const id = await board(request, `Fit export ${Date.now().toString(36)}`, [sticky("long", LONG), sticky("huge", LONG.repeat(14), { x: 400 })]);
  await page.goto(`/#/boards/${id}`);
  await page.getByRole("button", { name: /Export/ }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: /SVG/ }).click();
  const svg = (await (await import("node:fs/promises")).readFile((await (await download).path())!, "utf8"));
  expect(svg).toMatch(/font-size="(1[0-4])"/);
  expect(svg).toContain("…"); // the huge one ends in a sign
  expect(svg).toContain("who owns the follow ups"); // the long one is complete
});

test("B-052: deleting is immediate, Undo restores, and Recently deleted lists it until Delete forever", async ({ page, request }) => {
  const title = `Trash me ${Date.now().toString(36)}`;
  const id = await board(request, title, [sticky("a", "keep me")]);
  await page.goto(`/#/boards/${id}`);
  await expect(canvas(page)).toBeVisible();
  await page.getByRole("button", { name: "More board actions" }).click();
  await page.getByRole("menuitem", { name: "Delete board" }).click();
  await expect(page.getByText(`Deleted “${title}”`)).toBeVisible();
  // gone on the server at once, not after a delay
  expect((await request.get(`/api/boards/${id}`)).status()).toBe(404);
  expect(((await (await request.get("/api/boards")).json()) as { id: string }[]).some((b) => b.id === id)).toBe(false);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(async () => (await request.get(`/api/boards/${id}`)).status()).toBe(200);

  // delete again, then use the list on the Boards screen
  expect((await request.delete(`/api/boards/${id}`)).status()).toBe(204);
  await page.goto("/#/boards");
  await page.reload();
  const row = page.getByTestId("board-trash").locator(".trash-row", { hasText: title });
  await expect(row).toBeVisible();
  await expect(row).toContainText("deleted");
  await expect(row).not.toContainText("days left");
  await row.getByRole("button", { name: "Restore" }).click();
  await expect(canvas(page)).toBeVisible();
  expect((await request.get(`/api/boards/${id}`)).status()).toBe(200);
  await expect(page.locator('[data-item="a"]')).toContainText("keep me");

  // Delete forever asks first
  await request.delete(`/api/boards/${id}`);
  await page.goto("/#/boards");
  await page.reload();
  const again = page.getByTestId("board-trash").locator(".trash-row", { hasText: title });
  await again.getByRole("button", { name: /for good/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
  await expect(again).toBeVisible();
  await again.getByRole("button", { name: /for good/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete for good" }).click();
  await expect(again).toHaveCount(0);
  expect(((await (await request.get("/api/boards/trash")).json()) as { id: string }[]).some((b) => b.id === id)).toBe(false);
});

test("B-052: a board deleted in another window can be brought back with what was typed here", async ({ page, request }) => {
  const title = `Gone elsewhere ${Date.now().toString(36)}`;
  const id = await board(request, title, [sticky("a", "first")]);
  await page.goto(`/#/boards/${id}`);
  await expect(page.locator('[data-item="a"]')).toBeVisible();
  await request.delete(`/api/boards/${id}`); // the other window
  const box = (await canvas(page).boundingBox())!;
  await page.mouse.dblclick(box.x + 500, box.y + 300);
  await page.getByLabel("Edit text").fill("typed after the delete");
  await page.mouse.click(box.x + box.width - 60, box.y + box.height - 60);
  await expect(page.getByRole("alert", { name: "Board deleted" })).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: "Restore this board" }).click();
  await expect(page.locator(".b-sticky", { hasText: "typed after the delete" })).toBeVisible({ timeout: 10_000 });
  await expect.poll(async () => JSON.stringify((await (await request.get(`/api/boards/${id}`)).json()).items)).toContain("typed after the delete");
});

test("B-052: Empty trash only removes the boards that were on screen, and keeps the notes kept for a live board", async ({ page, request }) => {
  const tag = Date.now().toString(36);
  const a = await board(request, `Shown A ${tag}`, [sticky("a", "x")]);
  const b = await board(request, `Shown B ${tag}`, [sticky("a", "x")]);
  await request.delete(`/api/boards/${a}`);
  await request.delete(`/api/boards/${b}`);
  await page.goto("/#/boards");
  await page.reload();
  await expect(page.getByTestId("board-trash").locator(".trash-row", { hasText: `Shown A ${tag}` })).toBeVisible();
  // behind the page's back: a third board is deleted, and B is restored, edited and deleted again
  const c = await board(request, `NEVER SHOWN ${tag}`, [sticky("a", "precious")]);
  await request.delete(`/api/boards/${c}`);
  await request.post(`/api/boards/trash/${b}/restore`);
  await request.post(`/api/boards/${b}/changes`, { data: { upserts: [sticky("n", "written after", { x: 400 })] } });
  await page.evaluate((id) => localStorage.setItem(`ppos-board-gone:${id}`, JSON.stringify([{ at: 1, item: { id: "z", kind: "sticky", text: "kept text" } }])), b);
  await page.getByRole("button", { name: "Empty trash" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Empty trash" }).click();
  await expect(page.getByText(/changed since you looked/)).toBeVisible();
  // the board nobody saw is still there, and so is the live one with its kept text
  expect((await request.post(`/api/boards/trash/${c}/restore`)).status()).toBe(200);
  expect((await request.get(`/api/boards/${b}`)).status()).toBe(200);
  expect(await page.evaluate((id) => localStorage.getItem(`ppos-board-gone:${id}`), b)).toContain("kept text");
  expect(((await (await request.get("/api/boards/trash")).json()) as { id: string }[]).some((x) => x.id === a)).toBe(false);
});

test("B-052: Restore this board keeps text typed in an open box, even when the browser cannot store a copy", async ({ page, request }) => {
  const title = `Draft ${Date.now().toString(36)}`;
  const id = await board(request, title, [sticky("a", "first"), sticky("b", "second", { x: 400 })]);
  await page.goto(`/#/boards/${id}`);
  await expect(page.locator('[data-item="a"]')).toBeVisible();
  await page.evaluate(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k: string, v: string) {
      if (k.startsWith("ppos-board-outbox") || k.startsWith("ppos-board-gone")) throw new DOMException("full", "QuotaExceededError");
      return set.call(this, k, v);
    };
  });
  await request.delete(`/api/boards/${id}`);
  await page.locator('[data-item="a"]').dblclick();
  await page.getByLabel("Edit text").fill("first EDITED");
  await page.locator('[data-item="b"]').dblclick();
  await page.getByLabel("Edit text").fill("second a long draft typed in an open box");
  await expect(page.getByRole("alert", { name: "Board deleted" })).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: "Restore this board" }).click();
  await expect(page.getByText("Board restored").first()).toBeVisible({ timeout: 15_000 });
  await expect.poll(async () => JSON.stringify((await (await request.get(`/api/boards/${id}`)).json()).items.map((i: { text: string }) => i.text)), { timeout: 15_000 }).toContain("second a long draft typed in an open box");
  expect(JSON.stringify((await (await request.get(`/api/boards/${id}`)).json()).items)).toContain("first EDITED");
});

test("B-052: the deleted-board screen carries on by itself when the board is restored elsewhere", async ({ page, request }) => {
  const id = await board(request, `Elsewhere ${Date.now().toString(36)}`, [sticky("a", "first")]);
  await page.goto(`/#/boards/${id}`);
  await expect(page.locator('[data-item="a"]')).toBeVisible();
  await request.delete(`/api/boards/${id}`);
  const box = (await canvas(page).boundingBox())!;
  await page.mouse.dblclick(box.x + 500, box.y + 300);
  await page.getByLabel("Edit text").fill("typed while gone");
  await page.mouse.click(box.x + box.width - 60, box.y + box.height - 60);
  await expect(page.getByRole("alert", { name: "Board deleted" })).toBeVisible({ timeout: 15_000 });
  await request.post(`/api/boards/trash/${id}/restore`); // another window, or a late Undo
  await expect(page.getByRole("alert", { name: "Board deleted" })).toHaveCount(0, { timeout: 15_000 });
  await expect.poll(async () => JSON.stringify((await (await request.get(`/api/boards/${id}`)).json()).items), { timeout: 15_000 }).toContain("typed while gone");
});

test("B-051: no text overflows its box without a sign, for every kind, size and shape", async ({ page, request }) => {
  const words = "We should review the quarterly deployment pipeline results with whole platform team before Friday and agree who owns follow ups meanwhile Wm mmm illicit".split(" ");
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const up: object[] = [];
  for (let n = 0; n < 150; n++) {
    const t = Array.from({ length: 6 + Math.floor(rnd() * 45) }, () => words[Math.floor(rnd() * words.length)]).join(" ");
    const kind = ["sticky", "shape", "text"][n % 3]!;
    up.push({ id: `f${n}`, kind, x: (n % 15) * 200, y: Math.floor(n / 15) * 160, w: 180, h: 140, text: t, color: "yellow", style: { size: ["s", "m", "l"][Math.floor(n / 3) % 3], ...(kind === "shape" ? { shape: ["rect", "ellipse", "diamond"][Math.floor(n / 9) % 3] } : {}) } });
  }
  up.push(sticky("ws", "Plan:\n" + Array.from({ length: 6 }, (_, i) => `        - step ${i}          done      ok`).join("\n"), { x: -400 }));
  const id = await board(request, `Fit all ${Date.now().toString(36)}`, up);
  await page.goto(`/#/boards/${id}`);
  await page.locator('[data-item="f1"]').waitFor();
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(800);
  const bad = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>(".b-item > .b-text[data-fit]")].filter((el) => !el.classList.contains("more") && el.scrollHeight > el.clientHeight + 3).map((el) => el.closest<HTMLElement>("[data-item]")!.dataset.item),
  );
  expect(bad).toEqual([]);
});

test("B-051: Grow to fit is not offered for a pinned item", async ({ page, request }) => {
  const id = await board(request, `Pinned ${Date.now().toString(36)}`, [sticky("p", "lots of words here ".repeat(60), { style: { pinned: true } })]);
  await page.goto(`/#/boards/${id}`);
  await page.locator('[data-item="p"]').click();
  await expect(page.getByRole("toolbar", { name: "Selection" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Grow to fit" })).toHaveCount(0);
});

const gone = (page: Page) => page.getByRole("alert", { name: "Board deleted" });
const away = async (page: Page) => {
  const c = (await canvas(page).boundingBox())!;
  await page.mouse.click(c.x + c.width - 60, c.y + c.height - 60);
};
type Row = { id: string; text: string; x: number; updated_at: string; style: { votes?: number } };
const rows = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/boards/${id}`)).json()).items as Row[]);

test("B-052: a failed load while restoring keeps the typed text and never replays an old copy later", async ({ page, request }) => {
  const id = await board(request, `Stale ${Date.now().toString(36)}`, [sticky("a", "first"), sticky("b", "other", { x: 600 })]);
  await page.goto(`/#/boards/${id}`);
  await expect(page.locator('[data-item="a"]')).toBeVisible();
  await request.delete(`/api/boards/${id}`);
  await page.locator('[data-item="a"]').dblclick();
  await page.getByLabel("Edit text").fill("T1");
  await away(page);
  await expect(gone(page)).toBeVisible({ timeout: 15_000 });
  let failures = 1;
  await page.route(`**/api/boards/${id}`, (r) => (r.request().method() === "GET" && failures-- > 0 ? r.fulfill({ status: 500, body: "{}" }) : r.continue()));
  await page.getByRole("button", { name: "Restore this board" }).click();
  await expect(page.getByText(/not saved yet/)).toBeVisible({ timeout: 10_000 });
  await expect(gone(page)).toBeVisible(); // still waiting, nothing typed is lost
  await page.getByRole("button", { name: "Restore this board" }).click();
  await expect.poll(async () => (await rows(request, id)).find((i) => i.id === "a")?.text, { timeout: 15_000 }).toBe("T1");
  // a newer edit here, then a change from another window: the old copy must not come back
  await page.locator('[data-item="a"]').dblclick();
  await page.getByLabel("Edit text").fill("T2 newer");
  await away(page);
  await expect.poll(async () => (await rows(request, id)).find((i) => i.id === "a")?.text, { timeout: 15_000 }).toBe("T2 newer");
  const b = (await rows(request, id)).find((i) => i.id === "b")!;
  await request.post(`/api/boards/${id}/changes`, { data: { upserts: [{ id: "b", x: 700, base: b.updated_at, base_values: { x: b.x } }] } });
  await page.waitForTimeout(11_000);
  const now = await rows(request, id);
  expect(now.find((i) => i.id === "a")?.text).toBe("T2 newer");
  expect(now.filter((i) => /^T1|^first/.test(i.text)).length).toBe(0);
});

test("B-052: text changed both on screen and in the stored copy comes back once, and votes are counted once", async ({ page, request }) => {
  const id = await board(request, `Twice ${Date.now().toString(36)}`, [sticky("a", "first"), sticky("v", "vote me", { x: 600, style: { votes: 1 } })]);
  await page.goto(`/#/boards/${id}`);
  await expect(page.locator('[data-item="a"]')).toBeVisible();
  await page.route(`**/api/boards/${id}/changes`, async (r) => {
    await new Promise((k) => setTimeout(k, 3500));
    await r.continue().catch(() => undefined);
  });
  await request.delete(`/api/boards/${id}`);
  await page.locator('[data-item="a"]').dblclick();
  await page.getByLabel("Edit text").fill("older copy");
  await away(page);
  await page.waitForTimeout(700); // the stored copy has this text
  await page.evaluate(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k: string, v: string) {
      if (k.startsWith("ppos-board-outbox")) throw new DOMException("full", "QuotaExceededError");
      return set.call(this, k, v);
    };
  });
  await page.locator('[data-item="a"]').dblclick();
  await page.getByLabel("Edit text").fill("older copy plus more");
  await away(page);
  await page.getByRole("button", { name: "More board actions" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Vote" }).click(); // dot-voting: a click on an item adds a dot
  await page.locator('[data-item="v"]').click();
  await expect(page.locator('[data-item="v"] .b-votes')).toHaveAttribute("aria-label", "2 votes");
  await expect(gone(page)).toBeVisible({ timeout: 15_000 });
  await page.unroute(`**/api/boards/${id}/changes`);
  await page.getByRole("button", { name: "Restore this board" }).click();
  await expect.poll(async () => (await rows(request, id))?.find((i) => i.id === "a")?.text, { timeout: 15_000 }).toBe("older copy plus more");
  const now = await rows(request, id);
  expect(now.length).toBe(2); // no extra copy of the sticky
  expect(now.find((i) => i.id === "v")?.style.votes).toBe(2); // one vote added to the one it had
  await expect(page.getByText("Restored your last edits")).toHaveCount(0); // one message, not two
});

test("B-052: the deleted-board screen stops waiting once the board is deleted for good", async ({ page, request }) => {
  const id = await board(request, `Forever ${Date.now().toString(36)}`, [sticky("a", "first")]);
  await page.goto(`/#/boards/${id}`);
  await expect(page.locator('[data-item="a"]')).toBeVisible();
  await request.delete(`/api/boards/${id}`);
  await page.locator('[data-item="a"]').dblclick();
  await page.getByLabel("Edit text").fill("kept here");
  await away(page);
  await expect(gone(page)).toBeVisible({ timeout: 15_000 });
  const t = ((await (await request.get("/api/boards/trash")).json()) as { id: string; deleted_at: string }[]).find((b) => b.id === id)!;
  await request.post("/api/boards/trash/purge", { data: { boards: [{ id, deleted_at: t.deleted_at }] } });
  await expect(page.getByText(/deleted for good/)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: "Restore this board" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Restore as a new board/ })).toBeVisible();
});

test("B-052: Restore this board clicked twice answers once, and a restore with nothing to save does not claim a save", async ({ page, request }) => {
  const id = await board(request, `Twice click ${Date.now().toString(36)}`, [sticky("a", "first")]);
  await page.goto(`/#/boards/${id}`);
  await expect(page.locator('[data-item="a"]')).toBeVisible();
  await request.delete(`/api/boards/${id}`);
  await expect(gone(page)).toBeVisible({ timeout: 15_000 });
  const button = page.getByRole("button", { name: "Restore this board" });
  await button.dblclick();
  await expect(page.getByText("Board restored")).toHaveCount(1);
  await expect(page.getByText("Your changes here are saved again.")).toHaveCount(0); // there was nothing to save
});

test("B-052: the Delete for good question does not promise pictures go too", async ({ page, request }) => {
  const title = `Words ${Date.now().toString(36)}`;
  const id = await board(request, title, [sticky("a", "x")]);
  await request.delete(`/api/boards/${id}`);
  await page.goto("/#/boards");
  await page.getByTestId("board-trash").locator(".trash-row", { hasText: title }).getByRole("button", { name: /for good/ }).click();
  await expect(page.getByRole("dialog")).toContainText("Its items go too.");
  await expect(page.getByRole("dialog")).not.toContainText("pictures");
});

// ---- locked boards: their text never goes to browser storage
// leave the lock closed: later specs expect to be asked for the password
test.afterEach(async ({ request }) => void (await request.post("/api/lock/lock")));
const PASSWORD = "office secret 42"; // the same as lock.spec.ts
async function lockedBoard(request: APIRequestContext, title: string, items: object[]) {
  const id = await board(request, title, items);
  await unlock(request);
  expect((await request.post(`/api/boards/${id}/lock`)).status()).toBe(200);
  return id;
}
async function unlock(request: APIRequestContext) {
  const s = (await (await request.get("/api/lock")).json()) as { configured: boolean };
  await request.post(s.configured ? "/api/lock/unlock" : "/api/lock/setup", { data: { password: PASSWORD } });
}
const inStorage = (page: Page, text: string) =>
  page.evaluate((t) => [localStorage, sessionStorage].some((s) => Object.keys(s).some((k) => (s.getItem(k) ?? "").includes(t))), text);
const deleteItem = async (request: APIRequestContext, id: string, item: string) => request.post(`/api/boards/${id}/changes`, { data: { deletes: [item] } });
/** Type into a sticky here while another window deletes it. */
async function editDeleted(page: Page, request: APIRequestContext, id: string, text: string) {
  await page.goto(`/#/boards/${id}`);
  await page.locator('[data-item="a"]').dblclick();
  await page.getByLabel("Edit text").fill(text);
  await deleteItem(request, id, "a");
  await away(page);
  await expect(page.getByText("This item was deleted on another tab or device")).toBeVisible({ timeout: 15_000 });
}

test("lock: text of an item deleted elsewhere stays out of browser storage, survives a lock and comes back after unlocking", async ({ page, request }) => {
  const id = await lockedBoard(request, `LockGone ${Date.now().toString(36)}`, [sticky("a", "first"), sticky("b", "stays", { x: 600 })]);
  await editDeleted(page, request, id, "SECRET typed words");
  expect(await inStorage(page, "SECRET")).toBe(false);
  await request.post("/api/lock/lock");
  await expect(page.getByRole("region", { name: "Locked board" })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("This item was deleted on another tab or device")).toHaveCount(0);
  expect(await inStorage(page, "SECRET")).toBe(false);
});

test("lock: the kept text is offered again after unlocking in the same page, and Restore puts it back", async ({ page, request }) => {
  const id = await lockedBoard(request, `LockBack ${Date.now().toString(36)}`, [sticky("a", "first"), sticky("b", "stays", { x: 600 })]);
  await editDeleted(page, request, id, "SECRET kept words");
  await request.post("/api/lock/lock");
  await expect(page.getByRole("region", { name: "Locked board" })).toBeVisible({ timeout: 15_000 });
  const dialog = page.getByRole("dialog", { name: "Unlock" });
  // the app asks by itself only when a save meets the closed lock; otherwise the panel has the button
  await expect(async () => {
    if (!(await dialog.isVisible())) await page.getByRole("region", { name: "Locked board" }).getByRole("button", { name: "Unlock" }).click({ timeout: 1000 });
    await expect(dialog).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  await dialog.getByLabel(/^Password/).fill(PASSWORD);
  await dialog.getByRole("button", { name: /Unlock/ }).click();
  await page.getByRole("button", { name: "Restore", exact: true }).click({ timeout: 15_000 });
  await expect.poll(async () => JSON.stringify(await rows(request, id)), { timeout: 15_000 }).toContain("SECRET kept words");
  expect(await inStorage(page, "SECRET")).toBe(false);
});

test("lock: a copy stored before is kept until restored, then removed", async ({ page, request }) => {
  const id = await lockedBoard(request, `LockOld ${Date.now().toString(36)}`, [sticky("b", "stays", { x: 600 })]);
  await page.goto("/#/boards");
  await page.evaluate((key) => localStorage.setItem(key, JSON.stringify([{ at: 1, item: { id: "old", kind: "sticky", x: 100, y: 100, w: 180, h: 140, text: "SECRET from before", color: "yellow", style: {} } }])), `ppos-board-gone:${id}`);
  await page.goto(`/#/boards/${id}`);
  await expect(page.getByText(/kept in this browser unencrypted/)).toBeVisible({ timeout: 15_000 });
  expect(await inStorage(page, "SECRET from before")).toBe(true); // not removed by itself
  await page.getByRole("button", { name: "Restore", exact: true }).click();
  await expect.poll(async () => JSON.stringify(await rows(request, id)), { timeout: 15_000 }).toContain("SECRET from before");
  await expect.poll(() => inStorage(page, "SECRET from before")).toBe(false);
});

test("lock: an unsaved copy left in storage is saved onto the locked board and removed", async ({ page, request }) => {
  const id = await lockedBoard(request, `LockOutbox ${Date.now().toString(36)}`, [sticky("b", "stays", { x: 600 })]);
  await page.goto("/#/boards");
  await page.evaluate(
    (key) => localStorage.setItem(key, JSON.stringify({ v: 2, at: 1, up: [{ item: { id: "o", kind: "sticky", x: 100, y: 100, w: 180, h: 140, text: "SECRET outbox", color: "yellow", style: {} }, base: null }], del: [] })),
    `ppos-board-outbox:${id}:deadtab`,
  );
  await page.goto(`/#/boards/${id}`);
  await expect.poll(async () => JSON.stringify(await rows(request, id)), { timeout: 15_000 }).toContain("SECRET outbox");
  await expect.poll(() => inStorage(page, "SECRET outbox")).toBe(false);
});

test("lock: leaving a locked board right after typing saves and does not ask", async ({ page, request }) => {
  const id = await lockedBoard(request, `LockLeave ${Date.now().toString(36)}`, [sticky("a", "first")]);
  let asked = 0;
  page.on("dialog", (d) => (asked++, void d.accept()));
  await page.goto(`/#/boards/${id}`);
  await page.locator('[data-item="a"]').dblclick();
  await page.getByLabel("Edit text").fill("typed just now");
  await page.getByRole("button", { name: "All boards" }).click();
  await expect.poll(async () => (await rows(request, id))[0]?.text, { timeout: 10_000 }).toBe("typed just now");
  expect(asked).toBe(0);
});

test("lock: a board deleted for good can still be saved as a new, locked board after the lock closes", async ({ page, request }) => {
  const title = `LockForever ${Date.now().toString(36)}`;
  const id = await lockedBoard(request, title, [sticky("a", "first")]);
  await page.goto(`/#/boards/${id}`);
  await expect(page.locator('[data-item="a"]')).toBeVisible();
  await request.delete(`/api/boards/${id}`);
  await page.locator('[data-item="a"]').dblclick();
  await page.getByLabel("Edit text").fill("SECRET typed");
  await away(page);
  await expect(gone(page)).toBeVisible({ timeout: 15_000 });
  const t = ((await (await request.get("/api/boards/trash")).json()) as { id: string; deleted_at: string }[]).find((b) => b.id === id)!;
  await request.post("/api/boards/trash/purge", { data: { boards: [{ id, deleted_at: t.deleted_at }] } });
  await expect(page.getByText(/deleted for good/)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: /Restore as a new board/ })).toBeVisible();
  await request.post("/api/lock/lock");
  await page.waitForTimeout(7000);
  await unlock(request);
  await page.getByRole("button", { name: /Restore as a new board/ }).click();
  await expect.poll(async () => ((await (await request.get("/api/boards")).json()) as { title: string; locked: boolean }[]).find((b) => b.title === `${title} (restored)`)?.locked, { timeout: 15_000 }).toBe(true);
  expect(await inStorage(page, "SECRET")).toBe(false);
});

test("lock: text typed in a locked note is not kept in browser storage", async ({ page, request }) => {
  await unlock(request);
  const n = (await (await request.post("/api/notes", { data: { title: `LockNote ${Date.now().toString(36)}`, body: "start", kind: "general" } })).json()) as { id: string };
  expect((await request.post(`/api/notes/${n.id}/lock`)).status()).toBe(200);
  await page.route(`**/api/notes/${n.id}`, (r) => (r.request().method() === "PATCH" ? r.abort() : r.continue()));
  await page.goto(`/#/notes/${n.id}`);
  await page.locator(".ProseMirror").click();
  await page.keyboard.type(" SECRET note words");
  await page.waitForTimeout(2500);
  expect(await inStorage(page, "SECRET")).toBe(false);
});
