import { expect, test } from "@playwright/test";

test("tidy the Inbox from the command menu: move with Enter, archive with A, undo all", async ({ page }) => {
  test.slow(); // walks past the notes other specs left in the Inbox
  const id = Date.now();
  const area = await (await page.request.post("/api/notes/areas", { data: { name: `Zebra ${id}` } })).json();
  const titles = [`Zebra ${id} plan`, `Loose thought ${id}`];
  const notes: { id: string }[] = [];
  for (const title of titles) notes.push(await (await page.request.post("/api/notes", { data: { title, body: "" } })).json());
  const homes = async () => Promise.all(notes.map(async (n) => (await (await page.request.get(`/api/notes/${n.id}`)).json()).home));

  await page.goto("/#/today");
  await page.locator(".lw-grid").waitFor();
  await page.keyboard.press("Control+k");
  await page.locator("[cmdk-input]").fill("tidy the inbox");
  await page.keyboard.press("Enter");
  const sheet = page.getByRole("dialog", { name: "Tidy the Inbox" });
  // other specs leave notes in the Inbox: leave those, until ours is in view
  for (let at = 1; at < 300; at++) {
    await expect(sheet.locator(".tidy-head")).toContainText(new RegExp(`Inbox${at} of `)); // the next note is there …
    await expect(sheet.locator(".tidy-actions button").first()).toBeFocused(); // … and takes the keys
    if (await sheet.getByRole("heading", { name: titles[0] }).isVisible()) break;
    await page.keyboard.press("l");
  }
  await expect(sheet.getByText(`Areas › Zebra ${id}`, { exact: false })).toBeVisible();
  await expect(sheet.getByRole("button", { name: /^Move/ })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(sheet.getByRole("heading", { name: titles[1] })).toBeVisible();
  await expect(sheet.getByRole("button", { name: /Other place/ })).toBeFocused();
  await page.keyboard.press("a");
  await expect.poll(homes).toEqual(["area", "archive"]);
  await sheet.getByRole("button", { name: /Undo all/ }).click();
  await expect.poll(homes).toEqual(["inbox", "inbox"]);
  await page.request.post(`/api/notes/areas/${area.id}/delete`, { data: { to: null } });
});

test("the Notes page keeps its three columns side by side", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/#/notes");
  const list = (await page.locator(".notes-sidebar").boundingBox())!;
  const editor = (await page.locator(".editor-wrap").first().boundingBox())!;
  expect(editor.x).toBeGreaterThanOrEqual(list.x + list.width - 1);
  expect(editor.y).toBeLessThanOrEqual(list.y + 1);
});
