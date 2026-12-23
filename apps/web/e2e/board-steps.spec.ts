import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

type Item = { id: string; kind: string; text: string; x: number; y: number; style: Record<string, unknown>; updated_at?: string };
const frame = (id: string, x: number, y: number, text: string, extra = {}) => ({ id, kind: "frame", x, y, w: 800, h: 450, z: 0, text, color: "gray", ...extra });
const box = (id: string, x: number, y: number, text: string, extra = {}) => ({ id, kind: "shape", x, y, w: 160, h: 80, z: 1, text, color: "blue", style: { shape: "rect" }, ...extra });
const arrow = (id: string, from: string, to: string) => ({ id, kind: "connector", x: 0, y: 0, w: 0, h: 0, z: 2, text: "", from_id: from, to_id: to, style: { end: "arrow" } });
const load = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/boards/${id}`)).json()).items as Item[]).map(({ updated_at: _u, ...i }) => i).sort((a, b) => a.id.localeCompare(b.id));
const steps = async (request: APIRequestContext, id: string) => Object.fromEntries((await load(request, id)).filter((i) => i.style.step !== undefined).map((i) => [i.id, i.style.step]));

async function make(request: APIRequestContext, upserts: object[]) {
  const b = (await (await request.post("/api/boards", { data: { title: `Steps ${Date.now().toString(36)}` } })).json()) as { id: string };
  const r = await request.post(`/api/boards/${b.id}/changes`, { data: { upserts, deletes: [] } });
  expect(r.ok()).toBeTruthy();
  return b.id;
}
const flow = [
  frame("f1", 0, 0, "How an order goes"),
  box("order", 40, 60, "Order arrives"),
  box("check", 320, 60, "Check stock"),
  box("ship", 600, 60, "Ship it"),
  box("note", 320, 280, "Ask for feedback"),
  arrow("a1", "order", "check"),
  arrow("a2", "check", "ship"),
];
/** The toolbar of the frame: a click on its empty part selects it. */
async function openSteps(page: Page, frameId = "f1") {
  await page.locator(`[data-item="${frameId}"]`).click({ position: { x: 14, y: 14 } });
  await page.getByRole("toolbar", { name: "Selection" }).getByRole("button", { name: "Steps" }).click();
  return page.getByRole("toolbar", { name: "Steps" });
}
const numbers = (page: Page) => page.locator(".b-step-no").evaluateAll((els) => Object.fromEntries(els.map((e) => [e.getAttribute("aria-label")!.replace(/^.*?: [^:]+: /, ""), e.textContent])));

test("steps: proposed along the arrows, changed by clicking, undone, and kept", async ({ page, request }) => {
  const id = await make(request, flow);
  await page.goto(`/#/boards/${id}`);
  await expect(page.locator(".b-shape")).toHaveCount(4);
  const before = await load(request, id);
  const bar = await openSteps(page);
  await expect(page.locator(".b-step-no")).toHaveCount(0);
  await bar.getByRole("button", { name: "Show one by one" }).click();
  await expect.poll(() => numbers(page)).toEqual({ "Order arrives": "1", "Check stock": "2", "Ship it": "3", "Ask for feedback": "4" });
  await expect.poll(() => steps(request, id)).toEqual({ order: 1, check: 2, ship: 3, note: 4 });

  // click in the order wanted: the clicked item is next, nothing moves on the board
  await page.locator('[data-step-item="note"]').click();
  await page.locator('[data-step-item="ship"]').click();
  await expect.poll(() => numbers(page)).toEqual({ "Ask for feedback": "1", "Ship it": "2", "Order arrives": "3", "Check stock": "4" });
  // join, take out, move
  await bar.getByRole("button", { name: "Together with the one before" }).click();
  await expect.poll(() => numbers(page)).toEqual({ "Ask for feedback": "1", "Ship it": "1", "Order arrives": "2", "Check stock": "3" });
  await bar.getByRole("button", { name: "Always there" }).click();
  await expect.poll(() => numbers(page)).toEqual({ "Ask for feedback": "1", "Ship it": "–", "Order arrives": "2", "Check stock": "3" });
  await page.getByRole("button", { name: /^Step 3: .*Check stock$/ }).click(); // chosen, not moved
  await expect.poll(() => numbers(page)).toEqual({ "Ask for feedback": "1", "Ship it": "–", "Order arrives": "2", "Check stock": "3" });
  await bar.getByRole("button", { name: "Show earlier" }).click();
  await expect.poll(() => steps(request, id)).toEqual({ note: 1, check: 2, order: 3 });

  // one undo step per change, all the way back to before there were steps
  for (let n = 0; n < 6; n++) await page.keyboard.press("Control+z");
  await expect.poll(() => load(request, id)).toEqual(before);
  await expect(page.getByRole("button", { name: "Show one by one" })).toBeVisible();
  await page.keyboard.press("Control+Shift+z");
  await expect.poll(() => steps(request, id)).toEqual({ order: 1, check: 2, ship: 3, note: 4 });

  // kept after a reload
  await page.reload();
  await openSteps(page);
  await expect.poll(() => numbers(page)).toEqual({ "Order arrives": "1", "Check stock": "2", "Ship it": "3", "Ask for feedback": "4" });
  await page.keyboard.press("Escape");
  await expect(page.locator(".b-step-no")).toHaveCount(0);
});

