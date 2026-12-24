import { type APIRequestContext, expect, type Page, test } from "@playwright/test";

// Speaking instead of typing (B-141). The microphone is the browser's test tone and the speech program a
// stand-in (e2e/fixtures/fake-whisper.sh): what is tried here is everything around them.

test.use({ permissions: ["microphone"], launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] } });
test.describe.configure({ mode: "serial" });

const HEARD = "pelicans land at noon";
const panel = (page: Page) => page.getByRole("group", { name: "Speaking" });
const speakButton = (page: Page) => page.getByRole("button", { name: "Speak instead of typing" });

async function record(page: Page) {
  await speakButton(page).click();
  await expect(panel(page)).toContainText("Recording");
  await page.waitForTimeout(900);
}

test.afterAll(async ({ request }) => {
  await request.patch("/api/settings", { data: { speaking: false } });
});

test("off at first; switched on in Settings after trying the program", async ({ page }) => {
  await page.goto("/#/today");
  await expect(page.locator("main h1").first()).toBeVisible();
  await page.keyboard.press("c");
  await expect(page.getByRole("textbox", { name: "Capture text" })).toBeVisible();
  await expect(speakButton(page)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.goto("/#/settings/notes");
  await page.getByRole("button", { name: "Try it" }).click();
  await expect(page.getByText("It works")).toBeVisible();
  await page.getByRole("switch", { name: "Speaking instead of typing" }).click();
  await expect(page.getByRole("switch", { name: "Speaking instead of typing" })).toBeChecked();
});

test("set-up, engine, language and My words in Settings", async ({ page, request }) => {
  const real = (await (await request.get("/api/speech")).json()) as Record<string, unknown>;
  let now = { ...real, engine: "", installed: false, can_install: true, install: { state: "idle", done: 0, total: 489_000_000, why: "" } };
  await page.route("**/api/speech", (route) => route.fulfill({ json: now }));
  await page.route("**/api/speech/install", (route) => {
    const cancel = route.request().method() === "DELETE";
    now = { ...now, install: cancel ? { ...now.install, state: "idle", done: 0 } : { ...now.install, state: "fetching", done: 120_000_000 } };
    return route.fulfill({ json: now });
  });
  await page.goto("/#/settings/notes");
  const row = page.locator('[data-row-id="speaking-setup"]');
  await expect(row).toContainText("fetches about 489 MB once from GitHub, runs only on this computer");
  await expect(page.getByRole("combobox", { name: "Spoken language" })).toHaveCount(0); // the built-in engine hears it by itself
  await row.getByRole("button", { name: "Set up voice" }).click();
  await expect(row).toContainText("Fetching the model: 120 of 489 MB");
  await expect(row.getByRole("progressbar")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("fetching.png") });
  await row.getByRole("button", { name: "Cancel" }).click();
  await expect(row.getByRole("button", { name: "Set up voice" })).toBeVisible();
  now = { ...now, install: { ...now.install, state: "failed", why: "the disk is full" } };
  await page.reload();
  await expect(row).toContainText("Not set up: the disk is full.");
  await expect(row.getByRole("button", { name: "Try again" })).toBeVisible();

  await page.unroute("**/api/speech");
  await page.reload();
  await expect(page.getByRole("combobox", { name: "Spoken language" })).toBeVisible(); // whisper.cpp, the stand-in
  const words = page.getByRole("textbox", { name: "My words" });
  await words.fill("Lidar\nPunktwolke");
  await words.blur();
  await expect.poll(async () => ((await (await request.get("/api/settings")).json()) as { speaking_words: string }).speaking_words).toBe("Lidar\nPunktwolke");
  await page.reload();
  await expect(words).toHaveValue("Lidar\nPunktwolke");
  await page.screenshot({ path: test.info().outputPath("settings.png"), fullPage: true });
  await request.patch("/api/settings", { data: { speaking_words: "" } });
});

