"""Reshaping the folder tree of the notes: moving, merging and converting folders (B-097).

Every step is one transaction and returns what was there before (``Restructured``); sending that
back undoes the step, again in one transaction. Only homes change: never a note's text, date,
version or lock. Nothing is ever dropped with something in it.
"""

from __future__ import annotations

from dataclasses import dataclass, field, replace
from typing import Literal

from ppos.application.note_homes import after_last, still_there
from ppos.application.notes import require_place
from ppos.application.ports import UnitOfWork, UnitOfWorkFactory
from ppos.domain.boards import Board
from ppos.domain.note_homes import (
    MAX_AREA_DEPTH,
    MAX_NAME,
    AreaTree,
    NoteArea,
    NoteHome,
    NoteView,
    Placement,
    clean_name,
    free_name,
)
from ppos.domain.notes import EntityType
from ppos.domain.projects import Project
from ppos.shared.clock import Clock, new_id
from ppos.shared.errors import NotFoundError, ValidationError

SameName = Literal["refuse", "merge", "keep"]


@dataclass
class Restructured:
    """What a step did, as what was there before it: all that ``undo`` needs."""

    name: str = ""  # what the folder or project is called now
    moved: int = 0  # notes with a new home (archived ones only keep their memory up to date)
    before: dict[str, Placement] = field(default_factory=dict)
    areas: list[NoteArea] = field(default_factory=list)  # changed or gone, parents first
    views: list[NoteView] = field(default_factory=list)  # saved views that named a gone folder
    renamed: dict[str, str] = field(default_factory=dict)  # folders that got a new name
    new_areas: list[str] = field(default_factory=list)
    new_project: str | None = None
    boards: dict[str, Placement] = field(default_factory=dict)  # boards: where they were filed


@dataclass
class Undone:
    moved: int
    missing: list[str]  # notes deleted meanwhile
    kept: list[str]  # names of new folders or projects that stay, because they are in use now
    inbox: list[str] = field(default_factory=list)  # their old place is gone: in the Inbox now