test("steps: a group counts once, a pinned item stays, a copy of the frame has the steps", async ({ page, request }) => {
  const id = await make(request, [
    frame("f1", 0, 0, "Plan"),
    box("title", 40, 30, "Title", { style: { shape: "rect", pinned: true } }),
    box("a", 40, 160, "A", { style: { shape: "rect", group: "g1" } }),
    box("b", 240, 160, "B", { style: { shape: "rect", group: "g1" } }),
    box("c", 500, 160, "C"),
  ]);
  await page.goto(`/#/boards/${id}`);
  const bar = await openSteps(page);
  await bar.getByRole("button", { name: "Show one by one" }).click();
  await expect.poll(() => steps(request, id)).toEqual({ a: 1, b: 1, c: 2 });
  await page.locator('[data-step-item="title"]').click();
  await expect.poll(() => steps(request, id)).toEqual({ title: 1, a: 2, b: 2, c: 3 });
  const where = (await load(request, id)).map((i) => [i.id, i.x, i.y]);
  expect(where).toContainEqual(["title", 40, 30]);
  await bar.getByRole("button", { name: "Done" }).click();
  await page.locator(".board-stage").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Control+d");
  await expect.poll(async () => Object.values(await steps(request, id)).sort()).toEqual([1, 1, 2, 2, 2, 2, 3, 3]);
});

const stepped = (i: object & { style?: object }, step: number) => ({ ...i, style: { ...i.style, step } });
const deck = [
  frame("f1", 0, 0, "Flow"),
  stepped(box("order", 40, 60, "Order arrives"), 1),
  stepped(box("check", 320, 60, "Check stock"), 2),
  stepped(box("ship", 600, 60, "Ship it", { style: { shape: "rect", group: "g1" } }), 3),
  stepped(box("mail", 600, 280, "Send a mail", { style: { shape: "rect", group: "g1" } }), 3),
  box("always", 40, 280, "Always here"),
  arrow("a1", "order", "check"),
  arrow("a2", "check", "ship"),
  frame("f2", 1000, 0, "No steps"),
  box("plain", 1100, 100, "Plain slide"),
  frame("f3", 2000, 0, "End"),
  stepped(box("last", 2100, 100, "Thank you"), 1),
];
/** What of the deck is in the page: items by id, and arrows. */
const shown = (page: Page) => page.locator(".board-world [data-item]:not(.b-frame)").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.item!).sort().join(" "));
const present = async (page: Page) => {
  await page.getByRole("button", { name: "Present" }).click();
  return page.getByRole("toolbar", { name: "Presentation" });
};

