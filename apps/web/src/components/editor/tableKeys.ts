/**
 * The keys and the clipboard of a note's tables (B-152), in the live editor only: none of this changes how a note is
 * read or written.
 */
import { type Editor, Extension } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import { DOMParser as PMDOMParser, type Fragment, Fragment as F, type Node as PMNode, type Schema, Slice } from "@tiptap/pm/model";
import { type EditorState, Plugin, Selection, TextSelection } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";
import type { EditorView } from "@tiptap/pm/view";
import { toast } from "sonner";
import { offerTableCommands } from "../../lib/tableCommands";
import { change, tableActions } from "./tableActions";
import { cleanTables, lostMessage, parseTsv, toTsv } from "./tablePaste";
import * as T from "./tableModel";

export interface TableKeysStorage {
  /** Set by the handles while they are on the page: the whole menu of the cell the cursor is in. */
  openMenu: (() => void) | null;
}

export const tableKeysStorage = (editor: Editor) => (editor.storage as { tableKeys?: TableKeysStorage }).tableKeys;

/** The "/" commands that make sense inside a cell: a cell holds text, not blocks. */
const CELL_COMMANDS = /^(math-inline|link|embed|board|date|time|task|task-keep|underline|strike|clear|(font|size|color)-.*)$/;
export const fitsCell = (id: string) => CELL_COMMANDS.test(id);

/** Inline content of parsed blocks as one run, a line break between the blocks. */
function joined(schema: Schema, content: Fragment): Fragment {
  const lines: Fragment[] = [];
  content.descendants((node) => {
    if (!node.isTextblock) return true;
    lines.push(node.content);
    return false;
  });
  let out = F.empty;
  lines.forEach((line, i) => {
    if (i) out = out.append(F.from(schema.nodes.hardBreak!.create()));
    out = out.append(line);
  });
  return out;
}

function inlineOf(schema: Schema, html: string): Fragment {
  const box = new window.DOMParser().parseFromString(`<p>${html}</p>`, "text/html").body;
  return joined(schema, PMDOMParser.fromSchema(schema).parse(box).content);
}

function textRun(schema: Schema, text: string): Fragment {
  const parts: PMNode[] = [];
  text.split("\n").forEach((line, i) => {
    if (i) parts.push(schema.nodes.hardBreak!.create());
    if (line) parts.push(schema.text(line));
  });
  return F.from(parts);
}

/** One value, as often as the selection of cells is wide and high. */
function overSelection(state: EditorState, sel: CellSelection, value: Fragment): Fragment[][] {
  const [a, b] = [sel.$anchorCell, sel.$headCell].map(($cell) => T.tableAt(state, $cell.pos + 1)!);
  return Array.from({ length: Math.abs(a!.row - b!.row) + 1 }, () => Array.from({ length: Math.abs(a!.col - b!.col) + 1 }, () => value));
}

/** Paste a block of cells from the cursor's cell on, or as a new table; one Undo step. */
function paste(editor: Editor, block: Fragment[][], aligns: (string | null)[] = []) {
  const { state, view } = editor;
  const at = T.tableAt(state);
  const sel = state.selection;
  if (at) {
    // from the top left cell of a selection of cells
    const ends = sel instanceof CellSelection ? [sel.$anchorCell.pos, sel.$headCell.pos].map((pos) => T.tableAt(state, pos + 1)!) : [at];
    const row = Math.min(...ends.map((e) => e.row));
    const col = Math.min(...ends.map((e) => e.col));
    change(editor, at, (grid) => T.fill(state.schema, grid, row, col, block));
    return;
  }
  const schema = state.schema;
  const grid = block.map((row) => row.map((content, c) => schema.nodes.tableCell!.create({ align: aligns[c] ?? null }, schema.nodes.paragraph!.create(null, content))));
  const table = T.buildTable(schema, null, grid);
  const tr = state.tr.replaceSelectionWith(table);
  // the cursor goes after the table, to a line that is there to type in
  let end = -1;
  tr.doc.descendants((n, pos) => void (n === table && (end = pos + n.nodeSize)));
  if (end >= 0) {
    if (end >= tr.doc.content.size) tr.insert(end, schema.nodes.paragraph!.create());
    tr.setSelection(TextSelection.near(tr.doc.resolve(end), 1));
  }
  view.dispatch(closeHistory(tr.scrollIntoView()));
  view.dispatch(closeHistory(editor.state.tr));
}

