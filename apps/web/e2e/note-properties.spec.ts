import { type APIRequestContext, expect, type Page, test } from "@playwright/test";

// Properties of notes and the table of a folder, on the owner's example: GT > V5 release > Data quality check.

const PASSWORD = "office secret 42"; // the same as lock.spec.ts
const uid = () => Math.random().toString(36).slice(2, 7);
const table = (page: Page) => page.getByRole("grid", { name: "Table of notes" });
const line = (page: Page, title: string) => table(page).locator(`[role="row"][data-note="${title}"]`);
const cell = (page: Page, title: string, prop: string) => line(page, title).locator(`[data-prop="${prop}"]`);
const strip = (page: Page) => page.getByRole("group", { name: "Properties" });
const pop = (page: Page, name: string) => page.getByRole("dialog", { name, exact: true });
const toast = (page: Page, text: string | RegExp) => page.locator("[data-sonner-toast]", { hasText: text });
const rowTitles = (page: Page) => table(page).locator(".tv-row[data-note]").evaluateAll((all) => all.map((e) => e.getAttribute("data-note")));

async function made<T>(request: APIRequestContext, path: string, data: unknown): Promise<T> {
  const r = await request.post(path, { data });
  expect(r.ok(), await r.text()).toBe(true);
  return (await r.json()) as T;
}

/** No property is left over from an earlier run or spec; the lock may be needed to remove one. */
async function noProperties(request: APIRequestContext) {
  const status = await (await request.get("/api/lock")).json();
  if (status.configured) await request.post("/api/lock/unlock", { data: { password: PASSWORD } });
  for (const p of await (await request.get("/api/notes/properties")).json()) expect((await request.delete(`/api/notes/properties/${p.id}`)).ok()).toBe(true);
}

const folders: string[] = [];

// other specs write notes of the same names into the same data: none of these stays
test.afterEach(async ({ request }) => {
  for (const area of folders.splice(0)) {
    for (const n of await (await request.get(`/api/notes?home=area&area_id=${area}&limit=100`)).json()) await request.delete(`/api/notes/${n.id}`);
  }
  await noProperties(request);
});

/** GT > V5 release > Data quality check, with names of this run's own. */
async function folder(request: APIRequestContext, ...notes: string[]) {
  const run = uid();
  const gt = await made<{ id: string }>(request, "/api/notes/areas", { name: `GT ${run}` });
  const v5 = await made<{ id: string }>(request, "/api/notes/areas", { name: "V5 release", parent_id: gt.id });
  const dq = await made<{ id: string }>(request, "/api/notes/areas", { name: "Data quality check", parent_id: v5.id });
  const ids: string[] = [];
  for (const title of notes) ids.push((await made<{ id: string }>(request, "/api/notes", { title, body: "text", home: "area", area_id: dq.id })).id);
  folders.push(dq.id);
  return { gt: `GT ${run}`, place: `area:${gt.id}`, dq: dq.id, ids };
}

async function show(page: Page, place: string) {
  await page.addInitScript((p) => !sessionStorage.getItem("seen") && (sessionStorage.setItem("seen", "1"), localStorage.setItem("ppos-notes-place", p)), place);
  await page.goto("/#/notes");
}

async function asTable(page: Page) {
  await page.getByRole("group", { name: "Show as" }).getByRole("button", { name: "Table" }).click();
  await expect(table(page)).toBeVisible();
}

async function pick(page: Page, prop: string, choice: string) {
  await pop(page, prop).getByRole("option", { name: choice }).click();
}

