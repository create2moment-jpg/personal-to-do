import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { create, lockNow, SLOW, startVaultServer, unlock, type VaultServer } from "./vaultServer";

// The vault's copy in a private Git repository, between two computers (two servers) and a real repository in a folder. Everything typed is made up.
test.describe.configure({ mode: "serial", timeout: 300_000 });

const PORT = Number(process.env.PPOS_E2E_VAULT_PORT ?? 8794) + 2;
let one: VaultServer;
let two: VaultServer;
let place = "";
let repo = "";
let words = "";

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);
  place = mkdtempSync(join(tmpdir(), "ppos-vault-sync-"));
  repo = join(place, "made-up-place.git");
  execFileSync("git", ["init", "--quiet", "--bare", repo]);
  one = await startVaultServer(browser, PORT);
  two = await startVaultServer(browser, PORT + 1);
});
test.afterAll(async () => {
  await one?.stop();
  await two?.stop();
  if (place) rmSync(place, { recursive: true, force: true });
});

const settings = (page: Page) => page.getByRole("button", { name: "Vault settings" }).click();
const upToDate = (page: Page) => expect(page.getByText("Up to date", { exact: true })).toBeVisible(SLOW);
const syncNow = (page: Page) => page.getByRole("button", { name: "Sync now" }).click();
/** "Sync now", and wait until that very sync is through: "Up to date" may still be on the screen from the one before. */
async function syncedNow(page: Page) {
  const from = Date.now();
  const through = page.waitForResponse(async (r) => {
    if (!r.url().includes("/api/secrets-vault/") || !r.ok()) return false;
    const last = ((await r.json().catch(() => null)) as { sync?: { last_ok?: string | null } } | null)?.sync?.last_ok;
    return !!last && Date.parse(last) >= from;
  }, SLOW);
  await syncNow(page);
  await through;
  await upToDate(page);
}
async function rename(page: Page, from: string, to: string) {
  await page.getByRole("option", { name: from }).click();
  await page.getByRole("button", { name: "Edit" }).click();
  await page.getByLabel("Title", { exact: true }).fill(to);
  await page.keyboard.press("Control+s");
  await expect(page.getByRole("heading", { name: to })).toBeVisible(SLOW);
}

