import { type Editor, Extension } from "@tiptap/core";
import { Fragment, type Node as PMNode } from "@tiptap/pm/model";
import { type EditorState, Plugin, PluginKey, Selection, TextSelection, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { BLOCK_ACTION, type Span } from "./blockModel";
import { type Foldable, foldablesIn } from "./folds";
import { isPlainEdit } from "./plainEdit";
import { brief, recallFolds, rememberFolds } from "./foldMemory";

/**
 * Folding (B-067) is only a way of looking at the note. It never makes a step on the document, so nothing is saved, no version is
 * kept and the note's date stays; everything that reads the note (search, export, embeds, the AI) reads the stored text and
 * does not know about it. What is folded stays in the page (`hidden="until-found"`), so the browser's own search finds it too.
 *
 * Two rules keep text from disappearing on someone: the cursor is never inside a folded part (going there opens it), and an edit
 * never hides what was visible (deleting a heading below a folded one opens the folded one).
 */
/** Hidden blocks that an edit deleted (typing over a selection that ran over a folded part, for example). */
export interface LostFold {
  count: number;
  /** What to put back, and where (a position after the edit). */
  parts: { pos: number; content: Fragment }[];
}
export interface FoldState {
  list: Foldable[];
  /** Positions of the foldables whose state the person chose. */
  chosen: Map<number, boolean>;
  /** States of foldables that are gone at the moment (deleted, being moved, or the note was loaded again): they come back with them. */
  memory: Map<string, boolean>;
  hidden: Span[];
  decos: DecorationSet;
  lost: LostFold | null;
}
type FoldMeta = { set: [number, boolean][] };

export const foldKey = new PluginKey<FoldState>("folding");
const none: FoldState = { list: [], chosen: new Map(), memory: new Map(), hidden: [], decos: DecorationSet.empty, lost: null };
const stateOf = (state: EditorState): FoldState => foldKey.getState(state) ?? none;

export const isFolded = (s: Pick<FoldState, "chosen">, f: Foldable) => f.count > 0 && (s.chosen.get(f.pos) ?? f.start);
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

/** Fold or unfold; a toggle with nothing in it gets an empty line to write in (which is not stored until something is written). */
export function flip(state: EditorState, f: Foldable & { folded: boolean }): Transaction {
  if (f.count) return setFolds(state, [[f.pos, !f.folded]]);
  // not an update: an empty line is not stored, so there is nothing to save before something is typed in it
  const tr = state.tr.insert(f.hide.to, state.schema.nodes.paragraph!.create()).setMeta("preventUpdate", true).setMeta(foldKey, { set: [[f.pos, false]] } satisfies FoldMeta);
  return tr.setSelection(TextSelection.create(tr.doc, f.hide.to + 1)).scrollIntoView();
}

function chevron(view: EditorView, getPos: () => number | undefined, folded: boolean, count: number): HTMLElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "nb-fold";
  b.contentEditable = "false";
  b.tabIndex = -1; // from the keyboard: Alt+Shift+F, or the block menu
  b.setAttribute("aria-hidden", "true");
  b.title = !count ? "Write something under this line" : folded ? `Show ${count} hidden ${count === 1 ? "block" : "blocks"}` : "Fold";
  b.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg>';
  b.addEventListener("mousedown", (e) => e.preventDefault());
  b.addEventListener("click", (e) => {
    e.preventDefault();
    const at = getPos();
    const f = at === undefined ? null : foldablesOf(view.state).filter((x) => x.pos < at && at <= x.head).pop();
    if (!f) return;
    view.dispatch(flip(view.state, f));
    if (!f.count) view.focus();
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

function build(doc: PMNode, list: Foldable[], chosen: Map<number, boolean>, memory: Map<string, boolean>, lost: LostFold | null = null): FoldState {
  return { list, chosen, memory, lost, ...draw(doc, list, (f) => isFolded({ chosen }, f)) };
}

/** Blocks of the note that lie in folded parts, by identity. */
function hiddenNodes(doc: PMNode, spans: Span[]): Set<PMNode> {
  const out = new Set<PMNode>();
  for (const h of spans) doc.nodesBetween(h.from, h.to, (n) => void out.add(n));
  return out;
}

/** Which hidden blocks this edit deleted. */
function lostBy(tr: Transaction, old: FoldState): LostFold | null {
  const outer = old.list.filter((f) => isFolded(old, f) && !old.hidden.some((h) => h !== f.hide && f.pos >= h.from && f.pos < h.to));
  if (!outer.length) return null;
  let there: Set<PMNode> | null = null;
  const still = (n: PMNode) => {
    if (!there) {
      const all = (there = new Set<PMNode>());
      tr.doc.descendants((c) => (all.add(c), !c.isTextblock));
    }
    return there.has(n);
  };
  const out: LostFold = { count: 0, parts: [] };
  for (const f of outer) {
    const gone: PMNode[] = [];
    const at = tr.mapping.mapResult(f.hide.from + 1);
    if (!at.deleted && !tr.mapping.mapResult(f.hide.to - 1).deleted && tr.mapping.map(f.hide.to) - tr.mapping.map(f.hide.from) >= f.hide.to - f.hide.from) continue;
    const box = tr.before.nodeAt(f.pos)!;
    const check = (n: PMNode, pos: number) => {
      const hit = n.isLeaf ? tr.mapping.mapResult(pos).deletedAfter : tr.mapping.mapResult(pos + 1).deletedAcross;
      if (hit && (n.content.size || n.type.name !== "paragraph") && !still(n)) gone.push(n);
    };
    let count: number;
    if (f.kind === "heading") {
      tr.before.nodesBetween(f.hide.from, f.hide.to, (n, pos) => (check(n, pos), false));
      count = gone.length;
    } else {
      box.forEach((n, off, i) => void (i && check(n, f.pos + 1 + off)));
      count = gone.length;
      if (f.head < f.pos + 1 + box.firstChild!.nodeSize - 1 && tr.mapping.mapResult(f.head + 1).deletedAcross) count++; // the rest of its first paragraph
    }
    if (!count) continue;
    const top = tr.mapping.mapResult(f.pos, 1);
    const now = top.pos < tr.doc.content.size ? tr.doc.nodeAt(top.pos) : null;
    const kept = f.kind === "heading" && now?.type === box.type && now.textContent === box.textContent;
    out.count += count;
    out.parts.push({ pos: tr.mapping.map(f.hide.from), content: Fragment.from(f.kind === "toggle" ? box : kept ? gone : [box, ...gone]) });
  }
  return out.count ? out : null;
}

/** Typing in a line of text: the folds are where they were, only further down. */
function moveAlong(tr: Transaction, old: FoldState): FoldState {
  const to = (p: number) => tr.mapping.map(p);
  const span = (s: Span) => ({ from: to(s.from), to: to(s.to) });
  return {
    list: old.list.map((f) => ({ ...f, pos: to(f.pos), head: to(f.head), hide: span(f.hide) })),
    chosen: new Map([...old.chosen].map(([p, on]) => [to(p), on])),
    memory: old.memory,
    hidden: old.hidden.map(span),
    decos: old.decos.map(tr.mapping, tr.doc),
    lost: null,
  };
}

function apply(tr: Transaction, old: FoldState): FoldState {
  const meta = tr.getMeta(foldKey) as FoldMeta | undefined;
  if (!tr.docChanged && !meta) return old;
  if (!meta && isPlainEdit(tr) && !tr.mapping.maps.some((m) => {
    let hit = false;
    m.forEach((from, to) => (hit ||= old.hidden.some((h) => tr.steps.length > 1 || (to >= h.from && from <= h.to))));
    return hit;
  })) return moveAlong(tr, old);
  let { list, memory } = old;
  let chosen = new Map(old.chosen);
  let lost: LostFold | null = null;
  if (tr.docChanged) {
    const loaded = tr.getMeta("preventUpdate") === true; // the stored note was put in: nothing the person did
    if (!loaded && !tr.getMeta("history$") && !tr.getMeta(BLOCK_ACTION)) lost = lostBy(tr, old);
    list = foldablesIn(tr.doc);
    const byPos = new Map(list.map((f) => [f.pos, f]));
    const next = new Map<number, boolean>();
    const claimed = new Map<number, Foldable>(); // by its new position: what it was
    memory = new Map(memory);
    for (const f of old.list) {
      const at = tr.mapping.mapResult(f.pos, 1);
      const now = at.deletedAfter ? undefined : byPos.get(at.pos);
      if (now?.kind === f.kind && !claimed.has(now.pos)) {
        claimed.set(now.pos, f);
        const was = old.chosen.get(f.pos);
        if (was !== undefined) next.set(now.pos, was);
        else if (!f.count && now.count && now.start && !loaded) next.set(now.pos, false); // the first line written in an empty toggle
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
      if (loaded || !(next.get(f.pos) ?? f.start) || !f.count) continue;
      // an edit never hides what was visible (a list may have been joined with one that was: look at its items), nor what is new under a
      // heading that stayed; a section that comes back folded (moved, or its deletion undone) brings its own text along
      let news = false;
      const look = (n: PMNode) => {
        if (n.type.name === "paragraph" && !n.content.size) return false;
        if (claimed.has(f.pos) ? !known.has(n) : wasSeen(n) || (!known.has(n) && n.children.some(wasSeen))) news = true;
        return false;
      };
      if (f.kind === "heading") tr.doc.nodesBetween(f.hide.from, f.hide.to, look);
      else {
        // a toggle: the blocks under its first paragraph, and what that paragraph holds after its first line
        const box = tr.doc.nodeAt(f.pos)!;
        box.forEach((n, _at, i) => void (i && look(n)));
        const rest = (doc: PMNode, x: Foldable) => doc.slice(x.head, x.pos + 1 + doc.nodeAt(x.pos)!.firstChild!.nodeSize - 1).content;
        const was = claimed.get(f.pos);
        const now = rest(tr.doc, f);
        if (now.size && (was ? !now.eq(rest(tr.before, was)) : !before.has(box.firstChild!) && !tr.getMeta("history$"))) news = true;
      }
      if (news) next.set(f.pos, false);
    }
    chosen = next;
  }
  for (const [pos, on] of meta?.set ?? []) {
    const f = list.find((x) => x.pos === pos);
    if (!f?.count) continue;
    if (on === f.start) chosen.delete(pos);
    else chosen.set(pos, on);
  }
  return build(tr.doc, list, chosen, memory, lost);
}

export interface FoldingStorage {
  /** The note is locked: what is folded is only remembered while it is open. */
  locked: boolean;
  /** Told when an edit deleted hidden blocks. */
  lost: ((lost: LostFold) => void) | null;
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
    return { locked: false, lost: null, say: null };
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
          view.dispatch(flip(state, f).scrollIntoView());
          this.storage.say?.(!f.count ? "A line to write in was added" : f.folded ? "Unfolded" : `Folded, ${f.count} hidden`);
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
          if (!foldedSpans(state).length) return null;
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
              const was = foldKey.getState(prev);
              if (s === was) return;
              if (s.lost && s.lost !== was?.lost) storage.lost?.(s.lost);
              if (!noteId) return;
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
