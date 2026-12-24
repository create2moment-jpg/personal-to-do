import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

/** The lock closing takes locked things off the screen, and nothing else: an ordinary note being typed into stays. */
const PASSWORD = "office secret 42"; // the same as lock.spec.ts: the specs share one server
async function lockOpen(request: APIRequestContext) {
  const s = (await (await request.get("/api/lock")).json()) as { configured: boolean };
  expect((await request.post(`/api/lock/${s.configured ? "unlock" : "setup"}`, { data: { password: PASSWORD } })).ok()).toBe(true);
}
const uid = () => Math.random().toString(36).slice(2, 8);
const makeNote = async (request: APIRequestContext, title: string, body: string, locked = false) =>
  ((await (await request.post("/api/notes", { data: { title, body, locked } })).json()) as { id: string }).id;
const stored = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/notes/${id}`)).json()) as { body: string }).body;
const indicator = (page: Page) => page.getByRole("button", { name: /Lock now/ });
/** The lock closes: as heard from another window of this browser, or (quiet) found at the next look, as after the idle time. */
async function lockCloses(page: Page, request: APIRequestContext, quiet = false) {
  expect((await request.post("/api/lock/lock")).ok()).toBe(true);
  if (!quiet) await page.evaluate(() => new BroadcastChannel("ppos-lock").postMessage({ type: "lock-closed" }));
}
async function openNote(page: Page, id: string) {
  await page.goto(`/#/notes/${id}`);
  await expect(indicator(page)).toBeVisible(); // the page knows the lock is open
  const editor = page.getByRole("textbox", { name: "Note text" });
  await editor.locator("p", { hasText: "Start" }).click();
  await page.keyboard.press("End");
  return editor;
}

for (const quiet of [false, true]) {
  test(`B-lock typing in an ordinary note goes on as the lock closes (${quiet ? "found by looking" : "heard at once"})`, async ({ page, request }) => {
    await lockOpen(request);
    const id = await makeNote(request, `Plain ${uid()}`, "Start");
    const editor = await openNote(page, id);
    await page.keyboard.type(" one");
    await page.waitForTimeout(900); // saved: nothing but the lock could take the editor away
    await editor.evaluate((el) => ((el as HTMLElement & { same?: boolean }).same = true));
    const typed = " two c r g q and the rest of the sentence";
    await page.keyboard.type(typed.slice(0, 8), { delay: 30 });
    await lockCloses(page, request, quiet);
    await page.keyboard.type(typed.slice(8, 16), { delay: 100 });
    await expect(indicator(page)).toHaveCount(0, { timeout: 20_000 });
    await page.keyboard.type(typed.slice(16), { delay: 20 });
    await expect(editor).toHaveText(`Start one${typed}`);
    await expect(editor).toBeFocused();
    expect(await editor.evaluate((el) => (el as HTMLElement & { same?: boolean }).same)).toBe(true); // not made anew
    expect(page.url()).toContain(`/notes/${id}`);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect.poll(() => stored(request, id)).toBe(`Start one${typed}`);
    await page.keyboard.press("Control+z"); // what was typed before the lock closed can still be undone
    await expect(editor).not.toContainText("sentence");
  });
}

