import { type APIRequestContext, expect, type Locator, type Page, test } from "@playwright/test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Layouts: the sidebar, right panel, Today widgets and Week sizes as one document you can edit, save, switch and share.
test.use({ serviceWorkers: "block" });

const SHOTS = process.env.LAYOUT_SHOTS; // set to a folder to also save screenshots there

test.beforeEach(async ({ request }) => {
  // the server (and its stored layouts) lives for the whole run: every test starts from none
  const r = await request.patch("/api/settings", { data: { layouts: {} } });
  expect(r.ok()).toBeTruthy();
});

const widget = (page: Page, id: string) => page.locator(`.lw[data-widget="${id}"]`);
const boxes = async (page: Page) => {
  const out: Record<string, { x: number; y: number; w: number; h: number }> = {};
  for (const el of await page.locator(".lw").all()) {
    const id = (await el.getAttribute("data-widget"))!;
    const b = await el.boundingBox();
    if (b && b.height > 1) out[id] = { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) };
  }
  return out;
};
async function today(page: Page, w = 1920, h = 1080) {
  await page.setViewportSize({ width: w, height: h });
  await page.goto("/#/today");
  await page.locator(".lw-grid").waitFor();
  await page.locator('.lw[data-widget="board"]').waitFor();
  await page.waitForLoadState("networkidle");
}
/** The example data has no meetings at the weekend: one is added then. */
async function meetingToday(request: APIRequestContext) {
  const now = new Date();
  if (![0, 6].includes(now.getDay())) return;
  const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  expect((await request.post("/api/meetings/schedule", { data: { title: "Weekend planning sync", day, start_time: "10:00", minutes: 30 } })).ok()).toBeTruthy();
}
const edit = async (page: Page) => {
  await page.getByRole("button", { name: "Edit layout" }).first().click();
  await expect(page.getByRole("region", { name: "Edit layout" })).toBeVisible();
  // the widgets slide apart to make room for their toolbars: wait until they have arrived
  await page.waitForFunction(() => [...document.querySelectorAll(".lw-grid > .lw")].every((e) => e.getAnimations().every((a) => a.playState === "finished")));
};
const bar = (page: Page) => page.getByRole("region", { name: "Edit layout" });
/** Pick an action from a layout card's "..." menu. */
async function pick(card: Locator, name: string) {
  await card.getByRole("button", { name: /^More actions for/ }).click();
  await card.page().getByRole("menuitem", { name }).click();
}
const nav = (page: Page) => page.getByRole("navigation", { name: "Primary" });
const navNames = async (page: Page) => (await nav(page).locator("a.nav-item").allInnerTexts()).map((t) => t.split("\n")[0]!.trim());

/** The sidebar's tab names, in links or (in edit mode) in the editable rows. */
const tabNames = async (page: Page) => (await nav(page).locator(".nav-item").allInnerTexts()).map((t) => t.split("\n")[0]!.trim()).filter(Boolean);

async function drag(page: Page, from: Locator, dx: number, dy: number) {
  await from.evaluate((e) => e.scrollIntoView({ block: "center" })); // the handle may be below the fold
  const b = (await from.boundingBox())!;
  const x = b.x + b.width / 2;
  const y = b.y + b.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + Math.sign(dx) * 8, y + Math.sign(dy) * 8, { steps: 3 });
  await page.mouse.move(x + dx, y + dy, { steps: 12 });
  await page.mouse.up();
}

test("preferences set before the update become My layout and the page looks the same", async ({ browser }) => {
  const plain = await (await browser.newContext({ viewport: { width: 1920, height: 1080 } })).newPage();
  await today(plain);
  const before = await boxes(plain);
  await plain.close();

  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const page = await ctx.newPage();
  await page.addInitScript(() => {
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    localStorage.setItem("ppos.nav.v1", JSON.stringify({ order: ["week", "board"], hidden: ["people", "sprint"] }));
    localStorage.setItem("ppos.gadgets.v1", JSON.stringify({ order: ["focus", "clock", "agenda", "calendar", "upnext", "priorities", "habits", "calls", "assistant"], hidden: ["habits", "calendar"], collapsed: {} }));
    localStorage.setItem("ppos.week.prefs.v1", JSON.stringify({ trayRem: 14, dayWeights: [2, 1, 1, 1, 1, 1, 1] }));
  });
  await today(page);
  expect(await boxes(page)).toEqual(before); // Today looks as it did
  const names = await navNames(page);
  expect(names).not.toContain("People");
  expect(names).not.toContain("Sprint");
  expect(names.indexOf("Week")).toBeLessThan(names.indexOf("Task board"));
  const dock = page.getByRole("complementary", { name: "Gadgets" });
  if (!(await dock.count())) await page.getByRole("button", { name: "Expand gadgets" }).click();
  await expect(page.getByRole("complementary", { name: "Gadgets" }).locator("[data-gadget]").first()).toHaveAttribute("data-gadget", "focus");
  await expect(page.getByRole("complementary", { name: "Gadgets" }).locator('[data-gadget="calendar"]')).toHaveCount(0);

  await page.goto("/#/settings/layouts");
  const mine = page.locator('.lay-card[data-active="true"]');
  await expect(mine).toContainText("My layout");
  await expect(page.locator(".lay-card")).toHaveCount(4);
  // the old keys are still there
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("ppos.nav.v1")!).hidden)).toEqual(["people", "sprint"]);
  // the Week lane sizes came along
  const wk = await page.evaluate(() => JSON.parse(localStorage.getItem("ppos.layouts.v1")!).doc.own[0].week);
  expect(wk.trayRem).toBe(14);
  expect(wk.dayWeights[0]).toBe(2);
  // it reached the server
  await expect.poll(async () => (await (await page.request.get("/api/settings")).json()).layouts?.own?.length).toBe(1);
  await ctx.close();
});

test("with nothing customised Balanced is active", async ({ page }) => {
  await page.goto("/#/settings/layouts");
  await expect(page.locator('.lay-card[data-active="true"]')).toContainText("Balanced");
  await expect(page.locator(".lay-card")).toHaveCount(3);
});

test("the note about a narrow window shows only when the widgets really cannot be moved", async ({ page }) => {
  for (const [w, narrow] of [[1920, false], [1100, false], [800, true]] as const) {
    await today(page, w);
    await edit(page);
    await expect.poll(() => page.locator(".lw-grid").getAttribute("data-cols").then((c) => c !== "12"), `${w} px`).toBe(narrow);
    await expect(bar(page).getByText("too narrow to move or resize")).toHaveCount(narrow ? 1 : 0);
    await bar(page).getByRole("button", { name: "Cancel" }).click();
  }
});

