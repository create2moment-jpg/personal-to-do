import { expect, test, type Page } from "@playwright/test";

// B-180, step 1: a task can be with somebody
const openCapture = async (page: Page) => {
  await page.keyboard.press("c");
  return page.getByLabel("Capture text");
};

// the list shows the first 200; in the shared test workspace a new task is only there by "Newest"
const newestFirst = (page: Page) => page.getByRole("group", { name: "Sort" }).getByRole("button", { name: "Newest" }).click();

test("with somebody: asked in quick capture, shown on the card, set from the card, listed on the person", async ({ page, request }) => {
  const sam = await (await request.post("/api/people-overview", { data: { name: "Orla Quist" } })).json();
  await request.post("/api/people-overview", { data: { name: "Orla Berg" } });
  await page.goto("/#/backlog");
  await expect(page.getByRole("heading", { name: "Backlog" })).toBeVisible();
  await newestFirst(page);

  let box = await openCapture(page);
  await box.fill("Draft the harbour plan with:Orla");
  const asked = page.getByRole("group", { name: "Who is meant" });
  await expect(asked).toContainText("Which “Orla”?");
  await asked.getByRole("button", { name: "Orla Quist" }).click();
  await expect(box).toHaveValue("Draft the harbour plan with:Orla_Quist");
  await expect(page.getByRole("button", { name: "Remove “with:Orla_Quist”" })).toBeVisible();
  await box.press("Enter");
  await box.press("Enter"); // twice makes one
  await expect(page.getByRole("dialog", { name: "Quick capture" })).toHaveCount(0);
  const card = page.locator(".task-card", { hasText: "Draft the harbour plan" });
  await expect(card).toHaveCount(1);
  await expect(card.locator(".t-with")).toContainText("Orla Quist");

  // a name that nobody has: said, added when asked, nothing dropped
  box = await openCapture(page);
  await box.fill("Order gravel with:Pim");
  await expect(page.getByRole("group", { name: "Who is meant" })).toContainText("No “Pim” in People");
  await page.getByRole("button", { name: "Add Pim to People" }).click();
  await expect(page.getByRole("button", { name: "Remove “with:Pim”" })).toBeVisible();
  await page.getByRole("button", { name: "Remove “with:Pim”" }).click();
  await expect(box).toHaveValue("Order gravel");
  await box.press("Enter");
  const gravel = page.locator(".task-card", { hasText: "Order gravel" });
  await expect(gravel).toHaveCount(1);
  await expect(gravel.locator(".t-with")).toHaveCount(0);

  // from the card, by keyboard: the focus comes back to the button
  const button = gravel.getByRole("button", { name: "With… (Order gravel)" });
  await button.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "With somebody" });
  await dialog.getByLabel("Find a person").fill("Orla Q");
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(gravel.locator(".t-with")).toContainText("Orla Quist");

  const loose = await (await request.post("/api/tasks", { data: { title: "Sweep the yard alone" } })).json();
  await page.reload();
  await newestFirst(page);
  await expect(page.locator(".task-card", { hasText: "Sweep the yard alone" })).toBeVisible();
  await page.getByRole("button", { name: "With somebody" }).click();
  await expect(page.locator(".task-card", { hasText: "Sweep the yard alone" })).toHaveCount(0);
  await expect(gravel).toHaveCount(1);
  await expect(card).toHaveCount(1);
  await request.delete(`/api/tasks/${loose.id}`);

  await page.goto(`/#/people/${sam.id}`);
  const with_ = page.getByRole("region", { name: "With Orla" });
  await expect(with_).toContainText("Draft the harbour plan");
  await expect(with_).toContainText("Order gravel");
  await expect(with_.locator(".with-meta").first()).toHaveText(/^since [^·]+ · changed [^·]+$/);
  await with_.getByRole("button", { name: "Order gravel" }).click();
  const sheet = page.getByRole("dialog", { name: "Task details" });
  await expect(sheet.getByLabel("With")).toHaveValue(sam.id);
  await sheet.getByLabel("With").selectOption("");
  await expect(sheet.getByText("Since", { exact: false })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(with_).not.toContainText("Order gravel");
});
