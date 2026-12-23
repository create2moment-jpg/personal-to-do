import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { crc32 } from "node:zlib";

/** 400×300 white, with a red patch ("the secret") at 40..140 × 40..90 and a green one near the right edge,
 *  and words in the file's metadata. */
async function shot(page: Page, mark: number): Promise<Buffer> {
  await page.goto("/");
  const url = await page.evaluate((mark) => {
    const c = document.createElement("canvas");
    c.width = 400;
    c.height = 300;
    const g = c.getContext("2d")!;
    for (const [color, x, y, w, h] of [["#ffffff", 0, 0, 400, 300], ["#ff0000", 40, 40, 100, 50], ["#00ff00", 340, 40, 50, 50], [`rgb(0,0,${mark})`, 200, 200, 20, 20]] as const) {
      g.fillStyle = color;
      g.fillRect(x, y, w, h);
    }
    return c.toDataURL("image/png");
  }, mark);
  const png = Buffer.from(url.split(",")[1]!, "base64");
  const body = Buffer.from("tEXtComment\0HIDDEN-WORDS");
  const chunk = Buffer.alloc(body.length + 8);
  chunk.writeUInt32BE(body.length - 4, 0);
  body.copy(chunk, 4);
  chunk.writeUInt32BE(crc32(body), body.length + 4);
  return Buffer.concat([png.subarray(0, 33), chunk, png.subarray(33)]);
}

/** Size, and how many pure red and pure green pixels the stored picture has. */
const pixels = (page: Page, path: string) =>
  page.evaluate(async (path) => {
    const res = await fetch(path);
    const bitmap = await createImageBitmap(await res.blob());
    const c = document.createElement("canvas");
    c.width = bitmap.width;
    c.height = bitmap.height;
    const g = c.getContext("2d")!;
    g.drawImage(bitmap, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    let red = 0;
    let green = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i]! > 200 && d[i + 1]! < 30 && d[i + 2]! < 30) red++;
      if (d[i]! < 30 && d[i + 1]! > 200 && d[i + 2]! < 30) green++;
    }
    return { w: c.width, h: c.height, red, green };
  }, path);