test("steps: presented forwards and backwards, what has not come is not in the page, exports are complete", async ({ page, request }) => {
  const id = await make(request, deck);
  await page.goto(`/#/boards/${id}`);
  await expect(page.locator(".b-shape")).toHaveCount(7);
  const before = await load(request, id);
  const bar = await present(page);
  await expect(bar).toContainText("1 / 3 · Flow");
  await expect(bar).toContainText("Step 0 of 3");
  await expect.poll(() => shown(page)).toBe("always plain"); // "plain" is on the next slide, which has no steps
  for (const text of ["Order arrives", "Check stock", "Ship it", "Send a mail", "Thank you"]) expect(await page.locator(".board-shell").innerHTML()).not.toContain(text);
  await expect(bar.getByRole("button", { name: "Back" })).toBeDisabled();

  await page.keyboard.press("ArrowRight");
  await expect.poll(() => shown(page)).toBe("always order plain");
  await expect(page.locator('[data-item="order"]')).toHaveClass(/b-come/);
  expect(await page.locator('[data-item="order"]').evaluate((e) => getComputedStyle(e).animationName)).toBe("b-come");
  await page.keyboard.press(" ");
  await expect.poll(() => shown(page)).toBe("a1 always check order plain");
  await page.locator(".b-present-cover").click(); // the group comes as one, its arrow with it
  await expect.poll(() => shown(page)).toBe("a1 a2 always check mail order plain ship");
  await expect(bar).toContainText("Step 3 of 3");

  await page.keyboard.press("ArrowRight");
  await expect(bar).toContainText("2 / 3 · No steps");
  await expect(bar).not.toContainText("Step");
  await expect.poll(() => shown(page)).toContain("plain");
  expect(await shown(page)).not.toContain("last");
  await page.keyboard.press("ArrowLeft"); // back to a slide: complete, and nothing fades
  await expect(bar).toContainText("Step 3 of 3");
  await expect(page.locator(".b-come")).toHaveCount(0);
  await page.keyboard.press("ArrowLeft");
  await expect(bar).toContainText("Step 2 of 3");
  await expect.poll(() => shown(page)).not.toContain("ship");

  await page.keyboard.press("Shift+ArrowRight");
  await expect(bar).toContainText("2 / 3");
  await page.keyboard.press("Shift+ArrowRight");
  await expect(bar).toContainText("Step 0 of 1");
  await page.keyboard.press("Shift+ArrowLeft");
  await expect(bar).toContainText("2 / 3");
  await page.keyboard.press("End");
  await expect(bar).toContainText("Step 1 of 1");
  await expect(bar.getByRole("button", { name: "Next" })).toBeDisabled();
  await page.keyboard.press("Home");
  await expect(bar).toContainText("Step 0 of 3");
  // the bar's own buttons, by mouse and by keyboard
  await bar.getByRole("button", { name: "Next" }).click();
  await expect(bar).toContainText("Step 1 of 3");
  await page.keyboard.press(" "); // the click did not take the focus: space goes on
  await expect(bar).toContainText("Step 2 of 3");
  await page.keyboard.press("Escape");
  await expect(bar).toBeHidden();
  await expect.poll(() => shown(page)).toBe("a1 a2 always check last mail order plain ship");

  await page.getByRole("button", { name: "Export" }).click();
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("menuitem", { name: /SVG/ }).click()]);
  const svg = Buffer.concat((await (await download.createReadStream()).toArray()) as Buffer[]).toString();
  for (const word of ["Order", "Check", "Ship", "mail", "Always", "Plain", "Thank"]) expect(svg).toContain(word);
  expect(await load(request, id)).toEqual(before); // presenting saved nothing
});

test("steps: touch taps and swipes, reduced motion, the bar goes away", async ({ browser, request }) => {
  const id = await make(request, deck);
  const context = await browser.newContext({ hasTouch: true, reducedMotion: "reduce", viewport: { width: 1200, height: 800 } });
  const page = await context.newPage();
  await page.goto(`/#/boards/${id}`);
  const bar = await present(page);
  await page.touchscreen.tap(600, 300);
  await expect(bar).toContainText("Step 1 of 3");
  expect(await page.locator('[data-item="order"]').getAttribute("class")).not.toContain("b-come");
  const cdp = await context.newCDPSession(page);
  const swipe = async (from: number, to: number) => {
    const touch = (x: number) => [{ x, y: 300 }];
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: touch(from) });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: touch((from + to) / 2) });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: touch(to) });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  await swipe(800, 500);
  await expect(bar).toContainText("Step 2 of 3");
  await swipe(400, 700);
  await expect(bar).toContainText("Step 1 of 3");
  await expect(bar).toHaveCSS("opacity", "0", { timeout: 8000 });
  await expect(page.locator(".b-present-cover")).toHaveCSS("cursor", "none");
  await page.mouse.move(300, 300);
  await expect(bar).not.toHaveCSS("opacity", "0");
  await context.close();
});

