"""Prompt Book use cases: tree editing, versions, copy for Copilot, AI improvement."""

from __future__ import annotations

import threading
import time
from collections.abc import Callable, Generator, Iterator, Mapping
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any

from ppos.application.idempotency import RecentCreates, fit_title
from ppos.application.ports import UnitOfWork, UnitOfWorkFactory
from ppos.application.trash import plan_empty, require_same_stamp
from ppos.domain.book import (
    Book,
    BookNode,
    NodeKind,
    PromptVersion,
    VersionSource,
    check_move,
    fill_variables,
)
from ppos.shared.clock import Clock, new_id
from ppos.shared.errors import ConflictError, NotFoundError, ValidationError

RECOVERED_BOOK = "Recovered pages"  # takes the pages of a deleted book that are restored

EDIT_WINDOW_MINUTES = 2  # edits within this long of the last version share it

IMPROVE_STYLES: dict[str, str] = {
    "clearer": (
        "Make it clearer and better structured: state the goal first, then context, "
        "then the exact ask."
    ),
    "specific": (
        "Make it more specific: name the expected inputs, outputs, edge cases and "
        "acceptance criteria."
    ),
    "context": (
        "Add the context an assistant needs: language/framework, relevant files or functions, "
        "constraints. Use [placeholders] for anything unknown."
    ),
    "format": (
        "Add an explicit output format and constraints (e.g. code only, tests included, "
        "step-by-step), keeping it short."
    ),
    "concise": "Make it shorter and sharper without losing any requirement.",
}


@dataclass
class Improvement:
    original: str
    improved: str
    style: str
    model: str
    template: str
    latency_ms: int
    version: int  # version number stored for the AI suggestion


# (system, prompt, style) -> (text, model, template_ref, latency_ms)
Improver = Callable[[str, str], tuple[str, str, str, int]]
# (original, style_instruction) -> (text chunks, model, template_ref)
ImproverStream = Callable[[str, str], tuple[Iterator[str], str, str]]
# (original, improved) -> (bullet points, model)
Explainer = Callable[[str, str], tuple[list[str], str]]


