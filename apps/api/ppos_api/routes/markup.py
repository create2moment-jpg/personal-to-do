"""Removing the original of a marked-up picture for good (B-131)."""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Response
from pydantic import BaseModel, Field

from ppos.domain.pictures import FOLDERS, Picture
from ppos_api.deps import ContainerDep

router = APIRouter(tags=["pictures"])


class OriginalIn(BaseModel):
    where: Literal["notes", "boards"]
    name: str = Field(pattern=r"^[0-9a-f]{64}\.(png|jpg|gif|webp)$")
    owner_id: str = Field(min_length=1, max_length=64)  # the note or board it was marked up in


class OriginalOut(BaseModel):
    removed: bool
    used_by: list[str]


@router.post("/api/pictures/remove-original", response_model=OriginalOut)
def remove_original(body: OriginalIn, response: Response, c: ContainerDep) -> OriginalOut:
    """Delete the picture, only when nothing but the history of ``owner_id`` uses it."""
    used = c.pictures.remove(Picture(FOLDERS[body.where], body.name), body.owner_id)
    if not used:
        response.headers["Clear-Site-Data"] = '"cache"'  # the browser's copy of it goes too
    return OriginalOut(removed=not used, used_by=used)


class ClaimIn(BaseModel):
    upload: str = Field(min_length=8, max_length=64)  # the name the page gave the upload
    owner_id: str = Field(min_length=1, max_length=64)


@router.post("/api/pictures/claim", status_code=204)
def claim_upload(body: ClaimIn, c: ContainerDep) -> None:
    """Say which note a picture was uploaded for, when the note was made after the upload."""
    c.pictures.claim(body.upload, body.owner_id)
