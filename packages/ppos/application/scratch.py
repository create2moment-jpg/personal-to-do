"""Scratchpad use cases: pads that keep drafts and copied commands, and never lose a word.

Saves are revisioned: a change based on an older revision is refused with the pad as it is
now, so two windows editing one pad never overwrite each other (the client keeps both texts).
Closing a pad archives it; untouched pads are archived after STALE_DAYS. Nothing is ever removed
automatically: a deleted pad stays in "Recently deleted" until the owner picks "Delete forever"
or "Empty" (only a pad that never held any text is dropped without a trace). Pad text is never
indexed, searched globally or sent to AI.
"""

from __future__ import annotations

import math
import re
from datetime import datetime, timedelta

from ppos.application.ports import UnitOfWork, UnitOfWorkFactory
from ppos.application.trash import plan_empty, require_same_stamp
from ppos.domain.scratch import (
    STALE_DAYS,
    ScratchPad,
    check_body,
    clean_title,
)
from ppos.shared.clock import Clock, new_id
from ppos.shared.errors import ConflictError, NotFoundError, ValidationError

_ID_MAX = 80
_ID_OK = re.compile(r"^[A-Za-z0-9_-]{1,80}$")
RESERVED_IDS = frozenset(
    {"trash", "archive", "state", "search"}
)  # words the routes use after /api/scratch/


class ScratchConflictError(ConflictError):
    """The pad changed since the caller last saw it; ``current`` is the pad as it is now."""

    def __init__(self, current: ScratchPad) -> None:
        super().__init__(
            f"This pad was changed somewhere else (revision {current.rev}). "
            "Nothing was overwritten."
        )
        self.current = current


