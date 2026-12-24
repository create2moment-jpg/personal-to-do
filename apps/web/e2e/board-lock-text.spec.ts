import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// Unsaved text on a locked board is never written to browser storage, so it lives in this page only. It must survive everything
// short of closing the page (and closing the page asks first).
test.use({ serviceWorkers: "block" });

const PASSWORD = "office secret 42"; // the same as lock.spec.ts
const sticky = (id: string, text: string, extra: object = {}) => ({ id, kind: "sticky", x: 100, y: 100, w: 180, h: 140, text, color: "yellow", ...extra });
const canvas = (page: Page) => page.getByRole("application", { name: "Board canvas" });
const gone = (page: Page) => page.getByRole("alert", { name: "Board deleted" });
const panel = (page: Page) => page.getByRole("region", { name: "Locked board" });
const texts = async (request: APIRequestContext, id: string) => JSON.stringify(((await (await request.get(`/api/boards/${id}`)).json()).items ?? []).map((i: { text: string }) => i.text));
const closeLock = (request: APIRequestContext) => request.post("/api/lock/lock");

async function unlock(request: APIRequestContext) {
  const s = (await (await request.get("/api/lock")).json()) as { configured: boolean };
  await request.post(s.configured ? "/api/lock/unlock" : "/api/lock/setup", { data: { password: PASSWORD } });
}
async function make(request: APIRequestContext, name: string, locked = true) {
  const title = `${name} ${Date.now().toString(36)}`;
  const b = (await (await request.post("/api/boards", { data: { title } })).json()) as { id: string };
  await request.post(`/api/boards/${b.id}/changes`, { data: { upserts: [sticky("a", "first")] } });
  await unlock(request);
  if (locked) expect((await request.post(`/api/boards/${b.id}/lock`)).status()).toBe(200);
  return { id: b.id, title };
}
async function open(page: Page, id: string) {
  await page.goto(`/#/boards/${id}`);
  await expect(page.locator('[data-item="a"]')).toBeVisible();
}
/** Type into the sticky; the text box stays open. */
async function type(page: Page, text: string) {
  await page.locator('[data-item="a"]').dblclick();
  await page.getByLabel("Edit text").fill(text);
}
async function away(page: Page) {
  const c = (await canvas(page).boundingBox())!;
  await page.mouse.click(c.x + c.width - 60, c.y + c.height - 60);
}
/** Answer the unlock dialog, opened from the panel if it is not open. */
async function unlockHere(page: Page) {
  const dialog = page.getByRole("dialog", { name: "Unlock" });
  if (!(await dialog.isVisible())) await panel(page).getByRole("button", { name: "Unlock" }).click();
  await dialog.getByLabel(/^Password/).fill(PASSWORD);
  await dialog.getByRole("button", { name: /Unlock/ }).click();
  await expect(dialog).toBeHidden();
}
async function failSaves(page: Page, id: string) {
  const state = { on: true };
  await page.route(`**/api/boards/${id}/changes`, (r) => (state.on ? r.fulfill({ status: 500, body: "{}" }) : r.continue()));
  return state;
}
const inStorage = (page: Page, text: string) =>
  page.evaluate((t) => [localStorage, sessionStorage].some((s) => Object.keys(s).some((k) => (s.getItem(k) ?? "").includes(t))), text);
/** Does closing or reloading this page ask first? (the reload is refused, so the page stays) */
async function asksOnClose(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const e = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(e);
    return e.defaultPrevented;
  });
}

test.beforeEach(({ page }) => page.on("dialog", (d) => void d.dismiss().catch(() => undefined)));
test.afterEach(async ({ request }) => void (await closeLock(request)));

test("the lock closes while a text box is open: the text comes back after unlocking", async ({ page, request }) => {
  const { id } = await make(request, "Typing");
  await open(page, id);
  await type(page, "SECRET half typed");
  await closeLock(request);
  await expect(panel(page)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/could not be saved before the lock closed/)).toHaveCount(0);
  expect(await inStorage(page, "SECRET")).toBe(false);
  expect(await asksOnClose(page)).toBe(true);
  await unlockHere(page);
  await expect.poll(() => texts(request, id), { timeout: 15_000 }).toContain("SECRET half typed");
  await expect(page.locator('[data-item="a"]')).toContainText("SECRET half typed");
  await expect.poll(() => asksOnClose(page)).toBe(false);
});

