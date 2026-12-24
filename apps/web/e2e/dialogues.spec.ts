import { expect, test, type Page } from "@playwright/test";

// B-180, step 3: preparing a review or development dialogue
const PASSWORD = "office secret 42"; // the same as the other lock specs: one data folder

const day = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const occasion = async (page: Page, title: string, extra: Record<string, unknown> = {}) =>
  ((await (await page.request.post("/api/dialogues", { data: { id: `d${Math.random().toString(36).slice(2, 14)}`, title, day: day(20), ...extra } })).json()) as { id: string }).id;
const task = async (page: Page, title: string) => {
  const made = (await (await page.request.post("/api/tasks", { data: { title } })).json()) as { id: string };
  await page.request.patch(`/api/tasks/${made.id}`, { data: { status: "done" } });
};
const read = async (page: Page, id: string) =>
  (await (await page.request.get(`/api/dialogues/${id}`)).json()) as { content: { items: { text: string }[] } | null; note: { id: string | null; state: string } };

test("made by keyboard, lines chosen and ordered, typed text kept, one page with Undo, agreements next time", async ({ page }) => {
  const stamp = Date.now();
  await task(page, `Shipped the model ${stamp}`);
  await page.goto("/#/reviews");
  await page.getByRole("button", { name: "Dialogues" }).click();
  await page.getByRole("button", { name: "New review or dialogue" }).click();
  const form = page.getByRole("dialog", { name: "New review or dialogue" });
  await expect(form.getByLabel("Title")).toBeFocused();
  await page.keyboard.type(`Spring talk ${stamp}`);
  await form.getByRole("button", { name: "Create" }).dblclick();
  await expect(page.getByRole("textbox", { name: "Title", exact: true })).toHaveValue(`Spring talk ${stamp}`);
  const all = (await (await page.request.get("/api/dialogues")).json()) as { id: string; title: string }[];
  expect(all.filter((d) => d.title === `Spring talk ${stamp}`)).toHaveLength(1);
  const id = all.find((d) => d.title === `Spring talk ${stamp}`)!.id;

  const holds = page.getByRole("region", { name: "What the period holds" });
  const bring = page.getByRole("region", { name: "What I bring" });
  await holds.getByRole("button", { name: `Bring: Shipped the model ${stamp}` }).dblclick();
  await expect(holds.getByRole("button", { name: `Chosen: Shipped the model ${stamp}` })).toBeVisible();
  await bring.getByLabel("A line of your own").fill(`Helped Sam grow ${stamp}`);
  await bring.getByLabel("A line of your own").press("Enter");
  await bring.getByLabel("A line of your own").press("Enter");
  await expect(bring.getByRole("listitem")).toHaveCount(2);

  // the order, by keyboard
  await bring.getByRole("button", { name: `Move: Helped Sam grow ${stamp}`, exact: true }).focus();
  await page.keyboard.press("Space");
  await page.waitForTimeout(150);
  await page.keyboard.press("ArrowUp");
  await page.waitForTimeout(250);
  await page.keyboard.press("Space");
  await expect.poll(async () => (await read(page, id)).content!.items.map((i) => i.text)).toEqual([`Helped Sam grow ${stamp}`, `Shipped the model ${stamp}`]);

  // typed, and the page reloaded at once
  const first = bring.getByRole("listitem").first();
  await first.getByLabel("What it changed").fill(`Sam runs the reviews ${stamp}`);
  await page.getByLabel("What I want to ask").fill(`time for research ${stamp}`);
  await page.reload();
  await expect(bring.getByRole("listitem").first().getByLabel("What it changed")).toHaveValue(`Sam runs the reviews ${stamp}`);
  await expect(page.getByLabel("What I want to ask")).toHaveValue(`time for research ${stamp}`);

  // removed and brought back with all of its fields
  await bring.getByRole("button", { name: `Remove: Helped Sam grow ${stamp}` }).click();
  await expect(bring.getByRole("listitem")).toHaveCount(1);
  await page.locator("[data-sonner-toast]").filter({ hasText: "Line removed" }).getByRole("button", { name: "Undo" }).click();
  await expect(bring.getByRole("listitem").first().getByLabel("What it changed")).toHaveValue(`Sam runs the reviews ${stamp}`);

  await page.getByLabel("What I want to agree on").fill(`a course ${stamp}`);
  await page.getByRole("button", { name: "Make the page" }).dblclick();
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "Made" })).toBeVisible();
  const note = (await read(page, id)).note.id!;
  const body = async () => ((await (await page.request.get(`/api/notes/${note}`)).json()) as { body: string }).body;
  expect(await body()).toContain(`Sam runs the reviews ${stamp}`);
  expect((await body()).split(`Helped Sam grow ${stamp}`)).toHaveLength(2);
  const titles = (await (await page.request.get("/api/notes/titles")).json()) as { title: string }[];
  expect(titles.filter((n) => n.title.startsWith(`Spring talk ${stamp}`))).toHaveLength(1);

  // added to, taken back, added again
  await page.getByLabel("What I want to ask").fill(`time for research ${stamp}\nmentoring ${stamp}`);
  await page.getByRole("button", { name: "Add to the page" }).click();
  await expect.poll(body).toContain(`mentoring ${stamp}`);
  await page.locator("[data-sonner-toast]").filter({ hasText: "Added to" }).getByRole("button", { name: "Undo" }).click();
  await expect.poll(body).not.toContain(`mentoring ${stamp}`);
  await page.getByRole("button", { name: "Add to the page" }).click();
  await expect.poll(body).toContain(`mentoring ${stamp}`);

  // taken out of the page: not written again unless ticked
  await page.request.patch(`/api/notes/${note}`, { data: { body: (await body()).replace(`- mentoring ${stamp}\n`, "") } });
  await page.reload();
  const gone = page.getByRole("region", { name: "Was in the note" });
  await expect(gone.getByRole("checkbox", { name: `mentoring ${stamp}` })).not.toBeChecked();
  await page.getByRole("button", { name: "Add to the page" }).click();
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "up to date" })).toBeVisible();
  expect(await body()).not.toContain(`mentoring ${stamp}`);
  await gone.getByRole("checkbox", { name: `mentoring ${stamp}` }).click();
  await expect(gone.getByRole("checkbox", { name: `mentoring ${stamp}` })).toBeChecked();
  await page.getByRole("button", { name: "Add to the page" }).click();
  await expect.poll(body).toContain(`mentoring ${stamp}`);
  await expect(gone).toHaveCount(0);

  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.getByRole("button", { name: "Copy as text" }).click();
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "Copied" })).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain("What it changed: Sam runs the reviews");
  expect(copied).not.toContain("##");

  // the conversation: an agreement is a checklist line of the page, and the next one starts with it
  await page.request.patch(`/api/notes/${note}`, { data: { body: (await body()).replace("## Agreed", `## Agreed\n\n- [x] pair on reviews ${stamp}`) } });
  const next = await occasion(page, `Autumn talk ${stamp}`, { day: day(200) });
  await page.goto(`/#/reviews/d-${next}`);
  await expect(page.getByRole("region", { name: "Agreed last time" })).toContainText(`pair on reviews ${stamp}`);

  await page.getByRole("button", { name: "Delete this dialogue" }).click();
  await expect(page.getByRole("button", { name: new RegExp(`Autumn talk ${stamp}`) })).toHaveCount(0);
  await page.locator("[data-sonner-toast]").filter({ hasText: "Deleted" }).getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("textbox", { name: "Title", exact: true })).toHaveValue(`Autumn talk ${stamp}`);

  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(`/#/reviews/d-${id}`);
  await expect(page.getByRole("button", { name: "Add to the page" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("locked with its page, also while open elsewhere: none of the typed text is shown or kept in the browser", async ({ page }) => {
  const stamp = Date.now();
  const { configured } = (await (await page.request.get("/api/lock")).json()) as { configured: boolean };
  await page.request.post(configured ? "/api/lock/unlock" : "/api/lock/setup", { data: { password: PASSWORD } });
  const id = await occasion(page, `Private ${stamp}`);
  await page.request.post(`/api/dialogues/${id}/items`, { data: { id: `p${stamp}`, kind: "own", text: `my private line ${stamp}` } });
  await page.goto(`/#/reviews/d-${id}`);
  await page.getByLabel("What I want to ask").fill(`private question ${stamp}`);
  await page.getByRole("button", { name: "Make the page" }).click();
  await expect(page.getByRole("button", { name: "Add to the page" })).toBeVisible();
  const note = (await read(page, id)).note.id!;

  // a save that cannot arrive: the text is in this browser only
  await page.route(`**/api/dialogues/${id}/field*`, (r) => (r.request().method() === "PUT" ? r.abort() : r.continue()));
  await page.getByLabel("What I want to agree on").fill(`private unsent ${stamp}`);
  await expect.poll(() => page.evaluate(() => JSON.stringify(localStorage))).toContain("private unsent");

  const other = await page.context().newPage();
  await other.goto(`/#/notes/${note}`);
  await other.getByRole("button", { name: "Lock", exact: true }).click();
  // open and unlocked: shown, not to be changed, and no copy stays in the browser
  await expect(page.getByText("The page is locked. To change what is here")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByLabel("What I want to ask")).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => JSON.stringify(localStorage))).not.toContain("private unsent");
  await other.request.post("/api/lock/lock");
  await page.unroute(`**/api/dialogues/${id}/field*`);
  // refused now: the text stays in a field, is said to be not saved, can be copied, and leaving asks first
  const unsent = page.getByRole("region", { name: "Not saved" });
  await expect(unsent.getByLabel("What I want to agree on")).toHaveValue(`private unsent ${stamp}`, { timeout: 20_000 });
  await expect(unsent).toContainText("Not saved: this page is locked");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await unsent.getByRole("button", { name: "Copy" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(`private unsent ${stamp}`);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain("private unsent");
  let asked = "";
  page.once("dialog", (d) => ((asked = d.type()), void d.accept()));
  await page.reload();
  expect(asked).toBe("beforeunload");
  await expect(page.getByText("What you typed here is locked with its page.")).toBeVisible();
  await expect(page.locator("body")).not.toContainText(`private question ${stamp}`);
  await expect(page.locator("body")).not.toContainText(`my private line ${stamp}`);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain("private question");
  await other.close();
  await page.request.post("/api/lock/unlock", { data: { password: PASSWORD } });
});

test("reached from the preparation sheet, from Ctrl+K, and in Today when two weeks away", async ({ page }) => {
  const stamp = Date.now();
  const at = new Date(Date.now() + 3 * 86_400_000).toISOString();
  await page.request.post("/api/meetings", { data: { title: `Yearly ${stamp}`, start_at: at, minutes: 30, people: [`Lead ${stamp}`] } });
  const people = (await (await page.request.get("/api/people")).json()) as { id: string; name: string }[];
  await page.goto(`/#/people/${people.find((p) => p.name === `Lead ${stamp}`)!.id}`);
  await page.getByRole("button", { name: "Prepare", exact: true }).click();
  await page.getByRole("dialog", { name: "Prepare" }).getByRole("button", { name: "This is a review or dialogue" }).dblclick();
  await expect(page.getByRole("textbox", { name: "Title", exact: true })).toHaveValue(`Yearly ${stamp}`);
  await expect(page.getByRole("dialog", { name: "Prepare" })).toHaveCount(0);
  const mine = async () => ((await (await page.request.get("/api/dialogues")).json()) as { title: string }[]).filter((d) => d.title === `Yearly ${stamp}`);
  expect(await mine()).toHaveLength(1);

  await page.goto("/#/today");
  await page.getByRole("button", { name: new RegExp(`Yearly ${stamp}.*prepare`) }).click();
  await expect(page.getByRole("textbox", { name: "Title", exact: true })).toHaveValue(`Yearly ${stamp}`);

  await page.getByRole("button", { name: /Search or jump to/ }).click();
  await expect(page.getByPlaceholder(/^Search, or do/)).toBeFocused();
  await page.keyboard.type(`Yearly ${stamp}`);
  await expect(page.getByRole("option", { name: new RegExp(`Yearly ${stamp}`) }).first()).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /Search or jump to/ }).click();
  await expect(page.getByPlaceholder(/^Search, or do/)).toBeFocused();
  await page.keyboard.type("new review or dialogue");
  await page.getByRole("option", { name: "New review or dialogue" }).click();
  await expect(page.getByRole("dialog", { name: "New review or dialogue" })).toBeVisible();
});

test("too narrow for two columns: one part at a time, each keeps its place, the page's buttons stay in reach", async ({ page }) => {
  const stamp = Date.now();
  for (let i = 0; i < 12; i++) await task(page, `Narrow ${i} ${stamp}`);
  const id = await occasion(page, `Narrow talk ${stamp}`);
  for (const width of [1366, 390]) {
    await page.setViewportSize({ width, height: 700 });
    await page.goto(`/#/reviews/d-${id}`);
    const parts = page.getByRole("group", { name: "Part" });
    const holds = page.getByRole("region", { name: "What the period holds" });
    const bring = page.getByRole("region", { name: "What I bring" });
    const make = page.getByRole("button", { name: /Make the page|Add to the page/ });
    await expect(holds).toBeVisible();
    await expect(bring).toBeHidden();
    await expect(make).toBeInViewport();
    const before = await page.locator(".dlg-bring .dlg-item").count();
    const line = holds.getByRole("button", { name: /^Bring: / }).last();
    await line.scrollIntoViewIfNeeded();
    const scrolled = () => page.locator(".editor-wrap").evaluate((e) => e.scrollTop);
    await line.click();
    await expect(parts.getByRole("button", { name: /^What I bring · [1-9]/ })).toBeVisible();
    const place = await scrolled();
    expect(place).toBeGreaterThan(0);
    await parts.getByRole("button", { name: /^What I bring/ }).click();
    await expect(bring).toBeVisible();
    await expect(holds).toBeHidden();
    await expect(bring.locator(".dlg-item")).toHaveCount(before + 1);
    await expect(make).toBeInViewport();
    await parts.getByRole("button", { name: "The period" }).click();
    expect(Math.abs((await scrolled()) - place)).toBeLessThan(3);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
  // wide: both, and no switch
  await page.setViewportSize({ width: 1920, height: 1000 });
  await expect(page.getByRole("region", { name: "What the period holds" })).toBeVisible();
  await expect(page.getByRole("region", { name: "What I bring" })).toBeVisible();
  await expect(page.getByRole("group", { name: "Part" })).toBeHidden();
});
