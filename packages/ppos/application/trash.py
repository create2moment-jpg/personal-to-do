"""The one rule for emptying a trash list, shared by tasks, notes and Prompt Book pages.

A person looks at a trash list, then presses "Empty trash". Between the two, something may have
changed (another tab, another device): an item restored, another one deleted. The request therefore
names exactly what was shown, as a cutoff plus a count:

* ``until``: the server's own time when it made the list (the list returns it as ``snapshot``).
* ``expect``: how many items were in the trash at or before that time.

The server removes the items deleted at or before ``until`` and never an item deleted later; if
their number is not ``expect`` (something was restored, or restored and deleted again) it refuses
with a 409 and changes nothing. What it did not touch is reported as ``skipped``.

A single "Delete forever" names the item's ``deleted_at`` the same way (``require_same_stamp``).
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from datetime import datetime, timezone

from ppos.shared.errors import ConflictError, ValidationError


def parse_stamp(value: str | datetime) -> datetime:
    """A stored or sent timestamp as an aware UTC datetime (a missing zone means UTC)."""
    try:
        dt = value if isinstance(value, datetime) else datetime.fromisoformat(str(value))
    except ValueError as exc:
        raise ValidationError(f"not a time: {value!r}") from exc
    return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt.astimezone(timezone.utc)


@dataclass(frozen=True)
class EmptyPlan:
    delete: list[str]  # ids to remove, in the order given
    skipped: list[str]  # ids left alone because they were deleted after the list was made


def plan_empty(entries: Iterable[tuple[str, str | datetime]], until: str, expect: int) -> EmptyPlan:
    """What an "Empty trash" may remove, or a ConflictError (and nothing changes) when the trash
    no longer holds exactly the ``expect`` items that were deleted at or before ``until``."""
    cutoff = parse_stamp(until)
    delete: list[str] = []
    skipped: list[str] = []
    for item_id, stamp in entries:
        (delete if parse_stamp(stamp) <= cutoff else skipped).append(item_id)
    if len(delete) != expect:
        raise ConflictError(
            f"the trash changed (it held {len(delete)} items from the list you saw, "
            f"you saw {expect}); look again"
        )
    return EmptyPlan(delete, skipped)


def require_same_stamp(
    item_id: str, actual: str | datetime, expected: str | datetime | None
) -> None:
    """ "Delete forever" on one item: refused when it was restored and deleted again since."""
    if expected is not None and parse_stamp(actual) != parse_stamp(expected):
        raise ConflictError(
            f"{item_id} changed since you looked (it was deleted again); look again"
        )
