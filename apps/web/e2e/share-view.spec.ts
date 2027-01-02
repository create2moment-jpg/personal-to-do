import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import { join } from "node:path";
import { today } from "./weeks";

// Share view: one board on its own, to show to other people. The words that must never be seen in it all begin with "Zqx".
test.use({ serviceWorkers: "block" });

const SHOTS = process.env.SHARE_SHOTS;
const PRIVATE = /zqx/i;
const PASSWORD = "office secret 42"; // the same as lock.spec.ts

/** What the window asks the server for: nothing about tasks, notes, people, meetings, other boards or settings. */
const ALLOWED = [
  /^\/api\/reminders\/quiet$/, // says "nothing may come over this", and is answered with nothing
 /^\/api\/pair\/status$/, /^\/api\/health$/, /^\/api\/lock(\/use)?$/, /^\/api\/ai\/status$/, /^\/api\/boards\/BOARD(\/(revision|changes|view|diagram\/\w+))?$/];

let config: object | null = null;
test.beforeAll(async ({ request }) => {
  config = ((await (await request.get("/api/ai/config")).json()) as { config: object }).config;
  const port = process.env.PPOS_E2E_LLM_PORT ?? "11999";
  await request.put("/api/ai/config", { data: { ...config, enabled: true, preset: "custom", base_url: `http://127.0.0.1:${port}/v1`, model: "" } });
});
test.afterAll(async ({ request }) => void (await request.put("/api/ai/config", { data: config })));

async function post<T>(request: APIRequestContext, url: string, data: object): Promise<T> {
  const r = await request.post(url, { data });
  expect(r.ok(), `${url} ${await r.text()}`).toBeTruthy();
  return (await r.json()) as T;
}

/** Private things everywhere, and one board to show. */
async function world(request: APIRequestContext) {
  const day = today();
  const hidden = await post<{ id: string }>(request, "/api/tasks", { title: "Zqxtask salary talk", scheduled_date: day, status: "planned" });
  const note = await post<{ id: string }>(request, "/api/notes", { title: "Zqxnote resignation", body: "Zqxbody" });
  const carded = await post<{ id: string }>(request, "/api/tasks", { title: "Oncard roadmap", scheduled_date: day, status: "planned" });
  await post(request, "/api/people-overview", { name: "Zqxperson Rivera", role: "Zqxrole" });
  await post(request, "/api/meetings", { title: "Zqxmeeting one to one", start_at: new Date(Date.now() + 60_000).toISOString(), minutes: 15, people: ["Zqxperson Rivera"] });
  await post(request, "/api/projects", { name: `Zqxproject ${Date.now()}` });
  await post(request, "/api/boards", { title: "Zqxboard layoffs" });
  const board = await post<{ id: string }>(request, "/api/boards", { title: "Quarter plan" });
  await post(request, `/api/boards/${board.id}/changes`, {
    upserts: [
      { id: "f1", kind: "frame", x: 0, y: 0, w: 700, h: 460, text: "Goals", style: { notes: "Zqxspeaker say nothing about money" } },
      { id: "s1", kind: "sticky", x: 40, y: 60, w: 180, h: 140, text: "Ship it", color: "yellow", style: { made_note: note.id } },
      { id: "s2", kind: "sticky", x: 260, y: 60, w: 200, h: 140, text: "[docs](https://example.com/docs)", color: "blue" },
      { id: "c1", kind: "card", x: 40, y: 240, w: 240, h: 130, text: "", ref_type: "task", ref_id: carded.id },
      { id: "m1", kind: "comment", x: 250, y: 70, w: 1, h: 1, text: "Zqxcomment ask Rivera first", to_id: "s1" },
    ],
    deletes: [],
  });
  return { board: board.id, hidden: hidden.id, note: note.id };
}

/** Nothing private in the page (text, attributes, tooltips, field values) or its title. */
async function clean(page: Page, when: string) {
  const seen = await page.evaluate(() => [document.title, document.documentElement.outerHTML, ...[...document.querySelectorAll<HTMLInputElement>("input, textarea")].map((e) => e.value)].join("\n"));
  expect(seen.match(new RegExp(`.{0,60}${PRIVATE.source}.{0,60}`, "i"))?.[0] ?? null, `private words ${when}`).toBeNull();
}

async function openFromMain(page: Page, board: string): Promise<{ view: Page; asked: string[] }> {
  await page.goto(`/#/boards/${board}`);
  await expect(page.locator(".b-sticky")).toHaveCount(2);
  await page.getByRole("button", { name: "More board actions" }).click();
  const asked: string[] = [];
  page.context().on("request", (r) => {
    const u = new URL(r.url());
    if (u.pathname.startsWith("/api/") && r.frame().page() !== page) asked.push(u.pathname.replace(board, "BOARD"));
  });
  const [view] = await Promise.all([page.waitForEvent("popup"), page.getByRole("menuitem", { name: "Share view: only this board" }).click()]);
  await view.setViewportSize({ width: 1920, height: 1080 });
  await expect(view.locator(".b-sticky")).toHaveCount(2);
  return { view, asked };
}

