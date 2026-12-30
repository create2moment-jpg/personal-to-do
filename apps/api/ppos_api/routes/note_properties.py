"""Properties of notes and tables of notes (``/api/notes/properties``, ``table``, ``tables``)."""

from __future__ import annotations

from dataclasses import replace
from datetime import datetime
from typing import Any, Literal

from fastapi import APIRouter, Path, Response, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, StrictBool, StrictFloat, StrictInt, StrictStr

from ppos.domain.note_homes import NoteHome, NoteSort
from ppos.domain.note_properties import Property, PropertyType
from ppos.domain.notes import NoteKind
from ppos.shared.errors import ValueConflictError
from ppos_api.deps import ContainerDep
from ppos_api.routes.note_homes import ListFilter
from ppos_api.schemas import Out

router = APIRouter(tags=["note properties"])

ValueIn = StrictBool | StrictInt | StrictFloat | StrictStr | None
MAX_ROWS = 100_000
PLACE = r"^(all|(home|view):[a-z]+|(project|area|person|own):[0-9a-zA-Z-]{1,64})$"


class OptionOut(Out):
    id: str
    name: str
    color: str
    gone: bool  # removed: not offered, still shown where a value has it


class PropertyOut(Out):
    id: str
    name: str
    type: PropertyType
    options: list[OptionOut]
    position: float


class OptionIn(BaseModel):
    name: str = Field(max_length=1000)
    color: str = "gray"


class PropertyIn(BaseModel):
    name: str = Field(max_length=200)
    type: PropertyType
    options: list[OptionIn] = Field(default=[], max_length=100)


class PropertyUpdate(BaseModel):
    name: str | None = Field(default=None, max_length=200)
    type: PropertyType | None = None
    position: float | None = None


class OptionUpdate(BaseModel):
    name: str | None = Field(default=None, max_length=1000)
    color: str | None = None


class UseOut(Out):
    notes: int


class OptionRemove(BaseModel):
    replace_with: str | None = None


class OptionRemoved(Out):
    property: PropertyOut
    changed: list[str]  # the notes that had it: send back to undo


class OptionRestore(BaseModel):
    notes: list[str] = Field(max_length=MAX_ROWS)
    replaced_with: str | None = None
    name: str | None = Field(default=None, max_length=1000)  # as it was, should it be gone
    color: str | None = None


class NoteValuesOut(Out):
    locked: bool
    sealed: bool  # locked and the lock is shut: nothing is said about the values
    values: dict[str, ValueIn]
    choices: dict[str, OptionOut]  # of a locked note: shown, not among the property's choices


class ValuePut(BaseModel):
    value: ValueIn
    was: ValueIn  # what this replaces: nothing is written when that is no longer so
    undo: bool = False
    choice: OptionIn | None = None  # with undo: the choice's name and colour, should it be gone


class ValueOut(Out):
    value: ValueIn


class TableRowOut(Out):
    id: str
    title: str
    kind: NoteKind
    home: NoteHome
    project_id: str | None
    area_id: str | None
    locked: bool
    sealed: bool
    starred: bool
    updated_at: datetime
    values: dict[str, ValueIn]
    choices: dict[str, OptionOut]


class ColumnIn(BaseModel):
    id: str = Field(max_length=64)  # a property, or "updated"
    width: int | None = Field(default=None, ge=40, le=1000)


class SortIn(BaseModel):
    key: str = Field(max_length=64)  # "title", "updated" or a property
    dir: Literal["asc", "desc"] = "asc"


class FilterIn(BaseModel):
    property: str = Field(max_length=64)
    op: Literal["is", "empty", "overdue", "week", "before", "after"]
    value: ValueIn = None


class TableSettings(BaseModel):
    mode: Literal["list", "table"] = "list"
    columns: list[ColumnIn] | None = Field(default=None, max_length=100)  # None: all of them
    sort: SortIn | None = None
    group: str | None = Field(default=None, max_length=64)
    filters: list[FilterIn] = Field(default=[], max_length=50)


def _out(p: Property) -> PropertyOut:
    return PropertyOut.model_validate(p)


@router.get("/api/notes/properties", response_model=list[PropertyOut])
def properties(c: ContainerDep) -> list[PropertyOut]:
    return [_out(p) for p in c.note_properties.properties()]


@router.post(
    "/api/notes/properties", response_model=PropertyOut, status_code=status.HTTP_201_CREATED
)
def add_property(body: PropertyIn, c: ContainerDep) -> PropertyOut:
    options = [(o.name, o.color) for o in body.options]
    return _out(c.note_properties.add(body.name, body.type, options))


