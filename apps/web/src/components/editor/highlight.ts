import { Extension } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import type { Mark, Node as PMNode } from "@tiptap/pm/model";
import { type EditorState, Plugin, PluginKey, TextSelection, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { findMath } from "../mathScan";

/**
 * `==highlighted==` text (Obsidian's form). It stays ordinary text in the note, like `[[links]]` and `$maths$`: only its
 * look changes, so a note that already holds `==` is never written differently because of it.
 */

/** A textblock's text with offsets that match positions; code, maths and anything that is not text cannot hold a `==`. */
function flat(block: PMNode): string {
  let s = "";
  block.forEach((n) => (s += n.isText && !n.marks.some((m) => m.type.name === "code") ? n.text! : "￼".repeat(n.nodeSize)));
  if (s.includes("$")) for (const m of findMath(s)) s = s.slice(0, m.from) + "￼".repeat(m.to - m.from) + s.slice(m.to);
  return s;
}

export interface Range {
  from: number;
  to: number;
}
const HIGHLIGHT = /(?<!=)==(?=[^\s=])(?:(?!==)[^\n])*?(?<=[^\s=])==(?!=)/g;
const known = new WeakMap<PMNode, Range[]>(); // a line that did not change is the same object: it is looked at once
/** The `==…==` ranges of one textblock (offsets in it, the marks included). */
export const highlightsIn = (block: PMNode): Range[] => {
  let found = known.get(block);
  if (!found) {
    const s = flat(block);
    found = s.includes("==") ? [...s.matchAll(HIGHLIGHT)].map((m) => ({ from: m.index!, to: m.index! + m[0].length })) : [];
    known.set(block, found);
  }
  return found;
};

/** The parts of a selection in ordinary text, one per textblock, without the blanks at their ends. */
function parts(state: EditorState) {
  const { from, to } = state.selection;
  const out: { block: PMNode; start: number; from: number; to: number; found: Range[] }[] = [];
  state.doc.nodesBetween(from, to, (block, pos) => {
    if (!block.isTextblock) return true;
    if (block.type.spec.code) return false;
    const start = pos + 1;
    const s = flat(block);
    let a = Math.max(from - start, 0);
    let b = Math.min(to - start, s.length);
    // never cut into code, maths or a [[link]]: take all of it
    for (const m of s.matchAll(/￼+|\[\[[^[\]\n]*\]\]/g)) {
      const end = m.index! + m[0].length;
      if (a > m.index! && a < end) a = m.index!;
      if (b > m.index! && b < end) b = end;
    }
    while (a < b && /\s/.test(s[a]!)) a++;
    while (b > a && /\s/.test(s[b - 1]!)) b--;
    if (a < b) out.push({ block, start, from: a, to: b, found: highlightsIn(block) });
    return false;
  });
  return out;
}

function around(doc: PMNode, from: number, to: number, before: string | undefined, after: string | undefined): readonly Mark[] {
  const letter = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);
  const left = doc.resolve(from).nodeBefore?.marks ?? [];
  const right = doc.resolve(to).nodeAfter?.marks ?? [];
  let all: readonly Mark[] | null = null;
  doc.nodesBetween(from, to, (n) => void (n.isInline && (all = all ? all.filter((m) => m.isInSet(n.marks)) : n.marks)));
  return ((all ?? []) as readonly Mark[]).filter((m) => {
    if (m.type.name === "code" || m.type.name === "link") return false;
    const l = !!m.isInSet(left);
    const r = !!m.isInSet(right);
    return (l || r) && (l || !letter(before)) && (r || !letter(after));
  });
}

const covers = (h: Range, p: Range) => h.from <= p.from && h.to >= p.to;
export const isHighlighted = (state: EditorState): boolean => {
  const all = state.selection.empty ? [] : parts(state);
  return all.length > 0 && all.every((p) => p.found.some((h) => covers(h, p)));
};