test("a note: held keys record, the words are proposed, corrected, accepted and undone at once", async ({ page, request }) => {
  const note = (await (await request.post("/api/notes", { data: { title: "Harbour", body: "First line." } })).json()) as { id: string };
  await page.goto(`/#/notes/${note.id}`);
  const editor = page.locator(".ProseMirror");
  await editor.getByText("First line.").click();
  await page.keyboard.press("End");
  await page.keyboard.down("Control");
  await page.keyboard.down("Shift");
  await page.keyboard.down("Space");
  await expect(panel(page)).toContainText("Recording");
  await page.screenshot({ path: test.info().outputPath("recording.png") });
  await page.waitForTimeout(900);
  await page.keyboard.up("Space");
  await page.keyboard.up("Shift");
  await page.keyboard.up("Control");
  const words = page.getByRole("textbox", { name: /What was heard/ });
  await expect(words).toHaveValue(HEARD);
  await expect(editor).not.toContainText("pelicans"); // nothing is in before it is accepted
  await page.screenshot({ path: test.info().outputPath("proposal.png") });
  await words.fill("Pelicans land at one.");
  await words.press("Enter");
  await expect(editor).toContainText("First line. Pelicans land at one.");
  await expect.poll(async () => ((await (await request.get(`/api/notes/${note.id}`)).json()) as { body: string }).body).toContain("Pelicans land at one.");
  await page.keyboard.press("Control+z");
  await expect(editor).not.toContainText("Pelicans");
  await expect(editor).toContainText("First line.");
});

test("a note nobody clicked into: the words become a paragraph at its end", async ({ page, request }) => {
  const note = (await (await request.post("/api/notes", { data: { title: "Untouched", body: "First line.\n\nSecond line." } })).json()) as { id: string };
  await page.goto(`/#/notes/${note.id}`);
  const editor = page.locator(".ProseMirror");
  await expect(editor).toContainText("Second line.");
  await record(page);
  // the panel stands where the words will go: under the last line
  const last = (await editor.locator("p").last().boundingBox())!;
  await expect.poll(async () => (await panel(page).boundingBox())!.y).toBeGreaterThanOrEqual(last.y + last.height - 2);
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.getByRole("button", { name: "Insert" }).click();
  await expect.poll(async () => ((await (await request.get(`/api/notes/${note.id}`)).json()) as { body: string }).body.trim()).toBe(`First line.\n\nSecond line.\n\n${HEARD}`);
});

test("Escape drops a recording and a proposal, and capture keeps its dialog", async ({ page }) => {
  await page.goto("/#/today");
  await expect(page.locator("main h1").first()).toBeVisible();
  await page.keyboard.press("c");
  const input = page.getByRole("textbox", { name: "Capture text" });
  await input.fill("Call Ana:");
  await record(page);
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  await expect(input).toHaveValue("Call Ana:");
  await record(page);
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.getByRole("button", { name: "Insert" }).click();
  await expect(input).toHaveValue(`Call Ana: ${HEARD}`);
  await page.keyboard.press("Control+z");
  await expect(input).toHaveValue("Call Ana:");
});

test("the Scratchpad, in the dark", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/#/scratch");
  const pad = page.getByRole("textbox", { name: /Scratchpad text/ });
  await pad.fill("note:\n");
  await record(page);
  await expect(page).toHaveTitle(/^\u{1F534} /u);
  await page.screenshot({ path: test.info().outputPath("scratch-recording.png") });
  await speakButton(page).or(page.getByRole("button", { name: "Stop recording" })).click();
  await expect(page.getByRole("textbox", { name: /What was heard/ })).toHaveValue(HEARD);
  await expect(page.getByRole("textbox", { name: /What was heard/ })).toHaveAttribute("spellcheck", "false");
  await expect(page).not.toHaveTitle(/\u{1F534}/u);
  await page.screenshot({ path: test.info().outputPath("scratch-proposal.png") });
  await page.getByRole("button", { name: "Insert" }).click();
  // at the end: a pad other tests filled may load after the first typing, which then stands after it
  await expect(pad).toHaveValue(new RegExp(`note:\\n${HEARD}$`));
});

test("Cancel while the words are being made gives the request up; the small window has no microphone", async ({ page }) => {
  await page.goto("/#/today");
  await expect(page.locator("main h1").first()).toBeVisible();
  await page.keyboard.press("Alt+p");
  const scratch = page.locator(".scratch-panel");
  await expect(speakButton(page)).toBeVisible();
  // the answer never comes: Cancel must end the request itself, which is what stops the program
  await page.route("**/api/speech/text*", () => undefined);
  const given = page.waitForEvent("requestfailed", (r) => r.url().includes("/api/speech/text"));
  await record(page);
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.getByRole("button", { name: "Cancel" }).click();
  await given;
  await expect(panel(page)).toHaveCount(0);
  const next = page.context().waitForEvent("page");
  await scratch.getByRole("button", { name: "Open in a small window" }).click();
  const small = await next;
  await expect(small.getByRole("textbox")).toBeVisible();
  await expect(speakButton(small)).toHaveCount(0);
  await small.keyboard.press("Control+Shift+Space");
  await expect(panel(small)).toHaveCount(0);
  await expect(panel(page)).toHaveCount(0);
});

