/** Copies of a locked note's text: they are locked too, and nothing readable is left in the browser. */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const PASSWORD = "office secret 42";
test.use({ serviceWorkers: "block" });
test.afterEach(async ({ request }) => void (await request.post("/api/lock/lock")));

async function unlock(request: APIRequestContext) {
  await request.post("/api/lock/setup", { data: { password: PASSWORD } });
  await request.post("/api/lock/unlock", { data: { password: PASSWORD } });
}
const unlockOnly = (request: APIRequestContext) => request.post("/api/lock/unlock", { data: { password: PASSWORD } });
const uid = () => `${Date.now()}${Math.floor(Math.random() * 1000)}`;
async function makeNote(request: APIRequestContext, title: string, locked = true) {
  await unlock(request);
  const n = (await (await request.post("/api/notes", { data: { title, body: "start" } })).json()) as { id: string };
  if (locked) await request.post(`/api/notes/${n.id}/lock`);
  return n.id;
}
type Listed = { id: string; title: string; locked: boolean };
const copiesOf = async (request: APIRequestContext, title: string) => ((await (await request.get("/api/notes")).json()) as Listed[]).filter((n) => n.title.startsWith(`${title} (`));
const bodyOf = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/notes/${id}`)).json()) as { body: string }).body;
const readable = (page: Page) => page.evaluate(() => [localStorage, sessionStorage].flatMap((s) => Object.entries(s).filter(([, v]) => String(v).includes("SECRET")).map(([k]) => k)));
const putOut = (page: Page, id: string, body: string, known = "start") =>
  page.evaluate(([k, v]) => localStorage.setItem(k!, v!), [`ppos.note-outbox.${id}.deadtab`, JSON.stringify({ at: 1, pending: { body }, known })]);
const open = async (page: Page, id: string) => {
  await page.goto(`/#/notes/${id}`);
  await expect(page.locator(".ProseMirror").first()).toBeVisible();
};
async function failPatch(page: Page, id: string) {
  const state = { on: true };
  await page.route(`**/api/notes/${id}`, (r) => (state.on && r.request().method() === "PATCH" ? r.fulfill({ status: 500, body: "{}" }) : r.continue()));
  return state;
}
async function type(page: Page, text: string) {
  await page.locator(".ProseMirror").first().click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(text);
}

test("lock copies: a restored entry is removed after a failed save and a retry, with no copy later", async ({ page, request }) => {
  const title = `Retry ${uid()}`;
  const id = await makeNote(request, title);
  await page.goto("/#/tasks");
  await putOut(page, id, "start SECRETOLD");
  const fail = await failPatch(page, id);
  await open(page, id);
  await page.waitForTimeout(1500);
  fail.on = false;
  await expect.poll(() => bodyOf(request, id), { timeout: 20_000 }).toContain("SECRETOLD");
  await expect.poll(() => readable(page)).toEqual([]);
  await page.reload();
  await expect(page.locator(".ProseMirror")).toContainText("SECRETOLD");
  await page.waitForTimeout(2000);
  expect(await copiesOf(request, title)).toEqual([]);
});

test("lock copies: an old entry under newer text is kept as a locked copy", async ({ page, request }) => {
  const title = `Older ${uid()}`;
  const id = await makeNote(request, title);
  await request.patch(`/api/notes/${id}`, { data: { body: "newer" } });
  await page.goto("/#/tasks");
  await putOut(page, id, "start SECRETOLD");
  await open(page, id);
  await expect.poll(async () => (await copiesOf(request, title)).map((n) => n.locked), { timeout: 15_000 }).toEqual([true]);
  await expect.poll(() => readable(page)).toEqual([]);
});

test("lock copies: “Keep mine as a copy” makes a locked copy", async ({ page, request }) => {
  const title = `Both ${uid()}`;
  const id = await makeNote(request, title);
  await open(page, id);
  await request.patch(`/api/notes/${id}`, { data: { body: "theirs" } });
  await type(page, " SECRETMINE");
  await page.getByRole("button", { name: "Keep mine as a copy" }).click();
  await expect.poll(async () => (await copiesOf(request, title)).map((n) => n.locked), { timeout: 15_000 }).toEqual([true]);
});

test("lock copies: leaving a locked note in conflict after the lock closed waits for the password", async ({ page, request }) => {
  test.setTimeout(75_000);
  const title = `Leave ${uid()}`;
  const id = await makeNote(request, title);
  await open(page, id);
  await request.patch(`/api/notes/${id}`, { data: { body: "theirs" } });
  await type(page, " SECRETLEFT");
  await expect(page.getByRole("button", { name: "Keep mine as a copy" })).toBeVisible();
  await request.post("/api/lock/lock");
  await page.evaluate(() => (location.hash = "#/tasks"));
  await expect(page.getByText("Your text is kept and is saved, locked, once you unlock")).toBeVisible({ timeout: 15_000 });
  expect(await copiesOf(request, title)).toEqual([]);
  await request.post("/api/lock/unlock", { data: { password: PASSWORD } });
  await expect.poll(async () => (await copiesOf(request, title)).map((n) => n.locked), { timeout: 45_000 }).toEqual([true]);
});

