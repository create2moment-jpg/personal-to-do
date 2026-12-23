import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const PASSWORD = "office secret 42"; // the same as lock.spec.ts

// the specs share one server: others expect to find the lock closed
test.afterEach(async ({ request }) => {
  await request.post("/api/lock/lock");
});

async function lockOpen(request: APIRequestContext) {
  const s = (await (await request.get("/api/lock")).json()) as { configured: boolean };
  await request.post(s.configured ? "/api/lock/unlock" : "/api/lock/setup", { data: { password: PASSWORD } });
}
const make = async (request: APIRequestContext, title: string, body = "start\n") => (await (await request.post("/api/notes", { data: { title, body } })).json()) as { id: string };
type Stored = { id: string; title: string; body: string; locked: boolean };
const note = async (request: APIRequestContext, id: string) => (await (await request.get(`/api/notes/${id}`)).json()) as Stored;
const copies = async (request: APIRequestContext, title: string) =>
  ((await (await request.get("/api/notes/titles")).json()) as { id: string; title: string }[]).filter((n) => n.title.startsWith(title) && n.title !== title);
const storageHolds = (page: Page, word: string) => page.evaluate((w) => JSON.stringify(Object.entries(localStorage)).includes(w), word);
const toasts = (page: Page, text: string) => page.locator("[data-sonner-toast]").filter({ hasText: text });

async function send(page: Page, text: string) {
  await page.getByRole("heading", { level: 1 }).waitFor();
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("c");
  await page.getByLabel("Capture text").fill(text);
  await page.keyboard.press("Enter");
}

/** A line that did not get an answer: kept in this browser. `arrived`: the server did write it. */
async function leaveLine(page: Page, title: string, word: string, arrived = false) {
  await page.route("**/api/note-lines", async (route) => {
    if (arrived) await route.fetch();
    await route.abort();
  });
  await page.goto("/#/today");
  await send(page, `>${title}: ${word}`);
  await expect.poll(() => storageHolds(page, word)).toBe(true);
  await expect(page.getByLabel("Capture text")).toHaveValue(`>${title}: ${word}`);
  await page.unroute("**/api/note-lines");
}

const lockButton = (page: Page) => page.getByRole("button", { name: "Lock", exact: true });

for (const arrived of [false, true])
  test(`locking a note leaves no kept line readable (${arrived ? "it had arrived" : "it had not arrived"})`, async ({ page, context, request }) => {
    await lockOpen(request);
    const title = `Lockme ${arrived} ${Date.now()}`;
    const word = `Zqkept${Date.now()}`;
    const made = await make(request, title);
    await leaveLine(page, title, word, arrived);
    const other = await context.newPage();
    await other.goto(`/#/notes/${made.id}`);
    await lockButton(other).click();
    await expect.poll(async () => (await note(request, made.id)).locked).toBe(true);
    expect(await storageHolds(other, word)).toBe(false);
    const found = await copies(request, title);
    expect(found.length).toBe(arrived ? 0 : 1);
    if (!arrived) {
      const copy = await note(request, found[0]!.id);
      expect([copy.locked, copy.body.includes(word)]).toEqual([true, true]);
    } else expect((await note(request, made.id)).body).toContain(word);
  });

test("a note is not locked while a kept line cannot be put away", async ({ page, context, request }) => {
  await lockOpen(request);
  const title = `Stay ${Date.now()}`;
  const word = `Zqstay${Date.now()}`;
  const made = await make(request, title);
  await leaveLine(page, title, word);
  const other = await context.newPage();
  await other.route("**/api/notes", (route) => (route.request().method() === "POST" ? route.abort() : route.continue()));
  await other.goto(`/#/notes/${made.id}`);
  await lockButton(other).click();
  await expect(toasts(other, "Not locked")).toContainText(word, { timeout: 20_000 });
  expect((await note(request, made.id)).locked).toBe(false);
  expect(await storageHolds(other, word)).toBe(true);
});

test("a kept line of a note locked elsewhere is not shown, and becomes a locked copy at unlock", async ({ page, context, request }) => {
  await lockOpen(request);
  const title = `Elsewhere ${Date.now()}`;
  const word = `Zqelse${Date.now()}`;
  const made = await make(request, title);
  await leaveLine(page, title, word);
  await page.close({ runBeforeUnload: false });
  await request.post(`/api/notes/${made.id}/lock`);
  await request.post("/api/lock/lock");
  const next = await context.newPage();
  await next.goto("/#/today");
  const waiting = toasts(next, "A line for a locked note is waiting");
  await expect(waiting).toBeVisible({ timeout: 10_000 });
  expect(await next.content()).not.toContain(word);
  await waiting.getByRole("button", { name: "Unlock" }).click();
  const dialog = next.getByRole("dialog").filter({ has: next.getByLabel("Password") });
  await dialog.getByLabel("Password").fill(PASSWORD);
  await dialog.getByRole("button", { name: "Unlock" }).click();
  await expect.poll(async () => (await copies(request, title)).length).toBe(1);
  await expect.poll(() => storageHolds(next, word)).toBe(false);
});

test("words for a locked note leave the screen when the lock closes, and come back", async ({ page, request }) => {
  await lockOpen(request);
  const title = `Hide ${Date.now()}`;
  const word = `Zqhide${Date.now()}`;
  const made = await make(request, title);
  await request.post(`/api/notes/${made.id}/lock`);
  await page.route("**/api/note-lines", (route) => route.abort());
  await page.goto("/#/today");
  await send(page, `>${title}: ${word}`);
  const box = page.getByLabel("Capture text");
  await expect(box).toHaveValue(`>${title}: ${word}`);
  const closeLock = () => page.evaluate(() => new BroadcastChannel("ppos-lock").postMessage({ type: "lock-closed" }));
  await closeLock();
  await expect(box).toHaveValue("");
  const waiting = toasts(page, "A line for a locked note is waiting");
  await expect(waiting).toBeVisible();
  expect(await page.content()).not.toContain(word);
  expect(await storageHolds(page, word)).toBe(false);
  await request.post("/api/lock/lock");
  await waiting.getByRole("button", { name: "Unlock" }).click();
  const dialog = page.getByRole("dialog").filter({ has: page.getByLabel("Password") });
  await dialog.getByLabel("Password").fill(PASSWORD);
  await dialog.getByRole("button", { name: "Unlock" }).click();
  await expect(box).toHaveValue(`>${title}: ${word}`);
});

test("the message with words for a locked note loses them when the lock closes", async ({ page, request }) => {
  await lockOpen(request);
  const title = `Msg ${Date.now()}`;
  const word = `Zqmsg${Date.now()}`;
  const made = await make(request, title);
  await request.post(`/api/notes/${made.id}/lock`);
  let release = () => undefined as void;
  const held = new Promise<void>((r) => (release = r));
  await page.route("**/api/note-lines", async (route) => {
    await held;
    await route.abort();
  });
  await page.goto("/#/today");
  await send(page, `>${title}: ${word}`);
  await expect(page.getByLabel("Capture text")).toHaveValue("");
  await page.keyboard.press("Escape"); // the box is gone before the answer
  await expect(page.getByRole("dialog", { name: "Quick capture" })).toBeHidden();
  release();
  await expect(toasts(page, word)).toBeVisible();
  await page.evaluate(() => new BroadcastChannel("ppos-lock").postMessage({ type: "lock-closed" }));
  await expect(toasts(page, "A line for a locked note is waiting")).toBeVisible();
  await expect(toasts(page, word)).toHaveCount(0);
});
