import { expect, type Page, test } from "@playwright/test";
import { openShow } from "./weeks";

// Settings (System Settings layout) and the sidebar behaviour setting. Each test starts with empty browser storage.
test.use({ serviceWorkers: "block" });

test.beforeEach(async ({ request }) => {
  // The server and its layouts live for the whole run. A sidebar mode left there by an earlier test comes back with the first change
  // to a standard layout (the app goes on with the existing "Balanced (mine)"), so every test starts from none.
  const r = await request.patch("/api/settings", { data: { layouts: {} } });
  expect(r.ok()).toBeTruthy();
});

async function open(page: Page, route: string) {
  await page.goto(`/#/${route}`);
  await page.waitForLoadState("networkidle");
  await page.locator(".main").first().waitFor();
  // the less common rows sit in a folded "Advanced" card: these tests need them, so open it
  if (route.startsWith("settings/")) {
    await page.locator("section[data-advanced]").first().waitFor({ timeout: 3000 }).catch(() => undefined);
    const toggle = page.locator("section[data-advanced]").getByRole("button", { name: "Advanced" });
    if ((await toggle.count()) && (await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
  }
}

/** Seed Appearance values before the app starts (once per test). */
async function seed(page: Page, appearance: Record<string, unknown>) {
  await page.addInitScript((a) => {
    if (!sessionStorage.getItem("seeded")) {
      localStorage.setItem("ppos.appearance", JSON.stringify(a));
      sessionStorage.setItem("seeded", "1");
    }
  }, appearance);
}

const html = (page: Page) => page.locator("html");
const shell = (page: Page) => page.locator(".shell");
const sidebar = (page: Page) => page.getByRole("navigation", { name: "Primary" });
const box = async (page: Page, sel: string) => (await page.locator(sel).first().boundingBox())!;
const nav = (page: Page) => page.getByRole("navigation", { name: "Primary" });
const navNames = async (page: Page) => (await nav(page).locator("a.nav-item").allInnerTexts()).map((t) => t.split("\n")[0]!.trim());

test.describe("layout and navigation", () => {
  test("categories switch the right pane, mark the current one and are linkable", async ({ page }) => {
    await open(page, "settings");
    await expect(page.getByRole("heading", { level: 1, name: "General" })).toBeVisible();
    const cats = page.getByRole("complementary", { name: "Settings categories" });
    await cats.getByRole("button", { name: "Appearance" }).click();
    await expect(page).toHaveURL(/#\/settings\/appearance$/);
    await expect(page.getByRole("heading", { level: 1, name: "Appearance" })).toBeVisible();
    await expect(cats.getByRole("button", { name: "Appearance" })).toHaveAttribute("aria-current", "page");
    await expect(cats.getByRole("button", { name: "General" })).not.toHaveAttribute("aria-current", "page");
    // every category can be opened by its address
    for (const [id, title] of [["sidebar", "Sidebar & Panels"], ["week", "Week view"], ["work", "Work & Calendar"], ["notifications", "Notifications"], ["gadgets", "Gadgets"], ["ai", "AI"], ["privacy", "Privacy & Lock"], ["backup", "Backup & Data"], ["keyboard", "Shortcuts"], ["about", "About"]] as const) {
      await page.goto(`/#/settings/${id}`);
      await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
    }
    // the old addresses still work
    await page.goto("/#/settings/lock");
    await expect(page.getByRole("heading", { level: 1, name: "Privacy & Lock" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Lock" })).toBeVisible();
  });

  test("search lists matches by category; a result opens its category and flashes the row", async ({ page }) => {
    await open(page, "settings");
    const search = page.getByRole("searchbox", { name: "Search settings" });
    await search.fill("blur");
    const results = page.locator(".sx-results");
    await expect(results.getByRole("region", { name: "Appearance" })).toBeVisible();
    await results.getByRole("button", { name: /Translucency/ }).click();
    await expect(page).toHaveURL(/#\/settings\/appearance$/);
    const row = page.locator('[data-row-id="translucent"]');
    await expect(row).toBeVisible();
    await expect(row).toHaveClass(/is-found/);
    await expect(row).not.toHaveClass(/is-found/, { timeout: 5000 }); // the highlight fades
    await search.fill("zzzz nothing");
    await expect(page.getByText("No settings match")).toBeVisible();
    await search.press("Escape");
    await expect(search).toHaveValue("");
  });

  test("/ and Ctrl+F focus the search field instead of opening the command menu", async ({ page }) => {
    await open(page, "settings/appearance");
    await page.locator(".sx-title").click();
    await page.keyboard.press("/");
    await expect(page.getByRole("searchbox", { name: "Search settings" })).toBeFocused();
    await expect(page.getByRole("dialog", { name: "Command menu" })).toHaveCount(0);
    await page.getByRole("button", { name: "Appearance" }).first().focus();
    await page.keyboard.press("Control+f");
    await expect(page.getByRole("searchbox", { name: "Search settings" })).toBeFocused();
  });

  test("a switch is a real switch with a real effect (and the choice is kept)", async ({ page }) => {
    await open(page, "settings/appearance");
    const sw = page.getByRole("switch", { name: "Translucency" });
    await expect(sw).toHaveAttribute("aria-checked", "true");
    await sw.focus();
    await page.keyboard.press("Space");
    await expect(sw).toHaveAttribute("aria-checked", "false");
    await expect(html(page)).toHaveAttribute("data-translucent", "off");
    await page.reload();
    await expect(html(page)).toHaveAttribute("data-translucent", "off");
    await page.getByRole("switch", { name: "Translucency" }).click();
    await expect(html(page)).toHaveAttribute("data-translucent", "on");
  });

  test("appearance choices apply at once: font, roundness, motion, base size, a custom accent", async ({ page }) => {
    await open(page, "settings/appearance");
    await page.getByRole("group", { name: "Font" }).getByRole("button", { name: "Serif" }).click();
    await expect(html(page)).toHaveAttribute("data-font", "serif");
    await page.getByRole("group", { name: "Corner roundness" }).getByRole("button", { name: "Round" }).click();
    await expect(html(page)).toHaveAttribute("data-radius", "round");
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--radius-lg").trim())).toBe("1.5rem");
    await page.getByRole("group", { name: "Motion" }).getByRole("button", { name: "Reduced" }).click();
    await expect(html(page)).toHaveAttribute("data-motion", "reduced");
    await page.getByRole("button", { name: "Increase Base font size" }).click();
    const px = await page.evaluate(() => getComputedStyle(document.documentElement).fontSize);
    expect(parseFloat(px)).toBeGreaterThanOrEqual(15);
    await page.locator("button.sx-btn.link", { hasText: "Auto" }).click();
    // a custom colour is made safe for white text
    await page.getByLabel("Pick a custom accent colour").fill("#ffee00");
    await expect(html(page)).toHaveAttribute("data-accent", "custom");
    const accent = await page.evaluate(() => document.documentElement.style.getPropertyValue("--accent"));
    expect(accent).toMatch(/^#[0-9a-f]{6}$/);
    expect(accent).not.toBe("#ffee00");
    // new built-in accents
    await page.getByRole("button", { name: "Green" }).click();
    await expect(html(page)).toHaveAttribute("data-accent", "green");
    expect(await page.evaluate(() => document.documentElement.style.getPropertyValue("--accent"))).toBe("");
  });

  test("reset this section puts the defaults back, and Undo brings the choices back", async ({ page }) => {
    await open(page, "settings/appearance");
    await page.getByRole("button", { name: "Teal" }).click();
    await page.getByRole("group", { name: "Corner roundness" }).getByRole("button", { name: "Sharp" }).click();
    await expect(html(page)).toHaveAttribute("data-accent", "teal");
    await page.getByRole("button", { name: "Reset this section to defaults" }).click();
    await expect(html(page)).toHaveAttribute("data-accent", "indigo");
    await expect(html(page)).toHaveAttribute("data-radius", "default");
    const toast = page.locator("[data-sonner-toast]", { hasText: "Section reset to defaults" });
    await expect(toast).toBeVisible();
    await toast.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(html(page)).toHaveAttribute("data-accent", "teal");
    await expect(html(page)).toHaveAttribute("data-radius", "sharp");
  });

  test("week view settings drive the Week view, and focus mode keeps working", async ({ page }) => {
    await open(page, "settings/week");
    await page.getByRole("group", { name: "Density" }).getByRole("button", { name: "Compact" }).click();
    await page.getByRole("group", { name: "Weekend" }).getByRole("button", { name: "Hide" }).click();
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("ppos.week.prefs.v1")!))).toMatchObject({ density: "compact", weekend: "hide" });
    await page.goto("/#/week");
    await page.waitForLoadState("networkidle");
    await openShow(page);
    await expect(page.getByRole("group", { name: "Density" }).getByRole("button", { name: "Compact" })).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Escape");
    await page.keyboard.press("\\");
    await expect(shell(page)).toHaveAttribute("data-focus", "true");
    await page.keyboard.press("\\");
    await expect(shell(page)).not.toHaveAttribute("data-focus", "true");
  });

  test("open at launch: the chosen view opens when the app starts without a route", async ({ page }) => {
    await seed(page, { startView: "notes" });
    await page.goto("/");
    await page.waitForLoadState("networkidle");
    await expect(page).toHaveURL(/#\/notes$/);
    await page.goto("/#/today"); // a real link is left alone
    await expect(page).toHaveURL(/#\/today$/);
  });

  test("export downloads a settings file; importing a bad file is refused, a good one applies", async ({ page }) => {
    await open(page, "settings/general");
    await page.getByRole("button", { name: "Teal" }).count(); // (Appearance is another page)
    await page.goto("/#/settings/appearance");
    await page.getByRole("button", { name: "Teal" }).click();
    await page.goto("/#/settings/general");
    const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Export settings" }).click()]);
    const text = (await import("node:fs")).readFileSync((await dl.path())!, "utf8");
    const parsed = JSON.parse(text);
    expect(parsed.format).toBe("ppos-settings");
    expect(parsed.prefs.appearance.accent).toBe("teal");
    await page.getByLabel("Import settings file").setInputFiles({ name: "bad.json", mimeType: "application/json", buffer: Buffer.from("{\"hello\": 1}") });
    await expect(page.locator("[data-sonner-toast]", { hasText: "not a settings file" })).toBeVisible();
    const good = { format: "ppos-settings", version: 1, exportedAt: "2026-12-12T00:00:00Z", prefs: { appearance: { accent: "pink", radius: "nonsense" } } };
    await page.getByLabel("Import settings file").setInputFiles({ name: "good.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(good)) });
    await expect(html(page)).toHaveAttribute("data-accent", "pink", { timeout: 10_000 });
    await expect(html(page)).toHaveAttribute("data-radius", "default"); // the bad value fell back
  });

  test("keyboard list is the shortcuts list, read only", async ({ page }) => {
    await open(page, "settings/keyboard");
    await expect(page.getByText("Sidebar: pin / unpin")).toBeVisible();
    await expect(page.getByText("Go to Week")).toBeVisible();
  });
});

test.describe("sidebar behaviour", () => {
  test("Show on hover: the page takes the full width; the left edge reveals the sidebar; Escape hides it", async ({ page }) => {
    await seed(page, { sidebar: "hover" });
    await open(page, "week");
    await page.mouse.move(800, 500); // (a pointer resting at the very edge would open it, as intended)
    await expect(shell(page)).toHaveAttribute("data-sidebar", "hover");
    await expect(shell(page)).not.toHaveAttribute("data-sb-open", "true");
    // hidden: off-canvas, and the page starts at the very left edge
    await expect.poll(async () => {
      const b = await box(page, ".sidebar");
      return b.x + b.width;
    }).toBeLessThanOrEqual(1);
    expect((await box(page, "#main")).x).toBeLessThanOrEqual(1);
    // a pointer that only passes by does not open it; resting on the edge does
    await page.mouse.move(300, 300);
    await page.mouse.move(2, 300);
    await expect(shell(page)).toHaveAttribute("data-sb-open", "true");
    await expect.poll(async () => (await box(page, ".sidebar")).x).toBeGreaterThanOrEqual(0);
    // an overlay: the page did not move
    expect((await box(page, "#main")).x).toBeLessThanOrEqual(1);
    // above the page content, below dialogs
    const z = await page.locator(".sidebar").evaluate((e) => Number(getComputedStyle(e).zIndex));
    expect(z).toBeGreaterThan(45);
    expect(z).toBeLessThan(50);
    // leaving closes it after a short delay
    await page.mouse.move(900, 400);
    await expect(shell(page)).not.toHaveAttribute("data-sb-open", "true");
    // Escape hides it again after a keyboard reveal
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await sidebar(page).getByRole("link", { name: "Today" }).focus();
    await expect(shell(page)).toHaveAttribute("data-sb-open", "true");
    await page.keyboard.press("Escape");
    await expect(shell(page)).not.toHaveAttribute("data-sb-open", "true");
    await expect(page.locator("#main")).toBeFocused();
  });

  test("Show on hover: the skip link reveals it for the keyboard, and [ pins it open", async ({ page }) => {
    await seed(page, { sidebar: "hover" });
    await open(page, "week");
    await page.mouse.move(800, 500);
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab"); // the second skip link
    await expect(page.getByRole("link", { name: "Skip to navigation" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(shell(page)).toHaveAttribute("data-sb-open", "true");
    await expect(sidebar(page).locator("a.nav-item").first()).toBeFocused();
    await page.keyboard.press("Escape");
    await page.keyboard.press("[");
    await expect(shell(page)).toHaveAttribute("data-sidebar", "always"); // pinned: docked like Always shown
    expect((await box(page, "#main")).x).toBeGreaterThan(100);
    await page.reload();
    await page.waitForLoadState("networkidle"); // the key handler is attached once the app has mounted
    await expect(shell(page)).toHaveAttribute("data-sidebar", "always"); // kept
    await page.keyboard.press("[");
    await expect(shell(page)).toHaveAttribute("data-sidebar", "hover");
  });

  test("Show on hover: the setting in Settings, and the command menu, switch modes", async ({ page }) => {
    await open(page, "settings/sidebar");
    await page.getByRole("group", { name: "Sidebar", exact: true }).getByRole("button", { name: "Show on hover" }).click();
    await expect(shell(page)).toHaveAttribute("data-sidebar", "hover");
    await page.keyboard.press("Control+k");
    await page.getByPlaceholder(/search|type/i).first().fill("sidebar icons");
    await page.getByRole("option", { name: /Sidebar: icons only/ }).click();
    await expect(shell(page)).toHaveAttribute("data-sidebar", "icons");
    await page.keyboard.press("Control+k");
    await page.getByPlaceholder(/search|type/i).first().fill("sidebar always");
    await page.getByRole("option", { name: /Sidebar: always shown/ }).click();
    await expect(shell(page)).toHaveAttribute("data-sidebar", "always");
  });

  test("Icons only: a 56 px rail with tooltips and badges, labels hidden", async ({ page }) => {
    await seed(page, { sidebar: "icons" });
    await open(page, "today");
    const sb = await box(page, ".sidebar");
    expect(Math.round(sb.width)).toBe(56);
    await expect(sidebar(page).locator(".nav-item .label").first()).toBeHidden();
    const link = sidebar(page).getByRole("link", { name: "Week" });
    await expect(link).toBeVisible(); // still named for screen readers
    await link.hover();
    await expect(page.getByRole("tooltip")).toContainText("Week");
    await page.mouse.move(800, 500);
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await link.focus();
    await expect(page.getByRole("tooltip")).toContainText("Week");
    const badge = sidebar(page).locator(".nav-item .count").first();
    await expect(badge).toBeVisible();
    expect((await badge.boundingBox())!.width).toBeLessThan(30);
    await page.keyboard.press("[");
    await expect(shell(page)).toHaveAttribute("data-sidebar", "always");
  });

  test("Sidebar width and count badges apply", async ({ page }) => {
    await open(page, "settings/sidebar");
    const w0 = (await box(page, ".sidebar")).width;
    await page.getByRole("group", { name: "Sidebar width" }).getByRole("button", { name: "Wide" }).click();
    await expect.poll(async () => (await box(page, ".sidebar")).width).toBeGreaterThan(w0 + 20);
    await expect(sidebar(page).locator(".count").first()).toBeVisible();
    await page.getByRole("switch", { name: "Count badges" }).click();
    await expect(sidebar(page).locator(".count")).toHaveCount(0);
  });

  test("Right dock: Hidden removes it, Show on hover reveals it at the right edge", async ({ page }) => {
    await open(page, "settings/sidebar");
    await page.getByRole("group", { name: "Right dock" }).getByRole("button", { name: "Hidden" }).click();
    await expect(page.locator(".rail")).toBeHidden();
    await page.getByRole("group", { name: "Right dock" }).getByRole("button", { name: "Show on hover" }).click();
    await expect(shell(page)).toHaveAttribute("data-dock", "hover");
    const r = await box(page, ".rail");
    expect(r.x).toBeGreaterThanOrEqual(1599);
    await page.mouse.move(1598, 300);
    await expect(shell(page)).toHaveAttribute("data-dock-open", "true");
    await page.keyboard.press("Escape");
    await expect(shell(page)).not.toHaveAttribute("data-dock-open", "true");
  });

  test("reduced motion: the panel does not animate", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await seed(page, { sidebar: "hover" });
    await open(page, "today");
    const dur = await page.locator(".sidebar").evaluate((e) => getComputedStyle(e).transitionDuration);
    expect(parseFloat(dur)).toBeLessThan(0.001);
  });

  test("Focus mode still hides the sidebar, and the hover zone with it", async ({ page }) => {
    await seed(page, { sidebar: "hover" });
    await open(page, "week");
    await page.keyboard.press("\\");
    await expect(shell(page)).toHaveAttribute("data-focus", "true");
    await expect(page.locator(".edge-hot-left")).toBeHidden();
    await page.mouse.move(2, 300);
    await page.waitForTimeout(400);
    await expect(page.locator(".sidebar")).toBeHidden();
    await page.keyboard.press("\\");
  });
});

test.describe("navigation items", () => {
  test("reorder and hide items; the choice survives a reload", async ({ page }) => {
    await open(page, "settings/sidebar");
    expect((await navNames(page)).slice(0, 3)).toEqual(["Today", "Task board", "Week"]);
    await page.getByRole("button", { name: "Move Week up" }).click();
    expect((await navNames(page)).slice(0, 3)).toEqual(["Today", "Week", "Task board"]);
    await page.getByRole("switch", { name: "Show Sprint in the sidebar" }).click();
    await expect(nav(page).getByRole("link", { name: "Sprint" })).toHaveCount(0);
    await page.reload();
    await expect.poll(async () => (await navNames(page)).slice(0, 3)).toEqual(["Today", "Week", "Task board"]); // the sidebar draws after the reload
    await expect(nav(page).getByRole("link", { name: "Sprint" })).toHaveCount(0);
    // still reachable from the keyboard chord, and the list in Settings keeps it (dimmed)
    await expect(page.getByRole("switch", { name: "Show Sprint in the sidebar" })).toHaveAttribute("aria-checked", "false");
    await page.keyboard.press("g");
    await page.keyboard.press("r");
    await expect(page).toHaveURL(/#\/sprint$/);
    // reset puts it all back, with Undo
    await page.goto("/#/settings/sidebar");
    await page.getByRole("button", { name: "Reset this section to defaults" }).click();
    expect((await navNames(page)).slice(0, 3)).toEqual(["Today", "Task board", "Week"]);
    await expect(nav(page).getByRole("link", { name: "Sprint" })).toHaveCount(1);
    await page.locator("[data-sonner-toast]", { hasText: "Section reset" }).getByRole("button", { name: "Undo", exact: true }).click();
    expect((await navNames(page)).slice(0, 3)).toEqual(["Today", "Week", "Task board"]);
    await expect(nav(page).getByRole("link", { name: "Sprint" })).toHaveCount(0);
  });
});

test.describe("narrow screens", () => {
  test.use({ viewport: { width: 800, height: 900 } });

  test("the category list is the first screen; a category pushes in and Settings goes back", async ({ page }) => {
    await open(page, "settings");
    const cats = page.getByRole("complementary", { name: "Settings categories" });
    await expect(cats).toBeVisible();
    await expect(page.locator(".sx-detail")).toBeHidden();
    await cats.getByRole("button", { name: "Appearance" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Appearance" })).toBeVisible();
    await expect(cats).toBeHidden();
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await expect(cats).toBeVisible();
    await expect(page).toHaveURL(/#\/settings$/);
    // search works here too and a result pushes in
    await page.getByRole("searchbox", { name: "Search settings" }).fill("translucency");
    await page.getByRole("button", { name: /Translucency/ }).click();
    await expect(page.locator('[data-row-id="translucent"]')).toBeVisible();
    await page.keyboard.press("Escape"); // back to the list
    await expect(cats).toBeVisible();
  });

  test("no horizontal scroll in a category at 800 px", async ({ page }) => {
    await open(page, "settings/appearance");
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(over).toBeLessThanOrEqual(0);
    const inner = await page.locator(".sx-detail").evaluate((e) => e.scrollWidth - e.clientWidth);
    expect(inner).toBeLessThanOrEqual(0);
  });
});

test.describe("touch screens", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 1100, height: 800 } });

  test("Show on hover falls back to a visible button that opens the sidebar", async ({ page }) => {
    await seed(page, { sidebar: "hover" });
    await open(page, "week");
    const btn = page.getByRole("button", { name: "Show navigation" });
    await expect(btn).toBeVisible();
    await expect(page.locator(".edge-hot-left")).toBeHidden();
    await btn.tap();
    await expect(shell(page)).toHaveAttribute("data-sb-open", "true");
  });
});

test.describe("review fixes", () => {
  test("the edge markers never block the pointer, and a drag to the left edge opens then closes the sidebar", async ({ page }) => {
    await seed(page, { sidebar: "hover", dock: "hover" });
    await open(page, "week");
    await page.mouse.move(800, 500);
    for (const sel of [".edge-hot-left", ".edge-hot-right"]) expect(await page.locator(sel).evaluate((e) => getComputedStyle(e).pointerEvents)).toBe("none");
    expect(await page.evaluate(() => document.elementFromPoint(2, 300)?.className ?? "")).not.toContain("edge-hot");
    const drag = (type: string, x: number) => page.evaluate(([t, cx]) => document.querySelector("#main")!.dispatchEvent(new DragEvent(t as string, { bubbles: true, clientX: cx as number, clientY: 300 })), [type, x]);
    await drag("dragover", 2);
    await expect(shell(page)).toHaveAttribute("data-sb-open", "true");
    await drag("dragover", 800);
    await expect(shell(page)).not.toHaveAttribute("data-sb-open", "true");
    await drag("dragover", 2);
    await expect(shell(page)).toHaveAttribute("data-sb-open", "true");
    await page.evaluate(() => document.querySelector("#main")!.dispatchEvent(new DragEvent("dragend", { bubbles: true })));
    await expect(shell(page)).not.toHaveAttribute("data-sb-open", "true");
  });

  test("a jump from search is one-shot: later category switches start at the top and nothing flashes again", async ({ page }) => {
    await open(page, "settings");
    await page.getByRole("searchbox", { name: "Search settings" }).fill("celebrations");
    await page.locator(".sx-results").getByRole("button", { name: /^Celebrations/ }).first().click();
    await expect(page.locator('[data-row-id="celebrations"]')).toBeVisible();
    await page.waitForTimeout(400);
    await page.getByRole("searchbox", { name: "Search settings" }).fill("");
    const cats = page.getByRole("complementary", { name: "Settings categories" });
    await cats.getByRole("button", { name: "About" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "About" })).toBeVisible();
    expect(await page.locator(".sx-detail").evaluate((e) => e.scrollTop)).toBe(0);
    await cats.getByRole("button", { name: "Appearance" }).click();
    await page.waitForTimeout(400);
    await expect(page.locator(".is-found")).toHaveCount(0);
    expect(await page.locator(".sx-detail").evaluate((e) => e.scrollTop)).toBe(0);
  });

  test("Week reset Undo still works after leaving Settings", async ({ page }) => {
    await open(page, "settings/week");
    await page.getByRole("group", { name: "Density" }).getByRole("button", { name: "Compact" }).click();
    await page.getByRole("button", { name: "Reset this section to defaults" }).click();
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("ppos.week.prefs.v1")!).density)).toBe("comfortable");
    await page.evaluate(() => (window.location.hash = "#/today")); // Settings unmounts
    await page.locator("[data-sonner-toast]", { hasText: "Section reset" }).getByRole("button", { name: "Undo", exact: true }).click();
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("ppos.week.prefs.v1")!).density)).toBe("compact");
  });

  test("Escape closes a dialog first and only then the hover sidebar", async ({ page }) => {
    await seed(page, { sidebar: "hover" });
    await open(page, "week");
    const reveal = async () => {
      await page.mouse.move(500, 300);
      await page.mouse.move(100, 300);
      await page.mouse.move(2, 300);
      await expect(shell(page)).toHaveAttribute("data-sb-open", "true");
      await page.mouse.move(100, 300);
    };
    // The menu covers the sidebar, which closes behind it after a moment because the pointer is no longer on it. That is fine, so the
    // Escape has to come before that: it is pressed in the page as soon as the menu is there, and what it alone did is read at once.
    await expect(async () => {
      await reveal();
      const open = await page.evaluate(async () => {
        const press = (key: string, ctrlKey = false) => (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key, code: ctrlKey ? "KeyK" : key, ctrlKey, bubbles: true, cancelable: true }));
        const menu = () => document.querySelector('[role="dialog"][aria-label="Command menu"]');
        const sidebar = () => document.querySelector(".shell")!.getAttribute("data-sb-open") === "true";
        press("k", true);
        for (let i = 0; i < 200 && !menu(); i++) await new Promise((r) => setTimeout(r, 5));
        const before = sidebar();
        press("Escape");
        await new Promise((r) => setTimeout(r, 0));
        return { before, after: sidebar() };
      });
      await expect(page.getByRole("dialog", { name: "Command menu" })).toHaveCount(0);
      expect(open).toEqual({ before: true, after: true });
    }).toPass({ timeout: 15_000 });
    await reveal();
    await page.keyboard.press("Escape");
    await expect(shell(page)).not.toHaveAttribute("data-sb-open", "true");
  });

  test("[ works with AltGr layouts (Ctrl+Alt held)", async ({ page }) => {
    await seed(page, { sidebar: "hover" });
    await open(page, "today");
    await page.evaluate(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "[", code: "Digit8", ctrlKey: true, altKey: true, bubbles: true })));
    await expect(shell(page)).toHaveAttribute("data-sidebar", "always");
  });

  test("choosing the custom colour that is already stored switches the accent to custom, with a focus ring", async ({ page }) => {
    await open(page, "settings/appearance");
    await expect(html(page)).toHaveAttribute("data-accent", "indigo");
    const input = page.getByLabel("Pick a custom accent colour");
    await input.click({ force: true });
    await expect(html(page)).toHaveAttribute("data-accent", "custom");
    await input.focus();
    expect(await page.locator(".sx-custom .swatch").evaluate((e) => getComputedStyle(e).outlineStyle)).not.toBe("none");
  });

  test("every shortcut row has its own id and search jumps to the right one", async ({ page }) => {
    await open(page, "settings/keyboard");
    const ids = await page.locator('[data-row-id^="kbd-"]').evaluateAll((els) => els.map((e) => e.getAttribute("data-row-id")!));
    expect(ids.length).toBeGreaterThan(20);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((i) => /^[a-z0-9-]+$/.test(i))).toBe(true);
    await page.getByRole("searchbox", { name: "Search settings" }).fill("pin unpin");
    await page.locator(".sx-results").getByRole("button", { name: /Sidebar: pin/ }).click();
    await expect(page.locator(".is-found")).toContainText("Sidebar: pin / unpin");
  });
});
