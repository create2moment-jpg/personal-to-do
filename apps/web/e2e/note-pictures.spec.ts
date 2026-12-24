import { type APIRequestContext, expect, type Page, test } from "@playwright/test";

// Screenshots into the app and pictures in notes (B-151). Every picture here is drawn by the test.

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGMwSJgARAwQCgAeDgSBHTXVHgAAAABJRU5ErkJggg==", "base64");
/** The same picture with other bytes at the end: a new one for the app. */
const bytes = (n: number) => Buffer.concat([PNG, Buffer.from(`${Date.now()}-${n}`)]).toString("base64");
const PASSWORD = "office secret 42";

const make = async (request: APIRequestContext, title: string, body: string) => (await (await request.post("/api/notes", { data: { title, body } })).json()) as { id: string };
const body = async (request: APIRequestContext, id: string) => (await (await request.get(`/api/notes/${id}`)).json()).body as string;
const stamp = () => `${Date.now()}-${Math.floor(Math.random() * 1e4)}`;

/** Paste as the browser does: on what has the focus. `names`: several files at once. */
async function paste(page: Page, ...names: string[]) {
  const files = names.map((name, i) => ({ name, b64: bytes(i) }));
  await page.evaluate((all) => {
    const dt = new DataTransfer();
    for (const f of all) dt.items.add(new File([Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0))], f.name, { type: "image/png" }));
    (document.activeElement ?? document.body).dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  }, files);
}
const box = (page: Page) => page.getByRole("dialog", { name: "Add a picture" });

test("a picture pasted anywhere asks where it goes; nothing is sent before; Escape drops it", async ({ page, request }) => {
  let sent = 0;
  page.on("request", (r) => void (r.url().includes("/attachments") && sent++));
  const last = await make(request, `Opened last ${stamp()}`, "Old words");
  await page.goto(`/#/notes/${last.id}`);
  await expect(page.locator(".ProseMirror")).toContainText("Old words");
  await page.goto("/#/today");
  await expect(page.getByRole("heading").first()).toBeVisible();

  await paste(page, "image.png");
  await expect(box(page).getByRole("radio", { name: "New note" })).toBeChecked();
  await expect(box(page).getByRole("radio", { name: /Opened last/ })).toBeVisible();
  await expect(box(page).getByRole("radio", { name: "Today’s journal" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(box(page)).toBeHidden();
  expect(sent).toBe(0);

  // a line, the note opened last with the arrow keys, Enter
  await paste(page, "image.png");
  await expect(box(page).getByRole("radio", { name: /Opened last/ })).toBeVisible();
  await box(page).getByLabel("A line with the picture").fill("From the call");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(box(page).getByRole("radio", { name: /Opened last/ })).toBeChecked();
  await page.keyboard.press("Enter");
  await expect(box(page)).toBeHidden();
  await expect.poll(() => body(request, last.id)).toMatch(/^Old words\n\nFrom the call\n\n!\[\]\(\/api\/notes\/files\/[0-9a-f]{64}\.png\)\n?$/);

  // the last choice is the first one next time
  await paste(page, "image.png");
  await expect(box(page).getByRole("radio", { name: /Opened last/ })).toBeChecked();
  await page.keyboard.press("ArrowUp"); // journal
  await page.keyboard.press("ArrowUp"); // new note
  await box(page).getByLabel("A line with the picture").fill("Zebra receipt");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Note “Zebra receipt” made")).toBeVisible();
  await expect(box(page)).toBeHidden();

  // one Escape does not throw a typed line away
  await paste(page, "image.png");
  await box(page).getByLabel("A line with the picture").fill("half a thought");
  await page.keyboard.press("Escape");
  await expect(page.getByText("Discard the picture and your line?")).toBeVisible();
  await page.getByRole("button", { name: "Discard" }).click();
  await expect(box(page)).toBeHidden();
});

test("quick capture and Ctrl+K take a screenshot too", async ({ page }) => {
  await page.goto("/#/today");
  await expect(page.getByRole("heading").first()).toBeVisible();
  await page.keyboard.press("c");
  await page.getByLabel("Capture text").fill("still typing");
  await paste(page, "image.png");
  await expect(box(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByLabel("Capture text")).toHaveValue("still typing");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Discard" }).click();

  // no right to read the clipboard: the box waits for Ctrl+V
  await page.keyboard.press("Control+k");
  await page.keyboard.type("paste a screenshot");
  await page.keyboard.press("Enter");
  await expect(box(page)).toContainText("paste your screenshot here");
  await expect(box(page).getByRole("button", { name: "Add" })).toBeDisabled();
  await paste(page, "image.png");
  await expect(box(page).locator(".shot-pictures img")).toHaveCount(1);
});

test("a failed upload keeps the picture with Try again, typing goes on, order is kept", async ({ page, request }) => {
  const note = await make(request, `Uploads ${stamp()}`, "Before");
  let refuse = 1;
  await page.route("**/api/notes/attachments**", (route) => (refuse-- > 0 ? route.abort() : route.fallback()));
  await page.goto(`/#/notes/${note.id}`);
  await page.locator(".ProseMirror p").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await paste(page, "one.png", "two.png", "three.png");
  await expect(page.locator(".note-upload.failed")).toContainText("Not added");
  await page.keyboard.type("typed after");
  await expect.poll(() => body(request, note.id)).toContain("typed after");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.locator(".note-upload")).toHaveCount(0);
  await expect.poll(() => body(request, note.id)).toMatch(/!\[one\]\([^)]+\)!\[two\]\([^)]+\)!\[three\]\([^)]+\)typed after/);
});

