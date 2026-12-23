"""A parsed search as safe FTS5 text.

Plain words match by their beginning, all of them. ``"exact words"`` must stand together in that
order; ``-word`` (or ``-"two words"``) leaves out what has it. Everything the user typed reaches the
index only as quoted words, so no input is an operator or a syntax error.
"""

from __future__ import annotations

import re

from ppos.domain.search_query import SearchQuery, Term, parse

_TIMES = re.compile(r"(?<=\d) ?[xX] ?(?=\d)")


def phrase(term: Term) -> str:
    """A term as FTS5 text: whole words if exact or left out, else the beginning of a word."""
    # a half-typed "-wor" must not take away "workshop"
    end = "" if term.quoted or term.minus else "*"
    typed = " ".join(term.words)
    signed = _TIMES.sub(" ", typed)  # with a "×", which is no letter to the index
    if signed == typed:
        return f'"{typed}"{end}'
    return f'("{typed}"{end} OR "{signed}"{end})'


def match_of(query: SearchQuery) -> str:
    """What the index is asked for, or "" when no word is wanted."""
    parts = [phrase(t) for t in query.wanted]
    # words side by side are all wanted; the index does not read that next to a bracket
    wanted = (" AND " if any(p.startswith("(") for p in parts) else " ").join(parts)
    if not wanted or not query.left_out:
        return wanted
    return f"({wanted}) NOT ({left_out_of(query)})"


def left_out_of(query: SearchQuery) -> str:
    return " OR ".join(phrase(t) for t in query.left_out)


def to_fts_query(text: str) -> str:
    """The words of the text only (operators are not words), or "" when there is nothing."""
    return match_of(parse(text))


def has_operators(text: str) -> bool:
    """Does the text ask for more than plain words?"""
    return parse(text).has_operators
