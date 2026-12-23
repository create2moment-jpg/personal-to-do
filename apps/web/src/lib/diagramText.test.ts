import { describe, expect, it } from "vitest";
import { type Diagram, MAX_BOXES, parseDiagram, withDirection, writeDiagram } from "./diagramText";

const names = (d: Diagram) => d.nodes.map((n) => n.name);
const arrows = (d: Diagram) => {
  const by = new Map(d.nodes.map((n) => [n.key, n.name]));
  return d.edges.map((e) => `${by.get(e.from)}>${by.get(e.to)}${e.label ? `:${e.label}` : ""}`);
};
const read = (s: string) => parseDiagram(s);
/** What makes two readings the same drawing. */
const graph = (d: Diagram) => ({
  nodes: d.nodes.map((n) => `${n.key}|${n.shape}`).sort(),
  edges: d.edges.map((e) => `${e.from}|${e.to}|${e.label}|${e.dashed}|${e.head}`).sort(),
  direction: d.direction,
});

describe("reading a drawing", () => {
  it("reads arrows, labels and a decision", () => {
    const d = read("Order -> Check -> Ship\nCheck -> Tell customer: no\nCheck?");
    expect(names(d)).toEqual(["Order", "Check?", "Ship", "Tell customer"]);
    expect(arrows(d)).toEqual(["Order>Check?", "Check?>Ship", "Check?>Tell customer:no"]);
    expect(d.nodes[1]!.shape).toBe("diamond");
    expect(d.problems).toEqual([]);
  });
  it("matches names without case and extra spaces", () => {
    const d = read("Pay the  bill -> Done\npay the bill → Archive");
    expect(names(d)).toEqual(["Pay the bill", "Done", "Archive"]);
  });
  it("reads an indented list as a tree", () => {
    const d = read("Company\n  Product\n    Design\n    Build\n  Sales");
    expect(arrows(d)).toEqual(["Company>Product", "Product>Design", "Product>Build", "Company>Sales"]);
  });
  it("reads a bulleted list, and labels under a decision only", () => {
    const d = read("- In stock?\n  - Ship: yes\n  - Order more: no\n- Phase 1: Discovery\n  - Interviews: round 1");
    expect(arrows(d)).toEqual(["In stock?>Ship:yes", "In stock?>Order more:no", "Phase 1: Discovery>Interviews: round 1"]);
  });
  it("reads the plain part of Mermaid", () => {
    const d = read("flowchart LR\nA[Start] --> B{OK?}\nB -->|yes| C\nB -- no --> D((Stop))\nC[Ship it];\nC -.-> D");
    expect(d.direction).toBe("LR");
    expect(names(d)).toEqual(["Start", "OK?", "Ship it", "Stop"]);
    expect(arrows(d)).toEqual(["Start>OK?", "OK?>Ship it:yes", "OK?>Stop:no", "Ship it>Stop"]);
    expect(d.nodes.map((n) => n.shape)).toEqual(["rect", "diamond", "rect", "ellipse"]);
    expect(d.edges[3]!.dashed).toBe(true);
    expect(d.problems).toEqual([]);
  });
  it("leaves brackets in plain names alone", () => {
    expect(names(read("Call Bob (urgent) -> log()\nf(x) -> y"))).toEqual(["Call Bob (urgent)", "log()", "f(x)", "y"]);
  });
  it("keeps quoted arrows and colons in the name", () => {
    const d = read('"a -> b" -> "Step: one"\nTime 10:30 -> Lunch');
    expect(names(d)).toEqual(["a -> b", "Step: one", "Time 10:30", "Lunch"]);
  });
  it("names the line it does not understand and draws the rest", () => {
    const d = read("A -> B\nB ->\nC <- D\nE -> E\nF[oops --> G\nB -> C\nflowchart TD\nsubgraph one");
    expect(d.problems.map((p) => p.line)).toEqual([2, 3, 4, 5, 8]);
    expect(arrows(d)).toEqual(["A>B", "B>C"]);
    expect(d.problems[0]!.text).toBe("B ->");
  });
  it("does not make a box out of a long sentence", () => {
    const d = read("please draw me a nice picture of how we ship things to people\nA -> B");
    expect(d.problems).toHaveLength(1);
    expect(names(d)).toEqual(["A", "B"]);
  });
  it(`stops at ${MAX_BOXES} boxes and says so once`, () => {
    const d = read(Array.from({ length: 90 }, (_, i) => `Step ${i} -> Step ${i + 1}`).join("\n"));
    expect(d.nodes).toHaveLength(MAX_BOXES);
    expect(d.problems).toHaveLength(1);
    expect(d.edges).toHaveLength(MAX_BOXES - 1);
  });
  it("sets and removes the direction line", () => {
    expect(withDirection("A -> B", "LR")).toBe("LR\nA -> B");
    expect(withDirection("LR\nA -> B", "TD")).toBe("TD\nA -> B");
    expect(withDirection("flowchart LR\nA --> B", null)).toBe("flowchart\nA --> B");
    expect(withDirection("TD\nA -> B", null)).toBe("A -> B");
  });
});

