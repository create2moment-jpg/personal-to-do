import { expect, type APIRequestContext, type Page, test } from "@playwright/test";

// B-180, step 4: proposals of the local model (scripts/fake_llm.py) before a conversation
const day = 86_400_000;
const at = (days: number) => new Date(Date.now() + days * day).toISOString();
const post = async <T>(request: APIRequestContext, url: string, data: unknown) => {
  const r = await request.post(url, { data });
  expect(r.ok(), await r.text()).toBeTruthy();
  return (await r.json()) as T;
};

async function useModel(request: APIRequestContext, enabled: boolean) {
  const port = process.env.PPOS_E2E_LLM_PORT ?? "11999";
  const { config } = (await (await request.get("/api/ai/config")).json()) as { config: object };
  const r = await request.put("/api/ai/config", { data: { ...config, enabled, preset: "custom", base_url: `http://127.0.0.1:${port}/v1`, model: "" } });
  expect(r.ok(), await r.text()).toBeTruthy();
}

// the other files on this server need the model as it was before
let before: object | null = null;
test.beforeAll(async ({ request }) => void (before = ((await (await request.get("/api/ai/config")).json()) as { config: object }).config));
test.afterAll(async ({ request }) => {
  const r = await request.put("/api/ai/config", { data: before });
  expect(r.ok(), await r.text()).toBeTruthy();
});

/** A one-to-one with a task handed over, and its person. */
async function oneToOne(request: APIRequestContext, stamp: number) {
  const who = `Uma ${stamp}`;
  await post(request, "/api/meetings", { title: `Sync ${stamp}`, start_at: at(2), minutes: 30, people: [who] });
  const id = ((await (await request.get("/api/people")).json()) as { id: string; name: string }[]).find((p) => p.name === who)!.id;
  await post(request, "/api/tasks", { title: `Draft ${stamp}`, with_person_id: id });
  return { who, id };
}

async function openSheet(page: Page, person: string) {
  await page.goto(`/#/people/${person}`);
  await page.getByRole("button", { name: "Prepare", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Prepare" });
  await expect(sheet.getByRole("textbox", { name: "Your own lines" })).toBeVisible();
  return sheet;
}

test("the sheet: without a model nothing; with one, asked by keyboard, each proposal with its lines, added or dismissed", async ({ page, request }) => {
  const stamp = Date.now();
  const { id } = await oneToOne(request, stamp);
  await useModel(request, false);
  let sheet = await openSheet(page, id);
  await expect(sheet.getByRole("button", { name: "Suggest" })).toHaveCount(0);

  await useModel(request, true);
  await page.reload();
  let asked = 0;
  page.on("request", (r) => void (r.url().endsWith("/api/suggest/sheet") && asked++));
  sheet = await openSheet(page, id);
  await expect(sheet.getByRole("button", { name: "Suggest" })).toBeVisible();
  expect(asked).toBe(0); // nothing starts by itself
  await sheet.getByRole("button", { name: "What is sent?" }).click();
  await expect(sheet).toContainText("These 1 line goes to fake-llm on this computer. Nothing is kept there by Personal OS.");
  await sheet.getByRole("button", { name: "Suggest" }).focus();
  await page.keyboard.press("Enter");
  const proposals = sheet.getByRole("region", { name: "Proposals" });
  const first = `How far is “Draft ${stamp}”?`;
  await expect(proposals.getByText(first)).toBeVisible();
  await expect(proposals).toContainText("Number not found in the source: in 40 days");

  await proposals.locator(".sug-text", { hasText: first }).press("Enter");
  await expect(proposals.locator(".sug-sources")).toHaveText(`Draft ${stamp}`);
  await proposals.getByRole("button", { name: `Add to your own lines: ${first}` }).press("Enter");
  await expect(sheet.getByRole("textbox", { name: "Your own lines" })).toHaveValue(first);
  await expect(proposals.getByText(first, { exact: true })).toHaveCount(0);
  // the focus is on what moved up, not lost
  await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest(".sug-sheet"))).toBe(true);
  await proposals.getByRole("button", { name: /^Dismiss:/ }).first().press("Enter");
  await expect(proposals.locator(".sug-item")).toHaveCount(0);
  await expect(sheet.getByRole("button", { name: "Suggest" })).toBeFocused();
  // nothing was made of it: no note, and the line is only in the box
  const titles = (await (await request.get("/api/notes/titles")).json()) as { title: string }[];
  expect(titles.filter((n) => n.title.includes(String(stamp)))).toEqual([]);

  // closed and opened again: gone
  await sheet.getByRole("button", { name: "Suggest" }).click();
  await expect(proposals.locator(".sug-item").first()).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Prepare", exact: true }).click();
  await expect(sheet.getByRole("textbox", { name: "Your own lines" })).toHaveValue(first);
  await expect(sheet.locator(".sug-item")).toHaveCount(0);
  const stored = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
  expect(stored).not.toContain("How far is");
});

