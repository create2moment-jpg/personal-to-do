/**
 * What can be done to a table of a note (B-152). Every action rebuilds the one table and replaces it in a single
 * transaction, so it is one Undo step. A note's table is stored as a Markdown table: the first row is always the header,
 * a column has one alignment, and a cell is one piece of text (with line breaks). Nothing here makes anything else.
 */
import type { Node as PMNode, Schema } from "@tiptap/pm/model";
import { type EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { cellAround, CellSelection } from "@tiptap/pm/tables";

export type Align = "left" | "center" | "right" | null;
export type Grid = PMNode[][];
export interface TableAt {
  /** Position of the table node. */
  pos: number;
  node: PMNode;
  row: number;
  col: number;
}
export interface Change {
  grid: Grid;
  /** Where the cursor goes afterwards. */
  row: number;
  col: number;
}

/** The table and the cell a selection (or a position) is in. */
export function tableAt(state: EditorState, pos?: number): TableAt | null {
  const sel = state.selection;
  const $cell = pos === undefined && sel instanceof CellSelection ? sel.$headCell : cellAround(pos === undefined ? sel.$head : state.doc.resolve(pos));
  if (!$cell) return null;
  return { pos: $cell.before(-1), node: $cell.node(-1), row: $cell.index(-1), col: $cell.index() };
}

export function gridOf(table: PMNode): Grid {
  const grid: Grid = [];
  table.forEach((row) => {
    const cells: PMNode[] = [];
    row.forEach((c) => cells.push(c));
    grid.push(cells);
  });
  return grid;
}

export const widthOf = (grid: Grid) => Math.max(0, ...grid.map((r) => r.length));
export const alignOf = (grid: Grid, col: number): Align => (grid[0]?.[col]?.attrs.align as Align) ?? null;

export function emptyCell(schema: Schema, align: Align): PMNode {
  return schema.nodes.tableCell!.createAndFill({ align })!;
}
const emptyRow = (schema: Schema, grid: Grid): PMNode[] => Array.from({ length: widthOf(grid) }, (_, c) => emptyCell(schema, alignOf(grid, c)));

/** The table node for a grid: the first row is the header, every row has the same number of cells. */
export function buildTable(schema: Schema, table: PMNode | null, grid: Grid): PMNode {
  const header = schema.nodes.tableHeader!;
  const plain = schema.nodes.tableCell!;
  const cols = widthOf(grid);
  const rows = grid.map((cells, r) => {
    const type = r ? plain : header;
    const all = Array.from({ length: cols }, (_, c) => cells[c] ?? emptyCell(schema, alignOf(grid, c)));
    return schema.nodes.tableRow!.create(
      null,
      all.map((cell) => (cell.type === type ? cell : type.create(cell.attrs, cell.content))),
    );
  });
  return schema.nodes.table!.create(table?.attrs ?? null, rows);
}

/** The position just before a cell of the table at `tablePos`. */
export function cellPos(table: PMNode, tablePos: number, row: number, col: number): number {
  let pos = tablePos + 1;
  for (let r = 0; r < row; r++) pos += table.child(r).nodeSize;
  pos += 1;
  for (let c = 0; c < col; c++) pos += table.child(row).child(c).nodeSize;
  return pos;
}

/** Replace the table (or delete it when nothing is left of it) and put the cursor at the end of the asked cell. */
export function applyChange(state: EditorState, at: TableAt, change: Change | null): Transaction {
  const tr = state.tr;
  const end = at.pos + at.node.nodeSize;
  if (!change || !change.grid.length || !widthOf(change.grid)) {
    tr.delete(at.pos, end);
    return tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(at.pos, tr.doc.content.size)), -1)).scrollIntoView();
  }
  const table = buildTable(state.schema, at.node, change.grid);
  tr.replaceWith(at.pos, end, table);
  const row = Math.max(0, Math.min(change.row, table.childCount - 1));
  const col = Math.max(0, Math.min(change.col, table.child(row).childCount - 1));
  const cell = cellPos(table, at.pos, row, col);
  return tr.setSelection(TextSelection.near(tr.doc.resolve(cell + table.child(row).child(col).nodeSize - 1), -1)).scrollIntoView();
}

