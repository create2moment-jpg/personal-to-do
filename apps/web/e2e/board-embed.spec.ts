import { expect, test } from "@playwright/test";

test("a board embedded in a note: [[board:…]] autocomplete, preview, click through", async ({ page, request }) => {
  const b = await (await request.post("/api/boards", { data: { title: "Yak architecture", template: "blank" } })).json();
  await request.post(`/api/boards/${b.id}/changes`, { data: { upserts: [{ id: "s1", kind: "sticky", x: 0, y: 0, w: 160, h: 100, text: "Queue" }] } });
  const n = await (await request.post("/api/notes", { data: { title: "Yak design notes", body: "" } })).json();

  await page.goto(`/#/notes/${n.id}`);
  await page.locator(".ProseMirror").click();
  await page.keyboard.type("Overview: [[board:Yak");
  await page.getByRole("listbox", { name: "Link to a note" }).getByRole("option", { name: "board:Yak architecture" }).click();
  await expect(page.locator(".ProseMirror .wikilink", { hasText: "board:Yak architecture" })).toBeVisible();
  await expect(page.locator(".ProseMirror .wikilink.ghost")).toHaveCount(0);

  const preview = page.getByRole("region", { name: "Boards in this note" });
  await expect(preview.getByRole("img", { name: "Preview of the board Yak architecture" })).toBeVisible({ timeout: 8000 });
  await expect(page.getByRole("region", { name: "Linked notes" }).getByRole("tab", { name: /Outgoing/ })).toContainText("0");

  await preview.getByRole("button", { name: /Yak architecture/ }).click();
  // it opens over the note (B-157), and the note stays where it is
  await expect(page.getByRole("region", { name: "Drawing" }).getByRole("application", { name: "Board canvas" })).toBeVisible();
  await expect(page).toHaveURL(/#\/notes\//);
});
