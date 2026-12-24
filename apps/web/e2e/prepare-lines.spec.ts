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

test("locked from elsewhere while typing: it is said, the line stays on the page and is stored nowhere", async ({ page, request }) => {
  await lockOpen(request);
  const title = `Later ${Date.now()}`;
  const coming = await meeting(request, title, 2, [`Wia ${title}`]);
  const note = (await (await request.post(`/api/meetings/${coming.id}/note`, { data: {} })).json()) as { note_id: string };
  const sheet = await sheetOf(page, title);
  const box = sheet.getByLabel("Your own lines");
  await expect(box).toBeVisible();
  expect((await request.post(`/api/notes/${note.note_id}/lock`)).ok()).toBe(true); // another window
  await box.fill("SECRETLINE");
  await expect(toast(page, "This note is locked now")).toBeVisible();
  await expect(sheet.getByText("This note is locked now. Not saved.")).toBeVisible();
  await expect(sheet).toContainText("SECRETLINE");
  await expect(page.getByRole("dialog", { name: /password|Unlock/i })).toHaveCount(0);
  const stored = () => page.evaluate(() => Object.values(localStorage).some((v) => String(v).includes("SECRETLINE")));
  await expect.poll(stored).toBe(false);
  const key = encodeURIComponent(`meeting:${coming.id}`);
  expect(((await (await request.get(`/api/prepare/lines?key=${key}`)).json()) as { text: string }).text).toBe("");
  await sheet.getByRole("button", { name: "Remove: SECRETLINE" }).click();
  await expect(sheet).not.toContainText("SECRETLINE");
});

