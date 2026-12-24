"""What stands for something locked in the text a model is shown.

Each locked title gets a placeholder of its own, in signs nobody types, so that it is known for
sure when a model writes it back. What a model proposes is checked for it: a line that holds one is
left out and that is said, and an approved proposal that holds one is refused. What the person saves
themselves is never checked."""

from __future__ import annotations

import re

from ppos.shared.errors import ValidationError

# a model may lose one of the two brackets: the signs together are enough to know it by
_ANY = re.compile(r"⟦\s*¤\s*\d{0,6}\s*⟧?|¤\s*\d{0,6}\s*⟧")
SHOWN = "(locked)"  # what a person reads in its place, on screen only


# the forms a model may make of one. In a pair of brackets, or bare
_INSIDE = r"[*_`\s]*¤\s*(\d{1,6})[*_`\s]*"
_CHANGED = re.compile(
    "|".join(
        [rf"{re.escape(a)}{_INSIDE}{re.escape(b)}" for a, b in ("[]", "()", "⟦⟧", "【】", "{}")]
        # half of a pair that nobody types: it goes with the placeholder, not left standing
        + [r"⟦[*_`\s]*(\d{1,6})[*_`\s]*⟧"]
        + [
            r"⟦[*_` \t]*¤?[ \t]*(\d{1,6})",
            r"【[*_` \t]*¤[ \t]*(\d{1,6})",
            r"¤\s?(\d{1,6})[*_` \t]*[⟧】]",
        ]
        + [r"¤\s?(\d{1,6})"]
    )
)


# as JSON may write them. After an odd number of backslashes the text says the six signs themselves
_ESCAPED = re.compile(r"(?<!\\)((?:\\\\)*)\\u(00a4|27e6|27e7|3010|3011)", re.IGNORECASE)


def forms(text: str) -> set[str]:
    """What in ``text`` could be taken for a changed placeholder: the person's own stays."""
    escapes = {"\\" + m[0].lstrip("\\") for m in _ESCAPED.finditer(text)}
    return {m[0] for m in _CHANGED.finditer(text)} | escapes


def numbers(text: str) -> set[int]:
    return {int(next(g for g in m.groups() if g)) for m in _CHANGED.finditer(text)}


def put_right(answer: str, used: set[int], own: set[str]) -> str:
    """A model's answer with the placeholders it changed a little written as they were. Only those
    that were given to it, and never what stands so in the person's own text."""
    if not used:
        return answer

    def right(m: re.Match[str]) -> str:
        n = int(next(g for g in m.groups() if g))
        return placeholder(n) if n in used and m[0] not in own else m[0]

    answer = _ESCAPED.sub(
        lambda m: m[0] if "\\" + m[0].lstrip("\\") in own else m[1] + chr(int(m[2], 16)), answer
    )
    return _CHANGED.sub(right, answer)


def placeholder(n: int) -> str:
    return f"⟦¤{n}⟧"


def holds(text: str) -> bool:
    return bool(_ANY.search(text))


def shown(text: str) -> str:
    """For what a person only reads. Never for what is saved."""
    return _ANY.sub(SHOWN, text)


def refuse(*texts: str | None) -> None:
    """The last check before an approved proposal of a model is written."""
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
