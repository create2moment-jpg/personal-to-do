import { type APIRequestContext, expect, type Page, test } from "@playwright/test";

// A field changed in two windows while it is being typed in: the merge and what a person does around it.
test.use({ permissions: ["microphone"], serviceWorkers: "block", launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] } });
test.describe.configure({ mode: "serial" });

const HEARD = "pelicans land at noon"; // e2e/fixtures/fake-whisper.sh

test.beforeAll(async ({ request }) => {
  await request.patch("/api/settings", { data: { speaking: true } });
});
test.afterAll(async ({ request }) => {
  await request.patch("/api/settings", { data: { speaking: false } });
});

/** A task's description open on the page, its saves held until `release`. */
async function described(page: Page, request: APIRequestContext) {
  const made = (await (await request.post("/api/tasks", { data: { title: `Merge ${Date.now()}`, description: "start" } })).json()) as { id: string };
  const server = async () => ((await (await request.get(`/api/tasks/${made.id}`)).json()) as { description: string }).description;
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  await page.route(`**/api/tasks/${made.id}`, async (route) => {
    if (route.request().method() === "PATCH") await held;
    await route.continue();
  });
  await page.goto(`/#/task/${made.id}`);
  const box = page.getByRole("textbox", { name: "Description" });
  await box.click();
  await page.keyboard.press("Control+End");
  const elsewhere = async (text: string) => expect((await request.patch(`/api/tasks/${made.id}`, { data: { description: text, base: { description: "start" } } })).ok()).toBe(true);
  return { box, server, release, elsewhere };
}

test("Ctrl+Z after a merge never takes the other window's text away", async ({ page, request }) => {
  const t = await described(page, request);
  await page.keyboard.type(" here");
  await t.elsewhere("start and there");
  t.release();
  await expect(t.box).toHaveValue(/^start and there\n\n--- Conflict copy.*\nstart here$/);
  await page.keyboard.type(" on");
  await expect(t.box).toHaveValue(/\nstart here on$/);
  for (let i = 0; i < 12; i++) await page.keyboard.press("Control+z");
  await expect.poll(t.server).toBe(await t.box.inputValue());
  expect(await t.box.inputValue()).toContain("start and there");
});

test("spoken words that arrive while a merge is under way are in the text once, with both sides", async ({ page, request }) => {
  const t = await described(page, request);
  await page.keyboard.type(" here ");
  for (const k of ["Control", "Shift", "Space"]) await page.keyboard.down(k);
  await expect(page.getByRole("group", { name: "Speaking" })).toContainText("Recording");
  await t.elsewhere("start and there");
  t.release(); // the save is refused and the two are merged while the words are still being spoken
  await expect(t.box).toHaveValue(/Conflict copy/);
  await page.waitForTimeout(800);
  for (const k of ["Space", "Shift", "Control"]) await page.keyboard.up(k);
  // the merge moved the text under the cursor: the words are offered, or were put in; never lost, never twice
  const offered = page.getByRole("textbox", { name: /What was heard/ });
  await expect.poll(async () => (await t.box.inputValue()).includes(HEARD) || (await offered.count()) > 0, { timeout: 15_000 }).toBe(true);
  if (await offered.count()) {
    await expect(offered).toHaveValue(HEARD);
    await page.getByRole("group", { name: "Speaking" }).getByRole("button", { name: "Insert" }).click();
  }
  await expect(t.box).toHaveValue(new RegExp(`^start and there\\n\\n--- Conflict copy.*\\nstart here ${HEARD}$`));
  await expect.poll(t.server).toContain(HEARD);
});

test("a merge in one field leaves another field with the same text alone", async ({ page, request }) => {
  const day = ((await (await request.get("/api/today")).json()) as { plan: { day: string } }).plan.day;
  const put = async (data: object) => expect((await request.patch(`/api/days/${day}/review`, { data })).ok() || (await request.put(`/api/days/${day}/review`, { data })).ok()).toBe(true);
  await put({ wins: "", learning: "same" });
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  await page.route("**/review", async (route) => {
    if (route.request().method() !== "GET" && route.request().postData()?.includes('"wins"')) await held;
    await route.continue();
  });
  await page.goto("/#/today");
  await page.getByRole("button", { name: "End-of-day review" }).click();
  const wins = page.getByRole("textbox", { name: "Wins" });
  const learning = page.getByRole("textbox", { name: "What I learned" });
  await wins.fill("same");
  await learning.click(); // the caret is in the other field, which holds the same word
  // every text put into it from now on is written down (a later draw would hide a wrong one)
  await learning.evaluate((el: HTMLTextAreaElement) => {
    const d = Object.getOwnPropertyDescriptor(el, "value") ?? Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!;
    const put: string[] = ((window as unknown as { put: string[] }).put = []);
    Object.defineProperty(el, "value", { configurable: true, get: () => d.get!.call(el) as string, set: (v: string) => (put.push(v), d.set!.call(el, v)) });
  });
  await put({ wins: "from elsewhere" });
  release();
  await expect(wins).toHaveValue(/^from elsewhere\n\n--- Conflict copy.*\nsame$/);
  await expect(learning).toHaveValue("same");
  expect(await page.evaluate(() => (window as unknown as { put: string[] }).put.filter((v) => v !== "same"))).toEqual([]);
  await page.keyboard.press("Control+End");
  await page.keyboard.type("!");
  await expect(learning).toHaveValue("same!");
});