function handlePaste(editor: Editor, view: EditorView, event: ClipboardEvent): boolean {
  const data = event.clipboardData;
  if (!data || !view.editable) return false;
  const { state } = view;
  if (state.selection.$from.parent.type.spec.code) return false;
  const inTable = !!T.tableAt(state);
  const html = data.getData("text/html");
  if (/<table[\s>]/i.test(html)) {
    const cleaned = cleanTables(html);
    const lost = lostMessage(cleaned.lost);
    const say = () => void (lost && toast("The table was pasted in its plain form", { description: lost, duration: 10_000 }));
    if (!cleaned.only) {
      say();
      return false; // text with a table in it: the usual paste, with the tables cleaned
    }
    const block = cleaned.only.map((row) => row.map((cell) => inlineOf(state.schema, cell)));
    event.preventDefault();
    if (block.length === 1 && block[0]!.length === 1) {
      // one value over several selected cells fills every one of them
      if (state.selection instanceof CellSelection) paste(editor, overSelection(state, state.selection, block[0]![0]!));
      else view.dispatch(state.tr.replaceSelection(new Slice(block[0]![0]!, 0, 0)).scrollIntoView());
    } else paste(editor, block, cleaned.aligns);
    say();
    return true;
  }
  const text = data.getData("text/plain");
  if (inTable && !html && text.includes("\t")) {
    event.preventDefault();
    paste(editor, parseTsv(text).map((row) => row.map((cell) => textRun(state.schema, cell))));
    return true;
  }
  return false;
}

/** What is pasted into one cell is text: blocks become lines of it, and that is said. */
function intoCell(slice: Slice, view: EditorView): Slice {
  const { state } = view;
  if (state.selection instanceof CellSelection || !T.tableAt(state)) return slice;
  let blocks = false;
  let lines = 0;
  slice.content.descendants((n) => {
    if (n.isTextblock) {
      lines++;
      if (n.type.name !== "paragraph") blocks = true;
      return false;
    }
    if (n.isBlock && n.isLeaf) lines++; // a divider or a block kept as written
    if (n.isBlock) blocks = true;
    return true;
  });
  if (!lines || (!blocks && lines < 2)) return slice;
  if (blocks) toast("Pasted into the cell as plain lines", { description: "A table cell cannot hold lists, headings, code blocks or dividers." });
  const content: PMNode[] = [];
  const line = () => void (content.length && content.push(state.schema.nodes.hardBreak!.create()));
  const walk = (node: PMNode, mark: string) => {
    if (node.isTextblock) {
      line();
      if (mark) content.push(state.schema.text(mark));
      node.content.forEach((n) => {
        if (node.type.spec.code) n.text!.split("\n").forEach((part, i) => (i && line(), part && content.push(state.schema.text(part))));
        else content.push(n);
      });
      return;
    }
    if (node.isLeaf) {
      // nothing to walk into: its words go in as they are written
      const source = node.type.name === "horizontalRule" ? "---" : String(node.attrs.raw ?? "");
      source.split("\n").forEach((part) => (line(), part && content.push(state.schema.text(part))));
      return;
    }
    let number = (node.attrs.start as number | undefined) ?? 1;
    node.forEach((child) => {
      const own = node.type.name === "bulletList" ? "- " : node.type.name === "orderedList" ? `${number++}. ` : node.type.name === "taskList" ? `- [${child.attrs.checked ? "x" : " "}] ` : "";
      walk(child, own || mark);
      mark = "";
    });
  };
  slice.content.forEach((n) => (n.isInline ? content.push(n) : walk(n, "")));
  return new Slice(F.from(content), 0, 0);
}

/** A copy of cells is also tab-separated text, which spreadsheets take as cells. */
function asTsv(slice: Slice, view: EditorView): string {
  const first = slice.content.firstChild;
  if (!first) return "";
  const cells = view.state.selection instanceof CellSelection;
  if (!cells && !(slice.content.childCount === 1 && first.type.name === "table")) return "";
  const table = first.type.name === "table" ? first : null;
  const rows: PMNode[] = [];
  if (table) table.forEach((r) => rows.push(r));
  else if (first.type.name === "tableRow") slice.content.forEach((r) => rows.push(r));
  else return "";
  return toTsv(
    rows.map((row) => {
      const out: string[] = [];
      row.forEach((cell) => out.push(T.cellText(cell)));
      return out;
    }),
  );
}