class BookService:
    def __init__(
        self,
        uow_factory: UnitOfWorkFactory,
        clock: Clock,
        improver: Improver | None = None,
        *,
        improver_stream: ImproverStream | None = None,
        explainer: Explainer | None = None,
        cleaner: Callable[[str], str] = str.strip,
    ) -> None:
        self._uow = uow_factory
        self._clock = clock
        self._improver = improver
        self._improver_stream = improver_stream
        self._explainer = explainer
        self._clean = cleaner
        self._copy_lock = threading.Lock()
        self._recent = RecentCreates()

    # books --------------------------------------------------------------
    def books(self) -> list[Book]:
        with self._uow.read() as uow:
            return uow.books.books()

    def create_book(self, title: str, emoji: str | None = None, description: str = "") -> Book:
        now = self._clock.now()
        with self._uow() as uow:
            pos = max((b.position for b in uow.books.books()), default=0) + 1
            b = Book(new_id(), title, now, now, emoji, description, pos)
            uow.books.add_book(b)
            uow.commit()
            return b

    def update_book(self, book_id: str, changes: Mapping[str, Any]) -> Book:
        with self._uow() as uow:
            b = self._book(uow, book_id)
            for k in ("title", "emoji", "description"):
                if k in changes:
                    setattr(b, k, changes[k])
            b.updated_at = self._clock.now()
            Book.__post_init__(b)
            uow.books.update_book(b)
            uow.commit()
            return b

    def delete_book(self, book_id: str) -> None:
        with self._uow() as uow:
            self._book(uow, book_id)
            uow.books.delete_book(book_id)
            uow.audit.record("book", book_id, "delete")
            uow.commit()

    def tree(self, book_id: str) -> tuple[Book, list[BookNode]]:
        with self._uow.read() as uow:
            return self._book(uow, book_id), uow.books.nodes(book_id)

    # nodes --------------------------------------------------------------
    def node(self, node_id: str) -> BookNode:
        with self._uow.read() as uow:
            return self._node(uow, node_id)

    def create_node(
        self,
        book_id: str,
        kind: NodeKind,
        title: str = "",
        parent_id: str | None = None,
        body: str = "",
        emoji: str | None = None,
        tags: list[str] | None = None,
        copy_label: str | None = None,
        client_key: str | None = None,
    ) -> BookNode:
        """Add a node. With ``copy_label`` the title becomes "Title (label)", "Title (label 2)"…:
        the first one no other page of the book has. The free number is found and the page stored
        under one lock, so two copies made at the same moment (two tabs, two devices) never end up
        with the same title. A title longer than a page may have is cut to fit, never refused (a
        copy of a long title must not fail). ``client_key`` makes a retry safe: the same key within
        a few minutes returns the page the first request made instead of a second copy."""
        if not copy_label:
            title = fit_title(" ".join(title.split()), "")
        if copy_label:
            with self._copy_lock:
                again = self._recent.get(client_key)
                if again is not None:
                    try:
                        first = self.node(again)
                        if first.body == body:  # the same text: this is the retry, not a new copy
                            return first
                    except NotFoundError:
                        pass  # deleted since: make it again
                made = self._create_node(
                    book_id, kind, title, parent_id, body, emoji, tags, copy_label
                )
                self._recent.remember(client_key, made.id)
                return made
        return self._create_node(book_id, kind, title, parent_id, body, emoji, tags, None)

    def _create_node(
        self,
        book_id: str,
        kind: NodeKind,
        title: str,
        parent_id: str | None,
        body: str,
        emoji: str | None,
        tags: list[str] | None,
        copy_label: str | None,
    ) -> BookNode:
        now = self._clock.now()
        with self._uow() as uow:
            self._book(uow, book_id)
            if copy_label and parent_id is not None:
                parent = uow.books.get_node(parent_id)
                if parent is None or parent.book_id != book_id or parent.kind == NodeKind.PAGE:
                    parent_id = (
                        None  # its chapter was deleted meanwhile: the copy goes to the book root
                    )
            if copy_label:
                taken = {" ".join(n.title.split()).lower() for n in uow.books.nodes(book_id)}
                base = " ".join(title.split()) or "Untitled page"
                title, k = fit_title(base, f" ({copy_label})"), 2
                while " ".join(title.split()).lower() in taken:
                    title, k = fit_title(base, f" ({copy_label} {k})"), k + 1
            nodes = {n.id: n for n in uow.books.nodes(book_id)}
            check_move(nodes, "", parent_id)
            n = BookNode(
                id=new_id(),
                book_id=book_id,
                kind=kind,
                title=title,
                parent_id=parent_id,
                body=body,
                emoji=emoji,
                tags=tags or [],
                created_at=now,
                updated_at=now,
                position=uow.books.max_position(book_id, parent_id) + 1,
            )
            uow.books.add_node(n)
            if kind == NodeKind.PAGE:
                uow.books.add_version(PromptVersion(n.id, 1, body, VersionSource.ORIGINAL, now))
            uow.commit()
            return n

    def update_node(
        self,
        node_id: str,
        changes: Mapping[str, Any],
        *,
        base_rev: int | None = None,
        keep_stored: bool = False,
    ) -> BookNode:
        """Save a page. ``base_rev`` is optimistic concurrency, as for notes: the revision the
        caller's text was based on. When the page moved on (another tab) the save is refused with a
        ConflictError instead of overwriting newer text. A text change keeps the text it replaces in
        the page's history (once per editing window), so nothing typed is ever unrecoverable."""
        allowed = {"title", "emoji", "body", "tags", "rating"}
        unknown = set(changes) - allowed
        if unknown:
            raise ValidationError(f"fields not editable: {sorted(unknown)}")
        now = self._clock.now()
        with self._uow() as uow:
            n = self._node(uow, node_id)
            if base_rev is not None and base_rev != n.rev:
                raise ConflictError(
                    f"this page was changed elsewhere (revision {n.rev}, yours {base_rev}):"
                    " reload it before saving"
                )
            before = n.body
            for k, v in changes.items():
                setattr(n, k, v)
            n.updated_at = now
            n.rev += 1
            BookNode.__post_init__(n)
            if n.kind == NodeKind.PAGE and "body" in changes and n.body != before:
                if keep_stored:  # written over unseen: kept whatever the window says
                    latest = uow.books.versions(n.id)
                    if before.strip() and (not latest or latest[0].body != before):
                        self._add_version(
                            uow, n, before, VersionSource.EDITED, note="before overwrite"
                        )
                else:
                    self._keep_replaced_text(uow, n, before, now)
            uow.books.update_node(n)
            uow.commit()
            return n

    def _keep_replaced_text(self, uow: UnitOfWork, n: BookNode, before: str, now: datetime) -> None:
        """Version the text an edit replaces, unless history already holds it or the last version is
        recent (one version per editing window, like notes)."""
        latest = uow.books.versions(n.id)
        if before.strip() and (not latest or latest[0].body != before):
            window = timedelta(minutes=EDIT_WINDOW_MINUTES)
            if not latest or now - latest[0].created_at >= window:
                self._add_version(uow, n, before, VersionSource.EDITED, note="before edits")

    def move(self, node_id: str, parent_id: str | None, position: float | None = None) -> BookNode:
        with self._uow() as uow:
            n = self._node(uow, node_id)
            nodes = {x.id: x for x in uow.books.nodes(n.book_id)}
            check_move(nodes, node_id, parent_id)
            n.parent_id = parent_id
            n.position = (
                position
                if position is not None
                else uow.books.max_position(n.book_id, parent_id) + 1
            )
            n.updated_at = self._clock.now()
            uow.books.update_node(n)
            uow.commit()
            return n

    def delete_node(self, node_id: str) -> None:
        """Move a page (or a section or chapter with everything in it) to the trash, where it
        stays until you empty it."""
        now = self._clock.now()
        with self._uow() as uow:
            n = self._node(uow, node_id)
            uow.books.trash_node(node_id, now)  # children go with it
            uow.audit.record("book_node", node_id, "delete", details={"title": n.title})
            uow.commit()

    def trashed(
        self,
        book_id: str | None = None,
        *,
        orphaned: bool = False,
        limit: int = 50,
        offset: int = 0,
        ids: list[str] | None = None,
    ) -> list[dict[str, str]]:
        """One book's deleted pages (or those of books that no longer exist), a page at a time."""
        with self._uow.read() as uow:
            return uow.books.trashed(book_id, orphaned, limit, offset, ids)

    def trash_count(self, book_id: str | None = None, *, orphaned: bool = False) -> int:
        with self._uow.read() as uow:
            return uow.books.trash_count(book_id, orphaned)

    def where_is(self, node_id: str) -> dict[str, str]:
        """``live``, ``trashed`` (deleted itself, or inside a deleted chapter or section:
        ``root_*`` name the trash entry that brings it back) or ``gone`` (purged). Never fails."""
        with self._uow.read() as uow:
            n = uow.books.get_node(node_id)
            if n is not None:
                return {"state": "live", "id": n.id, "title": n.title, "kind": n.kind.value,
                        "book_id": n.book_id}  # fmt: skip
            held = uow.books.trash_holding(node_id)
            return {"state": "trashed", **held} if held else {"state": "gone", "id": node_id}

    def restore_deleted(self, node_id: str) -> BookNode:
        """Bring a deleted page back (same id, children, history and revision). A page inside a
        deleted chapter or section brings that chapter or section back with it."""
        with self._uow() as uow:
            if uow.books.untrash_node(node_id) is None:
                held = uow.books.trash_holding(node_id)
                if held is None:
                    raise NotFoundError("deleted page", node_id)
                root = held["root_id"]
                if uow.books.untrash_node(root) is None:
                    if uow.books.trash_book_exists(root) is not False:
                        raise NotFoundError("deleted page", node_id)
                    # the book it was in was deleted: it comes back into "Recovered pages"
                    uow.books.untrash_node(root, into_book=self._recovered_book(uow))
            n = self._node(uow, node_id)
            uow.audit.record("book_node", node_id, "restore", details={"title": n.title})
            uow.commit()
            return n

    def _recovered_book(self, uow: UnitOfWork) -> str:
        """The book that takes pages whose own book was deleted (made on first use)."""
        for b in uow.books.books():
            if b.title == RECOVERED_BOOK:
                return b.id
        now = self._clock.now()
        pos = max((b.position for b in uow.books.books()), default=0) + 1
        book = Book(new_id(), RECOVERED_BOOK, now, now, None, "", pos)
        uow.books.add_book(book)
        return book.id

    def empty_trash(
        self,
        book_id: str | None = None,
        *,
        orphaned: bool = False,
        until: str,
        expect: int,
    ) -> dict[str, int]:
        """Remove the pages the trash list of ONE book (or of deleted books) showed (see
        ``application.trash``): deleted at or before ``until``, only if there are still
        ``expect`` of them; later ones are kept. Other books are never touched."""
        if (book_id is None) == (not orphaned):
            raise ValidationError("say which book's trash to empty")
        with self._uow() as uow:
            if book_id is not None:
                self._book(uow, book_id)
            plan = plan_empty(uow.books.trash_stamps(book_id, orphaned), until, expect)
            uow.books.purge_ids(plan.delete)
            if plan.delete:
                uow.audit.record(
                    "book",
                    book_id or "orphaned",
                    "empty_trash",
                    details={"removed": len(plan.delete)},
                )
                uow.wipe()
            uow.commit()
            return {"removed": len(plan.delete), "skipped": len(plan.skipped)}

    def purge_deleted(self, node_id: str, deleted_at: str | None = None) -> None:
        """Delete one trashed page for good; ``deleted_at``: the stamp the list showed (409 when
        it was restored and deleted again since)."""
        with self._uow() as uow:
            found = uow.books.trashed(ids=[node_id])
            if not found:
                raise NotFoundError("deleted page", node_id)
            require_same_stamp(node_id, found[0]["deleted_at"], deleted_at)
            uow.books.purge_trash(node_id)
            uow.wipe()
            uow.commit()

    # versions -----------------------------------------------------------
    def versions(self, node_id: str) -> list[PromptVersion]:
        with self._uow.read() as uow:
            self._node(uow, node_id)
            return uow.books.versions(node_id)

    def snapshot(
        self, node_id: str, source: VersionSource = VersionSource.EDITED, note: str = ""
    ) -> PromptVersion:
        with self._uow() as uow:
            n = self._page(uow, node_id)
            v = self._add_version(uow, n, n.body, source, note=note)
            uow.commit()
            return v

    def restore(self, node_id: str, version: int) -> BookNode:
        with self._uow() as uow:
            n = self._page(uow, node_id)
            old = next((v for v in uow.books.versions(node_id) if v.version == version), None)
            if old is None:
                raise NotFoundError("prompt version", f"{node_id}@{version}")
            n.body = old.body
            n.rev += 1
            self._add_version(uow, n, old.body, VersionSource.RESTORED, note=f"restored v{version}")
            uow.books.update_node(n)
            uow.commit()
            return n

    def use(
        self, node_id: str, values: dict[str, str] | None = None, body: str | None = None
    ) -> str:
        """Prepare text for Copilot: fill variables, count the use, keep a version."""
        with self._uow() as uow:
            n = self._page(uow, node_id)
            text = fill_variables(body if body is not None else n.body, values or {})
            n.use_count += 1
            n.last_used_at = self._clock.now()
            latest = uow.books.versions(node_id)
            if not latest or latest[0].body != text:
                self._add_version(uow, n, text, VersionSource.USED, note="copied for an assistant")
            uow.books.update_node(n)
            uow.commit()
            return text

    def _improve_input(self, node_id: str, style: str, body: str | None) -> str:
        if style not in IMPROVE_STYLES:
            raise ValidationError(f"style must be one of {sorted(IMPROVE_STYLES)}")
        with self._uow.read() as uow:
            original = body if body is not None else self._page(uow, node_id).body
        if not original.strip():
            raise ValidationError("write something first — there is nothing to improve")
        return original

    @staticmethod
    def _no_ai() -> Exception:
        from ppos.ai.provider import AIUnavailableError

        return AIUnavailableError("Local AI is not configured.")

    def improve(self, node_id: str, style: str, body: str | None = None) -> Improvement:
        original = self._improve_input(node_id, style, body)
        if self._improver is None:
            raise self._no_ai()
        text, model, template, latency = self._improver(original, IMPROVE_STYLES[style])
        return self._store_suggestion(node_id, original, text, style, model, template, latency)

    def improve_stream(
        self, node_id: str, style: str, body: str | None = None
    ) -> Generator[dict[str, Any]]:
        """Validate now, then yield ``delta`` events while the model writes and one
        final ``done`` event carrying the stored suggestion (or an ``error`` event)."""
        original = self._improve_input(node_id, style, body)
        if self._improver_stream is None:
            raise self._no_ai()
        chunks, model, template = self._improver_stream(original, IMPROVE_STYLES[style])

        def events() -> Generator[dict[str, Any]]:
            start = time.perf_counter()
            parts: list[str] = []
            try:
                for piece in chunks:
                    parts.append(piece)
                    yield {"type": "delta", "text": piece}
                text = self._clean("".join(parts))
                latency = int((time.perf_counter() - start) * 1000)
                r = self._store_suggestion(node_id, original, text, style, model, template, latency)
                yield {"type": "done", **r.__dict__}
            except Exception as exc:  # reported to the client; nothing is stored
                yield {"type": "error", "message": str(exc) or type(exc).__name__}
            finally:  # stopped or disconnected: release the model server right away
                close = getattr(chunks, "close", None)
                if close is not None:
                    close()

        return events()

    def explain(self, original: str, improved: str) -> tuple[list[str], str]:
        """Short, plain-language list of what the suggestion changed (AI, read-only)."""
        if not original.strip() or not improved.strip():
            raise ValidationError("both the original and the suggestion are needed")
        if self._explainer is None:
            raise self._no_ai()
        return self._explainer(original, improved)

    def _store_suggestion(
        self,
        node_id: str,
        original: str,
        text: str,
        style: str,
        model: str,
        template: str,
        latency: int,
    ) -> Improvement:
        with self._uow() as uow:
            n = self._page(uow, node_id)
            v = self._add_version(
                uow,
                n,
                text,
                VersionSource.AI,
                model=model,
                template=template,
                note=f"suggestion: {style}",
            )
            uow.books.update_node(n)
            uow.audit.record(
                "book_node",
                node_id,
                "ai_improve",
                actor="ai",
                details={"model": model, "template": template, "style": style},
            )
            uow.commit()
        return Improvement(original, text, style, model, template, latency, v.version)

    def accept(self, node_id: str, version: int) -> BookNode:
        """Make an AI suggestion the page text. The original stays in history."""
        with self._uow() as uow:
            n = self._page(uow, node_id)
            v = next((x for x in uow.books.versions(node_id) if x.version == version), None)
            if v is None:
                raise NotFoundError("prompt version", f"{node_id}@{version}")
            n.body = v.body
            n.rev += 1
            n.updated_at = self._clock.now()
            uow.books.update_node(n)
            uow.audit.record("book_node", node_id, "accept_ai", details={"version": version})
            uow.commit()
            return n

    # helpers ------------------------------------------------------------
    def _add_version(
        self,
        uow: UnitOfWork,
        n: BookNode,
        body: str,
        source: VersionSource,
        model: str | None = None,
        template: str | None = None,
        note: str = "",
    ) -> PromptVersion:
        n.version = max((v.version for v in uow.books.versions(n.id)), default=0) + 1
        v = PromptVersion(n.id, n.version, body, source, self._clock.now(), model, template, note)
        uow.books.add_version(v)
        return v

    @staticmethod
    def _book(uow: UnitOfWork, book_id: str) -> Book:
        b = uow.books.get_book(book_id)
        if b is None:
            raise NotFoundError("book", book_id)
        return b

    @staticmethod
    def _node(uow: UnitOfWork, node_id: str) -> BookNode:
        n = uow.books.get_node(node_id)
        if n is None:
            raise NotFoundError("page", node_id)
        return n

    def _page(self, uow: UnitOfWork, node_id: str) -> BookNode:
        n = self._node(uow, node_id)
        if n.kind != NodeKind.PAGE:
            raise ValidationError("only pages have text and versions")
        return n
