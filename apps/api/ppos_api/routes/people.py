"""People: a page per person — time together, meetings, follow-ups, notes, 1:1 prep."""

from __future__ import annotations

from dataclasses import asdict
from typing import Any

from fastapi import APIRouter, status
from pydantic import BaseModel, Field

from ppos.application.people import PersonSummary
from ppos_api.answers import declared
from ppos_api.answers.people_habits import PersonDetailOut, PersonRowOut, RevOut
from ppos_api.deps import ContainerDep
from ppos_api.schemas import BasedOn, TaskOut

router = APIRouter(prefix="/api/people-overview", tags=["people"])


def _summary(s: PersonSummary) -> dict[str, Any]:
    d = asdict(s)
    person = d.pop("person")
    return {
        "id": person["id"],
        "name": person["name"],
        **d,
        "last_met": s.last_met.isoformat() if s.last_met else None,
        "next_meeting": s.next_meeting.isoformat() if s.next_meeting else None,
    }


@router.get("", responses=declared(list[PersonRowOut]))
def people(c: ContainerDep) -> list[dict[str, Any]]:
    return [_summary(s) for s in c.people.all()]


class PersonIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    role: str = Field(default="", max_length=120)


@router.post("", status_code=status.HTTP_201_CREATED, responses=declared(PersonRowOut, 201))
def add(body: PersonIn, c: ContainerDep) -> dict[str, Any]:
    return _summary(c.people.add(body.name, body.role))


@router.get("/{person_id}", responses=declared(PersonDetailOut))
def detail(person_id: str, c: ContainerDep) -> dict[str, Any]:
    d = c.people.detail(person_id)
    return {
        **_summary(d.summary),
        "talking_points": d.talking_points,
        "minutes_30d": d.minutes_30d,
        "avg_rating": d.avg_rating,
        "meetings": d.meetings,
        "follow_ups": d.follow_ups,
        "notes": d.notes,
        "handed": [TaskOut.model_validate(t) for t in d.handed],
        "handed_done": [TaskOut.model_validate(t) for t in d.handed_done],
    }


class PersonPatch(BasedOn):
    # (as a page from before "base" was for every field sends them)
    base_talking_points: str | None = Field(default=None, max_length=20_000)
    base_role: str | None = Field(default=None, max_length=120)
    name: str | None = Field(default=None, max_length=120)
    role: str | None = Field(default=None, max_length=120)
    talking_points: str | None = Field(default=None, max_length=20_000)


@router.patch("/{person_id}", status_code=status.HTTP_204_NO_CONTENT)
def update(person_id: str, body: PersonPatch, c: ContainerDep) -> None:
    _, base = body.parts()
    if body.base_talking_points is not None:
        base.setdefault("talking_points", body.base_talking_points)
    if body.base_role is not None:
        base.setdefault("role", body.base_role)
    c.people.update(person_id, body.role, body.talking_points, body.name, base)


class PrepTarget(BaseModel):
    note_id: str | None


class PreparedOut(BaseModel):
    id: str
    title: str
    added: bool  # something was added to a note that was there
    rev: int
    undo: int | None  # the version with the text before


class PrepUndo(BaseModel):
    note_id: str = Field(max_length=64)
    rev: int
    version: int = Field(ge=1)


@router.get("/{person_id}/prep-note", response_model=PrepTarget)
def prep_target(person_id: str, c: ContainerDep) -> PrepTarget:
    return PrepTarget(note_id=c.people.prep_target(person_id))


@router.post("/{person_id}/prep-note", response_model=PreparedOut)
def prep(person_id: str, c: ContainerDep) -> PreparedOut:
    out = c.people.prepare(person_id)
    return PreparedOut(
        id=out.note.id, title=out.note.title, added=out.added, rev=out.note.rev, undo=out.undo
    )


@router.post("/{person_id}/prep-note/undo", responses=declared(RevOut))
def prep_undo(person_id: str, body: PrepUndo, c: ContainerDep) -> dict[str, int]:
    return {"rev": c.people.undo_prep(body.note_id, body.rev, body.version)}
