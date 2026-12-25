import { expect, test, type Page, type Route } from "@playwright/test";

// B-180, step 3: preparing a review or development dialogue
const PASSWORD = "office secret 42"; // the same as the other lock specs: one data folder

const day = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const occasion = async (page: Page, title: string, extra: Record<string, unknown> = {}) =>
  ((await (await page.request.post("/api/dialogues", { data: { id: `d${Math.random().toString(36).slice(2, 14)}`, title, day: day(20), ...extra } })).json()) as { id: string }).id;
const task = async (page: Page, title: string) => {
  const made = (await (await page.request.post("/api/tasks", { data: { title } })).json()) as { id: string };
  await page.request.patch(`/api/tasks/${made.id}`, { data: { status: "done" } });
};
const read = async (page: Page, id: string) =>
  (await (await page.request.get(`/api/dialogues/${id}`)).json()) as { content: { items: { text: string }[] } | null; note: { id: string | null; state: string } };

test("made by keyboard, lines chosen and ordered, typed text kept, one page with Undo, agreements next time", async ({ page }) => {
  const stamp = Date.now();
  await task(page, `Shipped the model ${stamp}`);
  await page.goto("/#/reviews");
  await page.getByRole("button", { name: "Dialogues" }).click();
  await page.getByRole("button", { name: "New review or dialogue" }).click();
  const form = page.getByRole("dialog", { name: "New review or dialogue" });
  await expect(form.getByLabel("Title")).toBeFocused();
  await page.keyboard.type(`Spring talk ${stamp}`);
  await form.getByRole("button", { name: "Create" }).dblclick();
  await expect(page.getByRole("textbox", { name: "Title", exact: true })).toHaveValue(`Spring talk ${stamp}`);
  const all = (await (await page.request.get("/api/dialogues")).json()) as { id: string; title: string }[];
  expect(all.filter((d) => d.title === `Spring talk ${stamp}`)).toHaveLength(1);
  const id = all.find((d) => d.title === `Spring talk ${stamp}`)!.id;

  const holds = page.getByRole("region", { name: "What the period holds" });
  const bring = page.getByRole("region", { name: "What I bring" });
  await holds.getByRole("button", { name: `Bring: Shipped the model ${stamp}` }).dblclick();
  await expect(holds.getByRole("button", { name: `Chosen: Shipped the model ${stamp}` })).toBeVisible();
  await bring.getByLabel("A line of your own").fill(`Helped Sam grow ${stamp}`);
  await bring.getByLabel("A line of your own").press("Enter");
  await bring.getByLabel("A line of your own").press("Enter");
  await expect(bring.getByRole("listitem")).toHaveCount(2);

  // the order, by keyboard
  await bring.getByRole("button", { name: `Move: Helped Sam grow ${stamp}`, exact: true }).focus();
  await page.keyboard.press("Space");
  await page.waitForTimeout(150);
  await page.keyboard.press("ArrowUp");
  await page.waitForTimeout(250);
  await page.keyboard.press("Space");
  await expect.poll(async () => (await read(page, id)).content!.items.map((i) => i.text)).toEqual([`Helped Sam grow ${stamp}`, `Shipped the model ${stamp}`]);

  // typed, and the page reloaded at once
  const first = bring.getByRole("listitem").first();
  await first.getByLabel("What it changed").fill(`Sam runs the reviews ${stamp}`);
  await page.getByLabel("What I want to ask").fill(`time for research ${stamp}`);
  await page.reload();
  await expect(bring.getByRole("listitem").first().getByLabel("What it changed")).toHaveValue(`Sam runs the reviews ${stamp}`);
  await expect(page.getByLabel("What I want to ask")).toHaveValue(`time for research ${stamp}`);

  // removed and brought back with all of its fields
  await bring.getByRole("button", { name: `Remove: Helped Sam grow ${stamp}` }).click();
  await expect(bring.getByRole("listitem")).toHaveCount(1);
  await page.locator("[data-sonner-toast]").filter({ hasText: "Line removed" }).getByRole("button", { name: "Undo" }).click();
  await expect(bring.getByRole("listitem").first().getByLabel("What it changed")).toHaveValue(`Sam runs the reviews ${stamp}`);

  await page.getByLabel("What I want to agree on").fill(`a course ${stamp}`);
  await page.getByRole("button", { name: "Make the page" }).dblclick();
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "Made" })).toBeVisible();
  const note = (await read(page, id)).note.id!;
  const body = async () => ((await (await page.request.get(`/api/notes/${note}`)).json()) as { body: string }).body;
  expect(await body()).toContain(`Sam runs the reviews ${stamp}`);
  expect((await body()).split(`Helped Sam grow ${stamp}`)).toHaveLength(2);
  const titles = (await (await page.request.get("/api/notes/titles")).json()) as { title: string }[];
  expect(titles.filter((n) => n.title.startsWith(`Spring talk ${stamp}`))).toHaveLength(1);

  // added to, taken back, added again
  await page.getByLabel("What I want to ask").fill(`time for research ${stamp}\nmentoring ${stamp}`);
  await page.getByRole("button", { name: "Add to the page" }).click();
  await expect.poll(body).toContain(`mentoring ${stamp}`);
  await page.locator("[data-sonner-toast]").filter({ hasText: "Added to" }).getByRole("button", { name: "Undo" }).click();
  await expect.poll(body).not.toContain(`mentoring ${stamp}`);
  await page.getByRole("button", { name: "Add to the page" }).click();
  await expect.poll(body).toContain(`mentoring ${stamp}`);

  // taken out of the page: not written again unless ticked
  await page.request.patch(`/api/notes/${note}`, { data: { body: (await body()).replace(`- mentoring ${stamp}\n`, "") } });
  await page.reload();
  const gone = page.getByRole("region", { name: "Was in the note" });
  await expect(gone.getByRole("checkbox", { name: `mentoring ${stamp}` })).not.toBeChecked();
  await page.getByRole("button", { name: "Add to the page" }).click();
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "up to date" })).toBeVisible();
  expect(await body()).not.toContain(`mentoring ${stamp}`);
  await gone.getByRole("checkbox", { name: `mentoring ${stamp}` }).click();
  await expect(gone.getByRole("checkbox", { name: `mentoring ${stamp}` })).toBeChecked();
  await page.getByRole("button", { name: "Add to the page" }).click();
  await expect.poll(body).toContain(`mentoring ${stamp}`);
  await expect(gone).toHaveCount(0);

  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.getByRole("button", { name: "Copy as text" }).click();
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "Copied" })).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain("What it changed: Sam runs the reviews");
  expect(copied).not.toContain("##");

  // the conversation: an agreement is a checklist line of the page, and the next one starts with it
  await page.request.patch(`/api/notes/${note}`, { data: { body: (await body()).replace("## Agreed", `## Agreed\n\n- [x] pair on reviews ${stamp}`) } });
  const next = await occasion(page, `Autumn talk ${stamp}`, { day: day(200) });
  await page.goto(`/#/reviews/d-${next}`);
  await expect(page.getByRole("region", { name: "Agreed last time" })).toContainText(`pair on reviews ${stamp}`);

  await page.getByRole("button", { name: "Delete this dialogue" }).click();
  await expect(page.getByRole("button", { name: new RegExp(`Autumn talk ${stamp}`) })).toHaveCount(0);
  await page.locator("[data-sonner-toast]").filter({ hasText: "Deleted" }).getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("textbox", { name: "Title", exact: true })).toHaveValue(`Autumn talk ${stamp}`);

  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(`/#/reviews/d-${id}`);
  await expect(page.getByRole("button", { name: "Add to the page" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("locked with its page, also while open elsewhere: none of the typed text is shown or kept in the browser", async ({ page }) => {
  const stamp = Date.now();
  const { configured } = (await (await page.request.get("/api/lock")).json()) as { configured: boolean };
  await page.request.post(configured ? "/api/lock/unlock" : "/api/lock/setup", { data: { password: PASSWORD } });
  const id = await occasion(page, `Private ${stamp}`);
  await page.request.post(`/api/dialogues/${id}/items`, { data: { id: `p${stamp}`, kind: "own", text: `my private line ${stamp}` } });
  await page.goto(`/#/reviews/d-${id}`);
  await page.getByLabel("What I want to ask").fill(`private question ${stamp}`);
  await page.getByRole("button", { name: "Make the page" }).click();
  await expect(page.getByRole("button", { name: "Add to the page" })).toBeVisible();
  const note = (await read(page, id)).note.id!;

  // a save that cannot arrive: the text is in this browser only
  await page.route(`**/api/dialogues/${id}/field*`, (r) => (r.request().method() === "PUT" ? r.abort() : r.continue()));
  await page.getByLabel("What I want to agree on").fill(`private unsent ${stamp}`);
  await expect.poll(() => page.evaluate(() => JSON.stringify(localStorage))).toContain("private unsent");

  const other = await page.context().newPage();
  await other.goto(`/#/notes/${note}`);
  await other.getByRole("button", { name: "Lock", exact: true }).click();
  // open and unlocked: shown, not to be changed, and no copy stays in the browser
  await expect(page.getByText("The page is locked. To change what is here")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByLabel("What I want to ask")).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => JSON.stringify(localStorage))).not.toContain("private unsent");
  await other.request.post("/api/lock/lock");
  await page.unroute(`**/api/dialogues/${id}/field*`);
  // refused now: the text stays in a field, is said to be not saved, can be copied, and leaving asks first
  const unsent = page.getByRole("region", { name: "Not saved" });
  await expect(unsent.getByLabel("What I want to agree on")).toHaveValue(`private unsent ${stamp}`, { timeout: 20_000 });
  await expect(unsent).toContainText("Not saved: this page is locked");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await unsent.getByRole("button", { name: "Copy" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(`private unsent ${stamp}`);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain("private unsent");
  let asked = "";
  page.once("dialog", (d) => ((asked = d.type()), void d.accept()));
  await page.reload();
  expect(asked).toBe("beforeunload");
  await expect(page.getByText("What you typed here is locked with its page.")).toBeVisible();
  await expect(page.locator("body")).not.toContainText(`private question ${stamp}`);
  await expect(page.locator("body")).not.toContainText(`my private line ${stamp}`);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain("private question");
  await other.close();
  await page.request.post("/api/lock/unlock", { data: { password: PASSWORD } });
});

test("reached from the preparation sheet, from Ctrl+K, and in Today when two weeks away", async ({ page }) => {
  const stamp = Date.now();
  const at = new Date(Date.now() + 3 * 86_400_000).toISOString();
  await page.request.post("/api/meetings", { data: { title: `Yearly ${stamp}`, start_at: at, minutes: 30, people: [`Lead ${stamp}`] } });
  const people = (await (await page.request.get("/api/people")).json()) as { id: string; name: string }[];
  await page.goto(`/#/people/${people.find((p) => p.name === `Lead ${stamp}`)!.id}`);
  await page.getByRole("button", { name: "Prepare", exact: true }).click();
  await page.getByRole("dialog", { name: "Prepare" }).getByRole("button", { name: "This is a review or dialogue" }).dblclick();
  await expect(page.getByRole("textbox", { name: "Title", exact: true })).toHaveValue(`Yearly ${stamp}`);
  await expect(page.getByRole("dialog", { name: "Prepare" })).toHaveCount(0);
  const mine = async () => ((await (await page.request.get("/api/dialogues")).json()) as { title: string }[]).filter((d) => d.title === `Yearly ${stamp}`);
  expect(await mine()).toHaveLength(1);

  await page.goto("/#/today");
  await page.getByRole("button", { name: new RegExp(`Yearly ${stamp}.*prepare`) }).click();
  await expect(page.getByRole("textbox", { name: "Title", exact: true })).toHaveValue(`Yearly ${stamp}`);

  await page.getByRole("button", { name: /Search or jump to/ }).click();
  await expect(page.getByPlaceholder(/^Search, or do/)).toBeFocused();
  await page.keyboard.type(`Yearly ${stamp}`);
  await expect(page.getByRole("option", { name: new RegExp(`Yearly ${stamp}`) }).first()).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /Search or jump to/ }).click();
  await expect(page.getByPlaceholder(/^Search, or do/)).toBeFocused();
  await page.keyboard.type("new review or dialogue");
  await page.getByRole("option", { name: "New review or dialogue" }).click();
  await expect(page.getByRole("dialog", { name: "New review or dialogue" })).toBeVisible();
});

test("too narrow for two columns: one part at a time, each keeps its place, the page's buttons stay in reach", async ({ page }) => {
  const stamp = Date.now();
  for (let i = 0; i < 12; i++) await task(page, `Narrow ${i} ${stamp}`);
  const id = await occasion(page, `Narrow talk ${stamp}`);
  for (const width of [1366, 390]) {
    await page.setViewportSize({ width, height: 700 });
    await page.goto(`/#/reviews/d-${id}`);
    const parts = page.getByRole("group", { name: "Part" });
    const holds = page.getByRole("region", { name: "What the period holds" });
    const bring = page.getByRole("region", { name: "What I bring" });
    const make = page.getByRole("button", { name: /Make the page|Add to the page/ });
    await expect(holds).toBeVisible();
    await expect(bring).toBeHidden();
    await expect(make).toBeInViewport();
    if (width < 500) {
      // the usual gap above the bar of a small window, scrolled to any place
      const gap = async () => (await page.getByRole("navigation", { name: "Mobile navigation" }).boundingBox())!.y - (await make.boundingBox().then((b) => b!.y + b!.height));
      expect(await gap()).toBeGreaterThanOrEqual(8);
    }
    const before = await page.locator(".dlg-bring .dlg-item").count();
    const line = holds.getByRole("button", { name: /^Bring: / }).last();
    await line.scrollIntoViewIfNeeded();
    const scrolled = () => page.locator(".editor-wrap").evaluate((e) => e.scrollTop);
    await line.click();
    await expect(parts.getByRole("button", { name: /^What I bring · [1-9]/ })).toBeVisible();
    const place = await scrolled();
    expect(place).toBeGreaterThan(0);
    await parts.getByRole("button", { name: /^What I bring/ }).click();
    await expect(bring).toBeVisible();
    await expect(holds).toBeHidden();
    await expect(bring.locator(".dlg-item")).toHaveCount(before + 1);
    await expect(make).toBeInViewport();
    await parts.getByRole("button", { name: "The period" }).click();
    expect(Math.abs((await scrolled()) - place)).toBeLessThan(3);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
  // wide: both, and no switch
  await page.setViewportSize({ width: 1920, height: 1000 });
  await expect(page.getByRole("region", { name: "What the period holds" })).toBeVisible();
  await expect(page.getByRole("region", { name: "What I bring" })).toBeVisible();
  await expect(page.getByRole("group", { name: "Part" })).toBeHidden();
});

const unlock = async (page: Page) => {
  const { configured } = (await (await page.request.get("/api/lock")).json()) as { configured: boolean };
  await page.request.post(configured ? "/api/lock/unlock" : "/api/lock/setup", { data: { password: PASSWORD } });
};
const stored = (page: Page) => page.evaluate(() => Object.entries(localStorage).map((e) => e.join(" ")).join("\n"));
/** An occasion with a page. */
const withPage = async (page: Page, title: string) => {
  const id = await occasion(page, title);
  await page.request.post(`/api/dialogues/${id}/items`, { data: { id: `i${Math.random().toString(36).slice(2, 14)}`, kind: "own", text: "a line" } });
  const made = (await (await page.request.post(`/api/dialogues/${id}/page`, { data: {} })).json()) as { id: string };
  return { id, note: made.id };
};

test("locked from Notes, the dialogue not on screen: no typed text stays in the browser, and what was not saved is offered to copy", async ({ page }) => {
  const stamp = Date.now();
  await unlock(page);
  const { id } = await withPage(page, `Away ${stamp}`);
  await page.goto(`/#/reviews/d-${id}`);
  await page.route(`**/api/dialogues/${id}/field*`, (r) => (r.request().method() === "PUT" ? r.abort() : r.continue()));
  await page.getByLabel("What I want to agree on").fill(`unsent wish ${stamp}`);
  await page.getByLabel("A line of your own").fill(`half a line ${stamp}`);
  await expect.poll(() => stored(page)).toContain(`unsent wish ${stamp}`);
  expect(await stored(page)).toContain(`half a line ${stamp}`);
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await page.getByRole("button", { name: "Lock", exact: true }).click();
  await expect.poll(() => stored(page)).not.toContain(`half a line ${stamp}`);
  await expect.poll(() => stored(page)).not.toContain(`unsent wish ${stamp}`);
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: "Not saved: this dialogue is locked" });
  await expect(toast).toBeVisible();
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await toast.getByRole("button", { name: "Copy" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain(`half a line ${stamp}`);
  await page.request.post("/api/lock/lock");
  page.once("dialog", (d) => void d.accept());
  await page.reload();
  await expect(page.getByRole("button", { name: "Unlock" }).first()).toBeVisible();
  expect(await stored(page)).not.toContain(`half a line ${stamp}`);
  expect(await stored(page)).not.toContain(`unsent wish ${stamp}`);
  await unlock(page);
});

test("locked or deleted on another device: the start of the app removes what the browser kept", async ({ page }) => {
  const stamp = Date.now();
  await unlock(page);
  const locked = await withPage(page, `Elsewhere ${stamp}`);
  const deleted = await occasion(page, `Gone ${stamp}`);
  const board = (await (await page.request.post("/api/boards", { data: { title: `Plans ${stamp}` } })).json()) as { id: string };
  // not a page of the app: one that is still starting would look at these itself, and its message would go with the reload
  await page.goto("/healthz");
  await page.evaluate(
    ([a, b, c, n]) => {
      const copy = (value: string) => JSON.stringify({ value, base: "", at: new Date().toISOString(), sent: [], keys: [] });
      localStorage.setItem(`ppos:dialogue-line:${a}`, `line of the locked ${n}`);
      localStorage.setItem(`ppos:keep:dialogue.field|${a}:ask:@gone1`, copy(`field of the locked ${n}`));
      localStorage.setItem(`ppos:dialogue-line:${b}`, `line of the deleted ${n}`);
      localStorage.setItem(`ppos:keep:board.title|${c}@gone2`, copy(`title of the board ${n}`));
    },
    [locked.id, deleted, board.id, String(stamp)],
  );
  // on another device: no window of this browser hears of it
  await page.request.post(`/api/notes/${locked.note}/lock`);
  await page.request.post(`/api/boards/${board.id}/lock`);
  await page.request.delete(`/api/dialogues/${deleted}`);
  await page.request.post("/api/lock/lock");
  await page.route("**/api/boards/*", (r) => (r.request().method() === "PATCH" ? r.abort() : r.continue()));
  await page.goto("/#/today");
  for (const gone of ["line of the locked", "field of the locked", "line of the deleted", "title of the board"]) await expect.poll(() => stored(page), { timeout: 20_000 }).not.toContain(`${gone} ${stamp}`);
  // never sent, and said so
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "Not saved: this dialogue is deleted" })).toContainText(`line of the deleted ${stamp}`);
  await unlock(page);
});

