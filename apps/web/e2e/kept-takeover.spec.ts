import { type APIRequestContext, expect, type Locator, type Page, test } from "@playwright/test";

// A field that takes newer text over moves its own caret only: nothing may be written into another field, whatever
// that one holds. Every page with a kept field (useKeptField): each field focused while each other one changes.
test.use({ serviceWorkers: "block" });
test.setTimeout(180_000);

const get = async (r: APIRequestContext, url: string) => (await r.get(url)).json();
async function send(r: APIRequestContext, method: "post" | "patch" | "put", url: string, data: object) {
  const res = await r[method](url, { data });
  expect(res.ok(), `${method} ${url} ${await res.text()}`).toBe(true);
  return JSON.parse((await res.text()) || "null");
}
let zone = "UTC";
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(new Date());

interface Field {
  name: string;
  box: Locator;
  set: (v: string) => Promise<unknown>;
  /** Puts the field on screen again, where a change moves it to a closed place. */
  show?: () => Promise<void>;
  /** May be empty. */
  optional?: boolean;
}

let errors: string[] = [];
test.beforeEach(async ({ page, request }) => {
  zone = (await get(request, "/api/settings")).timezone;
  errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // Moved on to make what is on screen old, so it is asked for again. From noon: late in the evening the page would pass
  // midnight on the way and rightly show the next day, which is empty.
  await page.clock.install({ time: new Date(`${today()}T12:00:00Z`) });
});
test.afterEach(() => expect(errors).toEqual([]));

// the other specs read the demo week and day: they are put back
let week: Record<string, unknown>;
let day: { objective: string; review: Record<string, unknown> };
test.beforeAll(async ({ request }) => {
  zone = (await get(request, "/api/settings")).timezone;
  const w = (await get(request, `/api/weeks/${today()}`)).plan;
  week = { objectives: w.objectives, review_wins: w.review_wins, review_lessons: w.review_lessons, review_risks: w.review_risks, review_next_focus: w.review_next_focus };
  day = (await get(request, "/api/today")).plan;
});
test.afterAll(async ({ request }) => {
  await request.patch(`/api/weeks/${today()}`, { data: week });
  await request.patch(`/api/days/${today()}`, { data: { objective: day.objective } });
  const { wins, learning, unfinished, blockers, tomorrow_first_task } = day.review as Record<string, string>;
  await request.put(`/api/days/${today()}/review`, { data: { wins, learning, unfinished, blockers, tomorrow_first_task } });
});

async function refresh(page: Page) {
  await page.clock.fastForward(20_000);
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
}
const leave = (page: Page) => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

async function change(page: Page, f: Field, v: string) {
  await expect(f.box).toBeVisible(); // still loading, it would be fetched fresh and not asked for again
  await f.set(v);
  // asked again: a question already on its way when the value was set answers with the old one
  await expect(async () => {
    await refresh(page);
    await f.show?.();
    await expect(f.box, `${f.name} takes "${v}" over`).toHaveValue(v, { timeout: 1_500 });
  }).toPass({ timeout: 10_000 });
}

async function everyPair(page: Page, fields: Field[]) {
  let n = 0;
  for (const focused of fields)
    for (const other of fields) {
      if (focused === other) continue;
      const same = `same${++n}`;
      const cases = [[same, same], [`one${n}`, `two${n}`], ...(focused.optional && other.optional ? [["", ""]] : [])];
      for (const [mine, theirs] of cases) {
        await leave(page);
        await change(page, focused, mine!);
        await change(page, other, theirs!);
        await focused.box.focus();
        await change(page, other, `new${n}${mine!.length}`);
        await expect(focused.box, `${focused.name} focused while ${other.name} changes from "${theirs}"`).toHaveValue(mine!);
      }
    }
}

/** The same for any field that is not a kept one: a text area of our own, holding what the changing field holds. */
async function bystander(page: Page, fields: Field[]) {
  let n = 0;
  for (const f of fields)
    for (const old of [`held${++n}`, ...(f.optional ? [""] : [])]) {
      await leave(page);
      await change(page, f, old);
      await page.evaluate((v) => {
        const t = document.querySelector<HTMLTextAreaElement>("#bystander") ?? document.body.appendChild(document.createElement("textarea"));
        t.id = "bystander";
        t.style.cssText = "position:fixed;top:0;left:0;z-index:999";
        t.value = v;
        t.focus();
      }, old);
      await change(page, f, `after${n}${old.length}`);
      await expect(page.locator("#bystander"), `another field while ${f.name} changes`).toHaveValue(old);
      await page.locator("#bystander").evaluate((e) => e.remove());
    }
}

