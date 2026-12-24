import { expect, test, type Page } from "@playwright/test";

// B-180, step 2: one sheet for one-to-ones and team meetings
const PASSWORD = "office secret 42"; // the same as the other lock specs: one data folder

const at = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
const meeting = async (page: Page, title: string, days: number, people: string[]) =>
  (await (await page.request.post("/api/meetings", { data: { title, start_at: at(days), minutes: 30, people } })).json()) as { id: string };

test("a one-to-one: sources open, a line is left out, own lines are kept, the rest goes into the note once", async ({ page }) => {
  const stamp = Date.now();
  const who = `Nia ${stamp}`;
  await meeting(page, `Catch ${stamp}`, -7, [who]);
  await meeting(page, `Catch ${stamp}`, 2, [who]);
  const id = ((await (await page.request.get("/api/people")).json()) as { id: string; name: string }[]).find((p) => p.name === who)!.id;
  await page.request.post("/api/tasks", { data: { title: `Draft ${stamp}`, with_person_id: id } });
  await page.request.post("/api/tasks", { data: { title: `Slides for ${who}` } });

  await page.goto(`/#/people/${id}`);
  const button = page.getByRole("button", { name: "Prepare", exact: true });
  await button.focus();
  await page.keyboard.press("Enter");
  const sheet = page.getByRole("dialog", { name: "Prepare" });
  await expect(sheet.getByRole("region", { name: "Last time" })).toContainText(`Catch ${stamp}`);
  await expect(sheet.getByRole("region", { name: "Open between us" })).toContainText(`Draft ${stamp}`);

  // a source opens over the sheet; closing it leaves the sheet as it was
  await sheet.getByRole("button", { name: `Draft ${stamp}` }).first().click();
  await expect(page.getByRole("dialog", { name: "Task details" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Task details" })).toHaveCount(0);
  await expect(sheet).toBeVisible();

  await sheet.getByRole("button", { name: `Leave out: Slides for ${who}` }).click();
  await sheet.getByLabel("Your own lines").fill(`ask about leave ${stamp}`);
  // closed with Escape: focus back on the button, the line still there when opened again
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(button).toBeFocused();
  await button.click();
  await expect(sheet.getByLabel("Your own lines")).toHaveValue(`ask about leave ${stamp}`);
  await page.reload();
  await button.click();
  await expect(sheet.getByLabel("Your own lines")).toHaveValue(`ask about leave ${stamp}`);

  await sheet.getByRole("button", { name: `Leave out: Slides for ${who}` }).click();
  await sheet.getByRole("button", { name: "Put into the note" }).dblclick();
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: `Prepared “Catch ${stamp}` })).toBeVisible();
  await expect(sheet.getByText(`Adds to “Catch ${stamp}`)).toBeVisible();
  await expect(sheet.getByLabel("Your own lines")).toHaveValue("");
  const notes = ((await (await page.request.get("/api/notes/titles")).json()) as { id: string; title: string }[]).filter((n) => n.title.startsWith(`Catch ${stamp}`));
  expect(notes).toHaveLength(1);
  const body = ((await (await page.request.get(`/api/notes/${notes[0]!.id}`)).json()) as { body: string }).body;
  expect(body).toContain(`Draft ${stamp}`);
  expect(body).toContain(`ask about leave ${stamp}`);
  expect(body).not.toContain("Slides for");
});

