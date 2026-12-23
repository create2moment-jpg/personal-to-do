import { describe, expect, it } from "vitest";
import { takeIn } from "./diagramMerge";
import { parseDiagram, removeBoxes } from "./diagramText";

const said = (text: string) => parseDiagram(text).edges.map((e) => `${e.from}>${e.to}${e.label ? `:${e.label}` : ""}`).sort();
const gone = (...names: string[]) => new Set(names);

describe("taking out of a text only what is gone", () => {
  it("leaves remarks, half-typed and unknown lines as they are", () => {
    const text = "%% my remark\nA -> B\nB ->\nsubgraph x\nC -> B";
    expect(removeBoxes(text, gone("a"))).toBe("%% my remark\nB ->\nsubgraph x\nC -> B");
  });
  it("cuts a chain, keeping arrows, labels and ids", () => {
    expect(removeBoxes("A -> B -> C: yes -> D", gone("b"))).toBe("A\nC -> D");
    expect(removeBoxes("A -> B: no -> C -> D", gone("d"))).toBe("A -> B: no -> C");
    expect(removeBoxes("graph TD\nx[Start] --> y[Mid] -->|ok| z[End]\nz --> w[More]", gone("mid"))).toBe("graph TD\nx[Start]\nz[End]\nz --> w[More]");
    expect(removeBoxes("A -> B -> C", new Set(), gone("b\u0000c"))).toBe("A -> B\nC");
  });
  it("moves the branches of a removed parent to the end, on their own", () => {
    const tree = "Root\n  One\n    Leaf\n  Two\n%% end";
    const left = removeBoxes(tree, gone("one"));
    expect(left).toBe("Root\n  Two\n%% end\nLeaf");
    expect(said(left)).toEqual(["root>two"]);
    expect(removeBoxes("Ok?\n  Ship: yes\n    Bill", gone("ok"))).toBe("Ship\n  Bill");
  });
  it("keeps boxes over the limit", () => {
    const text = Array.from({ length: 70 }, (_, i) => `N${i}`).map((n) => `  ${n}`).join("\n");
    const left = removeBoxes(`Top\n${text}`, gone("n3"));
    expect(left.split("\n")).toHaveLength(70);
    expect(left).toContain("  N69");
  });
});

describe("taking in another window's changes", () => {
  it("adds their new lines and takes out their removed boxes, and touches nothing else", () => {
    const mine = "A -> B\nB -> C\n%% note\nA -> Mine\nhalf ->";
    const merged = takeIn(mine, "A -> B\nB -> C", "A -> B: yes\nB -> Theirs");
    expect(merged.startsWith("A -> B\n")).toBe(true);
    expect(merged).toContain("%% note\nA -> Mine\nhalf ->");
    expect(said(merged)).toEqual(["a>b:yes", "a>mine", "b>theirs"]);
    expect(takeIn(mine, "A -> B", "A -> B")).toBe(mine);
  });
  it("carries over an arrow they took away and a label they cleared", () => {
    expect(said(takeIn("A -> B\nB -> C\nA -> C", "A -> B\nB -> C\nA -> C", "A -> B\nB -> C"))).toEqual(["a>b", "b>c"]);
    expect(said(takeIn("A -> B: yes\nB -> C", "A -> B: yes\nB -> C", "A -> B\nB -> C"))).toEqual(["a>b", "b>c"]);
    expect(said(takeIn("A -> B: mine\nB -> C", "A -> B: yes\nB -> C", "A -> B\nB -> C"))).toEqual(["a>b:mine", "b>c"]);
  });
});

describe("a list under an arrow line that loses a box", () => {
  it("gets no arrow nobody wrote", () => {
    for (const [text, name] of [["Ann -> H\n  Bob?", "h"], ["P\nAnn -> H\n  Bob?", "h"], ["P\nP -> Ann\nAnn -> H\n  Bob?\n    Cy", "h"]] as const) {
      const left = removeBoxes(text, gone(name));
      const before = said(text);
      expect(said(left).filter((e) => !before.includes(e))).toEqual([]);
      expect(parseDiagram(left).nodes.map((n) => n.key).sort()).toEqual(parseDiagram(text).nodes.map((n) => n.key).filter((k) => k !== name).sort());
    }
  });
});
