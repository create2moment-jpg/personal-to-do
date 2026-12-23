import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const tasks = async (request: APIRequestContext, title: string) => {
  const found = (await (await request.get(`/api/search?q=${encodeURIComponent(title)}`)).json()) as unknown;
  return JSON.stringify(found).split(`"title":"${title}"`).length - 1;
};
const bodyOf = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/notes/${id}`)).json()) as { body: string }).body;

async function send(page: Page, text: string) {
  await page.getByRole("heading", { level: 1 }).waitFor();
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("c");
  await page.getByLabel("Capture text").fill(text);
  await page.keyboard.press("Enter");
}

/** The request arrives and its answer never does; the page is closed meanwhile. */
async function loseAnswer(page: Page, url: string, text: string) {
  let arrived = false;
  await page.route(url, async (route) => {
    await route.fetch();
    arrived = true;
  });
  await send(page, text);
  await expect.poll(() => arrived).toBe(true);
  page.once("dialog", (d) => void d.accept());
  await page.reload();
  await page.unroute(url);
}

test("quick capture: what was on its way when the page closed is offered again, and made once", async ({ page, request }) => {
  const title = `Kept capture ${Date.now()}`;
  await page.goto("/#/today");
  await loseAnswer(page, "**/api/capture", title);
  const offered = page.locator("[data-sonner-toast]").filter({ hasText: `may not have been saved: “${title}”` });
  await expect(offered).toBeVisible({ timeout: 10_000 });
  // not dealt with: offered again the next time too
  await page.reload();
  await expect(offered).toBeVisible({ timeout: 10_000 });
  await offered.getByRole("button", { name: "Open" }).click();
  await expect(page.getByLabel("Capture text")).toHaveValue(title);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "Quick capture" })).toBeHidden();
  expect(await tasks(request, title)).toBe(1);
  expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("ppos:capture:")))).toEqual([]);
});

test("quick capture: a line for a note that had not arrived is offered again, and one that had is forgotten", async ({ page, request }) => {
  const title = `Kept line ${Date.now()}`;
  const note = (await (await request.post("/api/notes", { data: { title, body: "start\n" } })).json()) as { id: string };
  const kept = () => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("ppos:capture:")));
  await page.goto("/#/today");
  await loseAnswer(page, "**/api/note-lines", `>${title}: once`);
  await expect.poll(kept, { timeout: 10_000 }).toEqual([]);
  expect(await bodyOf(request, note.id)).toBe("start\n\n- once\n");
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "may not have been saved" })).toHaveCount(0);

  await page.route("**/api/note-lines", (route) => route.abort());
  await send(page, `>${title}: twice`);
  await expect.poll(kept).toHaveLength(1);
  await page.reload();
  await page.unroute("**/api/note-lines");
  const offered = page.locator("[data-sonner-toast]").filter({ hasText: `may not have been saved: “>${title}: twice”` });
  await offered.getByRole("button", { name: "Open" }).click({ timeout: 10_000 });
  await expect(page.getByLabel("Capture text")).toHaveValue(`>${title}: twice`);
  await expect(page.getByRole("group", { name: "Where the line goes" })).toContainText("the whole note");
  await page.keyboard.press("Enter");
  await expect.poll(() => bodyOf(request, note.id)).toBe("start\n\n- once\n- twice\n");
  await expect.poll(kept).toEqual([]);
});

const storageHolds = (page: Page, word: string) => page.evaluate((w) => JSON.stringify(Object.entries(localStorage)).includes(w) || JSON.stringify(Object.entries(sessionStorage)).includes(w), word);
const asksToLeave = (page: Page) =>
  page.evaluate(() => {
    const e = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(e);
    return e.defaultPrevented;
  });

test("quick capture: a line is not stored before its note is known not to be locked", async ({ context, request }) => {
  const title = `Held ${Date.now()}`;
  const word = `Zqheld${Date.now()}`;
  await request.post("/api/notes", { data: { title, body: "start\n" } });
  const page = await context.newPage();
  await page.route("**/api/note-lines/plan", () => new Promise(() => undefined)); // never answered
  await page.goto("/#/today");
  await send(page, `>${title}: ${word}`);
  await expect(page.getByLabel("Capture text")).toHaveValue("");
  await page.waitForTimeout(500);
  expect(await storageHolds(page, word)).toBe(false);
  expect(await asksToLeave(page)).toBe(true);
  await page.close({ runBeforeUnload: false }); // killed
  const next = await context.newPage();
  await next.goto("/#/today");
  await next.getByRole("heading", { level: 1 }).waitFor();
  expect(await storageHolds(next, word)).toBe(false);
});

test("quick capture: only Throw away drops an offered text, which can be read whole", async ({ context, page, request }) => {
  const title = `Long ${Date.now()} ${"words ".repeat(40)}ZqEnd`;
  await page.goto("/#/today");
  await loseAnswer(page, "**/api/capture", title);
  const offered = (p: Page) => p.locator("[data-sonner-toast]").filter({ hasText: title.slice(0, 40) }).filter({ hasText: "may not have been saved" });
  await expect(offered(page)).toBeVisible({ timeout: 10_000 });
  await expect(offered(page).locator(".offered-text")).toHaveText(title);
  // another message, another page of the app, a second window, a reload: it stays
  await send(page, `Other ${Date.now()}`);
  await page.evaluate(() => (location.hash = "#/backlog"));
  const second = await context.newPage();
  await second.goto("/#/today");
  await second.getByRole("heading", { level: 1 }).waitFor();
  await expect(offered(second)).toHaveCount(0); // offered in one window only
  await second.close();
  await page.reload();
  await expect(offered(page)).toBeVisible({ timeout: 10_000 });
  // closing the message only puts it away
  await offered(page).getByRole("button", { name: "Close toast" }).click();
  await expect(offered(page)).toHaveCount(0);
  await page.reload();
  await expect(offered(page)).toBeVisible({ timeout: 10_000 });
  await offered(page).getByRole("button", { name: "Throw away" }).click();
  await expect(offered(page)).toHaveCount(0);
  expect(await storageHolds(page, "ZqEnd")).toBe(false);
});

test("quick capture: an offered text typed back to what it was keeps its key, and is made once", async ({ page, request }) => {
  const title = `Back ${Date.now()}`;
  await page.goto("/#/today");
  await loseAnswer(page, "**/api/capture", title);
  await page.locator("[data-sonner-toast]").filter({ hasText: title }).getByRole("button", { name: "Open" }).click({ timeout: 10_000 });
  const box = page.getByLabel("Capture text");
  await expect(box).toHaveValue(title);
  await box.press("End");
  await box.press("x");
  await box.press("Backspace");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "Quick capture" })).toBeHidden();
  expect(await tasks(request, title)).toBe(1);
});
