"""Where notes live: moving them, the area folders, the names of the homes, and saved views.

Moving changes only the home of a note: no new version, revision or "last changed" date, so text
being typed in an open editor still saves, and a locked note moves without its password. Every
change that touches other notes returns what was there before, so the app can offer Undo.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable
from dataclasses import dataclass, field, replace
from datetime import date, datetime, time, timedelta, tzinfo
from typing import Any

from ppos.application.notes import require_place
from ppos.application.ports import NoteQuery, UnitOfWork, UnitOfWorkFactory
from ppos.domain.note_homes import (
    HOME_NAMES,
    AreaTree,
    HomeCounts,
    NoteArea,
    NoteFilter,
    NoteHome,
    NoteView,
    Placement,
    clean_name,
)
from ppos.domain.projects import Project
from ppos.shared.clock import Clock, new_id
from ppos.shared.errors import NotFoundError, ValidationError

SEPARATOR = " › "


@dataclass
class HomesOverview:
    """Everything the left column of the notes page shows."""

    names: dict[NoteHome, str]
    counts: HomeCounts
    projects: list[Project]  # active ones, and archived ones that still hold notes
    areas: list[NoteArea]
    views: list[NoteView]


@dataclass
class Moved:
    """What a move did. ``before``: each moved note's old home; sending it back undoes the move."""

    before: dict[str, Placement] = field(default_factory=dict)
    missing: list[str] = field(default_factory=list)  # deleted meanwhile: left where they are
    inbox: list[str] = field(default_factory=list)  # Undo: their old place is gone, so the Inbox


