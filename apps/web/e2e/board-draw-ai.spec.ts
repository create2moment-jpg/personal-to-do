import { expect, type Page, test, type APIRequestContext } from "@playwright/test";

/** Smart drawing with the local model (scripts/fake_llm.py): it writes only the text of the Draw panel. */
const panel = (page: Page) => page.getByRole("complementary", { name: "Draw" });
const say = (page: Page) => page.getByLabel("Say what to draw");
const source = (page: Page) => page.getByLabel("What to draw", { exact: true });
const load = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/boards/${id}`)).json()) as { items: { kind: string; text: string }[] }).items;

async function useModel(request: APIRequestContext, enabled: boolean) {
  const port = process.env.PPOS_E2E_LLM_PORT ?? "11999";
  const { config } = (await (await request.get("/api/ai/config")).json()) as { config: object };
  const r = await request.put("/api/ai/config", { data: { ...config, enabled, preset: "custom", base_url: `http://127.0.0.1:${port}/v1`, model: "" } });
  expect(r.ok(), await r.text()).toBeTruthy();
}

async function open(page: Page, request: APIRequestContext, title: string) {
  const id = ((await (await request.post("/api/boards", { data: { title } })).json()) as { id: string }).id;
  await page.addInitScript(() => localStorage.setItem("ppos-board-smart", "1"));
  await page.goto(`/#/boards/${id}`);
  await page.getByRole("button", { name: "Draw", exact: true }).click();
  return id;
}

// the other files on this server need the model as it was before
let before: object | null = null;
test.beforeAll(async ({ request }) => void (before = ((await (await request.get("/api/ai/config")).json()) as { config: object }).config));
test.afterAll(async ({ request }) => {
  const r = await request.put("/api/ai/config", { data: before });
  expect(r.ok(), await r.text()).toBeTruthy();
});

test("a wish becomes text and a preview; a wish on a drawing shows what changes", async ({ page, request }) => {
  await useModel(request, true);
  const id = await open(page, request, "Wishes");
  await say(page).fill("a release");
  await say(page).press("Enter");
  await expect(source(page)).toHaveValue("Start -> Check?\nCheck? -> a release: yes\nCheck? -> Stop: no");
  await expect(page.locator(".b-draw-ghost-box")).toHaveCount(4);
  expect(await load(request, id)).toHaveLength(0);
  await panel(page).getByRole("button", { name: "Place" }).click();
  await expect.poll(async () => (await load(request, id)).length).toBe(7);

  await page.locator(".b-item", { hasText: "Start" }).click();
  await page.getByRole("button", { name: "Edit drawing" }).click();
  await say(page).fill("add Review before Stop");
  await panel(page).getByRole("button", { name: "Write it" }).click();
  await expect(source(page)).toHaveValue(/Check\? -> Review: no\nReview -> Stop/);
  await expect(page.locator(".b-draw-ghost-box.new")).toHaveText("Review");
  await panel(page).getByRole("button", { name: "Back to my text" }).click();
  await expect(page.locator(".b-draw-ghost-box.new")).toHaveCount(0);

  await panel(page).getByRole("button", { name: "Suggest improvements" }).click();
  const proposals = panel(page).getByRole("list", { name: "Proposals" }).getByRole("button");
  await expect(proposals).toHaveText(["Add a review step", "Run it to the right"]); // the unreadable one is left out
  await proposals.first().click();
  await expect(source(page)).toHaveValue(/Done -> Review$/);
  expect((await load(request, id)).map((i) => i.text)).not.toContain("Review");
});

test("a bad answer is asked again, never replaces the text, and can be stopped", async ({ page, request }) => {
  await useModel(request, true);
  await open(page, request, "Bad answers");
  await source(page).fill("Mine -> Kept");
  let asked = 0;
  page.on("request", (r) => void (r.url().endsWith("/diagram/draft") && asked++));
  await say(page).fill("please stumble once");
  await say(page).press("Enter");
  await expect(source(page)).toHaveValue(/please stumble once: yes/);
  expect(asked).toBe(2);
  await panel(page).getByRole("button", { name: "Back to my text" }).click();

  await say(page).fill("nonsense");
  await say(page).press("Enter");
  await expect(panel(page).getByText("could not be used")).toBeVisible();
  await expect(source(page)).toHaveValue("Mine -> Kept");

  await say(page).fill("slowly");
  await say(page).press("Enter");
  await panel(page).getByRole("button", { name: "Stop", exact: true }).click();
  await page.waitForTimeout(3600);
  await expect(source(page)).toHaveValue("Mine -> Kept");
});

test("without a model there is no line to say it in, and the rest works", async ({ page, request }) => {
  await useModel(request, false);
  await open(page, request, "No model");
  await source(page).fill("A -> B");
  await expect(page.locator(".b-draw-ghost-box")).toHaveCount(2);
  await expect(say(page)).toHaveCount(0);
});
