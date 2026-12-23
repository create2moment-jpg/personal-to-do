import { expect, test } from "@playwright/test";

// the specs share one server: never leave the lock open for the next one
test.afterEach(async ({ request }) => void (await request.post("/api/lock/lock")));

// A note locked over the API (no signal reaches the page by itself): its words leave the open list quickly.
test("a note locked elsewhere loses its words from the open page within seconds", async ({ page }) => {
  const stamp = Date.now();
  const password = "office secret 42"; // as the other lock specs: they share the server
  const status = (await (await page.request.get("/api/lock")).json()) as { configured: boolean };
  await page.request.post(`/api/lock/${status.configured ? "unlock" : "setup"}`, { data: { password } });
  const note = (await (await page.request.post("/api/notes", { data: { title: `Secret ${stamp}`, body: `{important} zebrafish ${stamp}\n` } })).json()) as { id: string };
  await page.goto("/#/notes");
  await expect(page.getByText(`zebrafish ${stamp}`).first()).toBeVisible();
  await page.goto("/#/notes/marks");
  await expect(page.getByRole("button", { name: `zebrafish ${stamp}` })).toBeVisible();
  expect((await page.request.post(`/api/notes/${note.id}/lock`)).ok()).toBe(true);
  await expect(page.getByText(`zebrafish ${stamp}`)).toHaveCount(0, { timeout: 6000 });
});
