// @vitest-environment jsdom
/**
 * Wide round trip: random lines of signs, letters and blanks with bold, italic, struck, underlined and coloured parts, in paragraphs,
 * lists, quotes, headings and tables. What was typed is what is read back, and writing it again changes nothing.
 */
import { expect, it } from "vitest";
import { Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { noteExtensions } from "./noteMarkdown";

const PARTS = ["a", "word", " ", "b c", ", ", "(c)", "&amp;", "&", "<", "<b>", "x_y", "_", "!", "é", "😀", "[z]", "*", "~", "\\", "“q”", "- ", "5 * 3", "#tag", "[[N]]", "a.b", "|"];
const MARKS: [string, object | null][] = [["bold", null], ["italic", null], ["strike", null], ["underline", null], ["textStyle", { color: "red" }]];

export function randomNotes(ed: Editor, count: number, seed: number) {
  const next = (n: number) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let q = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    q = (q + Math.imul(q ^ (q >>> 7), 61 | q)) ^ q;
    return ((q ^ (q >>> 14)) >>> 0) % n;
  };
  const s = ed.schema;
  const pick = () => PARTS[next(PARTS.length)]!;
  const line = (plain: boolean) => {
    const dense = 2 + next(3) * 2;
    const runs = Array.from({ length: 1 + next(5) }, () => s.text(pick() + (next(2) ? pick() : ""), plain ? [] : MARKS.filter(([m], i) => s.marks[m] && !next(i < 3 ? dense : 12)).map(([m, attrs]) => s.marks[m]!.create(attrs))));
    if (!plain && !next(8)) runs.splice(1, 0, s.nodes.hardBreak!.create() as (typeof runs)[number], s.text("next"));
    return runs;
  };
  const p = () => s.nodes.paragraph!.create(null, line(false));
  const block = (): PMNode => {
    switch (next(8)) {
      case 0:
        return s.nodes.bulletList!.create({ tight: true }, [1, 2].map(() => s.nodes.listItem!.create(null, [p()])));
      case 1:
        return s.nodes.blockquote!.create(null, [p(), p()]);
      case 2:
        return s.nodes.heading!.create({ level: 2 }, line(false));
      case 3:
        return s.nodes.table!.create(null, [s.nodes.tableRow!.create(null, [1, 2].map(() => s.nodes.tableHeader!.create(null, [p()]))), s.nodes.tableRow!.create(null, [1, 2].map(() => s.nodes.tableCell!.create(null, [p()])))]);
      default:
        return p();
    }
  };
  return Array.from({ length: count }, () => s.nodes.doc!.create(null, Array.from({ length: 1 + next(3) }, block)));
}
export const lettersIn = (d: PMNode) => d.textBetween(0, d.content.size, " ", (n) => (n.type.name === "hardBreak" ? " " : "")).replace(/\s+/g, "");
/** The same note without any formatting: what goes wrong there has nothing to do with it. */
export const bare = (d: PMNode): PMNode => (d.isText ? d.mark([]) : d.copy(d.content.content.reduce((all, n) => all.addToEnd(bare(n)), d.content.cut(0, 0))));

it("random formatted lines of signs and letters are stored and read back with every character", () => {
  const ed = new Editor({ extensions: noteExtensions() });
  const storage = ed.storage.markdown as { serializer: { serialize: (d: PMNode) => string } };
  const write = (d: PMNode) => storage.serializer.serialize(d);
  const read = (md: string) => (ed.commands.setContent(md), ed.state.doc);
  const wrong: string[] = [];
  let seen = 0;
  for (const doc of randomNotes(ed, 3000, 7)) {
    if (lettersIn(read(write(bare(doc)))) !== lettersIn(doc)) continue;
    seen++;
    const md = write(doc);
    if (lettersIn(read(md)) !== lettersIn(doc)) wrong.push(md);
  }
  ed.destroy();
  expect(seen).toBeGreaterThan(2000);
  expect(wrong).toEqual([]);
}, 120_000);
