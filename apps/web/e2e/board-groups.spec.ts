import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

type Item = { id: string; kind: string; text: string; x: number; y: number; style: Record<string, unknown>; updated_at?: string };
const sticky = (id: string, x: number, y: number) => ({ id, kind: "sticky", x, y, w: 160, h: 100, z: 1, text: `Note ${id}`, color: "blue", style: { size: "s" } });
const load = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/boards/${id}`)).json()).items as Item[]).map(({ updated_at: _u, ...i }) => i).sort((a, b) => a.id.localeCompare(b.id));
const selected = (page: Page) => page.locator(".b-item.sel").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.item).sort());

test("B-057: a group is selected, moved, copied and deleted as one, and taken apart again; undo is exact", async ({ page, request }) => {
  const b = (await (await request.post("/api/boards", { data: { title: `Groups ${Date.now().toString(36)}` } })).json()) as { id: string };
  await request.post(`/api/boards/${b.id}/changes`, { data: { upserts: [sticky("a", 200, 150), sticky("b", 407, 163), sticky("c", 800, 150)] } });
  await page.goto(`/#/boards/${b.id}`);
  const item = (id: string) => page.locator(`[data-item="${id}"]`);
  await item("a").click();
  const start = await load(request, b.id);
  await item("b").click({ modifiers: ["Shift"] });
  await page.keyboard.press("Control+g");
  await page.keyboard.press("Escape");
  await item("b").click();
  expect(await selected(page)).toEqual(["a", "b"]);
  await expect(page.locator(".b-group")).toHaveCount(1);
  await expect.poll(async () => (await load(request, b.id)).filter((i) => i.style.group).map((i) => i.id)).toEqual(["a", "b"]);
  const grouped = await load(request, b.id);

  // moved by one of them: the other keeps its distance
  const r = (await item("b").boundingBox())!;
  await page.mouse.move(r.x + 80, r.y + 60);
  await page.mouse.down();
  await page.mouse.move(r.x + 100, r.y + 160, { steps: 3 });
  await page.mouse.move(r.x + 110, r.y + 330, { steps: 3 });
  await page.mouse.up();
  await expect.poll(async () => (await load(request, b.id))[0]!.y).toBeGreaterThan(400);
  const [a1, b1] = await load(request, b.id);
  expect([b1!.x - a1!.x, b1!.y - a1!.y]).toEqual([207, 13]);
  await page.keyboard.press("Control+z");
  await expect.poll(() => load(request, b.id)).toEqual(grouped);

  // one of them only
  await item("a").click({ modifiers: ["Control"] });
  expect(await selected(page)).toEqual(["a"]);
  await item("a").dblclick();
  await expect(page.getByLabel("Edit text")).toHaveValue("Note a");
  await page.keyboard.press("Escape");

  // a copy is a group of its own
  await page.keyboard.press("Escape");
  await item("a").click();
  await page.keyboard.press("Control+d");
  await expect.poll(async () => new Set((await load(request, b.id)).map((i) => i.style.group).filter(Boolean)).size).toBe(2);
  expect(await load(request, b.id)).toHaveLength(5);
  await page.keyboard.press("Delete");
  await expect.poll(() => load(request, b.id)).toEqual(grouped);

  await page.keyboard.press("Escape");
  await item("a").click();
  await page.keyboard.press("Control+Shift+g");
  await expect.poll(() => load(request, b.id)).toEqual(start);
  await page.keyboard.press("Escape");
  await item("a").click();
  expect(await selected(page)).toEqual(["a"]);
  await page.keyboard.press("Control+z");
  await expect.poll(() => load(request, b.id)).toEqual(grouped);
});
