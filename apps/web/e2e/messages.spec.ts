import { expect, type Page, test, type APIRequestContext } from "@playwright/test";

// Several messages at once: the stack opens with a tap or click, every one can be reached and closed, and what is
// behind the front one is said.

const messages = (page: Page) => page.locator("[data-sonner-toast]:not([data-removed='true'])");
const more = (page: Page) => page.locator(".msg-more");

/** `n` messages with Undo, then the clock stands still so that none goes away. */
async function several(page: Page, request: APIRequestContext, n: number) {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) ids.push(((await (await request.post("/api/notes", { data: { title: `Stack ${i} ${Date.now()}`, body: "x" } })).json()) as { id: string }).id);
  await page.clock.install();
  await page.goto("/#/today");
  await expect(page.locator("main h1").first()).toBeVisible();
  for (const [i, id] of ids.entries()) {
    await page.evaluate((to) => (window.location.hash = to), `#/notes/${id}`);
    await expect(page.getByRole("textbox", { name: "Title", exact: true })).toHaveValue(new RegExp(`^Stack ${i} `));
    await page.getByRole("button", { name: "Delete note", exact: true }).click();
    await expect(messages(page)).toHaveCount(i + 1);
  }
  await page.clock.pauseAt(Date.now() + 1500);
  await page.mouse.move(5, 5);
}

/** For the pictures: the page and its messages in this theme. */
const paint = (page: Page, theme: "light" | "dark") =>
  page.evaluate((t) => {
    document.documentElement.dataset.theme = t;
    document.querySelector("[data-sonner-toaster]")?.setAttribute("data-theme", t);
  }, theme);

/** The middle of each cross is the cross itself: nothing lies over it, and it is on screen. */
const reachable = (page: Page) =>
  messages(page).evaluateAll((all) =>
    all.map((m) => {
      const cross = m.querySelector("[data-close-button]") as HTMLElement;
      cross.scrollIntoView({ block: "nearest" });
      const r = cross.getBoundingClientRect();
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return r.width > 23.9 && r.height > 23.9 && hit?.closest("[data-close-button]") === cross ? true : `${r.x},${r.y} ${r.width}x${r.height} hit ${hit?.tagName} ${hit?.className} ${JSON.stringify(document.querySelector("[data-sonner-toaster]")?.className)}`;
    }),
  );

for (const [width, height, touch] of [
  [390, 800, true],
  [1366, 800, false],
] as const) {
  test.describe(`at ${width} px`, () => {
    test.use({ viewport: { width, height }, hasTouch: touch, isMobile: touch });

    test("a tap or click opens the stack and every message can be reached", async ({ page, request }) => {
      await several(page, request, 5);
      await expect(more(page)).toHaveText("4 more");
      for (const theme of ["light", "dark"] as const) {
        await paint(page, theme);
        await page.waitForTimeout(600); // the stack has moved into place
        await page.screenshot({ path: test.info().outputPath(`closed-${width}-${theme}.png`) });
      }
      const front = messages(page).first().locator("[data-title]");
      await (touch ? front.tap() : front.click());
      await expect(more(page)).toHaveText("Show fewer");
      await expect.poll(() => reachable(page)).toEqual([true, true, true, true, true]);
      for (const theme of ["light", "dark"] as const) {
        await paint(page, theme);
        await page.waitForTimeout(600);
        await page.screenshot({ path: test.info().outputPath(`open-${width}-${theme}.png`) });
      }
      // the bottom bar stays free, and the list stays on the screen
      const list = (await page.locator("[data-sonner-toaster]").boundingBox())!;
      expect(list.y).toBeGreaterThanOrEqual(0);
      const bar = await page.locator(".mobile-bar").boundingBox();
      const pill = (await more(page).boundingBox())!;
      if (bar) expect(pill.y + pill.height).toBeLessThanOrEqual(bar.y);
      expect(list.y + list.height).toBeLessThanOrEqual(pill.y + 1);
      if (touch) expect(pill.height).toBeGreaterThanOrEqual(44);
    });

    test("with many, the open list scrolls; the keyboard opens it, reaches each one and closes it", async ({ page, request }) => {
      await page.setViewportSize({ width, height: 480 });
      await several(page, request, 7);
      await more(page).focus();
      await page.keyboard.press("Enter");
      await expect(more(page)).toHaveAttribute("aria-expanded", "true");
      const list = page.locator("[data-sonner-toaster]");
      expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
      await expect.poll(() => reachable(page)).toEqual(Array(7).fill(true));
      const seen = new Set<string>();
      for (let i = 0; i < 40 && seen.size < 7; i++) {
        await page.keyboard.press("Tab");
        const at = await page.evaluate(() => {
          const a = document.activeElement;
          return a?.matches("[data-close-button]") ? a.closest("[data-sonner-toast]")!.textContent : null;
        });
        if (at) seen.add(at);
      }
      expect(seen.size).toBe(7);
      await page.keyboard.press("Escape");
      await expect(more(page)).toHaveAttribute("aria-expanded", "false");
      await expect(more(page)).toBeFocused();
      // and the keyboard can leave: nothing holds it in the messages
      await page.keyboard.press("Shift+Tab");
      await expect(more(page)).not.toBeFocused();
      expect(await page.evaluate(() => !!document.activeElement?.closest("[data-sonner-toaster]"))).toBe(false);
    });
  });
}
