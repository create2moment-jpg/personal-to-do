import { expect, type Page, test } from "@playwright/test";

// Settings → About → Updates (B-111). The server's update routes are answered by a fake here: nothing is fetched,
// installed or restarted. The update itself is tested in tests/integration/test_update.py.
test.use({ serviceWorkers: "block" });

const STEPS = ["Checking the folder", "Saving a backup of your data", "Downloading the new version", "Building the app"];

interface Fake {
  posts: string[];
  checked: boolean;
  news: number;
  job: Record<string, unknown>;
}

const status = (fake: Fake) => ({
  running_build: "1234567890",
  running_date: "2026-12-20T10:00:00+00:00",
  folder_build: "1234567890",
  stale: false,
  checked_at: fake.checked ? Date.now() / 1000 : null,
  check_problem: null,
  folder: "/home/someone/app",
  problem: null,
  changed_files: [],
  new_count: fake.checked ? fake.news : 0,
  changes: fake.checked && fake.news ? [{ id: "bbb2222", date: "2026-12-22T09:00:00+00:00", title: "Boards open faster" }, { id: "aaa1111", date: "2026-12-21T09:00:00+00:00", title: "A calmer week view" }] : [],
  notes: fake.checked && fake.news ? ["- Boards with many items open faster."] : [],
});

const job = (state: string, at: number, extra: Record<string, unknown> = {}) => ({
  status: state,
  id: "1",
  steps: STEPS.map((label, i) => ({ key: `s${i}`, label, state: i < at ? "done" : i === at ? (state === "failed" ? "failed" : "now") : "todo" })),
  message: null,
  command: null,
  backup: null,
  from_build: "1234567890",
  to_build: null,
  output: "== build",
  ...extra,
});

async function fakeServer(page: Page, news = 2): Promise<Fake> {
  const fake: Fake = { posts: [], checked: false, news, job: { status: "idle" } };
  await page.route("**/api/update/**", async (route) => {
    const what = new URL(route.request().url()).pathname.split("/").pop();
    if (route.request().method() === "POST") fake.posts.push(what!);
    if (what === "check") fake.checked = true;
    if (what === "run") fake.job = job("running", 1);
    await route.fulfill({ json: what === "status" || what === "check" ? status(fake) : fake.job });
  });
  return fake;
}

const section = (page: Page) => page.getByRole("region", { name: "New versions" });

test("looks only when asked, then lists what is new", async ({ page }) => {
  const fake = await fakeServer(page);
  await page.goto("/#/settings/updates");
  await expect(section(page).getByRole("status")).toContainText("until you press Check for updates");
  await expect(section(page)).toContainText(/You run version [\d.]+, build 1234567 from /);
  await expect(page.getByRole("heading", { level: 1, name: "Updates" })).toBeVisible();
  await expect(section(page).getByRole("button", { name: "Update now" })).toHaveCount(0);
  expect(fake.posts).toEqual([]);

  await section(page).getByRole("button", { name: "Check for updates" }).click();
  await expect(section(page).getByRole("status")).toHaveText("A newer version is ready: 2 changes.");
  await expect(section(page).getByRole("list", { name: "What is new" }).getByRole("listitem")).toHaveText([/Boards open faster/, /A calmer week view/]);
  await section(page).getByText("The notes that come with it").click();
  await expect(section(page)).toContainText("Boards with many items open faster.");
  await expect(section(page).getByRole("button", { name: "Update now" })).toBeVisible();
  expect(fake.posts).toEqual(["check"]);
});

test("the sidebar leads there and looks in one press, and says when a version is ready", async ({ page }) => {
  const fake = await fakeServer(page);
  await page.goto("/#/today");
  const nav = page.getByRole("navigation", { name: "Primary" });
  const { version } = (await (await page.request.get("/api/health")).json()) as { version: string };
  await expect(nav.locator(".workspace-name")).toHaveText(`Personal OSv${version}`);
  await expect(nav.getByRole("button", { name: "Updates" })).toBeVisible();
  expect(fake.posts).toEqual([]);
  await nav.getByRole("button", { name: "Updates" }).click();
  await expect(section(page).getByRole("status")).toHaveText("A newer version is ready: 2 changes.");
  expect(fake.posts).toEqual(["check"]);
  await expect(nav.getByRole("button", { name: "Update ready" })).toBeVisible();
});

