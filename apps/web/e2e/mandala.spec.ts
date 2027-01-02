import { type APIRequestContext, expect, type Page, test } from "@playwright/test";

interface Chart {
  id: string;
  topic: string;
  cells: Record<string, { text: string; task_id: string | null }>;
}
const charts = async (request: APIRequestContext) => (await (await request.get("/api/mandalas")).json()) as Chart[];
const clear = async (request: APIRequestContext) => {
  for (const m of await charts(request)) await request.delete(`/api/mandalas/${m.id}`);
};
const make = async (request: APIRequestContext, cells: Record<string, string>) => {
  const m = (await (await request.post("/api/mandalas", { data: { topic: cells["0"] } })).json()) as Chart;
  for (const [place, text] of Object.entries(cells)) await request.put(`/api/mandalas/${m.id}/cells/${place}`, { data: { text } });
  return m.id;
};
const cell = (page: Page, name: string) => page.getByRole("textbox", { name, exact: true });

test.beforeEach(async ({ page, request }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await clear(request);
});
test.afterAll(async ({ request }) => clear(request));

test("a part written beside the topic stands in the middle of its own box at once, and the other way round", async ({ page, request }) => {
  await page.goto("/#/mandala");
  await cell(page, "Topic").fill("Radar model is unstable");
  await page.getByRole("button", { name: "Split it up" }).click();
  await expect(cell(page, "Part 1")).toBeFocused();
  await page.getByRole("button", { name: "Whole chart" }).click();
  await expect(cell(page, "Part 1")).toBeFocused();
  await page.keyboard.type("Data");
  await expect(cell(page, "Part 1, in its own box")).toHaveValue("Data");
  await page.keyboard.press("Enter");
  await expect(cell(page, "Part 2")).toBeFocused();
  await cell(page, "Part 8, in its own box").fill("Team");
  await expect(cell(page, "Part 8")).toHaveValue("Team");
  await page.keyboard.press("Enter");
  await expect(cell(page, "Part 8, step 1")).toBeFocused();
  await page.keyboard.type("Who knows this?");
  await cell(page, "Part 1").focus();
  await cell(page, "Part 1").press("End");
  await page.keyboard.type(" quality");
  await expect(cell(page, "Part 1, in its own box")).toHaveValue("Data quality");
  await expect.poll(async () => (await charts(request))[0]!.cells).toMatchObject({ "0": { text: "Radar model is unstable" }, "1": { text: "Data quality" }, "8": { text: "Team" }, "8.1": { text: "Who knows this?" } });
  await page.reload();
  await expect(cell(page, "Part 1, in its own box")).toHaveValue("Data quality");
  await page.getByRole("button", { name: "All charts" }).click();
  await expect(page.getByText("2 of 8 parts, 1 step")).toBeVisible();
});

test("several mandalas: tabs over the chart, a new one starts with its topic", async ({ page, request }) => {
  await make(request, { "0": "First topic", "1": "Here" });
  const second = await make(request, { "0": "Second topic" });
  await page.goto(`/#/mandala/${second}`);
  const tabs = page.getByRole("navigation", { name: "Your mandalas" });
  await expect(tabs.getByRole("button")).toHaveText(["First topic", "Second topic"]);
  await tabs.getByRole("button", { name: "First topic" }).click();
  await expect(cell(page, "Part 1")).toHaveValue("Here");
  await page.getByRole("button", { name: "New mandala" }).click();
  await expect(cell(page, "Topic")).toBeFocused();
  await page.keyboard.type("Third topic");
  await expect(cell(page, "Part 1")).toHaveValue("");
  await page.keyboard.press("Enter");
  await expect(tabs.getByRole("button")).toHaveText(["First topic", "Second topic", "Third topic"]);
  await expect.poll(async () => (await charts(request)).map((m) => m.topic).sort()).toEqual(["First topic", "Second topic", "Third topic"]);
});

