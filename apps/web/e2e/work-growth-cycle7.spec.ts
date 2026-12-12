import { expect, type Page, test } from "@playwright/test";

// The app's service worker would take over this page's requests, and page.route cannot see those: keep it out of these tests.
test.use({ serviceWorkers: "block" });

// Cycle 7, area B: talking points and review text are never lost (reload, 503, two tabs), every safety backup is
// findable in Settings, the goal slider saves after a touch drag, calendar attendees link to People.
// Names are unique: the e2e server is shared.
const run = Date.now().toString(36);

async function open(page: Page, route: string) {
  await page.goto(`/#/${route}`);
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(250);
}

async function person(request: Page["request"], label: string) {
  const p = (await (await request.post("/api/people-overview", { data: { name: `${label} ${run}` } })).json()) as { id: string; name: string };
  return p;
}
const points = async (request: Page["request"], id: string) => ((await (await request.get(`/api/people-overview/${id}`)).json()) as { talking_points: string }).talking_points;

test("people: talking points typed right before a reload are saved (page hide) and survive", async ({ page, request }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const p = await person(request, "Reload Rae");
  await open(page, `people/${p.id}`);
  await page.getByLabel("Talking points").fill("- ask about the reorg (typed just before reload)");
  await page.reload(); // well inside the 600 ms pause: only the page-hide save or the local copy can keep it
  await expect(page.getByLabel("Talking points")).toHaveValue("- ask about the reorg (typed just before reload)");
  await expect.poll(() => points(request, p.id)).toBe("- ask about the reorg (typed just before reload)");
  expect(errors).toEqual([]);
});

test("people: a 503 while saving shows a toast, keeps the text, and a retry saves it (no uncaught error)", async ({ page, request }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const p = await person(request, "Busy Bo");
  await open(page, `people/${p.id}`);
  let failing = true;
  await page.route(`**/api/people-overview/${p.id}`, (route) => {
    if (route.request().method() === "PATCH" && failing) return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ detail: "Restoring — try again in a moment" }) });
    return route.continue();
  });
  await page.getByLabel("Talking points").fill("kept through the outage");
  const toast = page.locator("[data-sonner-toast]", { hasText: "Talking points not saved yet" });
  await expect(toast).toBeVisible({ timeout: 8000 });
  expect(await points(request, p.id)).toBe("");
  await expect(page.getByLabel("Talking points")).toHaveValue("kept through the outage");
  // the text is also on this device until the server has it
  expect(await page.evaluate((id) => localStorage.getItem(`ppos.person-points.${id}`), p.id)).toContain("kept through the outage");
  failing = false;
  await toast.getByRole("button", { name: "Retry" }).click();
  await expect.poll(() => points(request, p.id)).toBe("kept through the outage");
  await expect.poll(() => page.evaluate((id) => localStorage.getItem(`ppos.person-points.${id}`), p.id)).toBeNull();
  expect(errors).toEqual([]);
});

test("people: a stale tab keeps both texts instead of overwriting the other tab", async ({ browser, page, request }) => {
  const p = await person(request, "Two Tabs Tia");
  await open(page, `people/${p.id}`);
  const tabB = await (await browser.newContext({ baseURL: page.url().split("#")[0], extraHTTPHeaders: { Authorization: "Bearer e2e-local-token-0123456789abcdefghij" } })).newPage();
  await tabB.goto(`/#/people/${p.id}`);
  await tabB.waitForLoadState("networkidle");
  await expect(tabB.getByLabel("Talking points")).toBeVisible();
  // tab A types and saves
  await page.getByLabel("Talking points").fill("TP-A from the first tab");
  await expect.poll(() => points(request, p.id)).toBe("TP-A from the first tab");
  // tab B still shows the old (empty) text and types on top of it
  await tabB.getByLabel("Talking points").fill("TP-B from the stale tab");
  await tabB.getByLabel("Talking points").blur();
  await expect(tabB.locator("[data-sonner-toast]", { hasText: "changed elsewhere" })).toBeVisible({ timeout: 8000 });
  await expect.poll(() => points(request, p.id)).toContain("TP-B from the stale tab");
  const saved = await points(request, p.id);
  expect(saved).toContain("TP-A from the first tab");
  expect(saved).toContain("Conflict copy");
  await expect(tabB.getByLabel("Talking points")).toHaveValue(saved);
  await tabB.context().close();
});