test("a team meeting from the list and from Ctrl+K; a locked note shows its title only, also when locked while open", async ({ page }) => {
  const stamp = Date.now();
  const { configured } = (await (await page.request.get("/api/lock")).json()) as { configured: boolean };
  await page.request.post(configured ? "/api/lock/unlock" : "/api/lock/setup", { data: { password: PASSWORD } });
  const people = [`Ola ${stamp}`, `Pia ${stamp}`];
  const before = await meeting(page, `Team ${stamp}`, -7, people);
  await meeting(page, `Team ${stamp}`, 1, people);
  const made = (await (await page.request.post(`/api/meetings/${before.id}/note`, { data: {} })).json()) as { note_id: string };
  const note = (await (await page.request.get(`/api/notes/${made.note_id}`)).json()) as { body: string };
  await page.request.patch(`/api/notes/${made.note_id}`, { data: { body: note.body.replace("## Decisions\n", `## Decisions\n\n- secret plan ${stamp}\n`) } });

  await page.goto("/#/today");
  await page.getByRole("button", { name: /Search or jump to/ }).click();
  await expect(page.getByPlaceholder(/^Search, or do/)).toBeFocused();
  await page.keyboard.type(`prepare Team ${stamp}`);
  await page.getByRole("option", { name: new RegExp(`Team ${stamp}`) }).first().click();
  const sheet = page.getByRole("dialog", { name: "Prepare" });
  await expect(sheet.getByText("Prepare the team meeting")).toBeVisible();
  await expect(sheet.getByRole("region", { name: people[0] })).toBeVisible();
  await expect(sheet).toContainText(`secret plan ${stamp}`);

  // locked in another window while the sheet is open
  const other = await page.context().newPage();
  await other.goto(`/#/notes/${made.note_id}`);
  await other.getByRole("button", { name: "Lock", exact: true }).click();
  await expect(sheet).not.toContainText(`secret plan ${stamp}`, { timeout: 10_000 });
  await expect(sheet.locator(".prep-sub", { hasText: "locked" })).toBeVisible();
  await other.close();

  await page.setViewportSize({ width: 390, height: 800 });
  expect(await sheet.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expect(sheet.getByRole("button", { name: "Put into the note" })).toBeInViewport();
});

test("the Week view: prepare from a meeting that is still to come", async ({ page }) => {
  const stamp = Date.now();
  const soon = new Date(Date.now() + 20 * 60_000).toISOString();
  await page.request.post("/api/meetings", { data: { title: `Weekly ${stamp}`, start_at: soon, minutes: 30, people: [`Uma ${stamp}`] } });
  await page.setViewportSize({ width: 2560, height: 1300 }); // wide: a day's meetings stand open
  await page.goto("/#/week");
  const button = page.getByRole("button", { name: `Prepare: Weekly ${stamp}` });
  // a day with several meetings shows them as one line until opened
  const closed = page.locator(".wd-meet-toggle[aria-expanded=false]");
  await expect(closed.or(button).first()).toBeVisible();
  while (!(await button.isVisible()) && (await closed.count()) > 0) await closed.first().click();
  await button.click();
  await expect(page.getByRole("dialog", { name: "Prepare" }).getByRole("heading", { name: `Weekly ${stamp}` })).toBeVisible();
});

test("the meeting's note locked from Notes after the sheet could not save: no copy of the typed lines stays in the browser", async ({ page }) => {
  const stamp = Date.now();
  const { configured } = (await (await page.request.get("/api/lock")).json()) as { configured: boolean };
  await page.request.post(configured ? "/api/lock/unlock" : "/api/lock/setup", { data: { password: PASSWORD } });
  const soon = await meeting(page, `Kept ${stamp}`, 2, [`Quin ${stamp}`, `Rae ${stamp}`]);
  const made = (await (await page.request.post(`/api/meetings/${soon.id}/note`, { data: {} })).json()) as { note_id: string };
  const stored = () => page.evaluate(() => JSON.stringify(localStorage));
  await page.route("**/api/prepare/lines", (r) => (r.request().method() === "PUT" ? r.abort() : r.continue()));
  await page.goto("/#/today");
  await page.getByRole("button", { name: /Search or jump to/ }).click();
  await expect(page.getByPlaceholder(/^Search, or do/)).toBeFocused();
  await page.keyboard.type(`prepare Kept ${stamp}`);
  await page.getByRole("option", { name: new RegExp(`Kept ${stamp}`) }).first().click();
  const sheet = page.getByRole("dialog", { name: "Prepare" });
  await sheet.getByLabel("Your own lines").fill(`salary question ${stamp}`);
  await expect.poll(stored).toContain(`salary question ${stamp}`);
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await page.goto(`/#/notes/${made.note_id}`);
  await page.getByRole("button", { name: "Lock", exact: true }).click();
  await expect.poll(stored).not.toContain(`salary question ${stamp}`);
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: "This note is locked now" });
  await expect(toast).toContainText(`salary question ${stamp}`);
  // a locked note takes no new line: it is not sent, also when the server is back
  await page.unroute("**/api/prepare/lines");
  await page.reload();
  expect(await stored()).not.toContain(`salary question ${stamp}`);
});

test("a meeting whose note is locked: removing a line that cannot be saved leaves no copy of the others in the browser", async ({ page }) => {
  const stamp = Date.now();
  const { configured } = (await (await page.request.get("/api/lock")).json()) as { configured: boolean };
  await page.request.post(configured ? "/api/lock/unlock" : "/api/lock/setup", { data: { password: PASSWORD } });
  const soon = await meeting(page, `Shut ${stamp}`, 2, [`Sol ${stamp}`, `Tea ${stamp}`]);
  await page.request.put("/api/prepare/lines", { data: { key: `meeting:${soon.id}`, text: `first ${stamp}\nraise ${stamp}` } });
  const made = (await (await page.request.post(`/api/meetings/${soon.id}/note`, { data: {} })).json()) as { note_id: string };
  await page.request.post(`/api/notes/${made.note_id}/lock`);
  await page.route("**/api/prepare/lines", (r) => (r.request().method() === "PUT" ? r.abort() : r.continue()));
  await page.goto("/#/today");
  await page.getByRole("button", { name: /Search or jump to/ }).click();
  await expect(page.getByPlaceholder(/^Search, or do/)).toBeFocused();
  await page.keyboard.type(`prepare Shut ${stamp}`);
  await page.getByRole("option", { name: new RegExp(`Shut ${stamp}`) }).first().click();
  const sheet = page.getByRole("dialog", { name: "Prepare" });
  const tried = page.waitForRequest((r) => r.url().endsWith("/api/prepare/lines") && r.method() === "PUT");
  await sheet.getByRole("button", { name: `Remove: first ${stamp}` }).click();
  await tried;
  await expect(sheet.getByRole("button", { name: `Remove: raise ${stamp}` })).toBeVisible();
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(`raise ${stamp}`);
});
