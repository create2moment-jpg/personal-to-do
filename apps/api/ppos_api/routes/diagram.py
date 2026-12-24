"""Words to a drawing with the local model: it answers with text. Nothing here changes a board."""

from __future__ import annotations

from fastapi import APIRouter
from pydantic import BaseModel, Field

from ppos.domain.diagram_draft import MAX_SOURCE
from ppos_api.deps import ContainerDep

router = APIRouter(prefix="/api/boards", tags=["boards"])


class DraftIn(BaseModel):
    wish: str = Field(min_length=1, max_length=500)
    current: str = Field(default="", max_length=MAX_SOURCE, description="This drawing's text")
    error: str = Field(default="", max_length=400, description="For the one retry")


class DrawTextOut(BaseModel):
    text: str
    model: str
    locked: int = Field(default=0, description="Lines left out: they name something locked")


class SuggestIn(BaseModel):
    current: str = Field(min_length=1, max_length=MAX_SOURCE)
    error: str = Field(default="", max_length=400)


class DrawProposalOut(BaseModel):
    title: str
    text: str


class DrawSuggestOut(BaseModel):
    proposals: list[DrawProposalOut] = Field(description="At most three, may be empty")
    model: str
    locked: int = Field(default=0, description="Lines left out: they name something locked")


@router.post("/{board_id}/diagram/draft", response_model=DrawTextOut)
def draft(board_id: str, body: DraftIn, c: ContainerDep) -> DrawTextOut:
    text, model, gone = c.diagram_assist.draft(board_id, body.wish, body.current, body.error)
    return DrawTextOut(text=text, model=model, locked=gone)


@router.post("/{board_id}/diagram/suggest", response_model=DrawSuggestOut)
def suggest(board_id: str, body: SuggestIn, c: ContainerDep) -> DrawSuggestOut:
    found, model, gone = c.diagram_assist.suggest(board_id, body.current, body.error)
    return DrawSuggestOut(
        proposals=[DrawProposalOut(title=t, text=x) for t, x in found], model=model, locked=gone
    )
