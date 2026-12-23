import { expect, type Page, test } from "@playwright/test";

const BODY = "# Plan\n\nFirst paragraph\n\nSecond paragraph with words\n\n- apples\n- pears\n- plums\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n```js\nconst x = 1;\n```\n\n> [!tip] Keep\n> this in mind\n\nLast line\n";
const make = async (page: Page, body = BODY, title = `Blocks ${Date.now()}${Math.random()}`) => {
  const n = await (await page.request.post("/api/notes", { data: { title, body } })).json();
  await page.goto(`/#/notes/${n.id}`);
  await expect(editor(page)).toBeVisible();
  await expect(page.locator(".save-indicator")).toContainText("Saved");
  return n.id as string;
};
const editor = (page: Page) => page.locator(".note-body .ProseMirror").first();
const stored = async (page: Page, id: string) => (await (await page.request.get(`/api/notes/${id}`)).json()) as { body: string; version: number; rev: number; updated_at: string };
const handle = (page: Page) => page.locator(".nb-handle");
const menu = (page: Page) => page.locator(".nb-menu");
const drag = async (page: Page, y: number) => {
  const h = (await handle(page).boundingBox())!;
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(h.x + 20, h.y + 30, { steps: 4 });
  await page.mouse.move(h.x + 60, y, { steps: 8 });
  await expect(page.locator(".nb-ghost")).toBeVisible();
  await page.waitForTimeout(60);
};

test("the handle: beside every block, never over text, drags lists, tables, code and callouts, and one Undo takes it back", async ({ page }) => {
  const id = await make(page);
  const before = await stored(page, id);
  for (const sel of ["h1", "p:has-text('First')", "li:has-text('pears')", "table", "pre", "blockquote", "p:has-text('Last')"]) {
    const block = editor(page).locator(sel).first();
    await block.hover();
    await expect(handle(page)).toHaveAttribute("data-shown", "true");
    const h = (await handle(page).boundingBox())!;
    const b = (await editor(page).boundingBox())!;
    expect(h.x + h.width).toBeLessThanOrEqual(b.x); // in the margin
    const r = (await block.boundingBox())!;
    expect(h.y + h.height / 2).toBeGreaterThan(r.y - 6);
    expect(h.y + h.height / 2).toBeLessThan(r.y + 50);
  }
  // the table goes above the first paragraph
  await editor(page).locator("table").hover();
  await drag(page, (await editor(page).locator("p:has-text('First')").boundingBox())!.y + 2);
  await expect(page.locator(".nb-drop")).toBeVisible();
  await page.mouse.up();
  await expect.poll(async () => (await stored(page, id)).body).toBe(before.body.replace("| a | b |\n| --- | --- |\n| 1 | 2 |\n\n", "").replace("First paragraph", "| a | b |\n| --- | --- |\n| 1 | 2 |\n\nFirst paragraph"));
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(async () => (await stored(page, id)).body).toBe(before.body);
  // a list item within its list
  await editor(page).locator("li:has-text('plums')").hover();
  await drag(page, (await editor(page).locator("li:has-text('apples')").boundingBox())!.y + 3);
  await page.mouse.up();
  await expect.poll(async () => (await stored(page, id)).body).toContain("- plums\n- apples\n- pears");
  // an embedded note, down below the last line
  const other = `Shown ${Date.now()}`;
  await page.request.post("/api/notes", { data: { title: other, body: "Text of the other note" } });
  const id2 = await make(page, `top\n\n![[${other}]]\n\nmiddle\n\nend\n`);
  await page.reload(); // the page knew the list of notes from before
  await expect(page.locator(".note-body")).toContainText("Text of the other note");
  await editor(page).locator("p", { hasText: `[[${other}]]` }).hover();
  await drag(page, (await editor(page).locator("p:has-text('end')").boundingBox())!.y + 22);
  await page.mouse.up();
  await expect.poll(async () => (await stored(page, id2)).body.trim()).toBe(`top\n\nmiddle\n\nend\n\n![[${other}]]`);
  await expect(page.locator(".note-body")).toContainText("Text of the other note");
  await page.goto(`/#/notes/${id}`);
  await expect(editor(page)).toContainText("First paragraph");
  // Esc gives up
  const now = (await stored(page, id)).body;
  await editor(page).locator("pre").hover();
  await drag(page, (await editor(page).locator("h1").boundingBox())!.y + 2);
  await page.keyboard.press("Escape");
  await expect(page.locator(".nb-ghost")).toHaveCount(0);
  await page.mouse.up();
  await page.waitForTimeout(1200);
  expect((await stored(page, id)).body).toBe(now);
});