test("one box large, arrows, and back", async ({ page, request }) => {
  const id = await make(request, { "0": "Topic", "5": "Model", "5.4": "Layers" });
  await page.goto(`/#/mandala/${id}%2Fall`);
  await cell(page, "Part 5").focus();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowRight"); // over the edge of the box
  await expect(cell(page, "Part 5, step 4")).toBeFocused();
  await cell(page, "Part 5").hover();
  await page.getByRole("button", { name: "Open part 5 large" }).first().click();
  await expect(page.locator(".man-box")).toHaveCount(1);
  await expect(cell(page, "Part 5, step 4")).toHaveValue("Layers");
  await cell(page, "Part 5, in its own box").fill("The model");
  await page.keyboard.press("Escape"); // one up: the topic and its parts
  await expect(cell(page, "Part 5")).toHaveValue("The model");
  await page.getByRole("button", { name: "Whole chart" }).click();
  await expect(page.locator(".man-box")).toHaveCount(9);
  await page.goBack();
  await expect(page.locator(".man-box")).toHaveCount(1);
  await page.getByRole("button", { name: "Open part 5 large" }).click();
  await page.reload(); // the address names the box
  await expect(page.locator(".man-box")).toHaveCount(1);
  await expect(cell(page, "Part 5, step 1")).toBeFocused();
});

test("steps are ticked, the colour rises, and the next one is offered", async ({ page, request }) => {
  const id = await make(request, { "0": "Topic", "1": "Data", "1.1": "Ask for it", "1.2": "Read it", "4": "Team", "4.1": "Meet" });
  await page.goto(`/#/mandala/${id}`);
  await expect(page.locator(".man-box")).toHaveCount(1);
  const side = page.getByRole("complementary", { name: "How far it is" });
  await expect(side).toContainText("0 done");
  await expect(side).toContainText("3 of 64 steps written, 2 of 8 parts named");
  await side.getByRole("button", { name: "Begin with Ask for it" }).click();
  await expect(cell(page, "Part 1, step 1")).toBeFocused();
  await page.getByRole("checkbox", { name: "Done: Part 1, step 1" }).click();
  await expect(page.getByRole("checkbox", { name: "Done: Part 1, step 1" })).toBeChecked();
  await expect(side).toContainText("1 done");
  await expect(side.getByRole("button", { name: "Keep going Read it" })).toBeVisible();
  await expect(page.locator(".man-cell.centre")).toHaveAttribute("style", /--fill: ?0\.5/);
  await page.reload();
  await expect(page.getByRole("checkbox", { name: "Done: Part 1, step 1" })).toBeChecked();
  await side.getByRole("button", { name: "The topic and its parts" }).click();
  await expect(page.getByRole("button", { name: "Open part 1 large" })).toHaveText("1/2");
  await page.getByRole("button", { name: "Open part 1 large" }).click();
  await page.getByRole("checkbox", { name: "Done: Part 1, step 1" }).click();
  await expect(side).toContainText("0 done");
});

test("Enter goes from the last part into the first box, and on to the next", async ({ page, request }) => {
  const id = await make(request, { "0": "Topic", "8": "Last" });
  await page.goto(`/#/mandala/${id}`);
  await cell(page, "Part 8").press("Enter");
  await expect(cell(page, "Part 1, step 1")).toBeFocused();
  await cell(page, "Part 1, step 8").fill("The end of it");
  await page.keyboard.press("Enter");
  await expect(cell(page, "Part 2, step 1")).toBeFocused();
  await expect.poll(async () => (await charts(request))[0]!.cells["1.8"]?.text).toBe("The end of it");
});