test("task: title, area, tags, description, notes", async ({ page, request }) => {
  const t = await send(request, "post", "/api/tasks", { title: `Kept ${Date.now()}` });
  await page.goto(`/#/task/${t.id}`);
  const patch = (data: object) => send(request, "patch", `/api/tasks/${t.id}`, data);
  const sheet = page.locator(".sheet");
  const fields: Field[] = [
    { name: "title", box: sheet.locator(".sheet-title"), set: (v) => patch({ title: v }) },
    { name: "area", box: sheet.getByLabel("Area", { exact: true }), set: (v) => patch({ area: v || null }), optional: true },
    { name: "tags", box: sheet.getByLabel("Tags", { exact: true }), set: (v) => patch({ tags: v ? [v] : [] }), optional: true },
    { name: "description", box: sheet.getByLabel("Description"), set: (v) => patch({ description: v }), optional: true },
    { name: "notes", box: sheet.getByLabel("Notes", { exact: true }), set: (v) => patch({ notes: v }), optional: true },
  ];
  await everyPair(page, fields);
  await bystander(page, fields);
});

test("today: the objective and the end-of-day review, with a number field focused too", async ({ page, request }) => {
  await page.goto("/#/today");
  await page.getByRole("button", { name: "End-of-day review" }).click();
  const review = (key: string) => (v: string) => send(request, "put", `/api/days/${today()}/review`, { [key]: v });
  const card = page.locator(".review-card");
  const fields: Field[] = [
    { name: "objective", box: page.getByLabel("Daily objective"), set: (v) => send(request, "patch", `/api/days/${today()}`, { objective: v }), optional: true },
    ...["wins", "learning", "unfinished", "blockers", "tomorrow_first_task"].map((key, i) => ({ name: key, box: card.locator(".review-grid .input, .review-grid .textarea").nth(i), set: review(key), optional: true })),
  ];
  // the objective against each review field, and two review fields against each other: they are drawn by one component
  await everyPair(page, [fields[0]!, fields[1]!, fields[2]!]);
  await everyPair(page, fields.slice(3));
  await bystander(page, fields);
  // an empty number field has no caret: asking it for one throws, and took the page's fields with it
  await leave(page);
  await change(page, fields[0]!, "");
  const hours = page.getByLabel("Capacity in hours");
  await hours.fill("");
  await change(page, fields[0]!, "Ship it");
  await expect(hours).toHaveValue("");
});

test("week: the review, and an objective", async ({ page, request }) => {
  await page.goto("/#/week");
  await page.getByRole("tab", { name: "Weekly review" }).click();
  const patch = (data: object) => send(request, "patch", `/api/weeks/${today()}`, data);
  const fields: Field[] = ([["review_wins", "Wins"], ["review_lessons", "Lessons"], ["review_risks", "Risks & blockers"], ["review_next_focus", /Next/]] as const).map(([key, label]) => ({
    name: key,
    box: page.getByRole("textbox", { name: label }),
    set: (v) => patch({ [key]: v }),
    optional: true,
  }));
  await everyPair(page, fields);
  await bystander(page, fields);
  await patch({ objectives: [{ text: "Seed", done: false }] });
  await page.reload();
  await page.getByRole("tab", { name: "Plan" }).click().catch(() => undefined);
  await page.getByRole("button", { name: "Edit objectives" }).click();
  await bystander(page, [{ name: "weekly objective", box: page.getByLabel("Objective 1", { exact: true }), set: (v) => patch({ objectives: [{ text: v, done: false }] }) }]);
});

