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
const toasts = (page: Page, text: string | RegExp) => page.locator("[data-sonner-toast]").filter({ hasText: text });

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

/** The pointer rests on a message: none of them runs out by itself. */
const holdUp = (page: Page, message: string) => toasts(page, message).hover();
const opens = async (page: Page, message: string, id: string) => {
  await toasts(page, message).getByRole("button", { name: "Open", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`#/notes/${id}$`));
};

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
      await expect(toasts(other, "Note locked")).not.toContainText(word);
      await opens(other, "kept as a locked copy", found[0]!.id);
    } else {
      expect((await note(request, made.id)).body).toContain(word);
      await opens(other, "It was added after all", made.id);
    }
  });

test("a note is not locked while a kept line cannot be put away", async ({ page, context, request }) => {
  await lockOpen(request);
  const title = `Stay ${Date.now()}`;
  const word = `Zqstay${Date.now()}`;
  const made = await make(request, title);
  await leaveLine(page, title, word);
  const other = await context.newPage();
  await other.route("**/api/note-lines/put-away", (route) => ((route.request().postDataJSON() as { note_id: string | null }).note_id ? route.abort() : route.continue()));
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

/** A window with a line that was refused: its words are back in its box. */
async function refusedInBox(page: Page, title: string, word: string, url = "**/api/note-lines") {
  await page.route(url, (route) => route.abort());
  await send(page, `>${title}: ${word}`);
  await expect(page.getByLabel("Capture text")).toHaveValue(`>${title}: ${word}`);
}
const lockIt = async (other: Page, request: APIRequestContext, id: string) => {
  await other.goto(`/#/notes/${id}`);
  await lockButton(other).click();
  await expect.poll(async () => (await note(request, id)).locked).toBe(true);
};

test("a window that still holds a line drops it when it is put away, and it is not written too", async ({ page, context, request }) => {
  await lockOpen(request);
  const title = `Claim ${Date.now()}`;
  const word = `Zqclaim${Date.now()}`;
  const made = await make(request, title);
  await page.goto("/#/today");
  await refusedInBox(page, title, word);
  await page.unroute("**/api/note-lines");
  await holdUp(page, "No answer came");
  const other = await context.newPage();
  await lockIt(other, request, made.id);
  await expect(toasts(other, "Note locked")).toBeVisible();
  await expect(toasts(other, "kept as a locked copy")).toHaveCount(1); // said once, not also inside "Note locked"
  await expect(page.getByLabel("Capture text")).toHaveValue("");
  await expect(toasts(page, "kept as a locked copy")).toBeVisible();
  await expect(toasts(page, "No answer came")).toHaveCount(0);
  expect((await note(request, made.id)).body).not.toContain(word);
  expect((await copies(request, title)).length).toBe(1);
});

test("a window that missed it learns it from the answer: nothing is written", async ({ page, context, request }) => {
  await lockOpen(request);
  const title = `Missed ${Date.now()}`;
  const word = `Zqmiss${Date.now()}`;
  const made = await make(request, title);
  await page.addInitScript(() => Object.defineProperty(window, "BroadcastChannel", { value: undefined }));
  await page.goto("/#/today");
  await refusedInBox(page, title, word);
  await page.unroute("**/api/note-lines");
  const other = await context.newPage();
  await lockIt(other, request, made.id);
  await holdUp(page, "No answer came");
  await page.getByLabel("Capture text").press("Enter");
  await expect(toasts(page, "kept as a locked copy")).toBeVisible();
  await expect(toasts(page, "No answer came")).toHaveCount(0);
  await expect(page.getByLabel("Capture text")).toHaveValue("");
  expect((await note(request, made.id)).body).not.toContain(word);
  const found = await copies(request, title);
  expect(found.length).toBe(1);
  await opens(page, "kept as a locked copy", found[0]!.id);
});

test("a line that had arrived: the box's window says so and drops its doubt", async ({ page, context, request }) => {
  await lockOpen(request);
  const title = `There ${Date.now()}`;
  const word = `Zqthere${Date.now()}`;
  const made = await make(request, title);
  await page.goto("/#/today");
  await page.route("**/api/note-lines", async (route) => {
    await route.fetch(); // it arrives
    await route.abort(); // the answer does not
  });
  await send(page, `>${title}: ${word}`);
  await holdUp(page, "No answer came");
  await page.unroute("**/api/note-lines");
  const other = await context.newPage();
  await lockIt(other, request, made.id);
  await expect(toasts(page, "It was added after all")).toBeVisible();
  await expect(toasts(page, "No answer came")).toHaveCount(0);
  await expect(page.getByLabel("Capture text")).toHaveValue("");
  await opens(page, "It was added after all", made.id);
});

test("closed between the locked copy and its answer: the next start says so, once", async ({ page, context, request }) => {
  await lockOpen(request);
  const title = `Killed ${Date.now()}`;
  const word = `Zqkill${Date.now()}`;
  const made = await make(request, title);
  await leaveLine(page, title, word);
  const line = await page.evaluate(() => JSON.parse(Object.entries(localStorage).find(([k]) => k.startsWith("ppos:capture:"))![1]) as { key: string; text: string });
  await page.close();
  const put = await request.post("/api/note-lines/put-away", { data: { key: line.key, text: line.text, note_id: made.id } });
  const { note_id: copy } = (await put.json()) as { note_id: string };
  const next = await context.newPage();
  await next.goto("/#/today");
  await expect(toasts(next, "kept as a locked copy")).toHaveCount(1);
  await expect.poll(() => storageHolds(next, word)).toBe(false);
  await opens(next, "kept as a locked copy", copy);
  await next.reload();
  await next.getByRole("heading", { level: 1 }).first().waitFor();
  await next.waitForTimeout(6000); // the start looks twice
  await expect(toasts(next, "kept as a locked copy")).toHaveCount(0);
});

test("a line still on its way when the note is locked is not written as well", async ({ page, context, request }) => {
  await lockOpen(request);
  const title = `Way ${Date.now()}`;
  const word = `Zqway${Date.now()}`;
  const made = await make(request, title);
  await page.goto("/#/today");
  let go = () => undefined as void;
  const held = new Promise<void>((r) => (go = r));
  let answered = 0;
  await page.route("**/api/note-lines", async (route) => {
    await held;
    const response = await route.fetch();
    answered = response.status();
    await route.fulfill({ response });
  });
  await send(page, `>${title}: ${word}`);
  await expect.poll(() => storageHolds(page, word)).toBe(true);
  const other = await context.newPage();
  await lockIt(other, request, made.id);
  go();
  await expect.poll(() => answered).toBe(409);
  expect((await note(request, made.id)).body).not.toContain(word);
  expect((await copies(request, title)).length).toBe(1);
});

test("words held only in one window leave the screen when its note was locked in another", async ({ page, context, request }) => {
  await lockOpen(request);
  const title = `Far ${Date.now()}`;
  const word = `Zqfar${Date.now()}`;
  const made = await make(request, title);
  let cut = false; // in place from the start: a route added just before Enter can come too late
  await page.route("**/api/note-lines/plan", (route) => (cut ? route.abort() : route.continue()));
  await page.goto("/#/today");
  await page.getByRole("heading", { level: 1 }).waitFor();
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("c");
  await page.getByLabel("Capture text").fill(`>${title}: ${word}`);
  await expect(page.getByRole("group", { name: "Where the line goes" })).toContainText("the whole note");
  cut = true; // so nothing of it is stored
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Capture text")).toHaveValue(`>${title}: ${word}`);
  const other = await context.newPage();
  await lockIt(other, request, made.id);
  await request.post("/api/lock/lock");
  await other.evaluate(() => new BroadcastChannel("ppos-lock").postMessage({ type: "lock-closed" }));
  await expect(page.getByLabel("Capture text")).toHaveValue("");
  await expect(toasts(page, "A line for a locked note is waiting")).toBeVisible();
  expect(await page.content()).not.toContain(word);
});

test("words of a note leave the screen also when the closed lock is heard before the locked note", async ({ page, context, request }) => {
  await lockOpen(request);
  const title = `Order ${Date.now()}`;
  const word = `Zqorder${Date.now()}`;
  const made = await make(request, title);
  let cut = false; // in place from the start: a route added just before Enter can come too late
  await page.route("**/api/note-lines/plan", (route) => (cut ? route.abort() : route.continue()));
  await page.goto("/#/today");
  await page.getByRole("heading", { level: 1 }).waitFor();
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("c");
  await page.getByLabel("Capture text").fill(`>${title}: ${word}`);
  await expect(page.getByRole("group", { name: "Where the line goes" })).toContainText("the whole note");
  cut = true; // so nothing of it is stored
  await page.keyboard.press("Enter");
  await expect(toasts(page, /./)).not.toHaveCount(0); // refused: the words are back in the box
  await expect(page.getByLabel("Capture text")).toHaveValue(`>${title}: ${word}`);
  const other = await context.newPage();
  await other.goto("/#/today");
  await other.getByRole("heading", { level: 1 }).waitFor();
  expect((await request.post(`/api/notes/${made.id}/lock`)).ok()).toBeTruthy();
  await request.post("/api/lock/lock");
  await other.evaluate((id) => {
    const c = new BroadcastChannel("ppos-lock");
    c.postMessage({ type: "lock-closed" });
    c.postMessage({ type: "item-locked", kind: "note", id });
  }, made.id);
  await expect(page.getByLabel("Capture text")).toHaveValue("");
  await expect(toasts(page, "A line for a locked note is waiting")).toBeVisible();
  expect(await page.content()).not.toContain(word);
});

test("a line that had arrived is forgotten, though its note can no longer be found by name", async ({ page, context, request }) => {
  await lockOpen(request);
  const title = `Renamed ${Date.now()}`;
  const word = `Zqname${Date.now()}`;
  const made = await make(request, title);
  await leaveLine(page, title, word, true);
  // as it is kept for a note that was still to be made: without its id
  await page.evaluate(() => {
    for (const k of Object.keys(localStorage).filter((k) => k.startsWith("ppos:capture:"))) localStorage.setItem(k, JSON.stringify({ ...JSON.parse(localStorage.getItem(k)!), note_id: null }));
  });
  await request.patch(`/api/notes/${made.id}`, { data: { title: `${title} new` } });
  const elsewhere = await make(request, `Other ${Date.now()}`);
  const other = await context.newPage();
  await lockIt(other, request, elsewhere.id);
  expect(await storageHolds(other, word)).toBe(false);
});

test("a kept line of a locked note in the trash is not shown", async ({ page, context, request }) => {
  await lockOpen(request);
  const title = `Trash ${Date.now()}`;
  const word = `Zqtrash${Date.now()}`;
  const made = await make(request, title);
  await leaveLine(page, title, word);
  await page.close({ runBeforeUnload: false });
  await request.post(`/api/notes/${made.id}/lock`);
  expect((await request.delete(`/api/notes/${made.id}`)).ok()).toBeTruthy();
  await request.post("/api/lock/lock");
  const next = await context.newPage();
  await next.goto("/#/today");
  await expect(toasts(next, "A line for a locked note is waiting")).toBeVisible({ timeout: 10_000 });
  expect(await next.content()).not.toContain(word);
});

test("a second window forgets that a line waits once it was put away elsewhere", async ({ page, context, request }) => {
  await lockOpen(request);
  const title = `Twin ${Date.now()}`;
  const word = `Zqtwin${Date.now()}`;
  const made = await make(request, title);
  await leaveLine(page, title, word);
  await page.close({ runBeforeUnload: false });
  await request.post(`/api/notes/${made.id}/lock`);
  await request.post("/api/lock/lock");
  const first = await context.newPage();
  await first.goto("/#/today");
  const waiting = toasts(first, "A line for a locked note is waiting");
  await expect(waiting).toBeVisible({ timeout: 10_000 });
  const second = await context.newPage();
  await second.goto(`/#/notes/${made.id}`);
  await second.getByRole("region", { name: "Locked note" }).getByRole("button", { name: "Unlock" }).click();
  const dialog = second.getByRole("dialog").filter({ has: second.getByLabel("Password") });
  await dialog.getByLabel("Password").fill(PASSWORD);
  await dialog.getByRole("button", { name: "Unlock" }).click();
  await expect.poll(async () => (await copies(request, title)).length).toBe(1);
  await expect(waiting).toHaveCount(0);
});

test("Discard copy leaves the other window's box as an ordinary unsent text", async ({ page, context, request }) => {
  await lockOpen(request);
  const title = `Discard ${Date.now()}`;
  const word = `Zqdisc${Date.now()}`;
  const made = await make(request, title);
  await page.goto("/#/today");
  await refusedInBox(page, title, word);
  await page.unroute("**/api/note-lines");
  const other = await context.newPage();
  await other.route("**/api/note-lines/put-away", (route) => ((route.request().postDataJSON() as { note_id: string | null }).note_id ? route.abort() : route.continue()));
  await other.goto(`/#/notes/${made.id}`);
  await lockButton(other).click();
  await toasts(other, "Not locked").getByRole("button", { name: "Discard copy" }).click({ timeout: 20_000 });
  expect(await storageHolds(page, word)).toBe(false);
  await expect(page.getByLabel("Capture text")).toHaveValue(`>${title}: ${word}`);
  await page.getByLabel("Capture text").press("Enter");
  await expect.poll(async () => (await note(request, made.id)).body).toContain(word);
});

for (const fails of [false, true])
  test(`several kept lines: every locked copy is named, ${fails ? "also when the note could then not be locked" : "with its own Open"}`, async ({ page, request }) => {
    await lockOpen(request);
    const title = `Several ${fails} ${Date.now()}`;
    const made = await make(request, title);
    await page.goto(`/#/notes/${made.id}`);
    await lockButton(page).waitFor();
    // left behind by a page that is gone since
    await page.evaluate(
      ([id, t]) => {
        for (const key of [crypto.randomUUID(), crypto.randomUUID()])
          localStorage.setItem(`ppos:capture:${key}`, JSON.stringify({ text: `>${t}: Line ${key}`, key, own: null, note: true, note_id: id, page: "cgone" }));
      },
      [made.id, title] as const,
    );
    if (fails) await page.route(`**/api/notes/${made.id}/lock`, (route) => route.fulfill({ status: 500, json: { detail: "The disk is full" } }));
    await lockButton(page).click();
    await expect.poll(async () => (await copies(request, title)).length).toBe(2);
    await expect(toasts(page, "kept as a locked copy")).toHaveCount(2);
    if (fails) await expect(toasts(page, "The disk is full")).toBeVisible();
    expect((await note(request, made.id)).locked).toBe(!fails);
  });
