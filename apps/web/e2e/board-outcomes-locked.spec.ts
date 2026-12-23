import { expect, test } from "@playwright/test";

const PASSWORD = "office secret 42"; // the same as lock.spec.ts

test.afterEach(async ({ request }) => void (await request.post("/api/lock/lock")));

test("from a locked board nothing is made before an explicit yes, and the helper says why it is off", async ({ page, request }) => {
  const s = (await (await request.get("/api/lock")).json()) as { configured: boolean };
  await request.post(s.configured ? "/api/lock/unlock" : "/api/lock/setup", { data: { password: PASSWORD } });
  const b = (await (await request.post("/api/boards", { data: { title: "Dormouse" } })).json()) as { id: string };
  await request.post(`/api/boards/${b.id}/changes`, { data: { upserts: [{ id: "a", kind: "sticky", x: 300, y: 100, w: 180, h: 120, text: "SECRET dormouse gift" }] } });
  expect((await request.post(`/api/boards/${b.id}/lock`)).status()).toBe(200);
  const asked: string[] = [];
  page.on("request", (r) => void (/outcomes|brainstorm/.test(r.url()) && asked.push(r.url())));

  await page.goto(`/#/boards/${b.id}`);
  await page.getByRole("button", { name: "Ideas", exact: true }).click();
  const panel = page.getByRole("complementary", { name: "Ideas" });
  await expect(panel).toContainText("locked text is never shown to a model");
  await expect(panel).toContainText("All this works without it");
  await expect(panel.getByRole("button", { name: "Group and name" })).toHaveCount(0);
  await panel.getByRole("button", { name: "Close ideas" }).click();

  await page.locator('.board-stage [data-item="a"]').click();
  await page.getByRole("button", { name: "Turn into…" }).click();
  const dialog = page.getByRole("dialog", { name: "Turn into…" });
  const make = dialog.getByRole("button", { name: "Make 1 task" });
  await expect(make).toBeDisabled();
  await dialog.getByLabel("Title 1").fill("Buy the gift");
  await page.keyboard.press("Enter");
  expect(asked).toEqual([]);
  expect((await (await request.get("/api/tasks?tag=board")).json()).filter((t: { title: string }) => t.title === "Buy the gift")).toEqual([]);

  // what was written is in this page only
  expect(await page.evaluate(() => [localStorage, sessionStorage].some((x) => Object.keys(x).some((k) => /Buy the gift|SECRET/.test(x.getItem(k) ?? ""))))).toBe(false);

  await dialog.getByLabel(/This board is locked/).check();
  await make.click();
  await expect(page.getByText("1 task made")).toBeVisible();
  await page.locator("[data-sonner-toast]", { hasText: "1 task made" }).getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.locator('.b-sticky[data-item="a"]')).toContainText("SECRET dormouse gift");
});
