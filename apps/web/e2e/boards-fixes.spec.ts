import { expect, test, type Locator, type Page } from "@playwright/test";

// Delivery-review fixes for boards: oversized items, two tabs, narrow windows, failed app files.
test.use({ serviceWorkers: "block" });

const canvas = (page: Page) => page.getByRole("application", { name: "Board canvas" });

/** A new blank board with a unique name; returns the name. */
async function newBoard(page: Page, label: string): Promise<string> {
  const name = `${label} ${Date.now().toString(36)}`;
  await page.goto("/#/boards");
  await page.locator(".board-templates").getByRole("button", { name: "Blank board" }).click();
  const title = page.getByLabel("Board title");
  await expect(title).toHaveValue(/^Untitled board \d+$/);
  await title.fill(name);
  await title.press("Enter");
  await expect(canvas(page)).toBeVisible();
  return name;
}

async function addSticky(page: Page, x: number, y: number, text: string) {
  const box = (await canvas(page).boundingBox())!;
  await page.mouse.dblclick(box.x + x, box.y + y);
  await page.getByLabel("Edit text").fill(text);
  await page.mouse.click(box.x + box.width - 60, box.y + box.height - 60); // click away: the text is stored
}

const saved = (page: Page) => expect(page.locator(".board-save")).toHaveText("Saved", { timeout: 10_000 });

test("an oversized sticky and a very long pen stroke are repaired and never stop the board saving", async ({ page }) => {
  test.slow(); // 1,200 pen moves, one by one
  await page.setViewportSize({ width: 1500, height: 950 });
  await newBoard(page, "Big items");
  const box = (await canvas(page).boundingBox())!;

  // 12,000 characters: shortened to the server limit, with a visible message
  await addSticky(page, 300, 200, "x".repeat(12_000));
  await expect(page.getByText("Text shortened")).toBeVisible();

  // a long spiral with ~1200 pointer moves
  await page.getByRole("button", { name: /^Pen \(draw freehand\)/ }).click();
  const cx = box.x + 800;
  const cy = box.y + 450;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  for (let n = 1; n <= 1200; n++) await page.mouse.move(cx + Math.cos(n / 20) * (n / 5), cy + Math.sin(n / 20) * (n / 5));
  await page.mouse.up();
  await expect(page.locator(".b-drawing")).toHaveCount(1);

  // later edits still save
  await page.getByRole("button", { name: /^Select/ }).click();
  await addSticky(page, 300, 600, "after the big ones");
  await saved(page);
  await expect(page.getByText(/not saved/i)).toHaveCount(0);

  await page.reload();
  await expect(page.locator(".b-sticky", { hasText: "after the big ones" })).toHaveCount(1);
  await expect(page.locator(".b-drawing")).toHaveCount(1);
  await expect(page.locator(".b-sticky").first()).toBeVisible();
});

test("two tabs: a move in one tab does not undo text typed in the other, and neither tab gets stuck", async ({ context, page }) => {
  await page.setViewportSize({ width: 1500, height: 950 });
  const name = await newBoard(page, "Two tabs");
  await addSticky(page, 400, 250, "One");
  await saved(page);

  const other = await context.newPage();
  await other.setViewportSize({ width: 1500, height: 950 });
  await other.goto(page.url());
  await expect(other.locator(".b-sticky", { hasText: "One" })).toBeVisible();

  // tab B edits the text
  const box = (await canvas(other).boundingBox())!;
  await other.locator(".b-sticky", { hasText: "One" }).dblclick();
  await other.getByLabel("Edit text").fill("One - typed in tab B");
  await other.mouse.click(box.x + box.width - 60, box.y + box.height - 60);
  await saved(other);

  // tab A (still showing "One") only drags the sticky
  const sticky = page.locator(".b-sticky", { hasText: "One" });
  const sb = (await sticky.boundingBox())!;
  await page.mouse.move(sb.x + sb.width / 2, sb.y + sb.height / 2);
  await page.mouse.down();
  await page.mouse.move(sb.x + sb.width / 2 + 120, sb.y + sb.height / 2 + 60, { steps: 6 });
  await page.mouse.up();
  await saved(page);

  await page.reload();
  await expect(page.locator(".b-sticky", { hasText: "One - typed in tab B" })).toHaveCount(1);
  await expect(page.getByLabel("Board title")).toHaveValue(name);
});

test("two tabs: moving in one tab and typing in the other keeps both, with no conflict message", async ({ context, page }) => {
  await page.setViewportSize({ width: 1500, height: 950 });
  await newBoard(page, "Move then type");
  await addSticky(page, 400, 250, "One");
  await saved(page);
  const before = (await page.locator(".b-sticky", { hasText: "One" }).boundingBox())!;

  const other = await context.newPage();
  await other.setViewportSize({ width: 1500, height: 950 });
  await other.goto(page.url());
  await expect(other.locator(".b-sticky", { hasText: "One" })).toBeVisible();

  // tab A opens the text editor (this also pauses its refresh) ...
  await page.locator(".b-sticky", { hasText: "One" }).dblclick();
  const editor = page.getByLabel("Edit text");
  await expect(editor).toBeVisible();

  // ... tab B drags the sticky and saves
  const sb = (await other.locator(".b-sticky", { hasText: "One" }).boundingBox())!;
  await other.mouse.move(sb.x + sb.width / 2, sb.y + sb.height / 2);
  await other.mouse.down();
  await other.mouse.move(sb.x + sb.width / 2 + 160, sb.y + sb.height / 2 + 60, { steps: 6 });
  await other.mouse.up();
  await saved(other);

  // tab A types and clicks away: different fields, so it merges silently
  await editor.fill("One - typed in tab A");
  const box = (await canvas(page).boundingBox())!;
  await page.mouse.click(box.x + box.width - 60, box.y + box.height - 60);
  await saved(page);
  await expect(page.getByText(/edited in two places/i)).toHaveCount(0);
  await expect(page.getByText(/not saved/i)).toHaveCount(0);

  await page.reload();
  const typed = page.locator(".b-sticky", { hasText: "One - typed in tab A" });
  await expect(typed).toHaveCount(1);
  const after = (await typed.boundingBox())!;
  expect(after.x - before.x).toBeGreaterThan(100); // the move from tab B survived too
});

test("editing an item that another tab deleted says so and can restore it", async ({ context, page }) => {
  await page.setViewportSize({ width: 1500, height: 950 });
  await newBoard(page, "Deleted elsewhere");
  await addSticky(page, 400, 250, "Doomed");
  await saved(page);

  const other = await context.newPage();
  await other.setViewportSize({ width: 1500, height: 950 });
  await other.goto(page.url());
  await expect(other.locator(".b-sticky", { hasText: "Doomed" })).toBeVisible();

  await page.locator(".b-sticky", { hasText: "Doomed" }).dblclick();
  const editor = page.getByLabel("Edit text");
  await expect(editor).toBeVisible();

  // tab B deletes it
  await other.locator(".b-sticky", { hasText: "Doomed" }).click();
  await other.keyboard.press("Delete");
  await saved(other);

  // tab A keeps typing and clicks away
  await editor.fill("Doomed - three more paragraphs of work");
  const box = (await canvas(page).boundingBox())!;
  await page.mouse.click(box.x + box.width - 60, box.y + box.height - 60);
  await expect(page.getByText("This item was deleted on another tab or device")).toBeVisible({ timeout: 10_000 });
  await page.getByRole("button", { name: "Restore" }).click();
  await expect(page.locator(".b-sticky", { hasText: "Doomed - three more paragraphs of work" })).toHaveCount(1);
  await saved(page);

  await page.reload();
  await expect(page.locator(".b-sticky", { hasText: "Doomed - three more paragraphs of work" })).toHaveCount(1);
});

