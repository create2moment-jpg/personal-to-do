import { expect, test } from "@playwright/test";

// Regression: autosave used to send one save per keystroke; saves could land out of
// order and the newest text be overwritten by an older one.
test("notes: typing saves once per pause, and the last text wins", async ({ page, request }) => {
  const note = await (await request.post("/api/notes", { data: { title: "Autosave check", body: "Start" } })).json();
  const saves: string[] = [];
  page.on("request", (r) => r.url().endsWith(`/api/notes/${note.id}`) && r.method() === "PATCH" && saves.push(r.postData() ?? ""));
  await page.goto(`/#/notes/${note.id}`);
  const editor = page.locator(".ProseMirror");
  await expect(editor).toContainText("Start");
  await editor.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" and then some more words typed quickly", { delay: 20 });
  await expect.poll(async () => (await (await request.get(`/api/notes/${note.id}`)).json()).body as string).toContain("typed quickly");
  expect(saves.length).toBeLessThanOrEqual(3);
});
