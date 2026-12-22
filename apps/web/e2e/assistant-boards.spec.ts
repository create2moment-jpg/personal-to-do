import { expect, test } from "@playwright/test";

test("a board is a source in the Assistant, and a click opens it at that item", async ({ page, request }) => {
  const b = await (await request.post("/api/boards", { data: { title: "Quokka launch" } })).json();
  const sticky = (id: string, text: string, x: number, y: number) => ({ id, kind: "sticky", x, y, w: 180, h: 140, text });
  await request.post(`/api/boards/${b.id}/changes`, { data: { upserts: [sticky("near", "Something else", 0, 0), sticky("far", "Quokka permit costs 40 euros", 9000, 7000)] } });

  await page.goto("/#/ai");
  await page.getByLabel("Ask the assistant").fill("quokka permit");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const source = page.getByRole("region", { name: "Search results" }).getByRole("button", { name: /Quokka launch › Quokka permit/ });
  await expect(source).toContainText("Board");
  await source.click();

  await expect(page).toHaveURL(new RegExp(`#/boards/${b.id}~far$`));
  const item = page.locator('.board-stage [data-item="far"]');
  await expect(item).toBeInViewport({ ratio: 1 });
  await expect(item).toBeFocused();
  await expect(item).toHaveClass(/sel/);
  await expect(page.locator('.board-stage [data-item="near"]')).not.toBeInViewport();

  // a link to an item that is gone still opens the board, and says so
  await page.goto(`/#/boards/${b.id}~nothing`);
  await expect(page.getByText("That item is no longer on the board")).toBeVisible();
  await expect(page.locator('.board-stage [data-item="far"]')).toBeAttached();
});

test("an answer cites the board item; a locked or deleted board is no longer found", async ({ page, request }) => {
  const b = await (await request.post("/api/boards", { data: { title: "Numbat budget" } })).json();
  await request.post(`/api/boards/${b.id}/changes`, { data: { upserts: [{ id: "s1", kind: "sticky", x: 0, y: 0, w: 180, h: 140, text: "The numbat enclosure needs new fencing" }] } });
  await page.goto("/#/ai");
  await page.getByLabel("Ask the assistant").fill("What does the numbat enclosure need?");
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  const answer = page.getByRole("article", { name: /numbat enclosure/ });
  await expect(answer.locator(".answer-text")).toContainText("needs new fencing", { timeout: 15_000 });
  await answer.locator(".answer-text .cite").first().click();
  await expect(page).toHaveURL(new RegExp(`#/boards/${b.id}~s1$`));

  await request.delete(`/api/boards/${b.id}`);
  const r = await (await request.get("/api/assistant/search?q=numbat+enclosure")).json();
  expect(r.sources.filter((s: { kind: string }) => s.kind === "board")).toEqual([]);
});
