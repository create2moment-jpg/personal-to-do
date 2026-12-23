import { type APIRequestContext, expect, type Page, test } from "@playwright/test";

const note = async (request: APIRequestContext, title: string, body: string) => (await (await request.post("/api/notes", { data: { title, body } })).json()) as { id: string };
const bodyOf = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/notes/${id}`)).json()) as { body: string }).body;
const pane = (page: Page, which: "main" | "beside") => page.locator(`[data-note-pane="${which}"]`);
const BODY = "# Trip\n\nThe **harbour** tour starts at the Harbour.\n\n## Later\n\nanother harbour here\n\n```\nharbour code\n```\n\nharbourside";

test("find and replace: count, keys, options, one Undo, Escape, and nothing saved for looking", async ({ page, request }) => {
  const n = await note(request, `Find ${Date.now()}`, BODY);
  await page.goto(`/#/notes/${n.id}`);
  const ed = page.locator(".note-body .ProseMirror").first();
  await expect(ed).toContainText("harbourside");
  let writes = 0;
  page.on("request", (r) => void (r.url().includes(n.id) && r.method() !== "GET" && writes++));

  await ed.getByText("harbourside").click();
  await page.keyboard.press("Control+f");
  const bar = page.getByRole("search", { name: "Find in this note" });
  const find = bar.getByRole("textbox", { name: "Find" });
  await expect(find).toBeFocused();
  await find.fill("harbour");
  await expect(bar.getByRole("status")).toContainText(/\d of 5/);
  await bar.getByRole("button", { name: "Whole words" }).click();
  await expect(bar.getByRole("status")).toContainText(/\d of 4/);
  await bar.getByRole("button", { name: "Match case" }).click();
  await expect(bar.getByRole("status")).toContainText(/\d of 3/);
  await bar.getByRole("button", { name: "Match case" }).click();
  const before = await bar.getByRole("status").textContent();
  await find.press("Enter");
  await expect(bar.getByRole("status")).not.toHaveText(before!);
  await find.press("Shift+Enter");
  await expect(bar.getByRole("status")).toHaveText(before!);
  await expect(ed.locator(".nf-current")).toHaveCount(1);
  expect(writes, "searching saves nothing").toBe(0);

  await find.press("Escape");
  await expect(bar).toHaveCount(0);
  await expect(ed).toBeFocused();
  await expect(ed.locator(".nf-hit")).toHaveCount(0);

  await page.keyboard.press("Control+h");
  await find.fill("harbour");
  await bar.getByRole("textbox", { name: "Replace with" }).fill("port");
  await bar.getByRole("button", { name: "Replace all" }).click();
  await expect(page.getByText("Replaced 4")).toBeVisible();
  await expect.poll(() => bodyOf(request, n.id)).toContain("The **port** tour starts at the port.");
  await ed.getByText("portside").or(ed.getByText("harbourside")).first().click();
  await page.keyboard.press("Control+z");
  await expect.poll(() => bodyOf(request, n.id)).toContain("The **harbour** tour starts at the Harbour.");
  await expect.poll(() => bodyOf(request, n.id)).toContain("another harbour here");
});

test("find belongs to the pane with the focus, and fits at 390 and 1920, light and dark", async ({ page, request }) => {
  const left = await note(request, `Left ${Date.now()}`, "alpha word\n\nword");
  const right = await note(request, `Right ${Date.now()}`, "word beside");
  await page.addInitScript((id) => localStorage.setItem("ppos-notes-beside", id), right.id);
  await page.setViewportSize({ width: 1920, height: 900 });
  await page.goto(`/#/notes/${left.id}`);
  const beside = pane(page, "beside").locator(".ProseMirror");
  await expect(beside).toContainText("word beside");
  await beside.click();
  await page.keyboard.press("Control+f");
  await expect(page.getByRole("search")).toHaveCount(1);
  await expect(pane(page, "beside").getByRole("search", { name: "Find in this note" })).toBeVisible();
  await page.keyboard.type("word");
  await expect(pane(page, "beside").getByRole("status").filter({ hasText: "1 of 1" })).toBeVisible();
  await expect(pane(page, "main").locator(".nf-hit")).toHaveCount(0);
  await page.keyboard.press("Escape");

  await page.addInitScript(() => localStorage.removeItem("ppos-notes-beside"));
  for (const width of [1920, 390])
    for (const scheme of ["light", "dark"] as const) {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: scheme });
      await page.reload();
      const ed = page.locator(".note-body .ProseMirror").first();
      await expect(ed).toContainText("alpha word");
      await ed.getByText("alpha word").click();
      await page.keyboard.press("Control+h");
      await page.getByRole("textbox", { name: "Find" }).fill("word");
      await expect(page.locator(".nf-current")).toHaveCount(1);
      const box = (await page.getByRole("search").boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      await page.screenshot({ path: test.info().outputPath(`find-${width}-${scheme}.png`) });
    }
});
