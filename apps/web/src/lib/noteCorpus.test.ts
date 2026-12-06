// @vitest-environment jsdom
// The QA review's real-world Markdown samples (see noteCorpus.ts): opened, edited and saved, none may lose a word.
// Most come back byte for byte; the ones below are rewritten to an equivalent form (listed in full, so any new
// difference shows up as a failing test).
import { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it } from "vitest";
import { CORPUS } from "./noteCorpus";
import { fenceFor, joinFrontMatter, noteExtensions, splitFrontMatter } from "./noteMarkdown";

const editors: Editor[] = [];
afterEach(() => editors.splice(0).forEach((e) => e.destroy()));
const md = (e: Editor) => (e.storage as { markdown: { getMarkdown: () => string } }).markdown.getMarkdown();
const open = (text: string) => {
  const e = new Editor({ extensions: noteExtensions(), content: text });
  editors.push(e);
  return e;
};
/** The position of the first text in the document. */
const firstText = (e: Editor) => {
  let at = -1;
  e.state.doc.descendants((n, pos) => {
    if (n.isText && at < 0) at = pos;
    return at < 0;
  });
  return Math.max(at, 1);
};
const typeAtEnd = (text: string) => (e: Editor) => {
  e.commands.focus("end");
  e.commands.insertContent([{ type: "text", text }]);
};
/** What a note holds after it is opened and saved (front matter is kept outside the editor, as the app does). */
const save = (src: string, edit?: (e: Editor) => void) => {
  const sp = splitFrontMatter(src.replace(/\r\n/g, "\n"));
  const e = open(sp.text);
  edit?.(e);
  return joinFrontMatter(sp.front, md(e).trimEnd()).trimEnd();
};

/** Equivalent rewrites (same words and meaning), by sample name. */
const NORMALISED: Record<string, string> = {
  front_matter: "---\ntags: [a, b]\naliases:\n  - X\ncreated: 2024-01-01\n---\n\n# Heading\n\nBody",
  table_align: "| Left | Center | Right |\n| :--- | :---: | ---: |\n| a | b | c |\n| [[Note\\|alias]] | `x\\|y` | 3 |",
  hr_and_setext: "# Title\n\nPara\n\n---\n\nAfter rule",
  links: "[text](https://example.com/a_\\(b\\)) and https://x.org and https://bare.org/path?q=1&r=2",
  blockquote_nested: "> quote\n>\n> > nested\n> > back",
  html_comment: "<!-- hidden comment -->\n\nVisible",
  numbered_paren: "1. first\n2. second",
  backslashes: "Path C:\\Users\\me and regex \\d+\\s\\* and \\server",
  angle: "a < b and x&lt;y and &lt;not a tag and 5 > 3",
  ampersand: "AT&T and & and © and R&D",
  trailing_spaces_break: "line one\nline two",
  callout_code: "Intro\n\n> [!tip] Snippet\n>\n> ```js\n> const a = b | c;\n> ```\n>\n> - item one\n> - item two",
  list_quote: "- item\n\n  > quoted in list\n\n- next",
  star_bullets: "Intro\n\n- star one\n- star two",
  emphasis_edge: "Intro\n\n**bold**text and \\_under_score and *a*b and **init**.py",
  heading_trailing_hashes: "## Title\n\nbody",
  link_with_title_angle: "Intro\n\n[x](path%20with%20spaces.md) and [y](a.md \"title\")",
  tab_indent: "Intro\n\n- a\n  - b\n    - c",
  indented_code: "Intro\n\n```\nindented code line\nsecond\n```",
};

describe("the QA corpus", () => {
  for (const [name, src] of Object.entries(CORPUS)) {
    const want = NORMALISED[name] ?? src.replace(/\r\n/g, "\n").trimEnd();
    it(`${name}: ${NORMALISED[name] ? "equivalent rewrite" : "byte for byte"}`, () => {
      expect(save(src)).toBe(want);
    });
    it(`${name}: stable and intact after an edit`, () => {
      const again = save(want);
      expect(again).toBe(want); // saving twice changes nothing more
      // a character typed at the start, then removed: the rest of the note is untouched
      const edited = save(src, (e) => e.commands.insertContentAt(firstText(e), { type: "text", text: "Z" }));
      expect(edited).toContain("Z");
      expect(edited.replace("Z", "")).toBe(want);
    });
  }
});

