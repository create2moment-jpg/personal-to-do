import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// B-180: a line the owner typed leaves the box only when it is in the note
const PASSWORD = "office secret 42"; // the same as the other lock specs: one data folder
test.use({ serviceWorkers: "block" });

const at = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
const meeting = async (request: APIRequestContext, title: string, days: number, people: string[]) =>
  (await (await request.post("/api/meetings", { data: { title, start_at: at(days), minutes: 30, people } })).json()) as { id: string };
const noteOf = async (request: APIRequestContext, title: string) => {
  const found = ((await (await request.get("/api/notes/titles")).json()) as { id: string; title: string }[]).find((n) => n.title.startsWith(title))!;
  return (await (await request.get(`/api/notes/${found.id}`)).json()) as { id: string; body: string };
};
const lockOpen = async (request: APIRequestContext) => {
  const { configured } = (await (await request.get("/api/lock")).json()) as { configured: boolean };
  await request.post(`/api/lock/${configured ? "unlock" : "setup"}`, { data: { password: PASSWORD } });
};
const sheetOf = async (page: Page, id: string) => {
  await page.goto("/#/today");
  await page.getByRole("button", { name: /Search or jump to/ }).click();
  await expect(page.getByPlaceholder(/^Search, or do/)).toBeFocused();
  await page.keyboard.type(`prepare meeting ${id}`);
  await page.getByRole("option", { name: new RegExp(id) }).first().click();
  return page.getByRole("dialog", { name: "Prepare" });
};
const toast = (page: Page, words: string) => page.locator("[data-sonner-toast]").filter({ hasText: words });

test("typed while the note is written stays with the cursor; Undo adds the lines back to what the box holds", async ({ page, request }) => {
  const title = `Lines ${Date.now()}`;
  await meeting(request, title, 2, [`Ria ${title}`]);
  await request.post("/api/notes", { data: { title: "unrelated", body: "" } });
  const sheet = await sheetOf(page, title);
  const box = sheet.getByLabel("Your own lines");
  const put = sheet.getByRole("button", { name: "Put into the note" });

  // the note is made first, so that the next addition can be undone
  await box.fill("first line");
  await put.click();
  await expect(box).toHaveValue("");

  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  await page.route("**/api/prepare/note", async (r) => {
    await held;
    await r.continue();
  });
  await box.fill("sent line\n");
  await put.click();
  await box.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("typed meanwhile");
  for (let i = 0; i < "meanwhile".length; i++) await page.keyboard.press("ArrowLeft");
  release();
  await expect(box).toHaveValue("typed meanwhile");
  await page.keyboard.type("just ");
  await expect(box).toHaveValue("typed just meanwhile");
  expect((await noteOf(request, title)).body).toContain("sent line");

  await toast(page, "Added to").getByRole("button", { name: "Undo" }).click();
  await expect(box).toHaveValue("typed just meanwhile\nsent line");
  expect((await noteOf(request, title)).body).not.toContain("sent line");
  await page.reload();
  const again = await sheetOf(page, title);
  await expect(again.getByLabel("Your own lines")).toHaveValue("typed just meanwhile\nsent line");

  // put, Undo with an empty box: the lines show at once; put again: they are in the note
  await again.getByRole("button", { name: "Put into the note" }).click();
  await expect(again.getByLabel("Your own lines")).toHaveValue("");
  await toast(page, "Added to").getByRole("button", { name: "Undo" }).first().click();
  await expect(again.getByLabel("Your own lines")).toHaveValue("typed just meanwhile\nsent line");
  await again.getByRole("button", { name: "Put into the note" }).click();
  await expect(again.getByLabel("Your own lines")).toHaveValue("");
  const { body } = await noteOf(request, title);
  expect(body).toContain("- sent line");
  expect(body).toContain("- typed just meanwhile");
});

