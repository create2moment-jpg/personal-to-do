import { describe, expect, it } from "vitest";
import { typedOnto } from "./takeover";

describe("typed while the text changed elsewhere", () => {
  it("lands beside its words", () => {
    expect(typedOnto("caf´", "café", "new line\ncaf´")).toBe("new line\ncafé");
    expect(typedOnto("one two", "one! two", "zero\none two")).toBe("zero\none! two");
    expect(typedOnto("end", "end é", "top\nend")).toBe("top\nend é");
  });
  it("is the box's text when nothing changed elsewhere", () => expect(typedOnto("a", "ab", "a")).toBe("ab"));
  it("keeps the other text whole where both changed the same place", () => {
    expect(typedOnto("x ´ y", "x é y", "x OTHER y")).toContain("OTHER");
    expect(typedOnto("x ´ y", "x é y", "x OTHER y")).toContain("é");
  });
  it("a composed letter at the very start, with a line added above it", () => {
    expect(typedOnto("´one\ntwo", "éone\ntwo", "NEW top\n´one\ntwo")).toBe("NEW top\néone\ntwo");
  });
  it("random edits: the typed letter is there, and every letter added elsewhere", () => {
    let seed = 7;
    const pick = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let i = 0; i < 20_000; i++) {
      const base = Array.from({ length: pick(9) }, () => "ab\n"[pick(3)]!).join("");
      // typed: a letter that replaces its own accent, or a plain letter
      const at = pick(base.length + 1);
      const [accent, letter] = pick(2) ? ["´", "é"] : ["", "z"];
      const old = base.slice(0, at) + accent + base.slice(at);
      const mine = base.slice(0, at) + letter + base.slice(at);
      const spot = pick(old.length + 1);
      const added = Array.from({ length: 1 + pick(4) }, () => "123ab\n"[pick(6)]!).join("");
      const out = typedOnto(old, mine, old.slice(0, spot) + added + old.slice(spot));
      const count = (s: string) => [...s].sort().join("");
      expect(count(out), JSON.stringify({ old, mine, added, spot, out })).toBe(count(mine + added));
    }
  });
});
