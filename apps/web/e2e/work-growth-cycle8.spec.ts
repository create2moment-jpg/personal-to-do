import { expect, type Page, test } from "@playwright/test";

// page.route cannot see requests a service worker handles: keep it out of these tests.
test.use({ serviceWorkers: "block" });

// Cycle 8, area B: Finalize never loses the last words, a reload during a save is not a conflict, the saved toast
// is not stale, the field saver keeps going until it can send. Names and periods are unique: the e2e server is shared.
const run = Date.now().toString(36);
let seq = 0;

async function open(page: Page, route: string) {
  await page.goto(`/#/${route}`);
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(250);
}
async function review(request: Page["request"]) {
  // a month in the 1990s: nothing else uses it
  const n = (Number.parseInt(run, 36) + seq++) % 120;
  const period = `${1980 + Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, "0")}`;
  const r = await request.post("/api/reviews", { data: { kind: "month", period } });
  expect(r.ok(), await r.text()).toBeTruthy();
  return (await r.json()) as { id: string };
}
const get = async (request: Page["request"], id: string) => (await (await request.get(`/api/reviews/${id}`)).json()) as Record<string, string>;

test("reviews: Finalize waits for a slow save of the last words, and the finalized review has them", async ({ page, request }) => {
  const r = await review(request);
  await open(page, `reviews/${r.id}`);
  await page.route(`**/api/reviews/${r.id}`, async (route) => {
    if (route.request().method() === "PATCH") await new Promise((res) => setTimeout(res, 1200)); // a slow disk
    await route.continue();
  });
  await page.getByLabel("Next focus").fill("Ship the beta +LAST-WORDS");
  await page.getByRole("button", { name: "Finalize" }).click();
  await expect(page.getByRole("button", { name: "Reopen" })).toBeVisible({ timeout: 10_000 });
  const done = await get(request, r.id);
  expect(done.status).toBe("final");
  expect(done.next_focus).toBe("Ship the beta +LAST-WORDS");
  await expect(page.locator("[data-sonner-toast]", { hasText: "not saved" })).toHaveCount(0);
});

test("reviews: Finalize refuses while a section cannot be saved, and says which", async ({ page, request }) => {
  const r = await review(request);
  await open(page, `reviews/${r.id}`);
  await page.route(`**/api/reviews/${r.id}`, (route) => {
    if (route.request().method() === "PATCH") return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ detail: "Restoring — try again in a moment" }) });
    return route.continue();
  });
  await page.getByLabel("Learnings").fill("Kept while the server is busy");
  await page.getByRole("button", { name: "Finalize" }).click();
  await expect(page.locator("[data-sonner-toast]", { hasText: "was not finalized" })).toBeVisible({ timeout: 10_000 });
  expect((await get(request, r.id)).status).not.toBe("final");
  await expect(page.getByLabel("Learnings")).toHaveValue("Kept while the server is busy");
});

test("reviews: text refused by a finalized review offers Reopen (not Retry) and keeps the text", async ({ browser, page, request }) => {
  const r = await review(request);
  await open(page, `reviews/${r.id}`);
  // another device finalizes while this tab is still editable
  expect((await request.post(`/api/reviews/${r.id}/finalize?final=true`)).ok()).toBeTruthy();
  await page.getByLabel("Challenges").fill("Typed after another device finalized");
  await page.getByLabel("Challenges").blur();
  const toast = page.locator("[data-sonner-toast]", { hasText: "reopen the review to save it" });
  await expect(toast).toBeVisible({ timeout: 8000 });
  await expect(toast.getByRole("button", { name: "Retry" })).toHaveCount(0);
  await expect(page.getByLabel("Challenges")).toHaveValue("Typed after another device finalized");
  await toast.getByRole("button", { name: "Reopen" }).click();
  await expect.poll(async () => (await get(request, r.id)).challenges).toBe("Typed after another device finalized");
  expect((await get(request, r.id)).status).toBe("draft");
  void browser;
});

test("people: reloading while a save is in flight is not a 'changed elsewhere' conflict", async ({ page, request }) => {
  const p = (await (await request.post("/api/people-overview", { data: { name: `Inflight Ines ${run}` } })).json()) as { id: string };
  await open(page, `people/${p.id}`);
  await page.route(`**/api/people-overview/${p.id}`, async (route) => {
    if (route.request().method() === "PATCH") {
      await route.fetch(); // the server gets it ...
      await new Promise((res) => setTimeout(res, 4000)); // ... and the answer is slow
      return route.abort();
    }
    return route.continue();
  });
  await page.getByLabel("Talking points").fill("Ask about the offsite");
  await page.waitForTimeout(1200); // the debounced save is on its way
  await page.getByLabel("Talking points").fill("Ask about the offsite and the budget");
  await page.unroute(`**/api/people-overview/${p.id}`);
  await page.reload();
  await expect(page.getByLabel("Talking points")).toHaveValue("Ask about the offsite and the budget", { timeout: 8000 });
  await expect.poll(async () => ((await (await request.get(`/api/people-overview/${p.id}`)).json()) as { talking_points: string }).talking_points).toBe("Ask about the offsite and the budget");
  await expect(page.locator("[data-sonner-toast]", { hasText: "changed elsewhere" })).toHaveCount(0);
});

test("people: after a failed save the saved toast is fresh, short-lived and has no Retry", async ({ page, request }) => {
  const p = (await (await request.post("/api/people-overview", { data: { name: `Toast Tom ${run}` } })).json()) as { id: string };
  await open(page, `people/${p.id}`);
  let failing = true;
  await page.route(`**/api/people-overview/${p.id}`, (route) => {
    if (route.request().method() === "PATCH" && failing) return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ detail: "Restoring — try again in a moment" }) });
    return route.continue();
  });
  await page.getByLabel("Talking points").fill("toast text");
  const failed = page.locator("[data-sonner-toast]", { hasText: "Talking points not saved yet" });
  await expect(failed).toBeVisible({ timeout: 8000 });
  failing = false;
  await failed.getByRole("button", { name: "Retry" }).click();
  const saved = page.locator("[data-sonner-toast]", { hasText: "Talking points saved" });
  await expect(saved).toBeVisible();
  await expect(saved.getByRole("button", { name: "Retry" })).toHaveCount(0);
  await expect(saved).toContainText("Talking points saved");
  await expect(page.locator("[data-sonner-toast]", { hasText: "not saved yet" })).toHaveCount(0);
  await page.mouse.move(5, 5); // a message stays open while the pointer is on it, and Retry was just pressed there
  await expect(saved).toBeHidden({ timeout: 9000 }); // it closes by itself
});

test("people: text typed offline is sent when the browser is back online, without any click", async ({ page, request, context }) => {
  const p = (await (await request.post("/api/people-overview", { data: { name: `Offline Olu ${run}` } })).json()) as { id: string };
  await open(page, `people/${p.id}`);
  let down = true;
  await page.route(`**/api/people-overview/${p.id}`, (route) => {
    if (route.request().method() === "PATCH" && down) return route.abort("internetdisconnected");
    return route.continue();
  });
  await page.getByLabel("Talking points").fill("typed while offline");
  await expect(page.locator("[data-sonner-toast]", { hasText: "Talking points not saved yet" })).toBeVisible({ timeout: 8000 });
  down = false;
  await context.setOffline(true);
  await context.setOffline(false); // the browser fires `online`
  await expect.poll(async () => ((await (await request.get(`/api/people-overview/${p.id}`)).json()) as { talking_points: string }).talking_points, { timeout: 8000 }).toBe("typed while offline");
});
