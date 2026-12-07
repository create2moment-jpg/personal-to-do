// @vitest-environment jsdom
// The QA review's real-world Markdown samples (see noteCorpus.ts): opened, edited and saved, none may lose a word.
// Most come back byte for byte; the ones below are rewritten to an equivalent form (listed in full, so any new
// difference shows up as a failing test).
import { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it } from "vitest";
import { CORPUS, CORPUS_QA3, CORPUS_QA4 } from "./noteCorpus";
import { guardMarkdown } from "./noteGuard";
import { detectLayout, editorText, fenceFor, joinFrontMatter, noteExtensions, splitFrontMatter, withLayout } from "./noteMarkdown";

const editors: Editor[] = [];
afterEach(() => editors.splice(0).forEach((e) => e.destroy()));
const md = (e: Editor) => (e.storage as { markdown: { getMarkdown: () => string } }).markdown.getMarkdown();
const open = (text: string) => {
  const e = new Editor({ extensions: noteExtensions(), content: guardMarkdown(text) }); // as the app opens a note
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
  return joinFrontMatter(sp.front, md(e).trimEnd(), sp.tail).trimEnd();
};

/**
 * Equivalent rewrites (same words and meaning), by sample name: only what the editor writes in one agreed form.
 * Everything else it cannot hold exactly (`1)` lists, `\(maths\)`, `<br>`, tab-indented outlines, `>>` quotes, entities…)
 * stays in the note as a raw block, byte for byte.
 */