test("the three starters, values under the title and in the table, sort, group, filter, new note, undo", async ({ page, request }) => {
  await noProperties(request);
  const f = await folder(request, "Null checks", "Duplicates", "Ranges");
  await show(page, f.place);

  // nothing is made unasked: a note shows only a quiet button
  await page.getByRole("button", { name: /Null checks/ }).first().click();
  await expect(strip(page).getByRole("button")).toHaveText(["Add property"]);
  await strip(page).getByRole("button", { name: "Add property" }).click();
  await pop(page, "Add property").getByRole("button", { name: "Add Status, Owner and Due" }).click();
  await expect(strip(page).getByRole("button", { name: /empty, set/ })).toHaveCount(3);

  await strip(page).getByRole("button", { name: "Status: empty, set" }).click();
  await pick(page, "Status", "In progress");
  await expect(strip(page).locator('[data-prop="Status"]')).toHaveText("In progress");
  await strip(page).getByRole("button", { name: "Owner: empty, set" }).click();
  await pop(page, "Owner").getByRole("textbox", { name: "Find or add a person" }).fill("Asha Example");
  await page.keyboard.press("Enter");
  await expect(strip(page).locator('[data-prop="Owner"]')).toHaveText("Asha Example");

  // the table of the top folder holds the notes of its sub-folders
  await page.getByRole("navigation", { name: "Places for notes" }).getByRole("button", { name: f.gt, exact: true }).click();
  await asTable(page);
  await expect(table(page).locator(".tv-row[data-note]")).toHaveCount(3);
  await expect(cell(page, "Null checks", "Status")).toHaveText("In progress");

  // a value set in the table, and taken back from its message
  await cell(page, "Duplicates", "Status").click();
  await pick(page, "Status", "Done");
  await expect(cell(page, "Duplicates", "Status")).toHaveText("Done");
  await toast(page, "Status: Done").getByRole("button", { name: "Undo" }).click();
  await expect(cell(page, "Duplicates", "Status")).toHaveText("");
  await cell(page, "Duplicates", "Status").click();
  await pick(page, "Status", "Done");
  await cell(page, "Ranges", "Due").click();
  await pop(page, "Due").getByLabel("Due").fill("2020-01-06");
  await page.keyboard.press("Enter");
  await expect(cell(page, "Ranges", "Due")).toContainText("2020");

  // sort by the order of the choices; empty ones last
  await table(page).getByRole("columnheader", { name: "Status" }).getByRole("button").click();
  await page.getByRole("menuitemcheckbox", { name: "Sort ascending" }).click();
  await expect.poll(() => rowTitles(page)).toEqual(["Null checks", "Duplicates", "Ranges"]);

  // group, and a new note in a group gets its value
  await page.getByRole("button", { name: "Group", exact: true }).click();
  await page.getByRole("menuitemcheckbox", { name: "Status" }).click();
  await expect(table(page).locator(".tv-group")).toHaveText(["Not started0", "In progress1", "Done1", "No value1"]);
  const fresh = table(page).getByRole("textbox", { name: "New note in Done" });
  await fresh.fill("Freshness");
  await fresh.press("Enter");
  await expect(cell(page, "Freshness", "Status")).toHaveText("Done");
  await toast(page, "Added “Freshness”").getByRole("button", { name: "Undo" }).click();
  await expect(line(page, "Freshness")).toHaveCount(0);

  // a filter says what it hides
  await page.getByRole("button", { name: "Filter", exact: true }).click();
  await pop(page, "Add a filter").getByLabel("Filter by").selectOption({ label: "Due" });
  await pop(page, "Add a filter").getByLabel("Condition").selectOption("overdue");
  await pop(page, "Add a filter").getByRole("button", { name: "Add filter" }).click();
  await expect(page.locator(".tv-filters")).toContainText("Due is overdue");
  await expect(page.locator(".tv-filters")).toContainText("2 notes hidden");
  await expect.poll(() => rowTitles(page)).toEqual(["Ranges"]);

  // the place remembers its table; a column hidden can be brought back
  await page.reload();
  await expect(page.locator(".tv-filters")).toContainText("Due is overdue");
  await page.getByRole("button", { name: "Remove the filter Due is overdue" }).click();
  await table(page).getByRole("columnheader", { name: "Owner" }).getByRole("button").click();
  await page.getByRole("menuitem", { name: "Hide column" }).click();
  await expect(table(page).getByRole("columnheader", { name: "Owner" })).toHaveCount(0);
  await toast(page, "Hid “Owner”").getByRole("button", { name: "Undo" }).click();
  await expect(table(page).getByRole("columnheader", { name: "Owner" })).toHaveCount(1);

  // open a note and come back to its row; its strip has the empty columns of the folder above
  await line(page, "Duplicates").getByTitle("Duplicates").click();
  await expect(strip(page).locator('[data-prop="Owner"]')).toHaveText("Empty");
  await page.getByRole("button", { name: "Back to the table" }).click();
  await expect(line(page, "Duplicates").locator('[data-col="0"]')).toBeFocused();
});

