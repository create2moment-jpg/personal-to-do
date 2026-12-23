import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const PASSWORD = "office secret 42"; // the same as lock.spec.ts

type Item = { id: string; kind: string; text: string; x: number; y: number; w: number; h: number; from_id: string | null; to_id: string | null; style: Record<string, unknown> };
const make = async (request: APIRequestContext, title: string, items: object[] = []) => {
  const b = (await (await request.post("/api/boards", { data: { title: `${title} ${Date.now().toString(36)}` } })).json()) as { id: string };
  if (items.length) expect((await request.post(`/api/boards/${b.id}/changes`, { data: { upserts: items } })).ok()).toBe(true);
  return b.id;
};
const load = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/boards/${id}`)).json()).items as Item[]).sort((a, b) => a.id.localeCompare(b.id));
const boxes = async (request: APIRequestContext, id: string) => (await load(request, id)).filter((i) => i.kind === "shape").map((i) => i.text).sort();
const open = async (page: Page, id: string) => {
  await page.addInitScript(() => localStorage.setItem("ppos-board-smart", "1"));
  await page.goto(`/#/boards/${id}`);
  await expect(page.locator(".board-stage")).toBeVisible();
};
const panel = (page: Page, name = "Draw") => page.getByRole("complementary", { name, exact: true });
const writing = (page: Page) => page.getByLabel("What to draw", { exact: true });
const preview = (page: Page) => page.getByTestId("draw-preview");
const shape = (page: Page, words: string) => page.locator(".board-stage .b-item.b-shape", { hasText: words });
const FLOW = "Order -> Check?\nCheck? -> Ship: yes\nCheck? -> Tell customer: no";

test.afterEach(async ({ request }) => void (await request.post("/api/lock/lock")));

test("words are typed, previewed, placed in a free place as one step, and undone", async ({ page, request }) => {
  const id = await make(request, "Draw", [{ id: "old", kind: "sticky", x: 420, y: 200, w: 200, h: 200, z: 1, text: "Was here", color: "yellow" }]);
  await open(page, id);
  await page.getByRole("button", { name: "Draw", exact: true }).click();
  await expect(writing(page)).toBeFocused();
  await expect(panel(page).getByRole("button", { name: "Place" })).toBeDisabled();
  await writing(page).pressSequentially(`${FLOW}\nShip ->`);
  await expect(panel(page).getByRole("status")).toHaveText("4 boxes, 3 arrows");
  await expect(preview(page).locator(".b-draw-ghost-box")).toHaveCount(4);
  await expect(preview(page).locator(".b-draw-ghost-arrow")).toHaveCount(3);
  // the line that is not understood is named, and the rest draws
  await expect(panel(page).getByRole("list", { name: "Lines not understood" })).toContainText("Line 4 “Ship ->”: an arrow needs a box on both sides");
  await panel(page).getByRole("button", { name: /Line 4/ }).click();
  expect(await writing(page).evaluate((e: HTMLTextAreaElement) => e.value.slice(e.selectionStart, e.selectionEnd))).toBe("Ship ->");
  expect(await load(request, id)).toHaveLength(1); // nothing is added by looking

  await panel(page).getByRole("button", { name: "Right" }).click();
  await expect(writing(page)).toHaveValue(/^LR\n/);
  await panel(page).getByRole("button", { name: "Auto" }).click();

  // closed and opened again, the text is still there
  await page.keyboard.press("Escape");
  await expect(panel(page)).toBeHidden();
  await page.keyboard.press("Control+k");
  await page.keyboard.type("draw a diagram");
  await page.getByRole("option", { name: "Draw a diagram" }).click();
  await expect(writing(page)).toHaveValue(`${FLOW}\nShip ->`);
  await writing(page).press("Control+Enter");
  await expect(panel(page)).toBeHidden();
  await expect(preview(page)).toHaveCount(0);
  await expect(page.locator(".board-stage .b-shape")).toHaveCount(4);
  await expect.poll(() => boxes(request, id)).toEqual(["Check?", "Order", "Ship", "Tell customer"]);
  const placed = await load(request, id);
  const shapes = placed.filter((i) => i.kind === "shape");
  expect(new Set(shapes.map((i) => i.style.group)).size).toBe(1);
  expect(placed.filter((i) => i.kind === "connector").map((c) => [c.text, c.style.fit]).sort()).toEqual([["", 1], ["no", 1], ["yes", 1]]);
  // beside what was there, not on it, and in sight
  const old = placed.find((i) => i.id === "old")!;
  for (const s of shapes) expect(s.x < old.x + old.w && s.x + s.w > old.x && s.y < old.y + old.h && s.y + s.h > old.y).toBe(false);
  for (const s of shapes) await expect(page.locator(`.board-stage [data-item="${s.id}"]`)).toBeInViewport();

  // what was just laid out needs no suggestion to tidy it
  await page.waitForTimeout(1600);
  await expect(page.locator(".b-smart-chip")).toHaveCount(0);

  await page.keyboard.press("Control+z");
  await expect.poll(async () => (await load(request, id)).length).toBe(1);
  await page.keyboard.press("Control+Shift+z");
  await expect.poll(async () => (await load(request, id)).length).toBe(8);
});