test("the block menu: turn into, duplicate, delete with Undo, with the mouse and with the keyboard only", async ({ page }) => {
  const id = await make(page);
  await editor(page).locator("p:has-text('First')").hover();
  await handle(page).click();
  await expect(menu(page)).toBeVisible();
  await menu(page).getByRole("menuitemradio", { name: "Checklist" }).click();
  await expect.poll(async () => (await stored(page, id)).body).toContain("- [ ] First paragraph");
  await expect(menu(page)).toHaveCount(0);

  // keyboard: into the text, Alt+Shift+M, arrows, Enter
  await editor(page).locator("p:has-text('Second')").click();
  await page.keyboard.press("Alt+Shift+M");
  await expect(menu(page).locator(":focus")).toHaveText(/Text/);
  await page.keyboard.press("h"); // a letter goes to the item, not to the app's shortcuts
  await expect(menu(page).locator(":focus")).toHaveText(/Heading 1/);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await stored(page, id)).body).toContain("### Second paragraph with words");
  await expect(editor(page)).toBeFocused();

  await page.keyboard.press("Alt+Shift+M");
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await stored(page, id)).body).not.toContain("Second paragraph");
  await page.locator("[data-sonner-toast]").filter({ hasText: "Heading deleted" }).getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(async () => (await stored(page, id)).body).toContain("### Second paragraph with words");

  // moving with the keys keeps typing in the same place
  await editor(page).locator("p:has-text('Last')").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Alt+Shift+ArrowUp");
  await page.keyboard.type("!");
  await expect.poll(async () => (await stored(page, id)).body).toMatch(/Last line!\n\n> \[!tip\]/);

  // whole list from an item
  await editor(page).locator("li:has-text('pears')").hover();
  await handle(page).click();
  await menu(page).getByRole("menuitemradio", { name: "Whole list" }).click();
  await menu(page).getByRole("menuitemradio", { name: "Quote" }).click();
  await expect.poll(async () => (await stored(page, id)).body).toContain("> - apples\n> - pears\n> - plums");
  // the handle is a stop on the way with Tab
  await editor(page).locator("h1").click();
  await page.keyboard.press("Shift+Tab");
  await expect(handle(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(menu(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(editor(page)).toBeFocused();
});

test("the toolbar on selected text: formats, links, makes a task, and stays off the text and the / menu", async ({ page }) => {
  const title = `Bar ${Date.now()}`;
  const id = await make(page, "Intro line\n\nCall the bank tomorrow about the loan\n\nEnd\n", title);
  const line = editor(page).locator("p:has-text('Call')");
  await line.dblclick({ position: { x: 60, y: 10 } });
  const bar = page.getByRole("toolbar", { name: "Selected text" });
  await expect(bar).toBeVisible();
  const word = await page.evaluate(() => getSelection()!.toString().trim());
  const sel = await page.evaluate(() => getSelection()!.getRangeAt(0).getBoundingClientRect().toJSON());
  const b = (await bar.boundingBox())!;
  expect(b.y + b.height <= sel.top || b.y >= sel.bottom).toBe(true);
  await bar.getByRole("button", { name: "Highlight" }).click();
  await expect.poll(async () => (await stored(page, id)).body).toContain(`==${word}==`);
  await expect(bar.getByRole("button", { name: "Highlight" })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Alt+F10");
  await expect(bar.getByRole("button", { name: "Bold" })).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(bar.getByRole("button", { name: "Copy these blocks to a note" })).toBeFocused();
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowLeft"); // past Move, the two "Make a task" and Aa, to Link
  await page.keyboard.press("Enter");
  await bar.getByRole("textbox", { name: "Web address" }).fill("javascript:alert(1)");
  await page.keyboard.press("Enter");
  await expect(bar.getByRole("alert")).toContainText("not a web");
  await bar.getByRole("textbox", { name: "Web address" }).fill("example.org/loan");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await stored(page, id)).body).toContain("(https://example.org/loan)");
  // a task from the whole line; the note stays as it is
  await line.click({ clickCount: 3 });
  const body = (await stored(page, id)).body;
  await bar.getByRole("button", { name: "Make a task", exact: true }).click();
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "Task made" })).toBeVisible();
  const tasks = JSON.stringify(await (await page.request.get("/api/tasks")).json());
  expect(tasks).toContain("Call the bank tomorrow about the loan");
  expect(tasks).toContain(`[[${title}]]`);
  expect((await stored(page, id)).body).toBe(body);
  // Esc hides it; the / menu has the place to itself
  await line.click({ clickCount: 3 });
  await expect(bar).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(bar).toHaveCount(0);
  await editor(page).locator("p:has-text('End')").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" /");
  await expect(page.getByRole("listbox", { name: "Insert" })).toBeVisible();
  await expect(handle(page)).not.toHaveAttribute("data-shown", "true");
  await expect(bar).toHaveCount(0);
});