/** Highlight the selected text, or take the highlight off when all of it has one. */
export function toggleHighlight(state: EditorState): Transaction | null {
  if (state.selection.empty) return null;
  const all = parts(state);
  if (!all.length) return null;
  const off = isHighlighted(state);
  const tr = state.tr;
  for (const p of [...all].reverse()) {
    const touching = p.found.filter((h) => h.from < p.to && h.to > p.from);
    const from = Math.min(p.from, ...touching.map((h) => h.from));
    const to = Math.max(p.to, ...touching.map((h) => h.to));
    const s = flat(p.block);
    if (!off && (s[from - 1] === "=" || s[to] === "=" || (s[from] === "=" && !touching.length) || (s[to - 1] === "=" && !touching.length))) continue; // `a===b`: no way to write that
    const at = p.start;
    // Bold (…) that covers all of it and runs on to one side goes around the `==`, not across it: `**bold ==text==**`.
    // Only where Markdown can still read the `**` there: not between a letter and the `==`.
    const wide = around(state.doc, at + from, at + to, s[from - 1], s[to]);
    const edge = (pos: number): readonly Mark[] => {
      const $pos = state.doc.resolve(pos);
      const after = $pos.nodeAfter?.marks ?? [];
      const through = ($pos.nodeBefore?.marks ?? []).filter((m) => m.type.name !== "code" && m.isInSet(after)); // formatting that runs on through this place
      return wide.reduce((set, m) => m.addToSet(set), through as readonly Mark[]);
    };
    const close = edge(at + to);
    const open = edge(at + from);
    if (!off) tr.insert(at + to, state.schema.text("==", close));
    for (const h of [...touching].reverse()) tr.delete(at + h.to - 2, at + h.to).delete(at + h.from, at + h.from + 2);
    if (!off) tr.insert(at + from, state.schema.text("==", open));
  }
  if (!tr.docChanged) return null;
  const { from, to } = state.selection;
  tr.setSelection(TextSelection.between(tr.doc.resolve(tr.mapping.map(from, 1)), tr.doc.resolve(tr.mapping.map(to, -1))));
  return closeHistory(tr);
}

interface Shown {
  all: Range[]; // positions in the document
  /** Drawn with every `==` hidden; kept and moved along while typing elsewhere. */
  set: DecorationSet;
}
const key = new PluginKey<Shown>("highlights");
function scan(doc: PMNode): Range[] {
  const out: Range[] = [];
  doc.descendants((n, pos) => {
    if (!n.isTextblock) return true;
    if (!n.type.spec.code) for (const h of highlightsIn(n)) out.push({ from: pos + 1 + h.from, to: pos + 1 + h.to });
    return false;
  });
  return out;
}

const signs = (h: Range, shown: boolean) => {
  const mark = { class: shown ? "hl-mark" : "hl-mark hl-hidden" };
  return [Decoration.inline(h.from, h.from + 2, mark), Decoration.inline(h.to - 2, h.to, mark)];
};
const draw = (doc: PMNode, all: Range[]): DecorationSet =>
  all.length ? DecorationSet.create(doc, all.flatMap((h) => [...signs(h, false), Decoration.inline(h.from + 2, h.to - 2, { class: "hl", nodeName: "mark" })])) : DecorationSet.empty;
function next(tr: Transaction, old: Shown): Shown {
  if (!tr.docChanged) return old;
  const all = scan(tr.doc);
  if (!all.length) return { all, set: DecorationSet.empty };
  // moved along when no highlight was touched and none came or went
  let same = tr.steps.length === 1 && all.length === old.all.length && all.every((h, i) => h.from === tr.mapping.map(old.all[i]!.from) && h.to === tr.mapping.map(old.all[i]!.to));
  if (same) tr.mapping.maps[0]!.forEach((from, to) => old.all.some((h) => to >= h.from && from <= h.to) && (same = false));
  return { all, set: same ? old.set.map(tr.mapping, tr.doc) : draw(tr.doc, all) };
}

/** Shows `==text==` as highlighted text; the `==` themselves show while the cursor is in it, so they can be edited. */
export const Highlights = Extension.create({
  name: "highlights",
  addProseMirrorPlugins() {
    const editor = this.editor;
    return [
      new Plugin<Shown>({
        key,
        state: { init: (_c, s) => ({ all: scan(s.doc), set: draw(s.doc, scan(s.doc)) }), apply: next },
        props: {
          decorations(state) {
            const shown = key.getState(state);
            if (!shown?.all.length) return DecorationSet.empty;
            const { from, to } = state.selection;
            const at = editor.isEditable ? shown.all.filter((h) => from <= h.to && to >= h.from) : [];
            // the highlight with the cursor in it shows its `==`
            return at.reduce((set, h) => set.remove(set.find(h.from, h.to, () => true).filter((d) => (d.to === h.from + 2 && d.from === h.from) || (d.from === h.to - 2 && d.to === h.to))).add(state.doc, signs(h, true)), shown.set);
          },
        },
      }),
    ];
  },
});