test("the share view shows the board and nothing else, through the usual actions", async ({ page, request }) => {
  test.setTimeout(90_000);
  const w = await world(request);
  await page.addInitScript(() => localStorage.setItem("ppos-board-smart", "1"));
  const { view, asked } = await openFromMain(page, w.board);
  expect(new URL(view.url()).search).toBe(`?share=${w.board}`);
  await expect(view).toHaveTitle("Share view");
  for (const gone of [".sidebar", ".rail", ".mobile-bar", ".shell", ".b-pin-comment", "[data-pin]", ".b-made"]) await expect(view.locator(gone)).toHaveCount(0);
  await expect(view.getByRole("button", { name: /All boards|Export|Comments|Ideas|Lock|More board/ })).toHaveCount(0);
  await expect(view.locator(".b-card")).toContainText("Oncard roadmap"); // placed on the board: shown
  await clean(view, "at the start");

  const stage = view.locator(".board-stage");
  await stage.click({ position: { x: 1500, y: 800 } });
  // the app's keys do nothing here
  for (const key of ["Control+k", "c", "/", "Shift+?", "g", "Alt+p", "Control+Backquote", "Alt+Shift+Digit1", "Alt+Shift+KeyV"]) {
    await view.keyboard.press(key);
    await expect(view.getByRole("dialog"), key).toHaveCount(0);
    await clean(view, `after ${key}`);
  }
  await view.keyboard.press("Escape");
  await view.keyboard.press("v");
  // a card and a link lead nowhere
  await view.locator(".b-card").dblclick();
  await expect(view.getByText("Cards open in your main window")).toBeVisible();
  await view.getByText("docs", { exact: true }).click();
  await expect(view.locator('a[href^="http"]')).toHaveCount(0);
  expect(view.context().pages()).toHaveLength(2);
  await clean(view, "after a card and a link");
  // the selection toolbar and the right-click menu offer nothing that names other things
  await view.locator('[data-item="s1"]').click({ position: { x: 20, y: 120 } });
  await expect(view.getByRole("toolbar", { name: "Selection" })).toBeVisible();
  await expect(view.getByRole("button", { name: /Turn into|Add comment/ })).toHaveCount(0);
  await view.locator('[data-item="s1"]').click({ button: "right", position: { x: 20, y: 120 } });
  await clean(view, "with the right-click menu open");
  await view.keyboard.press("Escape");
  await view.getByRole("button", { name: "Insert" }).click();
  await expect(view.getByRole("menuitem")).toHaveText(["Icon", "Insert kanban"]);
  await clean(view, "with Insert open");
  await view.keyboard.press("Escape");
  // find
  await view.keyboard.press("Control+f");
  await view.getByRole("textbox", { name: "Find on this board" }).fill("Zq");
  await expect(view.getByText("No matches")).toBeVisible();
  await view.getByRole("textbox", { name: "Find on this board" }).press("Escape");
  // slides: no speaker notes here
  await view.getByRole("button", { name: "Slides" }).click();
  await expect(view.getByRole("complementary", { name: "Slides" })).toBeVisible();
  await expect(view.getByRole("button", { name: /^Notes for/ })).toHaveCount(0);
  await clean(view, "with the slide list open");
  await view.getByRole("button", { name: "Close slides" }).click();
  // Draw with words
  await view.getByRole("button", { name: "Draw", exact: true }).click();
  await view.getByLabel("Say what to draw").fill("a release");
  await view.getByLabel("Say what to draw").press("Enter");
  await expect(view.getByLabel("What to draw", { exact: true })).toHaveValue(/a release/);
  await clean(view, "while drawing with words");
  await view.getByRole("button", { name: "Close draw" }).click();
  // presenting: the speaker's window does not open by itself
  await view.getByRole("button", { name: "Present" }).click();
  await expect(view.getByRole("toolbar", { name: "Presentation" })).toBeVisible();
  await view.keyboard.press("ArrowRight");
  expect(view.context().pages()).toHaveLength(2);
  await clean(view, "while presenting");
  await view.keyboard.press("Escape");
  await expect(view.getByRole("toolbar", { name: "Presentation" })).toHaveCount(0);
  // the address and Back change nothing
  await view.evaluate(() => (window.location.hash = "#/notes"));
  await view.waitForTimeout(400);
  await expect(view.locator(".b-sticky")).toHaveCount(2);
  await view.goBack();
  await view.evaluate(() => (window.location.href = "/#/today"));
  await view.waitForURL(/\/#\/today$/);
  await view.waitForLoadState();
  await view.reload();
  await expect(view.locator(".b-sticky")).toHaveCount(2);
  await expect(view.locator(".sidebar")).toHaveCount(0);
  await clean(view, "after a changed address and a reload");
  // nor is there a way to the board's earlier versions: no button, no Ctrl+K, no address
  await expect(view.getByRole("button", { name: /versions/i })).toHaveCount(0);
  await view.keyboard.press("Control+k");
  await expect(view.getByRole("dialog")).toHaveCount(0);
  await view.evaluate((id) => (window.location.href = `/#/boards/${id}/versions`), w.board);
  await view.reload();
  await expect(view.locator(".b-sticky")).toHaveCount(2);
  await expect(view.getByText(/earlier version/i)).toHaveCount(0);
  // a reminder of the meeting that starts now stays in the main window
  await view.evaluate(() => window.dispatchEvent(new Event("focus")));
  await view.waitForTimeout(1000);
  await clean(view, "after a while");

  const extra = [...new Set(asked)].filter((p) => !ALLOWED.some((a) => a.test(p)));
  expect(extra).toEqual([]);

  // blurred cards: the words leave the page, not only the eye
  await view.getByRole("button", { name: "Blur cards" }).click();
  await expect(view.locator(".b-card")).toContainText("Hidden card");
  expect(await view.evaluate(() => document.documentElement.outerHTML.includes("Oncard"))).toBe(false);
  if (SHOTS) {
    await view.getByRole("button", { name: "Blur cards" }).click();
    for (const scheme of ["light", "dark"] as const) {
      await view.emulateMedia({ colorScheme: scheme });
      await view.mouse.click(1500, 900);
      await view.waitForTimeout(400);
      await view.screenshot({ path: join(SHOTS, `share-view-${scheme}.png`) });
    }
    await view.getByRole("button", { name: "Blur cards" }).click();
    await view.screenshot({ path: join(SHOTS, "share-view-blurred.png") });
  }
  await view.getByRole("button", { name: "Blur cards" }).click();

  // leaving: the window closes, the main one is as it was
  // the window can be gone before the click has reported back: that it closes is what counts
  const click = view.getByRole("button", { name: "Close", exact: true }).click();
  await Promise.all([view.waitForEvent("close"), click.catch((e: Error) => expect(e.message).toContain("has been closed"))]);
  await expect(page.locator(".sidebar")).toBeVisible();
});

test("with pop-ups blocked this tab becomes the view, stays it, and ends after asking once", async ({ page, request }) => {
  const w = await world(request);
  await page.addInitScript(() => void (window.open = () => null));
  await page.goto("/#/today");
  await page.goto(`/#/boards/${w.board}`);
  await expect(page.locator(".b-sticky")).toHaveCount(2);
  await page.locator(".board-stage").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("Alt+Shift+KeyV");
  await expect(page.locator(".share-shell .b-sticky")).toHaveCount(2);
  await clean(page, "in the tab");
  await page.goBack(); // the app's own page is behind: it must not come up
  await page.waitForTimeout(800);
  await expect(page.locator(".sidebar")).toHaveCount(0);
  await clean(page, "after Back");
  await page.goto("/#/today");
  await expect(page.locator(".share-shell .b-sticky")).toHaveCount(2);
  await clean(page, "after a typed address");
  await page.getByRole("button", { name: "End share view" }).click();
  const ask = page.getByRole("dialog", { name: "End the share view?" });
  await ask.getByRole("button", { name: "End share view" }).click();
  await expect(page.locator(".sidebar")).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`#/boards/${w.board}$`));
});

