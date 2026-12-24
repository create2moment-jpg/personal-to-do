import { expect, type Page, test } from "@playwright/test";

/* An Undo that can take a while says so at once and turns into its answer (lib/sayAtOnce). The pressed message is gone
   with the click, so without it there is nothing on screen until the server answers. */

const stamp = () => `${Date.now()}${Math.floor(Math.random() * 1000)}`;
const message = (page: Page, text: string) => page.locator("[data-sonner-toast]", { hasText: text });
const note = async (page: Page, title: string, body: string) => (await (await page.request.post("/api/notes", { data: { title, body } })).json()) as { id: string };
const bodyOf = async (page: Page, id: string) => ((await (await page.request.get(`/api/notes/${id}`)).json()) as { body: string }).body;

/** Holds the call back until released. */
async function hold(page: Page, url: string) {
  let release = () => {};
  const held = new Promise<void>((done) => (release = done));
  await page.route(url, async (route) => {
    await held;
    await route.continue();
  });
  return () => release();
}

/** The server does it, the page never hears: for the first `times` calls. */
async function lose(page: Page, url: string, times = Infinity) {
  let n = 0;
  await page.route(url, async (route) => {
    if ((n += 1) > times) return route.continue();
    await route.fetch();
    await route.abort();
  });
}

const undo = (page: Page, said: string) => message(page, said).getByRole("button", { name: "Undo", exact: true }).click();

/** The waiting message is there, cannot be closed, and turns into the answer with a way to look. */
async function answers(page: Page, waiting: string, release: () => void, answer: string) {
  const at = message(page, waiting);
  await expect(at).toBeVisible();
  await expect(at.getByRole("button", { name: "Close toast" })).toHaveCount(0); // closing it would swallow the answer
  release();
  await expect(message(page, answer)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(waiting)).toHaveCount(0);
  await expect(message(page, answer).getByRole("button", { name: "Open", exact: true })).toBeVisible();
}

// ---------------------------------------------------------------- moved text
const MOVE = "**/api/notes/content/undo";

async function moved(page: Page) {
  const tag = stamp();
  const source = await note(page, `Long ${tag}`, `keep\n\nfirst ${tag}\n\nsecond\n\nlast\n`);
  await page.goto(`/#/notes/${source.id}`);
  const editor = page.locator(".ProseMirror").first();
  await editor.getByText(`first ${tag}`).click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Shift+End");
  await page.getByRole("button", { name: "Move these blocks to a note" }).click();
  const dialog = page.getByRole("dialog", { name: "Move to note" });
  await dialog.getByRole("checkbox").uncheck();
  await dialog.getByRole("option", { name: `New note from this: “first ${tag}”` }).click();
  await expect(page.getByText(`Moved to “first ${tag}”`)).toBeVisible();
  return { source, tag };
}

test("undo of moved text: says it is at work, then the answer", async ({ page }) => {
  const { tag } = await moved(page);
  const release = await hold(page, MOVE);
  await undo(page, `Moved to “first ${tag}”`);
  await answers(page, "Putting the text back…", release, "Both notes are as they were");
});

