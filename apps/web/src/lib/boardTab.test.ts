// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { claimTabId, holdTab } from "./boardSync";

describe("claimTabId", () => {
  it("keeps the tab's id when this very page already holds it (back on a board after leaving one)", async () => {
    const first = await claimTabId(async () => false);
    holdTab(first);
    // the page's own lock now looks "alive": that must not make it a stranger to itself
    expect(await claimTabId(async () => true)).toBe(first);
  });
});