test("edit mode: hide, add, resize, move, undo, cancel; nothing is stored until Save", async ({ page }) => {
  await today(page);
  await edit(page);
  const before = JSON.stringify(await boxes(page));

  // hide the timeline: it leaves and sits in the tray; the widgets below move up
  const editingY = (await boxes(page)).board!.y; // (on a day off the timeline is one line: compare within edit mode)
  await page.getByRole("button", { name: "Hide Day timeline" }).click();
  await expect(widget(page, "timeline")).toHaveCount(0);
  await expect(bar(page).getByRole("button", { name: "Add Day timeline back to the page" })).toBeVisible();
  await expect.poll(async () => (await boxes(page)).board!.y).toBeLessThan(editingY - 40); // widgets slide for a moment
  await bar(page).getByRole("button", { name: "Undo", exact: true }).click();
  await expect(widget(page, "timeline")).toHaveCount(1);
  await bar(page).getByRole("button", { name: "Redo" }).click();
  await expect(widget(page, "timeline")).toHaveCount(0);
  await bar(page).getByRole("button", { name: "Add Day timeline back to the page" }).click();
  await expect(widget(page, "timeline")).toHaveCount(1);

  // resize the backlog tray wider by dragging its right edge
  const tray = widget(page, "tray");
  const w0 = (await tray.boundingBox())!.width;
  await drag(page, tray.locator(".lw-rs-e"), 160, 0);
  await expect.poll(async () => (await tray.boundingBox())!.width).toBeGreaterThan(w0 + 80);
  await expect(tray.locator(".lw-size")).toContainText("4");

  // move the meetings widget down below the timeline
  const meet = widget(page, "meetings");
  const y0 = (await meet.boundingBox())!.y;
  await drag(page, meet.locator(".lw-grip"), 0, 330);
  await expect.poll(async () => (await meet.boundingBox())!.y).toBeGreaterThan(y0 + 20);

  // Reset puts it all back; Cancel leaves nothing behind
  await bar(page).getByRole("button", { name: "Reset" }).click();
  await expect.poll(async () => JSON.stringify(await boxes(page))).toBe(before);
  await page.getByRole("button", { name: "Hide Day timeline" }).click();
  await bar(page).getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Discard" }).click();
  await expect(bar(page)).toHaveCount(0);
  await expect(widget(page, "timeline")).toHaveCount(1);
  expect(await page.evaluate(() => localStorage.getItem("ppos.layout.draft.v1"))).toBeNull();
  await page.reload();
  await page.locator(".lw-grid").waitFor();
  await expect(widget(page, "timeline")).toHaveCount(1);
  expect((await page.request.get("/api/settings").then((r) => r.json())).layouts).toEqual({});
});