test("boards work from the keyboard: items are named, arrows move between them, Enter edits, N adds, Delete removes", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 950 });
  await newBoard(page, "Keyboard");
  await addSticky(page, 300, 200, "Alpha");
  await addSticky(page, 700, 200, "Beta");
  await saved(page);
  await page.keyboard.press("Escape");

  const alpha = page.getByRole("group", { name: "Sticky note: Alpha" });
  const beta = page.getByRole("group", { name: "Sticky note: Beta" });
  await expect(alpha).toHaveCount(1);
  await alpha.focus();
  await expect(alpha).toBeFocused();

  // arrows move between items
  await page.keyboard.press("ArrowRight");
  await expect(beta).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(alpha).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(beta).toBeFocused();

  // Enter edits; focus comes back to the item afterwards
  await page.keyboard.press("Enter");
  await page.getByLabel("Edit text").fill("Beta two");
  await page.keyboard.press("Control+Enter");
  const beta2 = page.getByRole("group", { name: "Sticky note: Beta two" });
  await expect(beta2).toBeFocused();

  // Delete removes it, and a screen-reader message says so
  await page.keyboard.press("Delete");
  await expect(beta2).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: /deleted/i }).first()).toBeAttached();

  // N adds a sticky in the middle of the view, ready to type
  await page.keyboard.press("n");
  await page.getByLabel("Edit text").fill("Gamma");
  await page.keyboard.press("Control+Enter");
  await expect(page.getByRole("group", { name: "Sticky note: Gamma" })).toBeFocused();

  // Escape leaves the board's items
  await page.keyboard.press("Escape");
  await expect(page.getByRole("group", { name: "Sticky note: Gamma" })).not.toBeFocused();
  await saved(page);
});

test("the board toolbar is reachable at 1024px: Present, Export and Delete are on screen", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await newBoard(page, "Narrow");
  const onScreen = async (l: Locator) => {
    await expect(l).toBeVisible();
    const box = (await l.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(1024);
  };
  await onScreen(page.getByRole("button", { name: /Present/ }));
  await page.getByRole("button", { name: "Export" }).click();
  await onScreen(page.getByRole("menu", { name: "Export" }));
  await expect(page.getByRole("menuitem", { name: "PNG image" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Export" })).toBeFocused();
  await page.getByRole("button", { name: "More board actions" }).click();
  const menu = page.getByRole("menu", { name: "More board actions" });
  await onScreen(menu);
  await expect(menu.getByRole("menuitem", { name: "Delete board" })).toBeVisible();
});

test("deleting a board can be undone", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 950 });
  const name = await newBoard(page, "Undo delete");
  await addSticky(page, 300, 200, "keep me");
  await saved(page);
  await page.getByRole("button", { name: "More board actions" }).click();
  await page.getByRole("menuitem", { name: "Delete board" }).click();
  await expect(page.getByText(`Deleted “${name}”`)).toBeVisible();
  await expect(page.locator(".board-tile", { hasText: name })).toHaveCount(0);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.locator(".board-tile", { hasText: name })).toBeVisible();
});

test("a screen whose app file cannot load shows a message with Reload instead of a blank page", async ({ page }) => {
  // the one automatic reload counts as already spent: a late reload would interrupt the navigation below
  await page.addInitScript(() => sessionStorage.setItem("ppos-chunk-reload", String(Date.now())));
  await page.route("**/assets/NotesView-*", (route) => route.abort());
  await page.goto("/#/notes");
  const alert = page.getByRole("alert").filter({ hasText: "Couldn't load this screen" });
  await expect(alert).toBeVisible({ timeout: 20_000 });
  await expect(alert.getByRole("button", { name: "Reload" })).toBeVisible();
  // the rest of the app still works
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.goto("/#/today");
  await expect(page.getByRole("link", { name: "Skip to content" })).toBeAttached();
});

// ---- third QA round: typed text is never lost, in any of these races

const boardId = (page: Page) => page.url().split("/boards/")[1]!.split(/[?#]/)[0]!;
type Item = { id: string; kind: string; text: string; updated_at: string };
const serverItems = async (page: Page): Promise<Item[]> => ((await (await page.request.get(`/api/boards/${boardId(page)}`)).json()) as { items: Item[] }).items;
const wholeItem = (id: string, kind: string, x: number, y: number, w: number, h: number, text: string, extra: object = {}) => ({ id, kind, x, y, w, h, z: 1, text, color: kind === "sticky" ? "yellow" : null, style: {}, ref_type: null, ref_id: null, from_id: null, to_id: null, ...extra });
const seed = async (page: Page, upserts: object[]) => {
  await page.request.post(`/api/boards/${boardId(page)}/changes`, { data: { upserts, deletes: [] } });
  await page.request.patch(`/api/boards/${boardId(page)}`, { data: { viewport: { x: 0, y: 0, zoom: 1 } } });
  await page.reload();
};
const clickAway = async (page: Page) => {
  const box = (await canvas(page).boundingBox())!;
  await page.mouse.click(box.x + box.width - 60, box.y + box.height - 60);
};

test("B4: text typed while a conflicting save is in flight is kept", async ({ context, page }) => {
  await page.setViewportSize({ width: 1500, height: 950 });
  await newBoard(page, "In flight");
  await seed(page, [wholeItem("s1", "sticky", 200, 200, 200, 140, "S1")]);
  const other = await context.newPage();
  await other.setViewportSize({ width: 1500, height: 950 });
  await other.goto(page.url());
  await other.locator("[data-item=s1]").dblclick();
  await other.getByLabel("Edit text").fill("S1 other tab");
  await clickAway(other);
  await saved(other);

  // tab A is still on the old text; its saves take 1.5 s to answer
  await page.route("**/api/boards/*/changes", async (route) => {
    await new Promise((r) => setTimeout(r, 1500));
    await route.continue();
  });
  await page.locator("[data-item=s1]").dblclick();
  await page.getByLabel("Edit text").fill("S1 FIRST");
  await clickAway(page); // the save is on its way ...
  await page.locator("[data-item=s1]").dblclick();
  await page.getByLabel("Edit text").fill("S1 FIRST SECOND");
  await clickAway(page); // ... and this is typed while it is in flight
  await expect(page.getByText(/edited in two places/i)).toBeVisible({ timeout: 10_000 });
  await saved(page);
  const texts = (await serverItems(page)).map((i) => i.text).join(" | ");
  expect(texts).toContain("S1 other tab");
  expect(texts).toContain("S1 FIRST SECOND");
  await expect(page.locator(".b-sticky", { hasText: "S1 FIRST SECOND" })).toHaveCount(1);
});

test("B1: an arrow label typed in a conflict is kept next to the arrow, and Use mine applies it", async ({ context, page }) => {
  await page.setViewportSize({ width: 1500, height: 950 });
  await newBoard(page, "Arrow label");
  await seed(page, [
    wholeItem("s1", "sticky", 100, 150, 180, 120, "S1"),
    wholeItem("s2", "sticky", 500, 150, 180, 120, "S2"),
    wholeItem("c1", "connector", 0, 0, 0, 0, "label", { z: 3, from_id: "s1", to_id: "s2", style: { end: "arrow" } }),
  ]);
  const hit = (await page.locator("[data-item=c1] line.hit").boundingBox())!;
  await page.mouse.dblclick(hit.x + hit.width / 2, hit.y + hit.height / 2);
  await expect(page.getByLabel("Edit text")).toBeVisible();
  // the other tab renames the arrow meanwhile
  const c1 = (await serverItems(page)).find((i) => i.id === "c1")!;
  await page.request.post(`/api/boards/${boardId(page)}/changes`, { data: { upserts: [{ id: "c1", base: c1.updated_at, text: "label from B", base_values: { text: "label" } }], deletes: [] } });
  await page.getByLabel("Edit text").fill("IMPORTANT label typed in A");
  await page.keyboard.press("Enter");
  await expect(page.getByText(/edited in two places/i)).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText("in a note next to the arrow")).toBeVisible();
  await saved(page);
  expect((await serverItems(page)).map((i) => i.text)).toEqual(expect.arrayContaining(["label from B", "IMPORTANT label typed in A"]));
  await page.getByRole("button", { name: "Use mine instead" }).click();
  await saved(page);
  const after = await serverItems(page);
  expect(after.find((i) => i.id === "c1")!.text).toBe("IMPORTANT label typed in A");
  expect(after.filter((i) => i.kind === "text")).toHaveLength(0);
  void context;
});

test("B2: undo only reverts what this tab did, never another tab's work", async ({ context, page }) => {
  await page.setViewportSize({ width: 1500, height: 950 });
  await newBoard(page, "Undo");
  await seed(page, [wholeItem("s1", "sticky", 150, 150, 200, 140, "S1"), wholeItem("s2", "sticky", 550, 150, 200, 140, "S2")]);
  await page.locator("[data-item=s1]").dblclick();
  await page.getByLabel("Edit text").fill("S1 typed in A");
  await clickAway(page);
  await saved(page);

  const other = await context.newPage();
  await other.setViewportSize({ width: 1500, height: 950 });
  await other.goto(page.url());
  await other.locator("[data-item=s2]").dblclick();
  await other.getByLabel("Edit text").fill("S2 typed in B");
  await clickAway(other);
  await addSticky(other, 700, 600, "created in B");
  await saved(other);

  // A picks the changes up by itself, then undoes twice
  await expect(page.locator(".b-sticky", { hasText: "created in B" })).toBeVisible({ timeout: 20_000 });
  await clickAway(page);
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  await saved(page);
  const texts = (await serverItems(page)).map((i) => i.text);
  expect(texts).toEqual(expect.arrayContaining(["S2 typed in B", "created in B"]));
  expect(texts).not.toContain("S1 typed in A"); // A's own edit was undone
  await expect(page.locator(".b-sticky", { hasText: "created in B" })).toHaveCount(1);
});

test("B3: a tab that closed with unsaved text leaves its own outbox; another tab's save does not clear it", async ({ context, page }) => {
  await page.setViewportSize({ width: 1500, height: 950 });
  await newBoard(page, "Outboxes");
  await seed(page, [wholeItem("s1", "sticky", 150, 150, 200, 140, "S1"), wholeItem("s2", "sticky", 550, 150, 200, 140, "S2")]);
  const url = page.url();
  // tab A cannot reach the server and has unsaved text
  await page.route("**/api/boards/*/changes", (route) => route.abort("connectionreset"));
  await page.locator("[data-item=s1]").dblclick();
  await page.getByLabel("Edit text").fill("S1 typed in A, not saved");
  await clickAway(page);
  await expect(page.locator(".board-save")).toHaveText(/not saved|error|retry/i, { timeout: 10_000 });
  // tab B saves something else on the same board
  const other = await context.newPage();
  await other.setViewportSize({ width: 1500, height: 950 });
  await other.goto(url);
  await other.locator("[data-item=s2]").dblclick();
  await other.getByLabel("Edit text").fill("S2 typed in B");
  await clickAway(other);
  await saved(other);
  const keys = await other.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("ppos-board-outbox:")));
  expect(keys.length).toBe(1); // A's outbox is still there after B's save
  await page.unroute("**/api/boards/*/changes");
  await page.close(); // A goes away (its unload save cannot reach the server either way)
  // a third tab replays what A left behind
  const third = await context.newPage();
  await third.setViewportSize({ width: 1500, height: 950 });
  await third.goto(url);
  await expect(third.locator(".b-sticky", { hasText: "S1 typed in A, not saved" })).toBeVisible({ timeout: 15_000 });
  await saved(third);
  const texts = (await serverItems(third)).map((i) => i.text);
  expect(texts).toEqual(expect.arrayContaining(["S1 typed in A, not saved", "S2 typed in B"]));
});

