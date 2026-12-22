import { type Editor, Extension } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { type EditorState, Plugin, PluginKey, Selection, TextSelection, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import type { Span } from "./blockModel";
import { type Foldable, foldablesIn } from "./folds";
import { brief, recallFolds, rememberFolds } from "./foldMemory";

/**
 * Folding (B-067) is only a way of looking at the note. It never makes a step on the document, so nothing is saved, no version is
 * kept and the note's date stays; everything that reads the note (search, export, embeds, the AI) reads the stored text and
 * does not know about it. What is folded stays in the page (`hidden="until-found"`), so the browser's own search finds it too.
 *
 * Two rules keep text from disappearing on someone: the cursor is never inside a folded part (going there opens it), and an edit
 * never hides what was visible (deleting a heading below a folded one opens the folded one).
 */
export interface FoldState {
  list: Foldable[];
  /** Positions of the foldables whose state the person chose. */
  chosen: Map<number, boolean>;
  /** States of foldables that are gone at the moment (deleted, being moved, or the note was loaded again): they come back with them. */
  memory: Map<string, boolean>;
  hidden: Span[];
  decos: DecorationSet;
}
type FoldMeta = { set: [number, boolean][] };

export const foldKey = new PluginKey<FoldState>("folding");
const none: FoldState = { list: [], chosen: new Map(), memory: new Map(), hidden: [], decos: DecorationSet.empty };
const stateOf = (state: EditorState): FoldState => foldKey.getState(state) ?? none;

export const isFolded = (s: FoldState, f: Foldable) => s.chosen.get(f.pos) ?? f.start;
/** The parts of the note that are folded away right now. */
export const foldedSpans = (state: EditorState): Span[] => stateOf(state).hidden;
export const foldablesOf = (state: EditorState): (Foldable & { folded: boolean })[] => {
  const s = stateOf(state);
  return s.list.map((f) => ({ ...f, folded: isFolded(s, f) }));
};
export const foldableAt = (state: EditorState, pos: number) => foldablesOf(state).find((f) => f.pos === pos) ?? null;

const inside = (h: Span, pos: number) => pos > h.from && pos < h.to;

/** Fold or unfold (no change of the text). A cursor that would be hidden goes to the end of the visible line. */
export function setFolds(state: EditorState, set: [number, boolean][]): Transaction {
  const tr = state.tr.setMeta(foldKey, { set } satisfies FoldMeta);
  const { from, to } = state.selection;
  const over = stateOf(state).list.filter((f) => set.some(([p, on]) => on && p === f.pos) && (inside(f.hide, from) || inside(f.hide, to)));
  if (over.length) tr.setSelection(Selection.near(state.doc.resolve(over[0]!.head), -1));
  return tr;
}
export const foldAll = (state: EditorState, on: boolean) => setFolds(state, stateOf(state).list.map((f) => [f.pos, on]));

/** The innermost foldable the cursor is in or on. */
export function foldableAround(state: EditorState): (Foldable & { folded: boolean }) | null {
  const { from } = state.selection;
  return foldablesOf(state).filter((f) => from >= f.pos && from < Math.max(f.hide.to, f.head + 1)).pop() ?? null;
}

/** Open every fold a place is in. */
export function openAt(state: EditorState, pos: number): Transaction | null {
  const over = foldablesOf(state).filter((f) => f.folded && pos >= f.hide.from && pos < f.hide.to);
  return over.length ? setFolds(state, over.map((f) => [f.pos, false])) : null;
}

function chevron(view: EditorView, getPos: () => number | undefined, folded: boolean, count: number): HTMLElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "nb-fold";
  b.contentEditable = "false";
  b.tabIndex = -1; // from the keyboard: Alt+Shift+F, or the block menu
  b.setAttribute("aria-hidden", "true");
  b.title = folded ? `Show ${count} hidden ${count === 1 ? "block" : "blocks"}` : "Fold";
  b.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg>';
  b.addEventListener("mousedown", (e) => e.preventDefault());
  b.addEventListener("click", (e) => {
    e.preventDefault();
    const at = getPos();
    const f = at === undefined ? null : foldablesOf(view.state).filter((x) => x.pos < at && at <= x.head).pop();
    if (f) view.dispatch(setFolds(view.state, [[f.pos, !f.folded]]));
  });
  return b;
}

