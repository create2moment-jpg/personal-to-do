import { expect, test, type APIRequestContext, type CDPSession, type Page } from "@playwright/test";

const sticky = (id: string, x: number, y: number) => ({ id, kind: "sticky", x, y, w: 180, h: 140, text: `Note ${id}`, color: "yellow" });
async function open(page: Page, request: APIRequestContext) {
  const b = (await (await request.post("/api/boards", { data: { title: `Zoom ${Date.now().toString(36)}` } })).json()) as { id: string };
  await request.post(`/api/boards/${b.id}/changes`, { data: { upserts: [sticky("a", 200, 200), sticky("b", 700, 400)] } });
  await page.goto(`/#/boards/${b.id}`);
  await expect(page.locator('[data-item="a"]')).toBeVisible();
  return b.id;
}
const canvas = (page: Page) => page.getByRole("application", { name: "Board canvas" });
const percent = async (page: Page) => Number((await page.locator(".b-zoom-pct").textContent())!.replace("%", ""));
/** Where the board is right now, as it is painted. */
const view = (page: Page) => page.locator(".board-world").evaluate((el) => {
  const m = new DOMMatrix(getComputedStyle(el).transform);
  return { x: m.e, y: m.f, zoom: m.a, will: (el as HTMLElement).style.willChange };
});
/** The same wheel events a trackpad or mouse makes; returns whether every one was kept from the page. */
const wheel = (page: Page, deltas: number[], at: { x: number; y: number }, init: object = {}) =>
  canvas(page).evaluate(
    (el, a) => {
      const r = el.getBoundingClientRect();
      return a.deltas.map((d) => {
        const e = new WheelEvent("wheel", { bubbles: true, cancelable: true, ctrlKey: true, deltaY: d, clientX: r.left + a.at.x, clientY: r.top + a.at.y, ...a.init });
        el.dispatchEvent(e);
        return e.defaultPrevented;
      });
    },
    { deltas, at, init },
  );
/** The gesture is over: first the frame that paints it (before that, the board still looks at rest), then the moment it settles. */
const rest = async (page: Page) => {
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await expect.poll(async () => (await view(page)).will).toBe("");
};

test("B-053: a pinch zooms by the size of the gesture around the pointer, and never the page", async ({ page, request }) => {
  await open(page, request);
  const at = { x: 500, y: 300 };
  const before = await view(page);
  expect((await wheel(page, Array(10).fill(-2), at)).every(Boolean)).toBe(true);
  await rest(page);
  const a = await view(page);
  expect(a.zoom / before.zoom).toBeCloseTo(Math.exp(0.2), 3);
  expect((at.x - a.x) / a.zoom).toBeCloseTo((at.x - before.x) / before.zoom, 0);
  expect((at.y - a.y) / a.zoom).toBeCloseTo((at.y - before.y) / before.zoom, 0);
  await wheel(page, [-1], at);
  await rest(page);
  expect((await view(page)).zoom / a.zoom).toBeCloseTo(Math.exp(0.01), 3); // a small movement, a small zoom
  expect(await percent(page)).toBe(Math.round((await view(page)).zoom * 100));
  // the limits are as before
  await wheel(page, Array(80).fill(-30), at);
  await rest(page);
  expect(await percent(page)).toBe(400);
  await wheel(page, Array(80).fill(30), at);
  await rest(page);
  expect(await percent(page)).toBe(10);
});

