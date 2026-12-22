import { type APIRequestContext, expect, type Locator, type Page, test } from "@playwright/test";

// An inline field never loses what was typed: one failed save, two saves in the wrong order, the server away.
test.use({ serviceWorkers: "block" });

const get = async (r: APIRequestContext, url: string) => (await r.get(url)).json();
const post = async (r: APIRequestContext, url: string, data: object) => (await r.post(url, { data })).json();
const today = () => new Date().toISOString().slice(0, 10);

interface Field {
  name: string;
  /** Make what is needed and put the field on screen. */
  open: (page: Page) => Promise<{ box: Locator; server: () => Promise<string> }>;
}

const task = async (page: Page) => {
  const t = await post(page.request, "/api/tasks", { title: `Field ${Date.now()}`, status: "backlog" });
  await page.goto("/#/backlog");
  await page.getByText(t.title).first().click();
  return { t, server: (k: string) => async () => (await get(page.request, `/api/tasks/${t.id}`))[k] as string };
};

const FIELDS: Field[] = [
  { name: "task title", open: async (p) => ({ box: p.locator(".sheet-title"), server: (await task(p)).server("title") }) },
  { name: "task description", open: async (p) => { const x = await task(p); return { box: p.locator(".sheet").getByLabel("Description"), server: x.server("description") }; } },
  { name: "task notes", open: async (p) => { const x = await task(p); return { box: p.locator(".sheet").getByLabel("Notes", { exact: true }), server: x.server("notes") }; } },
  {
    name: "daily objective",
    open: async (p) => {
      await p.goto("/#/today");
      return { box: p.getByLabel("Daily objective"), server: async () => (await get(p.request, `/api/today`)).plan.objective };
    },
  },
  {
    name: "daily review",
    open: async (p) => {
      await p.goto("/#/today");
      await p.getByRole("button", { name: "End-of-day review" }).click();
      return { box: p.getByRole("textbox", { name: "Blockers" }), server: async () => (await get(p.request, `/api/today`)).plan.review.blockers };
    },
  },
  {
    name: "weekly review",
    open: async (p) => {
      await p.goto("/#/week");
      await p.getByRole("tab", { name: "Weekly review" }).click();
      return { box: p.getByRole("textbox", { name: "Wins" }), server: async () => (await get(p.request, `/api/weeks/${today()}`)).plan.review_wins };
    },
  },
  {
    name: "weekly objective",
    open: async (p) => {
      await p.request.patch(`/api/weeks/${today()}`, { data: { objectives: [{ text: "Seed", done: false }] } });
      await p.goto("/#/week");
      await p.getByRole("button", { name: "Edit objectives" }).click();
      return { box: p.getByLabel("Objective 1", { exact: true }), server: async () => (await get(p.request, `/api/weeks/${today()}`)).plan.objectives[0]?.text ?? "" };
    },
  },
  ...(["Sprint goal", "Notes for the review"] as const).map((label) => ({
    name: label,
    open: async (p: Page) => {
      let all = await get(p.request, "/api/sprints");
      if (!all.some((s: { status: string }) => s.status !== "completed")) all = [await post(p.request, "/api/sprints", { goal: "g" })];
      await p.goto("/#/sprint");
      const box = p.getByLabel(label);
      await box.waitFor();
      const key = label === "Sprint goal" ? "goal" : "review_lessons";
      const id = ((await p.getByLabel("Switch sprint").count()) ? await p.getByLabel("Switch sprint").inputValue() : all.find((s: { status: string }) => s.status !== "completed").id) as string;
      return { box, server: async () => (await get(p.request, "/api/sprints")).find((s: { id: string }) => s.id === id)[key] as string };
    },
  })),
  {
    name: "board title",
    open: async (p) => {
      const b = await post(p.request, "/api/boards", { title: "Rename me" });
      await p.goto(`/#/boards/${b.id}`);
      return { box: p.getByLabel("Board title"), server: async () => (await get(p.request, "/api/boards")).find((x: { id: string }) => x.id === b.id).title };
    },
  },
  {
    name: "skill category",
    open: async (p) => {
      const s = await post(p.request, "/api/skills", { name: `Skill ${Date.now()}`, category: "Engineering" });
      await p.goto("/#/skills");
      await p.getByRole("button", { name: `Expand ${s.name}` }).click();
      const server = async () => (await get(p.request, "/api/skills")).categories.flatMap((c: { rows: { skill: { id: string; category: string } }[] }) => c.rows).find((r: { skill: { id: string } }) => r.skill.id === s.id).skill.category;
      return { box: p.getByLabel(`Category for ${s.name}`), server };
    },
  },
  {
    name: "document title",
    open: async (p) => {
      const made = await (await p.request.post(`/api/documents?filename=doc-${Date.now()}.txt`, { data: Buffer.from(`words ${Date.now()}`), headers: { "content-type": "application/octet-stream" } })).json();
      const id = made.document.id as string;
      await p.goto(`/#/knowledge/${id}`);
      return { box: p.getByLabel("Document title"), server: async () => (await get(p.request, `/api/documents/${id}`)).title };
    },
  },
];

