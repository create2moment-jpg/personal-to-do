import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { closeSync, existsSync, mkdtempSync, openSync, rmSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Page, test } from "@playwright/test";

// A disk that is really full: a server of its own on a small file system in memory. Mounting one needs the right to (root on Linux);
// without it these are skipped, and tests/integration/test_disk_full.py and lib/diskFull.test.ts check the same with made-up errors.
test.use({ serviceWorkers: "block" });
test.describe.configure({ timeout: 90_000 });

const ppos = process.env.PPOS_BIN ?? resolve(fileURLToPath(new URL(".", import.meta.url)), "../../../.venv/bin/ppos");
const BASE = `http://127.0.0.1:${Number(process.env.PPOS_E2E_PORT ?? 8799) + 25}`;
let disk = "";
let mounted = false;
let server: ChildProcess | undefined;

const fill = () => {
  const fd = openSync(join(disk, "film"), "a");
  try {
    for (const size of [1 << 20, 4096, 1])
      try {
        while (writeSync(fd, Buffer.alloc(size, 1)) > 0);
      } catch (e) {
        expect((e as NodeJS.ErrnoException).code).toBe("ENOSPC");
      }
  } finally {
    closeSync(fd);
  }
};
// While a request of the page before is still on its way the database is open, and on a full disk it can go on being read.
const databaseClosed = () => expect.poll(() => existsSync(join(disk, "data", "db", "ppos.sqlite3-shm")), { timeout: 15_000 }).toBe(false);
const makeRoom = () => rmSync(join(disk, "film"), { force: true });

test.beforeAll(async ({}, info) => {
  disk = mkdtempSync(join(tmpdir(), "ppos-e2e-disk-"));
  try {
    execFileSync("mount", ["-t", "tmpfs", "-o", "size=60m", "tmpfs", disk], { stdio: "ignore" });
    mounted = true;
  } catch {
    return;
  }
  server = spawn(ppos, ["--data-dir", join(disk, "data"), "serve", "--port", new URL(BASE).port, "--no-open"], {
    stdio: "ignore",
    env: { ...process.env, PPOS_REQUIRE_PAIRING: "false", PPOS_API_TOKEN: info.project.use.extraHTTPHeaders!.Authorization!.replace("Bearer ", "") },
  });
  await expect.poll(async () => fetch(`${BASE}/healthz`).then((r) => r.ok, () => false), { timeout: 60_000 }).toBe(true);
});
test.afterAll(async () => {
  if (server) {
    const gone = new Promise((r) => server!.once("exit", r));
    server.kill();
    await gone;
  }
  if (mounted) execFileSync("umount", [disk]);
  rmSync(disk, { recursive: true, force: true });
});
test.beforeEach(() => test.skip(!mounted, "no right to mount a small disk here"));
test.afterEach(() => makeRoom());

const banner = (page: Page) => page.getByTestId("disk-full");
const errors = (page: Page) => page.locator('[data-sonner-toast][data-type="error"]');
const json = async (page: Page, path: string) => (await page.request.get(BASE + path)).json();

test("the disk is full while the app is open: one banner, what is typed is kept, and it goes on by itself", async ({ page }) => {
  const t = await (await page.request.post(`${BASE}/api/tasks`, { data: { title: "Paint the shed", status: "backlog" } })).json();
  const n = await (await page.request.post(`${BASE}/api/notes`, { data: { title: "Diary", body: "first" } })).json();
  await page.goto(`${BASE}/#/backlog`);
  await page.getByText("Paint the shed").first().click();
  const description = page.locator(".sheet").getByLabel("Description");
  await description.waitFor();
  fill();
  await description.fill("two coats");
  await expect(banner(page)).toContainText("The disk is full");
  await expect(banner(page)).toContainText(join(disk, "data"));
  await expect(banner(page)).toContainText("what you type is kept");
  await expect(banner(page).getByRole("button")).toHaveCount(0); // nothing to delete with one click
  await banner(page).getByText("What helps").click();
  await expect(banner(page)).toContainText("Free some space");
  await page.keyboard.press("Escape");

  const box = page.getByLabel("Add to backlog — press Enter");
  await box.fill("Buy brushes");
  await box.press("Enter");
  await expect(box).toHaveValue("Buy brushes"); // back in its box
  await page.waitForTimeout(6500); // the savers try again, the banner looks again
  await expect(banner(page)).toHaveCount(1);
  await expect(errors(page)).toHaveCount(0);
  await expect(page.getByText("Disconnected from Personal OS")).toHaveCount(0);

  makeRoom();
  await expect(banner(page)).toHaveCount(0, { timeout: 15_000 });
  await expect.poll(async () => (await json(page, `/api/tasks/${t.id}`)).description, { timeout: 15_000 }).toBe("two coats");
  await expect(box).toHaveValue("Buy brushes");
  await box.press("Enter");
  await expect(box).toHaveValue("");
  await expect.poll(async () => ((await json(page, "/api/tasks?q=Buy%20brushes")) as unknown[]).length).toBe(1);

  await page.goto(`${BASE}/#/notes/${n.id}`);
  const editor = page.locator(".ProseMirror").first();
  await expect(editor).toContainText("first");
  fill();
  await editor.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" and second");
  await expect(banner(page)).toBeVisible({ timeout: 10_000 });
  await expect(errors(page)).toHaveCount(0);
  makeRoom();
  await expect.poll(async () => (await json(page, `/api/notes/${n.id}`)).body, { timeout: 40_000 }).toContain("first and second");
});

test("the app opened on a full disk says why nothing is shown, and opens when there is space", async ({ page }) => {
  await databaseClosed();
  fill();
  await databaseClosed();
  await page.goto(`${BASE}/#/today`);
  await expect(page.getByRole("heading", { name: "The disk is full" })).toBeVisible();
  await expect(banner(page)).toContainText("goes on by itself");
  await expect(errors(page)).toHaveCount(0);
  makeRoom();
  await expect(page.getByLabel("Daily objective")).toBeVisible({ timeout: 20_000 });
  await expect(banner(page)).toHaveCount(0);
});

test("little space is said quietly, once a day", async ({ page }) => {
  await page.route("**/api/health", async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), disk_low: "Only 120 MB are free on the disk with your data.", disk_help: "The biggest things of Personal OS there: 9 backups, 80 MB." } });
  });
  await page.goto(`${BASE}/#/today`);
  const low = page.getByTestId("disk-low");
  await expect(low).toContainText("Only 120 MB are free");
  await low.getByText("What helps").click();
  await expect(low).toContainText("9 backups, 80 MB");
  await low.getByRole("button", { name: "Remind me tomorrow" }).click();
  await expect(low).toHaveCount(0);
  await page.reload();
  await page.getByLabel("Daily objective").waitFor();
  await page.waitForTimeout(500);
  await expect(low).toHaveCount(0);
});
