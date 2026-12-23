import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";

const BODY = "intro\n\n# One\n\nalpha text\n\n## Sub\n\nbeta text\n\n| a | b |\n| --- | --- |\n| cell | 2 |\n\n# Two\n\ngamma text\n\n> [!tip] Plain\n> stays\n\n> [!note]- More\n> hidden line\n>\n> - hidden item\n\nthe end\n";
const editor = (page: Page) => page.locator(".note-body .ProseMirror").first();
const chevron = (page: Page, text: string) => editor(page).locator(".nb-foldable", { hasText: text }).locator(".nb-fold").first();
const stored = async (page: Page, id: string) => (await (await page.request.get(`/api/notes/${id}`)).json()) as { body: string; title: string; version: number; rev: number; updated_at: string };
const make = async (page: Page, body = BODY, title = `Folds ${Date.now()}${Math.random()}`) => {
  const n = await (await page.request.post("/api/notes", { data: { title, body } })).json();
  await page.goto(`/#/notes/${n.id}`);
  await expect(editor(page)).toBeVisible();
  return n.id as string;
};
const shows = (page: Page, text: string) => editor(page).getByText(text, { exact: true });

test("folding hides, is remembered here, and changes neither the text nor the version nor the date", async ({ page }) => {
  const saves: string[] = []; // "/opened" only marks when the note was last looked at
  page.on("request", (r) => r.method() !== "GET" && r.url().includes("/api/notes/") && !r.url().endsWith("/opened") && saves.push(`${r.method()} ${r.url()}`));
  const id = await make(page);
  const before = await stored(page, id);
  await expect(shows(page, "hidden item")).toBeHidden(); // `[!note]-` starts folded
  expect((await editor(page).locator("blockquote.callout").nth(1).boundingBox())!.height).toBeLessThan(60);
  await editor(page).locator("h1", { hasText: "One" }).hover();
  await chevron(page, "One").click();
  for (const t of ["alpha text", "beta text", "cell"]) await expect(shows(page, t)).toBeHidden();
  const one = (await editor(page).locator("h1", { hasText: "One" }).boundingBox())!;
  const two = (await editor(page).locator("h1", { hasText: "Two" }).boundingBox())!;
  expect(two.y - one.y - one.height).toBeLessThan(70); // no hole where the text was
  await chevron(page, "More").click();
  await expect(shows(page, "hidden item")).toBeVisible();
  await expect(editor(page)).toContainText("hidden line");
  await page.waitForTimeout(1500);
  await page.reload();
  await expect(shows(page, "alpha text")).toBeHidden();
  await expect(shows(page, "hidden item")).toBeVisible();
  const after = await stored(page, id);
  expect({ ...after }).toEqual({ ...before });
  expect(saves).toEqual([]);
  // the block menu and the keyboard
  await editor(page).locator("h1", { hasText: "One" }).click();
  await page.keyboard.press("Alt+Shift+F");
  await expect(shows(page, "alpha text")).toBeVisible();
  await page.keyboard.press("Alt+Shift+M");
  await page.getByRole("menuitem", { name: "Fold all" }).click();
  await expect(shows(page, "gamma text")).toBeHidden();
  await page.keyboard.press("Alt+Shift+M");
  await page.getByRole("menuitem", { name: "Unfold all" }).click();
  await expect(shows(page, "gamma text")).toBeVisible();
  expect((await stored(page, id)).updated_at).toBe(before.updated_at);
});