class NoteRestructureService:
    def __init__(self, uow_factory: UnitOfWorkFactory, clock: Clock) -> None:
        self._uow = uow_factory
        self._clock = clock
        # folders an Undo gave a number, with both names: they get their own name back when an
        # equal one is gone (forgotten when the app stops; the number then just stays)
        self._numbered: dict[str, tuple[str, str]] = {}

    def move_area(
        self, area_id: str, parent_id: str | None, before: str | None = None,
        same_name: SameName = "refuse",
    ) -> Restructured:  # fmt: skip
        """Put a folder with everything in it under ``parent_id`` (None: the top), in front of the
        folder ``before`` (None: last). ``same_name``: what to do when the name is taken there."""
        with self._uow() as uow:
            step = _Step(uow)
            area = step.area(area_id)
            if parent_id is not None:
                step.area(parent_id)
            if parent_id in step.tree().subtree(area_id):
                raise ValidationError("a folder cannot be moved into itself")
            twin = step.twin(area.name, parent_id, {area_id})
            if twin is not None and same_name == "merge":
                step.merge(area_id, twin.id)
                step.out.name = twin.name
            else:
                if twin is not None and same_name == "keep":
                    area = replace(area, name=step.free(area.name, parent_id, {area_id}))
                    step.out.renamed[area_id] = area.name
                step.tree().check_place(area.name, parent_id, moving=area_id)
                if parent_id != area.parent_id or area_id in step.out.renamed:
                    area = replace(area, updated_at=self._clock.now())
                step.put(area, parent_id, before)
                step.out.name = area.name
            return step.finish("note_area", area_id, "move")

    def merge_area(self, area_id: str, into: str) -> Restructured:
        """Notes and sub-folders move into the other folder, sub-folders of the same name are
        merged too, and the empty folder goes."""
        with self._uow() as uow:
            step = _Step(uow)
            step.area(area_id)
            step.out.name = step.area(into).name
            if into in step.tree().subtree(area_id):
                raise ValidationError("a folder cannot be merged into itself")
            step.merge(area_id, into)
            return step.finish("note_area", area_id, "merge")

    def move_all(self, source: Placement, to: Placement, sub_folders: bool = True) -> Restructured:
        """Move every note of a place. With ``sub_folders``, those of a folder come too: as folders
        when the new home is a folder, otherwise their notes only (the folders stay, empty)."""
        with self._uow() as uow:
            require_place(uow, source)
            require_place(uow, to)
            if source == to:
                raise ValidationError("the notes are already there")
            step = _Step(uow)
            ids = [source.area_id] if source.area_id else []
            if source.area_id and sub_folders:
                ids = step.tree().subtree(source.area_id)
                if to.area_id in ids:
                    raise ValidationError("a folder cannot be moved into itself")
                if to.area_id:
                    step.stays = source.area_id
                    step.pour(source.area_id, to.area_id)
                    ids = [source.area_id]
            step.place(uow.note_homes.notes_at(source.home, source.project_id, ids), to)
            entity = source.area_id or source.project_id or source.home.value
            return step.finish("note_home", entity, "move_all")

    def area_to_project(self, area_id: str) -> Restructured:
        """The folder becomes a project with its notes, those of its sub-folders included
        (a project has no sub-folders)."""
        now = self._clock.now()
        with self._uow() as uow:
            step = _Step(uow)
            area = step.area(area_id)
            name, n = area.name, 2
            while uow.projects.find_by_name(name):
                name, n = f"{area.name} {n}", n + 1
            project = Project(new_id(), name, now, now)
            uow.projects.add(project)
            uow.audit.record("project", project.id, "create", details={"name": name})
            step.out.new_project, step.out.name = project.id, name
            for gone in step.tree().subtree(area_id):
                step.gone[gone] = Placement(NoteHome.PROJECT, project_id=project.id)
                del step.areas[gone]
            return step.finish("note_area", area_id, "to_project")

    def project_to_area(self, project_id: str, parent_id: str | None = None) -> Restructured:
        """The notes of a project get a folder of its name. The project itself stays, with its
        tasks; archived notes still remember it."""
        now = self._clock.now()
        with self._uow() as uow:
            project = uow.projects.get(project_id)
            if project is None:
                raise NotFoundError("project", project_id)
            step = _Step(uow)
            name = step.free(clean_name(project.name[:MAX_NAME]), parent_id)
            step.tree().check_place(name, parent_id)
            area = NoteArea(new_id(), name, now, now, parent_id)
            step.put(area, parent_id)
            step.out.name = name
            step.place(
                uow.note_homes.notes_at(NoteHome.PROJECT, project_id, []),
                Placement(NoteHome.AREA, area_id=area.id),
            )
            return step.finish("project", project_id, "to_note_area")

    def undo(self, was: Restructured) -> Undone:
        """Bring back exactly what was. When folders were changed again meanwhile, one that no
        longer fits where it was goes to the top, and what was made and is in use now stays."""
        out = Undone(0, [], [])
        with self._uow() as uow:
            now = {a.id: a for a in uow.note_homes.areas()}
            areas = dict(now)
            for old in was.areas:
                have = now.get(old.id)
                if have is not None and was.renamed.get(old.id) != have.name:
                    old = replace(old, name=have.name)  # renamed by the owner since
                areas[old.id] = old
            for old in was.areas:
                if not _fits(areas, old.id):
                    areas[old.id] = replace(areas[old.id], parent_id=None)
            _save(uow, now, areas)

            before, inbox = still_there(uow, was.before)
            there = uow.note_homes.placements(list(before))
            if was.new_areas or was.new_project:
                for i, here in there.items():
                    # Its old place is gone, and it is not where this step put it either: another
                    # Undo has brought it back already, so it stays there.
                    lost = before[i] != was.before[i]
                    ours = here.area_id in was.new_areas or (
                        was.new_project is not None and here.project_id == was.new_project
                    )
                    archived = NoteHome.ARCHIVE in (here.home, was.before[i].home)
                    if lost and not ours and (here.home == was.before[i].home or not archived):
                        before[i] = here
            out.inbox = [i for i in inbox if i in there and before[i].home == NoteHome.INBOX]
            for note_id, where in before.items():
                if note_id not in there:
                    out.missing.append(note_id)
                elif there[note_id] != where:
                    uow.note_homes.place(note_id, where)
                    out.moved += 1

            _boards_back(uow, was.boards)
            views = {v.id: v for v in uow.note_homes.views()}
            for v in was.views:
                if v.id in views:
                    f = replace(
                        views[v.id].filter, home=v.filter.home,
                        project_id=v.filter.project_id, area_id=v.filter.area_id,
                    )  # fmt: skip
                    uow.note_homes.save_view(replace(views[v.id], filter=f))

            for area_id in was.new_areas:
                if area_id not in areas:
                    continue
                if (
                    any(a.parent_id == area_id for a in areas.values())
                    or uow.note_homes.notes_in(area_ids=[area_id])
                    or any(b.area_id == area_id for b in _filed(uow))
                ):
                    out.kept.append(areas[area_id].name)
                else:
                    uow.note_homes.delete_area(area_id)
            _own_names(uow, self._numbered)
            self._numbered |= _apart(uow, now, was.areas)
            project = uow.projects.get(was.new_project) if was.new_project else None
            if project is not None:
                if (
                    project.updated_at != project.created_at
                    or uow.note_homes.project_used(project.id)
                    or uow.links.for_entity(EntityType.PROJECT, project.id)
                    or any(b.project_id == project.id for b in _filed(uow))
                ):
                    out.kept.append(project.name)
                else:
                    uow.projects.delete(project.id)
                    uow.audit.record(
                        "project", project.id, "delete", details={"name": project.name}
                    )
            uow.audit.record("note_home", "notes", "undo", details={"notes": out.moved})
            uow.commit()
        return out


