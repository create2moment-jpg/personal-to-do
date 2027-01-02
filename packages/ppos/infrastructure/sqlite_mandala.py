"""Storage for mandala charts."""

from __future__ import annotations

import sqlite3
from datetime import datetime

from ppos.domain.mandala import Cell, Mandala

_CELLS = (
    "SELECT c.chart_id, c.place, c.text,"
    " CASE WHEN t.deleted_at IS NULL THEN t.id END AS task_id,"
    " CASE WHEN t.id IS NOT NULL AND t.deleted_at IS NULL THEN t.status = 'done'"
    " ELSE coalesce(c.done, t.status = 'done', 0) END AS done"
    " FROM mandala_cells c LEFT JOIN tasks t ON t.id = c.task_id"
)


class SqliteMandalaRepository:
    def __init__(self, conn: sqlite3.Connection) -> None:
        self._c = conn

    def all(self) -> list[Mandala]:
        rows = self._c.execute(
            "SELECT * FROM mandala_charts WHERE removed_at IS NULL ORDER BY updated_at DESC, id"
        )
        charts = {r["id"]: self._row(r) for r in rows}
        for r in self._c.execute(
            _CELLS + " JOIN mandala_charts m ON m.id = c.chart_id WHERE m.removed_at IS NULL"
        ):
            charts[r["chart_id"]].cells[r["place"]] = self._cell(r)
        return list(charts.values())

    def get(self, chart_id: str) -> Mandala | None:
        r = self._c.execute("SELECT * FROM mandala_charts WHERE id = ?", (chart_id,)).fetchone()
        if r is None:
            return None
        chart = self._row(r)
        for c in self._c.execute(_CELLS + " WHERE c.chart_id = ?", (chart_id,)):
            chart.cells[c["place"]] = self._cell(c)
        return chart

    @staticmethod
    def _cell(r: sqlite3.Row) -> Cell:
        return Cell(r["text"], r["task_id"], bool(r["done"]))

    @staticmethod
    def _row(r: sqlite3.Row) -> Mandala:
        return Mandala(
            id=r["id"],
            created_at=datetime.fromisoformat(r["created_at"]),
            updated_at=datetime.fromisoformat(r["updated_at"]),
            removed_at=datetime.fromisoformat(r["removed_at"]) if r["removed_at"] else None,
        )

    def save(self, chart: Mandala) -> None:
        """The chart itself, without its cells."""
        self._c.execute(
            "INSERT INTO mandala_charts (id, created_at, updated_at, removed_at)"
            " VALUES (?,?,?,?) ON CONFLICT (id) DO UPDATE SET updated_at = excluded.updated_at,"
            " removed_at = excluded.removed_at",
            (
                chart.id,
                chart.created_at.isoformat(),
                chart.updated_at.isoformat(),
                chart.removed_at.isoformat() if chart.removed_at else None,
            ),
        )

    def save_cell(self, chart_id: str, place: str, cell: Cell) -> None:
        self._c.execute(
            "INSERT INTO mandala_cells (chart_id, place, text, task_id, done) VALUES (?,?,?,?,?)"
            " ON CONFLICT (chart_id, place) DO UPDATE SET text = excluded.text,"
            " done = excluded.done,"
            # a task in the bin is not seen, but it can come back: its tie stays with the text
            " task_id = CASE WHEN excluded.text = '' THEN NULL"
            " ELSE coalesce(excluded.task_id, mandala_cells.task_id) END",
            # of a task only the task knows
            (chart_id, place, cell.text, cell.task_id, None if cell.task_id else int(cell.done)),
        )
