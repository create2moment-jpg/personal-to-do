import { expect, test } from "@playwright/test";
import { create, lockNow, SLOW, startVaultServer, unlock, type VaultServer } from "./vaultServer";

// The whole way through the password vault once, against the real server with the real encryption. Everything typed is made up.
let v: VaultServer;
test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  v = await startVaultServer(browser, Number(process.env.PPOS_E2E_VAULT_PORT ?? 8794) + 1);
});
test.afterAll(() => v?.stop());

test("create, add, copy, lock, unlock, edit, delete, restore, new passphrase, reload", async () => {
  test.setTimeout(600_000);
  const { page } = v;
  const words = await create(page);
  const pane = page.locator(".vt-pane");

  await page.keyboard.press("Alt+n");
  await page.getByLabel("Title", { exact: true }).fill("Garden club");
  await page.getByLabel("User name").fill("rosa");
  await page.getByLabel("Password", { exact: true }).fill("first made up one");
  await page.keyboard.press("Control+s");
  await expect(page.getByRole("heading", { name: "Garden club" })).toBeVisible(SLOW);

  await page.getByRole("button", { name: /^Copy password/ }).first().click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("first made up one");

  await lockNow(page).click();
  await expect(page.getByRole("heading", { name: "The vault is locked" })).toBeVisible();
  await expect(page.locator("body")).not.toContainText("Garden club");
  await unlock(page, words);

  await page.getByRole("option", { name: "Garden club" }).click();
  await page.getByRole("button", { name: "Edit" }).click();
  await page.getByRole("button", { name: "Change password" }).click();
  await page.getByLabel("Password", { exact: true }).fill("second made up one");
  await page.getByRole("button", { name: /^Save/ }).click();
  await expect(page.getByRole("heading", { name: "Garden club" })).toBeVisible(SLOW);
  await page.getByRole("button", { name: "Show password", exact: true }).click();
  await expect(page.getByTestId("vault-shown")).toHaveText("second made up one");

  await page.getByRole("button", { name: "Delete entry" }).click();
  await expect(page.getByRole("option")).toHaveCount(0, SLOW);
  await page.getByRole("button", { name: "Recently deleted" }).click();
  await pane.getByRole("button", { name: "Restore" }).click();
  await expect(page.getByRole("option", { name: "Garden club" })).toBeVisible(SLOW);

  await page.getByRole("button", { name: "Vault settings" }).click();
  await page.getByRole("button", { name: "Change…" }).click();
  await page.getByLabel("The passphrase of now").fill(words);
  const next = page.getByRole("group", { name: "The new passphrase: six random words" });
  await expect.poll(async () => (await next.textContent())!.split("-").length).toBe(6);
  const fresh = (await next.textContent())!;
  await page.getByRole("button", { name: "Change the passphrase" }).click();
  await expect(page.getByText("The new passphrase is valid now.")).toBeVisible(SLOW);

  await page.reload();
  await expect(page.getByRole("heading", { name: "The vault is locked" })).toBeVisible();
  await page.getByLabel("Passphrase", { exact: true }).fill(words);
  await page.getByRole("button", { name: "Open the vault" }).click();
  await expect(page.getByRole("alert")).toBeVisible(SLOW); // the old one does not open it any more
  await unlock(page, fresh);
  await page.getByRole("option", { name: "Garden club" }).click();
  await page.getByRole("button", { name: "Show password", exact: true }).click();
  await expect(page.getByTestId("vault-shown")).toHaveText("second made up one");
});