test("a picture's tools: width, align, caption, new line, large view, delete, each undone; an untouched note stays", async ({ page, request }) => {
  const url = (await (await request.post("/api/notes/attachments", { data: Buffer.from(bytes(9), "base64"), headers: { "Content-Type": "application/octet-stream" } })).json()).url as string;
  const text = `A\n\n![shot](${url})\n\nB`;
  const other = await make(request, `Untouched ${stamp()}`, text);
  const note = await make(request, `Tools ${stamp()}`, text);
  await page.goto(`/#/notes/${other.id}`);
  await expect(page.locator(".note-pic img")).toBeVisible();
  await page.goto(`/#/notes/${note.id}`);
  const bar = page.getByRole("toolbar", { name: "Picture" });
  const pick = () => page.locator(".note-pic img").click();
  // the little picture is shown bigger so that its corner can be taken
  await pick();
  await expect(bar).toBeVisible();
  const handle = (await page.locator(".note-pic-handle").boundingBox())!;
  await page.mouse.move(handle.x + 5, handle.y + 5);
  await page.mouse.down();
  await page.mouse.move(handle.x + 200, handle.y + 5, { steps: 5 });
  await page.mouse.up();
  await expect.poll(() => body(request, note.id)).toMatch(/!\[shot\|\d+\]/);
  await bar.getByRole("button", { name: "Align centre" }).click();
  await expect.poll(() => body(request, note.id)).toContain('<span style="display: block; text-align: center">![shot|');
  await bar.getByRole("button", { name: "Caption" }).click();
  await bar.getByLabel("Caption").fill("The plan");
  await page.keyboard.press("Enter");
  await expect(page.locator(".note-pic-caption")).toHaveText("The plan");
  await expect.poll(() => body(request, note.id)).toContain("![The plan|");
  await page.reload();
  await expect(page.locator(".note-pic-caption")).toHaveText("The plan");
  expect(await page.locator(".note-pic img").evaluate((i) => parseInt((i as HTMLElement).style.width, 10))).toBeGreaterThan(100);

  await page.locator(".note-pic img").dblclick();
  const viewer = page.getByRole("dialog", { name: "Picture" });
  await viewer.getByRole("button", { name: "Zoom in" }).click();
  await expect(viewer.getByRole("button", { name: /%$/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(viewer).toBeHidden();

  await pick();
  await page.keyboard.press("Tab"); // the tools by keyboard
  await expect(bar.getByRole("button", { name: "Align left" })).toBeFocused();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter"); // a new line after the picture, which stays
  await page.keyboard.type("under it");
  await expect(page.locator(".note-pic img")).toHaveCount(1);
  await expect.poll(() => body(request, note.id)).toMatch(/!\[The plan\|\d+\]\([^)]+\)(<\/span>)?\n\n.*under it/s);

  await pick();
  await bar.getByRole("button", { name: "Delete picture" }).click();
  await expect(page.locator(".note-pic img")).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expect(page.locator(".note-pic img")).toHaveCount(1);

  expect(await body(request, other.id)).toBe(text);
});

test("the slash menu adds a picture from a file at the cursor", async ({ page, request }) => {
  const note = await make(request, `Slash ${stamp()}`, "Start");
  await page.goto(`/#/notes/${note.id}`);
  await page.locator(".ProseMirror p").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" /picture from");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+a");
  await page.keyboard.type("Start /picture");
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("option", { name: /Picture from a file/ }).click();
  await (await chooser).setFiles({ name: "drawing.png", mimeType: "image/png", buffer: PNG });
  await expect.poll(() => body(request, note.id)).toMatch(/Start !?\s*!\[drawing\]\(/);
});

test("a picture is copied, pasted by the slash menu, replaced and saved as a file", async ({ page, request, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const url = (await (await request.post("/api/notes/attachments", { data: Buffer.from(bytes(7), "base64"), headers: { "Content-Type": "application/octet-stream" } })).json()).url as string;
  const note = await make(request, `Copies ${stamp()}`, `![Chart|90](${url})\n\nend`);
  await page.goto(`/#/notes/${note.id}`);
  const bar = page.getByRole("toolbar", { name: "Picture" });
  await page.locator(".note-pic img").click();
  await bar.getByRole("button", { name: "Copy picture" }).click();
  await expect(page.getByText("Picture copied")).toBeVisible();
  const download = page.waitForEvent("download");
  await bar.getByRole("button", { name: "Save as file" }).click();
  expect((await download).suggestedFilename()).toBe("Chart.png");

  await page.getByText("end", { exact: true }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" /screenshot");
  await page.keyboard.press("Enter");
  await expect(page.locator(".note-pic img")).toHaveCount(2);

  await page.locator(".note-pic img").first().click();
  const chooser = page.waitForEvent("filechooser");
  await bar.getByRole("button", { name: "Replace picture" }).click();
  await (await chooser).setFiles({ name: "other.png", mimeType: "image/png", buffer: Buffer.from(bytes(8), "base64") });
  await expect.poll(() => body(request, note.id)).not.toContain(url);
  await expect.poll(() => body(request, note.id)).toMatch(/^!\[Chart\|90\]\(\/api\/notes\/files\/[0-9a-f]{64}\.png\)\n\nend !\[\]\(/);
  await page.keyboard.press("Control+z");
  await expect.poll(() => body(request, note.id)).toContain(url);
});

test("on a board a paste goes straight on the board; Ctrl+K asks and takes a line with it", async ({ page, request }) => {
  const board = (await (await request.post("/api/boards", { data: { title: `Pictures ${stamp()}` } })).json()) as { id: string };
  await page.goto(`/#/boards/${board.id}`);
  await expect(page.getByRole("application", { name: "Board canvas" })).toBeVisible();
  await paste(page, "image.png");
  await expect(page.locator(".b-image img")).toHaveCount(1);
  await expect(box(page)).toHaveCount(0);
  await page.keyboard.press("Control+k");
  await page.keyboard.type("paste a screenshot");
  await page.keyboard.press("Enter");
  await expect(box(page)).toContainText("paste your screenshot here");
  await paste(page, "image.png");
  await expect(box(page).getByRole("radio", { name: "On this board" })).toBeChecked();
  await box(page).getByLabel("A line with the picture").fill("Wall photo");
  await page.keyboard.press("Enter");
  await expect(page.locator(".b-image img")).toHaveCount(2);
  await expect(page.getByText("Wall photo")).toBeVisible();
  await expect(page.locator(".board-save")).toHaveText("Saved");
});

test("a locked note: offered only with the lock open, and its picture is never stored readable", async ({ page, request }) => {
  const status = (await (await request.get("/api/lock")).json()) as { configured: boolean };
  await (status.configured ? request.post("/api/lock/unlock", { data: { password: PASSWORD } }) : request.post("/api/lock/setup", { data: { password: PASSWORD } }));
  const note = await (await request.post("/api/notes", { data: { title: `Secret ${stamp()}`, body: "hidden words", locked: true } })).json();
  await page.goto(`/#/notes/${note.id}`);
  await expect(page.locator(".ProseMirror")).toContainText("hidden words");
  await page.locator(".crumbs").click();
  const stored: string[] = [];
  page.on("response", async (r) => void (r.url().includes("/attachments") && stored.push(((await r.json()) as { url: string }).url)));
  await paste(page, "image.png");
  await expect(box(page).getByRole("radio", { name: /Secret/ })).toBeVisible();
  await box(page).getByRole("radio", { name: /Secret/ }).check();
  await box(page).getByRole("button", { name: "Add" }).click();
  await expect(box(page)).toBeHidden();
  await expect.poll(() => stored.length).toBe(1);
  expect((await request.get(stored[0]!)).headers()["cache-control"]).toBe("no-store");
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))).not.toContain(stored[0]!.slice(-40));

  await request.post("/api/lock/lock");
  expect((await request.get(stored[0]!)).status()).toBe(423);
  await page.goto("/#/today");
  await page.reload();
  await expect(page.getByRole("heading").first()).toBeVisible();
  await paste(page, "image.png");
  await expect(box(page).getByRole("radio", { name: "New note" })).toBeVisible();
  await expect(box(page).getByRole("radio", { name: /Secret/ })).toHaveCount(0);
});

/** Uploads answer only after this long, the first one last. */
async function slowUploads(page: Page, ms: number[]) {
  let i = 0;
  await page.route("**/api/notes/attachments**", async (route) => {
    await new Promise((r) => setTimeout(r, ms[i++] ?? 100));
    await route.fallback();
  });
}
const typeAt = async (page: Page, id: string) => {
  await page.goto(`/#/notes/${id}`);
  await page.locator(".ProseMirror p").first().click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
};

test("pictures of a note left before they were stored are all added, in their order", async ({ page, request }) => {
  const note = await make(request, `Leave ${stamp()}`, "Before");
  await slowUploads(page, [2500, 1500, 500]);
  await typeAt(page, note.id);
  await paste(page, "one.png", "two.png", "three.png");
  await expect(page.locator(".note-upload")).toHaveCount(3);
  await page.goto("/#/today");
  await expect(page.getByText("Added to “Leave")).toBeVisible();
  await expect.poll(() => body(request, note.id)).toMatch(/^Before\n\n!\[one\]\([^)]+\)\n\n!\[two\]\([^)]+\)\n\n!\[three\]\([^)]+\)\n?$/);
});