/** Holds the `nth` read of the board from now on: it is read at once, and answered only after a save has been. */
async function answerReadAfterSave(page: Page, id: string, nth: number) {
  const state = { reads: 0, late: false };
  let saved = () => undefined as void;
  const afterSave = new Promise<void>((done) => (saved = done));
  page.on("response", (r) => void (r.url().endsWith(`/api/boards/${id}/changes`) && r.ok() && setTimeout(saved, 300)));
  await page.route(`**/api/boards/${id}`, async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const mine = ++state.reads;
    const res = await route.fetch();
    if (mine === nth) await afterSave;
    await route.fulfill({ response: res });
    if (mine === nth) state.late = true;
  });
  return state;
}

test("a read of the board that answers after the kept text was saved does not bring the old text back", async ({ page, request }) => {
  const { id } = await make(request, "Late answer");
  await open(page, id);
  await type(page, "SECRET half typed");
  await closeLock(request);
  await expect(panel(page)).toBeVisible({ timeout: 15_000 });
  // unlocking from the panel reads the board twice: the second answer is from before the save the first one starts
  const read = await answerReadAfterSave(page, id, 2);
  await unlockHere(page);
  await expect.poll(() => read.late, { timeout: 15_000 }).toBe(true);
  await page.waitForTimeout(500);
  // at once: the look for changes would put it right some seconds later
  expect(await page.locator('[data-item="a"]').innerText()).toContain("SECRET half typed");
  expect(await texts(request, id)).toContain("SECRET half typed");
});

test("the same for a look for changes that a save overtakes", async ({ page, request }) => {
  const { id } = await make(request, "Overtaken", false);
  await open(page, id);
  const read = await answerReadAfterSave(page, id, 1);
  await request.post(`/api/boards/${id}/changes`, { data: { upserts: [sticky("b", "from elsewhere", { x: 400 })] } });
  await page.evaluate(() => window.dispatchEvent(new Event("focus"))); // looks now, not in some seconds
  await expect.poll(() => read.reads).toBe(1);
  await type(page, "typed meanwhile");
  await away(page);
  await expect.poll(() => read.late, { timeout: 15_000 }).toBe(true);
  await page.waitForTimeout(500);
  expect(await page.locator('[data-item="a"]').innerText()).toContain("typed meanwhile");
  await expect(page.locator('[data-item="b"]')).toContainText("from elsewhere");
});

test("the view stays where it was moved to while a new card is read again", async ({ page, request }) => {
  const { id } = await make(request, "Card view", false);
  await open(page, id);
  await page.waitForTimeout(1500); // the first view is saved
  let answer = () => undefined as void;
  const held = new Promise<void>((done) => (answer = done));
  let asked = false;
  await page.route(`**/api/boards/${id}`, async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const res = await route.fetch();
    asked = true;
    await held;
    await route.fulfill({ response: res });
  });
  await page.getByRole("button", { name: "Insert", exact: true }).click();
  await page.getByRole("menuitem", { name: "Card" }).click();
  await page.getByRole("dialog", { name: "Add a card" }).locator("button").first().click();
  await expect.poll(() => asked).toBe(true);
  const c = (await canvas(page).boundingBox())!;
  await page.mouse.move(c.x + c.width / 2, c.y + c.height - 80);
  await page.mouse.wheel(0, 240);
  const top = async () => Math.round((await page.locator('[data-item="a"]').boundingBox())!.y);
  await page.waitForTimeout(300);
  const moved = await top();
  answer();
  await page.waitForTimeout(800);
  expect(await top()).toBe(moved);
});

test("a second refused save leaves the unlock dialog alone while the password is typed", async ({ page, request }) => {
  const { id } = await make(request, "Asked twice");
  await open(page, id);
  await type(page, "SECRET asked twice");
  await closeLock(request);
  await away(page); // the save is refused: the locked screen takes the board's place, and the password is asked for from there
  await panel(page).getByRole("button", { name: "Unlock" }).click();
  const field = page.getByRole("dialog", { name: "Unlock" }).getByLabel("Password");
  await expect(field).toBeFocused({ timeout: 15_000 });
  await page.keyboard.type(PASSWORD.slice(0, 6));
  // what lib/api.ts does for every refused request; each one looks at the lock before it asks
  const looked = page.waitForResponse((r) => r.url().endsWith("/api/lock"));
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("ppos-unlock-ask", { detail: "" })));
  await looked;
  await page.waitForTimeout(300);
  await expect(field).toBeFocused();
  await page.keyboard.type(PASSWORD.slice(6));
  await expect(field).toHaveValue(PASSWORD);
  await page.keyboard.press("Enter");
  await expect(field).toBeHidden();
  await expect.poll(() => texts(request, id), { timeout: 15_000 }).toContain("SECRET asked twice");
});

