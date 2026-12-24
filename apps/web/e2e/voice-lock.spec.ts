import { expect, type Page, type APIRequestContext, test } from "@playwright/test";

// Words spoken into a field of a locked board (its card, or a dialog drawn over it) are as locked as the board (B-178).

test.use({ serviceWorkers: "block", permissions: ["microphone"], launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] } });
test.describe.configure({ mode: "serial" });

const PASSWORD = "office secret 42"; // the same as lock.spec.ts
const HEARD = "pelicans land at noon";
const sign = (page: Page) => page.getByRole("group", { name: "Speaking" });
const panel = (page: Page) => page.getByRole("region", { name: "Locked board" });
const kept = (page: Page) => page.locator("[data-sonner-toast]", { hasText: "What you said is not in the text yet" });
const apart = (page: Page) => page.getByRole("dialog", { name: "What you said" });

test.beforeAll(async ({ request }) => void (await request.patch("/api/settings", { data: { speaking: true } })));
test.afterAll(async ({ request }) => void (await request.patch("/api/settings", { data: { speaking: false } })));
test.afterEach(async ({ request }) => void (await request.post("/api/lock/lock")));

async function lockedBoard(page: Page, request: APIRequestContext) {
  const s = (await (await request.get("/api/lock")).json()) as { configured: boolean };
  await request.post(s.configured ? "/api/lock/unlock" : "/api/lock/setup", { data: { password: PASSWORD } });
  const b = (await (await request.post("/api/boards", { data: { title: `Spoken ${Date.now().toString(36)}` } })).json()) as { id: string };
  await request.post(`/api/boards/${b.id}/changes`, { data: { upserts: [{ id: "a", kind: "sticky", x: 300, y: 100, w: 180, h: 140, text: "first", color: "yellow" }] } });
  expect((await request.post(`/api/boards/${b.id}/lock`)).status()).toBe(200);
  await page.goto(`/#/boards/${b.id}`);
  await expect(page.locator('.board-stage [data-item="a"]')).toBeVisible();
}
async function speak(page: Page) {
  for (const k of ["Control", "Shift", "Space"]) await page.keyboard.down(k);
  await expect(sign(page)).toContainText("Recording");
  await page.waitForTimeout(800);
}
async function release(page: Page) {
  for (const k of ["Space", "Shift", "Control"]) await page.keyboard.up(k);
}
/** The words are not to be had without the password. */
async function asksForThePassword(page: Page) {
  await expect(panel(page)).toBeVisible({ timeout: 20_000 });
  await expect(kept(page)).toBeVisible();
  await expect(page.getByText(HEARD)).toHaveCount(0);
  const unlock = page.getByRole("dialog", { name: "Unlock" });
  await kept(page).getByRole("button", { name: "Show" }).click();
  await expect(unlock).toBeVisible();
  await expect(apart(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Make a (locked )?note/ })).toHaveCount(0);
  await unlock.getByLabel(/^Password/).fill(PASSWORD);
  await unlock.getByRole("button", { name: /Unlock/ }).click();
  await expect(unlock).toBeHidden();
}

test("a card's text, locked while the words are made", async ({ page, request }) => {
  await lockedBoard(page, request);
  let answer = () => undefined as void;
  const held = new Promise<void>((done) => (answer = done));
  await page.route("**/api/speech/text**", async (route) => {
    const response = await route.fetch();
    await held;
    await route.fulfill({ response }).catch(() => undefined);
  });
  await page.locator('.board-stage [data-item="a"]').dblclick();
  await page.getByLabel("Edit text").press("End");
  await speak(page);
  const sent = page.waitForRequest("**/api/speech/text**");
  await release(page);
  await sent;
  await page.waitForTimeout(500);
  await request.post("/api/lock/lock");
  await expect(panel(page)).toBeVisible({ timeout: 20_000 });
  answer();
  await asksForThePassword(page);
});

test("a dialog drawn over the board, locked while the words wait", async ({ page, request }) => {
  await lockedBoard(page, request);
  await page.locator('.board-stage [data-item="a"]').click();
  await page.getByRole("button", { name: "Turn into…" }).click();
  const dialog = page.getByRole("dialog", { name: "Turn into…" });
  const title = dialog.getByLabel("Title 1");
  await title.click();
  await speak(page);
  await dialog.getByLabel("Day 1").focus(); // the cursor is elsewhere: the words are shown and wait
  await sign(page).getByRole("button", { name: "Stop" }).click();
  await release(page);
  await expect(page.getByRole("textbox", { name: /What was heard/ })).toHaveValue(HEARD);
  await request.post("/api/lock/lock");
  await asksForThePassword(page);
});

test("locked only after the recording began, in a dialog over the board", async ({ page, request }) => {
  const s = (await (await request.get("/api/lock")).json()) as { configured: boolean };
  await request.post(s.configured ? "/api/lock/unlock" : "/api/lock/setup", { data: { password: PASSWORD } });
  const b = (await (await request.post("/api/boards", { data: { title: "Open for now" } })).json()) as { id: string };
  await request.post(`/api/boards/${b.id}/changes`, { data: { upserts: [{ id: "a", kind: "sticky", x: 300, y: 100, w: 180, h: 140, text: "first", color: "yellow" }] } });
  await page.goto(`/#/boards/${b.id}`);
  await page.locator('.board-stage [data-item="a"]').click();
  await page.getByRole("button", { name: "Turn into…" }).click();
  const dialog = page.getByRole("dialog", { name: "Turn into…" });
  await dialog.getByLabel("Title 1").click();
  await speak(page);
  await dialog.getByLabel("Day 1").focus();
  await sign(page).getByRole("button", { name: "Stop" }).click();
  await release(page);
  await expect(page.getByRole("textbox", { name: /What was heard/ })).toHaveValue(HEARD);
  // locked from another window of the app, which says so, and then the lock is closed
  expect((await request.post(`/api/boards/${b.id}/lock`)).status()).toBe(200);
  await page.evaluate((id) => new BroadcastChannel("ppos-lock").postMessage({ type: "item-locked", kind: "board", id }), b.id);
  await request.post("/api/lock/lock");
  await asksForThePassword(page);
});

test("Turn into: no words into its time fields", async ({ page, request }) => {
  await lockedBoard(page, request);
  await page.locator('.board-stage [data-item="a"]').click();
  await page.getByRole("button", { name: "Turn into…" }).click();
  const dialog = page.getByRole("dialog", { name: "Turn into…" });
  for (const name of ["Time 1", "Time for all"]) {
    await dialog.getByLabel(name).click();
    for (const k of ["Control", "Shift", "Space"]) await page.keyboard.down(k);
    await release(page);
    await expect(page.locator("[data-sonner-toast]", { hasText: "Speaking is not offered" })).toBeVisible();
    await expect(sign(page)).toHaveCount(0);
  }
});
