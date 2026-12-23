import { type APIRequestContext, expect, type Page, test } from "@playwright/test";

// Files kept with a note (B-154). Every file here is made by the test.
test.use({ serviceWorkers: "block" });

const PASSWORD = "office secret 42";
const make = async (request: APIRequestContext, title: string, body: string) => (await (await request.post("/api/notes", { data: { title, body } })).json()) as { id: string };
const body = async (request: APIRequestContext, id: string) => (await (await request.get(`/api/notes/${id}`)).json()).body as string;
const stamp = () => `${Date.now()}-${Math.floor(Math.random() * 1e4)}`;
const chip = (page: Page, name: string) => page.locator(".ProseMirror a[href^='/api/notes/files/']", { hasText: name });
const menu = (page: Page) => page.locator(".note-file-pop");

async function drop(page: Page, files: { name: string; type: string; text: string }[]) {
  await page.evaluate((all) => {
    const dt = new DataTransfer();
    for (const f of all) dt.items.add(new File([f.text], f.name, { type: f.type }));
    const line = document.querySelector(".ProseMirror > :last-child")!;
    const at = line.getBoundingClientRect();
    line.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true, clientX: at.right - 4, clientY: at.top + at.height / 2 }));
  }, files);
}

test("files dropped or picked become chips; a click asks; nothing opens by itself", async ({ page, request }) => {
  const note = await make(request, `Files ${stamp()}`, "Papers for the meeting");
  await page.goto(`/#/notes/${note.id}`);
  await expect(page.locator(".ProseMirror")).toContainText("Papers");
  await page.locator(".ProseMirror p").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");

  await drop(page, [
    { name: "Q3 [final] report.pdf", type: "application/pdf", text: `%PDF-1.4 ${stamp()}` },
    { name: "page.html", type: "text/html", text: "<script>alert(1)</script>" },
  ]);
  await expect(chip(page, "Q3 [final] report.pdf")).toBeVisible();
  await expect(chip(page, "page.html")).toBeVisible();
  await expect.poll(() => body(request, note.id)).toMatch(/\[Q3 \\?\[final\\?\] report\.pdf\]\(\/api\/notes\/files\/[0-9a-f]{64}\.pdf "\d+ B"\)/);

  // the "/" menu picks a file
  await page.locator(".ProseMirror").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/file");
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("option", { name: /^File/ }).click();
  await (await chooser).setFiles({ name: "Budget 2027.xlsx", mimeType: "application/octet-stream", buffer: Buffer.from(`sheet ${stamp()}`) });
  await expect(chip(page, "Budget 2027.xlsx")).toBeVisible();
  await expect.poll(() => body(request, note.id)).toContain("[Budget 2027.xlsx](/api/notes/files/");
  await page.screenshot({ path: "test-results/note-files-light.png" });

  // a page can only be saved, never opened
  await chip(page, "page.html").click();
  await expect(menu(page).getByRole("button", { name: "Save a copy" })).toBeVisible();
  await expect(menu(page).getByRole("button", { name: "Open" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);

  await chip(page, "Budget 2027.xlsx").click();
  await page.emulateMedia({ colorScheme: "dark" });
  await page.screenshot({ path: "test-results/note-files-menu-dark.png" });
  await page.emulateMedia({ colorScheme: "light" });
  const saved = page.waitForEvent("download");
  await menu(page).getByRole("button", { name: "Save a copy" }).click();
  expect((await saved).suggestedFilename()).toBe("Budget 2027.xlsx");

  await chip(page, "report.pdf").click();
  await expect(menu(page).getByRole("button", { name: "Open" })).toBeVisible();

  // after a reload the text is as it was
  const before = await body(request, note.id);
  await page.reload();
  await expect(chip(page, "page.html")).toBeVisible();
  expect(await body(request, note.id)).toBe(before);
});

test("a file in a locked note is stored encrypted and closes with the lock", async ({ page, request }) => {
  const status = await (await request.get("/api/lock")).json();
  if (!status.configured) await request.post("/api/lock/setup", { data: { password: PASSWORD } });
  else await request.post("/api/lock/unlock", { data: { password: PASSWORD } });
  const note = await make(request, `Secret files ${stamp()}`, "Private");
  expect((await request.post(`/api/notes/${note.id}/lock`)).ok()).toBeTruthy();
  await page.goto(`/#/notes/${note.id}`);
  await expect(page.locator(".ProseMirror")).toContainText("Private");
  await page.locator(".ProseMirror p").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await drop(page, [{ name: "contract.pdf", type: "application/pdf", text: `%PDF-1.4 secret ${stamp()}` }]);
  await expect(chip(page, "contract.pdf")).toBeVisible();
  await expect.poll(() => body(request, note.id)).toContain("contract.pdf");
  const url = /\/api\/notes\/files\/[0-9a-f]{64}\.pdf/.exec(await body(request, note.id))![0];
  const open = await request.get(url);
  expect(open.headers()["cache-control"]).toBe("no-store");
  await request.post("/api/lock/lock");
  expect((await request.get(url)).status()).toBe(423);
});

test("several files dropped together stand one per line, are found by name, and open from the small window", async ({ page, request }) => {
  const word = `ledger${Date.now()}`;
  const note = await make(request, `Many files ${stamp()}`, "Before the call");
  await page.goto(`/#/notes/${note.id}`);
  await expect(page.locator(".ProseMirror")).toContainText("Before");
  await page.locator(".ProseMirror p").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await drop(page, [
    { name: `${word}.txt`, type: "text/plain", text: `one ${stamp()}` },
    { name: "second.zip", type: "application/zip", text: `two ${stamp()}` },
    { name: "third.docx", type: "application/octet-stream", text: `three ${stamp()}` },
  ]);
  const chips = page.locator(".ProseMirror a[href^='/api/notes/files/']");
  await expect(chips).toHaveCount(3);
  const tops = await chips.evaluateAll((all) => all.map((a) => Math.round(a.getBoundingClientRect().top)));
  expect(new Set(tops).size).toBe(3);
  await expect.poll(() => body(request, note.id)).toContain("third.docx");

  await page.keyboard.press("Control+k");
  await page.getByPlaceholder(/Search, or do/).fill(word);
  await expect(page.getByRole("option", { name: /Many files/ })).toBeVisible();
  await expect(page.getByRole("dialog")).not.toContainText("/api/notes/files");
  await page.keyboard.press("Escape");

  const next = page.context().waitForEvent("page");
  await page.getByRole("button", { name: "Open in a small window" }).click();
  const small = await next;
  await small.setViewportSize({ width: 400, height: 440 });
  const files = small.getByRole("group", { name: "Files in this note" });
  await expect(files.getByRole("link")).toHaveCount(3);
  // by the keys: Enter on the file, the first button is in focus, Escape goes back to the file
  await files.getByRole("link", { name: "second.zip" }).press("Enter");
  const smallMenu = small.locator(".note-file-pop");
  await expect(smallMenu.getByRole("button", { name: "Save a copy" })).toBeFocused();
  await expect(menu(page)).toHaveCount(0); // in the window it was asked in
  await small.keyboard.press("Escape");
  await expect(smallMenu).toHaveCount(0);
  await expect(files.getByRole("link", { name: "second.zip" })).toBeFocused();
  await files.getByRole("link", { name: "second.zip" }).click();
  await small.screenshot({ path: "test-results/note-files-small.png" });
  const download = Promise.race([small.waitForEvent("download"), page.waitForEvent("download")]);
  await smallMenu.getByRole("button", { name: "Save a copy" }).click();
  expect((await download).suggestedFilename()).toBe("second.zip");
  await files.getByRole("link", { name: `${word}.txt` }).click();
  const shown = page.context().waitForEvent("page");
  await smallMenu.getByRole("button", { name: "Open" }).click();
  await expect((await shown).locator("body")).toContainText("one ");
});
