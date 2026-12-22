// @vitest-environment jsdom
import { Editor } from "@tiptap/core";
import { DOMParser as PMDOMParser } from "@tiptap/pm/model";
import { afterEach, describe, expect, it } from "vitest";
import { sanitizeHtml } from "../components/noteRawHtml";
import { escapePipes, escapeText } from "../components/noteText";
import { guardMarkdown } from "./noteGuard";
import { joinFrontMatter, noteExtensions, splitFrontMatter } from "./noteMarkdown";

const editors: Editor[] = [];
afterEach(() => editors.splice(0).forEach((e) => e.destroy()));

const open = (src: string) => {
  const e = new Editor({ extensions: noteExtensions(), content: src });
  editors.push(e);
  return e;
};
const md = (e: Editor) => (e.storage as { markdown: { getMarkdown: () => string } }).markdown.getMarkdown();
/** What the note holds after it is opened and saved without any change. */
const rt = (src: string) => md(open(src)).trimEnd(); // a trailing newline after a table or list does not matter
/** What it holds after the person types one character at the end. */
const typed = (src: string, char = "Z") => {
  const e = open(src);
  e.commands.focus("end");
  e.commands.insertContent([{ type: "text", text: char }]);
  return md(e).trimEnd();
};
const paste = (e: Editor, text: string) => {
  const slice = e.view.someProp("clipboardTextParser", (f) => f(text, e.state.selection.$from, false, e.view));
  e.view.dispatch(e.state.tr.replaceSelection(slice!));
};

describe("tables", () => {
  it("keeps an escaped pipe in a cell (the reviewer's `| x \\| y | z |`)", () => {
    const src = "| x \\| y | z |\n| --- | --- |\n| 1 | 2 |";
    expect(rt(src)).toBe(src);
    expect(typed(src)).toBe("| x \\| y | z |\n| --- | --- |\n| 1 | 2Z |");
  });

  it("keeps wikilink aliases in cells as [[Note\\|alias]] (what Obsidian writes)", () => {
    const src = "| a | [[Meeting notes\\|mtg]] |\n| --- | --- |\n| 1 | 2 |";
    expect(rt(src)).toBe(src);
    expect(typed(src)).toContain("| a | [[Meeting notes\\|mtg]] |");
  });

  it("writes a pipe typed into a cell as \\| and reads it back as one cell", () => {
    const e = open("");
    e.commands.insertTable({ rows: 2, cols: 2, withHeaderRow: true });
    e.commands.insertContent([{ type: "text", text: "cell1" }]);
    e.commands.goToNextCell();
    e.commands.insertContent([{ type: "text", text: "with | pipe and [[Note|alias]]" }]);
    const out = md(e).trimEnd();
    expect(out.split("\n")[0]).toBe("| cell1 | with \\| pipe and [[Note\\|alias]] |");
    expect(out.split("\n")[1]).toBe("| --- | --- |");
    expect(rt(out)).toBe(out);
    const again = open(out);
    expect(again.state.doc.textContent).toContain("with | pipe and [[Note|alias]]");
  });

  it("does not lose the table or its cells for a pasted HTML cell holding a pipe", () => {
    const e = open("");
    const dom = new window.DOMParser().parseFromString("<table><tr><td>a|b</td><td>c</td></tr></table>", "text/html").body;
    e.view.dispatch(e.state.tr.replaceSelection(PMDOMParser.fromSchema(e.schema).parseSlice(dom)));
    const out = md(e).trim();
    expect(out).toContain("| a\\|b | c |");
    expect(rt(out)).toBe(out);
  });

  it("keeps a pipe inside a code span and several paragraphs in one cell", () => {
    expect(rt("| a |\n| --- |\n| `x \\| y` |")).toBe("| a |\n| --- |\n| `x \\| y` |");
    const e = open("| a | b |\n| --- | --- |\n| one | two |");
    e.commands.focus("end");
    e.commands.splitBlock();
    e.commands.insertContent([{ type: "text", text: "second" }]);
    expect(md(e)).toContain("| one | two<br>second |");
    expect(rt(md(e))).toBe(md(e).trimEnd());
  });
});

