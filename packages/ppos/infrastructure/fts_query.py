"""What is typed into a search box, as a safe FTS5 query.

Plain words match by their beginning, all of them. ``"exact words"`` must stand together in that
order; ``-word`` (or ``-"two words"``) leaves out what has it. Everything the user typed reaches the
index only as quoted words, so no input is an operator or a syntax error.
"""

from __future__ import annotations

import re

_TOKEN = re.compile(r"\w+", re.UNICODE)
# a quoted part (perhaps with a minus before it) that starts and ends at a space, else the next word
_PART = re.compile(r'(?<!\S)-?"[^"]*"(?!\S)|\S+')
_LIMIT = 12


def _parts(text: str) -> list[tuple[bool, bool, list[str]]]:
    """(left out, quoted, its words) for every part of the text that holds a word."""
    out: list[tuple[bool, bool, list[str]]] = []
    for part in _PART.findall(text):
        minus = part.startswith("-")
        body = part[1:] if minus else part
        quoted = len(body) > 1 and body[0] == '"' and body[-1] == '"'
        words = _TOKEN.findall(body)
        if words:
            out.append((minus, quoted, words))
    return out


def has_operators(text: str) -> bool:
    """Does the text ask for exact words or leave words out?"""
    return any(minus or quoted for minus, quoted, _ in _parts(text))


def to_fts_query(text: str) -> str:
    """The query, or "" when there is nothing to look for (also when words are only left out)."""
    wanted: list[str] = []
    left_out: list[str] = []
    for minus, quoted, words in _parts(text):
        if minus:  # whole words: a half-typed "-wor" must not take away "workshop"
            left_out.append(f'"{" ".join(words[:_LIMIT])}"')
        elif quoted:
            wanted.append(f'"{" ".join(words[:_LIMIT])}"')
        else:
            wanted += [f'"{w}"*' for w in words]
    if not wanted:
        return ""
    query = " ".join(wanted[:_LIMIT])
    return f"({query}) NOT ({' OR '.join(left_out[:_LIMIT])})" if left_out else query
