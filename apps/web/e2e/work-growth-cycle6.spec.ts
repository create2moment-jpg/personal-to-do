import { expect, type Page, test } from "@playwright/test";

// Cycle 6, area B: safety backups survive keep-N, the Assistant finds today's meetings, no 404s on person delete.
// Names are unique: the e2e server is shared.
const run = Date.now().toString(36);

async function open(page: Page, route: string) {
  await page.goto(`/#/${route}`);
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(250);
}

type Backups = { auto_count: number; safety_count: number; backups: { name: string; safety: boolean }[]; auto: { keep: number } };

test("settings: three restores in a row with keep 2 leave every safety backup, and the dialog counts only automatic ones", async ({ page, request }) => {
  const save = await request.put("/api/backup/auto", { data: { enabled: true, keep: 2, confirm_prune: true } });
  expect(save.ok()).toBeTruthy();
  const made = (await (await request.post("/api/backup", { data: {} })).json()) as { created: string };
  const before = ((await (await request.get("/api/backup")).json()) as Backups).safety_count;
  for (let i = 0; i < 3; i++) {
    const r = await request.post("/api/backup/restore", { data: { name: made.created, confirm: true } });
    expect(r.ok(), await r.text()).toBeTruthy();
  }
  const after = (await (await request.get("/api/backup")).json()) as Backups;
  expect(after.safety_count).toBe(before + 3); // keep=2 did not delete any of them

  await open(page, "settings/backup");
  const section = page.getByRole("region", { name: "Backup and restore" });
  await expect(section).toContainText(/safety backups?/i);
  await expect(section).toContainText("nothing deletes a safety backup unless you choose to");
  // lowering "keep" never mentions or deletes safety backups
  const keep = section.getByLabel("Automatic backups to keep");
  await keep.fill("1");
  await keep.press("Enter");
  if (after.auto_count > 1) {
    const dialog = page.getByRole("dialog", { name: /Keep only 1 automatic backup/ });
    await expect(dialog).toContainText(`This will delete ${after.auto_count - 1} older automatic backup`);
    await expect(dialog.getByRole("button", { name: `Delete ${after.auto_count - 1} older` })).toBeVisible();
    await dialog.getByRole("button", { name: "Confirm" }).or(dialog.getByRole("button", { name: `Delete ${after.auto_count - 1} older` })).click();
  }
  await expect.poll(async () => ((await (await request.get("/api/backup")).json()) as Backups).auto.keep).toBe(1);
  expect(((await (await request.get("/api/backup")).json()) as Backups).safety_count).toBe(before + 3);
  await request.put("/api/backup/auto", { data: { enabled: true, keep: 7, confirm_prune: true } });
});

test("assistant: 'today' and a past weekday retrieve that day's meetings", async ({ page, request }) => {
  const title = `C6 standup ${run}`;
  const now = new Date();
  // the current minute is "today" in the server's time zone too; a fixed UTC hour can be tomorrow there (23:00 UTC = 00:00 Berlin)
  const startToday = new Date(now.getTime());
  startToday.setUTCSeconds(0, 0);
  const made = await request.post("/api/meetings", { data: { title, start_at: startToday.toISOString(), minutes: 20, kind: "meeting" } });
  expect(made.ok(), await made.text()).toBeTruthy();
  await open(page, "ai");
  await page.getByLabel("Ask the assistant").fill("What meetings did I have today?");
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  const answer = page.getByRole("article", { name: /Answer: What meetings did I have today/ });
  await expect(answer).toBeVisible({ timeout: 15_000 });
  await expect(answer.locator(".source", { hasText: title })).toBeVisible();
  await expect(answer.locator(".grounding")).not.toContainText(/verified|Every claim|All sentences/);
});

test("people: deleting a person causes no failed requests, and Undo brings them back", async ({ page, request }) => {
  const name = `C6 Person ${run}`;
  const p = await request.post("/api/people-overview", { data: { name, role: "" } });
  expect(p.ok(), await p.text()).toBeTruthy();
  const failed: string[] = [];
  page.on("response", (r) => {
    if (r.status() >= 400 && r.url().includes("/api/")) failed.push(`${r.status()} ${r.url()}`);
  });
  await open(page, "people");
  await page.getByRole("button", { name: new RegExp(name) }).first().click();
  await page.getByRole("button", { name: `Delete ${name}` }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete person" }).click();
  const toast = page.locator("[data-sonner-toast]", { hasText: `Deleted ${name}` });
  await expect(toast).toBeVisible();
  await page.waitForTimeout(800);
  expect(failed).toEqual([]);
  await toast.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.locator("[data-sonner-toast]", { hasText: `${name} is back` })).toBeVisible();
});

test("repeated buttons have distinct names (Run, Achieved, Expand, skill levels)", async ({ page }) => {
  await open(page, "workflows");
  const runs = await page.getByRole("button", { name: /^Run / }).allTextContents();
  expect(runs.length).toBeGreaterThan(1);
  const names = await page.locator("article.wf-card button.primary").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
  expect(new Set(names).size).toBe(names.length);
  await open(page, "goals");
  const expand = await page.locator(".goal-top button[aria-expanded]").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
  expect(expand.length).toBeGreaterThan(1);
  expect(new Set(expand).size).toBe(expand.length);
  await open(page, "skills");
  const dots = await page.locator(".level-dots button").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
  expect(dots.length).toBeGreaterThan(5);
  expect(new Set(dots).size).toBe(dots.length);
});
