import { closeHistory, history, redo, undo } from "@tiptap/pm/history";
import { keymap } from "@tiptap/pm/keymap";
import { Fragment, type Node, Schema, Slice } from "@tiptap/pm/model";
import { EditorState, Plugin, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet, EditorView } from "@tiptap/pm/view";
import { useEffect, useRef, useState } from "react";
import { MAX_TEXT } from "../../lib/board";
import { focusBeforeClick } from "../../lib/clickCaret";
import { cut, headOf, indentList, LOOKS, markIndent, markRoom, nextPoint, openAt, type Piece, probe, scan, type Sel, setList, settle, tick } from "../../lib/boardFormat";
import { cx } from "../../lib/util";
import { editorChanged, inTextBar, type OpenEditor, setActiveEditor } from "./activeEditor";
import { fits, type FormatOp, formatOpen } from "./formatOps";
import { Counter, type EditorProps } from "./Editor";

/* The text box of an item. What it holds is the stored text itself, character by character, one node per line; how the words look is only
   painted over it. So nothing is converted, and a text that was opened and closed is the same text. */
const schema = new Schema({
  nodes: {
    doc: { content: "line+" },
    line: { content: "text*", whitespace: "pre", toDOM: () => ["div", { class: "b-line" }, 0], parseDOM: [{ tag: "div", preserveWhitespace: "full" }, { tag: "p", preserveWhitespace: "full" }] },
    text: {},
  },
});
const line = (t: string) => schema.node("line", null, t ? [schema.text(t)] : []);
const docOf = (text: string) => schema.node("doc", null, text.split("\n").map(line));
const textOf = (doc: Node) => {
  const out: string[] = [];
  doc.forEach((l) => out.push(l.textContent));
  return out.join("\n");
};
/** A place in the text ↔ a place in the document (each line break is two steps there). */
const toPos = (text: string, at: number) => at + 1 + (text.slice(0, at).match(/\n/g)?.length ?? 0);
const toAt = (doc: Node, pos: number) => pos - 1 - doc.resolve(pos).index(0);

/** The parts of a line with places in the document. */
const parts = (l: Node, pos: number, text = l.textContent) => scan(text).map((p): Piece => ({ ...p, from: p.from + pos + 1, to: p.to + pos + 1, pair: p.pair && [p.pair[0] + pos + 1, p.pair[1] + pos + 1] }));

const LOOK_CLASS = { bold: "b-f-bold", italic: "b-f-italic", underline: "b-f-underline", strike: "b-f-strike" } as const;
/** How the text looks: marks are hidden, except (dimmed) around the words the caret is in. */
function paint(state: EditorState): DecorationSet {
  const { doc, selection } = state;
  const caret = selection.empty ? selection.head : -1;
  const out: Decoration[] = [];
  doc.forEach((l, pos) => {
    const h = headOf(l.textContent);
    if (h) {
      const p = { mark: h.kind, label: h.label, indent: Math.min(12, h.indent.replace(/\t/g, "    ").length) };
      out.push(Decoration.node(pos, pos + l.nodeSize, { class: cx("b-point", h.done && "b-done"), style: `padding-inline-start: ${markRoom(p)}em` }));
      out.push(Decoration.inline(pos + 1, pos + 1 + h.length, { class: `b-head b-head-${h.kind}`, style: `width: ${markRoom(p)}em; margin-inline-start: -${markRoom(p)}em; --at: ${markIndent(p)}em`, "data-label": h.label ?? "", ...(h.box === undefined ? {} : { "data-box": String(pos + 1 + h.box) }) }));
    }
    const here = caret > pos && caret < pos + l.nodeSize ? caret - pos - 1 : -1;
    const empty = here < 0 ? null : /(\*{1,2}|~~|<u>)$/.exec(l.textContent.slice(0, here))?.[0];
    if (empty && l.textContent.slice(here).startsWith(empty === "<u>" ? "</u>" : empty)) out.push(Decoration.inline(caret - empty.length, caret + empty.length + +(empty === "<u>"), { class: "b-dim" }));
    for (const p of parts(l, pos, probe(l.textContent, here))) {
      if (p.mark) {
        const near = caret >= p.pair![0] && caret <= p.pair![1];
        out.push(Decoration.inline(p.from, p.to, { class: near ? "b-dim" : "b-hid" }));
        continue;
      }
      const c = cx(p.bold && LOOK_CLASS.bold, p.italic && LOOK_CLASS.italic, (p.underline || p.href) && LOOK_CLASS.underline, p.strike && LOOK_CLASS.strike);
      if (c) out.push(Decoration.inline(p.from, p.to, { class: c }));
    }
  });
  return DecorationSet.create(doc, out);
}

