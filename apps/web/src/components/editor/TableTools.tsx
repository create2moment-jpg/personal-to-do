import type { Editor } from "@tiptap/core";
import { Check, GripHorizontal, GripVertical, Plus } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import "../../styles/note-tables.css";
import { cx } from "../../lib/util";
import { change, type TableAction, tableActions, type TableScope } from "./tableActions";
import { tableKeysStorage } from "./tableKeys";
import * as T from "./tableModel";

interface Spot {
  cell: HTMLTableCellElement;
  /** Its column and row, counted as the handles name them. Read when measured: the cell may be gone by the next render. */
  at: { col: number; row: number };
  table: { left: number; top: number; width: number; height: number };
  /** The column's and the row's handle: null while that part is scrolled out of sight. */
  col: number | null;
  row: number;
}
interface Menu {
  at: T.TableAt;
  scope: TableScope | "all";
  x: number;
  y: number;
  focusFirst: boolean;
}

/** The quiet handles of the table under the pointer (or with the cursor): a grip per column and row, and "+" at two edges. */
export function TableTools({ editor, wrap, quiet }: { editor: Editor; wrap: React.RefObject<HTMLDivElement>; quiet: boolean }) {
  const [spot, setSpot] = useState<Spot | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const hover = useRef<HTMLTableCellElement | null>(null);
  const typing = useRef(false);
  const held = useRef(false);
  held.current = !!menu;

  const cellOfCursor = useCallback(() => {
    const at = T.tableAt(editor.state);
    const dom = at && editor.view.nodeDOM(T.cellPos(at.node, at.pos, at.row, at.col));
    return dom instanceof HTMLTableCellElement ? dom : null;
  }, [editor]);

  const refresh = useCallback(() => {
    if (editor.isDestroyed || held.current) return;
    const box = wrap.current?.getBoundingClientRect();
    const focused = editor.isFocused || !!document.activeElement?.closest(".nt-h");
    const cell = hover.current?.isConnected ? hover.current : focused && !typing.current ? cellOfCursor() : null;
    const table = cell?.closest("table");
    if (!box || !cell || !table || !editor.isEditable) return setSpot(null);
    const t = table.getBoundingClientRect();
    const c = cell.getBoundingClientRect();
    const mid = (c.left + c.right) / 2;
    const right = Math.min(t.right, t.left + (table.scrollWidth || t.width));
    const next: Spot = {
      cell,
      at: { col: cell.cellIndex + 1, row: (cell.parentElement as HTMLTableRowElement).sectionRowIndex },
      table: { left: Math.round(t.left - box.left), top: Math.round(t.top - box.top), width: Math.round(right - t.left), height: Math.round(t.height) },
      col: mid > t.left && mid < t.right ? Math.round(mid - box.left) : null,
      row: Math.round((c.top + c.bottom) / 2 - box.top),
    };
    setSpot((s) => (s && s.cell === next.cell && s.at.col === next.at.col && s.at.row === next.at.row && s.col === next.col && s.row === next.row && JSON.stringify(s.table) === JSON.stringify(next.table) ? s : next));
  }, [editor, wrap, cellOfCursor]);

  useEffect(() => {
    const root = wrap.current;
    if (!root) return;
    let raf = 0;
    let away = 0;
    const later = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(refresh);
    };
    const onTr = ({ transaction }: { transaction: { docChanged: boolean; selectionSet: boolean } }) => {
      if (transaction.docChanged) {
        typing.current = editor.isFocused;
        hover.current = null;
      } else if (transaction.selectionSet) typing.current = false;
      later();
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" || held.current || e.buttons) return;
      const target = e.target as HTMLElement;
      const cell = target.closest?.("td, th") as HTMLTableCellElement | null;
      window.clearTimeout(away);
      typing.current = false;
      if (cell && editor.view.dom.contains(cell) && !cell.closest(".note-embed-slot")) hover.current = cell;
      else if (!target.closest?.(".nt-h")) {
        // a moment's grace: the way from the cell to a handle leads over the margin
        away = window.setTimeout(() => {
          hover.current = null;
          later();
        }, 350);
        return;
      }
      later();
    };
    const onLeave = () => {
      window.clearTimeout(away);
      away = window.setTimeout(() => {
        hover.current = null;
        later();
      }, 350);
    };
    editor.on("transaction", onTr);
    editor.on("focus", later);
    editor.on("blur", later);
    root.addEventListener("pointermove", onMove);
    root.addEventListener("pointerleave", onLeave);
    root.addEventListener("scroll", later, true); // a wide table scrolled sideways
    const grow = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(later);
    grow?.observe(root);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(away);
      editor.off("transaction", onTr);
      editor.off("focus", later);
      editor.off("blur", later);
      root.removeEventListener("pointermove", onMove);
      root.removeEventListener("pointerleave", onLeave);
      root.removeEventListener("scroll", later, true);
      grow?.disconnect();
    };
  }, [editor, wrap, refresh]);
  useEffect(refresh, [menu, refresh]);

  useEffect(() => {
    const keys = tableKeysStorage(editor);
    if (!keys) return;
    keys.openMenu = () => {
      const at = T.tableAt(editor.state);
      const cell = cellOfCursor();
      if (!at || !cell) return;
      const r = cell.getBoundingClientRect();
      setMenu({ at, scope: "all", x: r.left, y: r.bottom + 4, focusFirst: true });
    };
    return () => void (keys.openMenu = null);
  }, [editor, cellOfCursor]);

  /** After a handle's own action the handles stay (at the cursor), ready for the next one. */
  const stay = () => {
    typing.current = false;
    requestAnimationFrame(refresh);
  };
  /** The table and cell a handle stands for now. */
  const here = () => (spot?.cell.isConnected ? T.tableAt(editor.state, editor.view.posAtDOM(spot.cell, 0)) : null);
  const open = (scope: TableScope) => (e: React.MouseEvent<HTMLButtonElement>) => {
    const at = here();
    if (!at) return void toast("The table changed meanwhile");
    const r = e.currentTarget.getBoundingClientRect();
    setMenu((m) => (m ? null : { at, scope, x: r.left, y: r.bottom + 4, focusFirst: e.detail === 0 }));
  };
  const add = (what: "row" | "col") => () => {
    const at = here();
    if (!at) return;
    const { schema } = editor.state;
    change(editor, at, (g) => (what === "row" ? T.insertRow(schema, g, g.length, 0) : T.insertColumn(schema, g, T.widthOf(g), 0)));
    stay();
  };
  const button = (cls: string, label: string, style: React.CSSProperties, onClick: (e: React.MouseEvent<HTMLButtonElement>) => void, child: React.ReactNode, popup = false) => (
    <button type="button" className={`nt-h ${cls}`} aria-label={label} title={label} aria-haspopup={popup ? "menu" : undefined} style={style} onMouseDown={(e) => e.preventDefault()} onClick={onClick}>
      {child}
    </button>
  );
  const column = spot?.at.col ?? 0;
  const line = spot?.at.row ?? 0;

  return (
    <>
      {spot && !quiet && (
        <>
          {spot.col !== null && button("nt-col", `Column ${column}: menu`, { left: spot.col, top: spot.table.top }, open("col"), <GripHorizontal aria-hidden="true" />, true)}
          {button("nt-row", line ? `Row ${line}: menu` : "Header row: menu", { left: spot.table.left, top: spot.row }, open("row"), <GripVertical aria-hidden="true" />, true)}
          {button("nt-add nt-add-col", "Add a column", { left: spot.table.left + spot.table.width + 2, top: spot.table.top, height: spot.table.height }, add("col"), <Plus aria-hidden="true" />)}
          {button("nt-add nt-add-row", "Add a row", { left: spot.table.left, top: spot.table.top + spot.table.height + 2, width: spot.table.width }, add("row"), <Plus aria-hidden="true" />)}
        </>
      )}
      {menu && <TableMenu editor={editor} menu={menu} onClose={() => (setMenu(null), stay())} />}
    </>
  );
}

