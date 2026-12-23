import { type APIRequestContext, expect, type Page, test } from "@playwright/test";

const make = async (r: APIRequestContext, title: string, template = "blank") => ((await (await r.post("/api/boards", { data: { title, template } })).json()) as { id: string }).id;
const note = (r: APIRequestContext, id: string, text: string) => r.post(`/api/boards/${id}/changes`, { data: { upserts: [{ id: "s1", kind: "sticky", x: 20, y: 60, w: 180, h: 120, text, color: "yellow" }] } });
const tile = (page: Page, name: string) => page.locator(".board-grid .board-card", { hasText: name });

test("pictures, search, star, folder and own template", async ({ page, request }) => {
  const t = Date.now();
  const word = `walnut${t}`;
  const id = await make(request, `Home ${t}`, "retro");
  await note(request, id, `about the ${word} harvest`);
  const other = await make(request, `Other ${t}`, "swot");
  const project = `Launch ${t}`;
  expect((await request.post("/api/projects", { data: { name: project } })).ok()).toBe(true);
  await page.goto("/#/boards");
  await expect(tile(page, `Home ${t}`).locator("svg.bs rect").first()).toBeVisible();

  const search = page.getByRole("searchbox", { name: "Search boards" });
  await search.fill(word);
  await expect(page.locator(".board-grid .board-card")).toHaveCount(1);
  await expect(tile(page, `Home ${t}`)).toContainText("harvest");
  await search.fill("");

  await page.getByRole("button", { name: `Star Home ${t}` }).click();
  await expect(page.getByRole("button", { name: `Star Home ${t}` })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".board-grid .board-card").first()).toContainText(`Home ${t}`); // starred first, though edited earlier

  await page.getByRole("button", { name: `More for Home ${t}` }).click();
  await page.getByRole("menuitem", { name: "Move to…" }).or(page.getByRole("button", { name: "Move to…" })).click();
  await page.getByRole("dialog").getByRole("button", { name: new RegExp(project) }).click();
  await expect(tile(page, `Home ${t}`)).toContainText(project);
  await page.getByLabel("Show", { exact: true }).selectOption({ label: project });
  await expect(page.locator(".board-grid .board-card")).toHaveCount(1);
  await page.getByLabel("Show", { exact: true }).selectOption("all");

  await page.getByRole("button", { name: `More for Home ${t}` }).click();
  await page.getByRole("menuitem", { name: "Save as template" }).or(page.getByRole("button", { name: "Save as template" })).click();
  const own = page.locator(".board-templates button", { hasText: `Home ${t}` }).first();
  await expect(own).toContainText("Your template");
  await expect(tile(page, `Home ${t} (template)`)).toHaveCount(0);
  await own.click();
  await expect(page.locator(".b-sticky", { hasText: word })).toBeVisible();
  await request.delete(`/api/boards/${other}`);
});

test("a locked board shows a lock, no picture, and its words are not found", async ({ page, request }) => {
  const t = Date.now();
  const word = `hazel${t}`;
  const id = await make(request, `Sealed ${t}`);
  await note(request, id, word);
  const status = await (await request.get("/api/lock")).json();
  if (!status.configured && !status.set_up) await request.post("/api/lock/setup", { data: { password: "office secret 42" } });
  await request.post("/api/lock/unlock", { data: { password: "office secret 42" } });
  await page.goto("/#/boards");
  await expect(tile(page, `Sealed ${t}`).locator("svg.bs")).toBeVisible();
  expect((await request.post(`/api/boards/${id}/lock`)).ok()).toBe(true);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(tile(page, `Sealed ${t}`).getByLabel("Locked")).toBeVisible();
  await expect(tile(page, `Sealed ${t}`).locator("svg.bs")).toHaveCount(0);
  await page.getByRole("searchbox", { name: "Search boards" }).fill(word);
  await expect(page.getByText("No board here")).toBeVisible();
  await request.post("/api/lock/lock"); // other specs start locked
});

test("locking a board with a copy says what stays readable and opens it", async ({ page, request }) => {
  const t = Date.now();
  const id = await make(request, `Source ${t}`);
  await note(request, id, "synthetic");
  expect((await request.post(`/api/boards/${id}/copy`, { data: { template: true } })).ok()).toBe(true);
  const status = await (await request.get("/api/lock")).json();
  if (!status.configured && !status.set_up) await request.post("/api/lock/setup", { data: { password: "office secret 42" } });
  await request.post("/api/lock/unlock", { data: { password: "office secret 42" } });
  await page.goto(`/#/boards/${id}`);
  await page.getByRole("button", { name: "Lock", exact: true }).click();
  const ask = page.getByRole("dialog", { name: "Lock this board?" });
  await expect(ask).toContainText("stays readable");
  await ask.getByRole("button", { name: `Source ${t} (template)` }).click();
  await expect(page.getByRole("textbox", { name: "Board title" })).toHaveValue(`Source ${t} (template)`);
  await page.goto(`/#/boards/${id}`);
  await page.getByRole("button", { name: "Lock", exact: true }).click();
  await ask.getByRole("button", { name: "Lock", exact: true }).click();
  await expect(page.getByText("Board locked")).toBeVisible();
  await request.post("/api/lock/lock"); // other specs start locked
});
