"""Random passwords and passphrases (``secrets`` only, never ``random``)."""

from __future__ import annotations

import math
import secrets
from dataclasses import dataclass, field
from itertools import combinations

from ppos.domain.wordlist import WORDS
from ppos.shared.errors import ValidationError

GROUPS: dict[str, str] = {
    "lower": "abcdefghijklmnopqrstuvwxyz",
    "upper": "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
    "digits": "0123456789",
    "symbols": "!#$%&()*+,-./:;<=>?@[]^_{|}~",  # no quotes, backslash or backtick: easy to paste
}
LOOK_ALIKES = frozenset("0Oo1lI|")
MIN_LENGTH, MAX_LENGTH = 8, 128
MIN_WORDS, MAX_WORDS = 4, 12


@dataclass(frozen=True)
class Generated:
    value: str = field(repr=False)
    bits: float  # log2 of the number of equally likely results


def random_password(
    length: int = 20,
    groups: tuple[str, ...] = ("lower", "upper", "digits", "symbols"),
    avoid_look_alikes: bool = False,
) -> Generated:
    """At least one character of each group. Drawn again until that holds (never patched
    afterwards), so every allowed password is equally likely."""
    if not MIN_LENGTH <= length <= MAX_LENGTH:
        raise ValidationError(f"choose a length from {MIN_LENGTH} to {MAX_LENGTH}")
    if not groups or len(set(groups)) != len(groups) or not set(groups) <= set(GROUPS):
        raise ValidationError(f"choose at least one of {', '.join(GROUPS)}")
    sets = [
        "".join(c for c in GROUPS[g] if not (avoid_look_alikes and c in LOOK_ALIKES))
        for g in groups
    ]
    alphabet = "".join(sets)
    while True:
        value = "".join(secrets.choice(alphabet) for _ in range(length))
        if all(any(c in s for c in value) for s in sets):
            return Generated(value, math.log2(_count(length, [len(s) for s in sets])))


def _count(length: int, sizes: list[int]) -> int:
    """How many strings have at least one character of each group (inclusion-exclusion)."""
    total = sum(sizes)
    return sum(
        (-1) ** k * (total - sum(left_out)) ** length
        for k in range(len(sizes) + 1)
        for left_out in combinations(sizes, k)
    )


def random_words(count: int = 6, separator: str = "-") -> Generated:
    if not MIN_WORDS <= count <= MAX_WORDS:
        raise ValidationError(f"choose from {MIN_WORDS} to {MAX_WORDS} words")
    if separator not in ("-", " ", ".", "_"):
        raise ValidationError("choose a hyphen, space, dot or underscore between the words")
    value = separator.join(secrets.choice(WORDS) for _ in range(count))
    return Generated(value, count * math.log2(len(WORDS)))
