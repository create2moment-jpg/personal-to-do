import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const PASSWORD = "office secret 42"; // the same as lock.spec.ts

type Item = { id: string; kind: string; text: string; x: number; y: number; style: Record<string, unknown> };
const frame = (id: string, x: number, text: string) => ({ id, kind: "frame", x, y: 0, w: 400, h: 300, z: -1, text, color: "gray" });
const box = (id: string, x: number, text: string) => ({ id, kind: "shape", x, y: 80, w: 160, h: 80, z: 1, text, color: "blue", style: { shape: "rect" } });
/** Three frames in a row, each with one box. The ids are made new for every board. */
const three = async (request: APIRequestContext) => {
  const t = Date.now().toString(36) + Math.floor(Math.random() * 1e4);
  const b = (await (await request.post("/api/boards", { data: { title: `Slides ${t}` } })).json()) as { id: string };
  const items = [frame(`a${t}`, 0, "Alpha"), frame(`b${t}`, 500, "Beta"), frame(`c${t}`, 1000, "Gamma"), box(`x${t}`, 80, "In alpha"), box(`y${t}`, 580, "In beta"), box(`z${t}`, 1080, "In gamma")];
  expect((await request.post(`/api/boards/${b.id}/changes`, { data: { upserts: items } })).ok()).toBe(true);
  return { id: b.id, t };
};
const load = async (request: APIRequestContext, id: string) => (await (await request.get(`/api/boards/${id}`)).json()).items as Item[];
const openSlides = async (page: Page) => {
  await page.getByRole("button", { name: "Slides" }).click();
  return page.getByRole("complementary", { name: "Slides" });
};
const names = (page: Page) => page.locator(".b-slide-name").evaluateAll((all) => all.map((i) => (i as HTMLInputElement).value));

test.afterEach(async ({ request }) => void (await request.post("/api/lock/lock")));

test("slide list: drag to order, skip, rename; the show follows, and undo puts the order back", async ({ page, request }) => {
  const { id } = await three(request);
  await page.goto(`/#/boards/${id}`);
  await page.locator(".board-world .b-shape").first().waitFor();
  const panel = await openSlides(page);
  expect(await names(page)).toEqual(["Alpha", "Beta", "Gamma"]);
  await expect(panel.locator(".b-slide-pic img").first()).toBeVisible();

  // Gamma to the front, by dragging its picture
  const from = (await panel.getByRole("button", { name: "Gamma, slide 3" }).boundingBox())!;
  const to = (await panel.getByRole("button", { name: "Alpha, slide 1" }).boundingBox())!;
  await page.mouse.move(from.x + 20, from.y + 20);
  await page.mouse.down();
  await page.mouse.move(to.x + 20, to.y + 5, { steps: 6 });
  await page.mouse.up();
  await expect.poll(() => names(page)).toEqual(["Gamma", "Alpha", "Beta"]);

  await panel.getByRole("button", { name: "Skip Alpha" }).click();
  await panel.getByLabel("Name of slide 3").fill("Delta");
  await panel.getByLabel("Name of slide 3").press("Enter");
  await expect.poll(async () => (await load(request, id)).filter((i) => i.kind === "frame").map((f) => `${f.text}:${f.style.slide}:${!!f.style.skip}`).sort()).toEqual(["Alpha:2:true", "Delta:3:false", "Gamma:1:false"]);

  // it survives a reload
  await page.reload();
  await page.locator(".board-world .b-shape").first().waitFor();
  await openSlides(page);
  expect(await names(page)).toEqual(["Gamma", "Alpha", "Delta"]);

  // the show: Gamma, then Delta (Alpha is left out)
  await page.getByRole("button", { name: "Present" }).click();
  const bar = page.getByRole("toolbar", { name: "Presentation" });
  await expect(panel).toBeHidden();
  await expect(bar).toContainText("1 / 2 · Gamma");
  await page.keyboard.press("ArrowRight");
  await expect(bar).toContainText("2 / 2 · Delta");
  await expect(bar.getByRole("button", { name: "Next slide" })).toBeDisabled();
  await page.keyboard.press("ArrowLeft");
  await expect(bar).toContainText("1 / 2 · Gamma");
  await page.keyboard.press("Escape");

  // the keyboard: Shift+F opens the list, Alt with an arrow moves, undo puts it back
  await page.keyboard.press("Shift+F");
  await panel.getByRole("button", { name: "Delta, slide 2" }).press("Alt+ArrowUp");
  await expect.poll(() => names(page)).toEqual(["Gamma", "Delta", "Alpha"]);
  await page.locator(".board-stage").focus();
  await page.keyboard.press("Control+z");
  await expect.poll(() => names(page)).toEqual(["Gamma", "Alpha", "Delta"]);
});

