import { expect, test, type APIRequestContext, type Page, type Route } from "@playwright/test";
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
  await lockOpen(request); // other specs leave locked things: removing then needs the lock open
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
  await lockOpen(request); // other specs leave locked things: removing then needs the lock open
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

const PASSWORD = "office secret 42"; // the same as lock.spec.ts: the specs share one server
async function lockOpen(request: APIRequestContext) {
  const s = (await (await request.get("/api/lock")).json()) as { configured: boolean };
  expect((await request.post(`/api/lock/${s.configured ? "unlock" : "setup"}`, { data: { password: PASSWORD } })).ok()).toBe(true);
}
// An original is only removed while the lock is open (a locked note may use it), and the specs before this one may have closed it.
test.beforeEach(async ({ request }) => {
  if (((await (await request.get("/api/lock")).json()) as { configured: boolean }).configured) await lockOpen(request);
});
/** What the page hears when the lock closes elsewhere. */
async function closeLock(page: Page, request: APIRequestContext) {
  expect((await request.post("/api/lock/lock")).ok()).toBe(true);
  await page.evaluate(() => new BroadcastChannel("ppos-lock").postMessage({ type: "lock-closed" }));
}
const dialogOf = (page: Page) => page.getByRole("dialog", { name: "Mark up picture" });

/** A picture made by the browser, as a file of the given type. */
async function drawn(page: Page, type: string, paint: string): Promise<Buffer> {
  await page.goto("/");
  const url = await page.evaluate(
    ([type, paint]) => {
      const c = document.createElement("canvas");
      c.width = 400;
      c.height = 300;
      const g = c.getContext("2d")!;
      new Function("g", paint!)(g);
      return c.toDataURL(type, 0.95);
    },
    [type, paint],
  );
  return Buffer.from(url.split(",")[1]!, "base64");
}

/** A note with the picture, its dialog open and one black-out over 40..140 × 40..90. */
async function inNote(page: Page, request: APIRequestContext, data: Buffer, locked = false) {
  const note = (await (await request.post("/api/notes", { data: { title: `M ${Date.now()}`, body: "x", locked } })).json()) as { id: string; rev: number };
  const { url } = (await (await request.post(`/api/notes/attachments?note_id=${note.id}`, { data })).json()) as { url: string };
  expect((await request.patch(`/api/notes/${note.id}`, { data: { body: `![shot](${url})\n\nAfter`, base_rev: note.rev } })).ok()).toBe(true);
  await page.goto(`/#/notes/${note.id}`);
  await page.locator(".ProseMirror img[alt=shot]").click();
  await page.getByRole("button", { name: "Mark up" }).click();
  await blackOut(page);
  const body = async () => ((await (await request.get(`/api/notes/${note.id}`)).json()) as { body: string }).body;
  return { id: note.id, url, body };
}
async function blackOut(page: Page) {
  const canvas = dialogOf(page).getByLabel("Picture being marked up");
  await expect.poll(async () => canvas.evaluate((c: HTMLCanvasElement) => c.width)).toBe(400);
  await page.waitForTimeout(400); // the dialog grows into place
  const box = (await canvas.boundingBox())!;
  const k = box.width / 400;
  await page.mouse.move(box.x + 40 * k, box.y + 40 * k);
  await page.mouse.down();
  await page.mouse.move(box.x + 140 * k, box.y + 90 * k, { steps: 4 });
  await page.mouse.up();
}
/** Save, and the new picture's address and answer. */
async function saved(page: Page, request: APIRequestContext, body: () => Promise<string>, was: string) {
  await dialogOf(page).getByRole("button", { name: "Save marked-up picture" }).click();
  await expect(dialogOf(page).getByText("The original picture is still stored")).toBeVisible();
  await expect.poll(body).not.toContain(was);
  const url = /\/api\/notes\/files\/[0-9a-f]{64}\.(?:png|jpg)/.exec(await body())![0];
  const res = await request.get(url);
  return { url, headers: res.headers(), bytes: await res.body() };
}
/** Red, green, blue, opacity at points of a stored picture. */
const at = (page: Page, url: string, points: [number, number][]) =>
  page.evaluate(
    async ([url, points]) => {
      const bitmap = await createImageBitmap(await (await fetch(url)).blob());
      const c = document.createElement("canvas");
      c.width = bitmap.width;
      c.height = bitmap.height;
      const g = c.getContext("2d")!;
      g.drawImage(bitmap, 0, 0);
      return points.map(([x, y]) => [...g.getImageData(x, y, 1, 1).data]);
    },
    [url, points] as const,
  );

