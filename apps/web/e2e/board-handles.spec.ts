import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

type Item = { id: string; kind: string; text: string; x: number; y: number; w: number; h: number; from_id: string | null; to_id: string | null; style: Record<string, unknown>; updated_at?: string };
const sticky = (id: string, x: number, y: number) => ({ id, kind: "sticky", x, y, w: 160, h: 100, z: 1, text: `Note ${id}`, color: "blue" });
async function open(page: Page, request: APIRequestContext, upserts: object[]) {
  const b = (await (await request.post("/api/boards", { data: { title: `Handles ${Date.now().toString(36)}` } })).json()) as { id: string };
  expect((await request.post(`/api/boards/${b.id}/changes`, { data: { upserts } })).status()).toBe(200);
  await page.goto(`/#/boards/${b.id}`);
  await expect(page.locator('[data-item="a"]')).toBeVisible();
  return b.id;
}
const load = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/boards/${id}`)).json()).items as Item[]).map(({ updated_at: _u, ...i }) => i).sort((a, b) => a.id.localeCompare(b.id));
const box = async (request: APIRequestContext, id: string, item: string) => {
  const i = (await load(request, id)).find((x) => x.id === item)!;
  return [i.x, i.y, i.w, i.h];
};
const middle = async (page: Page, sel: string) => {
  const r = (await page.locator(sel).boundingBox())!;
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
};
async function pull(page: Page, from: { x: number; y: number }, dx: number, dy: number, drop = true) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + dx / 2, from.y + dy / 2, { steps: 3 });
  await page.mouse.move(from.x + dx, from.y + dy, { steps: 3 });
  if (drop) await page.mouse.up();
}

test("B-054: handles on every side and corner, Alt+drag to copy, guides; every step undone exactly", async ({ page, request }) => {
  const arrow = { id: "l", kind: "connector", x: 0, y: 0, w: 0, h: 0, z: 2, text: "", from_id: "a", to_id: "b", style: { end: "arrow" } };
  const id = await open(page, request, [sticky("a", 203, 200), sticky("b", 503, 200), arrow]);
  const start = await load(request, id);
  await page.locator('[data-item="a"]').click();
  await expect(page.locator('[data-resize="a"]')).toHaveCount(8);
  // the left side: the right one stays where it is
  const west = (await page.locator('[data-side="w"]').boundingBox())!;
  await pull(page, { x: west.x + west.width / 2, y: west.y + 20 }, -40, 30);
  await expect.poll(() => box(request, id, "a")).toEqual([163, 200, 200, 100]);
  // a corner at the top
  await pull(page, await middle(page, '[data-side="ne"]'), 20, -30);
  await expect.poll(() => box(request, id, "a")).toEqual([163, 170, 220, 130]);
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  await expect.poll(() => load(request, id)).toEqual(start);

  // moved near the other one's edge: a guide, and exactly in line with it (it is not on the grid)
  await pull(page, await middle(page, '[data-item="a"]'), 296, 217, false);
  await expect(page.locator(".b-guide")).not.toHaveCount(0);
  await page.mouse.up();
  await expect(page.locator(".b-guide")).toHaveCount(0);
  await expect.poll(() => box(request, id, "a")).toEqual([503, 420, 160, 100]);
  await page.keyboard.press("Control+z");
  await expect.poll(() => load(request, id)).toEqual(start);

  // Alt+drag: both items and the arrow between them, in one step
  await page.locator('[data-item="b"]').click({ modifiers: ["Shift"] });
  await page.keyboard.down("Alt");
  await pull(page, await middle(page, '[data-item="a"]'), 0, 250);
  await page.keyboard.up("Alt");
  await expect.poll(async () => (await load(request, id)).length).toBe(6);
  const now = await load(request, id);
  expect(now.filter((i) => ["a", "b", "l"].includes(i.id))).toEqual(start);
  const made = now.filter((i) => !["a", "b", "l"].includes(i.id) && i.kind === "sticky").sort((p, q) => p.x - q.x);
  expect(made.map((i) => [i.x, i.y, i.text])).toEqual([[203, 450, "Note a"], [503, 450, "Note b"]]);
  expect(now.find((i) => i.kind === "connector" && i.id !== "l")).toMatchObject({ from_id: made[0]!.id, to_id: made[1]!.id });
  await page.keyboard.press("Control+z");
  await expect.poll(() => load(request, id)).toEqual(start);
});
