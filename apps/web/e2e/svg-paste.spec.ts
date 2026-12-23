import { type APIRequestContext, expect, type Page, test } from "@playwright/test";

// An SVG can carry scripts: kept as a file or refused, always said, never shown. Every file is made by the test.
test.use({ serviceWorkers: "block" });

const make = async (request: APIRequestContext, title: string) => (await (await request.post("/api/notes", { data: { title, body: "Text" } })).json()) as { id: string };
const body = async (request: APIRequestContext, id: string) => (await (await request.get(`/api/notes/${id}`)).json()).body as string;
const stamp = () => `${Date.now()}-${Math.floor(Math.random() * 1e4)}`;
const said = (page: Page, words: string) => page.locator("[data-sonner-toast]", { hasText: words });
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR4nGM44aAARwzEcQDrwxKBA3OSYwAAAABJRU5ErkJggg==";

/** Paste or drop an SVG (and a PNG beside it) on an element; true when the page took it over. */
function give(page: Page, how: "paste" | "drop", selector: string, png = false) {
  return page.evaluate(
    ([how, selector, png, data]) => {
      const dt = new DataTransfer();
      dt.items.add(new File([`<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script><!--${Math.random()}--></svg>`], "logo.svg", { type: "image/svg+xml" }));
      if (png) dt.items.add(new File([Uint8Array.from(atob(data as string), (c) => c.charCodeAt(0))], "shot.png", { type: "image/png" }));
      const el = document.querySelector(selector as string)!;
      const r = el.getBoundingClientRect();
      const at = { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
      const e = how === "paste" ? new ClipboardEvent("paste", { ...at, clipboardData: dt }) : new DragEvent("drop", { ...at, dataTransfer: dt });
      el.dispatchEvent(e);
      return e.defaultPrevented;
    },
    [how, selector, png, PNG] as const,
  );
}

for (const how of ["paste", "drop"] as const)
  test(`an SVG ${how === "paste" ? "pasted" : "dropped"} into a note is kept as a file and said, never shown`, async ({ page, request }) => {
    const note = await make(request, `Svg ${how} ${stamp()}`);
    await page.goto(`/#/notes/${note.id}`);
    await page.locator(".ProseMirror p").click();
    await give(page, how, ".ProseMirror p", true);
    await expect(said(page, "The SVG is kept as a file")).toBeVisible();
    await expect(page.locator(".ProseMirror a[href^='/api/notes/files/']", { hasText: "logo.svg" })).toBeVisible();
    await expect.poll(() => body(request, note.id)).toMatch(/!\[shot\]\(\/api\/notes\/files\/[0-9a-f]{64}\.png/);
    await expect.poll(() => body(request, note.id)).toMatch(/\[logo\.svg\]\(\/api\/notes\/files\/[0-9a-f]{64}\.svg/);
    expect(await body(request, note.id)).not.toMatch(/!\[[^\]]*\]\([^)]*\.svg/);
    // only ever saved: the address hands it over as a download, and there is nothing to open it with
    const url = /\/api\/notes\/files\/[0-9a-f]{64}\.svg/.exec(await body(request, note.id))![0];
    const sent = (await request.get(url)).headers();
    expect(sent["content-type"]).toBe("application/octet-stream");
    expect(sent["content-disposition"]).toBe("attachment");
    await page.locator(".ProseMirror a", { hasText: "logo.svg" }).click();
    await expect(page.locator(".note-file-pop").getByRole("button", { name: "Save a copy" })).toBeVisible();
    await expect(page.locator(".note-file-pop").getByRole("button", { name: "Open" })).toHaveCount(0);
  });

test("an SVG picked where a picture was asked for is kept and said", async ({ page, request }) => {
  const note = await make(request, `Svg picked ${stamp()}`);
  await page.goto(`/#/notes/${note.id}`);
  await page.locator(".ProseMirror p").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/picture");
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("option", { name: /Picture from a file/ }).click();
  await (await chooser).setFiles({ name: "chosen.svg", mimeType: "image/svg+xml", buffer: Buffer.from(`<svg xmlns='http://www.w3.org/2000/svg'><!--${stamp()}--></svg>`) });
  await expect(said(page, "The SVG is kept as a file")).toBeVisible();
  await expect(page.locator(".ProseMirror a", { hasText: "chosen.svg" })).toBeVisible();
});

test("outside a text, a mixed paste offers the picture and names the SVG", async ({ page }) => {
  await page.goto("/#/today");
  await expect(page.locator("#main")).toBeVisible();
  await give(page, "paste", "#main", true);
  await expect(page.getByRole("dialog", { name: "Add a picture" }).getByRole("img", { name: "shot" })).toBeVisible();
  await expect(said(page, "The SVG was not added")).toBeVisible();
});

test("an SVG pasted or dropped on a pad adds nothing and says so", async ({ page }) => {
  await page.goto("/#/scratch");
  const pad = page.getByPlaceholder("Type or paste here. It is saved as you type.");
  await expect(pad).toBeVisible();
  await pad.click();
  await give(page, "paste", "textarea");
  await expect(said(page, "The SVG was not added")).toBeVisible();
  await page.reload();
  await expect(pad).toBeVisible();
  // taken over, so the browser does not open the file in place of the app
  expect(await give(page, "drop", "textarea")).toBe(true);
  await expect(said(page, "The SVG was not added")).toBeVisible();
});

test("a board takes the PNG, refuses the SVG with the reason", async ({ page, request }) => {
  const board = (await (await request.post("/api/boards", { data: { title: `Svg board ${stamp()}` } })).json()) as { id: string };
  const images = async () => ((await (await request.get(`/api/boards/${board.id}`)).json()) as { items: { kind: string }[] }).items.filter((i) => i.kind === "image").length;
  await page.goto(`/#/boards/${board.id}`);
  await expect(page.getByRole("application", { name: "Board canvas" })).toBeVisible();
  let n = 0;
  for (const how of ["paste", "drop"] as const) {
    await give(page, how, "[role=application]", true);
    await expect(said(page, "The SVG was not added").first()).toBeVisible();
    await expect.poll(images).toBe(++n); // the PNG beside it, whatever their order
    await page.reload();
    await expect(page.getByRole("application", { name: "Board canvas" })).toBeVisible();
    await give(page, how, "[role=application]");
    await expect(said(page, "The SVG was not added")).toBeVisible();
    expect(await images()).toBe(n);
  }
});