test("a picture on its way into a deleted note goes into a new note or is dropped", async ({ page, request }) => {
  await slowUploads(page, [2000, 100, 2000]);
  for (const choice of ["Put it in a new note", "Drop it"]) {
    const note = await make(request, `Gone ${stamp()}`, "Before");
    await typeAt(page, note.id);
    await paste(page, "kept.png");
    await page.getByRole("button", { name: "Delete note" }).click();
    const sent: { copy_of?: string }[] = [];
    page.on("request", (r) => void (r.method() === "POST" && new URL(r.url()).pathname === "/api/notes" && sent.push(r.postDataJSON() as { copy_of?: string })));
    await page.getByRole("button", { name: choice }).click();
    if (choice === "Drop it") continue;
    await expect(page.getByText("Note “Pictures from a deleted note” made")).toBeVisible();
    expect(sent.map((s) => s.copy_of)).toEqual([note.id]); // what holds for the deleted note holds for this one
    const found = (await (await request.get("/api/notes?q=Pictures from a deleted note")).json()) as { id: string }[];
    expect(await body(request, found[0]!.id)).toMatch(/^!\[kept\]\(\/api\/notes\/files\//);
  }
  expect(await page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })))).toBe(true);
});

test("a typed caption is kept when one clicks elsewhere; Escape drops it", async ({ page, request }) => {
  const url = (await (await request.post("/api/notes/attachments", { data: Buffer.from(bytes(3), "base64"), headers: { "Content-Type": "application/octet-stream" } })).json()).url as string;
  const note = await make(request, `Captions ${stamp()}`, `![Old words|90](${url})\n\nend`);
  await page.goto(`/#/notes/${note.id}`);
  const bar = page.getByRole("toolbar", { name: "Picture" });
  const write = async (text: string) => {
    await page.locator(".note-pic img").click();
    await bar.getByRole("button", { name: "Caption" }).click();
    await bar.getByLabel("Caption").fill(text);
  };
  await write("2*3 = `six` &amp; more");
  await page.getByText("end", { exact: true }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" typed");
  await expect.poll(() => body(request, note.id)).toContain("end typed");
  await page.reload();
  await expect(page.locator(".note-pic-caption")).toHaveText("2*3 = `six` &amp; more");
  await write("thrown away");
  await page.keyboard.press("Escape");
  await expect(page.locator(".note-pic-caption")).toHaveText("2*3 = `six` &amp; more");
  await page.locator(".ProseMirror p").last().click(); // the picture is selected still: leave it first
  await write("Elsewhere");
  await page.locator(".crumbs").click();
  await expect.poll(() => body(request, note.id)).toContain('![Elsewhere|90](');
});

