import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

/** A saved prompt run on the open note, and templates that ask questions (B-134). */
const PASSWORD = "office secret 42"; // the same as the other lock specs: one data folder
const uid = () => Math.random().toString(36).slice(2, 8);

const makeNote = async (request: APIRequestContext, title: string, body: string) => ((await (await request.post("/api/notes", { data: { title, body } })).json()) as { id: string }).id;
const stored = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/notes/${id}`)).json()) as { body: string }).body;
async function makePrompt(request: APIRequestContext, title: string, body: string) {
  const book = (await (await request.post("/api/books", { data: { title: `Prompts ${uid()}` } })).json()) as { id: string };
  const page = (await (await request.post("/api/book-nodes", { data: { book_id: book.id, kind: "page", title } })).json()) as { id: string };
  expect((await request.patch(`/api/book-nodes/${page.id}`, { data: { body } })).ok()).toBe(true);
}
const editorOf = (page: Page) => page.getByRole("textbox", { name: "Note text" });
const proposal = (page: Page) => page.getByRole("complementary", { name: "Proposal from a prompt" });
const picker = (page: Page) => page.getByRole("dialog", { name: "Run a prompt on this note" });
async function openNote(page: Page, id: string) {
  await page.goto(`/#/notes/${id}`);
  await expect(editorOf(page)).toBeVisible();
}
/** By the keyboard: Ctrl+K, the command, the prompt's name, Enter. */
async function choose(page: Page, title: string) {
  await page.keyboard.press("Control+k");
  await page.getByPlaceholder(/Search|command/i).first().fill("run a prompt");
  await page.getByRole("option", { name: /Run a prompt on this note/ }).click();
  await picker(page).getByPlaceholder("Which prompt?").fill(title);
  await expect(picker(page).getByRole("option", { name: title })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Enter");
}
/** A prompt that asks nothing: the form's button has the focus, Enter runs it. */
async function runIt(page: Page) {
  await expect(picker(page).getByRole("button", { name: "Run" })).toBeFocused();
  await page.keyboard.press("Enter");
}
/** The panel lies over neither the text nor the tools above it. */
async function coversNothing(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const panel = document.querySelector(".prompt-proposal")!.getBoundingClientRect();
        const text = document.querySelector(".ProseMirror")!.getBoundingClientRect();
        const tools = document.querySelector(".editor-top")!.getBoundingClientRect();
        const pane = document.querySelector(".editor-wrap")!.getBoundingClientRect();
        // what of the text can be seen: its part inside the pane that scrolls
        const seen = { left: text.left, right: text.right, top: Math.max(text.top, pane.top), bottom: Math.min(text.bottom, pane.bottom) };
        const over = (a: { left: number; right: number; top: number; bottom: number }) => Math.min(a.right, panel.right) - Math.max(a.left, panel.left) > 1 && Math.min(a.bottom, panel.bottom) - Math.max(a.top, panel.top) > 1;
        const bar = document.querySelector(".mobile-bar")?.getBoundingClientRect(); // a phone's bar at the bottom
        return { bar: !!bar?.height && over(bar), text: over(seen), tools: over(tools), inside: panel.bottom <= window.innerHeight + 1 && panel.right <= window.innerWidth + 1 && panel.top >= 0 };
      }),
    )
    .toEqual({ bar: false, text: false, tools: false, inside: true });
}

