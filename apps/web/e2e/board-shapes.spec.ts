import { readFileSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

type Item = { id: string; kind: string; text: string; x: number; y: number; w: number; h: number; style: Record<string, unknown> };

async function open(page: Page, request: APIRequestContext, upserts: object[] = []) {
  const b = (await (await request.post("/api/boards", { data: { title: `Shapes ${Date.now().toString(36)}` } })).json()) as { id: string };
  if (upserts.length) expect((await request.post(`/api/boards/${b.id}/changes`, { data: { upserts } })).status()).toBe(200);
  await page.goto(`/#/boards/${b.id}`);
  await page.getByRole("toolbar", { name: "Board tools" }).waitFor();
  return b.id;
}
const load = async (request: APIRequestContext, id: string) => (await (await request.get(`/api/boards/${id}`)).json()).items as Item[];
const saved = (page: Page) => expect(page.locator(".board-save")).toHaveText("Saved");
const shape = (id: string, x: number, y: number, w: number, h: number, text: string, style: object, color = "white") => ({ id, kind: "shape", x, y, w, h, z: 1, text, color, style });
const link = (id: string, from: string, to: string, style: object = { end: "arrow" }) => ({ id, kind: "connector", x: 0, y: 0, w: 0, h: 0, z: 2, text: "", from_id: from, to_id: to, style });

test("B-128: a shape from the menu and an icon from the search, one undo step each", async ({ page, request }) => {
  const scripts: string[] = [];
  page.on("request", (r) => r.url().includes("boardIconSet") && scripts.push(r.url()));
  const id = await open(page, request);
  await page.getByRole("button", { name: "Shape (R)" }).click();
  await page.getByRole("button", { name: "Choose shape" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Database" }).click();
  await page.mouse.click(500, 400);
  await page.keyboard.type("Orders");
  await page.keyboard.press("Escape");
  await expect(page.locator(".b-shape.shape-cylinder .b-shape-art path.face")).toHaveCount(1);
  await saved(page);
  expect(scripts).toHaveLength(0); // the icon set is not loaded before it is asked for

  await page.getByRole("button", { name: "Insert", exact: true }).click();
  await page.getByRole("menuitem", { name: "Icon" }).click();
  await page.getByRole("textbox", { name: "Find an icon" }).fill("person");
  await page.getByRole("dialog", { name: "Choose an icon" }).getByRole("button", { name: "user", exact: true }).click();
  await expect(page.locator(".b-shape.shape-icon .b-icon")).toBeVisible();
  expect(scripts.length).toBeGreaterThan(0);
  await saved(page);
  expect((await load(request, id)).map((i) => [i.style.shape, i.style.icon]).sort()).toEqual([["cylinder", undefined], ["icon", "User"]]);

  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.locator(".b-shape.shape-icon")).toHaveCount(0);
  await expect(page.locator(".b-shape.shape-cylinder")).toHaveCount(1);

  // the icon inside the shape, found again as the last used one, and taken out in one step
  await page.locator(".b-shape.shape-cylinder").click();
  await page.getByRole("button", { name: "Icon in the shape" }).click();
  await page.getByRole("dialog", { name: "Choose an icon" }).locator(".b-icon-grid button").first().click();
  await expect(page.locator(".b-shape.shape-cylinder .b-icon")).toHaveAttribute("data-icon", "User");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.locator(".b-shape.shape-cylinder .b-icon")).toHaveCount(0);
});

test("B-128: the shapes, their words and the arrows on them, on the board and in the export", async ({ page, request }) => {
  const shapes = ["cylinder", "cloud", "person", "document", "hexagon", "parallelogram", "triangle", "callout"];
  const names = ["Orders database", "The cloud", "Customer", "Invoice", "Prepare", "Input", "Warning", "Remember this"];
  const items = [
    ...shapes.map((s, n) => shape(s, 80 + (n % 4) * 300, 80 + Math.floor(n / 4) * 260, s === "person" ? 130 : 190, s === "person" || s === "triangle" ? 160 : 120, names[n]!, { shape: s }, ["blue", "gray", "yellow", "white"][n % 4])),
    shape("withicon", 80, 600, 180, 110, "Server", { shape: "rect", icon: "Server" }, "green"),
    shape("lone", 420, 600, 80, 96, "Mail", { shape: "icon", icon: "Mail", lineColor: "blue" }),
    link("a", "cylinder", "cloud"),
    link("b", "cloud", "person"),
    link("c", "person", "document", { end: "arrow", route: "elbow" }),
    link("d", "triangle", "callout", { end: "arrow", fit: 1 }),
    link("e", "cylinder", "hexagon", { end: "arrow", route: "curved" }),
  ];
  await open(page, request, items);
  await expect(page.locator(".b-icon")).toHaveCount(2);
  for (const s of shapes) {
    const box = (await page.locator(`[data-item="${s}"]`).boundingBox())!;
    const words = (await page.locator(`[data-item="${s}"] .b-text`).boundingBox())!;
    expect(words.y, s).toBeGreaterThanOrEqual(box.y - 1);
    expect(words.y + words.height, s).toBeLessThanOrEqual(box.y + box.height + 1);
    await expect(page.locator(`[data-item="${s}"] .b-more`), s).toHaveCount(0);
  }
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.getByRole("button", { name: "Fit to content" }).click();
  const out = process.env.SHOTS;
  if (out) await page.screenshot({ path: `${out}/shapes-light.png` });
  await page.getByRole("button", { name: "Export", exact: true }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "SVG (vector)" }).click();
  const svg = readFileSync((await (await download).path())!, "utf8");
  expect(svg.match(/stroke-linecap="round"/g)).toHaveLength(2);
  expect(svg).toContain(">Orders database<");
  await page.getByRole("button", { name: "Export", exact: true }).click();
  const deck = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "PowerPoint (.pptx)", exact: true }).click();
  expect(readFileSync((await (await deck).path())!).includes("ppt/media/")).toBe(true);
  if (out) {
    await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
    await page.locator(".b-shape.shape-cylinder").click();
    await page.getByRole("button", { name: "More shapes" }).click();
    await page.screenshot({ path: `${out}/shapes-dark.png` });
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Icon in the shape" }).click();
    await page.getByRole("textbox", { name: "Find an icon" }).fill("data");
    await page.screenshot({ path: `${out}/icons-dark.png` });
  }
});

test("B-128: in a share view shapes and icons work, and no earlier choice is shown", async ({ page, request }) => {
  const b = (await (await request.post("/api/boards", { data: { title: `Shown ${Date.now().toString(36)}` } })).json()) as { id: string };
  await page.addInitScript(() => localStorage.setItem("ppos-board-icons", JSON.stringify(["Skull"])));
  await page.goto(`/?share=${b.id}`);
  await page.getByRole("button", { name: "Shape (R)" }).click();
  await page.getByRole("button", { name: "Choose shape" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Cloud" }).click();
  await page.mouse.click(600, 400);
  await page.keyboard.press("Escape");
  await expect(page.locator(".b-shape.shape-cloud")).toHaveCount(1);
  await page.getByRole("button", { name: "Insert", exact: true }).click();
  await page.getByRole("menuitem", { name: "Icon" }).click();
  const picker = page.getByRole("dialog", { name: "Choose an icon" });
  await expect(picker.locator(".b-icon-grid button").first()).toHaveAttribute("aria-label", "database");
  await picker.getByRole("button", { name: "server", exact: true }).click();
  await expect(page.locator(".b-shape.shape-icon .b-icon")).toBeVisible();
});