test("lock copies: locking restores what a closed tab left, and leaves nothing readable", async ({ page, request }) => {
  const title = `Kept ${uid()}`;
  const id = await makeNote(request, title, false);
  await open(page, id);
  await page.waitForTimeout(500);
  await putOut(page, id, "start SECRETOLD");
  await page.getByRole("button", { name: "Lock", exact: true }).click();
  await expect(page.getByText("Note locked")).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => readable(page)).toEqual([]);
  expect(await bodyOf(request, id)).toContain("SECRETOLD");
});

test("lock copies: the first unlock handles old entries of locked notes that are not open", async ({ page, request }) => {
  const id = await makeNote(request, `Asleep ${uid()}`);
  const other = await makeNote(request, `Other ${uid()}`);
  await request.post("/api/lock/lock");
  await page.goto("/#/tasks");
  await putOut(page, id, "start SECRETOLD");
  await open(page, other).catch(() => undefined);
  await page.getByRole("dialog", { name: "Unlock" }).or(page.getByRole("region", { name: /Locked/ })).first().waitFor();
  if (!(await page.getByRole("dialog", { name: "Unlock" }).isVisible())) await page.getByRole("region", { name: /Locked/ }).getByRole("button", { name: /Unlock/ }).click();
  const dialog = page.getByRole("dialog", { name: "Unlock" });
  await dialog.getByLabel("Password").fill(PASSWORD);
  await dialog.getByRole("button", { name: "Unlock" }).click();
  await expect.poll(() => bodyOf(request, id), { timeout: 15_000 }).toContain("SECRETOLD");
  await expect.poll(() => readable(page)).toEqual([]);
});

test("lock copies: locking in one window stops the other one writing readable copies", async ({ page, context, request }) => {
  const id = await makeNote(request, `Two ${uid()}`, false);
  await open(page, id);
  await failPatch(page, id);
  await type(page, " SECRETTWO");
  await expect.poll(() => readable(page)).not.toEqual([]);
  const second = await context.newPage();
  await open(second, await makeNote(request, `Three ${uid()}`, false));
  await second.evaluate((n) => (location.hash = `#/notes/${n}`), id);
  await expect(second.locator(".ProseMirror")).toContainText("start");
  await second.getByRole("button", { name: "Lock", exact: true }).click();
  const waits = second.getByText("Waiting for text typed earlier to be saved");
  await expect(waits).toBeVisible({ timeout: 3000 }); // said at once, not after the seconds it takes
  await expect(second.getByText("Not locked:")).toBeVisible({ timeout: 15_000 }); // the first window still holds text
  await expect(waits).toHaveCount(0);
  await request.post(`/api/notes/${id}/lock`); // locked anyway, from another device
  await expect.poll(() => readable(page), { timeout: 20_000 }).toEqual([]);
  await type(page, " SECRETMORE");
  await page.waitForTimeout(1500);
  expect(await readable(page)).toEqual([]);
});

test("lock copies: assistant answers are dropped when something is locked", async ({ page, request }) => {
  const id = await makeNote(request, `Asked ${uid()}`, false);
  await page.goto("/#/tasks");
  await page.evaluate(() => sessionStorage.setItem("assistant-answers", JSON.stringify([{ answer: "SECRETANSWER", sources: [] }])));
  await open(page, id);
  await page.getByRole("button", { name: "Lock", exact: true }).click();
  await expect(page.getByText("Note locked")).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => readable(page)).toEqual([]);
});

test("lock copies: dismissing the notice says the text stays, and can discard it", async ({ page, request }) => {
  const id = await makeNote(request, `Dismiss ${uid()}`);
  await request.post("/api/lock/lock");
  await page.goto("/#/tasks");
  await putOut(page, id, "start SECRETOLD");
  await page.reload();
  await page.getByRole("button", { name: /Dismiss the notice about Dismiss/ }).click();
  await expect(page.getByText("stays readable in this browser")).toBeVisible();
  await page.getByRole("button", { name: "Discard", exact: true }).click();
  await expect.poll(() => readable(page)).toEqual([]);
});

test("lock copies: pressing Lock with a kept text that differs makes a locked copy", async ({ page, request }) => {
  const title = `Differs ${uid()}`;
  const id = await makeNote(request, title, false);
  await open(page, id);
  await page.waitForTimeout(500);
  await putOut(page, id, "other SECRETOLD", "zzz");
  await page.getByRole("button", { name: "Lock", exact: true }).click();
  await expect(page.getByText("Note locked")).toBeVisible({ timeout: 15_000 });
  expect((await copiesOf(request, title)).map((n) => n.locked)).toEqual([true]);
  await expect.poll(() => readable(page)).toEqual([]);
});