class NoteHomeService:
    def __init__(
        self, uow_factory: UnitOfWorkFactory, clock: Clock, tz: Callable[[], tzinfo]
    ) -> None:
        self._uow = uow_factory
        self._clock = clock
        self._tz = tz

    # ---------------------------------------------------------------- reading
    def overview(self) -> HomesOverview:
        with self._uow.read() as uow:
            counts = uow.note_homes.counts()
            projects = [
                p
                for p in uow.projects.find(include_archived=True)
                if p.status.value != "archived" or counts.by_project.get(p.id)
            ]
            return HomesOverview(
                _names(uow), counts, projects, uow.note_homes.areas(), uow.note_homes.views()
            )

    def labels(self, note_ids: list[str]) -> dict[str, str]:
        """Each note's home in words ("Folders › Career › Feedback"), for search results."""
        if not note_ids:
            return {}
        with self._uow.read() as uow:
            return self.labels_in(uow, note_ids)

    def labels_in(self, uow: UnitOfWork, note_ids: list[str]) -> dict[str, str]:
        """``labels`` inside a unit of work that is already open."""
        if not note_ids:
            return {}
        describe = Describer(uow)
        return {i: describe(p) for i, p in uow.note_homes.placements(note_ids).items()}

    def query(self, f: NoteFilter, **more: Any) -> NoteQuery:
        """A view's filter as a list query: its days become times on the workspace's clock."""
        first, last = f.days(self._clock.today())
        person: str | None = None
        if f.person_id:
            with self._uow.read() as uow:
                found = uow.people.get(f.person_id)
                if found is None:
                    raise NotFoundError("person", f.person_id)
                person = found.name
        return NoteQuery(
            kind=f.kind,
            project_id=f.project_id,
            home=f.home,
            area_id=f.area_id,
            tags=f.tags,
            starred=f.starred,
            person_name=person,
            text=f.text,
            time_field=f.date_field,
            time_from=self._midnight(first) if first else None,
            time_before=self._midnight(last + timedelta(days=1)) if last else None,
            **more,
        )

    def _midnight(self, day: date) -> datetime:
        return datetime.combine(day, time(), tzinfo=self._tz())

    # ---------------------------------------------------------------- moving
    def move(self, items: Iterable[tuple[str, Placement]], *, exact: bool = False) -> Moved:
        """Give notes a new home, all or none. A note moved to the Archive keeps the project or
        area it came from, unless ``exact`` (an Undo) says what it was. An Undo brings back all it
        can: a note whose old place is gone meanwhile goes to the Inbox."""
        wanted = dict(items)
        out = Moved()
        with self._uow() as uow:
            if exact:
                wanted, out.inbox = still_there(uow, wanted)
            for where in set(wanted.values()):
                require_place(uow, where)
            now = uow.note_homes.placements(list(wanted))
            for note_id, where in wanted.items():
                old = now.get(note_id)
                if old is None:
                    out.missing.append(note_id)
                    if note_id in out.inbox:
                        out.inbox.remove(note_id)
                    continue
                if where.home == NoteHome.ARCHIVE and not exact:
                    where = replace(where, project_id=old.project_id, area_id=old.area_id)
                if where == old:
                    continue
                uow.note_homes.place(note_id, where)
                out.before[note_id] = old
            if out.before:
                homes = sorted({w.home.value for w in wanted.values()})
                uow.audit.record(
                    "note", next(iter(out.before)), "move",
                    details={"to": homes, "notes": len(out.before)},
                )  # fmt: skip
            uow.commit()
        return out

    def archive_project_notes(self, project_id: str) -> Moved:
        """Archive the notes that live in a project (offered when the project is archived)."""
        with self._uow.read() as uow:
            if uow.projects.get(project_id) is None:
                raise NotFoundError("project", project_id)
            there = uow.note_homes.notes_in(project_id=project_id)
        to = Placement(NoteHome.ARCHIVE)
        return self.move((i, to) for i, p in there.items() if p.home == NoteHome.PROJECT)

    def opened(self, note_id: str) -> None:
        """The person opened this note (for "Not opened in 6 months")."""
        with self._uow() as uow:
            if not uow.note_homes.mark_opened(note_id, self._clock.now()):
                raise NotFoundError("note", note_id)
            uow.commit()

    # ---------------------------------------------------------------- names
    def rename_home(self, home: NoteHome, name: str) -> dict[NoteHome, str]:
        """Give a home your own name; an empty name brings the standard one back."""
        with self._uow() as uow:
            new = clean_name(name) if name.strip() else HOME_NAMES[home]
            if any(h != home and n.casefold() == new.casefold() for h, n in _names(uow).items()):
                raise ValidationError(f"“{new}” is already the name of another place")
            uow.note_homes.set_name(home.value, None if new == HOME_NAMES[home] else new)
            uow.commit()
            return _names(uow)

    # ---------------------------------------------------------------- areas
    def add_area(self, name: str, parent_id: str | None = None) -> NoteArea:
        now = self._clock.now()
        with self._uow() as uow:
            areas = uow.note_homes.areas()
            area = NoteArea(
                new_id(),
                name,
                now,
                now,
                parent_id,
                after_last(a for a in areas if a.parent_id == parent_id),
            )
            AreaTree(areas).check_place(area.name, parent_id)
            uow.note_homes.save_area(area)
            uow.audit.record("note_area", area.id, "create", details={"name": area.name})
            uow.commit()
            return area

    def update_area(self, area_id: str, changes: dict[str, Any]) -> NoteArea:
        """Rename an area, put it under another one (``parent_id``) or change its ``position``."""
        with self._uow() as uow:
            areas = uow.note_homes.areas()
            tree = AreaTree(areas)
            area = tree.by_id.get(area_id)
            if area is None:
                raise NotFoundError("area", area_id)
            new = replace(area, **changes, updated_at=self._clock.now())
            tree.check_place(new.name, new.parent_id, moving=area_id)
            if new.parent_id != area.parent_id and "position" not in changes:
                new.position = after_last(a for a in areas if a.parent_id == new.parent_id)
            uow.note_homes.save_area(new)
            uow.commit()
            return new

    def delete_area(self, area_id: str, to: Placement | None) -> tuple[list[NoteArea], Moved]:
        """Remove an area with its sub-folders. Its notes go to ``to``, which must be given when
        there are any. Returns the removed areas and the notes' old homes, for Undo."""
        with self._uow() as uow:
            tree = AreaTree(uow.note_homes.areas())
            if area_id not in tree.by_id:
                raise NotFoundError("area", area_id)
            gone = tree.subtree(area_id)
            there = uow.note_homes.notes_in(area_ids=gone)
            living = [i for i, p in there.items() if p.home == NoteHome.AREA]
            if living and to is None:
                raise ValidationError(f"{len(living)} notes live here: say where they should go")
            if to is not None:
                if to.area_id in gone:
                    raise ValidationError("choose a place outside the folder you are deleting")
                require_place(uow, to)
                for note_id in living:
                    uow.note_homes.place(note_id, to)
            # an archived note only loses the memory of having come from here (Undo restores it)
            uow.note_homes.delete_area(area_id)
            uow.audit.record(
                "note_area", area_id, "delete",
                details={"name": tree.by_id[area_id].name, "notes": len(living)},
            )  # fmt: skip
            uow.commit()
            return [tree.by_id[i] for i in gone], Moved(before=there)

    # ---------------------------------------------------------------- views
    def add_view(self, name: str, f: NoteFilter) -> NoteView:
        now = self._clock.now()
        with self._uow() as uow:
            last = max((v.position for v in uow.note_homes.views()), default=0.0)
            view = NoteView(new_id(), name, f, now, now, last + 1)
            uow.note_homes.save_view(view)
            uow.commit()
            return view

    def update_view(self, view_id: str, changes: dict[str, Any]) -> NoteView:
        with self._uow() as uow:
            view = next((v for v in uow.note_homes.views() if v.id == view_id), None)
            if view is None:
                raise NotFoundError("view", view_id)
            view = replace(view, **changes, updated_at=self._clock.now())
            uow.note_homes.save_view(view)
            uow.commit()
            return view

    def delete_view(self, view_id: str) -> None:
        """Remove a saved view (only the question; the notes are not touched)."""
        with self._uow() as uow:
            if not uow.note_homes.delete_view(view_id):
                raise NotFoundError("view", view_id)
            uow.commit()


