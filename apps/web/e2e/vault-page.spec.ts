import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type BrowserContext, expect, type Page, test } from "@playwright/test";

// The password vault answers only the app's own page in a paired browser, so this spec runs its OWN server with pairing on
// (like pairing-bind.spec.ts). All entries are made up. The rules are docs/specs/vault.md, "Binding for the screens".
// (vault.spec.ts is about the Markdown export of the notes, which is called a vault too.)
const PORT = Number(process.env.PPOS_E2E_VAULT_PORT ?? 8794);
const BASE = `http://127.0.0.1:${PORT}`;
const ppos = process.env.PPOS_BIN ?? resolve(fileURLToPath(new URL(".", import.meta.url)), "../../../.venv/bin/ppos");
const TYPED = "kestrel seven made up";
const NOTES = "# not a heading <b>not bold</b> https://notes.example/x";

test.use({ baseURL: BASE, extraHTTPHeaders: {} });
test.describe.configure({ mode: "serial", timeout: 240_000 }); // the passphrase is slow on purpose, more so on a busy computer
const SLOW = { timeout: 120_000 };

let data = "";
let server: ChildProcess | undefined;
let ctx: BrowserContext;
let page: Page;
let words = "";
const calls: string[] = [];
const errors: string[] = [];

const pairingLink = () =>
  execFileSync(ppos, ["--data-dir", data, "pair", "--host", "127.0.0.1", "--port", String(PORT)], { encoding: "utf8" })
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.startsWith("http"))!;

test.beforeAll(async ({ browser }) => {
  data = mkdtempSync(join(tmpdir(), "ppos-vault-page-"));
  server = spawn(ppos, ["--data-dir", data, "serve", "--port", String(PORT), "--no-open"], { stdio: "ignore", env: { ...process.env, PPOS_REQUIRE_PAIRING: "true" } });
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(`${BASE}/healthz`)).ok) break;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  ctx = await browser.newContext({ baseURL: BASE, viewport: { width: 1366, height: 900 } });
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE });
  page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => r.url().includes("/api/secrets-vault") && calls.push(`${r.method()} ${r.url().replace(BASE, "")}`));
  await page.goto(pairingLink());
  await page.locator(".main").first().waitFor();
});
test.afterAll(async () => {
  await ctx?.close();
  server?.kill();
  if (data) rmSync(data, { recursive: true, force: true });
});

const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
const shown = () => page.getByTestId("vault-shown");
const option = (name: string) => page.getByRole("option", { name });
async function unlock(p = page) {
  await p.getByLabel("Passphrase", { exact: true }).fill(words);
  await p.getByRole("button", { name: "Open the vault" }).click();
  await expect(p.getByRole("button", { name: "Lock now", exact: true })).toBeVisible(SLOW);
}

test("create: six random words first, the statements, a box to tick; an own passphrase is a second step, typed twice", async () => {
  await page.goto("/#/vault");
  await expect(page.getByRole("heading", { name: "Make your vault" })).toBeVisible();
  const shownWords = page.getByRole("group", { name: "Your passphrase: six random words" });
  await expect.poll(async () => (await shownWords.textContent())!.split("-").length).toBe(6);
  const go = page.getByRole("button", { name: "Make the vault" });
  await expect(go).toBeDisabled(); // not before the box is ticked

  // the five statements, the first one with the box
  await expect(page.getByRole("checkbox", { name: /everything in the vault is lost/ })).not.toBeChecked();
  await expect(page.locator(".vt-statements li")).toHaveCount(4);

  // the own passphrase: a step of its own, with the reason against it, asked twice, and never rated
  await expect(page.getByLabel("Your own passphrase")).toHaveCount(0);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Use my own passphrase" }).click();
  await expect(page.getByText(/People choose what others can guess/)).toBeVisible();
  await page.getByLabel("Your own passphrase").fill("password password password");
  await expect(go).toBeDisabled();
  await page.getByLabel("The same again").fill("something else");
  await expect(page.getByText("The two are not the same yet.")).toBeVisible();
  await expect(go).toBeDisabled();
  await expect(page.locator(".main")).not.toContainText(/\bbits?\b/i);
  await page.getByLabel("The same again").fill("password password password");
  await go.click();
  await expect(page.getByRole("alert")).toBeVisible(SLOW); // refused by the server, in its words
  await page.getByRole("button", { name: "Back to the random words" }).click();

  words = (await shownWords.textContent())!;
  await go.click();
  await expect(page.getByText("Your vault is empty")).toBeVisible(SLOW);
  await expect(page.getByRole("button", { name: "Lock now", exact: true })).toBeVisible();
});

