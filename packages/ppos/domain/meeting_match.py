"""Which meeting takes the place of which after a calendar entry changed (B-119).

A note is never moved by nearness, only within its calendar week: by itself when the week had one
meeting and has one now; otherwise it may be offered to a meeting the same import made, by the order
in the week, when that week got as many as were cancelled. Anything else is not certain,
and what is not certain stays where it is: a wrong move is worse than none.
"""

from __future__ import annotations

from collections.abc import Sequence
from datetime import tzinfo

from ppos.domain.meetings import Meeting

Weeks = dict[tuple[int, int], list[Meeting]]


def _weeks(meetings: Sequence[Meeting], tz: tzinfo) -> Weeks:
    out: Weeks = {}
    for m in sorted(meetings, key=lambda m: (m.start_at, m.id)):
        year, week, _ = m.start_at.astimezone(tz).isocalendar()
        out.setdefault((year, week), []).append(m)
    return out


def moved_pairs(
    gone: Sequence[Meeting], made: Sequence[Meeting], stayed: Sequence[Meeting], tz: tzinfo
) -> list[tuple[Meeting, Meeting]]:
    """(old, new) pairs certain enough to move a note by itself: a week that had one meeting
    before and has one now. ``gone``: the upcoming meetings the file no longer lists; ``made``:
    the ones this import added; ``stayed``: the ones listed before and now. All of one entry."""
    old, new, same = _weeks(gone, tz), _weeks(made, tz), _weeks(stayed, tz)
    return [
        (old[w][0], new[w][0])
        for w in old
        if len(old[w]) == 1 and len(new.get(w, [])) == 1 and w not in same
    ]


def offered_pairs(
    cancelled: Sequence[Meeting], made: Sequence[Meeting], tz: tzinfo
) -> list[tuple[Meeting, Meeting]]:
    """(old, new) pairs where the old meeting's note may be offered to the new one: ``cancelled``
    by an import and ``made`` by the same one, the same place in the same week, and as many of one
    as of the other in that week. All of one calendar entry."""
    old, new = _weeks(cancelled, tz), _weeks(made, tz)
    same = [w for w in old if len(old[w]) == len(new.get(w, []))]
    return [pair for w in same for pair in zip(old[w], new[w], strict=True)]
