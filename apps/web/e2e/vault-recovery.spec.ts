import { expect, type Page, test } from "@playwright/test";
import { create, lockNow, SLOW, startVaultServer, unlock, type VaultServer, VAULT_PORT } from "./vaultServer";

// The way back into the vault (docs/specs/vault.md, section 14), from the set-up to a new passphrase. No mail is sent: the draft for the
// owner's mail program is caught in the page. Everything typed is made up.
const EMAIL = "sam.made.up@mail.example";
const QUESTIONS = ["What did the old boat smell of?", "Which sentence helped me in May?", "What did I never tell the baker?"];
const ANSWERS = ["Of tar and wet oranges", "One more lamp, then sleep", "That his rolls were too salty"];

test.describe.configure({ mode: "serial", timeout: 300_000 });

let v: VaultServer;
let page: Page;
let words = "";
let code = "";
const errors: string[] = [];

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  v = await startVaultServer(browser, VAULT_PORT + 5);
  page = v.page;
  page.setDefaultTimeout(30_000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => errors.push(m.text()));
  const catchMail = () => {
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.href.startsWith("mailto:")) (window as unknown as { mail: string }).mail = this.href;
      else click.call(this);
    };
  };
  await page.addInitScript(catchMail);
  await page.evaluate(catchMail); // going to #/vault does not load the page again
  words = await create(page);
});
test.afterAll(() => v?.stop());

const section = () => page.getByRole("region", { name: "Way back in" });
const button = (name: string) => page.getByRole("button", { name, exact: true });
const answersHere = async (list: string[]) => {
  for (const [i, q] of QUESTIONS.entries()) await page.getByLabel(q).fill(list[i]!);
};
const shownCode = async () => (await page.getByRole("group", { name: "Your recovery code" }).textContent())!;
/** Neither the address, nor browser storage, nor anything said on the console. */
async function nothingLeft(...secrets: string[]) {
  const kept = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, location.href, history.state, document.title]));
  for (const s of secrets) {
    expect(kept.includes(s)).toBe(false);
    expect(errors.join("\n").includes(s)).toBe(false);
  }
}

test("set up: what it cannot do, the rules while typing, the code in a mail of one's own, and it counts after a try", async () => {
  await lockNow(page).click();
  await expect(button("Open the vault")).toBeVisible();
  await expect(button("Forgot your passphrase?")).toHaveCount(0); // nothing is promised before it is set up
  await unlock(page, words);

  await button("Set up a way back in").click();
  await expect(section()).toContainText("Whoever can read your mailbox, has a copy of these files and knows or guesses the answers can open the vault.");
  await expect(section()).toContainText("nobody can open it");
  await button("Go on").click();

  await expect(section()).toContainText("Your questions can be read without the passphrase");
  for (const [i, q] of QUESTIONS.entries()) {
    await page.getByLabel(`Question ${i + 1}`).fill(q);
    await page.getByLabel(`Answer ${i + 1}`, { exact: true }).fill(ANSWERS[i]!);
  }
  await page.getByLabel("Answer 1", { exact: true }).fill("1987");
  await expect(section()).toContainText("Only a number");
  await page.getByLabel("Answer 1", { exact: true }).fill("old boat");
  await expect(section()).toContainText("This is in one of the questions");
  await expect(button("Go on")).toBeDisabled();
  await page.getByLabel("Answer 1", { exact: true }).fill(ANSWERS[0]!);
  await button("Go on").click();

  await page.getByLabel("Your e-mail address").fill(EMAIL);
  await page.getByLabel("The passphrase of now").fill("not the right one at all");
  await button("Make the code").click();
  await expect(page.getByRole("alert")).toBeVisible(SLOW);
  await page.getByLabel("The passphrase of now").fill(words);
  await button("Make the code").click();
  await expect(page.getByRole("group", { name: "Your recovery code" })).toBeVisible(SLOW);
  // the code is typed back from paper: nothing may stand beside its parts that looks like one more character
  const beside = await page.getByRole("group", { name: "Your recovery code" }).locator(".vt-word").evaluateAll((parts) => parts.map((el) => getComputedStyle(el, "::before").content));
  expect(beside.length).toBeGreaterThan(1);
  expect(beside.every((c) => c === "none")).toBe(true);
  code = await shownCode();
  expect(code).toMatch(/^([0-9A-Z]{5}-){5}[0-9A-Z]{5}$/);

  await button("Open my mail program").click();
  const mail = new URL(await page.evaluate(() => (window as unknown as { mail: string }).mail));
  expect(mail.pathname).toBe(EMAIL);
  const body = mail.searchParams.get("body")!;
  expect(body).toContain(code);
  for (const s of [...QUESTIONS, ...ANSWERS, words]) expect(body.includes(s)).toBe(false);
  await button("Copy").click();
  await expect(page.getByText(/Recovery code/).last()).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(code);

  await button("I have it: try it out").click();
  await expect(page.getByText(code)).toHaveCount(0); // from the message, not from this page
  await page.getByLabel("The code", { exact: true }).fill(`${code.slice(0, -1)}${code.endsWith("7") ? "8" : "7"}`);
  await answersHere([ANSWERS[0]!, "something else entirely", ANSWERS[2]!]);
  await button("Turn it on").click();
  await expect(page.getByRole("alert")).toContainText("Answer 2 is not the one you wrote before");
  await answersHere(["of TAR and wet oranges.", ANSWERS[1]!, ANSWERS[2]!]);
  await button("Turn it on").click();
  await expect(page.getByRole("alert")).toContainText("typing error", SLOW);
  await page.getByLabel("The code", { exact: true }).fill(code.toLowerCase().replaceAll("-", " "));
  await button("Turn it on").click();
  await expect(section()).toContainText("The way back in is on.", SLOW);
  await nothingLeft(code, EMAIL, ...ANSWERS, words);
});

