import { expect, test } from "@playwright/test";

test.use({ serviceWorkers: "block" });

test("a form that closes once saved cannot be typed into while the save runs", async ({ page }) => {
  await page.goto("/#/projects");
  await page.route(/\/api\/projects$/, async (route) => {
    if (route.request().method() === "POST") await new Promise((r) => setTimeout(r, 1200));
    await route.continue();
  });
  await page.getByRole("button", { name: "New project" }).click();
  const name = page.getByPlaceholder("Project name");
  const title = `Slow ${Date.now()}`;
  await name.fill(title);
  await name.press("Enter");
  await expect(name).toBeDisabled();
  await expect(page.getByRole("button", { name: "Saving…" })).toBeDisabled();
  await expect(name).toHaveCount(0);
  await expect(page.getByText(title, { exact: true }).first()).toBeVisible();
});