test("a reload in edit mode brings the draft back; leaving asks what to do", async ({ page }) => {
  await today(page);
  await edit(page);
  await page.getByRole("button", { name: "Hide Meetings" }).click();
  await page.reload();
  await expect(bar(page)).toBeVisible();
  await expect(widget(page, "meetings")).toHaveCount(0);
  // go elsewhere with changes: Save / Discard / Keep editing
  await page.evaluate(() => (window.location.hash = "#/week"));
  const dlg = page.getByRole("dialog", { name: "Unsaved layout changes" });
  await expect(dlg).toBeVisible();
  await dlg.getByRole("button", { name: "Keep editing" }).click();
  await expect(bar(page)).toBeVisible();
  await expect(page).toHaveURL(/#\/today/);
  await page.evaluate(() => (window.location.hash = "#/week"));
  await page.getByRole("dialog", { name: "Unsaved layout changes" }).getByRole("button", { name: "Discard" }).click();
  await expect(page).toHaveURL(/#\/week/);
  await expect(bar(page)).toHaveCount(0);
  await page.goto("/#/today");
  await expect(widget(page, "meetings")).toHaveCount(1);
});

test("saving a standard layout makes your own copy; Save as new keeps both", async ({ page }) => {
  await today(page);
  await edit(page);
  await page.getByRole("button", { name: "Hide Day timeline" }).click();
  await bar(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(bar(page)).toHaveCount(0);
  await expect(widget(page, "timeline")).toHaveCount(0);
  await page.goto("/#/settings/layouts");
  await expect(page.locator(".lay-card")).toHaveCount(4);
  await expect(page.locator('.lay-card[data-active="true"]')).toContainText("Balanced (mine)");
  // now edit that one and save it under a new name
  await page.locator('.lay-card[data-active="true"]').getByRole("button", { name: "Edit" }).click();
  await expect(bar(page)).toBeVisible();
  await expect(bar(page).getByLabel("Layout name")).toHaveValue("Balanced (mine)");
  await page.getByRole("button", { name: "Hide Meetings" }).click();
  await bar(page).getByRole("button", { name: "Save as new…" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Quiet");
  await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  await expect(bar(page)).toHaveCount(0);
  await page.goto("/#/settings/layouts");
  await expect(page.locator('.lay-card[data-active="true"]')).toContainText("Quiet");
  await expect(page.locator(".lay-card")).toHaveCount(5);
  // "Balanced (mine)" kept its meetings
  await page.locator('.lay-card:has-text("Balanced (mine)")').getByRole("button", { name: "Use" }).click();
  await page.goto("/#/today");
  await expect(widget(page, "meetings")).toHaveCount(1);
  await expect(widget(page, "timeline")).toHaveCount(0);
});

test("changing a standard layout from Settings makes an own copy with Undo", async ({ page }) => {
  await page.goto("/#/settings/sidebar");
  const adv = page.locator("section[data-advanced]").getByRole("button", { name: "Advanced" });
  await adv.waitFor({ timeout: 3000 }).catch(() => undefined);
  if ((await adv.count()) && (await adv.getAttribute("aria-expanded")) === "false") await adv.click();
  await page.getByRole("switch", { name: "Show People in the sidebar" }).first().click();
  const t = page.locator("[data-sonner-toast]").filter({ hasText: "Balanced (mine)" });
  await expect(t).toBeVisible();
  await expect(nav(page).getByRole("link", { name: "People" })).toHaveCount(0);
  await t.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(nav(page).getByRole("link", { name: "People" })).toHaveCount(1);
  await page.goto("/#/settings/layouts");
  await expect(page.locator('.lay-card[data-active="true"]')).toContainText("Balanced");
  await expect(page.locator(".lay-card")).toHaveCount(3);
});

test("switching layouts from the command menu, and a reload shows the right one without flicker", async ({ page }) => {
  await today(page);
  await page.keyboard.press("Control+k");
  await page.getByPlaceholder(/search|type/i).first().fill("layout focus");
  await page.getByRole("option", { name: /Layout: Focus/ }).click();
  await expect(widget(page, "timeline")).toHaveCount(0);
  await expect(nav(page).getByRole("link", { name: "People" })).toHaveCount(0);
  await expect(page.getByRole("complementary", { name: /Gadgets/ })).toHaveCount(0);
  // from now on the People link must never be in the DOM, not even for a frame
  await page.addInitScript(() => {
    const w = window as unknown as { __seen: string };
    w.__seen = "";
    new MutationObserver(() => {
      if (document.querySelector('a.nav-item[href="#/people"]')) w.__seen += "people ";
      if (document.querySelector('.shell:not([data-dock="hidden"])')) w.__seen += "dock ";
      if (document.querySelector('.lw[data-widget="timeline"]')) w.__seen += "timeline ";
    }).observe(document, { childList: true, subtree: true });
  });
  await page.reload();
  await page.locator(".lw-grid").waitFor();
  await page.waitForLoadState("networkidle");
  expect(await page.evaluate(() => (window as unknown as { __seen: string }).__seen)).toBe("");
  expect(Object.keys(await boxes(page))).not.toContain("timeline");
});

test("the layout can follow the screen size", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/#/settings/layouts");
  await expect(page.getByText("Desktop", { exact: false }).first()).toBeVisible(); // the three size rules have visible labels
  await page.getByLabel(/Desktop \(1600/).selectOption({ label: "Focus" });
  await page.goto("/#/today");
  await expect(widget(page, "timeline")).toHaveCount(0);
  await page.setViewportSize({ width: 1500, height: 1000 });
  await expect(widget(page, "timeline")).toHaveCount(1);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await expect(widget(page, "timeline")).toHaveCount(0);
});

test("rename, duplicate, delete with Undo, workspace default, export and import", async ({ page }) => {
  await page.goto("/#/settings/layouts");
  const card = (n: string) => page.locator(".lay-card", { hasText: n });
  await pick(card("Wide"), "Duplicate");
  await expect(page.locator(".lay-card")).toHaveCount(4);
  await pick(card("Wide (copy)"), "Rename");
  await page.getByLabel("New name for Wide (copy)").fill("Monitor");
  await page.getByRole("button", { name: "Save the name" }).click();
  await expect(card("Monitor")).toBeVisible();
  await expect(card("Monitor").getByRole("button", { name: /^More actions/ })).toBeVisible();
  await card("Balanced").getByRole("button", { name: /^More actions/ }).click();
  await expect(page.getByRole("menuitem", { name: "Delete" })).toHaveCount(0); // standard ones stay
  await expect(page.getByRole("menuitem", { name: "Duplicate" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(card("Balanced").getByRole("button", { name: /^More actions/ })).toBeFocused();

  const [dl] = await Promise.all([page.waitForEvent("download"), pick(card("Monitor"), "Export")]);
  const text = readFileSync((await dl.path())!, "utf8");
  expect(JSON.parse(text)).toMatchObject({ format: "ppos-layout", layout: { name: "Monitor" } });

  await pick(card("Monitor"), "Delete");
  await page.getByRole("dialog").getByRole("button", { name: "Delete layout" }).click();
  await expect(card("Monitor")).toHaveCount(0);
  await page.locator("[data-sonner-toast]").getByRole("button", { name: "Undo", exact: true }).click();
  await expect(card("Monitor")).toBeVisible();

  // import the file back (a name clash is told apart); a wrong file is refused
  const file = join(process.env.TMPDIR ?? "/tmp", `ppos-layout-e2e-${Date.now()}.json`);
  writeFileSync(file, text);
  await page.getByLabel("Choose a layout file to import").setInputFiles(file);
  await expect(card("Monitor (2)")).toBeVisible();
  writeFileSync(file, "{}");
  await page.getByLabel("Choose a layout file to import").setInputFiles(file);
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "not a layout file" })).toBeVisible();

  await pick(card("Focus"), "Make default");
  await expect(card("Focus")).toContainText("Workspace default");
  await expect.poll(async () => (await (await page.request.get("/api/settings")).json()).layouts?.defaultId).toBe("focus");
});

test("a card shows Use and Edit; the rest is in the menu, which works by keyboard", async ({ page }) => {
  await page.goto("/#/settings/layouts");
  const wide = page.locator('.lay-card[data-layout="wide"]');
  await expect(wide.getByRole("group", { name: "Wide actions" }).getByRole("button")).toHaveCount(3); // Use, Edit, More (the shortcut has its own line)
  await expect(wide.getByRole("button", { name: "Use" })).toBeVisible();
  await expect(wide.getByRole("button", { name: "Edit" })).toBeVisible();
  await wide.getByRole("button", { name: /^More actions/ }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitem", { name: "Duplicate" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menuitem", { name: "Export" })).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await expect(page.locator(".lay-card")).toHaveCount(4);
});

test("Scratchpad is in every standard layout and in an older own layout, and can be hidden and moved", async ({ page }) => {
  // an own layout saved before the Scratchpad existed: its tab list does not know it
  await page.addInitScript(() => {
    if (sessionStorage.getItem("old")) return;
    sessionStorage.setItem("old", "1");
    const l = { schema: 1, id: "old1", name: "Old", base: "balanced", rev: 1, sidebar: { mode: "always", order: ["board", "today"], hidden: ["people"] }, rightPanel: { mode: "shown", widgets: [], collapsed: {} }, pages: {}, week: {} };
    localStorage.setItem("ppos.layouts.v1", JSON.stringify({ doc: { schema: 1, own: [l], defaultId: null }, base: { schema: 1, own: [], defaultId: null }, problem: null }));
    localStorage.setItem("ppos.layout.active.v1", "old1");
  });
  await today(page);
  await expect(nav(page).getByRole("link", { name: "Scratchpad" })).toBeVisible();
  for (const id of ["balanced", "focus", "wide"]) {
    await page.goto("/#/settings/layouts");
    await page.locator(`.lay-card[data-layout="${id}"]`).getByRole("button", { name: "Use" }).click();
    await expect(nav(page).getByRole("link", { name: "Scratchpad" })).toBeVisible();
  }
  // hide it and move it in edit mode, then its panel still opens above edit mode
  await page.goto("/#/settings/layouts");
  await page.locator('.lay-card[data-layout="balanced"]').getByRole("button", { name: "Use" }).click().catch(() => undefined);
  await today(page);
  await page.keyboard.press("Control+Backquote");
  await expect(page.getByRole("complementary", { name: "Scratchpad" })).toBeVisible();
  await edit(page);
  await nav(page).locator(".nav-edit", { hasText: "Scratchpad" }).hover();
  await nav(page).getByRole("button", { name: "Move Scratchpad up" }).click();
  const names = await tabNames(page);
  expect(names.indexOf("Scratchpad")).toBe(names.indexOf("Mandala") - 1);
  // its panel (opened before, since shortcuts are paused while editing) stays above edit mode
  const panel = page.getByRole("complementary", { name: "Scratchpad" });
  await expect(panel).toBeVisible();
  const pb = (await panel.boundingBox())!;
  expect(await page.evaluate(([x, y]) => !!document.elementFromPoint(x!, y!)?.closest(".scratch-panel"), [pb.x + pb.width / 2, pb.y + 40])).toBe(true);
  await page.keyboard.press("Control+Backquote");
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "Shortcuts are paused" })).toBeVisible();
  await panel.getByRole("textbox").first().press("Escape"); // it covers the top right corner, where Save is
  await expect(panel).toHaveCount(0);
  await nav(page).getByRole("switch", { name: "Show Scratchpad in the sidebar" }).click();
  await bar(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(nav(page).getByRole("link", { name: "Scratchpad" })).toHaveCount(0);
});

test("sidebar tabs and gadgets can be dragged into a new order; the arrows stay for the keyboard", async ({ page }) => {
  await today(page);
  await edit(page);
  const before = await tabNames(page);
  const from = nav(page).locator(".nav-edit", { hasText: "Backlog" }).first();
  const to = nav(page).locator(".nav-edit", { hasText: "Task board" }).first();
  const f = (await from.boundingBox())!;
  const t = (await to.boundingBox())!;
  await page.mouse.move(f.x + 60, f.y + f.height / 2);
  await page.mouse.down();
  await page.mouse.move(f.x + 60, f.y + f.height / 2 - 10, { steps: 3 });
  await page.mouse.move(t.x + 60, t.y + 4, { steps: 12 });
  await page.mouse.up();
  await expect.poll(async () => (await tabNames(page)).indexOf("Backlog")).toBeLessThan(before.indexOf("Backlog"));
  // the arrows are hidden until hover or focus, but a keyboard user reaches them
  await nav(page).getByRole("button", { name: "Move Backlog down" }).focus();
  await expect(nav(page).getByRole("button", { name: "Move Backlog down" })).toBeVisible();
  await page.keyboard.press("Enter");
  // gadgets
  const rail = page.getByRole("complementary", { name: "Gadgets (editing)" });
  const items = rail.locator(".rail-edit-item:not(.off)");
  const first = await items.first().innerText();
  const a = (await items.nth(0).boundingBox())!;
  const b = (await items.nth(2).boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2 + 12, { steps: 3 });
  await page.mouse.move(b.x + b.width / 2, b.y + b.height - 4, { steps: 12 });
  await page.mouse.up();
  await expect.poll(async () => (await items.first().innerText()) !== first).toBe(true);
  await rail.getByRole("button", { name: /^Move .* up$/ }).nth(1).focus();
  await expect(rail.getByRole("button", { name: /^Move .* up$/ }).nth(1)).toBeVisible();
});

test("the Meetings widget stays readable when it is narrow", async ({ page, request }) => {
  await meetingToday(request);
  await page.addInitScript(() => {
    if (sessionStorage.getItem("narrow")) return;
    sessionStorage.setItem("narrow", "1");
    const w = (id: string, x: number, y: number, ww: number) => ({ id, x, y, w: ww, h: 20, hidden: false, fit: true });
    const l = { schema: 1, id: "nar", name: "Narrow", base: "balanced", rev: 1, sidebar: { mode: "always", order: [], hidden: [] }, rightPanel: { mode: "shown", widgets: [], collapsed: {} }, pages: { today: { widgets: [w("hero", 0, 0, 12), w("meetings", 0, 12, 3), w("board", 3, 12, 9)] } }, week: {} };
    localStorage.setItem("ppos.layouts.v1", JSON.stringify({ doc: { schema: 1, own: [l], defaultId: null }, base: { schema: 1, own: [], defaultId: null }, problem: null }));
    localStorage.setItem("ppos.layout.active.v1", "nar");
  });
  await today(page, 1920, 1080);
  const m = widget(page, "meetings");
  await expect(m.locator(".meeting-row").first()).toBeVisible();
  // the title is whole (not cut with an ellipsis), the buttons sit on their own row below it, and nothing overflows the widget
  const r = await m.locator(".meeting-row").first().evaluate((row) => {
    const t = row.querySelector(".m-title span")!;
    const a = row.querySelector(".m-actions")!.getBoundingClientRect();
    const main = row.querySelector(".m-main")!.getBoundingClientRect();
    const box = row.getBoundingClientRect();
    return { clipped: t.scrollWidth > t.clientWidth + 1, below: a.top >= main.bottom - 1, inside: a.right <= box.right + 1 };
  });
  expect(r).toEqual({ clipped: false, below: true, inside: true });
  // in edit mode the toolbar is over the frame's edge, not inside it: the widget keeps its height
  const h0 = (await m.boundingBox())!.height;
  await edit(page);
  expect(Math.abs((await widget(page, "meetings").boundingBox())!.height - h0)).toBeLessThan(2);
  await expect(bar(page).getByText(/Page area [\d,]+ px/)).toBeVisible();
});

test("New layout from an existing one, and the settings export carries layouts", async ({ page }) => {
  await page.goto("/#/settings/layouts");
  await page.getByLabel("Start from layout").selectOption({ label: "Focus" });
  await page.getByLabel("Name of the new layout").fill("Calm start");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator('.lay-card[data-active="true"]')).toContainText("Calm start");
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Export…" }).click()]);
  const data = JSON.parse(readFileSync((await dl.path())!, "utf8"));
  expect(data.prefs.layouts.own.map((l: { name: string }) => l.name)).toEqual(["Calm start"]);
  expect(data.prefs.nav.hidden.length).toBeGreaterThan(5); // the layout in force, not the old key
});

test("keyboard only: enter edit mode from the command menu, move, resize, hide", async ({ page }) => {
  await today(page);
  await page.keyboard.press("Control+k");
  await page.keyboard.type("edit layout");
  await page.keyboard.press("Enter"); // at once, as a fast typist does: the command menu must already have it selected
  await expect(bar(page)).toBeVisible();
  // the bar takes the focus once it is up; only then is it safe to move the focus to a widget
  await expect(bar(page).getByRole("button", { name: "Save", exact: true })).toBeFocused();
  const tray = widget(page, "tray");
  await tray.focus();
  const live = page.locator(".lw-grid [role=status]");
  const w0 = (await tray.boundingBox())!.width;
  await page.keyboard.press("Shift+ArrowRight");
  await expect(live).toContainText("Backlog tray is now 4 columns wide");
  expect((await tray.boundingBox())!.width).toBeGreaterThan(w0);
  await page.keyboard.press("Shift+ArrowLeft");
  await page.keyboard.press("Shift+ArrowLeft"); // the tray is never narrower than 3 columns
  await expect(live).toContainText("Backlog tray is now 3 columns wide");
  const board = widget(page, "board");
  await board.focus();
  const x0 = (await board.boundingBox())!.x;
  await page.keyboard.press("ArrowLeft");
  await expect(live).toContainText("Day board moved to column 3");
  expect((await board.boundingBox())!.x).toBeLessThan(x0);
  const act = widget(page, "actions");
  await act.focus();
  await page.keyboard.press("Delete");
  await expect(live).toContainText("Day actions hidden");
  await expect(widget(page, "actions")).toHaveCount(0);
  await bar(page).getByRole("button", { name: "Save", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(bar(page)).toHaveCount(0);
  await expect(widget(page, "actions")).toHaveCount(0);
});

test("ArrowDown and ArrowUp trade places with the widget below or above; focus order follows reading order", async ({ page }) => {
  await today(page);
  await edit(page);
  const live = page.locator(".lw-grid [role=status]");
  const order = async () => page.locator(".lw-grid > .lw").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.widget));
  expect((await order()).slice(0, 3)).toEqual(["hero", "meetings", "timeline"]);
  await widget(page, "meetings").focus();
  await page.keyboard.press("ArrowDown");
  await expect(live).toContainText("Meetings moved below Day timeline");
  // the widgets slide to their places: wait until they are there
  await expect.poll(async () => { const b = await boxes(page); return b.meetings!.y - b.timeline!.y; }).toBeGreaterThan(0);
  expect((await order()).slice(0, 3)).toEqual(["hero", "timeline", "meetings"]); // the DOM follows what is seen
  await page.keyboard.press("ArrowUp");
  await expect(live).toContainText("Meetings moved above Day timeline");
  expect((await order()).slice(0, 3)).toEqual(["hero", "meetings", "timeline"]);
  await widget(page, "hero").focus();
  await page.keyboard.press("ArrowUp");
  await expect(live).toContainText("already the highest");
});

test("edit mode keys: Ctrl+Z / Ctrl+Shift+Z, Esc asks first, other shortcuts are paused with a reason", async ({ page }) => {
  await today(page);
  await edit(page);
  await widget(page, "actions").focus();
  await page.keyboard.press("Delete");
  await expect(widget(page, "actions")).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expect(widget(page, "actions")).toHaveCount(1);
  await page.keyboard.press("Control+Shift+z");
  await expect(widget(page, "actions")).toHaveCount(0);
  // a letter that would open Quick capture does nothing, and says why
  await widget(page, "hero").focus();
  await page.keyboard.press("c");
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "Shortcuts are paused" })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // Esc with changes asks; Keep editing stays, Esc again then Discard leaves
  await page.keyboard.press("Escape");
  const dlg = page.getByRole("dialog", { name: "Unsaved layout changes" });
  await expect(dlg).toBeVisible();
  await dlg.getByRole("button", { name: "Keep editing" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(bar(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("dialog", { name: "Unsaved layout changes" }).getByRole("button", { name: "Discard" }).click();
  await expect(bar(page)).toHaveCount(0);
  await expect(widget(page, "actions")).toHaveCount(1);
  // without changes Esc leaves at once
  await edit(page);
  await page.keyboard.press("Escape");
  await expect(bar(page)).toHaveCount(0);
});

test("at laptop widths the gadget list is a drawer that never covers the toolbar or handles", async ({ page }) => {
  await today(page, 1280, 800);
  await edit(page);
  await expect(page.getByRole("complementary", { name: "Gadgets (editing)" })).toHaveCount(0);
  await expect(bar(page).getByRole("button", { name: "Save as new…" })).toBeVisible();
  // the toolbar's buttons are the topmost thing at their own centre
  for (const name of ["Undo", "Redo", "Reset", "Save as new…", "Cancel"]) {
    const btn = bar(page).getByRole("button", { name });
    const c = (await btn.boundingBox())!;
    expect(await btn.evaluate((el, [x, y]) => el.contains(document.elementFromPoint(x!, y!)), [c.x + c.width / 2, c.y + c.height / 2])).toBe(true);
  }
  await page.getByRole("button", { name: "Edit gadgets" }).click();
  const rail = page.getByRole("complementary", { name: "Gadgets (editing)" });
  await expect(rail).toBeVisible();
  await rail.getByRole("button", { name: "Close the gadget list" }).click();
  await expect(rail).toHaveCount(0);
  // 12 columns to edit in, even though the page itself would use 6 here
  expect(await page.locator(".lw-grid").getAttribute("data-cols")).toBe("12");
});

test("at 1441 px the page can still be edited, and the bar says the page uses fewer columns", async ({ page }) => {
  await today(page, 1441, 900);
  await edit(page);
  expect(await page.locator(".lw-grid").getAttribute("data-cols")).toBe("12");
  expect(await page.locator(".lw-grid").getAttribute("data-real-cols")).toBe("6");
  await expect(bar(page).getByText(/fewer columns/)).toBeVisible();
  await widget(page, "tray").focus();
  await page.keyboard.press("Shift+ArrowRight");
  await expect(page.locator(".lw-grid [role=status]")).toContainText("columns wide");
});

test("a fixed-height widget fills its frame and scrolls inside when it is made shorter", async ({ page }) => {
  await today(page);
  await edit(page);
  await page.getByRole("button", { name: "Backlog tray: switch to a fixed height" }).click();
  const tray = widget(page, "tray");
  await tray.focus();
  for (let i = 0; i < 6; i++) await page.keyboard.press("Shift+ArrowDown");
  const fill = async () => tray.evaluate((el) => ({ frame: (el.querySelector(".lw-body") as HTMLElement).clientHeight, inner: (el.querySelector(".lw-inner") as HTMLElement).clientHeight, scrolls: [...el.querySelectorAll(".lw-inner > .tray, .tray-panel")].some((c) => c.scrollHeight > c.clientHeight + 1) }));
  const tall = await fill();
  expect(Math.abs(tall.frame - tall.inner)).toBeLessThan(2); // the card fills the frame
  for (let i = 0; i < 40; i++) await page.keyboard.press("Shift+ArrowUp");
  const short = await fill();
  expect(short.scrolls).toBe(true);
  expect(Math.abs(short.frame - short.inner)).toBeLessThan(2); // and it scrolls inside, nothing is cut off
});

test("Today and Settings can never be hidden; sidebar tabs are edited in the same mode", async ({ page }) => {
  await today(page);
  await edit(page);
  await expect(nav(page).getByRole("switch", { name: "Show Today in the sidebar" })).toBeDisabled();
  await nav(page).getByRole("switch", { name: "Show People in the sidebar" }).click();
  await nav(page).locator(".nav-edit", { hasText: "Week" }).hover();
  await nav(page).getByRole("button", { name: "Move Week up" }).click();
  await bar(page).getByRole("button", { name: "Save", exact: true }).click();
  const names = await navNames(page);
  expect(names).not.toContain("People");
  expect(names.indexOf("Week")).toBeLessThan(names.indexOf("Task board"));
  await expect(nav(page).getByRole("link", { name: "Settings" })).toBeVisible();
  await expect(nav(page).getByRole("link", { name: "Today" })).toBeVisible();
});

test("right panel gadgets are edited in the same mode", async ({ page }) => {
  await today(page);
  await edit(page);
  const rail = page.getByRole("complementary", { name: "Gadgets (editing)" });
  await rail.getByRole("button", { name: "Hide Calendar" }).click();
  await rail.getByRole("button", { name: "Add Habits back to the panel" }).click();
  await bar(page).getByRole("button", { name: "Save", exact: true }).click();
  const dock = page.getByRole("complementary", { name: "Gadgets" });
  await expect(dock.locator('[data-gadget="calendar"]')).toHaveCount(0);
  await expect(dock.locator('[data-gadget="habits"]')).toHaveCount(1);
});

test("two windows: saving a layout that changed elsewhere asks first", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, serviceWorkers: "block" });
  const a = await ctx.newPage();
  await a.goto("/#/settings/layouts");
  await pick(a.locator(".lay-card").first(), "Duplicate");
  await a.locator('.lay-card:has-text("Balanced (copy)")').getByRole("button", { name: "Use" }).click();
  await today(a);
  await edit(a);
  await a.getByRole("button", { name: "Hide Meetings" }).click();
  // another window saves the same layout meanwhile
  await expect.poll(async () => (await (await a.request.get("/api/settings")).json()).layouts?.own?.length).toBe(1);
  const ctx2 = await browser.newContext({ viewport: { width: 1920, height: 1080 }, serviceWorkers: "block" });
  const b = await ctx2.newPage();
  await b.goto("/#/settings/layouts");
  await b.locator('.lay-card:has-text("Balanced (copy)")').getByRole("button", { name: "Use" }).click();
  await today(b);
  await edit(b);
  await b.getByRole("button", { name: "Hide Day timeline" }).click();
  await bar(b).getByRole("button", { name: "Save", exact: true }).click();
  await expect(bar(b)).toHaveCount(0);
  await expect.poll(async () => (await (await a.request.get("/api/settings")).json()).layouts?.own?.[0]?.rev).toBeGreaterThan(1);
  await bar(a).getByRole("button", { name: "Save", exact: true }).click();
  const dlg = a.getByRole("dialog", { name: "Layout changed elsewhere" });
  await expect(dlg).toBeVisible();
  await dlg.getByRole("button", { name: "Save as new" }).click();
  await expect(bar(a)).toHaveCount(0);
  await a.goto("/#/settings/layouts");
  await expect(a.locator(".lay-card")).toHaveCount(5); // nothing lost: theirs, mine and the copy
  await ctx.close();
  await ctx2.close();
});