test("a lost answer makes one new note; a replaced picture that could not be is said", async ({ page, request }) => {
  await page.goto("/#/today");
  await expect(page.getByRole("heading").first()).toBeVisible();
  let lose = 1;
  await page.route("**/api/notes", async (route) => {
    if (route.request().method() !== "POST" || lose-- <= 0) return route.fallback();
    await route.fetch(); // made, but the answer never arrives
    await route.abort();
  });
  const title = `Once ${stamp()}`;
  await paste(page, "image.png");
  await box(page).getByRole("radio", { name: "New note" }).check();
  await box(page).getByLabel("A line with the picture").fill(title);
  await page.keyboard.press("Enter");
  await expect(box(page).getByRole("alert")).toContainText("Not added");
  await box(page).getByRole("button", { name: "Try again" }).click();
  await expect(box(page)).toBeHidden();
  const made = (await (await request.get(`/api/notes?q=${encodeURIComponent(title)}`)).json()) as unknown[];
  expect(made).toHaveLength(1);

  // Escape twice keeps the picture and the line
  await paste(page, "image.png");
  await box(page).getByLabel("A line with the picture").fill("keep me");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(box(page).getByLabel("A line with the picture")).toHaveValue("keep me");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Discard" }).click();

  // a title takes no picture, and says so
  const note = await make(request, `Replace ${stamp()}`, "x");
  await page.goto(`/#/notes/${note.id}`);
  await page.getByRole("textbox", { name: /title/i }).click();
  await paste(page, "image.png");
  await expect(page.getByText("A picture can’t go into this field")).toBeVisible();

  // words copied with their picture: the words go in, the picture is offered
  await page.locator(".ProseMirror p").click();
  await page.keyboard.press("End");
  await page.evaluate((b64) => {
    const dt = new DataTransfer();
    dt.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], "image.png", { type: "image/png" }));
    dt.setData("text/plain", " from a sheet");
    document.activeElement!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  }, bytes(4));
  await expect.poll(() => body(request, note.id)).toContain("from a sheet");
  await expect(page.locator(".note-pic img")).toHaveCount(0);
  await page.getByRole("button", { name: "Add the picture" }).click();
  await expect(page.locator(".note-pic img")).toHaveCount(1);

  // left before the new picture was stored
  await page.locator(".note-pic img").click();
  await slowUploads(page, [1500]);
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("toolbar", { name: "Picture" }).getByRole("button", { name: "Replace picture" }).click();
  await (await chooser).setFiles({ name: "new.png", mimeType: "image/png", buffer: Buffer.from(bytes(5), "base64") });
  await page.goto("/#/today");
  await expect(page.getByText("The picture was not replaced")).toBeVisible();
});

