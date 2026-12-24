"""Export everything as one zip (B-138). Built in memory and given to the browser that asked:
nothing is written to disk here and nothing is sent anywhere else."""

from __future__ import annotations

from dataclasses import asdict
from datetime import date
from typing import Any, Literal

from fastapi import APIRouter, Response
from pydantic import BaseModel, Field

from ppos.application.export_all import BoardDrawn
from ppos.shared.errors import LockedError, ValidationError
from ppos_api.answers import declared
from ppos_api.answers.scratch_export import (
    ExportedBoardOut,
)
from ppos_api.deps import ContainerDep

router = APIRouter(prefix="/api/export-all", tags=["export"])


@router.get("/boards", responses=declared(list[ExportedBoardOut]))
def boards(c: ContainerDep, include_locked: bool = False) -> list[dict[str, Any]]:
    """The boards to draw, with the file name each gets in the zip. Asked first: it also says when
    an export is running or would be too large, before the page draws anything."""
    c.export_all.check(include_locked)
    return [asdict(b) for b in c.export_all.boards()]


class DrawnIn(BaseModel):
    id: str = Field(max_length=64)
    name: str = Field(min_length=1, max_length=140)
    files: list[Literal["pdf", "png", "svg", "txt"]] = Field(default=[], max_length=4)
    problem: str = Field(default="", max_length=300)


class ExportIn(BaseModel):
    include_locked: bool = False
    readable_by_anyone: bool = False  # the person said yes to that question
    separator: Literal[",", ";"] = ","
    boards: list[DrawnIn] = Field(default=[], max_length=20_000)


@router.post("")
def export_all(body: ExportIn, c: ContainerDep) -> Response:
    if body.include_locked:
        if not body.readable_by_anyone:
            raise ValidationError("locked things go in only after you agree the zip is readable")
        if not c.locks.is_unlocked():
            raise LockedError("locked — enter your password to include what is locked")
        c.locks.used()
    data = c.export_all.build(
        include_locked=body.include_locked,
        separator=body.separator,
        drawn=[BoardDrawn(d.id, d.name, list(d.files), d.problem) for d in body.boards],
    )
    return Response(
        data,
        media_type="application/zip",
        headers={
            "Content-Disposition": f'attachment; filename="ppos-export-{date.today()}.zip"',
            "Cache-Control": "no-store",
        },
    )
