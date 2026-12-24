import { expect, test, type Page } from "@playwright/test";
import { today } from "./weeks";

/** The meeting page (B-119): a meeting's one note, and what earlier meetings left open. */

const paper = (page: Page) => page.locator(".note-body .ProseMirror");

async function meeting(page: Page, title: string, start: string, people: string[], note = "") {
  const res = await page.request.post("/api/meetings", { data: { title, start_at: start, minutes: 30, people, note, kind: "meeting" } });
  expect(res.status()).toBe(201);
  return (await res.json()) as { id: string };
}

test("Open note makes one note, with last time's open points above it", async ({ page, context }) => {
  const stamp = Date.now();
  const who = `Pat ${stamp}`;
  const old = await meeting(page, `Sync ${stamp}`, new Date(Date.now() - 7 * 86_400_000).toISOString(), [who]);
  const made = (await (await page.request.post(`/api/meetings/${old.id}/note`, { data: {} })).json()) as { note_id: string };
  const note = (await (await page.request.get(`/api/notes/${made.note_id}`)).json()) as { rev: number };
  await page.request.patch(`/api/notes/${made.note_id}`, { data: { body: `- [ ] send the plan ${stamp}\n`, base_rev: note.rev } });
  await meeting(page, `Catch up ${stamp}`, `${today()}T12:00:00Z`, [who], `small box ${stamp}`);

  await page.goto("/#/today");
  const other = await context.newPage();
  await other.goto("/#/today");
  await other.getByRole("button", { name: `Write a note: Catch up ${stamp}` }).waitFor();
  await page.getByRole("button", { name: `Write a note: Catch up ${stamp}` }).click();
  await expect(paper(page).getByText(`small box ${stamp}`)).toBeVisible();
  const url = page.url();
  // the other window still offers to write one: it gets the same note
  await other.getByRole("button", { name: new RegExp(`(Write a|Open) note: Catch up ${stamp}`) }).click();
  await expect(other).toHaveURL(url);
  await other.close();

  const panel = page.getByRole("region", { name: "Meeting" });
  await expect(panel.getByRole("button", { name: "Open from last time (1)" })).toBeVisible();
  await panel.getByRole("checkbox", { name: `Tick: send the plan ${stamp}` }).click();
  await expect(panel.getByRole("button", { name: /Open from last time/ })).toHaveCount(0);
  const after = (await (await page.request.get(`/api/notes/${made.note_id}`)).json()) as { body: string };
  expect(after.body).toBe(`- [x] send the plan ${stamp}\n`);

  // the sign, and a deleted note
  await page.request.delete(`/api/notes/${url.split("/").pop()}`);
  await page.goto("/#/today");
  await page.reload();
  await page.getByRole("button", { name: `Write a note: Catch up ${stamp}` }).click();
  const ask = page.getByRole("dialog", { name: "The note was deleted" });
  await ask.getByRole("button", { name: "Restore it" }).click();
  await expect(page).toHaveURL(url);
  await page.goto("/#/today");
  await page.reload();
  await expect(page.getByRole("button", { name: `Open note: Catch up ${stamp}` })).toBeVisible();
});

test("Prepare makes the next meeting's note, adds to it, and takes that back", async ({ page }) => {
  const stamp = Date.now();
  const who = `Kim ${stamp}`;
  const m = await meeting(page, `Monthly ${stamp}`, new Date(Date.now() + 2 * 86_400_000).toISOString(), [who]);
  const people = (await (await page.request.get("/api/people-overview")).json()) as { id: string; name: string }[];
  const id = people.find((p) => p.name === who)!.id;
  await page.request.patch(`/api/people-overview/${id}`, { data: { talking_points: `- first ${stamp}` } });
  await page.goto(`/#/people/${id}`);
  const put = async () => {
    await page.getByRole("button", { name: "Prepare", exact: true }).click();
    await page.getByRole("dialog", { name: "Prepare" }).getByRole("button", { name: "Put into the note" }).click();
  };
  await put();
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: `Prepared “Monthly ${stamp}` })).toBeVisible();
  const made = (await (await page.request.post(`/api/meetings/${m.id}/note`, { data: {} })).json()) as { note_id: string };
  const body = async () => ((await (await page.request.get(`/api/notes/${made.note_id}`)).json()) as { body: string }).body;
  const before = await body();
  expect(before).toContain(`first ${stamp}`);
  await page.request.patch(`/api/people-overview/${id}`, { data: { talking_points: `- first ${stamp}\n- second ${stamp}` } });
  await page.reload();
  await put();
  const added = page.locator("[data-sonner-toast]").filter({ hasText: "Added to" });
  await expect(added).toBeVisible();
  expect(await body()).toContain(`second ${stamp}`);
  await page.getByRole("dialog", { name: "Prepare" }).getByRole("button", { name: "Close" }).click();
  await added.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(body).toBe(before);
});

test("a locked meeting note offers to take in the small box", async ({ page }) => {
  const stamp = Date.now();
  const password = "office secret 42"; // the same as lock.spec.ts
  const { configured } = (await (await page.request.get("/api/lock")).json()) as { configured: boolean };
  await page.request.post(configured ? "/api/lock/unlock" : "/api/lock/setup", { data: { password } });
  const m = await meeting(page, `Private ${stamp}`, `${today()}T12:00:00Z`, [], `quiet ${stamp}`);
  const made = (await (await page.request.post(`/api/meetings/${m.id}/note`, { data: {} })).json()) as { note_id: string };
  await page.goto(`/#/notes/${made.note_id}`);
  await page.getByRole("button", { name: "Lock", exact: true }).click();
  const panel = page.getByRole("region", { name: "Meeting" });
  await panel.getByRole("button", { name: "Move its text into the note" }).click();
  await expect(panel.getByRole("button", { name: "Move its text into the note" })).toHaveCount(0);
  await expect(paper(page).getByText(`quiet ${stamp}`)).toBeVisible();
  expect(((await (await page.request.get(`/api/meetings/${m.id}`)).json()) as { note: string }).note).toBe("");
  await page.request.post("/api/lock/lock");
});

test("Edit meeting never puts an old text back into the box", async ({ page, context }) => {
  const stamp = Date.now();
  const m = await meeting(page, `Box ${stamp}`, new Date().toISOString(), [], "first words");
  await page.goto("/#/today");
  await page.getByRole("button", { name: `Edit Box ${stamp}` }).first().click();
  const dialog = page.getByRole("dialog", { name: "Edit meeting" });
  await dialog.locator("textarea").fill("typed here");
  await page.request.patch(`/api/meetings/${m.id}`, { data: { note: "typed there" } });
  await dialog.getByRole("button", { name: /Save/ }).click();
  await expect(dialog.getByRole("alert")).toContainText("typed there");
  await expect(dialog.locator("textarea")).toHaveValue("typed here");
  const box = async () => ((await (await context.request.get(`/api/meetings/${m.id}`)).json()) as { note: string }).note;
  expect(await box()).toBe("typed there");
  await dialog.getByRole("button", { name: /Save/ }).click();
  await expect.poll(box).toBe("typed here");
});