test("a new empty board from Ctrl+K, and a locked board shows nothing until it is unlocked and after it locks", async ({ page, request }) => {
  await page.goto("/#/today");
  await page.locator(".sidebar").waitFor();
  await page.keyboard.press("Control+k");
  const [sketch] = await Promise.all([page.waitForEvent("popup"), page.getByRole("option", { name: /Share view: new empty board/ }).click()]);
  await expect(sketch.locator(".board-title")).toHaveText(/^Sketch \d{4}-\d\d-\d\d \d\d:\d\d$/);
  await sketch.close();

  const { configured } = (await (await request.get("/api/lock")).json()) as { configured: boolean };
  await request.post(configured ? "/api/lock/unlock" : "/api/lock/setup", { data: { password: PASSWORD } });
  const board = await post<{ id: string }>(request, "/api/boards", { title: "Sealed plan" });
  await post(request, `/api/boards/${board.id}/changes`, { upserts: [{ id: "s", kind: "sticky", x: 40, y: 60, w: 180, h: 140, text: "Zqxsealed words", color: "yellow" }], deletes: [] });
  await post(request, `/api/boards/${board.id}/lock`, {});
  await request.post("/api/lock/lock", { data: {} });
  await page.goto(`/?share=${board.id}`);
  await expect(page.getByRole("region", { name: "Locked board" })).toBeVisible();
  await clean(page, "while locked");
  await request.post("/api/lock/unlock", { data: { password: PASSWORD } });
  await expect(page.locator(".b-sticky")).toContainText("Zqxsealed words");
  await request.post("/api/lock/lock", { data: {} });
  await expect(page.getByRole("region", { name: "Locked board" })).toBeVisible({ timeout: 15_000 });
  await clean(page, "after the lock closed");
});