test("a note locked and deleted while its picture was on the way: the new note is locked too", async ({ page, request }) => {
  const status = (await (await request.get("/api/lock")).json()) as { configured: boolean };
  await (status.configured ? request.post("/api/lock/unlock", { data: { password: PASSWORD } }) : request.post("/api/lock/setup", { data: { password: PASSWORD } }));
  const note = await make(request, `Locked later ${stamp()}`, "Before");
  await slowUploads(page, [3000]);
  await typeAt(page, note.id);
  await paste(page, "late.png");
  await expect(page.locator(".note-upload")).toHaveCount(1);
  expect((await request.post(`/api/notes/${note.id}/lock`)).ok()).toBe(true);
  expect((await request.delete(`/api/notes/${note.id}`)).ok()).toBe(true);
  await page.getByRole("button", { name: "Put it in a new note" }).click();
  await expect(page.getByText("Note “Pictures from a deleted note” made")).toBeVisible();
  const found = (await (await request.get("/api/notes?q=Pictures from a deleted note")).json()) as { id: string; locked: boolean; updated_at: string }[];
  expect(found.sort((a, b) => b.updated_at.localeCompare(a.updated_at))[0]!.locked).toBe(true);
});

// pictures for the review
test("looks, light and dark", async ({ page, request }) => {
  const dir = process.env.PICS;
  test.skip(!dir, "only when pictures are asked for");
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/#/today");
  const draw = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 640;
    c.height = 360;
    const g = c.getContext("2d")!;
    g.fillStyle = "#e8eefc";
    g.fillRect(0, 0, 640, 360);
    g.fillStyle = "#3b5bdb";
    for (let i = 0; i < 6; i++) g.fillRect(60 + i * 90, 300 - 40 * (i + 1), 60, 40 * (i + 1));
    g.fillStyle = "#1c2547";
    g.font = "28px sans-serif";
    g.fillText("Synthetic chart", 40, 40);
    return c.toDataURL("image/png").split(",")[1]!;
  });
  const url = (await (await request.post("/api/notes/attachments", { data: Buffer.from(draw, "base64"), headers: { "Content-Type": "application/octet-stream" } })).json()).url as string;
  const note = await make(request, `Meeting wall ${stamp()}`, `The numbers from today:\n\n<span style="display: block; text-align: center">![Sales by month|520](${url})</span>\n\nNext: check the last two.`);
  for (const theme of ["light", "dark"]) {
    await page.evaluate((t) => localStorage.setItem("ppos.appearance", JSON.stringify({ theme: t })), theme);
    await page.emulateMedia({ colorScheme: theme as "light" | "dark" });
    await page.goto(`/#/notes/${note.id}`);
    await page.reload();
    await page.locator(".note-pic img").click();
    await expect(page.getByRole("toolbar", { name: "Picture" })).toBeVisible();
    await page.screenshot({ path: `${dir}/note-picture-${theme}.png` });
    await page.locator(".note-pic img").dblclick();
    await expect(page.getByRole("dialog", { name: "Picture" }).locator("img")).toBeVisible();
    await page.screenshot({ path: `${dir}/picture-large-${theme}.png` });
    await page.keyboard.press("Escape");
    await page.locator(".crumbs").click();
    await page.evaluate(async (b64) => {
      const dt = new DataTransfer();
      dt.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], "image.png", { type: "image/png" }));
      (document.activeElement as HTMLElement | null)?.blur();
      document.body.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    }, draw);
    await expect(box(page).getByRole("radio", { name: "Today’s journal" })).toBeVisible();
    await page.screenshot({ path: `${dir}/paste-box-${theme}.png` });
    await page.keyboard.press("Escape");
  }
});

