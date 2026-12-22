// @vitest-environment jsdom
// Every block action over every sample of Markdown we have (the reviews' real notes and the shapes below): no word is
// lost, the rest of the note is not touched, what is stored reads back as what was on screen, and Undo gives the note back.
import { Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { afterEach, describe, expect, it } from "vitest";
import { CORPUS, CORPUS_QA3, CORPUS_QA4 } from "../../lib/noteCorpus";
import { guardMarkdown } from "../../lib/noteGuard";
import { editorText, noteExtensions, splitFrontMatter } from "../../lib/noteMarkdown";
import { chunks, droppedBy, duplicate, type Gap, isList, isRawBlock, keepsWords, move, place, remove, serializerOf, turnInto, type TurnKind, type Unit, unitAt } from "./blockModel";

const editors: Editor[] = [];
afterEach(() => editors.splice(0).forEach((e) => e.destroy()));
const open = (text: string) => {
  const e = new Editor({ extensions: noteExtensions(), content: guardMarkdown(text) });
  editors.push(e);
  return e;
};
const md = (e: Editor) => (e.storage as { markdown: { getMarkdown: () => string } }).markdown.getMarkdown().replace(/^\n+/, "").trimEnd();
const at = (e: Editor, text: string): number => {
  let found = -1;
  e.state.doc.descendants((n, pos) => {
    if (found < 0 && n.isText && n.text!.includes(text)) found = pos + n.text!.indexOf(text);
    return found < 0;
  });
  if (found < 0) throw new Error(`no “${text}”`);
  return found;
};
const unit = (e: Editor, text: string) => unitAt(e.state.doc, at(e, text))!;
const block = (e: Editor, i: number): Unit => ({ kind: "block", ...chunks(e.state.doc)[i]! });
const run = (e: Editor, tr: ReturnType<typeof move>) => {
  if (tr) e.view.dispatch(tr);
  return !!tr;
};
const KINDS: TurnKind[] = ["text", "h1", "h2", "h3", "bullets", "numbers", "todo", "quote", "code", "callout", "toggle"];

const SHAPES: Record<string, string> = {
  plain: "One\n\nTwo\n\nThree",
  nested: "- a\n  - b\n    - c\n  - d\n- e\n\nend",
  numbered: "1. one\n2. two\n3. three\n\nend",
  tasks: "- [ ] one\n- [x] two\n  - [ ] sub\n- [ ] three\n\nend",
  table: "before\n\n| a | b |\n| :--- | ---: |\n| [[N\\|x]] | `p\\|q` |\n\nafter",
  code: "before\n\n````md\n```js\n  inner\n\n    deep\n```\n````\n\nafter",
  callout: "before\n\n> [!tip] Title\n> body\n>\n> - x\n> - y\n\nafter",
  fold: "before\n\n> [!note]- Title\n>\n> hidden **bold**\n\nafter",
  embeds: "![[Other]]\n\ntext [[Link|alias]]\n\n![[Other#Part]]",
  html: "before\n\n<details>\n<summary>S</summary>\n\nx\n\n</details>\n\nafter",
  footnote: "Claim[^1]\n\n[^1]: Source\n\nafter",
  marks: "**bold** and *it* and ~~no~~ and ==hi== and `co*de` and [t](https://e.org/a_b)\n\nnext",
  breaks: "line one\nline two\nline three\n\nnext",
  maths: "x $a_1$ y\n\n$$\na \\\\ b\n$$\n\nafter",
  heads: "# A\n\ntext a\n\n## B\n\ntext b\n\n# C\n\ntext c",
  rule: "a\n\n---\n\nb",
  lists: "- a\n- b\n\nbetween\n\n- c\n- d",
  mixed: "- a\n- b\n\nbetween\n\n- [ ] c\n- [ ] d",
};
const clean = (s: string) => splitFrontMatter(editorText(s)).text.trimEnd();
const SAMPLES: [string, string][] = [
  ...Object.entries(SHAPES),
  ...[...Object.entries(CORPUS), ...Object.entries(CORPUS_QA3), ...Object.entries(CORPUS_QA4)].map(([n, s]) => [n, clean(s)] as [string, string]).filter(([, s]) => s.length < 6000),
];

/** What the stored text looks like when the note is opened again (one editor for all of them: thousands of openings). */
let reader: Editor | null = null;
const reopen = (text: string) => {
  reader ??= new Editor({ extensions: noteExtensions(), content: "" });
  reader.commands.setContent(guardMarkdown(text), false);
  return reader;
};
/** The text and shape of a document, without the blanks and empty lines Markdown does not store. */
const shape = (e: Editor) => {
  const out: string[] = [];
  e.state.doc.forEach((n) => void (n.type.name === "paragraph" && !n.content.size ? null : out.push(`${n.type.name}|${n.attrs.level ?? ""}|${isRawBlock(n) ? n.attrs.raw : n.textContent.replace(/\s+/g, "")}`)));
  return out;
};

/** What must hold after any action. */
function check(name: string, before: string, e: Editor, was: { doc: PMNode; said: string; raw: boolean }, loses: boolean): string[] {
  const bad: string[] = [];
  const out = md(e);
  if (!loses && !keepsWords(was.said, said(e.state.doc))) bad.push(`${name}: a word is gone\n${out}`);
  // stored and opened again: the same text, and the same blocks as on screen (nothing falls apart or becomes a raw block)
  const again = reopen(out);
  if (was.raw && keepsWords(said(e.state.doc), said(again.state.doc))) void 0; // next to a block that is kept as written, Markdown may read a list as part of it, or in its own way: the same text
  else if (md(again) !== out) bad.push(`${name}: not stable\n${out}\n=> ${md(again)}`);
  else if (JSON.stringify(shape(again)) !== JSON.stringify(shape(e))) bad.push(`${name}: reads back differently\n${out}\n${shape(again).filter((x) => !shape(e).includes(x)).join("\n")}`);
  // Undo gives back exactly what was there
  e.commands.undo();
  if (!e.state.doc.eq(was.doc) || md(e) !== before) bad.push(`${name}: undo`);
  return bad;
}
/** Everything a document says: its text, the text of kept-as-written blocks, and where its links and pictures point. */
const said = (doc: PMNode) => {
  const out: string[] = [];
  doc.descendants((n) => {
    if (n.isText) out.push(n.text!);
    else if (n.isLeaf) out.push(` ${n.attrs.raw ?? n.attrs.src ?? ""} `);
    else out.push("\n");
    for (const m of n.marks) if (m.attrs.href && !String(m.attrs.href).endsWith(n.text ?? "")) out.push(` ${m.attrs.href} `);
  });
  return out.join("").replace(/\[![A-Za-z]+\][+-]?/g, ""); // what a callout is called is its look, not its text
};

/** A checklist in a checklist's item next to other bullets there: read back as a kept-as-written block (as before these actions). */
const RAW_AFTER = ["nested_mixed block 0 to todo"];
/** An empty checklist item is one of the few things Markdown readers do not agree on; it is kept as written. */
const EMPTY = /reads back differently\n- \[ \]\n/;
/** The samples themselves read back as they look (what is wrong after an action is then the action's doing). */
const steady = (src: string) => {
  const e = open(src);
  const out = md(e);
  const again = reopen(out);
  return e.state.doc.children.some(isRawBlock) ? keepsWords(said(e.state.doc), said(again.state.doc)) : md(again) === out && JSON.stringify(shape(again)) === JSON.stringify(shape(e));
};

// The shapes above get every action on every block. The long real notes get every move, copy and deletion on their first blocks and
// a few of the conversions each (all of them together take minutes): BLOCKS_FULL=1 runs everything.
const FULL = !!process.env.BLOCKS_FULL;
const some = (name: string, i: number) => (FULL || SHAPES[name] ? KINDS : KINDS.filter((_, k) => (k + i + name.length) % 5 === 0));
describe("every action on every block of every sample", () => {
  it("has many samples", () => expect(SAMPLES.length).toBeGreaterThan(140));
  for (const [name, src] of SAMPLES) {
    it(name, () => {
      expect(steady(src)).toBe(true);
      const e = open(src);
      const before = md(e);
      const was = { doc: e.state.doc, said: said(e.state.doc), raw: e.state.doc.children.some(isRawBlock) };
      const bad: string[] = [];
      const count = Math.min(chunks(e.state.doc).length, FULL || SHAPES[name] ? 8 : 4);
      for (let i = 0; i < count; i++) {
        const raw = isRawBlock(e.state.doc.nodeAt(block(e, i).from));
        for (const dir of [-1, 1] as const) if (run(e, move(e.state, block(e, i), dir))) bad.push(...check(`${name} block ${i} ${dir < 0 ? "up" : "down"}`, before, e, was, false));
        if (run(e, duplicate(e.state, block(e, i)))) bad.push(...check(`${name} block ${i} twice`, before, e, was, false));
        if (!raw && run(e, remove(e.state, block(e, i)))) bad.push(...check(`${name} block ${i} gone`, before, e, was, true));
        for (const k of some(name, i)) if (run(e, turnInto(e.state, block(e, i), k, serializerOf(e)))) bad.push(...check(`${name} block ${i} to ${k}`, before, e, was, false));
      }
      expect(bad.filter((b) => !RAW_AFTER.includes(b.split(":")[0]!) && !EMPTY.test(b))).toEqual([]);
    });
  }
});

describe("list items", () => {
  const LIST = "- a\n- b\n  - b1\n  - b2\n- c";
  const after = (src: string, text: string, ...dirs: (-1 | 1)[]) => {
    const e = open(src);
    e.commands.setTextSelection(at(e, text) + 1);
    for (const d of dirs) run(e, move(e.state, unit(e, text), d));
    expect(e.state.selection.$from.parent.textContent).toContain(text); // the cursor goes along
    return md(e);
  };
  it("move among their siblings, with what is under them", () => {
    expect(after(LIST, "a", 1)).toBe("- b\n  - b1\n  - b2\n- a\n- c");
    expect(after(LIST, "c", -1, -1)).toBe("- c\n- a\n- b\n  - b1\n  - b2");
    expect(after(LIST, "b2", -1)).toBe("- a\n- b\n  - b2\n  - b1\n- c");
  });
  it("step out of a sub-list at its end, and out of the list at the end of that", () => {
    expect(after(LIST, "b1", -1)).toBe("- a\n- b1\n- b\n  - b2\n- c");
    expect(after(LIST, "b2", 1)).toBe("- a\n- b\n  - b1\n- b2\n- c");
    expect(after("- a\n- b\n\ntext\n\nmore", "b", 1)).toBe("- a\n\ntext\n\n- b\n\nmore");
    expect(after("- a\n- b\n\ntext\n\n- c", "b", 1, 1)).toBe("- a\n\ntext\n\n- c\n- b"); // two bullet lists that meet are one
    expect(after("text\n\n1. a\n2. b", "b", -1, -1)).toBe("1. b\n\ntext\n\n1. a");
  });
  it("a checkbox is never dropped by moving out of a sub-list of another kind", () => {
    expect(after("- a\n  - [x] t\n- b", "t", -1)).toBe("- a\n  - [x] t\n- b");
    expect(after("- [ ] a\n- [x] b\n\ntext", "b", 1)).toBe("- [ ] a\n\ntext\n\n- [x] b");
  });
  it("turn into something else in place, the rest of the list stays a list", () => {
    const e = open("1. a\n2. b\n3. c");
    run(e, turnInto(e.state, unit(e, "b"), "h2", serializerOf(e)));
    expect(md(e)).toBe("1. a\n\n## b\n\n2. c");
    e.commands.undo();
    run(e, turnInto(e.state, unit(e, "b"), "todo", serializerOf(e))); // "This item": the others keep their numbers
    expect(md(e)).toBe("1. a\n\n- [ ] b\n\n2. c");
    e.commands.undo();
    run(e, turnInto(e.state, block(e, 0), "todo", serializerOf(e))); // "Whole list"
    expect(md(e)).toBe("- [ ] a\n- [ ] b\n- [ ] c");
    expect(turnInto(open(LIST).state, unit(open(LIST), "b1"), "text", serializerOf(e))).toBeNull();
  });
  it("delete and duplicate", () => {
    const e = open(LIST);
    run(e, remove(e.state, unit(e, "b1")));
    run(e, remove(e.state, unit(e, "b2")));
    expect(md(e)).toBe("- a\n- b\n- c"); // the empty sub-list goes with its last item
    run(e, duplicate(e.state, unit(e, "c")));
    expect(md(e)).toBe("- a\n- b\n- c\n- c");
    const one = open("- only");
    run(one, remove(one.state, unit(one, "only")));
    expect(md(one)).toBe("");
    expect(one.state.doc.childCount).toBe(1);
  });
  it("drag: into another list of the same kind, out between blocks, never into itself", () => {
    const e = open("- a\n- b\n\ntext\n\n- c\n- d");
    const list = chunks(e.state.doc);
    expect(place(e.state, unit(e, "b"), { kind: "item", pos: unit(e, "b").from })).toBeNull();
    expect(place(e.state, { kind: "block", ...list[1]! }, { kind: "item", pos: unit(e, "a").from })).toBeNull();
    run(e, place(e.state, unit(e, "a"), { kind: "item", pos: unit(e, "d").from }));
    expect(md(e)).toBe("- b\n\ntext\n\n- c\n- a\n- d");
    run(e, place(e.state, unit(e, "b"), { kind: "block", pos: e.state.doc.content.size }));
    expect(md(e)).toBe("text\n\n- c\n- a\n- d\n- b");
    const nest = open(LIST);
    expect(place(nest.state, unit(nest, "b"), { kind: "item", pos: unit(nest, "b2").from })).toBeNull();
  });
});

describe("turn into", () => {
  const turn = (src: string, kind: TurnKind, i = 0) => {
    const e = open(src);
    run(e, turnInto(e.state, block(e, i), kind, serializerOf(e)));
    return md(e);
  };
  it("writes the Markdown one would write by hand", () => {
    expect(turn("Hello **you**", "h2")).toBe("## Hello **you**");
    expect(turn("one\ntwo", "h1")).toBe("# one\n\ntwo");
    expect(turn("Hello", "todo")).toBe("- [ ] Hello");
    expect(turn("- a\n- b", "text")).toBe("a\n\nb");
    expect(turn("- a\n- b", "quote")).toBe("> - a\n> - b");
    expect(turn("text", "callout")).toBe("> [!note]\n>\n> text");
    expect(turn("> [!tip] Mind\n>\n> this", "text")).toBe("Mind\n\nthis");
    expect(turn("> [!tip] Mind\n>\n> this", "quote")).toBe("> Mind\n>\n> this");
    expect(turn("see [x](https://e.org) and `y`", "code")).toBe("```\nsee [x](https://e.org) and `y`\n```");
    expect(turn("a * b_c", "code")).toBe("```\na * b_c\n```");
    expect(turn("```js\na\n\nb\n```", "text")).toBe("a\n\nb");
    expect(turn("| a |\n| --- |\n| 1 |", "code")).toBe("```\n| a |\n| --- |\n| 1 |\n```");
  });
  it("is not offered where it would lose something", () => {
    const no = (src: string, kind: TurnKind) => expect(turnInto(open(src).state, { kind: "block", ...chunks(open(src).state.doc)[0]! }, kind, () => "")).toBeNull();
    no("| a |\n| --- |\n| 1 |", "text");
    no("---\n\nx", "quote");
    no("```\na\nb\n```", "h1");
    for (const k of ["text", "h1", "h2", "h3", "bullets", "numbers", "todo"] as const) {
      no("```py\nif x:\n    y\n```", k); // its layout is part of it
      no("```\n\tone\n```", k);
      no("```\na    b\n```", k);
    }
    for (const k of ["quote", "callout", "toggle"] as const) expect(turn("```py\nif x:\n    y\n```", k)).toContain("> ```py\n> if x:\n>     y\n> ```");
    no("- [-] odd\n- [ ] x\n+ y", "text");
  });
  it("keeps the cursor at the same letter", () => {
    const e = open("intro\n\nHello world");
    e.commands.setTextSelection(at(e, "Hello world") + 6);
    run(e, turnInto(e.state, unit(e, "Hello"), "callout", serializerOf(e)));
    expect(e.state.doc.textBetween(e.state.selection.from, e.state.selection.from + 5)).toBe("world");
  });
});

describe("blocks kept as written", () => {
  const RAW = "before\n\n| a |\n| --- |\n| 1 | 2 | 3 |\n\nafter";
  it("move and copy byte for byte, without a version being asked for", () => {
    const e = open(RAW);
    let asked = 0;
    e.view.dom.addEventListener("ppos-raw-change", () => void asked++);
    run(e, move(e.state, block(e, 1), -1));
    expect(md(e)).toBe("| a |\n| --- |\n| 1 | 2 | 3 |\n\nbefore\n\nafter");
    run(e, duplicate(e.state, block(e, 0)));
    expect(md(e).split("| 1 | 2 | 3 |").length).toBe(3);
    expect(asked).toBe(0);
  });
  it("are deleted only after the page kept a version", async () => {
    const e = open(RAW);
    let go: () => void = () => undefined;
    e.view.dom.addEventListener("ppos-raw-change", (ev) => {
      const d = (ev as CustomEvent<{ handled: boolean; proceed: () => void }>).detail;
      d.handled = true;
      go = d.proceed;
    });
    run(e, remove(e.state, block(e, 1)));
    await Promise.resolve();
    expect(md(e)).toBe(RAW);
    go();
    expect(md(e)).toBe("before\n\nafter");
  });
});

/** Every place something could be put: between blocks, and between the items of every list. */
const gaps = (doc: PMNode): Gap[] => {
  const out: Gap[] = [];
  for (let p = 0, i = 0; i <= doc.childCount; p += doc.maybeChild(i)?.nodeSize ?? 0, i++) out.push({ kind: "block", pos: p });
  doc.descendants((n, pos) => {
    if (isList(n)) for (let p = pos + 1, i = 0; i <= n.childCount; p += n.maybeChild(i)?.nodeSize ?? 0, i++) out.push({ kind: "item", pos: p });
    return !n.isTextblock;
  });
  return out;
};
const units = (doc: PMNode): Unit[] => {
  const out: Unit[] = chunks(doc).map((c) => ({ kind: "block", ...c }));
  doc.descendants((n, pos, parent) => {
    if (isList(parent)) out.push({ kind: "item", from: pos, to: pos + n.nodeSize });
    return !n.isTextblock && n.type.name !== "blockquote";
  });
  return out;
};
const sorted = (doc: PMNode) => said(doc).split(/\s+/).filter(Boolean).sort().join(" ");

describe("every block and item into every gap", () => {
  const NOTES = [
    "- a\n  - sub\n- b",
    "intro\n\n- [x] only\n\nend",
    "- only",
    "- a\n  - b\n    - c\n      - d",
    "1. a\n   1. x\n2. b\n\ntext\n\n1. c",
    "- [ ] a\n  - [x] b\n  - [ ] c\n\n- p\n  - q",
    "- a\n  - [ ] t\n- b\n\n- [ ] u",
    "# H\n\n- a\n\n> - q\n>   - r\n\n- b",
    "- a\n\n  more of a\n\n  - n\n\n- b\n\n```\ncode\n```\n\n- z",
    "| a |\n| --- |\n| 1 | 2 | 3 |\n\n- a\n\n![[E]]\n\n<div>raw</div>\n",
    "- one\n\ntext\n\n- two\n\n- [ ] three\n\n1. four",
  ];
  for (const src of NOTES)
    it(JSON.stringify(src), () => {
      const e = open(src);
      const { doc } = e.state;
      const was = sorted(doc);
      const ticks = (d: PMNode) => { let n = 0; d.descendants((c) => void (c.attrs.checked === true && n++)); return n; };
      let moved = 0;
      for (const u of units(doc))
        for (const g of gaps(doc)) {
          const tr = place(e.state, u, g);
          if (!tr) continue;
          moved++;
          tr.doc.check();
          const where = `${JSON.stringify(u)} to ${JSON.stringify(g)}`;
          expect(sorted(tr.doc), where).toBe(was);
          expect(ticks(tr.doc), where).toBe(ticks(doc));
        }
      if (src !== "- only") expect(moved).toBeGreaterThan(0);
      expect(e.state.doc).toBe(doc);
    });
  it("the only item of a list dropped a few pixels away stays", () => {
    const e = open("- a\n  - sub\n- b");
    const u = unit(e, "sub");
    expect(place(e.state, u, { kind: "item", pos: u.from })).toBeNull();
    expect(place(e.state, u, { kind: "item", pos: u.to })).toBeNull();
  });
});

describe("Turn into with one item chosen", () => {
  it("changes only that item, in every list of the shapes, and reads back the same", () => {
    const bad: string[] = [];
    for (const src of [SHAPES.nested!, SHAPES.numbered!, SHAPES.tasks!, SHAPES.lists!, SHAPES.mixed!, "- a\n- b\n\n  more\n- c", "1. a\n   - x\n2. b"]) {
      const e = open(src);
      const before = md(e);
      const was = { doc: e.state.doc, said: said(e.state.doc), raw: false };
      const items = (d: PMNode) => { const out: string[] = []; d.descendants((n, _p, parent) => void (isList(parent) && out.push(`${n.type.name}|${n.attrs.checked}|${n.firstChild!.textContent}`))); return out; };
      for (const u of units(e.state.doc).filter((x) => x.kind === "item"))
        for (const k of KINDS) {
          const own = e.state.doc.nodeAt(u.from)!.firstChild!.textContent;
          const others = items(e.state.doc).filter((i) => !i.endsWith(`|${own}`));
          if (!run(e, turnInto(e.state, u, k, serializerOf(e)))) continue;
          const now = items(e.state.doc);
          if (["bullets", "numbers", "todo"].includes(k) && others.some((o) => !now.includes(o))) bad.push(`${src} ${own} to ${k}: another item changed`);
          bad.push(...check(`${JSON.stringify(src)} ${own} to ${k}`, before, e, was, false));
        }
    }
    expect(bad.filter((b) => !EMPTY.test(b))).toEqual([]);
  });
  it("says what a change drops: ticks and the language of code", () => {
    const say = (src: string, kind: TurnKind, i = 0) => {
      const e = open(src);
      const tr = turnInto(e.state, block(e, i), kind, serializerOf(e))!;
      return droppedBy(e.state.doc, tr.doc, kind);
    };
    expect(say("- [x] a\n- [x] b\n- [ ] c", "bullets")).toBe("2 ticks removed");
    expect(say("- [x] a", "text")).toBe("1 tick removed");
    expect(say("- [x] a", "quote")).toBeNull(); // still a checklist, in a quote
    expect(say("- [x] a", "code")).toBeNull(); // written as [x]
    expect(say("- [ ] a", "bullets")).toBeNull();
    expect(say("```js\na()\n```", "text")).toBe("code language “js” removed");
    expect(say("```js\na()\n```", "callout")).toBeNull();
  });
});
