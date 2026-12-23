import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const PASSWORD = "office secret 42"; // the same as the other lock specs: one data folder
const COMMAND = "ssh {{user}}@{{host}} -p {{port=22}} # {{env:dev|prod}} {{password}}";

test.use({ permissions: ["clipboard-read", "clipboard-write"] });

const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());
const stored = (page: Page) => page.evaluate(() => Object.values(localStorage).join("\n"));
const makeNote = async (request: APIRequestContext, title: string, body: string) =>
  (await (await request.post("/api/notes", { data: { title, body } })).json()) as { id: string };

test("fill in: from the code block, secrets hidden and forgotten, the rest remembered", async ({ page, request }) => {
  const note = await makeNote(request, `Servers ${Date.now()}`, "```bash\n" + COMMAND + "\n```");
  await page.goto(`/#/notes/${note.id}`);
  await page.getByRole("button", { name: "Fill in" }).click();
  const dialog = page.getByRole("dialog", { name: "Fill in" });
  await expect(dialog.getByLabel("port")).toHaveValue("22");
  await dialog.getByLabel("user").fill("ann");
  await dialog.getByLabel("host").fill("box.test");
  await dialog.getByLabel("env").selectOption("prod");
  await dialog.getByLabel("password").fill("hunter2-$&");
  await expect(dialog.getByLabel("password")).toHaveAttribute("type", "password");
  await expect(dialog.getByLabel("Preview")).toHaveText("ssh ann@box.test -p 22 # prod ••••••");
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await dialog.getByLabel("host").press("Enter");
  await expect(dialog).toBeHidden();
  expect(await clipboard(page)).toBe("ssh ann@box.test -p 22 # prod hunter2-$&");

  await page.getByRole("button", { name: "Fill in" }).click();
  await expect(dialog.getByLabel("user")).toHaveValue("ann");
  await expect(dialog.getByLabel("env")).toHaveValue("prod");
  await expect(dialog.getByLabel("password")).toHaveValue("");
  expect(await stored(page)).not.toContain("hunter2");

  await dialog.getByLabel("user").fill("ann\nrm -r x");
  await expect(dialog.getByRole("alert")).toContainText("line end");
});

test("Ctrl+K Commands: finds code blocks of unlocked notes; Enter opens, Enter copies; locked never listed or remembered", async ({ page, request }) => {
  const mark = `quokka${Date.now()}`;
  await makeNote(request, `${mark} open`, "```\ncurl https://{{site}}/health\n```");
  const locked = await makeNote(request, `${mark} hidden`, "```\nmysql -h {{dbhost}}\n```");
  await page.goto(`/#/notes/${locked.id}`);
  await page.getByRole("button", { name: "Lock", exact: true }).click();
  const lockDialog = page.getByRole("dialog");
  await expect(lockDialog).toBeVisible();
  if (await lockDialog.getByLabel("New password").isVisible()) {
    await lockDialog.getByLabel("New password").fill(PASSWORD);
    await lockDialog.getByLabel("Repeat password").fill(PASSWORD);
    await lockDialog.getByRole("button", { name: "Set password" }).click();
    await lockDialog.getByRole("button", { name: "I have saved it" }).click();
  } else {
    await lockDialog.getByLabel("Password").fill(PASSWORD);
    await lockDialog.getByRole("button", { name: "Unlock" }).click();
  }
  await expect(page.getByText("Note locked")).toBeVisible();

  // open and unlocked: Fill in works, but nothing is kept
  await page.getByRole("button", { name: "Fill in" }).click();
  const dialog = page.getByRole("dialog", { name: "Fill in" });
  await dialog.getByLabel("dbhost").fill("db.secret.test");
  await dialog.getByLabel("dbhost").press("Enter");
  expect(await clipboard(page)).toBe("mysql -h db.secret.test");
  expect(await stored(page)).not.toContain("db.secret.test");

  await page.keyboard.press("Control+k");
  await page.keyboard.type("commands");
  await expect(page.locator('[cmdk-item][aria-selected="true"]')).toContainText("Commands…");
  await page.keyboard.press("Enter");
  const list = page.getByRole("dialog", { name: "Commands" });
  await expect(list.getByRole("option").first()).toBeVisible();
  await page.keyboard.type(mark);
  await expect(list.getByRole("option")).toHaveCount(1);
  await expect(list.getByRole("option")).toContainText("open");
  await page.keyboard.press("Enter");
  await expect(dialog.getByLabel("site")).toBeFocused();
  await page.keyboard.type("example.test");
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  expect(await clipboard(page)).toBe("curl https://example.test/health");
  await request.post("/api/lock/lock"); // other specs start locked
});