test("B-131: a JPEG loses its EXIF and thumbnail, and its black-out covers whole blocks", async ({ page, request }) => {
  const plain = await drawn(page, "image/jpeg", "g.fillStyle='#fff';g.fillRect(0,0,400,300);g.fillStyle='#f00';g.fillRect(40,40,100,50)");
  const thumb = await drawn(page, "image/jpeg", "g.fillStyle='#f00';g.fillRect(0,0,40,30)");
  // APP1 "Exif": a TIFF header, an empty first directory, and a thumbnail with words of its own
  const exif = Buffer.concat([Buffer.from("Exif\0\0MM\0*\0\0\0\x08\0\0\0\0\0\0", "latin1"), Buffer.from("THUMB-SECRET"), thumb.subarray(0, 40_000)]);
  const head = Buffer.alloc(4);
  head.writeUInt16BE(0xffe1, 0);
  head.writeUInt16BE(exif.length + 2, 2);
  const jpeg = Buffer.concat([plain.subarray(0, 2), head, exif, plain.subarray(2)]);
  const { url, body } = await inNote(page, request, jpeg);
  expect((await (await request.get(url)).body()).includes("THUMB-SECRET")).toBe(true);
  const made = await saved(page, request, body, url);
  expect(made.url).toMatch(/\.jpg$/);
  for (const trace of ["THUMB-SECRET", "Exif"]) expect(made.bytes.includes(trace)).toBe(false);
  expect(made.bytes.indexOf(Buffer.from([0xff, 0xd8, 0xff]), 3)).toBe(-1); // no second picture inside
  const [inside, beyond, clear] = await at(page, made.url, [[90, 65], [28, 65], [10, 65]]);
  expect(Math.max(...inside!.slice(0, 3))).toBeLessThan(12);
  expect(Math.max(...beyond!.slice(0, 3))).toBeLessThan(40); // 12 pixels outside what was drawn
  expect(clear![0]).toBeGreaterThan(230);
});

test("B-131: a transparent PNG stays transparent, the black-out is solid", async ({ page, request }) => {
  const png = await drawn(page, "image/png", "g.fillStyle='rgba(255,0,0,0.3)';g.fillRect(40,40,100,50);g.fillStyle='#00f';g.fillRect(200,200,50,50)");
  const { url, body } = await inNote(page, request, png);
  const made = await saved(page, request, body, url);
  const [inside, empty, blue] = await at(page, made.url, [[90, 65], [350, 20], [220, 220]]);
  expect(inside).toEqual([0, 0, 0, 255]);
  expect(empty![3]).toBe(0);
  expect(blue).toEqual([0, 0, 255, 255]);
});

