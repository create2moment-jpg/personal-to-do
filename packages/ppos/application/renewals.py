"""Renewals (B-204): a list with the next day of each, moved on when it was renewed."""

from __future__ import annotations

from collections.abc import Callable
from datetime import date
from typing import Any

from ppos.application.ports import UnitOfWorkFactory
from ppos.domain.renewals import Renewal, next_due
from ppos.shared.clock import Clock, new_id
from ppos.shared.errors import ConflictError, NotFoundError

EDITABLE = frozenset({"name", "kind", "due_on", "every_months", "remind_days", "cost", "note"})


class RenewalService:
    def __init__(self, uow: UnitOfWorkFactory, clock: Clock) -> None:
        self._uow = uow
        self._clock = clock

    def today(self) -> date:
        return self._clock.today()

    def all(self) -> list[Renewal]:
        with self._uow.read() as uow:
            return uow.renewals.all()

    def add(self, **values: Any) -> Renewal:
        now = self._clock.now()
        r = Renewal(id=new_id(), created_at=now, updated_at=now, **values)
        with self._uow() as uow:
            uow.renewals.save(r)
            uow.commit()
        return r

    def update(self, renewal_id: str, changes: dict[str, Any]) -> Renewal:
        def change(r: Renewal) -> None:
            before = r.due_on
            for key, value in changes.items():
                if key in EDITABLE and value is not None:
                    setattr(r, key, value)
            if r.due_on != before:  # the same day sent again keeps the 31st
                r.month_day = r.due_on.day
            r.check()

        return self._change(renewal_id, change)

    def renew(self, renewal_id: str, seen_due: date) -> Renewal:
        """``seen_due`` is the day the page showed: a second press must not skip a period."""

        def change(r: Renewal) -> None:
            if r.due_on != seen_due:
                raise ConflictError("this was renewed already")
            today = self._clock.today()
            r.due_on = next_due(r, today)
            if r.kind == "password":
                r.month_day = today.day
            r.renewed_on = today

        return self._change(renewal_id, change)

    def put_back(
        self, renewal_id: str, seen_due: date, due_on: date, month_day: int, renewed_on: date | None
    ) -> Renewal:
        """Undo of ``renew``: the days as they were, unless it changed since."""

        def change(r: Renewal) -> None:
            if r.due_on != seen_due:
                raise ConflictError("it was changed since, so nothing was undone")
            r.due_on, r.month_day, r.renewed_on = due_on, month_day, renewed_on

        return self._change(renewal_id, change)

    def remove(self, renewal_id: str) -> None:
        now = self._clock.now()
        self._change(renewal_id, lambda r: setattr(r, "removed_at", now))

    def restore(self, renewal_id: str) -> Renewal:
        return self._change(renewal_id, lambda r: setattr(r, "removed_at", None), removed=True)

    def _change(
        self, renewal_id: str, change: Callable[[Renewal], None], removed: bool = False
    ) -> Renewal:
        with self._uow() as uow:
            r = uow.renewals.get(renewal_id)
            if r is None or (r.removed_at and not removed):  # another window removed it
                raise NotFoundError("renewal", renewal_id)
            change(r)
            r.updated_at = self._clock.now()
            uow.renewals.save(r)
            uow.commit()
            return r