/** The cell below; past the last row a new one is made. From an empty last row, out of the table. */
function down(editor: Editor): boolean {
  const { state, view } = editor;
  if (!(state.selection instanceof TextSelection)) return false;
  const at = T.tableAt(state);
  if (!at || !view.editable || view.composing) return false;
  const grid = T.gridOf(at.node);
  if (at.row < grid.length - 1) {
    const cell = T.cellPos(at.node, at.pos, at.row + 1, at.col);
    view.dispatch(state.tr.setSelection(Selection.near(state.doc.resolve(cell + grid[at.row + 1]![at.col]!.nodeSize - 1), -1)).scrollIntoView());
    return true;
  }
  if (at.row > 0 && grid[at.row]!.every((c) => !c.textContent && c.firstChild!.content.size === 0 && c.childCount === 1)) {
    const tr = T.applyChange(state, at, T.deleteRow(grid, at.row, at.col));
    const table = tr.doc.nodeAt(at.pos)!;
    const end = at.pos + table.nodeSize;
    if (!tr.doc.resolve(end).nodeAfter?.isTextblock) tr.insert(end, state.schema.nodes.paragraph!.create());
    view.dispatch(closeHistory(tr.setSelection(TextSelection.create(tr.doc, end + 1)).scrollIntoView()));
    return true;
  }
  return change(editor, at, (g) => T.insertRow(state.schema, g, at.row + 1, at.col));
}

/** Tab in the last cell: a new row, aligned as the columns are. */
function tabPastEnd(editor: Editor): boolean {
  const at = T.tableAt(editor.state);
  if (!at || at.row < at.node.childCount - 1 || at.col < at.node.child(at.row).childCount - 1) return false;
  return change(editor, at, (g) => T.insertRow(editor.state.schema, g, g.length, 0));
}

export const TableKeys = Extension.create<Record<string, never>, TableKeysStorage>({
  name: "tableKeys",
  priority: 900, // before the table's own Tab, after the task chips
  addStorage() {
    return { openMenu: null };
  },
  onFocus() {
    const { editor } = this;
    offerTableCommands(() => {
      if (editor.isDestroyed || !editor.view.dom.isConnected || !editor.isEditable) return [];
      const at = T.tableAt(editor.state);
      return at
        ? tableActions(editor, at)
            .filter((a) => !a.disabled)
            .map((a) => ({ label: `Table: ${a.id === "header" ? `header row ${a.checked ? "off" : "on"}` : a.label.charAt(0).toLowerCase() + a.label.slice(1)}`, run: a.run }))
        : [];
    });
  },
  addKeyboardShortcuts() {
    return {
      Enter: () => down(this.editor),
      Tab: () => tabPastEnd(this.editor),
      "Alt-Shift-t": () => {
        if (!T.tableAt(this.editor.state) || !this.storage.openMenu) return false;
        this.storage.openMenu();
        return true;
      },
    };
  },
  addProseMirrorPlugins() {
    const { editor } = this;
    return [
      new Plugin({
        props: {
          handleDOMEvents: {
            // before the picture paste: Excel puts a picture of the cells on the clipboard beside the cells
            paste: (view, event) => handlePaste(editor, view, event),
          },
          transformPastedHTML: (html) => (/<table[\s>]/i.test(html) ? cleanTables(html).html : html),
          transformPasted: (slice, view) => intoCell(slice, view),
          clipboardTextSerializer: (slice, view) => asTsv(slice, view),
          // "---" typed in a cell is text ("no value"), not a divider that would cut the table in two
          handleTextInput: (view, from, to, text) => {
            const $from = view.state.doc.resolve(from);
            if ($from.depth < 2 || !T.tableAt(view.state, from)) return false;
            const line = $from.parent.textBetween(0, $from.parentOffset, undefined, "\ufffc") + text;
            if (!/^(?:---|—-|___\s|\*\*\*\s)$/.test(line)) return false;
            view.dispatch(view.state.tr.insertText(text, from, to));
            return true;
          },
        },
      }),
    ];
  },
});