test("while it works: Stop, a double click asks once, the page stays usable, the lock drops it", async ({ page, request }) => {
  const stamp = Date.now();
  const { id } = await oneToOne(request, stamp);
  await useModel(request, true);
  const sheet = await openSheet(page, id);
  await sheet.getByRole("textbox", { name: "Your own lines" }).fill(`take your time ${stamp}`);
  let asked = 0;
  const failed: string[] = [];
  page.on("request", (r) => void (r.url().endsWith("/api/suggest/sheet") && asked++));
  page.on("requestfailed", (r) => void (r.url().endsWith("/api/suggest/sheet") && failed.push(r.url())));

  await sheet.getByRole("button", { name: "Suggest" }).dblclick();
  await expect(sheet.getByRole("status")).toContainText("Asking");
  await expect(sheet.getByRole("button", { name: "Stop" })).toBeFocused();
  await sheet.getByRole("textbox", { name: "Your own lines" }).fill(`take your time ${stamp}, still typing`);
  await expect.poll(() => asked).toBe(1);
  await page.waitForTimeout(300);
  expect(asked).toBe(1);
  await sheet.getByRole("button", { name: "Stop" }).press("Enter");
  await expect(sheet.getByRole("button", { name: "Suggest" })).toBeFocused();
  await expect.poll(() => failed.length).toBe(1);

  await sheet.getByRole("button", { name: "Suggest" }).click();
  await expect(sheet.getByRole("status")).toContainText("Asking");
  // the lock closes (heard from another window)
  await page.evaluate(() => new BroadcastChannel("ppos-lock").postMessage({ type: "lock-closed" }));
  await expect(sheet.getByRole("button", { name: "Suggest" })).toBeVisible();
  await expect.poll(() => failed.length).toBe(2);
  await page.waitForTimeout(4500); // the model's answer would be here by now
  await expect(sheet.locator(".sug-item")).toHaveCount(0);
});

test("on a phone nothing sticks out", async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  const stamp = Date.now();
  const { id } = await oneToOne(request, stamp);
  await useModel(request, true);
  const sheet = await openSheet(page, id);
  await sheet.getByRole("button", { name: "Suggest" }).click();
  await expect(sheet.locator(".sug-item").first()).toBeVisible();
  expect(await sheet.evaluate((el) => [...el.querySelectorAll("*")].filter((x) => x.getBoundingClientRect().right > window.innerWidth + 1).length)).toBe(0);
});

const LONG = "The team can now build the whole test bench on its own, without waiting for me.";