describe("images", () => {
  it("survive opening and editing (markdown images, relative paths and bare links)", () => {
    const src = "![alt](https://example.com/a.png) and https://example.com autolink";
    expect(rt(src)).toBe(src);
    expect(typed(src)).toBe(`${src}Z`);
    expect(rt("an <https://example.com> link")).toBe("an <https://example.com> link"); // angle brackets are kept as written
    expect(typed("![screenshot](attachments/shot.png)")).toContain("![screenshot](attachments/shot.png)");
    expect(rt('![a title](x.png "Title")')).toBe('![a title](x.png "Title")');
  });

  it("an <img> in pasted HTML becomes a Markdown image", () => {
    const e = open("");
    const dom = new window.DOMParser().parseFromString('<p>see <img src="https://example.com/x.png" alt="pic"> here</p>', "text/html").body;
    e.view.dispatch(e.state.tr.replaceSelection(PMDOMParser.fromSchema(e.schema).parseSlice(dom)));
    expect(md(e)).toBe("see ![pic](https://example.com/x.png) here");
  });
});

describe("notes written by other tools stay as written", () => {
  const same = (src: string) => expect(rt(src)).toBe(src);

  it("raw HTML is kept verbatim", () => {
    same("Text <u>x</u> and <kbd>Ctrl</kbd>");
    same("<details>\n<summary>S</summary>\n\nbody\n\n</details>");
    same("<!-- a comment -->\n\ntext");
    same("a <script>alert(1)</script> b"); // stored, never run (it is only ever shown sanitised)
  });

  it("footnotes keep both the reference and the definition", () => {
    same("Text[^1]\n\n[^1]: source");
  });

  it("link definitions and square brackets stay text", () => {
    same("[ref]: https://example.com\n\nSee [ref] and [TODO] fix [x] and [ ] here");
  });

  it("single line breaks and callout titles", () => {
    same("line one\nline two\n\nnext");
    same("> [!warning] Careful\n> body");
    same("> [!tip]- Foldable title\n> body");
  });

  it("wikilinks, embeds, paths and tags are not escaped", () => {
    same("Windows path C:\\Users\\me and [[link]] and [[a|b]] and [[Note#Head|alias]] #tag/sub");
    same("![[diagram.png]] and ![[Note#Head|alias]]");
    same("A_B snake_case_word and 2 * 3 and a ~ b");
  });

  it("still escapes what would change meaning", () => {
    same("Literal \\*stars\\* and \\[brackets\\](not a link)\n\n\\# not a heading");
    same("1986\\. A great year");
    same("a&lt;b and &amp;amp;");
    expect(rt("\\- not a list")).toBe("\\- not a list");
  });

  it("task lists stay tight, nested lists keep their shape", () => {
    same("- [ ] one\n- [x] two\n  - [ ] nested\n- [ ] three");
    same("- item\n  - nested\n  - more\n- next");
    same("1. one\n2. two");
  });

  it("maths, code and quotes survive", () => {
    same("Energy $E=mc^2$ and $$\\int_0^1 x\\,dx$$ and \\$5");
    same("```js\nconst a = [[1]];\n```");
    same("> quote\n>\n> more");
  });

  it("is stable: a second round trip changes nothing", () => {
    const corpus = [
      "# Title\n\nSome *emph* and **bold** and ~~strike~~ text with `code`.\n\n- a\n- b\n\n| h1 | h2 |\n| --- | --- |\n| 1 | 2 |",
      "[[Alpha]] and [[Beta|b]]\n\n> [!note] T\n> body\n\n![i](x.png)",
      "Text <u>x</u>[^1]\n\n[^1]: def\n\n- [ ] t\n- [x] d",
    ];
    for (const c of corpus) expect(rt(rt(c))).toBe(rt(c));
  });
});

describe("pasting Markdown", () => {
  it("a list mixing plain items and tasks is split, with no stray empty checkbox", () => {
    const e = open("");
    paste(e, "- item [[Alpha]]\n- [ ] task");
    expect(md(e)).toBe("- item [[Alpha]]\n\n- [ ] task");
    const e2 = open("");
    paste(e2, "- [ ] a\n- [ ] b\n- c");
    expect(md(e2)).toBe("- [ ] a\n- [ ] b\n\n- c");
  });

  it("plain text with single newlines keeps its line breaks", () => {
    const e = open("");
    paste(e, "Hello\nworld");
    expect(md(e)).toBe("Hello\nworld");
  });
});