test("a board that cannot be loaded says so and loads again with Try again", async ({ page }) => {
  await newBoard(page, "Load retry");
  const url = page.url();
  await page.route("**/api/boards/*", (route) => (route.request().method() === "GET" && !route.request().url().includes("files") ? route.abort("connectionreset") : route.continue()), { times: 6 });
  await page.goto("/#/boards");
  await page.goto(url);
  await page.reload();
  await expect(page.getByRole("alert", { name: "Board not loaded" })).toBeVisible({ timeout: 15_000 });
  await page.unroute("**/api/boards/*");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(canvas(page)).toBeVisible();
});

test("keyboard: Page Down reaches arrows and comments, and Delete leaves focus on a neighbour", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 950 });
  await newBoard(page, "Keys");
  await seed(page, [
    wholeItem("s1", "sticky", 100, 150, 180, 120, "S1"),
    wholeItem("s2", "sticky", 500, 150, 180, 120, "S2"),
    wholeItem("c1", "connector", 0, 0, 0, 0, "the arrow", { z: 3, from_id: "s1", to_id: "s2", style: { end: "arrow" } }),
  ]);
  await page.locator("[data-item=s1]").focus();
  await page.keyboard.press("PageDown"); // s2
  await page.keyboard.press("PageDown"); // the arrow
  await expect(page.locator("[data-item=c1]")).toBeFocused();
  await expect(page.locator("[data-item=c1]")).toHaveAttribute("aria-label", /Arrow from .* to .*: the arrow/);
  await page.keyboard.press("Enter"); // edit the label from the keyboard
  await expect(page.getByLabel("Edit text")).toBeVisible();
  await page.getByLabel("Edit text").fill("renamed by keyboard");
  await page.keyboard.press("Enter");
  await saved(page);
  expect((await serverItems(page)).find((i) => i.id === "c1")!.text).toBe("renamed by keyboard");
  // Delete: focus goes to a neighbour, not to the page
  await page.locator("[data-item=s2]").focus();
  await page.keyboard.press("Delete");
  await expect(page.locator("[data-item=s1]")).toBeFocused();
});

// ---- fourth QA round: what the server merged is shown, deletes and undo respect other tabs

type Cell = { r: number; c: number };
const typeCell = async (page: Page, id: string, { r, c }: Cell, text: string) => {
  await page.locator(`[data-item=${id}] [data-r="${r}"][data-c="${c}"]`).dblclick();
  await page.locator(".b-cell-input").press("End");
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
};
const serverText = async (page: Page, id: string) => (await serverItems(page)).find((i) => i.id === id)!.text;
/** Hold this tab's change poll still, so it stays on the copy it has (a tab that has not looked yet). */
const freezePoll = async (page: Page) => {
  const r = (await (await page.request.get(`/api/boards/${boardId(page)}/revision`)).json()) as { version: number; updated_at: string };
  await page.route("**/api/boards/*/revision", (route) => route.fulfill({ json: r }));
};
const TABLE = "a\tb\tc\nd\te\tf\ng\th\ti";

test("B1: the table cell another tab typed is shown after this tab's save, and this tab's next cell does not erase it", async ({ context, page }) => {
  await page.setViewportSize({ width: 1500, height: 950 });
  await newBoard(page, "Merged shown");
  await seed(page, [wholeItem("tb", "table", 100, 200, 330, 120, TABLE)]);
  const other = await context.newPage();
  await other.setViewportSize({ width: 1500, height: 950 });
  await other.goto(page.url());
  await expect(other.locator("[data-item=tb]")).toBeVisible();
  await freezePoll(page); // tab A has not looked at the board since: this is the stale-save path

  await typeCell(other, "tb", { r: 0, c: 0 }, " typed-in-B");
  await saved(other);
  await typeCell(page, "tb", { r: 1, c: 1 }, " A1");
  await saved(page);
  // the merge happened on the server: A shows B's cell right away, without waiting for a refresh
  await expect(page.locator("[data-item=tb]")).toContainText("typed-in-B");
  await typeCell(page, "tb", { r: 2, c: 2 }, " A2");
  await saved(page);
  await expect.poll(() => serverText(page, "tb")).toBe("a typed-in-B\tb\tc\nd\te A1\tf\ng\th\ti A2");
  await expect(page.getByText(/edited in two places/i)).toHaveCount(0);
});

