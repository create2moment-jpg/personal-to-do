"""A save says what its text was typed over (``base``), so it never replaces a newer one.

The inline fields of every page use it, the last save of a page that is being closed too: there is
no time to look at the server first then. What is refused (409) stays in the browser and is offered
again. Notes, book pages, boards and scratch pads have revisions for this; a field of a task, a week
or a sprint compares the value itself.

The value alone does not tell whether a kept copy arrived: another device may have put the old text
back since. So a save has a key, noted in the history in the transaction that writes: sent again, it
is answered with ``AlreadySavedError``, and a later text of the same typing is compared with what
the last save that arrived left behind.
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Iterable, Mapping
from typing import Any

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


def refuse_stale(
    uow: UnitOfWork,
    base: Mapping[str, Any] | None,
    changes: Mapping[str, Any],
    now: Mapping[str, Any] | object,
) -> None:
    """``now``: what is stored, read in the transaction that writes. The very same text saved twice
    is no conflict: it may be a save whose answer was lost."""
    fields = sorted(set(base or ()) & set(changes))
    stored = {k: _plain(now[k] if isinstance(now, Mapping) else getattr(now, k)) for k in fields}
    wanted = {k: _plain(changes[k]) for k in fields}
    typed_over = {k: _plain((base or {})[k]) for k in fields}
    arrived = False
    if isinstance(base, Base) and base.key and fields:
        if _print_of(uow, base.key) is not None:
            raise AlreadySavedError("this was saved before")
        for key in reversed(base.earlier):
            left = _print_of(uow, key)
            if left is not None:  # that text is what this one was really typed over
                arrived = True
                if stored != wanted and left != _hash(key, stored):
                    raise _changed()
                break
        # the key makes the print of a short (or locked) text unguessable; it is not kept itself
        uow.audit.record(
            "save", _hash(base.key), "saved",
            details={"request": _hash(base.key), "print": _hash(base.key, wanted)},
        )  # fmt: skip
    if not arrived and any(stored[k] not in (typed_over[k], wanted[k]) for k in fields):
        raise _changed()


def _print_of(uow: UnitOfWork, key: str) -> str | None:
    found = uow.audit.request_details("save", _hash(key), "saved", _hash(key))
    return str(found["print"]) if found else None


def _changed() -> ChangedElsewhereError:
    return ChangedElsewhereError(
        "this text was changed elsewhere (another tab or device): reload before saving"
    )
