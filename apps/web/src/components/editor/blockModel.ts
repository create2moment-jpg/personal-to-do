import type { Editor } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import { Fragment, type Node as PMNode, type Schema } from "@tiptap/pm/model";
import { type EditorState, NodeSelection, Selection, TextSelection, type Transaction } from "@tiptap/pm/state";
import { canJoin } from "@tiptap/pm/transform";

/**
 * Moving, copying, deleting and changing one block of a note (B-065).
 *
 * Everything here is one transaction on the document the editor already holds: the text of a block is never typed again
 * or read again from Markdown, so what a block holds is what it holds afterwards. Where Markdown itself has no way to keep
 * two things apart (two bullet lists with nothing between them are one list), the result is joined here at once, so the
 * screen always shows what will be read back from the stored note.
 */

/** A stretch of the document: one block, one list item, or several in a row. */
export interface Span {
  from: number;
  to: number;
}
export interface Unit extends Span {
  /** `item`: items of a list that is not inside a quote or a table; `block`: whole blocks of the note. */
  kind: "block" | "item";
}
/** A place between two blocks (`block`) or between two items of a list (`item`). */
export interface Gap {
  pos: number;
  kind: "block" | "item";
}

const RAW = new Set(["rawMarkdown", "rawHtmlBlock"]);
const LISTS = new Set(["bulletList", "orderedList", "taskList"]);
export const isRawBlock = (n: PMNode | null | undefined) => !!n && RAW.has(n.type.name);
export const isList = (n: PMNode | null | undefined) => !!n && LISTS.has(n.type.name);
const isItem = (n: PMNode) => n.type.name === "listItem" || n.type.name === "taskItem";
const isEmptyLine = (n: PMNode | null | undefined) => !!n && n.type.name === "paragraph" && n.content.size === 0;

function holdsRaw(n: PMNode): boolean {
  let found = isRawBlock(n);
  n.descendants((c) => {
    if (isRawBlock(c)) found = true;
    return !found;
  });
  return found;
}

/**
 * The note as the person sees it: one span for each visible block. A folded section or toggle (`hidden`) belongs to the
 * block above it, so it is moved, copied and deleted together with its heading. The empty line the editor keeps before
 * (after) a kept-as-written block at the edge of a note is not a block of the note.
 */
export function chunks(doc: PMNode, hidden: readonly Span[] = []): Span[] {
  const out: Span[] = [];
  doc.forEach((node, from, i) => {
    const to = from + node.nodeSize;
    const last = out[out.length - 1];
    if (last && hidden.some((h) => from >= h.from && to <= h.to)) return void (last.to = to);
    if (isEmptyLine(node) && doc.childCount > 1 && ((i === 0 && isRawBlock(doc.child(1))) || (i === doc.childCount - 1 && isRawBlock(doc.child(i - 1))))) return;
    out.push({ from, to });
  });
  return out;
}

/** The deepest list item at a position whose lists are not inside anything else, or the block of the note there. */
export function unitAt(doc: PMNode, pos: number, hidden: readonly Span[] = []): Unit | null {
  const $pos = doc.resolve(Math.max(0, Math.min(pos, doc.content.size)));
  let item: Unit | null = null;
  for (let d = 1; d + 1 <= $pos.depth && isList($pos.node(d)) && isItem($pos.node(d + 1)); d += 2) item = { kind: "item", from: $pos.before(d + 1), to: $pos.after(d + 1) };
  if (item) return item;
  const chunk = chunks(doc, hidden).find((c) => pos >= c.from && pos < c.to);
  return chunk ? { kind: "block", ...chunk } : null;
}

/** The whole block of the note a unit is in (the list of a list item). */
export function blockAround(doc: PMNode, unit: Unit, hidden: readonly Span[] = []): Unit {
  if (unit.kind === "block") return unit;
  const c = chunks(doc, hidden).find((x) => unit.from >= x.from && unit.from < x.to);
  return c ? { kind: "block", ...c } : unit;
}