for (const w of [390, 1280, 1920, 3840]) {
  test(`Today at ${w} px: no sideways scroll, widgets in order`, async ({ page }) => {
    await today(page, w, w === 390 ? 844 : 1080);
    const scroll = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, main: document.getElementById("main")!.scrollWidth - document.getElementById("main")!.clientWidth }));
    expect(scroll.sw).toBeLessThanOrEqual(scroll.cw);
    expect(scroll.main).toBeLessThanOrEqual(1);
    const b = await boxes(page);
    if (w === 390) {
      const xs = new Set(Object.values(b).map((r) => r.x));
      expect(xs.size).toBe(1); // one column
      expect(b.hero!.y).toBeLessThan(b.board!.y);
      expect(b.tray!.y).toBeGreaterThan(b.hero!.y);
    } else {
      expect(b.tray!.x).toBeLessThan(b.board!.x); // side by side
      expect(Math.abs(b.tray!.y - b.board!.y)).toBeLessThan(4);
    }
    for (const r of Object.values(b)) expect(r.x + r.w).toBeLessThanOrEqual(w + 1);
  });
}

test("at 390 px the edit bar is short and does not talk about a sidebar", async ({ page }) => {
  await today(page, 390, 844);
  await page.goto("/#/settings/layouts");
  await page.locator(".lay-card").first().waitFor();
  await page.locator(".lay-card").first().getByRole("button", { name: "Edit" }).click();
  await expect(bar(page)).toBeVisible();
  expect((await bar(page).boundingBox())!.height).toBeLessThan(130);
  await expect(bar(page).getByText(/sidebar/i)).toBeHidden();
  await expect(bar(page).getByRole("button", { name: "Save", exact: true })).toBeVisible();
  const sw = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(sw).toBeLessThanOrEqual(0);
});