test("B1: a move another tab made is shown after this tab's save, and this tab's next edit keeps it", async ({ context, page }) => {
  await page.setViewportSize({ width: 1500, height: 950 });
  await newBoard(page, "Merged move");
  await seed(page, [wholeItem("s1", "sticky", 200, 200, 200, 140, "S1")]);
  const other = await context.newPage();
  await other.setViewportSize({ width: 1500, height: 950 });
  await other.goto(page.url());
  await expect(other.locator("[data-item=s1]")).toBeVisible();
  await freezePoll(page);
  const sb = (await other.locator("[data-item=s1]").boundingBox())!;
  await other.mouse.move(sb.x + sb.width / 2, sb.y + sb.height / 2);
  await other.mouse.down();
  await other.mouse.move(sb.x + sb.width / 2 + 300, sb.y + sb.height / 2, { steps: 6 });
  await other.mouse.up();
  await saved(other);
  const movedTo = ((await serverItems(page)).find((i) => i.id === "s1") as unknown as { x: number }).x;
  expect(movedTo).toBeGreaterThan(400);

  await page.locator("[data-item=s1]").dblclick();
  await page.getByLabel("Edit text").fill("S1 typed in A");
  await clickAway(page);
  await saved(page);
  const here = (await page.locator("[data-item=s1]").boundingBox())!;
  expect(Math.abs(here.x - (sb.x + 300))).toBeLessThan(6); // A shows B's move now
  await page.locator("[data-item=s1]").dblclick();
  await page.getByLabel("Edit text").fill("S1 typed in A again");
  await clickAway(page);
  await saved(page);
  const after = (await serverItems(page)).find((i) => i.id === "s1") as unknown as { x: number; text: string };
  expect(after.text).toBe("S1 typed in A again");
  expect(after.x).toBe(movedTo); // never reverted to the old place
});

test("M3: deleting an item another tab saved after you last saw it keeps it, says so, and can still be deleted", async ({ context, page }) => {
  await page.setViewportSize({ width: 1500, height: 950 });
  await newBoard(page, "Stale delete");
  await seed(page, [wholeItem("s1", "sticky", 200, 200, 200, 140, "S1"), wholeItem("s2", "sticky", 600, 200, 200, 140, "S2")]);
  const other = await context.newPage();
  await other.setViewportSize({ width: 1500, height: 950 });
  await other.goto(page.url());
  await other.locator("[data-item=s1]").dblclick();
  await freezePoll(page);
  await other.getByLabel("Edit text").fill("S1 typed in B");
  await clickAway(other);
  await saved(other);

  await page.locator("[data-item=s1]").click();
  await page.keyboard.press("Delete");
  await expect(page.getByText("Not deleted: changed on another tab")).toBeVisible({ timeout: 10_000 });
  await expect(page.locator("[data-item=s1]")).toContainText("S1 typed in B");
  expect((await serverItems(page)).map((i) => i.text)).toContain("S1 typed in B");
  // an item nobody else touched is deleted as usual
  await page.locator("[data-item=s2]").click();
  await page.keyboard.press("Delete");
  await saved(page);
  expect((await serverItems(page)).map((i) => i.id)).not.toContain("s2");
  // and the message offers the way through
  await page.getByRole("button", { name: "Delete anyway" }).click();
  await saved(page);
  await expect.poll(async () => (await serverItems(page)).map((i) => i.id)).not.toContain("s1");
});

test("m1: undo in a tab that has not seen another tab's move leaves that move alone", async ({ context, page }) => {
  await page.setViewportSize({ width: 1500, height: 950 });
  await newBoard(page, "Undo stale move");
  await seed(page, [wholeItem("s1", "sticky", 200, 200, 200, 140, "S1")]);
  const drag = async (p: Page, dx: number) => {
    const b = (await p.locator("[data-item=s1]").boundingBox())!;
    await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await p.mouse.down();
    await p.mouse.move(b.x + b.width / 2 + dx, b.y + b.height / 2, { steps: 6 });
    await p.mouse.up();
  };
  const xOf = async () => ((await serverItems(page)).find((i) => i.id === "s1") as unknown as { x: number }).x;
  await drag(page, 150); // A moves it (undoable)
  await saved(page);
  await freezePoll(page);
  const other = await context.newPage();
  await other.setViewportSize({ width: 1500, height: 950 });
  await other.goto(page.url());
  await drag(other, 300); // B moves it further
  await saved(other);
  const theirs = await xOf();
  expect(theirs).toBeGreaterThan(600);

  await clickAway(page);
  await page.keyboard.press("Control+z"); // A's screen still shows its own move: undo it
  await saved(page);
  expect(await xOf()).toBe(theirs); // B's move is still there
  await expect(page.locator("[data-item=s1]")).toBeVisible();
});

test("m2: a table cell can be undone while another tab typed a different cell", async ({ context, page }) => {
  await page.setViewportSize({ width: 1500, height: 950 });
  await newBoard(page, "Undo cell");
  await seed(page, [wholeItem("tb", "table", 100, 200, 330, 120, TABLE)]);
  await typeCell(page, "tb", { r: 0, c: 0 }, " mine");
  await saved(page);
  const other = await context.newPage();
  await other.setViewportSize({ width: 1500, height: 950 });
  await other.goto(page.url());
  await typeCell(other, "tb", { r: 2, c: 2 }, " theirs");
  await saved(other);
  await expect(page.locator("[data-item=tb]")).toContainText("theirs", { timeout: 20_000 }); // A picked it up
  await clickAway(page);
  await page.keyboard.press("Control+z");
  await saved(page);
  expect(await serverText(page, "tb")).toBe("a\tb\tc\nd\te\tf\ng\th\ti theirs");
  await expect(page.getByText("Nothing to undo")).toHaveCount(0);
});

test("m2: the same undo works in a tab that has not yet seen the other cell", async ({ context, page }) => {
  await page.setViewportSize({ width: 1500, height: 950 });
  await newBoard(page, "Undo cell stale");
  await seed(page, [wholeItem("tb", "table", 100, 200, 330, 120, TABLE)]);
  await typeCell(page, "tb", { r: 0, c: 0 }, " mine");
  await saved(page);
  await freezePoll(page);
  const other = await context.newPage();
  await other.setViewportSize({ width: 1500, height: 950 });
  await other.goto(page.url());
  await typeCell(other, "tb", { r: 2, c: 2 }, " theirs");
  await saved(other);
  await clickAway(page);
  await page.keyboard.press("Control+z");
  await saved(page);
  expect(await serverText(page, "tb")).toBe("a\tb\tc\nd\te\tf\ng\th\ti theirs");
  await expect(page.locator("[data-item=tb]")).toContainText("theirs"); // the merged table is on screen
});

// ---- fifth QA round: an open editor, drag undo, children of a deleted item, the copy kept during a save

const second = async (context: import("@playwright/test").BrowserContext, page: Page, wait: string) => {
  const other = await context.newPage();
  await other.setViewportSize({ width: 1500, height: 950 });
  await other.goto(page.url());
  await expect(other.locator(wait)).toBeVisible();
  return other;
};
/** Tab B saves new text for an item (its own save, not seen by tab A). */
const typeIn = async (other: Page, id: string, text: string) => {
  await other.locator(`[data-item=${id}]`).dblclick();
  await other.getByLabel("Edit text").fill(text);
  await clickAway(other);
  await saved(other);
};

test("NB1: text typed in a box that was open when a merged answer arrived never overwrites the other tab's text", async ({ context, page }) => {
  await page.setViewportSize({ width: 1500, height: 950 });
  await newBoard(page, "Open editor");
  await seed(page, [wholeItem("s1", "sticky", 200, 200, 200, 140, "S1")]);
  const other = await second(context, page, "[data-item=s1]");
  await freezePoll(page); // A has not seen B's text
  await typeIn(other, "s1", "S1 written by B");
  await page.route("**/api/boards/*/changes", async (route) => {
    await new Promise((r) => setTimeout(r, 1200));
    await route.continue();
  });
  // A nudges the sticky and opens its text box before that save answers; the merged copy (with B's text) arrives under the open box
  await page.locator("[data-item=s1]").click({ position: { x: 8, y: 8 } });
  await page.keyboard.press("Shift+ArrowRight");
  await page.waitForTimeout(600);
  await page.locator("[data-item=s1]").dblclick({ position: { x: 30, y: 30 } });
  const box = page.getByLabel("Edit text");
  await expect(box).toBeVisible();
  await page.waitForTimeout(2200);
  await box.press("End");
  await page.keyboard.type(" + A typed");
  await clickAway(page);
  await expect(page.getByText(/edited in two places/i)).toBeVisible({ timeout: 10_000 });
  await saved(page);
  const texts = (await serverItems(page)).map((i) => i.text);
  expect(texts).toContain("S1 written by B");
  expect(texts.some((t) => t.includes("+ A typed"))).toBe(true);
});

