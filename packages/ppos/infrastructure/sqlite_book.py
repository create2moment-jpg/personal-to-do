"""SQLite repository for the Prompt Book."""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timezone

from ppos.domain.book import Book, BookNode, NodeKind, PromptVersion, VersionSource


def _ts(v: datetime | None) -> str | None:
    return v.astimezone(timezone.utc).isoformat() if v else None


def _dt(v: str | None) -> datetime | None:
    return datetime.fromisoformat(v) if v else None


def _req(v: str | None) -> datetime:
    d = _dt(v)
    assert d is not None
    return d


class SqliteBookRepository:
    def __init__(self, conn: sqlite3.Connection) -> None:
        self._c = conn

    # books
    @staticmethod
    def _book(r: sqlite3.Row) -> Book:
        return Book(
            r["id"],
            r["title"],
            _req(r["created_at"]),
            _req(r["updated_at"]),
            r["emoji"],
            r["description"],
            r["position"],
        )

    def add_book(self, b: Book) -> None:
        self._c.execute(
            "INSERT INTO books (id, title, emoji, description, position, created_at, updated_at) VALUES (?,?,?,?,?,?,?)",
            (
                b.id,
                b.title,
                b.emoji,
                b.description,
                b.position,
                _ts(b.created_at),
                _ts(b.updated_at),
            ),
        )

    def update_book(self, b: Book) -> None:
        self._c.execute(
            "UPDATE books SET title=?, emoji=?, description=?, position=?, updated_at=? WHERE id=?",
            (b.title, b.emoji, b.description, b.position, _ts(b.updated_at), b.id),
        )

    def get_book(self, book_id: str) -> Book | None:
        r = self._c.execute("SELECT * FROM books WHERE id = ?", (book_id,)).fetchone()
        return self._book(r) if r else None

    def books(self) -> list[Book]:
        return [
            self._book(r)
            for r in self._c.execute("SELECT * FROM books ORDER BY position, created_at")
        ]

    def delete_book(self, book_id: str) -> None:
        self._c.execute("DELETE FROM books WHERE id = ?", (book_id,))

    # nodes
    @staticmethod
    def _node(r: sqlite3.Row) -> BookNode:
        return BookNode(
            id=r["id"],
            book_id=r["book_id"],
            kind=NodeKind(r["kind"]),
            title=r["title"],
            created_at=_req(r["created_at"]),
            updated_at=_req(r["updated_at"]),
            parent_id=r["parent_id"],
            emoji=r["emoji"],
            body=r["body"],
            tags=json.loads(r["tags"]),
            position=r["position"],
            version=r["version"],
            use_count=r["use_count"],
            last_used_at=_dt(r["last_used_at"]),
            rating=r["rating"],
            rev=r["rev"],
        )

    def add_node(self, n: BookNode) -> None:
        self._c.execute(
            "INSERT INTO book_nodes (id, book_id, parent_id, kind, title, emoji, body, tags, position, version,"
            " use_count, last_used_at, rating, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                n.id,
                n.book_id,
                n.parent_id,
                n.kind.value,
                n.title,
                n.emoji,
                n.body,
                json.dumps(n.tags),
                n.position,
                n.version,
                n.use_count,
                _ts(n.last_used_at),
                n.rating,
                _ts(n.created_at),
                _ts(n.updated_at),
            ),
        )

    def update_node(self, n: BookNode) -> None:
        self._c.execute(
            "UPDATE book_nodes SET parent_id=?, title=?, emoji=?, body=?, tags=?, position=?, version=?, use_count=?,"
            " last_used_at=?, rating=?, updated_at=?, rev=? WHERE id=?",
            (
                n.parent_id,
                n.title,
                n.emoji,
                n.body,
                json.dumps(n.tags),
                n.position,
                n.version,
                n.use_count,
                _ts(n.last_used_at),
                n.rating,
                _ts(n.updated_at),
                n.rev,
                n.id,
            ),
        )

    def get_node(self, node_id: str) -> BookNode | None:
        r = self._c.execute("SELECT * FROM book_nodes WHERE id = ?", (node_id,)).fetchone()
        return self._node(r) if r else None

    def command_pages(self) -> list[tuple[str, str, str, bool]]:
        """Pages with blanks or a rating: (id, title, body, rated), last used or changed first."""
        rows = self._c.execute(
            "SELECT id, title, body, rating FROM book_nodes WHERE kind = 'page' AND body <> ''"
            " AND (rating IS NOT NULL OR instr(body, '{{') > 0)"
            " ORDER BY coalesce(last_used_at, updated_at) DESC, id"
        )
        return [(r[0], r[1], r[2], r[3] is not None) for r in rows]

    def prompt_pages(self) -> list[tuple[str, str, str, bool]]:
        """Pages with text, to pick one to run: (id, title, book title, rated), rated ones
        first, then last used or changed."""
        rows = self._c.execute(
            "SELECT n.id, n.title, b.title, n.rating IS NOT NULL AS rated FROM book_nodes n"
            " JOIN books b ON b.id = n.book_id WHERE n.kind = 'page' AND n.body <> ''"
            " ORDER BY rated DESC, coalesce(n.last_used_at, n.updated_at) DESC, n.id"
        )
        return [(r[0], r[1], r[2], bool(r[3])) for r in rows]

    def nodes(self, book_id: str) -> list[BookNode]:
        rows = self._c.execute(
            "SELECT * FROM book_nodes WHERE book_id = ? ORDER BY position, created_at", (book_id,)
        )
        return [self._node(r) for r in rows]

    def delete_node(self, node_id: str) -> None:
        self._c.execute("DELETE FROM book_nodes WHERE id = ?", (node_id,))

    # trash: the stored rows, exactly as they are, subtree and versions included
    def trash_node(self, node_id: str, at: datetime) -> bool:
        """Move a node and everything under it (rows + version history) into ``book_trash`` and delete it."""
        row = self._c.execute("SELECT * FROM book_nodes WHERE id = ?", (node_id,)).fetchone()
        if row is None:
            return False
        rows = self._c.execute(
            "WITH RECURSIVE sub(id, depth) AS (SELECT id, 0 FROM book_nodes WHERE id = ?"
            " UNION ALL SELECT b.id, sub.depth + 1 FROM book_nodes b JOIN sub ON b.parent_id = sub.id)"
            " SELECT b.* FROM book_nodes b JOIN sub ON b.id = sub.id ORDER BY sub.depth",
            (node_id,),
        ).fetchall()
        ids = [r["id"] for r in rows]
        marks = ",".join("?" for _ in ids)
        versions = self._c.execute(
            f"SELECT * FROM prompt_versions WHERE node_id IN ({marks})", ids
        ).fetchall()
        payload = json.dumps(
            {"nodes": [dict(r) for r in rows], "versions": [dict(v) for v in versions]}
        )
        self._c.execute(
            "INSERT OR REPLACE INTO book_trash (id, book_id, kind, title, deleted_at, payload) VALUES (?,?,?,?,?,?)",
            (node_id, row["book_id"], row["kind"], row["title"], _ts(at), payload),
        )
        self._c.execute("DELETE FROM book_nodes WHERE id = ?", (node_id,))  # children cascade
        return True

    @staticmethod
    def _trash_scope(book_id: str | None, orphaned: bool) -> tuple[str, list[str]]:
        """Which trash entries: those of one book, or those whose book no longer exists."""
        if orphaned:
            return "book_id NOT IN (SELECT id FROM books)", []
        if book_id is None:
            raise ValueError("a trash list or empty needs a book (or orphaned=True)")
        return "book_id = ?", [book_id]

    def trashed(
        self,
        book_id: str | None = None,
        orphaned: bool = False,
        limit: int = 50,
        offset: int = 0,
        ids: list[str] | None = None,
    ) -> list[dict[str, str]]:
        """Deleted pages, sections and chapters. ``ids`` looks up those entries in every book."""
        if ids is not None:
            where, args = f"id IN ({','.join('?' * len(ids))})", list(ids)
        else:
            where, args = self._trash_scope(book_id, orphaned)
        rows = self._c.execute(
            "SELECT id, book_id, kind, title, deleted_at FROM book_trash"
            f" WHERE {where} ORDER BY deleted_at DESC, id LIMIT ? OFFSET ?",
            (*args, limit, offset),
        )
        return [
            {"id": r[0], "book_id": r[1], "kind": r[2], "title": r[3], "deleted_at": r[4]}
            for r in rows
        ]

    def trash_count(self, book_id: str | None = None, orphaned: bool = False) -> int:
        where, args = self._trash_scope(book_id, orphaned)
        row = self._c.execute(f"SELECT count(*) FROM book_trash WHERE {where}", args).fetchone()
        return int(row[0])

    def trash_book_exists(self, node_id: str) -> bool | None:
        """Does the book of this trash entry still exist? None when it is not in the trash."""
        row = self._c.execute(
            "SELECT EXISTS (SELECT 1 FROM books WHERE id = book_trash.book_id)"
            " FROM book_trash WHERE id = ?",
            (node_id,),
        ).fetchone()
        return None if row is None else bool(row[0])

    def trash_holding(self, node_id: str) -> dict[str, str] | None:
        """Where a deleted node is: in the trash itself, or inside a deleted chapter or section (the
        outermost trashed one is its ``root``). None when no trash entry holds it."""
        row = self._c.execute(
            "SELECT id, book_id, kind, title FROM book_trash WHERE id = ?", (node_id,)
        ).fetchone()
        if row is not None:
            return {
                "id": row["id"], "book_id": row["book_id"], "kind": row["kind"], "title": row["title"],
                "root_id": row["id"], "root_kind": row["kind"], "root_title": row["title"],
            }  # fmt: skip
        like = "%" + json.dumps(node_id).replace("%", "\\%").replace("_", "\\_") + "%"
        for r in self._c.execute(
            "SELECT id, book_id, kind, title, payload FROM book_trash"
            " WHERE payload LIKE ? ESCAPE '\\' ORDER BY deleted_at DESC",
            (like,),
        ):
            for rec in json.loads(r["payload"])["nodes"]:
                if rec["id"] == node_id:
                    return {
                        "id": node_id, "book_id": r["book_id"], "kind": rec["kind"],
                        "title": rec["title"], "root_id": r["id"], "root_kind": r["kind"],
                        "root_title": r["title"],
                    }  # fmt: skip
        return None

    def untrash_node(self, node_id: str, into_book: str | None = None) -> str | None:
        """Put a trashed node (with its children and versions) back under its ids. Returns the book id,
        or None when it is not in the trash. A parent that no longer exists means the node comes back at the top.
        ``into_book``: the book it was in is gone, so it comes back into this one."""
        row = self._c.execute(
            "SELECT book_id, payload FROM book_trash WHERE id = ?", (node_id,)
        ).fetchone()
        if row is None:
            return None
        book_id = into_book or row["book_id"]
        if self._c.execute("SELECT 1 FROM books WHERE id = ?", (book_id,)).fetchone() is None:
            return None
        data = json.loads(row["payload"])
        for i, rec in enumerate(data["nodes"]):
            if into_book:
                rec["book_id"] = into_book
                if i == 0:
                    rec["parent_id"] = None
            if i == 0 and rec["parent_id"] is not None:
                found = self._c.execute(
                    "SELECT 1 FROM book_nodes WHERE id = ?", (rec["parent_id"],)
                ).fetchone()
                if found is None:
                    rec["parent_id"] = None
            cols = list(rec)
            self._c.execute(
                f"INSERT OR REPLACE INTO book_nodes ({', '.join(cols)})"
                f" VALUES ({', '.join('?' for _ in cols)})",
                [rec[c] for c in cols],
            )
        for rec in data["versions"]:
            cols = list(rec)
            self._c.execute(
                f"INSERT OR REPLACE INTO prompt_versions ({', '.join(cols)})"
                f" VALUES ({', '.join('?' for _ in cols)})",
                [rec[c] for c in cols],
            )
        self._c.execute("DELETE FROM book_trash WHERE id = ?", (node_id,))
        return str(book_id)

    def purge_trash(self, node_id: str) -> int:
        """Remove one trashed entry for good. Only ever on a request."""
        return self._c.execute("DELETE FROM book_trash WHERE id = ?", (node_id,)).rowcount

    def trash_stamps(
        self, book_id: str | None = None, orphaned: bool = False
    ) -> list[tuple[str, str]]:
        """(id, deleted_at) of the trashed entries of ONE book (or of deleted books)."""
        where, args = self._trash_scope(book_id, orphaned)
        rows = self._c.execute(f"SELECT id, deleted_at FROM book_trash WHERE {where}", args)
        return [(r[0], r[1]) for r in rows]

    def purge_ids(self, ids: list[str]) -> int:
        """Remove these trash entries for good (the ones an "Empty trash" was cleared for)."""
        n = 0
        for i in range(0, len(ids), 500):
            chunk = ids[i : i + 500]
            n += self._c.execute(
                f"DELETE FROM book_trash WHERE id IN ({','.join('?' * len(chunk))})", chunk
            ).rowcount
        return n

    def max_position(self, book_id: str, parent_id: str | None) -> float:
        r = self._c.execute(
            "SELECT max(position) FROM book_nodes WHERE book_id = ? AND parent_id IS ?",
            (book_id, parent_id),
        ).fetchone()
        return float(r[0] or 0)

    # versions
    def add_version(self, v: PromptVersion) -> None:
        self._c.execute(
            "INSERT OR REPLACE INTO prompt_versions (node_id, version, body, source, model, prompt_template, note,"
            " created_at) VALUES (?,?,?,?,?,?,?,?)",
            (
                v.node_id,
                v.version,
                v.body,
                v.source.value,
                v.model,
                v.prompt_template,
                v.note,
                _ts(v.created_at),
            ),
        )

    def versions(self, node_id: str) -> list[PromptVersion]:
        rows = self._c.execute(
            "SELECT * FROM prompt_versions WHERE node_id = ? ORDER BY version DESC", (node_id,)
        )
        return [
            PromptVersion(
                r["node_id"],
                r["version"],
                r["body"],
                VersionSource(r["source"]),
                _req(r["created_at"]),
                r["model"],
                r["prompt_template"],
                r["note"],
            )
            for r in rows
        ]
