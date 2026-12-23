import { expect, type Page, test } from "@playwright/test";

// Words in pictures (B-129), read by the Tesseract of this computer. The picture is drawn by the test.

const draw = (page: Page, word: string) =>
  page.evaluate((w) => {
    const c = document.createElement("canvas");
    c.width = 700;
    c.height = 160;
    const g = c.getContext("2d")!;
    g.fillStyle = "#fff";
    g.fillRect(0, 0, 700, 160);
    g.fillStyle = "#000";
    g.font = "64px sans-serif";
    g.fillText(w, 30, 100);
    return c.toDataURL("image/png").split(",")[1]!;
  }, word);

test("off at first; a picture is read by hand or in the background, and search opens the note at it", async ({ page, request }) => {
  const status = (await (await request.get("/api/pictures/reading")).json()) as { enabled: boolean; available: boolean };
  test.skip(!status.available, "needs Tesseract");
  expect(status.enabled).toBe(false);
  await page.goto("/#/today");
  const note = async (word: string) => {
    const sent = await request.post("/api/notes/attachments", { data: Buffer.from(await draw(page, word), "base64"), headers: { "Content-Type": "application/octet-stream" } });
    const url = ((await sent.json()) as { url: string }).url;
    return (await (await request.post("/api/notes", { data: { title: `Holds ${word.length}`, body: `![](${url})` } })).json()) as { id: string };
  };

  const byHand = await note("PELICAN HARBOUR");
  await page.goto(`/#/notes/${byHand.id}`);
  await page.locator(".note-pic img").click();
  await page.getByRole("button", { name: "Read the words in this picture" }).click();
  await expect(page.getByText("Words read")).toBeVisible();
  await page.goto("/#/today");
  await page.keyboard.press("Control+k");
  await page.keyboard.type("pelican");
  await page.getByRole("option", { name: /in a picture/ }).click();
  await expect(page.locator(".note-pic img")).toBeInViewport();

  test.setTimeout(180_000); // pictures other tests left are read too, one at a time
  await note("WALNUT ORCHARD");
  await page.goto("/#/settings/notes");
  await page.getByRole("switch", { name: "Words in pictures" }).click();
  await expect.poll(async () => ((await (await request.get("/api/search/find?q=walnut")).json()) as { pictures: unknown[] }).pictures.length, { timeout: 150_000 }).toBe(1);
  await page.getByRole("switch", { name: "Words in pictures" }).click();
  await expect.poll(async () => ((await (await request.get("/api/search/find?q=walnut")).json()) as { pictures: unknown[] }).pictures.length).toBe(0);
});

test("a picture on a board is read from its toolbar, and the search hit moves to it and marks it", async ({ page, request }) => {
  const status = (await (await request.get("/api/pictures/reading")).json()) as { available: boolean };
  test.skip(!status.available, "needs Tesseract");
  await page.goto("/#/today");
  const board = (await (await request.post("/api/boards", { data: { title: "Field notes" } })).json()) as { id: string };
  const sent = await request.post(`/api/boards/${board.id}/images`, { data: Buffer.from(await draw(page, "KESTREL MEADOW"), "base64"), headers: { "Content-Type": "application/octet-stream" } });
  const { name } = (await sent.json()) as { name: string };
  // far from where a board opens, so that only moving to it shows it
  await request.post(`/api/boards/${board.id}/changes`, { data: { upserts: [{ id: "pic1", kind: "image", x: 6000, y: 4000, w: 700, h: 160, text: name }] } });
  await page.goto(`/#/boards/${board.id}`);
  await expect(page.getByRole("application", { name: "Board canvas" })).toBeVisible();
  const picture = page.locator('[data-item="pic1"]');
  await expect(picture).not.toBeInViewport();
  await page.keyboard.press("Shift+1");
  await picture.click();
  await page.getByRole("button", { name: "Read the words in this picture" }).click();
  await expect(page.getByText("Words read")).toBeVisible();

  const open = async () => {
    await page.keyboard.press("Control+k");
    await page.keyboard.type("kestrel");
    await page.getByRole("option", { name: /in a picture/ }).click();
    await expect(picture).toBeInViewport();
    await expect(picture).toHaveClass(/\bsel\b/);
  };
  await page.goto("/#/today"); // from another view
  await open();
  await page.reload();
  // the keys are only heard once the board is there (it may open where it was left)
  await expect(picture).toBeAttached();
  await open(); // and on the board that is already open
});