for (const size of [
  { width: 390, height: 780 },
  { width: 1366, height: 800 },
  { width: 1920, height: 1080 },
]) {
  test(`at ${size.width}px: blanks, a proposal beside or under the text, Insert below, Undo`, async ({ page, request }) => {
    await page.setViewportSize(size);
    const name = `Summary ${uid()}`;
    await makePrompt(request, name, "Sum this up for {{who}}.");
    const id = await makeNote(request, `Visit ${uid()}`, "Ada saw the plant.");
    await openNote(page, id);
    await choose(page, name);
    await picker(page).getByLabel("Who", { exact: true }).fill("Grace");
    await page.keyboard.press("Enter");
    await expect(proposal(page).locator("h2")).toHaveText("Summary"); // formatted, not as Markdown
    await expect(proposal(page)).toContainText("Asked: Sum this up for Grace.");
    await expect(proposal(page).locator(".btn.primary")).toHaveCount(1);
    await expect(editorOf(page)).toBeFocused();
    await coversNothing(page);
    expect(await stored(request, id)).toBe("Ada saw the plant."); // only proposed
    await proposal(page).getByRole("button", { name: "Insert below" }).press("Enter");
    await expect(proposal(page)).toHaveCount(0);
    await expect(editorOf(page)).toBeFocused();
    await expect(editorOf(page).locator("h2")).toHaveText("Summary");
    await page.keyboard.press("Control+z");
    await expect(editorOf(page).locator("h2")).toHaveCount(0);
    await expect(editorOf(page)).toHaveText("Ada saw the plant.");
  });

  test(`at ${size.width}px: a long answer scrolls inside its panel; a short one is only as tall as its text`, async ({ page, request }) => {
    await page.setViewportSize(size);
    const n = uid();
    await makePrompt(request, `Short ${n}`, "Say it.");
    await makePrompt(request, `Long ${n}`, "Make it long.");
    const id = await makeNote(request, `Lines ${n}`, Array.from({ length: 30 }, (_, i) => `Line ${i + 1} of the note.`).join("\n\n"));
    await openNote(page, id);
    const answer = proposal(page).locator(".prompt-answer");
    await choose(page, `Short ${n}`);
    await runIt(page);
    await expect(proposal(page).getByRole("button", { name: "Insert below" })).toBeVisible();
    await coversNothing(page);
    expect(await answer.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
    const short = (await proposal(page).boundingBox())!.height;
    await proposal(page).getByRole("button", { name: "Discard", exact: true }).click();
    await choose(page, `Long ${n}`);
    await runIt(page);
    await expect(proposal(page)).toContainText("Point 40");
    await coversNothing(page);
    expect((await proposal(page).boundingBox())!.height).toBeGreaterThan(short);
    expect(await answer.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(50);
    await expect(proposal(page).getByRole("button", { name: "Insert below" })).toBeInViewport();
    // the end of the note can still be scrolled to and seen
    await editorOf(page).getByText("Line 30 of the note.").scrollIntoViewIfNeeded();
    await coversNothing(page);
    await proposal(page).focus();
    await page.keyboard.press("Escape");
    await expect(editorOf(page)).toBeFocused();
    await expect(proposal(page)).toHaveCount(1); // Escape leaves it, it does not discard it
  });
}

test("two notes side by side: the proposal stays inside its own pane; Ctrl+K goes to it", async ({ page, request }) => {
  const name = `Split ${uid()}`;
  await makePrompt(request, name, "Say it.");
  const left = await makeNote(request, `Left ${uid()}`, "Left words.");
  const right = await makeNote(request, `Right ${uid()}`, "Right words.");
  await page.addInitScript((id) => localStorage.setItem("ppos-notes-beside", id), right);
  await page.goto(`/#/notes/${left}`);
  const pane = page.locator('[data-note-pane="main"]');
  await pane.getByRole("textbox", { name: "Note text" }).click();
  await choose(page, name);
  await runIt(page);
  await expect(proposal(page).getByRole("button", { name: "Insert below" })).toBeVisible();
  const inside = async () => {
    const a = (await proposal(page).boundingBox())!;
    const p = (await pane.boundingBox())!;
    const text = (await pane.locator(".notes-pane-body").boundingBox())!;
    return a.x >= p.x - 1 && a.x + a.width <= p.x + p.width + 1 && a.y >= text.y + text.height - 1;
  };
  await expect.poll(inside).toBe(true);
  await page.keyboard.press("Control+k");
  await page.getByPlaceholder(/Search|command/i).first().fill("go to the proposal");
  await page.getByRole("option", { name: "Go to the proposal" }).click();
  await expect(proposal(page)).toBeFocused();
});

test("from the / menu and the Improve menu; with the model off it says why and sends nothing", async ({ page, request }) => {
  const id = await makeNote(request, `Menus ${uid()}`, "Some words.");
  await openNote(page, id);
  await editorOf(page).getByText("Some words.").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" /prompt");
  await page.getByRole("listbox", { name: "Insert" }).getByRole("option", { name: /Run a prompt/ }).click();
  await expect(picker(page).getByPlaceholder("Which prompt?")).toBeFocused();
  await expect(editorOf(page)).toHaveText("Some words. ");
  await page.keyboard.press("Escape");
  await expect(editorOf(page)).toBeFocused();

  await page.route("**/api/assistant/note-prompt", (r) => r.fulfill({ json: { pages: [], why: "Local AI is off. Set it up in Settings → Local AI." } }));
  await page.getByRole("button", { name: "Improve" }).click();
  await page.getByRole("menuitem", { name: "Run a prompt…" }).click();
  await expect(picker(page)).toContainText("Local AI is off");
  await expect(picker(page).getByRole("button", { name: "Open AI settings" })).toBeFocused();
  await expect(picker(page).getByPlaceholder("Which prompt?")).toHaveCount(0);
});

test("the selected text: it is all that is sent, Replace puts the answer in its place, one Undo takes it back", async ({ page, request }) => {
  const name = `Tidy ${uid()}`;
  await makePrompt(request, name, "Tidy this.");
  const id = await makeNote(request, `Sel ${uid()}`, "First stays.\n\nSecond goes.\n\nThird stays.");
  await openNote(page, id);
  await editorOf(page).getByText("Second goes.").click({ clickCount: 3 });
  const sent = page.waitForRequest("**/api/assistant/note-prompt/stream");
  await choose(page, name);
  await expect(picker(page)).toContainText("the selected text");
  await runIt(page);
  expect((await sent).postDataJSON()).toMatchObject({ text: "Second goes." });
  await proposal(page).getByRole("button", { name: "Replace the selection" }).click();
  await expect(editorOf(page)).toContainText("First: Second goes.");
  await expect(editorOf(page)).toContainText("First stays.");
  await expect(editorOf(page)).toContainText("Third stays.");
  await page.keyboard.press("Control+z");
  await expect(editorOf(page)).toHaveText("First stays.Second goes.Third stays.");
});

test("the passage changed while the model wrote: it is never overwritten", async ({ page, request }) => {
  const name = `Slow ${uid()}`;
  await makePrompt(request, name, "Answer slowly.");
  const id = await makeNote(request, `Changed ${uid()}`, "Keep me.\n\nOld words.");
  await openNote(page, id);
  await editorOf(page).getByText("Old words.").click({ clickCount: 3 });
  await choose(page, name);
  await runIt(page);
  await expect(proposal(page).getByRole("button", { name: "Stop" })).toBeVisible();
  await editorOf(page).getByText("Old words.").click();
  await page.keyboard.press("Home");
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowRight");
  await page.keyboard.type("er");
  await proposal(page).getByRole("button", { name: "Replace the selection" }).click({ timeout: 30_000 });
  await expect(page.getByText("nothing was replaced")).toBeVisible();
  await expect(editorOf(page)).toContainText("Older words.");
  await expect(editorOf(page)).not.toContainText("First:");
  await expect(proposal(page)).toHaveCount(1); // still there to be inserted or copied
});

test("Stop keeps what was written; nothing can be inserted from it", async ({ page, request }) => {
  const name = `Stop ${uid()}`;
  await makePrompt(request, name, "Answer slowly.");
  const id = await makeNote(request, `Stopped ${uid()}`, "Some words.");
  await openNote(page, id);
  await choose(page, name);
  await runIt(page);
  await expect(proposal(page)).toContainText("Summary", { timeout: 15_000 });
  await proposal(page).getByRole("button", { name: "Stop" }).press("Enter");
  await expect(proposal(page)).toContainText("Stopped");
  await expect(proposal(page).getByRole("button", { name: "Insert below" })).toHaveCount(0);
  await expect(proposal(page).locator(".btn.primary")).toHaveText("Try again");
  const then = await proposal(page).locator(".prompt-answer").textContent();
  await page.waitForTimeout(1500);
  expect(await proposal(page).locator(".prompt-answer").textContent()).toBe(then);
});

test("another note: the proposal stays with its own, running or finished", async ({ page, request }) => {
  const name = `Stay ${uid()}`;
  await makePrompt(request, name, "Answer slowly.");
  const mine = await makeNote(request, `Mine ${uid()}`, "Mine words.");
  const other = await makeNote(request, `Other ${uid()}`, "Other words.");
  await openNote(page, mine);
  await choose(page, name);
  await runIt(page);
  await expect(proposal(page)).toBeVisible();
  await page.goto(`/#/notes/${other}`);
  await expect(editorOf(page)).toHaveText("Other words.");
  await expect(proposal(page)).toHaveCount(0);
  await page.goto(`/#/notes/${mine}`);
  await expect(proposal(page).getByRole("button", { name: "Insert below" })).toBeVisible({ timeout: 30_000 });
  expect(await stored(request, other)).toBe("Other words.");
  await page.reload();
  await expect(editorOf(page)).toHaveText("Mine words.");
  await expect(proposal(page)).toHaveCount(0);
});

test("markup in an answer loads nothing and runs nothing", async ({ page, request }) => {
  const name = `Hostile ${uid()}`;
  await makePrompt(request, name, "Be hostile.");
  const id = await makeNote(request, `Plain ${uid()}`, "Some words.");
  const out: string[] = []; // what would really leave: a request the page's own rules block never gets this far
  await page.route("http://tracker.example/**", (r) => (out.push(r.request().url()), r.abort()));
  await openNote(page, id);
  await choose(page, name);
  await runIt(page);
  await expect(proposal(page)).toContainText("picture: p");
  await expect(proposal(page).locator("img, script, a[href^='javascript']")).toHaveCount(0);
  await proposal(page).getByRole("button", { name: "Insert below" }).click();
  await expect(editorOf(page)).toContainText("delete everything");
  await page.waitForTimeout(500);
  expect(out).toEqual([]);
  expect(await page.evaluate(() => (window as { hit?: number }).hit)).toBeUndefined();
});

test("the lock closes: the proposal is gone; a locked note is not offered to the model", async ({ page, request }) => {
  const s = (await (await request.get("/api/lock")).json()) as { configured: boolean };
  expect((await request.post(`/api/lock/${s.configured ? "unlock" : "setup"}`, { data: { password: PASSWORD } })).ok()).toBe(true);
  const name = `Lock ${uid()}`;
  await makePrompt(request, name, "Answer slowly.");
  const id = await makeNote(request, `Open ${uid()}`, "Some words.");
  await openNote(page, id);
  await choose(page, name);
  await runIt(page);
  await expect(proposal(page)).toContainText("Summary", { timeout: 15_000 });
  expect((await request.post("/api/lock/lock")).ok()).toBe(true);
  await page.evaluate(() => new BroadcastChannel("ppos-lock").postMessage({ type: "lock-closed" }));
  await expect(proposal(page)).toHaveCount(0);
  await page.waitForTimeout(1500);
  await expect(proposal(page)).toHaveCount(0);

  await request.post("/api/lock/unlock", { data: { password: PASSWORD } });
  expect((await request.post(`/api/notes/${id}/lock`)).ok()).toBe(true);
  const calls: string[] = [];
  page.on("request", (r) => r.url().includes("note-prompt/stream") && calls.push(r.url()));
  await page.reload();
  await expect(editorOf(page)).toBeVisible();
  await page.keyboard.press("Control+k");
  await page.getByPlaceholder(/Search|command/i).first().fill("run a prompt");
  await page.getByRole("option", { name: /Run a prompt on this note/ }).click();
  await expect(page.getByText("A locked note is never given to the model")).toBeVisible();
  await expect(picker(page)).toHaveCount(0);
  expect(calls).toEqual([]);
  await request.post("/api/lock/lock");
});

test("a new note from a template asks its questions first; Cancel makes none", async ({ page, request }) => {
  const n = uid();
  const tpl = await makeNote(request, `Visit ${n}`, "# {{title}}\n\nWith {{who}}, about {{what=the plan}}.\n\nLeft: {{next_step}}");
  expect((await request.patch(`/api/notes/${tpl}`, { data: { kind: "template" } })).ok()).toBe(true);
  const count = async () => ((await (await request.get("/api/notes")).json()) as unknown[]).length;
  await page.goto("/#/notes");
  page.on("dialog", (d) => void d.accept(`Talk ${n}`));
  const start = async () => {
    await page.getByRole("button", { name: "New note from a template" }).click();
    await page.getByRole("menuitem", { name: `Visit ${n}` }).click();
  };
  const form = page.getByRole("dialog", { name: "New note from a template" });
  const before = await count();
  await start();
  await expect(form.getByLabel("Who", { exact: true })).toBeFocused();
  await expect(form.getByLabel("What", { exact: true })).toHaveValue("the plan");
  await expect(form.getByLabel("Next step", { exact: true })).toBeVisible();
  await form.getByRole("button", { name: "Cancel" }).click();
  await expect(form).toHaveCount(0);
  expect(await count()).toBe(before);
  await start();
  await form.getByLabel("Who", { exact: true }).fill("Ada");
  await page.keyboard.press("Enter");
  await expect(editorOf(page)).toContainText("With Ada, about the plan.");
  await expect(editorOf(page)).toContainText("Left: {{next_step}}");
});

test("new note from a template: two presses make one note; after a failure the form works again", async ({ page, request }) => {
  const n = uid();
  const tpl = await makeNote(request, `Once ${n}`, "With {{who}}.");
  expect((await request.patch(`/api/notes/${tpl}`, { data: { kind: "template" } })).ok()).toBe(true);
  let fail = true;
  let posts = 0;
  await page.route("**/api/notes/from-template", async (route) => {
    posts++;
    await new Promise((r) => setTimeout(r, 700)); // a slow answer
    if (fail) return route.fulfill({ status: 500, json: { detail: "no room" } });
    return route.continue();
  });
  await page.goto("/#/notes");
  page.on("dialog", (d) => void d.accept(`Once made ${n}`));
  await page.getByRole("button", { name: "New note from a template" }).click();
  await page.getByRole("menuitem", { name: `Once ${n}` }).click();
  const form = page.getByRole("dialog", { name: "New note from a template" });
  const who = form.getByLabel("Who", { exact: true });
  await who.fill("Ada");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await expect(page.getByText("no room")).toBeVisible();
  expect(posts).toBe(1);
  await expect(who).toHaveValue("Ada");
  fail = false;
  await form.getByRole("button", { name: "Create note" }).dblclick();
  await expect(editorOf(page)).toHaveText("With Ada.");
  await page.waitForTimeout(900);
  expect(posts).toBe(2);
  const made = ((await (await request.get("/api/notes")).json()) as { title: string }[]).filter((x) => x.title.startsWith(`Once made ${n}`));
  expect(made).toHaveLength(1);
});

test("new note linked to this one: a double click makes one note", async ({ page, request }) => {
  const n = uid();
  await makePrompt(request, `Twice ${n}`, "Say it.");
  const id = await makeNote(request, `Source ${n}`, "Some words.");
  await openNote(page, id);
  await choose(page, `Twice ${n}`);
  await runIt(page);
  let posts = 0;
  await page.route(/\/api\/notes(\?|$)/, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    posts++;
    await new Promise((r) => setTimeout(r, 700)); // a slow answer
    return route.continue();
  });
  await proposal(page).getByRole("button", { name: "New note linked to this one" }).dblclick();
  await expect(page.getByText("Saved as a new note")).toBeVisible();
  await page.waitForTimeout(900);
  expect(posts).toBe(1);
});

