"""Weekly tidy of the Inbox (``/api/notes/tidy``): suggestions only; moves and tags are saved
through the note routes when the owner approves them."""

from __future__ import annotations

from fastapi import APIRouter
from pydantic import BaseModel

from ppos.domain.note_tidy import Suggestion
from ppos_api.deps import ContainerDep

router = APIRouter(tags=["note tidy"])


class TidySuggestionOut(BaseModel):
    home: str | None = None
    project_id: str | None = None
    area_id: str | None = None
    label: str = ""
    why: list[str]
    tags: list[str]


class TidyItemOut(BaseModel):
    id: str
    title: str
    snippet: str
    locked: bool
    tags: list[str]
    suggestion: TidySuggestionOut


class TidyOut(BaseModel):
    items: list[TidyItemOut]
    total: int
    model: bool


def _suggestion(s: Suggestion) -> TidySuggestionOut:
    w = s.where
    return TidySuggestionOut(
        home=w.home.value if w else None,
        project_id=w.project_id if w else None,
        area_id=w.area_id if w else None,
        label=s.label,
        why=list(s.why),
        tags=list(s.tags),
    )


@router.get("/api/notes/tidy", response_model=TidyOut)
def tidy(c: ContainerDep) -> TidyOut:
    q = c.note_tidy.queue()
    items = [
        TidyItemOut(
            id=i.id,
            title=i.title,
            snippet=i.snippet,
            locked=i.locked,
            tags=i.tags,
            suggestion=_suggestion(i.suggestion),
        )
        for i in q.items
    ]
    return TidyOut(items=items, total=q.total, model=q.model)


@router.post("/api/notes/tidy/{note_id}/model", response_model=TidySuggestionOut)
def ask_model(note_id: str, c: ContainerDep) -> TidySuggestionOut:
    return _suggestion(c.note_tidy.ask_model(note_id))
