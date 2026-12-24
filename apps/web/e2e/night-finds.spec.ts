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

/** A restore done elsewhere, as this page learns of it: `restored()` says so from now on. */
async function watchRestore(page: Page) {
  let epoch = 7;
  await page.route("**/api/health", async (route) => {
    const body = await route.fetch().then((r) => r.json(), () => null).catch(() => null); // null: the page went away meanwhile
    if (body) await route.fulfill({ json: { ...body, restore_epoch: epoch } }).catch(() => undefined);
  });
  return async () => {
    epoch++;
    await expect(page.locator(".conn-banner")).toContainText("Data was restored", { timeout: 12_000 });
  };
}
const cannotSave = (page: Page) => page.getByText(/this page can’t save any more/).first();
const reload = async (page: Page) => {
  page.once("dialog", (d) => void d.accept());
  await page.locator(".conn-banner").getByRole("button", { name: "Reload" }).click();
  await expect(page.locator(".conn-banner").filter({ hasText: "Data was restored" })).toHaveCount(0);
};
const PASSWORD = "office secret 42"; // the same as lock.spec.ts
const lockOpen = async (request: APIRequestContext) => {
  const s = (await (await request.get("/api/lock")).json()) as { configured: boolean };
  await request.post(s.configured ? "/api/lock/unlock" : "/api/lock/setup", { data: { password: PASSWORD } });
};

test("typing after a restore from elsewhere says what is true, and the text is there after the reload", async ({ page, request }) => {
  let epoch = 7;
  await page.route("**/api/health", async (route) => {
    const body = await route.fetch().then((r) => r.json(), () => null).catch(() => null); // null: the page went away meanwhile
    if (body) await route.fulfill({ json: { ...body, restore_epoch: epoch } }).catch(() => undefined);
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

type Item = { id: string; text: string };
const boardWith = async (request: APIRequestContext, title: string, text: string) => {
  const { id } = (await (await request.post("/api/boards", { data: { title } })).json()) as { id: string };
  await request.post(`/api/boards/${id}/changes`, {
    data: { upserts: [{ id: `s${id.slice(0, 8)}`, kind: "sticky", x: 200, y: 200, w: 180, h: 120, z: 1, text, color: "yellow", style: {}, ref_type: null, ref_id: null, from_id: null, to_id: null }], deletes: [] },
  });
  return id;
};
const texts = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/boards/${id}`)).json()) as { items: Item[] }).items.map((i) => i.text);
const canvas = (page: Page) => page.getByRole("application", { name: "Board canvas" });
const typeOnBoard = async (page: Page, old: string, text: string) => {
  await page.locator("[data-item]").filter({ hasText: old }).dblclick();
  await page.getByLabel("Edit text").fill(text);
  const box = (await canvas(page).boundingBox())!;
  await page.mouse.click(box.x + box.width - 60, box.y + box.height - 60);
};

test("a board left open while data is restored elsewhere writes nothing into it, says so, and puts the text back after the reload", async ({ page, request }) => {
  const restored = await watchRestore(page);
  const id = await boardWith(request, "Left open", "Before");
  await page.goto(`/#/boards/${id}`);
  await expect(page.locator("[data-item]").filter({ hasText: "Before" })).toBeVisible();
  await restored();
  const sent: string[] = [];
  page.on("request", (r) => void (r.url().includes("/changes") && sent.push(r.url())));
  await typeOnBoard(page, "Before", "Typed after it");
  await page.waitForTimeout(1500);
  expect(await texts(request, id)).toEqual(["Before"]); // what the restore brought back
  await expect(cannotSave(page)).toBeVisible();
  await expect(page.getByText(/sent again in a few seconds/)).toHaveCount(0);
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  expect(sent).toEqual([]);
  await reload(page);
  await expect(page.locator("[data-item]").filter({ hasText: "Typed after it" })).toBeVisible();
  await expect.poll(() => texts(request, id)).toEqual(["Typed after it"]);
});

test("what was typed on a board that is not in the restored data can be kept in a new board", async ({ page, request }) => {
  const restored = await watchRestore(page);
  const id = await boardWith(request, "Newer than the backup", "Before");
  await page.goto(`/#/boards/${id}`);
  await expect(page.locator("[data-item]").filter({ hasText: "Before" })).toBeVisible();
  await restored();
  await typeOnBoard(page, "Before", "Only here");
  await expect(cannotSave(page)).toBeVisible();
  await request.delete(`/api/boards/${id}`);
  await reload(page);
  await expect(page.getByRole("heading", { name: "This board was deleted" })).toBeVisible();
  await page.getByRole("button", { name: "Restore as a new board" }).click();
  await expect(page.locator("[data-item]").filter({ hasText: "Only here" })).toBeVisible();
});

test("a locked board or note says that its text is only on this page, and it is not in the browser", async ({ page, request }) => {
  await lockOpen(request);
  const restored = await watchRestore(page);
  const id = await boardWith(request, "Locked one", "Before");
  await request.post(`/api/boards/${id}/lock`);
  const note = (await (await request.post("/api/notes", { data: { title: "Sealed", body: "Start here", locked: true } })).json()) as { id: string };
  await page.goto(`/#/boards/${id}`);
  await expect(page.locator("[data-item]").filter({ hasText: "Before" })).toBeVisible();
  await restored();
  await typeOnBoard(page, "Before", "Zqboard");
  await expect(cannotSave(page)).toContainText(/before you reload/);
  const held = () => page.evaluate(() => JSON.stringify({ ...localStorage }));
  expect(await held()).not.toContain("Zqboard");
  await page.evaluate((n) => (location.hash = `#/notes/${n}`), note.id);
  await editor(page).getByText("Start here").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Zqnote");
  await expect(page.getByText(/not kept in this browser/).last()).toBeVisible();
  expect(await held()).not.toContain("Zqnote");
  await request.post("/api/lock/lock");
});

test("the Prompt Book and the Scratchpad say the same after a restore, and their text comes back", async ({ page, request }) => {
  const stamp = Date.now();
  // pads of other tests are not on screen: which one is open, and what a restore puts together, would depend on them
  for (const p of (await (await request.get("/api/scratch")).json()) as { id: string }[]) await request.post(`/api/scratch/${p.id}/archive`);
  const restored = await watchRestore(page);
  await page.goto("/#/scratch");
  const pad = page.getByRole("textbox", { name: /Scratchpad text/ });
  await pad.fill(`pad ${stamp}`);
  await expect(page.locator(".scratch-state")).toContainText("Saved");
  await page.evaluate(() => (location.hash = "#/book"));
  const body = page.locator(".page-body").first();
  await expect(body).toBeVisible();
  await restored();
  await body.click();
  await body.press("Control+End");
  await page.keyboard.type(` book${stamp}`);
  await expect(page.getByText(/this page can’t save any more.*page/).first()).toBeVisible();
  await expect(page.getByText(/Couldn’t reach Personal OS/)).toHaveCount(0);
  await page.evaluate(() => (location.hash = "#/scratch"));
  await pad.press("Control+End");
  await page.keyboard.type(" and more");
  await expect(page.locator(".scratch-note")).toContainText("this page can’t save any more");
  await expect(page.locator(".scratch-state")).toContainText("Not saved");
  await reload(page);
  await expect(pad).toHaveValue(`pad ${stamp} and more`);
  await expect(page.locator(".scratch-state")).toContainText("Saved");
  await page.evaluate(() => (location.hash = "#/book"));
  await expect(body).toHaveValue(new RegExp(`book${stamp}`));
});
