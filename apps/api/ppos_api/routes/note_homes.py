"""Homes of notes, areas and saved views (``/api/notes/homes``, ``areas``, ``views``, ``move``)."""

from __future__ import annotations

from datetime import date, datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query, Response, status
from pydantic import BaseModel, Field

from ppos.application.note_homes import HomesOverview, Moved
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


class PlaceIn(BaseModel):
    home: NoteHome
    project_id: str | None = None
    area_id: str | None = None

    def place(self) -> Placement:
        return Placement(self.home, self.project_id, self.area_id)


class PlacedNote(PlaceIn):
    id: str


class MoveIn(BaseModel):
    items: list[PlacedNote] = Field(max_length=5000)
    undo: bool = False  # put notes back exactly where ``before`` said they were


class MovedOut(BaseModel):
    moved: int
    before: list[PlacedNote]  # send back with ``undo`` to reverse this
    missing: list[str]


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
    before: list[PlacedNote] = Field(max_length=100_000)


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


def _placed(moved: Moved) -> list[PlacedNote]:
    return [
        PlacedNote(id=i, home=p.home, project_id=p.project_id, area_id=p.area_id)
        for i, p in moved.before.items()
    ]


def _moved(moved: Moved) -> MovedOut:
    return MovedOut(moved=len(moved.before), before=_placed(moved), missing=moved.missing)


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


@router.post("/api/notes/areas/restore", response_model=MovedOut)
def restore_areas(body: AreaRestore, c: ContainerDep) -> MovedOut:
    """Undo of deleting an area: send back what the delete returned."""
    areas = [NoteArea(**a.model_dump()) for a in body.areas]
    return _moved(c.note_homes.restore_areas(areas, {n.id: n.place() for n in body.before}))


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