/** Backspace (-1) and Delete (1): what is seen goes, never one half of a pair of marks. */
function erase(view: EditorView, dir: 1 | -1, state = view.state): boolean {
  const { selection: s, doc, tr } = state;
  let [from, to] = [s.from, s.to];
  const text = textOf(doc);
  if (s.empty) {
    const $p = s.$from;
    const start = $p.before();
    const own = $p.parent.textContent;
    const h = headOf(own);
    if (dir < 0 && h && $p.parentOffset <= h.length) {
      const at = toAt(doc, from);
      put(view, setList({ text, start: at, end: at }, null)); // the point becomes an ordinary line
      return true;
    }
    const all = parts($p.parent, start);
    let p = from;
    for (let next = true; next; ) {
      next = false;
      for (const m of all) if (m.mark && (dir < 0 ? m.to : m.from) === p) [p, next] = [dir < 0 ? m.from : m.to, true];
    }
    const rest = dir < 0 ? own.slice(0, p - start - 1) : own.slice(p - start - 1);
    if (!rest) {
      // the line goes on with the one before or after it
      const at = toAt(doc, from);
      const [a, b] = dir < 0 ? [at - 1, at] : [at, at + 1];
      if (a >= 0 && b <= text.length) put(view, cut({ text, start: a, end: b }));
      return true;
    }
    if (!all.some((m) => m.mark)) return false; // the browser and the editor do the ordinary thing
    const letters = Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(rest), (x) => x.segment);
    const size = (dir < 0 ? letters[letters.length - 1]! : letters[0]!).length;
    [from, to] = dir < 0 ? [p - size, p] : [p, p + size];
    // at the end of a phrase only the letter goes: the space before it may stay next to the mark while the phrase is typed
    const before = all.find((m) => m.from < from && m.to >= from);
    if (dir < 0 && before && !before.mark && LOOKS.some((l) => before[l]) && /[ \t]/.test(own.charAt(from - start - 2)) && all.some((m) => m.mark && m.from === to)) {
      view.dispatch(tr.delete(from, to).scrollIntoView());
      return true;
    }
  }
  put(view, cut({ text, start: toAt(doc, from), end: toAt(doc, to) }));
  return true;
}

/** Change the text to `next` by replacing only the part that differs. */
function put(view: EditorView, next: Sel) {
  const old = textOf(view.state.doc);
  const tr = view.state.tr;
  if (next.text !== old) {
    let a = 0;
    while (a < old.length && a < next.text.length && old[a] === next.text[a]) a++;
    let z = 0;
    while (z < old.length - a && z < next.text.length - a && old[old.length - 1 - z] === next.text[next.text.length - 1 - z]) z++;
    tr.replace(toPos(old, a), toPos(old, old.length - z), linesOf(next.text.slice(a, next.text.length - z)));
    closeHistory(tr);
  }
  tr.setSelection(TextSelection.create(tr.doc, toPos(next.text, next.start), toPos(next.text, next.end)));
  view.dispatch(tr.scrollIntoView());
}
/** Put text in the place of what is selected. */
function insert(view: EditorView, text: string) {
  const { doc, selection: s } = view.state;
  const c = cut({ text: textOf(doc), start: toAt(doc, s.from), end: toAt(doc, s.to) });
  const add = text.replace(/\r\n?/g, "\n");
  put(view, { text: c.text.slice(0, c.start) + add + c.text.slice(c.start), start: c.start + add.length, end: c.start + add.length });
}
const linesOf = (text: string) => new Slice(Fragment.from(text.split("\n").map(line)), 1, 1);