class _Step:
    """One change of the tree, worked out in memory first and written by ``finish``."""

    def __init__(self, uow: UnitOfWork) -> None:
        self._uow = uow
        self._was = {a.id: a for a in uow.note_homes.areas()}
        self.areas = dict(self._was)
        self.gone: dict[str, Placement] = {}  # a folder that goes: where its notes are then
        self.stays: str | None = None  # emptied, but not removed
        self._leaving: set[str] = set()  # being emptied right now: never a place to put things
        self._placed: dict[str, tuple[Placement, Placement]] = {}  # note: old and new home
        self.out = Restructured()

    def tree(self) -> AreaTree:
        return AreaTree(self.areas.values())

    def area(self, area_id: str) -> NoteArea:
        if area_id not in self.areas:
            raise NotFoundError("area", area_id)
        return self.areas[area_id]

    def children(self, parent_id: str | None) -> list[NoteArea]:
        found = [a for a in self.areas.values() if a.parent_id == parent_id]
        return sorted(found, key=lambda a: (a.position, a.name.casefold(), a.id))

    def twin(self, name: str, parent_id: str | None, but: set[str]) -> NoteArea | None:
        """The folder of that name in ``parent_id``."""
        same = (a for a in self.children(parent_id) if a.name.casefold() == name.casefold())
        return next((a for a in same if a.id not in but), None)

    def free(self, name: str, parent_id: str | None, but: set[str] | None = None) -> str:
        return free_name(
            name, (a.name for a in self.children(parent_id) if a.id not in (but or ()))
        )

    def put(self, area: NoteArea, parent_id: str | None, before: str | None = None) -> None:
        row = [a for a in self.children(parent_id) if a.id != area.id]
        at = next((i for i, a in enumerate(row) if a.id == before), len(row))
        self.areas[area.id] = replace(area, parent_id=parent_id, position=after_last(row))
        if at < len(row):
            row.insert(at, self.areas[area.id])
            for i, a in enumerate(row):
                self.areas[a.id] = replace(a, position=float(i + 1))

    def merge(self, source: str, target: str) -> None:
        self.pour(source, target)
        self.gone[source] = Placement(NoteHome.AREA, area_id=target)
        del self.areas[source]

    def pour(self, source: str, target: str) -> None:
        """Every sub-folder of ``source`` into ``target``; those of the same name are merged."""
        self._leaving.add(source)
        while kids := self.children(source):
            kid = kids[0]
            twin = self.twin(kid.name, target, self._leaving)
            if twin is not None:
                self.merge(kid.id, twin.id)
                continue
            # every folder being emptied goes, except the one that ``move_all`` leaves behind
            name = self.free(kid.name, target, self._leaving - {self.stays})
            if name != kid.name:
                self.out.renamed[kid.id] = name
            self.put(replace(kid, name=name), target)

    def place(self, notes: dict[str, Placement], to: Placement) -> None:
        for note_id, old in notes.items():
            new = to
            if to.home == NoteHome.ARCHIVE:  # it remembers where the note came from
                new = replace(to, project_id=old.project_id, area_id=old.area_id)
            if new != old:
                self._placed[note_id] = (old, new)
                self.out.moved += 1

    def finish(self, entity: str, entity_id: str, action: str) -> Restructured:
        homes, out = self._uow.note_homes, self.out
        if any(len(self.tree().trail(i)) > MAX_AREA_DEPTH for i in self.areas):
            raise ValidationError(
                f"areas can have up to {MAX_AREA_DEPTH - 1} levels of sub-folders"
            )
        if self.gone:
            for note_id, old in homes.notes_in(area_ids=list(self.gone)).items():
                to = self._final(old.area_id or "")
                if old.home == NoteHome.ARCHIVE:
                    to = replace(to, home=NoteHome.ARCHIVE)
                else:
                    out.moved += 1
                self._placed[note_id] = (old, to)
            for view in homes.views():
                if view.filter.area_id not in self.gone:
                    continue
                to = self._final(view.filter.area_id)
                home = to.home if view.filter.home == NoteHome.AREA else view.filter.home
                f = replace(view.filter, home=home, project_id=to.project_id, area_id=to.area_id)
                out.views.append(view)
                homes.save_view(replace(view, filter=f))

        old_tree = AreaTree(self._was.values())
        changed = [a for i, a in self._was.items() if self.areas.get(i) != a]
        out.areas = sorted(changed, key=lambda a: len(old_tree.trail(a.id)))
        out.new_areas = [i for i in self.areas if i not in self._was]
        _save(self._uow, self._was, self.areas)
        for note_id, (old, new) in self._placed.items():
            out.before[note_id] = old
            homes.place(note_id, new)
        for board in _filed(self._uow):  # those filed in a folder that goes follow its notes
            if board.area_id in self.gone:
                to = self._final(board.area_id)
                out.boards[board.id] = Placement(NoteHome.AREA, area_id=board.area_id)
                board.project_id, board.area_id = to.project_id, to.area_id
                self._uow.boards.file(board)
        for area_id in self.gone:  # empty by now
            homes.delete_area(area_id)
        self._uow.audit.record(
            entity, entity_id, action, details={"name": out.name, "notes": out.moved}
        )
        self._uow.commit()
        return out

    def _final(self, area_id: str) -> Placement:
        to = self.gone[area_id]
        while to.area_id in self.gone:
            to = self.gone[to.area_id]
        return to


