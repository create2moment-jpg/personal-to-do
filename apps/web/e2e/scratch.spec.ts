import { type APIRequestContext, expect, type Page, test } from "@playwright/test";

// Scratchpad: a plain pad that never loses text. Each test starts with empty browser storage; the server keeps its pads,
// so every test looks its pads up by the text it typed.
test.use({ serviceWorkers: "block" });

const KEY = "Alt+KeyP";
const text = (page: Page) => page.getByRole("textbox", { name: /Scratchpad text/ });
const status = (page: Page) => page.locator(".scratch-state");

async function pads(request: APIRequestContext) {
  return (await (await request.get("/api/scratch?state=open")).json()) as { id: string; title: string; body: string }[];
}
async function padWith(request: APIRequestContext, needle: string) {
  return (await pads(request)).find((p) => p.body.includes(needle));
}
// every test starts with no open pad on the server (they are archived, not deleted)
test.beforeEach(async ({ request }) => {
  for (const p of await pads(request)) await request.post(`/api/scratch/${p.id}/archive`);
});

async function goPad(page: Page) {
  await page.goto("/#/scratch");
  await expect(text(page)).toBeFocused();
}

async function openPanel(page: Page) {
  await page.keyboard.press(KEY);
  await expect(page.getByRole("complementary", { name: "Scratchpad" })).toBeVisible();
  await expect(text(page)).toBeFocused();
}

