import { expect, test } from "@playwright/test";

type Item = { id: string; kind: string; text: string; x: number; y: number; to_id: string | null; style: Record<string, unknown> };
const sticky = (id: string, x: number, y: number, text: string) => ({ id, kind: "sticky", x, y, w: 160, h: 120, text, color: "yellow" });

test("boards: comments follow their item, resolve, list in a panel, and go with a deleted item", async ({ page, request }) => {
  const board = await (await request.post("/api/boards", { data: { title: `Review ${Date.now()}` } })).json();
  await request.post(`/api/boards/${board.id}/changes`, {
    data: {
      upserts: [
        sticky("s1", 100, 100, "Alpha idea"),
        sticky("s2", 500, 100, "Beta idea"),
        sticky("s3", 4000, 100, "Far away"),
        { id: "cfar", kind: "comment", x: 4148, y: 88, w: 24, h: 24, to_id: "s3", text: "Look here later", style: {} },
        { id: "cold", kind: "comment", x: 648, y: 88, w: 24, h: 24, to_id: "s2", text: "Old note", style: { resolved: true } },
      ],
      deletes: [],
    },
  });
  const items = async () => (await (await request.get(`/api/boards/${board.id}`)).json()).items as Item[];
  await page.setViewportSize({ width: 1500, height: 950 });
  await page.goto(`/#/boards/${board.id}`);
  await expect(page.locator(".b-sticky")).toHaveCount(3);
  const pins = page.getByRole("button", { name: "Comment", exact: true });
  await expect(pins).toHaveCount(2);
  await expect(page.getByRole("button", { name: "Comments 1" })).toBeVisible(); // one open, one resolved
  const alpha = page.locator(".b-sticky", { hasText: "Alpha idea" });
  const dialog = page.getByRole("dialog", { name: "Comment" });

  // add a comment from the selection toolbar: its popover opens in edit mode
  await alpha.click();
  await page.getByRole("toolbar", { name: "Selection" }).getByRole("button", { name: "Add comment" }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("textbox", { name: "Comment text" })).toBeFocused();
  await dialog.getByRole("textbox", { name: "Comment text" }).fill("Needs a number");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(pins).toHaveCount(3);
  await expect(page.getByRole("button", { name: "Comments 2" })).toBeVisible();
  await expect.poll(async () => (await items()).find((i) => i.kind === "comment" && i.text === "Needs a number")?.to_id).toBe("s1");
  const mine = page.getByTitle("Needs a number");

  // the pin follows its item: arrow keys, then a move made through the API
  const offset = async () => {
    const p = (await mine.boundingBox())!;
    const s = (await alpha.boundingBox())!;
    return { dx: Math.round(p.x - s.x), dy: Math.round(p.y - s.y), x: Math.round(s.x) };
  };
  const before = await offset();
  await alpha.click();
  for (let n = 0; n < 3; n++) await page.keyboard.press("Shift+ArrowRight");
  await expect(page.locator(".board-save")).toHaveText("Saved");
  const moved = await offset();
  expect(moved.x - before.x).toBe(30);
  expect([moved.dx, moved.dy]).toEqual([before.dx, before.dy]);
  await page.keyboard.press("Escape"); // deselect, so the toolbar is out of the pin's way
  await request.post(`/api/boards/${board.id}/changes`, { data: { upserts: [{ id: "s1", x: 400, y: 400 }], deletes: [] } });
  await page.reload();
  await expect(page.locator(".b-sticky")).toHaveCount(3);
  await expect(mine).toBeVisible();
  const after = await offset();
  expect([after.dx, after.dy]).toEqual([before.dx, before.dy]);

  // resolve and reopen
  await mine.click();
  await expect(dialog.getByRole("textbox", { name: "Comment text" })).toHaveValue("Needs a number");
  await dialog.getByRole("button", { name: "Resolve" }).click();
  await expect(dialog).toBeHidden();
  await expect(mine).toHaveClass(/resolved/);
  await expect(page.getByRole("button", { name: "Comments 1" })).toBeVisible();
  await expect.poll(async () => (await items()).find((i) => i.id !== "cold" && i.kind === "comment" && i.text === "Needs a number")?.style.resolved).toBe(true);

  // the panel lists open comments with an excerpt of the item; resolved ones on request
  await page.getByRole("button", { name: "Comments 1" }).click();
  const panel = page.getByRole("complementary", { name: "Comments" });
  await expect(panel).toBeVisible();
  await expect(panel.getByRole("button", { name: /Look here later/ })).toContainText("On: Far away");
  await expect(panel.getByText("Needs a number")).toBeHidden();
  await panel.getByRole("checkbox", { name: "Show resolved" }).check();
  await expect(panel.getByRole("button", { name: /Needs a number/ })).toContainText("On: Alpha idea");
  await expect(panel.getByRole("button", { name: /Old note/ })).toBeVisible();
  await panel.getByRole("checkbox", { name: "Show resolved" }).uncheck();

  // clicking an entry jumps to the pin (it is off screen to the right) and opens it
  const far = page.getByTitle("Look here later");
  await expect(far).not.toBeInViewport();
  await panel.getByRole("button", { name: /Look here later/ }).click();
  await expect(far).toBeInViewport();
  await expect(dialog.getByRole("textbox", { name: "Comment text" })).toHaveValue("Look here later");
  // reopen the resolved one, then delete the far one from its popover
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect(far).toBeHidden();
  await expect.poll(async () => (await items()).some((i) => i.id === "cfar")).toBe(false);
  // the first pin is now off screen: reach it through the panel (resolved ones shown)
  await panel.getByRole("checkbox", { name: "Show resolved" }).check();
  await panel.getByRole("button", { name: /Needs a number/ }).click();
  await expect(mine).toBeInViewport();
  await dialog.getByRole("button", { name: "Reopen" }).click();
  await expect(mine).not.toHaveClass(/resolved/);
  await expect(page.getByRole("button", { name: "Comments 1" })).toBeVisible();
  await page.getByRole("button", { name: "Comments 1" }).click(); // close the panel
  await expect(panel).toBeHidden();

  // deleting an item deletes its comments
  await page.locator(".b-sticky", { hasText: "Beta idea" }).click();
  await page.keyboard.press("Delete");
  await expect(page.locator(".b-sticky")).toHaveCount(2);
  await expect(page.getByTitle("Old note")).toBeHidden();
  await expect.poll(async () => (await items()).filter((i) => i.kind === "sticky").map((i) => i.id).sort()).toEqual(["s1", "s3"]);
  expect((await items()).filter((i) => i.kind === "comment").map((i) => i.text)).toEqual(["Needs a number"]);
});

