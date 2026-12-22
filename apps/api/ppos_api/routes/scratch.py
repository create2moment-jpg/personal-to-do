"""Scratchpad: plain-text pads that keep drafts and copied commands."""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from fastapi import APIRouter, Query, Response, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from ppos.application.scratch import ScratchConflictError
from ppos.domain.scratch import ScratchPad
from ppos_api.deps import ContainerDep

router = APIRouter(prefix="/api/scratch", tags=["scratch"])


class PadOut(BaseModel):
    id: str
    title: str
    body: str
    position: float
    created_at: datetime
    updated_at: datetime
    archived_at: datetime | None
    rev: int


class PadSummary(BaseModel):
    """The archive list: no full text (a pad can be 1 MB), a preview and the size instead."""

    id: str
    title: str
    preview: str
    size: int
    created_at: datetime
    updated_at: datetime
    archived_at: datetime | None
    rev: int


class TrashedOut(BaseModel):
    id: str
    title: str
    preview: str
    deleted_at: datetime | None


class PadIn(BaseModel):
    id: str | None = Field(default=None, min_length=1, max_length=80)
    title: str = Field(default="", max_length=2000)
    body: str = ""
    position: float | None = None  # where the tab sits; the end when left out


class PadPatch(BaseModel):
    title: str | None = Field(default=None, max_length=2000)
    body: str | None = None
    position: float | None = None
    expected_rev: int | None = None  # the revision this change is based on; stale -> 409
    expected_stamp: datetime | None = None  # its updated_at: tells histories apart after a restore


class Expect(BaseModel):
    expected_rev: int | None = None
    expected_stamp: datetime | None = None


def pad_out(p: ScratchPad) -> PadOut:
    return PadOut(
        id=p.id,
        title=p.title,
        body=p.body,
        position=p.position,
        created_at=p.created_at,
        updated_at=p.updated_at,
        archived_at=p.archived_at,
        rev=p.rev,
    )


def summary(p: ScratchPad) -> PadSummary:
    return PadSummary(
        id=p.id,
        title=p.title,
        preview=p.preview,
        size=len(p.body),
        created_at=p.created_at,
        updated_at=p.updated_at,
        archived_at=p.archived_at,
        rev=p.rev,
    )


def _conflict(e: ScratchConflictError) -> JSONResponse:
    current = pad_out(e.current)
    return JSONResponse(
        {"detail": str(e), "error": "ConflictError", "current": current.model_dump(mode="json")},
        status_code=409,
    )


@router.get("", response_model=list[PadOut] | list[PadSummary])
def list_pads(
    c: ContainerDep,
    state: str = Query(default="open", pattern="^(open|archived)$"),
    q: str = Query(default="", max_length=200),
    limit: int = Query(default=200, ge=1, le=500),
) -> list[PadOut] | list[PadSummary]:
    if state == "archived":
        return [summary(p) for p in c.scratch.archived(q, limit)]
    return [pad_out(p) for p in c.scratch.open_pads()]


@router.get("/trash", response_model=list[TrashedOut])
def trash(c: ContainerDep) -> list[TrashedOut]:
    return [
        TrashedOut(id=p.id, title=p.title, preview=p.preview, deleted_at=p.deleted_at)
        for p in c.scratch.trashed()
    ]


@router.delete("/trash")
def empty_trash(c: ContainerDep) -> dict[str, int]:
    """Delete forever everything in Recently deleted (only when the owner asks)."""
    return {"removed": c.scratch.empty_trash()}


@router.delete("/trash/{pad_id}", status_code=204)
def delete_forever(pad_id: str, c: ContainerDep) -> Response:
    c.scratch.delete_forever(pad_id)
    return Response(status_code=204)


@router.post("", response_model=PadOut)
def create(body: PadIn, c: ContainerDep, response: Response) -> PadOut:
    pad, created = c.scratch.create(body.id, body.title, body.body, body.position)
    response.status_code = status.HTTP_201_CREATED if created else status.HTTP_200_OK
    return pad_out(pad)


@router.get("/{pad_id}", response_model=PadOut)
def get_pad(pad_id: str, c: ContainerDep) -> PadOut:
    return pad_out(c.scratch.get(pad_id))


@router.patch("/{pad_id}", response_model=PadOut)
def patch(pad_id: str, body: PadPatch, c: ContainerDep) -> PadOut | JSONResponse:
    try:
        return pad_out(
            c.scratch.update(
                pad_id,
                title=body.title,
                body=body.body,
                position=body.position,
                expected_rev=body.expected_rev,
                expected_stamp=body.expected_stamp,
            )
        )
    except ScratchConflictError as e:
        return _conflict(e)


@router.post("/{pad_id}/archive", response_model=PadOut)
def archive(pad_id: str, c: ContainerDep, body: Expect | None = None) -> PadOut | JSONResponse:
    e = body or Expect()
    try:
        return pad_out(c.scratch.archive(pad_id, e.expected_rev, e.expected_stamp))
    except ScratchConflictError as err:
        return _conflict(err)


@router.post("/{pad_id}/unarchive", response_model=PadOut)
def unarchive(pad_id: str, c: ContainerDep, body: Expect | None = None) -> PadOut | JSONResponse:
    e = body or Expect()
    try:
        return pad_out(c.scratch.unarchive(pad_id, e.expected_rev, e.expected_stamp))
    except ScratchConflictError as err:
        return _conflict(err)


class PadWhere(BaseModel):
    """Where a pad is now. The stamp is a datetime: clients compare moments, not text."""

    state: Literal["open", "archived", "deleted", "missing"]
    rev: int
    updated_at: datetime | None


@router.get("/{pad_id}/state", response_model=PadWhere)
def pad_state(pad_id: str, c: ContainerDep) -> PadWhere:
    """open, archived, deleted or missing: where a pad is now, and which version."""
    state, pad = c.scratch.state(pad_id)
    return PadWhere(
        state=state,  # type: ignore[arg-type]
        rev=pad.rev if pad else 0,
        updated_at=pad.updated_at if pad else None,
    )


@router.post("/{pad_id}/restore", response_model=PadOut)
def restore(pad_id: str, c: ContainerDep) -> PadOut:
    return pad_out(c.scratch.restore(pad_id))


@router.delete("/{pad_id}", status_code=204)
def delete(pad_id: str, c: ContainerDep) -> Response:
    c.scratch.delete(pad_id)
    return Response(status_code=204)
