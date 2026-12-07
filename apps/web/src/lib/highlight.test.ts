import { describe, expect, it } from "vitest";
import { snippetParts } from "./highlight";

describe("search snippet highlighting", () => {
  it("document hits: the control characters become matches, and real brackets stay", () => {
    expect(snippetParts("see [1] \u0002Zebrafish\u0003 keyword")).toEqual([
      { text: "see [1] ", hit: false },
      { text: "Zebrafish", hit: true },
      { text: " keyword", hit: false },
    ]);
  });
  it("note hits: [match] is a match, a checkbox is not", () => {
    expect(snippetParts("a [ ] box and [match] here")).toEqual([
      { text: "a [ ] box and ", hit: false },
      { text: "match", hit: true },
      { text: " here", hit: false },
    ]);
  });
  it("never leaves a control character in the text", () => {
    expect(snippetParts("\u0002a\u0003 b \u0002c").map((p) => p.text).join("")).toBe("a b c");
  });
});
