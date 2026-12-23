import { execFileSync } from "node:child_process";
import { expect, type Page, test } from "@playwright/test";

// Export everything as one zip, and printing a week, a review and a note (B-138).
test.use({ serviceWorkers: "block" });
const PASSWORD = "office secret 42"; // the same as lock.spec.ts
test.afterEach(async ({ request }) => void (await request.post("/api/lock/lock")));

// 1x1 PNG
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpN6QAAAABJRU5ErkJggg==", "base64");

/** The zip as Python reads it: every entry is checked, then names and texts. */
const READ = `
import json, sys, zipfile
z = zipfile.ZipFile(sys.argv[1])
assert z.testzip() is None
print(json.dumps({n: z.read(n).decode("utf-8", "replace") for n in z.namelist()}))
`;

async function exported(page: Page): Promise<Record<string, string>> {
  const download = page.waitForEvent("download", { timeout: 60_000 });
  await page.getByRole("button", { name: "Export everything", exact: true }).click();
  if (await page.getByRole("dialog", { name: "The zip is readable by anyone" }).isVisible().catch(() => false)) await page.getByRole("button", { name: "Include them" }).click();
  const file = await (await download).path();
  return JSON.parse(execFileSync("python3", ["-I", "-c", READ, file], { maxBuffer: 1 << 28 }).toString()) as Record<string, string>;
}

test("the zip holds notes, tables, board pictures and PDF; locked things only when asked twice", async ({ page, request }) => {
  test.setTimeout(150_000); // it packs every board the specs before it have made, twice
  const { configured } = (await (await request.get("/api/lock")).json()) as { configured: boolean };
  await request.post(configured ? "/api/lock/unlock" : "/api/lock/setup", { data: { password: PASSWORD } });
  const post = async (url: string, data: object) => (await request.post(url, { data })).json() as Promise<{ id: string; name: string }>;
  const picture = await (await request.post("/api/notes/attachments", { data: PNG })).json();
  await post("/api/notes", { title: "Büro Übersicht", body: `Grüße ![p](${picture.url})` });
  const secret = await post("/api/notes", { title: "Export diary", body: "words nobody may see" });
  await request.post(`/api/notes/${secret.id}/lock`);
  const board = await post("/api/boards", { title: "Roadmap Übersicht" });
  const item = (kind: string, over: object) => ({ id: `${kind}-${Date.now()}`, kind, x: 0, y: 0, w: 160, h: 120, z: 1, text: "", color: null, style: {}, ...over });
  const changed = await request.post(`/api/boards/${board.id}/changes`, {
    data: { upserts: [item("frame", { w: 800, h: 450, z: 0, text: "First slide", style: { notes: "say hello" } }), item("sticky", { x: 100, y: 100, text: "Grüße vom Brett" }), item("drawing", { x: 300, y: 200, w: 90, h: 30, z: 2, text: "0,0 40.5,30 90,12.5", color: "#c2255c", style: { vw: 90, vh: 30, stroke: 3, smooth: 1, pen: "marker" } })], deletes: [] },
  });
  expect(changed.ok(), await changed.text()).toBe(true);
  const hidden = await post("/api/boards", { title: "Hidden board" });
  await request.post(`/api/boards/${hidden.id}/changes`, { data: { upserts: [item("sticky", { text: "plans nobody may see" })], deletes: [] } });
  await request.post(`/api/boards/${hidden.id}/lock`);
  await request.post("/api/lock/lock");

  await page.goto("/#/settings/backup/export-all");
  const open = await exported(page);
  await expect(page.getByText(/^Saved \(/)).toBeVisible();
  const names = Object.keys(open);
  for (const ending of ["pdf", "png", "svg", "txt"]) expect(names).toContain(`boards/Roadmap Übersicht.${ending}`);
  expect(open["boards/Roadmap Übersicht.svg"]).toContain("Grüße vom Brett");
  expect(open["boards/Roadmap Übersicht.svg"]).toContain("#c2255c"); // ink drawn with a pen, also over a slide
  expect(open["boards/Roadmap Übersicht.pdf"]!.startsWith("%PDF-1.4")).toBe(true);
  expect(open["boards/Roadmap Übersicht.txt"]).toContain("say hello");
  expect(names.some((n) => n.startsWith("notes/") && n.endsWith("Büro Übersicht.md"))).toBe(true);
  expect(names.some((n) => n.startsWith("notes/attachments/"))).toBe(true);
  expect(names).toContain("tables/tasks.csv");
  expect(open["index.html"]).toContain("Note: Export diary");
  expect(open["index.html"]).toContain("Board: Hidden board");
  expect(Object.values(open).join("\n")).not.toMatch(/nobody may see/);
  expect(names.filter((n) => n.includes("Hidden"))).toEqual([]);

  // with them: the lock is asked for, then the question
  await page.getByRole("switch", { name: "Include locked notes and boards" }).click();
  await page.getByRole("button", { name: "Export everything", exact: true }).click();
  const unlock = page.getByRole("dialog", { name: "Unlock" });
  await unlock.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await unlock.getByLabel("Password", { exact: true }).press("Enter");
  const question = page.getByRole("dialog", { name: "The zip is readable by anyone" });
  await expect(question).toBeVisible();
  await page.screenshot({ path: process.env.SHOTS ? `${process.env.SHOTS}/question.png` : "test-results/question.png" });
  const download = page.waitForEvent("download", { timeout: 60_000 });
  await question.getByRole("button", { name: "Include them" }).click();
  const file = await (await download).path();
  const all = JSON.parse(execFileSync("python3", ["-I", "-c", READ, file], { maxBuffer: 1 << 28 }).toString()) as Record<string, string>;
  expect(Object.values(all).join("\n")).toContain("words nobody may see");
  expect(all["boards/Hidden board.svg"]).toContain("plans nobody may");
  if (process.env.SHOTS) {
    execFileSync("cp", [file, `${process.env.SHOTS}/export.zip`]);
    await page.screenshot({ path: `${process.env.SHOTS}/settings.png` });
  }
});

test("cancel saves nothing", async ({ page, request }) => {
  await request.post("/api/boards", { data: { title: "Slow to read" } });
  await page.route("**/api/export-all", async (route) => {
    await new Promise((done) => setTimeout(done, 3000));
    await route.continue().catch(() => undefined);
  });
  let downloads = 0;
  page.on("download", () => downloads++);
  await page.goto("/#/settings/backup/export-all");
  await page.getByRole("button", { name: "Export everything", exact: true }).click();
  await expect(page.getByRole("progressbar", { name: "Export progress" })).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByText("Stopped. Nothing was saved.")).toBeVisible();
  await page.waitForTimeout(3500);
  expect(downloads).toBe(0);
});

