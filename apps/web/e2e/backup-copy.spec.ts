import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

// Copies in a second place (B-084): off until set up, encrypted, honest about the last good copy.
test.use({ serviceWorkers: "block" });
const WORDS = "żółty synthetic phrase";
const copies = (dir: string) => readdirSync(dir).filter((n) => n.endsWith(".enc"));

test("settings: set up a second place, copy, limit, check the passphrase, restore from the copy", async ({ page, request }) => {
  test.setTimeout(120_000); // six copies and a restore, each with the real password hashing
  const dir = mkdtempSync(join(tmpdir(), "ppos-e2e-usb-"));
  try {
    const mark = `copied ${Date.now()}`;
    await request.post("/api/notes", { data: { title: mark } });
    await page.goto("/#/settings/backup-copy");
    const box = page.getByRole("region", { name: "Copies in a second place" });
    await expect(box).toContainText("Off. One copy a day");
    await box.getByRole("button", { name: "Set up…" }).click();
    await box.getByLabel("Folder (full path)").fill("/no/such/folder");
    await box.getByLabel("Passphrase", { exact: true }).fill(WORDS);
    await box.getByLabel("Repeat passphrase").fill("something else");
    await expect(box).toContainText("The two passphrases are not the same.");
    await expect(box.getByRole("button", { name: "Switch on" })).toBeDisabled();
    await box.getByLabel("Repeat passphrase").fill(WORDS);
    await box.getByRole("button", { name: "Switch on" }).click();
    await expect(box.getByRole("alert")).toContainText("does not exist");
    await box.getByLabel("Folder (full path)").fill(dir);
    await box.getByRole("button", { name: "Switch on" }).click();
    await expect(box.getByTestId("copy-last")).toContainText("Last good copy: just now", { timeout: 20_000 });
    expect(copies(dir)).toHaveLength(1);
    expect(readFileSync(join(dir, copies(dir)[0]!)).subarray(0, 7).toString()).toBe("PPOSENC");

    for (let i = 2; i <= 4; i++) {
      await box.getByRole("button", { name: "Copy now" }).click();
      await expect.poll(() => copies(dir).filter((n) => !n.includes("partial")).length, { timeout: 20_000 }).toBe(i);
      await expect(box).toContainText(`${i} copies take up`);
    }
    await box.getByLabel("How many copies to keep").selectOption("3");
    const ask = page.getByRole("dialog", { name: "Keep only the newest 3?" });
    await expect(ask).toContainText("2 oldest copies");
    await ask.getByRole("button", { name: "Keep 3" }).click();
    await expect(ask).toBeHidden();
    expect(copies(dir)).toHaveLength(4); // nothing goes before a newer copy is safe
    await box.getByRole("button", { name: "Copy now" }).click();
    await expect.poll(() => copies(dir).length, { timeout: 20_000 }).toBe(3);

    await box.getByRole("button", { name: "Do I still know it?" }).click();
    await box.getByLabel("Passphrase to check").fill("not this one");
    await box.getByRole("button", { name: "Check", exact: true }).click();
    await expect(box).toContainText("No, this does not open the copies.");
    await box.getByLabel("Passphrase to check").fill(WORDS);
    await box.getByRole("button", { name: "Check", exact: true }).click();
    await expect(box).toContainText("Yes, this opens your copies.");

    // a failure looks like one
    renameSync(dir, `${dir}-away`);
    await box.getByRole("button", { name: "Copy now" }).click();
    const problem = box.getByTestId("copy-problem");
    await expect(problem).toContainText("The folder is not there");
    const red = await page.evaluate(() => {
      const el = document.body.appendChild(document.createElement("i"));
      el.style.color = "var(--red-text)";
      const color = getComputedStyle(el).color;
      el.remove();
      return color;
    });
    await expect(problem).toHaveCSS("color", red);
    renameSync(`${dir}-away`, dir);
    await box.getByRole("button", { name: "Copy now" }).click();
    await expect(problem).toBeHidden({ timeout: 20_000 });

    // phone width: nothing sticks out
    await page.setViewportSize({ width: 390, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.setViewportSize({ width: 1600, height: 1000 });

    // the way back, with the file and the passphrase only
    const newest = copies(dir).sort().at(-1)!;
    await box.getByLabel("Copy to the second place every day").click(); // not uncheck(): the box changes once the server has answered
    await expect.poll(async () => ((await (await request.get("/api/backup/copy")).json()) as { enabled: boolean }).enabled).toBe(false);
    await page.getByLabel("Backup file to restore").setInputFiles(join(dir, newest));
    const restore = page.getByRole("dialog", { name: "Restore this backup?" });
    await restore.getByLabel("Passphrase of this backup").fill(WORDS);
    await restore.getByLabel("Type restore to confirm").fill("restore");
    const restored = page.waitForResponse((r) => r.url().endsWith("/api/backup/restore-upload"), { timeout: 60_000 });
    await restore.getByRole("button", { name: "Replace all my data" }).click();
    expect((await restored).status()).toBe(200); // not the note on the page: it goes with the reload a second later
    const found = (await (await request.get(`/api/search?q=${encodeURIComponent(mark)}`)).json()) as unknown[];
    expect(found.length).toBeGreaterThan(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an overdue copy is said once a day at the top, and can wait until tomorrow", async ({ page, request }) => {
  const health = (await (await request.get("/api/health")).json()) as object;
  await page.route("**/api/health", (route) => route.fulfill({ json: { ...health, copy_reminder: "The last good copy of your data in the second place is 9 days old." } }));
  await page.goto("/#/today");
  const note = page.getByTestId("copy-reminder");
  await expect(note).toContainText("9 days old");
  await note.getByRole("button", { name: "Remind me tomorrow" }).click();
  await expect(note).toBeHidden();
  await page.reload();
  await expect(page.getByRole("main").first()).toBeVisible();
  await expect(note).toBeHidden();
});

test("a OneDrive folder is offered, never chosen; the copies get a folder of their own and the page says what it cannot see", async ({ page, request }) => {
  test.setTimeout(60_000);
  const root = mkdtempSync(join(tmpdir(), "ppos-e2e-cloud-"));
  const drive = join(root, "OneDrive - Example");
  const suggested = join(drive, "Personal OS copies");
  mkdirSync(drive);
  let risks: object[] = [];
  await page.route("**/api/backup/synced-folders", (r) => r.fulfill({ json: { onedrive: [{ path: drive, suggested, how: "OneDrive client for Linux", note: "It leaves out files above 50 MB (skip_size)." }], risks } }));
  // as before a first set-up, whatever another test left behind
  let fresh = true;
  await page.route("**/api/backup/copy", async (r) => {
    if (r.request().method() === "POST") fresh = false;
    const answer = await r.fetch();
    await r.fulfill({ response: answer, json: { ...((await answer.json()) as object), ...(fresh ? { configured: false, damaged: false } : {}) } });
  });
  try {
    await page.goto("/#/settings/backup-copy");
    const box = page.getByRole("region", { name: "Copies in a second place" });
    await box.getByRole("button", { name: "Set up…" }).click();
    await expect(box.getByRole("radio", { name: "A folder I choose" })).toBeChecked();
    await box.getByRole("radio", { name: "A OneDrive folder" }).check();
    const found = box.getByRole("radio", { name: drive });
    await expect(found).not.toBeChecked();
    await expect(box).toContainText("skip_size");
    await expect(box).toContainText("cannot see whether it arrived");
    await box.getByLabel("Passphrase", { exact: true }).fill(WORDS);
    await box.getByLabel("Repeat passphrase").fill(WORDS);
    await expect(box.getByRole("button", { name: "Switch on" })).toBeDisabled();
    await found.check();
    expect(existsSync(suggested)).toBe(false);
    await box.getByRole("button", { name: "Switch on" }).click();
    await expect(box.getByTestId("copy-last")).toContainText("Last good copy: just now", { timeout: 20_000 });
    expect(copies(suggested)).toHaveLength(1);
    expect(readFileSync(join(suggested, copies(suggested)[0]!)).subarray(0, 7).toString()).toBe("PPOSENC");
    await expect(box.getByTestId("copy-service")).toContainText(copies(suggested)[0]!);
    await expect(box.getByTestId("copy-service")).toContainText("paused or full");
    await expect(box.getByTestId("copy-service")).toContainText("may be kept in step"); // only its name says so
    await expect(box.getByLabel("How many copies to keep").locator("option").nth(1)).toHaveText("The newest 3");
    await expect(box).toContainText("Here at least 3 stay");
    await box.getByRole("button", { name: "Find OneDrive…" }).click();
    await expect(box.getByRole("radio", { name: drive })).toBeChecked();
    await page.setViewportSize({ width: 390, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    // the live data in such a folder: a warning with steps
    await expect(page.getByRole("region", { name: "Your data lies in a synced folder" })).toHaveCount(0);
    risks = [
      { title: "Your data lies in a synced folder", service: "Dropbox", message: "Your data folder seems to lie in a folder that Dropbox keeps in step.", steps: ["Pause Dropbox.", "Copy the folder."] },
      { title: "Your daily backups lie in a synced folder", service: "OneDrive", message: "The daily backups are not encrypted.", steps: ["Take PPOS_BACKUP_DIR away."] },
    ];
    await page.reload();
    const warn = page.getByRole("region", { name: "Your data lies in a synced folder" });
    await expect(warn.getByRole("alert")).toContainText("Dropbox keeps in step");
    await expect(warn.getByRole("listitem")).toHaveCount(2);
    await expect(page.getByRole("region", { name: "Your daily backups lie in a synced folder" }).getByRole("alert")).toContainText("not encrypted");
  } finally {
    const st = (await (await request.get("/api/backup/copy")).json()) as { folder: string; configured: boolean };
    if (st.configured) await request.put("/api/backup/copy", { data: { enabled: false, folder: st.folder, keep: null, remind_days: 7 } });
    rmSync(root, { recursive: true, force: true });
  }
});
