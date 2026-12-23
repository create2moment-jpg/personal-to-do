import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const PASSWORD = "office secret 42"; // the same as lock.spec.ts

type Item = { id: string; kind: string; text: string; x: number; y: number; w: number; h: number; style: Record<string, unknown> };
const frame = (id: string, x: number, y: number, w: number, h: number, text: string) => ({ id, kind: "frame", x, y, w, h, z: -1, text, color: "gray" });
const box = (id: string, x: number, y: number, text: string) => ({ id, kind: "shape", x, y, w: 160, h: 80, z: 1, text, color: "blue", style: { shape: "rect" } });
const make = async (request: APIRequestContext, items: object[]) => {
  const b = (await (await request.post("/api/boards", { data: { title: `Together ${Date.now().toString(36)}` } })).json()) as { id: string };
  if (items.length) expect((await request.post(`/api/boards/${b.id}/changes`, { data: { upserts: items } })).ok()).toBe(true);
  return b.id;
};
const load = async (request: APIRequestContext, id: string) => (await (await request.get(`/api/boards/${id}`)).json()).items as Item[];
const smart = (page: Page) => page.addInitScript(() => localStorage.setItem("ppos-board-smart", "1"));
const showOneByOne = async (page: Page, frameId: string) => {
  await page.locator(`[data-item="${frameId}"]`).click({ position: { x: 14, y: 14 } });
  await page.getByRole("toolbar", { name: "Selection" }).getByRole("button", { name: "Steps" }).click();
  await page.getByRole("toolbar", { name: "Steps" }).getByRole("button", { name: "Show one by one" }).click();
};
const present = async (page: Page) => {
  await page.getByRole("button", { name: "Present" }).click();
  return page.getByRole("toolbar", { name: "Presentation" });
};
/** The words of the boxes on the slide, and how many arrows. */
const shown = async (page: Page) => ({
  boxes: (await page.locator(".board-world .b-shape").allInnerTexts()).map((t) => t.trim()).sort(),
  arrows: await page.locator(".board-world .b-link").count(),
});

test.afterEach(async ({ request }) => void (await request.post("/api/lock/lock")));

test("steps with fitted arrows: an arrow comes with the later box, on the way it was fitted", async ({ page, request }) => {
  const arrow = { id: "ar", kind: "connector", x: 0, y: 0, w: 0, h: 0, z: 2, text: "", from_id: "one", to_id: "two", style: { end: "arrow", fit: 1 } };
  const id = await make(request, [frame("f", 0, 0, 800, 500, "Fitted"), box("one", 60, 80, "First"), box("two", 460, 320, "Second"), arrow]);
  await smart(page);
  await page.goto(`/#/boards/${id}`);
  const line = page.locator('.b-link[data-item="ar"] path:not(.hit)');
  const way = await line.getAttribute("d");
  await showOneByOne(page, "f");
  await expect.poll(async () => (await load(request, id)).find((i) => i.id === "two")!.style.step).toBe(2);
  const bar = await present(page);
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => shown(page)).toEqual({ boxes: ["First"], arrows: 0 });
  await page.keyboard.press("ArrowRight");
  await expect(bar).toContainText("Step 2 of 2");
  await expect.poll(() => shown(page)).toEqual({ boxes: ["First", "Second"], arrows: 1 });
  expect(await line.getAttribute("d")).toBe(way);
});

test("steps with a drawing placed by Draw: box by box, along its arrows", async ({ page, request }) => {
  const id = await make(request, []);
  await smart(page);
  await page.goto(`/#/boards/${id}`);
  await page.getByRole("button", { name: "Draw", exact: true }).click();
  await page.getByLabel("What to draw", { exact: true }).fill("Order -> Check?\nCheck? -> Ship: yes\nCheck? -> Tell customer: no\nShip -> Done");
  await page.getByRole("complementary", { name: "Draw", exact: true }).getByRole("button", { name: "Place" }).click();
  await expect.poll(async () => (await load(request, id)).filter((i) => i.kind === "shape").length).toBe(5);
  // a frame around what was placed
  const boxes = (await load(request, id)).filter((i) => i.kind === "shape");
  const x = Math.min(...boxes.map((b) => b.x)) - 80;
  const y = Math.min(...boxes.map((b) => b.y)) - 80;
  await request.post(`/api/boards/${id}/changes`, { data: { upserts: [frame("f", x, y, Math.max(...boxes.map((b) => b.x + b.w)) + 80 - x, Math.max(...boxes.map((b) => b.y + b.h)) + 80 - y, "Orders")] } });
  await page.reload();
  await page.getByRole("button", { name: "Fit everything" }).or(page.getByRole("button", { name: /^Fit/ })).first().click();
  await showOneByOne(page, "f");
  const order = async () => (await load(request, id)).filter((i) => i.kind === "shape" && i.style.step).sort((a, b) => Number(a.style.step) - Number(b.style.step)).map((i) => i.text);
  await expect.poll(async () => (await order()).length).toBe(5);
  const seen = await order();
  expect(seen.slice(0, 2)).toEqual(["Order", "Check?"]);
  expect(seen.indexOf("Done")).toBe(seen.indexOf("Ship") + 1); // a branch is told to its end
  await page.screenshot({ path: test.info().outputPath("steps.png") });
  const bar = await present(page);
  await expect(bar).toContainText("Step 0 of 5");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => shown(page)).toEqual({ boxes: ["Check?", "Order"], arrows: 1 });
});