async function talk(request: APIRequestContext, stamp: number) {
  const id = `d${Math.random().toString(36).slice(2, 14)}`;
  const day10 = new Date(Date.now() + 10 * day).toISOString().slice(0, 10);
  await post(request, "/api/dialogues", { id, title: `Talk ${stamp}`, day: day10 });
  const line = await request.post(`/api/dialogues/${id}/items`, { data: { id: `line-${stamp}`, kind: "own", text: `Test bench ${stamp}`, changed: LONG } });
  expect(line.ok(), await line.text()).toBeTruthy();
  const project = await post<{ id: string }>(request, "/api/projects", { name: `Portal ${stamp}` });
  const done = await post<{ id: string }>(request, "/api/tasks", { title: `Start page ${stamp}`, project_id: project.id });
  await request.patch(`/api/tasks/${done.id}`, { data: { status: "done" } });
  return id;
}
const content = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/dialogues/${id}`)).json()) as { content: { items: { text: string; changed: string }[] } }).content;

test("a dialogue: asked before anything is sent, allowed and taken back; no word changes without Use, with Undo", async ({ page, request }) => {
  const stamp = Date.now();
  await useModel(request, true);
  const id = await talk(request, stamp);
  await page.goto(`/#/reviews/d-${id}`);
  const bring = page.getByRole("region", { name: "What I bring" });
  const line = bring.getByRole("listitem").first();
  await line.getByRole("button", { name: `Suggest for: Test bench ${stamp}` }).press("Enter");
  const shorter = line.getByRole("button", { name: "Say it shorter" });
  await shorter.press("Enter");
  const consent = line.getByRole("group", { name: "Before anything is sent" });
  await expect(consent).toContainText("These 1 line goes to fake-llm on this computer. Nothing is kept there by Personal OS.");
  await expect(consent.getByRole("button", { name: "Allow for this dialogue" })).toBeFocused();
  await consent.getByRole("button", { name: "Not now" }).press("Enter");
  await expect(consent).toHaveCount(0);

  await shorter.press("Enter");
  await expect(consent.getByRole("button", { name: "Allow for this dialogue" })).toBeFocused();
  await page.keyboard.press("Enter");
  const result = line.getByRole("region", { name: "Shorter wording" }).filter({ hasText: "The team can now" });
  await expect(result).toBeVisible();
  await expect(shorter).toBeFocused();
  const changed = line.getByLabel("What it changed");
  await expect(changed).toHaveValue(LONG);
  expect((await content(request, id)).items[0]!.changed).toBe(LONG);
  await result.getByRole("button", { name: "Use" }).press("Enter");
  await expect(changed).toHaveValue("The team can now");
  await expect.poll(async () => (await content(request, id)).items[0]!.changed).toBe("The team can now");
  await page.locator("[data-sonner-toast]").filter({ hasText: "Replaced" }).getByRole("button", { name: "Undo" }).click();
  await expect(changed).toHaveValue(LONG);
  await expect.poll(async () => (await content(request, id)).items[0]!.changed).toBe(LONG);

  // typed after the proposal: there is nothing to replace any more
  await shorter.click();
  await expect(line.getByRole("region", { name: "Shorter wording" }).first()).toBeVisible();
  await changed.fill(`${LONG} And more.`);
  await expect(line.getByRole("region", { name: "Shorter wording" }).filter({ hasText: "The team can now" })).toHaveCount(0);

  await line.getByRole("button", { name: "What did it change?" }).click();
  await expect(line.getByRole("region", { name: "Questions back" })).toContainText("Who noticed it first?");

  await bring.getByRole("button", { name: "Suggest", exact: true }).click();
  const missing = bring.getByRole("region", { name: "Without a chosen line" });
  await expect(missing).toContainText(`Portal ${stamp}`);
  await missing.getByRole("button", { name: `Use: Portal ${stamp}` }).press("Enter");
  await expect(bring.getByRole("listitem").filter({ has: page.getByRole("button", { name: `Suggest for: Portal ${stamp}` }) })).toHaveCount(1);
  await page.locator("[data-sonner-toast]").filter({ hasText: "Added to What I bring" }).getByRole("button", { name: "Undo" }).click();
  await expect.poll(async () => (await content(request, id)).items.length).toBe(1);

  await bring.getByRole("button", { name: "Take back" }).click();
  await line.getByRole("button", { name: "What did it change?" }).click();
  await expect(line.getByRole("group", { name: "Before anything is sent" })).toBeVisible();
  const stored = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
  expect(stored).not.toContain("Who noticed it first");
  // left and come back: nothing of an answer is there
  await page.goto("/#/today");
  await page.goto(`/#/reviews/d-${id}`);
  await expect(bring.getByRole("listitem").first()).toBeVisible();
  await expect(bring.locator(".sug-result, .sug-consent")).toHaveCount(0);
});

test("a dialogue on a phone, and without a model", async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  const stamp = Date.now();
  const id = await talk(request, stamp);
  await useModel(request, false);
  await page.goto(`/#/reviews/d-${id}`);
  await page.getByRole("button", { name: /^What I bring/ }).click();
  const bring = page.getByRole("region", { name: "What I bring" });
  await expect(bring.getByRole("listitem").first()).toBeVisible();
  await expect(bring.getByRole("button", { name: /Suggest/ })).toHaveCount(0);
  await useModel(request, true);
  await page.reload();
  await page.getByRole("button", { name: /^What I bring/ }).click();
  await bring.getByRole("button", { name: `Suggest for: Test bench ${stamp}` }).click();
  await bring.getByRole("button", { name: "Say it shorter" }).click();
  await expect(bring.getByRole("group", { name: "Before anything is sent" })).toBeVisible();
  expect(await page.evaluate(() => [...document.querySelectorAll(".dlg-bring *")].filter((x) => x.getBoundingClientRect().right > window.innerWidth + 1).length)).toBe(0);
});