test("B-131: in a locked note and on a locked board the new picture is a locked one; the lock closing takes the dialog", async ({ page, request }) => {
  await lockOpen(request);
  const red = await drawn(page, "image/png", "g.fillStyle='#fff';g.fillRect(0,0,400,300);g.fillStyle='#f00';g.fillRect(40,40,100,50)");
  const gone = async () => {
    await expect(dialogOf(page)).toHaveCount(0, { timeout: 25_000 }); // the page asks every 15 s
    await expect(page.locator(".markup canvas")).toHaveCount(0);
    await expect(page.locator('img[src^="blob:"]')).toHaveCount(0);
  };

  const note = await inNote(page, request, red, true);
  await dialogOf(page).getByRole("button", { name: "Text", exact: true }).click();
  await dialogOf(page).getByLabel("Words to place").fill("Call the bank");
  await dialogOf(page).getByLabel("Picture being marked up").click({ position: { x: 200, y: 200 } });
  const made = await saved(page, request, note.body, note.url);
  expect(made.headers["cache-control"]).toBe("no-store");
  await dialogOf(page).getByRole("button", { name: "Keep the original" }).click();
  await page.locator(".ProseMirror img[alt=shot]").click();
  await page.getByRole("button", { name: "Mark up" }).click();
  await blackOut(page);
  await closeLock(page, request);
  await gone();

  await lockOpen(request);
  const b = (await (await request.post("/api/boards", { data: { title: `Locked markup ${Date.now()}` } })).json()) as { id: string };
  const { name } = (await (await request.post(`/api/boards/${b.id}/images`, { data: red })).json()) as { name: string };
  await request.post(`/api/boards/${b.id}/changes`, { data: { upserts: [{ id: "p", kind: "image", x: 100, y: 100, w: 400, h: 300, z: 1, text: name }] } });
  expect((await request.post(`/api/boards/${b.id}/lock`)).ok()).toBe(true);
  await page.goto(`/#/boards/${b.id}`);
  await page.locator(".b-item.b-image").click();
  await page.getByRole("button", { name: "Mark up" }).click();
  await blackOut(page);
  await dialogOf(page).getByRole("button", { name: "Save marked-up picture" }).click();
  await expect(dialogOf(page).getByText("The original picture is still stored")).toBeVisible();
  await expect.poll(async () => (await items(request, b.id))[0]!.text).not.toBe(name);
  expect((await request.get(`/api/boards/files/${(await items(request, b.id))[0]!.text}`)).headers()["cache-control"]).toBe("no-store");
  await dialogOf(page).getByRole("button", { name: "Keep the original" }).click();
  await page.locator(".b-item.b-image").click();
  await page.getByRole("button", { name: "Mark up" }).click();
  await blackOut(page);
  await closeLock(page, request);
  await gone();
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

test("B-131 note changed elsewhere: it says the note is not saved, and the new picture is not lost", async ({ page, request }) => {
  await lockOpen(request);
  const png = await shot(page, 33);
  const { url, name } = (await (await request.post("/api/notes/attachments", { data: png })).json()) as { url: string; name: string };
  const note = (await (await request.post("/api/notes", { data: { title: `Shot elsewhere ${Date.now()}`, body: `Before\n\n![shot](${url})\n\nAfter` } })).json()) as { id: string };
  const body = async () => ((await (await request.get(`/api/notes/${note.id}`)).json()) as { body: string }).body;
  await page.goto(`/#/notes/${note.id}`);
  await page.locator(".ProseMirror img[alt=shot]").click();
  await page.getByRole("button", { name: "Mark up" }).click();
  expect((await request.patch(`/api/notes/${note.id}`, { data: { body: `Before\n\n![shot](${url})\n\nAfter, from another window` } })).ok()).toBe(true);
  await blackOut(page);
  await dialogOf(page).getByRole("button", { name: "Save marked-up picture" }).click();
  await expect(dialogOf(page).getByRole("heading", { name: "Not saved yet" })).toBeVisible();
  await expect(dialogOf(page).getByRole("button", { name: "Remove the original for good" })).toHaveCount(0);
  await dialogOf(page).getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: /Load the new version/ }).click();
  await expect(page.getByText("The marked-up picture was kept")).toBeVisible();
  await expect.poll(body).not.toContain(name);
  await page.reload(); // the note got it: nothing more to say, also after a reload
  await page.waitForTimeout(2000);
  await expect(page.getByText(/The picture you marked up/)).toHaveCount(0);
  expect(await body()).toMatch(/!\[shot\]\(\/api\/notes\/files\/[0-9a-f]{64}\.png\)[\s\S]*from another window/);
});