test("the Draw box of a board: spoken words are corrected there and placing stays a press; not in a share view", async ({ page, request }) => {
  await page.addInitScript(() => localStorage.setItem("ppos-board-smart", "1"));
  const board = (await (await request.post("/api/boards", { data: { title: "Spoken" } })).json()) as { id: string };
  const items = async () => ((await (await request.get(`/api/boards/${board.id}`)).json()) as { items: unknown[] }).items.length;
  await page.goto(`/#/boards/${board.id}`);
  await page.getByRole("button", { name: "Draw", exact: true }).click();
  const box = page.getByLabel("What to draw", { exact: true });
  await expect(box).toBeFocused();
  await expect(speakButton(page)).toBeVisible();
  await page.keyboard.down("Control");
  await page.keyboard.down("Shift");
  await page.keyboard.down("Space");
  await expect(panel(page)).toContainText("Recording");
  await page.waitForTimeout(900);
  await page.keyboard.up("Space");
  await page.keyboard.up("Shift");
  await page.keyboard.up("Control");
  const words = page.getByRole("textbox", { name: /What was heard/ });
  await words.fill("Order -> Ship");
  await expect(box).toHaveValue("");
  await words.press("Control+Enter"); // accepts the words; it places nothing
  await expect(box).toHaveValue("Order -> Ship");
  expect(await items()).toBe(0);
  await record(page);
  await page.keyboard.press("Escape"); // drops the recording; the panel stays
  await expect(panel(page)).toHaveCount(0);
  await expect(box).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("draw.png") });
  await page.getByRole("button", { name: "Place" }).click();
  await expect.poll(items).toBeGreaterThan(0);

  await page.goto(`/?share=${board.id}`);
  await expect(page.locator(".share-shell")).toBeVisible();
  const draw = page.getByRole("button", { name: "Draw", exact: true });
  if (await draw.count()) {
    await draw.click();
    await expect(box).toBeVisible();
  }
  await expect(speakButton(page)).toHaveCount(0);
});

test("words not yet inserted wait for their note: another note, leaving while it records, and closing the page asks", async ({ page, request }) => {
  const make = async (title: string) => ((await (await request.post("/api/notes", { data: { title, body: `Text of ${title}.` } })).json()) as { id: string }).id;
  const a = await make("Quay A");
  const b = await make("Quay B");
  const editor = page.locator(".ProseMirror");
  const words = page.getByRole("textbox", { name: /What was heard/ });
  const kept = page.locator("[data-sonner-toast]").filter({ hasText: "What you said is not in the text yet" });
  await page.goto(`/#/notes/${a}`);
  await editor.getByText("Text of Quay A.").click();
  await record(page);
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await words.fill("Pelicans at one.");
  await page.evaluate((id) => (location.hash = `#/notes/${id}`), b);
  await expect(editor).toContainText("Text of Quay B.");
  await expect(panel(page)).toHaveCount(0);
  await expect(kept).toBeVisible();
  await expect(kept).not.toContainText("Pelicans");
  await page.screenshot({ path: test.info().outputPath("kept.png") });
  await kept.getByRole("button", { name: "Show" }).click();
  await expect(words).toHaveValue("Pelicans at one.");
  await expect(kept).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath("back.png") });
  await editor.getByText("Text of Quay A.").click();
  await page.keyboard.press("End");
  await page.getByRole("button", { name: "Insert" }).click();
  await expect(editor).toContainText("Text of Quay A. Pelicans at one.");

  // leaving while it records
  await record(page);
  await page.evaluate((id) => (location.hash = `#/notes/${id}`), b);
  await expect(kept).toBeVisible();
  await expect(editor).toContainText("Text of Quay B.");
  await expect(page).not.toHaveTitle(/\u{1F534}/u);
  // the browser asks before a reload
  const asked = page.waitForEvent("dialog");
  const reload = page.evaluate(() => location.reload()).catch(() => undefined);
  const dialog = await asked;
  expect(dialog.type()).toBe("beforeunload");
  await dialog.dismiss();
  await reload;
  await page.evaluate((id) => (location.hash = `#/notes/${id}`), a);
  await expect(words).toHaveValue(HEARD);
  await expect(kept).toHaveCount(0);
  await panel(page).getByRole("button", { name: "Discard" }).click();
  await expect(panel(page)).toHaveCount(0);
  await page.goto(`/#/notes/${b}`);
  await page.reload(); // nothing is asked any more
  await expect(editor).toContainText("Text of Quay B.");
});