describe("code fences", () => {
  it("uses a fence longer than any backtick run inside (the reviewer's blocker)", () => {
    const src = "How to fence code in a prompt:\n\n````md\n```js\nconsole.log('inner')\n```\n````\n\nDone.";
    expect(save(src)).toBe(src);
    expect(save(src, typeAtEnd("!"))).toBe(src + "!");
    // and again: no growth with every save
    expect(save(save(src))).toBe(src);
  });

  it("typing ``` inside a code block does not break the note", () => {
    const e = open("```js\nx\n```\n\nAfter.");
    e.commands.setTextSelection(1);
    e.commands.insertContent({ type: "text", text: "```" });
    const out = md(e).trimEnd();
    expect(out).toBe("````js\n```x\n````\n\nAfter.");
    const back = open(out);
    expect(back.state.doc.childCount).toBe(2);
    expect(back.state.doc.child(0).textContent.trim()).toBe("```x");
    expect(md(back).trimEnd()).toBe(out);
  });

  it("handles tildes, longer runs and a language with a backtick", () => {
    expect(fenceFor("a ``` b", "")).toBe("````");
    expect(fenceFor("``````` x", "")).toBe("````````");
    expect(fenceFor("plain", "js")).toBe("```");
    expect(fenceFor("a ~~~~ b", "we`ird")).toBe("~~~~~");
    const src = "~~~md\n```js\nx\n```\n~~~";
    expect(save(src)).toBe("````md\n```js\nx\n```\n````"); // same code, a fence that cannot clash
  });

  it("keeps code in a list and a quote", () => {
    const src = "- step\n\n  ````\n  ```\n  x\n  ```\n  ````\n\n- next";
    expect(save(src)).toBe(src);
    const q = "> ````\n> ```\n> ````";
    expect(save(q)).toBe(q);
  });
});

describe("maths blocks", () => {
  const block = "Intro\n\n$$\na = b % comment\n+ c\n- d\n# e\n> f\n\\begin{aligned}\nx &= 1 \\\\\ny &= 2\n\\end{aligned}\n$$\n\nAfter.";
  it("keeps TeX lines that start with - + # > and a % comment, newlines included", () => {
    expect(save(block)).toBe(block);
    expect(save(block, typeAtEnd("!"))).toBe(block + "!");
  });

  it("is a block of its own that is not read as Markdown", () => {
    const e = open(block);
    const kinds: string[] = [];
    e.state.doc.forEach((n) => kinds.push(n.type.name));
    expect(kinds).toEqual(["paragraph", "codeBlock", "paragraph"]);
    expect(e.state.doc.child(1).attrs.language).toBe("$$");
  });

  it("leaves one-line display maths and prices alone", () => {
    const src = "Inline $a_1$ and $$x + y$$ here, and costs $5 and $10.";
    expect(save(src)).toBe(src);
  });

  it("works in a list item and right after a paragraph line", () => {
    const src = "- item\n\n  $$\n  a\n  + b\n  $$\n\n- next";
    expect(save(src)).toBe(src);
    const tight = "Text\n$$\n- x\n$$";
    expect(save(tight)).toBe("Text\n\n$$\n- x\n$$");
  });

  it("an unclosed $$ stays text", () => {
    expect(save("Start\n\n$$ never closed")).toBe("Start\n\n$$ never closed");
  });
});

describe("lines after a line break", () => {
  it("keeps # - > 1. at the start of a line as text (typed with Shift+Enter)", () => {
    const e = open("");
    e.commands.insertContent([
      { type: "text", text: "Line A" },
      { type: "hardBreak" },
      { type: "text", text: "# not a heading" },
      { type: "hardBreak" },
      { type: "text", text: "> not a quote" },
      { type: "hardBreak" },
      { type: "text", text: "- not a list" },
      { type: "hardBreak" },
      { type: "text", text: "1. not numbered" },
      { type: "hardBreak" },
      { type: "text", text: "---" },
    ]);
    const out = md(e).trimEnd();
    expect(out).toBe("Line A\n\\# not a heading\n\\> not a quote\n\\- not a list\n1\\. not numbered\n\\---");
    const back = open(out);
    expect(back.state.doc.childCount).toBe(1);
    expect(back.state.doc.child(0).type.name).toBe("paragraph");
    expect(back.state.doc.child(0).textContent).toBe("Line A# not a heading> not a quote- not a list1. not numbered---");
    expect(md(back).trimEnd()).toBe(out);
  });

  it("keeps imported escapes", () => {
    const src = "Para first line\n\\- not a list\n\\# not heading";
    expect(save(src)).toBe(src);
  });
});

describe("headings, links, tables", () => {
  it("keeps H4 to H6 through an edit", () => {
    const src = "# Top\n\n#### Deep heading\n\n##### Five\n\n###### Six\n\ntext";
    expect(save(src, (e) => e.commands.insertContentAt(1, { type: "text", text: "Z" }))).toBe(src.replace("# Top", "# ZTop"));
    const e = open("");
    e.commands.insertContent("#### ");
    e.commands.insertContent([{ type: "text", text: "typed" }]);
    expect(md(e).trim()).toBe("#### typed");
  });

  it("does not extend a link when typing after it", () => {
    const src = "Read [the guide](https://example.org/g)";
    expect(save(src, typeAtEnd(" before Friday."))).toBe(src + " before Friday.");
    const bare = "See https://example.org";
    expect(save(bare, typeAtEnd(" for more info"))).toBe(bare + " for more info");
  });

  it("keeps table column alignment and a link title", () => {
    const t = "| a | b | c | d |\n| :--- | :---: | ---: | --- |\n| 1 | 2 | 3 | 4 |";
    expect(save(t)).toBe(t);
    expect(save("[y](a.md \"title\")")).toBe("[y](a.md \"title\")");
  });
});