function draw(doc: PMNode, list: Foldable[], folded: (f: Foldable) => boolean): Pick<FoldState, "hidden" | "decos"> {
  const hidden: Span[] = [];
  const decos: Decoration[] = [];
  for (const f of list) {
    const on = folded(f);
    const line = f.kind === "heading" ? f.pos : f.pos + 1;
    decos.push(
      Decoration.node(line, line + doc.nodeAt(line)!.nodeSize, { class: `nb-foldable${f.kind === "toggle" ? " nb-toggle" : ""}${on ? " nb-is-folded" : ""}`, ...(on && f.kind === "heading" ? { "data-hidden-blocks": `${f.count} hidden` } : {}) }),
      Decoration.widget(line + 1, (view, getPos) => chevron(view, getPos, on, f.count), { side: -1, key: `fold|${on}|${f.count}`, ignoreSelection: true, stopEvent: () => true }),
    );
    if (!on) continue;
    hidden.push(f.hide);
    const gone = { class: "nb-folded", hidden: "until-found" };
    if (f.kind === "heading") {
      doc.nodesBetween(f.hide.from, f.hide.to, (n, pos) => (decos.push(Decoration.node(pos, pos + n.nodeSize, gone)), false));
      continue;
    }
    const box = doc.nodeAt(f.pos)!;
    const end = f.pos + 1 + box.firstChild!.nodeSize - 1;
    if (f.head < end) decos.push(Decoration.inline(f.head, end, { ...gone, class: "nb-folded nb-folded-inline" }));
    box.forEach((n, at, i) => void (i && decos.push(Decoration.node(f.pos + 1 + at, f.pos + 1 + at + n.nodeSize, gone))));
  }
  return { hidden, decos: DecorationSet.create(doc, decos) };
}

function build(doc: PMNode, list: Foldable[], chosen: Map<number, boolean>, memory: Map<string, boolean>): FoldState {
  return { list, chosen, memory, ...draw(doc, list, (f) => chosen.get(f.pos) ?? f.start) };
}

/** Blocks of the note that lie in folded parts, by identity. */
function hiddenNodes(doc: PMNode, spans: Span[]): Set<PMNode> {
  const out = new Set<PMNode>();
  for (const h of spans) doc.nodesBetween(h.from, h.to, (n) => void out.add(n));
  return out;
}