test("B-lock what is locked inside an ordinary note leaves the screen; the note stays", async ({ page, request }) => {
  await lockOpen(request);
  const n = uid();
  await makeNote(request, `Secret ${n}`, "HIDDENWORDS inside", true);
  const later = await makeNote(request, `Later ${n}`, "LATERWORDS inside");
  const board = (await (await request.post("/api/boards", { data: { title: `Vaultboard ${n}` } })).json()) as { id: string };
  await request.post(`/api/boards/${board.id}/changes`, { data: { upserts: [{ id: `s${n}`, kind: "sticky", x: 0, y: 0, w: 180, h: 140, z: 1, text: "STICKYWORDS" }] } });
  expect((await request.post(`/api/boards/${board.id}/lock`)).ok()).toBe(true);
  const id = await makeNote(request, `Holder ${n}`, `Start\n\n![[Secret ${n}]]\n\n![[Later ${n}]]\n\n[[board:Vaultboard ${n}]]`);
  const editor = await openNote(page, id);
  const secret = page.getByRole("figure", { name: `Embedded note Secret ${n}` });
  const second = page.getByRole("figure", { name: `Embedded note Later ${n}` });
  const preview = page.getByRole("img", { name: `Preview of the board Vaultboard ${n}` });
  await expect(secret).toContainText("HIDDENWORDS");
  await expect(second).toContainText("LATERWORDS");
  await expect(preview).toBeVisible();
  await page.keyboard.type(" here");
  // locked elsewhere a moment before the lock closes: the page has not heard of it yet
  expect((await request.post(`/api/notes/${later}/lock`)).ok()).toBe(true);
  await lockCloses(page, request);
  await expect(secret).toContainText("Locked note");
  await expect(second).toContainText("Locked note");
  await expect(page.getByRole("button", { name: "Locked board" })).toBeVisible();
  await expect(preview).toHaveCount(0);
  for (const words of ["HIDDENWORDS", "LATERWORDS", "STICKYWORDS"]) expect(await page.content()).not.toContain(words);
  await page.keyboard.type(" still");
  await expect(editor).toContainText("Start here still");
});

test("B-lock typing on an ordinary board's sticky goes on as the lock closes", async ({ page, request }) => {
  await lockOpen(request);
  const b = (await (await request.post("/api/boards", { data: { title: `Open board ${uid()}` } })).json()) as { id: string };
  await request.post(`/api/boards/${b.id}/changes`, { data: { upserts: [{ id: `o${uid()}`, kind: "sticky", x: 100, y: 100, w: 180, h: 140, z: 1, text: "first" }] } });
  await page.goto(`/#/boards/${b.id}`);
  await expect(indicator(page)).toBeVisible();
  await page.locator(".b-item.b-sticky").dblclick();
  const box = page.getByLabel("Edit text");
  await expect(box).toBeFocused();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" one");
  await lockCloses(page, request);
  await page.keyboard.type(" two c r", { delay: 100 });
  await expect(indicator(page)).toHaveCount(0);
  await page.keyboard.type(" three");
  await expect(box).toHaveText("first one two c r three");
  await expect(box).toBeFocused();
});

const titles = async (request: APIRequestContext) => ((await (await request.get("/api/notes")).json()) as { id: string; title: string; locked: boolean }[]);
/** The note is changed elsewhere while text is typed here: the banner asks which to keep. */
async function conflict(page: Page, request: APIRequestContext, id: string) {
  expect((await request.patch(`/api/notes/${id}`, { data: { body: "theirs" } })).ok()).toBe(true);
  await page.keyboard.type(" mine");
  await expect(page.getByText("This note changed somewhere else")).toBeVisible();
}

test("B-lock a conflict in an ordinary note keeps its banner and its choice as the lock closes", async ({ page, request }) => {
  await lockOpen(request);
  const title = `Choice ${uid()}`;
  const id = await makeNote(request, title, "Start");
  const editor = await openNote(page, id);
  await conflict(page, request, id);
  // waiting does not help Lock here
  await page.getByRole("button", { name: "Lock", exact: true }).click();
  await expect(page.getByText("first choose in the note which text to keep")).toBeVisible();
  await lockCloses(page, request);
  await expect(indicator(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Load the new version/ })).toBeVisible();
  await expect(editor).toHaveText("Start mine");
  expect((await titles(request)).filter((n) => n.title.startsWith(`${title} (`))).toEqual([]);
});