test("the lock closes before the save: the text comes back after unlocking", async ({ page, request }) => {
  const { id } = await make(request, "Before save");
  await open(page, id);
  await type(page, "SECRET not saved");
  await closeLock(request);
  await away(page);
  await expect(panel(page)).toBeVisible({ timeout: 15_000 });
  await unlockHere(page);
  await expect.poll(() => texts(request, id), { timeout: 15_000 }).toContain("SECRET not saved");
  expect(await inStorage(page, "SECRET")).toBe(false);
});

test("the lock closes, another view is opened and the lock is opened elsewhere: the text is saved", async ({ page, request }) => {
  const { id, title } = await make(request, "Other view");
  await open(page, id);
  await type(page, "SECRET other view");
  await closeLock(request);
  await page.evaluate(() => (location.hash = "#/notes"));
  // the password box does not open by itself (B-172): it is said that the text waits
  await expect(page.locator("[data-sonner-toast]", { hasText: title })).toContainText("only in this page", { timeout: 10_000 });
  await expect(page.getByRole("dialog", { name: "Unlock" })).toHaveCount(0);
  expect(await asksOnClose(page)).toBe(true);
  await unlock(request);
  await expect.poll(() => texts(request, id), { timeout: 15_000 }).toContain("SECRET other view");
  await expect.poll(() => asksOnClose(page)).toBe(false);
});

test("left from the locked panel: the text waits, says so, and is saved when the board is opened again", async ({ page, request }) => {
  const { id, title } = await make(request, "Panel");
  await open(page, id);
  await type(page, "SECRET from the panel");
  await closeLock(request);
  await expect(panel(page)).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(800);
  await expect(page.getByRole("dialog", { name: "Unlock" })).toHaveCount(0); // the refused save asks for nothing (B-172)
  await panel(page).getByRole("button", { name: "All boards" }).click();
  const note = page.locator("[data-sonner-toast]", { hasText: title });
  await expect(note).toContainText("only in this page", { timeout: 10_000 });
  expect(await asksOnClose(page)).toBe(true);
  await unlock(request);
  await note.getByRole("button", { name: "Open board" }).click();
  await expect.poll(() => texts(request, id), { timeout: 15_000 }).toContain("SECRET from the panel");
  await expect(note).toHaveCount(0);
});

for (const how of ["address", "sidebar", "All boards"] as const)
  test(`the server is failing and the board is left (${how}): closing the page asks, and the text is saved later`, async ({ page, request }) => {
    const { id } = await make(request, "Failing");
    const saves = await failSaves(page, id);
    await open(page, id);
    await type(page, "SECRET failing");
    await away(page);
    await expect(page.getByText("Board not saved")).toBeVisible();
    await expect(page.getByText(/kept in this browser/)).toHaveCount(0); // not true for a locked board
    if (how === "address") await page.evaluate(() => (location.hash = "#/notes"));
    else if (how === "sidebar") await page.getByRole("navigation").getByText("Notes", { exact: true }).first().click();
    else await page.getByRole("button", { name: "All boards" }).click();
    await expect(canvas(page)).toHaveCount(0);
    expect(await asksOnClose(page)).toBe(true);
    expect(await inStorage(page, "SECRET")).toBe(false);
    // open it again while saves still fail: what was typed is on the screen
    await open(page, id);
    await expect(page.locator('[data-item="a"]')).toContainText("SECRET failing");
    await page.evaluate(() => (location.hash = "#/notes"));
    saves.on = false;
    await expect.poll(() => texts(request, id), { timeout: 20_000 }).toContain("SECRET failing");
    await expect.poll(() => asksOnClose(page), { timeout: 10_000 }).toBe(false);
  });

