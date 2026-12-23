import { expect, test, type APIRequestContext } from "@playwright/test";

type Item = { id: string; kind: string; text: string; x: number; y: number; w: number; h: number; from_id: string | null; to_id: string | null; style: Record<string, unknown> };

const base = { z: 1, color: "yellow", style: {}, ref_type: null, ref_id: null, from_id: null, to_id: null };
const sticky = (id: string, text: string, x: number, y: number) => ({ ...base, id, kind: "sticky", text, x, y, w: 160, h: 100 });
const arrow = (from: string, to: string) => ({ ...base, id: `${from}-${to}`, kind: "connector", text: "", x: 0, y: 0, w: 0, h: 0, z: 2, color: null, style: { end: "arrow" }, from_id: from, to_id: to });

const load = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/boards/${id}`)).json()).items as Item[]);
const byText = (items: Item[], text: string) => items.find((i) => i.kind === "sticky" && i.text === text)!;

test("boards: mind map layout, Tab adds a child, Enter a sibling, undo", async ({ page, request }) => {
  const board = await (await request.post("/api/boards", { data: { title: `Mind map ${Date.now()}` } })).json();
  // a root with three children (Alpha, Beta, Gamma) and one grandchild (Leaf), all at messy positions
  await request.post(`/api/boards/${board.id}/changes`, {
    data: {
      upserts: [sticky("root", "Root", 0, 400), sticky("alpha", "Alpha", 700, 100), sticky("beta", "Beta", 900, 500), sticky("gamma", "Gamma", 100, 700), sticky("leaf", "Leaf", 400, 200), arrow("root", "alpha"), arrow("root", "beta"), arrow("root", "gamma"), arrow("alpha", "leaf")],
      deletes: [],
    },
  });
  await page.setViewportSize({ width: 1500, height: 950 });
  await page.goto(`/#/boards/${board.id}`);
  await expect(page.locator(".b-sticky")).toHaveCount(5);
  const saved = page.locator(".board-save");
  const toolbar = page.getByRole("toolbar", { name: "Selection" });

  // layout: children in a column 80 right of the root, stacked by their y order (Alpha, Beta, Gamma) with 24 between
  // and centred on the root (middle y = 450); the grandchild follows Alpha one more column to the right
  await page.locator(".b-sticky", { hasText: "Root" }).click();
  await toolbar.getByRole("button", { name: "Mind map layout" }).click();
  await expect.poll(async () => {
    const items = await load(request, board.id);
    return Object.fromEntries(["Root", "Alpha", "Beta", "Gamma", "Leaf"].map((t) => [t, [byText(items, t).x, byText(items, t).y]]));
  }).toEqual({ Root: [0, 400], Alpha: [240, 276], Beta: [240, 400], Gamma: [240, 524], Leaf: [480, 276] });

  // Tab: a child of Beta, joined by an arrow, laid out, and editing starts
  await page.locator(".b-sticky", { hasText: "Beta" }).click();
  await page.keyboard.press("Tab");
  await page.getByLabel("Edit text").fill("Beta child");
  await page.keyboard.press("Escape");
  await expect(page.locator(".b-sticky")).toHaveCount(6);
  await expect(saved).toHaveText("Saved");
  let items = await load(request, board.id);
  const child = byText(items, "Beta child");
  expect(items.some((i) => i.kind === "connector" && i.from_id === byText(items, "Beta").id && i.to_id === child.id)).toBe(true);
  expect([child.x, child.y, child.w, child.h]).toEqual([480, 400, 160, 100]);

  // Enter: a sibling right after it (same parent)
  await page.keyboard.press("Enter");
  await page.getByLabel("Edit text").fill("Beta sibling");
  await page.keyboard.press("Escape");
  await expect(page.locator(".b-sticky")).toHaveCount(7);
  await expect(saved).toHaveText("Saved");
  items = await load(request, board.id);
  const sib = byText(items, "Beta sibling");
  expect(items.some((i) => i.kind === "connector" && i.from_id === byText(items, "Beta").id && i.to_id === sib.id)).toBe(true);
  // Beta's two children (100 + 24 + 100) are centred on it; its subtree is taller, so the root's column makes room
  expect([byText(items, "Beta child").y, sib.y, sib.x]).toEqual([338, 462, 480]);
  // Gamma follows Beta's 224px subtree plus a 24px gap: 338 + 224 + 24 = 586
  expect([byText(items, "Alpha").y, byText(items, "Beta").y, byText(items, "Gamma").y]).toEqual([214, 400, 586]);

  // undo: first the text, then the added sibling and its arrow (one step), back to the earlier layout
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  await expect(page.locator(".b-sticky")).toHaveCount(6);
  await expect(saved).toHaveText("Saved");
  items = await load(request, board.id);
  expect(items.filter((i) => i.kind === "connector")).toHaveLength(5);
  expect(byText(items, "Alpha").y).toBe(276);
});

