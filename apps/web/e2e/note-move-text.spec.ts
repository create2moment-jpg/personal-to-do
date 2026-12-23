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
  await page.getByRole("button", { name: "Undo", exact: true }).first().click();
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
  await page.getByRole("button", { name: "Undo", exact: true }).first().click();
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
    await page.getByRole("button", { name: "Undo", exact: true }).first().click();
    await expect(page.getByText(`The text is still in the History of “Open ${tag}”, which is not locked.`)).toBeVisible();
    expect(await body(page, target.id)).toBe("there\n");
  } finally {
    await request.post("/api/lock/lock");
  }
});

test("side by side, by keyboard: each pane moves its own text, says so, and the other one follows", async ({ page }) => {
  const tag = `${Date.now()}`;
  const left = await make(page, `Left ${tag}`, "left one\n\nleft two\n");
  const right = await make(page, `Right ${tag}`, "right one\n\nright two\n");
  await page.addInitScript((id) => localStorage.setItem("ppos-notes-beside", id), right.id);
  await page.goto(`/#/notes/${left.id}`);
  const pane = (which: "main" | "beside") => page.locator(`[data-note-pane="${which}"]`);
  await expect(pane("beside").locator(".ProseMirror")).toContainText("right two");
  for (const [which, text, to, from] of [
    ["main", "left two", right.id, left.id],
    ["beside", "right two", left.id, right.id],
  ] as const) {
    const other = which === "main" ? "beside" : "main";
    await pane(which).locator(".ProseMirror").getByText(text, { exact: true }).click();
    await page.keyboard.press("Alt+Shift+ArrowUp");
    await expect(pane(which).locator(".nb-say")).toContainText("Moved up");
    if (which === "main") await expect(pane(other).locator(".nb-say")).not.toContainText("Moved up");
    await page.keyboard.press("Alt+Shift+M");
    await page.keyboard.press("m"); // Move down, or Move to note
    while (!(await page.evaluate(() => document.activeElement?.textContent ?? "")).includes("Move to note")) await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    const title = `${which === "main" ? "Right" : "Left"} ${tag}`;
    await expect(page.getByRole("dialog", { name: "Move to note" }).getByRole("option", { name: title, exact: true })).toBeVisible();
    await page.keyboard.type(title);
    await expect(page.locator("[cmdk-item][data-selected=true]")).toHaveText(title);
    await page.keyboard.press("Enter");
    await expect(page.getByText(`Moved to “${title}”`)).toBeVisible();
    await expect(pane(other).locator(".ProseMirror")).toContainText(text);
    await expect(pane(which).locator(".ProseMirror")).not.toContainText(text);
    expect(await body(page, to)).toContain(text);
    expect(await body(page, from)).not.toContain(text);
  }
});