test("the board is deleted elsewhere, left by the address and restored: the text is saved when it is opened", async ({ page, request }) => {
  const { id } = await make(request, "Deleted");
  await open(page, id);
  await request.delete(`/api/boards/${id}`);
  await type(page, "SECRET deleted");
  await away(page);
  await expect(gone(page)).toBeVisible({ timeout: 15_000 });
  await page.evaluate(() => (location.hash = "#/notes"));
  await expect(gone(page)).toHaveCount(0);
  expect(await asksOnClose(page)).toBe(true);
  // still deleted: the screen offers it again, and it knows what was typed
  await page.goto(`/#/boards/${id}`);
  await expect(gone(page)).toBeVisible();
  await expect(gone(page).getByRole("button", { name: "Restore as a new board" })).toBeVisible();
  await page.evaluate(() => (location.hash = "#/notes"));
  await expect(gone(page)).toHaveCount(0);
  expect((await request.post(`/api/boards/trash/${id}/restore`)).status()).toBe(200);
  await open(page, id);
  await expect.poll(() => texts(request, id), { timeout: 15_000 }).toContain("SECRET deleted");
});

test("the kept text can be discarded", async ({ page, request }) => {
  test.setTimeout(90_000);
  const { id, title } = await make(request, "Discard");
  await failSaves(page, id);
  await open(page, id);
  await type(page, "SECRET unwanted");
  await page.evaluate(() => (location.hash = "#/notes"));
  const note = page.locator("[data-sonner-toast]", { hasText: title });
  await note.getByRole("button", { name: "Discard" }).click({ timeout: 10_000 });
  // it says what was thrown away, and Undo brings it back
  const thrown = page.locator("[data-sonner-toast]", { hasText: "Discarded" });
  await expect(thrown).toContainText("SECRET unwanted");
  await thrown.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(() => asksOnClose(page)).toBe(true);
  // with the lock closed the text is not shown
  await closeLock(request);
  await page.locator("[data-sonner-toast]", { hasText: "Not saved yet" }).getByRole("button", { name: "Discard" }).click({ timeout: 10_000 });
  await expect(page.locator("[data-sonner-toast]", { hasText: "the lock is closed" })).toBeVisible();
  await expect(page.getByText("SECRET unwanted")).toHaveCount(0);
  await expect.poll(() => asksOnClose(page), { timeout: 25_000 }).toBe(false); // once the Undo is over
  // locked once more in another window: what was discarded is not offered again
  await page.evaluate((b) => new Promise<void>((done) => {
    const f = document.createElement("iframe"); // another context: a channel does not hear itself
    document.body.append(f);
    new (f.contentWindow as unknown as typeof globalThis).BroadcastChannel("ppos-lock").postMessage({ type: "item-locked", kind: "board", id: b });
    setTimeout(done, 2500);
  }), id);
  expect(await asksOnClose(page)).toBe(false);
  await expect(page.locator("[data-sonner-toast]", { hasText: "Not saved yet" })).toHaveCount(0);
  await unlock(request);
  await open(page, id);
  await expect(page.locator('[data-item="a"]')).toContainText("first");
});

test("adding a card while saves fail does not drop what was typed on a locked board", async ({ page, request }) => {
  const { id } = await make(request, "Card");
  const saves = await failSaves(page, id);
  await open(page, id);
  await type(page, "SECRET before a card");
  await away(page);
  await expect(page.getByText("Board not saved")).toBeVisible();
  await page.getByRole("button", { name: "Insert", exact: true }).click();
  await page.getByRole("menuitem", { name: "Card" }).click();
  await page.getByRole("dialog", { name: "Add a card" }).locator("button").first().click();
  await page.waitForTimeout(1500);
  await expect(page.locator('[data-item="a"]')).toContainText("SECRET before a card");
  saves.on = false;
  await expect.poll(() => texts(request, id), { timeout: 20_000 }).toContain("SECRET before a card");
});

