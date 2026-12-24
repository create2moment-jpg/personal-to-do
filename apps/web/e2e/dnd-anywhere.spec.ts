import { expect, type Page, test } from "@playwright/test";

async function open(page: Page, route: string) {
  await page.goto(`/#/${route}`);
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(250);
}
const nav = (page: Page, label: string) => page.locator(".sidebar .nav-item", { hasText: label }).first();

test.beforeEach(async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  (page as unknown as { errors: string[] }).errors = errors;
});
test.afterEach(async ({ page }) => {
  expect((page as unknown as { errors: string[] }).errors).toEqual([]);
});

test("backlog task dropped on sidebar Today is planned for today", async ({ page, request }) => {
  await open(page, "backlog");
  const card = page.locator(".list .task-card", { hasText: "Read: 'Lost in the Middle'" });
  await card.dragTo(nav(page, "Today"));
  await expect(page.locator("[data-sonner-toast]", { hasText: "Planned for Today" })).toBeVisible();
  const today = await (await request.get("/api/today")).json();
  expect(today.tasks.map((t: { title: string }) => t.title)).toContain("Read: 'Lost in the Middle' (long-context retrieval)");
});

test("task dropped on a project moves into that project", async ({ page, request }) => {
  await open(page, "projects");
  await page.locator(".project-card", { hasText: "Model Evaluation" }).click();
  // wait until the page shows that project's tasks before picking a card
  await expect(page.getByRole("region", { name: "Project Model Evaluation" })).toBeVisible();
  await expect(page.locator(".list .task-card", { hasText: "Run regression evals" })).toBeVisible();
  await page.waitForLoadState("networkidle"); // the page and its row of projects settle before the drag
  const card = page.locator(".list .task-card").first();
  const title = (await card.locator(".t-title").innerText()).trim();
  // a stepwise gesture, like a real pointer (one-step dragTo is unreliable for HTML5 drag)
  const from = (await card.locator(".t-title").boundingBox())!;
  const to = (await page.locator(".pp-tab", { hasText: "Deep Learning Reading Group" }).boundingBox())!;
  await page.mouse.move(from.x + 10, from.y + from.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) {
    await page.mouse.move(from.x + 10 + ((to.x + to.width / 2 - from.x - 10) * i) / 12, from.y + from.height / 2 + ((to.y + to.height / 2 - from.y - from.height / 2) * i) / 12);
  }
  await page.mouse.up();
  // check the outcome, not the transient toast
  const projects = (await (await request.get("/api/projects")).json()) as { id: string; name: string }[];
  const dl = projects.find((p) => p.name === "Deep Learning Reading Group")!;
  await expect
    .poll(async () => ((await (await request.get(`/api/tasks?project_id=${dl.id}`)).json()) as { title: string }[]).map((t) => t.title))
    .toContain(title);
});

test("note dropped on Prompt Book becomes a page", async ({ page }) => {
  await open(page, "notes");
  await page.getByLabel("Filter notes").fill("Hybrid retrieval"); // a long list draws only what is in view
  await page.locator(".note-item", { has: page.locator(".n-title", { hasText: "Hybrid retrieval" }) }).dragTo(nav(page, "Prompt Book"));
  await expect(page.locator("[data-sonner-toast]", { hasText: "Added to your Prompt Book" })).toBeVisible();
  await expect(page.locator("input.page-title")).toHaveValue("Hybrid retrieval — design notes");
});

test("board card dragged onto sidebar Backlog is unscheduled", async ({ page, request }) => {
  await open(page, "today");
  const card = page.locator('section.column[aria-label="Planned"] .task-card').first();
  const title = (await card.locator(".t-title").innerText()).trim();
  await card.scrollIntoViewIfNeeded();
  const a = (await card.boundingBox())!;
  const b = (await nav(page, "Backlog").boundingBox())!;
  await page.mouse.move(a.x + 30, a.y + 12);
  await page.mouse.down();
  for (let i = 1; i <= 15; i++) await page.mouse.move(a.x + 30 + ((b.x + 40 - a.x - 30) * i) / 15, a.y + 12 + ((b.y + b.height / 2 - a.y - 12) * i) / 15);
  await page.mouse.up();
  await expect(page.locator("[data-sonner-toast]", { hasText: "Moved to the backlog" })).toBeVisible();
  const backlog = (await (await request.get("/api/tasks?status=backlog")).json()) as { title: string }[];
  expect(backlog.map((t) => t.title)).toContain(title);
});

// The list itself shows no tasks, so the drag comes from another window of the app: what arrives is this drop.
test("task dropped on a project card moves into that project", async ({ page, request }) => {
  const task = (await (await request.post("/api/tasks", { data: { title: "Onto a card" } })).json()) as { id: string };
  await open(page, "projects");
  const data = await page.evaluateHandle((id) => {
    const d = new DataTransfer();
    d.setData("application/x-ppos-task", id);
    return d;
  }, task.id);
  const card = page.locator(".project-card", { hasText: "Promotion Readiness" });
  await card.dispatchEvent("dragover", { dataTransfer: data });
  await expect(card).toHaveClass(/drop-over-zone/);
  await card.dispatchEvent("drop", { dataTransfer: data });
  const projects = (await (await request.get("/api/projects")).json()) as { id: string; name: string }[];
  const target = projects.find((p) => p.name === "Promotion Readiness")!;
  await expect.poll(async () => ((await (await request.get(`/api/tasks/${task.id}`)).json()) as { project_id: string }).project_id).toBe(target.id);
});
