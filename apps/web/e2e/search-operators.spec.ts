import { expect, test, type Page } from "@playwright/test";

const stamp = () => Date.now().toString(36);
const menu = async (page: Page) => {
  await page.keyboard.press("Control+k");
  return page.getByPlaceholder(/^Search, or do/);
};

test("Ctrl+K: suggestions, operators, similar words and what was left out", async ({ page, request }) => {
  const s = stamp();
  expect((await request.post("/api/notes", { data: { title: `Lighthouse ${s}`, body: "plan", tags: [`keeper${s}`] } })).ok()).toBe(true);
  expect((await request.post("/api/tasks", { data: { title: `Paint the lighthouse ${s}` } })).ok()).toBe(true);
  await page.goto("/#/today");
  await page.locator(".main").first().waitFor();
  const box = await menu(page);
  await box.fill(`tag:keeper${s.slice(0, -1)}`);
  await page.getByRole("option", { name: `tag:keeper${s}` }).click();
  await expect(box).toHaveValue(`tag:keeper${s} `);
  await expect(page.getByRole("option", { name: new RegExp(`^Lighthouse ${s}`) })).toBeVisible();
  await expect(page.getByRole("option", { name: new RegExp(`Paint the lighthouse ${s}`) })).toHaveCount(0);
  await box.fill(`${s} in:tasks`);
  await expect(page.getByRole("option", { name: new RegExp(`Paint the lighthouse ${s}`) })).toBeVisible();
  await expect(page.getByRole("option", { name: new RegExp(`^Lighthouse ${s}`) })).toHaveCount(0);
  await box.fill(`ligthhouse ${s}`);
  const similar = page.getByRole("group", { name: "Similar (spelled a little differently)" });
  await expect(similar.getByRole("option", { name: new RegExp(`Lighthouse ${s}`) }).first()).toBeVisible();
  await box.fill(`"ligthhouse" ${s}`);
  await expect(similar).toHaveCount(0);
});

test("notes filter: an operator, and a similar word shown apart", async ({ page, request }) => {
  const s = stamp();
  expect((await request.post("/api/notes", { data: { title: `Windmill ${s}`, body: "sails", tags: [`mill${s}`] } })).ok()).toBe(true);
  await page.goto("/#/notes");
  const filter = page.getByRole("textbox", { name: "Filter notes" });
  await filter.fill(`tag:mill${s.slice(0, -1)}`);
  await page.getByRole("group", { name: "Narrow the search" }).getByRole("button", { name: `tag:mill${s}` }).click();
  await expect(page.getByText(`Windmill ${s}`).first()).toBeVisible();
  await filter.fill(`windmil1 ${s}`);
  await expect(page.getByRole("group", { name: "Similar notes" }).getByRole("button", { name: new RegExp(`Windmill ${s}`) })).toBeVisible();
  // right below "No notes with …", not at the foot of the column
  const message = (await page.locator(".notes-empty").boundingBox())!;
  const similar = (await page.getByRole("group", { name: "Similar notes" }).boundingBox())!;
  expect(similar.y - (message.y + message.height)).toBeLessThan(24);
});

test("on a phone a similar note can be tapped: the bottom bar does not cover it", async ({ page, request }) => {
  const s = stamp();
  const made = await request.post("/api/notes", { data: { title: `Harbour ${s}`, body: "boats" } });
  const { id } = (await made.json()) as { id: string };
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#/notes");
  await page.getByRole("textbox", { name: "Filter notes" }).fill(`harbuor ${s}`);
  await page.getByRole("group", { name: "Similar notes" }).getByRole("button", { name: new RegExp(`Harbour ${s}`) }).click({ timeout: 8000 });
  await expect(page).toHaveURL(new RegExp(id));
});

test("Ctrl+K: Commands… and the operators stay out of each other's way", async ({ page }) => {
  await page.goto("/#/today");
  await page.locator(".main").first().waitFor();
  const box = await menu(page);
  await box.fill("comm");
  await expect(page.getByRole("dialog", { name: "Command menu" }).getByRole("option").first()).toHaveText(/Commands…/);
  await expect(page.getByRole("group", { name: "Narrow the search" })).toHaveCount(0);
  await box.fill("tag:");
  await expect(page.getByRole("group", { name: "Narrow the search" })).toBeVisible();
  await expect(page.getByRole("option", { name: /Commands…/ })).toHaveCount(0);
  await box.fill("commands");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "Commands" })).toBeVisible();
});
