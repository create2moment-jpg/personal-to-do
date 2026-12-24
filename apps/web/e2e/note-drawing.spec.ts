/** "/" → Drawing in a note (B-157). */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const PASSWORD = "office secret 42"; // the same as lock.spec.ts: the specs share one server
const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};

async function note(request: APIRequestContext, title: string, locked = false) {
  return (await (await request.post("/api/notes", { data: { title, body: "Start\n", locked } })).json()) as { id: string };
}
const bodyOf = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/notes/${id}`)).json()) as { body: string }).body;
const boards = async (request: APIRequestContext) => (await (await request.get("/api/boards")).json()) as { id: string; title: string; locked: boolean }[];

async function insertDrawing(page: Page, id: string) {
  await page.goto(`/#/notes/${id}`);
  const start = page.locator(".ProseMirror p", { hasText: "Start" });
  await start.click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/drawing");
  await expect(page.getByRole("listbox", { name: "Insert" })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("region", { name: "Drawing" })).toBeVisible();
  await expect(page.getByRole("application", { name: "Board canvas" })).toBeVisible();
}

test("a drawing is made in the note, opens there, and the note keeps a plain link", async ({ page, request }) => {
  const title = `Kitchen plan ${Date.now()}`;
  const { id } = await note(request, title);
  await insertDrawing(page, id);
  const name = `${title} drawing`;
  await page.keyboard.press("n");
  await page.keyboard.type("Sink by the window");
  await page.keyboard.press("Escape"); // out of the sticky
  await expect(page.locator(".from-note", { hasText: "Inbox" })).toBeVisible();
  await shot(page, "drawing-open-light");
  await page.emulateMedia({ colorScheme: "dark" });
  await shot(page, "drawing-open-dark");
  await page.emulateMedia({ colorScheme: "light" });
  await page.getByRole("button", { name: "Back to the note" }).click();
  await expect(page.getByRole("region", { name: "Drawing" })).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`#/notes/${id}`));
  await expect(page.getByRole("region", { name: "Boards in this note" }).getByText(name)).toBeVisible();
  await shot(page, "drawing-in-note");
  // Obsidian sees a real link, not an escaped one
  await expect.poll(() => bodyOf(request, id)).toContain(`[[board:${name}|${name}]]`);
  const made = (await boards(request)).find((b) => b.title === name)!;
  await expect.poll(async () => JSON.stringify(await (await request.get(`/api/boards/${made.id}`)).json())).toContain("Sink by the window");

  // Undo takes the link out again and Redo brings it back; the board stays
  await page.locator(".ProseMirror p", { hasText: "Start" }).click();
  await page.keyboard.press("Control+z");
  await expect.poll(() => bodyOf(request, id)).not.toContain("[[board:");
  expect((await boards(request)).some((b) => b.id === made.id)).toBe(true);
  await page.keyboard.press("Control+Shift+z");
  await expect.poll(() => bodyOf(request, id)).toContain(`[[board:${name}|`);

  // deleting it from the note never deletes the board
  await page.locator(".ProseMirror").click();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("Start");
  await expect.poll(() => bodyOf(request, id)).not.toContain("[[board:");
  await expect(page.getByRole("region", { name: "Boards in this note" })).toHaveCount(0);
  expect((await boards(request)).some((b) => b.id === made.id)).toBe(true);
  await page.goto(`/#/boards/${made.id}`);
  await expect(page.locator(".from-note", { hasText: "Inbox" })).toBeVisible();
});

test("in a locked note the drawing is locked from the start", async ({ page, request }) => {
  const s = (await (await request.get("/api/lock")).json()) as { configured: boolean };
  expect((await request.post(`/api/lock/${s.configured ? "unlock" : "setup"}`, { data: { password: PASSWORD } })).ok()).toBe(true);
  const title = `Secret sketch ${Date.now()}`;
  const { id } = await note(request, title, true);
  await insertDrawing(page, id);
  const made = (await boards(request)).find((b) => b.title === `${title} drawing`)!;
  expect(made.locked).toBe(true);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("region", { name: "Drawing" })).toHaveCount(0);
  await expect.poll(() => bodyOf(request, id)).toContain("[[board:");
  expect((await request.post("/api/lock/lock")).ok()).toBe(true);
  expect((await request.get(`/api/boards/${made.id}`)).status()).toBe(423);
});