test("a locked note of the meeting: no box; what was typed before is shown as not locked and can be copied and removed", async ({ page, context, request }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await lockOpen(request);
  const title = `Shut ${Date.now()}`;
  const before = await meeting(request, title, -7, [`Sia ${title}`]);
  const coming = await meeting(request, title, 2, [`Sia ${title}`]);
  const last = (await (await request.post(`/api/meetings/${before.id}/note`, { data: {} })).json()) as { note_id: string };
  const next = (await (await request.post(`/api/meetings/${coming.id}/note`, { data: {} })).json()) as { note_id: string };
  expect((await request.post(`/api/notes/${last.note_id}/lock`)).ok()).toBe(true);

  const sheet = await sheetOf(page, title);
  // the title of a locked note is not put in unless chosen
  const lockedTitle = sheet.locator(".prep-line", { has: page.locator(".prep-sub", { hasText: "locked" }) });
  await expect(lockedTitle).toHaveClass(/out/);
  await sheet.getByLabel("Your own lines").fill("typed before the lock");
  await sheet.getByLabel("Your own lines").blur();
  await lockOpen(request);
  expect((await request.post(`/api/notes/${next.note_id}/lock`)).ok()).toBe(true);
  await page.reload();
  const shut = await sheetOf(page, title);
  await expect(shut.getByText("This meeting’s note is locked. Write there directly.")).toBeVisible();
  await expect(shut.getByLabel("Your own lines")).toHaveCount(0);
  await expect(shut.getByText("Not locked")).toBeVisible();
  await expect(shut.getByRole("button", { name: "Put into the note" })).toBeDisabled();
  await shut.getByRole("button", { name: "Copy: typed before the lock" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("typed before the lock");
  await shut.getByRole("button", { name: "Remove: typed before the lock" }).click();
  await expect(shut.getByText("Not locked")).toHaveCount(0);
  await toast(page, "Line removed").getByRole("button", { name: "Undo" }).click();
  await expect(shut.getByText("typed before the lock")).toBeVisible();
  await page.setViewportSize({ width: 390, height: 800 });
  expect(await shut.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await shut.getByRole("button", { name: "Open the note" }).click();
  await expect(page).toHaveURL(new RegExp(`notes/${next.note_id}`));
});

test("a line left on a meeting that is over shows on the next one, and can be removed", async ({ page, request }) => {
  const title = `Over ${Date.now()}`;
  const before = await meeting(request, title, -7, [`Tia ${title}`]);
  await meeting(request, title, 2, [`Tia ${title}`]);
  await request.put("/api/prepare/lines", { data: { key: `meeting:${before.id}`, text: "left one\nleft two" } });
  const sheet = await sheetOf(page, title);
  const noted = sheet.getByRole("region", { name: "Noted earlier" });
  await expect(noted).toContainText("left one");
  await expect(noted).toContainText(/from /);
  await noted.getByRole("button", { name: "Remove: left one" }).click();
  await expect(noted).not.toContainText("left one");
  await sheet.getByRole("button", { name: "Put into the note" }).click();
  await expect(sheet.getByRole("region", { name: "Noted earlier" })).toHaveCount(0);
  expect((await noteOf(request, title)).body).toContain("- left two");
});

test("a restore with own lines in the box: none is lost", async ({ page, request }) => {
  await lockOpen(request);
  const title = `Back ${Date.now()}`;
  await meeting(request, title, 2, [`Via ${title}`]);
  const sheet = await sheetOf(page, title);
  const box = sheet.getByLabel("Your own lines");
  const saved = page.waitForResponse((r) => r.url().endsWith("/api/prepare/lines") && r.request().method() === "PUT");
  await box.fill("saved before the backup");
  await saved;
  const backup = ((await (await request.post("/api/backup", { data: {} })).json()) as { created: string }).created;
  await page.route("**/api/prepare/lines", (r) => (r.request().method() === "PUT" ? r.abort() : r.continue()));
  await box.fill("saved before the backup\nnot saved yet");
  expect((await request.post("/api/backup/restore", { data: { name: backup, confirm: true } })).ok()).toBe(true);
  await page.unroute("**/api/prepare/lines");
  await expect(page.getByRole("alert").filter({ hasText: "Data was restored" })).toBeVisible({ timeout: 20_000 });
  await expect(box).toHaveValue("saved before the backup\nnot saved yet");
  await page.reload();
  const again = await sheetOf(page, title);
  await expect(again.getByLabel("Your own lines")).toHaveValue("saved before the backup\nnot saved yet");
});
