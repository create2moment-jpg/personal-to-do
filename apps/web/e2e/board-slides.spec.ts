import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const PASSWORD = "office secret 42"; // the same as lock.spec.ts

type Item = { id: string; kind: string; text: string; x: number; y: number; style: Record<string, unknown> };
const frame = (id: string, x: number, text: string) => ({ id, kind: "frame", x, y: 0, w: 400, h: 300, z: -1, text, color: "gray" });
const box = (id: string, x: number, text: string) => ({ id, kind: "shape", x, y: 80, w: 160, h: 80, z: 1, text, color: "blue", style: { shape: "rect" } });
/** Three frames in a row, each with one box. The ids are made new for every board. */
const three = async (request: APIRequestContext) => {
  const t = Date.now().toString(36) + Math.floor(Math.random() * 1e4);
  const b = (await (await request.post("/api/boards", { data: { title: `Slides ${t}` } })).json()) as { id: string };
  const items = [frame(`a${t}`, 0, "Alpha"), frame(`b${t}`, 500, "Beta"), frame(`c${t}`, 1000, "Gamma"), box(`x${t}`, 80, "In alpha"), box(`y${t}`, 580, "In beta"), box(`z${t}`, 1080, "In gamma")];
  expect((await request.post(`/api/boards/${b.id}/changes`, { data: { upserts: items } })).ok()).toBe(true);
  return { id: b.id, t };
};
const load = async (request: APIRequestContext, id: string) => (await (await request.get(`/api/boards/${id}`)).json()).items as Item[];
const openSlides = async (page: Page) => {
  await page.getByRole("button", { name: "Slides" }).click();
  return page.getByRole("complementary", { name: "Slides" });
};
const names = (page: Page) => page.locator(".b-slide-name").evaluateAll((all) => all.map((i) => (i as HTMLInputElement).value));

test.afterEach(async ({ request }) => void (await request.post("/api/lock/lock")));

test("slide list: drag to order, skip, rename; the show follows, and undo puts the order back", async ({ page, request }) => {
  const { id } = await three(request);
  await page.goto(`/#/boards/${id}`);
  await page.locator(".board-world .b-shape").first().waitFor();
  const panel = await openSlides(page);
  expect(await names(page)).toEqual(["Alpha", "Beta", "Gamma"]);
  await expect(panel.locator(".b-slide-pic img").first()).toBeVisible();

  // Gamma to the front, by dragging its picture
  const from = (await panel.getByRole("button", { name: "Gamma, slide 3" }).boundingBox())!;
  const to = (await panel.getByRole("button", { name: "Alpha, slide 1" }).boundingBox())!;
  await page.mouse.move(from.x + 20, from.y + 20);
  await page.mouse.down();
  await page.mouse.move(to.x + 20, to.y + 5, { steps: 6 });
  await page.mouse.up();
  await expect.poll(() => names(page)).toEqual(["Gamma", "Alpha", "Beta"]);

  await panel.getByRole("button", { name: "Skip Alpha" }).click();
  await panel.getByLabel("Name of slide 3").fill("Delta");
  await panel.getByLabel("Name of slide 3").press("Enter");
  await expect.poll(async () => (await load(request, id)).filter((i) => i.kind === "frame").map((f) => `${f.text}:${f.style.slide}:${!!f.style.skip}`).sort()).toEqual(["Alpha:2:true", "Delta:3:false", "Gamma:1:false"]);

  // it survives a reload
  await page.reload();
  await page.locator(".board-world .b-shape").first().waitFor();
  await openSlides(page);
  expect(await names(page)).toEqual(["Gamma", "Alpha", "Delta"]);

  // the show: Gamma, then Delta (Alpha is left out)
  await page.getByRole("button", { name: "Present" }).click();
  const bar = page.getByRole("toolbar", { name: "Presentation" });
  await expect(panel).toBeHidden();
  await expect(bar).toContainText("1 / 2 · Gamma");
  await page.keyboard.press("ArrowRight");
  await expect(bar).toContainText("2 / 2 · Delta");
  await expect(bar.getByRole("button", { name: "Next slide" })).toBeDisabled();
  await page.keyboard.press("ArrowLeft");
  await expect(bar).toContainText("1 / 2 · Gamma");
  await page.keyboard.press("Escape");

  // the keyboard: Shift+F opens the list, Alt with an arrow moves, undo puts it back
  await page.keyboard.press("Shift+F");
  await panel.getByRole("button", { name: "Delta, slide 2" }).press("Alt+ArrowUp");
  await expect.poll(() => names(page)).toEqual(["Gamma", "Delta", "Alpha"]);
  await page.locator(".board-stage").focus();
  await page.keyboard.press("Control+z");
  await expect.poll(() => names(page)).toEqual(["Gamma", "Alpha", "Delta"]);
});

