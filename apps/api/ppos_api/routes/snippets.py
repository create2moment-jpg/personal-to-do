"""Commands to fill in and copy (nothing is ever run)."""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter
from pydantic import BaseModel

from ppos_api.deps import ContainerDep

router = APIRouter(prefix="/api/snippets", tags=["snippets"])


class SnippetOut(BaseModel):
    source: Literal["note", "page"]
    id: str
    index: int
    title: str
    text: str
    starred: bool


@router.get("", response_model=list[SnippetOut])
def snippets(c: ContainerDep) -> list[SnippetOut]:
    return [SnippetOut.model_validate(s, from_attributes=True) for s in c.snippets.all()]