test("Ctrl+K finds it and checks; the newest version is said plainly; search finds the row", async ({ page }) => {
  const fake = await fakeServer(page, 0);
  await page.goto("/#/today");
  await page.waitForLoadState("networkidle");
  await page.keyboard.press("Control+k");
  await page.keyboard.type("check for updates");
  await page.getByRole("option", { name: "Check for updates" }).click();
  await expect(section(page).getByRole("status")).toHaveText("You have the newest version.");
  expect(fake.posts).toEqual(["check"]);

  await page.goto("/#/settings");
  await page.getByRole("searchbox", { name: "Search settings" }).fill("check for updates");
  await page.locator(".sx-results").getByRole("button", { name: /^Software update/ }).click();
  await expect(section(page)).toBeVisible();
});

test("Update now shows the steps and reloads once it is done", async ({ page }) => {
  const fake = await fakeServer(page);
  await page.goto("/#/settings/updates");
  await section(page).getByRole("button", { name: "Check for updates" }).click();
  await section(page).getByRole("button", { name: "Update now" }).click();
  const steps = section(page).getByRole("list", { name: "Update steps" });
  await expect(steps.getByRole("listitem").nth(0)).toContainText("done");
  await expect(steps.getByRole("listitem").nth(1)).toContainText("running");
  await expect(section(page).getByRole("button", { name: "Update now" })).toHaveCount(0);
  await page.evaluate(() => ((window as unknown as { before: boolean }).before = true));

  // the server is away while it restarts: the page keeps asking
  await page.route("**/api/update/job", (route) => route.abort(), { times: 2 });
  await page.waitForTimeout(2500);
  fake.job = job("done", 4);
  await expect.poll(() => page.evaluate(() => (window as unknown as { before?: boolean }).before ?? false).catch(() => true), { timeout: 10_000 }).toBe(false);
  expect(fake.posts).toEqual(["check", "run"]);
});

test("a failure says what happened and what to type", async ({ page }) => {
  const fake = await fakeServer(page);
  await page.goto("/#/settings/updates");
  await section(page).getByRole("button", { name: "Check for updates" }).click();
  await section(page).getByRole("button", { name: "Update now" }).click();
  fake.job = job("failed", 3, { message: "The new version could not be built. The version you are using keeps running.", command: "bash /home/someone/app/commands/serve.sh" });
  await expect(section(page).getByRole("alert")).toContainText("keeps running");
  await expect(section(page)).toContainText("commands/serve.sh");
  await expect(section(page).getByRole("button", { name: "Update now" })).toBeVisible();
});

test("a folder ahead of the server offers to finish, and a new address is asked about", async ({ page }) => {
  const fake = await fakeServer(page, 0);
  let extra: Record<string, unknown> = { stale: true };
  await page.route("**/api/update/status", (route) => route.fulfill({ json: { ...status(fake), source: "https://example.invalid/app.git", ...extra } }));
  let sent: unknown = null;
  await page.route("**/api/update/run", (route) => {
    sent = route.request().postDataJSON();
    return route.fulfill({ json: job("running", 1) });
  });
  await page.goto("/#/settings/updates");
  await expect(section(page)).toContainText("Updating runs the code from there with your rights");
  await expect(section(page).getByRole("button", { name: "Finish the update" })).toBeVisible();
  extra = { stale: true, new_source: true };
  await page.reload();
  await expect(section(page)).toContainText("another address than last time: https://example.invalid/app.git");
  await section(page).getByRole("button", { name: "Yes, update from there" }).click();
  await expect.poll(() => sent).toEqual({ confirm: true, source: "https://example.invalid/app.git" });
});

