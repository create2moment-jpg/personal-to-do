"""Words in pictures (B-129): what can be read here, and reading one picture by hand."""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter
from pydantic import BaseModel, Field

from ppos.domain.pictures import Picture
from ppos_api.deps import ContainerDep
from ppos_api.schemas import Out

router = APIRouter()


class PictureReadingOut(Out):
    enabled: bool
    available: bool
    done: int
    waiting: int


class PictureReadIn(BaseModel):
    folder: Literal["note-files", "boards"]
    name: str = Field(pattern=r"^[0-9a-f]{64}\.(png|jpg|gif|webp)$")


class PictureReadOut(Out):
    words: int


@router.get("/api/pictures/reading", response_model=PictureReadingOut)
def reading(c: ContainerDep) -> PictureReadingOut:
    enabled, available, done, waiting = c.picture_text.status()
    return PictureReadingOut(enabled=enabled, available=available, done=done, waiting=waiting)


@router.post("/api/pictures/read", response_model=PictureReadOut)
def read_one(body: PictureReadIn, c: ContainerDep) -> PictureReadOut:
    return PictureReadOut(words=c.picture_text.read(Picture(body.folder, body.name)))
