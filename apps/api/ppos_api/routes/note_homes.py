"""Homes of notes, areas and saved views (``/api/notes/homes``, ``areas``, ``views``, ``move``)."""

from __future__ import annotations

from datetime import date, datetime, timezone
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query, Response, status
from pydantic import BaseModel, Field

from ppos.application.note_homes import HomesOverview, Moved
from ppos.application.note_restructure import Restructured, SameName, Undone
from ppos.domain.note_homes import (
    HOME_NAMES,
    NoteArea,
    NoteFilter,
    NoteHome,
    NoteView,
    Placement,
)
from ppos.domain.notes import NoteKind
from ppos_api.deps import ContainerDep
from ppos_api.schemas import Out, ProjectOut

router = APIRouter(tags=["note homes"])

MAX_NOTES = 100_000  # in one step: a step is never cut in parts, so its Undo is one step too


class PlaceIn(BaseModel):
    home: NoteHome
    project_id: str | None = None
    area_id: str | None = None

    def place(self) -> Placement:
        return Placement(self.home, self.project_id, self.area_id)


class PlacedNote(PlaceIn):
    id: str


class MoveIn(BaseModel):
    items: list[PlacedNote] = Field(max_length=MAX_NOTES)
    undo: bool = False  # put notes back exactly where ``before`` said they were


class MovedOut(BaseModel):
    moved: int
    before: list[PlacedNote]  # send back with ``undo`` to reverse this
    missing: list[str]
    inbox: list[str] = []  # an Undo whose old place is gone: these are in the Inbox now


class AreaOut(Out):
    id: str
    name: str
    parent_id: str | None
    position: float
    created_at: datetime
    updated_at: datetime


