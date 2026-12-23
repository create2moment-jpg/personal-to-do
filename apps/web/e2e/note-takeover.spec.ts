import { type APIRequestContext, expect, type Page, test } from "@playwright/test";

// Text changed elsewhere is taken over by the open editor: a letter being composed and the caret must survive it.
test.setTimeout(60_000);

async function change(request: APIRequestContext, url: string, body: string) {
  const cur = await (await request.get(url)).json();
  expect((await request.patch(url, { data: { body, base_rev: cur.rev } })).ok()).toBe(true);
}
/** The open editor asked for the new text (it does so every 8 seconds). */
const asked = (page: Page, path: string) => page.waitForResponse((r) => r.url().endsWith(path) && r.request().method() === "GET", { timeout: 20_000 });

const note = async (request: APIRequestContext, body: string) => (await (await request.post("/api/notes", { data: { title: `Takeover ${Date.now()}`, body } })).json()).id as string;

async function page_(request: APIRequestContext, body: string) {
  const books = (await (await request.get("/api/books")).json()) as { id: string }[];
  const book = books[0]?.id ?? ((await (await request.post("/api/books", { data: { title: "Prompts" } })).json()) as { id: string }).id;
  const made = await request.post("/api/book-nodes", { data: { book_id: book, kind: "page", title: `Takeover ${Date.now()}`, body } });
  return ((await made.json()) as { id: string }).id;
}

/** A dead key and then its letter: ´ is shown while the composition is open, é ends it. */
async function compose(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.imeSetComposition", { text: "´", selectionStart: 1, selectionEnd: 1 });
  return () => cdp.send("Input.insertText", { text: "é" });
}

test("a note: a composition is not broken by an outside change, and the usual banner follows", async ({ page, request }) => {
  const id = await note(request, "start");
  await page.goto(`/#/notes/${id}`);
  const ed = page.getByRole("textbox", { name: "Note text" });
  await expect(ed).toHaveText("start");
  await ed.locator("p").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" a");
  const finish = await compose(page);
  await expect(page.locator(".save-indicator")).toContainText("Saved", { timeout: 10_000 }); // the half word is stored, the saver idle
  await change(request, `/api/notes/${id}`, "from outside");
  await asked(page, `/api/notes/${id}`);
  await page.waitForTimeout(500);
  await expect(ed).toHaveText("start a´");
  await finish();
  await expect(ed).toHaveText("start aé");
  await expect(page.getByRole("button", { name: "Keep mine as a copy" })).toBeVisible({ timeout: 15_000 });
});

test("a note: a focused caret stays beside its words when text changes elsewhere", async ({ page, request }) => {
  const id = await note(request, "first line\n\nalpha");
  await page.goto(`/#/notes/${id}`);
  const ed = page.getByRole("textbox", { name: "Note text" });
  await ed.locator("p").last().click();
  await page.keyboard.press("End");
  await change(request, `/api/notes/${id}`, "a new paragraph from outside\n\nfirst line, longer\n\nalpha\n\nand one below");
  await expect(ed).toContainText("from outside", { timeout: 20_000 });
  await page.keyboard.type(" typed");
  await expect(ed.locator("p").nth(2)).toHaveText("alpha typed");
});

test("a prompt page: composition and caret survive an outside change", async ({ page, request }) => {
  const id = await page_(request, "alpha");
  await page.goto(`/#/book/${id}`);
  const box = page.getByLabel("Prompt text");
  await expect(box).toHaveValue("alpha");
  await box.click();
  await page.keyboard.press("Control+End");
  await change(request, `/api/book-nodes/${id}`, "from outside\nalpha");
  await expect(box).toHaveValue("from outside\nalpha", { timeout: 20_000 });
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("End");
  await change(request, `/api/book-nodes/${id}`, "above\nfrom outside\nalpha");
  await expect(box).toHaveValue("above\nfrom outside\nalpha", { timeout: 20_000 });
  await page.keyboard.type("!");
  await expect(box).toHaveValue("above\nfrom outside!\nalpha");
  await expect(page.locator(".page-sheet")).toContainText("· Saved", { timeout: 10_000 });

  const finish = await compose(page);
  await page.waitForTimeout(1500);
  await change(request, `/api/book-nodes/${id}`, "changed again");
  await asked(page, `/api/book-nodes/${id}`);
  await page.waitForTimeout(500);
  await expect(box).toHaveValue("above\nfrom outside!´\nalpha");
  await finish();
  await expect(box).toHaveValue("above\nfrom outside!é\nalpha");
  await expect(page.getByRole("button", { name: "Keep mine as a copy" })).toBeVisible({ timeout: 15_000 });
});
