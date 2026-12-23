import { expect, test } from "@playwright/test";

const PASSWORD = "office secret 42"; // the same as lock.spec.ts
test.afterEach(async ({ request }) => void (await request.post("/api/lock/lock")));

test("moving a board that was locked elsewhere saves no view and does not open the password box by itself", async ({ page, request }) => {
  const { configured } = (await (await request.get("/api/lock")).json()) as { configured: boolean };
  await request.post(configured ? "/api/lock/unlock" : "/api/lock/setup", { data: { password: PASSWORD } });
  const { id } = (await (await request.post("/api/boards", { data: { title: "Quiet view" } })).json()) as { id: string };
  expect((await request.post(`/api/boards/${id}/lock`)).ok()).toBe(true);
  await page.goto(`/#/boards/${id}`);
  await page.getByRole("button", { name: "Zoom in" }).waitFor();
  await page.waitForTimeout(1500); // the first save of the view is through
  const refused = page.waitForResponse((r) => r.request().method() === "PATCH" && r.url().endsWith(`/api/boards/${id}`) && r.status() === 423);
  await page.getByRole("button", { name: "Zoom in" }).click();
  await request.post("/api/lock/lock");
  await refused;
  await page.waitForTimeout(500);
  await expect(page.getByRole("dialog", { name: "Unlock" })).toHaveCount(0);
});
