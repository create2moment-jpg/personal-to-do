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
  await expect(editor).toHaveValue(LONG.repeat(14));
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
  await page.getByRole("button", { name: "Delete board" }).click();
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