test("NB1: the same for a table cell that is open when the merged answer arrives", async ({ context, page }) => {
  await page.setViewportSize({ width: 1500, height: 950 });
  await newBoard(page, "Open cell");
  await seed(page, [wholeItem("tb", "table", 100, 200, 330, 120, TABLE)]);
  const other = await second(context, page, "[data-item=tb]");
  await freezePoll(page);
  await typeCell(other, "tb", { r: 0, c: 0 }, " by-B");
  await saved(other);
  await page.route("**/api/boards/*/changes", async (route) => {
    await new Promise((r) => setTimeout(r, 1200));
    await route.continue();
  });
  await page.locator("[data-item=tb]").click({ position: { x: 4, y: 4 } });
  await page.keyboard.press("Shift+ArrowRight");
  await page.waitForTimeout(600);
  await page.locator(`[data-item=tb] [data-r="0"][data-c="0"]`).dblclick();
  await page.waitForTimeout(2200);
  await page.locator(".b-cell-input").press("End");
  await page.keyboard.type(" by-A");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await saved(page);
  const all = (await serverItems(page)).map((i) => i.text).join(" | ");
  expect(all).toContain("a by-B"); // B's cell is never overwritten
  expect(all).toContain("by-A"); // A's is kept in a copy
});

test("NB2: undoing a drag moves only the dragged item back, never another tab's text or colour", async ({ context, page }) => {
  await page.setViewportSize({ width: 1500, height: 950 });
  await newBoard(page, "Drag step");
  await seed(page, [wholeItem("s1", "sticky", 200, 200, 180, 120, "S1"), wholeItem("s2", "sticky", 600, 200, 180, 120, "S2")]);
  const other = await second(context, page, "[data-item=s2]");
  await freezePoll(page);
  await typeIn(other, "s2", "S2 written in tab B");
  await page.route("**/api/boards/*/changes", async (route) => {
    await new Promise((r) => setTimeout(r, 1500));
    await route.continue();
  });
  await page.locator("[data-item=s2]").click({ position: { x: 8, y: 8 } });
  await page.locator(".b-toolbar .b-swatch").nth(3).click(); // A recolours s2: that save merges with B's text
  await page.keyboard.press("Escape");
  const bb = (await page.locator("[data-item=s1]").boundingBox())!;
  await page.mouse.move(bb.x + 10, bb.y + bb.height - 10);
  await page.mouse.down(); // A drags s1 while that save is under way
  for (let k = 1; k <= 3; k++) {
    await page.mouse.move(bb.x + 10 + k * 20, bb.y + bb.height - 10 + k * 10);
    await page.waitForTimeout(150);
  }
  await page.waitForTimeout(2400); // the merged answer arrives during the drag
  await page.mouse.move(bb.x + 90, bb.y + bb.height + 30);
  await page.mouse.up();
  await saved(page);
  await clickAway(page);
  await page.keyboard.press("Control+z"); // undo the drag
  await saved(page);
  const s1 = (await serverItems(page)).find((i) => i.id === "s1") as unknown as { x: number };
  expect(s1.x).toBe(200); // the drag was undone ...
  expect(await serverText(page, "s2")).toBe("S2 written in tab B"); // ... and nothing else
});

test("NM2: deleting an item keeps the comment and the arrow another tab added or edited on it", async ({ context, page }) => {
  await page.setViewportSize({ width: 1500, height: 950 });
  await newBoard(page, "Child items");
  await seed(page, [
    wholeItem("s1", "sticky", 200, 200, 180, 120, "S1"),
    wholeItem("s2", "sticky", 600, 200, 180, 120, "S2"),
    wholeItem("c1", "connector", 0, 0, 0, 0, "L", { z: 3, from_id: "s1", to_id: "s2", style: { end: "arrow" } }),
    wholeItem("cm1", "comment", 0, 0, 0, 0, "note on s1", { z: 4, to_id: "s1" }),
  ]);
  await expect(page.locator("[data-item=s1]")).toBeVisible();
  await freezePoll(page);
  const rev = async (id: string) => ((await serverItems(page)).find((i) => i.id === id) as unknown as { updated_at: string }).updated_at;
  const save = async (u: object) => expect((await page.request.post(`/api/boards/${boardId(page)}/changes`, { data: { upserts: [u], deletes: [] } })).ok()).toBe(true);
  // B edits the comment and adds a new comment and a new arrow
  await save({ id: "cm1", base: await rev("cm1"), base_values: { text: "note on s1" }, text: "note on s1 + B replied" });
  await save(wholeItem("cmB", "comment", 0, 0, 0, 0, "B: keep this", { z: 9, to_id: "s1" }));
  await save(wholeItem("cB", "connector", 0, 0, 0, 0, "B arrow", { z: 9, from_id: "s2", to_id: "s1", style: { end: "arrow" } }));

  await page.locator("[data-item=s1]").focus();
  await page.keyboard.press("Delete");
  await expect(page.getByText("Not deleted: changed on another tab")).toBeVisible({ timeout: 10_000 });
  await saved(page);
  const ids = (await serverItems(page)).map((i) => i.id).sort();
  expect(ids).toEqual(["c1", "cB", "cm1", "cmB", "s1", "s2"]); // nothing was wiped
  expect(await serverText(page, "cm1")).toBe("note on s1 + B replied");
  await expect(page.locator("[data-item=cmB], [data-item=cB]").first()).toBeVisible(); // and A now shows what it had not seen
  await expect(page.locator("[data-item=s1]")).toBeFocused(); // keyboard users keep their place
  // P2: Ctrl+Z on that refused delete says so, instead of "nothing to undo ... removed on another tab"
  await page.keyboard.press("Control+z");
  await expect(page.getByText("That delete did not happen")).toBeVisible();
});

test("m-D2: a move or a colour another tab made does not block a delete; the item is just deleted", async ({ context, page }) => {
  await page.setViewportSize({ width: 1500, height: 950 });
  await newBoard(page, "After a move");
  await seed(page, [wholeItem("s1", "sticky", 200, 200, 180, 120, "S1"), wholeItem("s2", "sticky", 600, 200, 180, 120, "S2")]);
  await expect(page.locator("[data-item=s1]")).toBeVisible();
  await freezePoll(page);
  const cur = ((await serverItems(page)).find((i) => i.id === "s1") as unknown as { updated_at: string }).updated_at;
  await page.request.post(`/api/boards/${boardId(page)}/changes`, { data: { upserts: [{ id: "s1", base: cur, base_values: { x: 200, color: "yellow" }, x: 260, color: "pink" }], deletes: [] } });
  await page.locator("[data-item=s1]").click({ position: { x: 8, y: 8 } });
  await page.keyboard.press("Delete");
  await saved(page);
  await expect.poll(async () => (await serverItems(page)).map((i) => i.id)).toEqual(["s2"]);
  await expect(page.getByText("Not deleted")).toHaveCount(0);
});

test("m-D4: a Not deleted message is gone when you open another board", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 950 });
  await newBoard(page, "Toast board");
  await seed(page, [wholeItem("s1", "sticky", 200, 200, 180, 120, "S1")]);
  await expect(page.locator("[data-item=s1]")).toBeVisible();
  await freezePoll(page);
  const cur = ((await serverItems(page)).find((i) => i.id === "s1") as unknown as { updated_at: string }).updated_at;
  await page.request.post(`/api/boards/${boardId(page)}/changes`, { data: { upserts: [{ id: "s1", base: cur, base_values: { text: "S1" }, text: "S1 by B" }], deletes: [] } });
  await page.locator("[data-item=s1]").click({ position: { x: 8, y: 8 } });
  await page.keyboard.press("Delete");
  await expect(page.getByText("Not deleted: changed on another tab")).toBeVisible({ timeout: 10_000 });
  await page.goto("/#/boards");
  await expect(page.getByText("Not deleted: changed on another tab")).toHaveCount(0);
});