function apply(tr: Transaction, old: FoldState): FoldState {
  const meta = tr.getMeta(foldKey) as FoldMeta | undefined;
  if (!tr.docChanged && !meta) return old;
  let { list, memory } = old;
  let chosen = new Map(old.chosen);
  if (tr.docChanged) {
    const loaded = tr.getMeta("preventUpdate") === true; // the stored note was put in: nothing the person did
    list = foldablesIn(tr.doc);
    const byPos = new Map(list.map((f) => [f.pos, f]));
    const next = new Map<number, boolean>();
    const claimed = new Set<number>();
    memory = new Map(memory);
    for (const f of old.list) {
      const at = tr.mapping.mapResult(f.pos, 1);
      const now = at.deletedAfter ? undefined : byPos.get(at.pos);
      if (now?.kind === f.kind && !claimed.has(now.pos)) {
        claimed.add(now.pos);
        const was = old.chosen.get(f.pos);
        if (was !== undefined) next.set(now.pos, was);
      } else memory.set(f.key, old.chosen.get(f.pos) ?? f.start);
    }
    const known = hiddenNodes(tr.before, old.hidden);
    const before = new Set<PMNode>();
    tr.before.descendants((n) => (before.add(n), !n.isTextblock));
    const wasSeen = (n: PMNode) => before.has(n) && !known.has(n);
    for (const f of list) {
      if (!claimed.has(f.pos)) {
        const was = memory.get(f.key);
        if (was !== undefined) {
          if (was !== f.start) next.set(f.pos, was);
          memory.delete(f.key);
        } else if (!loaded && f.start) next.set(f.pos, false); // a toggle just made is open: something is about to be written in it
      }
      if (loaded || !(next.get(f.pos) ?? f.start) || f.kind !== "heading") continue;
      // an edit never hides what was visible (a list may have been joined with one that was: look at its items), nor what is new under a
      // heading that stayed; a section that comes back folded (moved, or its deletion undone) brings its own text along
      let news = false;
      tr.doc.nodesBetween(f.hide.from, f.hide.to, (n) => {
        if (n.type.name === "paragraph" && !n.content.size) return false;
        if (claimed.has(f.pos) ? !known.has(n) : wasSeen(n) || (!known.has(n) && n.children.some(wasSeen))) news = true;
        return false;
      });
      if (news) next.set(f.pos, false);
    }
    chosen = next;
  }
  for (const [pos, on] of meta?.set ?? []) {
    const f = list.find((x) => x.pos === pos);
    if (!f) continue;
    if (on === f.start) chosen.delete(pos);
    else chosen.set(pos, on);
  }
  return build(tr.doc, list, chosen, memory);
}

export interface FoldingStorage {
  /** The note is locked: what is folded is only remembered while it is open. */
  locked: boolean;
  /** Told to screen readers. */
  say: ((text: string) => void) | null;
}

export const Folding = Extension.create<{ noteId: string | null; locked: boolean }, FoldingStorage>({
  name: "folding",
  priority: 200, // its arrow keys and Delete come before the usual ones
  addOptions() {
    return { noteId: null, locked: false };
  },
  addStorage() {
    return { locked: false, say: null };
  },
  onBeforeCreate() {
    this.storage.locked = this.options.locked;
  },
  addKeyboardShortcuts() {
    return {
      "Alt-Shift-f": () => {
        const { state, view } = this.editor;
        const f = foldableAround(state);
        if (!f) this.storage.say?.("Nothing to fold here");
        else {
          view.dispatch(setFolds(state, [[f.pos, !f.folded]]).scrollIntoView());
          this.storage.say?.(f.folded ? "Unfolded" : `Folded, ${f.count} hidden`);
        }
        return true;
      },
      ArrowDown: () => jump(this.editor, 1, "down"),
      ArrowRight: () => jump(this.editor, 1, "right"),
      ArrowUp: () => jump(this.editor, -1, "up"),
      ArrowLeft: () => jump(this.editor, -1, "left"),
      Delete: () => openFirst(this.editor),
      "Mod-Delete": () => openFirst(this.editor),
    };
  },
  addProseMirrorPlugins() {
    const { options, storage } = this;
    const { noteId } = options;
    const stored = (s: FoldState) => {
      const out = new Map<string, boolean>();
      for (const f of s.list) if (s.chosen.has(f.pos)) out.set(brief(f.key), s.chosen.get(f.pos)!);
      return out;
    };
    return [
      new Plugin<FoldState>({
        key: foldKey,
        state: {
          init: (_c, { doc }) => {
            const list = foldablesIn(doc);
            const was = noteId && !storage.locked ? recallFolds(noteId) : new Map<string, boolean>();
            const chosen = new Map<number, boolean>();
            for (const f of list) if (was.has(brief(f.key))) chosen.set(f.pos, was.get(brief(f.key))!);
            return build(doc, list, chosen, new Map());
          },
          apply,
        },
        props: {
          decorations: (state) => foldKey.getState(state)?.decos,
          handleDOMEvents: {
            // the browser found text in a folded part (Ctrl+F): open it before it is shown
            beforematch: (view, event) => {
              const el = event.target as HTMLElement;
              if (!view.dom.contains(el)) return false;
              const tr = openAt(view.state, view.posAtDOM(el, 0));
              if (tr) view.dispatch(tr);
              return false;
            },
          },
        },
        appendTransaction: (trs, _old, state) => {
          if (!trs.some((t) => (t.selectionSet || t.docChanged) && !t.getMeta("preventUpdate"))) return null;
          const { from, to, empty } = state.selection;
          const text = (a: number, b: number) => state.doc.textBetween(a, b, "", "x");
          // the cursor (or an end of the selected text) in a folded part opens it; a selection that runs over all of it does not
          const open = foldablesOf(state).filter((f) => f.folded && (inside(f.hide, from) || inside(f.hide, to)) && (empty || (from > f.hide.from && !!text(f.hide.from, from)) || (to < f.hide.to && !!text(to, f.hide.to)) || from > f.hide.from));
          return open.length ? state.tr.setMeta(foldKey, { set: open.map((f) => [f.pos, false]) } satisfies FoldMeta) : null;
        },
        view: (view) => {
          let last = JSON.stringify([...stored(stateOf(view.state))]);
          return {
            update: (v, prev) => {
              const s = stateOf(v.state);
              if (!noteId || s === foldKey.getState(prev)) return;
              const now = stored(s);
              const text = JSON.stringify([...now]);
              if (text === last) return;
              last = text;
              if (!storage.locked) rememberFolds(noteId, now);
            },
          };
        },
      }),
    ];
  },
});