test("a drawing is changed by its text; what was moved and written by hand stays, after a reload too", async ({ page, request }) => {
  const id = await make(request, "Edit");
  await open(page, id);
  await page.getByRole("button", { name: "Draw", exact: true }).click();
  await writing(page).fill(FLOW);
  await panel(page).getByRole("button", { name: "Place" }).click();
  await expect.poll(async () => (await load(request, id)).length).toBe(7);

  // move one box by hand and write in another
  const ship = shape(page, "Ship");
  await page.keyboard.press("Escape");
  await ship.click({ modifiers: ["Control"] });
  const r = (await ship.boundingBox())!;
  await page.mouse.move(r.x + r.width / 2, r.y + 10);
  await page.mouse.down();
  await page.mouse.move(r.x + r.width / 2 - 260, r.y + 130, { steps: 4 });
  await page.mouse.up();
  await shape(page, "Order").dblclick();
  await page.getByLabel("Edit text").fill("Order by phone");
  await page.keyboard.press("Escape");
  await expect.poll(() => boxes(request, id)).toContain("Order by phone");
  const before = await load(request, id);
  const where = (list: Item[], words: string) => list.find((i) => i.text === words)!;

  await page.reload();
  await page.keyboard.press("Escape");
  await shape(page, "Check?").click();
  await page.getByRole("button", { name: "Edit drawing" }).click();
  await expect(writing(page)).toHaveValue(FLOW);
  await expect(panel(page, "Draw").getByRole("button", { name: "Update" })).toBeDisabled();
  await writing(page).fill("Order -> Check?\nCheck? -> Ship: always\nShip -> Invoice");
  await expect(panel(page).getByRole("status")).toContainText("1 new box, 1 box removed (marked red), arrows updated");
  await expect(preview(page).locator(".b-draw-ghost-gone")).toHaveCount(1);
  await expect(preview(page).locator(".b-draw-ghost-box.new")).toHaveText("Invoice");
  expect(await load(request, id)).toEqual(before);
  await panel(page).getByRole("button", { name: "Update" }).click();
  await expect.poll(() => boxes(request, id)).toEqual(["Check?", "Invoice", "Order by phone", "Ship"]);
  const after = await load(request, id);
  for (const words of ["Order by phone", "Check?", "Ship"]) expect([where(after, words).x, where(after, words).y]).toEqual([where(before, words).x, where(before, words).y]);
  expect(after.filter((i) => i.kind === "connector").map((c) => c.text).sort()).toEqual(["", "", "always"]);
  expect(where(after, "Invoice").style.group).toBe(where(after, "Ship").style.group);

  // one step back is the drawing as it was
  await page.keyboard.press("Control+z");
  await expect.poll(async () => (await load(request, id)).map((i) => i.text).sort()).toEqual(before.map((i) => i.text).sort());
  await page.reload();
  await expect(shape(page, "Tell customer")).toBeVisible();
});

test("a locked board keeps the text of its drawing to itself", async ({ page, request }) => {
  const s = (await (await request.get("/api/lock")).json()) as { configured: boolean };
  await request.post(s.configured ? "/api/lock/unlock" : "/api/lock/setup", { data: { password: PASSWORD } });
  const id = await make(request, "Locked draw");
  expect((await request.post(`/api/boards/${id}/lock`)).status()).toBe(200);
  await open(page, id);
  await page.getByRole("button", { name: "Draw", exact: true }).click();
  await writing(page).fill("Dormouse -> SECRET gift");
  await panel(page).getByRole("button", { name: "Place" }).click();
  await expect.poll(async () => (await load(request, id)).length).toBe(3);
  await expect(page.locator(".board-save")).toHaveText("Saved");
  expect(await page.evaluate(() => [localStorage, sessionStorage].some((x) => Object.keys(x).some((k) => /SECRET/.test(x.getItem(k) ?? ""))))).toBe(false);
  await page.keyboard.press("Escape");
  await shape(page, "Dormouse").click();
  await page.getByRole("button", { name: "Edit drawing" }).click();
  await expect(writing(page)).toHaveValue("Dormouse -> SECRET gift");
  await writing(page).fill("Dormouse -> SECRET gift -> SECRET party");

  await request.post("/api/lock/lock");
  await page.reload();
  await expect(page.getByRole("button", { name: "Draw", exact: true })).toHaveCount(0);
  expect(await page.content()).not.toContain("SECRET");
  expect((await request.get(`/api/boards/${id}`)).ok()).toBe(false);
});

