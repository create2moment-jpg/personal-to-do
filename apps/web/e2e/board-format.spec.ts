import { expect, test, type APIRequestContext } from "@playwright/test";
import { TEXT_TOOLS } from "../src/lib/textFormat";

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
  await expect(page.getByLabel("Edit text").locator(".b-f-bold")).toHaveText("soon"); // the look is shown, the marks are not
  await expect(page.getByLabel("Edit text").locator(".b-hid").first()).toBeHidden();
  await page.keyboard.press("End");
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

  // while editing: the keys, and Enter goes on with the list
  await item("c").dblclick();
  const box = page.getByLabel("Edit text");
  const bar = page.getByRole("toolbar", { name: "Text format" });
  await expect(box).toBeFocused();
  await page.waitForTimeout(250); // just after the focus came, the editor takes a jump to the start for the browser's own reset
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("Shift+End");
  await page.keyboard.press("Control+b");
  await expect(box.locator(".b-f-bold").filter({ hasText: "one" })).toHaveCount(1);
  await expect(bar.getByRole("button", { name: "Bold" })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Control+End");
  await bar.getByRole("button", { name: TEXT_TOOLS.numbers.label }).click();
  await expect(box).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.type("three ");
  await page.keyboard.press("Control+i");
  await page.keyboard.type("now");
  await page.keyboard.press("Control+i");
  await page.keyboard.type(" ok");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Escape");
  await expect.poll(() => text(2)).toBe("**one**\n1. two\n  2. three *now* ok");
  await page.keyboard.press("Control+z"); // on the board the whole edit is one step
  await expect.poll(() => text(2)).toBe("one\ntwo");

  // a link by its key; a bad address is refused and the words stay
  await item("c").dblclick();
  await page.waitForTimeout(250); // just after the focus came, the editor takes a jump to the start for the browser's own reset
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("Shift+End");
  await page.keyboard.press("Control+k");
  const address = page.getByLabel("Link address");
  await expect(address).toBeFocused();
  await address.fill("javascript:alert(1)");
  await page.keyboard.press("Enter");
  await expect(bar.getByRole("alert")).toBeVisible();
  await address.fill("x.example/one");
  await page.keyboard.press("Enter");
  await expect(box).toBeFocused();
  await page.keyboard.press("Escape");
  await expect.poll(() => text(2)).toBe("[one](https://x.example/one)\ntwo");
});

test("B-058: font, size, colour and place belong to the item, show while editing, and are cleared without touching a word", async ({ page, request }) => {
  const b = (await (await request.post("/api/boards", { data: { title: "Look" } })).json()) as { id: string };
  const words = "Plan **soon**\n- [x] Pay";
  await request.post(`/api/boards/${b.id}/changes`, { data: { upserts: [sticky("a", 300, words)] } });
  await page.goto(`/#/boards/${b.id}`);
  const item = page.locator('[data-item="a"]');
  const style = async () => (await load(request, b.id))[0]!.style;
  await item.click({ position: { x: 120, y: 170 } });
  await page.getByRole("toolbar", { name: "Selection" }).getByRole("button", { name: "Text format" }).click();
  const panel = page.getByRole("toolbar", { name: "Text format" });
  await panel.getByRole("button", { name: "Font Mono" }).click();
  await panel.getByRole("button", { name: "Text size large", exact: true }).click();
  await panel.getByRole("button", { name: "Text colour red" }).click();
  await panel.getByRole("button", { name: TEXT_TOOLS.center.label, exact: true }).click();
  await panel.getByRole("button", { name: TEXT_TOOLS.bottom.label, exact: true }).click();
  await expect.poll(style).toEqual({ font: "mono", size: "l", textColor: "red", align: "center", valign: "bottom" });
  const shown = item.locator(".b-text");
  await expect(shown).toHaveCSS("text-align", "center");
  await expect(shown).toHaveCSS("font-family", /mono/i);
  expect((await shown.boundingBox())!.y).toBeGreaterThan((await item.boundingBox())!.y + 60);
  // the same while it is edited
  await item.dblclick({ position: { x: 120, y: 20 } });
  const box = page.getByLabel("Edit text");
  await expect(box).toHaveCSS("font-family", /mono/i);
  await expect(box).toHaveCSS("color", await page.evaluate(() => {
    const e = document.body.appendChild(Object.assign(document.createElement("i"), { className: "tf-paper" }));
    e.style.color = "var(--tf-red)";
    return getComputedStyle(e).color;
  }));
  await page.keyboard.press("Escape");
  await page.reload();
  await item.click({ position: { x: 120, y: 20 } });
  await page.getByRole("toolbar", { name: "Selection" }).getByRole("button", { name: "Text format" }).click();
  await panel.getByRole("button", { name: TEXT_TOOLS.clear.label }).click();
  await expect.poll(async () => (await load(request, b.id))[0]).toMatchObject({ text: "Plan soon\n- [x] Pay", style: {} });
  expect(await style()).toEqual({});
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  await expect.poll(async () => (await load(request, b.id))[0]!.text).toBe(words);
});