test("B-053: a mouse wheel notch is one even step; a wheel without Ctrl pans; the view is kept", async ({ page, request }) => {
  await open(page, request);
  const z = (await view(page)).zoom;
  await wheel(page, [-120], { x: 400, y: 300 });
  await rest(page);
  expect((await view(page)).zoom / z).toBeCloseTo(1.1, 3);
  await wheel(page, [120, 120], { x: 400, y: 300 });
  await rest(page);
  expect((await view(page)).zoom / z).toBeCloseTo(1 / 1.1, 3);
  const b = await view(page);
  await wheel(page, [40], { x: 400, y: 300 }, { ctrlKey: false, deltaX: 25 });
  await rest(page);
  const c = await view(page);
  expect([Math.round(c.x - b.x), Math.round(c.y - b.y)]).toEqual([-25, -40]);
  await page.waitForTimeout(1600); // the view is saved a moment later
  await page.reload();
  await expect(page.locator('[data-item="a"]')).toBeVisible();
  await expect.poll(async () => Math.round((await view(page)).x)).toBe(Math.round(c.x));
});

test("B-053: what lies over the board moves with it while it zooms", async ({ page, request }) => {
  await open(page, request);
  await page.locator('[data-item="b"]').click();
  const bar = page.getByRole("toolbar", { name: "Selection" });
  await expect(bar).toBeVisible();
  const gap = async () => {
    const [b, i] = [(await bar.boundingBox())!, (await page.locator('[data-item="b"]').boundingBox())!];
    return [Math.round(b.x - i.x) + 0, Math.round(b.y - i.y) + 0]; // (+ 0: never -0)
  };
  const was = await gap();
  // read in the same task as the painted frame, before React has drawn anything
  await wheel(page, [-10, -10], { x: 300, y: 200 });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
  expect(await gap()).toEqual(was);
  await rest(page);
  expect(await gap()).toEqual(was);
});

test("B-053: buttons and keys zoom around the middle, and at once with reduced motion", async ({ page, request }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await open(page, request);
  const p = await percent(page);
  await page.getByRole("button", { name: "Zoom in", exact: true }).click();
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  expect((await view(page)).zoom).toBeCloseTo((p / 100) * 1.2, 3);
  await page.keyboard.press("-");
  await expect.poll(() => percent(page)).toBe(p);
});

test("B-053: a click right after zooming hits what is under the pointer", async ({ page, request }) => {
  await open(page, request);
  await wheel(page, [-120, -120, -120], { x: 0, y: 0 });
  // the glide is still running: place a sticky and compare with where it was clicked once everything rests
  const c = (await canvas(page).boundingBox())!;
  await page.mouse.dblclick(c.x + 500, c.y + 650);
  await page.getByLabel("Edit text").fill("placed");
  await page.keyboard.press("Escape");
  await rest(page);
  const s = (await page.locator(".b-sticky", { hasText: "placed" }).boundingBox())!;
  expect(Math.abs(s.x + s.width / 2 - (c.x + 500))).toBeLessThan(12);
  expect(Math.abs(s.y + s.height / 2 - (c.y + 650))).toBeLessThan(12);
});