test("slide list: two windows, and a name typed while the other one saved is kept", async ({ page, request }) => {
  const { id, t } = await three(request);
  await page.goto(`/#/boards/${id}`);
  await page.locator(".board-world .b-shape").first().waitFor();
  const panel = await openSlides(page);
  await panel.getByLabel("Name of slide 1").fill("Mine");
  // another window renames the same slide and moves it last
  const other = await page.context().newPage();
  await other.goto(`/#/boards/${id}`);
  await other.locator(".board-world .b-shape").first().waitFor();
  const theirs = await openSlides(other);
  await theirs.getByLabel("Name of slide 1").fill("Theirs");
  await theirs.getByLabel("Name of slide 1").press("Enter");
  await theirs.getByRole("button", { name: "Theirs, slide 1" }).press("Alt+ArrowDown");
  await expect.poll(async () => (await load(request, id)).find((i) => i.id === `a${t}`)!.style.slide).toBe(2);
  await panel.getByLabel("Name of slide 1").press("Enter");
  await expect.poll(async () => (await load(request, id)).filter((i) => i.kind === "frame").map((f) => f.text).join("|")).toMatch(/Theirs.*Mine|Mine.*Theirs/);
});

test("slide list: a name still being typed on a locked board is saved encrypted when the lock closes", async ({ page, request }) => {
  const { id, t } = await three(request);
  await request.post("/api/lock/setup", { data: { password: PASSWORD } });
  await request.post("/api/lock/unlock", { data: { password: PASSWORD } });
  expect((await request.post(`/api/boards/${id}/lock`)).ok()).toBe(true);
  await page.goto(`/#/boards/${id}`);
  await page.locator(".board-world .b-shape").first().waitFor();
  const panel = await openSlides(page);
  await panel.getByLabel("Name of slide 2").fill("Secret name");
  await page.getByRole("button", { name: "Present" }).click(); // the field loses the focus and is saved
  await expect.poll(async () => (await load(request, id)).find((i) => i.id === `b${t}`)!.text).toBe("Secret name");
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain("Secret name");
});

test("while presenting: G shows all slides, a click goes there, a skipped one opens from there, a number and Enter", async ({ page, request }) => {
  const { id } = await three(request);
  await page.goto(`/#/boards/${id}`);
  await page.locator(".board-world .b-shape").first().waitFor();
  const panel = await openSlides(page);
  await panel.getByRole("button", { name: "Skip Beta" }).click();
  await page.getByRole("button", { name: "Present" }).click();
  const bar = page.getByRole("toolbar", { name: "Presentation" });
  const all = page.getByRole("dialog", { name: "All slides" });
  await expect(bar).toContainText("1 / 2 · Alpha");

  await page.keyboard.press("g");
  await expect(all.getByRole("button")).toHaveCount(3);
  await expect(all.getByRole("button", { name: "1 · Alpha" })).toBeFocused();
  await page.keyboard.press("ArrowRight"); // moves the focus, not the show
  await expect(all.getByRole("button", { name: "Skipped · Beta" })).toBeFocused();
  await expect(bar).toContainText("1 / 2 · Alpha");
  await page.keyboard.press("Enter");
  await expect(all).toBeHidden();
  await expect(bar).toContainText("Skipped · Beta");
  await page.keyboard.press("ArrowRight");
  await expect(bar).toContainText("2 / 2 · Gamma");

  await bar.getByRole("button", { name: "All slides" }).click();
  await all.getByRole("button", { name: "1 · Alpha" }).click();
  await expect(bar).toContainText("1 / 2 · Alpha");

  await page.keyboard.press("2");
  await expect(page.locator(".b-goto")).toContainText("Slide 2");
  await page.keyboard.press("Enter");
  await expect(bar).toContainText("2 / 2 · Gamma");
  await page.keyboard.press("9");
  await page.keyboard.press("Enter"); // no such slide: nothing happens
  await expect(bar).toContainText("2 / 2 · Gamma");
  await page.keyboard.press("g");
  await page.keyboard.press("Escape");
  await expect(all).toBeHidden();
  await expect(bar).toBeVisible(); // Escape closed the grid, not the show
  // the app's own "G then a letter" does not take the slides to another screen
  await page.keyboard.press("g");
  await page.keyboard.press("g");
  const opening = page.waitForEvent("popup");
  await page.keyboard.press("s");
  await opening;
  await page.keyboard.press("c");
  await expect(bar).toBeVisible();
  expect(page.url()).toContain("#/boards/");
});

