import type { Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { isList, remove, serializerOf, type Unit } from "./blockModel";

/** What the block menu or the toolbar asks for: these blocks, as they were when the dialog opened. */
export interface TextAsk {
  op: "move" | "copy";
  unit: Unit;
  doc: PMNode;
}

/** The blocks of a unit as a document of their own (list items inside their list). */
function pieceOf(doc: PMNode, unit: Unit): PMNode {
  const nodes = doc.slice(unit.from, unit.to).content;
  const list = unit.kind === "item" ? doc.resolve(unit.from).parent : null;
  if (!isList(list)) return doc.type.create(null, nodes);
  return doc.type.create(null, list!.type.create({ ...list!.attrs, ...(list!.type.name === "orderedList" ? { start: 1 } : {}) }, nodes));
}

/** Its heading (when it begins with one) and its first words, for the name of a new note and the link to it. */
export function aboutPiece(doc: PMNode, unit: Unit): { heading: string | null; words: string } {
  const piece = pieceOf(doc, unit);
  const first = piece.firstChild;
  let words = "";
  piece.descendants((n) => {
    if (!words && n.isTextblock) words = n.textContent.replace(/^\[![A-Za-z]+\][+-]?/, "").replace(/\s+/g, " ").trim();
    return !words && !n.isTextblock;
  });
  return { heading: first?.type.name === "heading" ? first.textContent.trim() : null, words: words.length > 80 ? `${words.slice(0, 79).trimEnd()}…` : words };
}

/**
 * The Markdown of the blocks, and of the note without them (with `link` where they were). The editor itself is not changed:
 * the text leaves the screen only when both notes are stored. Null: the note changed since the dialog opened.
 */
export function takeOut(editor: Editor, unit: Unit, link: string | null): { piece: string; left: string } | null {
  const { state } = editor;
  const md = (doc: PMNode) => serializerOf(editor)(doc).replace(/^\n+/, "");
  const gone = remove(state, unit);
  if (!gone) return null;
  if (link) {
    const p = state.schema.nodes.paragraph!.create(null, state.schema.text(link));
    const $from = state.doc.resolve(unit.from);
    const all = unit.kind === "item" && unit.from === $from.start() && unit.to === $from.end(); // the list goes too
    const tr = state.tr;
    if (unit.kind === "block") tr.replaceWith(unit.from, unit.to, p);
    else if (all && $from.depth === 1) tr.replaceWith($from.before(), $from.after(), p);
    else tr.replaceWith(unit.from, unit.to, state.schema.nodes[$from.parent.type.name === "taskList" ? "taskItem" : "listItem"]!.create(null, p));
    return { piece: md(pieceOf(state.doc, unit)), left: md(tr.doc) };
  }
  return { piece: md(pieceOf(state.doc, unit)), left: md(gone.doc) };
}
