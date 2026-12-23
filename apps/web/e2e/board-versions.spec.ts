import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

test.use({ serviceWorkers: "block" }); // one answer is made by hand below

const PASSWORD = "office secret 42"; // the same as lock.spec.ts
type Item = { id: string; text: string };
const sticky = (id: string, text: string, x = 0, y = 0, color = "yellow") => ({ id, kind: "sticky", x, y, w: 170, h: 120, text, color });
const start = [sticky("a", "Plan the launch", 40, 60), sticky("b", "Ask the team", 260, 60, "blue"), sticky("c", "Write it down", 480, 60, "green")];
const make = async (request: APIRequestContext, title: string, items: object[] = start) => {
  const { id } = (await (await request.post("/api/boards", { data: { title } })).json()) as { id: string };
  expect((await request.post(`/api/boards/${id}/changes`, { data: { upserts: items } })).ok()).toBe(true);
  return id;
};
const words = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/boards/${id}`)).json()).items as Item[]).map((i) => i.text).sort();
const mode = (page: Page) => page.getByRole("region", { name: "Earlier versions" });
const open = async (page: Page) => {
  await page.getByRole("button", { name: "More board actions" }).click();
  await page.getByRole("menuitem", { name: "Earlier versions" }).click();
  await expect(mode(page)).toBeVisible();
};

test.afterEach(async ({ request }) => void (await request.post("/api/lock/lock")));

test("a named version: looked at without touching the board, brought back as one step, seen in another window", async ({ page, request, context }) => {
  const id = await make(request, `Versions ${Date.now().toString(36)}`);
  await page.goto(`/#/boards/${id}`);
  await page.locator('[data-item="a"]').waitFor();
  await open(page);
  await expect(mode(page).getByText("No earlier version yet")).toBeVisible();
  await mode(page).getByLabel("Name for the board as it is now").fill("Before the workshop");
  await page.keyboard.press("Enter");
  await expect(mode(page).getByRole("button", { name: /^Before the workshop/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(mode(page)).toHaveCount(0);

  // one item goes, one changes, one is new
  const now = (await (await request.get(`/api/boards/${id}`)).json()).items as { id: string; updated_at: string }[];
  const base = now.find((i) => i.id === "b")!.updated_at;
  await request.post(`/api/boards/${id}/changes`, { data: { upserts: [{ id: "b", text: "Asked", base, base_values: { text: "Ask the team" } }, sticky("d", "New idea", 260, 240)], deletes: ["a"] } });
  await page.reload();
  await page.locator('[data-item="d"]').waitFor();
  const other = await context.newPage();
  await other.goto(`/#/boards/${id}`);
  await other.locator('[data-item="d"]').waitFor();

  await open(page);
  await mode(page).getByRole("button", { name: /^Before the workshop/ }).click();
  await expect(mode(page).locator('[data-item="a"]')).toContainText("Plan the launch");
  await expect(mode(page).locator('[data-item="d"]')).toHaveCount(0);
  await expect(mode(page).getByText("If you bring it back: 1 item comes back, 1 item changes and 1 newer item goes.")).toBeVisible();
  // the keys of the board do nothing to it, nor does a double-click
  await mode(page).locator('[data-item="b"]').click();
  for (const key of ["Delete", "n", "s", "Control+a", "Backspace", "Control+z"]) await page.keyboard.press(key);
  await mode(page).locator('[data-item="b"]').dblclick();
  await expect(page.getByLabel("Edit text")).toHaveCount(0);
  await page.waitForTimeout(700);
  expect(await words(request, id)).toEqual(["Asked", "New idea", "Write it down"]);

  await mode(page).getByRole("button", { name: "Bring back" }).click();
  await expect(mode(page)).toHaveCount(0);
  await expect.poll(() => words(request, id)).toEqual(["Ask the team", "Plan the launch", "Write it down"]);
  await other.bringToFront();
  await expect(other.locator('[data-item="a"]')).toContainText("Plan the launch", { timeout: 15_000 });
  await expect(other.locator('[data-item="d"]')).toHaveCount(0);

  await page.bringToFront();
  await page.keyboard.press("Control+z"); // one step
  await expect.poll(() => words(request, id)).toEqual(["Asked", "New idea", "Write it down"]);
  await open(page); // and the board as it was before is there too
  await expect(mode(page).getByRole("button", { name: /^Before a version was brought back/ })).toBeVisible();
});

test("bring back is one Undo step, and typing in progress in another window stays", async ({ page, request, context }) => {
  const id = await make(request, `Typing ${Date.now().toString(36)}`);
  await request.post(`/api/boards/${id}/versions`, { data: { name: "Start" } });
  const rev = ((await (await request.get(`/api/boards/${id}`)).json()).items as { id: string; updated_at: string }[]).find((i) => i.id === "b")!.updated_at;
  await request.post(`/api/boards/${id}/changes`, { data: { upserts: [{ id: "b", text: "Asked", base: rev, base_values: { text: "Ask the team" } }, sticky("d", "New idea", 260, 240)], deletes: ["a"] } });
  await page.goto(`/#/boards/${id}`);
  await page.locator('[data-item="d"]').waitFor();
  const other = await context.newPage();
  await other.goto(`/#/boards/${id}`);
  await other.locator('[data-item="c"]').dblclick();
  await other.keyboard.press("End");
  await other.keyboard.type(" and send it");
  const editor = other.getByLabel("Edit text");
  await expect(editor).toContainText("Write it down and send it");

  await page.bringToFront();
  await open(page);
  await mode(page).getByRole("button", { name: /^Start/ }).click();
  await mode(page).getByRole("button", { name: "Bring back" }).click();
  await expect.poll(async () => (await words(request, id)).slice(0, 2)).toEqual(["Ask the team", "Plan the launch"]);

  await other.bringToFront();
  await other.waitForTimeout(1000); // the window looks for changes when it is shown, but not while something is typed
  await expect(editor).toContainText("Write it down and send it"); // still open, with what was typed
  await other.keyboard.type(" today");
  await other.keyboard.press("Escape");
  await expect.poll(() => words(request, id)).toEqual(["Ask the team", "Plan the launch", "Write it down and send it today"]);
  await expect(other.locator('[data-item="a"]')).toContainText("Plan the launch", { timeout: 15_000 });
  await expect(other.locator('[data-item="b"]')).toContainText("Ask the team");

  await page.bringToFront();
  await expect(page.locator('[data-item="c"]')).toContainText("send it today", { timeout: 15_000 });
  await page.keyboard.press("Control+z"); // one step, and only what this window did
  await expect.poll(() => words(request, id)).toEqual(["Asked", "New idea", "Write it down and send it today"]);
});

test("nothing is brought back when the board as it is now cannot be kept first", async ({ page, request }) => {
  const id = await make(request, "Refused");
  await request.post(`/api/boards/${id}/versions`, { data: { name: "Start" } });
  await request.post(`/api/boards/${id}/changes`, { data: { upserts: [sticky("d", "New idea", 260, 240)] } });
  await page.route("**/versions/before-restore", (r) => r.fulfill({ status: 507, json: { detail: "The disk is full." } }));
  await page.goto(`/#/boards/${id}`);
  await page.locator('[data-item="d"]').waitFor();
  await open(page);
  await mode(page).getByRole("button", { name: /^Start/ }).click();
  await mode(page).getByRole("button", { name: "Bring back" }).click();
  await expect(mode(page).getByRole("alert")).toContainText("Nothing was brought back");
  await page.route(`**/api/boards/${id}/versions`, (r) => (r.request().method() === "POST" ? r.fulfill({ status: 507, json: { detail: "The disk is full." } }) : r.continue()));
  await mode(page).getByLabel("Name for the board as it is now").fill("Mine");
  await page.keyboard.press("Enter");
  await expect(mode(page).getByRole("alert")).toContainText("This was not kept");
  await expect(mode(page).getByLabel("Name for the board as it is now")).toHaveValue("Mine");
  await expect(mode(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator('[data-item="d"]')).toBeVisible();
  expect(await words(request, id)).toContain("New idea");
});

test("Tidy into a grid keeps the board as it was; a version opens as a new board", async ({ page, request }) => {
  const title = `Tidy ${Date.now().toString(36)}`;
  const id = await make(request, title, [sticky("a", "One", 40, 60), sticky("b", "Two", 300, 95), sticky("c", "Three", 90, 260)]);
  await page.goto(`/#/boards/${id}`);
  await page.locator('[data-item="a"]').waitFor();
  await page.locator(".board-stage").click({ position: { x: 700, y: 60 } });
  await page.keyboard.press("Control+a");
  await page.getByRole("button", { name: "Tidy into a grid" }).click();
  await expect(page.locator(".board-save")).toHaveText("Saved", { timeout: 10_000 });
  await open(page);
  await mode(page).getByRole("button", { name: /^Before tidying/ }).click();
  await mode(page).getByRole("button", { name: "Give it a name" }).click();
  await mode(page).getByLabel("Name of this version").fill("Loose");
  await page.keyboard.press("Enter");
  await expect(mode(page).getByRole("button", { name: /^Loose/ })).toContainText("Before tidying");
  await mode(page).getByRole("button", { name: "Open as a new board" }).click();
  await expect(page.locator(".board-title")).toHaveValue(`${title} (earlier version)`);
  await expect(mode(page)).toHaveCount(0);
  await expect(page.locator('[data-item="b"]')).toContainText("Two");
  const boards = (await (await request.get("/api/boards")).json()) as { id: string; title: string }[];
  const made = boards.find((b) => b.title === `${title} (earlier version)`)!;
  const items = (await (await request.get(`/api/boards/${made.id}`)).json()).items as { id: string; y: number }[];
  expect(items.find((i) => i.id === "b")!.y).toBe(95);
});

test("a locked board: its versions go with the lock, and come back with it", async ({ page, request }) => {
  const { configured } = (await (await request.get("/api/lock")).json()) as { configured: boolean };
  await request.post(configured ? "/api/lock/unlock" : "/api/lock/setup", { data: { password: PASSWORD } });
  const id = await make(request, "Private plan");
  await request.post(`/api/boards/${id}/versions`, { data: { name: "Quiet words" } });
  expect((await request.post(`/api/boards/${id}/lock`)).ok()).toBe(true);
  await page.goto(`/#/boards/${id}`);
  await page.locator('[data-item="a"]').waitFor();
  await open(page);
  await mode(page).getByRole("button", { name: /^Quiet words/ }).click();
  await expect(mode(page).locator('[data-item="a"]')).toContainText("Plan the launch");
  await request.post("/api/lock/lock");
  await expect(page.getByRole("region", { name: "Locked board" })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("Quiet words")).toHaveCount(0);
  expect((await request.get(`/api/boards/${id}/versions`)).status()).toBe(423);
  await page.getByRole("button", { name: "Unlock" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Password").fill(PASSWORD);
  await dialog.getByRole("button", { name: "Unlock" }).click();
  await page.locator('[data-item="a"]').waitFor();
  await expect(mode(page)).toHaveCount(0);
  await open(page);
  await expect(mode(page).getByRole("button", { name: /^Quiet words/ })).toBeVisible();
});

test("Settings says how much they hold, and removes nothing without being asked", async ({ page, request }) => {
  const id = await make(request, "Space");
  await request.post(`/api/boards/${id}/versions`, { data: { name: "Kept" } });
  await page.goto("/#/settings/backup");
  const box = page.getByRole("region", { name: "Earlier versions of boards" });
  await expect(box.getByTestId("version-space")).toContainText(/^\d+ versions?, [\d.]+ [KM]B\.$/);
  await box.getByLabel("Remove those without a name that are older than").selectOption("30");
  await box.getByRole("button", { name: "Remove…" }).click();
  await expect(page.getByText("Nothing to remove")).toBeVisible(); // a new one is never old enough

  // two months later: the one the app kept by itself goes, the named one and the board stay
  await request.post(`/api/boards/${id}/changes`, { data: { upserts: [sticky("d", "One more", 40, 300)], keep: "draw" } });
  const reasons = async () => ((await (await request.get(`/api/boards/${id}/versions`)).json()) as { reason: string }[]).map((v) => v.reason);
  await request.post(`/api/boards/${id}/changes`, { data: { upserts: [sticky("e", "And one", 260, 300)], keep: "tidy" } });
  expect(await reasons()).toEqual(["tidy", "named"]);
  await page.clock.setFixedTime(Date.now() + 60 * 86_400_000);
  await page.reload();
  await box.getByLabel("Remove those without a name that are older than").selectOption("30");
  await box.getByRole("button", { name: "Remove…" }).click();
  await expect(page.getByRole("dialog")).toContainText("cannot be brought back afterwards");
  await page.getByRole("dialog").getByRole("button", { name: "Remove", exact: true }).click();
  await expect(page.getByText(/^Removed \d+ version/)).toBeVisible();
  expect(await reasons()).toEqual(["named"]);
  expect((await words(request, id)).length).toBe(5);
});