const moved = <T>(list: T[], from: number, to: number) => {
  const out = [...list];
  out.splice(to, 0, ...out.splice(from, 1));
  return out;
};
const insertAt = <T>(list: T[], i: number, item: T) => [...list.slice(0, i), item, ...list.slice(i)];
const without = <T>(list: T[], i: number) => list.filter((_, k) => k !== i);

export const insertRow = (schema: Schema, grid: Grid, i: number, col: number): Change => ({ grid: insertAt(grid, i, emptyRow(schema, grid)), row: i, col });
export const insertColumn = (schema: Schema, grid: Grid, i: number, row: number): Change => ({ grid: grid.map((r) => insertAt(r, i, emptyCell(schema, null))), row, col: i });
export const moveRow = (grid: Grid, from: number, to: number, col: number): Change => ({ grid: moved(grid, from, to), row: to, col });
export const moveColumn = (grid: Grid, from: number, to: number, row: number): Change => ({ grid: grid.map((r) => moved(r, from, to)), row, col: to });
export const duplicateRow = (grid: Grid, i: number, col: number): Change => ({ grid: insertAt(grid, i + 1, grid[i]!), row: i + 1, col });
export const duplicateColumn = (grid: Grid, i: number, row: number): Change => ({ grid: grid.map((r) => insertAt(r, i + 1, r[i]!)), row, col: i + 1 });
export const deleteRow = (grid: Grid, i: number, col: number): Change => ({ grid: without(grid, i), row: Math.min(i, grid.length - 2), col });
export const deleteColumn = (grid: Grid, i: number, row: number): Change => ({ grid: grid.map((r) => without(r, i)), row, col: Math.min(i, widthOf(grid) - 2) });
export const alignColumn = (grid: Grid, col: number, align: Align, row: number): Change => ({
  grid: grid.map((r) => r.map((cell, c) => (c === col ? cell.type.create({ ...cell.attrs, align }, cell.content) : cell))),
  row,
  col,
});

const isEmptyCell = (cell: PMNode) => {
  let empty = true;
  cell.descendants((n) => void (n.isLeaf && n.type.name !== "hardBreak" && (empty = false)));
  return empty;
};
/** A Markdown table always has a header row; "no header row" is a header row with nothing in it. */
export const hasHeader = (grid: Grid) => !!grid[0]?.some((c) => !isEmptyCell(c));
export function toggleHeaderRow(schema: Schema, grid: Grid, row: number, col: number): Change {
  if (hasHeader(grid)) return { grid: [emptyRow(schema, grid), ...grid], row: row + 1, col };
  // the column alignment is kept by the row that becomes the header
  const rest = grid.slice(1).map((r) => r.map((cell, c) => cell.type.create({ ...cell.attrs, align: alignOf(grid, c) }, cell.content)));
  return { grid: rest.length ? rest : grid, row: Math.max(0, row - 1), col };
}

// ---------------------------------------------------------------- sorting

/** The words of a cell, a line break as a new line, a picture as its description. */
export const cellText = (cell: PMNode): string => cell.textBetween(0, cell.content.size, "\n", (n) => (n.type.name === "hardBreak" ? "\n" : String(n.attrs.alt ?? "")));