test("add a login, a key and a note; the values are plain text", async () => {
  await page.keyboard.press("Alt+n");
  await page.getByLabel("Title", { exact: true }).fill("Harbour library");
  await page.getByLabel("User name").fill("sam.reader");
  await page.getByLabel("Password", { exact: true }).fill(TYPED);
  await page.getByLabel("Web address").fill("https://library.example/login");
  await page.getByLabel("Notes").fill(NOTES);
  await page.getByRole("button", { name: "Add a field" }).click();
  await page.getByLabel("Field name").fill("Card PIN");
  await page.getByLabel("Field value").fill("0000-made-up");
  // password managers and spell checkers leave every field alone, and the browser is not offered to store it
  for (const f of await page.locator(".vt-edit input:not([type=checkbox]), .vt-edit textarea").all()) {
    expect(await f.getAttribute("autocomplete")).toBe("off");
    expect(await f.getAttribute("spellcheck")).toBe("false");
    expect(await f.getAttribute("data-1p-ignore")).toBe("true");
    expect(await f.getAttribute("type")).not.toBe("password");
  }
  await page.keyboard.press("Control+s");
  await expect(page.getByRole("heading", { name: "Harbour library" })).toBeVisible(SLOW);

  for (const [kind, title] of [["Key", "Build server"], ["Note", "Alarm at the cabin"]] as const) {
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page.getByRole("group", { name: "New entry" }).getByRole("button", { name: kind }).click();
    await page.getByLabel("Title", { exact: true }).fill(title);
    if (kind === "Key") await page.getByLabel("Key", { exact: true }).fill("made-up-key-0001");
    else await page.getByLabel("Notes").fill("made-up note");
    await page.getByRole("button", { name: /^Save/ }).click();
    await expect(page.getByRole("heading", { name: title })).toBeVisible(SLOW);
  }
  await expect(page.getByRole("option")).toHaveCount(3);
});

