import { expect, type Page, test } from "@playwright/test";

// One microphone for the whole app (B-178), with the default "Insert at once". The same stand-in as speaking.spec.ts.

test.use({ permissions: ["microphone"], launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] } });
test.describe.configure({ mode: "serial" });

const HEARD = "pelicans land at noon";
const sign = (page: Page) => page.getByRole("group", { name: "Speaking" });
const mic = (page: Page) => page.getByRole("button", { name: "Microphone: speak anywhere" }).locator("visible=true");
const words = (page: Page) => page.getByRole("textbox", { name: /What was heard/ });
const ready = async (page: Page) => expect(page.locator("main h1").first()).toBeVisible();

async function down(page: Page) {
  for (const k of ["Control", "Shift", "Space"]) await page.keyboard.down(k);
}
async function up(page: Page) {
  for (const k of ["Space", "Shift", "Control"]) await page.keyboard.up(k);
}
async function hold(page: Page) {
  await down(page);
  await expect(sign(page)).toContainText("Recording");
  await page.waitForTimeout(800);
  await up(page);
}

test.beforeAll(async ({ request }) => {
  await request.patch("/api/settings", { data: { speaking: true } });
});
test.afterAll(async ({ request }) => {
  await request.patch("/api/settings", { data: { speaking: false } });
});

test("no field focused: quick capture opens with the words in its line, and nothing is saved", async ({ page }) => {
  let saved = 0;
  page.on("request", (r) => void (r.method() === "POST" && new URL(r.url()).pathname === "/api/capture" && saved++));
  await page.goto("/#/today");
  await ready(page);
  await hold(page);
  const input = page.getByRole("textbox", { name: "Capture text" });
  await expect(input).toHaveValue(HEARD);
  await expect(input).toBeFocused();
  await expect(sign(page)).toHaveCount(0);
  await expect(page.locator("[data-voice-said]")).toHaveText("The words are in. Undo takes them back.");
  await input.press("Control+z");
  await expect(input).toHaveValue("");
  expect(saved).toBe(0);
});

test("a React-controlled text area of a dialog: at the cursor, kept after the next draw, one Undo", async ({ page, request }) => {
  const task = (await (await request.post("/api/tasks", { data: { title: "Spoken task", description: "Before after." } })).json()) as { id: string };
  await page.goto(`/#/task/${task.id}`);
  const box = page.getByRole("textbox", { name: "Description" });
  await expect(box).toHaveValue("Before after.");
  await box.click();
  await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(6, 6));
  await down(page);
  await expect(sign(page)).toContainText("Recording");
  // the sign belongs to the dialog, so that the keyboard can reach it
  await expect(page.getByRole("dialog").getByRole("group", { name: "Speaking" })).toBeVisible();
  await page.waitForTimeout(800);
  await up(page);
  await expect(box).toHaveValue(`Before ${HEARD} after.`);
  await page.waitForTimeout(1500);
  await expect(box).toHaveValue(`Before ${HEARD} after.`);
  await expect.poll(async () => ((await (await request.get(`/api/tasks/${task.id}`)).json()) as { description: string }).description, { timeout: 10_000 }).toContain("pelicans");
  await box.press("Control+z");
  await expect(box).toHaveValue("Before after.");
});

test("the dock's microphone: into the field the cursor is in; Cancel, Stop", async ({ page }) => {
  await page.goto("/#/settings/notes");
  await ready(page);
  const search = page.getByRole("searchbox").or(page.getByPlaceholder(/Search settings/)).first();
  await search.click();
  await mic(page).click();
  await expect(sign(page)).toContainText("Recording");
  await sign(page).getByRole("button", { name: "Cancel" }).click();
  await expect(sign(page)).toHaveCount(0);
  await expect(search).toHaveValue("");
  await mic(page).click();
  await page.waitForTimeout(800);
  await sign(page).getByRole("button", { name: "Stop" }).click();
  await expect(search).toHaveValue(HEARD);
  await expect(search).toBeFocused();
  await search.fill("");
  await page.keyboard.press("Escape");
});

test("the cursor moved while speaking: the words are shown, not put in, and the focus is not taken", async ({ page, request }) => {
  const task = (await (await request.post("/api/tasks", { data: { title: "Moved on", description: "Here." } })).json()) as { id: string };
  await page.goto(`/#/task/${task.id}`);
  const box = page.getByRole("textbox", { name: "Description" });
  const title = page.getByRole("dialog").locator("textarea.sheet-title");
  await box.click();
  await down(page);
  await expect(sign(page)).toContainText("Recording");
  await page.waitForTimeout(800);
  await title.click();
  await sign(page).getByRole("button", { name: "Stop" }).click();
  await up(page);
  await expect(words(page)).toHaveValue(HEARD);
  await expect(words(page)).not.toBeFocused();
  await expect(box).toHaveValue("Here.");
  await box.click();
  await sign(page).getByRole("button", { name: "Insert" }).click();
  await expect(box).toHaveValue(new RegExp(HEARD));
});