const CURRENCY = /[€$£¥₹%\s\u00a0\u202f']|^(?:EUR|USD|GBP|CHF)|(?:EUR|USD|GBP|CHF)$/g;
const EN = /^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)?(?:\.\d+)?$/;
const DE = /^[+-]?(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d+)?$/;
const bare = (s: string) => s.trim().replace(/^−/, "-").replace(CURRENCY, "");

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const month = (name: string) => MONTHS.indexOf(name.slice(0, 3).toLowerCase().replace("mär", "mar").replace("mai", "may").replace("okt", "oct").replace("dez", "dec")) + 1;
const day = (y: number, m: number, d: number, h = 0, min = 0) => {
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  return Date.UTC(y < 100 ? 2000 + y : y, m - 1, d, h, min);
};
/** A date in the forms people type; `monthFirst` says how 03/04/2026 is read in this column. */
export function parseDate(text: string, monthFirst = false): number | null {
  const s = text.trim().replace(/^(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?,?\s+/i, "");
  let m = /^(\d{4})-(\d\d?)-(\d\d?)(?:[ T](\d\d?):(\d\d))?$/.exec(s);
  if (m) return day(+m[1]!, +m[2]!, +m[3]!, +(m[4] ?? 0), +(m[5] ?? 0));
  m = /^(\d\d?)([./-])(\d\d?)\2(\d{2}|\d{4})$/.exec(s);
  if (m) {
    const us = monthFirst && m[2] !== ".";
    return day(+m[4]!, +(us ? m[1]! : m[3]!), +(us ? m[3]! : m[1]!));
  }
  m = /^(\d\d?)\.?[ -]([a-zä]{3,})\.?,?[ -](\d{2}|\d{4})$/i.exec(s);
  if (m && month(m[2]!)) return day(+m[3]!, month(m[2]!), +m[1]!);
  m = /^([a-zä]{3,})\.? (\d\d?),? (\d{4})$/i.exec(s);
  if (m && month(m[1]!)) return day(+m[3]!, month(m[1]!), +m[2]!);
  return null;
}

const ownDecimal = () => new Intl.NumberFormat().formatToParts(1.5).find((p) => p.type === "decimal")?.value ?? ".";

/** How a column's texts compare: as numbers or as dates when every filled cell is one, else as words ("item 2" before "item 10"). */
export function compareFor(values: string[], decimal = ownDecimal()): (a: string, b: string) => number {
  const filled = values.map((v) => v.trim()).filter(Boolean);
  const numbers = filled.map(bare);
  const num = (re: RegExp) => numbers.every((v) => v && /\d/.test(v) && re.test(v));
  if (filled.length && (num(EN) || num(DE))) {
    // "1.500" fits both ways of writing: then the person's own number format says which it is
    const english = num(EN) && (decimal !== "," || !num(DE));
    const read = english ? (s: string) => Number(bare(s).replace(/,/g, "")) : (s: string) => Number(bare(s).replace(/\./g, "").replace(",", "."));
    return (a, b) => read(a) - read(b);
  }
  const monthFirst = filled.some((v) => /^\d\d?[/-](1[3-9]|2\d|3[01])[/-]/.test(v));
  if (filled.length && filled.every((v) => parseDate(v, monthFirst) !== null)) return (a, b) => parseDate(a, monthFirst)! - parseDate(b, monthFirst)!;
  const words = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  return (a, b) => words.compare(a.trim(), b.trim());
}

/** The rows under the header, sorted by a column. Empty cells stay at the end either way; equal ones keep their order. */
export function sortRows(grid: Grid, col: number, dir: 1 | -1): Change {
  const [head, ...rest] = grid;
  const texts = rest.map((r) => (r[col] ? cellText(r[col]!) : ""));
  const compare = compareFor(texts);
  const order = rest.map((_, i) => i).sort((a, b) => {
    const x = texts[a]!.trim();
    const y = texts[b]!.trim();
    if (!x || !y) return x ? -1 : y ? 1 : a - b;
    return dir * compare(x, y) || a - b;
  });
  return { grid: head ? [head, ...order.map((i) => rest[i]!)] : [], row: 0, col };
}

// ---------------------------------------------------------------- filling from a paste

/** Put a block of cells into the table from (row, col) on; the table grows as far as needed. */
export function fill(schema: Schema, grid: Grid, row: number, col: number, block: PMNode["content"][][]): Change {
  const cols = Math.max(widthOf(grid), col + Math.max(1, ...block.map((r) => r.length)));
  const rows = Math.max(grid.length, row + block.length);
  const out = Array.from({ length: rows }, (_, r) =>
    Array.from({ length: cols }, (_, c) => {
      const cell = grid[r]?.[c] ?? emptyCell(schema, alignOf(grid, c));
      const content = block[r - row]?.[c - col];
      if (!content) return cell;
      return cell.type.create(cell.attrs, schema.nodes.paragraph!.create(null, content));
    }),
  );
  return { grid: out, row: row + block.length - 1, col: col + (block[block.length - 1]?.length ?? 1) - 1 };
}
