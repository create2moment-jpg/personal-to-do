import { type APIRequestContext, expect, type Locator, type Page, test } from "@playwright/test";

// An inline field never loses what was typed: one failed save, two saves in the wrong order, the server away.
test.use({ serviceWorkers: "block" });

const get = async (r: APIRequestContext, url: string) => (await r.get(url)).json();
const post = async (r: APIRequestContext, url: string, data: object) => (await r.post(url, { data })).json();
/** Today where the workspace is, which is not always the UTC day. */
let zone = "UTC";
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(new Date());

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
  ...(["name", "area"] as const).map((key) => ({
    name: `project ${key}`,
    open: async (p: Page) => {
      const made = await post(p.request, "/api/projects", { name: `Project ${Date.now()}` });
      await p.goto("/#/projects");
      await p.getByText(made.name, { exact: true }).first().click();
      await p.getByRole("button", { name: "Project menu" }).click();
      return {
        box: p.getByLabel(`Project ${key}`, { exact: true }),
        server: async () => (await get(p.request, "/api/projects")).find((x: { id: string }) => x.id === made.id)[key] as string,
      };
    },
  })),
  {
    name: "project next step",
    open: async (p: Page) => {
      const made = await post(p.request, "/api/projects", { name: `Project ${Date.now()}` });
      await p.goto(`/#/project/${made.id}`);
      return {
        box: p.getByLabel("Next step"),
        server: async () => (await get(p.request, "/api/projects")).find((x: { id: string }) => x.id === made.id).next_step as string,
      };
    },
  },
  {
    name: "sprint name",
    open: async (p) => {
      let all = await get(p.request, "/api/sprints");
      if (!all.some((s: { status: string }) => s.status !== "completed")) all = [await post(p.request, "/api/sprints", { goal: "g" })];
      await p.goto("/#/sprint");
      const box = p.getByLabel("Sprint name");
      await box.waitFor();
      const id = ((await p.getByLabel("Switch sprint").count()) ? await p.getByLabel("Switch sprint").inputValue() : all.find((s: { status: string }) => s.status !== "completed").id) as string;
      return { box, server: async () => (await get(p.request, "/api/sprints")).find((s: { id: string }) => s.id === id).name as string };
    },
  },
  {
    name: "meeting topic",
    open: async (p) => {
      await p.goto("/#/meetings");
      await p.getByRole("tab", { name: "Recurring" }).click();
      const box = p.getByLabel(/^Topic for/).first();
      const title = ((await box.getAttribute("aria-label")) ?? "").replace("Topic for ", "");
      return { box, server: async () => (await get(p.request, "/api/meeting-series")).find((x: { title: string }) => x.title === title).topic ?? "" };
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

/** As closing the tab does it, without a moment to look at the server; the browser stays usable. */
async function close(page: Page) {
  page.once("dialog", (d) => void d.accept()); // "leave site?"
  await page.goto("about:blank");
}

const failure = (page: Page) => page.locator("[data-sonner-toast]").filter({ hasText: "not saved yet" }).first();

// the other specs read the demo week: it is put back as it was
let week: { objectives: unknown[]; review_wins: string };
test.beforeAll(async ({ request }) => {
  zone = (await get(request, "/api/settings")).timezone;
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

  test(`${f.name}: the page closed right after typing saves it`, async ({ page }) => {
    const { box, server } = await f.open(page);
    await box.waitFor();
    const text = `last ${f.name} ${Date.now()}`;
    await box.fill(text);
    await close(page);
    await expect.poll(server, { timeout: 5000 }).toBe(text); // no app is open: the request outlived its page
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

test("a roadmap rename that fails is kept and sent again", async ({ page }) => {
  const t = await post(page.request, "/api/tasks", { title: `Initiative ${Date.now()}`, kind: "initiative", status: "backlog" });
  await page.goto("/#/roadmap");
  const row = page.locator(".rm-row").filter({ hasText: t.title });
  await row.focus();
  await page.keyboard.press("F2");
  const state = await breakServer(page, "saves", 1);
  await page.locator(".rm-rename").fill(`${t.title} renamed`);
  await page.keyboard.press("Enter");
  await expect.poll(() => state.failed).toBe(1);
  await page.evaluate(() => (location.hash = "#/analytics"));
  await expect.poll(async () => (await get(page.request, `/api/tasks/${t.id}`)).title, { timeout: 15_000 }).toBe(`${t.title} renamed`);
});

const ADD_BOXES: { name: string; open: (page: Page) => Promise<() => Locator> }[] = [
  {
    name: "Today",
    open: async (p) => {
      await p.goto("/#/today");
      return () => p.getByLabel("Add task (~50m)");
    },
  },
  {
    name: "Backlog",
    open: async (p) => {
      await p.goto("/#/backlog");
      return () => p.getByLabel("Add to backlog — press Enter");
    },
  },
  {
    name: "a goal's tasks",
    open: async (p) => {
      await p.goto("/#/goals");
      return () => p.getByPlaceholder(/^Add a task (that moves|for) this goal/).first();
    },
  },
];

for (const a of ADD_BOXES) {
  test(`${a.name}: a quick add that failed is still in its box after leaving and after a reload`, async ({ page }) => {
    const box = await a.open(page);
    await box().waitFor();
    const here = await page.evaluate(() => location.hash);
    const state = await breakServer(page, "saves");
    const text = `quick ${Date.now()}`;
    await box().fill(text);
    await box().press("Enter");
    await expect.poll(() => state.failed).toBeGreaterThan(0);
    await expect(box()).toHaveValue(text);
    await page.evaluate(() => (location.hash = "#/analytics"));
    await expect(box()).toHaveCount(0);
    await page.evaluate((h) => (location.hash = h), here);
    await expect(box()).toHaveValue(text);
    await page.reload();
    await expect(box()).toHaveValue(text);
    state.on = false;
    await box().press("Enter");
    await expect(box()).toHaveValue("");
    await page.waitForTimeout(2000); // a reload while the save is on its way would put the text back, as not saved
    await page.reload();
    await expect(box()).toHaveValue("");
  });
}

test("a bullet point that could not be saved is still on its card after leaving", async ({ page }) => {
  const t = await post(page.request, "/api/tasks", { title: `Bullet ${Date.now()}`, scheduled_date: today() });
  await page.goto("/#/week");
  const point = page.getByLabel(`New bullet point for ${t.title}`);
  await page.getByRole("button", { name: `Add a bullet point to ${t.title}` }).click();
  const state = await breakServer(page, "saves");
  await point.fill("do not lose me");
  await point.press("Enter");
  await expect(point).toHaveValue("do not lose me");
  await page.evaluate(() => (location.hash = "#/analytics"));
  await page.reload();
  await page.evaluate(() => (location.hash = "#/week"));
  await expect(point).toHaveValue("do not lose me");
  state.on = false;
  await point.press("Enter");
  await expect.poll(async () => (await get(page.request, `/api/tasks/${t.id}`)).description).toContain("do not lose me");
  await page.request.delete(`/api/tasks/${t.id}`);
});

// What the review of the first version found.
for (const name of ["task title", "board title", "skill category", "document title"]) {
  test(`${name}: emptied with Backspace keeps the old one, also after a letter of it was saved`, async ({ page }) => {
    const { box, server } = await FIELDS.find((f) => f.name === name)!.open(page);
    await box.waitFor();
    await expect(box).not.toHaveValue("");
    const old = await box.inputValue();
    const erase = async () => {
      await box.click();
      await box.press("Control+End");
      for (let i = (await box.inputValue()).length; i > 1; i--) await box.press("Backspace");
    };
    await erase();
    await box.press("Backspace");
    await box.press("Tab");
    await expect(box).toHaveValue(old);
    await page.waitForTimeout(900);
    expect(await server()).toBe(old);
    await erase();
    await page.waitForTimeout(900); // one letter left: it may be saved
    await box.press("Backspace");
    await box.press("Tab");
    await expect(box).toHaveValue(old);
    await expect.poll(server).toBe(old);
    await erase();
    await box.press("Backspace");
    await box.pressSequentially("New name");
    await box.press("Tab");
    await expect.poll(server).toBe("New name");
  });
}

test("the daily objective keeps the cursor while it saves", async ({ page }) => {
  await page.goto("/#/today");
  const box = page.getByLabel("Daily objective");
  await box.fill("");
  await box.pressSequentially("Ship the ");
  await page.waitForTimeout(1500);
  await expect(box).toBeFocused();
  await page.keyboard.type("review");
  await box.press("Tab");
  await expect.poll(async () => (await get(page.request, "/api/today")).plan.objective).toBe("Ship the review");
});

test("Use mine works with the cursor still in the field", async ({ page }) => {
  const x = await task(page);
  const box = page.locator(".sheet-title");
  await box.waitFor();
  await page.request.patch(`/api/tasks/${x.t.id}`, { data: { title: "Theirs" } });
  await box.fill("Mine");
  const ask = page.locator("[data-sonner-toast]").filter({ hasText: "was changed elsewhere" });
  await expect(ask).toBeVisible();
  await box.focus();
  await ask.getByRole("button", { name: "Use mine" }).click();
  await expect.poll(x.server("title")).toBe("Mine");
  await expect(ask).toHaveCount(0);
});

test("two windows with the server away: neither text is lost, and one does not send the other’s", async ({ context, page }) => {
  const x = await task(page);
  const second = await context.newPage();
  await second.goto("/#/backlog");
  await second.getByText(x.t.title).first().click();
  const fields = [page, second].map((p) => p.locator(".sheet").getByLabel("Description"));
  const states = [await breakServer(page, "saves"), await breakServer(second, "saves")];
  await fields[0]!.fill("from the first window");
  await fields[1]!.fill("from the second window");
  for (const f of fields) await f.press("Tab");
  await expect.poll(() => states[0]!.failed * states[1]!.failed).toBeGreaterThan(0);
  // a third window, while both are open, leaves their text alone
  const third = await context.newPage();
  await third.goto("/#/today");
  await third.waitForTimeout(1500);
  expect(await x.server("description")()).toBe("");
  await third.close();
  await page.close();
  await second.close();
  const later = await context.newPage();
  await later.goto("/#/today");
  await expect.poll(x.server("description"), { timeout: 20_000 }).toContain("from the first window");
  await expect.poll(x.server("description"), { timeout: 20_000 }).toContain("from the second window");
});

test("a kept text of a deleted task can be copied or discarded", async ({ page }) => {
  const x = await task(page);
  const state = await breakServer(page, "saves");
  await page.locator(".sheet-title").fill("Typed before it was deleted");
  await expect(failure(page)).toBeVisible();
  await page.request.delete(`/api/tasks/${x.t.id}`);
  state.on = false;
  await page.reload();
  const gone = page.locator("[data-sonner-toast]").filter({ hasText: "it was deleted" });
  await expect(gone.getByRole("button", { name: "Copy" })).toBeVisible();
  await gone.getByRole("button", { name: "Discard" }).click();
  await expect.poll(() => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("ppos:keep:")))).not.toContainEqual(expect.stringContaining(x.t.id));
});

test("Keep theirs takes the other text, and the field goes on saving", async ({ page }) => {
  const x = await task(page);
  const box = page.locator(".sheet-title");
  await box.waitFor();
  await page.request.patch(`/api/tasks/${x.t.id}`, { data: { title: "Theirs" } });
  await box.fill("Mine");
  const ask = page.locator("[data-sonner-toast]").filter({ hasText: "was changed elsewhere" });
  await ask.getByRole("button", { name: "Keep theirs" }).click();
  await expect(box).toHaveValue("Theirs");
  await expect(ask).toHaveCount(0);
  await box.fill("Typed after");
  await box.press("Tab");
  await expect.poll(x.server("title")).toBe("Typed after");
});

test("a failed quick add stays with its day and does not move along to the next", async ({ page }) => {
  await page.goto("/#/today");
  const box = page.getByLabel("Add task (~50m)");
  await box.waitFor();
  const state = await breakServer(page, "saves");
  const text = `stays ${Date.now()}`;
  await box.fill(text);
  await box.press("Enter");
  await expect.poll(() => state.failed).toBeGreaterThan(0);
  await expect(box).toHaveValue(text);
  await page.getByRole("button", { name: "Next day" }).click();
  await expect(box).toHaveValue("");
  await page.getByRole("button", { name: "Previous day" }).click();
  await expect(box).toHaveValue(text);
  await box.fill("");
});

test("two bullet points: one that a later save carried along is not offered again, a checkbox comes back as one", async ({ page }) => {
  const t = await post(page.request, "/api/tasks", { title: `Bullets ${Date.now()}`, scheduled_date: today() });
  const description = async () => (await get(page.request, `/api/tasks/${t.id}`)).description as string;
  await page.goto("/#/week");
  await page.getByRole("button", { name: `Add a bullet point to ${t.title}` }).click();
  const point = page.getByLabel(`New bullet point for ${t.title}`);
  let first = true;
  let away = false;
  await page.route(`**/api/tasks/${t.id}`, async (route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    if (away) return route.fulfill({ status: 500, contentType: "application/json", body: '{"detail":"boom"}' });
    if (first) {
      first = false;
      await new Promise((r) => setTimeout(r, 1000));
      return route.fulfill({ status: 500, contentType: "application/json", body: '{"detail":"boom"}' });
    }
    await route.fallback();
  });
  await point.fill("one");
  await point.press("Enter");
  await point.fill("two");
  await point.press("Enter");
  await expect.poll(description).toBe("- one\n- two");
  await page.waitForTimeout(500);
  await expect(point).toHaveValue("");
  away = true;
  await point.fill("three");
  await point.press("Shift+Enter");
  await expect(point).toHaveValue("[ ] three");
  away = false;
  await point.press("Enter");
  await expect.poll(description).toBe("- one\n- two\n- [ ] three");
  // the same line as one already there, not saved: it comes back to the box
  away = true;
  await point.fill("one");
  await point.press("Enter");
  await expect(point).toHaveValue("one");
  away = false;
  await page.request.delete(`/api/tasks/${t.id}`);
});

test("“Not saved” goes once its text is sent from the box, and two windows do not both send it", async ({ context, page }) => {
  await page.goto("/#/backlog");
  const box = page.getByLabel("Add to backlog — press Enter");
  await box.waitFor();
  const state = await breakServer(page, "saves");
  const text = `once ${Date.now()}`;
  await box.fill(text);
  await box.press("Enter");
  await page.evaluate(() => (location.hash = "#/analytics")); // gone before the save has failed, or it is back in its box
  await expect.poll(() => state.failed).toBeGreaterThan(0);
  await page.evaluate(() => (location.hash = "#/backlog"));
  await expect(box).toHaveValue(text);
  const second = await context.newPage();
  await second.goto("/#/backlog");
  const other = second.getByLabel("Add to backlog — press Enter");
  await expect(other).toHaveValue(text);
  state.on = false;
  await box.press("Enter");
  await expect(other).toHaveValue("");
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "Not saved:" })).toHaveCount(0);
  await expect.poll(async () => (await get(page.request, `/api/tasks?limit=500&q=${encodeURIComponent(text)}`)).length).toBe(1);
});

test("typing past a waiting quick add does not take it over", async ({ page }) => {
  await page.goto("/#/backlog");
  const box = page.getByLabel("Add to backlog — press Enter");
  await box.waitFor();
  const state = await breakServer(page, "saves");
  await box.fill("Milk");
  await box.press("Enter");
  await expect.poll(() => state.failed).toBeGreaterThan(0);
  await expect(box).toHaveValue("Milk");
  const stored = () => page.evaluate(() => Object.entries(localStorage).filter(([k]) => k.startsWith("ppos:draft:")).map(([, v]) => v));
  await box.fill(""); // cleared: forgotten
  expect(await stored()).toEqual([]);
  await box.fill("Milk");
  await box.press("Enter");
  await expect(box).toHaveValue("Milk");
  await box.fill("Bread"); // the waiting text is now Bread
  await box.press("Enter");
  await expect(box).toHaveValue("Bread");
  expect(await stored()).toEqual(['["Bread"]']);
  await box.fill("");
});

test("closing the page never puts a text over a newer one: a name is asked about, a longer text keeps both", async ({ page }) => {
  const x = await task(page);
  const url = `/api/tasks/${x.t.id}`;
  await page.locator(".sheet-title").waitFor();
  await page.request.patch(url, { data: { title: "Theirs, newer" } }); // another window; this one does not know
  await page.locator(".sheet-title").fill("Mine, last words");
  await close(page);
  await page.waitForTimeout(1000);
  expect(await x.server("title")()).toBe("Theirs, newer");
  await page.goto("/#/analytics");
  const ask = page.locator("[data-sonner-toast]").filter({ hasText: "was changed elsewhere" });
  await expect(ask).toContainText("Mine, last words");
  await ask.getByRole("button", { name: "Use mine" }).click();
  await expect.poll(x.server("title")).toBe("Mine, last words");

  await page.goto("/#/backlog");
  await page.getByText("Mine, last words").first().click();
  await page.locator(".sheet").getByLabel("Description").waitFor();
  await page.request.patch(url, { data: { description: "Their long text" } });
  await page.locator(".sheet").getByLabel("Description").fill("My long text");
  await close(page);
  await page.waitForTimeout(1000);
  expect(await x.server("description")()).toBe("Their long text");
  await page.goto("/#/analytics");
  await expect.poll(x.server("description"), { timeout: 10_000 }).toContain("My long text");
  expect(await x.server("description")()).toContain("Their long text");
});

test("a text too big for the last request of a page is saved at the next start", async ({ page }) => {
  const x = await task(page);
  const text = "é".repeat(35_000); // under 64 K characters, over 64 KB
  await page.locator(".sheet").getByLabel("Description").fill(text);
  await close(page);
  await page.goto("/#/analytics");
  await expect.poll(async () => (await x.server("description")()) === text, { timeout: 15_000 }).toBe(true);
});

test("a quick add whose answer was lost is not made twice, also after a reload", async ({ page }) => {
  const title = `Once ${Date.now()}`;
  await page.goto("/#/backlog");
  const box = page.getByLabel("Add to backlog — press Enter");
  await box.waitFor();
  let lost = 0;
  await page.route("**/api/capture", async (route) => {
    lost += 1;
    if (lost > 2) return route.fallback();
    await route.fetch(); // it arrives, and is saved
    await route.abort("connectionreset");
  });
  await box.fill(title);
  await box.press("Enter");
  await expect(box).toHaveValue(title); // back in its box
  await box.press("Enter");
  await expect.poll(() => lost).toBe(2);
  await expect(box).toHaveValue(title);
  await page.reload();
  await expect(box).toHaveValue(title);
  await box.press("Enter");
  await expect(box).toHaveValue("");
  const made = (await get(page.request, `/api/tasks?q=${encodeURIComponent(title)}`)) as unknown[];
  expect(made).toHaveLength(1);
});

// What the review of the second version found.
const asks = (page: Page) => page.locator("[data-sonner-toast]").filter({ hasText: "changed elsewhere" });
const keptCopies = (page: Page) => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("ppos:keep:") || k.startsWith("ppos.person-") || k.startsWith("ppos.review.")));

