import { expect, type Page, test } from "@playwright/test";

/** The server's own day, moved by some days. */
const day = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const row = (page: Page, name: string) => page.locator(".renew-row", { hasText: name });

test.beforeEach(async ({ page, request }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  for (const r of (await (await request.get("/api/renewals")).json()) as { id: string }[]) await request.delete(`/api/renewals/${r.id}`);
});
test.afterAll(async ({ request }) => {
  for (const r of (await (await request.get("/api/renewals")).json()) as { id: string }[]) await request.delete(`/api/renewals/${r.id}`);
});

test("add a subscription, see it on Today and in the sidebar, renew it, undo", async ({ page }) => {
  await page.goto("/#/renewals");
  await expect(page.getByText("Nothing to keep an eye on yet")).toBeVisible();
  await page.getByRole("button", { name: "Add", exact: true }).click();
  const form = page.getByRole("dialog", { name: "Add a renewal" });
  await form.getByLabel("Name").fill("Cloud storage");
  await form.getByLabel("Runs out on").fill(day(5));
  await form.getByLabel("Cost").fill("20 a year");
  await page.keyboard.press("Escape"); // closed by accident: nothing typed is lost
  await expect(form).toBeHidden();
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(form.getByLabel("Name")).toHaveValue("Cloud storage");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(row(page, "Cloud storage")).toContainText("in 5 days");
  await expect(page.getByRole("region", { name: "Coming up" })).toContainText("20 a year");
  await expect(page.getByRole("navigation").getByLabel("1 open").or(page.locator(".nav-item", { hasText: "Renewals" }).locator(".count"))).toHaveText("1");

  await page.goto("/#/today");
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0); // the page had shown it: no message on top
  await page.getByRole("button", { name: "Cloud storage runs out in 5 days" }).click();
  await expect(page).toHaveURL(/#\/renewals/);

  await page.getByRole("button", { name: "Renewed: Cloud storage" }).click();
  await expect(page.getByRole("region", { name: "Later" })).toContainText("Cloud storage");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(row(page, "Cloud storage")).toContainText("in 5 days");
});

test("the message comes once, not again after a reload", async ({ page, request }) => {
  await request.post("/api/renewals", { data: { name: "Passport", kind: "document", due_on: day(1) } });
  await page.goto("/#/notes");
  const message = page.getByText("Passport runs out tomorrow");
  await expect(message).toBeVisible();
  await page.reload();
  await expect(page.locator(".nav-item", { hasText: "Renewals" }).locator(".count")).toHaveText("1");
  await expect(message).toHaveCount(0);
});

test("a password: only its name, changed, a new date for what runs out once, remove and undo", async ({ page, request }) => {
  await request.post("/api/renewals", { data: { name: "Work account", kind: "password", due_on: day(-2), every_months: 3 } });
  await request.post("/api/renewals", { data: { name: "Driving licence", kind: "document", due_on: day(200) } });
  await page.goto("/#/renewals");
  await expect(page.getByRole("region", { name: "Ran out" })).toContainText("2 days ago");
  await page.getByRole("button", { name: "Password", exact: true }).click();
  await expect(row(page, "Driving licence")).toHaveCount(0);
  await page.getByRole("button", { name: "All", exact: true }).click();

  await page.getByRole("button", { name: "New date: Driving licence" }).click();
  const form = page.getByRole("dialog", { name: "Edit renewal" });
  await form.getByLabel("Runs out on").fill(day(400));
  await form.getByRole("button", { name: "Save" }).click();
  await expect(row(page, "Driving licence")).toContainText("in 400 days");

  await page.getByRole("button", { name: "Changed: Work account" }).click();
  await expect(page.getByRole("region", { name: "Ran out" })).toHaveCount(0);
  await page.getByRole("button", { name: "Remove Driving licence" }).click();
  await expect(row(page, "Driving licence")).toHaveCount(0);
  await page.locator("[data-sonner-toast]", { hasText: "Driving licence removed" }).getByRole("button", { name: "Undo" }).click();
  await expect(row(page, "Driving licence")).toBeVisible();

  await page.getByRole("button", { name: "Open the vault for Work account" }).click();
  await expect(page).toHaveURL(/#\/vault/);
});

test("a form closed and opened again shows the row as it is now, with what was typed", async ({ page, request }) => {
  await request.post("/api/renewals", { data: { name: "Editor", kind: "licence", due_on: day(3), every_months: 12 } });
  await page.goto("/#/renewals");
  await page.getByRole("button", { name: "Edit Editor" }).click();
  const form = page.getByRole("dialog", { name: "Edit renewal" });
  await form.getByLabel("Note").fill("three seats");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Renewed: Editor" }).click();
  await expect(page.getByRole("region", { name: "Later" })).toContainText("Editor");
  await page.getByRole("button", { name: "Edit Editor" }).click();
  await expect(form.getByLabel("Note")).toHaveValue("three seats");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("region", { name: "Later" })).toContainText("three seats"); // still renewed
});

