"""SQLite repository for scratch pads."""

from __future__ import annotations

import sqlite3
from datetime import datetime, timezone

from ppos.domain.scratch import ScratchPad


def _ts(v: datetime | None) -> str | None:
    return v.astimezone(timezone.utc).isoformat() if v else None


def _dt(v: str | None) -> datetime | None:
    return datetime.fromisoformat(v) if v else None


def _pad(r: sqlite3.Row) -> ScratchPad:
    created = _dt(r["created_at"])
    updated = _dt(r["updated_at"])
    assert created is not None and updated is not None
    return ScratchPad(
        r["id"],
        r["title"],
        r["body"],
        r["position"],
        created,
        updated,
        _dt(r["archived_at"]),
        _dt(r["deleted_at"]),
        r["rev"],
    )


class SqliteScratchRepository:
    def __init__(self, conn: sqlite3.Connection) -> None:
        self._c = conn

    def get(self, pad_id: str) -> ScratchPad | None:
        r = self._c.execute("SELECT * FROM scratch_pads WHERE id = ?", (pad_id,)).fetchone()
        return _pad(r) if r else None

    def open_pads(self) -> list[ScratchPad]:
        rows = self._c.execute(
            "SELECT * FROM scratch_pads WHERE deleted_at IS NULL AND archived_at IS NULL "
            "ORDER BY position, created_at, id"
        )
        return [_pad(r) for r in rows]

    def archived(self, query: str, limit: int) -> list[ScratchPad]:
        sql = "SELECT * FROM scratch_pads WHERE deleted_at IS NULL AND archived_at IS NOT NULL"
        args: list[object] = []
        if query.strip():
            like = (
                "%"
                + query.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
                + "%"
            )
            sql += " AND (title LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\')"
            args += [like, like]
        sql += " ORDER BY archived_at DESC, id LIMIT ?"
        args.append(limit)
        return [_pad(r) for r in self._c.execute(sql, args)]

    def trashed(self) -> list[ScratchPad]:
        rows = self._c.execute(
            "SELECT * FROM scratch_pads WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC, id"
        )
        return [_pad(r) for r in rows]

    def add(self, pad: ScratchPad) -> None:
        self._c.execute(
            "INSERT INTO scratch_pads (id, title, body, position, created_at, updated_at, "
            "archived_at, deleted_at, rev) VALUES (?,?,?,?,?,?,?,?,?)",
            (
                pad.id,
                pad.title,
                pad.body,
                pad.position,
                _ts(pad.created_at),
                _ts(pad.updated_at),
                _ts(pad.archived_at),
                _ts(pad.deleted_at),
                pad.rev,
            ),
        )

    def save(self, pad: ScratchPad) -> None:
        self._c.execute(
            "UPDATE scratch_pads SET title=?, body=?, position=?, updated_at=?, archived_at=?, "
            "deleted_at=?, rev=? WHERE id=?",
            (
                pad.title,
                pad.body,
                pad.position,
                _ts(pad.updated_at),
                _ts(pad.archived_at),
                _ts(pad.deleted_at),
                pad.rev,
                pad.id,
            ),
        )

    def last_position(self) -> float:
        r = self._c.execute(
            "SELECT max(position) FROM scratch_pads WHERE deleted_at IS NULL"
        ).fetchone()
        return float(r[0] or 0)

    def stale(self, before: datetime) -> list[ScratchPad]:
        rows = self._c.execute(
            "SELECT * FROM scratch_pads WHERE deleted_at IS NULL AND archived_at IS NULL "
            "AND updated_at < ?",
            (_ts(before),),
        )
        return [_pad(r) for r in rows]

    def purge(self, pad_id: str) -> None:
        self._c.execute("DELETE FROM scratch_pads WHERE id = ?", (pad_id,))

    def purge_deleted(self) -> int:
        return self._c.execute("DELETE FROM scratch_pads WHERE deleted_at IS NOT NULL").rowcount