const person = async (page: Page) => {
  const p = await post(page.request, "/api/people-overview", { name: `Person ${Date.now()}`, role: "Old role" });
  await page.goto(`/#/people/${p.id}`);
  const url = `/api/people-overview/${p.id}`;
  return { url, box: page.getByLabel("Role", { exact: true }), role: async () => (await get(page.request, url)).role as string };
};

for (const later of ["A original", "B typed, and C"]) {
  test(`a text that arrived as the page closed does not come back over “${later}”`, async ({ page }) => {
    const x = await task(page);
    const url = `/api/tasks/${x.t.id}`;
    const box = page.locator(".sheet").getByLabel("Notes", { exact: true });
    await box.fill("A original");
    await box.press("Tab");
    await expect.poll(x.server("notes")).toBe("A original");
    await expect.poll(() => keptCopies(page)).toEqual([]);
    await box.fill("B typed");
    await close(page);
    await expect.poll(x.server("notes")).toBe("B typed");
    await page.request.patch(url, { data: { notes: later } }); // another device
    await page.goto("/#/analytics");
    await expect.poll(() => keptCopies(page), { timeout: 15_000 }).toEqual([]);
    expect(await x.server("notes")()).toBe(later);
    await expect(asks(page)).toHaveCount(0);
  });
}

