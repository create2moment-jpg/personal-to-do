import { describe, expect, it } from "vitest";
import { BESIDE_KEY, effectiveBeside, loadBeside, pickerMatches, saveBeside, wantsBeside } from "./notesSplit";

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};

describe("beside note memory", () => {
  it("round-trips and clears", () => {
    const s = memory();
    expect(loadBeside(s)).toBeNull();
    saveBeside("n1", s);
    expect(s.getItem(BESIDE_KEY)).toBe("n1");
    expect(loadBeside(s)).toBe("n1");
    saveBeside(null, s);
    expect(loadBeside(s)).toBeNull();
  });
  it("survives blocked storage", () => {
    const bad = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); }, removeItem: () => { throw new Error("blocked"); } };
    expect(loadBeside(bad)).toBeNull();
    expect(() => saveBeside("x", bad)).not.toThrow();
    expect(loadBeside(null)).toBeNull();
  });
});

describe("effectiveBeside", () => {
  it("needs a main note, different from the beside one, outside the graph", () => {
    expect(effectiveBeside("a", "b", "~graph")).toBe("b");
    expect(effectiveBeside("a", "a", "~graph")).toBeNull();
    expect(effectiveBeside(undefined, "b", "~graph")).toBeNull();
    expect(effectiveBeside("~graph", "b", "~graph")).toBeNull();
    expect(effectiveBeside("a", null, "~graph")).toBeNull();
  });
});

describe("picker + clicks", () => {
  it("filters titles and drops the current note", () => {
    const t = [{ id: "1", title: "Alpha" }, { id: "2", title: "Beta plan" }, { id: "3", title: "Plan B" }];
    expect(pickerMatches(t, "2", "plan").map((x) => x.id)).toEqual(["3"]);
    expect(pickerMatches(t, "1", " ").map((x) => x.id)).toEqual(["2", "3"]);
  });
  it("recognises modifier clicks", () => {
    expect(wantsBeside({ ctrlKey: true, metaKey: false })).toBe(true);
    expect(wantsBeside({ ctrlKey: false, metaKey: true })).toBe(true);
    expect(wantsBeside({ ctrlKey: false, metaKey: false, shiftKey: true })).toBe(false);
    expect(wantsBeside({ ctrlKey: false, metaKey: false, shiftKey: true }, true)).toBe(true);
  });
});
