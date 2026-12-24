import { expect, type Page, test } from "@playwright/test";

// The app's service worker would take over this page's requests, and page.route cannot see those: keep it out of these tests.
test.use({ serviceWorkers: "block" });

// Meetings, people and backup fixes (QA review B). All names are unique: the e2e server is shared.
const run = Date.now().toString(36);

async function open(page: Page, route: string) {
  await page.goto(`/#/${route}`);
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(250);
}

const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const at = (days: number, hour: number) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  d.setUTCHours(hour, 0, 0, 0);
  return d;
};
function ics(events: { uid: string; title: string; start: Date }[]) {
  const body = events
    .map((e) => `BEGIN:VEVENT\r\nUID:${e.uid}@wg.test\r\nSUMMARY:${e.title}\r\nDTSTART:${stamp(e.start)}\r\nDTEND:${stamp(new Date(e.start.getTime() + 3_600_000))}\r\nEND:VEVENT\r\n`)
    .join("");
  return `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//wg//EN\r\n${body}END:VCALENDAR\r\n`;
}
async function meetingTitles(page: Page, fromDays: number, toDays: number) {
  const day = (n: number) => at(n, 12).toISOString().slice(0, 10);
  const rows = (await (await page.request.get(`/api/meetings?start=${day(fromDays)}&end=${day(toDays)}`)).json()) as { id: string; title: string }[];
  return rows;
}

test("calendar re-import never hides meetings behind your back", async ({ page }) => {
  const file = `wg-${run}.ics`;
  const past = `WG past ${run}`;
  const keep = `WG keep ${run}`;
  const gone = `WG gone ${run}`;
  const first = ics([
    { uid: `past-${run}`, title: past, start: at(-2, 10) },
    { uid: `keep-${run}`, title: keep, start: at(3, 10) },
    { uid: `gone-${run}`, title: gone, start: at(4, 10) },
  ]);
  const imp = await page.request.post("/api/calendar/import", { data: { filename: file, content: first } });
  expect((await imp.json()).created).toBe(3);
  // you rate the past meeting and note the "keep" one
  const rows = await meetingTitles(page, -3, 5);
  const pastRow = rows.find((m) => m.title === past)!;
  await page.request.patch(`/api/meetings/${pastRow.id}`, { data: { rating: 5, note: "Decided to adopt hybrid retrieval" } });

  // a smaller file with the same name, imported through the screen: only "keep" is left in it
  await open(page, "meetings");
  const smaller = ics([{ uid: `keep-${run}`, title: keep, start: at(3, 10) }]);
  await page.locator('input[type="file"]').first().setInputFiles({ name: file, mimeType: "text/calendar", buffer: Buffer.from(smaller) });
  await expect(page.locator("[data-sonner-toast]", { hasText: "Imported" }).first()).toContainText("no longer in the file");
  const dialog = page.getByRole("dialog", { name: /Remove 1 meeting/ });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(gone); // the future, untouched one
  await expect(dialog).not.toContainText(past); // the past one is never offered
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect((await meetingTitles(page, -3, 5)).map((m) => m.title)).toEqual(expect.arrayContaining([past, keep, gone]));

  // confirming removes just that one; the rated past meeting survives either way
  await page.locator('input[type="file"]').first().setInputFiles({ name: file, mimeType: "text/calendar", buffer: Buffer.from(smaller) });
  await page.getByRole("dialog", { name: /Remove 1 meeting/ }).getByRole("button", { name: "Remove 1" }).click();
  await expect(page.locator("[data-sonner-toast]", { hasText: "Removed 1 meeting" })).toBeVisible();
  const after = (await meetingTitles(page, -3, 5)).map((m) => m.title);
  expect(after).toContain(past);
  expect(after).toContain(keep);
  expect(after).not.toContain(gone);
});

/**
 * The row of a meeting in "Meetings & calls": in this week's list, or in last week's when it was logged just before
 * Monday 00:00. The list shows the cached week first and refreshes it, so wait for the row before trying last week.
 */
