import { expect, type Page, test } from "@playwright/test";

// A line of a note tied to a task (B-120): made on a click, the task is the truth, and the note's text is only the
// person's to change.
test.use({ serviceWorkers: "block" });

const editor = (page: Page) => page.locator(".note-body .ProseMirror").first();
const stored = async (page: Page, id: string) => (await (await page.request.get(`/api/notes/${id}`)).json()) as { body: string; rev: number };
const task = async (page: Page, id: string) => (await (await page.request.get(`/api/tasks/${id}`)).json()) as { id: string; title: string; status: string; deleted_at: string | null };
const make = async (page: Page, body: string) => {
  const title = `Tie ${Date.now()}${Math.random()}`;
  const n = await (await page.request.post("/api/notes", { data: { title, body } })).json();
  await page.goto(`/#/notes/${n.id}`);
  await expect(editor(page)).toContainText("Send figures");
  return { id: n.id as string, title };
};
const toast = (page: Page, text: string) => page.locator("[data-sonner-toast]").filter({ hasText: text });
const tie = async (page: Page, id: string) => /\[task\]\(#\/task\/([a-z0-9]+)\)/.exec((await stored(page, id)).body)?.[1];
const box = (page: Page) => editor(page).locator('input[type="checkbox"]').first();
const chip = (page: Page) => editor(page).locator(".tl-chip").first();

/** "Make a task" from the / menu at the end of the line with these words. */
const fromSlash = async (page: Page, words: string, item = "Make a task") => {
  await editor(page).getByText(words).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" /make");
  await page.getByRole("option", { name: new RegExp(`^${item} `) }).first().click();
};

test("made on a checklist line, the box and the chip follow the task, and typing meanwhile loses nothing", async ({ page }) => {
  test.slow(); // it waits for the next look at the tasks three times
  const { id, title } = await make(page, "- [ ] Send figures to Ana\n- [ ] other\n\nEnd\n");
  await fromSlash(page, "Send figures to Ana");
  await expect(toast(page, "Task made")).toContainText("tied to this line");
  await expect.poll(() => tie(page, id)).toBeTruthy();
  const tid = (await tie(page, id))!;
  expect((await task(page, tid)).title).toBe("Send figures to Ana");
  expect((await stored(page, id)).body).toContain(`- [ ] Send figures to Ana [task](#/task/${tid})\n- [ ] other`);
  await expect(chip(page)).toHaveText("task");

  // ticked elsewhere while the note is being typed in: the box follows, nothing is written for it, no conflict
  await editor(page).getByText("End", { exact: true }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" of the");
  await page.request.post(`/api/tasks/${tid}/move`, { data: { status: "done" } });
  await page.keyboard.type(" meeting", { delay: 40 });
  await expect(box(page)).toBeChecked({ timeout: 20_000 });
  await expect(chip(page)).toHaveAttribute("data-tl", "Done");
  await page.keyboard.type(", agreed");
  await expect(page.locator(".save-indicator")).toContainText("Saved");
  await expect.poll(async () => (await stored(page, id)).body).toContain("End of the meeting, agreed");
  expect((await stored(page, id)).body).toContain(`- [x] Send figures to Ana [task](#/task/${tid})`); // with the person's own save
  await expect(page.locator(".note-banner")).toHaveCount(0);

  // a click on the box is about the task: the note is not written
  const rev = (await stored(page, id)).rev;
  await box(page).click();
  await expect.poll(async () => (await task(page, tid)).status).not.toBe("done");
  await expect(box(page)).not.toBeChecked();
  expect((await stored(page, id)).rev).toBe(rev);

  // the chip opens the task, which knows its line and leads back to it
  await chip(page).click();
  const sheet = page.getByRole("dialog", { name: "Task details" });
  await expect(sheet.locator(".from-notes")).toContainText(`From note: ${title}, Send figures to Ana`);
  await page.goto("/#/backlog");
  await page.getByText("Send figures to Ana").first().click();
  await sheet.locator(".from-notes button").first().click();
  await expect(editor(page).getByText("Send figures to Ana")).toBeInViewport();

  // deleted: the chip says so and the box is an ordinary one again
  await page.request.delete(`/api/tasks/${tid}`);
  await expect(chip(page)).toHaveAttribute("data-tl", "deleted", { timeout: 20_000 });
  await box(page).click();
  await expect.poll(async () => (await stored(page, id)).body).toContain(`- [x] Send figures to Ana [task](#/task/${tid})`);
  await page.request.post(`/api/tasks/${tid}/restore`);
  await expect(chip(page)).toHaveAttribute("data-state", "planned", { timeout: 20_000 }); // the day it was done on stays its day
  await expect(chip(page)).toHaveAttribute("data-tl", "Today");
  await expect(box(page)).not.toBeChecked(); // tied again: the task is open
});

