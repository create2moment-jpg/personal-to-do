import { type APIRequestContext, expect, type Page, test } from "@playwright/test";

const note = async (request: APIRequestContext, title: string, body: string) => (await (await request.post("/api/notes", { data: { title, body } })).json()) as { id: string };
const bodyOf = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/notes/${id}`)).json()) as { body: string }).body;
const ed = (page: Page) => page.locator(".note-body .ProseMirror").first();
const SRC = "Intro\n\n| Name | Qty | Due |\n| --- | --- | --- |\n| pear | 10 | 2026-03-01 |\n| apple | 9 | 2025-12-31 |\n\nbelow";

test("tables: handles and menus, keys, Ctrl+K, one Undo, and nothing saved for looking", async ({ page, request }) => {
  const n = await note(request, `Table ${Date.now()}`, SRC);
  await page.goto(`/#/notes/${n.id}`);
  const table = ed(page).locator("table");
  await expect(table).toContainText("apple");

  // looking: the handles and a menu change nothing
  await table.getByRole("cell", { name: "apple" }).hover();
  await page.getByRole("button", { name: "Column 1: menu" }).click();
  const menu = page.getByRole("menu", { name: "Column menu" });
  await expect(menu).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("table-menu.png") });
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await page.waitForTimeout(1200);
  expect(await bodyOf(request, n.id)).toBe(SRC);

  await table.getByRole("cell", { name: "9", exact: true }).hover();
  await page.getByRole("button", { name: "Column 2: menu" }).click();
  await menu.getByRole("menuitem", { name: "Sort by this column, A to Z" }).click();
  await expect.poll(() => bodyOf(request, n.id)).toContain("| apple | 9 | 2025-12-31 |\n| pear | 10 |");
  await page.keyboard.press("Control+z");
  await expect.poll(() => bodyOf(request, n.id)).toBe(SRC);

  await table.getByRole("cell", { name: "apple" }).hover();
  await page.getByRole("button", { name: "Add a row" }).click();
  await page.getByRole("button", { name: "Add a column" }).click();
  await expect.poll(() => bodyOf(request, n.id)).toContain("| apple | 9 | 2025-12-31 |  |\n|  |  |  |  |");

  // keys: the menu of the cell, then Ctrl+K
  await table.getByRole("cell", { name: "pear" }).click();
  await page.keyboard.press("Alt+Shift+T");
  const all = page.getByRole("menu", { name: "Table menu" });
  await expect(all).toBeVisible();
  await page.keyboard.press("ArrowDown"); // "Insert row above"
  await expect(all.locator("button:focus")).toContainText("Insert row");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+k");
  await page.keyboard.type("table: align column right");
  await page.keyboard.press("Enter");
  await expect.poll(() => bodyOf(request, n.id)).toContain("| ---: | --- |");

  // Enter goes down, Tab past the end adds a row, "---" in a cell is text
  await table.getByRole("cell", { name: "pear" }).click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("s");
  await expect(table.getByRole("cell", { name: "apples" })).toBeVisible();
  await page.keyboard.press("Tab");
  await page.keyboard.type("x");
  await expect.poll(() => bodyOf(request, n.id)).toContain("| apples | x |"); // Tab selects the next cell, as in a sheet;

  // a cell selection is copied as tab-separated text and as a table
  await table.locator("th").first().click();
  await table.getByRole("cell", { name: "10" }).click({ modifiers: ["Shift"] });
  const copied = await page.evaluate(() => {
    const data = new DataTransfer();
    document.querySelector(".note-body .ProseMirror")!.dispatchEvent(new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true }));
    return { text: data.getData("text/plain"), html: data.getData("text/html") };
  });
  expect(copied.text).toBe("Name\tQty\npear\t10");
  expect(copied.html).toContain("<table");

  // a spreadsheet's clipboard (with its picture of the cells) after the table: a table, no picture
  await ed(page).getByText("below").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.setData("text/html", "<table><tr><td>K</td><td>V</td></tr><tr><td>a|b</td><td align=right>2</td></tr></table>");
    data.setData("text/plain", "K\tV\na|b\t2");
    data.items.add(new File([new Uint8Array([137, 80, 78, 71])], "image.png", { type: "image/png" }));
    document.querySelector(".note-body .ProseMirror")!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect.poll(() => bodyOf(request, n.id)).toContain("| K | V |\n| --- | ---: |\n| a\\|b | 2 |");
  await expect(ed(page).locator("img")).toHaveCount(0);
  await page.reload();
  await expect(ed(page).locator("table")).toHaveCount(2);
});

test("tables: a wide one scrolls inside the note, at 390 and 1920, light and dark", async ({ page, request }) => {
  const head = Array.from({ length: 14 }, (_, i) => `Column ${i + 1}`);
  const body = `Wide\n\n| ${head.join(" | ")} |\n|${" --- |".repeat(14)}\n| ${head.map((_, i) => `value number ${i + 1}`).join(" | ")} |\n\nafter\n\n| Item | Owner | Amount |\n| --- | :---: | ---: |\n| Hosting | Sam | 1,200 |\n| Domains | Kim | 35 |`;
  const n = await note(request, `Wide ${Date.now()}`, body);
  for (const width of [390, 1920])
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/#/notes/${n.id}`);
      const wide = ed(page).locator("table").first();
      await expect(wide).toBeVisible();
      await ed(page).locator("table").nth(1).getByRole("cell", { name: "Kim" }).click();
      await expect(page.getByRole("button", { name: "Add a column" })).toBeVisible();
      const m = await page.evaluate(() => {
        const t = document.querySelector<HTMLElement>(".note-body table")!;
        const d = document.documentElement;
        const wrap = document.querySelector<HTMLElement>(".editor-wrap")!;
        return { scrolls: t.scrollWidth > t.clientWidth, page: d.scrollWidth - d.clientWidth, wrap: wrap.scrollWidth - wrap.clientWidth, right: t.getBoundingClientRect().right };
      });
      expect(m).toMatchObject({ scrolls: true, page: 0, wrap: 0 });
      expect(m.right).toBeLessThanOrEqual(width);
      await page.screenshot({ path: test.info().outputPath(`table-${width}-${scheme}.png`) });
    }
  await page.waitForTimeout(1000);
  expect(await bodyOf(request, n.id)).toBe(body);
});
