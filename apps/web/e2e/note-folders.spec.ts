import { type APIRequestContext, expect, type Page, test } from "@playwright/test";

// Reshaping the folders of the notes: drag, order, merge, empty, convert; by mouse, keyboard and on a phone; Undo is exact.

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
type Area = { id: string; name: string; parent_id: string | null; position: number; count: number };
const areasOf = async (request: APIRequestContext) => (await (await request.get("/api/notes/homes")).json()).areas as Area[];
const area = async (request: APIRequestContext, name: string, parent_id: string | null = null) => (await (await request.post("/api/notes/areas", { data: { name, parent_id } })).json()) as Area;
const note = async (request: APIRequestContext, title: string, more: object = {}) => (await (await request.post("/api/notes", { data: { title, ...more } })).json()) as { id: string };
const inArea = (id: string) => ({ home: "area", area_id: id });
const homeOf = async (request: APIRequestContext, id: string) => {
  const n = await (await request.get(`/api/notes/${id}`)).json();
  return [n.home, n.project_id ?? n.area_id ?? null];
};
const rail = (page: Page) => page.getByRole("navigation", { name: "Places for notes" });
const folder = (page: Page, a: Area) => page.locator(`.rail-row[data-area="${a.id}"]`);
const toast = (page: Page, text: string) => page.locator("[data-sonner-toast]", { hasText: text });
/** Undo, and wait until the left column shows it: the rows must not move while the next folder is grabbed. */
const undo = async (page: Page, text: string) => {
  let sent = false;
  const shown = page.waitForResponse((r) => {
    sent ||= r.url().endsWith("/api/notes/restructure/undo");
    return sent && r.url().endsWith("/api/notes/homes");
  });
  await toast(page, text).getByRole("button", { name: "Undo", exact: true }).click();
  await shown;
  await page.waitForTimeout(150);
};
const more = async (page: Page, name: string, item: string) => {
  await rail(page).getByRole("button", { name: `More for ${name}`, exact: true }).click();
  await page.getByRole("menuitem", { name: item }).click();
};
/** Hold a folder over a part of a row (0 = its top edge, 1 = its bottom edge). */
const hold = async (page: Page, a: Area, over: Area, part = 0.5) => {
  await folder(page, a).scrollIntoViewIfNeeded();
  const from = (await folder(page, a).boundingBox())!;
  await page.mouse.move(from.x + 60, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 64, from.y + from.height / 2 + 4, { steps: 2 });
  await folder(page, over).scrollIntoViewIfNeeded();
  const to = (await folder(page, over).boundingBox())!;
  await page.mouse.move(to.x + 60, to.y + to.height * part, { steps: 4 });
  await page.mouse.move(to.x + 62, to.y + to.height * part);
  await page.mouse.move(to.x + 62, to.y + to.height * part); // again, as a still pointer does: a move onto a new element sends "dragenter" only, no "dragover"
};
const parentOf = async (request: APIRequestContext, a: Area) => (await areasOf(request)).find((x) => x.id === a.id)?.parent_id;

test("drag a folder into another one, between two, and not where it does not fit", async ({ page, request }) => {
  const s = uid();
  const [a, b, c] = [await area(request, `One ${s}`), await area(request, `Two ${s}`), await area(request, `Three ${s}`)];
  const kid = await area(request, `Kid ${s}`, a.id);
  const deep = await area(request, "deep", (await area(request, "mid", c.id)).id);
  const n = await note(request, `In kid ${s}`, inArea(kid.id));
  const before = await areasOf(request);
  await page.goto("/#/notes");

  // into it, with everything in it
  await hold(page, a, b);
  await expect(folder(page, b)).toHaveClass(/drop-over/);
  await expect(page.locator(".rail-drop-tip")).toHaveText(`Into “Two ${s}”`);
  await page.mouse.up();
  await expect(toast(page, `“One ${s}” moved into “Two ${s}”`)).toContainText("With 1 sub-folder and 1 note.");
  expect(await parentOf(request, a)).toBe(b.id);
  expect(await homeOf(request, n.id)).toEqual(["area", kid.id]);
  await expect(folder(page, a)).toBeVisible();
  await undo(page, `“One ${s}” moved`);
  await expect.poll(() => areasOf(request)).toEqual(before);

  // between two: a line shows where
  await expect(folder(page, c)).toBeVisible();
  await hold(page, c, b, 0.08);
  await expect(folder(page, b)).toHaveAttribute("data-drop", "before");
  await page.mouse.up();
  await expect(toast(page, `“Three ${s}” is now above “Two ${s}”`)).toBeVisible();
  const order = (await areasOf(request)).filter((x) => [a.id, b.id, c.id].includes(x.id)).map((x) => x.id);
  expect(order).toEqual([a.id, c.id, b.id]);
  await undo(page, `“Three ${s}” is now`);
  await expect.poll(() => areasOf(request)).toEqual(before);

  // too deep: said before the drop, and dropping does nothing
  await hold(page, a, { ...deep });
  await expect(page.locator(".rail-drop-tip")).toHaveText("Too deep: it brings 1 level of sub-folders, and folders can be 4 deep");
  await expect(folder(page, deep)).toHaveAttribute("data-drop", "refused");
  await page.mouse.up();
  await expect(page.locator(".rail-drop-tip")).toHaveCount(0);
  // never into itself
  await hold(page, a, kid);
  await expect(page.locator(".rail-drop-tip")).toHaveText("A folder can’t go into one of its own sub-folders");
  await page.mouse.up();
  expect(await areasOf(request)).toEqual(before);
});