/** Black out the red patch and cut the green one off. */
async function markUpAndSave(page: Page) {
  const dialog = page.getByRole("dialog", { name: "Mark up picture" });
  const canvas = dialog.getByLabel("Picture being marked up");
  await expect.poll(async () => canvas.evaluate((c: HTMLCanvasElement) => c.width)).toBe(400);
  await page.waitForTimeout(400); // the dialog grows into place
  const box = (await canvas.boundingBox())!;
  const k = box.width / 400;
  const drag = async (a: [number, number], b: [number, number]) => {
    await page.mouse.move(box.x + a[0] * k, box.y + a[1] * k);
    await page.mouse.down();
    await page.mouse.move(box.x + b[0] * k, box.y + b[1] * k, { steps: 4 });
    await page.mouse.up();
  };
  await drag([35, 35], [145, 95]);
  await dialog.getByRole("button", { name: "Crop" }).click();
  await drag([1, 1], [300, 299]);
  await dialog.getByRole("button", { name: "Number" }).click();
  await page.mouse.click(box.x + 200 * k, box.y + 120 * k);
  await dialog.getByRole("button", { name: "Arrow" }).click();
  await drag([100, 180], [160, 130]);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/markup-${test.info().title.includes("note") ? "note" : "board"}.png` });
  await dialog.getByRole("button", { name: "Save marked-up picture" }).click();
  await expect(dialog.getByText("The original picture is still stored")).toBeVisible();
  return dialog;
}

const items = async (request: APIRequestContext, id: string) => (await (await request.get(`/api/boards/${id}`)).json()).items as { text: string; w: number; h: number }[];

test("B-131 board: what is blacked out or cut off is not in the new file; the original can be removed", async ({ page, request }) => {
  const b = (await (await request.post("/api/boards", { data: { title: `Markup ${Date.now()}` } })).json()) as { id: string };
  const png = await shot(page, 11);
  const { name } = (await (await request.post(`/api/boards/${b.id}/images`, { data: png })).json()) as { name: string };
  await request.post(`/api/boards/${b.id}/changes`, { data: { upserts: [{ id: "p", kind: "image", x: 100, y: 100, w: 400, h: 300, z: 1, text: name }] } });
  await page.goto(`/#/boards/${b.id}`);
  await page.locator(".b-item.b-image").click();
  await page.getByRole("button", { name: "Mark up" }).click();
  const dialog = await markUpAndSave(page);
  if (process.env.SHOTS) {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.screenshot({ path: `${process.env.SHOTS}/markup-saved-light.png` });
    await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
    await page.waitForTimeout(600);
    await page.screenshot({ path: `${process.env.SHOTS}/markup-saved-dark.png` });
  }

  await expect.poll(async () => (await items(request, b.id))[0]!.text).not.toBe(name);
  const made = (await items(request, b.id))[0]!;
  expect(made.w).toBeCloseTo(300, -1);
  const bytes = await (await request.get(`/api/boards/files/${made.text}`)).body();
  expect(bytes.includes("HIDDEN-WORDS")).toBe(false);
  const got = await pixels(page, `/api/boards/files/${made.text}`);
  expect(got.w).toBeGreaterThan(295);
  expect(got.w).toBeLessThan(305);
  expect(got.green).toBe(0);
  // only the arrow and the number are red, and none of it where the patch was
  expect(got.red).toBeLessThan(2500);

  await dialog.getByRole("button", { name: "Remove the original for good" }).click();
  await dialog.getByRole("button", { name: "Yes, remove it for good" }).click();
  await expect(dialog.getByText("removed for good")).toBeVisible({ timeout: 15_000 });
  expect((await request.get(`/api/boards/files/${name}`)).status()).toBe(404);
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(page.locator(".b-img")).toHaveCount(1);
});

test("B-131 note: the note shows the new picture and keeps the original unless it is removed", async ({ page, request }) => {
  const png = await shot(page, 22);
  const { url, name } = (await (await request.post("/api/notes/attachments", { data: png })).json()) as { url: string; name: string };
  const note = (await (await request.post("/api/notes", { data: { title: `Shot ${Date.now()}`, body: `Before\n\n![shot](${url})\n\nAfter` } })).json()) as { id: string };
  await page.goto(`/#/notes/${note.id}`);
  await page.locator(".ProseMirror img[alt=shot]").click();
  await page.getByRole("button", { name: "Mark up" }).click();
  const dialog = await markUpAndSave(page);
  const body = async () => ((await (await request.get(`/api/notes/${note.id}`)).json()) as { body: string }).body;
  await expect.poll(body).not.toContain(name);
  expect(await body()).toMatch(/Before[\s\S]*!\[shot\]\(\/api\/notes\/files\/[0-9a-f]{64}\.png\)[\s\S]*After/);
  await dialog.getByRole("button", { name: "Keep the original" }).click();
  expect((await request.get(url)).status()).toBe(200);
});

test("B-162: clicking a selected picture leaves it selected", async ({ page, request }) => {
  const png = await shot(page, 33);
  const { url } = (await (await request.post("/api/notes/attachments", { data: png })).json()) as { url: string };
  const note = (await (await request.post("/api/notes", { data: { title: `Twice ${Date.now()}`, body: `![shot](${url})\n\nAfter` } })).json()) as { id: string };
  await page.goto(`/#/notes/${note.id}`);
  const picture = page.locator(".ProseMirror img[alt=shot]");
  const bar = page.getByRole("toolbar", { name: "Picture" });
  for (let click = 0; click < 4; click++) {
    await picture.click();
    await page.waitForTimeout(600); // not a double click
    await expect(bar).toBeVisible();
    await expect(page.locator(".note-pic.ProseMirror-selectednode")).toHaveCount(1);
  }
});
