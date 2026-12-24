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
const banner = (page: Page) => page.getByText("This page still holds unsaved changes to a locked note or board");
const dialog = (page: Page) => page.getByRole("dialog", { name: "Unsaved locked changes" });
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

// ---- "Lock now" in a page from before a restore
const lockButton = (page: Page) => page.getByRole("button", { name: /Lock now/ });
const isOpen = async (request: APIRequestContext) => ((await (await request.get("/api/lock")).json()) as { unlocked: boolean }).unlocked;
async function lockedNote(request: APIRequestContext) {
  await lockOpen(request);
  const { id } = (await (await request.post("/api/notes", { data: { title: `Open words ${uid()}`, body: "SECRETBODY", locked: true } })).json()) as { id: string };
  return id;
}
/** A page that showed a locked note, then a restore, then the lock opened again: the old page shows the words. */
async function oldPage(page: Page, request: APIRequestContext, id: string, backup: string) {
  await page.goto(`/#/notes/${id}`);
  await expect(page.locator(".ProseMirror")).toContainText("SECRETBODY");
  await restore(request, backup);
  await expect(page.getByText("Data was restored")).toBeVisible({ timeout: 20_000 });
  await page.getByRole("region", { name: "Locked note" }).getByRole("button", { name: "Unlock" }).click();
  await page.getByRole("dialog").getByLabel("Password").fill(PASSWORD);
  await page.getByRole("dialog").getByRole("button", { name: "Unlock" }).click();
  await expect(page.locator(".ProseMirror")).toContainText("SECRETBODY", { timeout: 20_000 });
  await expect(lockButton(page)).toBeVisible({ timeout: 20_000 });
}

test("restored: Lock now in the old page locks, and the words go", async ({ page, request }) => {
  const id = await lockedNote(request);
  await oldPage(page, request, id, await backUp(request));
  await lockButton(page).click();
  await expect(page.locator("body")).not.toContainText("SECRETBODY");
  await expect.poll(() => isOpen(request)).toBe(false);
  await expect(page.getByText("Locked notes and boards need the password again.")).toBeVisible();
});

test("restored: Lock now in a second old window takes the words off the first", async ({ page, context, request }) => {
  const id = await lockedNote(request);
  const backup = await backUp(request);
  const second = await context.newPage();
  await second.goto("/#/notes");
  await oldPage(page, request, id, backup);
  await expect(lockButton(second)).toBeVisible({ timeout: 20_000 });
  await lockButton(second).click();
  await expect.poll(() => isOpen(request)).toBe(false);
  await expect(page.locator(".ProseMirror")).toHaveCount(0, { timeout: 10_000 });
});

for (const [how, fail] of [
  ["that does not answer", (page: Page) => page.route("**/api/**", (r) => r.abort())],
  ["that answers only the lock with an error", (page: Page) => page.route("**/api/lock/lock", (r) => r.fulfill({ status: 500, json: { detail: "synthetic failure" } }))],
] as const)
  test(`Lock now with a server ${how}: what was readable is hidden at once, and it is said`, async ({ page, request }) => {
    const id = await lockedNote(request);
    await page.goto(`/#/notes/${id}`);
    await expect(page.locator(".ProseMirror")).toContainText("SECRETBODY");
    await fail(page);
    await lockButton(page).click();
    const cover = page.getByRole("alertdialog", { name: "Lock" });
    await expect(cover).toContainText("Could not lock");
    // hidden: whatever is still in the page lies under the cover
    await expect(page.getByText("SECRETBODY").first().click({ trial: true, timeout: 1000 })).rejects.toThrow();
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await cover.getByRole("button", { name: "Try again" }).click();
    await expect(cover).toHaveCount(0);
    await expect.poll(() => isOpen(request)).toBe(false);
    await expect(page.locator("body")).not.toContainText("SECRETBODY");
  });

test("restored: closing the Read it dialog closes the lock it opened", async ({ page, request }) => {
  const id = await lockedNote(request);
  const backup = await backUp(request);
  await lockOpen(request);
  await page.route(`**/api/notes/${id}`, (r) => (r.request().method() === "PATCH" ? r.abort() : r.continue()));
  await page.goto(`/#/notes/${id}`);
  await page.locator(".ProseMirror p", { hasText: "SECRETBODY" }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" more");
  await restore(request, backup);
  await page.unroute(`**/api/notes/${id}`);
  await expect(banner(page)).toBeVisible({ timeout: 20_000 });
  await readIt(page, /SECRET/);
  await expect(dialog(page).getByRole("textbox", { name: /^Unsaved text/ })).toBeVisible();
  expect(await isOpen(request)).toBe(true);
  await page.keyboard.press("Escape");
  await expect.poll(() => isOpen(request)).toBe(false);
});

