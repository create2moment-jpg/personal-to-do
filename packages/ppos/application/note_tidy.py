"""Weekly tidy of the Inbox: a suggested home and tags for each note, approved by the owner.

This service only suggests. Moving and tagging go through the note services when the owner says
so. The text of a locked note is never read here, and never given to the model.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass

from ppos.application.ask_veil import veil_now
from ppos.application.note_homes import _names
from ppos.application.ports import NoteQuery, UnitOfWork, UnitOfWorkFactory
from ppos.domain import hidden
from ppos.domain.note_homes import AreaTree, NoteHome, Placement
from ppos.domain.note_tidy import Place, Suggestion, Tidier, TidyNote, read_answer
from ppos.domain.notes import Note
from ppos.domain.text_format import words_only
from ppos.domain.wikilinks import parse_links, title_key
from ppos.shared.errors import NotFoundError, ValidationError

SEPARATOR = " › "
MOST = 100  # notes offered in one sitting
SNIPPET = 400


@dataclass(frozen=True)
class TidyItem:
    id: str
    title: str
    snippet: str
    locked: bool
    tags: list[str]
    suggestion: Suggestion


@dataclass(frozen=True)
class TidyQueue:
    items: list[TidyItem]
    total: int  # notes in the Inbox
    model: bool  # the local model can be asked too


class NoteTidyService:
    def __init__(
        self,
        uow_factory: UnitOfWorkFactory,
        model_on: Callable[[], bool],
        ask: Callable[[dict[str, str]], str],
    ) -> None:
        self._uow = uow_factory
        self._model_on = model_on
        self._ask = ask

    def queue(self) -> TidyQueue:
        with self._uow.read() as uow:
            notes, tidier = _read(uow)
        inbox = sorted(
            (n for n in notes if n.home == NoteHome.INBOX.value),
            key=lambda n: (n.created_at, n.id),
        )
        items = [
            TidyItem(
                n.id,
                n.title,
                "" if n.locked else " ".join(words_only(n.body).split())[:SNIPPET],
                n.locked,
                list(n.tags),
                _for(tidier, n),
            )
            for n in inbox[:MOST]
        ]
        return TidyQueue(items, len(inbox), self._model_on())

    def ask_model(self, note_id: str) -> Suggestion:
        """What the local model would do with this note. Never for a locked note."""
        if not self._model_on():
            raise ValidationError("the local model is off")
        with self._uow.read() as uow:
            notes, tidier = _read(uow)
        note = next((n for n in notes if n.id == note_id), None)
        if note is None:
            raise NotFoundError("note", note_id)
        if note.locked:
            raise ValidationError("a locked note is not given to the model")
        places = sorted(tidier.places.values(), key=lambda p: p.label)[:80]
        veil = veil_now(self._uow)  # locked names do not go along
        listed = "\n".join(f"{i}. {veil.scrub(p.label)}" for i, p in enumerate(places, 1))
        in_use = ", ".join(t for t, _ in tidier.tags.most_common(60))
        answer = self._ask(
            {
                "places": listed or "(none)",
                "tags": veil.scrub(in_use) or "(none)",
                "note": veil.scrub(f"{note.title}\n\n{words_only(note.body)}")[:3000],
            }
        )
        answer = veil.read(answer)
        place, tags = read_answer(answer, places)
        # a tag with a stand-in in it is no tag (the reader drops it): say that one was
        gone = sum(
            hidden.holds(part)
            for line in answer.splitlines()
            if line.strip().lower().startswith("tags")
            for part in line.split(",")
        )
        why = ("your local model’s guess",) if place else ()
        return Suggestion(
            place.where if place else None,
            place.label if place else "",
            why + ((hidden.left_out(gone, "tag"),) if gone else ()),
            tuple(t for t in tags if t not in note.tags),
        )


def _for(tidier: Tidier, n: Note) -> Suggestion:
    s = tidier.suggest(tidier.notes[n.id])
    # tags of a locked note cannot be changed without its password: none are offered
    return Suggestion(s.where, s.label, s.why, () if n.locked else s.tags)


def _read(uow: UnitOfWork) -> tuple[list[Note], Tidier]:
    # pages of reviews and dialogues are not offered for filing, nor read to file others
    pages = uow.dialogues.pages()
    notes = [n for n in uow.notes.find(NoteQuery(limit=100_000)) if n.id not in pages]
    by_title: dict[str, str] = {title_key(n.title): n.id for n in notes}
    links: dict[str, set[str]] = {n.id: set() for n in notes}
    for n in notes:
        if n.locked:
            continue
        for link in parse_links(n.body):
            other = by_title.get(title_key(link.target))
            if other and other != n.id:
                links[n.id].add(other)
                links[other].add(n.id)
    tree = AreaTree(uow.note_homes.areas())
    names = _names(uow)
    places = [
        Place(
            Placement(NoteHome.PROJECT, p.id),
            p.name,
            f"{names[NoteHome.PROJECT]}{SEPARATOR}{p.name}",
        )
        for p in uow.projects.find()
    ] + [
        Place(
            Placement(NoteHome.AREA, area_id=a.id),
            a.name,
            SEPARATOR.join([names[NoteHome.AREA], *tree.path(a.id)]),
        )
        for a in tree.by_id.values()
    ]
    described = [
        TidyNote(
            n.id,
            n.title,
            "" if n.locked else words_only(n.body),
            tuple(n.tags),
            _where(n),
            frozenset(links[n.id]),
        )
        for n in notes
    ]
    return notes, Tidier(described, places)


def _where(n: Note) -> Placement:
    home = NoteHome(n.home)
    if home == NoteHome.PROJECT and n.project_id:
        return Placement(home, n.project_id)
    if home == NoteHome.AREA and n.area_id:
        return Placement(home, area_id=n.area_id)
    return Placement(home if home in (NoteHome.LIBRARY, NoteHome.ARCHIVE) else NoteHome.INBOX)