const NOTES = "Start with the number: forty";
const startShow = async (page: Page) => {
  await page.getByRole("button", { name: "Present" }).click();
  return page.getByRole("toolbar", { name: "Presentation" });
};
const writeNotes = async (page: Page, name: string, text: string) => {
  const panel = await openSlides(page);
  await panel.getByRole("button", { name: `Notes for ${name}` }).click();
  await panel.getByLabel(`Speaker notes for ${name}`).fill(text);
};
const speaker = async (page: Page, bar: ReturnType<Page["getByRole"]>) => {
  const opening = page.waitForEvent("popup");
  await bar.getByRole("button", { name: "Presenter window" }).click();
  return opening;
};

test("speaker notes: written in the slide list, seen only in the presenter window, which drives the show", async ({ page, request }) => {
  const { id, t } = await three(request);
  await page.goto(`/#/boards/${id}`);
  await page.locator(".board-world .b-shape").first().waitFor();
  await writeNotes(page, "Alpha", NOTES);
  const bar = await startShow(page);
  await expect.poll(async () => (await load(request, id)).find((i) => i.id === `a${t}`)!.style.notes).toBe(NOTES);
  await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
  const win = await speaker(page, bar);
  await expect(win.getByRole("region", { name: "Notes" })).toContainText(NOTES);
  await expect(win.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(win.getByText("Slide 1 of 3 · Alpha")).toBeVisible();
  await expect(win.getByRole("heading", { name: "Next slide" })).toBeVisible();
  expect(await page.locator("body").innerText()).not.toContain(NOTES);
  // keys and buttons in both windows
  await win.keyboard.press("ArrowRight");
  await expect(bar).toContainText("2 / 3 · Beta");
  await expect(win.getByRole("region", { name: "Notes" })).toContainText("No notes");
  await win.getByRole("button", { name: "Back" }).click();
  await expect(bar).toContainText("1 / 3 · Alpha");
  await win.getByRole("button", { name: "Next" }).focus();
  await win.keyboard.press("Enter"); // presses the button once
  await expect(bar).toContainText("2 / 3 · Beta");
  await page.keyboard.press("ArrowRight");
  await expect(win.getByText("Slide 3 of 3 · Gamma")).toBeVisible();
  await expect(win.getByRole("heading", { name: "That was the last" })).toBeVisible();

  // closed by hand: the show goes on, and it can be opened again
  await win.close();
  await page.keyboard.press("ArrowLeft");
  await expect(bar).toContainText("2 / 3 · Beta");
  const again = await speaker(page, bar);
  await expect(again.getByText("Slide 2 of 3 · Beta")).toBeVisible();
  // the end of the show takes it along
  const gone = again.waitForEvent("close");
  await page.keyboard.press("Escape");
  await gone;

  // a reload of the board leaves no dead window behind
  const bar2 = await startShow(page);
  const third = await speaker(page, bar2);
  await expect(third.getByRole("region", { name: "Notes" })).toBeVisible();
  const closed = third.waitForEvent("close");
  await page.reload();
  await closed;
});

test("presenter window: blocked by the browser is said, and presenting goes on; notes have a limit that is shown", async ({ page, request }) => {
  const { id } = await three(request);
  await page.addInitScript(() => (window.open = () => null));
  await page.goto(`/#/boards/${id}`);
  await page.locator(".board-world .b-shape").first().waitFor();
  await writeNotes(page, "Alpha", "x".repeat(5000));
  const panel = page.getByRole("complementary", { name: "Slides" });
  await expect(panel.getByLabel("Speaker notes for Alpha")).toHaveValue("x".repeat(4000));
  await expect(panel).toContainText("4,000 of 4,000 characters");
  const bar = await startShow(page);
  await bar.getByRole("button", { name: "Presenter window" }).click();
  await expect(page.locator(".b-goto")).toContainText("blocked the presenter window");
  await page.keyboard.press("ArrowRight");
  await expect(bar).toContainText("2 / 3 · Beta");
});

test("a locked board: notes are stored encrypted, the lock closing ends the show and the window, no PDF with notes", async ({ page, request }) => {
  const { id, t } = await three(request);
  const s = (await (await request.get("/api/lock")).json()) as { configured: boolean };
  await request.post(s.configured ? "/api/lock/unlock" : "/api/lock/setup", { data: { password: PASSWORD } });
  expect((await request.post(`/api/boards/${id}/lock`)).ok()).toBe(true);
  await page.goto(`/#/boards/${id}`);
  await page.locator(".board-world .b-shape").first().waitFor();
  await writeNotes(page, "Alpha", NOTES);
  const bar = await startShow(page);
  await expect.poll(async () => (await load(request, id)).find((i) => i.id === `a${t}`)!.style.notes).toBe(NOTES);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain("forty");
  const win = await speaker(page, bar);
  await expect(win.getByRole("region", { name: "Notes" })).toContainText(NOTES);
  expect((await (await request.get("/api/search?q=forty")).text())).not.toContain("forty:");
  const closed = win.waitForEvent("close");
  await request.post("/api/lock/lock"); // closed from elsewhere (another device, the idle time): the page finds out
  await closed;
  await expect(page.getByRole("button", { name: "Unlock" })).toBeVisible();
  await expect(bar).toBeHidden();
  await page.waitForTimeout(2000);
  await expect(page.getByRole("dialog", { name: "Unlock" })).toHaveCount(0); // nothing asks for the password by itself
  expect(await page.locator("body").innerText()).not.toContain("forty");
});

test("notes leave a board only when asked: PDF with notes by choice, none from a locked board, not with a copy of it", async ({ page, request }) => {
  const { id, t } = await three(request);
  await page.goto(`/#/boards/${id}`);
  await page.locator(".board-world .b-shape").first().waitFor();
  const offered = async () => {
    await page.getByRole("button", { name: "Export" }).click();
    const names = await page.getByRole("menu", { name: "Export" }).getByRole("menuitem").allInnerTexts();
    await page.keyboard.press("Escape");
    await page.mouse.move(0, 400);
    return names.join("|");
  };
  expect(await offered()).not.toContain("speaker notes");
  await writeNotes(page, "Alpha", NOTES);
  await page.getByRole("button", { name: "Close slides" }).click();
  await expect.poll(async () => (await load(request, id)).find((i) => i.id === `a${t}`)!.style.notes).toBe(NOTES);
  await page.reload();
  await page.locator(".board-world .b-shape").first().waitFor();
  expect(await offered()).toContain("PDF with speaker notes");

  const s = (await (await request.get("/api/lock")).json()) as { configured: boolean };
  await request.post(s.configured ? "/api/lock/unlock" : "/api/lock/setup", { data: { password: PASSWORD } });
  expect((await request.post(`/api/boards/${id}/lock`)).ok()).toBe(true);
  await page.reload();
  await page.locator(".board-world .b-shape").first().waitFor();
  expect(await offered()).not.toContain("speaker notes");

  // the frame copied to another board comes without its notes
  const other = await three(request);
  await page.locator(`[data-item="a${t}"]`).click({ position: { x: 14, y: 14 } });
  await page.keyboard.press("Control+c");
  await page.evaluate((to) => (location.hash = `#/boards/${to}`), other.id);
  await page.locator(`[data-item="a${other.t}"]`).waitFor();
  await page.keyboard.press("Control+v");
  await expect.poll(async () => (await load(request, other.id)).filter((i) => i.kind === "frame").length).toBe(4);
  expect(JSON.stringify(await load(request, other.id))).not.toContain("forty");
});

test("zoom while presenting: double-click or Z on an item, again or Esc goes back; no movement with reduced motion", async ({ page, request }) => {
  const { id, t } = await three(request);
  await page.goto(`/#/boards/${id}`);
  await page.locator(".board-world .b-shape").first().waitFor();
  const bar = await startShow(page);
  const item = page.locator(`[data-item="x${t}"]`);
  const size = async () => Math.round((await item.boundingBox())!.width);
  await expect.poll(size).toBeGreaterThan(160);
  const normal = await size();
  const middle = async () => {
    const b = (await item.boundingBox())!;
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };
  let at = await middle();
  await page.mouse.dblclick(at.x, at.y);
  await expect.poll(size).toBeGreaterThan(normal * 1.4);
  await expect(bar).toContainText("1 / 3 · Alpha"); // the two clicks did not move the show on
  await expect(page.locator(".b-show")).not.toHaveClass(/gliding/);
  at = await middle();
  await page.mouse.dblclick(at.x, at.y);
  await expect.poll(size).toBe(normal);
  await page.waitForTimeout(600);
  await expect.poll(size).toBe(normal); // the second click of the pair did not go in again
  await expect(bar).toContainText("1 / 3 · Alpha");

  at = await middle();
  await page.mouse.move(at.x, at.y);
  await page.keyboard.press("z");
  await expect.poll(size).toBeGreaterThan(normal * 1.4);
  await page.keyboard.press("Escape");
  await expect.poll(size).toBe(normal);
  await expect(bar).toBeVisible();
  await page.keyboard.press("z");
  await expect.poll(size).toBeGreaterThan(normal * 1.4);
  await page.keyboard.press("ArrowRight"); // back first, the next press moves on
  await expect.poll(size).toBe(normal);
  await expect(bar).toContainText("1 / 3 · Alpha");
  // in full screen the browser takes Esc for itself: leaving it while zoomed goes back, and the show stays
  await page.mouse.move((await middle()).x, (await middle()).y);
  await page.keyboard.press("f");
  await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true);
  await page.keyboard.press("z");
  await page.evaluate(() => document.exitFullscreen());
  await expect(page.locator(".b-goto")).toContainText("Press F for full screen again");
  await expect(bar).toBeVisible();
  await page.waitForTimeout(500);
  // one click on an item still moves on, a moment later
  at = await middle();
  await page.mouse.click(at.x, at.y);
  await expect(bar).toContainText("2 / 3 · Beta");

  // the glide is there normally and not with reduced motion
  const glide = () =>
    page.evaluate(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "z" }));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return getComputedStyle(document.querySelector(".board-world")!).transitionDuration;
    });
  const inBeta = (await page.locator(`[data-item="y${t}"]`).boundingBox())!;
  await page.mouse.move(inBeta.x + 20, inBeta.y + 20);
  expect(await glide()).toBe("0.38s");
  await page.keyboard.press("Escape");
  await page.evaluate(() => (document.documentElement.dataset.motion = "reduced"));
  await page.waitForTimeout(600);
  await page.mouse.move(inBeta.x + 20, inBeta.y + 20);
  expect(parseFloat(await glide())).toBeLessThan(0.01);
});