async function meetingRow(page: Page, title: string) {
  const row = page.locator(".meeting-row", { hasText: title });
  const found = await row.waitFor({ state: "visible", timeout: 5_000 }).then(
    () => true,
    () => false,
  );
  if (!found) await page.getByRole("button", { name: "Previous week" }).click();
  return row;
}

test("meetings: notes when logging a call, and an edit dialog that feeds the person page", async ({ page }) => {
  const who = `WGNotes ${run}`;
  const title = `WG sync ${run}`;
  await open(page, "meetings");
  await page.getByRole("button", { name: "Log a call" }).first().click();
  const log = page.getByRole("dialog", { name: "Log a call" });
  await log.getByPlaceholder("Name — Enter or comma to add").fill(who);
  await page.keyboard.press("Enter");
  await log.getByPlaceholder("e.g. ADR review, 1:1, debugging session").fill(title);
  await log.getByRole("textbox", { name: "Notes" }).fill("First note");
  await log.getByRole("button", { name: "Log call" }).click();
  await expect(page.locator("[data-sonner-toast]", { hasText: "Call logged" })).toBeVisible();

  await page.getByRole("tab", { name: "Meetings & calls" }).click();
  const row = await meetingRow(page, title);
  await expect(row).toContainText("First note");
  await row.getByRole("button", { name: `Edit ${title}` }).click();
  const dialog = page.getByRole("dialog", { name: "Edit meeting" });
  await expect(dialog.getByLabel("Notes")).toHaveValue("First note");
  await dialog.getByLabel("Notes").fill("Agreed to ship the benchmark");
  await dialog.getByLabel("Duration").fill("45m");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.locator("[data-sonner-toast]", { hasText: "Meeting saved" })).toBeVisible();

  // the person's page (and so Prep 1:1) now carries the note
  const people = (await (await page.request.get("/api/people-overview")).json()) as { id: string; name: string }[];
  const p = people.find((x) => x.name === who)!;
  const detail = await (await page.request.get(`/api/people-overview/${p.id}`)).json();
  expect(detail.meetings[0].note).toBe("Agreed to ship the benchmark");
  expect(detail.meetings[0].minutes).toBe(45);
  await open(page, `people/${p.id}`);
  await expect(page.locator(".person-card", { hasText: "Meetings and calls" })).toContainText("Agreed to ship the benchmark");
});

