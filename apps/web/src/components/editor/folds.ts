import type { Node as PMNode } from "@tiptap/pm/model";
import { calloutMarker, type Span } from "./blockModel";

/** What can be folded in a note (B-067): everything under a heading, and what is under the first line of a `> [!note]-` toggle. */
export interface Foldable {
  kind: "heading" | "toggle";
  /** The heading, or the toggle's box. */
  pos: number;
  /** The end of the line that stays visible. */
  head: number;
  /** What is hidden when it is folded. */
  hide: Span;
  /** How many blocks that is. */
  count: number;
  /** What its state is remembered by: kind, text and which one of several with the same text. Never stored as text (see foldMemory). */
  key: string;
  /** Its state until the person changes it: `-` is folded, `+` and headings are open. */
  start: boolean;
}

export function foldablesIn(doc: PMNode): Foldable[] {
  const out: Foldable[] = [];
  const seen = new Map<string, number>();
  const add = (f: Omit<Foldable, "key">, name: string) => {
    const n = seen.get(name) ?? 0;
    seen.set(name, n + 1);
    out.push({ ...f, key: `${name}\n${n}` });
  };
  const tops: { node: PMNode; pos: number }[] = [];
  doc.forEach((node, pos) => void tops.push({ node, pos }));
  tops.forEach(({ node, pos }, i) => {
    if (node.type.name === "heading") {
      let j = i + 1;
      while (j < tops.length && !(tops[j]!.node.type.name === "heading" && tops[j]!.node.attrs.level <= node.attrs.level)) j++;
      const from = pos + node.nodeSize;
      const to = j < tops.length ? tops[j]!.pos : doc.content.size;
      // the empty line at the end of a note is not content
      const inside = tops.slice(i + 1, j).filter((t) => t.node.content.size || t.node.type.name !== "paragraph");
      if (inside.length) add({ kind: "heading", pos, head: from - 1, hide: { from, to }, count: inside.length, start: false }, `h${node.attrs.level}|${node.textContent}`);
      return;
    }
    if (node.isTextblock || node.isAtom) return;
    node.descendants((n, at) => box(n, pos + 1 + at));
    box(node, pos);
  });
  function box(node: PMNode, pos: number): boolean {
    if (node.isTextblock) return false;
    const m = node.type.name === "blockquote" ? calloutMarker(node) : null;
    if (!m?.fold) return true;
    const first = node.firstChild!;
    let head = pos + 2 + first.content.size;
    let split = false;
    first.forEach((c, at) => {
      if (split || c.type.name !== "hardBreak") return;
      split = true;
      head = pos + 2 + at;
    });
    const count = node.childCount - 1 + (split ? 1 : 0); // 0: nothing is written under it yet; its arrow makes a line for that
    add({ kind: "toggle", pos, head, hide: { from: head, to: pos + node.nodeSize - 1 }, count, start: m.fold === "-" }, `t|${first.textBetween(0, head - pos - 2, " ").replace(/^\[![^\]]+\][+-]?\s*/, "")}`);
    return true;
  }
  return out.sort((a, b) => a.pos - b.pos);
}
