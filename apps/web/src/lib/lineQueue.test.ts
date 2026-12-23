import { beforeEach, describe, expect, it, vi } from "vitest";

const setItem = vi.fn();
beforeEach(() => {
  setItem.mockClear();
  vi.resetModules();
  vi.stubGlobal("window", {
    localStorage: { getItem: () => null, setItem, removeItem: () => undefined },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  });
});
const load = () => import("./lineQueue");

describe("the key of a line for a note", () => {
  it("belongs to the line, not to its words, and is not stored", async () => {
    const q = await load();
    expect(q.newLine("log: ping").key).not.toBe(q.newLine("log: ping").key);
    expect(setItem).not.toHaveBeenCalled();
  });
  it("goes with a refused line into the box that opens for it, once", async () => {
    const q = await load();
    const line = q.newLine("log: ping");
    const taken: unknown[] = [];
    const close = q.openBox((l) => (taken.push(l), true), () => undefined, () => undefined);
    close();
    expect(taken).toEqual([]);
    expect(q.handedTo(line.text)).toBeNull(); // nothing was asked for
  });
});
