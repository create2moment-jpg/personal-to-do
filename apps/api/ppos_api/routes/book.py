"""Prompt Book and local-AI status."""

from __future__ import annotations

import json
from collections.abc import Iterator
from datetime import datetime
from typing import Any

from fastapi import APIRouter, Query, Response, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from ppos.domain.book import Book, BookNode, NodeKind, PromptVersion, VersionSource
from ppos.shared.errors import ValidationError
from ppos_api.deps import ContainerDep

router = APIRouter(tags=["prompt-book"])


class BookOut(BaseModel):
    id: str
    title: str
    emoji: str | None
    description: str


class NodeOut(BaseModel):
    id: str
    book_id: str
    parent_id: str | None
    kind: NodeKind
    title: str
    emoji: str | None
    position: float
    updated_at: datetime
    use_count: int
    variables: list[str] = []


class PageOut(NodeOut):
    body: str
    tags: list[str]
    version: int
    last_used_at: datetime | None
    rating: int | None
    created_at: datetime
    rev: int = 0  # send back as base_rev when saving


class TreeOut(BaseModel):
    book: BookOut
    nodes: list[NodeOut]


class BookIn(BaseModel):
    title: str = Field(default="", max_length=200)
    emoji: str | None = None
    description: str = ""


class BookPatch(BaseModel):
    title: str | None = Field(default=None, max_length=200)
    emoji: str | None = None
    description: str | None = None


class NodeIn(BaseModel):
    book_id: str
    kind: str = Field(pattern="^(chapter|section|page)$")
    title: str = Field(default="", max_length=5000)  # cut to fit (300) by the server, never refused
    parent_id: str | None = None
    body: str = ""
    emoji: str | None = None
    copy_label: str | None = Field(
        default=None, min_length=1, max_length=40
    )  # the server numbers the copy's title
    client_key: str | None = Field(
        default=None, min_length=8, max_length=80
    )  # a retry is not a 2nd copy


class NodePatch(BaseModel):
    title: str | None = Field(default=None, max_length=300)
    emoji: str | None = None
    body: str | None = None
    tags: list[str] | None = None
    rating: int | None = Field(default=None, ge=1, le=5)
    base_rev: int | None = None  # the revision this edit was based on; stale -> 409
    keep_stored: bool = False  # written over unseen text: that text goes into history first


class MoveIn(BaseModel):
    parent_id: str | None = None
    position: float | None = None


class UseIn(BaseModel):
    values: dict[str, str] = {}
    body: str | None = None


class ImproveIn(BaseModel):
    style: str = "clearer"
    body: str | None = None


class VersionOut(BaseModel):
    version: int
    body: str
    source: VersionSource
    model: str | None
    prompt_template: str | None
    note: str
    created_at: datetime


def book_out(b: Book) -> BookOut:
    return BookOut(id=b.id, title=b.title, emoji=b.emoji, description=b.description)


def node_out(n: BookNode) -> NodeOut:
    return NodeOut(
        id=n.id,
        book_id=n.book_id,
        parent_id=n.parent_id,
        kind=n.kind,
        title=n.title,
        emoji=n.emoji,
        position=n.position,
        updated_at=n.updated_at,
        use_count=n.use_count,
        variables=n.variables,
    )


def page_out(n: BookNode) -> PageOut:
    return PageOut(
        **node_out(n).model_dump(),
        body=n.body,
        tags=n.tags,
        version=n.version,
        last_used_at=n.last_used_at,
        rating=n.rating,
        created_at=n.created_at,
        rev=n.rev,
    )


def version_out(v: PromptVersion) -> VersionOut:
    return VersionOut(
        version=v.version,
        body=v.body,
        source=v.source,
        model=v.model,
        prompt_template=v.prompt_template,
        note=v.note,
        created_at=v.created_at,
    )


@router.get("/api/books", response_model=list[BookOut])
def list_books(c: ContainerDep) -> list[BookOut]:
    return [book_out(b) for b in c.book.books()]


@router.post("/api/books", response_model=BookOut, status_code=status.HTTP_201_CREATED)
def create_book(body: BookIn, c: ContainerDep) -> BookOut:
    return book_out(c.book.create_book(body.title, body.emoji, body.description))


@router.patch("/api/books/{book_id}", response_model=BookOut)
def update_book(book_id: str, body: BookPatch, c: ContainerDep) -> BookOut:
    return book_out(c.book.update_book(book_id, body.model_dump(exclude_unset=True)))