test("set up: the guide, what is wrong with the login in plain words, the warnings, then it is sent", async () => {
  const { page } = one;
  words = await create(page);
  await page.keyboard.press("Alt+n");
  await page.getByLabel("Title", { exact: true }).fill("Garden club");
  await page.getByLabel("Password", { exact: true }).fill("first made up one");
  await page.keyboard.press("Control+s");
  await expect(page.getByRole("heading", { name: "Garden club" })).toBeVisible(SLOW);

  await settings(page);
  await page.getByRole("region", { name: "Sync with Git" }).getByRole("button", { name: "Set up…" }).click();
  await page.getByText("How to make an empty private repository").click();
  await expect(page.getByText(/no README, no licence/)).toBeVisible();
  const address = page.getByLabel(/^Address of the repository/);
  const go = page.getByRole("button", { name: "Test the connection" });
  await expect(go).toBeDisabled();

  await address.fill(join(place, "not-there"));
  await go.click();
  await expect(page.getByRole("alert")).toContainText("There is no repository at that address", SLOW);
  await expect(page.getByRole("alert")).toContainText("git init --bare");

  // a login that is refused, as the server tells it
  await page.route("**/sync/test", (r) => r.fulfill({ status: 502, json: { error: "VaultSyncError", reason: "no_access", detail: "The other place refused the login." } }));
  await address.fill("git@git.example:me/vault.git");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await go.click();
  await expect(page.getByRole("alert")).toContainText("refused the login");
  await expect(page.getByRole("alert")).toContainText("ssh -T git@git.example");
  await page.unroute("**/sync/test");

  // a passphrase made up by the owner: a box of its own; too weak: nothing to switch on
  const answer = { found: "empty", same: false, kind: "ssh", public: false, own_warning: null as string | null, warnings: ["Made up warning."] };
  const says = async (passphrase: string, own_warning: string | null) => {
    await page.route("**/sync/test", (r) => r.fulfill({ json: { ...answer, passphrase, own_warning } }), { times: 1 });
    await address.fill(`git@git.example:me/${passphrase}.git`);
    await go.click();
  };
  await says("weak", null);
  await expect(page.getByText("Change the passphrase first.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Switch the sync on" })).toHaveCount(0);
  await says("own", "This one is made up.");
  await page.getByRole("checkbox", { name: "I have read this." }).check();
  await expect(page.getByText("This one is made up.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Switch the sync on" })).toBeDisabled();
  await page.getByRole("checkbox", { name: /Nobody else ever wrote my passphrase/ }).check();
  const sent = page.waitForRequest("**/sync/connect");
  await page.route("**/sync/connect", (r) => r.fulfill({ status: 502, json: { error: "VaultSyncError", reason: "offline", detail: "Not reached." } }), { times: 1 });
  await page.getByRole("button", { name: "Switch the sync on" }).click();
  expect((await sent).postDataJSON()).toMatchObject({ understood: true, own_passphrase_ok: true });

  await address.fill(repo);
  await go.click();
  await expect(page.getByText("The login works.")).toBeVisible(SLOW);
  const on = page.getByRole("button", { name: "Switch the sync on" });
  await expect(on).toBeDisabled(); // the warnings come first
  await expect(page.getByText(/keeps every version for ever/)).toBeVisible();
  await page.getByRole("checkbox", { name: "I have read this." }).check();
  await on.click();
  await upToDate(page);
  expect(execFileSync("git", ["--git-dir", repo, "ls-tree", "-r", "--name-only", "main"], { encoding: "utf8" }).trim().split("\n").sort()).toEqual(["README.md", "vault.age"]);
  const kept = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, location.href]));
  expect(kept).not.toContain("made-up-place");
  await expect(page.locator("body")).not.toContainText("made-up-place");
});

test("a second computer takes the vault over", async () => {
  const { page } = two;
  await page.goto("/#/vault");
  await page.getByRole("button", { name: "I have a vault on another computer" }).click();
  await page.getByLabel(/^Address of the repository/).fill(repo);
  const go = page.getByRole("button", { name: "Take it over" });
  await page.getByLabel("The passphrase of that vault").fill("not the right one at all");
  await expect(go).toBeDisabled();
  await page.getByRole("checkbox", { name: "I have read this." }).check();
  await go.click();
  await expect(page.getByRole("alert")).toBeVisible(SLOW);
  await page.getByLabel("The passphrase of that vault").fill(words);
  await go.click();
  await expect(lockNow(page)).toBeVisible(SLOW);
  await expect(page.getByRole("option", { name: "Garden club" })).toBeVisible(SLOW);
});

test("changed on both: both values are kept, and the screen leads to the entry", async () => {
  await rename(two.page, "Garden club", "Garden club two");
  await settings(two.page);
  await syncNow(two.page);
  await upToDate(two.page);
  const { page } = one;
  await rename(page, "Garden club", "Garden club one");
  await settings(page);
  await syncNow(page);
  await expect(page.getByText("Changed on two computers: both values are kept.")).toBeVisible(SLOW);
  await page.locator(".vt-note").getByRole("button", { name: /^Garden club/ }).click();
  await expect(page.locator(".vt-pane").getByRole("heading", { name: /^Garden club (one|two)$/ })).toBeVisible(SLOW);
  await expect(page.locator(".vt-pane")).toContainText("(other computer)");
  await settings(page);
  await page.getByRole("button", { name: "I have looked at it" }).click();
  await expect(page.getByText("Changed on two computers: both values are kept.")).toHaveCount(0, SLOW);
});