const TITLES: Record<TableScope, string> = { row: "Row", col: "Column", table: "Table" };

function TableMenu({ editor, menu, onClose }: { editor: Editor; menu: Menu; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  const actions = tableActions(editor, menu.at).filter((a) => menu.scope === "all" || a.scope === menu.scope || a.scope === "table");
  const items = () => [...(box.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
  const close = () => {
    onClose();
    if (!editor.isDestroyed) editor.view.focus();
  };
  useLayoutEffect(() => {
    const el = box.current!;
    setPlace({ left: Math.max(8, Math.min(menu.x, innerWidth - el.offsetWidth - 8)), top: Math.max(8, Math.min(menu.y, innerHeight - el.offsetHeight - 8)) });
  }, [menu]);
  useEffect(() => {
    box.current?.focus({ preventScroll: true });
    if (menu.focusFirst) items()[0]?.focus({ preventScroll: true });
    const away = (e: Event) => !box.current?.contains(e.target as Node) && !(e.target as HTMLElement).closest?.(".nt-h") && onClose();
    const scroll = (e: Event) => !box.current?.contains(e.target as Node) && onClose();
    document.addEventListener("pointerdown", away, true);
    window.addEventListener("resize", onClose);
    window.addEventListener("scroll", scroll, true);
    return () => {
      document.removeEventListener("pointerdown", away, true);
      window.removeEventListener("resize", onClose);
      window.removeEventListener("scroll", scroll, true);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const run = (a: TableAction) => () => {
    onClose();
    a.run();
    if (editor.state.doc.nodeAt(menu.at.pos) === menu.at.node) toast("The note changed meanwhile, so nothing was done");
  };
  const step = (by: number) => {
    const all = items();
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    all[at < 0 ? (by > 0 ? 0 : all.length - 1) : (at + by + all.length) % all.length]?.focus();
  };
  const scopes = (["row", "col", "table"] as const).filter((s) => actions.some((a) => a.scope === s));
  return createPortal(
    <div
      ref={box}
      className="nb-menu nt-menu"
      role="menu"
      tabIndex={-1}
      aria-label={menu.scope === "row" ? "Row menu" : menu.scope === "col" ? "Column menu" : "Table menu"}
      style={place ?? { left: 0, top: 0, opacity: 0 }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape" || e.key === "Tab") (e.preventDefault(), close());
        else if (e.key === "ArrowDown") (e.preventDefault(), step(1));
        else if (e.key === "ArrowUp") (e.preventDefault(), step(-1));
        else if (e.key === "Home") (e.preventDefault(), items()[0]?.focus());
        else if (e.key === "End") (e.preventDefault(), items().pop()?.focus());
      }}
    >
      {scopes.map((s, i) => (
        <div key={s} role="group" aria-label={TITLES[s]}>
          {i > 0 && <div className="nb-sep" role="separator" />}
          {menu.scope === "all" && <div className="nb-label">{TITLES[s]}</div>}
          {actions
            .filter((a) => a.scope === s)
            .map((a) => (
              <button key={a.id} type="button" role={a.checked === undefined ? "menuitem" : "menuitemcheckbox"} aria-checked={a.checked} disabled={a.disabled} className={cx(a.danger && "danger")} onClick={run(a)}>
                <a.icon aria-hidden="true" /> {a.label}
                {a.checked && <Check aria-hidden="true" className="nt-tick" />}
              </button>
            ))}
        </div>
      ))}
    </div>,
    document.body,
  );
}
