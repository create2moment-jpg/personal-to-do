"""Storage for mandala charts."""

from __future__ import annotations

import sqlite3
from datetime import datetime

from ppos.domain.mandala import Cell, Mandala


class SqliteMandalaRepository:
    def __init__(self, conn: sqlite3.Connection) -> None:
        self._c = conn

    def all(self) -> list[Mandala]:
        rows = self._c.execute(
            "SELECT * FROM mandala_charts WHERE removed_at IS NULL ORDER BY updated_at DESC, id"
        )
        charts = {r["id"]: self._row(r) for r in rows}
        for r in self._c.execute(
            "SELECT c.* FROM mandala_cells c JOIN mandala_charts m ON m.id = c.chart_id"
            " WHERE m.removed_at IS NULL"
        ):
            charts[r["chart_id"]].cells[r["place"]] = Cell(r["text"], r["task_id"])
        return list(charts.values())

    def get(self, chart_id: str) -> Mandala | None:
        r = self._c.execute("SELECT * FROM mandala_charts WHERE id = ?", (chart_id,)).fetchone()
        if r is None:
            return None
        chart = self._row(r)
        for c in self._c.execute("SELECT * FROM mandala_cells WHERE chart_id = ?", (chart_id,)):
            chart.cells[c["place"]] = Cell(c["text"], c["task_id"])
        return chart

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
            "INSERT INTO mandala_cells (chart_id, place, text, task_id) VALUES (?,?,?,?)"
            " ON CONFLICT (chart_id, place) DO UPDATE SET text = excluded.text,"
            " task_id = excluded.task_id",
            (chart_id, place, cell.text, cell.task_id),
        )
