import { expect, test, type Page } from "@playwright/test";

const PASSWORD = "office secret 42";

// another spec on the same server may have left the lock open
test.beforeEach(async ({ request }) => void (await request.post("/api/lock/lock")));

/** The dialog either sets the password (first run) or unlocks. */
async function answerLockDialog(page: Page) {
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  if (await dialog.getByLabel("New password").isVisible()) {
    await dialog.getByLabel("New password").fill(PASSWORD);
    await dialog.getByLabel("Repeat password").fill(PASSWORD);
    await dialog.getByRole("button", { name: "Set password" }).click();
    await expect(dialog.getByLabel("Recovery key")).toHaveText(/^[A-Z2-9]{5}(-[A-Z2-9]{5}){4}$/);
    await dialog.getByRole("button", { name: "I have saved it" }).click();
  } else {
    await dialog.getByLabel("Password").fill(PASSWORD);
    await dialog.getByRole("button", { name: "Unlock" }).click();
  }
  await expect(dialog).toBeHidden();
}

test("lock: a note is encrypted, hidden when locked, and opens with the password", async ({ page, request }) => {
  const word = `zebrafinch${Date.now()}`;
  const note = await (await request.post("/api/notes", { data: { title: "Salary talk", body: `Ask for a raise ${word}` } })).json();
  await page.goto(`/#/notes/${note.id}`);
  await expect(page.locator(".ProseMirror")).toContainText(word);

  await page.getByRole("button", { name: "Lock", exact: true }).click();
  await answerLockDialog(page);
  await expect(page.getByText("Note locked")).toBeVisible();
  await expect(page.locator(".note-item.active [aria-label=Locked]")).toBeVisible();
  // not findable by its words
  const hits = (await (await request.get(`/api/search?q=${word}`)).json()) as unknown[];
  expect(hits).toHaveLength(0);

  // lock now (sidebar) → the note shows a lock panel
  await page.locator(".lock-indicator").click();
  await expect(page.getByRole("region", { name: "Locked note" })).toBeVisible();
  await expect(page.locator(".ProseMirror")).toHaveCount(0);

  // unlock → editable again, and edits are saved encrypted
  await page.getByRole("region", { name: "Locked note" }).getByRole("button", { name: "Unlock" }).click();
  await answerLockDialog(page);
  const editor = page.locator(".ProseMirror");
  await expect(editor).toContainText(word);
  await editor.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" and a title change");
  await expect(page.locator(".save-indicator")).toContainText("Saved");
  await expect.poll(async () => (await (await request.get(`/api/notes/${note.id}`)).json()).body as string).toContain("title change");

  // remove the lock: back to normal, searchable
  await page.getByRole("button", { name: "Remove lock" }).click();
  await expect(page.getByText("Lock removed")).toBeVisible();
  await expect.poll(async () => ((await (await request.get(`/api/search?q=${word}`)).json()) as unknown[]).length).toBeGreaterThan(0);
});

test("lock: a board opens only with the password", async ({ page, request }) => {
  const board = await (await request.post("/api/boards", { data: { template: "swot", title: `Reorg plan ${Date.now()}` } })).json();
  await page.goto(`/#/boards/${board.id}`);
  await expect(page.locator(".b-frame", { hasText: "Strengths" })).toBeVisible();
  await page.getByRole("button", { name: "Lock", exact: true }).click();
  // unlocked already (earlier test) or asked for the password
  await expect(page.getByRole("dialog").or(page.getByText("Board locked"))).toBeVisible();
  if (await page.getByRole("dialog").isVisible()) await answerLockDialog(page);
  await expect(page.getByText("Board locked")).toBeVisible();

  const lockedNow = page.waitForResponse((r) => r.url().endsWith("/api/lock/lock") && r.ok());
  await page.locator(".lock-indicator").click();
  await lockedNow; // a reload would cut the request off
  await page.reload();
  await expect(page.getByRole("region", { name: "Locked board" })).toBeVisible();
  await page.getByRole("region", { name: "Locked board" }).getByRole("button", { name: "Unlock" }).click();
  await answerLockDialog(page);
  await expect(page.locator(".b-frame", { hasText: "Strengths" })).toBeVisible();

  await page.goto("/#/boards");
  await expect(page.locator(".board-tile", { hasText: board.title }).getByLabel("Locked")).toBeVisible();
  // tidy up: other tests share this server
  await request.delete(`/api/boards/${board.id}/lock`);
});

test("lock: settings show status, auto-lock time and lock now", async ({ page }) => {
  await page.goto("/#/settings/lock");
  const section = page.getByRole("region", { name: "Lock" });
  await expect(section).toBeVisible();
  if (await section.getByRole("button", { name: "Set password" }).isVisible()) {
    await section.getByRole("button", { name: "Set password" }).click();
    await answerLockDialog(page);
  }
  await section.getByLabel("Lock again after").selectOption("15");
  await expect(section.getByLabel("Lock again after")).toHaveValue("15");
  if (await section.getByRole("button", { name: "Unlock" }).isVisible()) {
    await section.getByRole("button", { name: "Unlock" }).click();
    await answerLockDialog(page);
  }
  await section.getByRole("button", { name: "Lock now" }).click();
  await expect(section.getByText("Locked", { exact: true })).toBeVisible();
});