test("B-lock the copy of a locked note's text has its name, and only the copy has it", async ({ page, request }) => {
  await lockOpen(request);
  const title = `Named ${uid()}`;
  const id = await makeNote(request, title, "Start", true);
  await openNote(page, id);
  await conflict(page, request, id);
  await lockCloses(page, request);
  await expect(page.getByRole("region", { name: "Locked note" })).toBeVisible();
  await lockOpen(request);
  await expect.poll(async () => (await titles(request)).filter((n) => n.title.startsWith(`${title} (`)).map((n) => n.locked), { timeout: 45_000 }).toEqual([true]);
  await expect(page.getByText("A locked note was changed elsewhere")).toBeVisible();
});

test("B-lock “Not locked” quotes no picture address, and goes as the lock closes or the note is locked", async ({ page, context, request }) => {
  await lockOpen(request);
  const id = await makeNote(request, `Held ${uid()}`, "Start");
  await openNote(page, id);
  const holding = { on: true };
  await page.route(`**/api/notes/${id}`, (r) => (holding.on && r.request().method() === "PATCH" ? r.fulfill({ status: 500, body: "{}" }) : r.continue()));
  await page.keyboard.type(" KEPTWORDS ![shot](/api/notes/files/abc.png)");
  await page.waitForTimeout(1500);
  const second = await context.newPage();
  await openNote(second, id);
  const said = second.locator("[data-sonner-toast]", { hasText: "Not locked:" });
  const lockIt = () => second.getByRole("button", { name: "Lock", exact: true }).click();
  await lockIt();
  await expect(said).toContainText("KEPTWORDS", { timeout: 15_000 });
  expect(await said.innerText()).not.toContain("/api/");
  await lockCloses(second, request);
  await expect(said).toHaveCount(0);
  await lockOpen(request);
  await expect(indicator(second)).toBeVisible({ timeout: 20_000 });
  await lockIt();
  await expect(said).toBeVisible({ timeout: 15_000 });
  holding.on = false; // the first window saves, so nothing is in the way any more
  await page.bringToFront();
  await expect.poll(() => stored(request, id), { timeout: 40_000 }).toContain("KEPTWORDS");
  await lockIt();
  await expect(second.getByText("Note locked")).toBeVisible({ timeout: 15_000 });
  await expect(said).toHaveCount(0);
});

test("B-lock the idle time passing is not felt by somebody typing in ordinary things", async ({ page, context, request }) => {
  test.setTimeout(180_000);
  await lockOpen(request);
  const n = uid();
  const noteId = await makeNote(request, `Idle ${n}`, "Start");
  const b = (await (await request.post("/api/boards", { data: { title: `Idle board ${n}` } })).json()) as { id: string };
  await request.post(`/api/boards/${b.id}/changes`, { data: { upserts: [{ id: `i${n}`, kind: "sticky", x: 100, y: 100, w: 180, h: 140, z: 1, text: "first" }] } });
  const book = (await (await request.post("/api/books", { data: { title: `Idle book ${n}` } })).json()) as { id: string };
  const bookPage = (await (await request.post("/api/book-nodes", { data: { book_id: book.id, kind: "page", title: `Idle page ${n}`, body: "page" } })).json()) as { id: string };
  expect((await request.patch("/api/lock", { data: { idle_minutes: 1 } })).ok()).toBe(true);
  try {
    const editor = await openNote(page, noteId);
    const [boardTab, padTab, bookTab] = [await context.newPage(), await context.newPage(), await context.newPage()];
    await boardTab.goto(`/#/boards/${b.id}`);
    await boardTab.locator(".b-item.b-sticky").dblclick();
    const sticky = boardTab.getByLabel("Edit text");
    await expect(sticky).toBeFocused();
    await boardTab.keyboard.press("Control+End");
    await padTab.goto("/#/scratch");
    const pad = padTab.getByRole("textbox", { name: /Scratchpad text/ });
    await expect(pad).toBeFocused();
    await padTab.keyboard.press("Control+End");
    const had = await pad.inputValue().catch(() => "");
    await bookTab.goto(`/#/book/${bookPage.id}`);
    const prompt = bookTab.getByLabel("Prompt text");
    await prompt.click();
    await bookTab.keyboard.press("Control+End");
    const tabs = [page, boardTab, padTab, bookTab];
    await lockOpen(request); // the idle minute starts here
    await editor.evaluate((el) => ((el as HTMLElement & { same?: boolean }).same = true));
    let typed = "";
    const until = Date.now() + 85_000;
    while (Date.now() < until) {
      typed += " c r g";
      for (const tab of tabs) {
        await tab.bringToFront();
        await tab.keyboard.type(" c r g", { delay: 20 });
      }
      await page.waitForTimeout(2500);
    }
    await expect(indicator(page)).toHaveCount(0, { timeout: 20_000 }); // it did close
    await expect(editor).toHaveText(`Start${typed}`);
    await expect(sticky).toHaveText(`first${typed}`);
    await expect(prompt).toHaveValue(`page${typed}`);
    expect(await pad.evaluate((el) => (el as HTMLTextAreaElement).value ?? el.textContent)).toBe(`${had}${typed}`);
    expect(await editor.evaluate((el) => (el as HTMLElement & { same?: boolean }).same)).toBe(true);
    for (const [tab, box] of [[page, editor], [boardTab, sticky], [padTab, pad], [bookTab, prompt]] as const) {
      await tab.bringToFront();
      await expect(box).toBeFocused();
      await expect(tab.getByRole("dialog")).toHaveCount(0);
    }
    await page.bringToFront();
    await page.keyboard.press("Control+z");
    await expect(editor).not.toHaveText(`Start${typed}`);
  } finally {
    await lockOpen(request);
    await request.patch("/api/lock", { data: { idle_minutes: 10 } });
  }
});

