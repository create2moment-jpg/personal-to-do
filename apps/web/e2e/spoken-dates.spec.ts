import { expect, type Page, test } from "@playwright/test";

// Dates said aloud, in quick capture (B-178). The words are given by the route; the reading is the page's own.

test.use({ permissions: ["microphone"], launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] } });
test.describe.configure({ mode: "serial" });

const box = (page: Page) => page.getByRole("textbox", { name: "Capture text" });
const chips = (page: Page) => page.getByRole("group", { name: "Read from what you said" });
async function say(page: Page, words: string) {
  await page.route("**/api/speech/text*", (route) => route.fulfill({ json: { text: words } }));
  await page.goto("/#/today");
  await expect(page.locator("main h1").first()).toBeVisible();
  await page.keyboard.press("c");
  await expect(box(page)).toBeFocused();
  await page.getByRole("button", { name: "Speak instead of typing" }).click();
  await page.waitForTimeout(900);
  await page.getByRole("button", { name: "Stop recording" }).click();
  await expect(box(page)).toHaveValue(words);
}
const tasks = async (page: Page) => (await (await page.request.get("/api/tasks?limit=5000")).json()) as { title: string; description: string; scheduled_date: string | null; estimate_minutes: number | null }[];

test.beforeAll(async ({ request }) => {
  await request.patch("/api/settings", { data: { speaking: true } });
});
test.afterAll(async ({ request }) => {
  await request.patch("/api/settings", { data: { speaking: false } });
});

test("chips say what was read; unsure asks; the words stay until Save; then the task has them as fields", async ({ page }) => {
  const words = "Remind me to prepare the pelican review tomorrow at 3 30 for 30 minutes.";
  await say(page, words);
  await expect(chips(page)).toContainText("Tomorrow");
  await expect(chips(page)).toContainText("30m");
  await expect(chips(page)).toContainText("not set");
  await expect(box(page)).toHaveValue(words);
  await chips(page).getByRole("button", { name: "15:30", exact: true }).click();
  await expect(chips(page)).not.toContainText("not set");
  await expect(page.locator(".capture-preview")).toContainText("at 15:30");
  await page.screenshot({ path: test.info().outputPath("chips.png") });
  await box(page).press("Enter");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const made = (await tasks(page)).find((t) => t.title === "Prepare the pelican review")!;
  expect(made.description).toContain(words);
  expect(made.estimate_minutes).toBe(30);
  expect(made.scheduled_date).not.toBeNull();
});

test("a removed chip leaves its words alone; typed words are not read", async ({ page }) => {
  await say(page, "Count the herons tomorrow");
  await chips(page).getByRole("button", { name: "Remove Tomorrow" }).click();
  await expect(chips(page)).toHaveCount(0);
  await expect(page.locator(".capture-preview")).toContainText("Backlog");
  await box(page).press("End");
  await box(page).pressSequentially(" on friday");
  await expect(chips(page)).toHaveCount(0);
  await box(page).press("Enter");
  await expect.poll(async () => (await tasks(page)).some((t) => t.title === "Count the herons tomorrow on friday")).toBe(true);
});

test("a save that fails gives the spoken words and the chips back", async ({ page }) => {
  await say(page, "Feed the storks tomorrow");
  await page.route("**/api/capture", (route) => route.fulfill({ status: 500, json: { detail: "no" } }));
  await box(page).press("Enter");
  await expect(box(page)).toHaveValue("Feed the storks tomorrow");
  await expect(chips(page)).toContainText("Tomorrow");
});

test("on a phone the chips fit and can be hit", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/api/speech/text*", (route) => route.fulfill({ json: { text: "Anrufen morgen um halb vier" } }));
  await page.goto("/#/today");
  await page.getByRole("button", { name: "Capture", exact: true }).click();
  await page.getByRole("button", { name: "Speak instead of typing" }).click();
  await page.waitForTimeout(900);
  await page.getByRole("button", { name: "Stop recording" }).click();
  await expect(chips(page)).toContainText("halb vier");
  expect((await box(page).boundingBox())!.width).toBeGreaterThan(250); // the line is not squeezed by the buttons
  const b = (await chips(page).boundingBox())!;
  expect(b.x + b.width).toBeLessThanOrEqual(390);
  for (const button of await chips(page).getByRole("button").all()) expect(await button.evaluate((e: HTMLElement) => e.offsetHeight)).toBeGreaterThanOrEqual(44);
});