const boardOf = async (request: APIRequestContext, title: string) => (await boards(request)).find((b) => b.title === title)!;
const noteOf = async (request: APIRequestContext, id: string) => (await (await request.get(`/api/notes/${id}`)).json()) as { locked: boolean; body: string };
async function openLock(request: APIRequestContext) {
  const s = (await (await request.get("/api/lock")).json()) as { configured: boolean };
  expect((await request.post(`/api/lock/${s.configured ? "unlock" : "setup"}`, { data: { password: PASSWORD } })).ok()).toBe(true);
}
const drawingRegion = (page: Page) => page.getByRole("region", { name: "Drawing" });

test("locking the note later asks about its drawing and says what stays open", async ({ page, request }) => {
  await openLock(request);
  const linked = `Linked only ${Date.now()}`;
  await request.post("/api/boards", { data: { title: linked } });
  const title = `Lock later ${Date.now()}`;
  const { id } = await note(request, title);
  await insertDrawing(page, id);
  await page.keyboard.press("Escape");
  await expect(drawingRegion(page)).toHaveCount(0);
  await page.locator(".ProseMirror p", { hasText: "Start" }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(` see [[board:${linked}]]`);
  const name = `${title} drawing`;
  const ask = page.getByRole("dialog", { name: `Lock its drawing “${name}” too?` });
  const lock = page.getByRole("button", { name: "Lock", exact: true });

  await lock.click();
  await expect(ask).toBeVisible();
  await shot(page, "drawing-lock-ask");
  await ask.getByRole("button", { name: "Cancel" }).click();
  await expect(ask).toHaveCount(0);
  expect((await noteOf(request, id)).locked).toBe(false);

  // a drawing that cannot be locked is named, and the note waits for a yes
  await page.route("**/api/boards/*/lock", (r) => r.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ detail: "disk is full" }) }));
  await lock.click();
  await ask.getByRole("button", { name: "Lock both" }).click();
  const anyway = page.getByRole("dialog", { name: "Lock the note anyway?" });
  await expect(anyway).toContainText(`“${name}”: disk is full`);
  await anyway.getByRole("button", { name: "Cancel" }).click();
  expect((await noteOf(request, id)).locked).toBe(false);
  await page.unroute("**/api/boards/*/lock");

  await lock.click();
  await ask.getByRole("button", { name: "Only the note" }).click();
  await expect(page.getByText(`The drawing “${name}” stays open.`)).toBeVisible();
  await expect(page.getByText(`The board “${linked}” linked here stays open.`)).toBeVisible();
  expect((await noteOf(request, id)).locked).toBe(true);
  expect((await boardOf(request, name)).locked).toBe(false);

  await page.getByRole("button", { name: "Remove lock" }).click();
  await expect(lock).toBeVisible();
  await lock.click();
  await ask.getByRole("button", { name: "Lock both" }).click();
  await expect(page.getByText(`Its drawing “${name}” is locked too.`)).toBeVisible();
  expect((await boardOf(request, name)).locked).toBe(true);
  // taking the note's lock off leaves the drawing as it is
  await page.getByRole("button", { name: "Remove lock" }).click();
  await expect(lock).toBeVisible();
  expect((await boardOf(request, name)).locked).toBe(true);
  expect((await boardOf(request, linked)).locked).toBe(false);
});

test("a drawing renamed and left by a reload keeps its link", async ({ page, request }) => {
  const title = `Rename me ${Date.now()}`;
  const { id } = await note(request, title);
  await insertDrawing(page, id);
  const name = `Ground floor ${Date.now()}`;
  await page.getByRole("textbox", { name: "Board title" }).fill(name);
  await page.getByRole("textbox", { name: "Board title" }).press("Tab");
  await expect.poll(() => bodyOf(request, id)).toContain(`[[board:${name}|${name}]]`);
  await page.reload();
  await expect(page.getByRole("region", { name: "Boards in this note" }).getByText(name)).toBeVisible();

  // renamed again and closed: the note behind takes the new link, and typing goes on without a conflict
  await page.getByRole("region", { name: "Boards in this note" }).getByText(name).click();
  await page.getByRole("textbox", { name: "Board title" }).fill(`${name} b`);
  await page.getByRole("button", { name: "Back to the note" }).click();
  await expect(page.locator(".ProseMirror")).toContainText(`${name} b`);
  await page.locator(".ProseMirror p", { hasText: "Start" }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" and more");
  await expect.poll(() => bodyOf(request, id)).toContain("Start and more");
  expect(await bodyOf(request, id)).toContain(`[[board:${name} b|`);
});

