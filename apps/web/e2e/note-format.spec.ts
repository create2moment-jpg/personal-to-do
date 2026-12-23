import { expect, type Page, test } from "@playwright/test";

// Formatted text in notes (B-102): the toolbar above the note, the one on selected text, the keys and the / menu, and what is stored.
const make = async (page: Page, title: string, body: string) => ((await (await page.request.post("/api/notes", { data: { title, body } })).json()) as { id: string }).id;
const body = async (page: Page, id: string) => ((await (await page.request.get(`/api/notes/${id}`)).json()) as { body: string }).body;
const editor = (page: Page) => page.locator(".note-body .ProseMirror").first();
const open = async (page: Page, id: string) => {
  await page.goto(`/#/notes/${id}`);
  await expect(page.locator(".save-indicator")).toContainText("Saved");
};
const top = (page: Page) => page.getByRole("toolbar", { name: "Formatting" });
const choose = async (page: Page, menu: string, item: string) => {
  await top(page).getByRole("button", { name: new RegExp(`^${menu}:`) }).click();
  await page.getByRole("menu", { name: menu }).getByRole("menuitemradio", { name: item, exact: true }).click();
};
const TEXT = "# Trip\n\nPack the warm coat today\n\n- one thing\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n";

test("every format from the toolbar is stored, comes back after a reload, and is cleared again", async ({ page }) => {
  const id = await make(page, `Trip ${Date.now()}`, TEXT);
  await open(page, id);
  const word = editor(page).getByText("Pack the warm coat today");
  await word.dblclick({ position: { x: 12, y: 10 } });
  await top(page).getByRole("button", { name: "Underline" }).click();
  await expect(top(page).getByRole("button", { name: "Underline" })).toHaveAttribute("aria-pressed", "true");
  await choose(page, "Font", "Serif");
  await choose(page, "Text size", "Large");
  await choose(page, "Text colour", "Red");
  await top(page).getByRole("button", { name: "Strikethrough" }).click();
  await top(page).getByRole("button", { name: "Align centre" }).click();
  await page.keyboard.press("Escape"); // the toolbar on the selected text is over the heading
  await editor(page).getByText("Trip", { exact: true }).click();
  await top(page).getByRole("button", { name: "Align right" }).click();
  await editor(page).getByRole("cell", { name: "2" }).click();
  await top(page).getByRole("button", { name: "Align centre" }).click();
  const word2 = '<span style="font-family: serif"><span style="font-size: 1.25em"><span style="color: crimson"><u>~~Pack~~</u></span></span></span>';
  const stored = `# <span style="display: block; text-align: right">Trip</span>\n\n<span style="display: block; text-align: center">${word2} the warm coat today</span>\n\n- one thing\n\n| a | b |\n| --- | :---: |\n| 1 | 2 |`;
  await expect.poll(async () => (await body(page, id)).trim()).toBe(stored);
  await page.reload();
  await expect(editor(page).locator("h1")).toHaveCSS("text-align", "right");
  const pack = editor(page).locator(".tf-color-red");
  await expect(pack).toHaveText("Pack");
  await expect(editor(page).locator("p", { hasText: "Pack" })).toHaveCSS("text-align", "center");
  expect(await body(page, id)).toContain(word2); // opening it changed nothing
  // the search knows the words and not the tags
  const found = JSON.stringify(await (await page.request.get("/api/search?q=crimson")).json());
  expect(found).not.toContain(id);
  await pack.click();
  await expect(top(page).getByRole("button", { name: "Font: Serif" })).toBeVisible();
  await expect(top(page).getByRole("button", { name: "Align centre" })).toHaveAttribute("aria-pressed", "true");
  await top(page).getByRole("button", { name: "Clear formatting" }).click();
  await expect.poll(() => body(page, id)).toContain("\n\nPack the warm coat today\n\n");
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => body(page, id)).toContain(word2);
});

test("keys, the Aa menu on selected text and the / menu; all of it by keyboard", async ({ page }) => {
  const id = await make(page, `Keys ${Date.now()}`, "first line\n\nsecond line\n\nend\n");
  await open(page, id);
  await editor(page).getByText("first line").dblclick({ position: { x: 8, y: 10 } });
  await page.keyboard.press("ControlOrMeta+u");
  await page.keyboard.press("ControlOrMeta+Shift+x");
  await page.keyboard.press("ControlOrMeta+Shift+e");
  await expect.poll(() => body(page, id)).toContain('<span style="display: block; text-align: center"><u>~~first~~</u> line</span>');
  await page.keyboard.press("ControlOrMeta+\\");
  await expect.poll(() => body(page, id)).toMatch(/^<span[^>]*center">first line<\/span>|^first line\n/);
  await page.keyboard.press("ControlOrMeta+Shift+l");
  await expect.poll(() => body(page, id)).toMatch(/^first line\n/);

  await editor(page).getByText("second line").dblclick({ position: { x: 8, y: 10 } });
  const bar = page.getByRole("toolbar", { name: "Selected text" });
  await expect(bar).toBeVisible();
  await page.keyboard.press("Alt+F10");
  for (let i = 0; i < 7; i++) await page.keyboard.press("ArrowRight");
  await expect(bar.getByRole("button", { name: "Text format" })).toBeFocused();
  await page.keyboard.press("Enter");
  const panel = page.getByRole("menu", { name: "Text format" });
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter"); // the second font
  await expect.poll(() => body(page, id)).toContain('<span style="font-family: serif">second</span> line');
  await expect(panel).toBeVisible();
  await panel.getByRole("menuitemradio", { name: "Blue" }).click();
  await panel.getByRole("button", { name: "Align right" }).click();
  await expect.poll(() => body(page, id)).toContain('text-align: right"><span style="font-family: serif"><span style="color: royalblue">second</span></span> line</span>');
  const box = (await panel.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize()!.height);
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);

  await editor(page).getByText("end", { exact: true }).click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/green");
  await page.keyboard.press("Enter");
  await page.keyboard.type("leaf");
  await expect.poll(() => body(page, id)).toContain('<span style="color: seagreen">leaf</span>');
});