@router.post("/api/notes/properties/starters", response_model=list[PropertyOut])
def add_starters(c: ContainerDep) -> list[PropertyOut]:
    """Status, Owner and Due; the answer lists the ones made now."""
    return [_out(p) for p in c.note_properties.starters()]


@router.patch("/api/notes/properties/{property_id}", response_model=PropertyOut)
def update_property(property_id: str, body: PropertyUpdate, c: ContainerDep) -> PropertyOut:
    return _out(c.note_properties.update(property_id, body.name, body.type, body.position))


@router.get("/api/notes/properties/{property_id}/use", response_model=UseOut)
def property_use(property_id: str, c: ContainerDep) -> UseOut:
    return UseOut(notes=c.note_properties.use(property_id))


@router.delete("/api/notes/properties/{property_id}", response_model=UseOut)
def remove_property(property_id: str, c: ContainerDep) -> UseOut:
    return UseOut(notes=c.note_properties.remove(property_id))


@router.post("/api/notes/properties/{property_id}/restore", response_model=PropertyOut)
def restore_property(property_id: str, c: ContainerDep) -> PropertyOut:
    return _out(c.note_properties.restore(property_id))


@router.post("/api/notes/properties/{property_id}/options", response_model=PropertyOut)
def add_option(property_id: str, body: OptionIn, c: ContainerDep) -> PropertyOut:
    return _out(c.note_properties.add_option(property_id, body.name, body.color))


@router.patch("/api/notes/properties/{property_id}/options/{option_id}", response_model=PropertyOut)
def update_option(
    property_id: str, option_id: str, body: OptionUpdate, c: ContainerDep
) -> PropertyOut:
    return _out(c.note_properties.update_option(property_id, option_id, body.name, body.color))


@router.post(
    "/api/notes/properties/{property_id}/options/{option_id}/remove",
    response_model=OptionRemoved,
)
def remove_option(
    property_id: str, option_id: str, body: OptionRemove, c: ContainerDep
) -> OptionRemoved:
    prop, changed = c.note_properties.remove_option(property_id, option_id, body.replace_with)
    return OptionRemoved(property=_out(prop), changed=changed)


@router.post(
    "/api/notes/properties/{property_id}/options/{option_id}/restore",
    response_model=PropertyOut,
)
def restore_option(
    property_id: str, option_id: str, body: OptionRestore, c: ContainerDep
) -> PropertyOut:
    return _out(
        c.note_properties.restore_option(
            property_id, option_id, body.notes, body.replaced_with, body.name, body.color
        )
    )


@router.get("/api/notes/table", response_model=list[TableRowOut])
def note_table(c: ContainerDep, f: ListFilter, hide_archived: bool = False) -> list[TableRowOut]:
    """Every note of a place with its values; sorting, grouping and filtering are the page's."""
    query = replace(
        c.note_homes.query(f, hide_archived=hide_archived, sort=NoteSort.UPDATED),
        limit=MAX_ROWS,
    )
    return [
        TableRowOut(
            id=n.id,
            title=n.title,
            kind=n.kind,
            home=NoteHome(n.home),
            project_id=n.project_id,
            area_id=n.area_id,
            locked=n.locked,
            sealed=r.sealed,
            starred=n.starred,
            updated_at=n.updated_at,
            values=r.values,
            choices={i: OptionOut.model_validate(o) for i, o in r.choices.items()},
        )
        for r in c.note_properties.table(query)
        for n in (r.note,)
    ]


@router.get("/api/notes/tables", response_model=dict[str, TableSettings])
def tables(c: ContainerDep) -> dict[str, Any]:
    return c.note_properties.tables()


@router.put("/api/notes/tables/{place}", status_code=status.HTTP_204_NO_CONTENT)
def set_table(body: TableSettings, c: ContainerDep, place: str = Path(pattern=PLACE)) -> Response:
    c.note_properties.set_table(place, body.model_dump())
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/api/notes/{note_id}/properties", response_model=NoteValuesOut)
def note_values(note_id: str, c: ContainerDep) -> NoteValuesOut:
    return NoteValuesOut.model_validate(c.note_properties.values(note_id))


@router.put("/api/notes/{note_id}/properties/{property_id}", response_model=ValueOut)
def set_value(note_id: str, property_id: str, body: ValuePut, c: ContainerDep) -> Any:
    """One value, by its own request: the note's text, version and date stay as they are. 409 with
    the value that is there when it is not ``was``."""
    try:
        choice = (body.choice.name, body.choice.color) if body.choice else None
        value = c.note_properties.set(note_id, property_id, body.value, body.was, body.undo, choice)
    except ValueConflictError as exc:
        return JSONResponse(
            {"detail": str(exc), "error": "ConflictError", "value": exc.value}, status_code=409
        )
    return ValueOut(value=value)
