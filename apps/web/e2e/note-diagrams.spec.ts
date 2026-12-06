import { expect, test } from "@playwright/test";

const DIAGRAM = "```mermaid\ngraph TD\n  A[Start] --> B[Done]\n```";

test("notes: mermaid diagrams and LaTeX maths render locally, edit in place and save as plain Markdown", async ({ page, request }) => {
  const stamp = Date.now();
  const title = `Diagrams ${stamp}`;
  const body = `Intro\n\n${DIAGRAM}\n\nEnergy $E=mc^2$ costs $5 and $10.\n\n$$\\int_0^1 x\\,dx$$\n`;
  const note = await (await request.post("/api/notes", { data: { title, body } })).json();
  await page.goto(`/#/notes/${note.id}`);
  const editor = page.locator(".ProseMirror").first();
  await expect(editor).toContainText("Intro");

  // the diagram is drawn right below its source (first load pulls in the Mermaid chunk, so be patient)
  const figures = editor.locator("figure.note-diagram");
  await expect(figures).toHaveCount(1);
  await expect(figures.first().locator("svg")).toBeVisible({ timeout: 15_000 });
  await expect(editor.getByRole("figure", { name: "Diagram" })).toHaveCount(1);
  await expect(figures.first()).toContainText("Start");

  // inline maths renders; money stays text
  const inline = editor.locator(".note-math:not(.display)");
  await expect(inline).toHaveCount(1);
  await expect(inline.locator(".katex")).toBeVisible({ timeout: 10_000 });
  await expect(inline).toHaveAttribute("aria-label", "Maths: E=mc^2");
  await expect(editor).toContainText("costs $5 and $10.");

  // display maths renders
  const display = editor.locator(".note-math.display");
  await expect(display).toHaveCount(1);
  await expect(display.locator(".katex")).toBeVisible({ timeout: 10_000 });

  // clicking rendered maths puts the cursor inside it: the source shows and can be edited
  await inline.click();
  const source = editor.locator(".note-math-src");
  await expect(source).toHaveText("$E=mc^2$");
  await expect(inline).toHaveCount(0);
  await page.keyboard.type("x+");
  await expect(source).toHaveText("$x+E=mc^2$");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await expect(source).toHaveText("$E=mc^2$");

  // "/" menu → Inline maths leaves the cursor between the dollars
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Area ");
  const menu = page.getByRole("listbox", { name: "Insert" });
  await page.keyboard.type("/inline");
  await menu.getByRole("option", { name: /Inline maths/ }).click();
  await page.keyboard.type("a^2");
  await expect(editor.locator(".note-math-src").filter({ hasText: "$a^2$" })).toHaveCount(1);
  await page.keyboard.press("ArrowRight"); // past the closing dollar
  await page.keyboard.type(" and more");
  await expect(editor.locator(".note-math:not(.display)")).toHaveCount(2);

  // "/" menu → Diagram inserts a second, rendered diagram
  await page.keyboard.press("Enter");
  await page.keyboard.type("/diag");
  await expect(menu.getByRole("option").first()).toContainText("Diagram");
  await page.keyboard.press("Enter");
  await expect(menu).toBeHidden();
  await expect(figures).toHaveCount(2);
  await expect(figures.nth(1).locator("svg")).toBeVisible({ timeout: 15_000 });

  // saved as plain Obsidian-style Markdown: fence and maths exactly as written (modulo any backslash escapes)
  await expect
    .poll(async () => ((await (await request.get(`/api/notes/${note.id}`)).json()).body as string).replace(/\\/g, ""), { timeout: 15_000 })
    .toMatch(/```mermaid\ngraph TD\n {2}A\[Start\] --> B\[Done\]\n```[\s\S]*Energy \$E=mc\^2\$ costs \$5 and \$10\.[\s\S]*\$\$int_0\^1 x,dx\$\$[\s\S]*Area \$a\^2\$ and more/);
  // …and the maths itself is not escaped at all
  const saved = (await (await request.get(`/api/notes/${note.id}`)).json()).body as string;
  expect(saved).toContain("$$\\int_0^1 x\\,dx$$");
  expect(saved).toContain("$E=mc^2$");
});

test("notes: a broken diagram shows a small inline error, and embeds render diagrams and maths read-only", async ({ page, request }) => {
  const stamp = Date.now();
  const bad = await (await request.post("/api/notes", { data: { title: `Broken ${stamp}`, body: "```mermaid\nthis is not a diagram\n```\n" } })).json();
  // created up front: the app caches the list of note titles for a short while
  const source = await (await request.post("/api/notes", { data: { title: `Source ${stamp}`, body: `${DIAGRAM}\n\nSum $\\sum_{i=1}^n i$ here.\n` } })).json();
  const host = await (await request.post("/api/notes", { data: { title: `Host ${stamp}`, body: `Embedding ![[${source.title}]] below.` } })).json();
  await page.goto(`/#/notes/${bad.id}`);
  const editor = page.locator(".ProseMirror").first();
  const error = editor.locator(".note-diagram .diagram-error");
  await expect(error).toBeVisible({ timeout: 15_000 });
  await expect(error).not.toBeEmpty();
  await expect(editor.locator(".note-diagram svg")).toHaveCount(0);

  await page.goto(`/#/notes/${host.id}`);
  const embed = page.getByRole("figure", { name: `Embedded note ${source.title}` });
  await expect(embed.locator("figure.note-diagram svg")).toBeVisible({ timeout: 15_000 });
  await expect(embed.locator(".note-math .katex")).toBeVisible({ timeout: 10_000 });
});