test("text selected while the board is being made is not replaced", async ({ page, request }) => {
  const title = `Slow ${Date.now()}`;
  const { id } = await note(request, title);
  let go = () => {};
  const held = new Promise<void>((done) => (go = done));
  await page.route("**/api/notes/*/drawing", async (r) => (await held, r.continue()));
  await page.goto(`/#/notes/${id}`);
  await page.locator(".ProseMirror p", { hasText: "Start" }).click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/drawing");
  await expect(page.getByRole("listbox", { name: "Insert" })).toBeVisible();
  await page.keyboard.press("Enter");
  await page.keyboard.type("typed meanwhile");
  await page.keyboard.press("Shift+Home");
  go();
  await expect(drawingRegion(page)).toBeVisible();
  await expect.poll(() => bodyOf(request, id)).toContain("[[board:");
  const body = await bodyOf(request, id);
  // where it was asked for, and what was typed and then selected is all still there
  expect(body).toContain(`[[board:${title} drawing|${title} drawing]]typed meanwhile`);
  // the selection is still only those words
  await page.keyboard.press("Escape");
  await expect(drawingRegion(page)).toHaveCount(0);
  await page.keyboard.type("other words");
  await expect.poll(() => bodyOf(request, id)).toContain(`${title} drawing]]other words`);
});

test("a save that never answers does not keep the drawing open", async ({ page, request }) => {
  const title = `Hanging ${Date.now()}`;
  const { id } = await note(request, title);
  await insertDrawing(page, id);
  await page.route("**/api/boards/*/changes", () => undefined);
  await page.keyboard.press("n");
  await page.keyboard.type("kept words");
  await page.getByRole("button", { name: "Back to the note" }).click();
  await expect(drawingRegion(page)).toHaveCount(0, { timeout: 8000 });
  // kept in this browser, and sent once the server answers again
  await page.unroute("**/api/boards/*/changes");
  const made = await boardOf(request, `${title} drawing`);
  await page.goto(`/#/boards/${made.id}`);
  await expect.poll(async () => JSON.stringify(await (await request.get(`/api/boards/${made.id}`)).json()), { timeout: 20_000 }).toContain("kept words");
});

