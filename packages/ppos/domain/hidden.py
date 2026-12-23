"""What stands for something locked in the text a model is shown.

Each locked title gets a placeholder of its own, in signs nobody types, so that it is known for
sure when a model writes it back. Nothing that holds one is ever saved: a proposed line that does
is left out and that is said, and the services that write text refuse it."""

from __future__ import annotations

import re

from ppos.shared.errors import ValidationError

# a model may lose one of the two brackets: the signs together are enough to know it by
_ANY = re.compile(r"⟦\s*¤\s*\d{0,6}\s*⟧?|¤\s*\d{0,6}\s*⟧")
SHOWN = "(locked)"  # what a person reads in its place, on screen only


def placeholder(n: int) -> str:
    return f"⟦¤{n}⟧"


def holds(text: str) -> bool:
    return bool(_ANY.search(text))


def shown(text: str) -> str:
    """For what a person only reads. Never for what is saved."""
    return _ANY.sub(SHOWN, text)


def refuse(*texts: str | None) -> None:
    """The last check before a text is written, in the one place all writers use."""
    if any(t and holds(t) for t in texts):
        raise ValidationError(
            "this text holds a stand-in for something locked: write it in your own words"
        )


def left_out(n: int, what: str = "line") -> str:
    one = n == 1
    return (
        f"{n} {what}{'' if one else 's'} left out: "
        f"{'it names' if one else 'they name'} something locked."
    )
