import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

type Item = { id: string; kind: string; text: string; x: number; y: number; w: number; h: number; color: string | null; from_id: string | null; to_id: string | null; style: Record<string, unknown>; updated_at?: string };
const sticky = (id: string, x: number, y: number) => ({ id, kind: "sticky", x, y, w: 160, h: 100, z: 1, text: `Note ${id}`, color: "blue" });
const arrow = (id: string, from: string | null, to: string | null, style: object = { end: "arrow" }) => ({ id, kind: "connector", x: 0, y: 0, w: 0, h: 0, z: 2, text: "", from_id: from, to_id: to, style });

async function open(page: Page, request: APIRequestContext, upserts: object[]) {
  const b = (await (await request.post("/api/boards", { data: { title: `Arrows ${Date.now().toString(36)}` } })).json()) as { id: string };
  expect((await request.post(`/api/boards/${b.id}/changes`, { data: { upserts } })).status()).toBe(200);
  await page.goto(`/#/boards/${b.id}`);
  await expect(page.locator('[data-item="a"]')).toBeVisible();
  return b.id;
}
const load = async (request: APIRequestContext, id: string) => (await (await request.get(`/api/boards/${id}`)).json()).items as Item[];
/** The board without its time stamps, in a fixed order. */
const plain = (items: Item[]) => items.map(({ updated_at: _u, ...i }) => i).sort((a, b) => a.id.localeCompare(b.id));
const saved = (page: Page) => expect(page.locator(".board-save")).toHaveText("Saved");
const centre = async (page: Page, sel: string) => {
  const r = (await page.locator(sel).boundingBox())!;
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
};
async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await page.mouse.up();
}
/** Click an arrow in the middle of its line. */
async function pick(page: Page, id: string) {
  const at = await page.locator(`[data-item="${id}"] .hit`).evaluate((el) => {
    const p = el as SVGGeometryElement;
    const m = p.getPointAtLength(p.getTotalLength() / 2).matrixTransform(p.getScreenCTM()!);
    return { x: m.x, y: m.y };
  });
  await page.mouse.click(at.x, at.y);
}
/** The two ends of an arrow's line, in board coordinates. */
const line = (page: Page, id: string) =>
  page.locator(`[data-item="${id}"] :is(line, path):not(.hit)`).evaluate((el) => {
    const p = el as SVGGeometryElement;
    const [a, b] = [p.getPointAtLength(0), p.getPointAtLength(p.getTotalLength())];
    return [a.x, a.y, b.x, b.y].map((v) => Math.round(v));
  });

test("B-056: a board made before opens and stays unchanged, and its arrows look as before", async ({ page, request }) => {
  const items = [sticky("a", 100, 150), sticky("b", 500, 150), arrow("old", "a", "b"), { ...arrow("line", "b", "a", { end: "none" }), text: "back", color: "yellow" }];
  const id = await open(page, request, items);
  const before = await load(request, id);
  const look = await page.locator('[data-item="old"] line:not(.hit)').evaluate((el) => {
    const c = getComputedStyle(el);
    const grey = document.createElement("i");
    grey.style.color = "var(--text-2)";
    el.closest(".board-world")!.append(grey);
    const text2 = getComputedStyle(grey).color;
    grey.remove();
    return { grey: c.stroke === text2, width: c.strokeWidth, dash: c.strokeDasharray, start: el.getAttribute("marker-start"), end: el.getAttribute("marker-end") };
  });
  expect(look).toEqual({ grey: true, width: "2px", dash: "none", start: null, end: "url(#b-arrow)" });
  expect(await page.locator('[data-item="line"] line:not(.hit)').getAttribute("marker-end")).toBeNull();
  expect(await line(page, "old")).toEqual([260, 200, 500, 200]);
  await page.locator('[data-item="a"]').click();
  await page.waitForTimeout(700);
  expect(await load(request, id)).toEqual(before); // looking at it writes nothing
});