test("a closed folder opens under a dragged one, and an equal name asks: merge or keep both", async ({ page, request }) => {
  const s = uid();
  const [a, b] = [await area(request, `Old ${s}`), await area(request, `New ${s}`)];
  const [mine, theirs] = [await area(request, "Feedback", a.id), await area(request, "feedback", b.id)];
  const n = await note(request, `Mine ${s}`, inArea(mine.id));
  const before = await areasOf(request);
  await page.goto("/#/notes");
  await folder(page, b).getByRole("button", { name: `Hide what is in New ${s}` }).click();
  await expect(folder(page, theirs)).toHaveCount(0);
  await hold(page, mine, b);
  await expect(folder(page, theirs)).toBeVisible(); // it opened by itself
  await expect(page.locator(".rail-drop-tip")).toHaveText("“feedback” is there already: merge them or keep both");
  await page.mouse.up();
  const ask = page.getByRole("dialog", { name: `“feedback” already exists in “New ${s}”` });
  await ask.getByRole("button", { name: "Keep both" }).click();
  await expect(toast(page, `“Feedback 2” moved into “New ${s}”`)).toBeVisible();
  await undo(page, "“Feedback 2” moved");
  await expect.poll(() => areasOf(request)).toEqual(before);

  await expect(folder(page, mine)).toBeVisible();
  await hold(page, mine, b);
  await page.mouse.up();
  await ask.getByRole("button", { name: "Merge" }).click();
  await expect.poll(() => homeOf(request, n.id)).toEqual(["area", theirs.id]);
  await expect(folder(page, mine)).toHaveCount(0);
  await undo(page, "merged into the one in");
  await expect.poll(() => homeOf(request, n.id)).toEqual(["area", mine.id]);
  expect(await areasOf(request)).toEqual(before);
});

test("the keyboard does the same: M with search, and the focus stays on the folder", async ({ page, request }) => {
  const s = uid();
  const [a, b] = [await area(request, `Alpha ${s}`), await area(request, `Beta ${s}`)];
  await page.goto("/#/notes");
  await folder(page, a).locator(".rail-place").focus();
  await page.keyboard.press("m");
  await expect(page.getByRole("dialog", { name: `Move “Alpha ${s}” to` })).toBeVisible();
  await page.keyboard.type(`beta ${s}`);
  await page.keyboard.press("Enter");
  await expect(toast(page, `“Alpha ${s}” moved into “Beta ${s}”`)).toBeVisible();
  await expect(folder(page, a).locator(".rail-place")).toBeFocused();
  expect(await parentOf(request, a)).toBe(b.id);
  await page.keyboard.press("m");
  await page.keyboard.type("folders");
  await page.keyboard.press("Enter");
  await expect(toast(page, `“Alpha ${s}” moved to the top of Folders`)).toBeVisible();
  expect(await parentOf(request, a)).toBeNull();
});