test("typing, deleting and pasting in a formatted text never leaves half a mark or loses a word", async ({ page, request }) => {
  const b = (await (await request.post("/api/boards", { data: { title: "Typing" } })).json()) as { id: string };
  await request.post(`/api/boards/${b.id}/changes`, { data: { upserts: [sticky("a", 300, "x **b**\n- one\n\n  odd  spaces ")] } });
  await page.goto(`/#/boards/${b.id}`);
  await page.locator('[data-item="a"]').dblclick();
  const box = page.getByLabel("Edit text");
  await expect(box).toBeFocused();
  await page.waitForTimeout(250); // just after the focus came, the editor takes a jump to the start for the browser's own reset
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("End");
  await page.keyboard.press("Backspace"); // the bold letter goes with its marks
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Home");
  await page.keyboard.press("Backspace"); // the point becomes an ordinary line
  await page.keyboard.press("Control+End");
  await page.waitForTimeout(100); // a real paste comes with a key press, which brings the caret up to date
  await page.evaluate(() => {
    const d = new DataTransfer();
    d.setData("text/plain", "p1\r\np2 **p**");
    d.setData("text/html", "<h1>other</h1>");
    document.activeElement!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: d, bubbles: true, cancelable: true }));
  });
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await load(request, b.id))[0]!.text).toBe("x \none\n\n  odd  spaces p1\np2 **p**");
});

test("typing a bold phrase: spaces, Backspace and Enter in it, and marks nobody used are gone again", async ({ page, request }) => {
  const b = (await (await request.post("/api/boards", { data: { title: "Phrase" } })).json()) as { id: string };
  await request.post(`/api/boards/${b.id}/changes`, { data: { upserts: [sticky("a", 300, "a ")] } });
  await page.goto(`/#/boards/${b.id}`);
  await page.locator('[data-item="a"]').dblclick();
  const box = page.getByLabel("Edit text");
  await expect(box).toBeFocused();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Control+b");
  await page.keyboard.type("big ");
  await expect(box.locator(".b-f-bold")).toHaveText(["big "]); // still bold while the next word is on its way
  await page.keyboard.type("trip");
  await page.keyboard.press("Enter");
  await page.keyboard.type("x");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("- [ ] y");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Control+u"); // and nothing typed
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("End");
  await page.keyboard.press("Delete"); // joins the empty point
  await page.keyboard.type(" *z*, big");
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await load(request, b.id))[0]!.text).toBe("a **big trip**\n- [ ] y *z*, big");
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
  await expect(dialog).toHaveCount(0); // the password is asked for only when somebody wants in
  await page.getByRole("region", { name: "Locked board" }).getByRole("button", { name: "Unlock" }).click();
  await dialog.getByLabel(/^Password/).fill(password);
  await dialog.getByRole("button", { name: /Unlock/ }).click();
  await expect.poll(async () => JSON.stringify((await (await request.get(`/api/boards/${b.id}`)).json()).items ?? []), { timeout: 15_000 }).toContain("- [x] SECRET **plan**");
});
