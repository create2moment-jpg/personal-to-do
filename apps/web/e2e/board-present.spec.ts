import { expect, test } from "@playwright/test";

test("boards: find, minimap, present frames as slides, export PNG", async ({ page, request }) => {
  const board = await (await request.post("/api/boards", { data: { title: `Deck ${Date.now()}` } })).json();
  const frame = (id: string, x: number, y: number, text: string) => ({ id, kind: "frame", x, y, w: 600, h: 400, text });
  const sticky = (id: string, x: number, y: number, text: string) => ({ id, kind: "sticky", x, y, w: 160, h: 120, text, color: "yellow" });
  await request.post(`/api/boards/${board.id}/changes`, {
    data: {
      upserts: [frame("f2", 700, 30, "Plan"), frame("f1", 0, 0, "Problem"), frame("f3", 0, 2000, "Ask"), sticky("s1", 40, 60, "Budget risk"), sticky("s2", 760, 90, "Hire two"), sticky("s3", 40, 2080, "Budget sign-off")],
      deletes: [],
    },
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`/#/boards/${board.id}`);
  await expect(page.locator(".b-sticky")).toHaveCount(3);

  // find: Ctrl+F, matches counted, Enter moves to the next one and selects it
  await page.locator(".board-stage").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("Control+f");
  const find = page.getByRole("textbox", { name: "Find on this board" });
  await expect(find).toBeFocused();
  await find.fill("budget");
  await expect(page.getByText("1 of 2")).toBeVisible();
  await find.press("Enter");
  await expect(page.getByText("2 of 2")).toBeVisible();
  await expect(page.getByRole("toolbar", { name: "Selection" })).toBeVisible();
  await find.fill("nothing like this");
  await expect(page.getByText("No matches")).toBeVisible();
  await find.press("Escape");
  await expect(find).toBeHidden();

  // minimap: shown, can be hidden
  await expect(page.getByRole("img", { name: "Minimap" })).toBeVisible();
  await page.getByRole("button", { name: "Hide minimap" }).click();
  await expect(page.getByRole("img", { name: "Minimap" })).toBeHidden();
  await page.getByRole("button", { name: "Show minimap" }).click();

  // present: frames in reading order, keys move, Esc returns to the same view
  const zoomBefore = await page.locator(".b-zoom-pct").textContent();
  await page.getByRole("button", { name: "Present" }).click();
  const bar = page.getByRole("toolbar", { name: "Presentation" });
  await expect(bar).toContainText("1 / 3 · Problem");
  await expect(page.locator(".board-top")).toBeHidden();
  await page.keyboard.press("ArrowRight");
  await expect(bar).toContainText("2 / 3 · Plan");
  await page.locator(".b-present-cover").click();
  await expect(bar).toContainText("3 / 3 · Ask");
  await page.keyboard.press("ArrowRight"); // stays on the last slide
  await expect(bar).toContainText("3 / 3 · Ask");
  await page.keyboard.press("ArrowLeft");
  await expect(bar).toContainText("2 / 3 · Plan");
  await bar.getByRole("button", { name: "Exit" }).click();
  await expect(bar).toBeHidden();
  await expect(page.locator(".board-top")).toBeVisible();
  await expect(page.locator(".b-zoom-pct")).toHaveText(zoomBefore!);

  // export a PNG
  await page.getByRole("button", { name: "Export" }).click();
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("menuitem", { name: "PNG image" }).click()]);
  expect(download.suggestedFilename()).toMatch(/^Deck \d+\.png$/);
  const bytes = await (await download.createReadStream()).toArray();
  const buf = Buffer.concat(bytes as Buffer[]);
  expect(buf.subarray(1, 4).toString()).toBe("PNG");
  expect(buf.length).toBeGreaterThan(5000);
});