for (const what of ["notes", "name"] as const)
  test(`a slide's ${what} being typed when its frame is deleted in another window is offered back`, async ({ page, request }) => {
    const { id, t } = await three(request);
    await page.goto(`/#/boards/${id}`);
    await page.locator(".board-world .b-shape").first().waitFor();
    const panel = await openSlides(page);
    if (what === "notes") await panel.getByRole("button", { name: "Notes for Alpha" }).click();
    const field = what === "notes" ? panel.getByLabel("Speaker notes for Alpha") : panel.getByLabel("Name of slide 1");
    await field.fill("Typed and not saved yet");
    expect((await request.post(`/api/boards/${id}/changes`, { data: { deletes: [`a${t}`] } })).ok()).toBe(true);
    await expect(page.getByText("This item was deleted on another tab or device")).toBeVisible({ timeout: 20_000 });
    await page.getByRole("button", { name: "Restore" }).click();
    await expect
      .poll(async () => {
        const f = (await load(request, id)).find((i) => i.kind === "frame" && JSON.stringify(i).includes("Typed and not saved yet"));
        return what === "notes" ? f?.style.notes : f?.text;
      })
      .toBe("Typed and not saved yet");
  });

test("presenting a locked board: what a person does counts as use; the presenter window warns a minute before", async ({ page, request }) => {
  test.setTimeout(90_000); // it waits out the pause between two reports, three times
  const { id } = await three(request);
  const s = (await (await request.get("/api/lock")).json()) as { configured: boolean };
  await request.post(s.configured ? "/api/lock/unlock" : "/api/lock/setup", { data: { password: PASSWORD } });
  expect((await request.post(`/api/boards/${id}/lock`)).ok()).toBe(true);
  let uses = 0;
  let left: number | null = null; // what the page is told is left (null: the truth)
  page.context().on("request", (r) => void (r.url().endsWith("/api/lock/use") && uses++));
  await page.context().route("**/api/lock", async (route) => {
    const answer = await route.fetch();
    const body = await answer.json();
    await route.fulfill({ response: answer, json: left === null ? body : { ...body, seconds_left: left } });
  });
  await page.goto(`/#/boards/${id}`);
  await page.locator(".board-world .b-shape").first().waitFor();
  await page.keyboard.press("Shift");
  await page.waitForTimeout(500);
  expect(uses).toBe(0); // not presenting: nothing
  const bar = await startShow(page);
  const win = await speaker(page, bar);
  await expect(win.getByRole("alert")).toHaveCount(0);
  // nobody does anything: nothing is sent, however long (longer than the throttle)
  await page.waitForTimeout(1000);
  const before = uses;
  await page.waitForTimeout(12_000);
  expect(uses).toBe(before);
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => uses).toBe(before + 1);
  await page.waitForTimeout(10_500);
  await win.keyboard.press("ArrowLeft"); // a key in the presenter window counts too
  await expect.poll(() => uses).toBe(before + 2);
  await page.waitForTimeout(10_500);
  await page.mouse.move(300, 300);
  await page.mouse.move(420, 380);
  await expect.poll(() => uses).toBe(before + 3);
  left = 40;
  await expect(win.getByRole("alert")).toContainText(/locks in \d+ s/, { timeout: 8000 });
  expect(await page.locator("body").innerText()).not.toContain("locks in"); // not on the audience's screen
  const now = uses;
  left = null;
  await win.getByRole("button", { name: "Keep open" }).click();
  await expect.poll(() => uses).toBeGreaterThan(now);
  await expect(win.getByRole("alert")).toHaveCount(0);
});