test("a prompt uses the same form; a hidden value stays out of its history", async ({ page, request }) => {
  const books = (await (await request.get("/api/books")).json()) as { id: string }[];
  const book = books[0]?.id ?? ((await (await request.post("/api/books", { data: { title: "Prompts" } })).json()) as { id: string }).id;
  const node = (await (await request.post("/api/book-nodes", { data: { book_id: book, kind: "page", title: `Deploy ${Date.now()}`, body: "Deploy {{service=web}} with {{token}}" } })).json()) as { id: string };
  await page.goto(`/#/book/${node.id}`);
  await page.getByRole("button", { name: /Copy/ }).first().click();
  const dialog = page.getByRole("dialog", { name: "Fill in" });
  await dialog.getByLabel("token").fill("tok-987");
  await dialog.getByLabel("token").press("Enter");
  await expect(dialog).toBeHidden();
  expect(await clipboard(page)).toBe("Deploy web with tok-987");
  await expect.poll(async () => JSON.stringify(await (await request.get(`/api/book-nodes/${node.id}/versions`)).json())).toContain("Deploy web with {{token}}");
  expect(JSON.stringify(await (await request.get(`/api/book-nodes/${node.id}/versions`)).json())).not.toContain("tok-987");
});

test("scratchpad: Fill in for the paragraph at the cursor or the selection; the pad stays as typed", async ({ page, request }) => {
  const pad = "notes\n\nssh {{user}}@{{box}}\n  -i {{key}}\n\nping {{target}}";
  await page.goto("/#/scratch");
  const text = page.getByRole("textbox", { name: /Scratchpad text/ });
  await text.fill(pad);
  await text.press("ControlOrMeta+Home");
  const button = page.getByRole("button", { name: "Fill in" });
  await expect(button).toHaveCount(0);
  await text.press("ArrowDown");
  await text.press("ArrowDown");
  await button.click();
  const dialog = page.getByRole("dialog", { name: "Fill in" });
  await expect(dialog.getByLabel("target")).toHaveCount(0);
  await dialog.getByLabel("user").fill("ann");
  await dialog.getByLabel("box").fill("b1");
  await dialog.getByLabel("key").fill("k-secret");
  await dialog.getByLabel("box").press("Enter");
  await expect(dialog).toBeHidden();
  expect(await clipboard(page)).toBe("ssh ann@b1\n  -i k-secret");
  await expect(text).toHaveValue(pad);
  expect(await stored(page)).not.toContain("k-secret");
  expect(JSON.stringify(await (await request.get("/api/snippets")).json())).not.toContain("ping {{target}}");

  await text.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(el.value.indexOf("ping"), el.value.length));
  await button.click();
  await dialog.getByLabel("target").fill("t.test");
  await dialog.getByLabel("target").press("Enter");
  await expect(dialog).toBeHidden(); // the key does nothing while a dialog is still closing
  expect(await clipboard(page)).toBe("ping t.test");

  // in the panel over another page: Esc closes the form only
  await page.goto("/#/today");
  await expect(text).toHaveCount(0); // the Scratchpad page is gone: only now the key opens the panel
  await page.keyboard.press("Alt+KeyP");
  await text.press("ControlOrMeta+End");
  await button.click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(text).toBeVisible();
});
