import { expect, type Page, test } from "@playwright/test";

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