class Describer:
    """A note's home in words."""

    def __init__(self, uow: UnitOfWork) -> None:
        self.names = _names(uow)
        self._tree = AreaTree(uow.note_homes.areas())
        self._projects = {p.id: p.name for p in uow.projects.find(include_archived=True)}

    def __call__(self, where: Placement) -> str:
        parts = [self.names[where.home]]
        if where.home == NoteHome.PROJECT and where.project_id in self._projects:
            parts.append(self._projects[where.project_id])
        elif where.home == NoteHome.AREA:
            parts += self._tree.path(where.area_id)
        return SEPARATOR.join(parts)


def _names(uow: UnitOfWork) -> dict[NoteHome, str]:
    own = uow.note_homes.names()
    return {h: own.get(h.value, n) for h, n in HOME_NAMES.items()}


def still_there(
    uow: UnitOfWork, wanted: dict[str, Placement]
) -> tuple[dict[str, Placement], list[str]]:
    """Where an Undo puts each note, and which of them go to the Inbox because their project or
    area is gone. An archived note stays archived; it only forgets where it came from."""
    projects = {p.id for p in uow.projects.find(include_archived=True)}
    areas = {a.id for a in uow.note_homes.areas()}
    out: dict[str, Placement] = {}
    inbox: list[str] = []
    for note_id, w in wanted.items():
        project_id = w.project_id if w.project_id in projects else None
        area_id = w.area_id if w.area_id in areas else None
        lost = (w.home == NoteHome.PROJECT and not project_id) or (
            w.home == NoteHome.AREA and not area_id
        )
        if lost:
            inbox.append(note_id)
        out[note_id] = (
            Placement(NoteHome.INBOX)
            if lost
            else replace(w, project_id=project_id, area_id=area_id)
        )
    return out, inbox


def after_last(siblings: Iterable[NoteArea]) -> float:
    return max((a.position for a in siblings), default=0.0) + 1
