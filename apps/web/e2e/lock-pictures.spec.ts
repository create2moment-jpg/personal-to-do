import { expect, test } from "@playwright/test";

const PASSWORD = "office secret 42";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGMwSJgARAwQCgAeDgSBHTXVHgAAAABJRU5ErkJggg==", "base64");
/** The same picture with other bytes at the end: a new one for the app. */
const picture = (n: number) => Buffer.concat([PNG, Buffer.from(`${Date.now()}-${n}`)]);

test("lock: pictures of a locked note open with it, and the message says which stay readable", async ({ page, request }) => {
  const upload = async (n: number) => (await (await request.post("/api/notes/attachments", { data: picture(n), headers: { "Content-Type": "application/octet-stream" } })).json()).url as string;
  const [own, shared] = [await upload(1), await upload(2)];
  const status = (await (await request.get("/api/lock")).json()) as { configured: boolean };
  await (status.configured ? request.post("/api/lock/unlock", { data: { password: PASSWORD } }) : request.post("/api/lock/setup", { data: { password: PASSWORD } }));
  await request.post("/api/notes", { data: { title: "Also open", body: `![s](${shared})` } });
  const note = await (await request.post("/api/notes", { data: { title: "With pictures", body: `One\n\n![a](${own})\n\n![b](${shared})` } })).json();
  const shown = () => page.locator(".ProseMirror img").evaluateAll((all) => all.filter((i) => (i as HTMLImageElement).complete && (i as HTMLImageElement).naturalWidth > 0).length);

  await page.goto(`/#/notes/${note.id}`);
  await expect.poll(shown).toBe(2);
  await page.getByRole("button", { name: "Lock", exact: true }).click();
  await expect(page.getByText("1 picture or file is also used in things that are not locked and stays readable.")).toBeVisible();
  await page.reload();
  await expect.poll(shown).toBe(2);
  expect((await request.get(own)).headers()["cache-control"]).toBe("no-store");

  await page.locator(".lock-indicator").click();
  await expect(page.getByRole("region", { name: "Locked note" })).toBeVisible();
  expect((await request.get(own)).status()).toBe(423);
  expect((await request.get(shared)).status()).toBe(200);

  await page.getByRole("region", { name: "Locked note" }).getByRole("button", { name: "Unlock" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Password").fill(PASSWORD);
  await dialog.getByRole("button", { name: "Unlock" }).click();
  await expect.poll(shown).toBe(2);
  await page.getByRole("button", { name: "Remove lock" }).click();
  await expect(page.getByText("Lock removed")).toBeVisible();
  expect((await request.get(own)).headers()["cache-control"]).toBe("private, no-cache");
  await request.post("/api/lock/lock"); // the files after this one use the same app
});
