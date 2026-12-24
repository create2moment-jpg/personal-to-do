"""Where space goes, and removing what nothing uses any more (B-093)."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Literal, cast

from fastapi import APIRouter, Response
from pydantic import BaseModel, Field

from ppos_api.deps import ContainerDep

router = APIRouter(tags=["storage"])


class SpaceOut(BaseModel):
    database: int
    pictures: int
    files: int
    encrypted: int
    documents: int
    board_versions: int  # inside the database
    backups: int
    backup_count: int


Folder = Literal["note-files", "boards"]


class StoredIn(BaseModel):
    folder: Folder
    name: str = Field(max_length=80)
    sealed: bool = False


class UnusedOut(StoredIn):
    size: int
    added: datetime


class LookOut(BaseModel):
    closed: bool
    items: list[UnusedOut]
    waiting: int
    unknown: int
    unreadable: bool


class RemoveIn(BaseModel):
    items: list[StoredIn] = Field(min_length=1, max_length=20_000)


class KeptOut(StoredIn):
    why: list[str]


class RemovedOut(BaseModel):
    removed: int
    bytes: int
    kept: list[KeptOut]


@router.get("/api/storage", response_model=SpaceOut)
def space(c: ContainerDep) -> SpaceOut:
    with c.uow.read() as uow:
        versions = uow.board_versions.sizes()[1]
    return SpaceOut(board_versions=versions, **c.measure_space())


@router.get("/api/storage/unused", response_model=LookOut)
def unused(response: Response, c: ContainerDep) -> LookOut:
    look = c.free_space.look()
    response.headers["Cache-Control"] = "no-store"
    items = [
        UnusedOut(
            folder=cast(Folder, u.folder),
            name=u.name,
            sealed=u.sealed,
            size=u.size,
            added=datetime.fromtimestamp(u.added, tz=timezone.utc),
        )
        for u in look.unused
    ]
    return LookOut(
        closed=look.closed,
        items=items,
        waiting=look.waiting,
        unknown=look.unknown,
        unreadable=look.unreadable,
    )


@router.post("/api/storage/remove", response_model=RemovedOut)
def remove(body: RemoveIn, response: Response, c: ContainerDep) -> RemovedOut:
    removed, freed, kept = c.free_space.remove([(i.folder, i.name, i.sealed) for i in body.items])
    if removed:  # a browser must not keep showing what is gone
        response.headers["Clear-Site-Data"] = '"cache"'
    return RemovedOut(
        removed=removed,
        bytes=freed,
        kept=[KeptOut(folder=cast(Folder, k.folder), name=k.name, why=k.why) for k in kept],
    )
