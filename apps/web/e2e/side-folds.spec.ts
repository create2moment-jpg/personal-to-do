import { expect, test } from "@playwright/test";

test.describe("fold and unfold the two sides", () => {
  test("left: to icons and back, by button and by key, and it is remembered", async ({ page }) => {
    await page.goto("/#/today");
    const shell = page.locator(".shell");
    const nav = page.getByRole("navigation", { name: "Primary" });
    await expect(shell).toHaveAttribute("data-sidebar", "always");
    const wide = (await nav.boundingBox())!.width;
    await page.getByRole("button", { name: "Fold the sidebar" }).click();
    await expect(shell).toHaveAttribute("data-sidebar", "icons");
    expect((await nav.boundingBox())!.width).toBeLessThan(wide / 2);
    await page.reload();
    await expect(shell).toHaveAttribute("data-sidebar", "icons");
    const unfold = page.getByRole("button", { name: "Unfold the sidebar" });
    await expect(unfold).toBeVisible();
    await expect(unfold).toHaveAttribute("aria-expanded", "false");
    await unfold.click();
    await expect(shell).toHaveAttribute("data-sidebar", "always");
    await page.locator("#main").focus();
    await page.keyboard.press("[");
    await expect(shell).toHaveAttribute("data-sidebar", "icons");
    await page.keyboard.press("[");
    await expect(shell).toHaveAttribute("data-sidebar", "always");
  });

  test("right: to a strip and back, by button and by key; the button keeps its height on the page and the keyboard focus", async ({ page }) => {
    await page.goto("/#/today");
    const open = page.getByRole("complementary", { name: "Gadgets", exact: true });
    const slim = page.getByRole("complementary", { name: "Gadgets (collapsed)" });
    await expect(open).toBeVisible();
    const before = (await page.getByRole("button", { name: "Collapse gadgets" }).boundingBox())!;
    await page.getByRole("button", { name: "Collapse gadgets" }).press("Enter");
    await expect(slim).toBeVisible();
    const unfold = page.getByRole("button", { name: "Expand gadgets" });
    await expect(unfold).toBeFocused();
    expect(Math.abs((await unfold.boundingBox())!.y - before.y)).toBeLessThan(12);
    await unfold.click();
    await expect(open).toBeVisible();
    await page.locator("#main").focus();
    await page.keyboard.press("]");
    await expect(slim).toBeVisible();
    await page.keyboard.press("]");
    await expect(open).toBeVisible();
  });

  test("right: folding counts for every page, and after a reload", async ({ page }) => {
    const open = page.getByRole("complementary", { name: "Gadgets", exact: true });
    const slim = page.getByRole("complementary", { name: "Gadgets (collapsed)" });
    await page.goto("/#/today");
    await page.getByRole("button", { name: "Collapse gadgets" }).click();
    for (const to of ["backlog", "week"]) {
      await page.goto(`/#/${to}`);
      await expect(slim).toBeVisible();
    }
    await page.getByRole("button", { name: "Expand gadgets" }).click();
    for (const to of ["today", "notes", "backlog"]) {
      await page.goto(`/#/${to}`);
      await expect(open).toBeVisible();
    }
    await page.reload();
    await expect(open).toBeVisible();
  });

  test("typing the two keys in a field folds nothing", async ({ page }) => {
    await page.goto("/#/today");
    await page.getByRole("button", { name: /New capture/ }).click();
    await page.keyboard.type("a [b] c");
    await page.keyboard.press("Escape");
    await expect(page.locator(".shell")).toHaveAttribute("data-sidebar", "always");
    await expect(page.getByRole("complementary", { name: "Gadgets", exact: true })).toBeVisible();
  });
});
