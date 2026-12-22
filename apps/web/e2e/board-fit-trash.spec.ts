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
  const again = page.getByTestId("board-trash").locator(".trash-row", { hasText: title });
  page.once("dialog", (d) => void d.dismiss());
  await again.getByRole("button", { name: /for good/ }).click();
  await expect(again).toBeVisible();
  page.once("dialog", (d) => void d.accept());
  await again.getByRole("button", { name: /for good/ }).click();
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
