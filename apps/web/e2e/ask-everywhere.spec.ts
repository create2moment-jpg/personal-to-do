import { type APIRequestContext, expect, type Page, test } from "@playwright/test";

/** Ask and prepare (B-140) with the stand-in model (scripts/fake_llm.py). */
const card = (page: Page) => page.locator(".assistant-column");
const box = (page: Page) => page.getByLabel("Ask the assistant");
const askButton = (page: Page) => page.getByRole("button", { name: "Ask", exact: true });
const tasks = async (r: APIRequestContext) => (await (await r.get("/api/tasks?limit=1000")).json()) as { id: string; title: string; scheduled_date: string | null }[];

// the other files on this server need the model as it was before
let before: object | null = null;
test.beforeAll(async ({ request }) => {
  before = ((await (await request.get("/api/ai/config")).json()) as { config: object }).config;
  const port = process.env.PPOS_E2E_LLM_PORT ?? "11999";
  const r = await request.put("/api/ai/config", { data: { ...before, enabled: true, preset: "custom", base_url: `http://127.0.0.1:${port}/v1`, model: "" } });
  expect(r.ok(), await r.text()).toBeTruthy();
});
test.afterAll(async ({ request }) => {
  await request.patch("/api/settings", { data: { ask_ai: true } });
  const r = await request.put("/api/ai/config", { data: before });
  expect(r.ok(), await r.text()).toBeTruthy();
});

test("a question shows what was looked up and names its source; Stop stops", async ({ page }) => {
  await page.goto("/#/ai");
  const question = box(page);
  await expect(page.locator("textarea")).toHaveCount(1); // one box to ask in
  await question.fill("what is open?");
  await askButton(page).click();
  await expect(card(page).getByRole("list", { name: "Looked in" })).toContainText(/looked in: open tasks, \d+ found/);
  const answer = card(page).getByRole("article", { name: "Answer: what is open?" });
  await expect(answer).toBeVisible();
  await expect(answer.locator(".source").first()).toBeVisible();

  await question.fill("answer slowly please");
  await askButton(page).click();
  await expect(card(page).getByRole("list", { name: "Looked in" })).toContainText("Step 1: the model is choosing what to look up");
  await card(page).getByRole("button", { name: "Stop" }).click();
  await page.waitForTimeout(3600);
  const slow = card(page).getByRole("article", { name: "Answer: answer slowly please" });
  await expect(slow).toHaveCount(0);
  await askButton(page).click();
  await card(page).getByRole("button", { name: "Stop" }).click();
  await page.waitForTimeout(3600);
  await expect(slow).toHaveCount(0);
  await question.fill("what is still open?"); // a stopped question gives its place back
  await askButton(page).click();
  await expect(card(page).getByRole("article", { name: "Answer: what is still open?" })).toBeVisible();
  await expect(card(page).getByRole("article")).toHaveCount(2); // the earlier answer stays
});

test("plan my week: loads before and after, one step left out, done and undone", async ({ page, request }) => {
  const t = Date.now();
  for (const n of [1, 2]) expect((await request.post("/api/tasks", { data: { title: `Plan me ${n} ${t}`, priority: 1, estimate_minutes: 30 } })).ok()).toBe(true);
  const planned = async () => (await tasks(request)).filter((x) => x.scheduled_date).length;
  const was = await planned();
  await page.goto("/#/ai");
  await card(page).getByRole("button", { name: "Plan my week" }).click();
  const plan = card(page).getByRole("group", { name: "Proposed steps" });
  await expect(plan.getByRole("table", { name: "Load per day" })).toBeVisible();
  const steps = plan.getByRole("listitem");
  const count = await steps.count();
  expect(count).toBeGreaterThan(1);
  expect(await planned()).toBe(was); // nothing before approving
  await steps.first().getByRole("checkbox").uncheck();
  await plan.getByRole("button", { name: `Do the ticked ones (${count - 1})` }).click();
  await expect(card(page).getByRole("status")).toContainText(`Done: ${count - 1} step`);
  expect(await planned()).toBe(was + count - 1);
  await card(page).getByRole("button", { name: "Undo" }).click();
  await expect(card(page).getByRole("status")).toContainText(`Undone: ${count - 1} step`);
  expect(await planned()).toBe(was);
});

test("tasks from a note, a title changed, and Ctrl+K asks", async ({ page, request }) => {
  const t = Date.now();
  expect((await request.post("/api/notes", { data: { title: `Kickoff ${t}`, body: "- [ ] book the room" } })).ok()).toBe(true);
  await page.goto("/#/ai");
  await card(page).getByRole("button", { name: "Tasks from a note…" }).click();
  await card(page).getByLabel("Note to read").selectOption({ label: `Kickoff ${t}` });
  await card(page).getByRole("button", { name: "Prepare", exact: true }).click();
  const plan = card(page).getByRole("group", { name: "Proposed steps" });
  await plan.getByLabel("Title").first().fill(`Book room ${t}`);
  // only what comes from a real line is ticked; the model's own idea is not
  await expect(plan.getByRole("checkbox", { name: "Do: Send the minutes" })).not.toBeChecked();
  await plan.getByRole("button", { name: "Leave out: Send the minutes" }).click();
  await plan.getByRole("button", { name: "Do the ticked ones (1)" }).click();
  await expect(card(page).getByRole("status")).toContainText("Done: 1 step");
  expect((await tasks(request)).map((x) => x.title)).toContain(`Book room ${t}`);

  await page.goto("/#/today");
  await page.keyboard.press("Control+k");
  await page.keyboard.type("ask what is open");
  await page.getByRole("option", { name: /Ask: what is open/ }).click();
  await expect(card(page).getByRole("article", { name: "Answer: what is open" })).toBeVisible();
});

test("switched off, there is no trace of it", async ({ page, request }) => {
  expect((await request.patch("/api/settings", { data: { ask_ai: false } })).ok()).toBe(true);
  await page.goto("/#/ai");
  await expect(box(page)).toBeVisible();
  await expect(page.getByRole("button", { name: "Plan my week" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Plan my day" })).toBeEnabled();
  await box(page).fill("what is open?");
  await askButton(page).click(); // the single question, as before
  await expect(page.getByRole("article", { name: "Answer: what is open?" })).toBeVisible();
  await expect(page.getByRole("list", { name: "Looked in" })).toHaveCount(0);
  await page.keyboard.press("Control+k");
  await page.keyboard.type("ask what is open");
  await expect(page.getByRole("option", { name: /Ask:/ })).toHaveCount(0);
});
