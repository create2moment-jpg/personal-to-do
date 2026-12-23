import { readFileSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const PASSWORD = "office secret 42"; // the same as lock.spec.ts
// 2 x 1 pixels, red and blue
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGP4z8DAwPAfAAcAAf9V2OCMAAAAAElFTkSuQmCC", "base64");

const board = async (request: APIRequestContext) => {
  const t = Date.now().toString(36) + Math.floor(Math.random() * 1e4);
  const b = (await (await request.post("/api/boards", { data: { title: `Deck ${t}` } })).json()) as { id: string };
  const picture = (await (await request.post(`/api/boards/${b.id}/images`, { data: PNG, headers: { "Content-Type": "image/png" } })).json()) as { name: string };
  const item = (id: string, kind: string, x: number, y: number, w: number, h: number, text: string, more: object = {}) => ({ id: `${id}${t}`, kind, x, y, w, h, z: 1, text, color: null, style: {}, ...more });
  const arrow = (id: string, from: string, to: string, text: string, style: object) => item(id, "connector", 0, 0, 0, 0, text, { from_id: `${from}${t}`, to_id: `${to}${t}`, style });
  const items = [
    item("f", "frame", 0, 0, 960, 540, "How an order goes", { z: -1, style: { notes: "Say: two days" } }),
    item("a", "shape", 40, 60, 180, 90, "Order comes in", { color: "blue", style: { shape: "rect" } }),
    item("b", "shape", 320, 220, 180, 100, "In stock?", { color: "yellow", style: { shape: "diamond" } }),
    item("s", "sticky", 40, 260, 180, 140, "Ask early\n- call\n- **write**", { color: "pink" }),
    item("p", "image", 40, 430, 160, 80, picture.name),
    item("g", "table", 560, 50, 360, 140, "Step\tDays\nPick\t1\nShip\t2"),
    item("m", "shape", 560, 340, 130, 50, "Returns", { color: "green", style: { shape: "ellipse" } }),
    item("n", "sticky", 780, 270, 140, 70, "Refund"),
    item("o", "sticky", 780, 400, 140, 70, "Replace"),
    arrow("c", "a", "b", "then", { route: "elbow" }),
    arrow("d", "a", "g", "", {}),
    arrow("h", "m", "n", "", { route: "curved" }),
    arrow("i", "m", "o", "", { route: "elbow" }),
    item("f2", "frame", 1100, 0, 640, 360, "Left out", { z: -1, style: { skip: true } }),
    item("f3", "frame", 1100, 500, 640, 360, "Last words", { z: -1 }),
    item("q", "text", 1140, 560, 400, 60, "Thank you"),
  ];
  expect((await request.post(`/api/boards/${b.id}/changes`, { data: { upserts: items } })).ok()).toBe(true);
  return { id: b.id, t };
};

const open = async (page: Page, id: string) => {
  await page.goto(`/#/boards/${id}`);
  await page.locator(".board-world .b-shape").first().waitFor();
  await page.getByRole("button", { name: "Export", exact: true }).click();
};
const save = async (page: Page, name: string) => {
  const download = page.waitForEvent("download");
  await page.getByRole("menuitem", { name, exact: true }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/\.pptx$/);
  const path = process.env.PPTX_DIR ? `${process.env.PPTX_DIR}/${name.includes("notes") ? "notes" : "deck"}.pptx` : (await file.path())!;
  if (process.env.PPTX_DIR) await file.saveAs(path);
  return readFileSync(path);
};

test("PowerPoint: a file is downloaded, with notes only when asked for", async ({ page, request }) => {
  const { id } = await board(request);
  const outside: string[] = [];
  page.on("request", (r) => !r.url().startsWith("http://127.0.0.1") && !/^(data|blob):/.test(r.url()) && outside.push(r.url()));
  await open(page, id);
  const plain = await save(page, "PowerPoint (.pptx)");
  expect(plain.subarray(0, 2).toString()).toBe("PK");
  expect(plain.includes("ppt/slides/slide2.xml")).toBe(true);
  expect(plain.includes("ppt/slides/slide3.xml")).toBe(false); // the skipped frame
  expect(plain.includes("ppt/notesSlides/")).toBe(false);
  await page.getByRole("button", { name: "Export", exact: true }).click();
  const noted = await save(page, "PowerPoint with speaker notes");
  expect(noted.includes("ppt/notesSlides/notesSlide1.xml")).toBe(true);
  expect(outside).toEqual([]);
});

test("PowerPoint of a locked board asks first and offers no notes", async ({ page, request }) => {
  const { id } = await board(request);
  await request.post("/api/lock/setup", { data: { password: PASSWORD } });
  await request.post("/api/lock/unlock", { data: { password: PASSWORD } });
  expect((await request.post(`/api/boards/${id}/lock`)).ok()).toBe(true);
  await open(page, id);
  await expect(page.getByRole("menuitem", { name: "PowerPoint with speaker notes" })).toHaveCount(0);
  await page.getByRole("menuitem", { name: "PowerPoint (.pptx)" }).click();
  const ask = page.getByRole("dialog");
  await expect(ask).toContainText("unencrypted");
  const download = page.waitForEvent("download");
  await ask.getByRole("button", { name: "Copy" }).click();
  expect((await download).suggestedFilename()).toMatch(/\.pptx$/);
  await request.post("/api/lock/lock");
});
