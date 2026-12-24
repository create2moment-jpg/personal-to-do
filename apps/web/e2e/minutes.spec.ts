import { expect, test } from "@playwright/test";

test("minutes are made from a meeting's note, a proposed line is taken, and they are kept as a note", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const stamp = Date.now();
  const title = `Release ${stamp}`;
  const meeting = (await (await page.request.post("/api/meetings", { data: { title, start_at: new Date().toISOString(), minutes: 30, people: ["Priya Raman"] } })).json()) as { id: string };
  const note = (await (await page.request.post(`/api/meetings/${meeting.id}/note`, { data: {} })).json()) as { note_id: string };
  const body = "## Notes\n\nsmall talk\n\n## Decisions\n\n- Keep SQLite\n\n## Open points\n\n- [ ] Priya: send numbers by Friday\n";
  expect((await page.request.patch(`/api/notes/${note.note_id}`, { data: { body } })).ok()).toBe(true);
  await page.goto(`/#/notes/${note.note_id}`);
  await page.getByRole("button", { name: "Minutes", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Minutes" });
  const text = dialog.getByRole("textbox", { name: "Minutes text" });
  await expect(text).toContainText("Keep SQLite");
  await expect(text).toContainText("Priya: send numbers by Friday (Priya Raman; until Friday)");
  await expect(text).not.toContainText("small talk");
  // what was left out is said, and can be taken in
  await dialog.getByText("1 line of the note is not in the draft").click();
  await dialog.getByRole("button", { name: "Add: small talk" }).click();
  await expect(text).toContainText("Also noted");
  // with changes, Back stays here and a reload would ask
  await page.evaluate(() => (location.hash = "#/today"));
  await expect(dialog.getByRole("button", { name: "Discard changes and close" })).toBeVisible();
  expect(page.url()).toContain(note.note_id);
  expect(await page.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })))).toBe(true);

  await dialog.getByRole("button", { name: "Propose a summary" }).click();
  const proposal = dialog.getByRole("region", { name: "Proposed summary" });
  await expect(proposal).toContainText("Not shown: 1 line");
  await expect(proposal).not.toContainText("Bob");
  await proposal.getByRole("button", { name: "Accept" }).click();
  await expect(text).toContainText("Summary");

  await dialog.getByRole("button", { name: "Copy for e-mail" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain("- Keep SQLite");
  const download = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Save as a file" }).click();
  expect((await download).suggestedFilename()).toContain(`Release ${stamp}`);
  const saved = page.waitForRequest((r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/notes");
  await dialog.getByRole("button", { name: "Save as a new note" }).click();
  // it says which note it comes from, so that what holds for that one holds for these minutes
  expect(((await saved).postDataJSON() as { copy_of?: string }).copy_of).toBe(note.note_id);
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await expect(page.locator(".ProseMirror").first()).toContainText("Priya: send numbers by Friday");
});