test("does not start while text cannot be saved", async ({ page, request }) => {
  const note = await (await request.post("/api/notes", { data: { title: "Held back", body: "Start" } })).json();
  const fake = await fakeServer(page);
  await page.route(`**/api/notes/${note.id}`, (route) => (route.request().method() === "PATCH" ? route.fulfill({ status: 500, json: { detail: "disk" } }) : route.continue()));
  await page.goto(`/#/notes/${note.id}`);
  const editor = page.locator(".ProseMirror");
  await expect(editor).toContainText("Start");
  await editor.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" not yet stored");
  await page.evaluate(() => (window.location.hash = "#/settings/updates"));
  await section(page).getByRole("button", { name: "Check for updates" }).click();
  await section(page).getByRole("button", { name: "Update now" }).click();
  await expect(section(page).getByRole("alert")).toContainText("Not started: text in a note or page", { timeout: 15_000 });
  expect(fake.posts).toEqual(["check"]);
});

test("a page from before an update stops saving and offers a reload that saves first", async ({ page, request }) => {
  const note = await (await request.post("/api/notes", { data: { title: "Left open", body: "Start" } })).json();
  const real = (await (await request.get("/api/health")).json()).build as string;
  // the page first hears of an older version than the server runs, then of the server's own: as after an update
  let answers = "0ldbuild00";
  await page.route("**/api/health", async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), build: answers } });
  });
  await page.goto(`/#/notes/${note.id}`);
  const editor = page.locator(".ProseMirror");
  await expect(editor).toContainText("Start");

  await editor.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" typed in the old page");
  await page.waitForTimeout(1500);
  const stored = async () => (await (await request.get(`/api/notes/${note.id}`)).json()).body as string;
  expect(await stored()).toBe("Start"); // the server refused the old page's save

  // whether the refusal or the health answer told it first, the page offers the reload
  answers = real;
  await expect(page.getByTestId("updated-bar")).toContainText("Personal OS was updated: reload", { timeout: 10_000 });
  await page.unroute("**/api/health");
  await page.getByTestId("updated-bar").getByRole("button", { name: "Reload" }).click();
  await expect(page.getByTestId("updated-bar")).toHaveCount(0);
  await expect.poll(stored).toContain("typed in the old page");
  await expect(page.locator(".ProseMirror")).toContainText("typed in the old page");
});

test("in the share view the bar says only to reload, saves first, and asks the server for nothing more", async ({ page, request }) => {
  const board = (await (await request.post("/api/boards", { data: { title: "Shown" } })).json()) as { id: string };
  await request.post(`/api/boards/${board.id}/changes`, { data: { upserts: [{ id: "s", kind: "sticky", x: 40, y: 60, w: 180, h: 140, text: "Start", color: "yellow" }], deletes: [] } });
  const real = (await (await request.get("/api/health")).json()).build as string;
  let answers = "0ldbuild00";
  await page.route("**/api/health", async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), build: answers } });
  });
  const asked: string[] = [];
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (u.pathname.startsWith("/api/")) asked.push(u.pathname.replace(board.id, "BOARD"));
  });
  const firstHealth = page.waitForResponse("**/api/health");
  await page.goto(`/?share=${board.id}`);
  await firstHealth;
  const sticky = page.locator(".b-sticky");
  await expect(sticky).toContainText("Start");
  await sticky.dblclick();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("Typed before the reload");
  await page.locator(".board-stage").click({ position: { x: 600, y: 500 } });

  answers = real;
  const bar = page.getByTestId("updated-bar");
  await expect(bar).toHaveText("Reload to go on. Reload", { timeout: 10_000 });
  await page.unroute("**/api/health");
  await bar.getByRole("button", { name: "Reload" }).click();
  await expect(bar).toHaveCount(0);
  await expect(sticky).toContainText("Typed before the reload");
  await expect.poll(async () => JSON.stringify(await (await request.get(`/api/boards/${board.id}`)).json())).toContain("Typed before the reload");

  // the same list as in share-view.spec.ts
  const allowed = [/^\/api\/pair\/status$/, /^\/api\/health$/, /^\/api\/lock(\/use)?$/, /^\/api\/ai\/status$/, /^\/api\/reminders\/quiet$/, /^\/api\/boards\/BOARD(\/(revision|changes|view|diagram\/\w+))?$/];
  expect([...new Set(asked)].filter((p) => !allowed.some((a) => a.test(p)))).toEqual([]);
});