/** Saves fail (the first `times` of them), or the whole server is away. */
async function breakServer(page: Page, what: "saves" | "server", times = Infinity) {
  const state = { on: true, failed: 0 };
  await page.route("**/api/**", (route) => {
    const write = route.request().method() !== "GET";
    if (!state.on || (what === "saves" && !write) || state.failed >= times) return route.fallback();
    state.failed += 1;
    return what === "server" ? route.abort("connectionrefused") : route.fulfill({ status: 500, contentType: "application/json", body: '{"detail":"boom"}' });
  });
  return state;
}

const failure = (page: Page) => page.locator("[data-sonner-toast]").filter({ hasText: "not saved yet" }).first();

// the other specs read the demo week: it is put back as it was
let week: { objectives: unknown[]; review_wins: string };
test.beforeAll(async ({ request }) => {
  week = (await get(request, `/api/weeks/${today()}`)).plan;
});
test.afterAll(async ({ request }) => {
  await request.patch(`/api/weeks/${today()}`, { data: { objectives: week.objectives, review_wins: week.review_wins } });
});

for (const f of FIELDS) {
  test(`${f.name}: one failed save, then Tab, Escape and away, is sent again`, async ({ page }) => {
    const { box, server } = await f.open(page);
    await box.waitFor();
    const state = await breakServer(page, "saves", 1);
    const text = `kept ${f.name} ${Date.now()}`;
    await box.fill(text);
    await box.press("Tab"); // fields sent only when left fail here
    await expect.poll(() => state.failed).toBe(1);
    await page.keyboard.press("Escape");
    await page.evaluate(() => (location.hash = "#/analytics"));
    await expect.poll(server, { timeout: 15_000 }).toBe(text);
  });

  test(`${f.name}: the server away, then a reload, loses nothing`, async ({ page }) => {
    const { box, server } = await f.open(page);
    await box.waitFor();
    const old = await server();
    const state = await breakServer(page, "server");
    const text = `back ${f.name} ${Date.now()}`;
    await box.fill(text);
    await box.press("Tab");
    await expect(failure(page)).toBeVisible();
    await page.evaluate(() => (location.hash = "#/analytics"));
    expect(await server()).toBe(old);
    state.on = false;
    await page.reload(); // the app is up again, its field not opened
    await expect.poll(server, { timeout: 15_000 }).toBe(text);
  });
}

test("two saves of one field arrive in the order typed", async ({ page }) => {
  const x = await task(page);
  let first = true;
  await page.route(`**/api/tasks/${x.t.id}`, async (route) => {
    if (route.request().method() === "PATCH" && first) {
      first = false;
      await new Promise((r) => setTimeout(r, 2500));
    }
    await route.fallback();
  });
  const box = page.locator(".sheet").getByLabel("Description");
  await box.pressSequentially("first ");
  await page.waitForTimeout(900);
  await box.pressSequentially("then second");
  await page.keyboard.press("Escape");
  await expect.poll(x.server("description"), { timeout: 10_000 }).toBe("first then second");
  await page.waitForTimeout(2500);
  expect(await x.server("description")()).toBe("first then second");
});

test("a kept text does not overwrite a newer one from another window without asking", async ({ page }) => {
  const x = await task(page);
  const state = await breakServer(page, "saves");
  await page.locator(".sheet-title").fill("Mine, typed while saving failed");
  await expect(failure(page)).toBeVisible();
  await page.request.patch(`/api/tasks/${x.t.id}`, { data: { title: "Theirs, newer" } });
  state.on = false;
  await page.reload();
  const ask = page.locator("[data-sonner-toast]").filter({ hasText: "was changed elsewhere" });
  await expect(ask).toContainText("Theirs, newer");
  expect(await x.server("title")()).toBe("Theirs, newer");
  await ask.getByRole("button", { name: "Use mine" }).click();
  await expect.poll(x.server("title")).toBe("Mine, typed while saving failed");
});
