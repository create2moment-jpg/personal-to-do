import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const PASSWORD = "office secret 42"; // the same as lock.spec.ts: the specs share one server
type Item = { id: string; kind: string; x: number; y: number; w: number; h: number; text: string; color: string | null; style: Record<string, unknown>; from_id: string | null; to_id: string | null; updated_at?: string };
const item = (id: string, kind: string, x: number, y: number, w = 160, h = 90, extra: object = {}) => ({ id, kind, x, y, w, h, z: kind === "frame" ? 0 : 1, text: `Step ${id}`, color: kind === "sticky" ? "blue" : null, ...extra });
const ROW = [item("f", "frame", 60, 100, 520, 260, { text: "One" }), item("a", "sticky", 100, 150), item("b", "sticky", 360, 150)];

async function open(page: Page, request: APIRequestContext, upserts: object[] = ROW) {
  const b = (await (await request.post("/api/boards", { data: { title: `Helps ${Date.now().toString(36)}` } })).json()) as { id: string };
  expect((await request.post(`/api/boards/${b.id}/changes`, { data: { upserts } })).status()).toBe(200);
  await page.goto(`/#/boards/${b.id}`);
  await expect(page.locator('[data-item="a"]')).toBeVisible();
  return b.id;
}
/** The size of the PNG on the clipboard, or null. */
const clipboardPicture = (page: Page) =>
  page.evaluate(async () => {
    try {
      for (const i of await navigator.clipboard.read()) {
        if (!i.types.includes("image/png")) continue;
        const bmp = await createImageBitmap(await i.getType("image/png"));
        return { w: bmp.width, h: bmp.height };
      }
    } catch {
      /* it changed while being read: ask again */
    }
    return null;
  });
const menu = (page: Page) => page.getByRole("menu", { name: "Selection actions" });