test("the only item of a sub-list stays when it is dragged a few pixels; ticks dropped by Turn into are said and come back", async ({ page }) => {
  const id = await make(page, "- a\n  - sub\n- b\n\ntext\n\n- [x] done\n- [x] too\n");
  const before = (await stored(page, id)).body;
  await editor(page).locator("li li", { hasText: "sub" }).hover();
  const h = (await handle(page).boundingBox())!;
  await page.mouse.move(h.x + 8, h.y + 8);
  await page.mouse.down();
  await page.mouse.move(h.x + 14, h.y + 13, { steps: 4 });
  await expect(page.locator(".nb-ghost")).toBeVisible();
  await page.mouse.up();
  await page.waitForTimeout(1200);
  expect((await stored(page, id)).body).toBe(before);
  await editor(page).locator("li", { hasText: "done" }).hover();
  await handle(page).click();
  await menu(page).getByRole("menuitemradio", { name: "Whole list" }).click();
  await menu(page).getByRole("menuitemradio", { name: "Bullet list" }).click();
  await expect.poll(async () => (await stored(page, id)).body).toContain("- done\n- too");
  const said = page.locator("[data-sonner-toast]").filter({ hasText: "2 ticks removed" });
  await said.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(async () => (await stored(page, id)).body).toBe(before);
});

test.describe("with the note changing elsewhere", () => {
test.use({ serviceWorkers: "block" });
test("a note changed elsewhere while a block is held: nothing is moved, nothing is overwritten; an action on an older text is a conflict", async ({ page, context }) => {
  const id = await make(page, "one\n\ntwo\n\nthree\n");
  await editor(page).locator("p:has-text('two')").hover();
  await handle(page).click();
  await expect(menu(page)).toBeVisible();
  const r = await stored(page, id);
  await page.request.patch(`/api/notes/${id}`, { data: { body: "zero\n\nother\n", base_rev: r.rev } });
  await expect(editor(page)).toContainText("other", { timeout: 15_000 });
  if (await menu(page).count()) {
    const del = menu(page).getByRole("menuitem", { name: "Delete" });
    if (await del.isEnabled()) await del.click();
    await page.keyboard.press("Escape");
  }
  await page.waitForTimeout(900);
  expect((await stored(page, id)).body.trim()).toBe("zero\n\nother");

  // this tab moves a block on top of a text that is older than what is stored
  await context.route(`**/api/notes/${id}`, (route) => (route.request().method() === "GET" ? route.abort() : route.continue()));
  const cur = await stored(page, id);
  await page.request.patch(`/api/notes/${id}`, { data: { body: "zero\n\nother\n\nthird\n", base_rev: cur.rev } });
  await editor(page).locator("p:has-text('other')").click();
  await page.keyboard.press("Alt+Shift+ArrowUp");
  await expect(page.locator(".note-banner.conflict")).toBeVisible();
  expect((await stored(page, id)).body.trim()).toBe("zero\n\nother\n\nthird");
  await expect(editor(page).locator("p").first()).toHaveText("other"); // what was done here is still here
});
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test("the handle stands beside the block with the cursor, drags with a finger, and nothing scrolls sideways", async ({ page }) => {
    const id = await make(page, "one\n\ntwo\n\nthree\n");
    await editor(page).locator("p:has-text('three')").tap();
    await expect(handle(page)).toHaveAttribute("data-shown", "true");
    const h = (await handle(page).boundingBox())!;
    const text = (await editor(page).boundingBox())!;
    expect(h.x).toBeGreaterThanOrEqual(0);
    expect(h.x + h.width).toBeLessThanOrEqual(text.x + 0.5);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    const cdp = await page.context().newCDPSession(page);
    const x = h.x + h.width / 2;
    const y = h.y + h.height / 2;
    const to = (await editor(page).locator("p:has-text('one')").boundingBox())!.y + 2;
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    for (let i = 1; i <= 8; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + i, y: y + ((to - y) * i) / 8 }] });
    await page.waitForTimeout(80);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect.poll(async () => (await stored(page, id)).body.trim()).toBe("three\n\none\n\ntwo");
    await handle(page).tap();
    await expect(menu(page)).toBeVisible();
    const m = (await menu(page).boundingBox())!;
    expect(m.x).toBeGreaterThanOrEqual(0);
    expect(m.x + m.width).toBeLessThanOrEqual(390);
  });
});
