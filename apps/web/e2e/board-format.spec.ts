import { expect, test, type APIRequestContext } from "@playwright/test";

test.use({ serviceWorkers: "block" });

type Item = { id: string; text: string; x: number; style: Record<string, unknown>; updated_at?: string };
const load = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/boards/${id}`)).json()).items as Item[]).sort((a, b) => a.id.localeCompare(b.id));
const sticky = (id: string, x: number, text: string) => ({ id, kind: "sticky", x, y: 200, w: 240, h: 200, z: 1, text, color: "blue" });
const LIST = "Trip **soon**\n- [ ] Book\n- [x] Pay\n* Pack";
const LINKS = "[the plan](https://x.example/plan)\njavascript:alert(1)\n[no](javascript:alert(1))";

test("B-058: formatted text is shown, ticked, edited and linked; the stored text stays plain and opening changes nothing", async ({ page, request, context }) => {
  await context.route("https://x.example/**", (r) => r.fulfill({ contentType: "text/html", body: "<title>Plan</title>" }));
  const b = (await (await request.post("/api/boards", { data: { title: `Format ${Date.now().toString(36)}` } })).json()) as { id: string };
  await request.post(`/api/boards/${b.id}/changes`, { data: { upserts: [sticky("a", 200, LIST), sticky("b", 500, LINKS), sticky("c", 800, "one\ntwo")] } });
  const before = await load(request, b.id);
  const text = async (n: number) => (await load(request, b.id))[n]!.text;
  await page.goto(`/#/boards/${b.id}`);
  const item = (id: string) => page.locator(`[data-item="${id}"]`);
  await expect(item("a").locator("b")).toHaveText("soon");
  await expect(item("a").getByRole("checkbox", { name: "Pay" })).toBeChecked();
  await expect(item("a").locator(".b-text")).not.toContainText("*");
  await expect(item("b").getByRole("link")).toHaveCount(1);
  await expect(item("b")).toContainText("[no](javascript:alert(1))");

  // opened, opened for editing and closed again: nothing is written
  await item("a").locator("b").dblclick();
  await expect(page.getByLabel("Edit text")).toHaveValue(LIST);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(1200);
  expect(await load(request, b.id)).toEqual(before);

  // a tick changes one character and is undone as one step
  await item("a").getByRole("checkbox", { name: "Book" }).click();
  await expect.poll(() => text(0)).toBe(LIST.replace("[ ]", "[x]"));
  await page.keyboard.press("Control+z");
  await expect.poll(() => text(0)).toBe(LIST);

  // a link opens in a tab that knows nothing of this one; dragging by it only moves the item
  const link = item("b").getByRole("link");
  const [tab] = await Promise.all([context.waitForEvent("page"), link.click()]);
  await tab.waitForURL("https://x.example/plan");
  expect(await tab.evaluate(() => [window.opener, document.referrer])).toEqual([null, ""]);
  await tab.close();
  const r = (await link.boundingBox())!;
  await page.mouse.move(r.x + 10, r.y + 5);
  await page.mouse.down();
  await page.mouse.move(r.x + 40, r.y + 60, { steps: 4 });
  await page.mouse.up();
  await expect.poll(async () => (await load(request, b.id))[1]!.x).not.toBe(500);
  expect(context.pages()).toHaveLength(1);
  await page.keyboard.press("Control+z");

  // while editing: bold for the chosen word, Enter goes on with the list
  await item("c").dblclick();
  const box = page.getByLabel("Edit text");
  await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(0, 3));
  await page.keyboard.press("Control+b");
  await expect(box).toHaveValue("**one**\ntwo");
  await box.press("Control+End");
  await page.getByRole("toolbar", { name: "Text format" }).getByRole("button", { name: "Checklist" }).click();
  await expect(box).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.type("three");
  await expect(box).toHaveValue("**one**\n- [ ] two\n- [ ] three");
  await page.keyboard.press("Escape");
  await expect.poll(() => text(2)).toBe("**one**\n- [ ] two\n- [ ] three");

  // whole items: alignment is a setting, not text
  await item("c").locator("b").click();
  await page.getByRole("toolbar", { name: "Selection" }).getByRole("button", { name: "Text left: change to centre" }).click();
  await expect(item("c").locator(".b-text")).toHaveCSS("text-align", "center");
  await expect.poll(async () => (await load(request, b.id))[2]!.style.align).toBe("center");
  expect(await text(2)).toBe("**one**\n- [ ] two\n- [ ] three");
});

test("on a phone the zoom bar does not cover the board tools", async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  const b = (await (await request.post("/api/boards", { data: { title: "Phone" } })).json()) as { id: string };
  await page.goto(`/#/boards/${b.id}`);
  const tools = page.getByRole("toolbar", { name: "Board tools" });
  await tools.getByRole("button", { name: "Redo" }).click(); // scrolled into view, and nothing lies on it
  const t = (await tools.boundingBox())!;
  const z = (await page.locator(".b-zoom").boundingBox())!;
  expect(z.y + z.height).toBeLessThanOrEqual(t.y);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
});

test("a tick on a locked board: nothing readable stays when the lock closes, and the tick is saved after unlocking", async ({ page, request }) => {
  const password = "office secret 42"; // the same as lock.spec.ts
  const b = (await (await request.post("/api/boards", { data: { title: "Locked list" } })).json()) as { id: string };
  await request.post(`/api/boards/${b.id}/changes`, { data: { upserts: [sticky("a", 200, "- [ ] SECRET **plan**\nhttps://x.example/SECRET")] } });
  const { configured } = (await (await request.get("/api/lock")).json()) as { configured: boolean };
  await request.post(configured ? "/api/lock/unlock" : "/api/lock/setup", { data: { password } });
  expect((await request.post(`/api/boards/${b.id}/lock`)).status()).toBe(200);
  await page.goto(`/#/boards/${b.id}`);
  const tick = page.getByRole("checkbox", { name: "SECRET plan" });
  await expect(tick).toBeVisible();
  await request.post("/api/lock/lock");
  await tick.click();
  await expect(page.getByRole("region", { name: "Locked board" })).toBeVisible({ timeout: 15_000 });
  expect(await page.evaluate(() => [document.documentElement.outerHTML, JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage })].some((s) => s.includes("SECRET")))).toBe(false);
  const dialog = page.getByRole("dialog", { name: "Unlock" });
  await dialog.getByLabel(/^Password/).fill(password);
  await dialog.getByRole("button", { name: /Unlock/ }).click();
  await expect.poll(async () => JSON.stringify((await (await request.get(`/api/boards/${b.id}`)).json()).items ?? []), { timeout: 15_000 }).toContain("- [x] SECRET **plan**");
});