/** Arrow keys step over a folded part instead of into it. */
function jump(editor: Editor, dir: -1 | 1, key: "up" | "down" | "left" | "right"): boolean {
  const { state, view } = editor;
  const { selection, doc } = state;
  if (!(selection instanceof TextSelection) || !selection.empty) return false;
  const { $head } = selection;
  const spans = foldedSpans(state);
  if (!spans.length) return false;
  let h: Span | undefined;
  if (dir > 0) h = spans.find((s) => s.from >= $head.pos && s.from <= $head.after());
  else {
    const top = $head.before(1);
    h = spans.find((s) => (s.to === top || s.to === top - 1) && s.to > 0);
    if (h && doc.textBetween(top, $head.start(), "", "x")) return false; // not the first line of its block
  }
  if (!h) return false;
  // `right` / `left`: only from the very end / start; `down` / `up`: only from the last / first line
  if (key === "right" ? $head.pos !== Math.min(h.from, $head.end()) : key === "left" ? $head.parentOffset !== 0 : !(key === "down" && h.from < $head.end()) && !view.endOfTextblock(key)) return false;
  if (dir > 0) {
    if (key === "right" && h.from > $head.end() + 1) return false;
    const next = h.to >= doc.content.size - 1 ? null : Selection.findFrom(doc.resolve(h.to), 1);
    if (next && next.from > h.to) view.dispatch(state.tr.setSelection(next).scrollIntoView());
    return true; // the folded part is the last thing: stay
  }
  // the outermost fold that ends here, so the cursor lands on a line that can be seen
  const from = Math.min(...spans.filter((s) => s.to === h!.to || s.to === h!.to + 1 || s.to === h!.to - 1).map((s) => s.from));
  view.dispatch(state.tr.setSelection(Selection.near(doc.resolve(from), -1)).scrollIntoView());
  return true;
}

/** Delete at the end of a folded line would pull in text that cannot be seen: it opens the fold first. */
function openFirst(editor: Editor): boolean {
  const { state, view } = editor;
  if (!state.selection.empty) return false;
  const f = foldablesOf(state).find((x) => x.folded && state.selection.from === x.head);
  if (f) view.dispatch(setFolds(state, [[f.pos, false]]));
  return !!f;
}

export const foldingStorage = (editor: Editor) => (editor.storage as { folding?: FoldingStorage }).folding;