test("B-056: an arrow stays attached when its item is moved, resized, deleted and brought back; Undo is exact", async ({ page, request }) => {
  const id = await open(page, request, [sticky("a", 100, 150), sticky("b", 500, 150), arrow("l", "a", "b", { end: "arrow", route: "elbow", lineColor: "red", stroke: 5, newer: "kept" })]);
  const start = plain(await load(request, id));
  expect(await line(page, "l")).toEqual([260, 200, 500, 200]);
  // moved
  const b = await centre(page, '[data-item="b"]');
  await drag(page, b, { x: b.x + 100, y: b.y + 50 });
  await expect.poll(() => line(page, "l")).toEqual([260, 200, 600, 250]);
  // resized
  const grip = await centre(page, '[data-resize="b"][data-side="se"]');
  await drag(page, grip, { x: grip.x + 40, y: grip.y + 60 });
  await expect.poll(() => line(page, "l")).toEqual([260, 200, 600, 280]);
  await saved(page);
  const moved = plain(await load(request, id));
  // deleted: the arrow goes along, and both come back joined
  await page.keyboard.press("Delete");
  await expect(page.locator('[data-item="l"]')).toHaveCount(0);
  await expect.poll(async () => (await load(request, id)).map((i) => i.id)).toEqual(["a"]);
  await page.keyboard.press("Control+z");
  await expect.poll(async () => plain(await load(request, id))).toEqual(moved);
  expect(await line(page, "l")).toEqual([260, 200, 600, 280]);
  // all the way back, and forward again
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  await expect.poll(async () => plain(await load(request, id))).toEqual(start);
  await page.keyboard.press("Control+y");
  await page.keyboard.press("Control+y");
  await expect.poll(async () => plain(await load(request, id))).toEqual(moved);
});

test("B-056: route, heads, line and colour are saved, undone one by one, and survive a reload", async ({ page, request }) => {
  const id = await open(page, request, [sticky("a", 100, 250), sticky("b", 500, 350), arrow("l", "a", "b")]);
  const start = plain(await load(request, id));
  await pick(page, "l");
  const bar = page.getByRole("toolbar", { name: "Selection" });
  for (const name of ["Curved arrow", "Arrowhead at the start", "Arrowhead at the end", "Medium line", "Dashed line", "Arrow colour green"]) {
    await bar.getByRole("button", { name }).click();
    await expect(bar.getByRole("button", { name })).toHaveAttribute("aria-pressed", name.endsWith("end") ? "false" : "true");
  }
  await expect.poll(async () => (await load(request, id)).find((i) => i.id === "l")!.style).toEqual({ route: "curved", start: "arrow", end: "none", stroke: 3, line: "dashed", lineColor: "green" });
  await saved(page);
  await page.reload();
  await expect(page.locator('[data-item="l"] path:not(.hit)')).toHaveAttribute("marker-start", "url(#b-arrow-green-3)");
  await pick(page, "l");
  await bar.getByRole("button", { name: "Straight arrow" }).click();
  await page.keyboard.press("Control+z");
  await expect(page.locator('[data-item="l"] path:not(.hit)')).toHaveCount(1);
  // and back to a plain arrow by hand: nothing is left in what is stored
  for (const name of ["Straight arrow", "Arrowhead at the start", "Arrowhead at the end", "Thin line", "Dashed line", "Arrow colour gray"]) await bar.getByRole("button", { name }).click();
  await expect.poll(async () => plain(await load(request, id))).toEqual(start);
});