class AreaCreate(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    parent_id: str | None = None


class AreaUpdate(BaseModel):
    name: str | None = Field(default=None, max_length=200)
    parent_id: str | None = None
    position: float | None = None


class AreaDelete(BaseModel):
    to: PlaceIn | None = None


class AreaDeleted(MovedOut):
    areas: list[AreaOut]


class AreaRestore(BaseModel):
    areas: list[AreaOut] = Field(max_length=5000)
    before: list[PlacedNote] = Field(max_length=MAX_NOTES)


class AreaMove(BaseModel):
    parent_id: str | None = None  # none: a top area
    before: str | None = None  # the folder it goes in front of; none: last
    same_name: SameName = "refuse"  # a folder of this name is there: refuse, merge, or keep both


class AreaMerge(BaseModel):
    into: str


class MoveAllIn(BaseModel):
    source: PlaceIn
    to: PlaceIn
    sub_folders: bool = True  # a folder's sub-folders come too


class ProjectToArea(BaseModel):
    parent_id: str | None = None


class FilterModel(BaseModel):
    """What a list or a saved view shows; every part that is set must match."""

    home: NoteHome | None = None
    project_id: str | None = None
    area_id: str | None = None
    kind: NoteKind | None = None
    tags: list[str] = []
    person_id: str | None = None
    text: str | None = Field(default=None, max_length=200)
    starred: bool | None = None
    date_field: str = "updated"
    date_range: str | None = None
    date_from: date | None = None
    date_to: date | None = None

    def to_filter(self) -> NoteFilter:
        return NoteFilter(**(self.model_dump() | {"tags": tuple(self.tags)}))


class ViewIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    filter: FilterModel


class ViewUpdate(BaseModel):
    name: str | None = Field(default=None, max_length=200)
    filter: FilterModel | None = None
    position: float | None = None


class ViewOut(BaseModel):
    id: str
    name: str
    filter: dict[str, Any]
    position: float


class RestructuredOut(BaseModel):
    """What a step did; send it back to ``/api/notes/restructure/undo`` to reverse it."""

    name: str  # what the folder or project is called now
    moved: int
    before: list[PlacedNote]
    areas: list[AreaOut]
    views: list[ViewOut]
    renamed: dict[str, str]
    new_areas: list[str]
    new_project: str | None
    boards: list[PlacedNote]  # boards that changed folder with it: id and where they were


class UndoIn(BaseModel):
    before: list[PlacedNote] = Field(default=[], max_length=MAX_NOTES)
    areas: list[AreaOut] = Field(default=[], max_length=5000)
    views: list[ViewOut] = Field(default=[], max_length=5000)
    renamed: dict[str, str] = {}
    new_areas: list[str] = []
    new_project: str | None = None
    boards: list[PlacedNote] = Field(default=[], max_length=MAX_NOTES)

    def was(self) -> Restructured:
        epoch = datetime.fromtimestamp(0, timezone.utc)  # a view's own dates are not touched
        return Restructured(
            before={n.id: n.place() for n in self.before},
            boards={b.id: b.place() for b in self.boards},
            areas=[NoteArea(**a.model_dump()) for a in self.areas],
            views=[
                NoteView(v.id, v.name, NoteFilter.from_json(v.filter), epoch, epoch, v.position)
                for v in self.views
            ],
            renamed=self.renamed, new_areas=self.new_areas, new_project=self.new_project,
        )  # fmt: skip


class UndoneOut(Out):
    moved: int
    missing: list[str]
    kept: list[str]  # made by the step, but in use now: they stay
    inbox: list[str]  # their old place is gone: they are in the Inbox now


class HomeOut(BaseModel):
    home: NoteHome
    name: str
    standard_name: str
    count: int


class ProjectHomeOut(ProjectOut):
    count: int = 0


class AreaCountOut(AreaOut):
    count: int = 0  # notes directly in it, not in its sub-folders


class HomesOut(BaseModel):
    homes: list[HomeOut]
    projects: list[ProjectHomeOut]
    areas: list[AreaCountOut]
    views: list[ViewOut]


def _placed(before: dict[str, Placement]) -> list[PlacedNote]:
    return [
        PlacedNote(id=i, home=p.home, project_id=p.project_id, area_id=p.area_id)
        for i, p in before.items()
    ]


def _moved(moved: Moved) -> MovedOut:
    return MovedOut(
        moved=len(moved.before),
        before=_placed(moved.before),
        missing=moved.missing,
        inbox=moved.inbox,
    )


def _restructured(r: Restructured) -> RestructuredOut:
    return RestructuredOut(
        name=r.name, moved=r.moved, before=_placed(r.before),
        areas=[AreaOut.model_validate(a) for a in r.areas], views=[_view(v) for v in r.views],
        renamed=r.renamed, new_areas=r.new_areas, new_project=r.new_project,
        boards=_placed(r.boards),
    )  # fmt: skip


def _view(v: NoteView) -> ViewOut:
    return ViewOut(id=v.id, name=v.name, filter=v.filter.to_json(), position=v.position)


def _homes(o: HomesOverview) -> HomesOut:
    return HomesOut(
        homes=[
            HomeOut(
                home=h, name=o.names[h], standard_name=HOME_NAMES[h],
                count=o.counts.by_home.get(h, 0),
            )
            for h in NoteHome
        ],
        projects=[
            ProjectHomeOut(
                **ProjectOut.model_validate(p).model_dump(),
                count=o.counts.by_project.get(p.id, 0),
            )
            for p in o.projects
        ],
        areas=[
            AreaCountOut(
                **AreaOut.model_validate(a).model_dump(), count=o.counts.by_area.get(a.id, 0)
            )
            for a in o.areas
        ],
        views=[_view(v) for v in o.views],
    )  # fmt: skip


@router.get("/api/notes/homes", response_model=HomesOut)
def homes(c: ContainerDep) -> HomesOut:
    """The left column of the notes page: homes with counts, projects, areas and own views."""
    return _homes(c.note_homes.overview())


class NameIn(BaseModel):
    name: str = Field(default="", max_length=200)  # empty: the standard name again


@router.put("/api/notes/homes/{home}/name", response_model=HomesOut)
def rename_home(home: NoteHome, body: NameIn, c: ContainerDep) -> HomesOut:
    c.note_homes.rename_home(home, body.name)
    return _homes(c.note_homes.overview())


@router.post("/api/notes/move", response_model=MovedOut)
def move_notes(body: MoveIn, c: ContainerDep) -> MovedOut:
    """Give notes a new home (all or none). Nothing else about a note changes."""
    return _moved(c.note_homes.move(((n.id, n.place()) for n in body.items), exact=body.undo))


@router.post("/api/notes/projects/{project_id}/archive", response_model=MovedOut)
def archive_project_notes(project_id: str, c: ContainerDep) -> MovedOut:
    """Archive the notes that live in this project (only when the owner says so)."""
    return _moved(c.note_homes.archive_project_notes(project_id))


@router.post("/api/notes/areas", response_model=AreaOut, status_code=status.HTTP_201_CREATED)
def add_area(body: AreaCreate, c: ContainerDep) -> NoteArea:
    return c.note_homes.add_area(body.name, body.parent_id)


@router.post("/api/notes/areas/restore", response_model=UndoneOut)
def restore_areas(body: AreaRestore, c: ContainerDep) -> Undone:
    """Undo of deleting an area: send back what the delete returned."""
    areas = [NoteArea(**a.model_dump()) for a in body.areas]
    before = {n.id: n.place() for n in body.before}
    return c.note_restructure.undo(Restructured(areas=areas, before=before))


@router.post("/api/notes/areas/{area_id}/move", response_model=RestructuredOut)
def move_area(area_id: str, body: AreaMove, c: ContainerDep) -> RestructuredOut:
    """Put a folder with everything in it into another one, or somewhere else in the order."""
    return _restructured(
        c.note_restructure.move_area(area_id, body.parent_id, body.before, body.same_name)
    )


@router.post("/api/notes/areas/{area_id}/merge", response_model=RestructuredOut)
def merge_area(area_id: str, body: AreaMerge, c: ContainerDep) -> RestructuredOut:
    """Notes and sub-folders move into the other folder; the empty one goes."""
    return _restructured(c.note_restructure.merge_area(area_id, body.into))


@router.post("/api/notes/areas/{area_id}/project", response_model=RestructuredOut)
def area_to_project(area_id: str, c: ContainerDep) -> RestructuredOut:
    """Turn a folder into a project, notes included."""
    return _restructured(c.note_restructure.area_to_project(area_id))


@router.post("/api/notes/projects/{project_id}/area", response_model=RestructuredOut)
def project_to_area(project_id: str, body: ProjectToArea, c: ContainerDep) -> RestructuredOut:
    """Give a project's notes a folder of its name; the project and its tasks stay."""
    return _restructured(c.note_restructure.project_to_area(project_id, body.parent_id))


@router.post("/api/notes/move-all", response_model=RestructuredOut)
def move_all(body: MoveAllIn, c: ContainerDep) -> RestructuredOut:
    """Move every note of a folder, a project or the Inbox."""
    return _restructured(
        c.note_restructure.move_all(body.source.place(), body.to.place(), body.sub_folders)
    )


@router.post("/api/notes/restructure/undo", response_model=UndoneOut)
def undo_restructure(body: UndoIn, c: ContainerDep) -> Undone:
    """Reverse one of the steps above: folders, notes and saved views are as they were."""
    return c.note_restructure.undo(body.was())


@router.patch("/api/notes/areas/{area_id}", response_model=AreaOut)
def update_area(area_id: str, body: AreaUpdate, c: ContainerDep) -> NoteArea:
    changes = body.model_dump(exclude_unset=True)
    changes = {k: v for k, v in changes.items() if v is not None or k == "parent_id"}
    return c.note_homes.update_area(area_id, changes)


@router.post("/api/notes/areas/{area_id}/delete", response_model=AreaDeleted)
def delete_area(area_id: str, body: AreaDelete, c: ContainerDep) -> AreaDeleted:
    """Remove an area and its sub-folders; ``to`` says where their notes go (needed if any)."""
    gone, moved = c.note_homes.delete_area(area_id, body.to.place() if body.to else None)
    return AreaDeleted(
        **_moved(moved).model_dump(), areas=[AreaOut.model_validate(a) for a in gone]
    )


@router.post("/api/notes/views", response_model=ViewOut, status_code=status.HTTP_201_CREATED)
def add_view(body: ViewIn, c: ContainerDep) -> ViewOut:
    return _view(c.note_homes.add_view(body.name, body.filter.to_filter()))


@router.patch("/api/notes/views/{view_id}", response_model=ViewOut)
def update_view(view_id: str, body: ViewUpdate, c: ContainerDep) -> ViewOut:
    changes: dict[str, Any] = body.model_dump(exclude_none=True, exclude={"filter"})
    if body.filter is not None:
        changes["filter"] = body.filter.to_filter()
    return _view(c.note_homes.update_view(view_id, changes))


@router.delete("/api/notes/views/{view_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_view(view_id: str, c: ContainerDep) -> Response:
    c.note_homes.delete_view(view_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/api/notes/{note_id}/opened", status_code=status.HTTP_204_NO_CONTENT)
def note_opened(note_id: str, c: ContainerDep) -> Response:
    """The person opened this note (kept for "Not opened in 6 months")."""
    c.note_homes.opened(note_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


def list_filter(
    home: NoteHome | None = None,
    project_id: str | None = None,
    area_id: str | None = Query(default=None, description="with its sub-folders"),
    kind: NoteKind | None = None,
    tag: Annotated[list[str] | None, Query(description="repeat it: notes with all of them")] = None,
    person_id: str | None = None,
    text: str | None = Query(default=None, max_length=200, description="in the title or text"),
    starred: bool | None = None,
    date_field: str = "updated",
    date_range: str | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
) -> NoteFilter:
    """The query parameters of ``GET /api/notes`` that a saved view can hold too."""
    return NoteFilter(
        home=home, project_id=project_id, area_id=area_id, kind=kind, tags=tuple(tag or ()),
        person_id=person_id, text=text, starred=starred, date_field=date_field,
        date_range=date_range, date_from=date_from, date_to=date_to,
    )  # fmt: skip


ListFilter = Annotated[NoteFilter, Depends(list_filter)]
