"""Drawings made inside notes (B-157)."""

from __future__ import annotations

from dataclasses import asdict

from fastapi import APIRouter, status
from pydantic import BaseModel

from ppos_api.deps import ContainerDep

router = APIRouter(tags=["drawings"])


class DrawingOut(BaseModel):
    board_id: str
    title: str


class OriginOut(BaseModel):
    note_id: str
    title: str
    home: str


class BoardOriginOut(BaseModel):
    origin: OriginOut | None


@router.post(
    "/api/notes/{note_id}/drawing",
    response_model=DrawingOut,
    status_code=status.HTTP_201_CREATED,
)
def new_drawing(note_id: str, c: ContainerDep) -> DrawingOut:
    board = c.drawings.create(note_id)
    return DrawingOut(board_id=board.id, title=board.title)


@router.get("/api/boards/{board_id}/origin", response_model=BoardOriginOut)
def board_origin(board_id: str, c: ContainerDep) -> BoardOriginOut:
    found = c.drawings.origin(board_id)
    return BoardOriginOut(origin=None if found is None else OriginOut(**asdict(found)))