test("a pad left while the words are being made; capture keeps its box open for words not yet in it", async ({ page }) => {
  const words = page.getByRole("textbox", { name: /What was heard/ });
  const kept = page.locator("[data-sonner-toast]").filter({ hasText: "What you said is not in the text yet" });
  await page.route("**/api/speech/text*", async (route) => {
    await new Promise((r) => setTimeout(r, 1500));
    await route.continue();
  });
  await page.goto("/#/scratch");
  await expect(page.getByRole("textbox", { name: /Scratchpad text/ })).toBeVisible();
  await record(page);
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.evaluate(() => (location.hash = "#/today"));
  await expect(kept).toContainText("being turned into words");
  await expect(kept).not.toContainText("being turned into words");
  await kept.getByRole("button", { name: "Show" }).click();
  await expect(words).toHaveValue(HEARD);
  await words.press("Escape");
  await expect(panel(page)).toHaveCount(0);

  await page.evaluate(() => (location.hash = "#/today"));
  await expect(page.locator("main h1").first()).toBeVisible();
  await page.keyboard.press("c");
  const input = page.getByRole("textbox", { name: "Capture text" });
  await input.fill(`Spoken task ${Date.now()}`);
  await record(page);
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(words).toHaveValue(HEARD);
  await input.press("Enter");
  await expect(page.getByText("Task captured")).toBeVisible();
  await expect(words).toHaveValue(HEARD); // the box did not close over them
  await input.press("Escape");
  await page.getByRole("button", { name: "Discard" }).last().click();
  await expect(input).toHaveCount(0);
  await expect(kept).toHaveCount(0);
});

test("words for a locked note are not readable while its lock is closed, and are there after", async ({ page, request }) => {
  const PASSWORD = "office secret 42"; // the same as lock.spec.ts
  const lock = (await (await request.get("/api/lock")).json()) as { configured: boolean };
  await request.post(lock.configured ? "/api/lock/unlock" : "/api/lock/setup", { data: { password: PASSWORD } });
  const { id } = (await (await request.post("/api/notes", { data: { title: "Sealed quay", body: "Behind the lock.", locked: true } })).json()) as { id: string };
  const words = page.getByRole("textbox", { name: /What was heard/ });
  await page.goto(`/#/notes/${id}`);
  await page.locator(".ProseMirror").getByText("Behind the lock.").click();
  await record(page);
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await words.fill("Zqheron at dusk");
  await page.keyboard.press("Control+k");
  await page.getByPlaceholder(/^Search, or do/).fill("lock now");
  await page.getByRole("option", { name: "Lock now" }).click();
  await expect(page.locator(".ProseMirror")).toHaveCount(0);
  await expect(words).toHaveCount(0);
  const seen = await page.evaluate(() => document.documentElement.outerHTML + JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
  expect(seen).not.toContain("Zqheron");
  await page.getByRole("button", { name: /^Unlock/ }).first().click();
  await page.getByLabel(/password/i).first().fill(PASSWORD);
  await page.keyboard.press("Enter");
  await expect(words).toHaveValue("Zqheron at dusk");
  await panel(page).getByRole("button", { name: "Discard" }).click();
  await request.post("/api/lock/lock");
});

const PASSWORD = "office secret 42"; // the same as lock.spec.ts
const lockOpen = async (request: APIRequestContext) => {
  const lock = (await (await request.get("/api/lock")).json()) as { configured: boolean };
  await request.post(lock.configured ? "/api/lock/unlock" : "/api/lock/setup", { data: { password: PASSWORD } });
};
const keptWords = (page: Page) => page.locator("[data-sonner-toast]").filter({ hasText: "What you said is not in the text yet" });

for (const locked of [false, true])
  test(`the ${locked ? "locked " : ""}note was deleted meanwhile: its words are read apart and go into a new ${locked ? "locked " : ""}note`, async ({ page, request }) => {
    await lockOpen(request);
    const { id } = (await (await request.post("/api/notes", { data: { title: "Short lived", body: "Soon gone.", locked } })).json()) as { id: string };
    await page.goto(`/#/notes/${id}`);
    await page.locator(".ProseMirror").getByText("Soon gone.").click();
    await record(page);
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await page.getByRole("textbox", { name: /What was heard/ }).fill("Zqgull at dawn");
    await page.evaluate(() => (location.hash = "#/today"));
    await expect(keptWords(page)).toBeVisible();
    await request.delete(`/api/notes/${id}`);
    await keptWords(page).getByRole("button", { name: "Show" }).click();
    const box = page.getByRole("dialog", { name: "What you said" });
    const words = box.getByRole("textbox", { name: "What you said" });
    await expect(words).toHaveValue("Zqgull at dawn");
    await page.screenshot({ path: test.info().outputPath("apart.png") });
    await page.keyboard.press("Escape"); // no choice made: still kept
    await expect(box).toHaveCount(0);
    await keptWords(page).getByRole("button", { name: "Show" }).click();
    await expect(words).toHaveValue("Zqgull at dawn");
    if (locked) {
      await request.post("/api/lock/lock");
      await expect(box).toHaveCount(0, { timeout: 20_000 });
      expect(await page.evaluate(() => document.documentElement.outerHTML + JSON.stringify({ ...localStorage }))).not.toContain("Zqgull");
      await keptWords(page).getByRole("button", { name: "Show" }).click();
      await page.getByLabel(/password/i).first().fill(PASSWORD);
      await page.keyboard.press("Enter");
    }
    await expect(words).toHaveValue("Zqgull at dawn");
    await box.getByRole("button", { name: locked ? "Make a locked note" : "Make a note" }).click();
    await page.locator("[data-sonner-toast]").filter({ hasText: /note made/i }).getByRole("button", { name: "Open" }).click();
    await expect(page.locator(".ProseMirror")).toContainText("Zqgull at dawn");
    const made = (await (await request.get(`/api/notes/${page.url().split("/").pop()}`)).json()) as { locked: boolean };
    expect(made.locked).toBe(locked);
    await expect(keptWords(page)).toHaveCount(0);
    await request.post("/api/lock/lock");
  });

test("the lock closes during a recording: the microphone stops, and after unlocking it is turned into words", async ({ page, request }) => {
  await lockOpen(request);
  const { id } = (await (await request.post("/api/notes", { data: { title: "Sealed pier", body: "Behind the lock.", locked: true } })).json()) as { id: string };
  let sent = 0;
  page.on("request", (r) => void (r.url().includes("/api/speech/text") && sent++));
  await page.goto(`/#/notes/${id}`);
  await page.locator(".ProseMirror").getByText("Behind the lock.").click();
  await record(page);
  await request.post("/api/lock/lock"); // somewhere else
  await expect(page.locator(".ProseMirror")).toHaveCount(0, { timeout: 20_000 });
  await expect(page).not.toHaveTitle(/\u{1F534}/u);
  await expect(panel(page)).toHaveCount(0);
  await page.getByRole("button", { name: /^Unlock/ }).first().click();
  await page.getByLabel(/password/i).first().fill(PASSWORD);
  await page.keyboard.press("Enter");
  await expect(panel(page)).toContainText("the lock was closed");
  expect(sent).toBe(0);
  await panel(page).getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("textbox", { name: /What was heard/ })).toHaveValue(HEARD);
  await panel(page).getByRole("button", { name: "Discard" }).click();
  await request.post("/api/lock/lock");
});