/** A note with the given body around one picture, a mark-up of which could not be saved: the other window was first. */
async function markedElsewhere(page: Page, request: APIRequestContext, mark: number, opts: { locked?: boolean; body: (url: string) => string; nth?: number }) {
  await lockOpen(request);
  const png = await shot(page, mark);
  const made = (await (await request.post("/api/notes", { data: { title: `Elsewhere ${mark} ${Date.now()}`, body: "x", locked: !!opts.locked } })).json()) as { id: string; rev: number };
  const { url, name } = (await (await request.post(`/api/notes/attachments?note_id=${made.id}`, { data: png })).json()) as { url: string; name: string };
  expect((await request.patch(`/api/notes/${made.id}`, { data: { body: opts.body(url), base_rev: made.rev } })).ok()).toBe(true);
  const body = async () => ((await (await request.get(`/api/notes/${made.id}`)).json()) as { body: string }).body;
  await page.goto(`/#/notes/${made.id}`);
  // The page looks at the note by itself every few seconds. It must not do so between the other window's save and this one,
  // or it takes over the newer text and there is no conflict to test (seen on a loaded machine).
  const reads = new RegExp(`/api/notes/${made.id}$`);
  const unread = (route: Route) => (route.request().method() === "GET" ? route.abort() : route.fallback());
  await markPicture(page, opts.nth ?? 0, async () => {
    await page.route(reads, unread);
    expect((await request.patch(`/api/notes/${made.id}`, { data: { body: `${opts.body(url)}\n\nFrom another window` } })).ok()).toBe(true);
  });
  await page.unroute(reads, unread);
  return { id: made.id, url, name, body };
}
/** Black out in the note's picture and try to save it, which the note cannot just now. */
async function markPicture(page: Page, nth: number, meanwhile?: () => Promise<void>) {
  await page.locator(".ProseMirror img[alt=shot]").nth(nth).click();
  await page.getByRole("button", { name: "Mark up" }).click();
  await meanwhile?.();
  await blackOut(page);
  await dialogOf(page).getByRole("button", { name: "Save marked-up picture" }).click();
  await expect(dialogOf(page).getByRole("heading", { name: "Not saved yet" })).toBeVisible();
  await dialogOf(page).getByRole("button", { name: "Close" }).click();
}
/** The lock closes as the note is next read: before the page has heard of it. */
async function closesAtNextRead(page: Page, request: APIRequestContext, id: string) {
  let closed = false;
  let asked = 0; // the unlock dialog asks once; the page's own looks after that are held back, so no lock screen comes
  await page.route(`**/api/lock`, (route) => (route.request().method() === "GET" && closed && asked++ ? route.abort() : route.continue()));
  await page.route(/\/api\/notes\/[^/]+$/, async (route) => {
    if (route.request().method() === "GET") {
      if (closed) return route.abort(); // nor another look at the note, which would bring the lock screen
      closed = true;
      expect((await request.post("/api/lock/lock")).ok()).toBe(true);
    }
    await route.continue();
  });
}
async function unlockInDialog(page: Page) {
  const ask = page.getByRole("dialog", { name: "Unlock" });
  await ask.getByLabel("Password").fill(PASSWORD);
  await ask.getByRole("button", { name: "Unlock", exact: true }).click();
  await expect(ask).toHaveCount(0);
  await page.unroute("**/api/lock"); // only now: a look in between would say "closed" and bring the lock screen
  await page.unroute(/\/api\/notes\/[^/]+$/);
}
const pictures = (text: string) => [...text.matchAll(/!\[shot\]\(([^)\s]+)/g)].map((m) => m[1]!);

