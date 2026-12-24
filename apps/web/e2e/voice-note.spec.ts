import { expect, type Page, test } from "@playwright/test";

// A voice note (B-178). The same stand-in as speaking.spec.ts; pieces, gaps and a failure are given by the route.

test.use({ permissions: ["microphone"], launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] } });
test.describe.configure({ mode: "serial" });

const HEARD = "pelicans land at noon";
const sign = (page: Page) => page.getByRole("group", { name: "Voice note" });
const ready = async (page: Page) => expect(page.locator("main h1").first()).toBeVisible();
const lines = (...all: object[]) => ({ status: 200, contentType: "application/x-ndjson", body: all.map((l) => JSON.stringify(l) + "\n").join("") });
const saved = (page: Page) => page.locator("[data-sonner-toast]").filter({ hasText: "Voice note saved to the Inbox" });
const openNote = async (page: Page) => {
  await saved(page).getByRole("button", { name: "Open" }).click();
  await expect(page.locator(".ProseMirror")).toBeVisible();
  return page.url().split("/").pop()!;
};
async function fromMenu(page: Page) {
  await page.keyboard.press("Control+k");
  await page.getByPlaceholder(/^Search, or do/).fill("voice note");
  await page.getByRole("option", { name: "Voice note" }).click();
  await expect(sign(page)).toContainText("recording");
}

test.beforeAll(async ({ request }) => {
  await request.patch("/api/settings", { data: { speaking: true } });
});
test.afterAll(async ({ request }) => {
  await request.patch("/api/settings", { data: { speaking: false } });
});

test("from Ctrl+K: Pause, another page meanwhile, Stop, one note with the words and no recording", async ({ page, request }) => {
  await page.goto("/#/today");
  await ready(page);
  await fromMenu(page);
  await expect(page).toHaveTitle(/^\u{1F534} /u);
  await expect(sign(page).getByRole("checkbox", { name: "Keep the recording with the note" })).not.toBeChecked();
  await page.waitForTimeout(1200);
  await sign(page).getByRole("button", { name: "Pause" }).click();
  await expect(sign(page)).toContainText("paused");
  await page.evaluate(() => (location.hash = "#/notes"));
  await expect(sign(page)).toContainText("paused");
  await sign(page).getByRole("button", { name: "Resume" }).click();
  await page.keyboard.press("Escape"); // never throws a voice note away
  await expect(sign(page)).toContainText("recording");
  await page.waitForTimeout(600);
  await sign(page).getByRole("button", { name: "Stop", exact: true }).click();
  const id = await openNote(page);
  await expect(sign(page)).toHaveCount(0);
  const note = (await (await request.get(`/api/notes/${id}`)).json()) as { title: string; body: string; folder_id?: string | null };
  expect(note.title).toBe(HEARD);
  expect(note.body).toContain(HEARD);
  expect(note.body).toContain("Voice note, ");
  expect(note.body).not.toContain("/api/notes/files/");
});

