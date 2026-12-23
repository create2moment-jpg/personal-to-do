"""The search box's answer: matches, words spelled like them, and what was not looked at."""

from __future__ import annotations

from dataclasses import dataclass, field

from ppos.application.documents import MARKS, DocumentHit, document_hits
from ppos.application.ports import SearchGaps, SearchHit, UnitOfWork, UnitOfWorkFactory
from ppos.domain.search_query import SearchQuery, parse

ITEMS = ("task", "note", "board", "page")
KINDS = (*ITEMS, "chunk")  # everything in the index; a chunk is a passage of a document
DOCUMENTS = 6
FEW = 3  # fewer matches than this, and words spelled a bit differently are looked for too
KEPT = 3  # places kept for a kind the best matches left out, so many of one cannot crowd it out


@dataclass
class Found:
    hits: list[SearchHit] = field(default_factory=list)
    documents: list[DocumentHit] = field(default_factory=list)
    similar: list[SearchHit] = field(default_factory=list)
    similar_documents: list[DocumentHit] = field(default_factory=list)
    notices: list[str] = field(default_factory=list)


def kept_places(
    uow: UnitOfWork, query: str, hits: list[SearchHit], kinds: tuple[str, ...]
) -> list[SearchHit]:
    """The best few of every kind in ``kinds`` that ``hits`` has none of."""
    have = {h.entity_type.value for h in hits}
    return [
        h
        for kind in kinds
        if kind not in have
        for h in uow.search.search(query, KEPT, entity_types=(kind,))
    ]


def find_in(
    uow_factory: UnitOfWorkFactory, query: str, limit: int = 20, only: str | None = None
) -> Found:
    """``only``: one kind of item (the notes filter asks for notes), and no document passages."""
    items = (only,) if only else ITEMS
    out = Found()
    q = parse(query)
    if not q.narrows:
        return out
    with uow_factory.read() as uow:
        # one more than is shown, to know whether something was cut off
        hits = uow.search.search(query, limit + 1, entity_types=items)
        cut = len(hits) > limit
        out.hits = hits[:limit]
        if not only and cut:
            out.hits += kept_places(uow, query, out.hits, ITEMS)
        chunks = []
        if not only:
            chunks = uow.search.search(query, DOCUMENTS + 1, entity_types=("chunk",), marks=MARKS)
        out.documents = document_hits(uow, chunks[:DOCUMENTS])
        if len(out.hits) + len(out.documents) < FEW:
            seen = {h.entity_id for h in (*out.hits, *chunks)}
            alike = uow.search.similar(query, 8, entity_types=items)
            out.similar = [h for h in alike if h.entity_id not in seen]
            if not only:
                alike = uow.search.similar(query, DOCUMENTS, entity_types=("chunk",), marks=MARKS)
                out.similar_documents = document_hits(
                    uow, [h for h in alike if h.entity_id not in seen]
                )
        out.notices = notices(q, uow.search.gaps(), cut, len(chunks) > DOCUMENTS)
        if only:  # a list shows all its matches, and documents are not in it
            out.notices = [n for n in out.notices if n.startswith("Locked")]
    return out


def notices(q: SearchQuery, gaps: SearchGaps, cut: bool, more_documents: bool) -> list[str]:
    """Why the answer may be incomplete. Locked items are never named or counted."""
    out: list[str] = []
    if cut:
        out.append("There are more matches than are shown: add a word to narrow them.")
    if more_documents:
        out.append(f"Only the {DOCUMENTS} best document passages are shown.")
    if q.cut:
        out.append("Only the first 12 words were used.")
    places = {f.value for f in q.filters if f.op == "in" and not f.minus}
    tagged = any(f.op == "tag" and not f.minus for f in q.filters)
    if not tagged and (not places or places & {"doc", "docs", "document", "documents"}):
        if gaps.reading:
            out.append("Some documents are still being read: their text is not searched yet.")
        if gaps.unreadable:
            out.append("Some documents have no readable text, so it is not searched.")
    if gaps.locked:
        out.append(
            "Locked notes and boards are left out of searches with tag:, person: or in:."
            if q.filters
            else "Locked notes and boards are searched by their title only."
        )
    return out