test.describe("touch", () => {
  test.use({ hasTouch: true });
  const touch = (cdp: CDPSession, type: "touchStart" | "touchMove" | "touchEnd", pts: [number, number][]) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });

  test("B-053: two fingers zoom and pan, and nothing is moved or added", async ({ page, request, context }) => {
    const id = await open(page, request);
    const cdp = await context.newCDPSession(page);
    const c = (await canvas(page).boundingBox())!;
    const it = (await page.locator('[data-item="a"]').boundingBox())!;
    const before = await view(page);
    // the first finger lands on an item and starts to drag it, then the second one comes down
    const f = [it.x + 90, it.y + 70] as [number, number];
    await touch(cdp, "touchStart", [f]);
    await touch(cdp, "touchMove", [[f[0] + 30, f[1]]]);
    const start: [number, number][] = [[f[0] + 30, f[1]], [f[0] + 230, f[1]]];
    await touch(cdp, "touchStart", start);
    for (let n = 1; n <= 10; n++) await touch(cdp, "touchMove", [[start[0]![0] - 5 * n, start[0]![1] + 6 * n], [start[1]![0] + 5 * n, start[1]![1] + 6 * n]]);
    await touch(cdp, "touchEnd", []);
    await rest(page);
    const after = await view(page);
    expect(after.zoom / before.zoom).toBeCloseTo(1.5, 1);
    const mid = { x: start[0]![0] + 100 - c.x, y: start[0]![1] - c.y };
    expect((mid.x - after.x) / after.zoom).toBeCloseTo((mid.x - before.x) / before.zoom, -1);
    expect((mid.y + 60 - after.y) / after.zoom).toBeCloseTo((mid.y - before.y) / before.zoom, -1);
    const items = async () => ((await (await request.get(`/api/boards/${id}`)).json()).items as { id: string; x: number; y: number }[]).filter((i) => i.id === "a").map((i) => [i.x, i.y]);
    await page.waitForTimeout(800);
    expect(await items()).toEqual([[200, 200]]);
    expect(await page.locator(".b-item").count()).toBe(2);
    // with the sticky tool a pinch adds nothing, a tap adds one
    await page.getByRole("button", { name: /^Sticky note/ }).click();
    await touch(cdp, "touchStart", [[c.x + 300, c.y + 600]]);
    await touch(cdp, "touchStart", [[c.x + 300, c.y + 600], [c.x + 400, c.y + 600]]);
    await touch(cdp, "touchEnd", []);
    await page.waitForTimeout(200);
    expect(await page.locator(".b-item").count()).toBe(2);
    await page.touchscreen.tap(c.x + 300, c.y + 650);
    await expect(page.locator(".b-item")).toHaveCount(3);
    await expect(page.getByLabel("Edit text")).toBeFocused();
  });

  test("a first finger on a toolbar and a second one on an item: the item stays where it is", async ({ page, request, context }) => {
    const id = await open(page, request);
    const cdp = await context.newCDPSession(page);
    const it = (await page.locator('[data-item="a"]').boundingBox())!;
    await page.touchscreen.tap(it.x + 90, it.y + 70);
    for (const name of ["Selection", "Board tools"]) {
      const bar = (await page.getByRole("toolbar", { name }).boundingBox())!;
      const first: [number, number] = [bar.x + 3, bar.y + 3];
      const second: [number, number] = [it.x + 90, it.y + 70];
      await touch(cdp, "touchStart", [first]);
      await touch(cdp, "touchStart", [first, second]);
      for (let n = 1; n <= 5; n++) await touch(cdp, "touchMove", [first, [second[0] + 10 * n, second[1]]]);
      await touch(cdp, "touchEnd", []);
      await rest(page);
    }
    await page.waitForTimeout(800);
    const items = (await (await request.get(`/api/boards/${id}`)).json()).items as { id: string; x: number; y: number }[];
    expect(items.filter((i) => i.id === "a").map((i) => [i.x, i.y])).toEqual([[200, 200]]);
  });
});

test("B-053: the dots stay under the board's items, and text is sharp again once a zoom rests", async ({ page, request }) => {
  await open(page, request);
  // where a dot column is on the screen, against the board's own 20-unit grid
  const offset = () => page.evaluate(() => {
    const m = new DOMMatrix(getComputedStyle(document.querySelector(".board-world")!).transform);
    const d = document.querySelector<HTMLElement>(".board-dots")!;
    const cell = 20 * m.a;
    const r = d.getBoundingClientRect();
    const stage = d.parentElement!.getBoundingClientRect();
    const off = (((r.left - stage.left - m.e) % cell) + cell) % cell;
    return { off: Math.min(off, cell - off), covers: r.left <= stage.left && r.top <= stage.top && r.right >= stage.right && r.bottom >= stage.bottom };
  });
  for (const deltas of [[-20, -20, -20, -20], Array(12).fill(20), [-5, 5]]) {
    await wheel(page, deltas, { x: 640, y: 320 });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
    const moving = await offset();
    expect(moving.off).toBeLessThan(0.1);
    expect(moving.covers).toBe(true);
    await rest(page); // no scaled picture is left behind
    const still = await offset();
    expect(still.off).toBeLessThan(0.1);
    expect(still.covers).toBe(true);
  }
});
