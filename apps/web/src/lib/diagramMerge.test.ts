import { describe, expect, it } from "vitest";
import { mergeDrawings } from "./diagramMerge";
import { parseDiagram } from "./diagramText";

const said = (text: string) => parseDiagram(text).edges.map((e) => `${e.from}>${e.to}${e.label ? `:${e.label}` : ""}`).sort();

describe("two changes to one drawing's text", () => {
  it("takes the other's when mine is untouched", () => {
    expect(mergeDrawings("A -> B", "A -> B -> C", "A -> B")).toBe("A -> B -> C");
    expect(mergeDrawings("A -> B", "A -> B", "A -> X")).toBe("A -> X");
  });
  it("keeps both: their new and removed boxes, and my own change", () => {
    const merged = mergeDrawings("A -> B\nB -> C", "A -> B: yes\nB -> Theirs", "A -> B\nB -> C\nA -> Mine");
    expect(said(merged)).toEqual(["a>b:yes", "a>mine", "b>theirs"]);
  });
});