test("a role changed elsewhere is asked about, never written together with yours", async ({ page }) => {
  const { url, box, role } = await person(page);
  await expect(box).toHaveValue("Old role");
  await page.request.patch(url, { data: { role: "Their role" } });
  await box.fill("My role");
  await page.evaluate(() => (location.hash = "#/analytics")); // left at once: the question comes on any page
  await expect(asks(page)).toContainText("Their role");
  expect(await role()).toBe("Their role");
  await asks(page).getByRole("button", { name: "Use mine" }).click();
  await expect.poll(role).toBe("My role");
});

test("a role typed while the server is away is sent later, also when its page was left or closed", async ({ page }) => {
  const { box, role } = await person(page);
  const state = await breakServer(page, "saves");
  await box.fill("Typed offline");
  await page.evaluate(() => (location.hash = "#/analytics"));
  await expect(failure(page)).toBeVisible();
  state.on = false;
  await expect.poll(role, { timeout: 15_000 }).toBe("Typed offline");
});

test("talking points that failed are sent from another page too", async ({ page }) => {
  const { url } = await person(page);
  const box = page.getByLabel("Talking points");
  await box.waitFor();
  const state = await breakServer(page, "saves");
  await box.fill("ask about the budget");
  await page.evaluate(() => (location.hash = "#/analytics"));
  await expect(failure(page)).toBeVisible();
  state.on = false;
  await expect.poll(async () => (await get(page.request, url)).talking_points, { timeout: 15_000 }).toBe("ask about the budget");
});

