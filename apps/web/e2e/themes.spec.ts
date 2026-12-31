import { expect, type Page, test } from "@playwright/test";

// Themes, seasonal themes and app zoom (Settings → Appearance). Each test starts with empty browser storage.
test.use({ serviceWorkers: "block" });

const root = (page: Page) => page.locator("html");
const bodyBg = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
const fontSize = (page: Page) => page.evaluate(() => getComputedStyle(document.documentElement).fontSize);

async function open(page: Page, route: string) {
  await page.goto(`/#/${route}`);
  await page.waitForLoadState("networkidle");
  await page.locator(".main").first().waitFor();
  // Settings keeps the less common rows in a folded "Advanced" card: these tests need them, so open it
  if (route.startsWith("settings/")) {
    await page.locator("section[data-advanced]").first().waitFor({ timeout: 3000 }).catch(() => undefined);
    const toggle = page.locator("section[data-advanced]").getByRole("button", { name: "Advanced" });
    if ((await toggle.count()) && (await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
  }
}

async function seed(page: Page, appearance: Record<string, unknown>) {
  await page.addInitScript((a) => {
    if (!sessionStorage.getItem("seeded")) {
      localStorage.setItem("ppos.appearance", JSON.stringify(a));
      sessionStorage.setItem("seeded", "1");
    }
  }, appearance);
}

const LIGHT = [
  ["Paper", "paper", "rgb(246, 241, 231)"],
  ["Mist", "mist", "rgb(238, 242, 246)"],
  ["Sage", "sage", "rgb(239, 243, 236)"],
] as const;
const DARK = [
  ["Harbor", "harbor", "rgb(8, 20, 31)"],
  ["Ember", "ember", "rgb(20, 17, 15)"],
  ["Dusk", "dusk", "rgb(25, 15, 32)"],
] as const;

test("pick each new light and dark palette", async ({ page }) => {
  await open(page, "settings/appearance");
  for (const [label, id, bg] of LIGHT) {
    await page.getByRole("button", { name: `${label} light palette` }).click();
    await expect(root(page)).toHaveAttribute("data-light", id);
    await expect(root(page)).toHaveAttribute("data-theme", "light");
    expect(await bodyBg(page)).toBe(bg);
  }
  for (const [label, id, bg] of DARK) {
    await page.getByRole("button", { name: `${label} dark palette` }).click();
    await expect(root(page)).toHaveAttribute("data-dark", id);
    await expect(root(page)).toHaveAttribute("data-theme", "dark");
    expect(await bodyBg(page)).toBe(bg);
  }
});

test("every seasonal theme applies its attribute and colours, in light and dark", async ({ page }) => {
  await open(page, "settings/appearance");
  const bgs: Record<string, [string, string]> = {
    "winter-festive": ["rgb(242, 246, 248)", "rgb(10, 18, 38)"],
    winter: ["rgb(237, 244, 249)", "rgb(11, 23, 33)"],
    spring: ["rgb(243, 248, 238)", "rgb(13, 26, 18)"],
    summer: ["rgb(248, 240, 225)", "rgb(10, 23, 29)"],
    autumn: ["rgb(248, 239, 228)", "rgb(26, 18, 16)"],
  };
  const names: Record<string, string> = { "winter-festive": "Winter festive", winter: "Winter", spring: "Spring", summer: "Summer", autumn: "Autumn" };
  for (const [id, [light, dark]] of Object.entries(bgs)) {
    await page.getByRole("button", { name: `${names[id]} seasonal theme`, exact: true }).click();
    await expect(root(page)).toHaveAttribute("data-season", id);
    await page.getByRole("group", { name: "Theme" }).getByRole("button", { name: "Light" }).click();
    expect(await bodyBg(page)).toBe(light);
    await page.getByRole("group", { name: "Theme" }).getByRole("button", { name: "Dark" }).click();
    expect(await bodyBg(page)).toBe(dark);
  }
  // going back to a plain palette leaves the season
  await page.getByRole("button", { name: "Midnight dark palette" }).click();
  await expect(root(page)).not.toHaveAttribute("data-season", /.+/);
});

test("palette tiles are one tab stop and move with the arrow keys", async ({ page }) => {
  await open(page, "settings/appearance");
  const classic = page.getByRole("button", { name: "Classic light palette" });
  await classic.focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("button", { name: "Paper light palette" })).toBeFocused();
  await page.keyboard.press("End");
  await expect(page.getByRole("button", { name: "Autumn seasonal theme" })).toBeFocused();
  await page.keyboard.press("Home");
  await expect(classic).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("button", { name: "Graphite dark palette" })).toBeFocused();
  expect(await page.locator("[data-tile][tabindex='0']").count()).toBe(1);
});

