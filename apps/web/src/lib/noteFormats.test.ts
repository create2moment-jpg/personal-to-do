// @vitest-environment jsdom
import { Editor } from "@tiptap/core";
import { DOMParser as PMDOMParser, type Mark, type Node as PMNode } from "@tiptap/pm/model";
import StarterKit from "@tiptap/starter-kit";
import { Markdown } from "tiptap-markdown";
import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { ALIGN_VALUES, COLOR_CSS, FONT_CSS, FORMAT_MARKS, FormatsOnly, joinBlanks, SIZE_CSS, withoutFormats } from "./noteFormats";
import { guardMarkdown } from "./noteGuard";
import { noteExtensions } from "./noteMarkdown";
import { COLORS, FONTS, SIZES } from "./textFormat";

const ed = new Editor({ extensions: noteExtensions(), content: "" });
afterAll(() => ed.destroy());
const md = () => (ed.storage as unknown as { markdown: { getMarkdown: () => string } }).markdown.getMarkdown().trimEnd();
const load = (src: string) => ed.commands.setContent(guardMarkdown(src), false);
/** What a note holds after it is opened and saved. */
const rt = (src: string) => (load(src), md());
const marks = (doc: PMNode = ed.state.doc) => {
  const out: string[] = [];
  doc.descendants((n) => void (n.isText && n.marks.length && out.push(`${n.text}:${n.marks.map((m) => m.attrs.value ?? m.type.name).join("+")}`)));
  return out;
};
const atoms = () => {
  let n = 0;
  ed.state.doc.descendants((x) => void (/^raw/.test(x.type.name) && n++));
  return n;
};

const MIXES = Number(process.env.FORMAT_MIXES ?? 120); // many more at night

const TAGS = [
  "<u>",
  ...Object.values(COLOR_CSS).map((c) => `<span style="color: ${c}">`),
  ...Object.values(FONT_CSS).map((c) => `<span style="font-family: ${c}">`),
  ...Object.values(SIZE_CSS).map((c) => `<span style="font-size: ${c}">`),
];
const close = (tag: string) => (tag === "<u>" ? "</u>" : "</span>");
const align = (a: string, text: string) => `<span style="display: block; text-align: ${a}">${text}</span>`;