// a small repeatable random source
const rand = (seed: number) => () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);

describe("writing a drawing back", () => {
  const WORDS = ["Order", "Check?", "a -> b", "Step: one", '"quoted"', "back\\slash", "(maybe)", "[x]", "{y}", "- dash", "1. one", "LR", "graph", "Ünïcode ✓", "end", "%% no", "a|b", "x; ", "a very long name with many many words in it for one box", "---", "why <- not"];
  it("reading what was written gives the same graph", () => {
    for (let seed = 1; seed <= 300; seed++) {
      const r = rand(seed);
      const n = 1 + Math.floor(r() * (MAX_BOXES - 1));
      const nodes = Array.from({ length: n }, (_, i) => {
        const word = r() < 0.4 ? `${WORDS[Math.floor(r() * WORDS.length)]!} ${i}${r() < 0.2 ? "?" : ""}` : `Box ${i}`;
        const name = word.replace(/\s+/g, " ").trim();
        const shape = /\?$/.test(name) ? "diamond" : (["rect", "rect", "diamond", "ellipse"] as const)[Math.floor(r() * 4)]!;
        return { key: name.toLowerCase().replace(/\s*\?+$/, ""), name, shape } as const;
      });
      const seen = new Set<string>();
      const edges = Array.from({ length: Math.floor(r() * 70) }, () => ({
        from: nodes[Math.floor(r() * n)]!.key,
        to: nodes[Math.floor(r() * n)]!.key,
        label: r() < 0.3 ? ["yes", "no", "a: b", "-> then", 'say "so"'][Math.floor(r() * 5)]! : "",
        dashed: r() < 0.1,
        head: r() > 0.1,
      })).filter((e) => e.from !== e.to && !seen.has(`${e.from}>${e.to}`) && !!seen.add(`${e.from}>${e.to}`));
      const d = { nodes, edges, direction: r() < 0.5 ? null : ("LR" as const) };
      const text = writeDiagram(d);
      const back = read(text);
      expect(back.problems, `seed ${seed}\n${text}`).toEqual([]);
      expect(graph(back), `seed ${seed}\n${text}`).toEqual(graph({ ...d, problems: [] }));
    }
  });
  it("never crashes or hangs on strange input", () => {
    const bits = ["->", "-->", "--", "|", "[", "]", "{", "}", "(", ")", '"', "\\", ":", " ", "  ", "\n", "\t", "A", "b", "?", "<-", "graph", "TD", "&", ";", "-", ".", "=>", "👍", "\u0000", "__proto__", "constructor", "%%"];
    for (let seed = 1; seed <= 1500; seed++) {
      const r = rand(seed);
      const s = Array.from({ length: Math.floor(r() * 120) }, () => bits[Math.floor(r() * bits.length)]!).join("");
      const d = read(s);
      expect(d.nodes.length).toBeLessThanOrEqual(MAX_BOXES);
      read(writeDiagram(d));
    }
    const t = Date.now();
    for (const s of ["-".repeat(100_000), "a -- ".repeat(5000), '"'.repeat(20_000), `${"-- x ".repeat(79)}\n`.repeat(400), "(".repeat(5000), "a->".repeat(3000), "\n".repeat(100_000), " ".repeat(6000)]) read(s);
    expect(Date.now() - t).toBeLessThan(2000);
  });
});
