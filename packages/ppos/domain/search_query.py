"""One reading of what is typed into a search box.

Plain words, ``"exact words"``, ``-word``, and the operators ``tag:``, ``person:`` and ``in:``
(``person:"Priya Shah"``, ``-tag:old``). Anything that only looks like an operator
(``note:``, ``http:``) is plain text. Nothing typed is ever an error.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, replace

_WORD = re.compile(r"\w+", re.UNICODE)
_VALUE = r'(?:"[^"]*"|[^\s"]*)'
_PART = re.compile(
    rf'(?<!\S)-?(?:tag|person|in):{_VALUE}(?!\S)|(?<!\S)-?"[^"]*"(?!\S)|\S+', re.IGNORECASE
)
_OPERATOR = re.compile(rf"(-?)(tag|person|in):({_VALUE})$", re.IGNORECASE)
MAX_TERMS = 12
# "1920×1080" is read as "1920x1080"; the index is asked for both (see fts_query)
_TIMES = re.compile(r"(?<=\d)(\s?)×(\s?)(?=\d)")


@dataclass(frozen=True)
class Term:
    words: tuple[str, ...]
    quoted: bool = False
    minus: bool = False


@dataclass(frozen=True)
class Filter:
    op: str  # tag, person or in
    value: str  # lower case; a tag without its "#"
    minus: bool = False
    typed: str = ""  # as it was written, for when it turns out to be plain text


@dataclass(frozen=True)
class SearchQuery:
    terms: tuple[Term, ...] = ()
    filters: tuple[Filter, ...] = ()
    cut: bool = False  # more words than are used

    @property
    def wanted(self) -> tuple[Term, ...]:
        return tuple(t for t in self.terms if not t.minus)

    @property
    def left_out(self) -> tuple[Term, ...]:
        return tuple(t for t in self.terms if t.minus)

    @property
    def narrows(self) -> bool:
        """Is there something to look for (words or an operator that asks for something)?"""
        return bool(self.wanted) or any(not f.minus for f in self.filters)

    @property
    def has_operators(self) -> bool:
        return bool(self.filters) or any(t.minus or t.quoted for t in self.terms)

    def as_text(self, f: Filter) -> SearchQuery:
        """The same query with one operator read as the plain words that were typed."""
        words = tuple(_WORD.findall(f.typed))
        terms = (*self.terms, *(Term((w,), minus=f.minus) for w in words))
        return replace(self, terms=terms, filters=tuple(x for x in self.filters if x is not f))


def _is_times(terms: list[Term], i: int) -> bool:
    """The x of ``20 x 30``: a sign, which the text may hold as ``×``."""

    def number(t: Term, at: int) -> bool:
        return not t.quoted and not t.minus and t.words[0][at].isdigit()

    return (
        terms[i] == Term((terms[i].words[0],))
        and terms[i].words[0] in ("x", "X")
        and 0 < i < len(terms) - 1
        and number(terms[i - 1], -1)
        and number(terms[i + 1], 0)
    )


def parse(text: str) -> SearchQuery:
    terms: list[Term] = []
    filters: list[Filter] = []
    for part in _PART.findall(text):
        op = _OPERATOR.match(part)
        if op:
            value = " ".join(op[3].strip('"').split()).lower()
            if op[2].lower() == "tag":
                value = value.lstrip("#")
            if value:  # an operator still being typed asks for nothing yet
                filters.append(Filter(op[2].lower(), value, bool(op[1]), part.lstrip("-")))
            continue
        minus = part.startswith("-")
        body = part[1:] if minus else part
        quoted = len(body) > 1 and body[0] == '"' and body[-1] == '"'
        words = _WORD.findall(_TIMES.sub(r"\1x\2", body))
        if not words:
            continue
        if minus or quoted:
            terms.append(Term(tuple(words[:MAX_TERMS]), quoted, minus))
        else:
            terms += [Term((w,)) for w in words]
    terms = [t for i, t in enumerate(terms) if not _is_times(terms, i)]
    wanted = [t for t in terms if not t.minus]
    left_out = [t for t in terms if t.minus]
    cut = len(wanted) > MAX_TERMS or len(left_out) > MAX_TERMS
    return SearchQuery(
        (*wanted[:MAX_TERMS], *left_out[:MAX_TERMS]), tuple(filters[:MAX_TERMS]), cut
    )