test("a save that fails keeps the drawing and sends it again", async ({ page, request }) => {
  const id = await make(request, "Failing");
  await open(page, id);
  let failing = true;
  await page.route("**/api/boards/*/changes", (route) => (failing ? route.fulfill({ status: 500, body: "{}" }) : route.continue()));
  await page.getByRole("button", { name: "Draw", exact: true }).click();
  await writing(page).fill("A -> B");
  await panel(page).getByRole("button", { name: "Place" }).click();
  await expect(page.locator(".board-save")).toHaveText("Not saved");
  await expect(page.locator(".board-stage .b-shape")).toHaveCount(2);
  expect(await load(request, id)).toHaveLength(0);
  failing = false;
  await expect(page.locator(".board-save")).toHaveText("Saved", { timeout: 20_000 });
  await page.reload();
  await expect(page.locator(".board-stage .b-shape")).toHaveCount(2);
});

test("with Smart drawing off there is no Draw", async ({ page, request }) => {
  const id = await make(request, "Off");
  await page.goto(`/#/boards/${id}`);
  await expect(page.locator(".board-stage")).toBeVisible();
  await expect(page.getByRole("button", { name: "Draw", exact: true })).toHaveCount(0);
  await page.keyboard.press("Control+k");
  await page.keyboard.type("draw a diagram");
  await expect(page.getByRole("option", { name: "Draw a diagram" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("checkbox", { name: "Smart drawing" }).check();
  await expect(page.getByRole("button", { name: "Draw", exact: true })).toBeVisible();
});

test("another window changes the drawing while it is being edited: the text takes it in and says so", async ({ page, context, request }) => {
  const id = await make(request, "Two windows");
  await open(page, id);
  await page.getByRole("button", { name: "Draw", exact: true }).click();
  await writing(page).fill("A -> B");
  await panel(page).getByRole("button", { name: "Place" }).click();
  await expect.poll(async () => (await load(request, id)).length).toBe(3);
  const edit = async (p: Page) => {
    await p.keyboard.press("Escape");
    await shape(p, "A").click();
    await p.getByRole("button", { name: "Edit drawing" }).click();
  };
  await edit(page);
  await writing(page).fill("A -> B\nA -> Mine");

  const other = await context.newPage();
  await open(other, id);
  await edit(other);
  await writing(other).fill("A -> B\nB -> Theirs");
  await panel(other).getByRole("button", { name: "Update" }).click();
  await expect.poll(async () => boxes(request, id)).toEqual(["A", "B", "Theirs"]);
  await other.close();

  await writing(page).fill("%% mine\nA -> B\nA -> Mine\nhalf ->");
  await expect(panel(page).getByText("changed in another window")).toBeVisible({ timeout: 15_000 });
  await expect(writing(page)).toHaveValue("%% mine\nA -> B\nA -> Mine\nhalf ->"); // never changed unasked
  await expect(preview(page).locator(".b-draw-ghost-gone")).toHaveCount(0); // and nothing of theirs is marked to go
  await panel(page).getByRole("button", { name: "Take in their changes" }).click();
  await expect(writing(page)).toHaveValue("%% mine\nA -> B\nA -> Mine\nhalf ->\nB -> Theirs");
  await writing(page).press("Control+z");
  await expect(writing(page)).toHaveValue("%% mine\nA -> B\nA -> Mine\nhalf ->");
  // taken back: their box is unseen again, the notice returns and nothing of theirs is marked
  await expect(panel(page).getByText("changed in another window")).toBeVisible();
  await expect(preview(page).locator(".b-draw-ghost-gone")).toHaveCount(0);
  await writing(page).press("Control+Shift+z");
  await expect(writing(page)).toHaveValue(/B -> Theirs$/);
  await panel(page).getByRole("button", { name: "Update" }).click();
  await expect.poll(async () => boxes(request, id)).toEqual(["A", "B", "Mine", "Theirs"]);
});