test("keyboard: typing and / search, arrows and Enter pick, Ctrl+C copies without showing", async () => {
  await page.locator(".vt-bar-title").click(); // focus is nowhere
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.type("lib");
  const search = page.getByRole("combobox", { name: "Search titles and addresses" });
  await expect(search).toHaveValue("lib"); // also "c" and "g" are letters here, not shortcuts of the app
  await expect(page.getByRole("option")).toHaveCount(1);
  await expect(page.getByRole("heading", { name: "Harbour library" })).toBeVisible();
  await page.keyboard.press("Control+c");
  await expect(page.getByRole("status", { name: "Clipboard" })).toContainText(/Password copied/);
  expect(await clipboard()).toBe(TYPED);
  await expect(shown()).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText(TYPED);
  await page.keyboard.press("Enter");
  await expect(page.locator("#vault-copy")).toBeFocused();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("/");
  await expect(search).toBeFocused();
  await expect(page.getByRole("dialog")).toHaveCount(0); // not the command menu
  await page.keyboard.press("Escape");
  await expect(search).toHaveValue("");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await expect(option("Alarm at the cabin")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowDown");
  await expect(option("Build server")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Control+b"); // no user name: nothing is copied
  expect(await clipboard()).toBe(TYPED);
});

test("one value at a time, plain text only, hidden on leaving; an address opens only on a click", async () => {
  await option("Harbour library").click();
  await page.getByRole("button", { name: "Show password" }).click();
  await expect(shown()).toHaveText(TYPED);
  await page.getByRole("button", { name: "Show card pin" }).click();
  await expect(shown()).toHaveText("0000-made-up"); // and the password is hidden again
  await page.getByRole("button", { name: "Show notes" }).click();
  await expect(shown()).toHaveCount(1);
  expect(await shown().textContent()).toBe(NOTES);
  await expect(page.locator(".vt-pane").locator("a, img, b, h1, iframe")).toHaveCount(0);

  await ctx.route("https://library.example/**", (r) => r.fulfill({ contentType: "text/html", body: "<title>library</title>" }));
  const [popup, request] = await Promise.all([ctx.waitForEvent("page"), ctx.waitForEvent("request", (r) => r.url().startsWith("https://library.example")), page.getByRole("button", { name: "Open web address" }).click()]);
  expect(await request.headerValue("referer")).toBeNull();
  await popup.waitForLoadState();
  expect(await popup.evaluate(() => [window.opener, document.referrer])).toEqual([null, ""]);
  await popup.close();

  await page.goto("/#/today");
  await expect(page.getByRole("button", { name: /Vault open/ })).toBeVisible(); // it can be locked from every page
  await page.goto("/#/vault");
  await expect(page.getByRole("heading", { name: "Harbour library" })).toBeVisible();
  await expect(shown()).toHaveCount(0);
});

test("a login with an address that is not http(s) cannot be opened", async () => {
  await page.keyboard.press("Alt+n");
  await page.getByLabel("Title", { exact: true }).fill("Odd address");
  await page.getByLabel("Web address").fill("javascript:alert(1)");
  await page.keyboard.press("Control+s");
  await expect(page.getByRole("heading", { name: "Odd address" })).toBeVisible(SLOW);
  await expect(page.getByText("javascript:alert(1)").last()).toBeVisible();
  await expect(page.getByRole("button", { name: "Open web address" })).toHaveCount(0);
  await page.getByRole("button", { name: "Delete entry" }).click();
  await expect(option("Odd address")).toHaveCount(0, SLOW);
});

test("nothing of the vault in browser storage, the address, the title or a cache", async () => {
  await option("Harbour library").click();
  await page.getByRole("button", { name: "Show password" }).click();
  await expect(shown()).toHaveText(TYPED);
  const kept = await page.evaluate(async () => {
    const out = [JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage }), location.href, document.title, document.cookie];
    for (const name of await caches.keys()) {
      const c = await caches.open(name);
      for (const r of await c.keys()) out.push(r.url, r.url.includes("/assets/") ? "" : await (await c.match(r))!.text());
    }
    for (const db of (await indexedDB.databases?.()) ?? []) {
      const d = await new Promise<IDBDatabase>((ok, no) => {
        const o = indexedDB.open(db.name!);
        o.onsuccess = () => ok(o.result);
        o.onerror = () => no(o.error);
      });
      for (const s of Array.from(d.objectStoreNames)) out.push(JSON.stringify(await new Promise((ok) => (d.transaction(s).objectStore(s).getAll().onsuccess = (e) => ok((e.target as IDBRequest).result)))));
      d.close();
    }
    return out.join("\n");
  });
  for (const word of [TYPED, "Harbour", "sam.reader", "library.example", "made-up", words, "secrets-vault"]) expect(kept).not.toContain(word);
  expect(page.url()).toBe(`${BASE}/#/vault`);
});

test("in the background only /status is asked, and the time runs down", async () => {
  await page.waitForTimeout(500);
  calls.length = 0;
  const time = page.locator(".vt-bar-left b");
  const before = await time.textContent();
  await page.waitForTimeout(17_000);
  expect(calls.length).toBeGreaterThan(0);
  expect(new Set(calls)).toEqual(new Set(["GET /api/secrets-vault/status"]));
  expect((await time.textContent())! < before!).toBe(true); // "4:40" < "4:57"
});

