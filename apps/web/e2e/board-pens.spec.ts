import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

type Item = { id: string; kind: string; text: string; color: string; z: number; style: Record<string, unknown> };

async function open(page: Page, request: APIRequestContext, upserts: object[] = [], url = "/#/boards/") {
  const b = (await (await request.post("/api/boards", { data: { title: `Pens ${Date.now().toString(36)}` } })).json()) as { id: string };
  if (upserts.length) expect((await request.post(`/api/boards/${b.id}/changes`, { data: { upserts } })).status()).toBe(200);
  await page.goto(`${url}${b.id}`);
  await page.getByRole("toolbar", { name: "Board tools" }).waitFor();
  return b.id;
}
const load = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/boards/${id}`)).json()).items as Item[]).filter((i) => i.kind === "drawing");
const saved = (page: Page) => expect(page.locator(".board-save")).toHaveText("Saved");
async function draw(page: Page, from: [number, number], to: [number, number], hold = 0) {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move((from[0] + to[0]) / 2, (from[1] + to[1]) / 2 + 3, { steps: 5 });
  await page.mouse.move(...to, { steps: 5 });
  if (hold) await page.waitForTimeout(hold);
  await page.mouse.up();
}
const panel = (page: Page) => page.getByRole("toolbar", { name: "Pens" });

test("B-064: pens, a straight line, the marker and the eraser, each one undo step", async ({ page, request }) => {
  const id = await open(page, request, [{ id: "s", kind: "sticky", x: 100, y: 100, w: 180, h: 140, z: 1, text: "Under the marker", color: "yellow" }]);
  await page.getByRole("button", { name: "Pen (draw freehand) (P)" }).click();
  await panel(page).getByRole("button", { name: "Thick pen" }).click();
  await panel(page).getByRole("button", { name: "Pen colour #d93f3f" }).click();
  await draw(page, [500, 300], [800, 320]);
  await draw(page, [500, 400], [800, 420], 800); // held: a straight line
  await panel(page).getByRole("button", { name: "Marker", exact: true }).click();
  await draw(page, [500, 500], [800, 500]);
  await expect(page.locator(".b-drawing")).toHaveCount(3);
  await expect(page.locator(".b-drawing.marker")).toHaveCount(1);
  await saved(page);
  const made = (await load(request, id)).sort((a, b) => a.z - b.z);
  expect(made[0]).toMatchObject({ color: "#d93f3f", style: { stroke: 6, smooth: 1 } });
  expect(made[1]!.text.split(" ")).toHaveLength(2);
  expect(made[2]!.style.pen).toBe("marker");

  await panel(page).getByRole("button", { name: "Eraser" }).click();
  await draw(page, [650, 270], [650, 440]); // across the first two
  await expect(page.locator(".b-drawing")).toHaveCount(1);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.locator(".b-drawing")).toHaveCount(3);
  await saved(page);
  expect(await load(request, id)).toHaveLength(3);

  // the pen and its width are remembered; the eraser is not
  await page.reload();
  await page.getByRole("button", { name: "Pen (draw freehand) (P)" }).click();
  await expect(panel(page).getByRole("button", { name: "Marker", exact: true })).toHaveAttribute("aria-pressed", "true");
  if (process.env.SHOTS) {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.screenshot({ path: `${process.env.SHOTS}/pens-light.png` });
    await panel(page).getByRole("button", { name: "Thick pen" }).click();
    await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
    await page.screenshot({ path: `${process.env.SHOTS}/pens-dark.png` });
  }
});

test("B-064: drawing over a slide stays apart from the board unless it is kept", async ({ page, request }) => {
  const id = await open(page, request, [{ id: "f", kind: "frame", x: 0, y: 0, w: 960, h: 540, z: -1, text: "One", color: "gray" }]);
  await page.getByRole("button", { name: "Present", exact: true }).click();
  await page.keyboard.press("d");
  const ink = page.getByTestId("slide-ink");
  await expect(ink).toHaveClass(/on/);
  await draw(page, [500, 300], [800, 320]);
  await expect(ink.locator(".b-drawing")).toHaveCount(1);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/pens-presenting.png` });
  await page.keyboard.press("Escape"); // out of drawing, not out of the show
  await expect(ink).not.toHaveClass(/on/);
  await page.getByRole("button", { name: "Keep on board" }).click();
  await expect(ink.locator(".b-drawing")).toHaveCount(0);
  await page.keyboard.press("d");
  await draw(page, [500, 400], [800, 420]);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.getByText("Drawings over the slides were not kept")).toBeVisible();
  await saved(page);
  expect(await load(request, id)).toHaveLength(1);
});