test("with the browser’s storage full it says so, and closing asks first", async ({ page }) => {
  await page.addInitScript(() => {
    const real = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k: string, v: string) {
      if (k.startsWith("ppos:keep:")) throw new DOMException("full", "QuotaExceededError");
      real.call(this, k, v);
    };
  });
  const x = await task(page);
  const state = await breakServer(page, "saves");
  await page.locator(".sheet-title").fill("Nowhere but here");
  await expect(failure(page)).toContainText("cannot keep a copy");
  await expect(failure(page)).not.toContainText("kept on this device");
  const asked = page.waitForEvent("dialog");
  const leaving = page.goto("about:blank").catch(() => undefined);
  const dialog = await asked;
  expect(dialog.type()).toBe("beforeunload");
  await dialog.dismiss();
  await leaving;
  state.on = false;
  await failure(page).getByRole("button", { name: "Retry" }).click();
  await expect.poll(x.server("title")).toBe("Nowhere but here");
});

test("a quick add whose page was closed before the answer is back in its row, and makes one task", async ({ page }) => {
  const title = `Closed ${Date.now()}`;
  await page.goto("/#/backlog");
  const box = page.getByLabel("Add to backlog — press Enter");
  await box.waitFor();
  let arrived = false;
  await page.route("**/api/capture", async (route) => {
    await route.fetch();
    arrived = true; // no answer ever comes
  });
  await box.fill(title);
  await box.press("Enter");
  await expect.poll(() => arrived).toBe(true);
  await close(page);
  await page.unroute("**/api/capture");
  await page.goto("/#/backlog");
  await expect(box).toHaveValue(title, { timeout: 15_000 });
  await box.press("Enter");
  await expect(box).toHaveValue("");
  expect(await get(page.request, `/api/tasks?q=${encodeURIComponent(title)}`)).toHaveLength(1);
});

test("a quick add that was made and deleted is not made again by itself", async ({ page }) => {
  const title = `Gone ${Date.now()}`;
  const made = async () => (await get(page.request, `/api/tasks?q=${encodeURIComponent(title)}`)) as { id: string }[];
  await page.goto("/#/backlog");
  const box = page.getByLabel("Add to backlog — press Enter");
  await box.waitFor();
  let lost = false;
  await page.route("**/api/capture", async (route) => {
    if (lost) return route.fallback();
    lost = true;
    await route.fetch();
    await route.abort("connectionreset");
  });
  await box.fill(title);
  await box.press("Enter");
  await expect(box).toHaveValue(title);
  await page.request.delete(`/api/tasks/${(await made())[0]!.id}`);
  await box.press("Enter");
  const said = page.locator("[data-sonner-toast]").filter({ hasText: "deleted since" });
  await expect(said).toBeVisible();
  await expect(box).toHaveValue("");
  expect(await made()).toHaveLength(0);
  await said.getByRole("button", { name: "Add it again" }).click();
  await expect.poll(async () => (await made()).length).toBe(1);
});
