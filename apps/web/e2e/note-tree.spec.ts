import { type APIRequestContext, expect, type Page, test } from "@playwright/test";

// Notes in a hierarchy, the owner's example: GT > V5 release > Data quality check > topics.

type Area = { id: string; name: string; parent_id: string | null };
const areasOf = async (request: APIRequestContext) => (await (await request.get("/api/notes/homes")).json()).areas as Area[];
const names = async (request: APIRequestContext) => (await areasOf(request)).map((a) => a.name).sort();
const rail = (page: Page) => page.getByRole("navigation", { name: "Places for notes" });
const column = (page: Page) => page.getByRole("complementary", { name: "List of notes" });
const trail = (page: Page) => page.getByRole("navigation", { name: "Folder path" });
const dialog = (page: Page) => page.getByRole("dialog");
const row = (page: Page, name: string) => rail(page).locator(".rail-row[data-area]", { has: page.getByRole("button", { name, exact: true }) });
const toast = (page: Page, text: string) => page.locator("[data-sonner-toast]", { hasText: text });
const noFolders = async (request: APIRequestContext) => {
  for (const a of (await areasOf(request)).filter((x) => !x.parent_id)) expect((await request.post(`/api/notes/areas/${a.id}/delete`, { data: { to: { home: "inbox" } } })).ok()).toBe(true);
};