test("meetings: 'Partly' asks for minutes in an in-app dialog and validates them", async ({ page }) => {
  const title = `WG partly ${run}`;
  await page.request.post("/api/meetings", { data: { title, start_at: new Date(Date.now() - 3 * 3_600_000).toISOString(), minutes: 60, people: [] } });
  await open(page, "meetings");
  await page.getByRole("tab", { name: "Meetings & calls" }).click();
  const row = await meetingRow(page, title);
  await row.getByRole("button", { name: "Partly", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Partly attended" });
  await dialog.getByRole("textbox").fill("abc");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByRole("alert")).toContainText("whole number");
  await dialog.getByRole("textbox").fill("20");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
  await expect(row.getByRole("button", { name: "Partly", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("people: the list starts under the search box, and a person can be renamed and deleted", async ({ page, request }) => {
  const name = `WG Person ${run}`;
  const renamed = `WG Renamed ${run}`;
  const p = await (await request.post("/api/people-overview", { data: { name } })).json();
  await open(page, `people/${p.id}`);

  // layout: the search field keeps its height instead of stretching down the column
  const search = await page.locator(".people-list .search-input").boundingBox();
  expect(search!.height).toBeLessThan(80);
  const first = await page.locator(".person-item").first().boundingBox();
  expect(first!.y).toBeLessThan(search!.y + search!.height + 120);

  await page.getByRole("button", { name: `Rename ${name}` }).click();
  const rename = page.getByRole("dialog", { name: `Rename ${name}` });
  await rename.getByRole("textbox").fill(renamed);
  await rename.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("heading", { name: renamed, exact: true })).toBeVisible();

  await page.getByRole("button", { name: `Delete ${renamed}` }).click();
  const confirm = page.getByRole("dialog", { name: `Delete ${renamed}?` });
  await expect(confirm).toContainText("meetings themselves");
  await confirm.getByRole("button", { name: "Delete person" }).click();
  await expect(page.locator("[data-sonner-toast]", { hasText: `Deleted ${renamed}` })).toBeVisible();
  const left = (await (await request.get("/api/people-overview")).json()) as { name: string }[];
  expect(left.map((x) => x.name)).not.toContain(renamed);

  // an old link to the deleted person says so instead of loading forever
  await open(page, `people/${p.id}`);
  await expect(page.getByText("Person not found")).toBeVisible();
});

test("people: adding someone uses an in-app dialog", async ({ page, request }) => {
  const name = `WG Added ${run}`;
  await open(page, "people");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Add a person" });
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("Type a name");
  await dialog.getByRole("textbox").fill(name);
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByRole("heading", { name })).toBeVisible();
  const all = (await (await request.get("/api/people-overview")).json()) as { id: string; name: string }[];
  await request.delete(`/api/people/${all.find((x) => x.name === name)!.id}`);
});

test("settings: back up now from the app", async ({ page }) => {
  await open(page, "settings/backup");
  const section = page.getByRole("region", { name: "Backup and restore" });
  await section.getByText("Or restore from a terminal").click();
  await expect(section).toContainText("--data-dir");
  await expect(section).toContainText("restore");
  await section.getByRole("button", { name: "Back up now" }).click();
  await expect(page.locator("[data-sonner-toast]", { hasText: "Backup saved" })).toBeVisible();
  await expect(section).toContainText("Last backup:");
  await expect(section.getByRole("link", { name: /^Download ppos-/ }).first()).toBeVisible();
  // an encrypted backup needs a long enough passphrase
  await section.getByLabel("Encrypt with a passphrase").check();
  await expect(section.getByRole("button", { name: "Back up now" })).toBeDisabled();
  await section.getByLabel("Backup passphrase").fill("a passphrase that is long enough");
  await section.getByRole("button", { name: "Back up now" }).click();
  await expect(page.locator("[data-sonner-toast]", { hasText: "Encrypted backup saved" })).toBeVisible();
});

test("settings: the 'keep' field saves on Enter or blur, validates, and confirms before deleting backups", async ({ page, request }) => {
  await open(page, "settings/backup");
  const section = page.getByRole("region", { name: "Backup and restore" });
  const keep = section.getByLabel("Automatic backups to keep");
  await section.getByLabel("Back up automatically every day").check();
  const keepNow = async () => ((await (await request.get("/api/backup")).json()) as { auto: { keep: number } }).auto.keep;
  // typing "1" on the way to "10" must not save anything
  await keep.fill("");
  await keep.press("1");
  expect(await keepNow()).toBe(7);
  await keep.press("0");
  await keep.press("Enter");
  await expect.poll(keepNow).toBe(10);
  // an empty or out-of-range value is refused, not turned into 1
  await keep.fill("");
  await keep.blur();
  await expect(page.locator("[data-sonner-toast]", { hasText: "whole number from 1 to 365" }).first()).toBeVisible();
  expect(await keepNow()).toBe(10);
  await keep.fill("400");
  await keep.press("Enter");
  expect(await keepNow()).toBe(10);
  // lowering it below the number of automatic backups asks first (one automatic backup exists once this is on)
  const st = (await (await request.get("/api/backup")).json()) as { auto_count: number };
  if (st.auto_count > 1) {
    await keep.fill("1");
    await keep.press("Enter");
    const confirm = page.getByRole("dialog", { name: /Keep only 1 automatic backup/ });
    await expect(confirm).toContainText(`This will delete ${st.auto_count - 1} older automatic backup`);
    await confirm.getByRole("button", { name: "Cancel" }).click();
    expect(await keepNow()).toBe(10);
  }
});

test("settings: restore asks for a strong confirmation and names the safety backup", async ({ page }) => {
  await open(page, "settings/backup");
  const section = page.getByRole("region", { name: "Backup and restore" });
  await section.getByRole("button", { name: "Back up now" }).click();
  await expect(page.locator("[data-sonner-toast]", { hasText: "Backup saved" }).first()).toBeVisible();
  await section.getByRole("button", { name: /^Restore ppos-/ }).first().click();
  const dialog = page.getByRole("dialog", { name: "Restore this backup?" });
  await expect(dialog).toContainText("This replaces all current data");
  await expect(dialog).toContainText("the lock password from the time of this backup");
  await expect(dialog).toContainText("safety backup");
  const go = dialog.getByRole("button", { name: "Replace all my data" });
  await expect(go).toBeDisabled();
  await dialog.getByLabel("Type restore to confirm").fill("restore");
  await expect(go).toBeEnabled();
  await dialog.getByRole("button", { name: "Cancel" }).click(); // the e2e workspace is shared: don't actually restore
  await expect(dialog).toBeHidden();
});

test("meetings at phone width: titles wrap, nothing is clipped, New meeting is reachable", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const title = `WG phone ${run} a rather long meeting title that has to wrap onto several lines`;
  await page.request.post("/api/meetings", { data: { title, start_at: new Date().toISOString(), minutes: 30, people: ["Phone Person"], note: "n" } });
  await open(page, "meetings");
  await expect(page.getByRole("button", { name: "New meeting" })).toBeInViewport();
  await page.getByRole("tab", { name: /Meetings & calls/ }).click();
  const row = await meetingRow(page, `WG phone ${run}`);
  await expect(row).toBeVisible();
  await row.scrollIntoViewIfNeeded(); // the shared workspace has many meetings today: this row may be far down the page
  const box = (await row.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  expect((await row.locator(".m-title").boundingBox())!.width).toBeGreaterThan(150);
  await expect(row.getByRole("button", { name: /^Edit / })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(391);
});

test("a deleted meeting comes back as the same record with Undo", async ({ page, request }) => {
  const title = `WG undo ${run}`;
  const made = (await (await request.post("/api/meetings", { data: { title, start_at: new Date().toISOString(), minutes: 25, people: ["Undo Person"], note: "keep this note", rating: 4 } })).json()) as { id: string };
  await open(page, "meetings");
  await page.getByRole("tab", { name: /Meetings & calls/ }).click();
  const row = await meetingRow(page, title);
  await row.getByRole("button", { name: "Delete" }).click();
  await page.locator("[data-sonner-toast]", { hasText: `Removed “${title}”` }).getByRole("button", { name: "Undo", exact: true }).click();
  await expect(row).toBeVisible();
  const back = (await (await request.get(`/api/meetings/${made.id}`)).json()) as { note: string; rating: number; duration_minutes: number };
  expect(back).toMatchObject({ note: "keep this note", rating: 4, duration_minutes: 25 });
});

test("goals: deleting asks in the app, and Undo brings the same goal back", async ({ page, request }) => {
  const title = `WG goal ${run}`;
  const g = await (await request.post("/api/goals", { data: { title, horizon: "quarter" } })).json();
  await open(page, "goals");
  await page.getByRole("button", { name: `Edit ${title}` }).click();
  await page.getByRole("button", { name: "Delete" }).click();
  const confirm = page.getByRole("dialog", { name: `Delete “${title}”?` }); // an in-app dialog, not window.confirm
  await expect(confirm).toContainText("You can undo this right after");
  await confirm.getByRole("button", { name: "Delete goal" }).click();
  await expect(page.getByRole("article", { name: `Goal: ${title}` })).toHaveCount(0);
  await page.locator("[data-sonner-toast]", { hasText: `Deleted “${title}”` }).getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.getByRole("article", { name: `Goal: ${title}` })).toBeVisible();
  const flat = (await (await request.get("/api/goals/flat")).json()) as { id: string }[];
  expect(flat.map((x) => x.id)).toContain(g.id); // the very same record
  await request.delete(`/api/goals/${g.id}`);
});

test("another tab is told about a restore and stops saving stale state", async ({ page }) => {
  let restoredElsewhere = false;
  await page.route("**/api/health", async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    await route.fulfill({ response: res, json: { ...body, restore_epoch: restoredElsewhere ? 8 : 7 } });
  });
  await open(page, "today"); // the tab has loaded and the banner has noted epoch 7 (other callers of /api/health make a call count unreliable)
  restoredElsewhere = true; // a restore happened elsewhere: the next poll sees epoch 8
  const banner = page.locator(".conn-banner");
  await expect(banner).toContainText("Data was restored", { timeout: 15_000 });
  await expect(banner.getByRole("button", { name: "Reload" })).toBeVisible();
});

test("settings: a picked backup is recognised as encrypted by its content, not its name", async ({ page }) => {
  await open(page, "settings/backup");
  const section = page.getByRole("region", { name: "Backup and restore" });
  await section.getByLabel("Backup file to restore").setInputFiles({ name: "renamed-backup.tar.gz", mimeType: "application/gzip", buffer: Buffer.from("PPOSENC1" + "x".repeat(64)) });
  const dialog = page.getByRole("dialog", { name: "Restore this backup?" });
  await expect(dialog.getByLabel("Passphrase of this backup")).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await section.getByLabel("Backup file to restore").setInputFiles({ name: "plain.tar.gz", mimeType: "application/gzip", buffer: Buffer.from("\x1f\x8b" + "x".repeat(64)) });
  await expect(dialog.getByLabel("Passphrase of this backup")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Cancel" }).click();
});

test("the Assistant says what it checked: sources cited, never verified", async ({ page }) => {
  await open(page, "ai");
  await expect(page.locator(".page-sub")).not.toContainText("every answer cites");
  await page.getByLabel("Ask the assistant").fill("What did I decide about hybrid retrieval?");
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  const answer = page.getByRole("article", { name: /Answer: What did I decide/ });
  await expect(answer).toBeVisible({ timeout: 15_000 });
  await expect(answer.locator(".grounding")).toContainText(/Sources cited for \d+ of \d+ sentences? — check them against the sources/);
  await expect(answer.locator(".grounding")).not.toContainText(/verified|supported|All sentences/);
  await expect(answer.locator(".grounding svg.lucide-circle-check-big, .grounding svg.lucide-check-circle-2")).toHaveCount(0); // no green tick
});

test("the Assistant counts only the sentences that cite for themselves", async ({ page }) => {
  // "Priya approved… Marcus resigned… You last met Priya on 3 December [2]." — one citation, three sentences
  const sentences = [
    { text: "Priya approved your promotion. ", cites: [], status: "uncited", reason: "No source cited", evidence: [] },
    { text: "Marcus resigned last week. ", cites: [], status: "uncited", reason: "No source cited", evidence: [] },
    { text: "You last met Priya on 3 December [2].", cites: [2], status: "cited", reason: "", evidence: [[2, "With Priya."]], derived: ["125% − 100% = 25%"] },
  ];
  // the single question (Ask and prepare off), whose answer is put together here
  await page.route("**/api/ask/status", (route) => route.fulfill({ json: { on: false, why: "" } }));
  await page.route("**/api/assistant/ask", (route) =>
    route.fulfill({
      json: {
        question: "Did I meet Priya?",
        text: sentences.map((s) => s.text).join(""),
        sources: [1, 2].map((n) => ({ kind: "note", id: `n${n}`, title: `Source ${n}`, text: "With Priya.", link: "notes", n, via: ["keyword"] })),
        cited: [2],
        invalid: [],
        model: "test",
        semantic: false,
        sentences,
        factual: 3,
        cited_sentences: 1,
        uncited: 2,
        invalid_citations: 0,
        number_missing: 0,
        attention: 2,
        shared: 0,
      },
    }),
  );
  await open(page, "ai");
  await page.getByLabel("Ask the assistant").fill("Did I meet Priya?");
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  const answer = page.getByRole("article", { name: /Answer: Did I meet Priya/ });
  await expect(answer.locator(".grounding")).toContainText("Sources cited for 1 of 3 sentences");
  await expect(answer.locator(".grounding")).toContainText("2 sentences need attention");
  await expect(answer.locator(".sent-flag")).toHaveCount(2); // both uncited claims are highlighted
  await answer.locator(".answer-evidence summary").click();
  await expect(answer.locator(".answer-evidence")).toContainText("Worked out from the sources: 125% − 100% = 25%");
});

test("an interrupted restore is announced, and the folder that holds real data offers Put back", async ({ page }) => {
  const notice = "A restore was interrupted — your previous data was put back.";
  await page.route("**/api/health", async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), restore_notice: notice } });
  });
  await page.route("**/api/backup", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const res = await route.fetch();
    const body = await res.json();
    await route.fulfill({
      response: res,
      json: {
        ...body,
        restore_notice: { outcome: "rolled_back", message: notice, kept: null },
        previous_copies: [{ name: "data.pre-restore-20261206T215632Z", path: "/tmp/data.pre-restore-20261206T215632Z", size: 5_000_000, own_files: [] }],
      },
    });
  });
  await open(page, "settings/backup");
  await expect(page.locator(".conn-banner")).toContainText(notice);
  const section = page.getByRole("region", { name: "Backup and restore" });
  await expect(section).toContainText("may hold your real data");
  await expect(section.getByRole("button", { name: /^Put back / })).toBeVisible();
  await expect(section.getByRole("button", { name: "Delete data.pre-restore-20261206T215632Z" })).toBeVisible();
  await section.getByRole("button", { name: /^Put back / }).click();
  const dialog = page.getByRole("dialog", { name: "Put this data back?" });
  await expect(dialog).toContainText("backed up first");
  await dialog.getByRole("button", { name: "Cancel" }).click(); // the e2e workspace is shared: don't swap it
  await page.locator(".conn-banner").getByRole("button", { name: "Dismiss" }).click();
  await expect(page.locator(".conn-banner")).toHaveCount(0);
});

