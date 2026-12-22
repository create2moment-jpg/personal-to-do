import { describe, expect, it } from "vitest";
import { type BoardItem, fitItemText, toSvg } from "./board";
import { isBold, isList, nextPoint, parseFormat, plainWords, safeHref, setBold, setList, tick } from "./boardFormat";
import { wrapRuns } from "./boardText";

const s = (marked: string) => {
  const start = marked.indexOf("|");
  const end = marked.indexOf("|", start + 1);
  return { text: marked.replace(/\|/g, ""), start, end: end < 0 ? start : end - 1 };
};
const show = (r: { text: string; start: number; end: number }) => (r.start === r.end ? `${r.text.slice(0, r.start)}|${r.text.slice(r.start)}` : `${r.text.slice(0, r.start)}|${r.text.slice(r.start, r.end)}|${r.text.slice(r.end)}`);
const sticky = (text: string, style: BoardItem["style"] = {}): BoardItem => ({ id: "a", kind: "sticky", x: 0, y: 0, w: 200, h: 200, z: 1, text, color: null, style, ref_type: null, ref_id: null, from_id: null, to_id: null });

describe("formatted text on a board (B-058)", () => {
  it("reads bold, points, boxes and links; what is no format stays as it is written", () => {
    expect(parseFormat("Plan **the trip** now\n  - [x] Book\n* Pack\n")).toEqual([
      { mark: null, indent: 0, runs: [{ text: "Plan " }, { text: "the trip", bold: true }, { text: " now" }] },
      { mark: "check", indent: 2, done: true, at: 27, runs: [{ text: "Book" }] },
      { mark: "bullet", indent: 0, runs: [{ text: "Pack" }] },
      { mark: null, indent: 0, runs: [] },
    ]);
    for (const plain of ["Just words", "2**3 + 4**5", "a ** b ** c", "****", "-5 degrees", "---", "x - y", "[ ] no point", "__init__ *one*"]) expect(parseFormat(plain)).toBeNull();
    expect(plainWords("**A**\n- [ ] b https://x.org")).toBe("A\nb https://x.org");
    const t = performance.now();
    for (const nasty of ["**a ", "[", "[a](", "https://(", "** ", "- "]) parseFormat(`**a** ${nasty.repeat(10_000 / nasty.length)}`);
    expect(performance.now() - t).toBeLessThan(1500);
  });

  it("links only to http, https and mailto", () => {
    const links = (t: string) => (parseFormat(t) ?? []).flatMap((p) => p.runs.filter((r) => r.href).map((r) => [r.text, r.href]));
    expect(links("See (https://x.org/a_(b)), or [the plan](https://x.org/p?q=1&r=2). mailto:ana@x.org!")).toEqual([
      ["https://x.org/a_(b)", "https://x.org/a_(b)"],
      ["the plan", "https://x.org/p?q=1&r=2"],
      ["mailto:ana@x.org", "mailto:ana@x.org"],
    ]);
    for (const bad of ["javascript:alert(1)", "[x](javascript:alert(1))", "[x](data:text/html,1)", "file:///etc/passwd", "https://", "[x](//evil.org)", "vbscript:x"]) expect(links(bad)).toEqual([]);
    for (const bad of [" javascript:alert(1)", "java\nscript:alert(1)", "blob:https://x.org/1", "https:x"]) expect(safeHref(bad)).toBeNull();
  });

  it("a tick changes one character, and nothing when the box is no longer there", () => {
    const text = "Pack\n- [ ] boots\n- [X] map";
    const at = parseFormat(text)!.map((p) => p.at);
    expect(tick(text, at[1]!)).toBe("Pack\n- [x] boots\n- [X] map");
    expect(tick(text, at[2]!)).toBe("Pack\n- [ ] boots\n- [ ] map");
    expect(tick("Other words now", at[1]!)).toBe("Other words now");
  });

  it("bold on and off keeps every other character and the selection", () => {
    const bold = (m: string) => {
      const x = s(m);
      return show(setBold(x, !isBold(x)));
    };
    expect(bold("a |big trip| here")).toBe("a **|big trip|** here");
    expect(bold("a **|big trip|** here")).toBe("a |big trip| here");
    expect(bold("a |**big trip**| here")).toBe("a |big trip| here");
    expect(bold("**big |trip|**")).toBe("**big** |trip|");
    expect(bold("|a **b** c|")).toBe("**|a b c|**");
    expect(bold("|- [ ] one\n\n- two |")).toBe("- [ ] **|one**\n\n- **two| **".replace("two| **", "two** |"));
    expect(bold("| |")).toBe("**| |**".replace(/\*/g, ""));
  });

  it("lists on and off, and Enter goes on with the list", () => {
    const list = (m: string, kind: "bullet" | "check") => {
      const x = s(m);
      return show(setList(x, isList(x, kind) ? null : kind));
    };
    expect(list("one\n  t|wo\n\nth|ree", "check")).toBe("one\n  - [ ] t|wo\n\n- [ ] th|ree");
    expect(list("|- [x] a\n- b|", "bullet")).toBe("- |a\n- b|");
    expect(list("|- a\n* b|", "bullet")).toBe("|a\nb|");
    expect(list("|", "bullet")).toBe("- |");
    expect(show(nextPoint(s("- [x] a|"))!)).toBe("- [x] a\n- [ ] |");
    expect(show(nextPoint(s("  * a| b"))!)).toBe("  * a\n  * | b");
    expect(show(nextPoint(s("- a\n- |"))!)).toBe("- a\n|");
    expect(nextPoint(s("a|"))).toBeNull();
    expect(nextPoint(s("|- a"))).toBeNull();
  });

  it("wraps runs without losing a word, and exports what the board shows", () => {
    const w = (t: string, b: boolean) => t.length * (b ? 10 : 5);
    const lines = wrapRuns([{ text: "one two " }, { text: "three", bold: true }, { text: " fourfourfourfour" }], 50, w).map((l) => l.map((r) => (r.bold ? `*${r.text}*` : r.text)).join(""));
    expect(lines).toEqual(["one two", "*three*", "fourfourfo", "urfour"]);
    const text = "Trip **soon**\n- [x] Book & pay\n- [ ] Pack\nhttps://x.org";
    const svg = toSvg([sticky(text, { align: "right" })], {}, "t");
    expect(svg).toContain('Trip <tspan font-weight="700">soon</tspan>');
    expect(svg).toContain('<tspan text-decoration="line-through">Book &amp; pay</tspan>');
    expect(svg).not.toContain("**");
    expect(svg).not.toContain("[x]");
    expect(svg.match(/text-anchor="end"/g)).toHaveLength(2); // the list keeps its place behind the boxes
    expect(fitItemText(sticky("no format at all"))).not.toHaveProperty("rich"); // drawn as before
  });
});
