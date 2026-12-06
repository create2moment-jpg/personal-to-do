import { expect, test } from "@playwright/test";

type Item = { id: string; kind: string; text: string; style: Record<string, unknown> };

test("boards: a table - insert, Tab through cells, add/remove column, header toggle, paste TSV, undo, find", async ({ page, request }) => {
  const board = await (await request.post("/api/boards", { data: { title: `Tables ${Date.now()}` } })).json();
  const tables = async () => ((await (await request.get(`/api/boards/${board.id}`)).json()).items as Item[]).filter((i) => i.kind === "table");
  await page.setViewportSize({ width: 1500, height: 950 });
  await page.goto(`/#/boards/${board.id}`);
  const stage = page.getByRole("application", { name: "Board canvas" });
  await expect(stage).toBeVisible();
  const box = (await stage.boundingBox())!;

  // the Table tool: one click inserts a 3x3 table and starts editing its first cell
  await page.getByRole("button", { name: "Table (B)" }).click();
  await page.mouse.click(box.x + 500, box.y + 300);
  await expect(page.locator(".b-table")).toHaveCount(1);
  await expect(page.locator(".b-table th")).toHaveCount(3);
  await expect(page.locator(".b-table td")).toHaveCount(6);
  await expect(page.getByRole("textbox", { name: "Cell 1,1" })).toBeFocused();

  // type with Tab; Tab on the last cell adds a row
  for (const text of ["Item", "Qty", "Owner", "Bolts", "4", "Ann", "Nuts", "9", "Bo"]) {
    await page.keyboard.type(text);
    await page.keyboard.press("Tab");
  }
  await expect(page.getByRole("textbox", { name: "Cell 4,1" })).toBeFocused();
  await expect(page.locator(".b-table tr")).toHaveCount(4);
  await page.keyboard.type("Pins");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("textbox", { name: /Cell/ })).toHaveCount(0);
  await expect.poll(async () => (await tables())[0]?.text).toBe("Item\tQty\tOwner\nBolts\t4\tAnn\nNuts\t9\tBo\nPins\t\t");
  await expect(page.locator(".b-table th", { hasText: "Qty" })).toBeVisible();

  // double-click a cell edits it in place; Enter saves and moves down
  await page.locator(".b-table td", { hasText: "Nuts" }).dblclick();
  const cell31 = page.getByRole("textbox", { name: "Cell 3,1" });
  await expect(cell31).toBeFocused();
  await cell31.fill("Nuts and washers");
  await cell31.press("Enter");
  await expect(page.getByRole("textbox", { name: "Cell 4,1" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await tables())[0]?.text).toContain("\nNuts and washers\t9\tBo\n");

  // toolbar: add and remove a column, header row toggle
  const bar = page.getByRole("toolbar", { name: "Selection" });
  await expect(bar).toBeVisible();
  await bar.getByRole("button", { name: "Add column" }).click();
  await expect.poll(async () => (await tables())[0]?.text.split("\n")[0]).toBe("Item\tQty\tOwner\t");
  await expect(page.locator(".b-table th")).toHaveCount(4);
  await bar.getByRole("button", { name: "Remove column" }).click();
  await expect.poll(async () => (await tables())[0]?.text.split("\n")[0]).toBe("Item\tQty\tOwner");
  await bar.getByRole("button", { name: "Add row" }).click();
  await expect(page.locator(".b-table tr")).toHaveCount(5);
  await bar.getByRole("button", { name: "Remove row" }).click();
  await expect(page.locator(".b-table tr")).toHaveCount(4);
  const header = bar.getByRole("button", { name: "Header row" });
  await expect(header).toHaveAttribute("aria-pressed", "true");
  await header.click();
  await expect(header).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(".b-table th")).toHaveCount(0);
  await expect.poll(async () => (await tables())[0]?.style.header).toBe(false);
  await header.click();
  await expect(page.locator(".b-table th")).toHaveCount(3);

  // pasting a spreadsheet range creates a table instead of stickies; undo takes it away again
  await page.mouse.click(box.x + 1100, box.y + 700); // empty canvas: deselect
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.setData("text/plain", "Fruit\tPrice\nApple\t1.20\nQuince\t3.40\n");
    window.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt }));
  });
  await expect(page.locator(".b-table")).toHaveCount(2);
  await expect(page.locator(".b-sticky")).toHaveCount(0);
  await expect.poll(async () => (await tables()).map((t) => t.text)).toContain("Fruit\tPrice\nApple\t1.20\nQuince\t3.40");
  await expect(page.locator(".board-save")).toHaveText("Saved");
  await page.mouse.click(box.x + 1100, box.y + 800);
  await page.keyboard.press("Control+z");
  await expect(page.locator(".b-table")).toHaveCount(1);
  await expect.poll(async () => (await tables()).length).toBe(1);

  // Find matches cell text
  await page.keyboard.press("Control+f");
  const find = page.getByRole("textbox", { name: "Find on this board" });
  await expect(find).toBeFocused();
  await find.fill("washers");
  await expect(page.getByText("1 of 1")).toBeVisible();
  await find.fill("nothing like this");
  await expect(page.getByText("No matches")).toBeVisible();
  await find.press("Escape");

  // it all survives a reload
  await expect(page.locator(".board-save")).toHaveText("Saved");
  await page.reload();
  await expect(page.locator(".b-table")).toHaveCount(1);
  await expect(page.locator(".b-table td", { hasText: "Nuts and washers" })).toBeVisible();
});