test("a field that is gone: its words are kept and read apart", async ({ page, request }) => {
  const task = (await (await request.post("/api/tasks", { data: { title: "Short", description: "" } })).json()) as { id: string };
  await page.goto(`/#/task/${task.id}`);
  await page.getByRole("textbox", { name: "Description" }).click();
  await down(page);
  await expect(sign(page)).toContainText("Recording");
  await page.waitForTimeout(800);
  await page.mouse.click(5, 500); // beside the sheet: it closes, and the field with it
  await up(page);
  const kept = page.locator("[data-sonner-toast]").filter({ hasText: "What you said is not in the text yet" });
  await expect(kept).toBeVisible();
  await expect(kept).not.toContainText("pelicans");
  await kept.getByRole("button", { name: "Show" }).click();
  const apart = page.getByRole("dialog", { name: "What you said" });
  await expect(apart.getByRole("textbox", { name: "What you said" })).toHaveValue(HEARD);
  await expect(apart).toContainText("is not on screen any more");
  await apart.getByRole("button", { name: "Discard" }).click();
});

test("never on a password field or the Vault page; the key can be changed", async ({ page, request }) => {
  await page.goto("/#/vault");
  await expect(page.locator(".vt-gate, .vt").first()).toBeVisible();
  await expect(mic(page)).toHaveCount(0);
  await page.keyboard.press("Control+Shift+Space");
  await expect(sign(page)).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Capture text" })).toHaveCount(0);
  const password = page.locator('input[type="password"]').first();
  if (await password.count()) {
    await password.click();
    await page.keyboard.press("Control+Shift+Space");
    await expect(sign(page)).toHaveCount(0);
  }
  await request.patch("/api/settings", { data: { shortcut_changes: { "app.speak": "Alt+Shift+KeyM" } } });
  await page.goto("/#/today");
  await ready(page);
  await page.reload();
  await ready(page);
  await page.keyboard.press("Control+Shift+Space");
  await expect(sign(page)).toHaveCount(0);
  await page.keyboard.down("Alt");
  await page.keyboard.down("Shift");
  await page.keyboard.down("m");
  await expect(sign(page)).toContainText("Recording");
  await page.waitForTimeout(800);
  await page.keyboard.up("m");
  await expect(page.getByRole("textbox", { name: "Capture text" })).toHaveValue(HEARD);
  await page.keyboard.up("Shift");
  await page.keyboard.up("Alt");
  await request.patch("/api/settings", { data: { shortcut_changes: { "app.speak": null } } });
});

test("microphone refused: one sentence and the way to Settings", async ({ page }) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("no", "NotAllowedError"));
  });
  await page.goto("/#/today");
  await ready(page);
  await mic(page).click();
  const said = page.locator("[data-sonner-toast]").filter({ hasText: "not allowed to use the microphone" });
  await expect(said).toBeVisible();
  await said.getByRole("button", { name: "Settings" }).click();
  await expect(page).toHaveURL(/settings\/notes/);
});

test("the dock hidden: the microphone floats; on a phone it is in the bar; a setting hides it; not set up leads there", async ({ page, request }) => {
  await page.goto("/#/today");
  await ready(page);
  await expect(mic(page)).toHaveCount(1);
  await request.patch("/api/settings", { data: { shortcut_changes: { "cmd.dock-hidden": "Alt+Shift+KeyH", "cmd.dock-shown": "Alt+Shift+KeyG" } } });
  await page.reload();
  await ready(page);
  const dock = (mode: "hidden" | "shown") => page.keyboard.press(mode === "hidden" ? "Alt+Shift+H" : "Alt+Shift+G");
  await dock("hidden");
  await expect(mic(page)).toHaveCount(1);
  await expect(mic(page)).toHaveClass(/voice-fab/);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(mic(page)).toHaveClass(/bar-mic/);
  const box = (await mic(page).boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(44);
  expect(box.height).toBeGreaterThanOrEqual(44);
  await mic(page).click();
  await expect(sign(page)).toContainText("Recording");
  // the laid-out height: the press effect shrinks what is drawn by a hair
  expect(await sign(page).getByRole("button", { name: "Stop", exact: true }).evaluate((b: HTMLElement) => b.offsetHeight)).toBeGreaterThanOrEqual(44);
  await sign(page).getByRole("button", { name: "Cancel" }).click();
  await request.patch("/api/settings", { data: { speaking: false } });
  await page.reload();
  await ready(page);
  await mic(page).click();
  const said = page.locator("[data-sonner-toast]").filter({ hasText: "Speaking is not set up yet" });
  await said.getByRole("button", { name: "Settings" }).click();
  await expect(page).toHaveURL(/settings\/notes/);
  await page.getByRole("switch", { name: "Microphone button" }).click();
  await expect(mic(page)).toHaveCount(0);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await dock("shown");
  await request.patch("/api/settings", { data: { shortcut_changes: { "cmd.dock-hidden": null, "cmd.dock-shown": null } } });
});