test("the nearest one leads, and a dot in the year opens it", async ({ page, request }) => {
  await request.post("/api/renewals", { data: { name: "Editor", kind: "licence", due_on: day(40), every_months: 12 } });
  await request.post("/api/renewals", { data: { name: "Passport", kind: "document", due_on: day(2) } });
  await page.goto("/#/renewals");
  await expect(page.locator(".renew-hero")).toContainText("Passport");
  await expect(page.locator(".renew-hero")).not.toContainText("Editor");
  await page.getByRole("group", { name: "The next twelve months" }).getByRole("button", { name: /^Editor:/ }).click();
  await expect(page.getByRole("dialog", { name: "Edit renewal" }).getByLabel("Name")).toHaveValue("Editor");
});

test("messages can be switched off in Settings", async ({ page, request }) => {
  await page.goto("/#/settings/reminders");
  await page.getByLabel("Messages about renewals").uncheck();
  await request.post("/api/renewals", { data: { name: "Editor", kind: "licence", due_on: day(0) } });
  await page.goto("/#/renewals");
  await page.reload();
  await expect(row(page, "Editor")).toContainText("today");
  await expect(page.getByText("Messages about renewals are switched off.")).toBeVisible();
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);

  // another browser, without choices of its own, follows; switched on again there, the message comes
  const other = await page.context().browser()!.newContext({ baseURL: new URL(page.url()).origin, extraHTTPHeaders: { Authorization: "Bearer e2e-local-token-0123456789abcdefghij" } });
  const there = await other.newPage();
  await there.goto("/#/settings/reminders");
  await expect(there.getByLabel("Messages about renewals")).not.toBeChecked();
  await there.getByLabel("Messages about renewals").check();
  await expect(there.getByText("Editor runs out today")).toBeVisible();
  await other.close();
});

test("a choice made in one window reaches the other, and is sent once", async ({ page, context }) => {
  const sent: string[] = [];
  context.on("request", (r) => r.method() === "PUT" && r.url().endsWith("/api/reminders/prefs") && sent.push(r.postData()!));
  const second = await context.newPage();
  for (const p of [page, second]) await p.goto("/#/settings/reminders");
  const box = (p: Page) => p.getByLabel("Notices while the page is closed");
  await box(page).uncheck();
  await expect(box(second)).not.toBeChecked();
  await expect.poll(() => sent.length).toBeGreaterThan(0);
  await second.reload();
  await page.reload();
  await page.waitForTimeout(1000);
  await expect(box(page)).not.toBeChecked();
  await expect(box(second)).not.toBeChecked();
  expect(sent.every((b) => b.includes('"desktop":false'))).toBe(true);
  expect(sent.length).toBeLessThanOrEqual(2); // both windows may send the same choice, never the old one
  await box(page).check();
  await expect(box(second)).toBeChecked();
});

test("what was said elsewhere is not said again, and a hidden page leaves it to the desktop", async ({ page, request }) => {
  const made = (await (await request.post("/api/renewals", { data: { name: "Museum card", kind: "other", due_on: day(0) } })).json()) as { id: string; due_on: string };
  let can = "";
  let told: string[] = [];
  let desktop = true;
  await page.route("**/api/reminders/here?*", async (r) => {
    can = new URL(r.request().url()).searchParams.get("can")!;
    const real = (await (await r.fetch()).json()) as Record<string, unknown>;
    await r.fulfill({ json: { ...real, told, desktop, problem: "" } });
  });
  await page.addInitScript(() => (document.hasFocus = () => false)); // another window is in use
  await page.goto("/#/notes");
  await expect.poll(() => can).toBe("no");
  await expect(page.locator(".nav-item", { hasText: "Renewals" }).locator(".count")).toHaveText("1");
  await expect(page.getByText("Museum card runs out today")).toHaveCount(0);

  desktop = false; // no desktop to leave it to
  told = [`${made.id}:${made.due_on}:0`];
  await page.reload();
  await expect(page.locator(".nav-item", { hasText: "Renewals" }).locator(".count")).toHaveText("1");
  await page.waitForTimeout(500);
  await expect(page.getByText("Museum card runs out today")).toHaveCount(0);
  told = [];
  await page.reload();
  await expect(page.getByText("Museum card runs out today")).toBeVisible();
});

test("outside the app only a notice without names", async ({ page, request }) => {
  await request.post("/api/renewals", { data: { name: "Private clinic", kind: "subscription", due_on: day(1) } });
  await page.addInitScript(() => {
    const shown: string[] = [];
    (window as unknown as { shown: string[] }).shown = shown;
    class Fake {
      static permission = "granted";
      onclick = null;
      constructor(title: string, o: NotificationOptions) {
        shown.push(`${title}|${o.body}|${o.tag}`);
      }
      close() {}
    }
    Object.defineProperty(window, "Notification", { value: Fake });
    document.hasFocus = () => false;
  });
  await page.goto("/#/notes");
  await expect(page.getByText("Private clinic runs out tomorrow")).toBeVisible(); // the details wait in the app
  expect(await page.evaluate(() => (window as unknown as { shown: string[] }).shown)).toEqual(["Personal OS|Something needs a look. Open the app to see it.|ppos-reminder"]);
});