test("B-064: the pens work in a share view", async ({ page, request }) => {
  const id = await open(page, request, [], "/?share=");
  await page.getByRole("button", { name: "Pen (draw freehand) (P)" }).click();
  await panel(page).getByRole("button", { name: "Medium pen" }).click();
  await draw(page, [500, 300], [800, 320]);
  await expect(page.locator(".b-drawing")).toHaveCount(1);
  await saved(page);
  expect(await load(request, id)).toHaveLength(1);
});

test("B-064: with 500 strokes a new one and the eraser stay quick", async ({ page, request }) => {
  const strokes = Array.from({ length: 500 }, (_, n) => {
    const text = Array.from({ length: 80 }, (_, k) => `${k * 2},${(k % 4) * 3}`).join(" ");
    return { id: `d${n}`, kind: "drawing", x: (n % 10) * 180, y: Math.floor(n / 10) * 24, w: 158, h: 9, z: n, text, color: "#3b3b45", style: { vw: 158, vh: 9, stroke: 3, smooth: 1 } };
  });
  await open(page, request, strokes);
  await expect(page.locator(".b-drawing")).toHaveCount(500);
  await page.getByRole("button", { name: "Pen (draw freehand) (P)" }).click();
  await panel(page).getByRole("button", { name: "Medium pen" }).click();
  await page.mouse.move(400, 300);
  await page.mouse.down();
  const started = Date.now();
  for (let k = 0; k < 60; k++) await page.mouse.move(400 + k * 5, 300 + (k % 2) * 4);
  const took = Date.now() - started;
  await page.mouse.up();
  console.log(`60 pen moves over 500 strokes: ${took} ms`);
  expect(took).toBeLessThan(4000);
  await expect(page.locator(".b-drawing")).toHaveCount(501);
});

test("strokes on a locked board: drawn, erased and undone as before, gone while the lock is closed, the same after it", async ({ page, request }) => {
  const password = "office secret 42"; // the same as lock.spec.ts
  const { configured } = (await (await request.get("/api/lock")).json()) as { configured: boolean };
  await request.post(configured ? "/api/lock/unlock" : "/api/lock/setup", { data: { password } });
  // one stroke from before the new pens, one with pressure
  const old = { id: "old", kind: "drawing", x: 40, y: 40, w: 90, h: 30, z: 1, text: "0,0 40.5,30 90,12.5", color: "#3b3b45", style: { vw: 90, vh: 30, stroke: 3 } };
  const pressed = { ...old, id: "pressed", y: 120, style: { ...old.style, smooth: 1, press: "159" } };
  const id = await open(page, request, [old, pressed]);
  expect((await request.post(`/api/boards/${id}/lock`)).ok()).toBe(true);
  await page.reload();
  await page.getByRole("button", { name: "Pen (draw freehand) (P)" }).click();
  await panel(page).getByRole("button", { name: "Thin pen" }).click();
  await draw(page, [600, 500], [800, 520]);
  await expect(page.locator(".b-drawing")).toHaveCount(3);
  await panel(page).getByRole("button", { name: "Eraser" }).click();
  await draw(page, [700, 460], [700, 560]);
  await expect(page.locator(".b-drawing")).toHaveCount(2);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.locator(".b-drawing")).toHaveCount(3);
  await saved(page);
  const lines = () => page.locator(".b-draw").evaluateAll((all) => all.map((s) => s.innerHTML).sort());
  const before = await lines();
  await request.post("/api/lock/lock");
  await page.reload();
  await expect(page.getByRole("region", { name: "Locked board" })).toBeVisible();
  await expect(page.locator(".b-draw")).toHaveCount(0);
  expect((await request.get(`/api/boards/${id}`)).status()).toBe(423);
  await request.post("/api/lock/unlock", { data: { password } });
  await page.reload();
  await expect(page.locator(".b-draw")).toHaveCount(3);
  expect(await lines()).toEqual(before);
  expect((await load(request, id)).find((i) => i.id === "pressed")).toMatchObject({ text: old.text, style: { press: "159" } });
  expect((await request.delete(`/api/boards/${id}/lock`)).ok()).toBe(true);
  await request.post("/api/lock/lock");
});

