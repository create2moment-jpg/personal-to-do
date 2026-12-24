import type { Page } from "@playwright/test";

/** Today as the demo workspace has it: late in the evening its date is ahead of UTC, which is what the tests run in. */
export const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }).format(new Date());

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