def _filed(uow: UnitOfWork) -> list[Board]:
    """Every board, those in the trash too: a restored one is still where it belongs."""
    return [b for trashed in (False, True) for b, _ in uow.boards.all(trashed=trashed)]


def _boards_back(uow: UnitOfWork, was: dict[str, Placement]) -> None:
    """Undo: boards go back into their folders, where the folder is there again."""
    areas = {a.id for a in uow.note_homes.areas()}
    for board in _filed(uow):
        old = was.get(board.id)
        if old is not None and old.area_id in areas:
            board.project_id, board.area_id = None, old.area_id
            uow.boards.file(board)


def _save(uow: UnitOfWork, was: dict[str, NoteArea], areas: dict[str, NoteArea]) -> None:
    """Write what differs, parents first."""
    tree = AreaTree(areas.values())
    changed = [a for i, a in areas.items() if was.get(i) != a]
    for a in sorted(changed, key=lambda a: len(tree.trail(a.id))):
        uow.note_homes.save_area(a)


def _own_names(uow: UnitOfWork, numbered: dict[str, tuple[str, str]]) -> None:
    """A folder that has a number from an Undo, and no equal name beside it any more."""
    areas = {a.id: a for a in uow.note_homes.areas()}
    for area_id, (given, own) in list(numbered.items()):
        area = areas.get(area_id)
        if area is None or area.name != given:  # gone, or the owner named it since
            del numbered[area_id]
            continue
        beside = (a.name for a in areas.values() if a.parent_id == area.parent_id)
        if free_name(own, beside) == own:
            areas[area_id] = replace(area, name=own)
            uow.note_homes.save_area(areas[area_id])
            del numbered[area_id]


def _apart(
    uow: UnitOfWork, was: dict[str, NoteArea], back: list[NoteArea]
) -> dict[str, tuple[str, str]]:
    """A folder that came back beside one of the same name, made meanwhile, gets a number.
    Returns those folders: the name given and their own."""
    numbered: dict[str, tuple[str, str]] = {}
    areas = {a.id: a for a in uow.note_homes.areas()}
    for old in back:
        area, had = areas.get(old.id), was.get(old.id)
        if area is None or (had and (had.parent_id, had.name) == (area.parent_id, area.name)):
            continue
        beside = (a.name for a in areas.values() if a.parent_id == area.parent_id and a != area)
        name = free_name(area.name, beside)
        if name != area.name:
            areas[area.id] = replace(area, name=name)
            uow.note_homes.save_area(areas[area.id])
            numbered[area.id] = (name, area.name)
    return numbered


def _fits(areas: dict[str, NoteArea], area_id: str) -> bool:
    """Its parent is there, it is not inside itself, and nothing in it is too deep."""
    parent, seen = areas[area_id].parent_id, {area_id}
    while parent is not None:
        if parent not in areas or parent in seen:
            return False
        seen.add(parent)
        parent = areas[parent].parent_id
    tree = AreaTree(areas.values())
    return all(len(tree.trail(i)) <= MAX_AREA_DEPTH for i in tree.subtree(area_id))