test("a step becomes a task, and both are ticked together", async ({ page, request }) => {
  const id = await make(request, { "0": "Topic", "2": "People", "2.3": "Ask the radar team" });
  await page.goto(`/#/mandala/${id}%2F2`);
  await cell(page, "Part 2, step 3").hover();
  await page.getByRole("button", { name: "Make a task of Part 2, step 3" }).click();
  await expect(page.getByText("Added to the backlog")).toBeVisible();
  const open = page.getByRole("button", { name: "Open the task of Part 2, step 3" });
  await expect(open).toBeVisible();
  const made = (await charts(request))[0]!.cells["2.3"]!.task_id!;
  const task = async () => (await (await request.get(`/api/tasks/${made}`)).json()) as { title: string; description: string; status: string };
  expect(await task()).toMatchObject({ title: "Ask the radar team", description: "From the mandala chart: Topic › People" });
  await open.click();
  await expect(page.getByRole("dialog").getByText("From the mandala chart")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("checkbox", { name: "Done: Part 2, step 3" }).click();
  await expect.poll(async () => (await task()).status).toBe("done");
  await request.post(`/api/tasks/${made}/move`, { data: { status: "planned" } });
  await page.reload();
  await expect(page.getByRole("checkbox", { name: "Done: Part 2, step 3" })).not.toBeChecked();
  await request.delete(`/api/tasks/${made}`);
  await page.reload();
  await expect(cell(page, "Part 2, step 3")).toHaveValue("Ask the radar team");
  await cell(page, "Part 2, step 3").hover();
  await expect(page.getByRole("button", { name: "Make a task of Part 2, step 3" })).toBeVisible();
});

test("a pasted list fills the empty cells, with undo; a removed chart comes back", async ({ page, request }) => {
  const id = await make(request, { "0": "Topic", "2": "Mine" });
  await page.goto(`/#/mandala/${id}%2Fall`);
  const paste = (name: string, text: string) =>
    cell(page, name).evaluate((el, t) => {
      const d = new DataTransfer();
      d.setData("text/plain", t);
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: d, bubbles: true, cancelable: true }));
    }, text);
  await paste("Part 1", "- Data\n- Model\n- Time");
  await expect(cell(page, "Part 1, in its own box")).toHaveValue("Data");
  await expect(cell(page, "Part 2")).toHaveValue("Mine");
  await expect(cell(page, "Part 4, in its own box")).toHaveValue("Time");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(cell(page, "Part 1")).toHaveValue("");
  await expect(cell(page, "Part 2")).toHaveValue("Mine");
  await expect.poll(async () => (await charts(request))[0]!.cells["4"]?.text ?? "").toBe("");
  await page.getByRole("button", { name: "Remove this chart" }).click();
  await expect(page.getByText("No charts yet")).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).first().click();
  await expect(page.getByRole("button", { name: /^Topic/ })).toBeVisible();
});

test("a space between two words stays while the next word is typed", async ({ page, request }) => {
  const id = await make(request, { "0": "Topic", "1": "foo bar" });
  await page.goto(`/#/mandala/${id}%2Fall`);
  await cell(page, "Part 1").focus();
  await cell(page, "Part 1").evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(3, 3));
  const saved = page.waitForResponse((r) => r.request().method() === "PUT");
  await page.keyboard.type(" ");
  await saved;
  await page.waitForTimeout(300);
  await page.keyboard.type("new");
  await expect(cell(page, "Part 1, in its own box")).toHaveValue("foo new bar");
});

test("the caret stays where it is when the text changes elsewhere", async ({ page, request }) => {
  const id = await make(request, { "0": "Topic", "1": "one two" });
  await page.goto(`/#/mandala/${id}%2Fall`);
  for (const name of ["Part 1", "Part 1, in its own box"]) {
    await request.put(`/api/mandalas/${id}/cells/1`, { data: { text: "one two" } });
    await page.reload();
    await cell(page, name).focus();
    await cell(page, name).evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(3, 3));
    await request.put(`/api/mandalas/${id}/cells/1`, { data: { text: "one two three" } });
    await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
    await expect(cell(page, name)).toHaveValue("one two three");
    await page.keyboard.type("!");
    await expect(cell(page, name)).toHaveValue("one! two three");
    await expect.poll(async () => (await charts(request))[0]!.cells["1"]!.text).toBe("one! two three");
  }
});

test("two windows: a change in one is not lost in the other", async ({ page, context, request }) => {
  const id = await make(request, { "0": "Topic" });
  const other = await context.newPage();
  for (const p of [page, other]) await p.goto(`/#/mandala/${id}%2Fall`);
  await cell(page, "Part 1").fill("From here");
  await cell(other, "Part 2").fill("From there");
  await cell(page, "Topic").focus();
  await cell(other, "Topic").focus();
  await expect.poll(async () => (await charts(request))[0]!.cells).toMatchObject({ "1": { text: "From here" }, "2": { text: "From there" } });
});
