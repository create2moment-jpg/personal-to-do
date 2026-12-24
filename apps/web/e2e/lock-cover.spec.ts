import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

/** The cover of "Lock now": nothing readable comes out from under it, on screen, on paper or in another window. */
const PASSWORD = "office secret 42"; // the same as lock.spec.ts: the specs share one server
test.use({ serviceWorkers: "block" });
async function lockOpen(request: APIRequestContext) {
  const s = (await (await request.get("/api/lock")).json()) as { configured: boolean };
  expect((await request.post(`/api/lock/${s.configured ? "unlock" : "setup"}`, { data: { password: PASSWORD } })).ok()).toBe(true);
}
const uid = () => Math.random().toString(36).slice(2, 8);
async function lockedNote(page: Page, request: APIRequestContext) {
  await lockOpen(request);
  const { id } = (await (await request.post("/api/notes", { data: { title: `Cover ${uid()}`, body: "SECRETBODY", locked: true } })).json()) as { id: string };
  await page.goto(`/#/notes/${id}`);
  await expect(page.locator(".ProseMirror")).toContainText("SECRETBODY");
  return id;
}
const cover = (page: Page) => page.getByRole("alertdialog", { name: "Lock" });
const lockButton = (page: Page) => page.getByRole("button", { name: /Lock now/ });
/** The app cannot lock: only that call fails. */
async function cannotLock(page: Page) {
  await page.route("**/api/lock/lock", (r) => r.fulfill({ status: 500, json: { detail: "synthetic failure" } }));
  await lockButton(page).click();
  await expect(cover(page)).toContainText("Could not lock");
}

test("while the cover is up nothing is read beneath it, keys do nothing there, and messages lie under it", async ({ page, request }) => {
  const id = await lockedNote(page, request);
  const reads: string[] = [];
  await cannotLock(page);
  page.on("request", (r) => r.method() === "GET" && r.url().includes(`/api/notes/${id}`) && reads.push(r.url()));
  await page.keyboard.press("Control+k");
  await page.keyboard.press("?");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  for (let n = 0; n < 4; n++) {
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => !!document.activeElement?.closest(".lock-cover") || document.activeElement === document.body)).toBe(true);
  }
  expect(await page.evaluate(() => Number(getComputedStyle(document.querySelector(".lock-cover")!).zIndex))).toBeGreaterThan(999_999_999);
  await page.waitForTimeout(9_000);
  expect(reads).toEqual([]);
  await expect(page.locator("body")).not.toContainText("SECRETBODY");
});

test("Show the page after the lock closed meanwhile shows nothing locked, not for a moment", async ({ page, request }) => {
  await lockedNote(page, request);
  await cannotLock(page);
  await request.post("/api/lock/lock");
  await page.evaluate(() => {
    const w = window as unknown as { leaked: boolean };
    w.leaked = false;
    new MutationObserver(() => {
      if (!document.querySelector(".lock-cover") && document.body.textContent!.includes("SECRETBODY")) w.leaked = true;
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  // (it may have gone by itself already)
  await cover(page).getByRole("button", { name: "Show the page" }).click({ timeout: 2000 }).catch(() => undefined);
  await expect(cover(page)).toHaveCount(0, { timeout: 10_000 });
  await page.waitForTimeout(1000);
  expect(await page.evaluate(() => (window as unknown as { leaked: boolean }).leaked)).toBe(false);
});

test("once the app has locked by itself, Could not lock goes away", async ({ page, request }) => {
  await lockedNote(page, request);
  await cannotLock(page);
  await request.post("/api/lock/lock");
  await expect(cover(page)).toHaveCount(0, { timeout: 10_000 });
  await expect(page.locator("body")).not.toContainText("SECRETBODY");
});

test("a server that never answers is said in plain words", async ({ page, request }) => {
  await lockedNote(page, request);
  await page.route("**/api/lock/lock", () => undefined);
  await lockButton(page).click();
  await expect(cover(page)).toContainText("The app did not answer in time", { timeout: 15_000 });
  await expect(cover(page)).not.toContainText("signal");
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test("printing under the cover prints nothing of the page", async ({ page, request }) => {
  await lockedNote(page, request);
  await page.route("**/api/lock/lock", (r) => r.fulfill({ status: 500, json: { detail: "synthetic failure" } }));
  await page.route("**/api/notes/**", (r) => r.abort());
  await lockButton(page).click();
  await expect(cover(page)).toContainText("Could not lock");
  await page.emulateMedia({ media: "print" });
  // whatever is in the page: none of it is on paper
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).display)).toBe("none");
  await page.emulateMedia({ media: "screen" });
});

test("the small window is covered too", async ({ page, request }) => {
  const id = await lockedNote(page, request);
  const next = page.context().waitForEvent("page");
  await page.getByRole("button", { name: /small window/i }).first().click();
  const small = await next;
  await expect(small.locator(".ProseMirror, textarea").first()).toBeVisible();
  await page.route("**/api/lock/lock", (r) => r.fulfill({ status: 500, json: { detail: "synthetic failure" } }));
  await lockButton(page).click();
  await expect(cover(small)).toContainText("Could not lock");
  await request.post("/api/lock/lock");
  await expect(cover(small)).toHaveCount(0, { timeout: 10_000 });
  void id;
});

test("Escape while the password is being checked does not leave the lock open", async ({ page, request }) => {
  await lockOpen(request);
  const { id } = (await (await request.post("/api/notes", { data: { title: `Escape ${uid()}`, body: "SECRETBODY", locked: true } })).json()) as { id: string };
  const backup = ((await (await request.post("/api/backup", { data: {} })).json()) as { created: string }).created;
  await lockOpen(request);
  await page.route(`**/api/notes/${id}`, (r) => (r.request().method() === "PATCH" ? r.abort() : r.continue()));
  await page.goto(`/#/notes/${id}`);
  await page.locator(".ProseMirror p", { hasText: "SECRETBODY" }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" more");
  expect((await request.post("/api/backup/restore", { data: { name: backup, confirm: true } })).ok()).toBe(true);
  await page.unroute(`**/api/notes/${id}`);
  const read = page.getByRole("button", { name: "Read it" });
  await expect(read).toBeVisible({ timeout: 20_000 });
  await read.click();
  const dialog = page.getByRole("dialog", { name: "Unsaved locked changes" });
  await dialog.getByLabel("Password").fill(PASSWORD);
  await page.route("**/api/lock/unlock", async (r) => (await new Promise((done) => setTimeout(done, 1500)), await r.continue()));
  await dialog.getByRole("button", { name: "Show" }).click();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await page.waitForTimeout(3000);
  expect(((await (await request.get("/api/lock")).json()) as { unlocked: boolean }).unlocked).toBe(false);
  await read.click();
  await expect(dialog.getByLabel("Password")).toBeVisible();
  await expect(dialog.getByRole("textbox", { name: /^Unsaved text/ })).toHaveCount(0);
});

test("Show the page with a server that hangs: after a moment it forgets what is locked and lifts the cover", async ({ page, request }) => {
  await lockedNote(page, request);
  await cannotLock(page);
  await page.route("**/api/lock", () => undefined); // the question about the lock is never answered
  await page.route("**/api/notes/**", () => undefined);
  await cover(page).getByRole("button", { name: "Show the page" }).click();
  await expect(cover(page)).toHaveCount(0, { timeout: 8_000 });
  await expect(page.locator("body")).not.toContainText("SECRETBODY");
  await page.unrouteAll({ behavior: "ignoreErrors" });
});
