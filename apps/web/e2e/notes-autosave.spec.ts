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

// A title typed earlier, whose save arrived but whose answer did not, was written again at the next opening.
for (const what of ["note", "book page"] as const) {
  test(`a ${what}: a title kept in the browser never replaces a newer one without asking`, async ({ page, request }) => {
    const json = async (r: { json: () => Promise<unknown> }) => (await r.json()) as { id: string; title: string };
    const s = Date.now();
    let url: string;
    let address: string;
    if (what === "note") {
      const note = await json(await request.post("/api/notes", { data: { title: `Old ${s}`, body: "Text" } }));
      [url, address] = [`/api/notes/${note.id}`, `/#/notes/${note.id}`];
    } else {
      const book = ((await (await request.get("/api/books")).json()) as { id: string }[])[0] ?? (await json(await request.post("/api/books", { data: { title: "Prompts" } })));
      const node = await json(await request.post("/api/book-nodes", { data: { book_id: book.id, kind: "page", title: `Old ${s}`, body: "Text" } }));
      [url, address] = [`/api/book-nodes/${node.id}`, `/#/book/${node.id}`];
    }
    const title = async () => (await json(await request.get(url))).title;
    const field = page.getByLabel(what === "note" ? "Title" : "Page title", { exact: true });
    const ask = page.locator("[data-sonner-toast]").filter({ hasText: "was changed elsewhere" });

    for (const answer of ["Keep theirs", "Use mine"]) {
      const [mine, theirs] = [`Mine ${answer} ${s}`, `Theirs ${answer} ${s}`];
      await page.goto(address);
      await expect(field).toHaveValue(await title());
      await page.route(`**${url}`, async (r) => {
        if (r.request().method() !== "PATCH") return r.continue();
        await r.fetch(); // it arrives, its answer does not
        await r.abort();
      });
      await field.fill(mine);
      await field.press("Enter");
      await expect.poll(title).toBe(mine);
      await expect.poll(() => page.evaluate((m) => JSON.stringify(localStorage).includes(m), mine)).toBe(true);
      await page.goto("about:blank");
      await page.unrouteAll({ behavior: "ignoreErrors" });
      await request.patch(url, { data: { title: theirs } });
      await page.goto(address);
      await expect(ask).toContainText(mine);
      await expect(field).toHaveValue(theirs);
      await page.waitForTimeout(1500);
      expect(await title()).toBe(theirs);
      await page.reload(); // not answered: asked again
      await ask.getByRole("button", { name: answer }).click();
      const stays = answer === "Use mine" ? mine : theirs;
      await expect(field).toHaveValue(stays);
      await expect.poll(title).toBe(stays);
      await expect.poll(() => page.evaluate((m) => JSON.stringify(localStorage).includes(m), mine)).toBe(false);
    }
  });
}
