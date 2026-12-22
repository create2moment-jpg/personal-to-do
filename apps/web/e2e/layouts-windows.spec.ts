import { expect, type APIRequestContext, type Browser, type Locator, type Page, test } from "@playwright/test";

// Layouts with more than one window or device: nothing is lost, nothing goes back, nothing appears by itself.
test.use({ serviceWorkers: "block" });

const VIEW = { viewport: { width: 1920, height: 1080 }, serviceWorkers: "block" } as const;
type Own = { id: string; name: string; sidebar: { mode: string; hidden: string[] } };

test.beforeEach(async ({ request }) => {
  expect((await request.patch("/api/settings", { data: { layouts: {} } })).ok()).toBeTruthy();
});
const stored = async (request: APIRequestContext): Promise<Own[]> => (await (await request.get("/api/settings")).json()).layouts?.own ?? [];
const card = (page: Page, name: string) => page.locator(".lay-card", { hasText: name });
/** Run an action from a card's "..." menu. */
async function pick(c: Locator, name: string) {
  await c.getByRole("button", { name: /^More actions for/ }).click();
  await c.page().getByRole("menuitem", { name }).click();
}
const bar = (page: Page) => page.getByRole("region", { name: "Edit layout" });
/** The window comes to the front again: that is when it looks at the server. */
const wake = (page: Page) => page.evaluate(() => void document.dispatchEvent(new Event("visibilitychange")));
const mode = (page: Page) => page.locator(".shell").getAttribute("data-sidebar");
async function layouts(page: Page) {
  await page.goto("/#/settings/layouts");
  await page.locator(".lay-card").first().waitFor();
  await page.waitForLoadState("networkidle");
}
async function ownLayout(page: Page) {
  await layouts(page);
  await pick(card(page, "Balanced").first(), "Duplicate");
  await card(page, "Balanced (copy)").getByRole("button", { name: "Use" }).click();
  await expect(card(page, "Balanced (copy)")).toHaveAttribute("data-active", "true");
}
const pages = async (browser: Browser) => {
  const ctx = await browser.newContext(VIEW);
  return { ctx, a: await ctx.newPage(), b: await ctx.newPage() };
};

test("a second window that wakes up does not bring back an older version", async ({ browser, request }) => {
  const { ctx, a, b } = await pages(browser);
  await ownLayout(a);
  await expect.poll(async () => (await stored(request)).length).toBe(1);
  await layouts(b);
  // the sidebar to icons, and a moment later back: the other window hears of the first change before it is on the server
  await a.locator("#main").focus();
  await a.keyboard.press("[");
  await expect.poll(() => mode(b)).toBe("icons");
  await a.keyboard.press("[");
  await wake(b);
  await a.waitForTimeout(1500);
  await wake(b);
  await a.waitForTimeout(1500);
  await wake(a);
  await a.waitForTimeout(1000);
  expect(await mode(a)).toBe("always");
  expect(await mode(b)).toBe("always");
  expect((await stored(request)).map((l) => [l.name, l.sidebar.mode])).toEqual([["Balanced (copy)", "always"]]);
  // and a change in the second window is there in the first
  await b.locator("#main").focus();
  await b.keyboard.press("[");
  await expect.poll(() => mode(a)).toBe("icons");
  await expect.poll(async () => (await stored(request))[0]!.sidebar.mode).toBe("icons");
  await ctx.close();
});

test("two devices saving at the same moment keep both layouts", async ({ browser, request }) => {
  const one = await browser.newContext(VIEW);
  const two = await browser.newContext(VIEW);
  const a = await one.newPage();
  const b = await two.newPage();
  await layouts(a);
  await layouts(b);
  // both have read the server before either one writes
  for (const p of [a, b])
    await p.route("**/api/settings", async (route) => {
      if (route.request().method() === "PATCH") await new Promise((r) => setTimeout(r, 1200));
      await route.continue();
    });
  await Promise.all([pick(card(a, "Wide"), "Duplicate"), pick(card(b, "Focus"), "Duplicate")]);
  await expect.poll(async () => (await stored(request)).map((l) => l.name).sort(), { timeout: 15_000 }).toEqual(["Focus (copy)", "Wide (copy)"]);
  await wake(a);
  await wake(b);
  for (const p of [a, b]) await expect(p.locator(".lay-card")).toHaveCount(5);
  await one.close();
  await two.close();
});

test("a new tab does not join the edit; when the editing tab is closed it offers to resume", async ({ browser }) => {
  const { ctx, a, b } = await pages(browser);
  await a.goto("/#/today");
  await a.locator(".lw-grid").waitFor();
  await a.getByRole("button", { name: "Edit layout" }).first().click();
  await a.getByRole("button", { name: "Hide Meetings" }).click();
  await b.goto("/#/week");
  await b.locator(".shell").waitFor();
  await b.waitForLoadState("networkidle");
  await expect(bar(b)).toHaveCount(0);
  await expect(b).toHaveURL(/#\/week/);
  await a.reload(); // the same tab goes on
  await expect(bar(a)).toBeVisible();
  await a.close({ runBeforeUnload: false });
  await b.reload();
  await b.evaluate(() => (window.location.hash = "#/today"));
  const ask = b.getByRole("region", { name: "Unsaved layout changes" });
  await expect(ask).toBeVisible();
  await expect(bar(b)).toHaveCount(0);
  await ask.getByRole("button", { name: "Resume" }).click();
  await expect(bar(b)).toBeVisible();
  await expect(b.locator('.lw[data-widget="meetings"]')).toHaveCount(0);
  await ctx.close();
});

test("folding the right panel makes no layout and is remembered", async ({ page, request }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/#/today");
  await page.locator(".lw-grid").waitFor();
  for (let i = 0; i < 3; i++) {
    await page.getByRole("button", { name: "Collapse gadgets" }).click();
    await page.getByRole("button", { name: "Expand gadgets" }).click();
  }
  await page.getByRole("button", { name: "Collapse gadgets" }).click();
  await page.reload();
  await expect(page.getByRole("button", { name: "Expand gadgets" })).toBeVisible();
  await page.waitForTimeout(1200);
  expect(await stored(request)).toEqual([]);
  await layouts(page);
  await expect(page.locator(".lay-card")).toHaveCount(3);
});

test("a backup from before layouts existed leaves your layouts in place", async ({ page, request }) => {
  await ownLayout(page);
  await expect.poll(async () => (await stored(request)).length).toBe(1);
  await request.patch("/api/settings", { data: { layouts: {} } });
  await page.reload();
  await expect(card(page, "Balanced (copy)")).toHaveAttribute("data-active", "true");
  await expect.poll(async () => (await stored(request)).map((l) => l.name)).toEqual(["Balanced (copy)"]);
});