test("NM1: while a save is in flight the browser's copy holds the typed text and the deleted items", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 950 });
  await newBoard(page, "Copy in flight");
  await seed(page, [wholeItem("s1", "sticky", 200, 200, 180, 120, "S1"), wholeItem("s2", "sticky", 600, 200, 180, 120, "S2")]);
  await expect(page.locator("[data-item=s1]")).toBeVisible();
  await page.route("**/api/boards/*/changes", () => undefined); // the request hangs (a stalled server or network)
  await page.locator("[data-item=s1]").dblclick();
  await page.getByLabel("Edit text").fill("S1 typed while the server stalls");
  await clickAway(page);
  await page.locator("[data-item=s2]").click({ position: { x: 8, y: 8 } });
  await page.keyboard.press("Delete");
  await expect(page.locator(".board-save")).toHaveText(/Saving/, { timeout: 5000 });
  await page.waitForTimeout(1200);
  const box = async () =>
    page.evaluate(() => {
      const k = Object.keys(localStorage).find((x) => x.startsWith("ppos-board-outbox:"));
      return k ? (JSON.parse(localStorage.getItem(k)!) as { up: { item: { id: string; text: string } }[]; del: { id: string }[] }) : null;
    });
  const b = await box();
  expect(b).not.toBeNull();
  expect(b!.up.some((e) => e.item.text === "S1 typed while the server stalls")).toBe(true);
  expect(b!.del.map((d) => d.id)).toContain("s2");
});

test("NB6-1: a comment popover left open across a background check never overwrites another device's edit", async ({ page, request }) => {
  test.setTimeout(60_000);
  const board = await (await request.post("/api/boards", { data: { title: `Comment poll ${Date.now()}` } })).json();
  await request.post(`/api/boards/${board.id}/changes`, {
    data: {
      upserts: [
        { id: "s1", kind: "sticky", x: 100, y: 100, w: 220, h: 140, text: "S1", color: "yellow" },
        { id: "cm1", kind: "comment", x: 300, y: 90, w: 24, h: 24, to_id: "s1", text: "Question: ship it?", style: {} },
      ],
      deletes: [],
    },
  });
  const items = async () => (await (await request.get(`/api/boards/${board.id}`)).json()).items as { id: string; text: string; updated_at: string }[];
  await page.setViewportSize({ width: 1500, height: 950 });
  await page.goto(`/#/boards/${board.id}`);
  await page.locator("[data-pin=cm1]").click();
  const ta = page.getByLabel("Comment text");
  await expect(ta).toBeVisible();
  // another device replies to the same comment while this popover is open
  const cur = (await items()).find((i) => i.id === "cm1")!;
  await request.post(`/api/boards/${board.id}/changes`, {
    data: { upserts: [{ id: "cm1", base: cur.updated_at, base_values: { text: cur.text }, text: `${cur.text}\nB: NO, legal says wait` }], deletes: [] },
  });
  await page.waitForTimeout(10_000); // the board's 8 s background check runs meanwhile
  await ta.press("End");
  await page.keyboard.type("\nA: yes, ship it");
  await page.keyboard.press("Escape");
  await expect(page.locator(".board-save")).toHaveText("Saved", { timeout: 10_000 });
  await expect.poll(async () => (await items()).map((i) => i.text).join("|")).toContain("A: yes, ship it");
  const texts = (await items()).map((i) => i.text);
  expect(texts.some((t) => t.includes("legal says wait"))).toBe(true);
  expect(texts.some((t) => t.includes("A: yes, ship it"))).toBe(true);
});

test("deleted elsewhere: Restore brings the item back with the text typed here after the other tab deleted it", async ({ context, page }) => {
  await page.setViewportSize({ width: 1500, height: 950 });
  await newBoard(page, "Gone then restore");
  await seed(page, [wholeItem("s1", "sticky", 200, 200, 200, 140, "New [b19]")]);
  const other = await second(context, page, "[data-item=s1]");
  await freezePoll(other); // B has not seen the delete
  await page.locator("[data-item=s1]").focus();
  await page.keyboard.press("Delete");
  await expect.poll(async () => (await serverItems(page)).length).toBe(0);
  await other.locator("[data-item=s1]").dblclick();
  await other.getByLabel("Edit text").fill("New [b19] [b46]");
  await clickAway(other);
  await expect(other.getByText("This item was deleted on another tab or device")).toBeVisible({ timeout: 10_000 });
  await other.getByRole("button", { name: "Restore" }).click();
  await saved(other);
  await expect.poll(async () => (await serverItems(page)).map((i) => i.text)).toEqual(["New [b19] [b46]"]);
});

test("deleted elsewhere: the Restore / Discard choice stays, and is offered again after a reload", async ({ context, page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1500, height: 950 });
  await newBoard(page, "Gone stays");
  await seed(page, [wholeItem("s1", "sticky", 200, 200, 200, 140, "New [b19]"), wholeItem("s2", "sticky", 600, 200, 200, 140, "Other")]);
  const other = await second(context, page, "[data-item=s1]");
  await freezePoll(other);
  await page.locator("[data-item=s1]").focus();
  await page.keyboard.press("Delete");
  await expect.poll(async () => (await serverItems(page)).length).toBe(1);
  await other.locator("[data-item=s1]").dblclick();
  await other.getByLabel("Edit text").fill("New [b19] [b46]");
  await clickAway(other);
  const toast = other.getByText("This item was deleted on another tab or device");
  await expect(toast).toBeVisible({ timeout: 10_000 });
  await other.waitForTimeout(25_000); // no timeout: it waits for a choice
  await expect(toast).toBeVisible();
  // leave before choosing: the choice is offered again when the board is opened
  await other.reload();
  await expect(other.locator("[data-item=s2]")).toBeVisible();
  await expect(toast).toBeVisible({ timeout: 10_000 });
  await other.getByRole("button", { name: "Restore" }).click();
  await saved(other);
  await expect.poll(async () => (await serverItems(page)).map((i) => i.text).sort()).toEqual(["New [b19] [b46]", "Other"]);
  // and a discarded one is not offered again
  await other.reload();
  await expect(other.locator("[data-item=s1]")).toBeVisible();
  await expect(toast).toHaveCount(0);
});

test("deleted elsewhere: Discard drops the saved copy for good", async ({ context, page }) => {
  await page.setViewportSize({ width: 1500, height: 950 });
  await newBoard(page, "Gone discard");
  await seed(page, [wholeItem("s1", "sticky", 200, 200, 200, 140, "T"), wholeItem("s2", "sticky", 600, 200, 200, 140, "Other")]);
  const other = await second(context, page, "[data-item=s1]");
  await freezePoll(other);
  await page.locator("[data-item=s1]").focus();
  await page.keyboard.press("Delete");
  await expect.poll(async () => (await serverItems(page)).length).toBe(1);
  await other.locator("[data-item=s1]").dblclick();
  await other.getByLabel("Edit text").fill("T typed");
  await clickAway(other);
  const toast = other.getByText("This item was deleted on another tab or device");
  await expect(toast).toBeVisible({ timeout: 10_000 });
  await other.getByRole("button", { name: "Discard" }).click();
  await other.reload();
  await expect(other.locator("[data-item=s2]")).toBeVisible();
  await other.waitForTimeout(1500);
  await expect(toast).toHaveCount(0);
  expect((await serverItems(page)).map((i) => i.id)).toEqual(["s2"]);
});

// ---- cycle 7: Restore never does nothing and never clears the stash before the server has the text

/** Tab `other` edits s1 after `page` deleted it; returns once `other` shows the "deleted elsewhere" choice. */
async function editedAfterDelete(page: Page, other: Page, typed: string) {
  await freezePoll(other);
  await page.locator("[data-item=s1]").focus();
  await page.keyboard.press("Delete");
  await expect.poll(async () => (await serverItems(page)).some((i) => i.id === "s1")).toBe(false);
  await other.locator("[data-item=s1]").dblclick();
  await other.getByLabel("Edit text").fill(typed);
  await clickAway(other);
  await expect(other.getByText("This item was deleted on another tab or device")).toBeVisible({ timeout: 10_000 });
}