test("zoom shortcuts change the root font size and persist after a reload", async ({ page }) => {
  await open(page, "today");
  expect(await fontSize(page)).toBe("14px");
  await page.keyboard.press("Control+Equal"); // the browser's own zoom key: not ours
  expect(await fontSize(page)).toBe("14px");
  await page.keyboard.press("Control+Alt+Equal");
  await expect.poll(() => fontSize(page)).toBe("15.4px");
  await page.keyboard.press("Control+Alt+Equal");
  await expect.poll(() => fontSize(page)).toBe("17.5px");
  await page.keyboard.press("Control+Alt+Minus");
  await expect.poll(() => fontSize(page)).toBe("15.4px");
  await page.keyboard.press("Control+Alt+Equal");
  await page.keyboard.press("Control+Alt+Equal");
  await page.keyboard.press("Control+Alt+Equal"); // clamps at 150%
  await expect.poll(() => fontSize(page)).toBe("21px");
  await page.reload();
  await page.locator(".main").first().waitFor();
  expect(await fontSize(page)).toBe("21px");
  await page.keyboard.press("Control+Alt+Digit0");
  await expect.poll(() => fontSize(page)).toBe("14px");
  await page.reload();
  expect(await fontSize(page)).toBe("14px");
});

test("zoom in Settings shows the current value and the shortcuts help lists it", async ({ page }) => {
  await open(page, "settings/appearance");
  await page.getByRole("group", { name: "App zoom" }).getByRole("button", { name: "125%" }).click();
  await expect(page.locator(".zoom-current")).toHaveText("125%");
  expect(await fontSize(page)).toBe("17.5px");
  await page.keyboard.press("Shift+Slash");
  await expect(page.getByText("Reset zoom to 100%")).toBeVisible();
});

