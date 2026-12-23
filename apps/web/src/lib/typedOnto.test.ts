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
});
