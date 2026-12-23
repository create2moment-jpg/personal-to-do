import { expect, test } from "@playwright/test";

// Words in pictures (B-129), read by the Tesseract of this computer. The picture is drawn by the test.

test("off at first; a picture is read by hand or in the background, and search opens the note at it", async ({ page, request }) => {
  const status = (await (await request.get("/api/pictures/reading")).json()) as { enabled: boolean; available: boolean };
  test.skip(!status.available, "needs Tesseract");
  expect(status.enabled).toBe(false);
  await page.goto("/#/today");
  const draw = (word: string) =>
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
  const note = async (word: string) => {
    const sent = await request.post("/api/notes/attachments", { data: Buffer.from(await draw(word), "base64"), headers: { "Content-Type": "application/octet-stream" } });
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