test("undo of moved text: a lost answer is asked for again, and nothing says it was not undone", async ({ page }) => {
  const { source, tag } = await moved(page);
  await lose(page, MOVE, 2);
  await undo(page, `Moved to “first ${tag}”`);
  await expect(message(page, "No answer from the app")).toBeVisible({ timeout: 30_000 });
  await expect(message(page, "Both notes are as they were")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Not undone")).toHaveCount(0);
  await expect(page.getByText("No answer from the app")).toHaveCount(0);
  expect(await bodyOf(page, source.id)).toContain(`first ${tag}`);
});

// ---------------------------------------------------------------- added text
async function added(page: Page) {
  const tag = stamp();
  const target = await note(page, `Journal ${tag}`, "what was there");
  await page.goto("/#/scratch");
  await page.getByRole("textbox", { name: /Scratchpad text/ }).fill(`from the pad ${tag}`);
  await page.getByRole("button", { name: "Make…" }).click();
  await page.getByRole("menuitem", { name: /Add to an existing note/ }).click();
  const dialog = page.getByRole("dialog", { name: "Add to a note" });
  await dialog.getByPlaceholder("Add to which note?").fill(`Journal ${tag}`);
  await page.getByRole("option", { name: `Journal ${tag}` }).click();
  await expect(page.getByText(`Added to “Journal ${tag}”`)).toBeVisible();
  return { target, tag };
}

test("undo of an added text: says it is at work, then the answer", async ({ page }) => {
  const { target, tag } = await added(page);
  const release = await hold(page, MOVE);
  await undo(page, `Added to “Journal ${tag}”`);
  await answers(page, "Taking the text out…", release, "Taken out again");
  expect(await bodyOf(page, target.id)).toBe("what was there");
});

test("undo of an added text: while the app gives no answer it says so, then that it is out", async ({ page }) => {
  const { target, tag } = await added(page);
  await lose(page, MOVE, 2);
  await undo(page, `Added to “Journal ${tag}”`);
  await expect(message(page, "No answer from the app")).toBeVisible({ timeout: 30_000 });
  await expect(message(page, "Taken out again")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Not undone")).toHaveCount(0);
  await expect(page.getByText("No answer from the app")).toHaveCount(0);
  expect(await bodyOf(page, target.id)).toBe("what was there");
});

// ---------------------------------------------------------------- what a board's stickies made
const OUTCOME = "**/api/boards/outcomes/undo";

async function turned(page: Page) {
  const title = `Heron ${stamp()}`;
  const board = (await (await page.request.post("/api/boards", { data: { title } })).json()) as { id: string };
  const sticky = { id: "a", kind: "sticky", x: 300, y: 100, w: 180, h: 120, text: `Pack ${title}`, color: "yellow" };
  expect((await page.request.post(`/api/boards/${board.id}/changes`, { data: { upserts: [sticky] } })).ok()).toBe(true);
  await page.goto(`/#/boards/${board.id}`);
  await page.locator('.board-stage [data-item="a"]').click({ position: { x: 20, y: 90 } });
  await page.getByRole("button", { name: "Turn into…" }).click();
  const dialog = page.getByRole("dialog", { name: "Turn into…" });
  await dialog.getByRole("button", { name: "A project" }).click();
  await dialog.getByRole("button", { name: "Make the project with 1 task" }).click();
  await expect(page.getByText(`Project “${title}” made with 1 task`)).toBeVisible();
  return { id: board.id, said: `Project “${title}” made` };
}

test("undo of what a board made: says it is at work, then the answer", async ({ page }) => {
  const { said } = await turned(page);
  const release = await hold(page, OUTCOME);
  await undo(page, said);
  const at = message(page, "Taking it back…");
  await expect(at).toBeVisible();
  await expect(at.getByRole("button", { name: "Close toast" })).toHaveCount(0);
  release();
  await expect(message(page, "Taken back")).toBeVisible({ timeout: 30_000 }); // on the board itself: nothing to open
  await expect(page.getByText("Taking it back…")).toHaveCount(0);
});

test("undo of what a board made: a lost answer does not claim nothing happened, and asking again is safe", async ({ page }) => {
  const { said } = await turned(page);
  await lose(page, OUTCOME, 1);
  await undo(page, said);
  const lost = message(page, "No answer came: it may have been taken back");
  await expect(lost).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Not taken back")).toHaveCount(0);
  await lost.getByRole("button", { name: "Undo again" }).click();
  await expect(message(page, "Taken back")).toBeVisible({ timeout: 30_000 });
});

// ---------------------------------------------------------------- an open point
const MARK = "**/api/notes/marks/done";

async function settled(page: Page) {
  const tag = stamp();
  const made = await note(page, `Marks ${tag}`, `- [ ] {question} ask about ${tag}\n`);
  await page.goto("/#/notes/marks");
  await page.locator(".op-group", { hasText: `Marks ${tag}` }).getByRole("button", { name: "Question" }).click();
  await expect(message(page, `ask about ${tag}`)).toBeVisible();
  return { id: made.id, tag };
}

test("marking a point back: says it is at work, then that it worked", async ({ page }) => {
  const { id, tag } = await settled(page);
  const release = await hold(page, MARK);
  await undo(page, `ask about ${tag}`);
  await answers(page, "Putting the mark back…", release, "Marked open again");
  await expect.poll(() => bodyOf(page, id)).toContain(`{question} ask about`);
});

test("marking a point back: a lost answer does not claim nothing was written", async ({ page }) => {
  const { id, tag } = await settled(page);
  await lose(page, MARK);
  await undo(page, `ask about ${tag}`);
  const lost = message(page, "No answer came: it may have been changed back");
  await expect(lost).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/Nothing was written|Not undone/)).toHaveCount(0);
  await lost.getByRole("button", { name: "Open", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`#/notes/${id}`));
});

// ---------------------------------------------------------------- closed while waiting
/** Waits until the message can be closed (about 8 s), and closes it. */
async function closeWaiting(page: Page, waiting: string) {
  const at = message(page, waiting);
  await expect(at).toBeVisible();
  await expect(at.getByRole("button", { name: "Close", exact: true })).toHaveCount(0);
  await at.getByRole("button", { name: "Close", exact: true }).click({ timeout: 20_000 });
  await expect(page.getByText(waiting)).toHaveCount(0);
}

test("closed while waiting: the answer comes back as a new message", async ({ page }) => {
  const { id, tag } = await settled(page);
  const release = await hold(page, MARK);
  await undo(page, `ask about ${tag}`);
  await closeWaiting(page, "Putting the mark back…");
  release();
  await page.mouse.move(0, 0); // a message under the pointer stays
  const answer = message(page, "Marked open again");
  await expect(answer).toBeVisible({ timeout: 30_000 });
  await expect(answer.getByRole("button", { name: "Open", exact: true })).toBeVisible();
  await expect(answer).toHaveCount(0, { timeout: 15_000 }); // and it goes by itself, like one that was not closed
  await expect.poll(() => bodyOf(page, id)).toContain(`{question} ask about`);
});

test("closed while waiting: a lost answer comes back too", async ({ page }) => {
  const { tag } = await settled(page);
  let release = () => {};
  const held = new Promise<void>((done) => (release = done));
  await page.route(MARK, async (route) => {
    await held;
    await route.fetch();
    await route.abort();
  });
  await undo(page, `ask about ${tag}`);
  await closeWaiting(page, "Putting the mark back…");
  release();
  await expect(message(page, "No answer came: it may have been changed back")).toBeVisible({ timeout: 30_000 });
});
