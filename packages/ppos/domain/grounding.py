"""Claim-level grounding: does a cited source actually support the sentence that cites it?

Deliberately lexical and explainable — no model involved. A claim is supported when
enough of its meaningful words (and every number) can be found in what it cites. When
unsure the claim is flagged, never silently accepted.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

from ppos.domain.career import stem, tokens

_NUM = re.compile(r"\d+(?:[.,]\d+)?")
_CITE_ANY = re.compile(r"\[[A-Za-z]?\d{1,3}\]")
_SENTENCE_END = re.compile(r"(?<=[.!?])\s+|\n+")
_BULLET = re.compile(r"^\s*(?:[-*•]|\d+[.)])\s+")
# words that say nothing about the records (so they can't count as support)
_FILLER = frozenset(
    {
        "from",
        "your",
        "records",
        "according",
        "based",
        "sources",
        "source",
        "record",
        "notes",
        "note",
        "tasks",
        "task",
        "found",
        "mentioned",
        "shows",
        "show",
        "said",
        "says",
        "also",
        "however",
        "therefore",
        "overall",
        "summary",
    }
)


def _terms(text: str) -> set[str]:
    return {
        t for t in tokens(_CITE_ANY.sub(" ", text)) if t not in _FILLER and stem(t) not in _FILLER
    }


def numbers(text: str) -> set[str]:
    return {n.replace(",", ".") for n in _NUM.findall(_CITE_ANY.sub(" ", text))}


def supported(claim: str, cited_texts: list[str]) -> bool:
    """True when the cited texts share enough meaningful words with the claim.

    Needs at least one shared word (two when the claim has four or more) and at least
    30% of the claim's words; numbers in the claim must all appear in the sources.
    """
    source = " ".join(cited_texts)
    if numbers(claim) - numbers(source):
        return False
    want = _terms(claim)
    if not want:
        return True  # nothing checkable in it (e.g. "Yes.")
    shared = want & _terms(source)
    need = 1 if len(want) <= 3 else 2
    return len(shared) >= need and len(shared) / len(want) >= 0.3


@dataclass(frozen=True)
class Sentence:
    text: str  # including any [n] markers and trailing space, so segments rejoin exactly
    cites: tuple[int, ...]
    status: str  # cited | uncited | unsupported | note


def split_sentences(text: str) -> list[str]:
    """Split keeping every character, so the pieces concatenate back to ``text``."""
    parts: list[str] = []
    last = 0
    for m in _SENTENCE_END.finditer(text):
        parts.append(text[last : m.end()])
        last = m.end()
    if last < len(text):
        parts.append(text[last:])
    # a citation that landed on its own after the full stop belongs to the sentence before
    merged: list[str] = []
    for p in parts:
        if merged and not _CITE_ANY.sub("", p).strip() and _CITE_ANY.search(p):
            merged[-1] += p
        else:
            merged.append(p)
    return merged


def is_factual(sentence: str) -> bool:
    """Questions, headings and lead-ins make no claim about the records."""
    plain = _BULLET.sub("", _CITE_ANY.sub("", sentence)).strip()
    if not plain or plain.endswith(("?", ":")) or plain.startswith("#"):
        return False
    return len(re.findall(r"[A-Za-z]{2,}", plain)) >= 3
