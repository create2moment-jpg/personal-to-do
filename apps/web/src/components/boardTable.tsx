import { useState } from "react";
import { type BoardItem, columnFractions, parseTable } from "../lib/board";
import "../styles/board-table.css";

export type CellPos = { id: string; r: number; c: number };
/** How a cell edit ends: Tab / Shift+Tab / Enter move on, null just finishes. */
export type CellMove = "next" | "prev" | "down" | null;

/** A table item's body: a fixed-layout HTML table; one cell can be edited in place (an input over it). */
export function TableBody({ item, cell, onDraft, onDone }: { item: BoardItem; cell: CellPos | null; onDraft: (text: string) => void; onDone: (r: number, c: number, text: string, move: CellMove) => void }) {
  const rows = parseTable(item.text);
  const fr = columnFractions(item.style.colWidths, rows[0]!.length);
  const header = item.style.header !== false;
  const mine = cell && cell.id === item.id ? cell : null;
  return (
    <table className="b-table-grid">
      <colgroup>
        {fr.map((f, c) => (
          <col key={c} style={{ width: `${f * 100}%` }} />
        ))}
      </colgroup>
      <tbody>
        {rows.map((row, r) => {
          const Tag = header && r === 0 ? "th" : "td";
          return (
            <tr key={r}>
              {row.map((text, c) => (
                <Tag key={c} data-r={r} data-c={c} className={mine && mine.r === r && mine.c === c ? "editing" : undefined} title={text || undefined}>
                  {mine && mine.r === r && mine.c === c ? <CellInput r={r} c={c} initial={text} onDraft={onDraft} onDone={onDone} /> : text}
                </Tag>
              ))}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function CellInput({ r, c, initial, onDraft, onDone }: { r: number; c: number; initial: string; onDraft: (text: string) => void; onDone: (r: number, c: number, text: string, move: CellMove) => void }) {
  const [v, setV] = useState(initial);
  return (
    <input
      className="b-cell-input"
      autoFocus
      value={v}
      aria-label={`Cell ${r + 1},${c + 1}`}
      onChange={(e) => {
        setV(e.target.value);
        onDraft(e.target.value);
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={() => onDone(r, c, v, null)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Tab") {
          e.preventDefault();
          onDone(r, c, v, e.shiftKey ? "prev" : "next");
        } else if (e.key === "Enter") {
          e.preventDefault();
          onDone(r, c, v, "down");
        } else if (e.key === "Escape") {
          e.preventDefault();
          onDone(r, c, v, null);
        }
      }}
    />
  );
}