test.describe("Seasonal (auto)", () => {
  test("December in the northern hemisphere: festive theme with decorations", async ({ page }) => {
    await page.clock.setFixedTime(new Date("2026-12-12T10:00:00Z"));
    await open(page, "settings/appearance");
    await page.getByRole("button", { name: "Seasonal (auto) theme" }).click();
    await expect(root(page)).toHaveAttribute("data-season", "winter-festive");
    await expect(page.getByText("Seasonal: Winter festive until 6 Jan")).toBeVisible();
    await expect(page.getByTestId("season-decor")).toBeAttached();
    await expect(page.locator(".season-lights")).toBeVisible();
    await expect(page.locator(".season-cap")).toBeVisible();
    await expect(page.locator(".season-tree")).toBeVisible();
    await expect(page.locator(".season-fall")).toBeVisible();
    expect(await page.locator(".season-fall i").count()).toBeGreaterThanOrEqual(40);
    expect(await page.locator(".season-fall i").count()).toBeLessThanOrEqual(60);
    expect(await page.locator(".season-fall").evaluate((el) => getComputedStyle(el).pointerEvents)).toBe("none");
  });

  test("at Full the snow falls in front of the content, lets clicks through and sits below dialogs", async ({ page, request }) => {
    await page.clock.setFixedTime(new Date("2026-12-12T10:00:00Z"));
    // a task that is on the backlog whatever today's date is (the demo tasks sit on the real date, the page clock on 12 December)
    await request.post("/api/tasks", { data: { title: `Snow click ${Date.now()}` } });
    await seed(page, { season: "auto" });
    await open(page, "backlog");
    const layer = page.locator(".season-fall.front");
    await expect(layer).toBeVisible();
    const style = await layer.evaluate((el) => { const c = getComputedStyle(el); return { pos: c.position, z: c.zIndex, pe: c.pointerEvents, bf: c.backdropFilter, bm: c.mixBlendMode }; });
    expect(style).toEqual({ pos: "fixed", z: "45", pe: "none", bf: "none", bm: "normal" });
    // above the page content, below the dialogs (z-index 60) and the sidebar-level overlays (50)
    const content = await page.locator(".main").evaluate((el) => getComputedStyle(el).zIndex);
    expect(Number(content === "auto" ? 0 : content)).toBeLessThan(45);
    // a click on a task checkbox goes through the overlay
    await page.locator("input.check:not(:checked)").first().click();
    await expect(page.getByText("Completed", { exact: false }).first()).toBeVisible();
    // flakes are small: the near layer is at most 0.55rem
    const maxPx = await page.locator(".season-fall.front i").evaluateAll((els) => Math.max(...els.map((e) => (e as HTMLElement).offsetWidth)));
    expect(maxPx).toBeLessThanOrEqual(0.55 * 14 + 0.5);
  });

  test("the snow in front pauses while typing or dragging and comes back about a second later", async ({ page }) => {
    await page.clock.setFixedTime(new Date("2026-12-12T10:00:00Z"));
    await seed(page, { season: "auto" });
    await open(page, "today");
    const layer = page.locator(".season-fall.front");
    await expect(layer).not.toHaveAttribute("data-snow-paused", /.*/);
    await page.keyboard.press("c"); // quick capture: a text field gets focus
    await expect(layer).toHaveAttribute("data-snow-paused", "");
    await expect(layer).toBeHidden();
    await page.keyboard.type("hello");
    await page.keyboard.press("Escape");
    await expect(layer).not.toHaveAttribute("data-snow-paused", /.*/, { timeout: 3000 });
    // a note editor counts too
    await open(page, "notes");
    const editor = page.locator(".ProseMirror").first();
    if (await editor.count()) {
      await editor.click();
      await expect(layer).toHaveAttribute("data-snow-paused", "");
      await page.locator("body").click({ position: { x: 5, y: 5 } });
    }
    // dragging a task card (native drag and drop) pauses it
    await open(page, "today");
    await page.evaluate(() => document.dispatchEvent(new DragEvent("dragstart", { bubbles: true })));
    await expect(layer).toHaveAttribute("data-snow-paused", "");
    await page.evaluate(() => document.dispatchEvent(new DragEvent("dragend", { bubbles: true })));
    await expect(layer).not.toHaveAttribute("data-snow-paused", /.*/);
  });

  test("with Snow in front of content off, the snow is behind the page again", async ({ page }) => {
    await page.clock.setFixedTime(new Date("2026-12-12T10:00:00Z"));
    await seed(page, { season: "auto" });
    await open(page, "settings/appearance");
    await page.getByRole("group", { name: "Snow in front of content" }).getByRole("button", { name: "Off" }).click();
    await expect(page.locator(".season-fall.front")).toHaveCount(0);
    expect(await page.locator(".season-fall").evaluate((el) => getComputedStyle(el).zIndex)).toBe("-1");
    expect(await page.locator(".season-fall i").count()).toBe(54);
  });

  test("the snow is hidden with reduced motion", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.clock.setFixedTime(new Date("2026-12-12T10:00:00Z"));
    await seed(page, { season: "auto" });
    await open(page, "today");
    await expect(root(page)).toHaveAttribute("data-season", "winter-festive");
    await expect(page.locator(".season-fall")).toBeHidden();
  });

  test("the Decoration level: Subtle keeps a light fall and the still touches, Off removes everything", async ({ page }) => {
    await page.clock.setFixedTime(new Date("2026-12-12T10:00:00Z"));
    await seed(page, { season: "auto" });
    await open(page, "settings/appearance");
    await expect(page.locator(".season-fall")).toBeVisible();
    const level = page.getByRole("group", { name: "Decoration level" });
    await level.getByRole("button", { name: "Subtle" }).click();
    expect(await page.locator(".season-fall i").count()).toBeLessThan(25);
    await expect(page.locator(".season-cap")).toBeVisible();
    await level.getByRole("button", { name: "Off" }).click();
    await expect(page.getByTestId("season-decor")).toHaveCount(0);
    await expect(root(page)).toHaveAttribute("data-decor", "off");
    await expect(root(page)).toHaveAttribute("data-season", "winter-festive"); // the colours stay
  });

  test("completing a task in the festive theme bursts snowflakes from the checkbox, and not with the toggle off", async ({ page }) => {
    await page.clock.setFixedTime(new Date("2026-12-12T10:00:00Z"));
    await seed(page, { season: "auto" });
    // the page clock is fixed, so give it two open tasks on that very day (the demo's own are dated by the real clock)
    for (const n of [1, 2]) {
      const r = await page.request.post("/api/tasks", { data: { title: `Snow ${n} ${Date.now()}`, scheduled_date: "2026-12-12", status: "planned" } });
      expect(r.ok()).toBeTruthy();
    }
    await open(page, "today");
    const check = page.locator("input.check:not(:checked)").first();
    // the flakes live for about 600 ms: noted as they appear, because a busy machine can look too late
    await page.evaluate(() => {
      new MutationObserver(() => {
        if (document.querySelector("body > div[aria-hidden] > i")) document.documentElement.dataset.sawFlakes = "yes";
      }).observe(document.body, { childList: true, subtree: true });
    });
    await check.click();
    await expect(page.locator("html")).toHaveAttribute("data-saw-flakes", "yes");
    await expect(page.locator("body > div[aria-hidden] > i")).toHaveCount(0, { timeout: 1500 }); // gone within ~600 ms
    await open(page, "settings/appearance");
    await page.getByRole("group", { name: "Seasonal celebration" }).getByRole("button", { name: "Off" }).click();
    await open(page, "today");
    await page.locator("input.check:not(:checked)").first().click();
    await page.waitForTimeout(150);
    await expect(page.locator("body > div[aria-hidden] > i")).toHaveCount(0);
  });

  test("other seasons get their own fall: petals in spring, leaves in autumn, fireflies on summer nights", async ({ page }) => {
    await seed(page, { season: "spring" });
    await open(page, "today");
    await expect(page.locator('.season-fall[data-kind="petal"]')).toBeVisible();
    await expect(page.locator(".season-lights")).toHaveCount(0);
    await page.evaluate(() => { localStorage.setItem("ppos.appearance", JSON.stringify({ season: "autumn" })); });
    await page.reload();
    await expect(page.locator('.season-fall[data-kind="leaf"]')).toBeVisible();
    await page.evaluate(() => { localStorage.setItem("ppos.appearance", JSON.stringify({ season: "summer", theme: "light" })); });
    await page.reload();
    await expect(page.locator(".season-fall")).toHaveCount(0); // a sun glow by day, no fireflies
    await page.evaluate(() => { localStorage.setItem("ppos.appearance", JSON.stringify({ season: "summer", theme: "dark" })); });
    await page.reload();
    await expect(page.locator('.season-fall[data-kind="firefly"]')).toBeVisible();
  });

  test("after 6 January it is plain winter, without the festive extras", async ({ page }) => {
    await page.clock.setFixedTime(new Date("2027-01-07T10:00:00Z"));
    await seed(page, { season: "auto" });
    await open(page, "today");
    await expect(root(page)).toHaveAttribute("data-season", "winter");
    await expect(page.locator(".season-lights")).toHaveCount(0);
    await expect(page.locator('.season-fall[data-kind="snow"]')).toBeVisible(); // winter still has its snow
  });

  test("the hemisphere can be overridden: December is summer in the south", async ({ page }) => {
    await page.clock.setFixedTime(new Date("2026-12-12T10:00:00Z"));
    await seed(page, { season: "auto" });
    await open(page, "settings/appearance");
    await page.getByRole("group", { name: "Hemisphere" }).getByRole("button", { name: "Southern" }).click();
    await expect(root(page)).toHaveAttribute("data-season", "summer");
    await expect(page.getByText(/Seasonal: Summer until 28 Feb/)).toBeVisible();
  });

  test.describe("a southern time zone", () => {
    test.use({ timezoneId: "Australia/Sydney" });
    test("Auto reads the device time zone", async ({ page }) => {
      await page.clock.setFixedTime(new Date("2026-12-12T10:00:00Z"));
      await seed(page, { season: "auto" });
      await open(page, "today");
      await expect(root(page)).toHaveAttribute("data-season", "summer");
      await expect(page.locator(".season-lights")).toHaveCount(0);
    });
  });
});
