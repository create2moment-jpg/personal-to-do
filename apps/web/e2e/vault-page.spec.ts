import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { lockNow, SLOW, startVaultServer, unlock as open, type VaultServer, VAULT_PORT } from "./vaultServer";

// The screens of the password vault. All entries are made up. The rules are docs/specs/vault.md, "Binding for the screens".
// (vault.spec.ts is about the Markdown export of the notes, which is called a vault too.)
const TYPED = "kestrel seven made up";
const NOTES = "# not a heading <b>not bold</b> https://notes.example/x";

test.describe.configure({ mode: "serial", timeout: 240_000 });

let v: VaultServer;
let ctx: BrowserContext;
let page: Page;
let words = "";
const calls: string[] = [];
const errors: string[] = [];

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  v = await startVaultServer(browser, VAULT_PORT);
  ({ ctx, page } = v);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => r.url().includes("/api/secrets-vault") && calls.push(`${r.method()} ${r.url().replace(v.base, "")}`));
});
test.afterAll(() => v?.stop());

const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
const shown = () => page.getByTestId("vault-shown");
const option = (name: string) => page.getByRole("option", { name });
const unlock = (p = page) => open(p, words);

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
  // six tiles, and selected (as for copying) they are still the one phrase, without their numbers
  const marked = await shownWords.evaluate((e) => {
    getSelection()!.selectAllChildren(e);
    const text = String(getSelection());
    getSelection()!.removeAllRanges();
    return text;
  });
  expect(marked).toBe(words);
  await go.click();
  await expect(page.getByText("Your vault is empty")).toBeVisible(SLOW);
  await expect(lockNow(page)).toBeVisible();
});

test("add a login, a key and a note; the values are plain text", async () => {
  await page.keyboard.press("Alt+n");
  await page.getByLabel("Title", { exact: true }).fill("Harbour library");
  await page.getByLabel("User name").fill("sam.reader");
  await page.getByRole("textbox", { name: "Password", exact: true }).fill(TYPED);
  await page.getByLabel("Web address").fill("https://library.example/login");
  await page.getByLabel("Notes", { exact: true }).fill(NOTES);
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
    else await page.getByLabel("Notes", { exact: true }).fill("made-up note");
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
  await page.getByRole("button", { name: "Show password", exact: true }).click();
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
  await expect(page.locator(".vt")).toHaveCount(0);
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
  await page.getByRole("button", { name: "Show password", exact: true }).click();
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
  expect(page.url()).toBe(`${v.base}/#/vault`);
});

