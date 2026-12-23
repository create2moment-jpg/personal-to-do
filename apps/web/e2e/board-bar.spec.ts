import { expect, test, type Page } from "@playwright/test";

const open = async (page: Page, title: string) => {
  const b = (await (await page.request.post("/api/boards", { data: { title } })).json()) as { id: string };
  await page.goto(`/#/boards/${b.id}`);
  await expect(page.getByRole("button", { name: "Present" })).toBeVisible();
};

test("nothing on the board's bar overlaps or leaves the screen, from a phone to a very wide screen", async ({ page }) => {
  await open(page, "A board with a rather long name for its bar");
  await page.getByRole("checkbox", { name: "Smart drawing" }).check();
  for (const width of [390, 768, 1024, 1280, 1920, 3840]) {
    await page.setViewportSize({ width, height: 900 });
    await expect
      .poll(async () => {
        const boxes = await page.locator(".board-top > button, .board-top > input, .board-top > .board-save, .board-actions button").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON() as DOMRect));
        const right = page.viewportSize()!.width;
        const out = boxes.filter((b) => b.width < 1 || b.left < 0 || b.right > right).length;
        const over = boxes.filter((a, i) => boxes.some((b, j) => j > i && a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1)).length;
        return [boxes.length, out, over];
      })
      .toEqual([12, 0, 0]);
    for (const name of ["Find", "Present", "Slides", "Draw", "Ideas", "Comments", "Lock", "Export", "More board actions", "Insert"])
      await expect(page.getByRole("button", { name, exact: true }), `${name} at ${width}`).toBeInViewport({ ratio: 1 });
  }
});

test("the menus work by keyboard, and Ctrl+K finds the entries by name", async ({ page }) => {
  await open(page, "Keys");
  const insert = page.getByRole("button", { name: "Insert", exact: true });
  await insert.focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu", { name: "Insert" });
  await expect(menu.getByRole("menuitem", { name: "Image" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: "Card" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(insert).toBeFocused();
  await insert.click();
  await page.mouse.click(600, 400); // a click elsewhere closes it
  await expect(menu).toBeHidden();

  const find = async (name: string) => {
    await page.keyboard.press("Control+k");
    const palette = page.getByRole("dialog", { name: "Command menu" });
    await palette.getByRole("combobox").fill(name);
    await palette.getByRole("option", { name, exact: true }).click();
  };
  await find("Insert kanban");
  await expect(page.locator(".b-frame")).toHaveCount(3);
  await find("Comments");
  await expect(page.getByRole("complementary", { name: "Comments" })).toBeVisible();
  await find("Vote");
  await page.getByRole("button", { name: "More board actions" }).click();
  await expect(page.getByRole("menuitemcheckbox", { name: "Vote" })).toBeChecked();
  await page.keyboard.press("Escape");
  await find("Vote"); // and off again
  await find("Find on this board");
  await expect(page.getByLabel("Find on this board")).toBeFocused();
});