test("from no folders to a note in GT › V5 release › Data quality check", async ({ page, request }) => {
  await noFolders(request);
  await page.goto("/#/notes");
  // with the places on screen new folders are made there; with them closed the list has the button
  await expect(column(page).getByRole("button", { name: "New folder", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Hide places" }).click();
  await expect(column(page).getByRole("button", { name: "New folder", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Show places" }).click();
  await expect(rail(page).getByText("Folders keep notes in levels")).toBeVisible();
  await rail(page).getByRole("button", { name: "New folder", exact: true }).click();

  const name = dialog(page).getByRole("textbox", { name: "Name" });
  await expect(name).toBeFocused();
  await name.fill("GT / V5 release / Data quality check");
  await expect(dialog(page).getByRole("textbox")).toHaveCount(3);
  await expect(dialog(page).getByRole("textbox", { name: "Folder inside, level 3" })).toHaveValue("Data quality check");
  await expect(dialog(page).getByRole("group", { name: "Preview" }).getByRole("listitem")).toHaveText(["GTnew", "V5 releasenew", "Data quality checknew"]);
  await expect(dialog(page).getByRole("checkbox", { name: "Start a note in it" })).not.toBeChecked();
  await page.keyboard.press("Enter");

  // the deepest folder is open, and visible in the tree
  await expect(page.getByRole("heading", { name: "Data quality check" })).toBeVisible();
  await expect(row(page, "Data quality check")).toHaveClass(/active/);
  await expect(trail(page)).toHaveText("FoldersGTV5 releaseData quality check");
  const empty = page.locator(".notes-empty");
  await expect(empty).toContainText("This folder is empty.");
  await expect(empty.getByRole("button", { name: "New folder" })).toBeVisible();
  await empty.getByRole("button", { name: "New note" }).click();
  await expect(page.locator(".doc-title")).toBeFocused();
  await page.keyboard.type("Null checks");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Move to… (now in Folders › GT › V5 release › Data quality check)" })).toBeVisible();
  await expect(column(page).locator(".note-item", { hasText: "Null checks" })).toBeVisible();

  // the trail goes up; the folders inside are rows that open
  await trail(page).getByRole("button", { name: "GT" }).click();
  await expect(page.getByRole("heading", { name: "GT", exact: true })).toBeVisible();
  await expect(column(page).locator(".note-item", { hasText: "Null checks" })).toContainText("Data quality check");
  await column(page).getByRole("list", { name: "Folders in here" }).getByRole("button", { name: /^V5 release/ }).click();
  await expect(page.getByRole("heading", { name: "V5 release" })).toBeVisible();
  await trail(page).getByRole("button", { name: "Folders" }).click();
  await expect(column(page).getByRole("list", { name: "Folders in here" }).getByRole("button", { name: /^GT/ })).toBeVisible();

  // a level that is there is used, not made twice
  await rail(page).getByRole("button", { name: "New folder", exact: true }).click();
  await name.fill(" gt / v5 RELEASE / Topics");
  await expect(dialog(page).getByRole("group", { name: "Preview" }).getByRole("listitem")).toHaveText(["GTalready there, used", "V5 releasealready there, used", "Topicsnew"]);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Topics" })).toBeVisible();
  expect(await names(request)).toEqual(["Data quality check", "GT", "Topics", "V5 release"]);
});

test("the + on a folder row, the deepest level, and Undo of a new folder", async ({ page, request }) => {
  await noFolders(request);
  const add = async (name: string, parent_id: string | null) => (await (await request.post("/api/notes/areas", { data: { name, parent_id } })).json()) as Area;
  const gt = await add("GT", null);
  const v5 = await add("V5 release", gt.id);
  await add("Deepest", (await add("Data quality check", v5.id)).id);
  await page.goto("/#/notes");

  await row(page, "V5 release").hover();
  await rail(page).getByRole("button", { name: "New in V5 release" }).click();
  await page.getByRole("menuitem", { name: "New note here" }).click();
  await expect(page.locator(".doc-title")).toBeFocused();
  await expect(page.getByRole("button", { name: "Move to… (now in Folders › GT › V5 release)" })).toBeVisible();
  await expect(rail(page).getByRole("button", { name: "New in V5 release" })).toBeVisible(); // the open folder keeps its +

  // by keyboard, and no folder below the fourth level
  await rail(page).getByRole("button", { name: "New in Deepest" }).focus();
  await page.keyboard.press("Enter");
  const inside = page.getByRole("menuitem", { name: /New folder inside/ });
  await expect(inside).toBeDisabled();
  await expect(inside).toContainText("Folders can be 4 levels deep");
  await page.keyboard.press("Escape");
  await rail(page).getByRole("button", { name: "Deepest", exact: true }).click();
  await page.getByRole("button", { name: "Hide places" }).click();
  await expect(column(page).locator(".notes-head-row").getByRole("button", { name: "New folder" })).toBeDisabled();
  await page.getByRole("button", { name: "Show places" }).click();

  await rail(page).getByRole("button", { name: "New in GT" }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("menuitem", { name: /New folder inside/ }).click();
  await dialog(page).getByRole("textbox", { name: "Name" }).fill("Alpha");
  await dialog(page).getByRole("button", { name: "Add a folder inside" }).click();
  await page.keyboard.type("Beta");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Beta" })).toBeVisible();
  await toast(page, "Created “Alpha › Beta”").getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(() => names(request)).toEqual(["Data quality check", "Deepest", "GT", "V5 release"]);
  await expect(page.getByRole("heading", { name: "GT", exact: true })).toBeVisible();

  // with a note in it, the folder is not empty: it stays
  await rail(page).getByRole("button", { name: "New in GT" }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("menuitem", { name: /New folder inside/ }).click();
  await dialog(page).getByRole("textbox", { name: "Name" }).fill("Kept");
  await dialog(page).getByRole("checkbox", { name: "Start a note in it" }).check();
  await dialog(page).getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".doc-title")).toBeFocused();
  const title = `Something ${Date.now()}`; // two notes cannot have one name
  await page.keyboard.type(title);
  await page.keyboard.press("Enter");
  await expect(column(page).locator(".note-item", { hasText: title })).toBeVisible();
  await toast(page, "Created “Kept”").getByRole("button", { name: "Undo", exact: true }).click();
  await expect(toast(page, "“Kept” stays, because it is in use now")).toBeVisible();
  expect(await names(request)).toContain("Kept");
});

test("when a level can't be made, it says what was and what was not", async ({ page, request }) => {
  await noFolders(request);
  let calls = 0;
  await page.route("**/api/notes/areas", (route) => (route.request().method() === "POST" && ++calls === 2 ? route.fulfill({ status: 500, contentType: "application/json", body: '{"detail":"No room."}' }) : route.continue()));
  await page.goto("/#/notes");
  await rail(page).getByRole("button", { name: "New folder", exact: true }).click();
  await dialog(page).getByRole("textbox", { name: "Name" }).fill("One / Two / Three");
  await page.keyboard.press("Enter");
  await expect(dialog(page).getByRole("alert")).toContainText("Made: “One”. Not made: “Two”, “Three”.");
  await dialog(page).getByRole("button", { name: "Create" }).click(); // again: what is there is used
  await expect(page.getByRole("heading", { name: "Three" })).toBeVisible();
  await toast(page, "Created “One › Two › Three”").getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(() => names(request)).toEqual([]);
});