test("forgot the passphrase: a wrong code and a wrong answer look the same; then a new passphrase and a new code", async () => {
  await lockNow(page).click();
  await button("Forgot your passphrase?").click();
  await expect(page.locator(".main")).not.toContainText(EMAIL);
  const field = page.getByLabel("The code", { exact: true });
  const next = page.getByRole("group", { name: "The new passphrase: six random words" });
  await expect.poll(async () => (await next.textContent())!.split("-").length).toBe(6);
  const fresh = (await next.textContent())!;
  const go = button("Set the new passphrase");
  await expect(go).toBeDisabled();

  await field.fill("AAAAA-AAAAA"); // no code at all: said at once
  await answersHere(ANSWERS);
  await go.click();
  await expect(page.getByRole("alert")).toContainText("typing error", SLOW);

  await field.fill(code);
  await answersHere([ANSWERS[0]!, ANSWERS[1]!, "that it was too sweet"]);
  await go.click();
  await expect(page.getByRole("alert")).toContainText("the code and the answers together", { ...SLOW, ignoreCase: true });
  await expect(page.getByRole("alert")).not.toContainText(/answer 3|third/i);
  await expect(next).toHaveText(fresh); // nothing typed or chosen is lost

  // the waiting time, as the server tells it
  await page.route("**/recovery/reset", (r) => r.fulfill({ status: 429, json: { error: "TooManyAttemptsError", detail: "wait", retry_after: 3 } }), { times: 1 });
  await go.click();
  await expect(page.getByRole("alert").last()).toContainText(/You can try again in \d s/);
  await expect(page.getByRole("button", { name: /^Wait \d s$/ })).toBeDisabled();

  await answersHere(ANSWERS);
  await expect(go).toBeEnabled();
  await go.click();
  await expect(page.getByRole("heading", { name: "The new passphrase is valid" })).toBeVisible(SLOW);
  const second = await shownCode();
  expect(second === code).toBe(false);
  await page.getByLabel(/^Type the new code/).fill(second);
  await button("Use the new code from now on").click();
  await expect(page.getByText("The new passphrase is valid now.")).toBeVisible(SLOW);
  await nothingLeft(code, second, EMAIL, ...ANSWERS, fresh);
  code = second;
  words = fresh;
  await lockNow(page).click();
  await unlock(page, words);
});

test("turn off: asks for the passphrase and says what the old code still opens", async () => {
  await button("Vault settings").click();
  await expect(section()).toContainText(EMAIL);
  await section().getByRole("button", { name: "Turn off…" }).click();
  await page.getByLabel("The passphrase of now").fill(words);
  await button("Turn it off").click();
  await expect(section()).toContainText("The way back in is off.", SLOW);
  await expect(section()).toContainText("it still opens the vault as it is now, because the passphrase stayed the same");
  await expect(button("Choose a new passphrase…")).toBeVisible();
  await lockNow(page).click();
  await expect(button("Forgot your passphrase?")).toHaveCount(0);
  await page.getByText("I do not know the passphrase").click();
  await expect(page.getByText("There is no reset on this computer.")).toBeVisible();
});
