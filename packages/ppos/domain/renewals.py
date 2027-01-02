"""Renewals (B-204): what runs out on a day, and the next day after it was renewed."""

from __future__ import annotations

from calendar import monthrange
from dataclasses import dataclass
from datetime import date, datetime

from ppos.shared.errors import ValidationError

KINDS = ("subscription", "password", "licence", "document", "other")
MAX_MONTHS = 120
MAX_REMIND = 365


@dataclass
class Renewal:
    id: str
    name: str
    kind: str
    due_on: date
    created_at: datetime
    updated_at: datetime
    month_day: int = 0  # the day of the month it was set to: 31 Jan, 28 Feb, 31 Mar
    every_months: int = 0  # 0: it runs out once
    remind_days: int = 14
    cost: str = ""
    note: str = ""
    renewed_on: date | None = None
    removed_at: datetime | None = None

    def __post_init__(self) -> None:
        self.month_day = self.month_day or self.due_on.day
        self.check()

    def check(self) -> None:
        self.name = " ".join(self.name.split())[:120]
        self.cost = " ".join(self.cost.split())[:40]
        self.note = self.note.strip()[:500]
        if not self.name:
            raise ValidationError("give it a name")
        if self.kind not in KINDS:
            raise ValidationError(f"kind must be one of {', '.join(KINDS)}")
        if not 0 <= self.every_months <= MAX_MONTHS:
            raise ValidationError(f"it can repeat every 1 to {MAX_MONTHS} months")
        if not 0 <= self.remind_days <= MAX_REMIND:
            raise ValidationError(f"the reminder can come 0 to {MAX_REMIND} days before")

    def days_left(self, today: date) -> int:
        return (self.due_on - today).days

    def state(self, today: date) -> str:
        left = self.days_left(today)
        return "over" if left < 0 else "soon" if left <= self.remind_days else "later"


def months_on(day: date, months: int, month_day: int) -> date:
    """``months`` later, on ``month_day`` or the last day of a shorter month."""
    n = day.year * 12 + day.month - 1 + months
    year, month = n // 12, n % 12 + 1
    if year > date.max.year:
        raise ValidationError("that day is too far away")
    return date(year, month, min(month_day, monthrange(year, month)[1]))


def next_due(r: Renewal, today: date) -> date:
    """The day after this one, never in the past.

    A password counts from the day it is changed; everything else keeps its own rhythm, also when
    it is renewed early or late.
    """
    if r.every_months == 0:
        raise ValidationError("it does not repeat: set the new day")
    if r.kind == "password":
        return months_on(today, r.every_months, today.day)
    day, step = r.due_on, 0
    while step == 0 or day <= today:
        step += r.every_months
        day = months_on(r.due_on, step, r.month_day)
    return day
