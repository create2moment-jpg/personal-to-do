import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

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
