import { type APIRequestContext, expect, type Page, test } from "@playwright/test";

const PASSWORD = "office secret 42"; // the same as the other lock specs: one data folder
const make = async (request: APIRequestContext, title: string, body: string) => (await (await request.post("/api/notes", { data: { title, body } })).json()) as { id: string; rev?: number };
const bodyOf = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/notes/${id}`)).json()) as { body: string }).body;
const pane = (page: Page, which: "main" | "beside") => page.locator(`[data-note-pane="${which}"]`);
const bar = (page: Page) => page.getByRole("search", { name: "Find in this note" });

/** Everything this page keeps in the browser, as one text. */
const stored = (page: Page) =>
  page.evaluate(async () => {
    let out = JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }) + location.href;
    for (const { name } of await indexedDB.databases()) {
      const db = await new Promise<IDBDatabase>((ok) => (indexedDB.open(name!).onsuccess = (e) => ok((e.target as IDBOpenDBRequest).result)));
      for (const store of db.objectStoreNames) out += await new Promise<string>((ok) => (db.transaction(store).objectStore(store).getAll().onsuccess = (e) => ok(JSON.stringify((e.target as IDBRequest).result))));
      db.close();
    }
    for (const key of await caches.keys()) for (const r of await (await caches.open(key)).matchAll()) out += r.url + (await r.text());
    return out;
  });

test("a lock closing with the bar open leaves no search word, count or hit behind, in either pane", async ({ page, request }) => {
  const word = `quokka${Date.now()}`;
  await request.post("/api/lock/setup", { data: { password: PASSWORD } });
  await request.post("/api/lock/unlock", { data: { password: PASSWORD } });
  const secret = await make(request, "Locked one", `the ${word} and the ${word}`);
  expect((await request.post(`/api/notes/${secret.id}/lock`)).ok()).toBeTruthy();
  const plain = await make(request, `Plain ${Date.now()}`, "nothing here");
  await page.addInitScript((id) => localStorage.setItem("ppos-notes-beside", id), plain.id);
  const sent: string[] = []; // what the server is told: nothing else can reach its log
  page.on("request", (r) => sent.push(r.url() + (r.postData() ?? "")));
  await page.goto(`/#/notes/${secret.id}`);
  const unlock = page.getByRole("region", { name: "Locked note" }).getByRole("button", { name: "Unlock" });
  const open = pane(page, "main").locator(".ProseMirror");
  await expect(unlock.or(open).first()).toBeVisible();
  if (await unlock.isVisible()) {
    await unlock.click();
    await page.getByRole("dialog").getByLabel("Password").fill(PASSWORD);
    await page.getByRole("dialog").getByRole("button", { name: "Unlock" }).click();
  }
  await expect(open).toContainText(word);
  await open.click();
  await page.keyboard.press("Control+h");
  await bar(page).getByRole("textbox", { name: "Find" }).fill(word);
  await expect(bar(page).getByRole("status")).toContainText("of 2");

  await page.locator(".lock-indicator").click();
  await expect(page.getByRole("region", { name: "Locked note" })).toBeVisible();
  await expect(bar(page)).toHaveCount(0);
  await expect(page.locator(".nf-hit")).toHaveCount(0);
  const left = () => page.evaluate(() => document.body.innerText + [...document.querySelectorAll("input, textarea")].map((i) => (i as HTMLInputElement).value).join());
  expect(await left()).not.toContain(word);
  expect(await stored(page)).not.toContain(word);
  expect(sent.join("\n")).not.toContain(word);

  // opened again: no bar comes back with the old word
  await page.getByRole("region", { name: "Locked note" }).getByRole("button", { name: "Unlock" }).click();
  await page.getByRole("dialog").getByLabel("Password").fill(PASSWORD);
  await page.getByRole("dialog").getByRole("button", { name: "Unlock" }).click();
  await expect(open).toContainText(word);
  await expect(bar(page)).toHaveCount(0);
  await request.post("/api/lock/lock");
});