test("the layouts screen and edit mode in the dark theme", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("ppos.appearance", JSON.stringify({ theme: "dark" })));
  await page.goto("/#/settings/layouts");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.locator(".lay-card").first()).toBeVisible();
  await today(page);
  await edit(page);
  await expect(widget(page, "board")).toBeVisible();
});

test("screenshots", async ({ page }) => {
  test.skip(!SHOTS, "set LAYOUT_SHOTS to a folder to save screenshots");
  test.setTimeout(240_000);
  mkdirSync(SHOTS!, { recursive: true });
  for (const theme of ["light", "dark"] as const) {
    for (const w of [1920, 3840]) {
      const h = w === 3840 ? 2160 : 1080;
      await page.addInitScript((t) => localStorage.setItem("ppos.appearance", JSON.stringify({ theme: t })), theme);
      await page.reload(); // an init script only runs on a load: without this the first page of the loop keeps the old theme
      for (const id of ["balanced", "focus", "wide"]) {
        await page.setViewportSize({ width: w, height: h });
        await page.goto("/#/settings/layouts");
        await page.locator(".lay-card").first().waitFor();
        const use = page.locator(`.lay-card[data-layout="${id}"]`).getByRole("button", { name: "Use" });
        if (await use.count()) await use.click();
        await page.goto("/#/today");
        await page.locator(".lw-grid").waitFor();
        await page.waitForLoadState("networkidle");
        await page.waitForTimeout(500);
        await page.screenshot({ path: join(SHOTS!, `${id}-${theme}-${w}.png`) });
      }
      await page.goto("/#/today");
      await page.locator(".lw-grid").waitFor();
      await edit(page);
      await page.waitForTimeout(500);
      await page.screenshot({ path: join(SHOTS!, `edit-${theme}-${w}.png`) });
      await bar(page).getByRole("button", { name: "Cancel" }).click();
      await page.goto("/#/settings/layouts");
      await page.locator(".lay-card").first().waitFor();
      await page.waitForTimeout(300);
      await page.screenshot({ path: join(SHOTS!, `settings-layouts-${theme}-${w}.png`) });
    }
  }
});

