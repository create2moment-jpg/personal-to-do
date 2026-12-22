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
        # SQLite's own LIKE folds ASCII only; this folds every script ("Über" is found by "über")
        conn.create_function(
            "fold", 1, lambda s: s.casefold() if isinstance(s, str) else s, deterministic=True
        )

    def get(self, pad_id: str) -> ScratchPad | None:
        r = self._c.execute("SELECT * FROM scratch_pads WHERE id = ?", (pad_id,)).fetchone()
        return _pad(r) if r else None

    def open_pads(self) -> list[ScratchPad]:
        rows = self._c.execute(
            "SELECT * FROM scratch_pads WHERE deleted_at IS NULL AND archived_at IS NULL "
            "ORDER BY position, created_at, id"
        )
        return [_pad(r) for r in rows]

    @staticmethod
    def _archive_where(query: str) -> tuple[str, list[object]]:
        sql = "deleted_at IS NULL AND archived_at IS NOT NULL"
        args: list[object] = []
        if query.strip():
            q = query.strip().casefold()
            like = "%" + q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
            sql += " AND (fold(title) LIKE ? ESCAPE '\\' OR fold(body) LIKE ? ESCAPE '\\')"
            args += [like, like]
        return sql, args

    @staticmethod
    def _after(column: str, after: tuple[datetime, str] | None) -> tuple[str, list[object]]:
        """Rows that come after the last one shown (newest first, then by id): rows leaving the list
        meanwhile do not shift the next page, as they would with an offset."""
        if after is None:
            return "", []
        at, pad_id = _ts(after[0]), after[1]
        return f" AND ({column} < ? OR ({column} = ? AND id > ?))", [at, at, pad_id]

    def archived(
        self, query: str, limit: int, after: tuple[datetime, str] | None = None
    ) -> list[ScratchPad]:
        where, args = self._archive_where(query)
        more, more_args = self._after("archived_at", after)
        rows = self._c.execute(
            f"SELECT * FROM scratch_pads WHERE {where}{more} ORDER BY archived_at DESC, id LIMIT ?",
            [*args, *more_args, limit],
        )
        return [_pad(r) for r in rows]

    def archived_count(self, query: str) -> int:
        where, args = self._archive_where(query)
        return int(
            self._c.execute(f"SELECT count(*) FROM scratch_pads WHERE {where}", args).fetchone()[0]
        )

    def trashed(self, limit: int, after: tuple[datetime, str] | None = None) -> list[ScratchPad]:
        more, args = self._after("deleted_at", after)
        rows = self._c.execute(
            f"SELECT * FROM scratch_pads WHERE deleted_at IS NOT NULL{more} "
            "ORDER BY deleted_at DESC, id LIMIT ?",
            [*args, limit],
        )
        return [_pad(r) for r in rows]

    def trash_count(self) -> int:
        return int(
            self._c.execute(
                "SELECT count(*) FROM scratch_pads WHERE deleted_at IS NOT NULL"
            ).fetchone()[0]
        )

    def trash_stamps(self) -> list[tuple[str, str]]:
        rows = self._c.execute(
            "SELECT id, deleted_at FROM scratch_pads WHERE deleted_at IS NOT NULL"
        )
        return [(r["id"], r["deleted_at"]) for r in rows]

    def purge_ids(self, ids: list[str]) -> None:
        for i in ids:
            self._c.execute("DELETE FROM scratch_pads WHERE id = ?", (i,))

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
