import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const sticky = (id: string, text: string, x: number, y = 100) => ({ id, kind: "sticky", x, y, w: 180, h: 120, text, color: "yellow" });
const board = async (request: APIRequestContext, title: string, items: object[]) => {
  const b = (await (await request.post("/api/boards", { data: { title } })).json()) as { id: string };
  expect((await request.post(`/api/boards/${b.id}/changes`, { data: { upserts: items } })).ok()).toBe(true);
  return b.id;
};
const at = (page: Page, id: string) => page.locator(`.board-stage [data-item="${id}"]`);
const dialog = (page: Page) => page.getByRole("dialog", { name: "Turn into…" });
const texts = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/boards/${id}`)).json()).items as { kind: string; text: string }[]).map((i) => `${i.kind} ${i.text}`).sort();
const choose = async (page: Page, ...ids: string[]) => {
  for (const [n, id] of ids.entries()) await at(page, id).click({ modifiers: n ? ["Shift"] : [], position: { x: 20, y: 90 } });
};

test("stickies become a project with its tasks, seen and changed first, and undone", async ({ page, request }) => {
  const id = await board(request, "Okapi trip", [sticky("a", "Book the okapi hut\nfor twelve people", 300), sticky("b", "Pack boots", 520), sticky("c", "Not this one", 740)]);
  await page.goto(`/#/boards/${id}`);
  await choose(page, "a", "b", "c");
  await page.getByRole("button", { name: "Turn into…" }).click();
  await dialog(page).getByRole("button", { name: "A project" }).click();
  await expect(dialog(page).getByLabel("Project name")).toHaveValue("Okapi trip");
  await expect(dialog(page).getByLabel("Time 1")).toHaveValue("30m");
  await dialog(page).getByLabel("Title 1").fill("Book the hut");
  await dialog(page).getByLabel("Day 1").fill("2030-05-06");
  await dialog(page).getByLabel("Time 1").fill("1h 15m");
  await dialog(page).getByLabel("Make task 3").uncheck();

  // Escape keeps what was written for the same items
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toBeHidden();
  await page.getByRole("button", { name: "Turn into…" }).click();
  await expect(dialog(page).getByLabel("Title 1")).toHaveValue("Book the hut");
  await dialog(page).getByRole("button", { name: "Make the project with 2 tasks" }).click();

  const said = page.getByText("Project “Okapi trip” made with 2 tasks");
  await expect(said).toBeVisible();
  await expect(at(page, "a")).toHaveClass(/b-card/);
  await expect(at(page, "c")).toHaveClass(/b-sticky/);
  const project = (await (await request.get("/api/projects")).json()).find((p: { name: string }) => p.name === "Okapi trip");
  const tasks = await (await request.get(`/api/tasks?project_id=${project.id}`)).json();
  expect(tasks.find((t: { title: string }) => t.title === "Book the hut")).toMatchObject({ scheduled_date: "2030-05-06", estimate_minutes: 75, description: "Book the okapi hut\nfor twelve people" });
  expect(tasks).toHaveLength(2);

  // the small link opens the task
  await at(page, "a").getByRole("button", { name: /Open the task/ }).click();
  await expect(page.getByRole("dialog").getByText("Book the hut").or(page.locator(".sheet input, .sheet textarea").first()).first()).toBeVisible();
  await page.keyboard.press("Escape");

  await page.locator("[data-sonner-toast]", { hasText: "Okapi trip" }).getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("Taken back")).toBeVisible();
  await expect(at(page, "a")).toHaveClass(/b-sticky/);
  expect(await texts(request, id)).toEqual(["sticky Book the okapi hut\nfor twelve people", "sticky Not this one", "sticky Pack boots"]);
  expect((await (await request.get("/api/projects")).json()).some((p: { name: string }) => p.name === "Okapi trip")).toBe(false);
});

test("a frame becomes a note with a link on the frame; the helper's suggestions are changed, taken and left", async ({ page, request }) => {
  test.slow(); // a busy machine: the check of the model may need a second try
  const id = await board(request, "Tapir ideas", [
    { id: "f", kind: "frame", x: 260, y: 40, w: 460, h: 440, text: "Tapir kitchen" },
    sticky("a", "Food: soup", 300),
    sticky("b", "Food: bread", 500),
    sticky("c", "Music by Ana", 300, 300),
  ]);
  await page.goto(`/#/boards/${id}`);
  await page.locator(".b-frame-title").click();
  await page.getByRole("button", { name: "Turn into…" }).click();
  await dialog(page).getByRole("button", { name: "A note" }).click();
  await expect(dialog(page).getByRole("group", { name: "What goes into the note" })).toContainText("Music by Ana");
  await dialog(page).getByRole("button", { name: "Make the note" }).click();
  await expect(page.getByText("Note “Tapir kitchen” made")).toBeVisible();
  await expect(at(page, "f").getByRole("button", { name: /Open the note made from this/ })).toBeVisible();

  await page.getByRole("button", { name: "Ideas", exact: true }).click();
  const panel = page.getByRole("complementary", { name: "Ideas" });
  await panel.getByRole("button", { name: "Group and name" }).click();
  const groups = panel.getByRole("region", { name: "Suggested groups" });
  await groups.getByLabel("Name of the group").fill("Things to eat");
  await panel.getByRole("button", { name: "Next ideas" }).click();
  const idea = panel.getByRole("region", { name: "Suggested ideas" }).getByRole("group", { name: "Idea" });
  await expect(idea).toHaveCount(3);
  await expect(page.locator('.board-stage [data-item]')).toHaveCount(4); // nothing was saved yet

  await idea.first().getByRole("textbox").fill("Try cold soup");
  await idea.first().getByRole("button", { name: "Take" }).click();
  await expect(page.locator(".b-sticky", { hasText: "Try cold soup" })).toBeAttached();
  await expect(idea).toHaveCount(2);
  await idea.first().getByRole("button", { name: "Leave" }).click();
  await expect(idea).toHaveCount(1);
  await groups.getByRole("button", { name: "Take", exact: true }).click();
  await expect(page.getByText("Grouped as “Things to eat”")).toBeVisible();
  expect(await texts(request, id)).toContain("frame Things to eat");

  await panel.getByRole("button", { name: "Sum up" }).click();
  await expect(panel.getByText("Check names and decisions yourself")).toBeVisible();
  await expect(panel.getByText("2 points left out")).toBeVisible();
  await panel.getByRole("button", { name: "Save as a note" }).click();
  await expect(panel.getByRole("region", { name: "Suggested summary" })).toHaveCount(0);
});