test("the Draw box closed, or its board left, while it records: the words wait there", async ({ page, request }) => {
  await page.addInitScript(() => localStorage.setItem("ppos-board-smart", "1"));
  const board = (await (await request.post("/api/boards", { data: { title: "Left board" } })).json()) as { id: string };
  const words = page.getByRole("textbox", { name: /What was heard/ });
  await page.goto(`/#/boards/${board.id}`);
  await page.getByRole("button", { name: "Draw", exact: true }).click();
  await record(page);
  await page.evaluate(() => (location.hash = "#/today"));
  await expect(keptWords(page)).toBeVisible();
  await keptWords(page).getByRole("button", { name: "Show" }).click();
  await expect(words).toHaveValue(HEARD);
  await expect(keptWords(page)).toHaveCount(0);
  await panel(page).getByRole("button", { name: "Insert" }).click();
  await expect(page.getByLabel("What to draw", { exact: true })).toHaveValue(HEARD);
});

test("Lock now in another window takes the words off this one at once", async ({ page, context, request }) => {
  await lockOpen(request);
  const { id } = (await (await request.post("/api/notes", { data: { title: "Two windows", body: "Behind the lock.", locked: true } })).json()) as { id: string };
  const other = await context.newPage();
  await other.goto("/#/today");
  await expect(other.locator("main h1").first()).toBeVisible();
  await page.goto(`/#/notes/${id}`);
  await page.locator(".ProseMirror").getByText("Behind the lock.").click();
  await record(page);
  await page.getByRole("button", { name: "Done", exact: true }).click();
  const words = page.getByRole("textbox", { name: /What was heard/ });
  await words.fill("Zqtern at noon");
  await page.route("**/api/lock", () => undefined); // this window gets no answer about the lock: only the signal can tell it
  await other.keyboard.press("Control+k");
  await other.getByPlaceholder(/^Search, or do/).fill("lock now");
  await other.getByRole("option", { name: "Lock now" }).click();
  await expect(words).toHaveCount(0, { timeout: 2000 });
  await page.unroute("**/api/lock");
  await request.post("/api/lock/lock");
});
