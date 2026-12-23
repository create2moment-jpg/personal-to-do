import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

type Item = { id: string; kind: string; x: number; y: number; w: number; h: number; style: Record<string, unknown>; updated_at?: string };
const sticky = (id: string, x: number, y: number, w = 160, h = 90, extra: object = {}) => ({ id, kind: "sticky", x, y, w, h, z: 1, text: `Step ${id}`, color: "blue", ...extra });
const arrow = (id: string, from: string, to: string, extra: object = {}) => ({ id, kind: "connector", x: 0, y: 0, w: 0, h: 0, z: 2, text: "", from_id: from, to_id: to, style: { end: "arrow" }, ...extra });

async function open(page: Page, request: APIRequestContext, upserts: object[], smart: boolean) {
  await page.addInitScript((on) => {
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    if (on) localStorage.setItem("ppos-board-smart", "1");
  }, smart);
  const b = (await (await request.post("/api/boards", { data: { title: `Smart ${Date.now().toString(36)}` } })).json()) as { id: string };
  expect((await request.post(`/api/boards/${b.id}/changes`, { data: { upserts } })).status()).toBe(200);
  await page.goto(`/#/boards/${b.id}`);
  await expect(page.locator('[data-item="a"]')).toBeVisible();
  return b.id;
}
const load = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/boards/${id}`)).json()).items as Item[]).map(({ updated_at: _u, ...i }) => i).sort((a, b) => a.id.localeCompare(b.id));
const at = async (request: APIRequestContext, id: string, item: string) => (await load(request, id)).find((i) => i.id === item)!;
const saved = (page: Page) => expect(page.locator(".board-save")).toHaveText("Saved");
/** Drag an item by this much (screen pixels are board units at the start), placed freely. */
async function move(page: Page, id: string, dx: number, dy: number) {
  const r = (await page.locator(`[data-item="${id}"]`).boundingBox())!;
  await page.keyboard.down("Control");
  await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
  await page.mouse.down();
  await page.mouse.move(r.x + r.width / 2 + dx, r.y + r.height / 2 + dy, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.up("Control");
}
const chip = (page: Page) => page.locator(".b-smart-chip");
const smartSwitch = (page: Page) => page.getByRole("checkbox", { name: "Smart drawing" });
const ROW = [sticky("a", 100, 150), sticky("b", 340, 150), sticky("c", 580, 260)];

test("off means off: nothing is suggested, offered or fitted", async ({ page, request }) => {
  const id = await open(page, request, [...ROW, arrow("l", "a", "b")], false);
  await expect(smartSwitch(page)).not.toBeChecked();
  await move(page, "c", 0, -96); // nearly in the row
  await page.waitForTimeout(1600);
  await expect(chip(page)).toHaveCount(0);
  await expect(page.locator(".b-ghost")).toHaveCount(0);
  await page.locator('[data-item="a"]').click();
  await page.locator('[data-item="b"]').click({ modifiers: ["Shift"] });
  await expect(page.getByRole("toolbar", { name: "Selection" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Fit arrows|Tidy drawing/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await saved(page);
  expect((await load(request, id)).filter((i) => i.style.fit)).toEqual([]);
});

test("a suggestion moves nothing until it is applied, and Undo is exact", async ({ page, request }) => {
  const id = await open(page, request, ROW, false);
  await smartSwitch(page).check();
  await page.waitForTimeout(1400);
  await expect(chip(page)).toHaveCount(0); // turning it on says nothing about what was there
  await move(page, "c", 0, -96);
  await expect(chip(page)).toContainText("Line up these 3");
  await expect(page.locator(".b-ghost rect")).toHaveCount(1);
  await saved(page);
  const moved = await load(request, id);
  expect(moved[2]!.y).toBe(164);
  // never over the items it is about
  const c = (await chip(page).boundingBox())!;
  for (const n of ["a", "b", "c"]) {
    const r = (await page.locator(`[data-item="${n}"]`).boundingBox())!;
    expect(c.x < r.x + r.width && c.x + c.width > r.x && c.y < r.y + r.height && c.y + c.height > r.y).toBe(false);
  }
  // one sticky is selected: Tab is the mind map's, and the chip does not claim it
  await expect(chip(page).locator("kbd")).toHaveCount(0);
  await chip(page).getByRole("button", { name: "Apply" }).click();
  await expect.poll(async () => (await at(request, id, "c")).y).toBe(150);
  await page.waitForTimeout(1400);
  await page.keyboard.press("Control+z");
  await expect.poll(() => load(request, id)).toEqual(moved);
  await page.waitForTimeout(1400);
  await expect(chip(page)).toHaveCount(0); // taken back: not offered again
});

test("Tab keeps what it does, and applies only where it would do nothing else", async ({ page, request }) => {
  const id = await open(page, request, [sticky("a", 100, 150), sticky("b", 340, 260), sticky("c", 580, 260)], true);
  await page.getByRole("checkbox", { name: "Snap" }).uncheck();
  await page.locator('[data-item="b"]').click();
  await page.locator('[data-item="c"]').click({ modifiers: ["Shift"] });
  const r = (await page.locator('[data-item="c"]').boundingBox())!;
  await page.mouse.move(r.x + 80, r.y + 45);
  await page.mouse.down();
  await page.mouse.move(r.x + 80, r.y - 51, { steps: 6 }); // two move together
  await page.mouse.up();
  await expect(chip(page).locator("kbd")).toHaveText("Tab");
  // on a control, Tab moves on
  await page.getByRole("button", { name: "Zoom in" }).focus();
  await expect(chip(page).locator("kbd")).toHaveCount(0);
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Fit to content" })).toBeFocused();
  await saved(page);
  expect((await at(request, id, "c")).y).toBe(164);
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await expect(chip(page).locator("kbd")).toHaveText("Tab");
  await page.keyboard.press("Tab");
  await expect.poll(async () => (await at(request, id, "c")).y).toBe(150);
  // one sticky: Tab adds a mind-map child, as ever
  await page.keyboard.press("Escape");
  await move(page, "c", 0, 14);
  await expect(chip(page)).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(page.locator(".b-sticky")).toHaveCount(4);
});

test("turned down stays turned down, Escape too, and after three it is quiet until the board is opened again", async ({ page, request }) => {
  test.slow(); // several waits of more than a second each
  const id = await open(page, request, ROW, true);
  await move(page, "c", 0, -96);
  await chip(page).getByRole("button", { name: "No" }).click();
  await page.waitForTimeout(1400);
  await expect(chip(page)).toHaveCount(0);
  await move(page, "c", 0, 4);
  await expect(chip(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(chip(page)).toHaveCount(0);
  await move(page, "c", 0, 4);
  await chip(page).getByRole("button", { name: "No" }).click();
  await move(page, "c", 0, 4);
  await page.waitForTimeout(1600);
  await expect(chip(page)).toHaveCount(0);
  await saved(page);
  expect((await at(request, id, "c")).y).toBe(176); // nothing was moved for them
  await page.reload();
  await expect(page.locator('[data-item="a"]')).toBeVisible();
  await move(page, "c", 0, -3);
  await expect(chip(page)).toBeVisible();
});

test("new arrows are fitted while it is on, and follow and fit again", async ({ page, request }) => {
  const id = await open(page, request, [sticky("a", 100, 150), sticky("b", 500, 360)], true);
  await page.locator('[data-item="a"]').click();
  await page.locator('[data-item="b"]').click({ modifiers: ["Shift"] });
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await saved(page);
  const l = (await load(request, id)).find((i) => i.kind === "connector")!;
  expect(l.style.fit).toBe(1);
  const d = () => page.locator(`[data-item="${l.id}"] path:not(.hit)`).getAttribute("d");
  const elbow = await d();
  expect(elbow).toContain("Q"); // a corner
  await move(page, "b", 0, -210); // in line now
  await expect.poll(d).toMatch(/^M260,195 L500,195$/);
  // picking a route by hand ends the fitting
  await page.keyboard.press("Escape");
  await page.locator(`[data-item="${l.id}"] .hit`).click({ force: true });
  await page.getByRole("button", { name: "Curved arrow" }).click();
  await saved(page);
  expect((await at(request, id, l.id)).style).toEqual({ end: "arrow", route: "curved" });
});

test("Fit arrows and Tidy drawing show a preview first; pinned stays", async ({ page, request }) => {
  const items = [sticky("a", 100, 150), sticky("b", 340, 162, 170, 96), sticky("c", 640, 146), sticky("p", 100, 420, 160, 90, { style: { pinned: true } }), arrow("l", "a", "c"), arrow("m", "p", "b")];
  const id = await open(page, request, items, true);
  const before = await load(request, id);
  await page.keyboard.press("Control+a");
  await page.getByRole("button", { name: "Fit arrows" }).click();
  await expect(chip(page)).toContainText("Fit these arrows");
  await expect(page.locator(".b-ghost-arrow").first()).toBeVisible();
  await chip(page).getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Tidy drawing" }).click();
  await expect(chip(page)).toContainText("Tidy this drawing");
  await page.waitForTimeout(600);
  expect(await load(request, id)).toEqual(before);
  await page.keyboard.press("Tab"); // nothing has the focus and several items are selected
  await saved(page);
  const after = await load(request, id);
  const [a, b, c, p] = ["a", "b", "c", "p"].map((n) => after.find((i) => i.id === n)!);
  expect(new Set([a!, b!, c!].map((i) => i.y + i.h / 2)).size).toBe(1);
  expect([p!.x, p!.y]).toEqual([100, 420]);
  expect(after.filter((i) => i.style.fit)).toHaveLength(2);
  await expect(page.getByRole("button", { name: "Tidy drawing" })).toBeVisible();
  await page.keyboard.press("Control+z");
  await expect.poll(() => load(request, id)).toEqual(before);
});

test("dragging on a board with 500 items is not slower with it on", async ({ page, request }) => {
  const items: object[] = Array.from({ length: 500 }, (_, n) => sticky(n ? `n${n}` : "a", (n % 25) * 220, Math.floor(n / 25) * 140));
  for (let n = 0; n < 200; n++) items.push(arrow(`l${n}`, n ? `n${2 * n}` : "a", `n${2 * n + (n % 7) * 26 + 1}`));
  const id = await open(page, request, items.slice(0, 500), false);
  await request.post(`/api/boards/${id}/changes`, { data: { upserts: items.slice(500) } });
  await page.reload();
  await expect(page.locator('[data-item="l0"]')).toHaveCount(1);
  /** Milliseconds per pointer move while an item is dragged: from the event to the next painted frame. */
  const time = async () => {
    const r = (await page.locator('[data-item="a"]').boundingBox())!;
    await page.mouse.move(r.x + 40, r.y + 40);
    await page.mouse.down();
    await page.mouse.move(r.x + 50, r.y + 50);
    const t = Date.now();
    for (let n = 0; n < 40; n++) await page.mouse.move(r.x + 50 + (n % 2) * 6, r.y + 50);
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    const each = (Date.now() - t) / 40;
    await page.mouse.up();
    await page.waitForTimeout(1500);
    return each;
  };
  await time();
  const off = await time();
  await smartSwitch(page).check();
  const on = await time();
  // and with the 200 arrows fitted
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+a");
  await page.getByRole("button", { name: "Fit arrows" }).click();
  await chip(page).getByRole("button", { name: "Apply" }).click();
  await page.keyboard.press("Escape");
  await saved(page);
  const fitted = await time();
  console.log(`drag, per move: off ${off.toFixed(1)} ms, on ${on.toFixed(1)} ms, on with 200 fitted arrows ${fitted.toFixed(1)} ms`);
  expect(on).toBeLessThan(off * 1.4 + 8);
  expect(fitted).toBeLessThan(off * 1.6 + 20);
});
