import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const sticky = (id: string, text: string, x: number, y = 100) => ({ id, kind: "sticky", x, y, w: 180, h: 120, text, color: "yellow" });
const post = async <T>(request: APIRequestContext, path: string, data: object) => {
  const r = await request.post(path, { data });
  expect(r.ok(), `${path}: ${await r.text()}`).toBe(true);
  return (await r.json()) as T;
};
const board = async (request: APIRequestContext, title: string, items: object[]) => {
  const b = await post<{ id: string }>(request, "/api/boards", { title });
  if (items.length) await post(request, `/api/boards/${b.id}/changes`, { upserts: items });
  return b.id;
};
type Item = { id: string; kind: string; text: string; style: Record<string, unknown> };
const itemsOf = async (request: APIRequestContext, id: string) => (await (await request.get(`/api/boards/${id}`)).json()).items as Item[];
const at = (page: Page, id: string) => page.locator(`.board-stage [data-item="${id}"]`);
const shot = async (page: Page, name: string) => {
  if (!process.env.PPOS_SHOTS) return;
  const size = page.viewportSize()!;
  for (const [w, h] of [[1920, 1080], [390, 844]] as const) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${process.env.PPOS_SHOTS}/${name}-${w}.png` });
  }
  await page.setViewportSize(size);
};

test("new tasks are filed under an epic that is searched for, or a new story; one Undo takes it all back", async ({ page, request }) => {
  const project = await post<{ id: string }>(request, "/api/projects", { name: "Narwhal house" });
  const epic = await post<{ id: string }>(request, "/api/tasks", { title: "Narwhal kitchen", kind: "epic", project_id: project.id });
  const id = await board(request, "Narwhal plans", [sticky("a", "Order the narwhal tiles", 300), sticky("b", "Paint the door", 520)]);
  await page.goto(`/#/boards/${id}`);
  await at(page, "a").click({ position: { x: 20, y: 90 } });
  await at(page, "b").click({ modifiers: ["Shift"], position: { x: 20, y: 90 } });
  await page.getByRole("button", { name: "Turn into…" }).click();
  const dialog = page.getByRole("dialog", { name: "Turn into…" });
  await dialog.getByLabel("Under an epic or story").selectOption("found");
  await dialog.getByLabel("Search for an epic or story").fill("narwhal kit");
  await dialog.getByRole("button", { name: "Narwhal house › Narwhal kitchen" }).click();
  await expect(dialog.getByRole("combobox", { name: /^Project/ })).toHaveValue(project.id);
  await shot(page, "under-existing");
  expect(await (await request.get(`/api/tasks?parent_id=${epic.id}`)).json()).toHaveLength(0); // nothing before the button
  await dialog.getByRole("button", { name: "Make 2 tasks" }).click();
  await expect(page.getByText("filed under “Narwhal house › Narwhal kitchen”")).toBeVisible();
  expect(await (await request.get(`/api/tasks?parent_id=${epic.id}`)).json()).toHaveLength(2);
  await page.locator("[data-sonner-toast]", { hasText: "2 tasks made" }).getByRole("button", { name: "Undo", exact: true }).click();
  await expect(at(page, "a")).toHaveClass(/b-sticky/);
  expect(await (await request.get(`/api/tasks?parent_id=${epic.id}`)).json()).toHaveLength(0);

  await page.reload(); // nothing is chosen any more
  test.setTimeout(60_000);
  await at(page, "a").click({ position: { x: 20, y: 90 } });
  await page.getByRole("button", { name: "Turn into…" }).click();
  await dialog.getByRole("button", { name: "A project" }).click();
  await dialog.getByLabel("Project name").fill("Narwhal garden");
  await dialog.getByLabel("Under an epic or story").selectOption("new");
  await dialog.getByLabel("Kind").selectOption("story");
  await dialog.getByRole("button", { name: "Make the project with 1 task" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Give the new story a name");
  await dialog.getByLabel("Its name").fill("Tile the narwhal path");
  await shot(page, "under-new");
  await dialog.getByRole("button", { name: "Make the project with 1 task" }).click();
  await expect(page.getByText("filed under the new story “Tile the narwhal path”")).toBeVisible();
  const stories = async () => (await (await request.get("/api/tasks?kind=story&q=narwhal")).json()) as { id: string }[];
  const [story] = await stories();
  expect(await (await request.get(`/api/tasks?parent_id=${story!.id}`)).json()).toHaveLength(1);
  await page.locator("[data-sonner-toast]", { hasText: "Narwhal garden" }).getByRole("button", { name: "Undo", exact: true }).click();
  await expect(at(page, "a")).toHaveClass(/b-sticky/);
  expect(await stories()).toHaveLength(0);
  expect((await (await request.get("/api/projects")).json()).some((p: { name: string }) => p.name === "Narwhal garden")).toBe(false);
});

const LONG = `Remember ${"the very long walrus sentence ".repeat(10)}end`;

test.afterEach(async ({ request }) => void (await request.post("/api/lock/lock")));

test("a note becomes a mind map from its own menu: looked at first, long points shortened with a link, one Undo", async ({ page, request }) => {
  const body = `# Where\n- Lisbon [task](#/task/nothing)\n- Porto\n  - ${LONG}\n\nRunning text.\n\n## When\n- May\n`;
  const note = await post<{ id: string; body: string }>(request, "/api/notes", { title: "Walrus trip", body });
  await page.goto(`/#/notes/${note.id}`);
  await page.getByRole("button", { name: "Make a mind map" }).click();
  const dialog = page.getByRole("dialog", { name: "Make a mind map" });
  const tree = dialog.getByRole("list", { name: "Branches" });
  await expect(tree.getByRole("listitem")).toHaveCount(7);
  await expect(tree).toContainText("shortened, links to the note");
  await expect(tree).not.toContainText("task");
  await expect(dialog).toContainText("does not reach the map");
  await expect(dialog.getByRole("checkbox", { name: /locked/ })).toHaveCount(0);
  const boards = async () => (await (await request.get("/api/boards")).json()) as { id: string; title: string }[];
  expect((await boards()).some((b) => b.title === "Walrus trip")).toBe(false); // nothing before the button
  await shot(page, "mindmap-from-note");
  await dialog.getByRole("button", { name: "Make the mind map" }).click();

  await expect(page).toHaveURL(/#\/boards\//);
  await expect(page.locator(".b-sticky")).toHaveCount(7);
  const made = (await boards()).find((b) => b.title === "Walrus trip")!;
  const stickies = (await itemsOf(request, made.id)).filter((i) => i.kind === "sticky");
  expect(stickies.filter((i) => i.style.made_note === note.id)).toHaveLength(2); // the middle and the long one
  await expect(page.locator(".board-stage").getByRole("button", { name: /Open the note this comes from/ }).first()).toBeVisible();
  await shot(page, "mindmap-on-board");
  expect(((await (await request.get(`/api/notes/${note.id}`)).json()) as { body: string }).body).toBe(note.body);

  await page.locator("[data-sonner-toast]", { hasText: "Mind map made" }).getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.locator(".b-sticky")).toHaveCount(0);
});

test("from a board: the headings of a huge note, placed beside what is there; a locked note asks first", async ({ page, request }) => {
  await post(request, "/api/notes", { title: "Puffin index", body: `# Cliffs\n${Array.from({ length: 180 }, (_, n) => `- puffin ${n}`).join("\n")}\n# Sea\n` });
  const secret = await post<{ id: string }>(request, "/api/notes", { title: "Puffin secret", body: "- hidden herring\n- hidden sprat\n" });
  const status = await (await request.get("/api/lock")).json();
  if (!status.configured) await post(request, "/api/lock/setup", { password: "office secret 42" });
  else await post(request, "/api/lock/unlock", { password: "office secret 42" });
  await post(request, `/api/notes/${secret.id}/lock`, {});
  const id = await board(request, "Puffin board", [sticky("a", "Already here", 300)]);
  await page.goto(`/#/boards/${id}`);
  await page.getByRole("button", { name: "Insert", exact: true }).click();
  await page.getByRole("menuitem", { name: "Mind map of a note" }).click();
  const dialog = page.getByRole("dialog", { name: "Mind map of a note" });
  await dialog.getByLabel("Find a note").fill("puffin ind");
  await dialog.getByRole("button", { name: "Puffin index" }).click();
  await expect(dialog.getByRole("alert")).toContainText("183 branches");
  await expect(dialog.getByRole("button", { name: "Make the mind map" })).toBeDisabled();
  await shot(page, "mindmap-too-big");
  await dialog.getByRole("alert").getByRole("button", { name: "Headings only" }).click();
  await expect(dialog.getByRole("list", { name: "Branches" }).getByRole("listitem")).toHaveCount(3);
  await dialog.getByRole("button", { name: "Make the mind map" }).click();
  await expect(page.locator(".b-sticky")).toHaveCount(4);
  await expect(page.locator(".b-sticky", { hasText: "Cliffs" })).toBeInViewport();

  await page.getByRole("button", { name: "Insert", exact: true }).click();
  await page.getByRole("menuitem", { name: "Mind map of a note" }).click();
  await dialog.getByLabel("Find a note").fill("puffin sec");
  await dialog.getByRole("button", { name: "Puffin secret" }).click();
  const yes = dialog.getByRole("checkbox", { name: /This note is locked/ });
  await expect(dialog.getByRole("button", { name: "Make the mind map" })).toBeDisabled();
  await shot(page, "mindmap-locked");
  await yes.check();
  await dialog.getByRole("button", { name: "Make the mind map" }).click();
  await expect(page.locator(".b-sticky", { hasText: "hidden sprat" })).toBeAttached();
});

test("the mind map preview of a note leaves the screen when the signals of its lock come in the wrong order", async ({ page, context, request }) => {
  const title = `Ordermap ${Date.now()}`;
  const note = (await (await request.post("/api/notes", { data: { title, body: "## Zqbranch\n\n- one\n- two\n" } })).json()) as { id: string };
  await page.goto(`/#/notes/${note.id}`);
  await page.getByRole("button", { name: "Make a mind map" }).click();
  const dialog = page.getByRole("dialog", { name: "Make a mind map" });
  await expect(dialog).toContainText("Zqbranch");
  const other = await context.newPage();
  await other.goto("/#/today");
  // locked and closed elsewhere, and this window hears "closed" first
  await other.evaluate((id) => {
    const channel = new BroadcastChannel("ppos-lock");
    channel.postMessage({ type: "lock-closed" });
    channel.postMessage({ type: "item-locked", kind: "note", id });
  }, note.id);
  await expect(dialog).toHaveCount(0);
});
