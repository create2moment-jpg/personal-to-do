/** The hits of a search in the live editor: marked over the text, never part of it (B-153). */
import { type Editor, Extension } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import type { Node as PMNode } from "@tiptap/pm/model";
import { type EditorState, NodeSelection, Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { findHits, type Hit, type Query, replaceHit } from "./findModel";
import { foldedSpans, openAt } from "./folding";

export interface FindState {
  query: Query | null;
  hits: Hit[];
  /** Which hit is the current one; -1 when there is none. */
  current: number;
  set: DecorationSet;
}
type Meta = { query: Query | null; anchor?: number } | { go: number };

const none: FindState = { query: null, hits: [], current: -1, set: DecorationSet.empty };
export const findKey = new PluginKey<FindState>("noteFind");
export const findState = (state: EditorState): FindState => findKey.getState(state) ?? none;

/** Marks are drawn around the current hit; thousands of them would only slow the page down. */
const DRAWN = 500;
function draw(doc: PMNode, hits: Hit[], current: number): DecorationSet {
  const from = Math.max(0, current - DRAWN);
  const out: Decoration[] = [];
  const raw = new Map<number, Decoration>(); // one mark for a whole block kept as written
  hits.slice(from, from + 2 * DRAWN).forEach((h, i) => {
    const cls = from + i === current ? "nf-hit nf-current" : "nf-hit";
    if (!h.raw) out.push(Decoration.inline(h.from, h.to, { class: cls }));
    else if (from + i === current || !raw.has(h.from)) raw.set(h.from, Decoration.node(h.from, h.to, { class: cls }));
  });
  return DecorationSet.create(doc, [...out, ...raw.values()]);
}

function at(doc: PMNode, query: Query, anchor: number): FindState {
  const hits = findHits(doc, query);
  const next = hits.findIndex((h) => h.from >= anchor);
  const current = hits.length ? Math.max(0, next) : -1;
  return { query, hits, current, set: draw(doc, hits, current) };
}

export interface FindStorage {
  /** Set by the find bar while it is open: Escape in the note closes it. */
  close: (() => void) | null;
}
export const findStorage = (editor: Editor) => (editor.storage as { noteFind?: FindStorage }).noteFind;

export const NoteFindMarks = Extension.create<Record<string, never>, FindStorage>({
  name: "noteFind",
  addStorage() {
    return { close: null };
  },
  addKeyboardShortcuts() {
    return {
      Escape: () => {
        if (!this.storage.close) return false;
        this.storage.close();
        return true;
      },
    };
  },
  addProseMirrorPlugins() {
    return [
      new Plugin<FindState>({
        key: findKey,
        state: {
          init: () => none,
          apply: (tr, old) => {
            const meta = tr.getMeta(findKey) as Meta | undefined;
            if (meta && "go" in meta) return { ...old, current: meta.go, set: draw(tr.doc, old.hits, meta.go) };
            if (meta) return meta.query ? at(tr.doc, meta.query, meta.anchor ?? tr.selection.from) : none;
            if (!tr.docChanged || !old.query) return old;
            // the note changed (typed here or elsewhere): find them again, staying about where we were
            const was = old.hits[old.current];
            return at(tr.doc, old.query, was ? tr.mapping.map(was.from, -1) : tr.selection.from);
          },
        },
        props: { decorations: (state) => findState(state).set },
      }),
    ];
  },
});

/** Open what is folded over the current hit and bring it on screen. */
export function showCurrent(editor: Editor) {
  const s = findState(editor.state);
  const hit = s.hits[s.current];
  if (!hit) return;
  if (foldedSpans(editor.state).length) {
    const tr = openAt(editor.state, hit.from);
    if (tr) editor.view.dispatch(tr);
  }
  requestAnimationFrame(() => {
    if (!editor.isDestroyed) editor.view.dom.querySelector(".nf-current")?.scrollIntoView({ block: "center", inline: "nearest" });
  });
}

export function search(editor: Editor, query: Query | null) {
  const s = findState(editor.state);
  const anchor = s.hits[s.current]?.from ?? editor.state.selection.from;
  editor.view.dispatch(editor.state.tr.setMeta(findKey, { query, anchor } satisfies Meta));
  showCurrent(editor);
}

export function step(editor: Editor, dir: 1 | -1) {
  const s = findState(editor.state);
  if (!s.hits.length) return;
  editor.view.dispatch(editor.state.tr.setMeta(findKey, { go: (s.current + dir + s.hits.length) % s.hits.length } satisfies Meta));
  showCurrent(editor);
}

/** Replace the current hit and go on to the next; false when it is in a block kept as written. */
export function replaceCurrent(editor: Editor, text: string): boolean {
  const s = findState(editor.state);
  const hit = s.hits[s.current];
  if (!hit || !s.query || !editor.isEditable) return false;
  if (hit.raw) return false;
  const tr = replaceHit(editor.schema, editor.state.tr, hit, text);
  // on from behind the new words (which may hold the searched ones again)
  editor.view.dispatch(closeHistory(tr.setMeta(findKey, { query: s.query, anchor: hit.from + text.length } satisfies Meta)));
  editor.view.dispatch(closeHistory(editor.state.tr));
  showCurrent(editor);
  return true;
}

/** Replace every hit in one Undo step. Says how many were replaced and how many were left in blocks kept as written. */
export function replaceAll(editor: Editor, text: string): { replaced: number; left: number } {
  const s = findState(editor.state);
  const todo = s.hits.filter((h) => !h.raw);
  const left = s.hits.length - todo.length;
  if (!todo.length || !editor.isEditable) return { replaced: 0, left };
  const tr = editor.state.tr;
  for (let i = todo.length - 1; i >= 0; i--) replaceHit(editor.schema, tr, todo[i]!, text); // from the end: the places before stay
  editor.view.dispatch(closeHistory(tr));
  editor.view.dispatch(closeHistory(editor.state.tr));
  return { replaced: todo.length, left };
}

/** Take the marks away and leave the cursor at the current hit. */
export function endSearch(editor: Editor) {
  if (editor.isDestroyed) return;
  const s = findState(editor.state);
  const hit = s.hits[s.current];
  const tr = editor.state.tr.setMeta(findKey, { query: null } satisfies Meta);
  if (hit) tr.setSelection(hit.raw ? NodeSelection.create(tr.doc, hit.from) : TextSelection.create(tr.doc, hit.to)).scrollIntoView();
  editor.view.dispatch(tr);
  editor.view.focus();
}