// ---- the copy of a board keeps everything the page holds
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
type Item = { id: string; kind: string; text: string; x: number; style: { notes?: string } };
const at = (kind: string, x: number, more: object = {}) => ({ id: `${kind}${uid()}`, kind, x, y: 120, w: 160, h: 120, z: 1, text: "", ...more });
async function drawStroke(page: Page) {
  await page.getByRole("button", { name: "Pen (draw freehand) (P)" }).click();
  await page.mouse.move(500, 500);
  await page.mouse.down();
  await page.mouse.move(620, 540, { steps: 8 });
  await page.mouse.up();
}
async function lockedBoard(request: APIRequestContext, items: object[]) {
  await lockOpen(request);
  const title = `Held board ${uid()}`;
  const b = (await (await request.post("/api/boards", { data: { title, locked: true } })).json()) as { id: string };
  if (items.length) expect(await (await request.post(`/api/boards/${b.id}/changes`, { data: { upserts: items } })).json()).toMatchObject({ rejected: [] });
  return { id: b.id, title };
}
const copiesOf = async (request: APIRequestContext, title: string) =>
  ((await (await request.get("/api/boards")).json()) as { id: string; title: string; locked: boolean }[]).filter((x) => x.title.startsWith(`${title} (`));

test("restored: a locked board's copy keeps strokes, pictures and speaker notes, says what it cannot, and a cut leaves one board", async ({ page, request }) => {
  const { id, title } = await lockedBoard(request, []);
  const picture = (await (await request.post(`/api/boards/${id}/images`, { data: PNG, headers: { "Content-Type": "image/png" } })).json()) as { name: string };
  const upserts = [at("image", 80, { text: picture.name }), at("frame", 320, { text: "Slide", style: { notes: "SECRETNOTES" } }), at("sticky", 560, { text: "to be removed" })];
  expect(await (await request.post(`/api/boards/${id}/changes`, { data: { upserts } })).json()).toMatchObject({ rejected: [] });
  const backup = await backUp(request);
  await lockOpen(request);
  await page.route(`**/api/boards/${id}/changes`, (r) => r.abort());
  await page.goto(`/#/boards/${id}`);
  await page.locator(".b-item.b-sticky").click();
  await page.keyboard.press("Delete");
  await page.locator(".b-item.b-image").click();
  await page.keyboard.press("Shift+ArrowDown");
  await page.locator(".b-frame").click({ position: { x: 8, y: 8 } });
  await page.keyboard.press("Shift+ArrowDown");
  await drawStroke(page);
  await restore(request, backup);
  await page.unroute(`**/api/boards/${id}/changes`);
  await expect(banner(page)).toBeVisible({ timeout: 20_000 });
  await readIt(page, /SECRET/);
  const held = dialog(page).getByRole("region", { name: title });
  await expect(held).toContainText("1 pen stroke");
  await expect(held).toContainText("1 picture");
  await expect(held).toContainText("1 removal cannot be carried");
  // the connection is cut after the board was made: the next try goes on with the same one
  let cut = true;
  await page.route(/\/api\/boards\/[^/]+\/changes/, (r) => (cut ? ((cut = false), r.abort()) : r.continue()));
  await held.getByRole("button", { name: "Save as a new locked board" }).click();
  await expect(dialog(page).getByRole("alert")).toBeVisible();
  await held.getByRole("button", { name: "Save as a new locked board" }).click();
  await expect(dialog(page).getByRole("status")).toContainText("unsaved copy");
  await expect(dialog(page).getByRole("status")).toContainText("1 removal");
  await expect(banner(page)).toHaveCount(0); // the removals were named: nothing is left to make a second board of
  const copies = await copiesOf(request, title);
  expect(copies.map((c) => c.locked)).toEqual([true]);
  await lockOpen(request);
  const items = ((await (await request.get(`/api/boards/${copies[0]!.id}`)).json()) as { items: Item[] }).items;
  expect(items.map((i) => i.kind).sort()).toEqual(["drawing", "frame", "image"]);
  expect(items.find((i) => i.kind === "frame")!.style.notes).toBe("SECRETNOTES");
});

test("restored: only a pen stroke unsaved on a locked board: it is said, and the copy has it", async ({ page, request }) => {
  const { id, title } = await lockedBoard(request, []);
  const backup = await backUp(request);
  await lockOpen(request);
  await page.route(`**/api/boards/${id}/changes`, (r) => r.abort());
  await page.goto(`/#/boards/${id}`);
  await drawStroke(page);
  await expect(page.locator(".b-item.b-drawing")).toHaveCount(1);
  await restore(request, backup);
  await page.unroute(`**/api/boards/${id}/changes`);
  await expect(banner(page)).toBeVisible({ timeout: 20_000 });
  await readIt(page, /SECRET/);
  await dialog(page).getByRole("button", { name: "Save as a new locked board" }).click();
  await expect(dialog(page).getByRole("status")).toContainText("unsaved copy");
  await expect(banner(page)).toHaveCount(0);
  const copies = await copiesOf(request, title);
  await lockOpen(request);
  const items = ((await (await request.get(`/api/boards/${copies[0]!.id}`)).json()) as { items: Item[] }).items;
  expect(items.map((i) => i.kind)).toEqual(["drawing"]);
});
