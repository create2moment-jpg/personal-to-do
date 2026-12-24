"""Reviews and development dialogues (B-180, step 3)."""

from __future__ import annotations

from dataclasses import asdict
from datetime import date
from typing import Any, Literal

from fastapi import APIRouter, Query, status
from pydantic import BaseModel, Field

from ppos.application.dialogue_period import Line
from ppos.shared.errors import ValidationError
from ppos_api.answers import declared
from ppos_api.answers.dialogues import (
    DialogueDeletedOut,
    DialogueFieldOut,
    DialogueIdOut,
    DialogueOut,
    DialoguePageOut,
    DialogueRowOut,
    HoldsMoreOut,
    HoldsOut,
    Kind,
)
from ppos_api.deps import ContainerDep
from ppos_api.schemas import BasedOn

router = APIRouter(prefix="/api/dialogues", tags=["dialogues"])
ID = r"^[A-Za-z0-9_-]{8,64}$"
FieldName = Literal["ask", "agree", "changed", "learned", "next", "text", "title"]


def _head(d: Any, person: str) -> dict[str, Any]:
    return {
        "id": d.id,
        "title": d.title,
        "kind": d.kind,
        "day": d.day.isoformat(),
        "period_from": d.period_from.isoformat(),
        "period_to": d.period_to.isoformat(),
        "person_id": d.person_id,
        "person": person,
    }


@router.get("", responses=declared(list[DialogueRowOut]))
def occasions(c: ContainerDep) -> list[dict[str, Any]]:
    return [_head(d, person) for d, person in c.dialogues.occasions()]


class DialogueIn(BaseModel):
    id: str = Field(pattern=ID)  # the sender's: sent twice, it is one occasion
    title: str = Field(max_length=200)
    kind: Kind = "development"
    day: date
    period_from: date | None = None
    period_to: date | None = None
    person_id: str | None = Field(default=None, max_length=64)
    review_id: str | None = Field(default=None, max_length=64)
    meeting_id: str | None = Field(default=None, max_length=64)  # "this is a review or dialogue"


@router.post("", status_code=status.HTTP_201_CREATED, responses=declared(DialogueIdOut, 201))
def create(body: DialogueIn, c: ContainerDep) -> dict[str, str]:
    d = body.model_dump()
    return {"id": c.dialogues.create(d.pop("id"), **d)}


class DialogueUndoIn(BaseModel):
    token: str = Field(max_length=64)


@router.post("/undo", responses=declared(DialogueIdOut))
def undo_delete(body: DialogueUndoIn, c: ContainerDep) -> dict[str, str]:
    return {"id": c.dialogues.undo_delete(body.token)}


@router.get("/{ident}", responses=declared(DialogueOut))
def occasion(ident: str, c: ContainerDep) -> dict[str, Any]:
    o = c.dialogues.get(ident)
    d, before = o.dialogue, o.before
    return {
        **_head(d, o.person),
        "review_id": d.review_id,
        "note": asdict(o.note),
        "sealed": d.sealed,
        "content": None
        if o.content is None
        else {
            "items": [asdict(x) | {"source": o.sources.get(x.id, "")} for x in o.content.items],
            "ask": o.content.ask,
            "agree": o.content.agree,
        },
        "before": None
        if before is None
        else {
            "id": before.id,
            "title": before.title,
            "day": before.day.isoformat(),
            "note": asdict(before.note),
            "agreements": [asdict(a) for a in before.agreements],
        },
        "gone": [asdict(g) for g in o.gone],
        "older": o.older,
    }


class DialoguePatch(BasedOn):
    title: str | None = Field(default=None, max_length=200)
    kind: Kind | None = None
    day: date | None = None
    period_from: date | None = None
    period_to: date | None = None
    person_id: str | None = Field(default=None, max_length=64)
    review_id: str | None = Field(default=None, max_length=64)


@router.patch("/{ident}", status_code=status.HTTP_204_NO_CONTENT)
def change(ident: str, body: DialoguePatch, c: ContainerDep) -> None:
    changes, base = body.parts()
    for key in ("title", "kind", "day", "period_from", "period_to"):
        if key in changes and changes[key] is None:
            raise ValidationError(f"{key} cannot be empty")
    c.dialogues.change(ident, changes, base)


@router.delete("/{ident}", responses=declared(DialogueDeletedOut))
def delete(ident: str, c: ContainerDep) -> dict[str, str]:
    return {"undo_token": c.dialogues.delete(ident)}


def _line(line: Line) -> dict[str, Any]:
    d = asdict(line)
    d["key"] = line.key
    d["at"] = line.at.isoformat() if line.at else None
    return d


