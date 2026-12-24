import { expect, type Page, test } from "@playwright/test";

// The browser's "leave site?" question for what only this page holds.
test.use({ serviceWorkers: "block" });

const asks = (page: Page) => page.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const paste = (page: Page) =>
  page.evaluate((b64) => {
    const dt = new DataTransfer();
    dt.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], "a.png", { type: "image/png" }));
    document.body.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  }, PNG);

test("a pasted picture waiting in its box", async ({ page }) => {
  await page.goto("/#/today");
  await expect(page.getByRole("heading").first()).toBeVisible();
  expect(await asks(page)).toBe(false);
  await paste(page);
  await expect(page.getByRole("dialog", { name: "Add a picture" })).toBeVisible();
  expect(await asks(page)).toBe(true);
  await page.keyboard.press("Escape");
  await expect.poll(() => asks(page)).toBe(false);
});

test("a picture on its way to a board, and marks not yet saved", async ({ page, request }) => {
  const { id } = (await (await request.post("/api/boards", { data: { title: `Held ${Date.now()}` } })).json()) as { id: string };
  await page.goto(`/#/boards/${id}`);
  await expect(page.locator(".board-stage")).toBeVisible();
  let go!: () => void;
  const held = new Promise<void>((r) => (go = r));
  await page.route(`**/api/boards/${id}/images`, async (r) => (await held, await r.continue()));
  expect(await asks(page)).toBe(false);
  await paste(page);
  await expect.poll(() => asks(page)).toBe(true);
  go();
  await expect(page.locator("[data-item]")).toHaveCount(1);
  await expect.poll(() => asks(page)).toBe(false);

  await page.getByRole("button", { name: /Mark up/ }).click();
  const dialog = page.getByRole("dialog", { name: "Mark up picture" });
  const canvas = dialog.getByLabel("Picture being marked up");
  await expect(canvas).toBeVisible();
  await page.waitForTimeout(500);
  expect(await asks(page)).toBe(false);
  await dialog.getByRole("button", { name: "Number" }).click();
  await canvas.click();
  await expect.poll(() => asks(page)).toBe(true);
  await dialog.getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => asks(page)).toBe(false);
});