test("the presenter window reloaded there is drawn again, and keys still work", async ({ page, request }) => {
  const { id } = await three(request);
  await page.goto(`/#/boards/${id}`);
  await page.locator(".board-world .b-shape").first().waitFor();
  const bar = await startShow(page);
  const win = await speaker(page, bar);
  await expect(win.getByText("Slide 1 of 3 · Alpha")).toBeVisible();
  await win.evaluate(() => location.reload()).catch(() => undefined);
  await expect(win.getByText("Slide 1 of 3 · Alpha")).toBeVisible();
  await win.keyboard.press("ArrowRight");
  await expect(bar).toContainText("2 / 3 · Beta");
  await expect(win.getByText("Slide 2 of 3 · Beta")).toBeVisible();
});

test("the PDF: long notes go on to further pages; with every slide skipped it is refused like the show", async ({ page, request }) => {
  const { id, t } = await three(request);
  const notes = Array.from({ length: 90 }, (_, n) => `Point number ${n + 1}`).join("\n");
  expect((await request.post(`/api/boards/${id}/changes`, { data: { upserts: [{ id: `n${t}`, kind: "frame", x: 1500, y: 0, w: 400, h: 300, z: -1, text: "Long", color: "gray", style: { notes } }] } })).ok()).toBe(true);
  await page.goto(`/#/boards/${id}`);
  await page.locator(".board-world .b-shape").first().waitFor();
  const exportAs = async (name: string) => {
    await page.getByRole("button", { name: "Export" }).click();
    await page.getByRole("menuitem", { name }).click();
  };
  const pages = async (name: string) => {
    await exportAs(name);
    const frame = page.locator("iframe[aria-hidden]").last();
    await expect(frame).toBeAttached();
    await expect.poll(() => frame.evaluate((f: HTMLIFrameElement) => f.contentDocument?.querySelectorAll(".page").length ?? 0)).toBe(4);
    const html = await frame.evaluate((f: HTMLIFrameElement) => f.contentDocument!.documentElement.outerHTML);
    await frame.evaluate((f) => f.remove());
    const print = await page.context().newPage();
    await print.setContent(html);
    const count = (await print.pdf({ preferCSSPageSize: true })).toString("latin1").match(/\/Type\s*\/Page\b/g)!.length;
    await print.close();
    return count;
  };
  expect(await pages("PDF: one page per frame")).toBe(4);
  expect(await pages("PDF with speaker notes")).toBeGreaterThan(4);
  const panel = await openSlides(page);
  for (const name of ["Alpha", "Beta", "Gamma", "Long"]) await panel.getByRole("button", { name: `Skip ${name}` }).click();
  await page.getByRole("button", { name: "Close slides" }).click();
  await exportAs("PDF: one page per frame");
  await expect(page.getByText("every slide is skipped", { exact: false })).toBeVisible();
  await expect(page.locator("iframe[aria-hidden]")).toHaveCount(0);
});
