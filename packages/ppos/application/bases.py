"""A save says what its text was typed over (``base``), so it never replaces a newer one.

The inline fields of every page use it, the last save of a page that is being closed too: there is
no time to look at the server first then. What is refused (409) stays in the browser and is offered
again. Notes, book pages, boards and scratch pads have revisions for this; a field of a task, a week
or a sprint compares the value itself.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from ppos.shared.errors import ConflictError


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


def refuse_stale(
    base: Mapping[str, Any] | None, changes: Mapping[str, Any], now: Mapping[str, Any] | object
) -> None:
    """``now``: what is stored, read in the transaction that writes. The very same text saved twice
    is no conflict: it may be a save whose answer was lost."""
    for key in set(base or ()) & set(changes):
        stored = _plain(now[key] if isinstance(now, Mapping) else getattr(now, key))
        if stored != _plain((base or {})[key]) and stored != _plain(changes[key]):
            raise ConflictError(
                "this text was changed elsewhere (another tab or device): reload before saving"
            )