test("the keyboard moves as in a spreadsheet", async ({ page, request }) => {
  await noProperties(request);
  await made(request, "/api/notes/properties/starters", {});
  const f = await folder(request, "Alpha", "Beta");
  await show(page, f.place);
  await asTable(page);
  await table(page).getByRole("columnheader", { name: "Title" }).getByRole("button").click();
  await page.getByRole("menuitemcheckbox", { name: "Sort ascending" }).click();
  const at = (title: string, col: number) => line(page, title).locator(`[data-col="${col}"]`);
  await at("Alpha", 0).focus();
  await page.keyboard.press("ArrowRight");
  await expect(at("Alpha", 1)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(pop(page, "Status")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(at("Alpha", 1)).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.type("Done");
  await page.keyboard.press("Enter");
  await expect(at("Alpha", 1)).toHaveText("Done");
  await expect(at("Alpha", 1)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(at("Beta", 1)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(at("Beta", 2)).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(at("Beta", 1)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(table(page).getByRole("textbox", { name: "New note" })).toBeFocused();
  await page.keyboard.type("Gamma");
  await page.keyboard.press("Enter");
  await expect(line(page, "Gamma")).toHaveCount(1);
});

test("a locked note: its values show only while the lock is open", async ({ page, request }) => {
  await noProperties(request);
  const status = await (await request.get("/api/lock")).json();
  await request.post(status.configured ? "/api/lock/unlock" : "/api/lock/setup", { data: { password: PASSWORD } });
  const prop = await made<{ id: string }>(request, "/api/notes/properties", { name: "Client", type: "text" });
  const f = await folder(request, "Open one", "Secret one");
  expect((await request.put(`/api/notes/${f.ids[1]}/properties/${prop.id}`, { data: { value: "zq-client", was: null } })).ok()).toBe(true);
  await made(request, `/api/notes/${f.ids[1]}/lock`, {});
  await show(page, f.place);
  await asTable(page);
  await expect(cell(page, "Secret one", "Client")).toHaveText("zq-client");

  expect((await request.post("/api/lock/lock")).ok()).toBe(true);
  await expect(cell(page, "Secret one", "Client")).toHaveText("Locked", { timeout: 25_000 });
  await expect(page.getByText("zq-client")).toHaveCount(0);
  await page.getByRole("button", { name: "Filter", exact: true }).click();
  await pop(page, "Add a filter").getByLabel("Condition").selectOption("empty");
  await pop(page, "Add a filter").getByRole("button", { name: "Add filter" }).click();
  await expect.poll(() => rowTitles(page)).toEqual(["Open one"]);
  await page.getByRole("button", { name: "Remove the filter Client is empty" }).click();

  await cell(page, "Secret one", "Client").click(); // asks for the password
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.keyboard.press("Enter");
  await expect(cell(page, "Secret one", "Client")).toHaveText("zq-client");
});

test("a value changed in another window is not written over", async ({ page, request, context }) => {
  await noProperties(request);
  await made(request, "/api/notes/properties/starters", {});
  const f = await folder(request, "Shared");
  await show(page, f.place);
  await asTable(page);
  const other = await context.newPage();
  await other.goto(`/#/notes/${f.ids[0]}`);
  await strip(other).getByRole("button", { name: "Status: empty, set" }).click();

  await cell(page, "Shared", "Status").click();
  await pick(page, "Status", "Done");
  await expect(cell(page, "Shared", "Status")).toHaveText("Done");

  await pick(other, "Status", "In progress"); // this window still shows it as empty
  await expect(toast(other, "was changed elsewhere")).toBeVisible();
  await expect(strip(other).locator('[data-prop="Status"]')).toHaveText("Done");
  await expect(cell(page, "Shared", "Status")).toHaveText("Done");
});

test("a property is removed only after saying in how many notes it is, and Undo brings it back", async ({ page, request }) => {
  await noProperties(request);
  const prop = await made<{ id: string }>(request, "/api/notes/properties", { name: "Ticket", type: "text" });
  const f = await folder(request, "One");
  expect((await request.put(`/api/notes/${f.ids[0]}/properties/${prop.id}`, { data: { value: "T-7", was: null } })).ok()).toBe(true);
  await page.goto(`/#/notes/${f.ids[0]}`);
  await strip(page).getByRole("button", { name: "Ticket", exact: true }).click();
  await pop(page, "Property").getByRole("button", { name: "Remove property" }).click();
  await expect(page.getByText("1 note has a value for it")).toBeVisible();
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(strip(page).locator('[data-prop="Ticket"]')).toHaveCount(0);
  await toast(page, "Removed “Ticket”").getByRole("button", { name: "Undo" }).click();
  await expect(strip(page).locator('[data-prop="Ticket"]')).toHaveText("T-7");
});
