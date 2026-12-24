import { type APIRequestContext, expect, type Page, test } from "@playwright/test";

// A real restore under an open page, which types before it has noticed. The health answer stays as it was and other answers do not
// name the new state, so only the server can stop the save.
test.use({ serviceWorkers: "block" });

async function keepUnaware(page: Page) {
  let state: string | undefined;
  await page.route("**/api/**", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const res = await route.fetch().catch(() => null); // (the page went away)
    if (!res) return;
    const { "x-ppos-data": now, ...headers } = res.headers();
    state ??= now;
    await route.fulfill({ response: res, headers: state ? { ...headers, "x-ppos-data": state } : headers }).catch(() => undefined);
  });
  let first: { status: number; body: string } | null = null;
  await page.route("**/api/health", async (route) => {
    if (!first) {
      const res = await route.fetch();
      first = { status: res.status(), body: await res.text() };
    }
    await route.fulfill({ status: first.status, contentType: "application/json", body: first.body });
  });
}
const backup = async (request: APIRequestContext) => ((await (await request.post("/api/backup", { data: {} })).json()) as { created: string }).created;
const restore = async (request: APIRequestContext, name: string) => {
  const res = await request.post("/api/backup/restore", { data: { name, confirm: true } });
  expect(res.status(), await res.text()).toBe(200);
};
const cannotSave = (page: Page) => page.getByText(/this page can’t save any more/).first();
const banner = (page: Page) => page.locator(".conn-banner").filter({ hasText: "Data was restored" });
const reload = async (page: Page) => {
  page.once("dialog", (d) => void d.accept());
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await banner(page).getByRole("button", { name: "Reload" }).click();
  await expect(banner(page)).toHaveCount(0);
};
const editor = (page: Page) => page.locator(".ProseMirror");
const makeNote = async (request: APIRequestContext, title: string) => ((await (await request.post("/api/notes", { data: { title, body: "Start here" } })).json()) as { id: string }).id;
const stored = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/notes/${id}`)).json()) as { body: string }).body;
const openNote = async (page: Page, id: string) => {
  await page.goto(`/#/notes/${id}`);
  await editor(page).getByText("Start here").click();
  await page.keyboard.press("End");
};

test("a note typed into right after a real restore is not saved into it; the text is there after the reload", async ({ page, request }) => {
  await keepUnaware(page);
  const id = await makeNote(request, `Gap ${Date.now()}`);
  const name = await backup(request);
  await openNote(page, id);
  await page.keyboard.type(" first");
  await expect.poll(() => stored(request, id)).toContain("first"); // saving works
  await restore(request, name);
  const answers: number[] = [];
  page.on("response", (r) => void (r.request().method() === "PATCH" && r.url().includes(id) && answers.push(r.status())));
  await page.keyboard.type(" second");
  await expect(cannotSave(page)).toBeVisible();
  await expect(banner(page)).toBeVisible();
  expect(answers.every((s) => s === 412)).toBe(true);
  expect(await stored(request, id)).toBe("Start here"); // what the restore brought back
  await reload(page);
  await expect(page.getByText(/first second/).first()).toBeVisible();
});

test("a note page that is closed right after a real restore writes nothing into it, and has the text at the next visit", async ({ page, request }) => {
  await keepUnaware(page);
  const id = await makeNote(request, `Closed ${Date.now()}`);
  const name = await backup(request);
  await openNote(page, id);
  await restore(request, name);
  page.on("dialog", (d) => void d.accept());
  await page.keyboard.type(" last words");
  // the save that outlives the page: it goes out at this moment, not after the usual wait
  const answer = page.waitForResponse((r) => r.request().method() === "PATCH" && r.url().includes(id));
  const sent = await page.evaluate(async () => {
    const real = window.fetch;
    const closing: string[] = [];
    window.fetch = (input, init) => (closing.push(`${init?.method} ${init?.keepalive}`), real(input, init));
    window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    await new Promise((r) => setTimeout(r, 20));
    window.fetch = real;
    return closing;
  });
  expect(sent).toEqual(["PATCH true"]);
  expect((await answer).status()).toBe(412);
  await page.goto("about:blank");
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.waitForTimeout(500);
  expect(await stored(request, id)).toBe("Start here");
  await page.goto(`/#/notes/${id}`);
  await expect(page.getByText(/last words/).first()).toBeVisible();
});

test("a board changed right after a real restore writes nothing into it, and has the text after the reload", async ({ page, request }) => {
  await keepUnaware(page);
  const { id } = (await (await request.post("/api/boards", { data: { title: "Gap" } })).json()) as { id: string };
  await request.post(`/api/boards/${id}/changes`, {
    data: { upserts: [{ id: `s${id.slice(0, 8)}`, kind: "sticky", x: 200, y: 200, w: 180, h: 120, z: 1, text: "Before", color: "yellow", style: {}, ref_type: null, ref_id: null, from_id: null, to_id: null }], deletes: [] },
  });
  const texts = async () => ((await (await request.get(`/api/boards/${id}`)).json()) as { items: { text: string }[] }).items.map((i) => i.text);
  const name = await backup(request);
  await page.goto(`/#/boards/${id}`);
  await page.locator("[data-item]").filter({ hasText: "Before" }).dblclick();
  await page.getByLabel("Edit text").fill("Typed after it");
  await restore(request, name);
  const box = (await page.getByRole("application", { name: "Board canvas" }).boundingBox())!;
  await page.mouse.click(box.x + box.width - 60, box.y + box.height - 60);
  await expect(cannotSave(page)).toBeVisible();
  await expect(banner(page)).toBeVisible();
  expect(await texts()).toEqual(["Before"]);
  await reload(page);
  await expect(page.locator("[data-item]").filter({ hasText: "Typed after it" })).toBeVisible();
  await expect.poll(texts).toEqual(["Typed after it"]);
});

test("a line captured right after a real restore is offered as not saved", async ({ page, request }) => {
  await keepUnaware(page);
  const title = `Captured ${Date.now()}`;
  const name = await backup(request);
  await page.goto("/#/today");
  await page.getByRole("heading", { level: 1 }).waitFor();
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("c");
  await page.getByLabel("Capture text").fill(title);
  await restore(request, name);
  await page.keyboard.press("Enter");
  await expect(cannotSave(page).or(banner(page)).first()).toBeVisible();
  await expect.poll(() => page.evaluate(() => JSON.stringify({ ...localStorage }).includes('\\"refused\\":true'))).toBe(true);
  page.on("dialog", (d) => void d.accept());
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.reload();
  const offered = page.locator("[data-sonner-toast]").filter({ hasText: title });
  await expect(offered).toContainText("It was not saved", { timeout: 10_000 });
  await expect(offered).not.toContainText("may not");
});
