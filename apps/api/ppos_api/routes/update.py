"""Settings > About > Update (B-111): only for a browser on the computer that runs the app.

Looking for new versions goes to the network only on ``POST /check``. ``POST /run`` starts the
update as its own process (``ppos.infrastructure.update_job``); this server is stopped by it near
the end.
"""

from __future__ import annotations

import os
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

from ppos.infrastructure.updater import Updater
from ppos_api.deps import current_workspace, program_updater, started_by_command
from ppos_api.security import is_loopback

router = APIRouter(prefix="/api/update", tags=["update"])


class UpdateChangeOut(BaseModel):
    id: str
    date: str
    title: str


class UpdateStatusOut(BaseModel):
    running_build: str
    running_date: str
    folder_build: str
    stale: bool  # the server runs older code than the folder holds
    checked_at: float | None = None
    check_problem: str | None = None
    folder: str
    problem: str | None = None  # why this folder cannot be updated from here
    changed_files: list[str]
    source: str = ""  # where new versions come from, without user name or password
    new_source: bool = False  # not where the last update came from: ask first
    new_count: int
    changes: list[UpdateChangeOut]
    notes: list[str]


class UpdateStepOut(BaseModel):
    key: str
    label: str
    state: str  # todo, now, done, failed


class UpdateJobOut(BaseModel):
    status: str  # idle, running, done, failed
    id: str | None = None
    steps: list[UpdateStepOut] = []
    message: str | None = None
    command: str | None = None  # what to type, when the page cannot do it
    backup: str | None = None
    from_build: str | None = None
    to_build: str | None = None
    output: str = ""


class UpdateRunIn(BaseModel):
    confirm: bool
    source: str | None = None  # the new address the person agreed to


def _local(request: Request) -> Updater:
    """This computer only: a loopback server, a loopback caller and a loopback name."""
    settings = current_workspace(request).settings
    peer = request.client.host if request.client else None
    host = request.headers.get("host", "").strip().lower()
    name = host[1:].split("]")[0] if host.startswith("[") else host.rsplit(":", 1)[0]
    if not (is_loopback(settings.host) and is_loopback(peer) and is_loopback(name)):
        raise HTTPException(403, "Updating works only on the computer that runs Personal OS.")
    return program_updater(request)


def _own_page(request: Request) -> Updater:
    """A state-changing call: JSON from a page of this very server."""
    updater = _local(request)
    host = request.headers.get("host", "").strip().lower()
    origin = request.headers.get("origin", "").rstrip("/").lower()
    if (
        origin not in (f"http://{host}", f"https://{host}")
        or request.headers.get("sec-fetch-site", "same-origin") != "same-origin"
        or request.headers.get("content-type", "").split(";")[0].strip() != "application/json"
    ):
        raise HTTPException(403, "This request must come from the app's own page.")
    return updater


@router.get("/status", response_model=UpdateStatusOut)
def status(request: Request) -> dict[str, Any]:
    return _local(request).status()


@router.post("/check", response_model=UpdateStatusOut)
def check(request: Request) -> dict[str, Any]:
    return _own_page(request).check()


@router.get("/job", response_model=UpdateJobOut)
def job(request: Request) -> dict[str, Any]:
    return _local(request).job()


@router.post("/run", response_model=UpdateJobOut)
def run(body: UpdateRunIn, request: Request) -> dict[str, Any]:
    updater = _own_page(request)
    if not body.confirm:
        raise HTTPException(422, "confirm must be true")
    if not started_by_command(request):
        raise HTTPException(409, "Start the app with ppos to update it from here.")
    settings = current_workspace(request).settings
    return updater.start(
        host=settings.host, port=settings.port, server_pid=os.getpid(), source=body.source
    )