test("boards: dot-voting adds and removes dots, ranks the results, clears and undoes", async ({ page, request }) => {
  const board = await (await request.post("/api/boards", { data: { title: `Vote ${Date.now()}` } })).json();
  await request.post(`/api/boards/${board.id}/changes`, {
    data: {
      upserts: [
        { id: "fr", kind: "frame", x: 50, y: 300, w: 900, h: 300, text: "Group" },
        sticky("a", 100, 100, "Alpha"),
        sticky("b", 400, 100, "Beta"),
        sticky("c", 700, 100, "Gamma"),
      ],
      deletes: [],
    },
  });
  const votes = async () => Object.fromEntries(((await (await request.get(`/api/boards/${board.id}`)).json()).items as Item[]).filter((i) => i.kind === "sticky").map((i) => [i.text, i.style.votes ?? 0]));
  await page.setViewportSize({ width: 1500, height: 950 });
  await page.goto(`/#/boards/${board.id}`);
  await expect(page.locator(".b-sticky")).toHaveCount(3);
  const alpha = page.locator(".b-sticky", { hasText: "Alpha" });
  const beta = page.locator(".b-sticky", { hasText: "Beta" });
  const gamma = page.locator(".b-sticky", { hasText: "Gamma" });
  const banner = page.getByRole("status", { name: "Voting" });
  const badges = page.getByLabel(/^\d+ votes?$/);

  await page.getByRole("button", { name: "More board actions" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Vote" }).click();
  await expect(banner).toContainText("Voting — click an item to add a dot, Alt+click to remove");
  await expect(banner).toContainText("0 dots");

  // click adds, Alt+click removes (never below zero); frames take no dots
  await alpha.click();
  await alpha.click();
  await beta.click();
  for (let n = 0; n < 3; n++) await gamma.click();
  await expect(alpha.getByLabel("2 votes", { exact: true })).toBeVisible();
  await expect(beta.getByLabel("1 vote", { exact: true })).toBeVisible();
  await expect(gamma.getByLabel("3 votes", { exact: true })).toBeVisible();
  await expect(banner).toContainText("6 dots");
  await page.locator(".b-frame").click({ position: { x: 20, y: 150 } });
  await expect(badges).toHaveCount(3);
  await alpha.click({ modifiers: ["Alt"] });
  await alpha.click({ modifiers: ["Alt"] });
  await expect(alpha.getByLabel(/votes?$/)).toHaveCount(0);
  await alpha.click({ modifiers: ["Alt"] }); // already zero
  await expect(alpha.getByLabel(/votes?$/)).toHaveCount(0);
  await alpha.click();
  await alpha.click();
  await expect(alpha.getByLabel("2 votes", { exact: true })).toBeVisible();
  await expect(page.locator(".board-save")).toHaveText("Saved");
  expect(await votes()).toEqual({ Alpha: 2, Beta: 1, Gamma: 3 });

  // results: most dots first; Escape closes the list first, then leaves vote mode
  await banner.getByRole("button", { name: "Results" }).click();
  const results = page.getByRole("dialog", { name: "Vote results" });
  await expect(results.getByRole("listitem")).toHaveText([/^3\s*Gamma$/, /^2\s*Alpha$/, /^1\s*Beta$/]);
  await results.getByRole("button", { name: /Beta/ }).click();
  await page.keyboard.press("Escape");
  await expect(results).toBeHidden();
  await expect(banner).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(banner).toBeHidden();
  await expect(badges).toHaveCount(3); // dots stay visible outside vote mode
  await alpha.click(); // a normal click only selects
  await expect(alpha.getByLabel("2 votes", { exact: true })).toBeVisible();
  await expect(page.getByRole("toolbar", { name: "Selection" })).toBeVisible();

  // undo / redo one dot, then clear all of them in one step
  await page.getByRole("button", { name: "More board actions" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Vote" }).click();
  await page.keyboard.press("Control+z");
  await expect(alpha.getByLabel("1 vote", { exact: true })).toBeVisible();
  await page.keyboard.press("Control+Shift+z");
  await expect(alpha.getByLabel("2 votes", { exact: true })).toBeVisible();
  page.once("dialog", (d) => void d.accept());
  await banner.getByRole("button", { name: "Clear votes" }).click();
  await expect(badges).toHaveCount(0);
  await expect(banner).toContainText("0 dots");
  await expect.poll(votes).toEqual({ Alpha: 0, Beta: 0, Gamma: 0 });
  await page.keyboard.press("Control+z");
  await expect(badges).toHaveCount(3);
  await expect.poll(votes).toEqual({ Alpha: 2, Beta: 1, Gamma: 3 });
  await banner.getByRole("button", { name: "Done" }).click();
  await expect(banner).toBeHidden();
});
