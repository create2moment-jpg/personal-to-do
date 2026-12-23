"""Brainstorm helper (B-060): the local model proposes, the person decides.

Nothing here changes the board. What the person approves is sent to
``/api/boards/{id}/outcomes/themes``, ``ideas`` or ``summary``. See docs/specs/board-outcomes.md.
"""

from __future__ import annotations

from fastapi import APIRouter
from pydantic import BaseModel, Field, model_validator

from ppos.application.brainstorm import Proposal
from ppos_api.deps import ContainerDep
from ppos_api.routes.board_outcomes import MAX_CHOSEN, ItemId

router = APIRouter(prefix="/api/boards", tags=["boards"])


class ScopeIn(BaseModel):
    """A frame, or some items, or neither: the whole board."""

    frame_id: ItemId | None = None
    item_ids: list[ItemId] = Field(default_factory=list, max_length=MAX_CHOSEN)

    @model_validator(mode="after")
    def _one(self) -> ScopeIn:
        if self.frame_id and self.item_ids:
            raise ValueError("choose a frame or some items, not both")
        return self


class IdeasIn(ScopeIn):
    count: int = Field(default=6, ge=1, le=12)


class SourceOut(BaseModel):
    number: int
    item_id: str
    text: str = Field(description="The words the model was shown")


class ProposalOut(BaseModel):
    board_id: str
    model: str
    sources: list[SourceOut] = Field(description="The items the proposal refers to")
    read: int = Field(description="How many items the model was shown")
    not_read: int = Field(description="Left out: too much text, or locked or deleted")
    locked: int = Field(default=0, description="Proposals left out: they name something locked")
    shortened: int = Field(description="Long items shown without their end")


class ThemeOut(BaseModel):
    name: str
    item_ids: list[str]


class ThemesOut(ProposalOut):
    themes: list[ThemeOut]
    ungrouped: list[str]


class IdeaOut(BaseModel):
    text: str
    item_ids: list[str] = Field(description="The items it builds on, may be empty")


class IdeasOut(ProposalOut):
    ideas: list[IdeaOut]


class PointOut(BaseModel):
    text: str
    item_ids: list[str] = Field(description="The items it is based on, never empty")
    flag: str | None = Field(description="Figures found in none of these items")


class DroppedOut(BaseModel):
    text: str
    reason: str


class SummaryOut(ProposalOut):
    title: str
    points: list[PointOut]
    dropped: list[DroppedOut]


def _common(p: Proposal) -> dict[str, object]:
    return {
        "board_id": p.board_id,
        "model": p.model,
        "sources": [vars(s) for s in p.sources],
        "read": p.read,
        "not_read": p.not_read,
        "locked": p.locked,
        "shortened": p.shortened,
    }


@router.post("/{board_id}/brainstorm/themes", response_model=ThemesOut)
def themes(board_id: str, body: ScopeIn, c: ContainerDep) -> ThemesOut:
    p = c.brainstorm.themes(board_id, body.frame_id, body.item_ids)
    found = [{"name": n, "item_ids": ids} for n, ids in p.themes]
    return ThemesOut.model_validate(_common(p) | {"themes": found, "ungrouped": p.ungrouped})


@router.post("/{board_id}/brainstorm/ideas", response_model=IdeasOut)
def ideas(board_id: str, body: IdeasIn, c: ContainerDep) -> IdeasOut:
    p = c.brainstorm.ideas(board_id, body.frame_id, body.item_ids, body.count)
    found = [{"text": t, "item_ids": ids} for t, ids in p.ideas]
    return IdeasOut.model_validate(_common(p) | {"ideas": found})


@router.post("/{board_id}/brainstorm/summary", response_model=SummaryOut)
def summary(board_id: str, body: ScopeIn, c: ContainerDep) -> SummaryOut:
    p = c.brainstorm.summary(board_id, body.frame_id, body.item_ids)
    return SummaryOut.model_validate(
        _common(p)
        | {
            "title": p.title,
            "points": [vars(x) for x in p.points],
            "dropped": [{"text": t, "reason": r} for t, r in p.dropped],
        }
    )