test("an embedded note shows its formats and no other HTML; the name of a callout says why it is not aligned", async ({ page }) => {
  const tag = Date.now();
  await make(page, `Inner ${tag}`, '<span style="display: block; text-align: center"><span style="color: crimson">red</span> <u>under</u></span>\n\n<b onclick="alert(1)">tag</b>\n');
  const text = `![[Inner ${tag}]]\n\n> [!tip] Good idea\n>\n> below\n`;
  const id = await make(page, `Outer ${tag}`, text);
  await open(page, id);
  const inner = page.locator(".note-embed");
  await expect(inner.locator(".tf-color-red")).toHaveText("red");
  await expect(inner.locator("u")).toHaveText("under");
  await expect(inner.locator("p").first()).toHaveCSS("text-align", "center");
  await expect(inner).toContainText('<b onclick="alert(1)">tag</b>');
  await expect(inner.locator("[onclick]")).toHaveCount(0);
  await editor(page).getByText("Good idea").click();
  await top(page).getByRole("button", { name: "Align centre" }).click();
  await expect(page.getByText("The name of a callout cannot be aligned")).toBeVisible();
  expect((await body(page, id)).trim()).toBe(text.trim());
  await editor(page).getByText("below", { exact: true }).click();
  await top(page).getByRole("button", { name: "Align centre" }).click();
  await expect.poll(() => body(page, id)).toContain('> <span style="display: block; text-align: center">below</span>');
});

test("on a phone the toolbar is one row that scrolls, and the page does not", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const id = await make(page, `Phone ${Date.now()}`, TEXT);
  await open(page, id);
  const bar = top(page);
  await expect(bar).toBeVisible();
  const size = await bar.evaluate((el) => ({ scroll: el.scrollWidth, width: el.clientWidth, height: el.clientHeight, page: document.documentElement.scrollWidth }));
  expect(size.scroll).toBeGreaterThan(size.width);
  expect(size.height).toBeLessThan(70);
  expect(size.page).toBeLessThanOrEqual(390);
  await editor(page).getByText("Pack the warm coat today").click();
  await choose(page, "Text colour", "Teal"); // for what is typed next
  await page.keyboard.type("X");
  await expect.poll(() => body(page, id)).toContain('<span style="color: darkcyan">X</span>');
  await bar.getByRole("button", { name: "Clear formatting" }).click();
  await expect.poll(() => body(page, id)).not.toContain("darkcyan");
});

test("pictures for the review", async ({ page }) => {
  const dir = process.env.SHOTS;
  test.skip(!dir, "only when asked for");
  test.setTimeout(120_000);
  const s = (style: string, t: string) => `<span style="${style}">${t}</span>`;
  const colors = ["gray", "crimson", "chocolate", "darkgoldenrod", "seagreen", "darkcyan", "royalblue", "mediumorchid", "deeppink"];
  const id = await make(page, "Garden plan", `# ${s("display: block; text-align: center", "A centred heading")}\n\nNormal, <u>underlined</u>, ~~struck~~, **bold**, ==marked== and ${s("font-family: serif", "serif")}, ${s("font-family: monospace", "mono")}, ${s("font-family: cursive", "handwriting")}.\n\n${colors.map((c) => s(`color: ${c}`, c)).join(" ")}\n\n${["0.85em", "1.25em", "1.5em", "2em"].map((c) => s(`font-size: ${c}`, `size ${c}`)).join(" ")}\n\n${s("display: block; text-align: right", "On the right, with a [link](https://example.com)")}\n\n${s("display: block; text-align: justify", "Justified text goes to both edges when it is long enough to break over more than one line. ".repeat(4).trim())}\n\n- ${s("color: crimson", "<u>a red point</u>")}\n- [[Another note]]\n\n| left | middle |\n| --- | :---: |\n| 1 | ${s("color: seagreen", "2")} |\n`);
  for (const theme of ["light", "dark"] as const)
    for (const width of [1920, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 1080 });
      await page.emulateMedia({ colorScheme: theme });
      await page.addInitScript((t) => localStorage.setItem("ppos-theme", t), theme);
      await open(page, id);
      await page.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
      await page.waitForTimeout(500);
      await page.screenshot({ path: `${dir}/note-${width}-${theme}.png` });
      await top(page).getByRole("button", { name: /^Text colour:/ }).click();
      await page.screenshot({ path: `${dir}/color-${width}-${theme}.png` });
      await page.keyboard.press("Escape");
      await editor(page).getByText("struck").dblclick();
      await page.getByRole("button", { name: "Text format" }).click();
      await page.waitForTimeout(200);
      await page.screenshot({ path: `${dir}/aa-${width}-${theme}.png` });
      await page.keyboard.press("Escape");
      await page.reload();
    }
});