class ScratchService:
    def __init__(self, uow_factory: UnitOfWorkFactory, clock: Clock) -> None:
        self._uow = uow_factory
        self._clock = clock

    # reading ------------------------------------------------------------
    def open_pads(self) -> list[ScratchPad]:
        self.archive_stale()
        with self._uow.read() as uow:
            return uow.scratch.open_pads()

    def archived(
        self, query: str = "", limit: int = 200, after: tuple[datetime, str] | None = None
    ) -> tuple[list[ScratchPad], int]:
        """A page of closed pads (newest first) and how many match in all."""
        with self._uow.read() as uow:
            return (
                uow.scratch.archived(query, max(1, min(limit, 500)), after),
                uow.scratch.archived_count(query),
            )

    def get(self, pad_id: str) -> ScratchPad:
        with self._uow.read() as uow:
            return self._live(uow, pad_id)

    def trashed(
        self, limit: int = 50, after: tuple[datetime, str] | None = None
    ) -> tuple[list[ScratchPad], int]:
        with self._uow.read() as uow:
            return (
                uow.scratch.trashed(max(1, min(limit, 200)), after),
                uow.scratch.trash_count(),
            )

    # writing ------------------------------------------------------------
    def create(
        self,
        pad_id: str | None = None,
        title: str = "",
        body: str = "",
        position: float | None = None,
    ) -> tuple[ScratchPad, bool]:
        """A new pad. With a client-chosen id this is idempotent: asking again returns the pad
        that exists (``False``: not created now), so a lost answer can simply be retried."""
        check_body(body)
        if pad_id is not None and (not _ID_OK.match(pad_id) or pad_id.lower() in RESERVED_IDS):
            raise ValidationError(
                "the pad id may use letters, digits, - and _ (1 to 80), and not be a reserved word"
            )
        if position is not None and not math.isfinite(position):
            raise ValidationError("the position must be a finite number")
        now = self._clock.now()
        with self._uow() as uow:
            if pad_id is not None:
                found = uow.scratch.get(pad_id)
                if found is not None:
                    if found.deleted_at is not None:
                        raise ConflictError("This pad was deleted. Restore it or start a new one.")
                    return found, False
            pad = ScratchPad(
                pad_id or new_id(),
                clean_title(title),
                body,
                position if position is not None else uow.scratch.last_position() + 1,
                now,
                now,
            )
            uow.scratch.add(pad)
            uow.commit()
            return pad, True

    def update(
        self,
        pad_id: str,
        *,
        title: str | None = None,
        body: str | None = None,
        position: float | None = None,
        expected_rev: int | None = None,
        expected_stamp: datetime | None = None,
    ) -> ScratchPad:
        """Change the text, the title or the place of a pad. Text and title need ``expected_rev``
        (the revision the caller's copy is based on); a stale one raises ScratchConflictError."""
        text_change = title is not None or body is not None
        if text_change and expected_rev is None:
            raise ValidationError("say which revision this change is based on (expected_rev)")
        if body is not None:
            check_body(body)
        with self._uow() as uow:
            pad = self._live(uow, pad_id)
            self._check(pad, expected_rev, expected_stamp)
            changed = False
            if title is not None and clean_title(title) != pad.title:
                pad.title = clean_title(title)
                changed = True
            if body is not None and body != pad.body:
                pad.body = body
                changed = True
            if changed:  # touching a pad is what keeps it open: an archived pad edited comes back
                pad.updated_at = self._clock.now()
                pad.archived_at = None
                pad.rev += 1
            if position is not None and not math.isfinite(position):
                raise ValidationError("the position must be a finite number")
            if position is not None and position != pad.position:
                pad.position = position
                changed = True
            if changed:
                uow.scratch.save(pad)
                uow.commit()
            return pad

    def archive(
        self, pad_id: str, expected_rev: int | None = None, expected_stamp: datetime | None = None
    ) -> ScratchPad:
        with self._uow() as uow:
            pad = self._live(uow, pad_id)
            self._check(pad, expected_rev, expected_stamp)
            if pad.archived_at is None:
                pad.archived_at = self._clock.now()
                pad.rev += 1
                uow.scratch.save(pad)
                uow.commit()
            return pad

    def unarchive(
        self, pad_id: str, expected_rev: int | None = None, expected_stamp: datetime | None = None
    ) -> ScratchPad:
        with self._uow() as uow:
            pad = self._live(uow, pad_id)
            self._check(pad, expected_rev, expected_stamp)
            if pad.archived_at is not None:
                pad.archived_at = None
                pad.updated_at = (
                    self._clock.now()
                )  # opened again = touched: not archived again at once
                pad.position = uow.scratch.last_position() + 1
                pad.rev += 1
                uow.scratch.save(pad)
                uow.commit()
            return pad

    def delete(self, pad_id: str) -> None:
        now = self._clock.now()
        with self._uow() as uow:
            pad = self._live(uow, pad_id)
            pad.deleted_at = now
            pad.rev += 1
            uow.scratch.save(pad)
            uow.commit()

    def restore(self, pad_id: str) -> ScratchPad:
        """Bring a deleted pad back (as an open pad, at the end)."""
        with self._uow() as uow:
            pad = uow.scratch.get(pad_id)
            if pad is None or pad.deleted_at is None:
                raise NotFoundError("deleted pad", pad_id)
            pad.deleted_at = None
            pad.archived_at = None
            pad.updated_at = self._clock.now()
            pad.position = uow.scratch.last_position() + 1
            pad.rev += 1
            uow.scratch.save(pad)
            uow.commit()
            return pad

    # housekeeping -------------------------------------------------------
    def archive_stale(self) -> int:
        """Pads untouched for STALE_DAYS are archived; one that never held text just goes."""
        now = self._clock.now()
        with self._uow.read() as uow:  # a plain read: the write lock only when there is work
            if not uow.scratch.stale(now - timedelta(days=STALE_DAYS)):
                return 0
        with self._uow() as uow:
            old = uow.scratch.stale(now - timedelta(days=STALE_DAYS))
            for pad in old:
                if pad.body == "" and pad.title == "":  # it never held any text
                    uow.scratch.purge(pad.id)
                else:  # revision unchanged: an open window can still save into it (that reopens it)
                    pad.archived_at = now
                    uow.scratch.save(pad)
            if old:
                uow.commit()
            return len(old)

    def delete_forever(self, pad_id: str, deleted_at: str | None = None) -> None:
        """Remove a pad that is in "Recently deleted" for good (the owner asked). ``deleted_at``:
        the stamp the list showed; 409 when it was restored and deleted again since."""
        with self._uow() as uow:
            pad = uow.scratch.get(pad_id)
            if pad is None or pad.deleted_at is None:
                raise NotFoundError("deleted pad", pad_id)
            require_same_stamp(pad_id, pad.deleted_at, deleted_at)
            uow.scratch.purge(pad_id)
            uow.wipe()
            uow.commit()

    def empty_trash(self, until: str, expect: int) -> dict[str, int]:
        """Remove the pads the list showed (see ``application.trash``): deleted at or before
        ``until``, only while there are still ``expect`` of them; later ones stay."""
        with self._uow() as uow:
            plan = plan_empty(uow.scratch.trash_stamps(), until, expect)
            uow.scratch.purge_ids(plan.delete)
            if plan.delete:
                uow.wipe()
            uow.commit()
            return {"removed": len(plan.delete), "skipped": len(plan.skipped)}

    def state(self, pad_id: str) -> tuple[str, ScratchPad | None]:
        """open, archived, deleted or missing: where a pad is now (with the pad)."""
        with self._uow.read() as uow:
            pad = uow.scratch.get(pad_id)
            if pad is None:
                return "missing", None
            return ("deleted" if pad.deleted_at else "archived" if pad.archived_at else "open"), pad

    # internals ----------------------------------------------------------
    @staticmethod
    def _check(pad: ScratchPad, rev: int | None, stamp: datetime | None) -> None:
        """The caller's copy must be the one stored: the revision, and (when given) the stamp, which
        also tells apart two histories that reached the same revision (a restored older backup)."""
        if (rev is not None and rev != pad.rev) or (stamp is not None and stamp != pad.updated_at):
            raise ScratchConflictError(pad)

    @staticmethod
    def _live(uow: UnitOfWork, pad_id: str) -> ScratchPad:
        pad = uow.scratch.get(pad_id)
        if pad is None or pad.deleted_at is not None:
            raise NotFoundError("pad", pad_id)
        return pad
