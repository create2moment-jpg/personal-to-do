import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import { expect, request as pwRequest, test } from "@playwright/test";

// NM3: the device cookie is sent to EVERY port on 127.0.0.1, so it alone must not be a credential. This spec runs its OWN
// server with pairing ON (the other specs use PPOS_REQUIRE_PAIRING=false), pairs a real browser through a real link,
// uses the app (a picture, a download) and replays the cookie that a second local server captured.
const PORT = Number(process.env.PPOS_E2E_PAIR_PORT ?? Number(process.env.PPOS_E2E_PORT ?? 8778) + 18); // + 1 for the attacker; clear of the e2e server (8799)
const EVIL_PORT = PORT + 1;
const BASE = `http://127.0.0.1:${PORT}`;
const ppos = process.env.PPOS_BIN ?? resolve(fileURLToPath(new URL(".", import.meta.url)), "../../../.venv/bin/ppos");

let data = "";
let server: ChildProcess | undefined;
let evil: Server | undefined;
const captured: string[] = [];

test.use({ baseURL: BASE, extraHTTPHeaders: {} }); // no API token header: this browser only has what pairing gave it

test.beforeAll(async () => {
  data = mkdtempSync(join(tmpdir(), "ppos-nm3-pair-"));
  server = spawn(ppos, ["--data-dir", data, "serve", "--port", String(PORT), "--no-open"], { stdio: "ignore", env: { ...process.env, PPOS_REQUIRE_PAIRING: "true" } });
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(`${BASE}/healthz`)).ok) break;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  evil = createServer((req, res) => {
    captured.push(String(req.headers.cookie ?? ""));
    res.setHeader("Content-Type", "text/html");
    res.end("<!doctype html><title>another local program</title><p>hello</p>");
  });
  await new Promise<void>((ok) => evil!.listen(EVIL_PORT, "127.0.0.1", ok));
});

test.afterAll(async () => {
  server?.kill();
  await new Promise((ok) => (evil ? evil.close(ok) : ok(undefined)));
  if (data) rmSync(data, { recursive: true, force: true });
});

const pairingLink = () =>
  execFileSync(ppos, ["--data-dir", data, "pair", "--host", "127.0.0.1", "--port", String(PORT)], { encoding: "utf8" })
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.startsWith("http"))!;

// a 1x1 PNG
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

test("pair through a real link, use the app, and a cookie replayed from another port is refused", async ({ browser }) => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));

  // without pairing: nothing
  expect((await ctx.request.get(`${BASE}/api/notes`)).status()).toBe(401);

  await page.goto(pairingLink());
  await page.locator(".main").first().waitFor();
  // the secret came in the fragment and was removed from the address bar
  expect(page.url()).toBe(`${BASE}/`);
  expect(page.url()).not.toContain("ppos-bind");
  const bind = await page.evaluate(() => localStorage.getItem("ppos.bind"));
  expect(bind && bind.length).toBeGreaterThan(30);

  // use the app: a note with a picture (the page signs the picture's address; a plain <img> cannot send a header)
  const made = await page.evaluate(async (png) => {
    const h = { "X-PPOS-Bind": localStorage.getItem("ppos.bind")! };
    const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
    const up = (await (await fetch("/api/notes/attachments", { method: "POST", body: bytes, headers: h })).json()) as { url: string };
    const note = (await (await fetch("/api/notes", { method: "POST", headers: { ...h, "Content-Type": "application/json" }, body: JSON.stringify({ title: "Bound note", body: `![dot](${up.url})` }) })).json()) as { id: string };
    const bk = (await (await fetch("/api/backup", { method: "POST", headers: { ...h, "Content-Type": "application/json" }, body: "{}" })).json()) as { created: string };
    return { id: note.id, backup: bk.created };
  }, PNG.toString("base64"));
  await page.goto(`${BASE}/#/notes/${made.id}`);
  const img = page.locator(".ProseMirror img[alt=\"dot\"]");
  await expect(img).toHaveCount(1);
  await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.naturalWidth), { timeout: 10_000 }).toBeGreaterThan(0);
  expect(await img.getAttribute("src")).toContain("_sig="); // a signed, short-lived address

  // a picture on a board
  const boardId = await page.evaluate(async (png) => {
    const h = { "X-PPOS-Bind": localStorage.getItem("ppos.bind")! };
    const json = { ...h, "Content-Type": "application/json" };
    const b = (await (await fetch("/api/boards", { method: "POST", headers: json, body: JSON.stringify({ title: "Bound board", template: "blank" }) })).json()) as { id: string };
    const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
    const up = (await (await fetch(`/api/boards/${b.id}/images`, { method: "POST", body: bytes, headers: h })).json()) as { name: string };
    const item = { id: "i1", kind: "image", x: 0, y: 0, w: 120, h: 120, text: up.name };
    await fetch(`/api/boards/${b.id}/changes`, { method: "POST", headers: json, body: JSON.stringify({ upserts: [item] }) });
    return b.id;
  }, PNG.toString("base64"));
  await page.goto(`${BASE}/#/boards/${boardId}`);
  const bimg = page.locator("img.b-img");
  await expect(bimg).toHaveCount(1);
  await expect.poll(() => bimg.evaluate((i: HTMLImageElement) => i.naturalWidth), { timeout: 10_000 }).toBeGreaterThan(0);

  // a download link
  await page.goto(`${BASE}/#/settings/backup`);
  const link = page.getByRole("link", { name: `Download ${made.backup}` });
  await link.waitFor({ timeout: 10_000 });
  const [download] = await Promise.all([page.waitForEvent("download"), link.click()]);
  expect(download.suggestedFilename()).toBe(made.backup);
  expect((await import("node:fs")).statSync((await download.path())!).size).toBeGreaterThan(100);

  // the attack: the same browser visits a page served by another local port; the cookie goes there
  const other = await ctx.newPage();
  await other.goto(`http://127.0.0.1:${EVIL_PORT}/`);
  const stolen = captured.find((c) => c.includes("ppos_device_"));
  expect(stolen, "the capture server should have received the device cookie").toBeTruthy();
  expect(await other.evaluate(() => localStorage.getItem("ppos.bind"))).toBeNull(); // another origin: no secret
  const fresh = await pwRequest.newContext({ extraHTTPHeaders: {} }); // a program replaying what it captured
  const replay = await fresh.get(`${BASE}/api/notes`, { headers: { Cookie: stolen! } });
  expect(replay.status()).toBe(401);
  expect((await replay.json()).code).toBe("bind_required");
  expect((await fresh.get(`${BASE}/api/notes`, { headers: { Cookie: stolen!, "X-PPOS-Bind": "guess" } })).status()).toBe(401);
  expect((await fresh.get(`${BASE}/api/notes/files/x`, { headers: { Cookie: stolen! } })).status()).toBe(401);
  // control: the same cookie WITH the secret only this origin's page has
  expect((await fresh.get(`${BASE}/api/notes`, { headers: { Cookie: stolen!, "X-PPOS-Bind": bind! } })).status()).toBe(200);
  await fresh.dispose();
  expect(errors).toEqual([]);
  await ctx.close();
});