test("a widget keeps the keyboard focus while it changes its place in the reading order", async ({ page }) => {
  await today(page);
  await edit(page);
  for (const id of ["hero", "meetings", "timeline", "tray", "board"]) {
    const w = widget(page, id);
    await w.focus();
    for (const key of ["ArrowDown", "ArrowDown", "ArrowUp", "ArrowUp"]) {
      await page.keyboard.press(key);
      await expect(w).toBeFocused();
    }
  }
});

// Watched on every frame, also while the page is still settling: a card must never cross its column's title.
for (const id of ["balanced", "focus", "wide"]) {
  test(`no card overlaps its column title in the ${id} layout, from laptop to 4K`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.addInitScript((layout) => {
      localStorage.setItem("ppos.layout.active.v1", layout);
      const seen = { worst: 0 };
      (window as unknown as { seen: typeof seen }).seen = seen;
      const tick = () => {
        for (const column of document.querySelectorAll(".column")) {
          const head = column.querySelector(".column-head")?.getBoundingClientRect();
          for (const card of column.querySelectorAll(".task-card")) {
            if (head) seen.worst = Math.max(seen.worst, head.bottom - card.getBoundingClientRect().top);
          }
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }, id);
    for (const [w, h] of [[1366, 768], [1920, 1080], [2560, 1440], [3840, 2160]] as const) {
      await page.setViewportSize({ width: w, height: h });
      await page.goto("/#/today");
      await page.reload(); // a fresh load each time: the widgets above the board grow as their data arrives
      await page.locator(".column .task-card").first().waitFor();
      await page.waitForLoadState("networkidle");
      await page.waitForTimeout(600);
      expect(await page.evaluate(() => (window as unknown as { seen: { worst: number } }).seen.worst), `${w} px`).toBeLessThanOrEqual(0.5);
    }
  });
}

// A widget made shorter than its content: the card is as high as the frame and scrolls inside itself.
test("a shortened widget keeps its card border, and the Day board keeps its column titles while a column scrolls", async ({ page }) => {
  await today(page);
  await edit(page);
  for (const id of ["meetings", "timeline", "tray", "board"]) {
    await widget(page, id).focus();
    for (let i = 0; i < 20; i++) await page.keyboard.press("Shift+ArrowUp");
  }
  await bar(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(bar(page)).toHaveCount(0);
  await expect(widget(page, "board").locator(".task-card").first()).toBeVisible();
  for (const [w, h] of [[1366, 768], [1920, 1080], [3840, 2160]] as const) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(300);
    for (const [id, sel] of [["meetings", ".lw-inner > .card"], ["timeline", ".lw-inner > .card"], ["tray", ".lw-inner > .tray"], ["board", ".lw-inner > .board"]] as const) {
      const over = await widget(page, id).evaluate((frame, s) => frame.querySelector(s)!.getBoundingClientRect().bottom - frame.getBoundingClientRect().bottom, sel);
      expect(over, `${id} at ${w}`).toBeLessThanOrEqual(1);
    }
    for (const column of await widget(page, "board").locator(".column").all()) {
      await column.evaluate((c) => (c.scrollTop = c.scrollHeight));
      const gap = await column.evaluate((c) => c.querySelector(".column-head")!.getBoundingClientRect().top - c.getBoundingClientRect().top);
      expect(gap, `column title at ${w}`).toBeGreaterThanOrEqual(0);
      expect(gap).toBeLessThan(20);
    }
  }
  if (SHOTS) {
    for (const [w, h] of [[1366, 768], [1920, 1080], [3840, 2160]] as const) {
      await page.setViewportSize({ width: w, height: h });
      await page.reload();
      await page.locator(".task-card").first().waitFor();
      await page.waitForTimeout(600);
      await page.screenshot({ path: join(SHOTS, `shortened-${w}.png`) });
    }
  }
});

test("Esc during a drag cancels the drag only; Cancel with changes asks; hiding by keyboard moves on to the next widget", async ({ page }) => {
  await today(page);
  await edit(page);
  // its place on the page, not in the window: near the lower edge a drag also scrolls the page, and it stays scrolled
  const place = () => widget(page, "timeline").evaluate((el) => el.getBoundingClientRect().y + document.getElementById("main")!.scrollTop);
  const before = await place();
  const grip = (await widget(page, "timeline").locator(".lw-grip").boundingBox())!;
  await page.mouse.move(grip.x + 5, grip.y + 5);
  await page.mouse.down();
  await page.mouse.move(grip.x + 5, grip.y + 300, { steps: 8 });
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(bar(page)).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect.poll(place).toBeCloseTo(before, 1);
  // each toolbar sits above its frame, clear of the frame above
  const boxOf = async (s: string) => (await page.locator(s).boundingBox())!;
  for (const id of ["meetings", "timeline"]) {
    const bar_ = await boxOf(`.lw[data-widget="${id}"] .lw-bar`);
    expect(bar_.y + bar_.height).toBeLessThanOrEqual((await boxOf(`.lw[data-widget="${id}"] .lw-body`)).y);
  }
  const above = await boxOf('.lw[data-widget="meetings"]');
  expect((await boxOf('.lw[data-widget="timeline"] .lw-bar')).y).toBeGreaterThanOrEqual(above.y + above.height);
  // the bottom handle is not under the next widget's title bar
  const handle = (await widget(page, "meetings").locator(".lw-rs-s").boundingBox())!;
  expect(await page.evaluate(([x, y]) => !!document.elementFromPoint(x!, y!)?.closest(".lw-rs-s"), [handle.x + 40, handle.y + handle.height - 3])).toBe(true);

  await widget(page, "meetings").focus();
  await page.keyboard.press("Delete");
  await expect(widget(page, "timeline")).toBeFocused();
  await bar(page).getByRole("button", { name: "Cancel" }).click();
  const ask = page.getByRole("dialog", { name: "Unsaved layout changes" });
  await ask.getByRole("button", { name: "Keep editing" }).click();
  await expect(bar(page)).toBeVisible();
  await bar(page).getByRole("button", { name: "Cancel" }).click();
  await ask.getByRole("button", { name: "Discard" }).click();
  await expect(bar(page)).toHaveCount(0);
});

test("a save the server refuses says one thing", async ({ page }) => {
  await page.route("**/api/settings", (route) =>
    route.request().method() === "PATCH" && route.request().postData()?.includes('"layouts"') ? route.fulfill({ status: 422, json: { detail: "too large" } }) : route.continue(),
  );
  await today(page);
  await edit(page);
  await widget(page, "meetings").focus();
  await page.keyboard.press("Delete");
  await bar(page).getByRole("button", { name: "Save", exact: true }).click();
  const toasts = page.locator("[data-sonner-toast]");
  await expect(toasts.filter({ hasText: "could not be saved" })).toHaveCount(1);
  await expect(toasts.filter({ hasText: "Saved as your own layout" })).toHaveCount(0);
});

test("in a narrow Meetings widget the edit button does not sit on a row of its own", async ({ page, request }) => {
  await meetingToday(request);
  await today(page, 390, 844);
  const row = page.locator(".meeting-row").first();
  const pencil = (await row.getByRole("button", { name: /^Edit / }).boundingBox())!;
  const attend = (await row.locator(".segmented").boundingBox())!;
  expect(pencil.y + pencil.height).toBeLessThanOrEqual(attend.y);
});

/** Type in the command menu and press Enter at once, as a fast typist does. */
async function enter(page: Page, text: string) {
  await page.keyboard.press("Control+k");
  await expect(page.locator("[cmdk-input]")).toBeFocused();
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "Command menu" })).toHaveCount(0);
}

