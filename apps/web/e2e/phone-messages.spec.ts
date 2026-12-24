import { expect, test } from "@playwright/test";

test("on a phone a message leaves the bottom bar free", async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  const note = (await (await request.post("/api/notes", { data: { title: `Phone ${Date.now()}`, body: "x" } })).json()) as { id: string };
  await page.goto(`/#/notes/${note.id}`);
  await page.getByRole("button", { name: "Delete note", exact: true }).click();
  const message = page.locator("[data-sonner-toast]").first();
  await expect(message).toBeVisible();
  const bar = page.locator(".mobile-bar");
  await expect(bar).toBeVisible();
  await expect
    .poll(async () => {
      const [m, b] = [await message.boundingBox(), await bar.boundingBox()];
      return m && b ? b.y - (m.y + m.height) : -1;
    })
    .toBeGreaterThanOrEqual(4);
});
