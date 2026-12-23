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

test("quick capture: a line for a note is offered again too, and is in the note once", async ({ page, request }) => {
  const title = `Kept line ${Date.now()}`;
  const note = (await (await request.post("/api/notes", { data: { title, body: "start\n" } })).json()) as { id: string };
  await page.goto("/#/today");
  await loseAnswer(page, "**/api/note-lines", `>${title}: once`);
  const offered = page.locator("[data-sonner-toast]").filter({ hasText: `may not have been saved: “>${title}: once”` });
  await offered.getByRole("button", { name: "Open" }).click({ timeout: 10_000 });
  await expect(page.getByLabel("Capture text")).toHaveValue(`>${title}: once`);
  await expect(page.getByRole("group", { name: "Where the line goes" })).toContainText("the whole note");
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "added already" })).toBeVisible();
  expect(await bodyOf(request, note.id)).toBe("start\n\n- once\n");
  expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("ppos:capture:")))).toEqual([]);
});