export function TextEditor({ item, onDone, onDraft }: EditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const [length, setLength] = useState(item.text.length);
  const calls = useRef({ onDone, onDraft });
  calls.current = { onDone, onDraft };
  const first = useRef(item);
  useEffect(() => {
    let open = true;
    /** Marks that were put in for what is typed next, as long as there is nothing between them. */
    let pair: { at: number; before: number; after: number } | null = null;
    const dropPair = (always = false) => {
      if (!pair) return;
      const { at, before, after } = pair;
      const { selection } = view.state;
      if (!always && selection.empty && selection.head === at) return;
      pair = null;
      view.dispatch(view.state.tr.delete(at - before, at + after));
    };
    const close = () => {
      if (!open) return;
      open = false;
      dropPair(true);
      const text = textOf(view.state.doc);
      const old = new Set(first.current.text.split("\n"));
      // only lines that were changed here are put in order; all others stay as they were, character by character
      calls.current.onDone(text === first.current.text ? text : text.split("\n").map((l) => (old.has(l) ? l : settle(l))).join("\n"));
    };
    const read = (): Sel => {
      const { doc, selection: s } = view.state;
      return { text: textOf(doc), start: toAt(doc, s.from), end: toAt(doc, s.to) };
    };
    const editor: OpenEditor = { read, write: (n) => put(view, n), pair: (n, before, after) => {
      if (n.text.length !== read().text.length + before + after) return; // there was no room for them
      put(view, n);
      pair = { at: view.state.selection.head, before, after };
    }, focus: () => view.focus(), close };
    const op = (o: FormatOp) => () => {
      formatOpen(editor, o);
      return true;
    };
    const newLine = () => {
      const s = openAt(cut(read()));
      const next = nextPoint(s) ?? { text: `${s.text.slice(0, s.start)}\n${s.text.slice(s.start)}`, start: s.start + 1, end: s.start + 1 };
      put(view, fits(next, s));
      return true;
    };
    const indent = (by: 1 | -1) => () => {
      const next = indentList(read(), by);
      if (next) put(view, next);
      return !!next; // elsewhere Tab leaves the text, as in every field
    };
    const back = () => {
      if (!pair) return erase(view, -1);
      dropPair(true);
      return true;
    };
    const leave = () => {
      view.dom.blur();
      return true;
    };
    const keys = keymap({
      Enter: newLine,
      "Shift-Enter": newLine,
      "Mod-Enter": leave,
      Escape: leave,
      Backspace: back,
      "Shift-Backspace": back,
      Delete: () => erase(view, 1),
      "Alt-F10": () => {
        document.querySelector<HTMLElement>(".b-text-bar button")?.focus(); // the usual way from a text to its toolbar
        return true;
      },
      Tab: indent(1),
      "Shift-Tab": indent(-1),
      "Mod-z": (s, d) => undo(s, d) || true,
      "Mod-y": (s, d) => redo(s, d) || true,
      "Shift-Mod-z": (s, d) => redo(s, d) || true,
      "Mod-b": op("bold"),
      "Mod-i": op("italic"),
      "Mod-u": op("underline"),
      "Shift-Mod-s": op("strike"),
      "Shift-Mod-7": op("number"),
      "Shift-Mod-8": op("bullet"),
      "Shift-Mod-9": op("check"),
      "Mod-k": () => {
        window.dispatchEvent(new CustomEvent("ppos-board-link"));
        return true;
      },
      ArrowLeft: (s, dispatch) => {
        // from the first word of a point to the end of the line above: the mark is not a place for the caret
        const $p = s.selection.$from;
        const h = headOf($p.parent.textContent);
        if (!s.selection.empty || !h || $p.parentOffset > h.length || $p.index(0) === 0) return false;
        dispatch?.(s.tr.setSelection(TextSelection.create(s.doc, $p.before() - 1)));
        return true;
      },
    });
    const view: EditorView = new EditorView(host.current!, {
      state: EditorState.create({ doc: docOf(first.current.text), plugins: [keys, history(), new Plugin({ props: { decorations: paint } })] }),
      attributes: { class: "b-editor b-rich", role: "textbox", "aria-multiline": "true", "aria-label": "Edit text", dir: "auto", spellcheck: "true" },
      dispatchTransaction(tr) {
        if (pair && tr.docChanged) {
          const { at, before, after } = pair;
          const [a, b] = [tr.mapping.map(at - before, 1), tr.mapping.map(at + after, -1)];
          if (b - a === before + after) pair.at = a + before;
          else pair = null; // something was typed: now they are marks like all others
        }
        view.updateState(view.state.apply(tr));
        if (tr.selectionSet && !tr.docChanged) dropPair();
        if (tr.docChanged) {
          const text = textOf(view.state.doc);
          setLength(text.length);
          calls.current.onDraft?.(text);
        }
        editorChanged();
      },
      clipboardTextSerializer: (slice) => {
        const out: string[] = [];
        slice.content.forEach((l) => out.push(l.isText ? l.text! : l.textContent));
        return out.join("\n");
      },
      handlePaste(v, e) {
        const text = e.clipboardData?.getData("text/plain");
        if (text === undefined) return false;
        if (text) insert(v, text);
        return true; // only words come in, never foreign formatting
      },
      handleTextInput(v, from, to, text) {
        if (from === to || v.composing || !parts(v.state.doc.resolve(from).parent, v.state.doc.resolve(from).before()).concat(parts(v.state.doc.resolve(to).parent, v.state.doc.resolve(to).before())).some((p) => p.mark)) return false;
        if (from !== v.state.selection.from || to !== v.state.selection.to) return false;
        insert(v, text); // typed over words with a look: no half of a mark stays
        return true;
      },
      handleDrop: () => true, // nothing is dropped into a text
      createSelectionBetween(_v, $a, $h) {
        const { doc } = $a; // may be newer than the view's own
        const past = ($p: typeof $a) => {
          const h = $p.depth ? headOf($p.parent.textContent) : null;
          return h && $p.parentOffset < h.length ? doc.resolve($p.start() + h.length) : $p;
        };
        return $a.pos === $h.pos ? TextSelection.create(doc, past($a).pos) : null;
      },
      handleDOMEvents: {
        mousedown(v, e) {
          const at = (e.target as HTMLElement).closest<HTMLElement>("[data-box]")?.dataset.box;
          if (!at) return focusBeforeClick(v, e); // keys typed right after the click go where it was
          e.preventDefault();
          const s = read();
          put(v, { ...s, text: tick(s.text, toAt(v.state.doc, Number(at))) });
          return true;
        },
        cut(v, e) {
          const s = read();
          if (s.start === s.end || !e.clipboardData) return false;
          e.preventDefault();
          e.clipboardData.setData("text/plain", s.text.slice(s.start, s.end));
          put(v, cut(s));
          return true;
        },
        blur(_v, e) {
          if (!inTextBar(e.relatedTarget)) close();
          return false;
        },
        beforeinput(v, e) {
          if (e.data && /[\r\n]/.test(e.data) && !v.composing && e.cancelable) {
            // several lines at once, from dictation or a clipboard tool
            insert(v, e.data);
            e.preventDefault();
            return true;
          }
          // a touch keyboard deletes without a key press
          const backward = e.inputType === "deleteContentBackward";
          if ((!backward && e.inputType !== "deleteContentForward") || v.composing || !e.cancelable) return false;
          if (!(backward ? back() : erase(v, 1))) return false;
          e.preventDefault();
          return true;
        },
      },
    });
    setActiveEditor(editor);
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, view.state.doc.content.size - 1)));
    view.focus();
    return () => {
      open = false;
      setActiveEditor(null);
      view.destroy();
    };
  }, []);
  return (
    <>
      <div ref={host} className="b-rich-host" onPointerDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()} />
      <Counter length={length} max={MAX_TEXT} />
    </>
  );
}
