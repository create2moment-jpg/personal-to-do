"""A save says what its text was typed over (``base``), so it never replaces a newer one.

The inline fields of every page use it, the last save of a page that is being closed too: there is
no time to look at the server first then. What is refused (409) stays in the browser and is offered
again. Notes, book pages, boards and scratch pads have revisions for this; a field of a task, a week
or a sprint compares the value itself.

The value alone does not tell whether a kept copy arrived: another device may have put the old text
back since. So a save has a key, noted in the history in the transaction that writes: sent again, it
is answered with ``AlreadySavedError``, and a later text of the same typing is compared with what
the last save that arrived left behind. Once a save is in, the earlier ones of the same typing are
noted as used too: one of them that is still on its way changes nothing when it comes.
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Callable, Iterable, Mapping
from typing import Any, NamedTuple

from ppos.application.ports import UnitOfWork
from ppos.shared.errors import AlreadySavedError, ChangedElsewhereError


class Base(dict[str, Any]):
    """What each field held when the typing began. ``key``: this save's own; ``earlier``: the keys
    of saves of the same typing whose answer never came, oldest first."""

    def __init__(
        self,
        values: Mapping[str, Any] | None = None,
        key: str | None = None,
        earlier: Iterable[str] = (),
    ) -> None:
        super().__init__(values or {})
        self.key = key
        self.earlier = tuple(earlier)


def _plain(value: Any) -> Any:
    """The same for values that differ only in how they were written down."""
    if value is None:
        return ""
    if isinstance(value, str):
        text = value.strip()
        return text if "\n" in text else " ".join(text.split())
    if isinstance(value, list):
        if all(isinstance(v, str) for v in value):  # tags
            return list(dict.fromkeys(v.strip().lstrip("#").lower() for v in value if v.strip()))
        return [_objective(v) for v in value if _objective(v)[0]]
    return value


def _objective(value: Any) -> tuple[str, bool, str]:
    def get(key: str) -> Any:
        return value.get(key) if isinstance(value, Mapping) else getattr(value, key, None)

    return str(_plain(get("text"))), bool(get("done")), str(_plain(get("emoji")))


def _hash(*parts: object) -> str:
    return hashlib.sha256(json.dumps(parts, default=str).encode()).hexdigest()[:32]


def one_line(text: str) -> str:
    """How titles and names are stored."""
    return " ".join(text.split())


def refuse_stale(
    uow: UnitOfWork,
    item: str,
    base: Mapping[str, Any] | None,
    changes: Mapping[str, Any],
    now: Mapping[str, Any] | object,
    made: Mapping[str, Callable[[str], str]] | None = None,
) -> None:
    """``item``: what is saved ("task:<id>"); a key counts for that and for these fields only.
    ``now``: what is stored, read in the transaction that writes. ``made``: what storing makes of a
    text, by field. The very same text saved twice is no conflict: it may be a save whose answer
    was lost."""
    fields = sorted(set(base or ()) & set(changes))

    def plain(field: str, value: Any) -> Any:
        make = (made or {}).get(field)
        return _plain(make(value) if make and isinstance(value, str) else value)

    stored = {k: _plain(now[k] if isinstance(now, Mapping) else getattr(now, k)) for k in fields}
    wanted = {k: plain(k, changes[k]) for k in fields}
    typed_over = {k: plain(k, (base or {})[k]) for k in fields}
    arrived = as_left = False
    if isinstance(base, Base) and base.key and fields:
        about = (item, fields)
        before = _found(uow, base.key)
        if before is not None:
            same = before.of == _hash(base.key, *about)
            if same and (before.passed or before.left == _hash(base.key, *about, wanted)):
                raise AlreadySavedError("this was saved before")
            raise _changed()  # the key of another save: this text was never written
        unused = []
        for key in base.earlier:
            was = _found(uow, key)
            if was is None:
                unused.append(key)
            elif was.of == _hash(key, *about):  # that text is what this one was really typed over
                arrived = True
                as_left = was.left == _hash(key, *about, stored)
        if arrived and stored != wanted and not as_left:  # the last one that arrived
            raise _changed()
        _note(uow, base.key, about, wanted, passed=False)
        for key in unused:
            _note(uow, key, about, wanted, passed=True)
    if not arrived and any(stored[k] not in (typed_over[k], wanted[k]) for k in fields):
        raise _changed()


class _Found(NamedTuple):
    of: str  # the item and its fields
    left: str  # the text there after that save
    passed: bool  # it had not come when a later save of the same typing did


def _note(
    uow: UnitOfWork, key: str, about: tuple[str, list[str]], text: Mapping[str, Any], passed: bool
) -> None:
    """The key makes the print of a short (or locked) text unguessable; it is not kept itself."""
    details = {"request": _hash(key), "of": _hash(key, *about), "print": _hash(key, *about, text)}
    uow.audit.record("save", _hash(key), "passed" if passed else "saved", details=details)


def _found(uow: UnitOfWork, key: str) -> _Found | None:
    for action in ("saved", "passed"):
        found = uow.audit.request_details("save", _hash(key), action, _hash(key))
        if found:
            return _Found(str(found.get("of")), str(found["print"]), action == "passed")
    return None


def _changed() -> ChangedElsewhereError:
    return ChangedElsewhereError(
        "this text was changed elsewhere (another tab or device): reload before saving"
    )