test("typing at a heading with a fold arrow, arrows past a fold, and moving a folded section keep every word", async ({ page }) => {
  const id = await make(page);
  await editor(page).locator("h1", { hasText: "One" }).click();
  await page.keyboard.press("Home");
  await page.keyboard.type("Big ");
  await page.keyboard.press("End");
  await page.keyboard.type(" now");
  await expect.poll(async () => (await stored(page, id)).body).toContain("# Big One now\n\nalpha text");
  await page.keyboard.press("Alt+Shift+F");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  await expect.poll(async () => (await stored(page, id)).body).toContain("# Two!");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("End");
  await page.keyboard.type("?");
  await expect.poll(async () => (await stored(page, id)).body).toContain("# Big One now?\n\nalpha text");
  await expect(shows(page, "alpha text")).toBeHidden();
  await page.keyboard.press("Alt+Shift+ArrowUp");
  await expect.poll(async () => (await stored(page, id)).body).toMatch(/^# Big One now\?\n\nalpha text[^]*\| cell \| 2 \|\n\nintro\n\n# Two!/);
});

test("a link to a heading, the outline and the browser's search open what is folded; the note is found by folded words", async ({ page }) => {
  const title = `Target ${Date.now()}`;
  const word = `zebra${Date.now()}`;
  const id = await make(page, `# First\n\n${"filler\n\n".repeat(40)}## Deep part\n\n${word}\n\n# Last\n\nx\n`, title);
  await editor(page).locator("h1", { hasText: "First" }).hover();
  await chevron(page, "First").click();
  await expect(shows(page, word)).toBeHidden();
  const from = await (await page.request.post("/api/notes", { data: { title: `Linker ${Date.now()}`, body: `go to [[${title}#Deep part]]` } })).json();
  await page.goto(`/#/notes/${from.id}`);
  await page.reload();
  await editor(page).locator(".wikilink").click();
  await expect(page).toHaveURL(new RegExp(id));
  await expect(editor(page).locator("h2", { hasText: "Deep part" })).toBeInViewport();
  await expect(shows(page, word)).toBeVisible();
  // outline
  await editor(page).locator("h1", { hasText: "Last" }).click();
  await page.keyboard.press("Alt+Shift+M");
  await page.getByRole("menuitem", { name: "Fold all" }).click();
  await expect(shows(page, word)).toBeHidden();
  await page.getByRole("tab", { name: /Outline/ }).or(page.getByRole("button", { name: /Outline/ })).first().click();
  await page.locator(".conn-outline").getByText("Deep part").click();
  await expect(editor(page).locator("h2", { hasText: "Deep part" })).toBeInViewport();
  // what Ctrl+F does when it finds hidden text (a test cannot press the browser's own keys)
  await editor(page).locator("h2", { hasText: "Deep part" }).hover();
  if (!(await editor(page).locator("h2.nb-is-folded").count())) await chevron(page, "Deep part").click();
  await expect(shows(page, word)).toBeHidden();
  await shows(page, word).evaluate((el) => el.dispatchEvent(new Event("beforematch", { bubbles: true })));
  await expect(shows(page, word)).toBeVisible();
  const found = await (await page.request.get(`/api/search?q=${word}`)).text();
  expect(found).toContain(title);
});

test("typing over a folded part says so and gives it back; an empty toggle has a line to write in; a callout shows its name", async ({ page }) => {
  const id = await make(page, "# One\n\nalpha text\n\nbeta text\n\n# Two\n\n> [!note]- Empty\n\n> [!tip] Mind this\n> well\n");
  await editor(page).locator("h1", { hasText: "One" }).click();
  await page.keyboard.press("Alt+Shift+F");
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Shift+End");
  await expect(shows(page, "alpha text")).toBeHidden();
  await page.keyboard.type("New");
  const said = page.locator("[data-sonner-toast]").filter({ hasText: "2 hidden blocks deleted" });
  await expect(said).toBeVisible();
  await said.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(async () => (await stored(page, id)).body).toMatch(/New[^]*# One\n\nalpha text\n\nbeta text/);
  // Ctrl+Z instead of the message: the message goes away, so the text cannot come back twice
  const twice = await make(page, "# One\n\nalpha text\n\n# Two\n\nx\n");
  await editor(page).locator("h1", { hasText: "One" }).click();
  await page.keyboard.press("Alt+Shift+F");
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.type("New");
  const again = page.locator("[data-sonner-toast]").filter({ hasText: "1 hidden block deleted" });
  await expect(again).toBeVisible();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(again).toHaveCount(0);
  await expect.poll(async () => (await stored(page, twice)).body.trim()).toBe("# One\n\nalpha text\n\n# Two\n\nx");
  await page.goto(`/#/notes/${id}`);
  const box = editor(page).locator("blockquote", { hasText: "Empty" });
  const rev = (await stored(page, id)).rev;
  await box.locator(".nb-fold").click();
  await page.waitForTimeout(1200);
  expect((await stored(page, id)).rev).toBe(rev);
  await page.keyboard.type("inside");
  await expect.poll(async () => (await stored(page, id)).body).toContain("> [!note]- Empty\n>\n> inside");
  const tip = editor(page).locator("blockquote", { hasText: "Mind this" });
  await expect(tip.locator(".callout-label")).toHaveText("Tip");
  await expect(tip.locator(".callout-marker")).toBeHidden();
  await tip.getByText("Mind this").click();
  await expect(tip.locator(".callout-marker")).toBeVisible();
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  await expect.poll(async () => (await stored(page, id)).body).toContain("> [!tip] Mind this!\n> well");
});

test("printing shows the whole note, folded parts too, without the app around it", async ({ page }) => {
  await make(page, `${BODY}\n${"line of a long note\n\n".repeat(120)}LASTWORD\n`, "Printed note");
  await editor(page).locator("h1", { hasText: "One" }).hover();
  await chevron(page, "One").click();
  await expect(shows(page, "alpha text")).toBeHidden();
  const file = join(mkdtempSync(join(tmpdir(), "ppos-print-")), "note.pdf");
  writeFileSync(file, await page.pdf({ format: "A4" }));
  let text = "";
  try {
    text = execFileSync("pdftotext", ["-layout", file, "-"]).toString();
  } catch {
    test.skip(true, "pdftotext is not installed here");
  }
  for (const t of ["Printed note", "alpha text", "beta text", "cell", "hidden line", "hidden item", "LASTWORD"]) expect(text).toContain(t);
  for (const t of ["New capture", "Backlinks", "Task board"]) expect(text).not.toContain(t);
});

test("on a phone: the arrow is at the end of the line, a tap folds, nothing scrolls sideways", async ({ browser, baseURL, extraHTTPHeaders }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, baseURL, extraHTTPHeaders });
  const page = await ctx.newPage();
  await make(page);
  const c = (await chevron(page, "One").boundingBox())!;
  expect(c.width).toBeGreaterThanOrEqual(24);
  await chevron(page, "One").tap();
  await expect(shows(page, "alpha text")).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  await ctx.close();
});