test("the clipboard is cleared after 30 seconds; when the browser refuses, the page says so until it works", async () => {
  await page.getByRole("button", { name: "Copy password", exact: false }).first().click();
  await expect.poll(clipboard).toBe(TYPED);
  const bar = page.getByRole("status", { name: "Clipboard" });
  await expect(bar).toContainText(/Cleared in \d+ s/);
  await expect(bar).toContainText("A clipboard manager"); // told once
  await bar.getByRole("button", { name: "Got it" }).click();
  // another window is in front: writing is refused
  await page.evaluate(() => {
    const w = window as unknown as { real: Clipboard["writeText"] };
    w.real = navigator.clipboard.writeText.bind(navigator.clipboard);
    navigator.clipboard.writeText = () => Promise.reject(new DOMException("not focused", "NotAllowedError"));
  });
  await expect(bar).toContainText("The password may still be on the clipboard", { timeout: 40_000 });
  expect(await clipboard()).toBe(TYPED);
  await page.evaluate(() => {
    navigator.clipboard.writeText = (window as unknown as { real: Clipboard["writeText"] }).real;
    window.dispatchEvent(new Event("focus"));
  });
  await expect(bar).toHaveCount(0);
  expect(await clipboard()).toBe("");
  await page.getByRole("button", { name: "Copy password", exact: false }).first().click();
  await expect(bar).toBeVisible();
  await expect(bar).not.toContainText("A clipboard manager");
  await bar.getByRole("button", { name: "Clear now" }).click();
  await expect.poll(clipboard).toBe("");
});

test("a long save blocks nothing, a failed one keeps what was typed, and after a 409 both versions are shown", async () => {
  // slow
  await option("Build server").click();
  await page.getByRole("button", { name: "Edit" }).click();
  await page.getByLabel("User name").fill("builder");
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  await page.route("**/entries/update", async (r) => {
    await held;
    await r.continue();
  });
  await page.keyboard.press("Control+s");
  await expect(page.locator(".vt-bar").getByText("Saving…")).toBeVisible();
  await option("Harbour library").click();
  await page.getByRole("button", { name: "Show password" }).click();
  await expect(shown()).toHaveText(TYPED);
  await expect(page.getByRole("button", { name: "Lock now", exact: true })).toBeEnabled();
  release();
  await expect(page.locator(".vt-bar").getByText("Saving…")).toHaveCount(0, SLOW);
  await page.unroute("**/entries/update");

  // failed: the network is gone
  await page.getByRole("button", { name: "Edit" }).click();
  await page.getByLabel("User name").fill("sam.typed");
  await page.route("**/entries/update", (r) => r.abort());
  await page.keyboard.press("Control+s");
  await expect(page.getByRole("alert")).toContainText("Not saved.");
  await expect(page.getByLabel("User name")).toHaveValue("sam.typed");
  await page.unroute("**/entries/update");

  // meanwhile another window saves the same entry
  const other = await ctx.newPage();
  await other.goto("/#/vault");
  await expect(other.getByText("It is open in another window.", { exact: false })).toBeVisible();
  await unlock(other);
  await other.getByRole("option", { name: "Harbour library" }).click();
  await other.getByRole("button", { name: "Edit" }).click();
  await other.getByLabel("User name").fill("sam.other");
  await other.getByRole("button", { name: /^Save/ }).click();
  await expect(other.locator(".vt-pane").getByText("sam.other")).toBeVisible(SLOW);
  await other.close();

  await page.getByRole("button", { name: /^Try again/ }).click();
  const table = page.getByRole("table", { name: "Differences" });
  await expect(table).toContainText("sam.typed", SLOW);
  await expect(table).toContainText("sam.other");
  await page.getByRole("button", { name: "Save my changes" }).click();
  await expect(page.locator(".vt-pane").getByText("sam.typed")).toBeVisible(SLOW);
});

test("a lock in one window blanks every window; what was typed comes back after unlocking", async () => {
  const other = await ctx.newPage();
  await other.goto("/#/vault");
  await unlock(other);
  await expect(other.getByRole("option", { name: "Harbour library" })).toBeVisible();

  await page.bringToFront();
  await page.getByRole("button", { name: "Edit" }).click();
  await page.getByLabel("User name").fill("half finished");
  await other.getByRole("button", { name: "Lock now", exact: true }).click();
  await expect(page.getByRole("heading", { name: "The vault is locked" })).toBeVisible({ timeout: 3_000 });
  for (const p of [page, other]) {
    await expect(p.locator("body")).not.toContainText("Harbour library");
    await expect(p.locator("body")).not.toContainText("half finished");
  }
  await other.close();
  await expect(page.getByText("What you typed and did not save is still here.", { exact: false })).toBeVisible();
  await unlock();
  await expect(page.getByLabel("User name")).toHaveValue("half finished");
  await page.getByRole("button", { name: "Discard" }).click();

  // closing the window (here: loading it again) forgets everything, the session too
  await page.reload();
  await expect(page.getByRole("heading", { name: "The vault is locked" })).toBeVisible();
});

