"""Renewals: subscriptions, passwords and papers with the day they run out."""

from __future__ import annotations

from datetime import date
from typing import Any

from fastapi import APIRouter, status
from pydantic import BaseModel, Field

from ppos.domain.renewals import Renewal
from ppos_api.answers import declared
from ppos_api.answers.renewals import Kind, RenewalOut
from ppos_api.deps import ContainerDep

router = APIRouter(prefix="/api/renewals", tags=["renewals"])


def _out(r: Renewal, today: date) -> dict[str, Any]:
    return {
        "id": r.id,
        "name": r.name,
        "kind": r.kind,
        "due_on": r.due_on.isoformat(),
        "month_day": r.month_day,
        "every_months": r.every_months,
        "remind_days": r.remind_days,
        "cost": r.cost,
        "note": r.note,
        "renewed_on": r.renewed_on.isoformat() if r.renewed_on else None,
        "days_left": r.days_left(today),
        "state": r.state(today),
    }


@router.get("", responses=declared(list[RenewalOut]))
def renewals(c: ContainerDep) -> list[dict[str, Any]]:
    today = c.renewals.today()
    return [_out(r, today) for r in c.renewals.all()]


class RenewalIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    kind: Kind = "subscription"
    due_on: date
    every_months: int = Field(default=0, ge=0, le=120)
    remind_days: int = Field(default=14, ge=0, le=365)
    cost: str = Field(default="", max_length=40)
    note: str = Field(default="", max_length=500)


@router.post("", status_code=status.HTTP_201_CREATED, responses=declared(RenewalOut, 201))
def add(body: RenewalIn, c: ContainerDep) -> dict[str, Any]:
    return _out(c.renewals.add(**body.model_dump()), c.renewals.today())


class RenewalPatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    kind: Kind | None = None
    due_on: date | None = None
    every_months: int | None = Field(default=None, ge=0, le=120)
    remind_days: int | None = Field(default=None, ge=0, le=365)
    cost: str | None = Field(default=None, max_length=40)
    note: str | None = Field(default=None, max_length=500)


@router.patch("/{renewal_id}", responses=declared(RenewalOut))
def update(renewal_id: str, body: RenewalPatch, c: ContainerDep) -> dict[str, Any]:
    changes = body.model_dump(exclude_unset=True)
    return _out(c.renewals.update(renewal_id, changes), c.renewals.today())


class RenewIn(BaseModel):
    seen_due: date


@router.post("/{renewal_id}/renew", responses=declared(RenewalOut))
def renew(renewal_id: str, body: RenewIn, c: ContainerDep) -> dict[str, Any]:
    return _out(c.renewals.renew(renewal_id, body.seen_due), c.renewals.today())


class UnrenewIn(BaseModel):
    seen_due: date
    due_on: date
    month_day: int = Field(ge=1, le=31)
    renewed_on: date | None = None


@router.post("/{renewal_id}/unrenew", responses=declared(RenewalOut))
def unrenew(renewal_id: str, body: UnrenewIn, c: ContainerDep) -> dict[str, Any]:
    r = c.renewals.put_back(renewal_id, body.seen_due, body.due_on, body.month_day, body.renewed_on)
    return _out(r, c.renewals.today())


@router.delete("/{renewal_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove(renewal_id: str, c: ContainerDep) -> None:
    c.renewals.remove(renewal_id)


@router.post("/{renewal_id}/restore", responses=declared(RenewalOut))
def restore(renewal_id: str, c: ContainerDep) -> dict[str, Any]:
    return _out(c.renewals.restore(renewal_id), c.renewals.today())
