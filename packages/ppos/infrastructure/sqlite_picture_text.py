"""The words read from pictures (B-129), and which pictures may have them."""

from __future__ import annotations

import sqlite3
from collections.abc import Iterable

from ppos.domain.boards import IMAGE_NAME
from ppos.domain.pictures import Picture, on_board, pictures_in
from ppos.infrastructure.sqlite_pictures import may_show


class SqlitePictureText:
    def __init__(self, conn: sqlite3.Connection) -> None:
        self._c = conn

    def owners(self) -> dict[Picture, list[tuple[str, str, str]]]:
        """(kind, id, title) of the notes and boards that show each picture openly, the latest
        first. Locked ones, deleted ones, older versions, pads and the vault are not looked at."""
        found: dict[Picture, list[tuple[str, str, str]]] = {}
        for r in self._c.execute(
            "SELECT id, title, body FROM notes WHERE locked = 0"
            f" AND {may_show('body')} ORDER BY updated_at DESC"
        ):
            for p in pictures_in(r["body"]):
                if not IMAGE_NAME.match(p.name):
                    continue  # a file kept with the note: nothing to read words from
                found.setdefault(p, []).append(("note", r["id"], r["title"]))
        for r in self._c.execute(
            "SELECT b.id, b.title, i.text FROM board_items i JOIN boards b ON b.id = i.board_id"
            " WHERE i.kind = 'image' AND b.locked = 0 AND b.deleted_at IS NULL"
            " ORDER BY b.updated_at DESC"
        ):
            found.setdefault(on_board(r["text"]), []).append(("board", r["id"], r["title"]))
        return found

    def texts(self) -> dict[Picture, str]:
        rows = self._c.execute("SELECT folder, name, text FROM picture_text")
        return {Picture(r["folder"], r["name"]): r["text"] for r in rows}

    def put(self, picture: Picture, text: str, at: str) -> None:
        self._c.execute(
            "INSERT OR REPLACE INTO picture_text (folder, name, text, read_at) VALUES (?,?,?,?)",
            (*picture, text, at),
        )

    def forget(self, pictures: Iterable[Picture]) -> int:
        cur = self._c.executemany(
            "DELETE FROM picture_text WHERE folder = ? AND name = ?", [tuple(p) for p in pictures]
        )
        return max(cur.rowcount, 0)

    def forget_all(self) -> int:
        return self._c.execute("DELETE FROM picture_text").rowcount