test("a board deleted for good can be restored as a new one after the lock closed twice", async ({ page, request }) => {
  test.setTimeout(90_000);
  const { id, title } = await make(request, "Twice");
  await open(page, id);
  await request.delete(`/api/boards/${id}`);
  await type(page, "SECRET twice");
  await away(page);
  await expect(gone(page)).toBeVisible({ timeout: 15_000 });
  const t = ((await (await request.get("/api/boards/trash")).json()) as { id: string; deleted_at: string }[]).find((b) => b.id === id)!;
  await request.post("/api/boards/trash/purge", { data: { boards: [{ id, deleted_at: t.deleted_at }] } });
  await expect(page.getByText(/deleted for good/)).toBeVisible({ timeout: 15_000 });
  for (let i = 0; i < 2; i++) {
    await closeLock(request);
    await page.waitForTimeout(6500); // the page asks for the lock's state every 5 seconds
    await unlock(request);
    await page.waitForTimeout(6500);
  }
  await page.getByRole("button", { name: "Restore as a new board" }).click();
  const made = async () => ((await (await request.get("/api/boards")).json()) as { id: string; title: string; locked: boolean }[]).find((b) => b.title === `${title} (restored)`);
  await expect.poll(async () => (await made())?.locked, { timeout: 15_000 }).toBe(true);
  await expect.poll(async () => texts(request, (await made())!.id), { timeout: 15_000 }).toContain("SECRET twice");
  await expect.poll(() => asksOnClose(page)).toBe(false); // it is saved now: nothing is waiting any more
});

test("locking is refused while kept text waits, and Restore / Discard is shown again", async ({ page, request }) => {
  const { id } = await make(request, "Refuse", false);
  await page.goto("/#/boards");
  await page.evaluate((key) => localStorage.setItem(key, JSON.stringify([{ at: 1, item: { id: "g", kind: "sticky", x: 500, y: 100, w: 180, h: 140, text: "kept words", color: "yellow", style: {} } }])), `ppos-board-gone:${id}`);
  await open(page, id);
  const discard = page.getByRole("button", { name: "Discard", exact: true });
  await expect(discard).toBeVisible();
  await page.getByRole("button", { name: "Lock", exact: true }).click();
  await expect(page.getByText("Restore or discard the kept text first")).toBeVisible();
  await page.waitForTimeout(1500);
  await expect(discard).toBeVisible();
  await discard.click();
  await page.waitForTimeout(500);
  await page.getByRole("button", { name: "Lock", exact: true }).click();
  await expect(page.getByText("Board locked")).toBeVisible();
});

// ---- the board is locked in ANOTHER window: this one must stop keeping readable copies at once
async function lockInOtherWindow(page: Page, id: string) {
  const other = await page.context().newPage();
  await open(other, id);
  await other.getByRole("button", { name: "Lock", exact: true }).click();
  await expect(other.getByRole("button", { name: "Remove lock" })).toBeVisible();
  return other;
}

test("locked in another window while this one has unsaved text: no readable copy stays, and the text is saved", async ({ page, request }) => {
  const { id } = await make(request, "Two windows", false);
  const failing = await failSaves(page, id);
  await open(page, id);
  await type(page, "SECRET second window");
  await away(page);
  await expect.poll(() => inStorage(page, "SECRET")).toBe(true); // not locked yet: the browser keeps a copy
  await expect(page.getByText(/kept in this browser/)).toBeVisible();
  await lockInOtherWindow(page, id);
  await expect.poll(() => inStorage(page, "SECRET"), { timeout: 3000 }).toBe(false);
  await expect(page.getByRole("button", { name: "Remove lock" })).toBeVisible();
  await expect(page.getByText(/kept in this browser/)).toHaveCount(0); // no longer true
  // typing on keeps it that way
  await page.bringToFront();
  await type(page, "SECRET second window, more");
  await away(page);
  await page.waitForTimeout(700);
  expect(await inStorage(page, "SECRET")).toBe(false);
  expect(await asksOnClose(page)).toBe(true);
  failing.on = false;
  await expect.poll(() => texts(request, id), { timeout: 20_000 }).toContain("SECRET second window, more");
});

test("locked in another window after this one left the board with unsaved text: the text waits in the page", async ({ page, request }) => {
  const { id } = await make(request, "Two windows left", false);
  const failing = await failSaves(page, id);
  await open(page, id);
  await type(page, "SECRET left behind");
  await away(page);
  await page.evaluate(() => (location.hash = "#/today"));
  await expect.poll(() => inStorage(page, "SECRET")).toBe(true);
  await lockInOtherWindow(page, id);
  await expect.poll(() => inStorage(page, "SECRET"), { timeout: 3000 }).toBe(false);
  await expect(page.getByText(/Not saved yet/)).toBeVisible({ timeout: 10_000 });
  await page.waitForTimeout(7000); // a failing retry must not write it again
  expect(await inStorage(page, "SECRET")).toBe(false);
  failing.on = false;
  await expect.poll(() => texts(request, id), { timeout: 20_000 }).toContain("SECRET left behind");
});

