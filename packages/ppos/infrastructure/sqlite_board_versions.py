"""Storage for the earlier versions of boards."""

from __future__ import annotations

import sqlite3
from datetime import datetime

from ppos.domain.board_versions import BoardVersion
from ppos.domain.pictures import Picture, on_board

_HEAD = "board_id, number, made_at, reason, name, changes, items, board_version, sealed"


class SqliteBoardVersionRepository:
    def __init__(self, conn: sqlite3.Connection, shown: set[Picture] | None = None) -> None:
        self._c = conn
        self._shown = set() if shown is None else shown  # pictures stored with a readable name

    @staticmethod
    def _version(r: sqlite3.Row, content: bytes = b"") -> BoardVersion:
        return BoardVersion(
            board_id=r["board_id"],
            number=r["number"],
            made_at=datetime.fromisoformat(r["made_at"]),
            reason=r["reason"],
            items=r["items"],
            board_version=r["board_version"],
            name=r["name"],
            changes=r["changes"],
            sealed=bool(r["sealed"]),
            content=content,
        )

    def all(self, board_id: str) -> list[BoardVersion]:
        """Newest first, without what is in them."""
        rows = self._c.execute(
            f"SELECT {_HEAD} FROM board_versions WHERE board_id = ? ORDER BY number DESC",
            (board_id,),
        )
        return [self._version(r) for r in rows]

    def last(self, board_id: str) -> BoardVersion | None:
        """The newest one, without what is in it (asked for at every save)."""
        r = self._c.execute(
            f"SELECT {_HEAD} FROM board_versions WHERE board_id = ? ORDER BY number DESC LIMIT 1",
            (board_id,),
        ).fetchone()
        return self._version(r) if r else None

    def get(self, board_id: str, number: int) -> BoardVersion | None:
        r = self._c.execute(
            f"SELECT {_HEAD}, content FROM board_versions WHERE board_id = ? AND number = ?",
            (board_id, number),
        ).fetchone()
        return self._version(r, r["content"]) if r else None

    def put(self, v: BoardVersion, pictures: set[str]) -> None:
        """Add it, or store it again in another form (``pictures``: the names as they are kept)."""
        self._c.execute(
            f"INSERT INTO board_versions ({_HEAD}, content) VALUES (?,?,?,?,?,?,?,?,?,?)"
            " ON CONFLICT (board_id, number) DO UPDATE SET name = excluded.name,"
            " changes = excluded.changes, sealed = excluded.sealed, content = excluded.content",
            (v.board_id, v.number, v.made_at.isoformat(), v.reason, v.name, v.changes, v.items,
             v.board_version, int(v.sealed), v.content),
        )  # fmt: skip
        self._c.execute(
            "DELETE FROM board_version_pictures WHERE board_id = ? AND number = ?",
            (v.board_id, v.number),
        )
        self._c.executemany(
            "INSERT INTO board_version_pictures (board_id, number, name) VALUES (?,?,?)",
            [(v.board_id, v.number, name) for name in sorted(pictures)],
        )
        if not v.sealed:
            self._shown.update(map(on_board, pictures))

    def put_words(self, v: BoardVersion) -> None:
        self._c.execute(
            "UPDATE board_versions SET name = ?, changes = ? WHERE board_id = ? AND number = ?",
            (v.name, v.changes, v.board_id, v.number),
        )

    def remove(self, board_id: str, number: int) -> None:
        """The caller marks its pictures (``pictures``) first; the files go later."""
        self._c.execute(
            "DELETE FROM board_versions WHERE board_id = ? AND number = ?", (board_id, number)
        )

    def pictures(self, board_id: str) -> dict[int, set[str]]:
        """The names as they are kept, for each version that has any."""
        found: dict[int, set[str]] = {}
        for number, name in self._c.execute(
            "SELECT number, name FROM board_version_pictures WHERE board_id = ?", (board_id,)
        ):
            found.setdefault(number, set()).add(name)
        return found

    def sizes(self) -> tuple[int, int]:
        """How many there are, and how many bytes they hold."""
        r = self._c.execute(
            "SELECT count(*), COALESCE(sum(length(content)), 0) FROM board_versions"
        ).fetchone()
        return int(r[0]), int(r[1])

    def unnamed_before(self, before: datetime) -> list[tuple[str, int, bool, int]]:
        """(board, number, encrypted, bytes), oldest first; of boards in the trash too."""
        rows = self._c.execute(
            "SELECT board_id, number, sealed, length(content) FROM board_versions"
            " WHERE name = '' AND julianday(made_at) < julianday(?) ORDER BY board_id, number",
            (before.isoformat(),),
        )
        return [(r[0], r[1], bool(r[2]), r[3]) for r in rows]
