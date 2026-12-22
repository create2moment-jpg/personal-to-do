import { expect, test } from "@playwright/test";

test("notes: add tags, browse by tag (nested too), star notes to the top", async ({ page, request }) => {
  const s = Date.now().toString(36);
  const a = await (await request.post("/api/notes", { data: { title: `Roadmap ${s}`, tags: [`prj${s}`] } })).json();
  await request.post("/api/notes", { data: { title: `Sync notes ${s}`, tags: [`prj${s}/sync`] } });
  await request.post("/api/notes", { data: { title: `Groceries ${s}`, tags: [`home${s}`] } });

  await page.goto(`/#/notes/${a.id}`);
  await expect(page.locator(".doc-title")).toHaveValue(`Roadmap ${s}`);

  // add a tag in the note
  await page.getByRole("button", { name: "Add tag" }).click();
  await page.getByRole("textbox", { name: "New tag" }).fill("#Q3 Plan");
  await page.keyboard.press("Enter");
  await expect(page.locator(".note-tag", { hasText: "#q3-plan" })).toBeVisible();
  await expect.poll(async () => (await (await request.get(`/api/notes/${a.id}`)).json()).tags).toEqual([`prj${s}`, "q3-plan"]);

  // tag browser: the parent tag counts its nested tag too and filters to both notes
  await page.getByRole("button", { name: /^Tags/ }).click(); // the tag area starts folded
  const browser = page.getByRole("group", { name: "Filter by tag" });
  const parent = browser.getByRole("button", { name: new RegExp(`^prj${s}\\s*2$`) });
  await expect(parent).toBeVisible();
  await parent.click();
  const list = page.locator(".notes-items");
  await expect(list.locator(".note-item")).toHaveCount(2);
  await expect(list).toContainText(`Sync notes ${s}`);
  await expect(list).not.toContainText(`Groceries ${s}`);
  await parent.click(); // off again

  // clicking a tag chip in a note filters the list
  await page.locator(".note-tag", { hasText: "#q3-plan" }).getByRole("button", { name: "#q3-plan" }).click();
  await expect(list.locator(".note-item")).toHaveCount(1);

  // remove a tag
  await page.getByRole("button", { name: "Remove tag q3-plan" }).click();
  await expect.poll(async () => (await (await request.get(`/api/notes/${a.id}`)).json()).tags).toEqual([`prj${s}`]);

  // star: shows under Starred and first in the list; the version does not change
  const version = (await (await request.get(`/api/notes/${a.id}`)).json()).version;
  await page.getByRole("button", { name: "Star note" }).click();
  await expect(page.getByRole("button", { name: "Unstar note" })).toBeVisible();
  await page.getByRole("group", { name: "Filter by kind" }).getByRole("button", { name: "All" }).click();
  await expect(list.locator(".note-item").first()).toContainText(`Roadmap ${s}`);
  await expect(list.locator(".note-item").first().getByLabel("Starred")).toBeVisible();
  await page.getByRole("group", { name: "Filter by kind" }).getByRole("button", { name: "Starred" }).click();
  await expect(list).toContainText(`Roadmap ${s}`);
  expect((await (await request.get(`/api/notes/${a.id}`)).json()).version).toBe(version);
  await page.getByRole("button", { name: "Unstar note" }).click();
  await expect(list).not.toContainText(`Roadmap ${s}`);
});