test("from the person, locked from elsewhere while typing: the line goes on to the separate note", async ({ page, request }) => {
  await lockOpen(request);
  const stamp = Date.now();
  const coming = await meeting(request, `Move ${stamp}`, 2, [`Qia ${stamp}`]);
  const note = (await (await request.post(`/api/meetings/${coming.id}/note`, { data: {} })).json()) as { note_id: string };
  const person = ((await (await request.get("/api/people")).json()) as { id: string; name: string }[]).find((p) => p.name === `Qia ${stamp}`)!;
  await page.goto(`/#/people/${person.id}`);
  await page.getByRole("button", { name: "Prepare", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Prepare" });
  const box = sheet.getByLabel("Your own lines");
  await expect(box).toBeVisible();
  expect((await request.post(`/api/notes/${note.note_id}/lock`)).ok()).toBe(true); // another window
  await box.fill("typed around the lock");
  await expect(sheet.getByText("this goes into a separate, open note")).toBeVisible();
  await expect(box).toHaveValue("typed around the lock");
  await sheet.getByRole("button", { name: "Put into the note" }).click();
  await expect(box).toHaveValue("");
  expect((await noteOf(request, `1:1 Qia ${stamp}`)).body).toContain("- typed around the lock");
});

test("from the person, with the meeting's note locked: it says that this goes into a separate, open note", async ({ page, request }) => {
  await lockOpen(request);
  const stamp = Date.now();
  const coming = await meeting(request, `Apart ${stamp}`, 2, [`Xia ${stamp}`]);
  const note = (await (await request.post(`/api/meetings/${coming.id}/note`, { data: {} })).json()) as { note_id: string };
  expect((await request.post(`/api/notes/${note.note_id}/lock`)).ok()).toBe(true);
  const person = ((await (await request.get("/api/people")).json()) as { id: string; name: string }[]).find((p) => p.name === `Xia ${stamp}`)!;
  await page.goto(`/#/people/${person.id}`);
  await page.getByRole("button", { name: "Prepare", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Prepare" });
  await expect(sheet.getByText("This meeting’s note is locked: this goes into a separate, open note.")).toBeVisible();
  await sheet.getByLabel("Your own lines").fill("for the open one");
  await sheet.getByRole("button", { name: "Put into the note" }).click();
  await expect(sheet.getByLabel("Your own lines")).toHaveValue("");
  expect((await noteOf(request, `1:1 Xia ${stamp}`)).body).toContain("- for the open one");
});

test("a line taken out of the note is added again only by hand", async ({ page, request }) => {
  const title = `Gone ${Date.now()}`;
  await meeting(request, title, 2, [`Yia ${title}`]);
  await request.post("/api/tasks", { data: { title: `Slides for Yia ${title}` } });
  const sheet = await sheetOf(page, title);
  const put = sheet.getByRole("button", { name: "Put into the note" });
  await put.click();
  await expect(sheet.getByText("Adds to")).toBeVisible();
  const note = await noteOf(request, title);
  await request.patch(`/api/notes/${note.id}`, { data: { body: note.body.replace("Slides for", "Deck for") } });
  await page.reload();
  const again = await sheetOf(page, title);
  const line = again.locator(".prep-line", { hasText: `Slides for Yia ${title}` });
  await expect(line).toContainText("was in the note");
  await expect(line).toHaveClass(/out/);
  await again.getByLabel("Your own lines").fill("something else");
  await again.getByRole("button", { name: "Put into the note" }).click();
  await expect(again.getByLabel("Your own lines")).toHaveValue("");
  expect((await noteOf(request, title)).body).not.toContain("- Slides for");
  await line.getByRole("button", { name: `Put back: Slides for Yia ${title}` }).click();
  await again.getByRole("button", { name: "Put into the note" }).click();
  await expect.poll(async () => (await noteOf(request, title)).body).toContain("- Slides for");
});

test("lines of a series somebody has joined are only counted, with a way to that meeting", async ({ page, request }) => {
  const title = `Joined ${Date.now()}`;
  const day = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  const people = [`Zed ${title}`, `Abe ${title}`];
  const made = await request.post("/api/meetings/schedule", { data: { title, day, start_time: "12:00", minutes: 30, people, recurrence: { freq: "daily", count: 2 } } });
  expect(made.ok()).toBe(true);
  const to = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
  const all = ((await (await request.get(`/api/meetings?start=${day}&end=${to}`)).json()) as { id: string; title: string; start_at: string }[]).filter((m) => m.title === title).sort((a, b) => a.start_at.localeCompare(b.start_at));
  const [first, next] = [all[0]!, all[1]!];
  await request.put("/api/prepare/lines", { data: { key: `meeting:${first.id}`, text: "SECRET one\nSECRET two" } });
  expect((await request.patch(`/api/meetings/${first.id}`, { data: { status: "skipped" } })).ok()).toBe(true);
  expect((await request.patch(`/api/meetings/${next.id}`, { data: { people: [...people, `New ${title}`] } })).ok()).toBe(true);
  await page.goto("/#/today");
  await page.getByRole("button", { name: /Search or jump to/ }).click();
  await expect(page.getByPlaceholder(/^Search, or do/)).toBeFocused();
  await page.keyboard.type(`prepare meeting ${next.id}`);
  await page.getByRole("option", { name: new RegExp(title) }).first().click();
  const sheet = page.getByRole("dialog", { name: "Prepare" });
  await expect(sheet).toContainText("2 lines from");
  await expect(sheet).toContainText("are kept with that meeting.");
  await expect(sheet).not.toContainText("SECRET");
  await sheet.getByRole("button", { name: "Open it" }).click();
  await expect(sheet.getByLabel("Your own lines")).toHaveValue("SECRET one\nSECRET two");
});

test("lines typed on a one-to-one stand apart once somebody is added: words on request, Use here, Delete and Undo", async ({ page, request }) => {
  const title = `Grown ${Date.now()}`;
  const ana = `Una ${title}`;
  const { id } = await meeting(request, title, 2, [ana]);
  let sheet = await sheetOf(page, title);
  const saved = page.waitForResponse((r) => r.url().endsWith("/api/prepare/lines") && r.request().method() === "PUT");
  await sheet.getByLabel("Your own lines").fill("about her pay");
  await sheet.getByLabel("Your own lines").blur();
  await saved;
  expect((await request.patch(`/api/meetings/${id}`, { data: { people: [ana, `Vic ${title}`] } })).ok()).toBe(true);
  await page.reload();
  sheet = await sheetOf(page, title);
  await expect(sheet.getByLabel("Your own lines")).toHaveValue("");
  const apart = sheet.getByRole("region", { name: `Noted when this was only with ${ana}` });
  await expect(apart).toBeVisible();
  await expect(sheet).not.toContainText("about her pay");
  await apart.getByRole("button", { name: "Show the line" }).click();
  await expect(apart).toContainText("about her pay");
  await apart.getByRole("button", { name: "Delete" }).click();
  await expect(apart).toHaveCount(0);
  await toast(page, "Line deleted").getByRole("button", { name: "Undo" }).click();
  await apart.getByRole("button", { name: "Show the line" }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await apart.scrollIntoViewIfNeeded();
  await page.screenshot({ path: "/tmp/claude-0/s/656993772988/scratchpad/prep-shots/sheet-stood-390.png" });
  await apart.getByRole("button", { name: "Use here" }).click();
  await expect(sheet.getByLabel("Your own lines")).toHaveValue("about her pay");
  await expect(apart).toHaveCount(0);
});

test("somebody is added while a line is being typed: the box changes only once it is left", async ({ page, request }) => {
  const title = `Midline ${Date.now()}`;
  const ana = `Ada ${title}`;
  const { id } = await meeting(request, title, 2, [ana]);
  const sheet = await sheetOf(page, title);
  const box = sheet.getByLabel("Your own lines");
  await box.click();
  await page.keyboard.type("her pay is ");
  expect((await request.patch(`/api/meetings/${id}`, { data: { people: [ana, `Bea ${title}`] } })).ok()).toBe(true);
  // the pause saves, and the sheet is read again
  await expect(sheet).toContainText(`Bea ${title}`);
  await page.keyboard.type("too low");
  await expect(box).toHaveValue("her pay is too low");
  await box.blur();
  await expect(box).toHaveValue("");
  const apart = sheet.getByRole("region", { name: `Noted when this was only with ${ana}` });
  await apart.getByRole("button", { name: "Show the line" }).click();
  await expect(apart).toContainText("her pay is too low");
});

test("locked while the sheet was closed: the refused copy does not stay in the browser", async ({ page, request }) => {
  await lockOpen(request);
  const title = `Away ${Date.now()}`;
  const { id } = await meeting(request, title, 2, [`Cal ${title}`]);
  const made = (await (await request.post(`/api/meetings/${id}/note`, { data: {} })).json()) as { note_id: string };
  const sheet = await sheetOf(page, title);
  await page.route("**/api/prepare/lines", (r) => (r.request().method() === "PUT" ? r.abort() : r.continue()));
  await sheet.getByLabel("Your own lines").fill("kept only here");
  const kept = () => page.evaluate(() => Object.entries(localStorage).filter(([k, v]) => k.startsWith("ppos:keep:prepare.lines") && v.includes("kept only here")).length);
  await expect.poll(kept).toBeGreaterThan(0);
  await page.keyboard.press("Escape");
  expect((await request.post(`/api/notes/${made.note_id}/lock`)).ok()).toBe(true);
  await page.unroute("**/api/prepare/lines");
  await page.reload();
  await expect.poll(kept).toBe(0);
});

test("two windows on one box merge line by line with the cursor staying; too much is said and nothing typed is refused", async ({ page, context, request }) => {
  const title = `Both ${Date.now()}`;
  const { id } = await meeting(request, title, 2, [`Dee ${title}`]);
  const stored = async () => ((await (await request.get(`/api/prepare/lines?key=${encodeURIComponent(`meeting:${id}`)}`)).json()) as { text: string }).text;
  const sheet = await sheetOf(page, title);
  const box = sheet.getByLabel("Your own lines");
  await box.fill("shared line");
  await expect.poll(stored).toBe("shared line");
  const other = await context.newPage();
  const theirs = (await sheetOf(other, title)).getByLabel("Your own lines");
  await expect(theirs).toHaveValue("shared line");
  await theirs.fill("shared line\nfrom the second");
  await expect.poll(stored).toContain("from the second");
  await box.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("\nfrom the first");
  await expect.poll(stored).toBe("shared line\nfrom the second\nfrom the first");
  await expect(box).toHaveValue("shared line\nfrom the second\nfrom the first");
  await page.keyboard.type(", on");
  await expect(box).toHaveValue("shared line\nfrom the second\nfrom the first, on");
  await expect.poll(stored).toContain("from the first, on");

  const long = Array.from({ length: 51 }, (_, i) => `n${i}`).join("\n");
  await box.fill(long);
  await expect(sheet.getByRole("status")).toContainText("More than 50 lines");
  await expect(sheet.getByRole("button", { name: "Put into the note" })).toBeDisabled();
  await box.fill("x".repeat(20_000));
  await page.keyboard.type("yz");
  await expect(box).toHaveValue(`${"x".repeat(20_000)}yz`);
  await expect(sheet.getByRole("status")).toContainText("it is not saved");
  await page.keyboard.press("Escape");
  const again = await sheetOf(page, title);
  await expect(again.getByLabel("Your own lines")).toHaveValue(`${"x".repeat(20_000)}yz`);
});