test("the recording is kept when ticked; a long press on the microphone starts it", async ({ page, request }) => {
  await page.goto("/#/today");
  await ready(page);
  const mic = page.getByRole("button", { name: "Microphone: speak anywhere" }).locator("visible=true");
  const at = (await mic.boundingBox())!;
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
  await page.mouse.down();
  await expect(sign(page)).toContainText("recording");
  await page.mouse.up();
  await expect(sign(page)).toContainText("recording"); // letting go does not end it
  await sign(page).getByRole("checkbox").check();
  await page.waitForTimeout(900);
  await page.getByRole("button", { name: "Stop the recording" }).locator("visible=true").click();
  const id = await openNote(page);
  const { body } = (await (await request.get(`/api/notes/${id}`)).json()) as { body: string };
  const file = /\(\/api\/notes\/files\/([0-9a-f]{64}\.wav)/.exec(body)![1];
  const got = await request.get(`/api/notes/files/${file}`);
  expect((await got.body()).subarray(0, 4).toString()).toBe("RIFF");
});

test("the engine fails half-way: the words and the sound stay, the browser asks before closing, Try again", async ({ page }) => {
  let tries = 0;
  await page.route("**/api/speech/text*", (route) =>
    route.fulfill(++tries === 1 ? lines({ part: "first piece" }, { error: "SpeechError", detail: "the speech engine stopped." }) : lines({ part: "first piece" }, { part: "", missed: true }, { part: "last piece" }, { text: "first piece last piece", missed: true })),
  );
  await page.goto("/#/today");
  await ready(page);
  await fromMenu(page);
  await page.waitForTimeout(900);
  await sign(page).getByRole("button", { name: "Stop", exact: true }).click();
  await expect(sign(page).getByRole("alert")).toContainText("the speech engine stopped.");
  await expect(sign(page)).toContainText("first piece");
  const asked = page.waitForEvent("dialog");
  const reload = page.evaluate(() => location.reload()).catch(() => undefined);
  const dialog = await asked;
  expect(dialog.type()).toBe("beforeunload");
  await dialog.dismiss();
  await reload;
  const got = page.waitForEvent("download");
  await sign(page).getByRole("button", { name: "Save recording" }).click();
  expect((await got).suggestedFilename()).toBe("voice-note.wav");
  await sign(page).getByRole("button", { name: "Discard" }).click();
  await expect(sign(page).getByRole("button", { name: "Really discard?" })).toBeVisible(); // two presses
  await sign(page).getByRole("button", { name: "Try again" }).click();
  await expect(saved(page)).toContainText("Part of it was not understood");
  await openNote(page);
  await expect(page.locator(".ProseMirror")).toContainText("first piece [not understood] last piece");
});

test("on a phone, from quick capture: the sign fits and its buttons can be hit", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#/today");
  await ready(page);
  await page.getByRole("button", { name: "Capture", exact: true }).click();
  await page.getByRole("button", { name: "Voice note" }).click();
  await expect(sign(page)).toContainText("recording");
  await expect(page.getByRole("textbox", { name: "Capture text" })).toHaveCount(0);
  const box = (await sign(page).boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  for (const name of ["Stop", "Pause", "Discard"]) expect(await sign(page).getByRole("button", { name, exact: true }).evaluate((b: HTMLElement) => b.offsetHeight)).toBeGreaterThanOrEqual(44);
  await page.screenshot({ path: test.info().outputPath("phone.png") });
  await sign(page).getByRole("button", { name: "Discard" }).click();
  await expect(sign(page)).toHaveCount(0);
});

test("Pause and Stop still work while quick capture is open over the page", async ({ page }) => {
  await page.goto("/#/today");
  await ready(page);
  await fromMenu(page);
  await page.keyboard.press("c");
  await expect(page.getByRole("dialog", { name: /capture/i })).toBeVisible();
  await sign(page).getByRole("button", { name: "Pause" }).click();
  await expect(sign(page)).toContainText("paused");
  await expect(page.getByRole("dialog", { name: /capture/i })).toBeVisible(); // the press did not close it
  await sign(page).getByRole("button", { name: "Discard" }).click();
});

test("on a wide screen the sign stands beside the open gadget dock", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/#/today");
  await ready(page);
  await fromMenu(page);
  const dock = (await page.locator("aside.rail").boundingBox())!;
  const box = (await sign(page).boundingBox())!;
  expect(dock.width).toBeGreaterThan(200);
  expect(box.x + box.width).toBeLessThanOrEqual(dock.x);
  await page.screenshot({ path: test.info().outputPath("wide.png") });
  await sign(page).getByRole("button", { name: "Discard" }).click();
});