test("lock copies: typing right after unlocking is no conflict", async ({ page, request }) => {
  const title = `Sealed ${uid()}`;
  const id = await makeNote(request, title);
  await page.goto("/#/tasks");
  await request.post("/api/lock/lock");
  await putOut(page, id, "start SECRETOLD");
  await page.goto(`/#/notes/${id}`);
  const dialog = page.getByRole("dialog", { name: "Unlock" });
  await page.getByRole("region", { name: "Locked note" }).getByRole("button", { name: /Unlock/ }).click();
  // slow saves: a background one for this note would race what is typed
  await page.route(`**/api/notes/${id}`, async (r) => {
    if (r.request().method() === "PATCH") await new Promise((res) => setTimeout(res, 1500));
    await r.continue();
  });
  await dialog.getByLabel("Password").fill(PASSWORD);
  await dialog.getByRole("button", { name: "Unlock" }).click();
  await expect(page.locator(".ProseMirror")).toBeVisible();
  await type(page, " TYPED");
  await expect.poll(() => bodyOf(request, id), { timeout: 20_000 }).toContain("TYPED");
  expect(await bodyOf(request, id)).toContain("SECRETOLD");
  await page.waitForTimeout(2000);
  await expect(page.getByRole("button", { name: "Keep mine as a copy" })).toHaveCount(0);
  expect(await copiesOf(request, title)).toEqual([]);
});

test("lock copies: “Discard copy” shows the text first and stops the copy being made", async ({ page, request }) => {
  test.setTimeout(90_000);
  const title = `Dead ${uid()}`;
  const id = await makeNote(request, title, false);
  await open(page, id);
  await page.waitForTimeout(500);
  await putOut(page, id, "other SECRETOLD", "zzz");
  const fail = { on: true };
  await page.route("**/api/notes", (r) => (fail.on && r.request().method() === "POST" ? r.fulfill({ status: 500, body: "{}" }) : r.continue()));
  await page.getByRole("button", { name: "Lock", exact: true }).click();
  const toast = page.locator("[data-sonner-toast]", { hasText: "Not locked" });
  await expect(toast).toContainText("other SECRETOLD", { timeout: 15_000 });
  await toast.getByRole("button", { name: "Discard copy" }).click();
  await expect.poll(() => readable(page)).toEqual([]);
  fail.on = false;
  await page.waitForTimeout(33_000); // past the longest wait between tries
  expect(await copiesOf(request, title)).toEqual([]);
});

test("lock copies: text of a locked note deleted for good is saved as a locked note", async ({ page, request }) => {
  const title = `Purged ${uid()}`;
  const id = await makeNote(request, title);
  await page.goto("/#/tasks");
  await putOut(page, id, "start SECRETOLD");
  await request.post("/api/lock/lock");
  await open(page, id).catch(() => undefined); // this browser sees that the note is locked
  await expect(page.getByRole("region", { name: "Locked note" }).or(page.getByRole("dialog")).first()).toBeVisible();
  await page.goto("/#/tasks");
  await unlockOnly(request);
  await request.delete(`/api/notes/${id}`);
  const trash = (await (await request.get("/api/notes/trash")).json()) as { snapshot: string; total: number };
  await request.delete(`/api/notes/trash?until=${encodeURIComponent(trash.snapshot)}&expect=${trash.total}`);
  await page.reload();
  const notice = page.getByRole("region", { name: /Unsaved text/ }).locator("li", { hasText: "no longer exists" });
  await notice.getByRole("button", { name: "Save as a new note" }).first().click();
  await expect.poll(async () => ((await (await request.get("/api/notes")).json()) as Listed[]).filter((n) => n.title.includes("(recovered")).map((n) => n.locked), { timeout: 15_000 }).toContain(true);
  await expect.poll(() => readable(page)).toEqual([]);
});

test("lock copies: “Lock now” in one window takes an open locked note off the screen of the others at once", async ({ page, context, request }) => {
  const id = await makeNote(request, `Shown ${uid()}`);
  await request.patch(`/api/notes/${id}`, { data: { body: "words nobody else should read" } });
  await open(page, id);
  await expect(page.locator(".ProseMirror").first()).toContainText("words nobody else should read");
  const other = await context.newPage();
  await other.goto("/#/settings/privacy");
  // the looks by the clock hang, so that only the signal between the windows is left; what is asked after it is answered
  let closed = false;
  await page.route("**/api/lock", async (r) => (closed ? r.continue() : new Promise<void>(() => undefined)));
  await page.waitForTimeout(3_500);
  closed = true;
  await other.getByRole("button", { name: "Lock now", exact: true }).click();
  await expect(page.getByText("words nobody else should read")).toHaveCount(0, { timeout: 1_500 });
});