test("a browser paired before bind secrets existed confirms itself once", async ({ browser }) => {
  // a device row as an older version wrote it: a hashed key, no bind secret
  const iid = readFileSync(join(data, "config", "install_id"), "utf8").trim();
  const key = "legacy-device-key-" + "x".repeat(30);
  const file = join(data, "config", "devices.json");
  const rows = JSON.parse(readFileSync(file, "utf8")) as object[];
  rows.push({ id: "legacy01", hash: createHash("sha256").update(key).digest("hex"), paired_at: "2026-01-01T00:00:00+00:00", label: "Old browser" });
  writeFileSync(file, JSON.stringify(rows));

  const ctx = await browser.newContext();
  await ctx.addCookies([{ name: `ppos_device_${iid}`, value: `${iid}.${key}`, url: BASE }]);
  const page = await ctx.newPage();
  await page.goto(BASE);
  await expect(page.getByRole("heading", { name: "Confirm this browser" })).toBeVisible();
  expect((await ctx.request.get(`${BASE}/api/notes`)).status()).toBe(401); // the cookie alone does nothing meanwhile
  await page.getByRole("button", { name: "Confirm this browser" }).click();
  await page.locator(".main").first().waitFor();
  expect(await page.evaluate(() => localStorage.getItem("ppos.bind"))).toBeTruthy();
  await page.reload();
  await page.locator(".main").first().waitFor(); // confirmed: no second question
  // it cannot be confirmed again, not even by a request that looks like the page's own
  const again = await ctx.request.post(`${BASE}/api/pair/bind`, { headers: { Origin: BASE } });
  expect(again.status()).toBe(409);
  await ctx.close();
});

test("N8-1: a link with a junk #ppos-bind fragment never replaces a working secret", async ({ browser }) => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(pairingLink());
  await page.locator(".main").first().waitFor();
  const good = (await page.evaluate(() => localStorage.getItem("ppos.bind")))!;
  expect(good.length).toBeGreaterThan(30);
  // any web page can link here with a made-up secret
  await page.goto(`${BASE}/#ppos-bind=${"Z".repeat(43)}`);
  await page.reload();
  await page.locator(".main").first().waitFor();
  await expect(page.getByRole("heading", { name: /Pair this browser again/ })).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("ppos.bind"))).toBe(good);
  expect(page.url()).not.toContain("ppos-bind"); // the fragment is dropped
  expect((await page.request.get(`${BASE}/api/notes`, { headers: { "X-PPOS-Bind": good } })).status()).toBe(200);
  await ctx.close();
});