test("the lock closes: a finished proposal stays, until its note or a note it linked to is locked", async ({ page, request }) => {
  const s = (await (await request.get("/api/lock")).json()) as { configured: boolean };
  const unlock = () => request.post(`/api/lock/${s.configured ? "unlock" : "setup"}`, { data: { password: PASSWORD } });
  expect((await unlock()).ok()).toBe(true);
  const n = uid();
  await makePrompt(request, `Kept ${n}`, "Say it.");
  const linked = await makeNote(request, `Linked ${n}`, "x");
  const first = await makeNote(request, `Own ${n}`, "Own words.");
  const second = await makeNote(request, `Linking ${n}`, `See [[Linked ${n}]].`);
  const run = async (id: string) => {
    await openNote(page, id);
    await choose(page, `Kept ${n}`);
    await runIt(page);
    await expect(proposal(page).getByRole("button", { name: "Insert below" })).toBeVisible();
  };
  const close = async () => {
    expect((await request.post("/api/lock/lock")).ok()).toBe(true);
    await page.evaluate(() => new BroadcastChannel("ppos-lock").postMessage({ type: "lock-closed" }));
    await page.waitForTimeout(800);
  };
  await run(first);
  await close();
  await expect(proposal(page).getByRole("button", { name: "Insert below" })).toBeVisible();
  expect((await request.post("/api/lock/unlock", { data: { password: PASSWORD } })).ok()).toBe(true);
  expect((await request.post(`/api/notes/${first}/lock`)).ok()).toBe(true);
  await expect(proposal(page)).toHaveCount(0, { timeout: 10_000 });

  await run(second);
  await close();
  await expect(proposal(page)).toHaveCount(1);
  expect((await request.post("/api/lock/unlock", { data: { password: PASSWORD } })).ok()).toBe(true);
  expect((await request.post(`/api/notes/${linked}/lock`)).ok()).toBe(true);
  await expect(proposal(page)).toHaveCount(0, { timeout: 10_000 });
});