test("slide list: two windows, and a name typed while the other one saved is kept", async ({ page, request }) => {
  const { id, t } = await three(request);
  await page.goto(`/#/boards/${id}`);
  await page.locator(".board-world .b-shape").first().waitFor();
  const panel = await openSlides(page);
  await panel.getByLabel("Name of slide 1").fill("Mine");
  // another window renames the same slide and moves it last
  const other = await page.context().newPage();
  await other.goto(`/#/boards/${id}`);
  await other.locator(".board-world .b-shape").first().waitFor();
  const theirs = await openSlides(other);
  await theirs.getByLabel("Name of slide 1").fill("Theirs");
  await theirs.getByLabel("Name of slide 1").press("Enter");
  await theirs.getByRole("button", { name: "Theirs, slide 1" }).press("Alt+ArrowDown");
  await expect.poll(async () => (await load(request, id)).find((i) => i.id === `a${t}`)!.style.slide).toBe(2);
  await panel.getByLabel("Name of slide 1").press("Enter");
  await expect.poll(async () => (await load(request, id)).filter((i) => i.kind === "frame").map((f) => f.text).join("|")).toMatch(/Theirs.*Mine|Mine.*Theirs/);
});

test("slide list: a name still being typed on a locked board is saved encrypted when the lock closes", async ({ page, request }) => {
  const { id, t } = await three(request);
  await request.post("/api/lock/setup", { data: { password: PASSWORD } });
  await request.post("/api/lock/unlock", { data: { password: PASSWORD } });
  expect((await request.post(`/api/boards/${id}/lock`)).ok()).toBe(true);
  await page.goto(`/#/boards/${id}`);
  await page.locator(".board-world .b-shape").first().waitFor();
  const panel = await openSlides(page);
  await panel.getByLabel("Name of slide 2").fill("Secret name");
  await page.getByRole("button", { name: "Present" }).click(); // the field loses the focus and is saved
  await expect.poll(async () => (await load(request, id)).find((i) => i.id === `b${t}`)!.text).toBe("Secret name");
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain("Secret name");
});

test("while presenting: G shows all slides, a click goes there, a skipped one opens from there, a number and Enter", async ({ page, request }) => {
  const { id } = await three(request);
  await page.goto(`/#/boards/${id}`);
  await page.locator(".board-world .b-shape").first().waitFor();
  const panel = await openSlides(page);
  await panel.getByRole("button", { name: "Skip Beta" }).click();
  await page.getByRole("button", { name: "Present" }).click();
  const bar = page.getByRole("toolbar", { name: "Presentation" });
  const all = page.getByRole("dialog", { name: "All slides" });
  await expect(bar).toContainText("1 / 2 · Alpha");

  await page.keyboard.press("g");
  await expect(all.getByRole("button")).toHaveCount(3);
  await expect(all.getByRole("button", { name: "1 · Alpha" })).toBeFocused();
  await page.keyboard.press("ArrowRight"); // moves the focus, not the show
  await expect(all.getByRole("button", { name: "Skipped · Beta" })).toBeFocused();
  await expect(bar).toContainText("1 / 2 · Alpha");
  await page.keyboard.press("Enter");
  await expect(all).toBeHidden();
  await expect(bar).toContainText("Skipped · Beta");
  await page.keyboard.press("ArrowRight");
  await expect(bar).toContainText("2 / 2 · Gamma");

  await bar.getByRole("button", { name: "All slides" }).click();
  await all.getByRole("button", { name: "1 · Alpha" }).click();
  await expect(bar).toContainText("1 / 2 · Alpha");

  await page.keyboard.press("2");
  await expect(page.locator(".b-goto")).toContainText("Slide 2");
  await page.keyboard.press("Enter");
  await expect(bar).toContainText("2 / 2 · Gamma");
  await page.keyboard.press("9");
  await page.keyboard.press("Enter"); // no such slide: nothing happens
  await expect(bar).toContainText("2 / 2 · Gamma");
  await page.keyboard.press("g");
  await page.keyboard.press("Escape");
  await expect(all).toBeHidden();
  await expect(bar).toBeVisible(); // Escape closed the grid, not the show
});