/** The box does not know yet where a picture can go: today's page (and the journal) is held back until `release`. */
async function slowBox(page: Page) {
  await page.goto("/#/reviews");
  await expect(page.getByRole("heading").first()).toBeVisible();
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  await page.route("**/api/today**", async (r) => (await held, await r.continue()));
  const sent: string[] = [];
  page.on("request", (r) => void (r.url().includes("/attachments") && sent.push(r.url())));
  return { release, sent, held };
}

test("Enter before the box knows where the picture can go is not lost: it is added when it does", async ({ page }) => {
  const slow = await slowBox(page);
  await paste(page, "image.png");
  await box(page).getByLabel("A line with the picture").fill("Pressed early");
  await page.keyboard.press("Enter");
  await expect(box(page).getByRole("button", { name: "Adding…" })).toBeDisabled();
  expect(slow.sent).toEqual([]);
  slow.release();
  await expect(box(page)).toBeHidden();
  await expect(page.locator("[data-sonner-toast]", { hasText: "Pressed early" })).toContainText("made");
});

test("Escape gives up the waiting Enter and keeps the box; nothing is added later", async ({ page }) => {
  const slow = await slowBox(page);
  await paste(page, "image.png");
  await box(page).getByRole("button", { name: "Add", exact: true }).click();
  await expect(box(page).getByRole("button", { name: "Adding…" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(box(page).getByRole("button", { name: "Add", exact: true })).toBeEnabled();
  slow.release();
  await expect(box(page).getByRole("radio", { name: "Today’s journal" })).toBeVisible();
  await page.waitForTimeout(800);
  await expect(box(page)).toBeVisible();
  expect(slow.sent).toEqual([]);
});

test("when the target changes as the rest arrives, the waiting Enter adds nothing: it is asked for again", async ({ page, request }) => {
  const last = await make(request, `Chosen before ${stamp()}`, "Old words");
  await page.goto(`/#/notes/${last.id}`);
  await expect(page.locator(".ProseMirror")).toContainText("Old words");
  await page.evaluate(() => localStorage.setItem("ppos-picture-target", "last"));
  const slow = await slowBox(page);
  await page.route(`**/api/notes/${last.id}`, async (r) => (await slow.held, await r.continue()));
  await paste(page, "image.png");
  await expect(box(page).getByRole("radio", { name: "New note" })).toBeChecked(); // what it shows while it does not know
  await page.keyboard.press("Enter");
  await expect(box(page).getByRole("button", { name: "Adding…" })).toBeVisible();
  slow.release();
  await expect(box(page).getByRole("radio", { name: /Chosen before/ })).toBeChecked();
  await expect(box(page).getByRole("button", { name: "Add", exact: true })).toBeEnabled();
  await page.waitForTimeout(800);
  expect(slow.sent).toEqual([]);
  await page.keyboard.press("Enter");
  await expect(box(page)).toBeHidden();
  await expect.poll(() => body(request, last.id)).toContain("![");
});