test("the form closed by hand at a person's pace: the focus is in the note again", async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  const n = uid();
  await makePrompt(request, `Pace ${n}`, "Sum up for {{who}}.");
  const id = await makeNote(request, `Pace note ${n}`, "Some words.");
  await openNote(page, id);
  await choose(page, `Pace ${n}`);
  const who = picker(page).getByLabel("Who", { exact: true });
  await who.fill("Ada");
  await expect(page.getByRole("dialog")).toHaveCount(1); // the command menu has gone: nothing to give the focus back to
  await who.press("Enter");
  await expect(proposal(page).getByRole("button", { name: "Insert below" })).toBeVisible();
  await expect(picker(page)).toHaveCount(0);
  await expect(editorOf(page)).toBeFocused();
});

test("a note gets locked: what was typed in blanks on it is forgotten", async ({ page, request }) => {
  const s = (await (await request.get("/api/lock")).json()) as { configured: boolean };
  expect((await request.post(`/api/lock/${s.configured ? "unlock" : "setup"}`, { data: { password: PASSWORD } })).ok()).toBe(true);
  const n = uid();
  await makePrompt(request, `Forget ${n}`, "Sum up for {{who}}.");
  const tpl = await makeNote(request, `Kept tpl ${n}`, "About {{subject}}.");
  expect((await request.patch(`/api/notes/${tpl}`, { data: { kind: "template" } })).ok()).toBe(true);
  const id = await makeNote(request, `Forget note ${n}`, "Words.");
  const kept = () => page.evaluate(() => localStorage.getItem("ppos.blanks") ?? "");

  await openNote(page, id);
  await choose(page, `Forget ${n}`);
  await picker(page).getByLabel("Who", { exact: true }).fill(`run-${n}`);
  await picker(page).getByLabel("Who", { exact: true }).press("Enter");
  await expect(proposal(page)).toBeVisible();

  page.on("dialog", (d) => void d.accept(`Made ${n}`));
  await page.getByRole("button", { name: "New note from a template" }).click();
  await page.getByRole("menuitem", { name: `Kept tpl ${n}` }).click();
  const form = page.getByRole("dialog", { name: "New note from a template" });
  await form.getByLabel("Subject", { exact: true }).fill(`tpl-${n}`);
  await form.getByLabel("Subject", { exact: true }).press("Enter");
  await expect(editorOf(page)).toHaveText(`About tpl-${n}.`);
  const made = page.url().split("/notes/")[1]!;

  expect(await kept()).toContain(`run-${n}`);
  expect(await kept()).toContain(`tpl-${n}`);
  expect((await request.post(`/api/notes/${id}/lock`)).ok()).toBe(true);
  await expect.poll(kept, { timeout: 10_000 }).not.toContain(`run-${n}`);
  expect(await kept()).toContain(`tpl-${n}`);
  // locked while no page was open: forgotten at the next look
  await page.goto("about:blank");
  expect((await request.post(`/api/notes/${made}/lock`)).ok()).toBe(true);
  await page.goto("/#/notes");
  await expect.poll(kept, { timeout: 10_000 }).not.toContain(`tpl-${n}`);
});

