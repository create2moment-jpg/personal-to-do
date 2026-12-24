import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

/** A real restore while typed text of a locked note or board is not saved yet: it can be read after the password, and kept locked. */
const PASSWORD = "office secret 42"; // the same as lock.spec.ts: the specs share one server
test.use({ serviceWorkers: "block" });
async function lockOpen(request: APIRequestContext) {
  const s = (await (await request.get("/api/lock")).json()) as { configured: boolean };
  expect((await request.post(`/api/lock/${s.configured ? "unlock" : "setup"}`, { data: { password: PASSWORD } })).ok()).toBe(true);
}
const uid = () => Math.random().toString(36).slice(2, 8);
const backUp = async (request: APIRequestContext) => ((await (await request.post("/api/backup", { data: {} })).json()) as { created: string }).created;
const restore = async (request: APIRequestContext, name: string) => expect((await request.post("/api/backup/restore", { data: { name, confirm: true } })).ok()).toBe(true);
const inStorage = (page: Page) => page.evaluate(() => [localStorage, sessionStorage].flatMap((s) => Object.entries(s).filter(([, v]) => String(v).includes("SECRET")).map(([k]) => k)));
const banner = (page: Page) => page.getByText("This page still holds text you typed into a locked note or board");
const dialog = (page: Page) => page.getByRole("dialog", { name: "Unsaved locked text" });
async function readIt(page: Page, words: RegExp) {
  await page.getByRole("button", { name: "Read it" }).click();
  expect(await page.content()).not.toMatch(words); // nothing before the password
  await dialog(page).getByLabel("Password").fill("not the password");
  await dialog(page).getByRole("button", { name: "Show" }).click();
  await expect(dialog(page).getByRole("alert")).toContainText("the password of the data as it is now");
  expect(await page.content()).not.toMatch(words);
  await dialog(page).getByLabel("Password").fill(PASSWORD);
  await dialog(page).getByRole("button", { name: "Show" }).click();
}

test("restored: unsaved text of a locked note is read after the password and kept as a new locked note", async ({ page, request }) => {
  await lockOpen(request);
  const title = `Restored ${uid()}`;
  const { id } = (await (await request.post("/api/notes", { data: { title, body: "start", locked: true } })).json()) as { id: string };
  const backup = await backUp(request);
  await lockOpen(request);
  await page.route(`**/api/notes/${id}`, (r) => (r.request().method() === "PATCH" ? r.abort() : r.continue())); // not saved yet
  await page.goto(`/#/notes/${id}`);
  await page.locator(".ProseMirror p", { hasText: "start" }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" SECRETWORDS");
  await restore(request, backup);
  await page.unroute(`**/api/notes/${id}`);
  await expect(banner(page)).toBeVisible({ timeout: 20_000 }); // said at once, without a click
  await expect(page.locator(".ProseMirror")).toHaveCount(0, { timeout: 20_000 });
  expect(await inStorage(page)).toEqual([]);
  await readIt(page, /SECRETWORDS/);
  await expect(dialog(page).getByLabel(`Unsaved text of ${title}`)).toHaveValue("start SECRETWORDS");
  expect(await inStorage(page)).toEqual([]);
  // the lock closing takes it off the screen
  await request.post("/api/lock/lock");
  await expect(dialog(page).getByLabel(`Unsaved text of ${title}`)).toHaveCount(0, { timeout: 10_000 });
  await dialog(page).getByLabel("Password").fill(PASSWORD);
  await dialog(page).getByRole("button", { name: "Show" }).click();
  await dialog(page).getByRole("button", { name: "Save as a new locked note" }).click();
  await expect(dialog(page).getByRole("status")).toContainText(`Saved as “${title} (unsaved copy`);
  await expect(banner(page)).toHaveCount(0);
  const copies = ((await (await request.get("/api/notes")).json()) as { id: string; title: string; locked: boolean }[]).filter((n) => n.title.startsWith(`${title} (`));
  expect(copies.map((n) => n.locked)).toEqual([true]);
  expect(((await (await request.get(`/api/notes/${copies[0]!.id}`)).json()) as { body: string }).body).toBe("start SECRETWORDS");
  expect(((await (await request.get(`/api/notes/${id}`)).json()) as { body: string }).body).toBe("start"); // the restored note is as restored
  await page.reload(); // nothing is held any more: no question, no message
  await expect(banner(page)).toHaveCount(0);
  expect(await inStorage(page)).toEqual([]);
});