test("another note in the same pane starts without the bar; the other pane keeps its own", async ({ page, request }) => {
  const stamp = Date.now();
  const one = await make(request, `One ${stamp}`, "word word");
  await make(request, `Two ${stamp}`, "word");
  const right = await make(request, `Side ${stamp}`, "word at the side");
  await page.addInitScript((id) => localStorage.setItem("ppos-notes-beside", id), right.id);
  await page.goto(`/#/notes/${one.id}`);
  await pane(page, "main").getByText("word word").click();
  await page.keyboard.press("Control+f");
  await page.keyboard.type("word");
  await expect(pane(page, "main").getByRole("status").filter({ hasText: "of 2" })).toBeVisible();
  await pane(page, "beside").locator(".ProseMirror").click();
  await page.keyboard.press("Control+f");
  await page.keyboard.type("side");
  await expect(bar(page)).toHaveCount(2);
  await expect(pane(page, "beside").getByRole("status").filter({ hasText: "1 of 1" })).toBeVisible();

  await page.locator(".note-item", { hasText: `Two ${stamp}` }).click();
  await expect(pane(page, "main").locator(".ProseMirror")).toHaveText("word");
  await expect(pane(page, "main").getByRole("search")).toHaveCount(0);
  await expect(pane(page, "main").locator(".nf-hit")).toHaveCount(0);
  await expect(pane(page, "beside").getByRole("search")).toHaveCount(1);
});

test("the note changed in a second window between search and Replace all: nothing of the other window is lost", async ({ page, context, request }) => {
  const n = await make(request, `Both ${Date.now()}`, "old start\n\nold end");
  await page.goto(`/#/notes/${n.id}`);
  await page.locator(".note-body").getByText("old start").click();
  await page.keyboard.press("Control+h");
  await bar(page).getByRole("textbox", { name: "Find" }).fill("old");
  await bar(page).getByRole("textbox", { name: "Replace with" }).fill("new");
  await expect(bar(page).getByRole("status")).toContainText("of 2");

  const other = await context.newPage();
  await other.goto(`/#/notes/${n.id}`);
  await other.locator(".note-body").getByText("old end").click();
  await other.keyboard.press("End");
  await other.keyboard.type(" and more from the other window, old too");
  await expect.poll(() => bodyOf(request, n.id)).toContain("old too");
  await other.close();

  await page.bringToFront();
  await bar(page).getByRole("button", { name: "Replace all" }).click();
  await expect(page.getByText(/^Replaced \d/)).toBeVisible();
  // either the window had the other text already and replaced in it, or it says that the note was changed elsewhere
  const conflict = page.locator(".note-banner.conflict");
  await expect.poll(async () => (await conflict.isVisible()) || (await bodyOf(request, n.id)).includes("new too")).toBeTruthy();
  const saved = await bodyOf(request, n.id);
  expect(saved).toContain("more from the other window");
  test.info().annotations.push({ type: "outcome", description: (await conflict.isVisible()) ? "conflict banner" : "replaced in the newer text" });
  console.log("second window:", (await conflict.isVisible()) ? "conflict banner" : "replaced in the newer text", JSON.stringify(saved));
});

/** Ctrl+F, and whether the page took it from the browser. */
async function taken(page: Page) {
  await page.evaluate(() => window.addEventListener("keydown", (e) => e.key.toLowerCase() === "f" && ((window as { last?: KeyboardEvent }).last = e), { capture: true }));
  await page.keyboard.press("Control+f");
  return page.evaluate(() => (window as { last?: KeyboardEvent }).last!.defaultPrevented);
}

test("Ctrl+F elsewhere does what it did before; asked twice in the bar, the browser's search opens", async ({ page, request }) => {
  const n = await make(request, `Keys ${Date.now()}`, "some words");
  await page.goto(`/#/notes/${n.id}`);
  await page.locator(".note-body").getByText("some words").click();
  expect(await taken(page)).toBe(true);
  await expect(bar(page).getByRole("textbox", { name: "Find" })).toBeFocused();
  expect(await taken(page), "the second time").toBe(false);
  await page.keyboard.press("Escape");

  await page.getByRole("textbox", { name: "Filter notes" }).or(page.getByPlaceholder("Filter notes")).first().click();
  expect(await taken(page), "in the notes list's filter").toBe(false);
  await expect(bar(page)).toHaveCount(0);

  await page.getByRole("button", { name: "History", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(await taken(page), "in a dialog").toBe(false);
  await expect(bar(page)).toHaveCount(0);

  const board = (await (await request.post("/api/boards", { data: { template: "swot", title: `Find keys ${Date.now()}` } })).json()) as { id: string };
  await page.goto(`/#/boards/${board.id}`);
  await expect(page.locator(".b-frame", { hasText: "Strengths" })).toBeVisible();
  expect(await taken(page), "a board has its own").toBe(true);
  await expect(bar(page)).toHaveCount(0);
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "More board actions" }).click();
  const [view] = await Promise.all([page.waitForEvent("popup"), page.getByRole("menuitem", { name: "Share view: only this board" }).click()]);
  await expect(view.locator(".b-frame", { hasText: "Strengths" })).toBeVisible();
  expect(await taken(view), "in the share view").toBe(true);
  await expect(bar(view)).toHaveCount(0);
});
