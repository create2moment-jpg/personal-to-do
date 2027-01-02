"""Storage for renewals."""

from __future__ import annotations

import sqlite3
from datetime import date, datetime

from ppos.domain.renewals import Renewal

_COLUMNS = (
    "id, name, kind, due_on, month_day, every_months, remind_days, cost, note, renewed_on,"
    " created_at, updated_at, removed_at"
)


class SqliteRenewalRepository:
    def __init__(self, conn: sqlite3.Connection) -> None:
        self._c = conn

    @staticmethod
    def _row(r: sqlite3.Row) -> Renewal:
        return Renewal(
            id=r["id"],
            name=r["name"],
            kind=r["kind"],
            due_on=date.fromisoformat(r["due_on"]),
            month_day=r["month_day"],
            every_months=r["every_months"],
            remind_days=r["remind_days"],
            cost=r["cost"],
            note=r["note"],
            renewed_on=date.fromisoformat(r["renewed_on"]) if r["renewed_on"] else None,
            created_at=datetime.fromisoformat(r["created_at"]),
            updated_at=datetime.fromisoformat(r["updated_at"]),
            removed_at=datetime.fromisoformat(r["removed_at"]) if r["removed_at"] else None,
        )

    def all(self) -> list[Renewal]:
        sql = f"SELECT {_COLUMNS} FROM renewals WHERE removed_at IS NULL"
        return [
            self._row(r) for r in self._c.execute(sql + " ORDER BY due_on, name COLLATE NOCASE")
        ]

    def get(self, renewal_id: str) -> Renewal | None:
        sql = f"SELECT {_COLUMNS} FROM renewals WHERE id = ?"
        r = self._c.execute(sql, (renewal_id,)).fetchone()
        return self._row(r) if r else None

    def save(self, r: Renewal) -> None:
        self._c.execute(
            f"INSERT INTO renewals ({_COLUMNS}) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)"
            " ON CONFLICT (id) DO UPDATE SET name = excluded.name, kind = excluded.kind,"
            " due_on = excluded.due_on, month_day = excluded.month_day,"
            " every_months = excluded.every_months, remind_days = excluded.remind_days,"
            " cost = excluded.cost, note = excluded.note, renewed_on = excluded.renewed_on,"
            " updated_at = excluded.updated_at, removed_at = excluded.removed_at",
            (
                r.id,
                r.name,
                r.kind,
                r.due_on.isoformat(),
                r.month_day,
                r.every_months,
                r.remind_days,
                r.cost,
                r.note,
                r.renewed_on.isoformat() if r.renewed_on else None,
                r.created_at.isoformat(),
                r.updated_at.isoformat(),
                r.removed_at.isoformat() if r.removed_at else None,
            ),
        )
