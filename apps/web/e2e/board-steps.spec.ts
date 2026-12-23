import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

type Item = { id: string; kind: string; text: string; x: number; y: number; style: Record<string, unknown>; updated_at?: string };
const frame = (id: string, x: number, y: number, text: string, extra = {}) => ({ id, kind: "frame", x, y, w: 800, h: 450, z: 0, text, color: "gray", ...extra });
const box = (id: string, x: number, y: number, text: string, extra = {}) => ({ id, kind: "shape", x, y, w: 160, h: 80, z: 1, text, color: "blue", style: { shape: "rect" }, ...extra });
const arrow = (id: string, from: string, to: string) => ({ id, kind: "connector", x: 0, y: 0, w: 0, h: 0, z: 2, text: "", from_id: from, to_id: to, style: { end: "arrow" } });
const load = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/boards/${id}`)).json()).items as Item[]).map(({ updated_at: _u, ...i }) => i).sort((a, b) => a.id.localeCompare(b.id));
const steps = async (request: APIRequestContext, id: string) => Object.fromEntries((await load(request, id)).filter((i) => i.style.step !== undefined).map((i) => [i.id, i.style.step]));

async function make(request: APIRequestContext, upserts: object[]) {
  const b = (await (await request.post("/api/boards", { data: { title: `Steps ${Date.now().toString(36)}` } })).json()) as { id: string };
  const r = await request.post(`/api/boards/${b.id}/changes`, { data: { upserts, deletes: [] } });
  expect(r.ok()).toBeTruthy();
  return b.id;
}
const flow = [
  frame("f1", 0, 0, "How an order goes"),
  box("order", 40, 60, "Order arrives"),
  box("check", 320, 60, "Check stock"),
  box("ship", 600, 60, "Ship it"),
  box("note", 320, 280, "Ask for feedback"),
  arrow("a1", "order", "check"),
  arrow("a2", "check", "ship"),
];
/** The toolbar of the frame: a click on its empty part selects it. */
async function openSteps(page: Page, frameId = "f1") {
  await page.locator(`[data-item="${frameId}"]`).click({ position: { x: 14, y: 14 } });
  await page.getByRole("toolbar", { name: "Selection" }).getByRole("button", { name: "Steps" }).click();
  return page.getByRole("toolbar", { name: "Steps" });
}
const numbers = (page: Page) => page.locator(".b-step-no").evaluateAll((els) => Object.fromEntries(els.map((e) => [e.getAttribute("aria-label")!.replace(/^.*?: [^:]+: /, ""), e.textContent])));

test("steps: proposed along the arrows, changed by clicking, undone, and kept", async ({ page, request }) => {
  const id = await make(request, flow);
  await page.goto(`/#/boards/${id}`);
  await expect(page.locator(".b-shape")).toHaveCount(4);
  const before = await load(request, id);
  const bar = await openSteps(page);
  await expect(page.locator(".b-step-no")).toHaveCount(0);
  await bar.getByRole("button", { name: "Show one by one" }).click();
  await expect.poll(() => numbers(page)).toEqual({ "Order arrives": "1", "Check stock": "2", "Ship it": "3", "Ask for feedback": "4" });
  await expect.poll(() => steps(request, id)).toEqual({ order: 1, check: 2, ship: 3, note: 4 });

  // click in the order wanted: the clicked item is next, nothing moves on the board
  await page.locator('[data-step-item="note"]').click();
  await page.locator('[data-step-item="ship"]').click();
  await expect.poll(() => numbers(page)).toEqual({ "Ask for feedback": "1", "Ship it": "2", "Order arrives": "3", "Check stock": "4" });
  // join, take out, move
  await bar.getByRole("button", { name: "Together with the one before" }).click();
  await expect.poll(() => numbers(page)).toEqual({ "Ask for feedback": "1", "Ship it": "1", "Order arrives": "2", "Check stock": "3" });
  await bar.getByRole("button", { name: "Always there" }).click();
  await expect.poll(() => numbers(page)).toEqual({ "Ask for feedback": "1", "Ship it": "–", "Order arrives": "2", "Check stock": "3" });
  await page.getByRole("button", { name: /^Step 3: .*Check stock$/ }).click(); // chosen, not moved
  await expect.poll(() => numbers(page)).toEqual({ "Ask for feedback": "1", "Ship it": "–", "Order arrives": "2", "Check stock": "3" });
  await bar.getByRole("button", { name: "Show earlier" }).click();
  await expect.poll(() => steps(request, id)).toEqual({ note: 1, check: 2, order: 3 });

  // one undo step per change, all the way back to before there were steps
  for (let n = 0; n < 6; n++) await page.keyboard.press("Control+z");
  await expect.poll(() => load(request, id)).toEqual(before);
  await expect(page.getByRole("button", { name: "Show one by one" })).toBeVisible();
  await page.keyboard.press("Control+Shift+z");
  await expect.poll(() => steps(request, id)).toEqual({ order: 1, check: 2, ship: 3, note: 4 });

  // kept after a reload
  await page.reload();
  await openSteps(page);
  await expect.poll(() => numbers(page)).toEqual({ "Order arrives": "1", "Check stock": "2", "Ship it": "3", "Ask for feedback": "4" });
  await page.keyboard.press("Escape");
  await expect(page.locator(".b-step-no")).toHaveCount(0);
});

test("steps: a group counts once, a pinned item stays, a copy of the frame has the steps", async ({ page, request }) => {
  const id = await make(request, [
    frame("f1", 0, 0, "Plan"),
    box("title", 40, 30, "Title", { style: { shape: "rect", pinned: true } }),
    box("a", 40, 160, "A", { style: { shape: "rect", group: "g1" } }),
    box("b", 240, 160, "B", { style: { shape: "rect", group: "g1" } }),
    box("c", 500, 160, "C"),
  ]);
  await page.goto(`/#/boards/${id}`);
  const bar = await openSteps(page);
  await bar.getByRole("button", { name: "Show one by one" }).click();
  await expect.poll(() => steps(request, id)).toEqual({ a: 1, b: 1, c: 2 });
  await page.locator('[data-step-item="title"]').click();
  await expect.poll(() => steps(request, id)).toEqual({ title: 1, a: 2, b: 2, c: 3 });
  const where = (await load(request, id)).map((i) => [i.id, i.x, i.y]);
  expect(where).toContainEqual(["title", 40, 30]);
  await bar.getByRole("button", { name: "Done" }).click();
  await page.locator(".board-stage").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Control+d");
  await expect.poll(async () => Object.values(await steps(request, id)).sort()).toEqual([1, 1, 2, 2, 2, 2, 3, 3]);
});
