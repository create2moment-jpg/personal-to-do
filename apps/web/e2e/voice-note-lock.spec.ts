import { type APIRequestContext, expect, type Page, test } from "@playwright/test";

// A voice note begun over a locked note or board is as locked as it (B-178).

test.use({ serviceWorkers: "block", permissions: ["microphone"], launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] } });
test.describe.configure({ mode: "serial" });

const PASSWORD = "office secret 42"; // the same as lock.spec.ts
// words of this spec's own: other specs leave notes with the stand-in engine's sentence, which the list of notes shows
const HEARD = `secret egrets ${Date.now().toString(36)}`;
const sign = (page: Page) => page.getByRole("group", { name: "Voice note" });

test.beforeAll(async ({ request }) => void (await request.patch("/api/settings", { data: { speaking: true } })));
test.afterAll(async ({ request }) => void (await request.patch("/api/settings", { data: { speaking: false } })));
test.afterEach(async ({ request }) => void (await request.post("/api/lock/lock")));

async function open(request: APIRequestContext) {
  const s = (await (await request.get("/api/lock")).json()) as { configured: boolean };
  await request.post(s.configured ? "/api/lock/unlock" : "/api/lock/setup", { data: { password: PASSWORD } });
}
async function overLocked(page: Page, request: APIRequestContext, kind: "note" | "board") {
  await page.route("**/api/speech/text*", (route) => route.fulfill({ json: { text: HEARD } }));
  await open(request);
  const made = (await (await request.post(`/api/${kind}s`, { data: { title: `Spoken over ${Date.now().toString(36)}` } })).json()) as { id: string };
  expect((await request.post(`/api/${kind}s/${made.id}/lock`)).status()).toBe(200);
  await page.goto(`/#/${kind}s/${made.id}`);
  await expect(page.locator(kind === "note" ? `[data-lock-id="${made.id}"] .ProseMirror` : `[data-lock-id="${made.id}"] .board-stage`)).toBeVisible();
  await page.keyboard.press("Control+k");
  await page.getByPlaceholder(/^Search, or do/).fill("voice note");
  await page.getByRole("option", { name: "Voice note" }).click();
  await expect(sign(page)).toContainText("recording");
  await page.waitForTimeout(900);
}
/** Nothing of what was said can be had from the sign. */
async function onlyWaiting(page: Page) {
  await expect(sign(page)).toContainText("A voice note is waiting");
  await expect(sign(page).getByRole("button")).toHaveText(["Unlock"]);
  await expect(sign(page).getByRole("checkbox")).toHaveCount(0);
  await expect(page.getByText(HEARD)).toHaveCount(0);
}
async function unlockFromSign(page: Page) {
  await sign(page).getByRole("button", { name: "Unlock" }).click();
  const unlock = page.getByRole("dialog", { name: "Unlock" });
  await unlock.getByLabel(/^Password/).fill(PASSWORD);
  await unlock.getByRole("button", { name: /Unlock/ }).click();
}
async function savedNote(page: Page, request: APIRequestContext) {
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: "Voice note saved to the Inbox" });
  await toast.getByRole("button", { name: "Open" }).click();
  await expect(page).toHaveURL(/#\/notes\//);
  const id = page.url().split("/").pop()!;
  return (await (await request.get(`/api/notes/${id}`)).json()) as { id: string; locked: boolean; body: string };
}

for (const kind of ["note", "board"] as const) {
  test(`a locked ${kind}: the lock closes while recording; after unlocking a locked note with its recording`, async ({ page, request }) => {
    await overLocked(page, request, kind);
    await sign(page).getByRole("checkbox").check();
    await request.post("/api/lock/lock");
    await onlyWaiting(page);
    await unlockFromSign(page);
    const note = await savedNote(page, request);
    expect(note.locked).toBe(true);
    expect(note.body).toContain(HEARD);
    const file = /\((\/api\/notes\/files\/[0-9a-f]{64}\.wav)/.exec(note.body)![1]!;
    expect((await (await request.get(file)).body()).subarray(0, 4).toString()).toBe("RIFF");
    await request.post("/api/lock/lock");
    expect((await request.get(file)).status()).toBe(423);
  });
}