test("B-131: the lock closes under the conflict banner; loading loads nothing sealed and no word is lost", async ({ page, request }) => {
  const n = await markedElsewhere(page, request, 41, { locked: true, body: (url) => `Before\n\n![shot](${url})\n\nAfter` });
  await closesAtNextRead(page, request, n.id);
  await page.getByRole("button", { name: /Load the new version/ }).click();
  await expect(page.getByRole("dialog", { name: "Unlock" })).toBeVisible();
  // the owner's text and the choice are still there
  await expect(page.locator(".ProseMirror")).toContainText("Before");
  await expect(page.locator(".ProseMirror")).toContainText("After");
  await expect(page.getByText("This note changed somewhere else")).toBeVisible();
  await unlockInDialog(page);
  await page.waitForTimeout(2000); // a save that had been waiting for the lock would be through
  expect(await n.body()).toContain("From another window");
  expect(await n.body()).toContain("Before");
  await page.getByRole("button", { name: /Load the new version/ }).click();
  await expect(page.getByText("The marked-up picture was kept")).toBeVisible();
  await expect.poll(n.body).not.toContain(n.name);
  expect(await n.body()).toMatch(/Before[\s\S]*!\[shot\][\s\S]*After[\s\S]*From another window/);
});

test("B-131: the lock closes as a copy is being kept; neither the note nor the copy loses a word", async ({ page, request }) => {
  const n = await markedElsewhere(page, request, 42, { locked: true, body: (url) => `Before\n\n![shot](${url})\n\nAfter` });
  const before = await n.body();
  // closed right after the copy is made: the note is then read sealed, to be shown in place of the text here
  await page.route("**/api/notes", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const response = await route.fetch();
    expect((await request.post("/api/lock/lock")).ok()).toBe(true);
    await route.fulfill({ response });
  });
  await page.getByRole("button", { name: /Keep mine as a copy/ }).click();
  await expect(page.getByRole("region", { name: "Locked note" })).toBeVisible({ timeout: 20_000 });
  await lockOpen(request);
  await page.waitForTimeout(2000);
  expect(await n.body()).toBe(before);
});

test("B-131: marked up twice before loading, the original is in no place any more", async ({ page, request }) => {
  const n = await markedElsewhere(page, request, 43, { body: (url) => `Before\n\n![shot](${url})\n\nAfter` });
  await markPicture(page, 0);
  await page.getByRole("button", { name: /Load the new version/ }).click();
  await expect(page.getByText("The marked-up picture was kept")).toBeVisible();
  await expect.poll(n.body).not.toContain(n.name);
  expect(pictures(await n.body())).toHaveLength(1);
  expect(await n.body()).toMatch(/Before[\s\S]*!\[shot\][\s\S]*After[\s\S]*From another window/);
});

test("B-131: the same picture twice: the marked one is replaced, not the first", async ({ page, request }) => {
  const n = await markedElsewhere(page, request, 44, { body: (url) => `![shot](${url})\n\nMiddle\n\n![shot](${url})\n\nAfter`, nth: 1 });
  await page.getByRole("button", { name: /Load the new version/ }).click();
  await expect(page.getByText("The marked-up picture was kept")).toBeVisible();
  await expect.poll(async () => pictures(await n.body())[1]).not.toBe(n.url);
  expect(pictures(await n.body())).toHaveLength(2);
  expect(pictures(await n.body())[0]).toBe(n.url);
});

