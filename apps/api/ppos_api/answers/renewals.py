"""Renewals: what runs out, and when."""

from __future__ import annotations

from typing import Literal

from ppos_api.answers import Answer

Kind = Literal["subscription", "password", "licence", "document", "other"]


class RenewalOut(Answer):
    id: str
    name: str
    kind: Kind
    due_on: str
    month_day: int
    every_months: int
    remind_days: int
    cost: str
    note: str
    renewed_on: str | None
    days_left: int
    state: Literal["over", "soon", "later"]