test("another passphrase there: asked for, the window stays open, and the screen says which one is valid", async () => {
  const b = two.page;
  await syncNow(b);
  await upToDate(b);
  await b.getByRole("button", { name: "Change…" }).click();
  await b.getByLabel("The passphrase of now").fill(words);
  const next = b.getByRole("group", { name: "The new passphrase: six random words" });
  await expect.poll(async () => (await next.textContent())!.split("-").length).toBe(6);
  const other = (await next.textContent())!;
  words = other;
  await b.getByRole("button", { name: "Change the passphrase" }).click();
  await expect(b.getByText("The new passphrase is valid now.")).toBeVisible(SLOW);
  await syncNow(b);
  await upToDate(b);

  const { page } = one;
  await settings(page);
  await syncNow(page);
  const field = page.getByLabel("The passphrase used on the other computer");
  await expect(field).toBeVisible(SLOW);
  await field.fill("not that one either");
  await page.getByRole("button", { name: "Bring both together" }).click();
  await expect(page.getByRole("alert")).toBeVisible(SLOW);
  await field.fill(other);
  await page.getByRole("button", { name: "Bring both together" }).click();
  await expect(page.getByText("The passphrase of the other computer is valid now.")).toBeVisible(SLOW);
  await upToDate(page);
  await lockNow(page).click();
  await unlock(page, other);
  await expect(page.getByRole("option", { name: /^Garden club/ })).toBeVisible(SLOW);
});

test("a place that is gone is said outside the settings too; pause and disconnect delete nothing", async () => {
  const { page } = one;
  await settings(page);
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(page.getByText("Paused", { exact: true })).toBeVisible(SLOW);
  await page.getByRole("button", { name: "Go on" }).click();
  await upToDate(page);
  execFileSync("mv", [repo, `${repo}-away`]);
  await syncNow(page);
  await expect(page.getByText("Needs a look")).toBeVisible(SLOW);
  await page.getByRole("option", { name: /^Garden club/ }).click();
  await expect(page.locator(".vt-banner")).toContainText("There is no repository at that address");
  await page.getByRole("button", { name: "Look", exact: true }).click();
  await page.getByRole("button", { name: "Disconnect…" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Disconnect" }).click();
  await expect(page.getByRole("region", { name: "Sync with Git" }).getByRole("button", { name: "Set up…" })).toBeVisible(SLOW);
  await expect(page.getByRole("option", { name: /^Garden club/ })).toBeVisible();
  execFileSync("mv", [`${repo}-away`, repo]);
});

test("a passphrase of my own needs a yes of its own while the sync is on", async () => {
  const { page } = two;
  await syncedNow(page); // first what the other computer sent, or two passphrases meet again
  await page.getByRole("button", { name: "Change…" }).click();
  await page.getByLabel("The passphrase of now").fill(words);
  await page.getByRole("button", { name: "Use my own passphrase" }).click();
  await expect(page.getByText(/At least 30 characters/)).toBeVisible();
  const mine = "Nine quiet herons argue about a purple kettle";
  await page.getByLabel("Your own passphrase").fill(mine);
  await page.getByLabel("The same again").fill(mine);
  const go = page.getByRole("button", { name: "Change the passphrase" });
  await go.click();
  await expect(page.getByText(/famous lines, songs and sayings are tried first/)).toBeVisible(SLOW);
  await expect(go).toBeDisabled();
  await page.getByRole("checkbox", { name: /Nobody else ever wrote my passphrase/ }).check();
  await go.click();
  await expect(page.getByText("The new passphrase is valid now.")).toBeVisible(SLOW);
  words = mine;
  await syncNow(page);
  await upToDate(page);
});

test("the search button keeps its height in a low window, and the list below it scrolls", async () => {
  const { page } = one;
  for (const height of [1000, 850, 700]) {
    await page.setViewportSize({ width: 1366, height });
    const box = await page.locator(".search-trigger").boundingBox();
    expect(box!.height, String(height)).toBeGreaterThanOrEqual(30);
  }
  await page.setViewportSize({ width: 1366, height: 700 });
  expect(await page.locator(".nav-groups").evaluate((e) => e.scrollHeight > e.clientHeight)).toBe(true);
});