test("a draft with a flagged number gets a warning toast, and the doubt stays after Use", async ({ page }) => {
  await page.route("**/api/reviews/*/draft", (route) =>
    route.fulfill({
      json: {
        sections: { highlights: ["Meetings took 92% of working time [M1]", "Work took 25% longer [S1]"], challenges: [], learnings: [], next_focus: [] },
        dropped: [],
        model: "test",
        template: "t",
        sources: { M1: "14h 30m of 189h (8%)", S1: "125% of the estimate" },
        flags: { "Meetings took 92% of working time [M1]": "Number not found in the source: 92%" },
        derived: { "Work took 25% longer [S1]": "125% − 100% = 25%" },
      },
    }),
  );
  await open(page, "reviews");
  const draft = page.getByRole("button", { name: /Draft with AI/ }).first();
  if (!(await draft.isVisible().catch(() => false))) test.skip(true, "no review is open in this workspace");
  await draft.click();
  const toast = page.locator("[data-sonner-toast]", { hasText: "Draft ready" });
  await expect(toast).toContainText("1 has a number not found in the source");
  await expect(toast.locator("svg.lucide-circle-check, svg.lucide-circle-check-big")).toHaveCount(0); // not a success toast
  await expect(page.getByText("Derived: 125% − 100% = 25%")).toBeVisible();
  await page.getByRole("button", { name: "Use", exact: true }).first().click();
  await expect(page.getByRole("note")).toContainText("a number not found in the source");
});
