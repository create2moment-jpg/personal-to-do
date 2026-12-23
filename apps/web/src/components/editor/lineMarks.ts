import { type Editor, Extension } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { type EditorState, Plugin, PluginKey, Selection, TextSelection, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { CALLOUT } from "../../lib/noteFormats";
import "../../styles/line-marks.css";

/**
 * Marks on a line (B-155): important, question, decision, follow up. In the note's text a mark is a plain word in braces
 * at the start of the line, `- [ ] {question} Who owns it?`, so it reads the same anywhere; `{question done}` says it is
 * settled. Here the word is hidden and drawn as a small sign. Marks are set by ordinary editor transactions, and how a
 * note is read and written is not touched.
 */

export const MARK_KINDS = ["important", "question", "decision", "follow up"] as const;
export type MarkKind = (typeof MARK_KINDS)[number];

export const MARKS: Record<MarkKind, { name: string; sign: string; key: string; shown: string }> = {
  important: { name: "Important", sign: "!", key: "Alt-Shift-i", shown: "Alt ⇧ I" },
  question: { name: "Question", sign: "?", key: "Alt-Shift-q", shown: "Alt ⇧ Q" },
  decision: { name: "Decision", sign: "◆", key: "Alt-Shift-d", shown: "Alt ⇧ D" },
  "follow up": { name: "Follow up", sign: "→", key: "Alt-Shift-u", shown: "Alt ⇧ U" },
};
export const canBeDone = (kind: MarkKind) => kind === "question" || kind === "follow up";

const ONE = /\{(important|decision|(?:question|follow up)(?: done)?)\}(?:[ \u00a0]+|$|(?=\{))/y;
/** The text of a line without the marks at its start. */
export const withoutMarks = (text: string) => text.replace(/^\s*(?:\{(?:important|decision|(?:question|follow up)(?: done)?)\}(?:\s+|$|(?=\{)))+/, "");

export interface FoundMark {
  kind: MarkKind;
  done: boolean;
  from: number;
  /** After the spaces that follow it. */
  to: number;
}
export interface MarkLine {
  /** Where the line's text starts and ends. */
  start: number;
  end: number;
  /** The paragraph. */
  block: number;
  marks: FoundMark[];
}

/** The lines of the paragraphs (a hard line break starts a new one); not of code, headings or tables. */
export function markLines(doc: PMNode, from = 0, to = doc.content.size): MarkLine[] {
  const out: MarkLine[] = [];
  doc.nodesBetween(from, to, (node, pos) => {
    if (node.type.spec.tableRole) return false;
    if (!node.isTextblock) return true;
    if (node.type.name !== "paragraph") return false;
    let start = pos + 1;
    let text = "";
    let code: [number, number][] = [];
    const line = (end: number) => {
      // (every line of the paragraph is looked at; only those inside the range are given)
      // (a callout's title gets no mark: a word before "[!note]" would undo the callout)
      if (end >= from && start <= to && !(start === pos + 1 && CALLOUT.test(node.textContent))) {
        const marks: FoundMark[] = [];
        ONE.lastIndex = 0;
        for (let m = ONE.exec(text); m; m = ONE.exec(text)) {
          const [a, b] = [start + m.index, start + ONE.lastIndex];
          if (code.some(([x, y]) => a < y && b > x)) break;
          marks.push({ kind: m[1]!.replace(/ done$/, "") as MarkKind, done: m[1]!.endsWith(" done"), from: a, to: b });
          if (ONE.lastIndex >= text.length) break;
        }
        out.push({ start, end, block: pos, marks });
      }
    };
    node.forEach((child, offset) => {
      const at = pos + 1 + offset;
      if (child.type.name === "hardBreak") {
        line(at);
        start = at + 1;
        text = "";
        code = [];
        return;
      }
      if (child.marks.some((m) => m.type.name === "code")) code.push([at, at + child.nodeSize]);
      text += child.isText ? child.text! : "\ufffc".repeat(child.nodeSize);
    });
    line(pos + node.nodeSize - 1);
    return false;
  });
  return out;
}

/** What is drawn (for the tests): each sign and hidden word, by place. */
export const drawn = (state: EditorState) => (key.getState(state)?.find() ?? []).map((d) => `${d.from}-${d.to}`).sort();
export const drawnAfresh = (state: EditorState) => draw(state.doc).find().map((d) => `${d.from}-${d.to}`).sort();

/** The mark set on every line of the range, or taken off when all of them have it. One transaction, so one Undo. */
export function toggleMark(state: EditorState, kind: MarkKind, from = state.selection.from, to = state.selection.to): Transaction | null {
  let lines = markLines(state.doc, from, to);
  // a selection that ends at the start of a line does not mean that line
  if (to > from) lines = lines.filter((l, i) => i === 0 || l.start < to);
  if (lines.length > 1) lines = lines.filter((l) => l.end > l.start);
  if (!lines.length) return null;
  const has = lines.every((l) => l.marks.some((m) => m.kind === kind));
  const tr = state.tr;
  for (const l of [...lines].reverse()) {
    const mine = l.marks.filter((m) => m.kind === kind);
    if (has) for (const m of [...mine].reverse()) tr.delete(m.from, m.to);
    else if (!mine.length) {
      const last = l.marks[l.marks.length - 1];
      const at = last ? last.to : l.start;
      const gap = last && !/[ \u00a0]$/.test(state.doc.textBetween(last.from, last.to)) ? " " : "";
      tr.replaceWith(at, at, state.schema.text(`${gap}{${kind}} `));
    }
  }
  return tr.docChanged ? tr.scrollIntoView() : null;
}

/** Say a question or follow up done, or open again. */
export function toggleDone(state: EditorState, mark: FoundMark): Transaction {
  const word = state.doc.textBetween(mark.from, mark.to);
  const at = mark.from + word.indexOf("}");
  return mark.done ? state.tr.delete(at - " done".length, at) : state.tr.insertText(" done", at);
}

/** Where the marked line of the list is: the one with its words nearest to its place among the marked lines. */
export function findMarkLine(doc: PMNode, position: number, text: string): number | null {
  const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const marked = markLines(doc).filter((l) => l.marks.length && plain(doc.textBetween(l.marks[l.marks.length - 1]!.to, l.end)));
  const want = plain(text);
  const same = marked.map((l, i) => ({ l, i })).filter(({ l }) => plain(doc.textBetween(l.marks[l.marks.length - 1]!.to, l.end)) === want);
  same.sort((a, b) => Math.abs(a.i - position) - Math.abs(b.i - position));
  return (same[0]?.l ?? marked[position])?.block ?? null;
}

const key = new PluginKey<DecorationSet>("lineMarks");

function sign(mark: FoundMark, editable: boolean) {
  const { name, sign: glyph } = MARKS[mark.kind];
  const el = document.createElement("span");
  el.className = `lm-sign lm-${mark.kind.replace(" ", "-")}${mark.done ? " lm-done" : ""}`;
  el.contentEditable = "false";
  const word = `${name}${mark.done ? ", done" : ""}`;
  el.title = editable && canBeDone(mark.kind) ? `${word}. Click to ${mark.done ? "open it again" : "say it is done"}.` : word;
  const seen = el.appendChild(document.createElement("span"));
  seen.setAttribute("aria-hidden", "true");
  seen.textContent = mark.done ? "✓" : glyph;
  const said = el.appendChild(document.createElement("span"));
  said.className = "sr-only";
  said.textContent = `${word}: `;
  return el;
}

function decorations(doc: PMNode, from = 0, to = doc.content.size) {
  const decos: Decoration[] = [];
  for (const l of markLines(doc, from, to))
    for (const m of l.marks) {
      decos.push(Decoration.widget(m.from, (view) => sign(m, view.editable), { side: -1, key: `lm|${m.kind}|${m.done}`, ignoreSelection: true }));
      decos.push(Decoration.inline(m.from, m.to, { class: "lm-word" }));
    }
  return decos;
}
const draw = (doc: PMNode) => DecorationSet.create(doc, decorations(doc));

/** Only the blocks that changed are read again: a long note is not gone through at every key. */
function redraw(tr: Transaction, old: DecorationSet): DecorationSet {
  const start = tr.before.content.findDiffStart(tr.doc.content);
  if (start === null) return old.map(tr.mapping, tr.doc);
  const end = Math.max(start, tr.before.content.findDiffEnd(tr.doc.content)!.b);
  let set = old.map(tr.mapping, tr.doc);
  const size = tr.doc.content.size;
  tr.doc.nodesBetween(Math.max(0, Math.min(start, size) - 1), Math.min(size, end + 1), (node, pos) => {
    if (!node.isTextblock) return true;
    const [from, to] = [pos + 1, pos + node.nodeSize - 1];
    set = set.remove(set.find(from, to)).add(tr.doc, decorations(tr.doc, from, to));
    return false;
  });
  return set;
}

/** The line whose words start where the cursor is, when it has marks. */
function lineAfterMarks(state: EditorState): MarkLine | null {
  const { selection } = state;
  if (!selection.empty) return null;
  return markLines(state.doc, selection.from, selection.from).find((l) => l.marks.length && l.marks[l.marks.length - 1]!.to === selection.from) ?? null;
}

export const LineMarks = Extension.create({
  name: "lineMarks",
  priority: 1001, // its keys come before those of lists
  addKeyboardShortcuts() {
    const toggle = (kind: MarkKind) => () => {
      const tr = this.editor.isEditable && toggleMark(this.editor.state, kind);
      if (tr) this.editor.view.dispatch(tr);
      return true;
    };
    return {
      ...Object.fromEntries(MARK_KINDS.map((k) => [MARKS[k].key, toggle(k)])),
      // the words of a mark are hidden: the keys step over them as if they were not there
      Backspace: () => {
        const line = lineAfterMarks(this.editor.state);
        if (!line) return false;
        const last = line.marks[line.marks.length - 1]!;
        this.editor.view.dispatch(this.editor.state.tr.delete(last.from, last.to).scrollIntoView());
        return true;
      },
      ArrowLeft: () => {
        const line = lineAfterMarks(this.editor.state);
        const before = line && line.start > 1 ? Selection.findFrom(this.editor.state.doc.resolve(line.start - 1), -1) : null;
        if (!before) return !!line;
        this.editor.view.dispatch(this.editor.state.tr.setSelection(before).scrollIntoView());
        return true;
      },
      Enter: () => {
        const { state } = this.editor;
        const line = lineAfterMarks(state);
        // Enter before the words: a new line above, and the mark stays with its words
        if (!line || line.start !== line.block + 1 || state.selection.from >= line.end) return false;
        const $block = state.doc.resolve(line.block);
        const inItem = $block.depth > 0 && /^(listItem|taskItem)$/.test($block.parent.type.name) && $block.index() === 0;
        const above = inItem ? $block.parent.type.createAndFill() : state.schema.nodes.paragraph!.create();
        if (!above) return false;
        this.editor.view.dispatch(state.tr.insert(inItem ? $block.before() : line.block, above).scrollIntoView());
        return true;
      },
    };
  },
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key,
        state: {
          init: (_, state) => draw(state.doc),
          apply: (tr, old) => (tr.docChanged ? redraw(tr, old) : old),
        },
        appendTransaction(transactions, _old, state) {
          const { selection } = state;
          if (!(selection instanceof TextSelection) || !selection.empty || !transactions.some((t) => t.selectionSet || t.docChanged)) return null;
          // the cursor does not stop before or inside the hidden words
          const line = markLines(state.doc, selection.from, selection.from).find((l) => l.marks.length && selection.from >= l.start && selection.from < l.marks[l.marks.length - 1]!.to);
          return line ? state.tr.setSelection(TextSelection.create(state.doc, line.marks[line.marks.length - 1]!.to)) : null;
        },
        props: {
          decorations: (state) => key.getState(state),
          handleDOMEvents: {
            click: (view, event) => {
              const el = (event.target as HTMLElement).closest?.<HTMLElement>(".lm-sign");
              if (!el || !view.editable) return false;
              const at = view.posAtDOM(el, 0);
              const mark = markLines(view.state.doc, at, at).flatMap((l) => l.marks).find((m) => m.from === at);
              if (!mark || !canBeDone(mark.kind)) return false;
              view.dispatch(toggleDone(view.state, mark));
              return true;
            },
          },
        },
      }),
    ];
  },
});

/** From the / menu and the block menu. */
export function markLine(editor: Editor, kind: MarkKind) {
  const tr = toggleMark(editor.state, kind);
  if (tr) editor.view.dispatch(tr);
  editor.view.focus();
}
