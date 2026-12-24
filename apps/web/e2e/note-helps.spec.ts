import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { today } from "./weeks";

const stamp = () => Date.now().toString(36);
async function note(request: APIRequestContext, title: string, body: string) {
  const r = await request.post("/api/notes", { data: { title, body } });
  expect(r.ok()).toBe(true);
  return (await r.json()) as { id: string; title: string };
}

test("search: exact words and a minus in Ctrl+K and the notes filter", async ({ page, request }) => {
  const s = stamp();
  await note(request, `Quoted ${s} one`, `zebra${s} crossing ahead`);
  await note(request, `Quoted ${s} two`, `crossing the zebra${s} later, draft`);
  await page.goto("/#/notes");
  const filter = page.getByRole("textbox", { name: "Filter notes" });
  await filter.fill(`"zebra${s} crossing"`);
  await expect(page.getByText(`Quoted ${s} one`)).toBeVisible();
  await expect(page.getByText(`Quoted ${s} two`)).toHaveCount(0);
  await filter.fill(`zebra${s} -draft`);
  await expect(page.getByText(`Quoted ${s} two`)).toHaveCount(0);
  await expect(page.getByText(`Quoted ${s} one`)).toBeVisible();
  await filter.fill(`-zebra${s}`);
  await expect(page.getByText("add a word to search for")).toBeVisible();
  await filter.fill("");
  await page.keyboard.press("Control+k");
  const box = page.getByPlaceholder(/^Search, or do/);
  await box.fill(`"zebra${s} crossing"`);
  await expect(page.getByRole("option", { name: new RegExp(`Quoted ${s} one`) })).toBeVisible();
  await expect(page.getByRole("option", { name: new RegExp(`Quoted ${s} two`) })).toHaveCount(0);
  await box.fill(`-zebra${s}`);
  await expect(page.getByText("add a word to search for")).toBeVisible();
});

test.describe("code blocks", () => {
  test.use({ permissions: ["clipboard-read", "clipboard-write"] });

  test("a button copies exactly the text, in the note and where it is embedded", async ({ page, request }) => {
    const s = stamp();
    const code = "echo one\n  two   # spaces stay\n\nthree";
    const source = await note(request, `Snippets ${s}`, `Before\n\n\`\`\`sh\n${code}\n\`\`\`\n\nAfter`);
    const host = await note(request, `Host ${s}`, `![[Snippets ${s}]]`);
    for (const id of [source.id, host.id]) {
      await page.goto(`/#/notes/${id}`);
      await page.evaluate(() => navigator.clipboard.writeText(""));
      const block = page.locator("pre", { hasText: "echo one" });
      const copy = page.getByRole("button", { name: "Copy code" });
      await block.hover();
      await expect(copy).toHaveCSS("opacity", "1");
      await copy.click();
      await expect(copy).toHaveText("Copied");
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(code);
      await expect(page).toHaveURL(new RegExp(id));
    }
    // the note is as it was written
    await page.goto(`/#/notes/${source.id}`);
    await expect(page.getByRole("button", { name: "Copy code" })).toHaveCount(1);
    const stored = (await (await request.get(`/api/notes/${source.id}`)).json()) as { body: string };
    expect(stored.body).toBe(`Before\n\n\`\`\`sh\n${code}\n\`\`\`\n\nAfter`);
  });
});

