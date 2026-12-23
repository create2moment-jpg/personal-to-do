import { expect, type Page, test } from "@playwright/test";

const body = async (page: Page, id: string) => ((await (await page.request.get(`/api/notes/${id}`)).json()) as { body: string }).body;

test("a mark is set by a key and the / menu, listed, said done and gone to", async ({ page }) => {
  const stamp = Date.now();
  const title = `Marks ${stamp}`;
  const note = (await (await page.request.post("/api/notes", { data: { title, body: `- [ ] ask about ${stamp}\n\nthen\n\n- ship it ${stamp}\n\nplain ${stamp}\n` } })).json()) as { id: string };
  await page.goto(`/#/notes/${note.id}`);
  const paper = page.locator(".ProseMirror").first();
  await paper.getByText(`ask about ${stamp}`).click();
  await page.keyboard.press("Alt+Shift+Q");
  await expect(paper.locator(".lm-question")).toHaveCount(1);
  await paper.getByText(`plain ${stamp}`).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" /markimp");
  await page.keyboard.press("Escape");
  for (let i = 0; i < " /markimp".length; i++) await page.keyboard.press("Backspace");
  await page.keyboard.press("Alt+Shift+I");
  // the block menu marks every selected line
  await paper.getByText(`ship it ${stamp}`).click();
  await page.keyboard.press("Alt+Shift+M");
  await page.getByRole("menuitemcheckbox", { name: "Decision" }).click();
  await expect.poll(() => body(page, note.id)).toContain(`- [ ] {question} ask about ${stamp}`);
  await expect.poll(() => body(page, note.id)).toContain(`{decision} ship it ${stamp}`);
  await expect.poll(() => body(page, note.id)).toContain(`{important} plain ${stamp}`);

  await page.goto("/#/notes/marks");
  const group = page.locator(".op-group", { hasText: title });
  await expect(group.locator("li")).toHaveCount(3);
  await page.getByLabel("Mark", { exact: true }).selectOption("question");
  await expect(group.locator("li")).toHaveCount(1);
  await group.getByRole("button", { name: "Question" }).click();
  await expect.poll(() => body(page, note.id)).toContain(`{question done} ask about`);
  await expect(group).toHaveCount(0);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => body(page, note.id)).toContain(`{question} ask about`);
  await group.getByRole("button", { name: "Question" }).click();
  await expect.poll(() => body(page, note.id)).toContain(`{question done} ask about`);
  await page.getByLabel("Show done").check();
  await group.getByRole("button", { name: `ask about ${stamp}` }).click();
  await expect(page.locator(".ProseMirror").first().locator(".lm-done")).toBeVisible();
  await expect(page.locator(".ProseMirror").first().getByText(`ask about ${stamp}`)).toBeInViewport();
});
