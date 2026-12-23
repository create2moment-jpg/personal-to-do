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