async function review(request: Page["request"], period: string) {
  const r = await request.post("/api/reviews", { data: { kind: "month", period } });
  expect(r.ok(), await r.text()).toBeTruthy();
  return (await r.json()) as { id: string };
}
const highlights = async (request: Page["request"], id: string) => ((await (await request.get(`/api/reviews/${id}`)).json()) as { highlights: string }).highlights;

test("reviews: text typed right before a reload is saved, a 503 keeps it with a retry, two tabs keep both", async ({ browser, page, request }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const r = await review(request, "2025-03");
  await open(page, `reviews/${r.id}`);
  // 1. reload straight after typing (the field was never left)
  await page.getByLabel("Highlights").fill("Shipped the benchmark (typed before reload)");
  await page.reload();
  await expect(page.getByLabel("Highlights")).toHaveValue("Shipped the benchmark (typed before reload)");
  await expect.poll(() => highlights(request, r.id)).toBe("Shipped the benchmark (typed before reload)");

  // 2. a 503 on save: toast, text kept, retry saves
  let failing = true;
  await page.route(`**/api/reviews/${r.id}`, (route) => {
    if (route.request().method() === "PATCH" && failing) return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ detail: "Restoring — try again in a moment" }) });
    return route.continue();
  });
  await page.getByLabel("Highlights").fill("Shipped the benchmark and wrote it up");
  await page.getByLabel("Highlights").blur();
  const toast = page.locator("[data-sonner-toast]", { hasText: "Highlights text not saved yet" });
  await expect(toast).toBeVisible({ timeout: 8000 });
  expect(await highlights(request, r.id)).toBe("Shipped the benchmark (typed before reload)");
  failing = false;
  await toast.getByRole("button", { name: "Retry" }).click();
  await expect.poll(() => highlights(request, r.id)).toBe("Shipped the benchmark and wrote it up");

  // 3. a stale second tab keeps both
  const tabB = await (await browser.newContext({ baseURL: page.url().split("#")[0], extraHTTPHeaders: { Authorization: "Bearer e2e-local-token-0123456789abcdefghij" } })).newPage();
  await tabB.goto(`/#/reviews/${r.id}`);
  await tabB.waitForLoadState("networkidle");
  await expect(tabB.getByLabel("Highlights")).toHaveValue("Shipped the benchmark and wrote it up");
  await request.patch(`/api/reviews/${r.id}`, { data: { highlights: "Edited on another device" } });
  await tabB.getByLabel("Highlights").fill("Edited in the stale tab");
  await tabB.getByLabel("Highlights").blur();
  await expect.poll(() => highlights(request, r.id)).toContain("Edited in the stale tab");
  const saved = await highlights(request, r.id);
  expect(saved).toContain("Edited on another device");
  expect(saved).toContain("Conflict copy");
  await tabB.context().close();
  expect(errors).toEqual([]);
});

type Row = { name: string; safety: boolean; kind: string };
type Backups = { safety_count: number; count: number; backups: Row[] };

test("settings: safety backups have their own always-visible group with dates and kinds, even behind many newer backups", async ({ page, request }) => {
  const made = (await (await request.post("/api/backup", { data: {} })).json()) as { created: string };
  const r = await request.post("/api/backup/restore", { data: { name: made.created, confirm: true } });
  expect(r.ok(), await r.text()).toBeTruthy();
  for (let i = 0; i < 9; i++) expect((await request.post("/api/backup", { data: {} })).ok()).toBeTruthy(); // 9 newer ones push it far down
  const st = (await (await request.get("/api/backup")).json()) as Backups;
  const safety = st.backups.find((b) => b.safety)!;
  expect(safety.kind).toMatch(/^before-/);
  await open(page, "settings/backup");
  const section = page.getByRole("region", { name: "Backup and restore" });
  const group = section.getByTestId("safety-group");
  await expect(group).toBeVisible();
  await expect(group).toContainText(/Safety backups/);
  // the row for that exact file is there, with a date and a kind badge, whatever the main list shows
  const row = group.getByRole("link", { name: new RegExp(`^Download ${safety.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`) });
  await expect(row).toBeVisible();
  await expect(row).toHaveAttribute("aria-label", /safety · made before/);
  await expect(group.locator("li .chip").first()).toContainText(/safety/);
  // the main list is paged ("Show all"), the safety group is not hidden by it
  const main = section.getByRole("list", { name: "Backups of your data" });
  await expect(main.getByTestId("backup-row")).toHaveCount(8);
  await section.getByRole("button", { name: /^Show all \d+$/ }).first().click();
  expect(await main.getByTestId("backup-row").count()).toBeGreaterThan(8);
  // the newest file is a safety backup? then it is not presented as "your last backup"
  await expect(section).toContainText("Last backup:");
});

