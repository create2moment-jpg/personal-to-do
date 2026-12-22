import { describe, expect, it } from "vitest";
import { type BoardItem, fitItemText, textSpec, toSvg } from "./board";
import { cut, hasLook, indentList, isList, type Look, nextPoint, openAt, parseFormat, plainWords, probe, safeHref, setLink, setList, setLook, settle, tick, toAddress } from "./boardFormat";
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
    for (const plain of ["Just words", "2**3 + 4**5", "a ** b ** c", "****", "-5 degrees", "---", "x - y", "__init__", "5 * 3 * 2", "a*b*c", "f(*args, **kw)", "~~", "a ~~ b", "<u>open", "C*, D*", "2024. was good", "*"]) expect(parseFormat(plain)).toBeNull();
    expect(plainWords("**A**\n- [ ] b https://x.org")).toBe("A\nb https://x.org");
    const t = performance.now();
    for (const nasty of ["**a ", "[", "[a](", "https://(", "** ", "- ", "*a ", "*a* ", "<u>", "~~a", "***a*** ", "**<u>~~a "]) parseFormat(`**a** ${nasty.repeat(10_000 / nasty.length)}`);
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

  it("reads looks inside each other, and what crosses or never ends is no format", () => {
    const runs = (t: string) => (parseFormat(t) ?? []).flatMap((p) => p.runs.map((r) => [r.text, Object.keys(r).filter((k) => k !== "text").join("+")]));
    expect(runs("a *b* ***c*** ~~d **e**~~ <u>f</u>")).toEqual([["a ", ""], ["b", "italic"], [" ", ""], ["c", "bold+italic"], [" ", ""], ["d ", "strike"], ["e", "strike+bold"], [" ", ""], ["f", "underline"]]);
    expect(runs("**a *b** c*").map((r) => r[0]).join("")).toBe("a *b c*");
    expect(runs("**https://x.org/a_b** and *[w](https://x.org)*")).toEqual([["https://x.org/a_b", "bold+href"], [" and ", ""], ["w", "italic+href"]]);
    expect(parseFormat("2. two\n  10) ten\n[ ] box")!.map((p) => [p.mark, p.label, p.indent, p.at])).toEqual([["number", "2.", 0, undefined], ["number", "10)", 2, undefined], ["check", undefined, 0, 18]]);
  });

  it("bold, italic, underline and strike on and off keep every other character and the selection", () => {
    const flip = (m: string, look: Look = "bold") => {
      const x = s(m);
      return show(setLook(x, look, !hasLook(x, look)));
    };
    expect(flip("a |big trip| here")).toBe("a **|big trip|** here");
    expect(flip("a **|big trip|** here")).toBe("a |big trip| here");
    expect(flip("a |**big trip**| here")).toBe("a |big trip| here");
    expect(flip("**big |trip|**")).toBe("**big** |trip|");
    expect(flip("|a **b** c|")).toBe("**|a b c|**");
    expect(flip("|- [ ] one\n\n- two |")).toBe("- [ ] **|one**\n\n- **two** |");
    expect(flip("| |")).toBe("| |");
    expect(flip("**a |b| c**", "italic")).toBe("**a *|b|* c**");
    expect(flip("|a| b", "underline")).toBe("<u>|a|</u> b");
    expect(flip("***|a|***", "bold")).toBe("*|a|*");
    expect(flip("w|or|d", "italic")).toBe("*w|or|d*");
    expect(flip("|see [w](https://x.org) now|", "strike")).toBe("~~|see [w](https://x.org) now|~~");
    // whatever is done, the words stay
    const text = "Trip **to *Lisbon* soon** <u>now</u> 2**3 ~~old~~ [w](https://x.org) * x";
    const words = plainWords(text);
    for (let a = 0; a < text.length; a += 3)
      for (const look of ["bold", "italic", "underline", "strike"] as const)
        for (const on of [true, false]) {
          const r = setLook({ text, start: a, end: a + 11 }, look, on);
          expect(plainWords(r.text)).toBe(words);
          if (on && r.text !== text) expect(hasLook(r, look)).toBe(true);
        }
  });

  it("cutting and breaking lines never leaves half of a mark, and only the chosen characters go", () => {
    const c = (m: string) => show(cut(s(m)));
    expect(c("a **b|ig** x|y")).toBe("a **b|**y");
    expect(c("a |**big**| y")).toBe("a | y");
    expect(c("a **|big|** y")).toBe("a | y");
    expect(c("**a|b** c\nd *e|f*")).toBe("**a|**f");
    expect(c("a|b\n- |two")).toBe("a|two");
    expect(c("- |one|")).toBe("- |");
    expect(c("see [the |plan|](https://x.org)")).toBe("see [the ](https://x.org)|");
    expect(c("x|yz|")).toBe("x|");
    expect(show(openAt(s("**tw|o** x")))).toBe("**tw**|**o** x");
    expect(show(openAt(s("**two|**")))).toBe("**two**|");
    const text = "Trip **to *Lisbon* soon** 2**3 [w](https://x.org)\n- <u>now *or*</u> ~~old~~ * x";
    const flat = (t: string) => plainWords(t).replace(/[\s*]/g, "");
    for (let a = 0; a < text.length; a++)
      for (let b = a + 1; b < text.length; b += 2) {
        const r = cut({ text, start: a, end: b });
        const [before, after] = [flat(r.text.slice(0, r.start)), flat(r.text.slice(r.start))];
        expect(before.length + after.length).toBeLessThanOrEqual(text.length);
        expect(flat(r.text).startsWith("Trip".slice(0, Math.min(4, a)))).toBe(true);
        if (b < text.length) expect(flat(r.text).endsWith("x")).toBe(true);
      }
  });

  it("a space next to a mark while typing does not take the look away, and ends up outside", () => {
    expect(probe("**big **", 6)).toBe("**bigx**");
    expect(probe("**big **", 3)).toBe("**big **");
    expect(settle("**big ** a")).toBe("**big**  a");
    expect(settle("a ~~ b~~ *c *")).toBe("a  ~~b~~ *c* ");
    for (const t of ["5 * 3 * 2", "a ** b", "**ok** *x*", "* a", "f(*args, **kw)"]) expect(settle(t)).toBe(t);
  });

  it("makes links, only safe ones, and changes the address of one", () => {
    expect(["x.org/a", "ana@x.org", "http://x.org", "javascript:alert(1)", "two words", "https://x.org/a(b)"].map(toAddress)).toEqual(["https://x.org/a", "mailto:ana@x.org", "http://x.org/", null, null, "https://x.org/a%28b%29"]);
    expect(setLink(s("see |the plan| now"), "https://x.org/").text).toBe("see [the plan](https://x.org/) now");
    expect(setLink(s("see |"), "https://x.org/").text).toBe("see https://x.org/");
    expect(setLink(s("see [the p|lan](https://old.org) now"), "https://x.org/").text).toBe("see [the plan](https://x.org/) now");
  });

  it("lists on and off, and Enter goes on with the list", () => {
    const list = (m: string, kind: "bullet" | "number" | "check") => {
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
    expect(list("|a\nb|", "number")).toBe("1. |a\n2. b|");
    expect(show(nextPoint(s("1. a|\n2. b\n3. c\n9. d"))!)).toBe("1. a\n2. |\n3. b\n4. c\n9. d");
    expect(show(indentList(s("- a\n- b|"), 1)!)).toBe("- a\n  - b|");
    expect(show(indentList(s("  1. b|"), -1)!)).toBe("1. b|");
    expect(indentList(s("b|"), 1)).toBeNull();
    expect(nextPoint(s("a|"))).toBeNull();
    expect(nextPoint(s("|- a"))).toBeNull();
  });

  it("wraps runs without losing a word, and exports what the board shows", () => {
    const w = (t: string, r: { bold?: boolean }) => t.length * (r.bold ? 10 : 5);
    const lines = wrapRuns([{ text: "one two " }, { text: "three", bold: true }, { text: " fourfourfourfour" }], 50, w).map((l) => l.map((r) => (r.bold ? `*${r.text}*` : r.text)).join(""));
    expect(lines).toEqual(["one two", "*three*", "fourfourfo", "urfour"]);
    const text = "Trip **soon**\n- [x] Book & pay\n- [ ] Pack\nhttps://x.org";
    const svg = toSvg([sticky(text, { align: "right" })], {}, "t");
    expect(svg).toContain('Trip <tspan font-weight="700">soon</tspan>');
    expect(svg).toContain('<tspan text-decoration="line-through">Book &amp; pay</tspan>');
    expect(svg).not.toContain("**");
    expect(svg).not.toContain("[x]");
    expect(svg.match(/text-anchor="end"/g)).toHaveLength(2); // the list keeps its place behind the boxes
    const own = toSvg([{ ...sticky("1. *a*\n~~b~~ <u>c</u>", { font: "serif", textColor: "red", valign: "bottom", size: "xl" }) }], {}, "t");
    expect(own).toMatch(/<g clip-path="[^"]+" font-family="[^"]*Georgia/);
    expect(own).toContain('fill="#A61B12">1.</text>');
    expect(own).toContain('<tspan font-style="italic">a</tspan>');
    expect(own).toContain('<tspan text-decoration="line-through">b</tspan> <tspan text-decoration="underline">c</tspan>');
    expect(own).toContain('font-size="32"');
    // plain text on an old board: `size` was never its size, so it stays as it was
    const plain = (style: BoardItem["style"]) => textSpec({ ...sticky("a", style), kind: "text" });
    expect([plain({ size: "l" }).base, plain({ textSize: "l" }).base, plain({ textSize: "xl" }).base, plain({}).base]).toEqual([17, 22, 32, 17]);
    expect(fitItemText(sticky("no format at all"))).not.toHaveProperty("rich"); // drawn as before
  });
});