test("two versions in a field and an older wording on the page are said", async ({ page }) => {
  const stamp = Date.now();
  const { id, note } = await withPage(page, `Tidy ${stamp}`);
  const two = `theirs ${stamp}\n\n--- Conflict copy: what you typed here at 1 Dec, kept because this was changed elsewhere ---\nmine ${stamp}`;
  await page.request.put(`/api/dialogues/${id}/field`, { data: { name: "agree", text: two } });
  await page.request.put(`/api/dialogues/${id}/field`, { data: { name: "ask", text: `first wording ${stamp}` } });
  await page.goto(`/#/reviews/d-${id}`);
  await expect(page.getByText("Two versions, please tidy")).toBeVisible();
  await page.getByRole("button", { name: "Add to the page" }).click();
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "Left out: What I want to agree on" })).toBeVisible();
  const body = ((await (await page.request.get(`/api/notes/${note}`)).json()) as { body: string }).body;
  expect(body).not.toContain(`mine ${stamp}`);
  await page.request.patch(`/api/notes/${note}`, { data: { body: body.replace(`first wording ${stamp}`, `first wording ${stamp}, as I put it`) } });
  await page.getByLabel("What I want to ask").fill(`second wording ${stamp}`);
  await page.getByRole("button", { name: "Add to the page" }).click();
  await expect(page.getByText("1 older wording is still on the page.")).toBeVisible();
});