const ONLY_IN = /The picture you marked up is only in “/;
const NOT_IN = "The picture you marked up did not get into the note. The note still shows the unmarked one.";
const unlockOnPanel = async (page: Page) => {
  // the copy that could not be made has asked already; after a reload nothing has
  const ask = page.getByRole("dialog", { name: "Unlock" });
  await page.waitForTimeout(1500);
  if (!(await ask.isVisible())) await page.getByRole("region", { name: "Locked note" }).getByRole("button", { name: "Unlock" }).click();
  await ask.getByLabel("Password").fill(PASSWORD);
  await ask.getByRole("button", { name: "Unlock", exact: true }).click();
  await expect(ask).toHaveCount(0);
};
/** A locked note, its picture blacked out, the conflict still open when the lock closes elsewhere. */
async function lockedAway(page: Page, request: APIRequestContext, mark: number) {
  const n = await markedElsewhere(page, request, mark, { locked: true, body: (url) => `Before\n\n![shot](${url})\n\nAfter` });
  await closeLock(page, request);
  await expect(page.getByRole("region", { name: "Locked note" })).toBeVisible();
  return n;
}
/** Nothing kept in the browser names the picture, a title or a word of the note. */
const keptInBrowser = (page: Page) => page.evaluate(() => Object.entries(localStorage).filter(([k]) => k.startsWith("ppos.marked-away.")).map(([k, v]) => k + v).join(" "));

test("B-131: the lock closes with the conflict open: it stays said that only the copy has the marked picture", async ({ page, request }) => {
  test.slow(); // over 15 s of this test are waits of its own
  const n = await lockedAway(page, request, 51);
  await expect(page.getByText(ONLY_IN)).toHaveCount(0); // no title while locked
  expect(await keptInBrowser(page)).not.toMatch(/api\/notes|Elsewhere|Before/);
  await unlockOnPanel(page);
  const said = page.locator("[data-sonner-toast]", { hasText: ONLY_IN });
  await expect(said).toBeVisible();
  await expect(said).toContainText("The note still shows the unmarked one.");
  await expect(page.getByText(NOT_IN)).toHaveCount(0);
  await page.waitForTimeout(12_000); // longer than the other messages live
  await expect(said).toBeVisible();
  await page.reload();
  await expect(said).toBeVisible();
  // the lock closes again: the title goes, and comes back with the lock
  await closeLock(page, request);
  await expect(said).toHaveCount(0);
  await unlockOnPanel(page);
  await expect(said).toBeVisible();
  await said.getByRole("button", { name: "Open" }).click();
  await expect(page.locator(".ProseMirror img[alt=shot]")).toBeVisible();
  const copy = page.url().split("/").pop()!;
  expect(copy).not.toBe(n.id);
  const text = ((await (await request.get(`/api/notes/${copy}`)).json()) as { body: string }).body;
  expect(text).toContain("After");
  expect(text).not.toContain(n.name);
  expect(await n.body()).toContain(n.name);
  await page.reload();
  await page.waitForTimeout(2000);
  await expect(page.getByText(ONLY_IN)).toHaveCount(0); // opened: not said again
});

test("B-131: reloaded before the unlock, it is still said after it that the note shows the unmarked picture", async ({ page, request }) => {
  const n = await lockedAway(page, request, 52);
  page.on("dialog", (d) => void d.accept()); // "leave the page?"
  await page.reload();
  await expect(page.getByRole("region", { name: "Locked note" })).toBeVisible();
  await expect(page.getByText(NOT_IN)).toHaveCount(0);
  await unlockOnPanel(page);
  const said = page.locator("[data-sonner-toast]", { hasText: NOT_IN });
  await expect(said).toBeVisible();
  await page.reload();
  await expect(said).toBeVisible();
  await said.getByRole("button", { name: "Close toast" }).click();
  await page.reload();
  await page.waitForTimeout(2000);
  await expect(page.getByText(NOT_IN)).toHaveCount(0);
  expect(await n.body()).toContain(n.name);
});

test("B-131: marked up twice and kept as a copy: one message, and none once a note got its picture", async ({ page, request }) => {
  const n = await markedElsewhere(page, request, 53, { body: (url) => `Before\n\n![shot](${url})\n\nAfter` });
  await markPicture(page, 0);
  await page.getByRole("button", { name: /Keep mine as a copy/ }).click();
  await expect(page.getByText(ONLY_IN)).toHaveCount(1);
  await expect(page.getByText(NOT_IN)).toHaveCount(0);
  expect(await n.body()).toContain(n.name);
});
