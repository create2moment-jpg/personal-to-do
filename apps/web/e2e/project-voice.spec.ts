import { expect, test } from "@playwright/test";

// A voice note started on a project's page is filed there (B-179). The words come from a route, as in voice-note.spec.
test.use({ permissions: ["microphone"], launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] } });

test("a voice note started on a project's page is filed in the project", async ({ page }) => {
  await page.request.patch("/api/settings", { data: { speaking: true } });
  await page.route("**/api/speech/text*", (route) =>
    route.fulfill({ status: 200, contentType: "application/x-ndjson", body: [{ part: "otters at dawn" }, { text: "otters at dawn", missed: false }].map((l) => JSON.stringify(l) + "\n").join("") }),
  );
  const s = Math.random().toString(36).slice(2, 8);
  const p = (await (await page.request.post("/api/projects", { data: { name: `Spoken ${s}` } })).json()) as { id: string };
  await page.goto(`/#/project/${p.id}`);
  await expect(page.getByRole("heading", { level: 1, name: `Spoken ${s}` })).toBeVisible();
  await page.keyboard.press("Control+k");
  await page.getByPlaceholder(/^Search, or do/).fill("voice note");
  await page.getByRole("option", { name: "Voice note" }).click();
  const sign = page.getByRole("group", { name: "Voice note" });
  await expect(sign).toContainText("recording");
  await page.waitForTimeout(900);
  await sign.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(page.locator("[data-sonner-toast]", { hasText: "Voice note saved in the project" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Notes" })).toContainText("otters at dawn");
  await page.request.patch("/api/settings", { data: { speaking: false } });
});