test("in the background only /status is asked, and the time runs down", async () => {
  await page.waitForTimeout(500);
  calls.length = 0;
  const time = page.locator(".vt-bar-left b");
  await expect(page.locator(".vt-bar-time")).toBeAttached(); // the countdown, also drawn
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
  await page.getByRole("button", { name: "Show password", exact: true }).click();
  await expect(shown()).toHaveText(TYPED);
  await expect(lockNow(page)).toBeEnabled();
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

test("deleted in another window while I type: my text stays in the list, comes back after a lock, and can be saved", async () => {
  const other = await ctx.newPage();
  await other.goto("/#/vault");
  await unlock(other);
  await page.bringToFront();
  await option("Build server").click();
  await page.getByRole("button", { name: "Edit" }).click();
  await page.getByLabel("User name").fill("typed meanwhile");
  await option("Harbour library").click();
  await other.getByRole("option", { name: "Build server" }).click();
  await other.getByRole("button", { name: "Delete entry" }).click();
  await expect(other.getByRole("option", { name: "Build server" })).toHaveCount(0, SLOW);
  await lockNow(other).click();
  await other.close();
  await expect(page.getByRole("heading", { name: "The vault is locked" })).toBeVisible();
  await unlock();
  await expect(option("Build server")).toContainText("Not saved");
  await option("Build server").click();
  await page.waitForTimeout(400); // the entry was read again: the form must not go away
  await expect(page.getByLabel("User name")).toHaveValue("typed meanwhile");
  await page.keyboard.press("Control+s");
  await page.getByRole("button", { name: "Restore it and save mine" }).click(SLOW);
  await expect(page.locator(".vt-pane").getByText("typed meanwhile")).toBeVisible(SLOW);
});

test("a field added in another window is shown in the comparison and stays after saving mine", async () => {
  const other = await ctx.newPage();
  await other.goto("/#/vault");
  await unlock(other);
  await page.bringToFront();
  const add = async (p: Page, name: string, value: string) => {
    await p.getByRole("button", { name: "Add a field" }).click();
    await p.getByLabel("Field name").last().fill(name);
    await p.getByRole("textbox", { name: "Field value" }).last().fill(value);
  };
  await page.getByRole("button", { name: "Edit" }).click();
  await add(page, "Mine", "kestrel mine");
  await other.getByRole("option", { name: "Build server" }).click();
  await other.getByRole("button", { name: "Edit" }).click();
  await add(other, "Spare codes", "kestrel codes");
  await other.getByRole("button", { name: /^Save/ }).click();
  await expect(other.locator(".vt-pane").getByText("Spare codes")).toBeVisible(SLOW);
  await other.close();
  await page.keyboard.press("Control+s");
  const table = page.getByRole("table", { name: "Differences" });
  await expect(table).toContainText("Spare codes", SLOW);
  await table.getByRole("button", { name: "Show the other spare codes" }).click();
  await expect(table).toContainText("kestrel codes");
  await table.getByRole("button", { name: "Show your mine" }).click();
  await expect(table).toContainText("kestrel mine");
  await expect(table).not.toContainText("kestrel codes"); // one value at a time
  await page.getByRole("button", { name: "Save my changes" }).click();
  await expect(page.locator(".vt-pane").getByText("Mine", { exact: true })).toBeVisible(SLOW);
  await expect(page.locator(".vt-pane").getByText("Spare codes")).toBeVisible();
});

test("a lock in one window blanks every window; what was typed comes back after unlocking", async () => {
  const other = await ctx.newPage();
  await other.goto("/#/vault");
  await unlock(other);
  await expect(other.getByRole("option", { name: "Harbour library" })).toBeVisible();

  await page.bringToFront();
  await page.getByRole("button", { name: "Edit" }).click();
  await page.getByLabel("User name").fill("half finished");
  await lockNow(other).click();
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
  await expect(lockNow(page)).toBeVisible(SLOW);

  await lockNow(page).click();
  await page.getByText("I do not know the passphrase").click();
  await expect(page.getByText("ppos vault set-aside")).toBeVisible();
});

test("less protection than usual is said in a line", async () => {
  // the next status must say the same, or the line rightly goes away again
  const weak = /secrets-vault\/(unlock|status)$/;
  await page.route(weak, async (r) => {
    const res = await r.fetch();
    await r.fulfill({ response: res, json: { ...(await res.json()), weak: true } });
  });
  await unlock();
  await expect(page.getByText("Saved with less protection than usual", { exact: false })).toBeVisible();
  await page.unroute(weak);
});

test("no current file, but versions: says that nothing is lost, and never offers a new vault", async () => {
  await lockNow(page).click();
  await expect(page.getByRole("heading", { name: "The vault is locked" })).toBeVisible();
  v.ppos("vault", "set-aside", "--yes");
  await page.reload();
  await expect(page.getByRole("heading", { name: "Nothing is lost" })).toBeVisible();
  await expect(page.getByText("Make your vault")).toHaveCount(0);
  await expect(page.getByRole("radio").first()).toBeChecked();
  await expect(page.locator(".vt-version").first()).toContainText(/\d{4}.*KB/s);
  await page.getByLabel("The passphrase this version was saved with").fill(words);
  await page.getByRole("button", { name: "Open the vault" }).click();
  await expect(option("Harbour library")).toBeVisible(SLOW);
});

test("generator: passwords and words, with bits only for what it made; the choice goes into the form", async () => {
  await option("Harbour library").click();
  await page.getByRole("button", { name: "Edit" }).click();
  await page.getByRole("button", { name: "Change password" }).click();
  await page.getByRole("textbox", { name: "Password", exact: true }).fill("typed by hand");
  await expect(page.locator(".vt-pane")).not.toContainText(/\bbits\b/); // nobody can measure what somebody typed
  await page.getByRole("button", { name: "Generate" }).click();
  const made = page.getByLabel("Generated", { exact: true });
  await expect.poll(async () => (await made.textContent())!.length).toBe(20);
  await expect(page.getByText(/Drawn at random: \d+ bits/)).toBeVisible();
  await page.getByRole("slider").fill("32");
  await expect.poll(async () => (await made.textContent())!.length).toBe(32);
  await page.getByLabel("!#%").uncheck();
  await expect(made).toHaveText(/^[A-Za-z0-9]{32}$/);
  await page.getByRole("button", { name: "Words", exact: true }).click();
  await expect.poll(async () => (await made.textContent())!.split("-").length).toBe(5);
  const value = (await made.textContent())!;
  await page.getByRole("button", { name: "Another" }).click();
  await expect(made).not.toHaveText(value);
  const used = (await made.textContent())!;
  await page.getByRole("button", { name: "Use this" }).click();
  await expect(page.getByRole("textbox", { name: "Password", exact: true })).toHaveValue(used);
  await page.keyboard.press("Control+s");
  await expect(page.getByRole("heading", { name: "Harbour library" })).toBeVisible(SLOW);
});

test("history: what was replaced and when; an old value is shown on demand and can be used again", async () => {
  await page.getByText(/^History/).click();
  await page.getByRole("button", { name: "Show old password" }).first().click();
  await expect(shown()).toHaveText(TYPED);
  await expect(shown()).toHaveCount(1);
  await page.getByRole("button", { name: "Show password", exact: true }).click();
  await expect(shown()).not.toHaveText(TYPED); // one at a time
  await page.getByRole("button", { name: "Copy old password" }).first().click();
  await expect.poll(clipboard).toBe(TYPED);
  await page.getByRole("button", { name: "Use old password again" }).first().click();
  await expect(page.getByRole("textbox", { name: "Password", exact: true })).toHaveValue(TYPED);
  await page.keyboard.press("Control+s");
  await expect(page.getByRole("heading", { name: "Harbour library" })).toBeVisible(SLOW);
  await page.getByRole("button", { name: "Show password", exact: true }).click();
  await expect(shown()).toHaveText(TYPED);
});

test("Recently deleted: undo, restore, and delete for good only after a question", async () => {
  await option("Alarm at the cabin").click();
  await page.getByRole("button", { name: "Delete entry" }).click();
  await page.getByRole("button", { name: "Undo", exact: true }).click(SLOW);
  await expect(option("Alarm at the cabin")).toBeVisible(SLOW);
  await option("Alarm at the cabin").click();
  await page.getByRole("button", { name: "Delete entry" }).click();
  await expect(option("Alarm at the cabin")).toHaveCount(0, SLOW);
  await page.getByRole("button", { name: "Recently deleted" }).click();
  const list = page.getByRole("region", { name: "Recently deleted" });
  await expect(list).toContainText("Alarm at the cabin");
  await expect(list).toContainText("Nothing is removed by itself");
  const row = list.getByRole("listitem").filter({ hasText: "Alarm at the cabin" });
  await row.getByRole("button", { name: "Delete for good" }).click();
  const ask = page.getByRole("dialog", { name: "Delete this entry for good?" });
  await expect(ask).toContainText("backups still contain it");
  await ask.getByRole("button", { name: "Cancel" }).click();
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: "Delete for good" }).click();
  await ask.getByRole("button", { name: "Delete for good" }).click();
  await expect(row).toHaveCount(0, SLOW);
});

