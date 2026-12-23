import { describe, expect, it } from "vitest";
import { unreadable } from "./diagramAssist";

describe("what the model wrote", () => {
  it("takes a readable drawing", () => {
    expect(unreadable("A -> B\nB -> C: yes", "")).toBeNull();
    expect(unreadable("Root\n  Leaf", "")).toBeNull();
    expect(unreadable("A\nB\nC", "A\nB")).toBeNull();
  });
  it("refuses prose, nothing and broken lines, and names why", () => {
    expect(unreadable("I am sorry, I cannot draw that.", "")).toMatch("no arrow");
    expect(unreadable("Sure!\nHere you go.", "A -> B")).toMatch("no arrow");
    expect(unreadable("", "")).toMatch("no box");
    expect(unreadable("A -> B\noops ->", "")).toMatch(/^Line 2 "oops ->"/);
  });
});
