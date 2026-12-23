"""Earlier versions of a board: when one is kept, how it is stored, and what changed in words."""

from __future__ import annotations

import json
import zlib
from collections import Counter
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field, fields
from datetime import datetime, timedelta
from typing import Any

from ppos.domain.boards import TEXT_KINDS, BoardItem
from ppos.domain.text_format import words_only
from ppos.shared.errors import ValidationError

# Why a version was kept. The first three are decided here, the others are asked for by what is
# about to happen; "import" is the board as it came in, "named" was asked for by the person.
REASONS = ("pause", "work", "delete", "tidy", "draw", "restore", "import", "named")
ASKED = ("tidy", "draw", "restore")  # what an editor may announce with its save

PAUSE = timedelta(minutes=30)  # nothing changed for so long: the next change starts something new
WORK = timedelta(hours=2)  # and without any pause, one after so much work
AGAIN = timedelta(minutes=1)  # the parts of one large deletion, a second Tidy right after the first
MAX_NAME = 80


@dataclass
class BoardVersion:
    board_id: str
    number: int
    made_at: datetime
    reason: str
    items: int
    board_version: int
    name: str = ""
    changes: str = ""
    sealed: bool = False
    content: bytes = field(default=b"", repr=False)  # empty in a list


def version_name(text: str) -> str:
    name = " ".join(text.split())
    if len(name) > MAX_NAME:
        raise ValidationError(f"the name of a version is at most {MAX_NAME} characters")
    return name


def is_large_deletion(deleted: int, there: int) -> bool:
    return deleted >= 20 or (deleted >= 5 and deleted * 4 >= there)


def worth_keeping(
    now: datetime,
    last_edit: datetime,
    since: datetime,
    last_reason: str | None,
    asked: str | None,
    large_deletion: bool,
) -> str | None:
    """Why the board should be kept before it changes, or None. ``last_edit``: its newest item;
    ``since``: when the last version was made, or the board."""
    reason = asked or ("delete" if large_deletion else None)
    if reason:
        # a large change comes in several saves: the later ones, deletions with them, are part of it
        same = reason == last_reason or (reason == "delete" and last_reason in ASKED)
        return None if same and now - since < AGAIN else reason
    if now - since >= PAUSE and now - last_edit >= PAUSE:
        return "pause"
    return "work" if now - since >= WORK else None


# ------------------------------------------------------------------------------ as it is stored
_OWN = ("id", "kind", "x", "y", "w", "h", "z", "text", "color", "style", "ref_type", "ref_id")
FIELDS = (*_OWN, "from_id", "to_id")
_DEFAULT: dict[str, Any] = {
    f.name: {} if f.name == "style" else f.default for f in fields(BoardItem) if f.name in FIELDS
}


def pack_items(items: Sequence[BoardItem]) -> bytes:
    """What is not as in a new item, as JSON, compressed."""
    rows = [
        {k: v for k in FIELDS if (v := getattr(i, k)) != _DEFAULT[k] or k in ("id", "kind")}
        for i in items
    ]
    return zlib.compress(json.dumps(rows, ensure_ascii=False, separators=(",", ":")).encode())


def unpack_items(content: bytes) -> list[dict[str, Any]]:
    """All fields of every item, as plain values: an item that later rules would refuse can still be
    looked at."""
    empty = {k: v for k, v in _DEFAULT.items() if k not in ("id", "kind", "style")}
    return [{"style": {}} | empty | row for row in json.loads(zlib.decompress(content))]


def picture_names(items: Sequence[Mapping[str, Any]]) -> set[str]:
    return {i["text"] for i in items if i["kind"] == "image"}


# ------------------------------------------------------------------------- what changed, in words
_NAMES = {
    "sticky": ("sticky note", "sticky notes"),
    "text": ("text", "texts"),
    "shape": ("shape", "shapes"),
    "frame": ("frame", "frames"),
    "connector": ("arrow", "arrows"),
    "card": ("card", "cards"),
    "drawing": ("drawing", "drawings"),
    "image": ("picture", "pictures"),
    "comment": ("comment", "comments"),
    "table": ("table", "tables"),
}
_PLACE = ("x", "y", "w", "h", "z")
_QUOTES = 2
_LONGEST = 30


def _quote(item: Mapping[str, Any]) -> str:
    if item["kind"] not in TEXT_KINDS:
        return ""
    words = " ".join(words_only(item["text"]).split())
    return words if len(words) <= _LONGEST else f"{words[: _LONGEST - 1].rstrip()}…"


def _group(verb: str, items: Sequence[Mapping[str, Any]]) -> str:
    """'added 3 sticky notes and 1 arrow (“Plan”, “Costs”)'"""
    kinds = Counter(str(i["kind"]) for i in items).most_common()
    counted = [f"{n} {_NAMES.get(k, ('item', 'items'))[n != 1]}" for k, n in kinds]
    if len(counted) > 3:
        rest = sum(n for _, n in kinds[2:])
        counted = [*counted[:2], f"{rest} more"]
    listed = counted[0] if len(counted) == 1 else f"{', '.join(counted[:-1])} and {counted[-1]}"
    said = [q for q in dict.fromkeys(map(_quote, items)) if q][:_QUOTES]
    return f"{verb} {listed}" + (f" ({', '.join(f'“{q}”' for q in said)})" if said else "")


def what_changed(before: Sequence[Mapping[str, Any]], after: Sequence[Mapping[str, Any]]) -> str:
    was = {i["id"]: i for i in before}
    now = {i["id"]: i for i in after}
    added = [i for k, i in now.items() if k not in was]
    removed = [i for k, i in was.items() if k not in now]
    changed: list[Mapping[str, Any]] = []
    moved = 0
    for k, i in now.items():
        old = was.get(k)
        if old is None or old == i:
            continue
        if all(old[f] == i[f] for f in FIELDS if f not in _PLACE):
            moved += 1
        else:
            changed.append(i)
    parts = [
        _group(verb, items)
        for verb, items in (("added", added), ("changed", changed), ("removed", removed))
        if items
    ]
    if moved:
        parts.append(f"moved {moved} item{'' if moved == 1 else 's'}")
    text = "; ".join(parts) or "nothing changed"
    return text[0].upper() + text[1:]


def as_stored(items: Sequence[BoardItem]) -> list[dict[str, Any]]:
    """Items in the form ``unpack_items`` gives, to compare the two."""
    return [{k: getattr(i, k) for k in FIELDS} for i in items]
