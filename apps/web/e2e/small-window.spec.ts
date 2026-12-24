import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import { join } from "node:path";

// The small window (B-156): the Scratchpad or one note beside other programs. It holds typed text: nothing may be lost.
test.use({ serviceWorkers: "block", permissions: ["clipboard-read", "clipboard-write"] });

const SHOTS = process.env.SMALL_SHOTS;
const PASSWORD = "office secret 42"; // the same as lock.spec.ts

async function openSmall(page: Page, act: () => Promise<unknown>): Promise<Page> {
  const next = page.context().waitForEvent("page");
  await act();
  const small = await next;
  await small.setViewportSize({ width: 400, height: 440 });
  return small;
}

async function newNote(request: APIRequestContext, title: string, body: string) {
  const r = await request.post("/api/notes", { data: { title, body } });
  expect(r.ok()).toBeTruthy();
  return ((await r.json()) as { id: string }).id;
}
const stored = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/notes/${id}`)).json()) as { body: string }).body;
const pads = async (request: APIRequestContext) => JSON.stringify(await (await request.get("/api/scratch?state=open")).json());
const shot = async (p: Page, name: string) => void (SHOTS && (await p.screenshot({ path: join(SHOTS, `${name}.png`) })));

test("the Scratchpad in a small window: one pad in both, copy, turn into, and it goes with the app", async ({ page, request }) => {
  await page.goto("/#/today");
  await expect(page.locator(".rail-label, nav").first()).toBeVisible();
  await page.keyboard.press("Alt+p");
  const panel = page.locator(".scratch-panel");
  await panel.locator("textarea").fill("ssh zq@box\n");
  const small = await openSmall(page, () => panel.getByRole("button", { name: "Open in a small window" }).click());
  const text = small.getByRole("textbox");
  await expect(text).toHaveValue("ssh zq@box\n");
  await expect(panel).toHaveCount(0);
  await text.press("Control+End");
  await text.pressSequentially("Zqsmall line");
  await page.keyboard.press("Alt+p");
  await expect(panel.locator("textarea")).toHaveValue("ssh zq@box\nZqsmall line");
  await panel.locator("textarea").press("Control+End");
  await panel.locator("textarea").pressSequentially(" and main");
  await expect(text).toHaveValue("ssh zq@box\nZqsmall line and main");
  await page.keyboard.press("Escape");
  await expect.poll(() => pads(request)).toContain("Zqsmall line and main");

  await small.getByRole("button", { name: "Copy all" }).click();
  await expect(small.getByRole("status").first()).toHaveText("Copied all of it");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("ssh zq@box\nZqsmall line and main");
  await small.getByRole("button", { name: "Turn into" }).click();
  await small.getByRole("menuitem", { name: "Task" }).click();
  await expect(small.locator(".small-said")).toContainText("Task made");
  await shot(small, "scratch-light");
  await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
  await expect(small.locator("html")).toHaveAttribute("data-theme", "dark");
  await small.waitForTimeout(600); // the buttons fade into the new colours
  await shot(small, "scratch-dark");

  // the key closes it, and opens it again; from inside it the key closes too
  await page.locator("body").press("Alt+Shift+W");
  await expect.poll(() => small.isClosed()).toBe(true);
  const again = await openSmall(page, () => page.locator("body").press("Alt+Shift+W"));
  await again.getByRole("textbox").press("Control+End");
  // the app is reloaded with letters just typed and the server not yet told: the window goes, the letters stay
  await page.route("**/api/scratch/**", (r) => (r.request().method() === "GET" ? r.continue() : r.abort()));
  await again.getByRole("textbox").pressSequentially(" Zqlast");
  await expect(again.locator(".small-note")).toContainText("Kept on this computer");
  await page.reload();
  await expect.poll(() => again.isClosed()).toBe(true);
  await page.unroute("**/api/scratch/**");
  await page.reload();
  await expect.poll(() => pads(request)).toContain("and main Zqlast");
});

test("a note in a small window: one editor, exact text, server away, and the app reloaded", async ({ page, request }) => {
  const body = "---\ntags: [zq]\n---\n\n* star item\n\nplain  \nend\n";
  const id = await newNote(request, "Draft message", body);
  await page.goto(`/#/notes/${id}`);
  await expect(page.getByRole("textbox", { name: "Note text" })).toContainText("star item");
  const small = await openSmall(page, () => page.getByRole("button", { name: "Open in a small window" }).click());
  const text = small.getByRole("textbox", { name: "Note text: Draft message" });
  await expect(text).toHaveValue(body);
  await expect(page.getByRole("region", { name: "Note in the small window" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Note text" })).toHaveCount(0);
  await shot(page, "app-while-open");
  await text.press("Control+End");
  await text.pressSequentially("Zqone");
  await expect.poll(() => stored(request, id)).toBe(`${body}Zqone`); // as written: nothing rewritten
  await shot(small, "note-light");

  // changed somewhere else while nothing is being typed here: the window follows
  const rev = ((await (await request.get(`/api/notes/${id}`)).json()) as { rev: number }).rev;
  await request.patch(`/api/notes/${id}`, { data: { body: `${body}Zqone elsewhere`, base_rev: rev } });
  await expect(text).toHaveValue(`${body}Zqone elsewhere`, { timeout: 15_000 });

  // the server is away: said, and "Bring it back" keeps every letter
  await page.route(`**/api/notes/${id}`, (r) => (r.request().method() === "GET" ? r.continue() : r.abort()));
  await text.press("Control+End");
  await text.pressSequentially(" Zqaway");
  await expect(small.locator(".small-note")).toContainText("Couldn’t reach");
  await shot(small, "note-offline");
  await page.getByRole("button", { name: "Bring it back here" }).click();
  await expect.poll(() => small.isClosed()).toBe(true);
  await expect(page.getByRole("textbox", { name: "Note text" })).toContainText("Zqaway");
  await page.unroute(`**/api/notes/${id}`);
  await expect.poll(() => stored(request, id), { timeout: 20_000 }).toContain("Zqone elsewhere Zqaway");

  // the window's own close button, straight after a letter
  const two = await openSmall(page, () => page.getByRole("button", { name: "Open in a small window" }).click());
  await two.getByRole("textbox").press("Control+End");
  await two.getByRole("textbox").pressSequentially(" Zqclosed");
  await two.close({ runBeforeUnload: true });
  await expect(page.getByRole("textbox", { name: "Note text" })).toContainText("Zqclosed");
  await expect.poll(() => stored(request, id)).toContain("Zqclosed");

  // the app is reloaded with the server away: the text is in this browser and goes into the note afterwards
  const three = await openSmall(page, () => page.getByRole("button", { name: "Open in a small window" }).click());
  await page.route(`**/api/notes/${id}`, (r) => (r.request().method() === "GET" ? r.continue() : r.abort()));
  await three.getByRole("textbox").press("Control+End");
  await three.getByRole("textbox").pressSequentially(" Zqreload");
  page.on("dialog", (d) => void d.accept());
  await page.reload();
  await expect.poll(() => three.isClosed()).toBe(true);
  await page.unroute(`**/api/notes/${id}`);
  await page.reload();
  await expect.poll(() => stored(request, id), { timeout: 20_000 }).toContain("Zqclosed Zqreload");
});

test("a locked note shows only while the lock is open", async ({ page, request }) => {
  const s = (await (await request.get("/api/lock")).json()) as { configured: boolean };
  await request.post(s.configured ? "/api/lock/unlock" : "/api/lock/setup", { data: { password: PASSWORD } });
  const id = await newNote(request, "Locked draft", "Zqsecret words");
  expect((await request.post(`/api/notes/${id}/lock`)).ok()).toBeTruthy();
  await page.goto(`/#/notes/${id}`);
  await expect(page.getByRole("textbox", { name: "Note text" })).toContainText("Zqsecret");
  const small = await openSmall(page, () => page.getByRole("button", { name: "Open in a small window" }).click());
  const text = small.getByRole("textbox");
  await text.press("Control+End");
  await text.pressSequentially(" Zqmore");
  await expect(small.getByRole("button", { name: "Turn into" })).toHaveCount(0); // no readable copy of it elsewhere
  await expect.poll(() => stored(request, id)).toContain("Zqsecret words Zqmore");
  const kept = () => page.evaluate(() => JSON.stringify(Object.entries(localStorage)) + JSON.stringify(Object.entries(sessionStorage)));
  expect(await kept()).not.toContain("Zqmore");
  // changed elsewhere while the lock is open: the small window follows it too
  await request.patch(`/api/notes/${id}`, { data: { body: "Zqabove\nZqsecret words Zqmore\nZqbelow" } });
  await expect(text).toHaveValue("Zqabove\nZqsecret words Zqmore\nZqbelow", { timeout: 15_000 });
  await request.post("/api/lock/lock"); // closed from elsewhere (as the idle time does)
  await expect(small.getByRole("region", { name: "Note" })).toContainText("locked", { timeout: 15_000 });
  expect(await small.content()).not.toMatch(/Zqsecret|Zqmore|Locked draft/);
  await shot(small, "note-locked");
});

test("an ordinary pop-up where the browser cannot keep a window on top, and nothing stays over a share view", async ({ page }) => {
  await page.addInitScript(() => delete (window as unknown as { documentPictureInPicture?: unknown }).documentPictureInPicture);
  await page.addInitScript(() => Object.defineProperty(window, "documentPictureInPicture", { value: undefined }));
  await page.goto("/#/today");
  await expect(page.locator(".rail-label, nav").first()).toBeVisible();
  await page.keyboard.press("Control+k");
  await page.getByRole("dialog").getByRole("combobox").fill("small window");
  const small = await openSmall(page, () => page.getByRole("option", { name: "Scratchpad in a small window" }).click());
  await expect(small.locator(".small-foot")).toContainText("can’t keep it on top");
  await small.getByRole("textbox").press("Control+End");
  await small.getByRole("textbox").pressSequentially("Zqpopup");
  await shot(small, "popup-fallback");
  await page.reload();
  await expect.poll(() => small.isClosed()).toBe(true);
  await expect(page.locator(".rail-label, nav").first()).toBeVisible();
  await page.keyboard.press("Alt+p");
  await expect(page.locator(".scratch-panel textarea")).toHaveValue(/Zqpopup/);
  await page.keyboard.press("Escape");
  const two = await openSmall(page, () => page.locator("body").press("Alt+Shift+W"));
  await page.locator("body").press("Alt+Shift+V");
  await expect.poll(() => two.isClosed()).toBe(true);
});

test("the app's tab is closed with the server away: the window goes with it and no letter is lost", async ({ context, request }) => {
  const id = await newNote(request, "Closing tab", "start");
  const first = await context.newPage();
  await first.goto(`/#/notes/${id}`);
  await expect(first.getByRole("textbox", { name: "Note text" })).toContainText("start");
  await context.route(/\/api\/(scratch|notes)/, (r) => (r.request().method() === "GET" ? r.continue() : r.abort()));
  const small = await openSmall(first, () => first.getByRole("button", { name: "Open in a small window" }).click());
  await small.getByRole("textbox").press("Control+End");
  await small.getByRole("textbox").pressSequentially(" Zqnotetab");
  await small.locator("body").press("Alt+Shift+W").catch(() => undefined); // the window goes under the key
  await expect.poll(() => small.isClosed()).toBe(true);
  await first.locator("body").press("Alt+p");
  const pad = await openSmall(first, () => first.getByRole("button", { name: "Open in a small window" }).last().click());
  await pad.getByRole("textbox").press("Control+End");
  await pad.getByRole("textbox").pressSequentially(" Zqpadtab");
  first.on("dialog", (d) => void d.accept());
  await first.close({ runBeforeUnload: true });
  await expect.poll(() => pad.isClosed()).toBe(true);
  await context.unroute(/\/api\/(scratch|notes)/);
  const next = await context.newPage();
  await next.goto(`/#/notes/${id}`);
  await expect.poll(() => stored(request, id), { timeout: 20_000 }).toBe("start Zqnotetab");
  await expect.poll(() => pads(request), { timeout: 20_000 }).toContain("Zqpadtab");
});

/** A change arrives from elsewhere: the box must take it with the caret still beside its words. */
const addAbove = async (request: APIRequestContext, id: string) => {
  const n = (await (await request.get(`/api/notes/${id}`)).json()) as { rev: number; body: string };
  expect((await request.patch(`/api/notes/${id}`, { data: { body: `added above\n${n.body}`, base_rev: n.rev } })).ok()).toBeTruthy();
};

test("note: the caret stays beside its words, and a letter being composed is not written elsewhere", async ({ page, request }) => {
  const id = await newNote(request, "Caret note", "first\nlast");
  await page.goto(`/#/notes/${id}`);
  await expect(page.getByRole("textbox", { name: "Note text" })).toContainText("last");
  const small = await openSmall(page, () => page.getByRole("button", { name: "Open in a small window" }).click());
  const text = small.getByRole("textbox");
  await text.press("Control+End");
  await addAbove(request, id);
  await expect(text).toHaveValue("added above\nfirst\nlast", { timeout: 15_000 });
  await text.pressSequentially("!");
  await expect.poll(() => stored(request, id)).toBe("added above\nfirst\nlast!");

  // a dead key is open while another change arrives
  const cdp = await small.context().newCDPSession(small);
  await cdp.send("Input.imeSetComposition", { text: "´", selectionStart: 1, selectionEnd: 1 });
  await expect.poll(() => stored(request, id)).toBe("added above\nfirst\nlast!´");
  await addAbove(request, id);
  await small.waitForTimeout(7000); // the window has looked again by now
  await expect(text).toHaveValue("added above\nfirst\nlast!´");
  await cdp.send("Input.insertText", { text: "é" });
  await expect(text).toHaveValue("added above\nfirst\nlast!é"); // where it was typed
  await expect(small.locator(".small-note")).toContainText("choose what to do"); // and nothing written over the other change
  expect(await stored(request, id)).toBe("added above\nadded above\nfirst\nlast!´");

  // not opened while the app shows that conflict
  await small.getByRole("button", { name: "Back to the app" }).click();
  await expect(page.locator(".note-banner.conflict")).toBeVisible();
  await page.getByRole("button", { name: "Open in a small window" }).click();
  await expect(page.getByText("Not opened in the small window")).toBeVisible();
  expect(page.context().pages()).toHaveLength(1);
});

test("Scratchpad: the caret stays beside its words in both boxes, and a composed letter keeps the other text", async ({ page }) => {
  await page.goto("/#/today");
  await expect(page.locator(".rail-label, nav").first()).toBeVisible();
  await page.keyboard.press("Alt+p");
  const panel = page.locator(".scratch-panel");
  await panel.getByRole("button", { name: "New pad" }).click();
  await panel.locator("textarea").fill("first\nlast");
  const small = await openSmall(page, () => panel.getByRole("button", { name: "Open in a small window" }).click());
  const text = small.getByRole("textbox");
  await expect(text).toHaveValue("first\nlast");
  await text.press("Control+End");
  await page.keyboard.press("Alt+p");
  const main = panel.locator("textarea");
  await main.press("Control+Home");
  await main.pressSequentially("above\n");
  await expect(text).toHaveValue("above\nfirst\nlast");
  await text.pressSequentially("!"); // the caret was at the end and still is
  await expect(main).toHaveValue("above\nfirst\nlast!");

  // composing in the small window while the app's box changes the pad
  const cdp = await small.context().newCDPSession(small);
  await cdp.send("Input.imeSetComposition", { text: "´", selectionStart: 1, selectionEnd: 1 });
  await main.evaluate((el: HTMLTextAreaElement) => {
    el.setSelectionRange(0, 0);
    el.setRangeText("top\n");
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await expect(text).toHaveValue("above\nfirst\nlast!´"); // left alone until the letter is in
  await cdp.send("Input.insertText", { text: "é" });
  await expect(text).toHaveValue("top\nabove\nfirst\nlast!é");
  await expect(main).toHaveValue("top\nabove\nfirst\nlast!é");

  // and the app's own box, with the change coming from the small window
  const app = await page.context().newCDPSession(page);
  await main.press("Control+End");
  await app.send("Input.imeSetComposition", { text: "´", selectionStart: 1, selectionEnd: 1 });
  await text.evaluate((el: HTMLTextAreaElement) => {
    el.setSelectionRange(0, 0);
    el.setRangeText("head\n");
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await expect(main).toHaveValue("top\nabove\nfirst\nlast!é´");
  await app.send("Input.insertText", { text: "à" });
  await expect(main).toHaveValue("head\ntop\nabove\nfirst\nlast!éà");
  await expect(text).toHaveValue("head\ntop\nabove\nfirst\nlast!éà");
});

/** The app's tab as a browser treats one hidden for minutes: its timers run once a minute. The small window's do not. */
const slowTimers = (page: Page) =>
  page.evaluate(() => {
    const real = window.setTimeout.bind(window);
    const every = window.setInterval.bind(window);
    (window as unknown as { __shown: () => void }).__shown = () => (window.setTimeout = real as typeof window.setTimeout);
    window.setTimeout = ((f: TimerHandler, ms?: number, ...a: unknown[]) => real(f, Math.max(60_000, ms ?? 0), ...a)) as typeof window.setTimeout;
    window.setInterval = ((f: TimerHandler, ms?: number, ...a: unknown[]) => every(f, Math.max(60_000, ms ?? 0), ...a)) as typeof window.setInterval;
  });

test("hidden app tab: a locked note and the Scratchpad are saved without its timers, and unlocking elsewhere is noticed", async ({ page, request }) => {
  test.setTimeout(120_000);
  const s = (await (await request.get("/api/lock")).json()) as { configured: boolean };
  await request.post(s.configured ? "/api/lock/unlock" : "/api/lock/setup", { data: { password: PASSWORD } });
  const id = await newNote(request, "Hidden locked", "Zqhid");
  expect((await request.post(`/api/notes/${id}/lock`)).ok()).toBeTruthy();
  await page.goto(`/#/notes/${id}`);
  await expect(page.getByRole("textbox", { name: "Note text" })).toContainText("Zqhid");
  const small = await openSmall(page, () => page.getByRole("button", { name: "Open in a small window" }).click());
  await expect(small.getByRole("textbox")).toHaveValue("Zqhid");
  await slowTimers(page);
  await small.getByRole("textbox").press("Control+End");
  await small.getByRole("textbox").pressSequentially(" one");
  await expect.poll(() => stored(request, id), { timeout: 8000 }).toBe("Zqhid one");

  // the lock closes just after a letter, and is opened again in another tab: the window notices and saves
  await request.post("/api/lock/lock");
  await small.getByRole("textbox").pressSequentially(" two");
  await expect(small.getByRole("region", { name: "Note" })).toContainText("leave the app open", { timeout: 20_000 });
  // closing the app's tab now asks
  const asked: string[] = [];
  page.on("dialog", (d) => (asked.push(d.type()), void d.dismiss()));
  await page.close({ runBeforeUnload: true });
  await expect.poll(() => asked).toContain("beforeunload");
  await request.post("/api/lock/unlock", { data: { password: PASSWORD } });
  await expect.poll(() => stored(request, id), { timeout: 20_000 }).toBe("Zqhid one two");
  await expect(small.getByRole("textbox")).toHaveValue("Zqhid one two", { timeout: 20_000 });

  // the same with the small window closed while the lock is closed: said in the app, saved once unlocked
  await request.post("/api/lock/lock");
  await small.getByRole("textbox").pressSequentially(" three");
  await expect(small.getByRole("region", { name: "Note" })).toContainText("locked", { timeout: 20_000 });
  await small.close({ runBeforeUnload: true });
  await page.evaluate(() => (window as unknown as { __shown: () => void }).__shown()); // the person looks at the app again
  await expect(page.getByText("is not saved yet")).toBeVisible();
  asked.length = 0;
  await page.close({ runBeforeUnload: true });
  await expect.poll(() => asked).toContain("beforeunload");
  // the password box did not open by itself (B-172): the message offers it, and the text is saved once it is given
  const ask = page.getByRole("dialog", { name: "Unlock" });
  await expect(ask).toHaveCount(0);
  await page.locator("[data-sonner-toast]", { hasText: "is not saved yet" }).getByRole("button", { name: "Unlock" }).click();
  await ask.locator("input").first().fill(PASSWORD);
  await ask.getByRole("button", { name: "Unlock" }).click();
  await expect.poll(() => stored(request, id), { timeout: 10_000 }).toBe("Zqhid one two three");
  await expect(page.getByText("is not saved yet")).toHaveCount(0);
});

test("hidden app tab: the Scratchpad typed in the small window reaches the server", async ({ page, request }) => {
  await page.goto("/#/today");
  await expect(page.locator(".rail-label, nav").first()).toBeVisible();
  const small = await openSmall(page, () => page.locator("body").press("Alt+Shift+W"));
  await slowTimers(page);
  await small.getByRole("textbox").press("Control+End");
  await small.getByRole("textbox").pressSequentially(" Zqhiddenpad");
  await expect.poll(() => pads(request), { timeout: 8000 }).toContain("Zqhiddenpad");
});

test("the browser page crashes while typing and the note is opened at once: the text comes back", async ({ context, request }) => {
  const id = await newNote(request, "Crash note", "kept");
  const first = await context.newPage();
  await first.goto(`/#/notes/${id}`);
  await first.getByRole("textbox", { name: "Note text" }).click();
  await first.keyboard.press("Control+End");
  await first.route(`**/api/notes/${id}`, (r) => (r.request().method() === "GET" ? r.continue() : r.abort()));
  await first.keyboard.type(" Zqcrash");
  await first.waitForTimeout(800);
  const cdp = await context.newCDPSession(first);
  void cdp.send("Page.crash").catch(() => undefined);
  const next = await context.newPage();
  await next.goto(`/#/notes/${id}`);
  await expect.poll(() => stored(request, id), { timeout: 20_000 }).toBe("kept Zqcrash");
  await expect(next.getByRole("textbox", { name: "Note text" })).toContainText("Zqcrash", { timeout: 15_000 });
});