test("words come while still talking: cut at a pause, one request at a time", async ({ page }) => {
  test.setTimeout(90_000);
  let n = 0;
  let running = 0;
  let most = 0;
  await page.route("**/api/speech/text*", async (route) => {
    most = Math.max(most, ++running);
    await new Promise((done) => setTimeout(done, 300));
    running--;
    n++;
    await route.fulfill(lines({ part: `piece ${n}` }, { text: `piece ${n}` }));
  });
  await page.goto("/#/today");
  await ready(page);
  await fromMenu(page);
  await expect(sign(page).getByLabel("Words so far")).toContainText("piece 1", { timeout: 60_000 });
  await expect(sign(page)).toContainText("recording");
  await sign(page).getByRole("checkbox").check();
  await sign(page).getByRole("button", { name: "Stop", exact: true }).click();
  const id = await openNote(page);
  await expect(page.locator(".ProseMirror")).toContainText("piece 1 piece 2");
  expect(most).toBe(1);
  const { body } = (await (await page.request.get(`/api/notes/${id}`)).json()) as { body: string };
  const file = /\(\/api\/notes\/files\/([0-9a-f]{64}\.wav)/.exec(body)![1];
  expect((await (await page.request.get(`/api/notes/files/${file}`)).body()).subarray(0, 4).toString()).toBe("RIFF");
});

test("the answer to the save is lost, then Keep is ticked: one note, with the recording", async ({ page, request }) => {
  const word = `herons ${Date.now().toString(36)}`;
  await page.route("**/api/speech/text*", (route) => route.fulfill(lines({ part: word }, { text: word })));
  let tries = 0;
  await page.route("**/api/notes", async (route) => {
    if (route.request().method() !== "POST" || ++tries > 1) return route.fallback();
    await route.fetch(); // it arrives
    await route.abort(); // and the answer does not
  });
  await page.goto("/#/today");
  await ready(page);
  await fromMenu(page);
  await page.waitForTimeout(900);
  await sign(page).getByRole("button", { name: "Stop", exact: true }).click();
  await expect(sign(page).getByRole("alert")).toBeVisible();
  await sign(page).getByRole("checkbox").check();
  await sign(page).getByRole("button", { name: "Try again" }).click();
  const id = await openNote(page);
  const all = (await (await request.get("/api/notes?limit=500")).json()) as { title: string }[];
  expect(all.filter((n) => n.title === word)).toHaveLength(1);
  expect(((await (await request.get(`/api/notes/${id}`)).json()) as { body: string }).body).toMatch(/\/api\/notes\/files\/[0-9a-f]{64}\.wav/);
});

test("while a board is presented the sign is over the slide with the time, Pause and Stop, and never words", async ({ page, request }) => {
  await page.route("**/api/speech/text*", (route) => route.fulfill(lines({ part: "secret numbers" }, { error: "SpeechError", detail: "it stopped." })));
  const b = (await (await request.post("/api/boards", { data: { title: `Shown ${Date.now().toString(36)}` } })).json()) as { id: string };
  await request.post(`/api/boards/${b.id}/changes`, { data: { upserts: [{ id: "f", kind: "frame", x: 0, y: 0, w: 600, h: 400, text: "One" }] } });
  await page.goto(`/#/boards/${b.id}`);
  await expect(page.locator('.board-stage [data-item="f"]')).toBeAttached();
  await fromMenu(page);
  await page.waitForTimeout(900);
  await page.getByRole("button", { name: "Present", exact: true }).click();
  await expect(page.locator(".board-shell.presenting")).toBeVisible();
  // nothing lies over it: the press reaches the button
  await expect(sign(page).getByRole("button")).toHaveText(["Pause", "Stop"]);
  await expect(sign(page).getByRole("checkbox")).toBeHidden();
  await expect(sign(page)).toContainText("0:0");
  await sign(page).getByRole("button", { name: "Pause" }).click();
  await expect(sign(page)).toContainText("paused");
  await sign(page).getByRole("button", { name: "Stop", exact: true }).click();
  await expect(sign(page)).toContainText("not saved");
  await expect(sign(page).getByText("secret numbers")).toBeHidden();
  await expect(sign(page).getByRole("button")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.locator(".board-shell.presenting")).toHaveCount(0);
  await expect(sign(page).getByText("secret numbers")).toBeVisible();
  await sign(page).getByRole("button", { name: "Discard" }).click();
  await sign(page).getByRole("button", { name: "Really discard?" }).click();
});

test("the recording can be saved while it is turned into words", async ({ page }) => {
  let answer = () => {};
  const held = new Promise<void>((done) => (answer = done));
  await page.route("**/api/speech/text*", async (route) => {
    await held;
    await route.fulfill(lines({ text: "slow words" })).catch(() => undefined);
  });
  await page.goto("/#/today");
  await ready(page);
  await fromMenu(page);
  await page.waitForTimeout(900);
  await sign(page).getByRole("button", { name: "Stop", exact: true }).click();
  await expect(sign(page)).toContainText("turning it into words");
  const got = page.waitForEvent("download", { timeout: 5000 });
  await sign(page).getByRole("button", { name: "Save recording" }).click();
  expect((await got).suggestedFilename()).toBe("voice-note.wav");
  answer();
  await expect(saved(page)).toBeVisible();
});