test("command menu: a typed page name opens the page, and only 'lock' offers Lock now", async ({ page }) => {
  await today(page);
  // back to Today inside the app, waiting for its widgets: no new page load per word
  const home = async () => {
    await page.evaluate(() => (location.hash = "#/today"));
    await expect(widget(page, "board")).toBeVisible();
  };
  for (const [text, hash] of [["notes", "notes"], ["board", "boards"], ["week", "week"]] as const) {
    await home();
    await enter(page, text);
    await expect(page).toHaveURL(new RegExp(`#/${hash}`));
    // the page is there, not only its address: leaving while it still loads can be overtaken by it
    await expect(page.locator(".lw-grid")).toHaveCount(0);
    await expect(page.locator("#main h1").first()).toBeVisible();
  }
  await home();
  await page.keyboard.press("Control+k");
  for (const text of ["notes", "board", "password"]) {
    await page.locator("[cmdk-input]").fill(text);
    await expect(page.getByRole("option", { name: "Lock now" })).toHaveCount(0);
  }
  await page.locator("[cmdk-input]").fill("lock");
  // the exact command is the first row, above anything the search finds
  await expect(page.locator("[cmdk-item]").first()).toHaveText(/Lock now/);
  await expect(page.locator('[cmdk-item][aria-selected="true"]')).toHaveText(/Lock now/);
});

