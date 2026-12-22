import { expect, test } from "@playwright/test";

// Reopened in the moment its fade-out ended, a dialog was removed all the same: nothing on screen, but "open" for the app.
test("the command menu always comes back, at whatever moment of its fade-out it is opened again", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto("/#/today");
  await page.waitForLoadState("networkidle");
  const gone = await page.evaluate(async () => {
    const ctrlK = () => document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true }));
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const shown = () => document.querySelectorAll('[role="dialog"]').length;
    const settles = async (n: number) => {
      await wait(500);
      for (let t = 0; t < 50 && shown() !== n; t++) await wait(50);
      return shown() === n;
    };
    const missing: number[] = [];
    for (let pause = 100; pause <= 215; pause += 5) {
      ctrlK();
      await settles(1);
      ctrlK();
      await wait(pause);
      ctrlK();
      await wait(40);
      if (shown() > 1) missing.push(-pause); // the old one goes at once: never two
      if (!(await settles(1))) missing.push(pause);
      ctrlK(); // the app thinks it is open, also when nothing is shown
      await settles(0);
    }
    return missing;
  });
  expect(gone).toEqual([]);
});

test("reopened at once, the menu is empty, has the focus, and Escape closes it", async ({ page }) => {
  await page.goto("/#/today");
  await page.waitForLoadState("networkidle");
  const box = page.getByPlaceholder(/Search, or do/);
  await page.keyboard.press("Control+k");
  await box.fill("something");
  await page.keyboard.press("Control+k");
  await page.keyboard.press("Control+k");
  await expect(box).toHaveCount(1);
  await expect(box).toHaveValue("");
  await expect(box).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(box).toHaveCount(0);
});