@router.get("/{ident}/holds", responses=declared(HoldsOut))
def holds(ident: str, c: ContainerDep) -> dict[str, Any]:
    h = c.periods.holds(ident)
    return {
        "weeks": [w.isoformat() for w in h.weeks],
        "projects": [
            {
                **{k: getattr(p, k) for k in ("id", "name", "emoji", "done", "weeks", "meetings")},
                "lines": [_line(x) for x in p.lines],
                "stories": [_line(x) for x in p.stories],
            }
            for p in h.projects
        ],
        "goals": [
            {"goal": _line(g.goal), "done": g.done, "lines": [_line(x) for x in g.lines]}
            for g in h.goals
        ],
        "evidence": [_line(x) for x in h.evidence],
        "evidence_total": h.evidence_total,
        "skills": [_line(x) for x in h.skills],
        "feedback": [_line(x) for x in h.feedback],
        "handed": [
            {
                "person_id": p.person_id,
                "name": p.name,
                "total": p.total,
                "lines": [_line(x) for x in p.lines],
            }
            for p in h.handed
        ],
        "review": [_line(x) for x in h.review],
        "review_label": h.review_label,
        "recorded_since": h.recorded_since,
    }


@router.get("/{ident}/holds/all", responses=declared(HoldsMoreOut))
def all_of(
    ident: str,
    c: ContainerDep,
    project: str | None = Query(default=None, max_length=64),
    goal: str | None = Query(default=None, max_length=64),
    person: str | None = Query(default=None, max_length=64),
) -> dict[str, Any]:
    if sum(x is not None for x in (project, goal, person)) != 1:
        raise ValidationError("a project, a goal or a person")
    lines, total = c.periods.all_of(ident, project, goal, person)
    return {"lines": [_line(x) for x in lines], "total": total}


class DialogueItemIn(BaseModel):
    id: str = Field(pattern=ID)
    kind: Literal["task", "evidence", "skill", "goal", "document", "note", "review", "own"]
    ref: str = Field(default="", max_length=160)
    text: str = Field(default="", max_length=4000)
    changed: str = Field(default="", max_length=4000)
    learned: str = Field(default="", max_length=4000)
    next: str = Field(default="", max_length=4000)
    at: int | None = Field(default=None, ge=0, le=100)


@router.post("/{ident}/items", status_code=status.HTTP_204_NO_CONTENT)
def add_item(ident: str, body: DialogueItemIn, c: ContainerDep) -> None:
    d = body.model_dump()
    c.dialogues.add_item(ident, d.pop("id"), **d)


@router.delete("/{ident}/items/{item}", status_code=status.HTTP_204_NO_CONTENT)
def remove_item(ident: str, item: str, c: ContainerDep) -> None:
    c.dialogues.remove_item(ident, item)


class DialogueOrderIn(BaseModel):
    ids: list[str] = Field(max_length=100)


@router.put("/{ident}/order", status_code=status.HTTP_204_NO_CONTENT)
def order(ident: str, body: DialogueOrderIn, c: ContainerDep) -> None:
    c.dialogues.order_items(ident, body.ids)


@router.get("/{ident}/field", responses=declared(DialogueFieldOut))
def field(
    ident: str,
    name: FieldName,
    c: ContainerDep,
    item: str | None = Query(default=None, max_length=64),
) -> dict[str, str]:
    return {"text": c.dialogues.field(ident, name, item)}


class DialogueFieldIn(BasedOn):
    name: FieldName
    item: str | None = Field(default=None, max_length=64)
    text: str = Field(max_length=25_000)


@router.put("/{ident}/field", status_code=status.HTTP_204_NO_CONTENT)
def keep_field(ident: str, body: DialogueFieldIn, c: ContainerDep) -> None:
    _, base = body.parts()
    old = None if base.get("text") is None else base
    if body.name == "title":
        c.dialogues.change(ident, {"title": body.text}, _renamed(old, "title"))
    else:
        c.dialogues.keep_field(ident, body.name, body.text, body.item, _renamed(old, body.name))


def _renamed(base: Any, name: str) -> Any:
    """The base of "text" as the base of the field it is."""
    if base is None:
        return None
    base[name] = base.pop("text")
    return base


@router.post("/{ident}/unseal", status_code=status.HTTP_204_NO_CONTENT)
def unseal(ident: str, c: ContainerDep) -> None:
    c.dialogues.unseal(ident)


class DialoguePageUndoIn(BaseModel):
    rev: int
    version: int


class DialogueAgainIn(BaseModel):
    line: str = Field(max_length=40)
    on: bool


class DialoguePageIn(BaseModel):
    new: bool = False  # the page is in the trash: make another


@router.post("/{ident}/page", responses=declared(DialoguePageOut))
def page(ident: str, body: DialoguePageIn, c: ContainerDep) -> dict[str, Any]:
    out = c.dialogues.make_page(ident, body.new)
    return {
        "id": out.note.id,
        "title": out.note.title,
        "added": out.added,
        "rev": out.note.rev,
        "undo": out.undo,
        "left_out": list(out.left_out),
    }


@router.post("/{ident}/page/undo", status_code=status.HTTP_204_NO_CONTENT)
def undo_page(ident: str, body: DialoguePageUndoIn, c: ContainerDep) -> None:
    c.dialogues.undo_page(ident, body.rev, body.version)


@router.post("/{ident}/page/again", status_code=status.HTTP_204_NO_CONTENT)
def choose_again(ident: str, body: DialogueAgainIn, c: ContainerDep) -> None:
    c.dialogues.choose_again(ident, body.line, body.on)
