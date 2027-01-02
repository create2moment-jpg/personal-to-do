"""Reminders on the desktop while the app's page is closed (B-205)."""

from __future__ import annotations

from dataclasses import asdict
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Query, status
from pydantic import BaseModel, Field

from ppos.domain.reminders import ReminderPrefs
from ppos_api.answers import declared
from ppos_api.answers.reminders import RemindersHereOut, ReminderTestOut
from ppos_api.deps import ContainerDep

router = APIRouter(prefix="/api/reminders", tags=["reminders"])


@router.get("/here", responses=declared(RemindersHereOut))
def here(
    c: ContainerDep,
    page: Annotated[str, Query(min_length=1, max_length=40)],
    can: Literal["yes", "no", "quiet", "gone"],
) -> dict[str, Any]:
    """A page says whether it can reach the owner. A GET, because nothing of the data changes: the
    daily backup waits until nobody has saved for a while, and this comes every half minute."""
    return asdict(c.desktop_reminders.here(page, can))


@router.get("/quiet", status_code=status.HTTP_204_NO_CONTENT)
def quiet(
    c: ContainerDep,
    page: Annotated[str, Query(min_length=1, max_length=40)],
    gone: bool = False,
) -> None:
    """The share view: nothing may come over it. It is told nothing, since others look at it."""
    c.desktop_reminders.here(page, "gone" if gone else "quiet")


class ReminderPrefsIn(BaseModel):
    enabled: bool
    meetings: bool
    meeting_lead: Literal[1, 2, 5, 10, 15]
    timeboxes: bool
    due_today: bool
    renewals: bool
    desktop: bool


@router.put("/prefs", status_code=status.HTTP_204_NO_CONTENT)
def set_prefs(body: ReminderPrefsIn, c: ContainerDep) -> None:
    c.desktop_reminders.set_prefs(ReminderPrefs(**body.model_dump()))


class ToldIn(BaseModel):
    keys: list[Annotated[str, Field(max_length=200)]] = Field(max_length=300)


@router.post("/told", status_code=status.HTTP_204_NO_CONTENT)
def told(body: ToldIn, c: ContainerDep) -> None:
    c.desktop_reminders.told(body.keys)


@router.post("/test", responses=declared(ReminderTestOut))
def test(c: ContainerDep) -> dict[str, Any]:
    return {"problem": c.desktop_reminders.test()}