test("the lock removed again: the message goes and the text is back where it was typed, kept as before", async ({ page }) => {
  const stamp = Date.now();
  await unlock(page);
  const { id } = await withPage(page, `Back ${stamp}`);
  await page.goto(`/#/reviews/d-${id}`);
  await page.getByLabel("A line of your own").fill(`half again ${stamp}`);
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await page.getByRole("button", { name: "Lock", exact: true }).click();
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: "Not saved: this dialogue is locked" });
  await expect(toast).toBeVisible();
  expect(await stored(page)).not.toContain(`half again ${stamp}`);
  await unlock(page);
  await page.getByRole("button", { name: "Remove lock" }).click();
  await expect(toast).toHaveCount(0);
  await expect.poll(() => stored(page)).toContain(`half again ${stamp}`);
  await page.goto(`/#/reviews/d-${id}`);
  await expect(page.getByLabel("A line of your own")).toHaveValue(`half again ${stamp}`);
  await page.reload();
  await expect(page.getByLabel("A line of your own")).toHaveValue(`half again ${stamp}`);
});

test("a half-typed line in each of two windows: neither writes over the other, and what a closed one left is offered", async ({ page, context }) => {
  const stamp = Date.now();
  const id = await occasion(page, `Two windows ${stamp}`);
  await page.goto(`/#/reviews/d-${id}`);
  await page.getByLabel("A line of your own").fill(`first window ${stamp}`);
  const other = await context.newPage();
  await other.goto(`/#/reviews/d-${id}`);
  await expect(other.getByLabel("A line of your own")).toHaveValue(""); // the first is open: its line is its own
  await other.getByLabel("A line of your own").fill(`second window ${stamp}`);
  expect(await stored(page)).toContain(`first window ${stamp}`);
  expect(await stored(page)).toContain(`second window ${stamp}`);
  await page.reload();
  await expect(page.getByLabel("A line of your own")).toHaveValue(`first window ${stamp}`);
  await other.close();
  await page.reload();
  await expect(page.getByLabel("A line of your own")).toHaveValue(`first window ${stamp}`);
  await expect(page.getByText(`second window ${stamp}`)).toBeVisible();
  await page.getByRole("button", { name: "Add as a line" }).dblclick();
  await expect(page.getByRole("button", { name: "Add as a line" })).toHaveCount(0);
  await expect.poll(async () => (await read(page, id)).content!.items.map((i) => i.text)).toEqual([`second window ${stamp}`]);
  expect(await stored(page)).not.toContain(`second window ${stamp}`);
});

