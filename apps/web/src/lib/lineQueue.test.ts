import { beforeEach, describe, expect, it, vi } from "vitest";

const stored = new Map<string, string>();
beforeEach(() => {
  stored.clear();
  vi.resetModules();
  vi.stubGlobal("window", {
    localStorage: { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v), removeItem: (k: string) => void stored.delete(k) },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  });
});
const load = () => import("./lineQueue");

describe("the key of a line for a note", () => {
  it("is the same after a reload while the line is not known to be written", async () => {
    const first = (await load()).keyFor("log: rang the bank");
    expect(stored.get("ppos:line-keys")).not.toContain("bank");
    vi.resetModules(); // the page is loaded again
    const q = await load();
    expect(q.keyFor("log: rang the bank")).toBe(first);
    q.doneWith(first);
    expect(stored.has("ppos:line-keys")).toBe(false);
    expect(q.keyFor("log: rang the bank")).not.toBe(first);
  });
  it("is a new one for a second line with the same words", async () => {
    const q = await load();
    expect(q.keyFor("log: ping")).not.toBe(q.keyFor("log: ping"));
  });
});
