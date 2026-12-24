"""Proposals of the local model before a conversation (B-180). Nothing is written by any of them."""

from __future__ import annotations

from dataclasses import asdict
from typing import Any, Literal

from fastapi import APIRouter, status
from pydantic import BaseModel, Field

from ppos_api.answers import declared
from ppos_api.answers.suggest import (
    DialogueSuggestOut,
    DialogueSuggestStateOut,
    SheetSuggestOut,
    SuggestReadyOut,
)
from ppos_api.deps import ContainerDep

router = APIRouter(prefix="/api/suggest", tags=["suggest"])


@router.get("", responses=declared(SuggestReadyOut))
def ready(c: ContainerDep) -> dict[str, Any]:
    on = not c.suggest.why_not()
    return {"ready": on, "model": c.suggest.model_name() if on else ""}


class SheetSuggestIn(BaseModel):
    meeting_id: str | None = Field(default=None, max_length=64)
    person_id: str | None = Field(default=None, max_length=64)
    keys: list[str] = Field(default_factory=list, max_length=2000)  # the lines not left out


@router.post("/sheet", responses=declared(SheetSuggestOut))
def sheet(body: SheetSuggestIn, c: ContainerDep) -> dict[str, Any]:
    return asdict(c.suggest.sheet(body.meeting_id, body.person_id, body.keys))


@router.get("/dialogue/{ident}", responses=declared(DialogueSuggestStateOut))
def dialogue_state(ident: str, c: ContainerDep) -> dict[str, Any]:
    ready, model, allowed = c.suggest.state(ident)
    return {"ready": ready, "model": model, "allowed": allowed}


class DialogueSuggestIn(BaseModel):
    what: Literal["shorter", "changed", "missing"]
    item: str = Field(default="", max_length=64)


@router.post("/dialogue/{ident}", responses=declared(DialogueSuggestOut))
def dialogue(ident: str, body: DialogueSuggestIn, c: ContainerDep) -> dict[str, Any]:
    return asdict(c.suggest.dialogue(ident, body.what, body.item))


class DialogueAllowIn(BaseModel):
    allow: bool
    model: str = Field(default="", max_length=200)  # as the owner was shown it


@router.put("/dialogue/{ident}/allow", status_code=status.HTTP_204_NO_CONTENT)
def allow(ident: str, body: DialogueAllowIn, c: ContainerDep) -> None:
    c.suggest.allow(ident, body.allow, body.model)
