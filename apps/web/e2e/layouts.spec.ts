import { expect, type Locator, type Page, test } from "@playwright/test";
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
const edit = async (page: Page) => {
  await page.getByRole("button", { name: "Edit layout" }).first().click();
  await expect(page.getByRole("region", { name: "Edit layout" })).toBeVisible();
};
const bar = (page: Page) => page.getByRole("region", { name: "Edit layout" });
const nav = (page: Page) => page.getByRole("navigation", { name: "Primary" });
const navNames = async (page: Page) => (await nav(page).locator("a.nav-item").allInnerTexts()).map((t) => t.split("\n")[0]!.trim());

async function drag(page: Page, from: Locator, dx: number, dy: number) {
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

test("edit mode: hide, add, resize, move, undo, cancel; nothing is stored until Save", async ({ page }) => {
  await today(page);
  const start = await boxes(page);
  await edit(page);
  const before = JSON.stringify(await boxes(page));

  // hide the timeline: it leaves and sits in the tray; the widgets below move up
  await page.getByRole("button", { name: "Hide Day timeline" }).click();
  await expect(widget(page, "timeline")).toHaveCount(0);
  await expect(bar(page).getByRole("button", { name: "Add Day timeline back to the page" })).toBeVisible();
  expect((await boxes(page)).board!.y).toBeLessThan(start.board!.y);
  await bar(page).getByRole("button", { name: "Undo" }).click();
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
  await t.getByRole("button", { name: "Undo" }).click();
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
  await card("Wide").getByRole("button", { name: "Duplicate" }).click();
  await expect(page.locator(".lay-card")).toHaveCount(4);
  await card("Wide (copy)").getByRole("button", { name: "Rename" }).click();
  await page.getByLabel("New name for Wide (copy)").fill("Monitor");
  await page.getByRole("button", { name: "Save the name" }).click();
  await expect(card("Monitor")).toBeVisible();
  await expect(card("Monitor").getByRole("button", { name: "Rename" })).toBeVisible();
  await expect(card("Balanced").getByRole("button", { name: "Delete" })).toHaveCount(0); // standard ones stay

  const [dl] = await Promise.all([page.waitForEvent("download"), card("Monitor").getByRole("button", { name: "Export" }).click()]);
  const text = readFileSync((await dl.path())!, "utf8");
  expect(JSON.parse(text)).toMatchObject({ format: "ppos-layout", layout: { name: "Monitor" } });

  await card("Monitor").getByRole("button", { name: "Delete" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete layout" }).click();
  await expect(card("Monitor")).toHaveCount(0);
  await page.locator("[data-sonner-toast]").getByRole("button", { name: "Undo" }).click();
  await expect(card("Monitor")).toBeVisible();

  // import the file back (a name clash is told apart); a wrong file is refused
  const file = join(process.env.TMPDIR ?? "/tmp", `ppos-layout-e2e-${Date.now()}.json`);
  writeFileSync(file, text);
  await page.getByLabel("Choose a layout file to import").setInputFiles(file);
  await expect(card("Monitor (2)")).toBeVisible();
  writeFileSync(file, "{}");
  await page.getByLabel("Choose a layout file to import").setInputFiles(file);
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "not a layout file" })).toBeVisible();

  await card("Focus").getByRole("button", { name: "Make default" }).click();
  await expect(card("Focus")).toContainText("Workspace default");
  await expect.poll(async () => (await (await page.request.get("/api/settings")).json()).layouts?.defaultId).toBe("focus");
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
  await page.getByPlaceholder(/search|type/i).first().fill("edit layout");
  await page.keyboard.press("Enter");
  await expect(bar(page)).toBeVisible();
  const tray = widget(page, "tray");
  await tray.focus();
  const live = page.locator(".lw-grid [role=status]");
  const w0 = (await tray.boundingBox())!.width;
  await page.keyboard.press("Shift+ArrowRight");
  await expect(live).toContainText("Backlog tray is now 4 columns wide");
  expect((await tray.boundingBox())!.width).toBeGreaterThan(w0);
  await page.keyboard.press("Shift+ArrowLeft");
  await page.keyboard.press("Shift+ArrowLeft");
  await expect(live).toContainText("Backlog tray is now 2 columns wide");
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
  await page.keyboard.press("Control+z").catch(() => undefined);
  await bar(page).getByRole("button", { name: "Save", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(bar(page)).toHaveCount(0);
  await expect(widget(page, "actions")).toHaveCount(0);
});

test("Today and Settings can never be hidden; sidebar tabs are edited in the same mode", async ({ page }) => {
  await today(page);
  await edit(page);
  await expect(nav(page).getByRole("switch", { name: "Show Today in the sidebar" })).toBeDisabled();
  await nav(page).getByRole("switch", { name: "Show People in the sidebar" }).click();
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
  await a.getByRole("button", { name: "Duplicate" }).first().click();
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
