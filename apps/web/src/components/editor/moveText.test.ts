// @vitest-environment jsdom
// Blocks on their way to another note: what is taken out plus what stays is the whole note, whatever the blocks are.
import { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it } from "vitest";
import { freeTitle, linkTo, rankNotes } from "../../lib/noteContent";
import { guardMarkdown } from "../../lib/noteGuard";
import { noteExtensions } from "../../lib/noteMarkdown";
import { chunks, keepsWords, serializerOf, unitAt } from "./blockModel";
import { aboutPiece, takeOut } from "./moveText";
import { noteTools } from "./noteTools";

const editors: Editor[] = [];
afterEach(() => editors.splice(0).forEach((e) => e.destroy()));
const open = (text: string) => {
  const e = new Editor({ extensions: [...noteExtensions(), ...noteTools()], content: guardMarkdown(text) });
  editors.push(e);
  return e;
};
const md = (e: Editor) => serializerOf(e)(e.state.doc).trim();
const at = (e: Editor, text: string) => {
  let pos = -1;
  e.state.doc.descendants((n, p) => void (pos < 0 && n.isTextblock && n.textContent.includes(text) && (pos = p + 1)));
  return unitAt(e.state.doc, pos)!;
};

const BLOCKS = [
  "# Heading one",
  "Text with **bold**, `code`, ==mark== and [a link](https://example.org/a_b?c=1&d=2).",
  "![A picture](/api/notes/files/cat.png)",
  "- [ ] open\n- [x] done\n    - [ ] under it",
  "> [!warning]- Careful\n> text in it\n>\n> - a point",
  "| a | b |\n| --- | --- |\n| [[Other\\|shown]] | 2 |",
  "```js\nconst a = 1;\n\n// two\n```",
  "1. one\n2. two",
  '<div align="center">\n<b>as written</b>\n</div>',
  "See [[Other#Part|there]] and [[Plan]].",
];

describe("taking blocks out", () => {
  it("each block leaves exactly as it is stored, and the rest stays as it is", () => {
    const e = open(BLOCKS.join("\n\n"));
    const all = chunks(e.state.doc);
    const before = md(e);
    expect(all.length).toBe(BLOCKS.length);
    for (const c of all) {
      const out = takeOut(e, { kind: "block", ...c }, null)!;
      const piece = out.piece.trim();
      expect(before).toContain(piece);
      expect(before.replace(piece, "").replace(/\n{3,}/g, "\n\n").trim()).toBe(out.left.trim());
      const there = open(`Before.\n\n${piece}`); // read again in the other note: the same block
      expect(md(there)).toBe(`Before.\n\n${piece}`);
    }
    expect(md(e)).toBe(before); // the editor itself was not touched
  });

  it("random stretches: every word is in exactly one of the two", () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    for (let run = 0; run < 25; run++) {
      const e = open(Array.from({ length: 9 }, () => BLOCKS[rnd(BLOCKS.length)]).join("\n\n"));
      const all = chunks(e.state.doc);
      const a = rnd(all.length);
      const b = a + rnd(all.length - a);
      const out = takeOut(e, { kind: "block", from: all[a]!.from, to: all[b]!.to }, null)!;
      const both = `${out.piece}\n\n${out.left}`.replace(/^\s*\d+\. /gm, "");
      const whole = md(e).replace(/^\s*\d+\. /gm, "");
      expect(keepsWords(whole, both) && keepsWords(both, whole)).toBe(true);
    }
  });

  it("an item goes with what is under it, inside a list of its own; its list keeps the rest", () => {
    const e = open("- [ ] open\n- [x] done\n    - [ ] under it\n- [ ] last");
    expect(takeOut(e, at(e, "done"), null)).toEqual({ piece: "- [x] done\n  - [ ] under it", left: "- [ ] open\n- [ ] last" });
    const n = open("4. four\n5. five");
    expect(takeOut(n, at(n, "five"), null)!.piece).toBe("1. five");
  });

  it("leaves a link where the text was", () => {
    const e = open("one\n\n## Part\n\ntwo");
    const unit = at(e, "Part");
    expect(aboutPiece(e.state.doc, unit)).toEqual({ heading: "Part", words: "Part" });
    expect(takeOut(e, unit, "[[Plan#Part]]")!.left.replace(/\\/g, "")).toBe("one\n\n[[Plan#Part]]\n\ntwo");
    const l = open("- a\n- b");
    expect(takeOut(l, at(l, "b"), "[[Plan]]")!.left.replace(/\\/g, "")).toBe("- a\n- [[Plan]]");
    const only = open("- a");
    expect(takeOut(only, at(only, "a"), null)!.left).toBe("");
  });
});

describe("choosing the note", () => {
  const all = ["Plan", "Weekly plan", "Garden", "plan"].map((title, i) => ({ id: `n${i}`, title }));
  it("recent first, never the note itself; typed words must all be there", () => {
    expect(rankNotes(all, "", "n0").map((t) => t.id)).toEqual(["n1", "n2", "n3"]);
    expect(rankNotes(all, "plan", "n3").map((t) => t.id)).toEqual(["n0", "n1"]);
    expect(rankNotes(all, "gx", "n0")).toEqual([]);
  });
  it("a new title is free, and a link is only left when it is clear", () => {
    expect(freeTitle(" weekly  Plan ", all)).toBe("weekly Plan (2)");
    expect(linkTo("Garden", "Bed 1", all)).toBe("[[Garden#Bed 1]]");
    expect(linkTo("Garden", "a|b", all)).toBe("[[Garden]]");
    expect(linkTo("Plan", null, all)).toBeNull();
    expect(linkTo("a#b", null, all)).toBeNull();
  });
});
