import type { Page } from "@playwright/test";

/**
 * Go `weeks` ahead on the Week page, to a week no other test uses. The button is pressed inside the page, one press after
 * the other has been drawn; the last one is a real click, so a button that cannot be used still fails the test.
 */
export async function nextWeeks(page: Page, weeks: number): Promise<void> {
  const next = page.getByRole("button", { name: "Next week", exact: true });
  await next.evaluate(async (button, presses) => {
    for (let i = 0; i < presses; i++) {
      (button as HTMLButtonElement).click();
      await new Promise((drawn) => requestAnimationFrame(() => setTimeout(drawn)));
    }
  }, weeks - 1);
  await next.click();
}