test("Escape ends typing or a tool first, then closes, wherever the focus is", async ({ page, request }) => {
  const title = `Escape ${Date.now()}`;
  const { id } = await note(request, title);
  await insertDrawing(page, id);
  const reopen = () => page.getByRole("region", { name: "Boards in this note" }).getByText(`${title} drawing`).click();
  // after typing on a sticky
  await page.keyboard.press("n");
  await page.keyboard.type("words");
  await page.keyboard.press("Escape");
  await expect(drawingRegion(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(drawingRegion(page)).toHaveCount(0);
  // with a tool taken
  await reopen();
  await expect(page.getByRole("application", { name: "Board canvas" })).toBeVisible();
  await page.keyboard.press("p");
  await page.keyboard.press("Escape");
  await expect(drawingRegion(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(drawingRegion(page)).toHaveCount(0);
  // from the board's name field
  await reopen();
  await page.getByRole("textbox", { name: "Board title" }).click();
  await page.keyboard.press("Escape");
  await expect(drawingRegion(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(drawingRegion(page)).toHaveCount(0);
});

test("a lost answer makes no second drawing", async ({ page, request }) => {
  const title = `Lost ${Date.now()}`;
  const { id } = await note(request, title);
  let lost = false;
  await page.route("**/api/notes/*/drawing", async (r) => {
    if (lost) return r.continue();
    lost = true;
    await r.fetch(); // the server made it
    await r.abort("connectionreset");
  });
  await insertDrawing(page, id);
  expect((await boards(request)).filter((b) => b.title.startsWith(title)).map((b) => b.title)).toEqual([`${title} drawing`]);
});

const titleBox = (page: Page) => page.getByRole("textbox", { name: "Board title" });
const boardName = async (request: APIRequestContext, id: string) => (await boards(request)).find((b) => b.id === id)!.title;
const conflict = (page: Page) => page.getByText("This note changed somewhere else");
const stored = (page: Page) => page.evaluate(() => Object.entries(localStorage).map(([k, v]) => `${k}=${v}`).join("\n"));

test("a name is saved when the field is left, never at a pause", async ({ page, request }) => {
  const s = `${Date.now()}`;
  const board = (await (await request.post("/api/boards", { data: { title: `Kitchen ${s}` } })).json()) as { id: string };
  const { id } = await note(request, `Pause ${s}`);
  await request.patch(`/api/notes/${id}`, { data: { body: `[[board:Kitchen ${s}]]` } });
  await page.goto(`/#/boards/${board.id}`);
  await titleBox(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" [");
  await page.waitForTimeout(1500);
  // looking at another tab is not leaving the field
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.waitForTimeout(500);
  expect(await boardName(request, board.id)).toBe(`Kitchen ${s}`);
  expect(await stored(page)).toContain(`Kitchen ${s} [`); // kept here meanwhile
  await page.keyboard.press("Backspace");
  await page.keyboard.type("new");
  await page.keyboard.press("Enter");
  await expect.poll(() => bodyOf(request, id)).toContain(`[[board:Kitchen ${s} new]]`);

  // browser Back, and closing the tab, save it too
  await page.goto("/#/boards");
  await page.goto(`/#/boards/${board.id}`);
  await titleBox(page).fill(`Back ${s}`);
  await page.goBack();
  await expect.poll(() => bodyOf(request, id)).toContain(`[[board:Back ${s}]]`);
  await page.goto(`/#/boards/${board.id}`);
  await titleBox(page).fill(`Closed ${s}`);
  await page.close({ runBeforeUnload: true });
  await expect.poll(() => bodyOf(request, id)).toContain(`[[board:Closed ${s}]]`);
});

test("a locked board's half-typed name is not put into the browser's storage", async ({ page, request }) => {
  await openLock(request);
  const s = `${Date.now()}`;
  const board = (await (await request.post("/api/boards", { data: { title: `Sealed ${s}` } })).json()) as { id: string };
  expect((await request.post(`/api/boards/${board.id}/lock`)).ok()).toBe(true);
  await page.goto(`/#/boards/${board.id}`);
  await titleBox(page).fill(`Hidden words ${s}`);
  await page.waitForTimeout(300);
  expect(await stored(page)).not.toContain("Hidden words");
  await titleBox(page).press("Enter");
  await expect.poll(() => boardName(request, board.id)).toBe(`Hidden words ${s}`);
});

test("a name no link can hold is said as that", async ({ page, request }) => {
  const s = `${Date.now()}`;
  const board = (await (await request.post("/api/boards", { data: { title: `Plain ${s}` } })).json()) as { id: string };
  const { id } = await note(request, `Holds ${s}`);
  await request.patch(`/api/notes/${id}`, { data: { body: `[[board:Plain ${s}]]` } });
  await page.goto(`/#/boards/${board.id}`);
  await titleBox(page).fill(`Odd [${s}]`);
  await titleBox(page).press("Enter");
  await expect(page.getByText(`“Odd [${s}]” cannot be written in a link`)).toBeVisible();
  await titleBox(page).fill(`Fine ${s}`);
  await titleBox(page).press("Enter");
  await expect.poll(() => bodyOf(request, id)).toContain(`[[board:Fine ${s}]]`);
});

test("an open note follows a rename made elsewhere, typing and undo and all", async ({ page, request }) => {
  const s = `${Date.now()}`;
  const board = (await (await request.post("/api/boards", { data: { title: `First ${s}` } })).json()) as { id: string };
  const { id } = await note(request, `Open ${s}`);
  await request.patch(`/api/notes/${id}`, { data: { body: `Start [[board:First ${s}]]\n\nend\n` } });
  await page.goto(`/#/notes/${id}`);
  const last = page.locator(".ProseMirror p", { hasText: "end" });
  await last.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" typed before");
  await expect.poll(() => bodyOf(request, id)).toContain("end typed before");

  // dirty: the rename lands while words are still waiting to be saved
  await page.keyboard.type(" and after");
  await request.patch(`/api/boards/${board.id}`, { data: { title: `Second ${s}` } });
  await expect.poll(() => bodyOf(request, id)).toContain("end typed before and after");
  await expect(page.locator(".ProseMirror")).toContainText(`[[board:Second ${s}]]`);
  expect(await bodyOf(request, id)).toContain(`[[board:Second ${s}]]`);
  await expect(conflict(page)).toHaveCount(0);

  // clean: it arrives without a word, the caret stays, and undo still takes back what was typed
  await page.waitForTimeout(1000);
  await request.patch(`/api/boards/${board.id}`, { data: { title: `Third ${s}` } });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true })));
  await expect(page.locator(".ProseMirror")).toContainText(`[[board:Third ${s}]]`, { timeout: 15_000 });
  await page.keyboard.type("!");
  await expect.poll(() => bodyOf(request, id)).toContain("and after!");
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  await expect.poll(() => bodyOf(request, id)).not.toContain("and after");
  expect(await bodyOf(request, id)).toContain(`[[board:Third ${s}]]`);
  await expect(conflict(page)).toHaveCount(0);
});

test("after a cancel, the drawings already locked are named; a restored one follows its locked note", async ({ page, request }) => {
  await openLock(request);
  const title = `Halfway ${Date.now()}`;
  const { id } = await note(request, title);
  const one = (await (await request.post(`/api/notes/${id}/drawing`)).json()) as { board_id: string; title: string };
  const two = (await (await request.post(`/api/notes/${id}/drawing`)).json()) as { board_id: string; title: string };
  await page.goto(`/#/notes/${id}`);
  await page.route(`**/api/boards/${two.board_id}/lock`, (r) => r.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ detail: "disk is full" }) }));
  await page.getByRole("button", { name: "Lock", exact: true }).click();
  await page.getByRole("button", { name: "Lock all" }).click();
  await page.getByRole("dialog", { name: "Lock the note anyway?" }).getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByText(`Its drawing “${one.title}” is locked now.`)).toBeVisible();

  // the other one goes to the trash, the note is locked, the board comes back
  await request.delete(`/api/boards/${two.board_id}`);
  expect((await request.post(`/api/notes/${id}/lock`)).ok()).toBe(true);
  await page.goto("/#/boards");
  await page.locator(".trash-row", { hasText: two.title }).getByRole("button", { name: "Restore" }).click();
  await expect(page.getByText(`Its note is locked, so “${two.title}” is locked too`)).toBeVisible();
  expect((await boardOf(request, two.title)).locked).toBe(true);
});

