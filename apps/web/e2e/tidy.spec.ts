import { expect, test } from "@playwright/test";

test.use({ serviceWorkers: "block" }); // it would hide the requests from page.route

test("tidy the Inbox from the command menu: move with Enter, archive with A, undo all", async ({ page }) => {
  // the notes other specs left in the Inbox go to the Library first: one sitting shows a hundred at most
  for (;;) {
    const { items } = (await (await page.request.get("/api/notes/tidy")).json()) as { items: { id: string }[] };
    if (!items.length) break;
    expect((await page.request.post("/api/notes/move", { data: { items: items.map((n) => ({ id: n.id, home: "library" })) } })).ok()).toBe(true);
  }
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
  await expect(sheet.getByText(`Folders › Zebra ${id}`, { exact: false })).toBeVisible();
  await expect(sheet.getByRole("button", { name: /^Move/ })).toBeFocused();
  // a save that fails leaves the keyboard where it was
  await page.route("**/api/notes/move", (r) => r.fulfill({ status: 500, body: "{}" }), { times: 1 });
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-sonner-toast][data-type=error]")).toBeVisible();
  await expect(sheet.getByRole("button", { name: /^Move/ })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(sheet.getByRole("heading", { name: titles[1] })).toBeVisible();
  await expect(sheet.getByRole("button", { name: /Other place/ })).toBeFocused();
  await page.keyboard.press("a");
  await expect.poll(homes).toEqual(["area", "archive"]);
  await sheet.getByRole("button", { name: /Undo all/ }).click();
  await expect.poll(homes).toEqual(["inbox", "inbox"]);
  // closed in the middle: Undo is offered once more, and again when it fails
  await expect(sheet.getByRole("button", { name: /^Move/ })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(homes).toEqual(["area", "inbox"]);
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await page.route("**/api/notes/move", (r) => r.fulfill({ status: 500, body: "{}" }), { times: 1 });
  await page.locator("[data-sonner-toast]", { hasText: "Tidied 1 note" }).getByRole("button", { name: "Undo", exact: true }).click();
  await page.getByRole("button", { name: "Try again", exact: true }).click();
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