/** What the cursor or the selected text is in: one item, several items of one list, or one or more blocks. */
export function unitOfSelection(state: EditorState, hidden: readonly Span[] = []): Unit | null {
  const { doc, selection } = state;
  if (selection instanceof NodeSelection && selection.$from.depth === 0) return unitAt(doc, selection.from, hidden) && { kind: "block", ...chunkAt(doc, selection.from, hidden)! };
  const a = unitAt(doc, selection.from, hidden);
  const b = unitAt(doc, Math.max(selection.from, selection.empty ? selection.from : selection.to - 1), hidden);
  if (!a || !b) return a;
  if (a.from === b.from && a.to === b.to) return a;
  if (a.kind === "item" && b.kind === "item") {
    const $a = doc.resolve(a.from);
    const $b = doc.resolve(b.from);
    if ($a.sameParent($b)) return { kind: "item", from: a.from, to: b.to };
    if (b.from > a.from && b.to <= a.to) return a; // the selection reaches into the item's own sub-list
  }
  const from = blockAround(doc, a, hidden);
  const to = blockAround(doc, b, hidden);
  return { kind: "block", from: from.from, to: to.to };
}
const chunkAt = (doc: PMNode, pos: number, hidden: readonly Span[]) => chunks(doc, hidden).find((c) => pos >= c.from && pos < c.to);