test("/template puts a filled template at the cursor, keeps the rest, and undoes in one step", async ({ page, request }) => {
  const s = stamp();
  const tpl = await request.post("/api/notes", { data: { title: `Meet ${s}`, body: "## {{title}} on {{date}}\n\n- [ ] agenda\n- other {{thing}}", kind: "template" } });
  expect(tpl.ok()).toBe(true);
  const target = await note(request, `Target ${s}`, "first line\n\nlast line");
  await page.goto(`/#/notes/${target.id}`);
  const editor = page.locator(".ProseMirror").first();
  await editor.getByText("first line").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/template");
  await page.getByRole("listbox", { name: "Insert" }).getByRole("option", { name: "Template Insert one here" }).click();
  const dialog = page.getByRole("dialog", { name: "Insert a template" });
  await dialog.getByPlaceholder("Which template?").fill(`Meet ${s}`);
  await page.keyboard.press("Enter");
  // {{thing}} is a question of the template's own: left empty, it stays as written
  await expect(dialog.getByLabel("Thing")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(editor.locator("h2")).toHaveText(`Target ${s} on ${today()}`);
  await expect(editor).toContainText("first line");
  await expect(editor).toContainText("last line");
  await expect(editor).toContainText("other {{thing}}");
  await expect.poll(async () => ((await (await request.get(`/api/notes/${target.id}`)).json()) as { body: string }).body).toContain("agenda");
  const stored = ((await (await request.get(`/api/notes/${target.id}`)).json()) as { body: string }).body;
  expect(stored.indexOf("first line")).toBeLessThan(stored.indexOf("agenda"));
  expect(stored.indexOf("agenda")).toBeLessThan(stored.indexOf("last line"));
  await page.keyboard.press("Control+z");
  await expect(editor.locator("h2")).toHaveCount(0);
  await expect(editor).toContainText("first line");
  await expect(editor).toContainText("last line");
  await expect(editor).not.toContainText("agenda");
});

test("Scratchpad: add the text to the end of a note, keep the pad, and undo", async ({ page, request }) => {
  const s = stamp();
  const target = await note(request, `Journal ${s}`, "what was there");
  const body = async () => ((await (await request.get(`/api/notes/${target.id}`)).json()) as { body: string }).body;
  const loaded = page.waitForResponse((r) => r.url().includes("/api/scratch") && r.ok());
  await page.goto("/#/scratch");
  const pad = page.getByRole("textbox", { name: /Scratchpad text/ });
  await loaded; // what another test left in the pad comes with it: typed into before, both texts are kept
  await expect(pad).toBeFocused();
  await page.waitForTimeout(300);
  await pad.fill(`from the pad ${s}`);
  await expect(pad).toHaveValue(`from the pad ${s}`);
  await page.getByRole("button", { name: "Make…" }).click();
  await page.getByRole("menuitem", { name: /Add to an existing note/ }).click();
  const dialog = page.getByRole("dialog", { name: "Add to a note" });
  await dialog.getByPlaceholder("Add to which note?").fill(`Journal ${s}`);
  await page.getByRole("option", { name: `Journal ${s}` }).click();
  await expect(page.getByText(`Added to “Journal ${s}”`)).toBeVisible();
  expect(await body()).toBe(`what was there\n\nfrom the pad ${s}`);
  await expect(pad).toHaveValue(`from the pad ${s}`);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.getByText("Taken out again")).toBeVisible();
  expect(await body()).toBe("what was there");
});

test("Decision callout: from the / menu, and plain Markdown in the stored note", async ({ page, request }) => {
  const s = stamp();
  const n = await note(request, `Choice ${s}`, "start");
  await page.goto(`/#/notes/${n.id}`);
  const editor = page.locator(".ProseMirror").first();
  await editor.getByText("start").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/decision");
  await page.getByRole("listbox", { name: "Insert" }).getByRole("option", { name: /Decision/ }).click();
  await page.keyboard.type("We ship on Friday");
  await expect(editor.locator("blockquote.callout-decision")).toContainText("We ship on Friday");
  await expect.poll(async () => ((await (await request.get(`/api/notes/${n.id}`)).json()) as { body: string }).body).toContain("> [!decision] Decision");
  const stored = ((await (await request.get(`/api/notes/${n.id}`)).json()) as { body: string }).body;
  expect(stored).toContain("> We ship on Friday");
});

test("Scratchpad: every menu stays inside a narrow window", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#/scratch");
  for (const name of ["Clean up", "Make…", "Tab"]) {
    await page.getByRole("button", { name, exact: true }).click();
    const box = (await page.getByRole("menu").boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    await page.keyboard.press("Escape");
  }
});

test("no Template in the / menu while the cursor is in a table", async ({ page, request }) => {
  const s = stamp();
  const n = await note(request, `Grid ${s}`, "| a | b |\n| --- | --- |\n| cell | two |\n\nbelow");
  await page.goto(`/#/notes/${n.id}`);
  const editor = page.locator(".ProseMirror").first();
  await editor.getByText("cell").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" /tem");
  await expect(page.getByRole("listbox", { name: "Insert" }).getByRole("option", { name: "Template Insert one here" })).toHaveCount(0);
  await editor.getByText("below").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" /tem");
  await expect(page.getByRole("listbox", { name: "Insert" }).getByRole("option", { name: "Template Insert one here" })).toBeVisible();
});