test.describe("when an answer is lost", () => {
  test.use({ serviceWorkers: "block" });
  test("the move is done once and said, the note cannot be typed in meanwhile, and Undo works", async ({ page }) => {
    const tag = `${Date.now()}`;
    const target = await make(page, `There ${tag}`, "there\n");
    const source = await make(page, `Here ${tag}`, "one\n\ntwo\n");
    await openNote(page, source.id);
    const lost = { move: 0, undo: 0 };
    let online = false;
    await page.route("**/api/notes/content/*", async (route) => {
      const what = route.request().url().endsWith("undo") ? "undo" : "move";
      if (!lost[what]++) await route.fetch(); // it is done, but the answer never arrives
      if (what === "move" ? online : lost.undo > 1) return route.continue();
      return route.abort();
    });
    await menuOf(page, "two", "Move to note…");
    const dialog = page.getByRole("dialog", { name: "Move to note" });
    await dialog.getByRole("combobox").fill(`there ${tag}`);
    await dialog.getByRole("option", { name: `There ${tag}`, exact: true }).click();
    await expect(page.getByText("No answer from the app")).toBeVisible();
    await expect(editor(page)).toHaveAttribute("contenteditable", "false");
    online = true;
    await expect(page.getByText(`Moved to “There ${tag}”`)).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText("No answer from the app")).toHaveCount(0);
    expect(await body(page, target.id)).toBe("there\n\ntwo\n");
    await expect(editor(page)).toHaveText("one");
    await page.getByRole("button", { name: "Undo", exact: true }).first().click();
    await expect(page.getByText("Both notes are as they were")).toBeVisible();
    expect(await body(page, target.id)).toBe("there\n");
    expect(await body(page, source.id)).toBe("one\n\ntwo\n");
    await expect(editor(page)).toContainText("two");
    await editor(page).getByText("one", { exact: true }).click();
    await page.keyboard.press("End");
    await page.keyboard.type(" more");
    await expect.poll(() => body(page, source.id)).toBe("one more\n\ntwo\n");
  });

  test("title, tags and kind of both notes wait too, also after leaving and coming back", async ({ page }) => {
    const tag = `${Date.now()}`;
    const target = await make(page, `Right ${tag}`, "there\n");
    const source = await make(page, `Left ${tag}`, "one\n\ntwo\n");
    const third = await make(page, `Third ${tag}`, "third\n");
    await page.addInitScript((id) => localStorage.setItem("ppos-notes-beside", id), target.id);
    await page.goto(`/#/notes/${source.id}`);
    const pane = (name: string) => page.locator(`[data-note-pane="${name}"]`);
    const readOnly = async (name: string, yes: boolean) => {
      await expect(pane(name).getByLabel("Title", { exact: true })).toHaveJSProperty("readOnly", yes);
      await expect(pane(name).getByLabel("Kind", { exact: true })).toBeEnabled({ enabled: !yes });
      await expect(pane(name).getByRole("button", { name: "Add tag" })).toBeEnabled({ enabled: !yes });
      await expect(pane(name).locator(".note-body .ProseMirror")).toHaveAttribute("contenteditable", `${!yes}`);
    };
    await readOnly("beside", false);
    let sent = 0;
    let online = false;
    await page.route("**/api/notes/content/move", async (route) => {
      if (!sent++) await route.fetch(); // done, but the answer never arrives
      return online ? route.continue() : route.abort();
    });
    await pane("main").locator(".ProseMirror").getByText("two", { exact: true }).click();
    await page.keyboard.press("Alt+Shift+M");
    await page.getByRole("menuitem", { name: "Move to note…" }).click();
    const dialog = page.getByRole("dialog", { name: "Move to note" });
    await dialog.getByRole("combobox").fill(`right ${tag}`);
    await dialog.getByRole("option", { name: `Right ${tag}`, exact: true }).click();
    await expect(page.getByText("No answer from the app")).toBeVisible();
    await readOnly("main", true);
    await readOnly("beside", true);
    await pane("main").getByLabel("Title", { exact: true }).click();
    await page.keyboard.type("lost?");
    await expect(pane("main").getByLabel("Title", { exact: true })).toHaveValue(`Left ${tag}`);
    await page.evaluate((id) => void (location.hash = `#/notes/${id}`), third.id);
    await expect(pane("main").getByLabel("Title", { exact: true })).toHaveValue(`Third ${tag}`);
    await readOnly("main", false);
    await page.evaluate((id) => void (location.hash = `#/notes/${id}`), source.id);
    await expect(pane("main").getByLabel("Title", { exact: true })).toHaveValue(`Left ${tag}`);
    await readOnly("main", true);
    online = true;
    await expect(page.getByText(`Moved to “Right ${tag}”`)).toBeVisible({ timeout: 15_000 });
    await readOnly("main", false);
    await readOnly("beside", false);
    await expect(pane("main").locator(".ProseMirror")).toHaveText("one");
    await pane("main").getByLabel("Title", { exact: true }).click();
    await page.keyboard.press("End");
    await page.keyboard.type(" kept");
    await page.keyboard.press("Enter");
    await expect.poll(async () => ((await (await page.request.get(`/api/notes/${source.id}`)).json()) as { title: string }).title).toBe(`Left ${tag} kept`);
    expect(await body(page, source.id)).toBe("one\n");
    expect(await body(page, target.id)).toBe("there\n\ntwo\n");
  });
});
