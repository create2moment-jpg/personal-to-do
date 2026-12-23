import { expect, type Page, test } from "@playwright/test";

// ProseMirror corrects the caret 20 ms after a focus it did not set itself. Holding that timer back makes "typed at
// once after the click" happen every time, however fast or slow the machine is.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const real = window.setTimeout.bind(window);
    window.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => real(fn, ms === 20 ? 3000 : ms, ...args)) as typeof window.setTimeout;
  });
});

const editor = (page: Page) => page.getByRole("textbox", { name: "Note text" });

async function clickEnd(page: Page) {
  const box = (await editor(page).locator("p").last().boundingBox())!;
  await page.mouse.click(box.x + box.width - 3, box.y + box.height / 2);
}

test("keys typed at once after a click go where the click was, also after an outside change", async ({ page, request }) => {
  const note = await (await request.post("/api/notes", { data: { title: `First keys ${Date.now()}`, body: "start" } })).json();
  const stored = async () => (await (await request.get(`/api/notes/${note.id}`)).json()).body as string;
  await page.goto(`/#/notes/${note.id}`);
  await expect(editor(page)).toHaveText("start");

  // the note is open and idle, and is changed from outside; the editor takes the new text over
  const cur = await (await request.get(`/api/notes/${note.id}`)).json();
  expect((await request.patch(`/api/notes/${note.id}`, { data: { body: "from outside", base_rev: cur.rev } })).ok()).toBe(true);
  await expect(editor(page)).toHaveText("from outside", { timeout: 20_000 });
  await clickEnd(page);
  await page.keyboard.type(" QWE");
  await expect(editor(page)).toHaveText("from outside QWE");
  await expect.poll(stored).toBe("from outside QWE");

  // no outside change: away and back to where the cursor was
  await page.getByRole("textbox", { name: "Title" }).click();
  await clickEnd(page);
  await page.keyboard.type("RTY");
  await expect(editor(page)).toHaveText("from outside QWERTY");
  await expect.poll(stored).toBe("from outside QWERTY");
});