test("locked notes that may hold an old name are mentioned once", async ({ page, request }) => {
  await openLock(request);
  const s = `${Date.now()}`;
  const board = (await (await request.post("/api/boards", { data: { title: `Once ${s}` } })).json()) as { id: string };
  await note(request, `Sealed once ${s}`, true); // the lock stays open: a link typed into it by hand is not indexed
  await page.goto(`/#/boards/${board.id}`);
  const said = page.getByText("Locked notes may still link to this board by its old name");
  await titleBox(page).fill(`Once more ${s}`);
  await titleBox(page).press("Enter");
  await expect(said).toBeVisible();
  await expect(said).toHaveCount(0, { timeout: 10_000 });
  await titleBox(page).fill(`Once again ${s}`);
  await titleBox(page).press("Enter");
  await expect.poll(() => boardName(request, board.id)).toBe(`Once again ${s}`);
  await page.waitForTimeout(800);
  await expect(said).toHaveCount(0);
});

test("a locked board's name, typed as the lock closed, is not blamed on the browser's storage", async ({ page, request }) => {
  await openLock(request);
  const s = `${Date.now()}`;
  const board = (await (await request.post("/api/boards", { data: { title: `Closing ${s}` } })).json()) as { id: string };
  expect((await request.post(`/api/boards/${board.id}/lock`)).ok()).toBe(true);
  await page.goto(`/#/boards/${board.id}`);
  await titleBox(page).fill(`Late name ${s}`);
  expect((await request.post("/api/lock/lock")).ok()).toBe(true);
  await titleBox(page).press("Enter");
  await expect(page.getByText("The name of a locked board is not kept in this browser")).toBeVisible();
  await expect(page.getByText("storage is full or switched off")).toHaveCount(0);
  await openLock(request);
  await page.locator("[data-sonner-toast]", { hasText: "not saved yet" }).getByRole("button", { name: "Retry" }).click();
  await expect.poll(() => boardName(request, board.id)).toBe(`Late name ${s}`);
});