describe("formats in a note's Markdown", () => {
  it("knows every colour, font and size of the toolbar", () => {
    expect(Object.keys(COLOR_CSS)).toEqual(COLORS.map((c) => c.id));
    expect(["sans", ...Object.keys(FONT_CSS)]).toEqual(FONTS.map((c) => c.id));
    expect(Object.keys(SIZE_CSS)).toEqual(SIZES.map((c) => c.id));
  });

  it("every format alone is read as formatting and written back the same, wherever it stands", () => {
    for (const tag of TAGS) {
      const x = `${tag}word${close(tag)}`;
      for (const src of [
        x,
        `a ${x} b`,
        `a${x}b.`,
        `# ${x}`,
        `## Plan ${x}`,
        `- ${x}\n- two ${x}\n  - ${x}`,
        `1. ${x}\n2. b`,
        `- [ ] ${x}\n- [x] done ${x}`,
        `> ${x} said`,
        `> [!tip] Name ${x}\n> body ${x}`,
        `| ${x} | b |\n| --- | :---: |\n| 1 | two ${x} |`,
        `${tag}**bold**${close(tag)}, ${tag}*it* and ~~s~~${close(tag)}`,
        `${tag}[text](https://example.com)${close(tag)} and ${tag}[[Garden|it]]${close(tag)}`,
        `one\n${x}\nthree  \n${x}`,
      ]) {
        expect(rt(src)).toBe(src);
        expect(atoms(), src).toBe(0);
        expect(marks().some((m) => /word|bold|text|Garden/.test(m)), src).toBe(true);
      }
    }
  });

  it("alignment keeps the line a paragraph, a heading or a list item", () => {
    for (const a of ALIGN_VALUES)
      for (const src of [
        align(a, "words **bold** [[Garden]]"),
        `# ${align(a, "Title")}\n\ntext`,
        `### ${align(a, "Title <u>under</u>")}`,
        `- ${align(a, "one")}\n- two\n  - ${align(a, "three")}\n- four`,
        `1. ${align(a, "one")}\n2. two`,
        `- [ ] ${align(a, "one")}\n- [x] two`,
        `> ${align(a, "quoted")}`,
        align(a, "one\ntwo `code`  \n![x](y.png)"),
        align(a, '<span style="font-family: serif"><span style="font-size: 2em"><span style="color: crimson"><u>**all**</u></span></span></span> of it'),
      ]) {
        expect(rt(src)).toBe(src);
        expect(atoms(), src).toBe(0);
        let n = 0;
        ed.state.doc.descendants((x) => void (x.attrs.textAlign === a && n++));
        expect(n, src).toBe(src.split("display: block").length - 1);
      }
  });

  it("anything that is not exactly ours stays as it was written, and its block stays text", () => {
    for (const src of [
      '<span style="color: red">x</span>',
      '<span style="color: crimson;background:url(https://example.com/a.png)">x</span>',
      '<span style="color:crimson">x</span>',
      '<span class="a">x</span> <u class="b">y</u>',
      "**<u>x</u>** and *a <u>b</u>*",
      '<u><span style="color: crimson">x</span></u>',
      "<u>a `code` b</u>",
      "<u>a\nb</u>",
      "<u>a</u><u>b</u>",
      "<u></u> <u>never closed",
      "</u> <u>a <kbd>b</kbd></u>",
      "`<u>x</u>` and\n\n```\n<u>x</u>\n```",
      '[a <u>b</u>](https://example.com)',
      `text ${align("center", "x")}`,
      `| ${align("center", "x")} |\n| --- |\n| 1 |`,
      '<div align="center">\n\ntext\n\n</div>',
      '<u onclick="alert(1)">x</u>',
    ]) {
      expect(rt(src)).toBe(src);
      expect(marks().filter((m) => m.includes("underline") || m.includes("red")), src).toEqual([]);
      ed.state.doc.descendants((n) => expect(n.type.name, src).not.toBe("rawMarkdown"));
    }
    expect(ed.view.dom.querySelector("[onclick]")).toBeNull();
  });

  it("the words of a note: tags in code are not formats and stay (the same list as for the services)", () => {
    const cases = JSON.parse(readFileSync("../../tests/fixtures/words_only.json", "utf8")) as [string, string][];
    for (const [text, words] of cases) expect(withoutFormats(text)).toBe(words);
  });

  it("pasted formatting: the list and nothing else", () => {
    load("");
    const dom = new DOMParser().parseFromString(
      '<p>0</p><p style="text-align:center;margin:3cm"><span style="color:crimson;font-size:44pt;background:url(//x.test/a.png);font-family:serif">A</span><span style="text-decoration:underline">B</span><s>C</s><font color="red">D</font><span style="color:#ff0000">E</span></p><p style="text-align:start">F</p>',
      "text/html",
    ).body;
    ed.view.dispatch(ed.state.tr.replaceSelection(PMDOMParser.fromSchema(ed.schema).parseSlice(dom)));
    expect(md()).toBe("0\n\n" + align("center", '<span style="font-family: serif"><span style="color: crimson">A</span></span><u>B</u>~~C~~DE') + "\n\nF");
  });

  it("links, tags, maths and callout names are never cut by a tag", () => {
    const mark = (text: string, from: number, to: number) => {
      load("");
      ed.commands.insertContent([{ type: "text", text }]);
      ed.commands.setTextSelection({ from: from + 1, to: to + 1 });
      ed.commands.setMark("underline");
      return withoutFormats(md()) === text ? md() : `lost: ${md()}`;
    };
    expect(mark("see [[Garden plan]] now", 6, 14)).toBe("see <u>[[Garden plan]]</u> now".replace("<u>[[Garden plan]]</u>", "[[Garden plan]]"));
    expect(mark("a [[B]] c", 0, 9)).toBe("<u>a [[B]] c</u>");
    expect(mark("x $a + b$ y", 0, 5)).toBe("<u>x </u>$a + b$ y");
    expect(mark("a #tag b", 4, 8)).toBe("a #tag<u> b</u>");
  });

  it("bold, italic and struck text that starts or ends at a sign inside a word keeps every character", () => {
    const { schema } = ed;
    const write = (doc: PMNode) => (ed.storage as unknown as { markdown: { serializer: { serialize: (n: PMNode) => string } } }).markdown.serializer.serialize(doc).trimEnd();
    const doc = (before: string, middle: string, after: string, on: string[]) => {
      const nodes = [before && schema.text(before), schema.text(middle, on.map((m) => schema.marks[m]!.create())), after && schema.text(after)].filter(Boolean) as PMNode[];
      return schema.nodes.doc!.create(null, [schema.nodes.paragraph!.create(null, nodes)]);
    };
    expect(write(doc("a", "&amp;x", "b", ["bold"]))).toBe("a&**amp;x**b");
    expect(write(doc("R", "&D", "", ["bold"]))).toBe("R&**D**");
    expect(write(doc("a", "<b", "c", ["italic"]))).toBe("a<*b*c");
    expect(write(doc("a", "x_", "b", ["bold"]))).toBe("a**x**\\_b");
    expect(write(doc("a", "!", "b", ["bold"]))).toBe("a!b");
    expect(write(doc("a", "[[Garden]]", "b", ["bold"]))).toBe("a[[Garden]]b"); // a link is not cut
    // where it was right before it is written as before
    expect(write(doc("a", "(b)", "c", ["bold"]))).toBe("a(**b**)c");
    expect(write(doc("a ", "(b)", " c", ["bold", "italic"]))).toBe("a ***(b)*** c");
    expect(write(doc("a", "word", "b", ["strike"]))).toBe("a~~word~~b");
    const signs = ["&amp;", "&amp;x", "x&amp;", "&lt;&gt;", "<b>", "<", ">", "&", "_x", "x_", "*x*", "!", "x!", "(x)", "\\x", "x\\", "[x]", "~x", "`x", "[[N]]", "&amp;, ", " <x", "“x”", "😀", "- "];
    for (const on of [["bold"], ["italic"], ["strike"], ["bold", "italic"], ["bold", "italic", "strike"]])
      for (const middle of signs)
        for (const [before, after] of [["a", "b"], ["a ", "b"], ["a", " b"], ["a ", " b"], ["", "b"], ["a", ""], ["a.", "(b"]] as const) {
          const out = write(doc(before, middle, after, on));
          load(out);
          expect(ed.state.doc.textContent.replace(/\s+/g, " ").trim(), out).toBe(`${before}${middle}${after}`.replace(/\s+/g, " ").trim());
        }
  });

  it("an embed at the end of a bold part stays an embed; `__name__` and blanks in a cell are kept", () => {
    const { schema } = ed;
    const write = (doc: PMNode) => (ed.storage as unknown as { markdown: { serializer: { serialize: (n: PMNode) => string } } }).markdown.serializer.serialize(doc).trimEnd();
    const line = (...parts: [string, ...string[]][]) => schema.nodes.paragraph!.create(null, parts.map(([t, ...on]) => schema.text(t, on.map((m) => schema.marks[m]!.create()))));
    const note = (...blocks: PMNode[]) => schema.nodes.doc!.create(null, blocks);
    const same = (doc: PMNode) => {
      const out = write(doc);
      load(out);
      expect(ed.state.doc.textContent, out).toBe(doc.textContent);
      return out;
    };
    expect(same(note(line(["$", "italic"], ["![[Emb]]", "bold"], ["x"])))).toContain("![[Emb]]");
    expect(same(note(line(["a"], ["b ![[Emb]]", "bold"], ["x"])))).toContain("![[Emb]]");
    // every link stays one, also beside one that a `(` follows
    const linked: [string, ...string[]][][] = [
      [["[[Plan]]", "bold"], ["(alt) und Vor"], ["[[Haus]]bau", "italic"]],
      [["Vor"], ["[[Plan]]", "bold"], ["(alt)", "italic"]],
      [["日本"], ["[[N]]", "bold"], ["(b)です"]],
      [["see [[Plan]](alt)"]],
    ];
    for (const parts of linked) {
      const out = same(note(line(...parts)));
      const links = (s: string) => s.match(/\[\[[^[\]]*\]\]/g);
      expect(links(out), out).toEqual(links(parts.map((p) => p[0]).join("")));
      expect(md().trimEnd()).toBe(out);
    }
    load("see \\[[Plan]\\](alt)"); // as it was written before: opens as text
    expect(md().trimEnd()).toBe("see [[Plan]]\\(alt)");
    for (const name of ["__init__", "a __init__ b", "___x___", "see __a_b__."]) {
      same(note(line([name])));
      expect(marks(), name).toEqual([]);
    }
    expect(write(note(line(["a__b foo__ c_d"])))).toBe("a__b foo_\\_ c_d"); // as ever
    same(note(line(["__in"], ["it", "bold"], ["x__"])));
    expect(marks()).toEqual(["it:bold"]);
    const cell = (type: string, text: string) => schema.nodes[type]!.create(null, line([text]));
    const row = (type: string, ...texts: string[]) => schema.nodes.tableRow!.create(null, texts.map((t) => cell(type, t)));
    const table = note(schema.nodes.table!.create(null, [row("tableHeader", "a", "b"), row("tableCell", "\u00a0", "\u00a0x"), row("tableCell", "x\u00a0", "\u2003y")]));
    expect(same(table)).toBe("| a | b |\n| --- | --- |\n| \u00a0 | \u00a0x |\n| x\u00a0 | \u2003y |");
    expect(md().trimEnd()).toBe(write(table));
  });

  it("a read-only copy shows the formats and no other HTML", () => {
    const e = new Editor({ editable: false, extensions: [StarterKit, Markdown.configure({ html: true }), ...FormatsOnly], content: "" });
    const html = (src: string) => (e.commands.setContent(src), e.getHTML());
    expect(html(`# ${align("center", "Plan")}\n\n<u>a</u> <span style="color: crimson">**b**</span>`)).toBe('<h1 style="text-align: center;">Plan</h1><p><u>a</u> <span class="tf-color-red" style="color: crimson;"><strong>b</strong></span></p>');
    for (const src of ['<img src="x" onerror="alert(1)">', '<span style="color: red">x</span>', "<u>never closed", '<div onclick="alert(1)">x</div>', "<b>x</b>", "**<u>x</u>**"]) {
      html(src);
      expect(e.state.doc.textContent, src).toBe(src.replace(/\*\*/g, ""));
      expect(e.view.dom.querySelector("img, u, div, b, [style]"), src).toBeNull();
    }
    e.destroy();
  });

  it("random mixes: what is written is read back the same, and no word changes", () => {
    let seed = 7;
    const rnd = (n: number) => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) % n;
    };
    const pick = <T,>(xs: readonly T[]) => xs[rnd(xs.length)]!;
    const words = ["alpha", " ", "b", ", ", "(c)", "d-e", " two words ", "[[Garden]]", "x_y", "5 * 3", "#tag", "1. x", "- y", "“q”", "é", "a<b", "&amp;", "&", "!", "[z]", "=="];
    const { schema } = ed;
    const line = () => {
      const nodes: PMNode[] = [];
      for (let i = 0, n = 1 + rnd(6); i < n; i++) {
        let set: readonly Mark[] = [];
        for (const name of FORMAT_MARKS) if (!rnd(3)) set = schema.marks[name]!.create(name === "underline" ? null : { value: pick(Object.keys(name === "noteFont" ? FONT_CSS : name === "noteSize" ? SIZE_CSS : COLOR_CSS)) }).addToSet(set);
        for (const name of ["bold", "italic", "strike"]) if (!rnd(5)) set = schema.marks[name]!.create().addToSet(set);
        if (!rnd(8)) set = schema.marks.link!.create({ href: "https://example.com/a" }).addToSet(set);
        nodes.push(schema.text(pick(words) + (rnd(2) ? pick(words) : ""), set));
        if (!rnd(9) && i + 1 < n) nodes.push(schema.nodes.hardBreak!.create());
      }
      return nodes;
    };
    const block = () => schema.nodes.paragraph!.create({ textAlign: rnd(3) ? null : pick(ALIGN_VALUES) }, line());
    const wrap: (() => PMNode)[] = [
      block,
      () => schema.nodes.heading!.create({ level: 1 + rnd(6), textAlign: rnd(3) ? null : "center" }, line().filter((n) => n.isText)),
      () => schema.nodes.bulletList!.create({ tight: true }, [0, 1].map(() => schema.nodes.listItem!.create(null, block()))),
      () => schema.nodes.taskList!.create({ tight: true }, [0, 1].map(() => schema.nodes.taskItem!.create(null, block()))),
      () => schema.nodes.blockquote!.create(null, block()),
      () => schema.nodes.table!.create(null, ["tableHeader", "tableCell"].map((c) => schema.nodes.tableRow!.create(null, [0, 1].map(() => schema.nodes[c]!.create(null, schema.nodes.paragraph!.create(null, line()))))))
    ];
    const write = (doc: PMNode) => (ed.storage as unknown as { markdown: { serializer: { serialize: (n: PMNode) => string } } }).markdown.serializer.serialize(doc).trimEnd();
    const plain = (doc: PMNode) => {
      const strip = (n: PMNode): PMNode => (n.isText ? n.mark(n.marks.filter((m) => !(FORMAT_MARKS as readonly string[]).includes(m.type.name))) : n.type.create(n.isTextblock ? { ...n.attrs, textAlign: null } : n.attrs, n.content.content.map(strip)));
      return strip(doc);
    };
    const said = (md: string) => (load(md), ed.state.doc.textContent.replace(/\s+/g, ""));
    // Kept as source or with its tags showing: every byte is there, but it is not formatted text. Markdown cannot write some odd
    // mixes (`**a*-***`, one struck or slanted sign between letters), so a very small share is allowed.
    const unstable: string[] = [];
    for (let i = 0; i < MIXES; i++) {
      const doc = schema.nodes.doc!.create(null, [pick(wrap)()]);
      const out = write(doc);
      // today's rules decide what a note without formatting is read as: with it, the words are the same (or nearer to what was typed)
      const typed = doc.textContent.replace(/\s+/g, "");
      const got = said(out);
      const today = said(write(plain(doc)));
      const words = got === today || got === typed;
      const blanks = (s: string) => joinBlanks(s).replace(/ +(?=\||$)|^ +|(?<=<br>|\|) +/gm, "").replace(/ +/g, " ").trim(); // blanks at the ends of a line or a cell are layout
      expect(blanks(rt(out)), JSON.stringify(doc.toJSON())).toBe(blanks(out));
      load(out);
      const n = atoms();
      load(write(plain(doc)));
      if (!words || (n && !atoms())) unstable.push(out);
    }
    expect(unstable.length, unstable.join("\n@@ ")).toBeLessThanOrEqual(MIXES / 500);
  });
});
