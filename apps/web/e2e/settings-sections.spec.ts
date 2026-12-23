import { expect, type Page, test } from "@playwright/test";

// Settings sidebar behaviour: Changed list, per-row Reset, the folded Advanced card and Reset all. Each test starts with empty storage.
test.use({ serviceWorkers: "block" });

async function open(page: Page, route: string) {
  await page.goto(`/#/${route}`);
  await page.waitForLoadState("networkidle");
  await page.locator(".main").first().waitFor();
}
const side = (page: Page) => page.getByRole("complementary", { name: "Settings categories" });
const minimap = (page: Page) => page.locator('[data-row-id="board-minimap"]').getByRole("switch");

test("sections are grouped under headings, one category shows at a time, with a title and blurb", async ({ page }) => {
  await open(page, "settings");
  for (const g of ["Personal", "Views", "Work", "System"]) await expect(side(page).getByRole("heading", { name: g })).toBeVisible();
  for (const c of ["Today", "Tasks", "Notes & Prompt book", "Boards", "Week view", "Sidebar & Panels"]) await expect(side(page).getByRole("button", { name: c })).toBeVisible();
  await side(page).getByRole("button", { name: "Boards" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Boards" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
  await expect(side(page).getByRole("button", { name: "Boards" })).toHaveAttribute("aria-current", "page");
});

test("Changed lists what differs from the default, with a count; a row's Reset puts it back", async ({ page }) => {
  await open(page, "settings/boards");
  const changed = side(page).getByRole("button", { name: /^Changed/ });
  await expect(changed).not.toContainText(/[1-9]/);
  await expect(minimap(page)).toBeChecked();
  await minimap(page).click();
  await expect(changed.getByLabel(/changed$/)).toHaveText("1");
  // the row shows its changed state and a Reset
  const row = page.locator('[data-row-id="board-minimap"]');
  await row.hover();
  await expect(row.getByRole("button", { name: /^Reset Minimap/ })).toBeVisible();
  await changed.click();
  await expect(page.getByRole("heading", { level: 1, name: "Changed" })).toBeVisible();
  await expect(page.locator('[data-changed-id="board-minimap"]')).toBeVisible();
  await page.locator('[data-changed-id="board-minimap"]').getByRole("button", { name: /^Reset Minimap/ }).click();
  await expect(page.getByText("Everything is at its default.")).toBeVisible();
  await side(page).getByRole("button", { name: "Boards" }).click();
  await expect(minimap(page)).toBeChecked();
});

test("the Advanced card is folded and remembers it was opened", async ({ page }) => {
  await open(page, "settings/week");
  const adv = page.locator('section[data-advanced="week"]');
  const toggle = adv.getByRole("button", { name: "Advanced" });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(page.locator('section[data-advanced="week"]').getByRole("button", { name: "Advanced" })).toHaveAttribute("aria-expanded", "true");
  // another category keeps its own state
  await page.goto("/#/settings/appearance");
  await expect(page.locator('section[data-advanced="appearance"]').getByRole("button", { name: "Advanced" })).toHaveAttribute("aria-expanded", "false");
});

test("search finds a row inside a folded Advanced card and opens it", async ({ page }) => {
  await open(page, "settings");
  await page.getByRole("searchbox", { name: "Search settings" }).fill("translucency");
  await page.locator(".sx-results").getByRole("button", { name: /Translucency/ }).click();
  await expect(page.locator('section[data-advanced="appearance"]').getByRole("button", { name: "Advanced" })).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator('[data-row-id="translucent"]')).toBeVisible();
});

test("Reset all asks to confirm, resets everything, and Undo brings it back", async ({ page }) => {
  await open(page, "settings/boards");
  await minimap(page).click();
  await expect(minimap(page)).not.toBeChecked();
  const reset = side(page).getByRole("button", { name: "Reset all…" });
  await reset.click();
  await expect(minimap(page)).not.toBeChecked(); // the first click only asks
  await side(page).getByRole("button", { name: "Click again to confirm" }).click();
  await expect(minimap(page)).toBeChecked();
  await page.locator("[data-sonner-toast]").getByRole("button", { name: "Undo", exact: true }).click();
  await expect(minimap(page)).not.toBeChecked();
});

test("a footer offers Export and Import", async ({ page }) => {
  await open(page, "settings");
  await expect(side(page).getByRole("button", { name: "Export…" })).toBeVisible();
  await expect(side(page).getByRole("button", { name: "Import…" })).toBeVisible();
});