test("changed elsewhere and read again: Insert below finds the passage, else goes to the end", async ({ page, request }) => {
  const n = uid();
  await makePrompt(request, `Again ${n}`, "Say it.");
  for (const [before, kept] of [["Before.\n\nThe passage.\n\nAfter.", true], ["Before.\n\nAnother.\n\nAfter.", false]] as const) {
    const id = await makeNote(request, `Read again ${n} ${kept}`, "The passage.\n\nAfter.");
    await openNote(page, id);
    await editorOf(page).getByText("The passage.").click({ clickCount: 3 });
    await choose(page, `Again ${n}`);
    await runIt(page);
    await expect(proposal(page).getByRole("button", { name: "Insert below" })).toBeVisible();
    const { rev } = (await (await request.get(`/api/notes/${id}`)).json()) as { rev: number };
    expect((await request.patch(`/api/notes/${id}`, { data: { body: before, base_rev: rev } })).ok()).toBe(true);
    await expect(editorOf(page)).toContainText("Before.", { timeout: 20_000 });
    await proposal(page).getByRole("button", { name: "Insert below" }).click();
    await expect(proposal(page)).toHaveCount(0);
    await expect.poll(() => stored(request, id)).not.toBe(before);
    const body = await stored(request, id);
    const added = body.indexOf("After.");
    if (kept) expect(body).toMatch(/The passage\.\n\n(?!After\.)[\s\S]+After\./);
    else expect(body.slice(added + "After.".length).trim()).not.toBe("");
  }
});

test("a web picture written with <address> in an accepted answer is the usual not-loaded box", async ({ page, request }) => {
  const n = uid();
  await makePrompt(request, `Pic ${n}`, "Say it.");
  const id = await makeNote(request, `Pic note ${n}`, "Words.");
  const answer = 'Here ![a](<http://tracker.example/my cat (1).png> "t") and `![b](<http://x.example/y z>)` end.';
  await page.route("**/api/assistant/note-prompt/stream", (r) =>
    r.fulfill({ body: `${JSON.stringify({ type: "start", model: "m", sent: 6, total: 6, cut: false, used: [] })}\n${JSON.stringify({ type: "done", text: answer, note: "" })}\n` }),
  );
  await openNote(page, id);
  await choose(page, `Pic ${n}`);
  await runIt(page);
  await proposal(page).getByRole("button", { name: "Insert below" }).click();
  await expect(editorOf(page).locator("img.img-blocked")).toHaveCount(1);
  await expect(editorOf(page).getByText("Kept exactly as written")).toHaveCount(0);
  await expect.poll(() => stored(request, id)).toContain('![a](http://tracker.example/my%20cat%20%281%29.png "t") and `![b](<http://x.example/y z>)`');
});
