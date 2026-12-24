"""Storage for whiteboards and their items."""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime

from ppos.domain.boards import (
    SEALABLE_KINDS,
    SEALED_STYLE,
    TEXT_KINDS,
    Board,
    BoardItem,
    BoardText,
)
from ppos.domain.locks import SEALED_PREFIX
from ppos.domain.pictures import SEALED_PICTURE, Picture, on_board

_ITEM_COLS = (
    "id, board_id, kind, x, y, w, h, z, text, color, style, ref_type, ref_id, from_id, to_id,"
    " created_at, updated_at"
)


class SqliteBoardRepository:
    def __init__(self, conn: sqlite3.Connection, shown: set[Picture] | None = None) -> None:
        self._c = conn
        self._shown = set() if shown is None else shown  # pictures stored with a readable name

    @staticmethod
    def _board(r: sqlite3.Row) -> Board:
        return Board(
            id=r["id"],
            title=r["title"],
            emoji=r["emoji"],
            viewport=json.loads(r["viewport"] or "{}"),
            version=r["version"],
            locked=bool(r["locked"]),
            starred=bool(r["starred"]),
            is_template=bool(r["is_template"]),
            project_id=r["project_id"],
            area_id=r["area_id"],
            deleted_at=datetime.fromisoformat(r["deleted_at"]) if r["deleted_at"] else None,
            created_at=datetime.fromisoformat(r["created_at"]),
            updated_at=datetime.fromisoformat(r["updated_at"]),
        )

    @staticmethod
    def _item(r: sqlite3.Row) -> BoardItem:
        return BoardItem(
            id=r["id"],
            board_id=r["board_id"],
            kind=r["kind"],
            x=r["x"],
            y=r["y"],
            w=r["w"],
            h=r["h"],
            z=r["z"],
            text=r["text"],
            color=r["color"],
            style=json.loads(r["style"] or "{}"),
            ref_type=r["ref_type"],
            ref_id=r["ref_id"],
            from_id=r["from_id"],
            to_id=r["to_id"],
            created_at=datetime.fromisoformat(r["created_at"]),
            updated_at=datetime.fromisoformat(r["updated_at"]),
        )

    def add(self, b: Board) -> None:
        self._c.execute(
            "INSERT INTO boards (id, title, emoji, viewport, version, locked, created_at,"
            " updated_at, starred, is_template, project_id, area_id)"
            " VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
            (b.id, b.title, b.emoji, json.dumps(b.viewport), b.version, int(b.locked),
             b.created_at.isoformat(), b.updated_at.isoformat(), int(b.starred),
             int(b.is_template), b.project_id, b.area_id),
        )  # fmt: skip

    def update(self, b: Board) -> None:
        self._c.execute(
            "UPDATE boards SET title=?, emoji=?, viewport=?, version=?, locked=?, updated_at=?"
            " WHERE id=?",
            (
                b.title,
                b.emoji,
                json.dumps(b.viewport),
                b.version,
                int(b.locked),
                b.updated_at.isoformat(),
                b.id,
            ),
        )

    def file(self, b: Board) -> None:
        """Its star and where it is filed only: the board itself did not change."""
        self._c.execute(
            "UPDATE boards SET starred=?, project_id=?, area_id=? WHERE id=?",
            (int(b.starred), b.project_id, b.area_id, b.id),
        )

    def get(self, board_id: str, *, trashed: bool = False) -> Board | None:
        """A live board; with ``trashed`` only a board in the trash (never both)."""
        cond = "deleted_at IS NOT NULL" if trashed else "deleted_at IS NULL"
        r = self._c.execute(f"SELECT * FROM boards WHERE id = ? AND {cond}", (board_id,)).fetchone()
        return self._board(r) if r else None

    def all(self, *, trashed: bool = False) -> list[tuple[Board, int]]:
        cond = "b.deleted_at IS NOT NULL" if trashed else "b.deleted_at IS NULL"
        order = "b.deleted_at" if trashed else "b.updated_at"
        rows = self._c.execute(
            "SELECT b.*, (SELECT count(*) FROM board_items i WHERE i.board_id = b.id) AS n"
            f" FROM boards b WHERE {cond} ORDER BY {order} DESC"
        )
        return [(self._board(r), int(r["n"])) for r in rows]

    def drop_links_name(self, board_id: str) -> None:
        # written by an earlier version (see application.kept_links): an earlier title
        self._c.execute("UPDATE boards SET links_name = NULL WHERE id = ?", (board_id,))

    def trash(self, board_id: str, now: datetime) -> bool:
        """Move a live board to the trash (it leaves search); False if it is not there."""
        n = self._c.execute(
            "UPDATE boards SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL",
            (now.isoformat(), board_id),
        ).rowcount
        self._c.execute(
            "DELETE FROM search_index_entries WHERE entity_type = 'board' AND entity_id = ?",
            (board_id,),
        )
        return n > 0

    def untrash(self, board_id: str) -> bool:
        return (
            self._c.execute(
                "UPDATE boards SET deleted_at = NULL WHERE id = ? AND deleted_at IS NOT NULL",
                (board_id,),
            ).rowcount
            > 0
        )

    def title_taken(self, title: str, except_id: str) -> bool:
        return (
            self._c.execute(
                "SELECT 1 FROM boards WHERE deleted_at IS NULL AND id <> ?"
                " AND lower(title) = lower(?) LIMIT 1",
                (except_id, title),
            ).fetchone()
            is not None
        )

    def locked_with_open_words(self) -> list[str]:
        """Locked boards (also in the trash) with something in the clear that is encrypted on them:
        locked by a version that did not do it."""
        words, kinds = tuple(SEALED_STYLE), SEALABLE_KINDS
        prefix = len(SEALED_PREFIX)
        rows = self._c.execute(
            "SELECT b.id FROM boards b WHERE b.locked = 1 AND EXISTS ("
            " SELECT 1 FROM board_items i WHERE i.board_id = b.id AND ("
            f" (i.kind IN ({','.join('?' * len(kinds))}) AND i.text <> ''"
            f"  AND substr(i.text, 1, {prefix}) <> ?)"
            " OR EXISTS (SELECT 1 FROM json_each(COALESCE(NULLIF(i.style, ''), '{}')) s"
            f"  WHERE s.key IN ({','.join('?' * len(words))}) AND s.type = 'text'"
            f"  AND s.value <> '' AND substr(s.value, 1, {prefix}) <> ?)))",
            (*kinds, SEALED_PREFIX, *words, SEALED_PREFIX),
        )
        return [r[0] for r in rows]

    def purge_trash(self, board_id: str) -> list[str]:
        """Remove one board that is in the trash, items and versions with it. Never touches a live board.
        Returns the picture names it used (the caller marks them; the files go later)."""
        row = self._c.execute(
            "SELECT id FROM boards WHERE id = ? AND deleted_at IS NOT NULL", (board_id,)
        ).fetchone()
        if row is None:
            return []
        names = [
            r[0]
            for r in self._c.execute(
                "SELECT text FROM board_items WHERE board_id = ? AND kind = 'image'"
                " UNION SELECT name FROM board_version_pictures WHERE board_id = ?",
                (board_id, board_id),
            )
        ]
        self._c.execute("DELETE FROM board_versions WHERE board_id = ?", (board_id,))
        self._c.execute("DELETE FROM board_items WHERE board_id = ?", (board_id,))
        self._c.execute("DELETE FROM boards WHERE id = ?", (board_id,))
        return names

    def mark_images(self, names: set[str], now: datetime) -> None:
        self._c.executemany(
            "INSERT INTO board_image_marks (name, marked_at) VALUES (?, ?)"
            " ON CONFLICT (name) DO UPDATE SET marked_at = excluded.marked_at",
            [(n, now.isoformat()) for n in names],
        )

    def refresh_image_mark(self, name: str, now: datetime) -> None:
        """An upload of a marked picture starts its grace period again."""
        self._c.execute(
            "UPDATE board_image_marks SET marked_at = ? WHERE name = ?", (now.isoformat(), name)
        )

    def marked_images(self, before: datetime) -> list[str]:
        rows = self._c.execute(
            "SELECT name FROM board_image_marks WHERE marked_at < ?", (before.isoformat(),)
        )
        return [r[0] for r in rows]

    def clear_image_mark(self, name: str) -> bool:
        found = self._c.execute("DELETE FROM board_image_marks WHERE name = ?", (name,)).rowcount
        return found > 0

    def reindex(self, board_id: str) -> None:
        """Keep the board's words findable in global search (one entry per board).

        A locked board is found by its title only: its text is encrypted.
        """
        self._c.execute(
            "DELETE FROM search_index_entries WHERE entity_type = 'board' AND entity_id = ?",
            (board_id,),
        )
        self._c.execute(
            "INSERT INTO search_index_entries (entity_type, entity_id, title, body)"
            " SELECT 'board', b.id, b.title, CASE WHEN b.locked = 1 THEN '' ELSE"
            " COALESCE((SELECT group_concat(i.text, ' ')"
            " FROM board_items i WHERE i.board_id = b.id"
            " AND i.kind IN ('sticky', 'text', 'shape', 'frame', 'connector', 'comment', 'table')), '') END"
            " FROM boards b WHERE b.id = ?",
            (board_id,),
        )

    def items(self, board_id: str) -> list[BoardItem]:
        rows = self._c.execute(
            f"SELECT {_ITEM_COLS} FROM board_items WHERE board_id = ? ORDER BY z, created_at",
            (board_id,),
        )
        return [self._item(r) for r in rows]

    def texts(self, board_ids: list[str] | None = None) -> list[BoardText]:
        """The words on live boards that are not locked (all of them, or the given ones). Never a
        locked or deleted board, and never encrypted text."""
        some, args = "", list(TEXT_KINDS)
        if board_ids is not None:
            some = f" AND b.id IN ({','.join('?' * len(board_ids))})"
            args += board_ids
        rows = self._c.execute(
            "SELECT b.id, b.title, i.id, i.kind, i.text, i.x, i.y, i.w, i.h"
            " FROM boards b JOIN board_items i ON i.board_id = b.id"
            f" WHERE b.locked = 0 AND b.deleted_at IS NULL AND i.text <> ''"
            f" AND i.kind IN ({','.join('?' * len(TEXT_KINDS))}){some}",
            args,
        )
        return [BoardText(*r) for r in rows if not r[4].startswith(SEALED_PREFIX)]

    def states(self, board_ids: list[str]) -> dict[str, tuple[int, str, str]]:
        """What to compare to know that ``texts`` would still say the same: only for boards that
        are live and not locked. One row per board, whatever its size."""
        rows = self._c.execute(
            "SELECT id, version, updated_at, title FROM boards WHERE locked = 0"
            f" AND deleted_at IS NULL AND id IN ({','.join('?' * len(board_ids))})",
            board_ids,
        )
        return {r[0]: (r[1], r[2], r[3]) for r in rows}

    def item_ids(self, board_id: str) -> set[str]:
        rows = self._c.execute("SELECT id FROM board_items WHERE board_id = ?", (board_id,))
        return {r[0] for r in rows}

    def image_in_use(self, name: str) -> bool:
        """Used by any board or a version of one, a board in the trash included."""
        return (
            self._c.execute(
                "SELECT 1 FROM board_items WHERE kind = 'image' AND text = ?"
                " UNION ALL SELECT 1 FROM board_version_pictures WHERE name = ? LIMIT 1",
                (name, name),
            ).fetchone()
            is not None
        )

    def upsert_item(self, i: BoardItem) -> None:
        if i.kind == "image" and SEALED_PICTURE not in i.style:
            self._shown.add(on_board(i.text))
        self._c.execute(
            f"INSERT INTO board_items ({_ITEM_COLS}) VALUES ({','.join('?' * 17)})"
            " ON CONFLICT (board_id, id) DO UPDATE SET kind=excluded.kind, x=excluded.x,"
            " y=excluded.y, w=excluded.w, h=excluded.h, z=excluded.z, text=excluded.text,"
            " color=excluded.color, style=excluded.style, ref_type=excluded.ref_type,"
            " ref_id=excluded.ref_id, from_id=excluded.from_id, to_id=excluded.to_id,"
            " updated_at=excluded.updated_at",
            (i.id, i.board_id, i.kind, i.x, i.y, i.w, i.h, i.z, i.text, i.color,
             json.dumps(i.style), i.ref_type, i.ref_id, i.from_id, i.to_id,
             i.created_at.isoformat(), i.updated_at.isoformat()),
        )  # fmt: skip

    def delete_items(self, board_id: str, ids: list[str]) -> None:
        self._c.executemany(
            "DELETE FROM board_items WHERE board_id = ? AND id = ?", [(board_id, i) for i in ids]
        )
        # arrows attached to removed items go with them, and so do comments
        self._c.executemany(
            "DELETE FROM board_items WHERE board_id = ? AND kind IN ('connector', 'comment')"
            " AND (from_id = ? OR to_id = ?)",
            [(board_id, i, i) for i in ids],
        )