/** Everything the page holds or stores that could have a point in it. */
const everywhere = (page: Page) =>
  page.evaluate(async () => {
    const out = [document.documentElement.outerHTML, ...[localStorage, sessionStorage].flatMap((s) => Object.keys(s).map((k) => `${k}=${s.getItem(k)}`))];
    for (const db of await indexedDB.databases()) {
      const d = await new Promise<IDBDatabase>((ok, no) => {
        const o = indexedDB.open(db.name!);
        o.onsuccess = () => ok(o.result);
        o.onerror = () => no(o.error);
      });
      for (const s of Array.from(d.objectStoreNames)) out.push(JSON.stringify(await new Promise((ok) => (d.transaction(s).objectStore(s).getAll().onsuccess = (e) => ok((e.target as IDBRequest).result)))));
      d.close();
    }
    return out.join("\n");
  });

test("the lock closes while a stroke is drawn: no point stays, and copied strokes cannot be pasted elsewhere", async ({ page, request }) => {
  const password = "office secret 42";
  const { configured } = (await (await request.get("/api/lock")).json()) as { configured: boolean };
  await request.post(configured ? "/api/lock/unlock" : "/api/lock/setup", { data: { password } });
  const stroke = { id: "known", kind: "drawing", x: 40, y: 40, w: 90, h: 30, z: 1, text: "0,0 41.7,28.3 90,12.9", color: "#3b3b45", style: { vw: 90, vh: 30, stroke: 3 } };
  const id = await open(page, request, [stroke]);
  expect((await request.post(`/api/boards/${id}/lock`)).ok()).toBe(true);
  await page.reload();
  await expect(page.locator(".b-draw")).toHaveCount(1);
  expect(await everywhere(page)).toContain("41.7,28.3");

  // the pointer is still down when the lock closes
  await page.getByRole("button", { name: "Pen (draw freehand) (P)" }).click();
  await page.mouse.move(600, 500);
  await page.mouse.down();
  await page.mouse.move(700, 530, { steps: 6 });
  await expect(page.locator(".b-pen-draft")).toHaveCount(1);
  await request.post("/api/lock/lock");
  await expect(page.getByRole("region", { name: "Locked board" })).toBeVisible({ timeout: 15_000 });
  await page.mouse.up();
  const held = await everywhere(page);
  expect(held).not.toContain("41.7,28.3");
  expect(held).not.toMatch(/\d,\d+(\.\d+)? \d+(\.\d+)?,\d/); // nor any other row of points
  await expect(page.locator(".b-draw, .b-pen-draft")).toHaveCount(0);

  // after unlocking the pen is not still down
  await request.post("/api/lock/unlock", { data: { password } });
  await page.reload();
  await page.locator('[data-item="known"]').waitFor();
  expect(await load(request, id)).toHaveLength(1);
  await page.locator(".board-stage").click({ position: { x: 900, y: 600 } });
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Control+c");
  // on to a board that is not locked, without loading the page again: with the lock open it can be pasted ...
  const other = (await (await request.post("/api/boards", { data: { title: "Open board" } })).json()) as { id: string };
  await page.evaluate((b) => (window.location.hash = `#/boards/${b}`), other.id);
  await expect(page.locator(".board-title")).toHaveValue("Open board");
  await page.locator(".board-stage").click({ position: { x: 900, y: 600 } });
  await page.keyboard.press("Control+v");
  await expect(page.locator(".b-draw")).toHaveCount(1);
  await page.keyboard.press("Control+z");
  await expect(page.locator(".b-draw")).toHaveCount(0);
  await saved(page);
  // ... and once it is closed, not any more
  await request.post("/api/lock/lock");
  const seen = page.waitForResponse((r) => r.url().endsWith("/api/lock") && r.request().method() === "GET", { timeout: 20_000 });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await seen;
  await page.waitForTimeout(500);
  await page.keyboard.press("Control+v");
  await page.waitForTimeout(700);
  await expect(page.locator(".b-draw")).toHaveCount(0);
  expect(await load(request, other.id)).toHaveLength(0);
});