test("steps on a locked board, after unlocking", async ({ page, request }) => {
  const s = (await (await request.get("/api/lock")).json()) as { configured: boolean };
  await request.post(s.configured ? "/api/lock/unlock" : "/api/lock/setup", { data: { password: PASSWORD } });
  const id = await make(request, [frame("f", 0, 0, 800, 450, "Quiet"), box("a", 60, 80, "SECRET first"), box("b", 400, 80, "SECRET second")]);
  expect((await request.post(`/api/boards/${id}/lock`)).status()).toBe(200);
  await request.post("/api/lock/lock");
  await page.goto(`/#/boards/${id}`);
  await page.getByRole("button", { name: "Unlock" }).click();
  const dialog = page.getByRole("dialog", { name: "Unlock" });
  await dialog.getByLabel("Password").fill(PASSWORD);
  await dialog.getByRole("button", { name: /Unlock/ }).click();
  await showOneByOne(page, "f");
  await expect(page.locator(".board-save")).toHaveText("Saved");
  await expect.poll(async () => (await load(request, id)).filter((i) => i.style.step).length).toBe(2);
  expect(await page.evaluate(() => [localStorage, sessionStorage].some((x) => Object.keys(x).some((k) => /SECRET/.test(x.getItem(k) ?? ""))))).toBe(false);
  const bar = await present(page);
  await page.keyboard.press("ArrowRight");
  await expect(bar).toContainText("Step 1 of 2");
  await expect.poll(() => shown(page)).toEqual({ boxes: ["SECRET first"], arrows: 0 });
  await page.keyboard.press("Escape");
  await request.post("/api/lock/lock");
  await page.reload();
  await expect(page.getByRole("button", { name: "Unlock" })).toBeVisible();
  expect(await page.content()).not.toContain("SECRET");
});

test("a picture of a later step is fetched when its slide opens, and is not in the page before", async ({ page, request }) => {
  const id = await make(request, []);
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpMIQAAAABJRU5ErkJggg==", "base64");
  const { name } = (await (await request.post(`/api/boards/${id}/images`, { data: png, headers: { "Content-Type": "image/png" } })).json()) as { name: string };
  const picture = { id: "p", kind: "image", x: 60, y: 80, w: 200, h: 200, z: 1, text: name, style: { step: 1 } };
  // on a second slide, so that nothing of it has been asked for while editing
  const other = frame("g", 0, 3000, 800, 450, "Picture");
  await request.post(`/api/boards/${id}/changes`, { data: { upserts: [frame("f", 0, 0, 800, 450, "Start"), other, { ...picture, y: 3080 }] } });
  // the pictures that are made beside the page
  await page.addInitScript(() => {
    const w = window as unknown as { fetched: HTMLImageElement[] };
    w.fetched = [];
    window.Image = new Proxy(window.Image, { construct: (T, a: [number?, number?]) => (w.fetched.push(new T(...a)), w.fetched.at(-1)!) });
  });
  const fetched = () => page.evaluate((n) => (window as unknown as { fetched: HTMLImageElement[] }).fetched.filter((i) => i.src.includes(n) && i.naturalWidth === 1 && !i.isConnected).length, name);
  await page.goto(`/#/boards/${id}`);
  await expect(page.locator(".b-img")).toHaveCount(1);
  const bar = await present(page);
  await expect(page.locator(".b-img")).toHaveCount(0);
  expect(await fetched()).toBe(0); // the first slide has no picture
  await page.keyboard.press("ArrowRight");
  await expect(bar).toContainText("Step 0 of 1");
  await expect.poll(fetched).toBe(1);
  await expect(page.locator(".b-img")).toHaveCount(0);
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => page.locator(".b-img").evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBe(1);
});