test("a plain line is left as it is unless it is to be kept; one Undo takes back the task and the line", async ({ page }) => {
  const { id } = await make(page, "Send figures to Bob\n\nEnd\n");
  const before = (await stored(page, id)).body;
  await editor(page).getByText("Send figures to Bob").click({ clickCount: 3 });
  const bar = page.getByRole("toolbar", { name: "Selected text" });
  await bar.getByRole("button", { name: "Make a task", exact: true }).click();
  await expect(toast(page, "Task made")).toContainText("The note was not changed");
  expect((await stored(page, id)).body).toBe(before);

  await editor(page).getByText("End", { exact: true }).click();
  await editor(page).getByText("Send figures to Bob").click({ clickCount: 3 });
  await bar.getByRole("button", { name: "Make a task and keep it here" }).click();
  await expect.poll(() => tie(page, id)).toBeTruthy();
  const tid = (await tie(page, id))!;
  expect((await stored(page, id)).body).toContain(`- [ ] Send figures to Bob [task](#/task/${tid})`);
  await toast(page, "tied to this line").getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(async () => (await stored(page, id)).body).toBe(before);
  await expect.poll(async () => (await page.request.get(`/api/tasks/${tid}`)).status()).toBe(404);
});

test("the block menu makes, ticks and opens with the keyboard", async ({ page }) => {
  const { id } = await make(page, "- [ ] Send figures to Cara\n");
  await editor(page).getByText("Send figures to Cara").click();
  await page.keyboard.press("Alt+Shift+M");
  await page.getByRole("menuitem", { name: "Make a task", exact: true }).press("Enter");
  await expect.poll(() => tie(page, id)).toBeTruthy();
  const tid = (await tie(page, id))!;
  await expect(chip(page)).toHaveAttribute("data-state", "backlog");
  await page.keyboard.press("Alt+Shift+M");
  await page.getByRole("menuitem", { name: "Mark the task done" }).press("Enter");
  await expect.poll(async () => (await task(page, tid)).status).toBe("done");
  await expect(box(page)).toBeChecked();
  await editor(page).getByText("Send figures to Cara").click();
  await page.keyboard.press("Alt+Enter");
  await expect(page.getByRole("dialog", { name: "Task details" })).toBeVisible();
});

test("a tick that fails does not say Completed", async ({ page }) => {
  const { id } = await make(page, "- [ ] Send figures to Dan\n");
  await fromSlash(page, "Send figures to Dan");
  await expect.poll(() => tie(page, id)).toBeTruthy();
  await expect(chip(page)).toHaveAttribute("data-state", "backlog");
  await page.route("**/api/tasks/*/move", (r) => r.fulfill({ status: 500, json: { detail: "no room left" } }));
  await box(page).click();
  await expect(toast(page, "no room left")).toBeVisible();
  await expect(toast(page, "Completed")).toHaveCount(0);
});

test.describe("locked", () => {
  const password = "office secret 42"; // the same as lock.spec.ts
  test.afterEach(async ({ request }) => void (await request.post("/api/lock/lock")));

  test("a locked note’s line leaves the task, and its links are only text", async ({ page }) => {
    const { configured } = (await (await page.request.get("/api/lock")).json()) as { configured: boolean };
    await page.request.post(configured ? "/api/lock/unlock" : "/api/lock/setup", { data: { password } });
    const { id } = await make(page, "- [ ] Send figures to Eve\n");
    await fromSlash(page, "Send figures to Eve");
    await expect.poll(() => tie(page, id)).toBeTruthy();
    const tid = (await tie(page, id))!;

    // the task was looked at before the lock: what it showed then does not come back
    await chip(page).click();
    const sheet = page.getByRole("dialog", { name: "Task details" });
    await expect(sheet.locator(".from-notes")).toContainText("Send figures to Eve");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Lock", exact: true }).click();
    await expect(toast(page, "Note locked")).toBeVisible();
    await expect(editor(page).locator(".tl-chip, li[data-tl-id]")).toHaveCount(0);
    await expect(editor(page).locator('a[href="#/task/' + tid + '"]')).toBeVisible();

    const asked: string[] = [];
    page.on("request", (r) => r.url().includes("/api/tasks/refs") && asked.push(r.url()));
    await page.reload();
    await expect(editor(page)).toContainText("Send figures to Eve");
    await expect(editor(page).locator(".tl-chip, li[data-tl-id]")).toHaveCount(0);
    await page.goto(`/#/task/${tid}`); // not by a click in the backlog: other tests may have filled it
    await expect(sheet).toBeVisible();
    await page.waitForTimeout(1000); // time for the answer
    await expect(sheet.locator(".from-notes")).toHaveCount(0);
    expect(asked).toEqual([]);
  });
});