/** How many pixels of the pointer's canvas are painted. */
const painted = (page: Page) =>
  page.locator(".b-pointer").evaluate((c: HTMLCanvasElement) => {
    const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i]) n++;
    return n;
  });

test("pointer: on and off by key and button, draws lines that go, saves nothing", async ({ page, request }) => {
  const id = await make(request, deck);
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`/#/boards/${id}`);
  await expect(page.locator(".b-shape")).toHaveCount(7);
  const before = await load(request, id);
  const writes: string[] = [];
  page.on("request", (r) => r.method() !== "GET" && writes.push(`${r.method()} ${r.url()}`));
  const bar = await present(page);
  await page.mouse.move(700, 450);
  await page.keyboard.press("p");
  const layer = page.locator(".b-pointer");
  await expect(layer).toHaveCSS("cursor", "none");
  await expect(bar.getByRole("button", { name: "Pointer" })).toHaveAttribute("aria-pressed", "true");
  await page.mouse.move(400, 400, { steps: 8 });
  await expect.poll(() => painted(page)).toBeGreaterThan(100);
  await page.waitForTimeout(400); // the trail is gone, the dot stays
  const dot = await painted(page);
  await page.mouse.down();
  await page.mouse.move(900, 420, { steps: 12 });
  await page.mouse.up();
  await page.waitForTimeout(400);
  expect(await painted(page)).toBeGreaterThan(dot + 1500);
  await expect(bar).toContainText("Step 0 of 3"); // drawing is not a click
  await expect.poll(() => painted(page), { timeout: 4000 }).toBeLessThan(dot + 300);
  await page.mouse.click(700, 450); // a click still goes on
  await expect(bar).toContainText("Step 1 of 3");
  await page.keyboard.press("p");
  await expect(layer).toHaveCount(0);
  // held: only as long as the key is down
  await page.keyboard.down("p");
  await expect(layer).toHaveCount(1);
  await page.waitForTimeout(500);
  await page.keyboard.up("p");
  await expect(layer).toHaveCount(0);
  await page.mouse.move(700, 450);
  await bar.getByRole("button", { name: "Pointer" }).click();
  await expect(layer).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(layer).toHaveCount(0);
  await present(page);
  await expect(layer).toHaveCount(0); // off again at the next start
  await page.keyboard.press("Escape");
  expect(await load(request, id)).toEqual(before);
  expect(writes.filter((w) => w.includes("/changes"))).toEqual([]);
});

test("pointer: smooth on a slide with 150 items", async ({ page, request }) => {
  test.setTimeout(120_000);
  const many = Array.from({ length: 150 }, (_, n) => box(`m${n}`, 20 + (n % 15) * 105, 20 + Math.floor(n / 15) * 62, `Item ${n}`, { w: 95, h: 52 }));
  const id = await make(request, [frame("f", 0, 0, "Many", { w: 1600, h: 650 }), ...many]);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(`/#/boards/${id}`);
  await expect(page.locator(".b-shape")).toHaveCount(150);
  await present(page);
  /** Frame times in ms while the mouse keeps moving, with the button held for the second half. */
  const measure = async () => {
    await page.evaluate(() => {
      const w = window as unknown as { times: number[]; stop: boolean };
      w.times = [];
      w.stop = false;
      let last = performance.now();
      const tick = (t: number) => {
        w.times.push(t - last);
        last = t;
        if (!w.stop) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    for (let n = 0; n < 160; n++) {
      if (n === 80) await page.mouse.down();
      await page.mouse.move(960 + 700 * Math.cos(n / 12), 540 + 350 * Math.sin(n / 9), { steps: 2 });
    }
    await page.mouse.up();
    const times = await page.evaluate(() => {
      const w = window as unknown as { times: number[]; stop: boolean };
      w.stop = true;
      return w.times.slice(2).sort((a, b) => a - b);
    });
    const at = (q: number) => Math.round(times[Math.floor(q * (times.length - 1))]! * 10) / 10;
    return { frames: times.length, median: at(0.5), p95: at(0.95), max: at(1) };
  };
  await page.mouse.move(960, 540);
  const off = await measure();
  await page.keyboard.press("p");
  const on = await measure();
  console.log("frame times, 150 items, without pointer", off, "with pointer", on);
  expect(on.median).toBeLessThan(20);
  expect(on.p95).toBeLessThan(40);
});
