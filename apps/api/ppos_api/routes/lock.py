"""Password lock for notes and boards: set up, unlock, lock now, change password."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Response, status
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from ppos_api.answers import declared
from ppos_api.answers.settings import (
    LockSetUpOut,
    LockStateOut,
)
from ppos_api.deps import ContainerDep

router = APIRouter(prefix="/api/lock", tags=["lock"])


def _pictures(c: ContainerDep) -> dict[str, Any]:
    """Pictures of what was locked before are encrypted once, in the background after an unlock."""
    return {"pictures_running": c.pictures.running, "pictures_encrypted": c.pictures.encrypted_once}


@router.get("", responses=declared(LockStateOut))
def lock_status(c: ContainerDep) -> dict[str, Any]:
    # the ids only, so that an open page learns quickly of a note locked elsewhere
    return {**c.locks.status(), **_pictures(c), "locked_notes": c.notes.locked_ids()}


class SetupIn(BaseModel):
    password: str = Field(max_length=1024)


@router.post("/setup", status_code=status.HTTP_201_CREATED, responses=declared(LockSetUpOut, 201))
async def setup(body: SetupIn, c: ContainerDep) -> dict[str, Any]:
    """Returns the recovery key once: it is the only way back if the password is forgotten."""
    recovery = await run_in_threadpool(c.locks.setup, body.password)
    return {"recovery_key": recovery, **c.locks.status()}


class UnlockIn(BaseModel):
    password: str | None = Field(default=None, max_length=1024)
    recovery_key: str | None = Field(default=None, max_length=100)


@router.post("/unlock", responses=declared(LockStateOut))
async def unlock(body: UnlockIn, c: ContainerDep) -> dict[str, Any]:
    await run_in_threadpool(c.locks.unlock, body.password, body.recovery_key)
    return {**c.locks.status(), **_pictures(c)}


@router.post("/use", responses=declared(LockStateOut))
def use(c: ContainerDep) -> dict[str, Any]:
    """A person is using what is open (presenting a locked board): the idle time starts again.
    A closed lock stays closed."""
    c.locks.used()
    return c.locks.status()


@router.post("/lock", status_code=status.HTTP_204_NO_CONTENT)
def lock_now(c: ContainerDep) -> Response:
    c.locks.lock()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


class PasswordIn(BaseModel):
    new_password: str = Field(max_length=1024)
    current_password: str | None = Field(default=None, max_length=1024)
    recovery_key: str | None = Field(default=None, max_length=100)


@router.post("/password", responses=declared(LockStateOut))
async def change_password(body: PasswordIn, c: ContainerDep) -> dict[str, Any]:
    await run_in_threadpool(
        c.locks.change_password, body.new_password, body.current_password, body.recovery_key
    )
    return c.locks.status()


class IdleIn(BaseModel):
    idle_minutes: int


@router.patch("", responses=declared(LockStateOut))
def set_idle(body: IdleIn, c: ContainerDep) -> dict[str, Any]:
    c.locks.set_idle_minutes(body.idle_minutes)
    return c.locks.status()
