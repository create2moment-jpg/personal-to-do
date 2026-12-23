import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type Browser, type BrowserContext, expect, type Page } from "@playwright/test";

// The password vault answers only the app's own page in a paired browser, so its specs run their OWN server with pairing on
// (like pairing-bind.spec.ts), with the real encryption, and pair a real browser through a real link.
const ppos = process.env.PPOS_BIN ?? resolve(fileURLToPath(new URL(".", import.meta.url)), "../../../.venv/bin/ppos");

/** Beside the port of this run's own server: two runs at once on one computer never meet. */
const own = Number(process.env.PPOS_E2E_PORT);
export const VAULT_PORT = Number(process.env.PPOS_E2E_VAULT_PORT ?? (own ? own + 11 : 8794));

/** The passphrase is slow on purpose, more so on a busy computer. */
export const SLOW = { timeout: 120_000 };

export interface VaultServer {
  base: string;
  ctx: BrowserContext;
  page: Page;
  ppos: (...args: string[]) => string;
  stop: () => Promise<void>;
}

export async function startVaultServer(browser: Browser, port: number): Promise<VaultServer> {
  const base = `http://127.0.0.1:${port}`;
  const data = mkdtempSync(join(tmpdir(), "ppos-vault-page-"));
  const run = (...args: string[]) => execFileSync(ppos, ["--data-dir", data, ...args], { encoding: "utf8" });
  const server = spawn(ppos, ["--data-dir", data, "serve", "--port", String(port), "--no-open"], { stdio: "ignore", env: { ...process.env, PPOS_REQUIRE_PAIRING: "true" } });
  for (let i = 0; i < 240; i++) {
    try {
      if ((await fetch(`${base}/healthz`)).ok) break;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  // no API token header: with one the vault refuses, whatever else is right
  const ctx = await browser.newContext({ baseURL: base, extraHTTPHeaders: {}, viewport: { width: 1366, height: 900 } });
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
  const page = await ctx.newPage();
  const link = run("pair", "--host", "127.0.0.1", "--port", String(port))
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.startsWith("http"))!;
  await page.goto(link);
  await page.locator(".main").first().waitFor();
  return {
    base,
    ctx,
    page,
    ppos: run,
    stop: async () => {
      await ctx.close();
      const gone = new Promise((r) => server.once("exit", r));
      server.kill();
      await gone;
      rmSync(data, { recursive: true, force: true });
    },
  };
}

export const lockNow = (page: Page) => page.getByRole("button", { name: "Lock now", exact: true });

export async function unlock(page: Page, words: string) {
  await page.getByLabel("Passphrase", { exact: true }).fill(words);
  await page.getByRole("button", { name: "Open the vault" }).click();
  await expect(lockNow(page)).toBeVisible(SLOW);
}

/** Create with the six proposed words; returns them. */
export async function create(page: Page): Promise<string> {
  await page.goto("/#/vault");
  const shown = page.getByRole("group", { name: "Your passphrase: six random words" });
  await expect.poll(async () => (await shown.textContent())!.split("-").length).toBe(6);
  const words = (await shown.textContent())!;
  await page.getByRole("checkbox", { name: /everything in the vault is lost/ }).check();
  await page.getByRole("button", { name: "Make the vault" }).click();
  await expect(page.getByText("Your vault is empty")).toBeVisible(SLOW);
  return words;
}
