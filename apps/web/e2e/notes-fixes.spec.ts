import { expect, test, type APIRequestContext } from "@playwright/test";

// QA fixes for notes: markdown fidelity (table pipes, images), edit conflicts, renames, versions, "New" focus.
// The suite shares one server and demo data: every title carries a unique stamp.
const stamp = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
type Stored = { id: string; title: string; body: string; version: number; rev: number };
const make = async (request: APIRequestContext, title: string, body: string) => (await (await request.post("/api/notes", { data: { title, body } })).json()) as Stored;
const get = async (request: APIRequestContext, id: string) => (await (await request.get(`/api/notes/${id}`)).json()) as Stored;

test("a pipe in a table cell survives an edit (escaped as \\|, aliased wikilinks too)", async ({ page, request }) => {
  const s = stamp();
  const body = `| x \\| y | [[Meeting ${s}\\|mtg]] |\n| --- | --- |\n| 1 | 2 |`;
  const note = await make(request, `Pipes ${s}`, body);
  await page.goto(`/#/notes/${note.id}`);
  const cells = page.locator(".ProseMirror td");
  await expect(cells.nth(0)).toContainText("1");
  await cells.nth(1).click();
  await page.keyboard.press("End");
  await page.keyboard.type("Z");
  await expect.poll(async () => (await get(request, note.id)).body).toContain("| 1 | 2Z |");
  const stored = (await get(request, note.id)).body;
  expect(stored).toContain("| x \\| y | [[Meeting " + s + "\\|mtg]] |");
  expect(stored).not.toContain("\\[\\[");
});

test("images stay in the note when it is edited", async ({ page, request }) => {
  const s = stamp();
  const note = await make(request, `Images ${s}`, `![shot ${s}](attachments/shot.png) and text <https://example.com>`);
  await page.goto(`/#/notes/${note.id}`);
  await expect(page.locator(".ProseMirror")).toContainText("and text");
  await page.locator(".ProseMirror").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" more");
  await expect.poll(async () => (await get(request, note.id)).body).toContain(" more");
  expect((await get(request, note.id)).body).toContain(`![shot ${s}](attachments/shot.png)`);
});

test("editing a note that changed elsewhere shows a conflict prompt and never overwrites silently", async ({ page, context, request }) => {
  const s = stamp();
  const note = await make(request, `Conflict ${s}`, "Base text");
  await page.goto(`/#/notes/${note.id}`);
  const other = await context.newPage();
  await other.goto(`/#/notes/${note.id}`);
  await expect(page.locator(".ProseMirror")).toContainText("Base text");
  await expect(other.locator(".ProseMirror")).toContainText("Base text");

  // the other tab saves first
  await other.locator(".ProseMirror").click();
  await other.keyboard.press("Control+End");
  await other.keyboard.type(" from-other-tab");
  await expect.poll(async () => (await get(request, note.id)).body).toContain("from-other-tab");

  // this tab still has the old revision: its save is refused, with a prompt
  await page.locator(".ProseMirror").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" from-this-tab");
  const prompt = page.getByRole("alert").filter({ hasText: "changed somewhere else" });
  await expect(prompt).toBeVisible({ timeout: 8000 });
  expect((await get(request, note.id)).body).toBe("Base text from-other-tab");

  // keep mine as a copy, then the stored version loads
  await prompt.getByRole("button", { name: "Keep mine as a copy" }).click();
  await expect(prompt).toHaveCount(0);
  await expect(page.locator(".ProseMirror")).toContainText("from-other-tab");
  await expect(page.locator(".ProseMirror")).not.toContainText("from-this-tab");
  const copies = (await (await request.get("/api/notes?limit=500")).json()) as { id: string; title: string }[];
  const copy = copies.find((n) => n.title === `Conflict ${s} (my copy)`);
  expect(copy).toBeTruthy();
  expect((await get(request, copy!.id)).body).toContain("from-this-tab");
  await other.close();
});

test("an open pane with nothing unsaved follows a change made elsewhere", async ({ page, request }) => {
  const s = stamp();
  const note = await make(request, `Follow ${s}`, "Before");
  await page.goto(`/#/notes/${note.id}`);
  await expect(page.locator(".ProseMirror")).toContainText("Before");
  await request.patch(`/api/notes/${note.id}`, { data: { body: "After the server change" } });
  await expect(page.locator(".ProseMirror")).toContainText("After the server change", { timeout: 20_000 }); // picked up by the periodic refresh
});

test("renaming while typing rewrites links once, from the original title to the final one", async ({ page, request }) => {
  const s = stamp();
  await make(request, `PlanX ${s}`, "the first plan");
  const planB = await make(request, `PlanX ${s} B`, "the second plan");
  const linker = await make(request, `Linker ${s}`, `One [[PlanX ${s}]] and two [[PlanX ${s} B]]`);
  await page.goto(`/#/notes/${planB.id}`);
  const title = page.locator(".doc-title");
  await expect(title).toHaveValue(`PlanX ${s} B`);
  await title.click();
  await page.keyboard.press("End");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace"); // "PlanX <s>": the other note's title, half way
  await page.waitForTimeout(1500); // a pause that used to commit this intermediate title
  expect((await get(request, linker.id)).body).toBe(`One [[PlanX ${s}]] and two [[PlanX ${s} B]]`);
  expect((await get(request, planB.id)).title).toBe(`PlanX ${s} B`);
  await page.keyboard.type(" C");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await get(request, linker.id)).body).toBe(`One [[PlanX ${s}]] and two [[PlanX ${s} C]]`);
  expect((await get(request, planB.id)).title).toBe(`PlanX ${s} C`);
});

test("⌘S really saves a version, even inside the two-minute window", async ({ page, request }) => {
  const s = stamp();
  const note = await make(request, `Versions ${s}`, `Original text ${s}`);
  await page.goto(`/#/notes/${note.id}`);
  await page.locator(".ProseMirror").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" plus a bit");
  await expect.poll(async () => (await get(request, note.id)).body).toContain("plus a bit");
  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.locator("[data-sonner-toast]", { hasText: "Version saved" })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Replaced.");
  await expect.poll(async () => (await get(request, note.id)).body).toBe("Replaced.");
  const versions = (await (await request.get(`/api/notes/${note.id}/versions`)).json()) as { body: string }[];
  expect(versions.some((v) => v.body === `Original text ${s} plus a bit`)).toBe(true); // what ⌘S saved is still there
  expect(versions.some((v) => v.body === "Replaced.")).toBe(true);
});

test("New puts the cursor in the title: typing names the note instead of re-pressing the button", async ({ page, request }) => {
  await page.goto("/#/notes");
  const s = stamp();
  await page.locator(".notes-sidebar .btn.primary").click();
  const title = page.locator(".doc-title");
  await expect(title).toBeFocused();
  await page.keyboard.type(`Hello first note ${s}`);
  await page.keyboard.press("Enter");
  await expect(title).toHaveValue(`Hello first note ${s}`);
  await expect.poll(async () => ((await (await request.get("/api/notes?limit=500")).json()) as { title: string }[]).filter((n) => n.title === `Hello first note ${s}`).length).toBe(1);
});