test("of the page nothing is made for the model or a board; an agreed line becomes a task by one's own click", async ({ page, context }) => {
  const stamp = Date.now();
  const { note } = await withPage(page, `Sealed off ${stamp}`);
  const { body, rev } = (await (await page.request.get(`/api/notes/${note}`)).json()) as { body: string; rev: number };
  await page.request.patch(`/api/notes/${note}`, { data: { body: body.replace("## Agreed", `- other line ${stamp}\n\n## Agreed\n\n- agreed line ${stamp}`), base_rev: rev } });
  await page.goto(`/#/notes/${note}`);
  const editor = page.locator(".ProseMirror").first();
  await expect(editor).toContainText(`agreed line ${stamp}`);
  await expect(page.getByRole("button", { name: "Make a mind map" })).toHaveCount(0);
  const tasks = async () => JSON.stringify(await (await page.request.get("/api/tasks")).json());
  const make = async (words: string) => {
    await editor.getByText(words).click();
    await page.keyboard.press("End");
    await page.keyboard.press("Shift+Home");
    await page.getByRole("toolbar", { name: "Selected text" }).getByRole("button", { name: "Make a task", exact: true }).click();
  };
  await make(`other line ${stamp}`);
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "Only a line under “Agreed”" })).toBeVisible();
  await make(`agreed line ${stamp}`);
  await expect.poll(tasks).toContain(`agreed line ${stamp}`);
  expect(await tasks()).not.toContain(`Sealed off ${stamp}`);

  const next = context.waitForEvent("page");
  await page.getByRole("button", { name: "Open in a small window" }).click();
  const small = await next;
  await expect(small.getByRole("textbox")).toBeVisible();
  await small.getByRole("textbox").selectText();
  await expect(small.getByRole("button", { name: "Turn into" })).toHaveCount(0);
});

