/** Settings → Backup & Data → Free up space (B-093). */
import { existsSync, readFileSync, readdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const PASSWORD = "office secret 42"; // the same as lock.spec.ts: the specs share one server
const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true });
};

async function picture(page: Page, colour: string): Promise<Buffer> {
  await page.goto("/");
  const url = await page.evaluate((colour) => {
    const c = document.createElement("canvas");
    c.width = 320;
    c.height = 200;
    const g = c.getContext("2d")!;
    g.fillStyle = colour;
    g.fillRect(0, 0, 320, 200);
    g.fillStyle = "#fff";
    g.font = "48px sans-serif";
    g.fillText(colour, 40, 115);
    return c.toDataURL("image/png");
  }, colour);
  return Buffer.from(url.split(",")[1]!, "base64");
}
const upload = async (request: APIRequestContext, data: Buffer, filename?: string) =>
  (await (await request.post(`/api/notes/attachments${filename ? `?filename=${filename}` : ""}`, { data })).json()) as { name: string; url: string };

/** As if it had been uploaded two days ago. */
function age(name: string) {
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) walk(path);
      else if (entry === name) utimesSync(path, Date.now() / 1000 - 172800, Date.now() / 1000 - 172800);
    }
  };
  // the server's throwaway folder (scripts/e2e-server.sh); only this file of ours is touched, wherever it is
  for (const data of readdirSync(tmpdir())) if (data.startsWith("ppos-e2e-") && existsSync(join(tmpdir(), data, "note-files"))) walk(join(tmpdir(), data, "note-files"));
}

/** As if the look that found it unused had been two days ago. */
function lookedLongAgo(names: string[]) {
  for (const data of readdirSync(tmpdir()).filter((d) => d.startsWith("ppos-e2e-"))) {
    const file = join(tmpdir(), data, "config", "unused-since.json");
    if (!existsSync(file)) continue;
    const record = JSON.parse(readFileSync(file, "utf8")) as { seen: Record<string, [number, string, number]> };
    for (const name of names) {
      const seen = record.seen[`note-files/${name}`];
      if (seen) record.seen[`note-files/${name}`] = [seen[0] - 172800, seen[1], seen[2] - 172800];
    }
    writeFileSync(file, JSON.stringify(record));
  }
}

test("nothing is ticked, only what is ticked goes, and what is used again stays", async ({ page, request }) => {
  const s = (await (await request.get("/api/lock")).json()) as { configured: boolean };
  expect((await request.post(`/api/lock/${s.configured ? "unlock" : "setup"}`, { data: { password: PASSWORD } })).ok()).toBe(true);
  const made = [];
  for (const colour of ["#b91c1c", "#1d4ed8", "#15803d"]) made.push(await upload(request, await picture(page, colour)));
  made.push(await upload(request, Buffer.from(`%PDF-1.4 ${Date.now()}`), "report.pdf"));
  made.forEach((m) => age(m.url.split("/").pop()!));
  const [red, blue, green] = made as [{ url: string }, { url: string }, { url: string }, { url: string }];

  await page.goto("/#/settings/backup");
  const card = page.getByRole("region", { name: "Free up space" });
  await expect(card.getByTestId("space-lines")).toContainText("Backups");
  await card.getByRole("button", { name: "Look for unused pictures and files" }).click();
  // the first look only writes down what nothing uses
  await expect(card.getByTestId("unused-count")).toContainText("more can be removed from tomorrow");
  lookedLongAgo(made.map((m) => m.url.split("/").pop()!));
  await card.getByRole("button", { name: "Look again" }).click();
  await expect(card.getByTestId("unused-count")).toContainText("that nothing uses");
  await expect(card.getByRole("checkbox", { checked: true })).toHaveCount(0);
  await expect(card.getByRole("button", { name: "Remove…" })).toBeDisabled();
  await card.scrollIntoViewIfNeeded();
  await shot(page, "free-space-light");
  await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
  await page.waitForTimeout(600);
  await shot(page, "free-space-dark");

  const tick = async (url: string) => {
    const box = card.locator("li", { has: page.locator(`img`) });
    await expect(box.first()).toBeVisible();
    // the newest come first: the picture is found by what it shows
    for (const li of await box.all()) {
      const same = await li.locator("img").evaluate(async (img: HTMLImageElement, url) => {
        const [a, b] = await Promise.all([fetch(img.src).then((r) => r.arrayBuffer()), fetch(url).then((r) => r.arrayBuffer())]);
        return a.byteLength === b.byteLength && new Uint8Array(a).every((v, i) => v === new Uint8Array(b)[i]);
      }, url);
      if (same) return li.getByRole("checkbox").check();
    }
    throw new Error("not listed");
  };
  await tick(red.url);
  await tick(blue.url);
  // used again after the list was made
  await request.post("/api/notes", { data: { title: `Kept ${Date.now()}`, body: `![x](${blue.url})` } });
  await card.getByRole("button", { name: "Remove 2 files…" }).click();
  const dialog = page.getByRole("dialog", { name: "Remove 2 files for good?" });
  await expect(dialog).toContainText("Backups made before still have them");
  await shot(page, "free-space-asked");
  await dialog.getByRole("button", { name: "Remove for good" }).click();
  await expect(card.getByText("1 file stayed, being used again")).toBeVisible();
  expect((await request.get(red.url)).status()).toBe(404);
  expect((await request.get(blue.url)).status()).toBe(200);
  expect((await request.get(green.url)).status()).toBe(200);

  // with something locked and the lock closed, nothing is listed
  await request.post("/api/notes", { data: { title: "Sealed", body: "x", locked: true } });
  expect((await request.post("/api/lock/lock")).ok()).toBe(true);
  await card.getByRole("button", { name: "Look again" }).click();
  await expect(card.getByRole("button", { name: "Unlock and look" })).toBeVisible();
  await expect(card.getByRole("checkbox")).toHaveCount(0);
});
