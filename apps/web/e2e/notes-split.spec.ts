import { expect, test } from "@playwright/test";

test("notes: open two notes side by side, edit, swap, pick, link, close, restore", async ({ page, request }) => {
  const s = Date.now().toString(36);
  const mk = async (title: string, body: string) => (await (await request.post("/api/notes", { data: { title, body } })).json()) as { id: string; version: number };
  const A = await mk(`Alpha ${s}`, "Alpha body, links to [[Bravo " + s + "]]");
  const B = await mk(`Bravo ${s}`, "Bravo body, see [[Charlie " + s + "]]");
  const C = await mk(`Charlie ${s}`, "Charlie body, then [[Delta " + s + "]]");
  const D = await mk(`Delta ${s}`, "Delta body");
  const body = async (id: string) => (await (await request.get(`/api/notes/${id}`)).json()) as { body: string; version: number };

  const titles = page.locator(".doc-title");
  const main = page.locator('[data-note-pane="main"]');
  const beside = page.locator('[data-note-pane="beside"]');
  const list = page.locator(".notes-items");

  await page.goto(`/#/notes/${A.id}`);
  await expect(titles).toHaveValue(`Alpha ${s}`);
  await expect(beside).toHaveCount(0);
  await page.getByPlaceholder("Filter notes").fill(s);

  // Ctrl+click in the list opens it beside; a plain click would replace the main note
  await list.locator(".note-item", { has: page.locator(".n-title", { hasText: `Bravo ${s}` }) }).click({ modifiers: ["Control"] });
  await expect(titles).toHaveCount(2);
  await expect(titles.nth(0)).toHaveValue(`Alpha ${s}`);
  await expect(titles.nth(1)).toHaveValue(`Bravo ${s}`);
  await expect(page.locator(".ProseMirror")).toHaveCount(2);
  expect(page.url()).toContain(A.id);

  // typing in the beside pane saves that note only
  const alphaVersion = (await body(A.id)).version;
  await beside.locator(".ProseMirror").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" typed beside");
  await expect.poll(async () => (await body(B.id)).body).toContain("typed beside");
  expect((await body(A.id)).body).not.toContain("typed beside");
  expect((await body(A.id)).version).toBe(alphaVersion);

  // swap panes: the beside note becomes the main one (URL) and vice versa
  await page.getByRole("button", { name: "Swap panes" }).first().click();
  await expect(titles.nth(0)).toHaveValue(`Bravo ${s}`);
  await expect(titles.nth(1)).toHaveValue(`Alpha ${s}`);
  await expect.poll(() => page.url()).toContain(B.id);
  await expect(main.locator(".ProseMirror")).toContainText("typed beside"); // nothing was lost

  // "Open beside" picker in the toolbar
  await main.getByRole("button", { name: "Open a note beside this one" }).click();
  const picker = page.getByRole("dialog", { name: "Open beside" });
  await expect(picker).toBeVisible();
  await picker.getByRole("textbox", { name: "Find a note" }).fill(`Charlie ${s}`);
  await page.keyboard.press("Enter");
  await expect(picker).toHaveCount(0);
  await expect(titles).toHaveCount(2);
  await expect(titles.nth(1)).toHaveValue(`Charlie ${s}`);

  // close the beside pane: back to one note
  await beside.getByRole("button", { name: "Close this pane" }).click();
  await expect(titles).toHaveCount(1);
  await expect(titles).toHaveValue(`Bravo ${s}`);

  // Ctrl+click on a [[wiki link]] opens the target beside
  await main.locator(".wikilink:not(.ghost)", { hasText: `Charlie ${s}` }).click({ modifiers: ["Control"] });
  await expect(titles).toHaveCount(2);
  await expect(titles.nth(1)).toHaveValue(`Charlie ${s}`);
  expect(page.url()).toContain(B.id);

  // a plain click on a link inside the beside pane replaces the beside note; the main note stays
  await beside.locator(".wikilink:not(.ghost)", { hasText: `Delta ${s}` }).click();
  await expect(titles.nth(1)).toHaveValue(`Delta ${s}`);
  await expect(titles.nth(0)).toHaveValue(`Bravo ${s}`);
  expect(page.url()).toContain(B.id);

  // closing the main pane promotes the beside note
  await main.getByRole("button", { name: "Close this pane" }).click();
  await expect(titles).toHaveCount(1);
  await expect(titles).toHaveValue(`Delta ${s}`);
  await expect.poll(() => page.url()).toContain(D.id);

  // the beside note is remembered across a reload
  await page.getByPlaceholder("Filter notes").fill(s);
  await list.locator(".note-item", { has: page.locator(".n-title", { hasText: `Alpha ${s}` }) }).click({ modifiers: ["Shift"] });
  await expect(titles).toHaveCount(2);
  await page.reload();
  await expect(titles).toHaveCount(2);
  await expect(titles.nth(0)).toHaveValue(`Delta ${s}`);
  await expect(titles.nth(1)).toHaveValue(`Alpha ${s}`);

  // and a vanished beside note just closes quietly
  await request.delete(`/api/notes/${A.id}`);
  await page.reload();
  await expect(titles).toHaveCount(1);
  await expect(titles).toHaveValue(`Delta ${s}`);
  void C;
});

test("the block keys act on the note the cursor is in, in both panes", async ({ page, request }) => {
  const s = Date.now().toString(36);
  const mk = async (title: string, body: string) => ((await (await request.post("/api/notes", { data: { title, body } })).json()) as { id: string }).id;
  const L = await mk(`Left ${s}`, "la\n\nlb\n\nlc\n\nld");
  const R = await mk(`Right ${s}`, "ra\n\nrb");
  const body = async (id: string) => ((await (await request.get(`/api/notes/${id}`)).json()) as { body: string }).body.trim();
  await page.goto(`/#/notes/${L}`);
  await page.getByPlaceholder("Filter notes").fill(s);
  await page.locator(".notes-items .note-item", { has: page.locator(".n-title", { hasText: `Right ${s}` }) }).click({ modifiers: ["Control"] });
  await expect(page.locator(".ProseMirror")).toHaveCount(2);
  const remove = async (pane: "main" | "beside", text: string) => {
    await page.locator(`[data-note-pane="${pane}"] .ProseMirror p`, { hasText: text }).click();
    await page.keyboard.press("Alt+Shift+M");
    await page.locator(".nb-menu").getByRole("menuitem", { name: "Delete" }).click();
    await expect(page.locator(".nb-menu")).toHaveCount(0);
  };
  await remove("main", "lc"); // further down than the other note is long
  await expect.poll(() => body(L)).toBe("la\n\nlb\n\nld");
  expect(await body(R)).toBe("ra\n\nrb");
  await remove("beside", "rb");
  await expect.poll(() => body(R)).toBe("ra");
  expect(await body(L)).toBe("la\n\nlb\n\nld");
});