test("locked in another window, a copy left from before a reload: it is saved when the board is opened, not kept readable", async ({ page, request }) => {
  const { id } = await make(request, "Two windows reload", false);
  const second = await make(request, "Something else", false);
  const failing = await failSaves(page, id);
  await open(page, id);
  await type(page, "SECRET before reload");
  await away(page);
  await expect.poll(() => inStorage(page, "SECRET")).toBe(true);
  page.removeAllListeners("dialog");
  page.on("dialog", (d) => void d.accept().catch(() => undefined)); // yes, leave: the browser has the copy
  await page.goto("about:blank");
  await open(page, second.id); // this tab is alive again, with the copy of a board it does not show
  expect(await inStorage(page, "SECRET")).toBe(true);
  await lockInOtherWindow(page, id);
  await expect.poll(() => inStorage(page, "SECRET"), { timeout: 3000 }).toBe(false);
  failing.on = false;
  await page.getByRole("button", { name: "Open board" }).click();
  await expect.poll(() => texts(request, id), { timeout: 20_000 }).toContain("SECRET before reload");
});

test("text of a closed tab, and the board is locked elsewhere: it says that the text is readable, and opening the board saves it", async ({ page, request }) => {
  const { id, title } = await make(request, "Closed tab", false);
  await failSaves(page, id);
  await open(page, id);
  await type(page, "SECRET closed tab");
  await away(page);
  await expect.poll(() => inStorage(page, "SECRET")).toBe(true);
  const other = await page.context().newPage();
  await other.goto("/#/today");
  await page.close({ runBeforeUnload: false });
  expect((await request.post(`/api/boards/${id}/lock`)).status()).toBe(200); // on another device: no window here is told
  await other.waitForTimeout(500);
  await other.evaluate(() => window.dispatchEvent(new Event("focus")));
  const warning = other.locator("[data-sonner-toast]", { hasText: title });
  await expect(warning).toContainText("still readable here", { timeout: 10_000 });
  expect(await inStorage(other, "SECRET")).toBe(true); // it may be the only copy: never removed unsaved
  await warning.getByRole("button", { name: "Open board" }).click();
  await expect.poll(() => texts(request, id), { timeout: 20_000 }).toContain("SECRET closed tab");
  await expect.poll(() => inStorage(other, "SECRET")).toBe(false);
  await expect(warning).toHaveCount(0);
});

/** A copy that a closed tab left in this browser. */
const orphan = (page: Page, id: string, text: string) =>
  page.evaluate(([key, t]) => localStorage.setItem(key!, JSON.stringify({ v: 2, at: 1, up: [{ item: { id: "o", kind: "sticky", x: 500, y: 100, w: 180, h: 140, z: 1, text: t, color: "yellow", style: {}, ref_type: null, ref_id: null, from_id: null, to_id: null }, base: null }], del: [] })), [`ppos-board-outbox:${id}:closedtab`, text]);

test("the lock closes while a Discard can be undone: the text goes, the Undo stays, and closing the page asks", async ({ page, request }) => {
  const { id, title } = await make(request, "Undo locked");
  const failing = await failSaves(page, id);
  await open(page, id);
  await type(page, "SECRET second thoughts");
  await page.evaluate(() => (location.hash = "#/notes"));
  await page.locator("[data-sonner-toast]", { hasText: "Not saved yet" }).getByRole("button", { name: "Discard" }).click({ timeout: 10_000 });
  const thrown = page.locator("[data-sonner-toast]", { hasText: `to “${title}”` });
  await expect(thrown).toContainText("SECRET second thoughts");
  await closeLock(request);
  await expect(thrown).toContainText("the lock is closed", { timeout: 8000 });
  await expect(page.getByText("SECRET second thoughts")).toHaveCount(0);
  expect(await asksOnClose(page)).toBe(true);
  await thrown.getByRole("button", { name: "Undo", exact: true }).click();
  await page.locator("[data-sonner-toast]", { hasText: "Not saved yet" }).getByRole("button", { name: "Open board" }).click({ timeout: 10_000 });
  failing.on = false;
  await unlockHere(page);
  await expect.poll(() => texts(request, id), { timeout: 20_000 }).toContain("SECRET second thoughts");
});