test.describe("copy as picture", () => {
  test.use({ permissions: ["clipboard-read", "clipboard-write"] });

  test("the right-click menu copies the selection, the keys copy a frame", async ({ page, request }) => {
    await open(page, request);
    await page.locator('[data-item="a"]').click({ button: "right" });
    await expect(menu(page)).toBeVisible();
    await expect(page.locator('[data-item="a"]')).toHaveClass(/\bsel\b/);
    await menu(page).getByRole("menuitem", { name: /^Copy as picture Ctrl/ }).click();
    await expect(page.getByText("Picture copied")).toBeVisible();
    expect(await clipboardPicture(page)).toEqual({ w: (160 + 80) * 2, h: (90 + 80 + 20) * 2 });

    await page.keyboard.press("Escape");
    await page.locator(".b-frame").click({ position: { x: 8, y: 8 } });
    await page.keyboard.press("Control+Shift+C");
    await expect.poll(() => clipboardPicture(page)).toEqual({ w: 1040, h: 520 });
  });

  test("Escape closes the menu; an empty board with nothing selected keeps the browser's own", async ({ page, request }) => {
    await open(page, request);
    await page.locator('[data-item="b"]').click({ button: "right" });
    await expect(menu(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu(page)).toHaveCount(0);
    await page.keyboard.press("Escape");
    await page.mouse.click(900, 600, { button: "right" });
    await expect(menu(page)).toHaveCount(0);
  });

  test("where the browser refuses the clipboard, the file is offered", async ({ page, request }) => {
    await page.addInitScript(() => {
      navigator.clipboard.write = () => Promise.reject(new DOMException("no", "NotAllowedError"));
    });
    await open(page, request);
    await page.locator('[data-item="a"]').click();
    await page.keyboard.press("Control+Shift+C");
    const file = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download" }).click();
    expect((await file).suggestedFilename()).toMatch(/^Helps .*\.png$/);
  });

  test("a locked board asks first", async ({ page, request }) => {
    const s = (await (await request.get("/api/lock")).json()) as { configured: boolean };
    await request.post(s.configured ? "/api/lock/unlock" : "/api/lock/setup", { data: { password: PASSWORD } });
    const id = await open(page, request);
    expect((await request.post(`/api/boards/${id}/lock`)).status()).toBe(200);
    await page.reload();
    await page.locator('[data-item="a"]').click();
    await page.evaluate(() => navigator.clipboard.writeText("before"));
    await page.keyboard.press("Control+Shift+C");
    const ask = page.getByRole("dialog", { name: "Copy from a locked board?" });
    await ask.getByRole("button", { name: "Cancel" }).click();
    expect(await clipboardPicture(page)).toBeNull();
    await page.keyboard.press("Control+Shift+C");
    await ask.getByRole("button", { name: "Copy" }).click();
    await expect.poll(() => clipboardPicture(page)).not.toBeNull();
    await request.post("/api/lock/lock");
  });
});

const load = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/boards/${id}`)).json()).items as Item[]).map(({ updated_at: _u, ...i }) => i).sort((a, b) => a.id.localeCompare(b.id));
const by = async (request: APIRequestContext, id: string) => Object.fromEntries((await load(request, id)).map((i) => [i.id, i]));
const saved = (page: Page) => expect(page.locator(".board-save")).toHaveText("Saved");

test("the look goes from one item to others of another kind, in one step", async ({ page, request }) => {
  const id = await open(page, request, [
    item("a", "sticky", 100, 150, 160, 90, { color: "pink", style: { font: "serif", size: "l", votes: 2 } }),
    item("b", "shape", 360, 150, 200, 110, { style: { shape: "ellipse" } }),
    item("c", "text", 100, 320),
  ]);
  const before = await load(request, id);
  await page.locator('[data-item="a"]').click();
  await page.keyboard.press("Control+Alt+c");
  await expect(page.getByText("Look copied")).toBeVisible();
  await page.locator('[data-item="b"]').click();
  await page.locator('[data-item="c"]').click({ modifiers: ["Shift"] });
  await page.keyboard.press("Control+Alt+v");
  await expect.poll(async () => (await by(request, id)).b!.color).toBe("pink");
  const got = await by(request, id);
  expect(got.b).toMatchObject({ w: 200, h: 110, text: "Step b", style: { shape: "ellipse", font: "serif", size: "l", align: "left", valign: "top" } });
  expect(got.c!.style).toEqual({ font: "serif", textSize: "l" });
  expect(got.b!.style.votes).toBeUndefined();
  await page.keyboard.press("Control+z");
  await expect.poll(() => load(request, id)).toEqual(before);
});

test("a sticky becomes a diamond with its arrow and words, grows, and Undo brings it back", async ({ page, request }) => {
  const words = "**Decide** whether the plan still holds after the review with everyone";
  const id = await open(page, request, [
    item("a", "sticky", 100, 150, 160, 100, { text: words }),
    item("b", "sticky", 460, 150),
    item("l", "connector", 0, 0, 0, 0, { text: "", from_id: "a", to_id: "b", style: { end: "arrow" } }),
  ]);
  const before = await load(request, id);
  await page.locator('[data-item="a"]').click({ button: "right" });
  await expect(menu(page).getByRole("menuitem", { name: "Change to sticky note" })).toHaveCount(0);
  await menu(page).getByRole("menuitem", { name: "Change to diamond" }).click();
  await expect.poll(async () => (await by(request, id)).a!.kind).toBe("shape");
  const got = await by(request, id);
  expect(got.a).toMatchObject({ text: words, color: "blue", w: 160, style: { shape: "diamond" } });
  expect(got.a!.h).toBeGreaterThan(100);
  expect(got.l).toMatchObject({ from_id: "a", to_id: "b" });
  await expect(page.locator('[data-item="a"] .b-more')).toHaveCount(0);
  await saved(page);
  await page.keyboard.press("Control+z");
  await expect.poll(() => load(request, id)).toEqual(before);
});

/** Hold M and drag by this much from this point of the board (screen pixels are board units at the start). */
async function room(page: Page, from: { x: number; y: number }, dx: number, dy: number, end: "drop" | "escape" = "drop") {
  const frame = (await page.locator('[data-item="f"]').boundingBox())!;
  const at = { x: frame.x + from.x - 60, y: frame.y + from.y - 100 };
  await page.keyboard.down("m");
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + dx, at.y + dy, { steps: 6 });
  await expect(page.locator(".b-room")).toBeVisible();
  if (end === "escape") await page.keyboard.press("Escape");
  await page.mouse.up();
  await page.keyboard.up("m");
}

test("M and a drag make room: items move, the cut frame grows, pinned stay, one Undo; Esc cancels", async ({ page, request }) => {
  const id = await open(page, request, [...ROW, item("c", "sticky", 700, 150), item("p", "sticky", 700, 300, 160, 90, { style: { pinned: true } })]);
  const before = await load(request, id);
  await room(page, { x: 310, y: 280 }, 120, 6, "escape");
  await expect(page.locator(".b-room")).toHaveCount(0);
  expect((await page.locator('[data-item="b"]').boundingBox())!.x).toBeCloseTo((await page.locator('[data-item="a"]').boundingBox())!.x + 260, 0);

  await room(page, { x: 310, y: 280 }, 120, 6);
  await expect.poll(async () => (await by(request, id)).b!.x).toBe(480);
  const got = await by(request, id);
  expect([got.a!.x, got.b!.y, got.c!.x, got.p!.x]).toEqual([100, 150, 820, 700]);
  expect(got.f).toMatchObject({ x: 60, w: 640, h: 260 });
  await saved(page);
  await page.keyboard.press("Control+z");
  await expect.poll(() => load(request, id)).toEqual(before);

  // downwards, and without the key a drag only selects
  await room(page, { x: 310, y: 120 }, 4, 60);
  await expect.poll(async () => (await by(request, id)).a!.y).toBe(210);
  expect((await by(request, id)).f).toMatchObject({ y: 100, h: 320 });
});

test("B while presenting blacks the screen; the key or click that returns does nothing else", async ({ page, request }) => {
  await open(page, request, [...ROW, item("g", "frame", 700, 100, 520, 260, { text: "Two" })]);
  await page.getByRole("button", { name: "Present" }).click();
  const at = page.locator(".b-present-pos");
  await expect(at).toContainText("1 / 2");
  const black = page.locator(".b-blackout");
  for (const key of ["b", "ArrowRight", "Escape", " "]) {
    await page.keyboard.press("b");
    await expect(black).toBeVisible();
    await page.keyboard.press("Shift");
    await expect(black).toBeVisible();
    await page.keyboard.press(key);
    await expect(black).toHaveCount(0);
    await expect(at).toContainText("1 / 2");
  }
  await page.keyboard.press("b");
  await black.click();
  await expect(black).toHaveCount(0);
  await expect(at).toContainText("1 / 2");
  await page.keyboard.press("ArrowRight");
  await expect(at).toContainText("2 / 2");
});

test("a locked board asks before an export too", async ({ page, request }) => {
  const s = (await (await request.get("/api/lock")).json()) as { configured: boolean };
  await request.post(s.configured ? "/api/lock/unlock" : "/api/lock/setup", { data: { password: PASSWORD } });
  const id = await open(page, request);
  expect((await request.post(`/api/boards/${id}/lock`)).status()).toBe(200);
  await page.reload();
  await expect(page.locator('[data-item="a"]')).toBeVisible();
  const ask = page.getByRole("dialog", { name: "Copy from a locked board?" });
  await page.getByRole("button", { name: "Export" }).click();
  await page.getByRole("menuitem", { name: "SVG (vector)" }).click();
  await ask.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Export" }).click();
  await page.getByRole("menuitem", { name: "SVG (vector)" }).click();
  const file = page.waitForEvent("download");
  await ask.getByRole("button", { name: "Copy" }).click();
  expect((await file).suggestedFilename()).toMatch(/\.svg$/);
  await request.post("/api/lock/lock");
});
