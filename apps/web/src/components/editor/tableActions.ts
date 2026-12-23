/** The actions on the table around the cursor, by the same names in the handle menus and in Ctrl+K. */
import type { Editor } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDown,
  ArrowDownAZ,
  ArrowDownZA,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  CopyPlus,
  type LucideIcon,
  PanelTop,
  Plus,
  Trash2,
} from "lucide-react";
import * as T from "./tableModel";

export type TableScope = "row" | "col" | "table";
export interface TableAction {
  id: string;
  scope: TableScope;
  label: string;
  icon: LucideIcon;
  disabled?: boolean;
  checked?: boolean;
  danger?: boolean;
  run: () => void;
}

/** One action, one Undo step: nothing typed just before or just after is part of it. */
export function change(editor: Editor, at: T.TableAt, make: (grid: T.Grid) => T.Change | null): boolean {
  if (editor.isDestroyed || !editor.isEditable) return false;
  const { state, view } = editor;
  if (state.doc.nodeAt(at.pos) !== at.node) return false; // the note changed since the menu was opened
  view.dispatch(closeHistory(T.applyChange(state, at, make(T.gridOf(at.node)))));
  view.dispatch(closeHistory(editor.state.tr));
  view.focus();
  return true;
}

export function tableActions(editor: Editor, at: T.TableAt): TableAction[] {
  const grid = T.gridOf(at.node);
  const rows = grid.length;
  const cols = T.widthOf(grid);
  const { row, col } = at;
  const { schema } = editor.state;
  const align = T.alignOf(grid, col);
  const act = (scope: TableScope, id: string, label: string, icon: LucideIcon, make: (g: T.Grid) => T.Change | null, more: Partial<TableAction> = {}): TableAction => ({ id, scope, label, icon, run: () => void change(editor, at, make), ...more });
  const aligned = (to: T.Align, label: string, icon: LucideIcon) => act("col", `align-${to}`, label, icon, (g) => T.alignColumn(g, col, to, row), { checked: (align ?? "left") === to });
  return [
    act("row", "row-above", "Insert row above", ArrowUp, (g) => T.insertRow(schema, g, row, col), { disabled: row === 0 }),
    act("row", "row-below", "Insert row below", Plus, (g) => T.insertRow(schema, g, row + 1, col)),
    // the header row stays where it is; the others move among themselves
    act("row", "row-up", "Move row up", ArrowUp, (g) => T.moveRow(g, row, row - 1, col), { disabled: row < 2 }),
    act("row", "row-down", "Move row down", ArrowDown, (g) => T.moveRow(g, row, row + 1, col), { disabled: row === 0 || row >= rows - 1 }),
    act("row", "row-copy", "Duplicate row", CopyPlus, (g) => T.duplicateRow(g, row, col)),
    act("row", "row-delete", "Delete row", Trash2, (g) => (rows > 1 ? T.deleteRow(g, row, col) : null), { danger: true }),
    act("col", "col-left", "Insert column left", ArrowLeft, (g) => T.insertColumn(schema, g, col, row)),
    act("col", "col-right", "Insert column right", Plus, (g) => T.insertColumn(schema, g, col + 1, row)),
    act("col", "col-move-left", "Move column left", ArrowLeft, (g) => T.moveColumn(g, col, col - 1, row), { disabled: col === 0 }),
    act("col", "col-move-right", "Move column right", ArrowRight, (g) => T.moveColumn(g, col, col + 1, row), { disabled: col >= cols - 1 }),
    act("col", "col-copy", "Duplicate column", CopyPlus, (g) => T.duplicateColumn(g, col, row)),
    aligned("left", "Align column left", AlignLeft),
    aligned("center", "Align column centre", AlignCenter),
    aligned("right", "Align column right", AlignRight),
    act("col", "sort-up", "Sort by this column, A to Z", ArrowDownAZ, (g) => T.sortRows(g, col, 1), { disabled: rows < 3 }),
    act("col", "sort-down", "Sort by this column, Z to A", ArrowDownZA, (g) => T.sortRows(g, col, -1), { disabled: rows < 3 }),
    act("col", "col-delete", "Delete column", Trash2, (g) => (cols > 1 ? T.deleteColumn(g, col, row) : null), { danger: true }),
    act("table", "header", "Header row", PanelTop, (g) => T.toggleHeaderRow(schema, g, row, col), { checked: T.hasHeader(grid), disabled: !T.hasHeader(grid) && rows < 2 }),
    act("table", "delete", "Delete table", Trash2, () => null, { danger: true }),
  ];
}