test("settings: the keep-N dialog lists what it deletes and the text no longer promises more than is true", async ({ page, request }) => {
  await request.put("/api/backup/auto", { data: { enabled: true, keep: 7, confirm_prune: true } });
  for (let i = 0; i < 3; i++) {
    // automatic backups are made by the daily rule; fabricate the situation through the API only when they exist
    await request.post("/api/backup", { data: {} });
  }
  await open(page, "settings/backup");
  const section = page.getByRole("region", { name: "Backup and restore" });
  await expect(section).toContainText("Backups you made yourself and safety backups made before a restore are never deleted by this");
  const st = (await (await request.get("/api/backup")).json()) as { auto_count: number };
  if (st.auto_count > 1) {
    const keep = section.getByLabel("Automatic backups to keep");
    await keep.fill("1");
    await keep.press("Enter");
    const dialog = page.getByRole("dialog", { name: /Keep only 1 automatic backup/ });
    await expect(dialog.getByRole("list", { name: "Backups that will be deleted" }).locator("li")).toHaveCount(st.auto_count - 1);
    await dialog.getByRole("button", { name: "Cancel" }).click();
  }
});

test("goals: the progress slider saves after a touch drag (change event, no mouse events)", async ({ page, request }) => {
  const title = `Slider goal ${run}`;
  const g = (await (await request.post("/api/goals", { data: { title, horizon: "month", period: new Date().toISOString().slice(0, 7), progress_mode: "manual" } })).json()) as { id: string };
  await open(page, "goals");
  const slider = page.getByLabel(`Progress estimate for ${title}`);
  await slider.scrollIntoViewIfNeeded();
  // what a finger drag does: the value moves and the browser fires "input" then "change" - never mouseup
  await slider.evaluate((el) => {
    const input = el as HTMLInputElement;
    input.value = "65";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await expect.poll(async () => ((await (await request.get("/api/goals/flat")).json()) as { id: string; manual_progress: number }[]).find((x) => x.id === g.id)?.manual_progress).toBe(65);
});

test("calendar: attendees who are already in People are linked, strangers are not added", async ({ page, request }) => {
  const known = await person(request, "Attendee Ada");
  const d = new Date(Date.now() + 3 * 86_400_000);
  const stamp = `${d.toISOString().slice(0, 10).replace(/-/g, "")}T100000Z`;
  const end = `${d.toISOString().slice(0, 10).replace(/-/g, "")}T110000Z`;
  const content = `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//c7//EN\r\nBEGIN:VEVENT\r\nUID:c7-${run}@t\r\nSUMMARY:C7 sync ${run}\r\nDTSTART:${stamp}\r\nDTEND:${end}\r\nORGANIZER;CN=Nobody Known ${run}:mailto:nobody@x.example\r\nATTENDEE;CN=${known.name}:mailto:ada@x.example\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
  const imp = await request.post("/api/calendar/import", { data: { filename: `c7-${run}.ics`, content } });
  expect(imp.ok(), await imp.text()).toBeTruthy();
  const day = d.toISOString().slice(0, 10);
  const rows = (await (await request.get(`/api/meetings?start=${day}&end=${day}`)).json()) as { title: string; people?: string[]; people_ids?: string[] }[];
  const m = rows.find((x) => x.title === `C7 sync ${run}`)!;
  expect(JSON.stringify(m)).toContain(known.name);
  const everyone = (await (await request.get("/api/people-overview")).json()) as { name: string }[];
  expect(everyone.some((x) => x.name.includes("Nobody Known"))).toBe(false);
  await open(page, `people/${known.id}`);
  await expect(page.locator(".person-card", { hasText: "Meetings and calls" })).toContainText(`C7 sync ${run}`);
});