test("restored: unsaved text of a locked board's sticky is read after the password and kept as a new locked board", async ({ page, request }) => {
  await lockOpen(request);
  const title = `Restored board ${uid()}`;
  const b = (await (await request.post("/api/boards", { data: { title } })).json()) as { id: string };
  await request.post(`/api/boards/${b.id}/changes`, { data: { upserts: [{ id: `r${uid()}`, kind: "sticky", x: 100, y: 100, w: 180, h: 140, z: 1, text: "start" }] } });
  expect((await request.post(`/api/boards/${b.id}/lock`)).ok()).toBe(true);
  const backup = await backUp(request);
  await lockOpen(request);
  await page.route(`**/api/boards/${b.id}/changes`, (r) => r.abort());
  await page.goto(`/#/boards/${b.id}`);
  await page.locator(".b-item.b-sticky").dblclick();
  await expect(page.getByLabel("Edit text")).toBeFocused();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" SECRETSTICKY");
  await restore(request, backup);
  await page.unroute(`**/api/boards/${b.id}/changes`);
  await expect(banner(page)).toBeVisible({ timeout: 20_000 });
  await expect(page.locator(".b-item")).toHaveCount(0, { timeout: 20_000 });
  expect(await inStorage(page)).toEqual([]);
  await readIt(page, /SECRETSTICKY/);
  await expect(dialog(page).getByLabel(`Unsaved text of ${title}`)).toHaveValue("start SECRETSTICKY");
  await dialog(page).getByRole("button", { name: "Save as a new locked board" }).click();
  await expect(dialog(page).getByRole("status")).toContainText("unsaved copy");
  const made = ((await (await request.get("/api/boards")).json()) as { id: string; title: string; locked: boolean }[]).find((x) => x.title === `${title} (unsaved copy)`)!;
  expect(made.locked).toBe(true);
  expect(((await (await request.get(`/api/boards/${made.id}`)).json()) as { items: { text: string }[] }).items.map((i) => i.text)).toEqual(["start SECRETSTICKY"]);
  expect(await inStorage(page)).toEqual([]);
});

test("restored: with no lock password in the restored data the held text is not shown, and it says what can be done", async ({ page, request }) => {
  await lockOpen(request);
  const { id } = (await (await request.post("/api/notes", { data: { title: `No lock ${uid()}`, body: "start", locked: true } })).json()) as { id: string };
  const backup = await backUp(request);
  await lockOpen(request);
  await page.route(`**/api/notes/${id}`, (r) => (r.request().method() === "PATCH" ? r.abort() : r.continue()));
  await page.goto(`/#/notes/${id}`);
  await page.locator(".ProseMirror p", { hasText: "start" }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" SECRETNOLOCK");
  await restore(request, backup);
  await page.unroute(`**/api/notes/${id}`);
  await expect(banner(page)).toBeVisible({ timeout: 20_000 });
  // as the app answers for data that never had a password (the shared server cannot lose its own)
  await page.route("**/api/lock", async (r) => (r.request().method() === "GET" ? r.fulfill({ json: { ...(await (await r.fetch()).json()), configured: false, unlocked: false } }) : r.continue()));
  await page.getByRole("button", { name: "Read it" }).click();
  await expect(dialog(page)).toContainText("has no lock password, so the text cannot be shown safely");
  await expect(dialog(page).getByLabel("Password")).toHaveCount(0);
  expect(await page.content()).not.toContain("SECRETNOLOCK");
  await expect(page.locator(".ProseMirror")).toHaveCount(0);
});

test("restored: to data in which the note or board was not locked yet: its held text still shows nowhere without the password", async ({ page, request }) => {
  await lockOpen(request);
  const { id } = (await (await request.post("/api/notes", { data: { title: `Was open ${uid()}`, body: "start" } })).json()) as { id: string };
  const b = (await (await request.post("/api/boards", { data: { title: `Was open board ${uid()}` } })).json()) as { id: string };
  await request.post(`/api/boards/${b.id}/changes`, { data: { upserts: [{ id: `w${uid()}`, kind: "sticky", x: 100, y: 100, w: 180, h: 140, z: 1, text: "start" }] } });
  const backup = await backUp(request);
  await lockOpen(request);
  expect((await request.post(`/api/notes/${id}/lock`)).ok()).toBe(true);
  expect((await request.post(`/api/boards/${b.id}/lock`)).ok()).toBe(true);
  await page.route(`**/api/notes/${id}`, (r) => (r.request().method() === "PATCH" ? r.abort() : r.continue()));
  await page.route(`**/api/boards/${b.id}/changes`, (r) => r.abort());
  await page.goto(`/#/boards/${b.id}`);
  await page.locator(".b-item.b-sticky").dblclick();
  await expect(page.getByLabel("Edit text")).toBeFocused();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" SECRETBOARD");
  await page.evaluate((id) => (location.hash = `#/notes/${id}`), id); // the board's edits wait in the page
  await page.locator(".ProseMirror p", { hasText: "start" }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" SECRETNOTE");
  await restore(request, backup);
  await expect(banner(page)).toBeVisible({ timeout: 20_000 }); // saves stay cut off until the page knows (the server's guard is another matter)
  await page.unroute(`**/api/notes/${id}`);
  await page.unroute(`**/api/boards/${b.id}/changes`);
  await page.waitForTimeout(10_000); // the note is read again meanwhile, and is not locked in this data
  expect(((await (await request.get(`/api/notes/${id}`)).json()) as { body: string }).body).toBe("start"); // nothing went into the restored data
  await expect(page.locator("body")).not.toContainText("SECRET");
  await page.evaluate((id) => (location.hash = `#/boards/${id}`), b.id);
  await page.waitForTimeout(3000);
  await expect(page.locator("body")).not.toContainText("SECRET");
  expect(await inStorage(page)).toEqual([]);
  await readIt(page, /SECRET/);
  await expect(dialog(page).getByRole("textbox", { name: /^Unsaved text of Was open/ })).toHaveCount(2);
  await expect(dialog(page).getByRole("textbox", { name: /^Unsaved text of Was open board/ })).toHaveValue("start SECRETBOARD");
});