test("settings: idle time, versions, the recovery sheet without the passphrase, and checking it", async () => {
  await page.getByRole("button", { name: "Vault settings" }).click();
  await page.getByLabel(/Lock by itself after/).selectOption("30");
  await expect(page.locator(".vt-bar-left b")).toHaveText(/^(30:00|29:\d\d)$/, SLOW);
  await expect(page.getByText("Now", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Sync with Git" })).toBeVisible();

  await page.getByRole("button", { name: "Print…" }).click();
  const sheet = page.getByTestId("recovery-sheet");
  await expect(sheet).toContainText("vault.age");
  await expect(sheet).toContainText("age -d vault.age");
  await page.emulateMedia({ media: "print" });
  const paper = page.locator(".vt-print");
  await expect(paper).toBeVisible();
  await expect(page.locator("#root")).toBeHidden();
  await expect(page.getByRole("dialog")).toBeHidden();
  for (const word of [...new Set(words.split("-"))].filter((w) => w.length > 5)) expect(await paper.textContent()).not.toContain(word);
  await page.emulateMedia({ media: "screen" });
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Check my sheet" }).click();
  const check = page.getByRole("dialog", { name: "Check my sheet" });
  await check.getByLabel(/exactly as it is on the paper/).fill("not what is on the paper");
  await check.getByRole("button", { name: "Check", exact: true }).click();
  await expect(check.getByRole("alert")).toBeVisible(SLOW);
  await check.getByLabel(/exactly as it is on the paper/).fill(words);
  await check.getByRole("button", { name: "Check", exact: true }).click();
  await expect(check.getByText("Your sheet is right.")).toBeVisible(SLOW);
  await page.keyboard.press("Escape");
  await expect(option("Harbour library")).toBeVisible(); // still open
});

test("a new passphrase: a wrong one of now changes nothing; afterwards the screen says which one is valid", async () => {
  await page.getByRole("button", { name: "Change…" }).click();
  await page.getByLabel("The passphrase of now").fill("not the passphrase of now");
  const next = page.getByRole("group", { name: "The new passphrase: six random words" });
  await expect.poll(async () => (await next.textContent())!.split("-").length).toBe(6);
  await page.getByRole("button", { name: "Change the passphrase" }).click();
  await expect(page.getByRole("alert")).toContainText("The old passphrase is still the valid one.", SLOW);
  await page.getByLabel("The passphrase of now").fill(words);
  const old = words;
  words = (await next.textContent())!;
  await page.getByRole("button", { name: "Change the passphrase" }).click();
  await expect(page.getByText("The new passphrase is valid now.")).toBeVisible(SLOW);
  await expect(page.getByText(/Older versions and backups still open with\s+the old passphrase/)).toBeVisible();
  await page.getByRole("button", { name: "Understood" }).click();

  // going back to a version needs the passphrase it was saved with
  await page.getByRole("button", { name: "Go back to this" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Go back to a version" });
  await dialog.getByLabel("The passphrase this version was saved with").fill(old);
  await dialog.getByRole("button", { name: "Open the vault" }).click();
  await expect(dialog).toHaveCount(0, SLOW);
  await expect(option("Harbour library")).toBeVisible();
  words = old;
});

test("the command menu locks the vault and starts an entry, and never finds one", async () => {
  await page.keyboard.press("Control+k");
  const menu = page.getByRole("dialog", { name: "Command menu" });
  await menu.getByRole("combobox").fill("Harbour");
  await page.waitForTimeout(600);
  await expect(menu).not.toContainText("Harbour library");
  await menu.getByRole("combobox").fill("lock the vault");
  await menu.getByRole("option", { name: "Lock the vault" }).click();
  await expect(page.getByRole("heading", { name: "The vault is locked" })).toBeVisible();
  await page.goto("/#/today");
  await page.keyboard.press("Control+k");
  await menu.getByRole("combobox").fill("new vault entry");
  await menu.getByRole("option", { name: "New vault entry" }).click();
  await unlock();
  await expect(page.getByRole("form", { name: "New login" })).toBeVisible();
  await page.getByRole("button", { name: "Discard" }).click();
});

test("the time is up: every value goes from the screen by itself", async () => {
  await option("Harbour library").click();
  await page.getByRole("button", { name: "Show password", exact: true }).click();
  await expect(shown()).toHaveText(TYPED);
  await expect(page.getByRole("button", { name: "Edit" })).toBeEnabled(); // everything asked for has arrived: that was use
  await page.route("**/secrets-vault/status", async (r) => {
    const res = await r.fetch();
    await r.fulfill({ response: res, json: { ...(await res.json()), seconds_left: 2 } });
  });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByRole("heading", { name: "The vault is locked" })).toBeVisible({ timeout: 6_000 });
  await expect(page.locator("body")).not.toContainText(TYPED);
  await page.unroute("**/secrets-vault/status");
  await unlock();
});

test("fits 390 px: the list and the entry are two steps, and nothing scrolls sideways", async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator(".vt-pane")).toBeHidden();
  await option("Harbour library").click();
  await expect(page.locator(".vt-list")).toBeHidden();
  await expect(lockNow(page)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByRole("button", { name: "All entries" }).click();
  await expect(option("Harbour library")).toBeVisible();
  expect(errors).toEqual([]);
});