test("command menu: several quick Enters act once, and text typed after an early Enter does not run", async ({ page, request }) => {
  const count = async (title: string) => {
    const body = await (await request.get("/api/notes")).json();
    return (Array.isArray(body) ? body : body.items).filter((n: { title: string }) => n.title === title).length;
  };
  await today(page);
  const title = `Once ${Date.now()}`;
  await page.keyboard.press("Control+k");
  await page.locator("[cmdk-input]").fill(`note ${title}`);
  await expect(page.locator(".cmd-do")).toBeVisible();
  for (let i = 0; i < 3; i++) await page.keyboard.press("Enter");
  await expect.poll(() => count(title)).toBe(1);
  await page.waitForTimeout(800);
  expect(await count(title)).toBe(1);

  await today(page);
  await page.keyboard.press("Control+k");
  await page.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>("[cmdk-input]")!;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    const type = (v: string) => (set.call(input, v), input.dispatchEvent(new Event("input", { bubbles: true })));
    type("week");
    // the moment just after a keystroke, when no row is selected yet
    for (const row of document.querySelectorAll("[cmdk-item]")) row.setAttribute("aria-selected", "false");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    type("sprint");
  });
  await page.waitForTimeout(500);
  await expect(page).toHaveURL(/#\/today/);
});

// Addresses changed faster than a page fades in or out: the last one is what is shown.
test("the last address wins, however fast it changed", async ({ page }) => {
  await today(page);
  for (const wait of [0, 40, 100, 160]) {
    await page.evaluate(async (ms) => {
      location.hash = "#/week";
      await new Promise((r) => setTimeout(r, ms));
      location.hash = "#/today";
    }, wait);
    await page.waitForTimeout(600); // longer than any transition
    await expect(page).toHaveURL(/#\/today/);
    await expect(page.locator(".lw-grid"), `back after ${wait} ms`).toBeVisible();
  }
});

test("layouts have shortcuts and can open a page; a taken combination is said at once; typed text stays", async ({ page }) => {
  await today(page);
  await page.goto("/#/settings/layouts");
  const card = (id: string) => page.locator(`.lay-card[data-layout="${id}"]`);
  await expect(card("focus").getByRole("button", { name: /Change the shortcut of Focus \(Alt Shift 2\)/ })).toBeVisible();
  if (SHOTS) {
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.setViewportSize({ width: 1920, height: 1080 });
      await page.screenshot({ path: join(SHOTS, `layout-list-${scheme}.png`) });
    }
  }
  // taken by another layout, and by the browser
  const key = card("focus").locator(".lay-key");
  await key.click();
  await page.keyboard.press("Alt+Shift+Digit3");
  await expect(card("focus").getByRole("alert")).toContainText("is the shortcut of “Wide”");
  await page.keyboard.press("Control+Shift+KeyT");
  await expect(card("focus").getByRole("alert")).toContainText("the browser uses it");
  await page.keyboard.press("Alt+Shift+KeyW");
  await expect(card("focus").getByRole("alert")).toContainText("it opens the small window");
  await page.keyboard.press("Alt+Shift+KeyJ");
  await expect(key).toHaveText(/Alt.*Shift.*J/);
  await card("focus").getByLabel("Page opened with Focus").selectOption("boards");
  await card("wide").locator(".lay-key").click();
  await card("wide").getByRole("button", { name: "Remove the shortcut of Wide" }).click();
  await expect(card("wide").locator(".lay-key")).toHaveText("None");

  await page.goto("/#/today");
  await page.locator(".lw-grid").waitFor();
  await page.keyboard.press("Alt+Shift+KeyJ");
  await expect(page).toHaveURL(/#\/boards/);
  await page.keyboard.press("Alt+Shift+Digit1"); // Balanced opens no page: stay
  await expect(page).toHaveURL(/#\/boards/);
  // from a field, with text in it
  await page.goto("/#/scratch");
  const pad = page.locator(".scratch-page textarea, .scratch-page [contenteditable=true]").first();
  await pad.click();
  await page.keyboard.type("half a thought");
  await page.keyboard.press("Alt+Shift+Digit1");
  await page.keyboard.type(" and the rest");
  await expect(pad).toContainText("half a thought and the rest");
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("option", { name: /Layout: Focus/ })).toContainText("J");
  await page.keyboard.press("Escape");
});