test("Discard leaves a closed tab's copy that is newer than what was taken over; one message per board", async ({ page, request }) => {
  const { id, title } = await make(request, "Newer copy", false);
  await page.goto("/#/boards");
  await orphan(page, id, "SECRET taken over");
  const failing = await failSaves(page, id);
  await open(page, id);
  await expect(page.getByText("SECRET taken over")).toBeVisible();
  expect((await request.post(`/api/boards/${id}/lock`)).status()).toBe(200);
  const other = await page.context().newPage();
  await other.goto("/#/today");
  await other.evaluate((b) => new BroadcastChannel("ppos-lock").postMessage({ type: "item-locked", kind: "board", id: b }), id);
  await page.bringToFront();
  await page.evaluate(() => (location.hash = "#/notes"));
  const held = page.locator("[data-sonner-toast]", { hasText: "Not saved yet" });
  await expect(held).toContainText("still readable", { timeout: 10_000 });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.waitForTimeout(3500);
  await expect(page.locator("[data-sonner-toast]", { hasText: title })).toHaveCount(1);
  await orphan(page, id, "SECRET written since");
  await held.getByRole("button", { name: "Discard" }).click();
  await expect(page.locator("[data-sonner-toast]", { hasText: "Discarded" })).toBeVisible();
  expect(await inStorage(page, "SECRET written since")).toBe(true);
  failing.on = false;
  await open(page, id);
  await expect.poll(() => texts(request, id), { timeout: 20_000 }).toContain("SECRET written since");
  await expect.poll(() => inStorage(page, "SECRET")).toBe(false);
});

/** Lets the page's questions about the lock wait: each is asked at once, and its answer comes when `release` is called. */
async function lateStatus(page: Page) {
  const late = { on: true, waiting: 0, release: () => {} };
  const gate = new Promise<void>((ok) => (late.release = () => ((late.on = false), ok())));
  await page.route(/\/api\/lock$/, async (r) => {
    if (!late.on || r.request().method() !== "GET") return r.continue();
    const answer = await r.fetch();
    late.waiting++;
    await gate;
    await r.fulfill({ response: answer });
  });
  return late;
}

test("an answer about the lock from before the unlock, arriving after it, does not lock the board again", async ({ page, request }) => {
  const { id } = await make(request, "Late answer");
  await open(page, id);
  await closeLock(request);
  await expect(panel(page)).toBeVisible({ timeout: 15_000 });
  await panel(page).getByRole("button", { name: "Unlock" }).click();
  await expect(page.getByRole("dialog", { name: "Unlock" })).toBeVisible();
  const late = await lateStatus(page);
  await expect.poll(() => late.waiting, { timeout: 20_000 }).toBeGreaterThan(0); // "closed", on its way
  await unlockHere(page);
  await expect(page.locator('[data-item="a"]')).toBeVisible();
  late.release();
  await page.waitForTimeout(1500);
  await expect(page.locator('[data-item="a"]')).toBeVisible();
  await expect(panel(page)).toHaveCount(0);
  // closed for real: that still counts
  await closeLock(request);
  await expect(panel(page)).toBeVisible({ timeout: 15_000 });
});

test("a board that could be read is not locked by what was known about the lock before", async ({ page, request }) => {
  const { id } = await make(request, "Known before");
  await closeLock(request);
  await page.goto("/#/notes");
  await expect(page.locator(".lock-indicator")).toHaveCount(0);
  const late = await lateStatus(page); // no newer answer for a while
  await expect.poll(() => late.waiting, { timeout: 25_000 }).toBeGreaterThan(0);
  await unlock(request); // elsewhere: this page is not told
  await page.evaluate((b) => (location.hash = `#/boards/${b}`), id);
  await expect(page.locator('[data-item="a"]')).toBeVisible();
  await page.waitForTimeout(1000);
  await expect(page.locator('[data-item="a"]')).toBeVisible();
  late.release();
  await page.waitForTimeout(1500);
  await expect(page.locator('[data-item="a"]')).toBeVisible();
  await closeLock(request);
  await expect(panel(page)).toBeVisible({ timeout: 15_000 });
});