test("a note, a week and a review print as pages of their own", async ({ page, request }) => {
  await page.addInitScript(() => {
    // the dialog itself cannot be driven: what would be printed is kept instead
    const w = window as unknown as { printed: string[] };
    w.printed = [];
    const keep = () => (window.top as unknown as { printed: string[] }).printed.push(document.body.innerText);
    window.print = keep;
    const append = Node.prototype.appendChild;
    Node.prototype.appendChild = function <T extends Node>(node: T): T {
      const added = append.call(this, node) as T;
      const frame = added as unknown as HTMLIFrameElement;
      if (frame.className === "print-frame") {
        frame.contentWindow!.print = () => void w.printed.push(frame.contentDocument!.body.innerText);
      }
      return added;
    };
  });
  const printed = () => page.evaluate(() => (window as unknown as { printed: string[] }).printed.at(-1) ?? "");
  await page.goto("/#/week");
  await page.getByRole("tab", { name: "Weekly review" }).click();
  await page.getByRole("textbox", { name: "Wins" }).fill("Printed a <b>win</b>");
  await page.getByRole("button", { name: "Print", exact: true }).click();
  await expect.poll(printed).toContain("Printed a <b>win</b>");
  await page.getByRole("tab", { name: "Plan" }).click();
  await page.getByRole("button", { name: "Print", exact: true }).click();
  await expect.poll(printed).toContain("Week ");
  // other tests share this week: leave its review empty, as it was found
  const now = new Date();
  const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  await expect.poll(async () => (await (await request.get(`/api/weeks/${day}`)).json()).plan.review_wins).toContain("Printed a");
  expect((await request.patch(`/api/weeks/${day}`, { data: { review_wins: "" } })).ok()).toBeTruthy();

  const review = (await (await request.post("/api/reviews", { data: { kind: "month", period: "2026-11" } })).json()) as { id: string };
  await request.patch(`/api/reviews/${review.id}`, { data: { highlights: "Shipped the export" } });
  await page.goto(`/#/reviews/${review.id}`);
  await page.getByRole("button", { name: "Print", exact: true }).click();
  await expect.poll(printed).toContain("Shipped the export");

  const note = (await (await request.post("/api/notes", { data: { title: "Print me", body: "one line to print" } })).json()) as { id: string };
  await page.goto(`/#/notes/${note.id}`);
  await page.getByRole("textbox", { name: "Note text" }).getByText("one line to print").waitFor();
  await page.getByRole("button", { name: "Print", exact: true }).click();
  await expect.poll(printed).toContain("one line to print");
  // a dark theme prints in the light colours
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "dark";
    window.dispatchEvent(new Event("beforeprint"));
  });
  await page.emulateMedia({ media: "print" });
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe("light");
  await expect(page.getByRole("button", { name: "History" })).toBeHidden();
  await expect(page.getByRole("textbox", { name: "Note text" }).getByText("one line to print")).toBeVisible();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/note-print.png` });
  await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe("dark");
});