test("NB7-1: Restore when the item is back already (another device undid its delete) keeps the typed text in a copy", async ({ context, page }) => {
  await page.setViewportSize({ width: 1500, height: 950 });
  await newBoard(page, "Gone then back");
  await seed(page, [wholeItem("s1", "sticky", 200, 200, 200, 140, "S1"), wholeItem("s2", "sticky", 600, 200, 200, 140, "S2")]);
  const other = await second(context, page, "[data-item=s1]");
  await editedAfterDelete(page, other, "S1 + typed here");
  // the other device presses Undo: s1 is on the server again, with its old text
  await page.request.post(`/api/boards/${boardId(page)}/changes`, { data: { upserts: [wholeItem("s1", "sticky", 200, 200, 200, 140, "S1")], deletes: [] } });
  await other.getByRole("button", { name: "Restore" }).click();
  await expect(other.getByText("Restored, with your text kept")).toBeVisible({ timeout: 10_000 });
  await saved(other);
  await expect.poll(async () => (await serverItems(page)).map((i) => i.text).sort()).toEqual(["S1", "S1 + typed here", "S2"]);
  expect(await other.evaluate((id) => localStorage.getItem(`ppos-board-gone:${id}`), boardId(page))).toBeNull();
});

test("NB7-1: two devices both press Restore: the second one keeps its own text in a copy", async ({ context, page }) => {
  await page.setViewportSize({ width: 1500, height: 950 });
  await newBoard(page, "Gone twice");
  await seed(page, [wholeItem("s1", "sticky", 200, 200, 200, 140, "S1"), wholeItem("s2", "sticky", 600, 200, 200, 140, "S2")]);
  const other = await second(context, page, "[data-item=s1]");
  const third = await second(context, page, "[data-item=s1]");
  await freezePoll(third);
  await editedAfterDelete(page, other, "S1 + from other");
  await third.locator("[data-item=s1]").dblclick();
  await third.getByLabel("Edit text").fill("S1 + from third");
  await clickAway(third);
  await expect(third.getByText("This item was deleted on another tab or device")).toBeVisible({ timeout: 10_000 });
  await other.getByRole("button", { name: "Restore" }).click();
  await saved(other);
  await expect.poll(async () => (await serverItems(page)).map((i) => i.text).sort()).toEqual(["S1 + from other", "S2"]);
  await third.getByRole("button", { name: "Restore" }).click();
  await expect(third.getByText("Restored, with your text kept")).toBeVisible({ timeout: 10_000 });
  await expect.poll(async () => (await serverItems(page)).map((i) => i.text).sort()).toEqual(["S1 + from other", "S1 + from third", "S2"]);
});

test("NB7-1: a comment whose item was deleted too is kept as a note when restored, and the stash stays until it is saved", async ({ context, page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1500, height: 950 });
  await newBoard(page, "Gone comment");
  await seed(page, [wholeItem("s1", "sticky", 200, 200, 200, 140, "S1"), wholeItem("s2", "sticky", 600, 200, 200, 140, "S2"), wholeItem("cm1", "comment", 0, 0, 0, 0, "Note", { to_id: "s1" })]);
  const other = await second(context, page, "[data-pin=cm1]");
  await freezePoll(other);
  await other.locator("[data-pin=cm1]").click();
  const ta = other.getByLabel("Comment text");
  await ta.press("End");
  await other.keyboard.type(" + my reply");
  await page.locator("[data-item=s1]").focus();
  await page.keyboard.press("Delete"); // the comment goes with its item
  await expect.poll(async () => (await serverItems(page)).map((i) => i.id)).toEqual(["s2"]);
  await other.keyboard.press("Escape");
  await expect(other.getByText("This item was deleted on another tab or device")).toBeVisible({ timeout: 10_000 });
  // a failing save must not clear the stash
  await other.route("**/api/boards/*/changes", (route) => route.abort("connectionreset"));
  await other.getByRole("button", { name: "Restore" }).click();
  await expect(other.getByText("Not saved yet")).toBeVisible({ timeout: 15_000 });
  expect(await other.evaluate((id) => localStorage.getItem(`ppos-board-gone:${id}`), boardId(page))).toContain("my reply");
  // the connection is back: the save goes out again by itself, and only then is the stash released (no second note)
  await other.unroute("**/api/boards/*/changes");
  await expect(other.getByText("Restored, with your text kept")).toBeVisible({ timeout: 25_000 });
  await expect.poll(async () => (await serverItems(page)).map((i) => i.text).sort()).toEqual(["Note + my reply", "S2"]);
  expect(await other.evaluate((id) => localStorage.getItem(`ppos-board-gone:${id}`), boardId(page))).toBeNull();
});

test("N1: redoing a SHORTER text over another tab's change is kept as a copy, never dropped", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 950 });
  await newBoard(page, "Redo shorter");
  await seed(page, [wholeItem("s1", "sticky", 200, 200, 220, 140, "Draft: we will maybe possibly ship on Friday if QA is green")]);
  await page.locator("[data-item=s1]").dblclick({ position: { x: 30, y: 30 } });
  await page.getByLabel("Edit text").press("Control+a");
  await page.keyboard.type("Ship Fri (A decided)");
  await clickAway(page);
  await saved(page);
  await page.keyboard.press("Control+z");
  await saved(page);
  const cur = (await serverItems(page))[0]!;
  await page.request.post(`/api/boards/${boardId(page)}/changes`, { data: { upserts: [{ id: "s1", base: cur.updated_at, base_values: { text: cur.text }, text: "S1 written by B" }], deletes: [] } });
  await page.keyboard.press("Control+Shift+z");
  await expect(page.getByText("Edited in two places at once")).toBeVisible({ timeout: 10_000 });
  await saved(page);
  await expect.poll(async () => (await serverItems(page)).map((i) => i.text).sort()).toEqual(["S1 written by B", "Ship Fri (A decided)"]);
});

test("N7-2: a sticky added after the view was pushed far away is placed on the board and keeps its text", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 950 });
  await newBoard(page, "Far view");
  // a saved view the server accepts, but whose middle is 1.78 million px from the origin (what a torture run reached)
  await page.request.patch(`/api/boards/${boardId(page)}`, { data: { viewport: { x: 1_000_000, y: 0, zoom: 0.56 } } });
  await page.reload();
  await expect(canvas(page)).toBeVisible();
  await page.keyboard.press("n");
  await page.getByLabel("Edit text").fill("typed far away");
  await page.keyboard.press("Escape");
  await saved(page);
  await expect(page.getByText(/not saved/i)).toHaveCount(0);
  const mine = (await serverItems(page)).find((i) => i.text === "typed far away") as unknown as { x: number; y: number } | undefined;
  expect(mine).toBeTruthy();
  expect(Math.abs(mine!.x)).toBeLessThanOrEqual(1_000_000);
  await page.reload();
  await expect(page.locator(".b-sticky", { hasText: "typed far away" })).toHaveCount(1);
});

// ---- cycle 8

test("NB8-1: a board made from the command menu keeps the 'deleted elsewhere' text when you leave it", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 950 });
  await page.goto("/#/boards"); // the boards list is now cached
  await expect(page.locator(".board-templates")).toBeVisible();
  const name = `Retro ${Date.now().toString(36)}`;
  await page.keyboard.press("Control+k");
  await page.keyboard.type(`board ${name}`);
  await page.waitForTimeout(600);
  await page.keyboard.press("Enter");
  await expect(canvas(page)).toBeVisible();
  const id = boardId(page);
  await seed(page, [wholeItem("s1", "sticky", 200, 200, 220, 140, "Action items"), wholeItem("s2", "sticky", 600, 200, 220, 140, "Other")]);
  await page.locator("[data-item=s1]").dblclick();
  await page.getByLabel("Edit text").press("End");
  await page.keyboard.type(" + owners typed here");
  await page.request.post(`/api/boards/${id}/changes`, { data: { upserts: [], deletes: ["s1"] } }); // another device deletes it
  await clickAway(page);
  await expect(page.getByText("This item was deleted on another tab or device")).toBeVisible({ timeout: 10_000 });
  const stash = () => page.evaluate((b) => localStorage.getItem(`ppos-board-gone:${b}`), id);
  expect(await stash()).toContain("owners typed here");
  await page.getByRole("button", { name: /All boards/ }).first().click();
  await expect(page.locator(".board-templates")).toBeVisible();
  await page.waitForTimeout(1000);
  expect(await stash()).toContain("owners typed here");
  // and it is offered again on the board
  await page.goto(`/#/boards/${id}`);
  await expect(page.getByText("This item was deleted on another tab or device")).toBeVisible({ timeout: 10_000 });
});