test("sprint: goal, review notes, name", async ({ page, request }) => {
  let all = await get(request, "/api/sprints");
  if (!all.some((s: { status: string }) => s.status !== "completed")) all = [await send(request, "post", "/api/sprints", { goal: "g" })];
  await page.goto("/#/sprint");
  await page.getByLabel("Sprint goal").waitFor();
  const id = ((await page.getByLabel("Switch sprint").count()) ? await page.getByLabel("Switch sprint").inputValue() : all.find((s: { status: string }) => s.status !== "completed").id) as string;
  const patch = (data: object) => send(request, "patch", `/api/sprints/${id}`, data);
  const fields: Field[] = [
    { name: "goal", box: page.getByLabel("Sprint goal"), set: (v) => patch({ goal: v }), optional: true },
    { name: "review notes", box: page.getByLabel("Notes for the review"), set: (v) => patch({ review_lessons: v }), optional: true },
    { name: "name", box: page.getByLabel("Sprint name"), set: (v) => patch({ name: v }) },
  ];
  await everyPair(page, fields);
  await bystander(page, fields);
});

test("projects: name and area", async ({ page, request }) => {
  const made = await send(request, "post", "/api/projects", { name: `Kept ${Date.now()}` });
  await page.goto("/#/projects");
  await page.getByText(made.name, { exact: true }).first().click();
  await page.getByRole("button", { name: "Project menu" }).click(); // the two fields are in the page's menu
  const patch = (data: object) => send(request, "patch", `/api/projects/${made.id}`, data);
  const fields: Field[] = [
    { name: "name", box: page.getByLabel("Project name", { exact: true }), set: (v) => patch({ name: v }) },
    { name: "area", box: page.getByLabel("Project area", { exact: true }), set: (v) => patch({ area: v || null }), optional: true },
  ];
  await everyPair(page, fields);
  await bystander(page, fields);
});

test("skills: two categories", async ({ page, request }) => {
  const skills = [];
  for (const n of ["a", "b"]) skills.push(await send(request, "post", "/api/skills", { name: `Kept ${n} ${Date.now()}`, category: "Engineering" }));
  await page.goto("/#/skills");
  for (const s of skills) await page.getByRole("button", { name: `Expand ${s.name}` }).click();
  // a skill moves to its new category's group, where it is closed again
  const show = (name: string) => async () => {
    const closed = page.getByRole("button", { name: `Expand ${name}` });
    await expect(closed.or(page.getByLabel(`Category for ${name}`))).toBeVisible();
    await page.waitForTimeout(300);
    if (await closed.isVisible()) await closed.click();
  };
  const fields: Field[] = skills.map((s) => ({ name: s.name, box: page.getByLabel(`Category for ${s.name}`), set: (v) => send(request, "patch", `/api/skills/${s.id}`, { category: v }), show: show(s.name) }));
  await everyPair(page, fields);
  await bystander(page, fields);
});

test("meetings: the topics of two series", async ({ page, request }) => {
  await page.goto("/#/meetings");
  await page.getByRole("tab", { name: "Recurring" }).click();
  const boxes = page.getByLabel(/^Topic for/);
  await boxes.first().waitFor();
  const series = (await get(request, "/api/meeting-series")) as { series_key: string; title: string }[];
  const fields: Field[] = [];
  for (let i = 0; i < Math.min(2, await boxes.count()); i++) {
    const label = (await boxes.nth(i).getAttribute("aria-label"))!;
    const key = series.find((s) => `Topic for ${s.title}` === label)!.series_key;
    fields.push({ name: label, box: page.getByLabel(label, { exact: true }), set: (v) => send(request, "patch", `/api/meeting-series/${encodeURIComponent(key)}`, { topic: v || null }), optional: true });
  }
  await everyPair(page, fields);
  await bystander(page, fields);
});

// the board title is not here: an open board does not fetch its title again, so nothing is taken over while it is open
test("pages with one kept field: document title, a person's role", async ({ page, request }) => {
  const doc = (await (await request.post(`/api/documents?filename=kept-${Date.now()}.txt`, { data: Buffer.from(`words ${Date.now()}`), headers: { "content-type": "application/octet-stream" } })).json()).document.id as string;
  await page.goto(`/#/knowledge/${doc}`);
  await bystander(page, [{ name: "document title", box: page.getByLabel("Document title"), set: (v) => send(request, "patch", `/api/documents/${doc}`, { title: v }) }]);

  const person = await send(request, "post", "/api/people-overview", { name: `Kept ${Date.now()}`, role: "" });
  await page.goto(`/#/people/${person.id}`);
  await bystander(page, [{ name: "role", box: page.getByLabel("Role", { exact: true }), set: (v) => send(request, "patch", `/api/people-overview/${person.id}`, { role: v }), optional: true }]);
});