test("opens by key over another page, keeps what was typed when the page is closed at once", async ({ page, context, request }) => {
  await page.goto("/#/backlog");
  await page.locator(".main").first().waitFor();
  await openPanel(page);
  await expect(page).toHaveURL(/#\/backlog/); // still on the page it was opened over
  await page.keyboard.type("ssh me@box 'tail -f /var/log/syslog'");
  await page.close({ runBeforeUnload: true }); // no pause, no save wait

  const again = await context.newPage();
  await again.goto("/#/today");
  await again.locator(".main").first().waitFor();
  await openPanel(again);
  await expect(text(again)).toHaveValue("ssh me@box 'tail -f /var/log/syslog'");
  await expect.poll(async () => (await padWith(request, "tail -f"))?.body).toBe("ssh me@box 'tail -f /var/log/syslog'");
});

for (const how of ["another page", "the panel closed"] as const)
  test(`everything selected, then ${how}: back again the next key is added, the text is not replaced`, async ({ page, request }) => {
    const body = `kept lines (${how})\nsecond line`;
    if (how === "another page") await goPad(page);
    else {
      await page.goto("/#/backlog");
      await page.locator(".main").first().waitFor();
      await openPanel(page);
    }
    await page.keyboard.insertText(body);
    await expect.poll(async () => (await padWith(request, body))?.body).toBe(body);
    await page.keyboard.press("Control+a");
    if (how === "another page") {
      await page.goto("/#/today");
      await page.locator(".main").first().waitFor();
      await goPad(page);
    } else {
      await page.keyboard.press("Escape");
      await expect(page.getByRole("complementary", { name: "Scratchpad" })).toHaveCount(0);
      await openPanel(page);
    }
    await expect(text(page)).toHaveValue(body);
    await page.keyboard.type("x");
    await expect(text(page)).toHaveValue(`${body}x`);
    await expect.poll(async () => (await padWith(request, body))?.body).toBe(`${body}x`);
  });

test("Esc closes the panel and gives the focus back; Alt+P opens it, even from a link", async ({ page }) => {
  await page.goto("/#/backlog");
  await page.locator(".main").first().waitFor();
  const search = page.getByRole("link", { name: "Today" }).first();
  await search.focus();
  await page.keyboard.press("Alt+KeyP");
  const panel = page.getByRole("complementary", { name: "Scratchpad" });
  await expect(panel).toBeVisible();
  await expect(text(page)).toBeFocused();
  await page.keyboard.type("`typed backticks stay in the text`");
  await expect(text(page)).toHaveValue("`typed backticks stay in the text`");
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(search).toBeFocused();
});

test("the page #/scratch, the g x chord and the command menu entry", async ({ page }) => {
  await page.goto("/#/today");
  await page.locator(".main").first().waitFor();
  await page.keyboard.press("g");
  await page.keyboard.press("x");
  await expect(page).toHaveURL(/#\/scratch/);
  await expect(page.getByRole("heading", { name: "Scratchpad" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Scratchpad/ }).first()).toBeVisible();
  await expect(text(page)).toBeFocused();
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox").fill("scratch");
  await expect(page.getByRole("option", { name: /Scratchpad/ }).first()).toBeVisible();
});

test("server down while typing: kept, says Offline, saved when it is back", async ({ page, request }) => {
  await goPad(page);
  await expect(text(page)).toBeFocused();
  await page.route("**/api/scratch**", (r) => r.abort());
  await page.keyboard.type("offline-text-1 first line");
  await expect(status(page)).toContainText("Offline", { timeout: 8000 });
  await page.keyboard.type("\nsecond line typed while it was down");
  await page.reload(); // even a reload keeps it: it is on this computer
  await expect(text(page)).toHaveValue("offline-text-1 first line\nsecond line typed while it was down");
  await page.unroute("**/api/scratch**");
  await expect(status(page)).toContainText("Saved", { timeout: 15000 });
  expect((await padWith(request, "offline-text-1"))?.body).toBe("offline-text-1 first line\nsecond line typed while it was down");
});

test("two windows editing one pad: nothing is lost, the other text goes to a new pad", async ({ page, context, request }) => {
  await goPad(page);
  await page.keyboard.type("twowin-base");
  await expect(status(page)).toContainText("Saved");
  const other = await context.newPage();
  await goPad(other);
  await expect(text(other)).toHaveValue("twowin-base");
  await other.route("**/api/scratch**", (r) => r.abort());
  await other.keyboard.press("End");
  await other.keyboard.type(" + from the second window");
  await expect(status(other)).toContainText("Offline", { timeout: 8000 });

  await page.bringToFront();
  await text(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" + from the first window");
  await expect(status(page)).toContainText("Saved");

  await other.unroute("**/api/scratch**");
  await other.bringToFront();
  await expect(other.getByRole("tab", { name: /\(other window\)/ })).toBeVisible({ timeout: 20000 });
  await expect(text(other)).toHaveValue("twowin-base + from the second window");
  await expect(status(other)).toContainText("Saved", { timeout: 10000 });
  const all = (await pads(request)).map((p) => p.body);
  expect(all).toContain("twowin-base + from the first window");
  expect(all).toContain("twowin-base + from the second window");
});

test("an untouched pad follows changes made in another window", async ({ page, context }) => {
  await goPad(page);
  await page.keyboard.type("follow-1");
  await expect(status(page)).toContainText("Saved");
  const other = await context.newPage();
  await goPad(other);
  await expect(text(other)).toHaveValue("follow-1");
  await page.keyboard.type(" and more");
  await expect(status(page)).toContainText("Saved");
  await expect(text(other)).toHaveValue("follow-1 and more", { timeout: 10000 });
});

test("clean-up tools act on the selection or the whole pad, with undo", async ({ page }) => {
  await goPad(page);
  const ta = text(page);
  await ta.fill("docker run \\\n  -p 80:80 \\\n  nginx   \n\n\n$ ls -la  \n{\"a\":1,\"b\":[1,2]}\n“quoted” – dash");
  const tool = async (name: string) => {
    await page.getByRole("button", { name: "Clean up" }).click();
    await page.getByRole("menuitem", { name: new RegExp(name) }).click();
  };
  await tool("Trim line ends");
  await expect(ta).toHaveValue("docker run \\\n  -p 80:80 \\\n  nginx\n\n\n$ ls -la\n{\"a\":1,\"b\":[1,2]}\n“quoted” – dash");
  await page.keyboard.press("Control+z"); // one step back with the browser's own undo
  await expect(ta).toHaveValue("docker run \\\n  -p 80:80 \\\n  nginx   \n\n\n$ ls -la  \n{\"a\":1,\"b\":[1,2]}\n“quoted” – dash");
  await tool("Remove blank lines");
  await expect(ta).not.toHaveValue(/\n\n/);
  await tool("Straight quotes");
  await expect(ta).toHaveValue(/"quoted" - dash$/);
  await tool("Strip prompts");
  await expect(ta).toHaveValue(/\nls -la/);
  // a selection: only that part changes; the toast Undo puts it back
  await ta.fill("{\"x\":1}\nkeep  \nthis");
  await ta.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(0, 7));
  await tool("Format JSON");
  await expect(ta).toHaveValue('{\n  "x": 1\n}\nkeep  \nthis');
  await page.locator("[data-sonner-toast][data-front=true]").getByRole("button", { name: "Undo", exact: true }).click();
  await expect(ta).toHaveValue("{\"x\":1}\nkeep  \nthis");
  // invalid JSON: a clear message, the text is untouched
  await ta.fill("{not json");
  await tool("Format JSON");
  await expect(page.getByText(/isn’t valid JSON, so nothing was changed/).first()).toBeVisible();
  await expect(ta).toHaveValue("{not json");
  // join shell lines
  await ta.fill("a \\\n  b \\\n  c\nnext");
  await tool("Join shell lines");
  await expect(ta).toHaveValue("a b c\nnext");
});

test("closing a tab archives it with Undo; the Archive lists, searches and restores; delete is undoable", async ({ page, request }) => {
  await goPad(page);
  await page.keyboard.type("arch-keep first pad");
  await expect(status(page)).toContainText("Saved");
  await page.getByRole("button", { name: "New pad" }).click();
  await page.keyboard.type("arch-second pad");
  await expect(status(page)).toContainText("Saved");
  await expect(page.getByRole("tab")).toHaveCount(2);

  await page.getByRole("button", { name: /^Close arch-second/ }).click();
  await expect(page.getByRole("tab")).toHaveCount(1);
  await page.getByRole("button", { name: "Undo", exact: true }).first().click();
  await expect(page.getByRole("tab")).toHaveCount(2);
  await expect(text(page)).toHaveValue("arch-second pad");

  await page.getByRole("button", { name: /^Close arch-second/ }).click();
  await expect.poll(async () => (await (await request.get("/api/scratch?state=archived&q=arch-second")).json()).length).toBe(1);
  await page.getByRole("button", { name: "Archive and recently deleted" }).click();
  await page.getByRole("searchbox", { name: "Search closed pads" }).fill("arch-second");
  const item = page.getByRole("button", { name: /arch-second pad/ }).first();
  await expect(item).toBeVisible();
  await page.getByRole("button", { name: /^Delete arch-second/ }).click();
  await expect(page.getByText("Moved to Recently deleted")).toBeVisible();
  await page.getByRole("tab", { name: /Recently deleted/ }).click();
  await expect(page.getByText("arch-second pad").first()).toBeVisible();
  await page.getByRole("button", { name: "Bring back" }).first().click();
  await expect(page.getByRole("tab", { name: /arch-second/ })).toBeVisible();
  await expect(text(page)).toHaveValue("arch-second pad");
  // the closed pad is open again on the server too
  expect((await padWith(request, "arch-second"))?.body).toBe("arch-second pad");
});

test("a multi-line command with tabs and trailing spaces comes back exactly", async ({ page, request }) => {
  const exact = "cd /srv/app \\\n\t&& docker compose up -d   \n\n\n  indented\ttab\t\ttabs  \nÄöü ✓ 日本語 😀 “q”\nlast line  ";
  await goPad(page);
  await text(page).fill(exact);
  await expect(status(page)).toContainText("Saved");
  expect((await padWith(request, "docker compose up"))?.body).toBe(exact);
  await page.reload();
  await expect(text(page)).toHaveValue(exact);
  // Tab types a tab; Esc then Tab moves on
  await text(page).fill("");
  await page.keyboard.press("Tab");
  await page.keyboard.type("x");
  await expect(text(page)).toHaveValue("\tx");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Tab");
  await expect(text(page)).not.toBeFocused();
  await expect(text(page)).toHaveValue("\tx");
});

test("a pad that looks like a key shows one quiet hint that can be dismissed", async ({ page }) => {
  await goPad(page);
  await text(page).fill("deploy\npassword=hunter2hunter2");
  const hint = page.getByText("This looks like a password or key. Scratchpad text is not encrypted.");
  await expect(hint).toBeVisible();
  await page.getByRole("button", { name: "Dismiss this hint" }).click();
  await expect(hint).toBeHidden();
  await text(page).fill("nothing secret here");
  await expect(hint).toBeHidden();
});

test("make a note, a task and a Prompt Book page; the pad stays", async ({ page, request }) => {
  await goPad(page);
  await text(page).fill("make-thing title line\nand the rest\nof the text");
  await page.getByRole("button", { name: "Make…" }).click();
  await page.getByRole("menuitem", { name: /Make a note/ }).click();
  await expect(page.getByText("Note made")).toBeVisible();
  await page.getByRole("button", { name: "Make…" }).click();
  await page.getByRole("menuitem", { name: /Make a task/ }).click();
  await expect(page.getByText("Task made")).toBeVisible();
  await page.getByRole("button", { name: "Make…" }).click();
  await page.getByRole("menuitem", { name: /Prompt Book/ }).click();
  await expect(page.getByText("Added to the Prompt Book")).toBeVisible();
  const tasks = (await (await request.get("/api/tasks?q=make-thing")).json()) as { title: string; description: string }[];
  expect(tasks.some((t) => t.title === "make-thing title line" && t.description.startsWith("and the rest"))).toBe(true);
  await expect(text(page)).toHaveValue("make-thing title line\nand the rest\nof the text");
});

test.describe("narrow screen and dark theme", () => {
  test.use({ viewport: { width: 390, height: 800 } });
  test("390 px: no sideways scroll, the panel fills the width", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("ppos.appearance", JSON.stringify({ theme: "dark" })));
    await page.goto("/#/today");
    await page.locator(".main").first().waitFor();
    await page.keyboard.press(KEY);
    const panel = page.getByRole("complementary", { name: "Scratchpad" });
    await expect(panel).toBeVisible();
    await page.keyboard.type("narrow and dark");
    const box = await panel.boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(380);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe("dark");
    await page.keyboard.press("Escape");
    await goPad(page);
    await expect(text(page)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
});

test("a big clean-up is undone with Ctrl+Z and from the menu", async ({ page }) => {
  await goPad(page);
  const before = Array.from({ length: 400 }, (_, i) => `line ${400 - i}`).join("\n");
  await text(page).fill(before);
  const sort = async () => {
    await page.getByRole("button", { name: "Clean up" }).click();
    await page.getByRole("menuitem", { name: /Sort lines/ }).click();
    await expect(text(page)).toHaveValue(/^line 1\nline 2\n/);
  };
  await sort();
  await page.keyboard.press("Control+z");
  await expect(text(page)).toHaveValue(before);
  await sort();
  await page.getByRole("button", { name: "Clean up" }).click();
  await page.getByRole("menuitem", { name: /Undo last clean-up/ }).click();
  await expect(text(page)).toHaveValue(before);
});

test("closed and opened again at any moment of the slide: one panel, with the text and the focus", async ({ page, request }) => {
  await page.goto("/#/backlog");
  await page.locator(".main").first().waitFor();
  const link = page.getByRole("link", { name: "Today" }).first();
  await link.focus();
  await openPanel(page);
  const panel = page.getByRole("complementary", { name: "Scratchpad" });
  let typed = "";
  for (const pause of [0, 60, 120, 150, 170, 190]) {
    const word = `reopen${pause} `;
    await page.keyboard.type(word);
    typed += word;
    await page.keyboard.press("Escape");
    await page.waitForTimeout(pause);
    await page.keyboard.press(KEY);
    await expect(panel).toHaveCount(1);
    await expect(text(page)).toBeFocused();
    await expect(text(page)).toHaveValue(typed);
    await page.waitForTimeout(250);
    await expect(panel).toBeVisible();
    await page.keyboard.press("End");
  }
  await expect.poll(async () => (await padWith(request, "reopen190"))?.body).toBe(typed);
  expect((await pads(request)).filter((p) => p.body.includes("reopen0"))).toHaveLength(1);
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(link).toBeFocused();
});

test("on a board Alt+P opens the Scratchpad without picking the pen, and not while presenting", async ({ page, request }) => {
  const board = await (await request.post("/api/boards", { data: { title: `Keys ${Date.now()}` } })).json();
  await request.post(`/api/boards/${board.id}/changes`, { data: { upserts: [{ id: "f1", kind: "frame", x: 0, y: 0, w: 600, h: 400, text: "One" }], deletes: [] } });
  await page.goto(`/#/boards/${board.id}`);
  await page.locator(".board-stage").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("Alt+p");
  const panel = page.getByRole("complementary", { name: "Scratchpad" });
  await expect(panel).toBeVisible();
  await expect(page.getByRole("button", { name: "Pen (draw freehand) (P)" })).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await page.getByRole("button", { name: "Present" }).click();
  await expect(page.getByRole("toolbar", { name: "Presentation" })).toBeVisible();
  await page.keyboard.press("Alt+p");
  await page.keyboard.press("Control+Backquote");
  await page.waitForTimeout(500);
  await expect(panel).toBeHidden();
});

// A save that ends in a conflict gives the text a new pad id: the text box must stay the same one.
const WORDS = "go to the bank and get the green bag, then call ana? ";
const CHANGES: Record<string, (request: APIRequestContext, id: string) => Promise<unknown>> = {
  deleted: (r, id) => r.delete(`/api/scratch/${id}`),
  "deleted for good": async (r, id) => {
    await r.delete(`/api/scratch/${id}`);
    await r.delete(`/api/scratch/trash/${id}`);
  },
  archived: (r, id) => r.post(`/api/scratch/${id}/archive`),
  "changed elsewhere": (r, id) => r.patch(`/api/scratch/${id}`, { body: "written by another browser" }),
};
for (const [how, change] of Object.entries(CHANGES)) {
  for (const field of ["text", "title"] as const) {
    test(`typing goes on in the same ${field} box when the pad is ${how}`, async ({ page, request }) => {
      await goPad(page);
      await page.getByRole("button", { name: "New pad" }).click();
      const mark = `start ${how} ${field} ${Date.now()} `;
      await page.keyboard.type(mark);
      await expect(status(page)).toContainText("Saved");
      const id = (await padWith(request, mark))!.id;
      let box = text(page);
      let typed = mark;
      if (field === "title") {
        await page.getByRole("tab", { selected: true }).press("F2");
        box = page.getByRole("textbox", { name: "Pad name" });
        await box.fill("");
        await box.press("End");
        typed = "";
      }
      const marked = await box.elementHandle();
      const url = page.url();
      for (let i = 0; i < 60; i++) {
        const c = WORDS[i % WORDS.length]!;
        await page.keyboard.type(c);
        typed += c;
        if (i === 15) await change(request, id);
        if (i === 30 && field === "title") await page.evaluate(() => window.dispatchEvent(new Event("focus")));
        await page.waitForTimeout(100);
      }
      expect(await marked!.evaluate((el) => el.isConnected && el === document.activeElement), "same box, still focused").toBe(true);
      await expect(box).toHaveValue(typed);
      expect(page.url()).toBe(url);
      await expect(page.getByRole("dialog")).toHaveCount(0);
    });
  }
}