test("B-056: an end can be loosened and put on another item; a loose arrow moves, copies and comes back", async ({ page, request }) => {
  const id = await open(page, request, [sticky("a", 100, 150), sticky("b", 500, 150), sticky("c", 500, 350), arrow("l", "a", "b")]);
  const get = async () => (await load(request, id)).find((i) => i.id === "l")!;
  await pick(page, "l");
  const end = await centre(page, '[data-end="to"]');
  await drag(page, end, { x: end.x - 80, y: end.y + 120 }); // onto nothing
  await expect.poll(async () => (await get()).to_id).toBeNull();
  expect(await line(page, "l")).toEqual([expect.any(Number), expect.any(Number), 420, 320]);
  await drag(page, await centre(page, '[data-end="to"]'), await centre(page, '[data-item="c"]'));
  await expect.poll(async () => (await get()).to_id).toBe("c");
  expect((await get()).style).toEqual({ end: "arrow" }); // the old place is forgotten
  await page.keyboard.press("Control+z");
  await expect.poll(async () => (await get()).to_id).toBeNull();
  await page.keyboard.press("Control+z");
  await expect.poll(async () => plain([await get()])[0]).toMatchObject({ from_id: "a", to_id: "b", style: { end: "arrow" } });

  // an arrow drawn from nowhere to nowhere
  await page.keyboard.press("Escape");
  await page.keyboard.press("l");
  const o = (await page.locator(".board-stage").boundingBox())!;
  await drag(page, { x: o.x + 300, y: o.y + 520 }, { x: o.x + 450, y: o.y + 560 });
  await page.keyboard.press("v");
  await saved(page);
  const free = (await load(request, id)).find((i) => i.kind === "connector" && !i.from_id)!;
  const at = await line(page, free.id);
  const ends = await page.locator(`[data-item="${free.id}"] .hit`).boundingBox();
  const mid = { x: ends!.x + ends!.width / 2, y: ends!.y + ends!.height / 2 };
  await page.getByLabel("Snap").uncheck();
  await drag(page, mid, { x: mid.x + 40, y: mid.y - 20 });
  await expect.poll(() => line(page, free.id)).toEqual([at[0]! + 40, at[1]! - 20, at[2]! + 40, at[3]! - 20]);
  await page.keyboard.press("Control+z");
  await expect.poll(() => line(page, free.id)).toEqual(at);
  await page.keyboard.press("Control+c");
  await page.keyboard.press("Control+v");
  await expect(page.locator(".b-link")).toHaveCount(3);
  await saved(page);
  await page.reload();
  await expect(page.locator(".b-link")).toHaveCount(3);
});

test("B-055: quick connect: drag a dot to link, click one for a linked item, and the same from the keyboard", async ({ page, request }) => {
  const id = await open(page, request, [sticky("a", 150, 200), sticky("b", 600, 400)]);
  const start = plain(await load(request, id));
  await page.locator('[data-item="a"]').hover();
  await expect(page.locator(".b-dot")).toHaveCount(4);
  await drag(page, await centre(page, ".b-dot.right"), await centre(page, '[data-item="b"]'));
  await expect.poll(async () => (await load(request, id)).filter((i) => i.kind === "connector").map((i) => [i.from_id, i.to_id])).toEqual([["a", "b"]]);
  await page.keyboard.press("Control+z");
  await expect.poll(async () => plain(await load(request, id))).toEqual(start);
  // a click: a copy without its words, joined, ready to type
  await page.locator('[data-item="a"]').hover();
  const dot = await centre(page, ".b-dot.right");
  await page.mouse.click(dot.x, dot.y);
  await page.getByLabel("Edit text").fill("Next");
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await load(request, id)).find((i) => i.text === "Next")).toMatchObject({ kind: "sticky", x: 390, y: 200, w: 160, h: 100, color: "blue" });
  const next = (await load(request, id)).find((i) => i.text === "Next")!;
  expect((await load(request, id)).find((i) => i.kind === "connector")).toMatchObject({ from_id: "a", to_id: next.id });
  // the keyboard: Ctrl+arrow adds a linked item on that side
  await page.locator(`[data-item="${next.id}"]`).focus();
  await page.keyboard.press("Control+ArrowDown");
  await page.getByLabel("Edit text").fill("Below");
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await load(request, id)).find((i) => i.text === "Below")).toMatchObject({ x: 390, y: 380 });
  await page.keyboard.press("Control+z"); // the words
  await page.keyboard.press("Control+z"); // the item and its arrow, in one step
  await expect.poll(async () => (await load(request, id)).length).toBe(4);
});