/** Is this unit still what it was (the note may have been changed or loaded again while a menu was open or a block dragged)? */
export function sameUnit(before: PMNode, now: PMNode, unit: Unit): boolean {
  if (before === now) return true;
  if (unit.to > now.content.size) return false;
  const $from = now.resolve(unit.from);
  if ($from.parent.type !== before.resolve(unit.from).parent.type) return false;
  try {
    return now.slice(unit.from, unit.to).eq(before.slice(unit.from, unit.to));
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- shared steps

/** Two lists of one kind that meet are one list in Markdown: join them, so nothing changes when the note is opened again. */
function joinLists(tr: Transaction, pos: number) {
  if (pos <= 0 || pos >= tr.doc.content.size) return;
  const $pos = tr.doc.resolve(pos);
  if (isList($pos.nodeBefore) && $pos.nodeBefore!.type === $pos.nodeAfter?.type && canJoin(tr.doc, pos)) tr.join(pos);
}

/** An item that holds more than its line and a sub-list needs blank lines around it in Markdown: such a list is a "loose" one. */
const needsRoom = (list: PMNode) => {
  let needs = false;
  list.forEach((item) => item.forEach((c, _o, i) => void (i > 0 && !isList(c) && (needs = true))));
  return needs;
};
function settleLists(tr: Transaction, before: PMNode) {
  const known = new Set<PMNode>();
  before.descendants((n) => void (isList(n) && known.add(n)));
  const loosen: number[] = [];
  tr.doc.descendants((n, pos) => {
    if (n.isTextblock || known.has(n)) return false;
    if (isList(n) && n.attrs.tight && needsRoom(n)) loosen.push(pos);
    return true;
  });
  for (const pos of loosen) tr.setNodeAttribute(pos, "tight", false);
}

const finish = (state: EditorState, tr: Transaction): Transaction | null => {
  settleLists(tr, state.doc);
  if (tr.doc.eq(state.doc)) return null;
  return closeHistory(tr).scrollIntoView(); // one step of its own for Undo
};

/** The unit, or the whole list when it takes every item with it (an empty list cannot stay behind). */
function wholeList(doc: PMNode, unit: Unit): Span {
  const $from = doc.resolve(unit.from);
  return unit.kind === "item" && unit.from === $from.start() && unit.to === $from.end() ? { from: $from.before(), to: $from.after() } : unit;
}

// ---------------------------------------------------------------- move

/** Put a unit into a gap. Null when nothing would change (or it cannot go there). */
export function place(state: EditorState, unit: Unit, gap: Gap): Transaction | null {
  const { doc, selection } = state;
  if (gap.pos > unit.from && gap.pos < unit.to) return null; // into itself
  if (unit.kind === "block" && gap.kind !== "block") return null;
  const $from = doc.resolve(unit.from);
  const list = unit.kind === "item" ? $from.parent : null;
  if (gap.kind === "item" && doc.resolve(gap.pos).parent.type !== list?.type) return null;
  if (gap.kind === "block" && doc.resolve(gap.pos).depth !== 0) return null;
  const nodes = doc.slice(unit.from, unit.to).content;
  const wrap = list && gap.kind === "block";
  const content = wrap ? Fragment.from(list.type.create({ ...list.attrs, ...(list.type.name === "orderedList" ? { start: 1 } : {}) }, nodes)) : nodes;

  const tr = state.tr;
  // Insert first and delete after: the note is never without the text, not even between two steps.
  tr.insert(gap.pos, content);
  const inserted = gap.pos;
  const cut = wholeList(doc, unit);
  const cutFrom = tr.mapping.map(cut.from, 1);
  const cutTo = tr.mapping.map(cut.to, -1);
  tr.delete(cutFrom, cutTo);
  const afterCut = tr.steps.length;
  const at = cutFrom < inserted ? inserted - (cutTo - cutFrom) : inserted;
  const size = content.size;
  // the seams, last one first, so the earlier positions stay right
  for (const p of [cutFrom < inserted ? cutFrom : cutFrom, at + size, at].sort((a, b) => b - a)) joinLists(tr, tr.mapping.slice(afterCut).map(p));

  const inUnit = selection.from >= unit.from && selection.to <= unit.to;
  if (inUnit) {
    const to = (p: number) => tr.mapping.slice(afterCut).map(at + (wrap ? 1 : 0) + p - unit.from);
    settleSelection(tr, selection, to);
  }
  return finish(state, tr);
}

function settleSelection(tr: Transaction, was: Selection, to: (pos: number) => number) {
  try {
    if (was instanceof NodeSelection) tr.setSelection(NodeSelection.create(tr.doc, to(was.from)));
    else tr.setSelection(TextSelection.between(tr.doc.resolve(to(was.anchor)), tr.doc.resolve(to(was.head))));
  } catch {
    tr.setSelection(Selection.near(tr.doc.resolve(Math.min(to(was.from), tr.doc.content.size))));
  }
}

/** Where Alt+Shift+Up / Down takes a unit, or null at the end of the road. */
export function gapBeside(doc: PMNode, unit: Unit, dir: -1 | 1, hidden: readonly Span[] = []): { unit: Unit; gap: Gap } | null {
  if (unit.kind === "item") {
    const $from = doc.resolve(unit.from);
    const $to = doc.resolve(unit.to);
    const next = dir < 0 ? $from.nodeBefore : $to.nodeAfter;
    if (next) return { unit, gap: { kind: "item", pos: dir < 0 ? unit.from - next.nodeSize : unit.to + next.nodeSize } };
    if ($from.depth > 1) {
      // the first (last) item of a sub-list steps out, to just before (after) the item it was under
      if ($from.node($from.depth - 2).type !== $from.parent.type) return null; // a different kind of list: that would drop its checkbox
      return { unit, gap: { kind: "item", pos: dir < 0 ? $from.before($from.depth - 1) : $from.after($from.depth - 1) } };
    }
    const all = blockAround(doc, unit, hidden);
    if (unit.from === $from.start() && unit.to === $from.end()) unit = all; // the list has nothing else: the list moves
    const list = chunks(doc, hidden);
    const at = list.findIndex((c) => c.from === all.from);
    const step = list[at + dir];
    return step ? { unit, gap: { kind: "block", pos: dir < 0 ? step.from : step.to } } : null;
  }
  const list = chunks(doc, hidden);
  const step = dir < 0 ? [...list].reverse().find((c) => c.to <= unit.from) : list.find((c) => c.from >= unit.to);
  return step ? { unit, gap: { kind: "block", pos: dir < 0 ? step.from : step.to } } : null;
}

export function move(state: EditorState, unit: Unit, dir: -1 | 1, hidden: readonly Span[] = []): Transaction | null {
  const to = gapBeside(state.doc, unit, dir, hidden);
  return to && place(state, to.unit, to.gap);
}

// ---------------------------------------------------------------- duplicate and delete

export function duplicate(state: EditorState, unit: Unit): Transaction | null {
  const { doc, selection } = state;
  const tr = state.tr.insert(unit.to, doc.slice(unit.from, unit.to).content);
  const steps = tr.steps.length;
  joinLists(tr, unit.to);
  const len = unit.to - unit.from;
  if (selection.from >= unit.from && selection.to <= unit.to) settleSelection(tr, selection, (p) => tr.mapping.slice(steps).map(p + len));
  return finish(state, tr);
}

export function remove(state: EditorState, unit: Unit): Transaction | null {
  const { doc, schema } = state;
  const cut = wholeList(doc, unit);
  const $from = doc.resolve(cut.from);
  const tr = state.tr;
  if ($from.depth === 0 && cut.from === 0 && cut.to === doc.content.size) tr.replaceWith(0, doc.content.size, schema.nodes.paragraph!.create());
  else tr.delete(cut.from, cut.to);
  joinLists(tr, Math.min(cut.from, tr.doc.content.size));
  tr.setSelection(Selection.near(tr.doc.resolve(Math.min(cut.from, tr.doc.content.size)), 1));
  return finish(state, tr);
}

// ---------------------------------------------------------------- turn into

export type TurnKind = "text" | "h1" | "h2" | "h3" | "bullets" | "numbers" | "todo" | "quote" | "code" | "callout" | "toggle";
const LIST_KIND: Partial<Record<TurnKind, [string, string]>> = { bullets: ["bulletList", "listItem"], numbers: ["orderedList", "listItem"], todo: ["taskList", "taskItem"] };
const LEVEL: Partial<Record<TurnKind, number>> = { h1: 1, h2: 2, h3: 3 };

/** `[!note]`, `[!tip]-`, … at the start of a quote's first line, with the space after it. */
const MARKER = /^\[!([A-Za-z]+)\]([+-]?)[ \t]*/;
export function calloutMarker(quote: PMNode | null | undefined): { kind: string; fold: "" | "+" | "-"; length: number } | null {
  const first = quote?.type.name === "blockquote" ? quote.firstChild : null;
  const text = first?.type.name === "paragraph" && first.firstChild?.isText ? first.firstChild.text! : "";
  const m = MARKER.exec(text);
  return m && { kind: m[1]!.toLowerCase(), fold: m[2] as "" | "+" | "-", length: m[0].length };
}

/** What a block is now, in the menu's words (null: something "Turn into" has no word for, like a table). */
export function kindOf(node: PMNode): TurnKind | null {
  switch (node.type.name) {
    case "paragraph":
      return "text";
    case "heading":
      return (["h1", "h2", "h3"] as const)[(node.attrs.level as number) - 1] ?? null;
    case "bulletList":
      return "bullets";
    case "orderedList":
      return "numbers";
    case "taskList":
      return "todo";
    case "codeBlock":
      return "code";
    case "blockquote": {
      const m = calloutMarker(node);
      return !m ? "quote" : m.fold ? "toggle" : "callout";
    }
    default:
      return null;
  }
}

/** A textblock's content cut at its line breaks. Blanks at the ends of a line mean nothing in Markdown and go. */
function lines(content: Fragment): Fragment[] {
  const out: PMNode[][] = [[]];
  content.forEach((n) => (n.type.name === "hardBreak" ? out.push([]) : out[out.length - 1]!.push(n)));
  return out.map((l) => {
    const last = l[l.length - 1];
    if (last?.isText && /[ \t]$/.test(last.text!)) {
      const text = last.text!.trimEnd();
      l.splice(-1, 1, ...(text ? [last.cut(0, text.length)] : []));
    }
    return Fragment.fromArray(l);
  });
}
function joinBreaks(schema: Schema, parts: Fragment[]): Fragment {
  return parts.reduce((all, p, i) => (i ? all.addToEnd(schema.nodes.hardBreak!.create()).append(p) : p), Fragment.empty);
}
const spread = (parent: PMNode) => {
  const out: PMNode[] = [];
  parent.forEach((c) => void out.push(c));
  return out;
};

/** Code as paragraphs: a blank line starts a new one. Indents and runs of blanks mean nothing in running text and would vanish when the note is opened again, so they go now, where it can be seen. */
function codeToText(schema: Schema, code: string): PMNode[] {
  const groups = code
    .split(/\n[ \t]*\n/)
    .map((g) => g.split("\n").map((l) => l.trim().replace(/\s+/g, " ")).filter(Boolean))
    .filter((g) => g.length);
  return groups.map((g) => schema.nodes.paragraph!.create(null, joinBreaks(schema, g.map((l) => Fragment.from(schema.text(l))))));
}

/** The blocks inside a wrapper: a list's items one after another, a quote's content without its `[!note]`, code as text. */
function unwrap(schema: Schema, node: PMNode): PMNode[] {
  if (isList(node)) return spread(node).flatMap(spread);
  if (isItem(node)) return spread(node);
  if (node.type.name === "codeBlock") return codeToText(schema, node.textContent);
  if (node.type.name === "heading") return [schema.nodes.paragraph!.create(null, node.content)];
  if (node.type.name !== "blockquote") return [node];
  const marker = calloutMarker(node);
  const inner = spread(node);
  if (!marker) return inner;
  let title = inner[0]!.content.cut(marker.length);
  if (title.firstChild?.type.name === "hardBreak") title = title.cut(title.firstChild.nodeSize);
  return title.size ? [inner[0]!.copy(title), ...inner.slice(1)] : inner.slice(1);
}

function retype(schema: Schema, list: PMNode, to: [string, string]): PMNode {
  const items = spread(list).map((item) => schema.nodes[to[1]]!.create(null, spread(item).map((c) => (c.type === list.type ? retype(schema, c, to) : c))));
  return schema.nodes[to[0]]!.create({ tight: list.attrs.tight as boolean }, items);
}

function toItems(schema: Schema, blocks: PMNode[], to: [string, string]): PMNode | null {
  const items: PMNode[][] = [];
  for (const b of blocks) {
    if (b.type.name === "paragraph" || b.type.name === "heading") items.push([schema.nodes.paragraph!.create(null, b.content)]);
    else if (items.length) items[items.length - 1]!.push(b);
    else return null; // a table or code on its own has no line to stand on
  }
  return items.length ? schema.nodes[to[0]]!.create({ tight: true }, items.map((c) => schema.nodes[to[1]]!.create(null, c))) : null;
}

/** The text of a block for a code block: as typed when it is plain, its Markdown when it holds links or formatting (nothing is dropped). */
function source(node: PMNode, serialize: (doc: PMNode) => string): string {
  let plain = node.isTextblock;
  node.descendants((n) => void ((n.marks.length || (n.isLeaf && !n.isText && n.type.name !== "hardBreak")) && (plain = false)));
  if (plain) return node.textBetween(0, node.content.size, "\n", "\n");
  return serialize(node.type.schema.topNodeType.create(null, isItem(node) ? spread(node) : node)).replace(/\s+$/, "");
}

function convert(schema: Schema, node: PMNode, kind: TurnKind, serialize: (doc: PMNode) => string): PMNode[] | null {
  const { paragraph, heading, blockquote, codeBlock } = schema.nodes as Record<string, PMNode["type"]>;
  const note = (text: string) => paragraph!.create(null, schema.text(text));
  const now = kindOf(node);
  if (now === kind || holdsRaw(node) || node.type.name === "horizontalRule") return null;
  const list = LIST_KIND[kind];
  if (list) {
    if (isList(node)) return [retype(schema, node, list)];
    if (now === null && !isItem(node) && node.type.name !== "heading") return null; // a table
    const made = toItems(schema, unwrap(schema, node), list);
    return made && [made];
  }
  if (kind === "code") {
    const text = source(node, serialize);
    return [codeBlock!.create(null, text ? schema.text(text) : undefined)];
  }
  const isTable = node.type.name === "table";
  if (kind === "text" || LEVEL[kind]) {
    if (isTable) return null;
    const blocks = unwrap(schema, node);
    if (!blocks.length) blocks.push(paragraph!.create());
    if (kind === "text") return blocks;
    if (node.type.name === "codeBlock" && blocks.length + lines(blocks[0]!.content).length > 2) return null; // a program is not a heading
    return blocks.flatMap((b) => {
      if (b.type !== paragraph && b.type !== heading) return [b];
      const [first, ...rest] = lines(b.content); // a heading is one line in Markdown: what follows a line break is text under it
      return [heading!.create({ level: LEVEL[kind] }, first), ...(rest.length ? [paragraph!.create(null, joinBreaks(schema, rest))] : [])];
    });
  }
  // the three boxes: quote, callout, toggle
  const blocks = now === "code" ? [node] : now === "quote" || now === "callout" || now === "toggle" ? unwrap(schema, node) : isItem(node) ? spread(node) : [node];
  if (!blocks.length) blocks.push(paragraph!.create());
  if (kind === "quote") return [blockquote!.create(null, blocks)];
  const type = calloutMarker(node)?.kind ?? "note";
  if (kind === "callout") {
    if (now === "toggle") return [blockquote!.create(null, unmarkFold(node))];
    return [blockquote!.create(null, [note(`[!${type}]`), ...blocks])];
  }
  // toggle: the first line is what stays visible
  const head = blocks[0]!;
  if (head.type !== paragraph && head.type !== heading) return [blockquote!.create(null, [note(`[!${type}]-`), ...blocks])];
  const [first, ...rest] = lines(head.content);
  const title = paragraph!.create(null, Fragment.from(schema.text(`[!${type}]- `)).append(first!));
  const body = [...(rest.length ? [paragraph!.create(null, joinBreaks(schema, rest))] : []), ...blocks.slice(1)];
  return [blockquote!.create(null, [title, ...(body.length ? body : [paragraph!.create()])])];
}

/** `[!note]- Title` → `[!note] Title`. */
function unmarkFold(quote: PMNode): PMNode[] {
  const inner = spread(quote);
  const at = inner[0]!.textContent.indexOf("]") + 1;
  return [inner[0]!.copy(inner[0]!.content.cut(0, at).append(inner[0]!.content.cut(at + 1))), ...inner.slice(1)];
}

const words = (s: string) => s.match(/[\p{L}\p{N}]+/gu) ?? [];
/** Every word of `a` is still in `b` (as often as before). */
export function keepsWords(a: string, b: string): boolean {
  const have = new Map<string, number>();
  for (const w of words(b)) have.set(w, (have.get(w) ?? 0) + 1);
  return words(a).every((w) => {
    const n = have.get(w) ?? 0;
    have.set(w, n - 1);
    return n > 0;
  });
}
/** What blocks say, without the `[!note]` that only sets their look. */
const spoken = (nodes: PMNode[]) =>
  nodes
    .map((n) => n.textBetween(0, n.content.size, "\n", "\n"))
    .join("\n")
    .replace(/^\[![A-Za-z]+\][+-]?/gm, "");

/** The list a "Turn into: list" acts on for an item: Markdown lists have one kind, so the list changes as a whole. */
const listAround = (doc: PMNode, unit: Unit): Unit => {
  const $from = doc.resolve(unit.from);
  return { kind: "block", from: $from.before(), to: $from.after() };
};

/**
 * Change what a block is, keeping everything in it. Null when that makes no sense for it (or would drop a word).
 * `serialize` writes a document as Markdown (only used for "code").
 */
export function turnInto(state: EditorState, unit: Unit, kind: TurnKind, serialize: (doc: PMNode) => string): Transaction | null {
  const { doc, schema, selection } = state;
  let span: Unit = unit;
  let node = doc.nodeAt(unit.from);
  if (unit.kind === "item" && LIST_KIND[kind]) {
    span = listAround(doc, unit);
    node = doc.nodeAt(span.from);
  }
  if (!node) return null;
  if (node.nodeSize < span.to - span.from) span = { ...span, to: span.from + node.nodeSize }; // a folded section: only its heading changes
  let made: PMNode[] | null;
  if (span.kind === "item") {
    const $from = doc.resolve(span.from);
    if ($from.depth !== 1) return null; // an item of a sub-list: it has to leave the list above it first
    made = convert(schema, node, kind, serialize);
    if (!made) return null;
    // take the item out of its list: the items before and after stay lists
    const list = $from.parent;
    const at = $from.index();
    const before = list.content.cut(0, $from.parentOffset);
    const after = list.content.cut($from.parentOffset + node.nodeSize);
    const start = ((list.attrs.start as number | undefined) ?? 1) + at;
    made = [...(before.size ? [list.copy(before)] : []), ...made, ...(after.size ? [list.type.create({ ...list.attrs, ...(list.type.name === "orderedList" ? { start } : {}) }, after)] : [])];
    if (!keepsWords(spoken([list]), spoken(made))) return null;
    span = { kind: "block", from: $from.before(), to: $from.after() };
  } else {
    made = convert(schema, node, kind, serialize);
    if (!made || !keepsWords(spoken([node]), spoken(made))) return null;
  }
  const inside = selection.from >= span.from && selection.from <= span.to;
  const textAfter = inside ? doc.textBetween(selection.from, span.to).length : 0;
  const tr = state.tr;
  tr.replaceWith(span.from, span.to, made);
  const end = span.from + made.reduce((n, m) => n + m.nodeSize, 0);
  const cursor = inside ? posBeforeText(tr.doc, span.from, end, textAfter) : null;
  const steps = tr.steps.length;
  joinLists(tr, end);
  joinLists(tr, span.from);
  if (cursor !== null) tr.setSelection(Selection.near(tr.doc.resolve(tr.mapping.slice(steps).map(cursor)), 1));
  return finish(state, tr);
}

/** The position in `from…to` with this many characters of text after it (the cursor stays at the same letter). */
function posBeforeText(doc: PMNode, from: number, to: number, count: number): number {
  let left = count;
  let at: number | null = null;
  const blocks: [PMNode, number][] = [];
  doc.nodesBetween(from, to, (n, pos) => {
    if (n.isTextblock && pos >= from) blocks.push([n, pos]);
    return !n.isTextblock;
  });
  for (const [n, pos] of blocks.reverse()) {
    if (at !== null) break;
    const len = n.textContent.length;
    if (left > len) {
      left -= len;
      continue;
    }
    let p = pos + 1 + n.content.size;
    for (; p > pos + 1 && doc.textBetween(p, pos + 1 + n.content.size).length < left; ) p--;
    at = p;
  }
  return at ?? from + 1;
}

/** Which of the menu's kinds this unit can become (the others are not offered). */
export function turnable(state: EditorState, unit: Unit, kinds: readonly TurnKind[], serialize: (doc: PMNode) => string): Set<TurnKind> {
  return new Set(kinds.filter((k) => turnInto(state, unit, k, serialize)));
}

export const serializerOf = (editor: Editor) => (doc: PMNode) => (editor.storage as unknown as { markdown: { serializer: { serialize: (d: PMNode) => string } } }).markdown.serializer.serialize(doc);
