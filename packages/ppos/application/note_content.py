"""Moving (or copying) a part of one note into another one (B-098).

Both notes change in one transaction, or none does: the revisions the caller saw must still be the
stored ones, and a check refuses anything that would lose a word. Each note keeps the text it had
as a version. Undo restores exactly those texts, unless one of the two notes was changed since.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Any

from ppos.application.notes import NoteService, came_from
from ppos.application.ports import NoteQuery, UnitOfWork, UnitOfWorkFactory
from ppos.domain.note_content import Part, insert, lost_words, parts
from ppos.domain.note_homes import NoteHome
from ppos.domain.notes import EntityType, Note
from ppos.domain.wikilinks import heading_key, headings, linkable, move_heading_links, title_key
from ppos.shared.clock import Clock
from ppos.shared.errors import ConflictError, GoneError, NotFoundError, ValidationError

CHANGED = "one of the two notes was changed meanwhile, so nothing was done: try again"


@dataclass
class ContentMove:
    source_id: str
    source_rev: int
    piece: str  # the Markdown of the blocks
    left: str | None = None  # the source's whole text without them; none: a copy
    link: str = ""  # the text put where the blocks were, as it is in ``left``
    target_id: str | None = None  # none: a new note
    target_rev: int | None = None
    title: str = ""  # of the new note
    under: int | None = None  # the number of a heading of the target; none: at the end
    allow_locked: bool = False  # yes, the text of a locked note may go into an open one
    key: str = ""  # of this request: sent again after a lost answer, it is not done twice


@dataclass(frozen=True)
class Step:
    """A note that was changed: it had the text of ``version`` before, and has ``rev`` now."""

    id: str
    rev: int
    version: int


@dataclass
class ContentUndo:
    source: Step | None = None  # none: a copy, the source was not touched
    target: Step | None = None
    created: str | None = None  # a new note, ...
    created_rev: int = 0
    links: list[Step] = field(default_factory=list)  # notes whose links follow a heading
    key: str = ""  # of the move: an Undo sent again after a lost answer is not refused


@dataclass
class ContentMoved:
    source: Note
    target: Note
    undo: ContentUndo
    links_updated: int = 0  # other notes whose links to a moved heading point here now
    links_kept: int = 0  # notes whose links to it could not follow
    links_locked: int = 0  # locked notes: they may link to it, nobody can look


@dataclass
class ContentAdded:
    target: Note
    undo: ContentUndo


@dataclass
class _Texts:
    piece: str
    left: str | None
    target: str


@dataclass
class _Links:
    steps: list[Step] = field(default_factory=list)
    kept: int = 0
    locked: int = 0


@dataclass
class Outline:
    id: str
    title: str
    rev: int
    locked: bool
    sealed: bool  # the lock is closed: nothing can go in
    headings: list[Part]


class NoteContentService:
    def __init__(self, uow_factory: UnitOfWorkFactory, clock: Clock, notes: NoteService) -> None:
        self._uow = uow_factory
        self._clock = clock
        self._notes = notes

    def outline(self, note_id: str) -> Outline:
        """What is needed to choose a place in a note."""
        n = self._notes.get(note_id)
        return Outline(n.id, n.title, n.rev, n.locked, n.sealed, parts(n.body))

    def move(self, m: ContentMove) -> ContentMoved:
        if not m.piece.strip():
            raise ValidationError("there is nothing to move")
        if m.target_id == m.source_id:
            raise ValidationError("this is the note itself: drag the block to move it here")
        action = "copy_text" if m.left is None else "move_text"
        with self._uow() as uow:
            was = m.key and uow.audit.request_details("note", m.source_id, action, m.key)
            if was:
                return self._again(m, was)
            source = self._at(uow, m.source_id, m.source_rev)
            if m.left is not None:
                lost = lost_words(source.body, m.left, m.piece, added=m.link)
                if lost:
                    # an error can end up in a log: it never repeats what a locked note says
                    which = "" if source.locked else f" ({', '.join(lost[:5])})"
                    raise ValidationError(
                        f"nothing was moved: some words would be missing afterwards{which}"
                    )
            undo = ContentUndo(key=m.key)
            target = None
            if m.target_id is not None:
                target = self._at(uow, m.target_id, m.target_rev)
                if source.locked and not target.locked and not m.allow_locked:
                    raise ValidationError(
                        "this note is locked and the other one is not."
                        " Confirm that its text may be copied (allow_locked)"
                    )
            texts = _Texts(m.piece, m.left, target.body if target else "")
            links = _Links()
            if m.left is not None:
                self._follow(uow, source, target, target.title if target else m.title, texts, links)
            undo.links = links.steps
            if target is None:
                target = self._new(uow, source, m.title, texts.piece)
                came_from(uow, source.id, target.id)
                undo.created, undo.created_rev = target.id, target.rev
            else:
                why = "copied text here" if texts.left is None else "moved text here"
                body = insert(texts.target, texts.piece, m.under)
                version = self._notes.rewrite_in(uow, target, body, why)
                undo.target = Step(target.id, target.rev, version)
            if texts.left is not None:
                version = self._notes.rewrite_in(uow, source, texts.left, "moved text away")
                undo.source = Step(source.id, source.rev, version)
            out = ContentMoved(source, target, undo, len(links.steps), links.kept, links.locked)
            uow.audit.record(
                "note", source.id, action,
                details={
                    "to": target.id, "links": out.links_updated, "links_kept": out.links_kept,
                    "links_locked": out.links_locked, "request": m.key, "undo": asdict(undo),
                },
            )  # fmt: skip
            uow.commit()
            return out

    def add(self, target_id: str, target_rev: int, piece: str, key: str = "") -> ContentAdded:
        """Text from outside any note (the Scratchpad) goes at the end of one, with the same
        check of the revision, a version of what was there, and the same Undo as a move."""
        if not piece.strip():
            raise ValidationError("there is nothing to add")
        with self._uow() as uow:
            was = key and uow.audit.request_details("note", target_id, "add_text", key)
            if was:
                undo = ContentUndo(target=Step(**was["undo"]["target"]), key=key)
                try:
                    return ContentAdded(self._notes.get(target_id), undo)
                except NotFoundError as e:
                    raise GoneError("The note was deleted since the text was added.") from e
            target = self._at(uow, target_id, target_rev)
            body = insert(target.body, piece)
            version = self._notes.rewrite_in(uow, target, body, "added text here")
            out = ContentAdded(
                target, ContentUndo(target=Step(target.id, target.rev, version), key=key)
            )
            uow.audit.record(
                "note", target.id, "add_text", details={"request": key, "undo": asdict(out.undo)}
            )
            uow.commit()
            return out

    def undo(self, u: ContentUndo) -> int:
        """Both notes as they were; nothing happens when one was changed since. Returns how many
        other notes keep a link that points to the new place, because they were changed since."""
        first = u.source or u.target
        entity = first.id if first else u.created or ""
        with self._uow() as uow:
            was = u.key and uow.audit.request_details("note", entity, "undo_move_text", u.key)
            if was:
                return int(was["links_kept"])
            try:
                back = [(self._at(uow, s.id, s.rev), s.version) for s in (u.source, u.target) if s]
                if u.created:
                    self._at(uow, u.created, u.created_rev)
            except (NotFoundError, ConflictError) as e:
                raise ConflictError(
                    "one of the two notes was changed since, so nothing was undone."
                    " The earlier texts are in their History"
                ) from e
            for note, version in back:
                self._notes.rewrite_in(
                    uow, note, self._notes.version_in(uow, note, version), "move undone"
                )
            if u.created:  # to the trash, like every note that goes
                uow.notes.trash(u.created, self._clock.now())
                uow.links.delete_for_entity(EntityType.NOTE, u.created)
            kept = 0
            for s in u.links:
                other = uow.notes.get(s.id)
                if other is None or other.locked or other.rev != s.rev:
                    kept += other is not None
                    continue
                text = self._notes.version_in(uow, other, s.version)
                self._notes.rewrite_in(uow, other, text, "move undone")
            uow.audit.record(
                "note", entity, "undo_move_text", details={"links_kept": kept, "request": u.key}
            )
            uow.commit()
            return kept

    # ---------------------------------------------------------------- helpers
    def _again(self, m: ContentMove, was: dict[str, Any]) -> ContentMoved:
        """The answer to a request that was done already (its first answer was lost)."""
        u = was["undo"]
        source, target = (Step(**u[k]) if u[k] else None for k in ("source", "target"))
        undo = ContentUndo(
            source, target, u["created"], u["created_rev"], [Step(**s) for s in u["links"]], m.key
        )
        try:
            new_target = self._notes.get(was["to"])
        except NotFoundError as e:
            here = "still here" if m.left is None else "in this note's History"
            raise GoneError(
                f"The text is in that deleted note, in the trash, and it is {here}."
            ) from e
        try:
            new_source = self._notes.get(m.source_id)
        except NotFoundError as e:
            raise GoneError("The text is in the other note.") from e
        return ContentMoved(
            new_source, new_target, undo,
            was["links"], was["links_kept"], was["links_locked"],
        )  # fmt: skip

    def _at(self, uow: UnitOfWork, note_id: str, rev: int | None) -> Note:
        """The note with its text, if it is still the one the caller saw."""
        note = self._notes.readable(uow, note_id)
        if note.rev != rev:
            raise ConflictError(CHANGED)
        return note

    def _new(self, uow: UnitOfWork, source: Note, title: str, body: str) -> Note:
        """A new note beside the source; from a locked note it is locked from the start."""
        title = " ".join(title.split())
        if not title:
            raise ValidationError("the new note needs a title")
        if any(title_key(t) == title_key(title) for _i, t, _k, _u in uow.notes.titles()):
            raise ConflictError(f"there is a note “{title}” already")
        archived = source.home == NoteHome.ARCHIVE.value
        return self._notes.create_in(
            uow, title, insert("", body), locked=source.locked, private=source.locked,
            home=NoteHome.INBOX if archived else NoteHome(source.home),
            project_id=None if archived else source.project_id,
            area_id=None if archived else source.area_id,
        )  # fmt: skip

    def _follow(
        self,
        uow: UnitOfWork,
        source: Note,
        target: Note | None,
        title: str,
        texts: _Texts,
        links: _Links,
    ) -> None:
        """Links to a heading that moved point to its new place: in other notes (a version of each
        is kept), in the piece, in what stays and in the target."""
        stay = {heading_key(t) for _lv, t in headings(texts.left or "")}
        moved = {heading_key(t) for _lv, t in headings(texts.piece)} - stay - {""}
        if not moved:
            return
        two = {source.id, target.id if target else ""}
        every = uow.notes.find(NoteQuery(limit=100_000))
        links.locked = sum(1 for n in every if n.locked and n.id not in two)
        # a link follows only when it means this note for sure, and will mean the other one
        there = {heading_key(t) for _lv, t in headings(texts.target)}
        named = [title_key(t) for _i, t, _k, _u in uow.notes.titles()]
        clear = (
            named.count(title_key(source.title)) == 1
            and named.count(title_key(title)) == (1 if target else 0)
            and linkable(title)
        )
        follow = moved - there if clear else set()

        def point(body: str, only: set[str]) -> tuple[str, int]:
            return move_heading_links(body, source.title, only, " ".join(title.split()))

        for other_id in uow.notes.sources_linking(title_key(source.title)):
            other = uow.notes.get(other_id) if other_id not in two else None
            if other is None or other.locked:
                continue
            left_alone = point(other.body, moved - follow)[1]
            body, n = point(other.body, follow)
            if n:
                version = self._notes.rewrite_in(uow, other, body, "link to a moved heading")
                links.steps.append(Step(other.id, other.rev, version))
            links.kept += bool(left_alone)
        texts.piece = point(texts.piece, follow)[0]
        texts.left = point(texts.left or "", follow)[0]
        texts.target = point(texts.target, follow)[0]