for (const [op, how] of [["Move", "lock closes"], ["Copy", "lock closes, found by looking"], ["Move", "note is locked"], ["Copy", "lock closes while the headings come"]] as const) {
  test(`B-lock “${op} to note” does not keep a locked note's headings on screen (${how})`, async ({ page, request }) => {
    await lockOpen(request);
    const n = uid();
    const target = await makeNote(request, `Target ${n}`, "# HEADINGWORDS\n\ntext", how !== "note is locked");
    const id = await makeNote(request, `Source ${n}`, "Start");
    const editor = await openNote(page, id);
    await page.keyboard.press("Alt+Shift+M");
    await page.getByRole("menuitem", { name: `${op} to note…` }).click();
    const dialog = page.getByRole("dialog", { name: `${op} to note` });
    await dialog.getByRole("combobox").fill(`target ${n}`);
    let go = () => {};
    const late = new Promise<void>((r) => (go = r));
    if (how.endsWith("come")) {
      await page.route(`**/api/notes/${target}/outline`, async (r) => {
        const answer = await r.fetch(); // read while the lock is open, told after it closed
        await late;
        await r.fulfill({ response: answer });
      });
    }
    const read = page.waitForResponse((r) => r.url().includes(`/notes/${target}/outline`));
    const asked = page.waitForRequest((r) => r.url().includes(`/notes/${target}/outline`));
    await dialog.getByRole("option", { name: `Target ${n}`, exact: true }).click();
    if (how.endsWith("come")) {
      await asked;
      await page.waitForTimeout(500);
      await lockCloses(page, request);
      await expect(indicator(page)).toHaveCount(0);
      go();
      await read;
      await page.waitForTimeout(500);
    } else {
      await expect(dialog.getByRole("option", { name: "HEADINGWORDS" })).toBeVisible();
      if (how === "note is locked") {
        expect((await request.post(`/api/notes/${target}/lock`)).ok()).toBe(true);
        await page.evaluate((t) => new BroadcastChannel("ppos-lock").postMessage({ type: "item-locked", kind: "note", id: t }), target);
      } else await lockCloses(page, request, how.includes("looking"));
    }
    await expect(page.getByText("HEADINGWORDS")).toHaveCount(0, { timeout: 20_000 });
    await expect(dialog.getByRole("option", { name: `Target ${n}`, exact: true })).toBeVisible(); // back at the choice of the note
    await expect(editor).toHaveText("Start");
  });
}
