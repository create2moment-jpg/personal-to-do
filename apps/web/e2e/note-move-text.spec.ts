import { expect, type Page, test } from "@playwright/test";

// Blocks of a note go to another one (B-098): both are stored in one step, and Undo puts both back or says why not.
const PIECE = "- [ ] call **Ana**\n- [x] book\n\n| a | b |\n| --- | --- |\n| 1 | [[Garden\\|it]] |";
const SOURCE = `# Day\n\nstays\n\n## Party\n\n${PIECE}\n\n## Later\n\nend\n`;
const make = async (page: Page, title: string, body: string, more = {}) => (await (await page.request.post("/api/notes", { data: { title, body, ...more } })).json()) as { id: string };
const body = async (page: Page, id: string) => ((await (await page.request.get(`/api/notes/${id}`)).json()) as { body: string }).body;
const editor = (page: Page) => page.locator(".note-body .ProseMirror").first();
const openNote = async (page: Page, id: string) => {
  await page.goto(`/#/notes/${id}`);
  await expect(page.locator(".save-indicator")).toContainText("Saved");
};
const menuOf = async (page: Page, text: string, item: string) => {
  await editor(page).getByText(text, { exact: true }).click();
  await page.keyboard.press("Alt+Shift+M");
  await page.getByRole("menuitem", { name: item }).click();
};

test("a folded section goes under a heading of another note, leaves a link, and comes back", async ({ page }) => {
  const tag = `${Date.now()}`;
  const target = await make(page, `Plans ${tag}`, "# One\n\nfirst\n\n# Two\n\nsecond\n");
  const source = await make(page, `Diary ${tag}`, SOURCE);
  const other = await make(page, `Other ${tag}`, `see [[Diary ${tag}#Party]]\n`);
  await openNote(page, source.id);
  await editor(page).getByText("end", { exact: true }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" typed"); // not saved yet: it is stored first
  await editor(page).getByText("Party", { exact: true }).click();
  await page.keyboard.press("Alt+Shift+F");
  await menuOf(page, "Party", "Move section to note…");
  const dialog = page.getByRole("dialog", { name: "Move to note" });
  await dialog.getByRole("checkbox").check();
  await dialog.getByRole("combobox").fill(`plans ${tag}`);
  await page.keyboard.press("Enter");
  await dialog.getByRole("option", { name: "One" }).click();
  await expect(page.getByText(`Moved to “Plans ${tag}”`)).toBeVisible();
  expect(await body(page, target.id)).toBe(`# One\n\nfirst\n\n## Party\n\n${PIECE}\n\n# Two\n\nsecond\n`);
  const left = (await body(page, source.id)).replace(/\\([[\]])/g, "$1");
  expect(left).toBe(`# Day\n\nstays\n\n[[Plans ${tag}#Party]]\n\n## Later\n\nend typed\n`);
  expect(await body(page, other.id)).toBe(`see [[Plans ${tag}#Party]]\n`);
  await expect(editor(page)).not.toContainText("call Ana");
  await page.getByRole("button", { name: "Undo" }).first().click();
  await expect(page.getByText("Both notes are as they were")).toBeVisible();
  expect(await body(page, source.id)).toBe(SOURCE.replace("end\n", "end typed\n"));
  expect(await body(page, target.id)).toBe("# One\n\nfirst\n\n# Two\n\nsecond\n");
  expect(await body(page, other.id)).toBe(`see [[Diary ${tag}#Party]]\n`);
  await expect(editor(page)).toContainText("call Ana");
  // typing goes on as before
  await editor(page).getByText("stays", { exact: true }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" here");
  await expect.poll(() => body(page, source.id)).toContain("stays here");
});

test("selected blocks become a new note; Undo after an edit changes nothing and says so", async ({ page }) => {
  const tag = `${Date.now()}`;
  const source = await make(page, `Long ${tag}`, `keep\n\nfirst ${tag}\n\nsecond\n\nlast\n`);
  await openNote(page, source.id);
  await editor(page).getByText(`first ${tag}`).click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Shift+End");
  await page.getByRole("button", { name: "Move these blocks to a note" }).click();
  const dialog = page.getByRole("dialog", { name: "Move to note" });
  await dialog.getByRole("checkbox").uncheck();
  await dialog.getByRole("option", { name: `New note from this: “first ${tag}”` }).click();
  await expect(page.getByText(`Moved to “first ${tag}”`)).toBeVisible();
  expect(await body(page, source.id)).toBe("keep\n\nlast\n");
  await editor(page).getByText("keep", { exact: true }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" more");
  await page.getByRole("button", { name: "Undo" }).first().click();
  await expect(page.getByText("Not undone")).toBeVisible();
  expect(await body(page, source.id)).toBe("keep more\n\nlast\n");
  const titles = (await (await page.request.get("/api/notes/titles")).json()) as { id: string; title: string }[];
  expect(await body(page, titles.find((t) => t.title === `first ${tag}`)!.id)).toBe(`first ${tag}\n\nsecond`);
});

test("on a phone the dialog fits, and a copy leaves the note alone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  const tag = `${Date.now()}`;
  const target = await make(page, `Small ${tag}`, "there\n");
  const source = await make(page, `Phone ${tag}`, "one\n\ntwo\n");
  await openNote(page, source.id);
  await menuOf(page, "two", "Copy to note…");
  const dialog = page.getByRole("dialog", { name: "Copy to note" });
  await dialog.getByRole("combobox").fill(`small ${tag}`);
  await expect(dialog.getByRole("option", { name: `Small ${tag}`, exact: true })).toBeVisible();
  const box = (await dialog.boundingBox())!;
  expect(box.x >= 0 && box.x + box.width <= 390).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await dialog.getByRole("option", { name: `Small ${tag}`, exact: true }).click();
  await expect(page.getByText(`Copied to “Small ${tag}”`)).toBeVisible();
  expect(await body(page, target.id)).toBe("there\n\ntwo\n");
  expect(await body(page, source.id)).toBe("one\n\ntwo\n");
});

const PASSWORD = "office secret 42";
test("text of a locked note goes into an open one only after a yes", async ({ page, request }) => {
  const s = (await (await request.get("/api/lock")).json()) as { configured: boolean };
  await request.post(s.configured ? "/api/lock/unlock" : "/api/lock/setup", { data: { password: PASSWORD } });
  try {
    const tag = `${Date.now()}`;
    const target = await make(page, `Open ${tag}`, "there\n");
    const source = await make(page, `Secret ${tag}`, "one\n\nhidden words\n", { locked: true });
    await openNote(page, source.id);
    await menuOf(page, "hidden words", "Move to note…");
    const dialog = page.getByRole("dialog", { name: "Move to note" });
    await expect(dialog.getByRole("option", { name: `New locked note from this: “Secret ${tag} (part)”` })).toBeVisible(); // not its words
    await dialog.getByRole("combobox").fill(`open ${tag}`);
    await dialog.getByRole("option", { name: `Open ${tag}`, exact: true }).click();
    await expect(dialog.getByRole("alertdialog")).toContainText("unencrypted");
    expect(await body(page, target.id)).toBe("there\n");
    await dialog.getByRole("button", { name: "Move it unencrypted" }).click();
    await expect(page.getByText(`Moved to “Open ${tag}”`)).toBeVisible();
    expect(await body(page, target.id)).toBe("there\n\nhidden words\n");
    expect(await body(page, source.id)).toBe("one\n");
  } finally {
    await request.post("/api/lock/lock");
  }
});