test("wrong tries: a countdown with the button off; a costly file is explained and asked about", async () => {
  const field = page.getByLabel("Passphrase", { exact: true });
  await field.fill("not the passphrase");
  await page.getByRole("button", { name: "Open the vault" }).click();
  await expect(page.getByRole("alert")).toBeVisible(SLOW);
  await expect(field).toHaveValue("not the passphrase"); // to correct a typing mistake

  await page.route("**/unlock", (r) => r.fulfill({ status: 429, json: { error: "TooManyAttemptsError", detail: "wait", retry_after: 3 } }), { times: 1 });
  await page.getByRole("button", { name: "Open the vault" }).click();
  await expect(page.getByRole("button", { name: /^Wait \d s$/ })).toBeDisabled();
  await expect(page.getByRole("alert")).toContainText("Too many wrong tries");
  await expect(page.getByRole("button", { name: "Open the vault" })).toBeEnabled({ timeout: 6_000 });

  await page.route("**/unlock", (r) => r.fulfill({ status: 422, json: { error: "VaultCostlyError", detail: "x", needs_mb: 2048 } }), { times: 1 });
  await page.getByRole("button", { name: "Open the vault" }).click();
  await expect(page.getByRole("alert")).toContainText("Opening needs about 2,048 MB of memory. Open it anyway?");
  await field.fill(words);
  const [asked] = await Promise.all([page.waitForRequest("**/unlock"), page.getByRole("button", { name: "Open it anyway" }).click()]);
  expect(asked.postDataJSON()).toMatchObject({ open_anyway: true });
  await expect(page.getByRole("button", { name: "Lock now", exact: true })).toBeVisible(SLOW);

  await page.getByRole("button", { name: "Lock now", exact: true }).click();
  await page.getByText("I do not know the passphrase").click();
  await expect(page.getByText("ppos vault set-aside")).toBeVisible();
});

test("less protection than usual is said in a line", async () => {
  await page.route("**/secrets-vault/unlock", async (r) => {
    const res = await r.fetch();
    await r.fulfill({ response: res, json: { ...(await res.json()), weak: true } });
  }, { times: 1 }); // prettier-ignore
  await unlock();
  await expect(page.getByText("Saved with less protection than usual", { exact: false })).toBeVisible();
});

test("no current file, but versions: says that nothing is lost, and never offers a new vault", async () => {
  await page.getByRole("button", { name: "Lock now", exact: true }).click();
  await expect(page.getByRole("heading", { name: "The vault is locked" })).toBeVisible();
  execFileSync(ppos, ["--data-dir", data, "vault", "set-aside", "--yes"], { encoding: "utf8" });
  await page.reload();
  await expect(page.getByRole("heading", { name: "Nothing is lost" })).toBeVisible();
  await expect(page.getByText("Make your vault")).toHaveCount(0);
  await expect(page.getByRole("radio").first()).toBeChecked();
  await expect(page.locator(".vt-version").first()).toContainText(/\d{4}.*KB/s);
  await page.getByLabel("The passphrase this version was saved with").fill(words);
  await page.getByRole("button", { name: "Open the vault" }).click();
  await expect(option("Harbour library")).toBeVisible(SLOW);
});

test("fits 390 px: the list and the entry are two steps, and nothing scrolls sideways", async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator(".vt-pane")).toBeHidden();
  await option("Harbour library").click();
  await expect(page.locator(".vt-list")).toBeHidden();
  await expect(page.getByRole("button", { name: "Lock now", exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByRole("button", { name: "All entries" }).click();
  await expect(option("Harbour library")).toBeVisible();
  expect(errors).toEqual([]);
});
