import { type APIRequestContext, expect, type Page, test } from "@playwright/test";

// What an exploratory review found in the live version.
test.use({ serviceWorkers: "block" });

const make = async (request: APIRequestContext, title: string, body: string) => (await (await request.post("/api/notes", { data: { title, body } })).json()) as { id: string };
const stored = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/notes/${id}`)).json()) as { body: string }).body;
const editor = (page: Page) => page.locator(".ProseMirror");
const open = async (page: Page, id: string, text: string) => {
  await page.goto(`/#/notes/${id}`);
  await editor(page).getByText(text).click();
  await page.keyboard.press("End");
};

test("a word typed a moment ago is found once it is saved", async ({ page, request }) => {
  const stamp = Date.now();
  const note = await make(request, `Fresh ${stamp}`, "Start here");
  await page.route(`**/api/notes/${note.id}`, async (route) => {
    if (route.request().method() !== "GET") await new Promise((r) => setTimeout(r, 1500));
    await route.continue();
  });
  await open(page, note.id, "Start here");
  await page.keyboard.type(` zqfresh${stamp}`);
  await page.keyboard.press("Control+k");
  await page.keyboard.type(`zqfresh${stamp}`);
  await expect(page.getByText("No results for")).toBeVisible();
  await expect(page.getByRole("option", { name: new RegExp(`Fresh ${stamp}`) })).toBeVisible({ timeout: 5000 });
});

test("sizes and part numbers stay as typed, and are found with either sign", async ({ page, request }) => {
  const stamp = Date.now();
  const old = await make(request, `Old sign ${stamp}`, `Screen ${stamp}×1080`);
  const note = await make(request, `As typed ${stamp}`, "Start here");
  await open(page, note.id, "Start here");
  await page.keyboard.type(` ${stamp}x1080 and AB12x34`);
  await expect.poll(() => stored(request, note.id)).toContain(`${stamp}x1080 and AB12x34`);
  const { hits } = (await (await request.get(`/api/search/find?q=${stamp}x1080`)).json()) as { hits: { entity_id: string }[] };
  expect(hits.map((h) => h.entity_id).sort()).toEqual([old.id, note.id].sort());
});

test("typing after a restore from elsewhere says what is true, and the text is there after the reload", async ({ page, request }) => {
  let epoch = 7;
  await page.route("**/api/health", async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), restore_epoch: epoch } });
  });
  const note = await make(request, `Restored ${Date.now()}`, "Start here");
  await open(page, note.id, "Start here");
  epoch = 8;
  await expect(page.locator(".conn-banner")).toContainText("Data was restored", { timeout: 12_000 });
  await editor(page).getByText("Start here").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" typed after it");
  await expect(page.getByText(/this page can’t save any more/)).toBeVisible();
  await expect(page.getByText(/Couldn’t reach Personal OS/)).toHaveCount(0);
  expect(await stored(request, note.id)).not.toContain("typed after it");
  page.on("dialog", (d) => void d.accept());
  await page.locator(".conn-banner").getByRole("button", { name: "Reload" }).click();
  await expect(editor(page)).toContainText("Start here typed after it");
  await expect.poll(() => stored(request, note.id)).toContain("typed after it");
});
