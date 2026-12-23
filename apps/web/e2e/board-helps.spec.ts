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
