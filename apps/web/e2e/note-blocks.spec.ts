import { expect, test } from "@playwright/test";

test("notes: / menu inserts blocks, callouts render, ![[embeds]] show the other note live", async ({ page, request }) => {
  const stamp = Date.now();
  const source = await (await request.post("/api/notes", { data: { title: `Risks ${stamp}`, body: "# Risks\n\nVendor may slip\n\n## Mitigation\n\nWeekly check-in with the vendor\n" } })).json();
  const note = await (await request.post("/api/notes", { data: { title: `Plan ${stamp}`, body: "Intro" } })).json();
  await page.goto(`/#/notes/${note.id}`);
  const editor = page.locator(".ProseMirror").first();
  await expect(editor).toContainText("Intro");
  await editor.click();
  await page.keyboard.press("End");

  // "/" menu: filter, pick with Enter → a callout
  await page.keyboard.press("Enter");
  await page.keyboard.type("/warn");
  const menu = page.getByRole("listbox", { name: "Insert" });
  await expect(menu.getByRole("option").first()).toContainText("Callout: warning");
  await page.keyboard.press("Enter");
  await expect(menu).toBeHidden();
  await page.keyboard.type("Budget is tight");
  await expect(editor.locator("blockquote.callout-warning")).toContainText("Budget is tight");

  // "/" → Embed a note → [[ autocomplete → pick the source note's title
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/embed");
  await menu.getByRole("option", { name: /Embed a note/ }).click();
  await page.keyboard.type(`Risks ${stamp}#Mitigation`);
  await page.keyboard.type("]]");
  const embed = page.getByRole("figure", { name: `Embedded note Risks ${stamp} › Mitigation` });
  await expect(embed).toContainText("Weekly check-in with the vendor");
  await expect(embed).not.toContainText("Vendor may slip");

  // saved as Obsidian-style Markdown: the slash command writes a title line and the typed text lands in the body
  await expect
    .poll(async () => ((await (await request.get(`/api/notes/${note.id}`)).json()).body as string).replace(/\\/g, ""))
    .toMatch(new RegExp(`> \\[!warning\\] Warning[\\s\\S]*> Budget is tight[\\s\\S]*!\\[\\[Risks ${stamp}#Mitigation\\]\\]`));

  // the embed is live: change the source, it updates; clicking opens it
  await request.patch(`/api/notes/${source.id}`, { data: { body: "# Risks\n\n## Mitigation\n\nDaily check-in now\n" } });
  await page.reload();
  await expect(embed).toContainText("Daily check-in now");
  await embed.getByRole("button").click();
  await expect(page.locator(".doc-title")).toHaveValue(`Risks ${stamp}`);
});
