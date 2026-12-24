import { expect, type Page, test } from "@playwright/test";

// The owner's own keyboard shortcuts (B-159): Settings → Shortcuts.
test.use({ serviceWorkers: "block" });

test.beforeEach(async ({ request }) => {
  expect((await request.patch("/api/settings", { data: { shortcuts: {} } })).ok()).toBeTruthy();
});
test.afterAll(async ({ request }) => void (await request.patch("/api/settings", { data: { shortcuts: {} } })));

async function open(page: Page, route: string) {
  await page.goto(`/#/${route}`);
  await page.waitForLoadState("networkidle");
  await page.locator(".main").first().waitFor();
}
const shortcuts = (page: Page) => open(page, "settings/keyboard");
const key = (page: Page, id: string) => page.locator(`.kbd-row[data-action="${id}"] .kbd-key`);
const capture = (page: Page) => page.getByRole("dialog", { name: /capture/i });
const stored = async (page: Page) => ((await (await page.request.get("/api/settings")).json()) as { shortcuts: Record<string, string> }).shortcuts;

test("a new key is used, shown and kept; the old one does nothing; back to the default", async ({ page }) => {
  await shortcuts(page);
  await key(page, "app.capture").click();
  await page.keyboard.press("q");
  await expect(key(page, "app.capture")).toHaveText("Q"); // after waiting for a second key
  expect(await stored(page)).toEqual({ "app.capture": "q" });
  await expect(page.locator('.kbd-row[data-action="app.capture"] .sx-help')).toHaveText("Default: C");

  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(key(page, "app.capture")).toHaveText("Q");
  await open(page, "today");
  await expect(page.getByRole("button", { name: /New capture/ }).locator("kbd")).toHaveText("Q");
  await page.locator("#main").focus();
  await page.keyboard.press("c");
  await expect(capture(page)).toBeHidden();
  await page.keyboard.press("q");
  await expect(capture(page)).toBeVisible();
  // typed into the field, it is a letter
  await page.keyboard.type("aqua");
  await expect(capture(page).getByRole("textbox").first()).toHaveValue(/aqua/);

  await shortcuts(page);
  await page.reload(); // a fresh page: no capture panel over it
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "Back to the default for Quick capture" }).click();
  await expect(key(page, "app.capture")).toHaveText("C");
  expect(await stored(page)).toEqual({});
});

test("a clash names the other action; swap, take it, or choose again", async ({ page }) => {
  await shortcuts(page);
  await key(page, "app.capture").click();
  await page.keyboard.press("Shift+?");
  const clash = page.locator(".kbd-clash");
  await expect(clash).toContainText("“Keyboard shortcuts”");
  expect(await stored(page)).toEqual({});
  await clash.getByRole("button", { name: /^Swap/ }).click();
  await expect(key(page, "app.help")).toHaveText("C");
  expect(await stored(page)).toEqual({ "app.capture": "?", "app.help": "c" });

  await page.getByRole("button", { name: "Reset all shortcuts" }).click();
  await expect(key(page, "app.help")).toHaveText("?");
  expect(await stored(page)).toEqual({});

  await key(page, "app.capture").click();
  await page.keyboard.press("/");
  await clash.getByRole("button", { name: /^Take it/ }).click();
  await expect(key(page, "app.search")).toHaveText("Add key");

  // the editor's own key can only be chosen again
  await key(page, "app.palette").click();
  await page.keyboard.press("Control+u");
  await expect(clash).toContainText("“Note: underline”, which is fixed");
  await expect(clash.getByRole("button", { name: /^(Swap|Take it)/ })).toHaveCount(0);
});

test("refused keys say why, two keys work, Escape cancels, Delete removes", async ({ page }) => {
  await shortcuts(page);
  await key(page, "go.reviews").click();
  await page.keyboard.press("ArrowUp");
  await expect(page.locator(".kbd-note")).toContainText("the app needs it");
  await page.keyboard.press("g");
  await page.keyboard.press("9");
  await expect(key(page, "go.reviews")).toHaveText("G9");

  await key(page, "cmd.tidy").click();
  await page.keyboard.press("Escape");
  await expect(key(page, "cmd.tidy")).toHaveText("Add key");
  await key(page, "app.help").click();
  await page.keyboard.press("Delete");
  await expect(key(page, "app.help")).toHaveText("Add key");

  await open(page, "today");
  await page.locator("#main").focus();
  await page.keyboard.press("Shift+?");
  await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeHidden();
  await page.keyboard.press("g");
  await page.keyboard.press("9");
  await expect(page).toHaveURL(/#\/reviews/);

  // the command menu shows the owner's key
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("option", { name: /Reviews/ }).locator("kbd")).toHaveText(["G", "9"]);
});

test("a board tool takes the owner's key, and says so", async ({ page, request }) => {
  await request.patch("/api/settings", { data: { shortcut_changes: { "board.tool.pen": "w" } } });
  const board = (await (await request.post("/api/boards", { data: { title: "Keys" } })).json()) as { id: string };
  await open(page, `boards/${board.id}`);
  const pen = page.getByRole("button", { name: "Pen (draw freehand) (W)" });
  await expect(pen).toBeVisible();
  await page.keyboard.press("p");
  await expect(pen).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("w");
  await expect(pen).toHaveAttribute("aria-pressed", "true");
});

test("the search finds actions by name and by key; a narrow screen fits", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await shortcuts(page);
  await page.getByRole("searchbox", { name: "Search shortcuts" }).fill("zoom");
  await expect(page.locator(".kbd-row")).toHaveCount(6);
  await page.getByRole("searchbox", { name: "Search shortcuts" }).fill("g t");
  await expect(key(page, "go.today")).toBeVisible();
  await page.getByRole("searchbox", { name: "Search shortcuts" }).fill("");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