describe("front matter", () => {
  it("is split off verbatim and joined back unchanged", () => {
    const body = "---\ntags: [a, b]\naliases:\n  - x\n---\n\n# Title\n\nbody";
    const { front, text } = splitFrontMatter(body);
    expect(front).toBe("---\ntags: [a, b]\naliases:\n  - x\n---\n\n"); // the blank line after it stays too
    expect(text).toBe("# Title\n\nbody");
    expect(joinFrontMatter(front, text)).toBe(body);
  });

  it("is not mistaken for two horizontal rules around text", () => {
    const body = "---\nThis is a sentence, not YAML.\n---\nmore";
    expect(splitFrontMatter(body)).toEqual({ front: "", text: body, tail: "" });
    expect(splitFrontMatter("no front matter\n\n")).toEqual({ front: "", text: "no front matter\n\n", tail: "\n\n" });
  });
});

describe("escaping rules", () => {
  it("escapePipes leaves already escaped pipes alone", () => {
    expect(escapePipes("a | b \\| c")).toBe("a \\| b \\| c");
    expect(escapePipes("x \\\\| y")).toBe("x \\\\\\| y"); // an escaped backslash does not escape the pipe
  });

  it("escapeText: brackets only where they could form a link", () => {
    const at = (s: string, startOfLine = false) => escapeText(s, { startOfLine });
    expect(at("[[a]] [b] c")).toBe("[[a]] [b] c");
    expect(at("[b](http://x)")).toBe("\\[b\\](http://x)");
    expect(at("[b]")).toBe("\\[b\\]"); // could join the next text node into a link
    expect(at("[ ] x", true)).toBe("\\[ \\] x");
    expect(at("[!tip] hi", true)).toBe("[!tip] hi");
    expect(at("C:\\Users and a\\*b and end\\")).toBe("C:\\Users and a\\\\\\*b and end\\\\");
  });
});

describe("raw HTML is never run", () => {
  it("sanitize drops scripts, handlers, styles and javascript: links", () => {
    const out = sanitizeHtml('<p onclick="x()">hi <a href="javascript:alert(1)">l</a><script>alert(1)</script><img src=x onerror="alert(1)"><style>p{}</style><iframe src="//e"></iframe></p>');
    expect(out).not.toMatch(/script|onclick|onerror|javascript:|<style|iframe/i);
    expect(out).toContain("hi");
    expect(sanitizeHtml('<a href="https://example.com">ok</a>')).toContain('rel="noopener noreferrer"');
  });
});

describe("what the block actions turned up (B-065)", () => {
  const doc = (content: object[]) => {
    const e = new Editor({ extensions: noteExtensions(), content: { type: "doc", content } });
    editors.push(e);
    return e;
  };
  const p = (...content: object[]) => ({ type: "paragraph", content });
  const t = (text: string, mark?: string) => ({ type: "text", text, ...(mark ? { marks: [{ type: mark }] } : {}) });

  it("a paragraph or line in a quote that starts bold or italic keeps its `>` first", () => {
    const e = doc([{ type: "blockquote", content: [p(t("a")), p(t("b", "bold"), t(" c")), p(t("d", "italic"))] }]);
    expect(md(e).trimEnd()).toBe("> a\n>\n> **b** c\n>\n> *d*");
    const f = doc([{ type: "blockquote", content: [p(t("a"), { type: "hardBreak" }, t("b", "bold"))] }]);
    expect(md(f).trimEnd()).toBe("> a\n> **b**");
    for (const s of ["> a\n>\n> **b** c", "> a\n> **b**\n> *c*", "- a\n  **b**"]) expect(rt(s)).toBe(s);
  });

  it("a bullet list right above a checklist stays two lists, without blank lines between their items", () => {
    for (const s of ["- a\n- b\n\n- [ ] c\n- [x] d", "- [ ] a\n  - [ ] sub\n- [ ] b\n\n- c\n- d"]) {
      expect(rt(s)).toBe(s);
      expect(open(s).state.doc.childCount).toBe(2);
    }
    expect(rt("- a\n\n- b\n\n- [ ] c\n\n- [ ] d")).toContain("- a\n\n- b"); // blank lines that were there stay
  });

  it("a note that ends in HTML does not take the editor's own end marker into its text", () => {
    for (const s of ["a\n\n<div>\nx\n</div>", "<details>\n<summary>S</summary>\n\nx\n\n</details>"]) expect(rt(guardMarkdown(s)).replace(/^\n+/, "")).toBe(s);
  });
});