test("merge, move everything and convert from the menu, each with Undo", async ({ page, request }) => {
  const s = uid();
  const [a, b] = [await area(request, `Src ${s}`), await area(request, `Dst ${s}`)];
  const sub = await area(request, `Sub ${s}`, a.id);
  const [n, m] = [await note(request, `n ${s}`, inArea(a.id)), await note(request, `m ${s}`, inArea(sub.id))];
  const before = await areasOf(request);
  const start = async () => {
    await expect.poll(() => areasOf(request)).toEqual(before);
    expect([await homeOf(request, n.id), await homeOf(request, m.id)]).toEqual([["area", a.id], ["area", sub.id]]);
    await expect(folder(page, a)).toBeVisible();
  };
  await page.goto("/#/notes");
  await folder(page, a).locator(".rail-place").click();

  await more(page, `Src ${s}`, "Merge into…");
  await page.keyboard.type(`dst ${s}`);
  await page.keyboard.press("Enter");
  await expect(toast(page, `“Src ${s}” merged into “Dst ${s}”`)).toBeVisible();
  await expect(page.getByRole("heading", { name: `Dst ${s}` })).toBeVisible(); // the list follows
  expect(await homeOf(request, n.id)).toEqual(["area", b.id]);
  expect(await parentOf(request, sub)).toBe(b.id);
  await undo(page, "merged into");
  await start();
  await expect(page.getByRole("heading", { name: `Src ${s}` })).toBeVisible();

  await more(page, `Src ${s}`, "Move everything in here to…");
  await expect(page.getByRole("dialog", { name: `Move all 2 notes from “Src ${s}” to` })).toBeVisible();
  await page.getByRole("checkbox", { name: /Only the notes/ }).check();
  await expect(page.getByRole("dialog", { name: `Move 1 note from “Src ${s}” to` })).toBeVisible();
  await page.locator("[cmdk-input]").fill("library");
  await page.keyboard.press("Enter");
  await expect(toast(page, "1 note moved to Library")).toBeVisible();
  expect([await homeOf(request, n.id), await homeOf(request, m.id)]).toEqual([["library", null], ["area", sub.id]]);
  await undo(page, "1 note moved to Library");
  await start();

  await more(page, `Src ${s}`, "Turn into a project");
  await page.getByRole("dialog").getByRole("button", { name: "Turn into a project" }).click();
  await expect(toast(page, `“Src ${s}” is a project now`)).toContainText("With 2 notes.");
  expect((await homeOf(request, m.id))[0]).toBe("project");
  await more(page, `Src ${s}`, "Turn its notes into a folder");
  await expect(toast(page, `2 notes of “Src ${s}” moved to the new folder “Src ${s}”`)).toBeVisible();
  await undo(page, "moved to the new folder");
  await expect.poll(async () => (await homeOf(request, m.id))[0]).toBe("project");
  await undo(page, "is a project now");
  await start();
  const projects = (await (await request.get("/api/projects")).json()) as { name: string }[];
  expect(projects.some((p) => p.name === `Src ${s}`)).toBe(false);
});

test("typing in an open note goes on while its folder is merged and brought back", async ({ page, request }) => {
  const s = uid();
  const [a, b] = [await area(request, `From ${s}`), await area(request, `Into ${s}`)];
  const n = await note(request, `Open ${s}`, { body: "start", ...inArea(a.id) });
  await page.goto(`/#/notes/${n.id}`);
  await page.locator(".tiptap").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" one");
  await more(page, `From ${s}`, "Merge into…");
  await page.keyboard.type(`into ${s}`);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: `Move to… (now in Folders › Into ${s})` })).toBeVisible();
  await page.locator(".tiptap").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" two");
  await undo(page, "merged into");
  await expect(page.getByRole("button", { name: `Move to… (now in Folders › From ${s})` })).toBeVisible();
  await page.locator(".tiptap").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" three");
  await expect.poll(async () => (await (await request.get(`/api/notes/${n.id}`)).json()).body).toContain("start one two three");
  await expect(page.locator(".note-banner")).toHaveCount(0);
  expect(await homeOf(request, n.id)).toEqual(["area", a.id]);
  expect((await areasOf(request)).some((x) => x.id === b.id)).toBe(true);
});

test("on a phone: move a folder from its menu; nothing scrolls sideways", async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const s = uid();
  const [a, b] = [await area(request, `Small ${s}`), await area(request, `Big ${s}`)];
  await area(request, "Inner", a.id);
  await note(request, `n ${s}`, inArea(a.id));
  await page.goto("/#/notes");
  await page.getByRole("button", { name: "Show places" }).click();
  await more(page, `Small ${s}`, "Move everything in here to…");
  await expect(page.getByRole("checkbox", { name: /Only the notes/ })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.keyboard.press("Escape");
  await more(page, `Small ${s}`, "Move to…");
  await page.locator("[cmdk-input]").fill(`big ${s}`);
  await page.getByRole("option", { name: `Big ${s}` }).click();
  await expect(toast(page, `“Small ${s}” moved into “Big ${s}”`)).toBeVisible();
  expect(await parentOf(request, a)).toBe(b.id);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