test("the page dragged onto the Prompt Book is refused, and no prompt page holds its words", async ({ page }) => {
  const stamp = Date.now();
  await unlock(page);
  const { note } = await withPage(page, `Dragged ${stamp}`);
  let made = 0;
  page.on("request", (r) => void (r.method() === "POST" && new URL(r.url()).pathname === "/api/book-nodes" && made++));
  await page.goto(`/#/notes/${note}`);
  const row = page.locator("[draggable=true]").filter({ hasText: `Dragged ${stamp}` }).first();
  const book = page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Prompt Book" });
  await row.dragTo(book);
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "can’t be turned into a prompt page" })).toBeVisible();
  expect(made).toBe(0);
});

test("a save that finds the page locked never asks for the password by itself, only Retry does", async ({ page }) => {
  const stamp = Date.now();
  await unlock(page);
  const { id, note } = await withPage(page, `Late ${stamp}`);
  await page.goto(`/#/reviews/d-${id}`);
  const asked = page.getByRole("dialog", { name: "Unlock" });
  // the answers of the field and of the title are held until the page is locked and the lock closed
  const held: Route[] = [];
  await page.route(`**/api/dialogues/${id}/field*`, (r) => (r.request().method() === "PUT" ? void held.push(r) : r.continue()));
  await page.getByLabel("What I want to agree on").fill(`late wish ${stamp}`);
  await page.getByRole("textbox", { name: "Title", exact: true }).fill(`Late title ${stamp}`);
  await page.getByRole("textbox", { name: "Title", exact: true }).press("Tab");
  await expect.poll(() => held.length).toBe(2);
  await page.request.post(`/api/notes/${note}/lock`);
  await page.request.post("/api/lock/lock");
  const answers = [page.waitForResponse((r) => r.url().includes(`/dialogues/${id}/field`) && r.status() === 423)];
  for (const r of held) await r.continue();
  await Promise.all(answers);
  await page.unroute(`**/api/dialogues/${id}/field*`);
  // what the app does by itself: the browser is online again, and the start of the app send through the same call
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await page.waitForTimeout(1500);
  await expect(asked).toHaveCount(0);
  const retry = page.locator("[data-sonner-toast]").filter({ hasText: "What you typed for the dialogue" }).getByRole("button", { name: "Retry" });
  await retry.click();
  await expect(asked).toBeVisible(); // the owner pressed
  await page.keyboard.press("Escape");
  await unlock(page);
});