test("boards: kanban columns, cards snap into a column, add a column", async ({ page, request }) => {
  const board = await (await request.post("/api/boards", { data: { title: `Kanban ${Date.now()}` } })).json();
  await request.post(`/api/boards/${board.id}/changes`, { data: { upserts: [sticky("card", "Write report", 0, 650)], deletes: [] } });
  await page.setViewportSize({ width: 1500, height: 950 });
  await page.goto(`/#/boards/${board.id}`);
  await expect(page.locator(".b-sticky")).toHaveCount(1);
  const saved = page.locator(".board-save");

  await page.getByRole("button", { name: "Insert", exact: true }).click();
  await page.getByRole("menuitem", { name: "Insert kanban" }).click();
  await expect(page.locator(".b-frame")).toHaveCount(3);
  await expect(page.locator(".b-frame-title")).toHaveText(["To do · 0", "Doing · 0", "Done · 0"]);
  await expect(saved).toHaveText("Saved");
  let items = await load(request, board.id);
  const cols = items.filter((i) => i.kind === "frame").sort((a, b) => Number(a.style.col) - Number(b.style.col));
  expect(cols.map((c) => c.text)).toEqual(["To do", "Doing", "Done"]);
  expect(cols.map((c) => [c.w, c.h])).toEqual([[260, 520], [260, 520], [260, 520]]);
  expect(cols[1]!.x - cols[0]!.x).toBe(280);
  expect(new Set(cols.map((c) => c.style.kanban)).size).toBe(1);

  // drag the sticky into "Doing" (drop with the pointer in the column's lower part, away from the title)
  const card = page.locator(".b-sticky", { hasText: "Write report" });
  const from = (await card.boundingBox())!;
  const doing = (await page.locator(".b-frame", { hasText: "Doing" }).boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 40, from.y + from.height / 2 + 20, { steps: 4 });
  await page.mouse.move(doing.x + doing.width / 2, doing.y + 300, { steps: 12 });
  await page.mouse.up();
  await expect(page.locator(".b-frame-title", { hasText: "Doing" })).toHaveText("Doing · 1");
  await expect(saved).toHaveText("Saved");
  items = await load(request, board.id);
  const doingCol = items.find((i) => i.kind === "frame" && i.text === "Doing")!;
  const snapped = byText(items, "Write report");
  expect([snapped.x, snapped.y, snapped.w, snapped.h]).toEqual([doingCol.x + 20, doingCol.y + 48, 220, 100]);

  // a fourth column joins the group on the right
  await page.mouse.click(doing.x + doing.width / 2, doing.y + doing.height - 40);
  await page.getByRole("toolbar", { name: "Selection" }).getByRole("button", { name: "Add column" }).click();
  await expect(page.locator(".b-frame")).toHaveCount(4);
  await expect(saved).toHaveText("Saved");
  items = await load(request, board.id);
  const added = items.find((i) => i.kind === "frame" && i.text === "New column")!;
  expect([added.x, added.y, added.w, added.h, added.style.kanban, added.style.col]).toEqual([cols[2]!.x + 280, cols[2]!.y, 260, 520, cols[0]!.style.kanban, 3]);
});