@router.delete("/api/books/{book_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_book(book_id: str, c: ContainerDep) -> Response:
    c.book.delete_book(book_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/api/books/{book_id}/tree", response_model=TreeOut)
def tree(book_id: str, c: ContainerDep) -> TreeOut:
    b, nodes = c.book.tree(book_id)
    return TreeOut(book=book_out(b), nodes=[node_out(n) for n in nodes])


@router.post("/api/book-nodes", response_model=PageOut, status_code=status.HTTP_201_CREATED)
def create_node(body: NodeIn, c: ContainerDep) -> PageOut:
    n = c.book.create_node(
        body.book_id,
        NodeKind(body.kind),
        body.title,
        body.parent_id,
        body.body,
        body.emoji,
        copy_label=body.copy_label,
        client_key=body.client_key,
    )
    return page_out(n)


@router.get("/api/book-nodes/{node_id}", response_model=PageOut)
def get_node(node_id: str, c: ContainerDep) -> PageOut:
    return page_out(c.book.node(node_id))


@router.get("/api/book-nodes/{node_id}/state")
def node_state(node_id: str, c: ContainerDep) -> dict[str, str]:
    """Is the page there, in the trash (itself or inside a deleted chapter), or gone? Always 200: a
    quiet check for a page another tab may have deleted (no 404 in the console)."""
    return c.book.where_is(node_id)


@router.patch("/api/book-nodes/{node_id}", response_model=PageOut)
def update_node(node_id: str, body: NodePatch, c: ContainerDep) -> PageOut:
    changes = body.model_dump(exclude_unset=True)
    base_rev = changes.pop("base_rev", None)
    keep = bool(changes.pop("keep_stored", False))
    return page_out(c.book.update_node(node_id, changes, base_rev=base_rev, keep_stored=keep))


@router.post("/api/book-nodes/{node_id}/move", response_model=PageOut)
def move_node(node_id: str, body: MoveIn, c: ContainerDep) -> PageOut:
    return page_out(c.book.move(node_id, body.parent_id, body.position))


@router.delete("/api/book-nodes/{node_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_node(node_id: str, c: ContainerDep) -> Response:
    c.book.delete_node(node_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/api/book-trash")
def deleted_nodes(
    c: ContainerDep,
    book_id: str | None = Query(default=None),
    orphaned: bool = Query(default=False, description="entries whose book was deleted"),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    ids: str | None = Query(default=None, description="only these entries (comma-separated)"),
) -> dict[str, Any]:
    """One book's deleted pages, sections and chapters (restorable until you empty the trash),
    or with ``orphaned`` those of books that no longer exist; one page at a time."""
    snapshot = c.clock.now().isoformat()
    if ids is not None:
        wanted = [i for i in ids.split(",") if i][:200]
        return {"items": c.book.trashed(ids=wanted), "total": len(wanted), "snapshot": snapshot}
    if (book_id is None) == (not orphaned):
        raise ValidationError("pass book_id, or orphaned=true")
    return {
        "items": c.book.trashed(book_id, orphaned=orphaned, limit=limit, offset=offset),
        "total": c.book.trash_count(book_id, orphaned=orphaned),
        "snapshot": snapshot,
    }


@router.delete("/api/book-trash")
def empty_book_trash(
    c: ContainerDep,
    until: str = Query(description="the list's ``snapshot``: nothing deleted later is removed"),
    expect: int = Query(description="the list's ``total``"),
    book_id: str | None = Query(default=None),
    orphaned: bool = Query(default=False),
) -> dict[str, int]:
    """Delete the pages the list of ONE book (or of deleted books, ``orphaned``) showed for good.
    409, and nothing is removed, when that trash no longer holds exactly ``expect`` entries
    deleted at or before ``until``; ``skipped`` counts entries deleted after the list was made."""
    return c.book.empty_trash(book_id, orphaned=orphaned, until=until, expect=expect)


@router.post("/api/book-trash/{node_id}/restore", response_model=PageOut)
def restore_deleted_node(node_id: str, c: ContainerDep) -> PageOut:
    return page_out(c.book.restore_deleted(node_id))


@router.delete("/api/book-trash/{node_id}", status_code=status.HTTP_204_NO_CONTENT)
def purge_deleted_node(
    node_id: str, c: ContainerDep, deleted_at: str | None = Query(default=None)
) -> Response:
    c.book.purge_deleted(node_id, deleted_at)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/api/book-nodes/{node_id}/versions", response_model=list[VersionOut])
def versions(node_id: str, c: ContainerDep) -> list[VersionOut]:
    return [version_out(v) for v in c.book.versions(node_id)]


@router.post("/api/book-nodes/{node_id}/snapshot", response_model=VersionOut)
def snapshot(
    node_id: str, c: ContainerDep, note: str = Query(default="", max_length=80)
) -> VersionOut:
    """Keep the page as it is now as a version (``note``: why, shown in History)."""
    return version_out(c.book.snapshot(node_id, note=note))


@router.post("/api/book-nodes/{node_id}/versions/{version}/restore", response_model=PageOut)
def restore(node_id: str, version: int, c: ContainerDep) -> PageOut:
    return page_out(c.book.restore(node_id, version))


@router.post("/api/book-nodes/{node_id}/use")
def use(node_id: str, body: UseIn, c: ContainerDep) -> dict[str, str]:
    return {"text": c.book.use(node_id, body.values, body.body)}


@router.post("/api/book-nodes/{node_id}/improve")
def improve(node_id: str, body: ImproveIn, c: ContainerDep) -> dict[str, object]:
    r = c.book.improve(node_id, body.style, body.body)
    return r.__dict__


@router.post("/api/book-nodes/{node_id}/improve/stream")
def improve_stream(node_id: str, body: ImproveIn, c: ContainerDep) -> StreamingResponse:
    """Newline-delimited JSON: ``delta`` events while the model writes, then ``done``."""
    events = c.book.improve_stream(node_id, body.style, body.body)  # validates before streaming

    def lines() -> Iterator[bytes]:
        for e in events:
            yield (json.dumps(e) + "\n").encode()

    return StreamingResponse(
        lines(), media_type="application/x-ndjson", headers={"Cache-Control": "no-store"}
    )


class ExplainIn(BaseModel):
    original: str = Field(min_length=1, max_length=40_000)
    improved: str = Field(min_length=1, max_length=40_000)


@router.post("/api/book/explain-changes")
def explain_changes(body: ExplainIn, c: ContainerDep) -> dict[str, object]:
    notes, model = c.book.explain(body.original, body.improved)
    return {"notes": notes, "model": model}


@router.post("/api/book-nodes/{node_id}/versions/{version}/accept", response_model=PageOut)
def accept(node_id: str, version: int, c: ContainerDep) -> PageOut:
    return page_out(c.book.accept(node_id, version))
