import { Schema } from "@tiptap/pm/model";
import { describe, expect, it } from "vitest";
import { findMath, inMathAt, matchMathAt, serializeText, setupMathParsing } from "./mathScan";

const tex = (s: string) => findMath(s).map((m) => (m.display ? `$$${m.tex}$$` : `$${m.tex}$`));

describe("findMath", () => {
  it("finds inline and display maths with their offsets", () => {
    const s = "Energy $E=mc^2$ and $$\\int_0^1 x\\,dx$$ done";
    const [a, b] = findMath(s);
    expect(s.slice(a!.from, a!.to)).toBe("$E=mc^2$");
    expect(a).toMatchObject({ display: false, tex: "E=mc^2" });
    expect(s.slice(b!.from, b!.to)).toBe("$$\\int_0^1 x\\,dx$$");
    expect(b).toMatchObject({ display: true, tex: "\\int_0^1 x\\,dx" });
  });

  it("leaves money alone", () => {
    expect(tex("It costs $5 and $10.")).toEqual([]);
    expect(tex("$5 and $10, then $x$ too")).toEqual(["$x$"]);
    expect(tex("pay $ 5 $ now")).toEqual([]); // whitespace inside the delimiters
    expect(tex("$x $")).toEqual([]);
    expect(tex("$x$5")).toEqual([]); // closing $ followed by a digit
    expect(tex("a lone $ sign")).toEqual([]);
  });

  it("treats \\$ as a literal dollar", () => {
    expect(tex("\\$x\\$ and $y$")).toEqual(["$y$"]);
    expect(tex("$a\\$b$")).toEqual(["$a\\$b$"]);
  });

  it("handles display maths, spaces and empties", () => {
    expect(tex("$$ x^2 $$")).toEqual(["$$x^2$$"]);
    expect(tex("$$ $$")).toEqual([]);
    expect(tex("$$")).toEqual([]);
    expect(tex("$$a\nb$$")).toEqual(["$$a\nb$$"]);
  });

  it("never reaches into placeholders for code or other nodes", () => {
    expect(tex("$a\u0000\u0000b$")).toEqual([]);
    expect(tex("$a￼b$")).toEqual([]);
  });

  it("matchMathAt only matches at the given offset", () => {
    expect(matchMathAt("ab $x$", 0)).toBeNull();
    expect(matchMathAt("ab $x$", 3)).toMatchObject({ from: 3, to: 6 });
  });
});

describe("markdown parsing", () => {
  it("keeps maths source raw (no escapes, no emphasis) and keeps \\$", async () => {
    const { default: MarkdownIt } = (await import("markdown-it" as string)) as { default: new () => { render: (s: string) => string } };
    const md = new MarkdownIt();
    setupMathParsing(md as never);
    setupMathParsing(md as never); // idempotent
    expect(md.render("a $x\\{1\\}_i * y_j$ b")).toBe("<p>a $x\\{1\\}_i * y_j$ b</p>\n");
    expect(md.render("$$\\int_0^1 x\\,dx$$")).toBe("<p>$$\\int_0^1 x\\,dx$$</p>\n");
    expect(md.render("cost \\$5 *now*")).toBe("<p>cost \\$5 <em>now</em></p>\n");
    expect(md.render("$5 and $10 \\* x")).toBe("<p>$5 and $10 * x</p>\n");
  });
});

describe("markdown serialising", () => {
  const schema = new Schema({
    nodes: { doc: { content: "paragraph+" }, paragraph: { content: "inline*", group: "block" }, text: { group: "inline" } },
    marks: { bold: {} },
  });
  const write = (...parts: [string, boolean?][]) => {
    const p = schema.node(
      "paragraph",
      null,
      parts.map(([t, bold]) => schema.text(t, bold ? [schema.marks.bold!.create()] : [])),
    );
    let out = "";
    // stand-in for the Markdown state: escape like prosemirror-markdown does when asked to
    const state = { text: (t: string, escape = true) => void (out += escape ? t.replace(/[`*\\~[\]_]/g, "\\$&") : t) };
    p.forEach((node, _o, i) => serializeText(state, node, p, i));
    return out;
  };

  it("writes maths unescaped and only what could change meaning escaped", () => {
    expect(write(["a_b $x_{1}\\\\ y$ c_d"])).toBe("a_b $x_{1}\\\\ y$ c_d"); // an underscore inside a word is not emphasis
    expect(write(["$$\\int_0^1 *x*$$"])).toBe("$$\\int_0^1 *x*$$");
    expect(write(["cost \\$5 [x]"])).toBe("cost \\$5 \\[x\\]");
    expect(write(["a < b $c<d$"])).toBe("a < b $c<d$"); // "< " cannot start a tag
    expect(write(["a <b> c"])).toBe("a &lt;b> c"); // this one could
  });

  it("does not treat marked text as maths", () => {
    expect(write(["$a_", true], ["$"])).toBe("$a\\_$");
  });
});

describe("inMathAt (typography must not touch TeX)", () => {
  it("is true inside finished and still-open inline maths, false elsewhere", () => {
    expect(inMathAt("Area $a^$ here", 8)).toBe(true);
    expect(inMathAt("Area $a^2 so far", 9)).toBe(true);
    expect(inMathAt("Price $5 and more", 12)).toBe(false);
    expect(inMathAt("Done $x$ then 1/2", 17)).toBe(false);
    expect(inMathAt("plain -- text", 7)).toBe(false);
  });
});