const NORMALISED: Record<string, string> = {
  table_align: "| Left | Center | Right |\n| :--- | :---: | ---: |\n| a | b | c |\n| [[Note\\|alias]] | `x\\|y` | 3 |",
  hr_and_setext: "# Title\n\nPara\n\n---\n\nAfter rule",
  html_comment: "<!-- hidden comment -->\n\nVisible",
  blockquote_nested: "> quote\n>\n> > nested\n> > back", // the nested quote and its lazy line, written out
  tab_indent: "Intro\n\n- a\n  - b\n    - c", // tabs become the editor's two-space indent (same nesting)
  star_bullets: "Intro\n\n- star one\n- star two",
  heading_trailing_hashes: "## Title\n\nbody",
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
      expect(edited.replace("Z", "").replace(/^\n+/, "").trimEnd()).toBe(want); // (a note that starts with a raw block takes the Z in the paragraph before it)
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

// ---- the third review's 47 real-world notes: no word lost, a second save changes nothing, most byte for byte ----
const MK = "¤";
const words = (s: string) => s.match(/[\p{L}\p{N}]+/gu) ?? [];
const missing = (a: string, b: string) => {
  const have = new Map<string, number>();
  for (const w of words(b)) have.set(w, (have.get(w) ?? 0) + 1);
  const out: string[] = [];
  for (const w of words(a)) {
    const c = have.get(w) ?? 0;
    if (c > 0) have.set(w, c - 1);
    else out.push(w);
  }
  return out;
};
const saveRaw = (src: string, type: boolean) => {
  const sp = splitFrontMatter(src.replace(/\r\n/g, "\n"));
  const e = open(sp.text);
  if (type) typeAtEnd(MK)(e);
  return joinFrontMatter(sp.front, md(e), sp.tail);
};

describe("the third review's corpus", () => {
  const names = Object.keys(CORPUS_QA3);
  it("has the 47 notes", () => expect(names.length).toBe(47));

  for (const name of names) {
    const src = CORPUS_QA3[name]!;
    it(`${name}: no word lost, and a second save changes nothing`, () => {
      const opened = saveRaw(src, false);
      expect(missing(src, opened)).toEqual([]);
      const once = saveRaw(src, true);
      expect(missing(src, once)).toEqual([]);
      expect(once).toContain(MK);
      const twice = saveRaw(once.replace(MK, ""), true);
      expect(twice.replace(MK, "").trimEnd()).toBe(once.replace(MK, "").trimEnd());
    });
  }

  it("keeps at least 28 of the 47 byte for byte (was 18; tab indents, `>>` quotes and hard breaks are normalised instead of kept as raw blocks)", () => {
    const exact = names.filter((n) => saveRaw(CORPUS_QA3[n]!, false).trimEnd() === CORPUS_QA3[n]!.replace(/\r\n/g, "\n").trimEnd());
    expect(exact.length).toBeGreaterThanOrEqual(28);
  });
});

describe("what the third review found", () => {
  it("keeps [[wikilinks]] with a dot, and does not link bare file names", () => {
    const src = "See [[main.rs]] and [[notes.md]] then open main.rs, setup.py and README.md or index.html.";
    expect(save(src)).toBe(src);
    const e = open(src);
    let links = 0;
    e.state.doc.descendants((n) => {
      if (n.marks.some((m) => m.type.name === "link")) links++;
    });
    expect(links).toBe(0);
  });

  it("still links an explicit web address", () => {
    const e = open("go to https://example.com/a and mail me@example.com");
    const hrefs: string[] = [];
    e.state.doc.descendants((n) => {
      for (const m of n.marks) if (m.type.name === "link") hrefs.push(String(m.attrs.href));
    });
    expect(hrefs.length).toBeGreaterThan(0);
    expect(hrefs.some((h) => h.startsWith("https://example.com"))).toBe(true);
  });

  it("keeps extra table cells and a pipe inside code", () => {
    const src = "| a | b |\n| --- | --- |\n| 1 | 2 | 3 |\n| `x\\|y` | z |";
    const out = save(src);
    expect(out).toContain("3");
    expect(out).toContain("x\\|y");
  });

  it("keeps Obsidian task statuses verbatim", () => {
    const src = "- [-] cancelled\n- [/] half\n- [>] later\n- [x] done\n- [ ] open";
    expect(save(src)).toBe(src);
  });

  it("keeps the Dataview fields, a footnote continuation and a line break tag", () => {
    for (const src of ["status:: active\nowner:: [[Ann]]", "Text[^1]\n\n[^1]: first line\n    second line", "one<br>two", "\\(a+b\\)"]) {
      expect(missing(src, save(src))).toEqual([]);
      expect(save(src)).toBe(src);
    }
  });
});

// ---- the fourth review's 48 notes (Notion, Bear, Joplin, Jupyter, RFC, CRLF, BOM, 200 KB…): fewer raw blocks, nothing lost ----
const rawBlocks = (e: Editor) => e.state.doc.children.filter((n) => n.type.name === "rawMarkdown").length;
/** Open, optionally type at the end, save: as the app does, with the note's own front matter, line endings and byte-order mark. */
const saveLayout = (src: string, type: boolean) => {
  const layout = detectLayout(src);
  const sp = splitFrontMatter(editorText(src));
  const e = open(sp.text);
  if (type) typeAtEnd(MK)(e);
  return withLayout(joinFrontMatter(sp.front, md(e), sp.tail), layout);
};

describe("the fourth review's corpus", () => {
  const names = Object.keys(CORPUS_QA4);
  it("has the 48 notes", () => expect(names.length).toBe(48));

  for (const name of names) {
    const src = CORPUS_QA4[name]!;
    it(`${name}: no word lost, and a second save changes nothing`, () => {
      expect(missing(src, saveLayout(src, false))).toEqual([]);
      const once = saveLayout(src, true);
      expect(missing(src, once)).toEqual([]);
      expect(once).toContain(MK);
      const twice = saveLayout(once.replace(MK, ""), true);
      expect(twice.replace(MK, "").trimEnd()).toBe(once.replace(MK, "").trimEnd());
    });
  }

  it("keeps a note's line endings and byte-order mark", () => {
    for (const name of names) {
      const src = CORPUS_QA4[name]!;
      const out = saveLayout(src, true);
      expect(detectLayout(out)).toEqual(detectLayout(src));
      if (detectLayout(src).crlf) expect(out.replace(/\r\n/g, "")).not.toContain("\n"); // no bare newline mixed in
    }
  });

  it("fewer notes need a raw block (was 28 of 48 in the review)", () => {
    const withRaw = names.filter((n) => rawBlocks(open(splitFrontMatter(editorText(CORPUS_QA4[n]!)).text))).length;
    expect(withRaw).toBeLessThanOrEqual(17);
  });
});

// ---- a second save changes nothing, for every sample of every review (no typing needed to show it) ----
describe("every corpus is stable: saving what was saved changes nothing", () => {
  const all: [string, string][] = [...Object.entries(CORPUS), ...Object.entries(CORPUS_QA3), ...Object.entries(CORPUS_QA4)];
  it("has the samples of all reviews", () => expect(all.length).toBeGreaterThanOrEqual(48 + Object.keys(CORPUS).length));

  for (const [name, src] of all) {
    it(`${name}: save, save again, and again with typing: the same text`, () => {
      const once = saveLayout(src, false);
      expect(missing(src, once)).toEqual([]);
      const twice = saveLayout(once, false);
      expect(twice.trimEnd()).toBe(once.trimEnd());
      const typed = saveLayout(once, true);
      expect(saveLayout(typed.replace(MK, ""), true).replace(MK, "").trimEnd()).toBe(typed.replace(MK, "").trimEnd());
    });
  }
});

describe("<https://…> and <me@x.org> keep their angle brackets", () => {
  for (const src of ["See <https://example.com/a?b=1> now.", "Mail <me@example.com> ok", "- <https://x.org>\n- two", "A [t](https://a.com) and https://b.com bare and <https://c.com>"]) {
    it(JSON.stringify(src), () => expect(save(src)).toBe(src));
  }
  it("a link typed after one is not an angle link", () => {
    const out = save("See <https://example.com> now.", typeAtEnd(" https://other.org"));
    expect(out).toBe("See <https://example.com> now. https://other.org");
  });
});