test("NB8-1: the stash of a board that is gone is kept, never swept", async ({ page }) => {
  await page.goto("/#/boards");
  const made = await page.request.post("/api/boards", { data: { title: "Sweep keep", template: "blank" } });
  const keep = ((await made.json()) as { id: string }).id;
  await page.evaluate(
    ([k]) => {
      const row = JSON.stringify([{ at: Date.now(), item: { id: "x", kind: "sticky", x: 0, y: 0, w: 1, h: 1, z: 1, text: "kept", color: null, style: {}, ref_type: null, ref_id: null, from_id: null, to_id: null } }]);
      localStorage.setItem(`ppos-board-gone:${k}`, row);
      localStorage.setItem("ppos-board-gone:no-such-board", row);
    },
    [keep],
  );
  await page.reload();
  await expect(page.locator(".board-templates")).toBeVisible();
  await page.waitForTimeout(3000); // time enough for any housekeeping: there is none
  expect(await page.evaluate(() => localStorage.getItem("ppos-board-gone:no-such-board"))).toContain("kept");
  expect(await page.evaluate((k) => localStorage.getItem(`ppos-board-gone:${k}`), keep)).toContain("kept");
});

test("NB8-2: undo then redo of a delete while offline never removes text another device restored", async ({ context, page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1500, height: 950 });
  await newBoard(page, "Redo delete");
  await seed(page, [wholeItem("s1", "sticky", 200, 200, 220, 140, "S1"), wholeItem("s2", "sticky", 600, 200, 220, 140, "S2")]);
  const other = await second(context, page, "[data-item=s1]"); // the device that typed
  await freezePoll(other);
  await page.locator("[data-item=s1]").focus();
  await page.keyboard.press("Delete");
  await expect.poll(async () => (await serverItems(page)).some((i) => i.id === "s1")).toBe(false);
  await other.locator("[data-item=s1]").dblclick();
  await other.getByLabel("Edit text").fill("S1 + important");
  await clickAway(other);
  await expect(other.getByText("This item was deleted on another tab or device")).toBeVisible({ timeout: 10_000 });
  // the deleting tab loses its connection, the other one restores
  await page.route("**/api/**", (route) => route.abort("internetdisconnected"));
  await other.getByRole("button", { name: "Restore" }).click();
  await expect.poll(async () => (await other.request.get(`/api/boards/${boardId(page)}`).then((r) => r.json()) as { items: Item[] }).items.map((i) => i.text).sort()).toEqual(["S1 + important", "S2"]);
  await page.locator("[data-item=s2]").focus();
  await page.keyboard.press("Control+z"); // undo the delete: s1 is back here (with the old text)
  await page.waitForTimeout(2500);
  await page.keyboard.press("Control+Shift+z"); // redo: deleted again, with no connection
  await page.waitForTimeout(1500);
  await page.unroute("**/api/**");
  await expect(page.getByText(/Not deleted: changed on another tab/)).toBeVisible({ timeout: 30_000 });
  expect((await serverItems(page)).map((i) => i.text).sort()).toEqual(["S1 + important", "S2"]);
  await expect(page.locator("[data-item=s1]")).toBeVisible();
});

test("N8-2: Restore after a failed save and a reload does not make a second copy", async ({ context, page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1500, height: 950 });
  await newBoard(page, "Restore twice");
  await seed(page, [wholeItem("s1", "sticky", 200, 200, 220, 140, "S1"), wholeItem("s2", "sticky", 600, 200, 220, 140, "S2")]);
  const other = await second(context, page, "[data-item=s1]");
  await editedAfterDelete(page, other, "S1 + typed here");
  // another device undid its delete: the item is back with its old text, so Restore keeps the typed text in a copy
  await page.request.post(`/api/boards/${boardId(page)}/changes`, { data: { upserts: [wholeItem("s1", "sticky", 200, 200, 220, 140, "S1")], deletes: [] } });
  await other.route("**/api/boards/*/changes", (route) => route.abort("connectionreset"));
  await other.getByRole("button", { name: "Restore" }).click();
  await expect(other.getByText("Not saved yet")).toBeVisible({ timeout: 15_000 });
  // the choice is offered again, as the message says
  await expect(other.getByRole("button", { name: "Restore" })).toBeVisible({ timeout: 10_000 });
  await other.unroute("**/api/boards/*/changes");
  await other.reload();
  await expect(other.locator("[data-item=s2]")).toBeVisible();
  await expect.poll(async () => (await serverItems(page)).filter((i) => i.text === "S1 + typed here").length, { timeout: 25_000 }).toBe(1);
  const again = other.getByRole("button", { name: "Restore" });
  if (await again.isVisible({ timeout: 4000 }).catch(() => false)) await again.click();
  await other.waitForTimeout(4000);
  expect((await serverItems(page)).filter((i) => i.text === "S1 + typed here")).toHaveLength(1);
});

test("N8-4: clicking the same spot of the minimap twice gives the same view", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 950 });
  await newBoard(page, "Minimap steady");
  await seed(page, [wholeItem("s1", "sticky", 100, 100, 200, 140, "A"), wholeItem("s2", "sticky", 2400, 1500, 200, 140, "B")]);
  await page.reload();
  const map = page.locator(".b-minimap");
  await expect(map).toBeVisible();
  const frame = () => page.locator(".b-minimap-view").getAttribute("x");
  const box = (await map.boundingBox())!;
  const at = { x: box.x + 10, y: box.y + box.height - 10 };
  const seen: (string | null)[] = [];
  for (let n = 0; n < 4; n++) {
    await page.mouse.click(at.x, at.y);
    await page.waitForTimeout(400);
    seen.push(await frame());
  }
  expect(new Set(seen).size).toBe(1);
});

test("text typed in a sticky whose editor is still open survives a reload and leaving the board", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 950 });
  await newBoard(page, "Open editor");
  await addSticky(page, 300, 200, "S1");
  await saved(page);

  // reload with the editor open (no blur, no Esc)
  const sticky = page.locator(".b-sticky", { hasText: "S1" });
  await sticky.dblclick();
  const editor = page.getByLabel("Edit text");
  await editor.press("End");
  await editor.pressSequentially(" OPEN-RELOAD");
  await expect(editor).toHaveText("S1 OPEN-RELOAD");
  await page.waitForTimeout(2000);
  await page.reload();
  await expect(page.locator(".b-sticky", { hasText: "S1 OPEN-RELOAD" })).toHaveCount(1, { timeout: 10_000 });
  await saved(page);

  // go to another view and back with the editor open
  const url = page.url();
  await page.locator(".b-sticky", { hasText: "S1 OPEN-RELOAD" }).dblclick();
  const editor2 = page.getByLabel("Edit text");
  await editor2.press("End");
  await editor2.pressSequentially(" OPEN-LEAVE");
  await page.waitForTimeout(2000);
  await page.goto("/#/today");
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
  await page.waitForTimeout(1000);
  await page.goto(url);
  await expect(page.locator(".b-sticky", { hasText: "S1 OPEN-RELOAD OPEN-LEAVE" })).toHaveCount(1, { timeout: 10_000 });
  await page.reload();
  await expect(page.locator(".b-sticky", { hasText: "S1 OPEN-RELOAD OPEN-LEAVE" })).toHaveCount(1, { timeout: 10_000 });
});
