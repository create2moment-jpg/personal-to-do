"""Assistant: retrieval over your own records, rank fusion, and answer checks."""

from __future__ import annotations

import json
import math
import re
from array import array
from dataclasses import dataclass, field
from datetime import date

from ppos.domain.grounding import (
    _BULLET,
    Sentence,
    cite_numbers,
    is_factual,
    is_gap,
    name_candidates,
    source_names,
    split_clauses,
    split_sentences,
    strip_cites,
    verify,
)
from ppos.domain.grounding import NO_ANSWER as _NO_ANSWER

RRF_K = 60  # reciprocal-rank fusion constant (Cormack et al.)

_QUESTION_TEXT = (
    "a an and are as at be by for from has have in into is it its of on or that the this to was "
    "were with what which who whom whose when where why how did do does done my me i we our you "
    "your about any some all can could should would will tell show give find list summarise "
    "summarize decide decided say said there their them they than then"
)
_QUESTION_WORDS = frozenset(_QUESTION_TEXT.split())


def keyword_terms(question: str) -> list[str]:
    """The words worth matching literally: drop question words and very short tokens."""
    words = [w.strip(".") for w in re.findall(r"[\w#@.+-]{2,}", question.lower())]
    out = [w for w in words if len(w) > 1 and w not in _QUESTION_WORDS]
    return list(dict.fromkeys(out))[:8]


@dataclass
class Source:
    """One retrieved passage, numbered for citation in an answer."""

    # note | page | chunk | board | task | meeting | person | goal | review | skill | evidence
    kind: str
    id: str
    title: str
    text: str
    link: str  # view/arg the UI can open, e.g. "notes/<id>"
    n: int = 0  # citation number, assigned when the prompt is built
    via: list[str] = field(default_factory=list)  # "keyword" / "meaning"


def rrf(rankings: list[list[str]], k: int = RRF_K) -> list[tuple[str, float]]:
    """Fuse ranked id lists; an item ranked high in either list rises."""
    score: dict[str, float] = {}
    for ranking in rankings:
        for rank, key in enumerate(ranking):
            score[key] = score.get(key, 0.0) + 1.0 / (k + rank + 1)
    return sorted(score.items(), key=lambda kv: -kv[1])


# --------------------------------------------------------------------------- vectors


def pack(vec: list[float]) -> bytes:
    a = array("f", vec)
    norm = math.sqrt(sum(x * x for x in a)) or 1.0
    return array("f", (x / norm for x in a)).tobytes()  # stored unit-length


def unpack(blob: bytes) -> array[float]:
    a: array[float] = array("f")
    a.frombytes(blob)
    return a


def cosine_top(
    query: list[float], vectors: list[tuple[str, bytes]], k: int
) -> list[tuple[str, float]]:
    """Top-k by cosine similarity (vectors are stored normalised)."""
    q = unpack(pack(query))
    scored = []
    for key, blob in vectors:
        v = unpack(blob)
        if len(v) != len(q):
            continue  # a different embedding model; ignored until re-indexed
        scored.append((key, sum(a * b for a, b in zip(q, v, strict=True))))
    scored.sort(key=lambda kv: -kv[1])
    return scored[:k]


# --------------------------------------------------------------------------- answers

NO_ANSWER = _NO_ANSWER


@dataclass(frozen=True)
class AnswerCheck:
    cited: list[int]  # valid source numbers used, in order of first use
    invalid: list[int]  # numbers that do not exist
    sentences: list[Sentence] = field(default_factory=list)
    factual: int = 0  # sentences that make a claim about your records
    cited_sentences: int = 0  # factual sentences with at least one valid citation
    uncited: int = 0  # factual sentences with no valid citation
    invalid_citations: int = 0  # factual sentences citing a source that does not exist
    number_missing: int = 0  # a number/date in the sentence is in none of its cited sources
    shared: int = 0  # plain sentences covered only by the citation ending their line (not counted)

    @property
    def attention(self) -> int:
        """Sentences with a structural problem (the only ones highlighted)."""
        return self.uncited + self.invalid_citations + self.number_missing


_PRONOUN_START = re.compile(
    r"^[\s#>*_`\-•]*(?:he|she|they|him|her|them|his|hers|their|theirs)\b", re.I
)


# a pronoun for a person anywhere in the sentence ("During that meeting she approved it")
_PRONOUN_ANY = re.compile(r"\b(?:he|she|they|him|her|them|his|hers|their|theirs)\b", re.I)


def _has_claim_detail(piece: str, known: frozenset[str]) -> bool:
    """A name, a number or a pronoun standing for a person ("She vetoed it"): the parts of a
    sentence a citation elsewhere cannot vouch for."""
    plain = strip_cites(piece)
    return (
        bool(re.search(r"\d", plain))
        or bool(name_candidates(plain, known))
        or bool(_PRONOUN_START.match(plain))
        or bool(_PRONOUN_ANY.search(plain))
    )


def _inherit(pieces: list[str]) -> list[tuple[int, ...] | None]:
    """The citation ending a line, for that line's earlier bare sentences.

    Only a sentence that names nobody and states no number may share it (see
    ``check_answer``): "Priya approved it. You met on 3 December [2]." cites nothing for
    the first sentence.
    """
    cites = [tuple(cite_numbers(p)) for p in pieces]
    out: list[tuple[int, ...] | None] = [None] * len(pieces)
    i = 0
    while i < len(pieces):
        j = i
        while j + 1 < len(pieces) and "\n" not in pieces[j][len(pieces[j].rstrip()) :]:
            j += 1
        # pieces i..j are one line; the line's last citation applies to its bare sentences
        tail = cites[j]
        bullet = _BULLET.match(pieces[i]) is not None
        if tail and not bullet:
            for k in range(i, j):
                if not cites[k]:
                    out[k] = tail
        i = j + 1
    return out


def check_answer(
    text: str,
    n_sources: int,
    source_texts: list[str] | None = None,
    names: frozenset[str] = frozenset(),
    today: date | None = None,
) -> AnswerCheck:
    """Check the answer sentence by sentence — structure only, never "is it true".

    A factual sentence needs a valid citation ([5], [1, 5], [1][5], [^5], (source 5)); a
    citation ending a line covers that line's earlier sentences only when they name nobody and
    state no number (those are counted apart, never as "cited"). When ``source_texts`` is given,
    every number, date and time in a cited sentence must appear in one of the cited
    sources (see ``ppos.domain.grounding``), and the best-matching source sentence of
    each cited source is returned for the person to read. Nothing is called verified.
    """
    seen: list[int] = []
    bad: list[int] = []
    out: list[Sentence] = []
    factual = cited_n = uncited = invalid_n = missing = shared_n = 0
    known = names | (source_names(source_texts) if source_texts else frozenset())
    pieces = split_sentences(text)
    inherited = _inherit(pieces)
    for piece, inherit in zip(pieces, inherited, strict=True):
        nums = cite_numbers(piece)
        valid = tuple(dict.fromkeys(n for n in nums if 1 <= n <= n_sources))
        wrong = tuple(dict.fromkeys(n for n in nums if not 1 <= n <= n_sources))
        for n in nums:
            target = seen if 1 <= n <= n_sources else bad
            if n not in target:
                target.append(n)
        shares = False
        if not valid and inherit and not _has_claim_detail(piece, known):
            valid = tuple(n for n in inherit if 1 <= n <= n_sources)
            shares = bool(valid)
        if not is_factual(piece, known):
            out.append(Sentence(piece, valid, "note"))
        elif all(is_gap(c) for c in split_clauses(piece)):
            out.append(Sentence(piece, valid, "note"))  # an honest "your records don't say"
        elif wrong:
            factual += 1
            invalid_n += 1
            shown = ", ".join(f"[{n}]" for n in wrong)
            out.append(Sentence(piece, valid, "invalid_citation", f"{shown} is not a source"))
        elif not valid:
            factual += 1
            uncited += 1
            out.append(Sentence(piece, valid, "uncited", "No source cited"))
        else:
            factual += 1
            if shares:
                shared_n += 1  # not counted as cited: its own words carry no citation
            else:
                cited_n += 1
            if source_texts is None:
                out.append(Sentence(piece, valid, "cited", shared=shares))
                continue
            v = verify(piece, [source_texts[n - 1] for n in valid], known, today=today)
            ev = tuple((valid[i], t) for i, t in v.evidence)
            if v.ok:
                out.append(Sentence(piece, valid, "cited", "", ev, v.derived, shares))
            else:
                missing += 1
                out.append(Sentence(piece, valid, "number_missing", v.reason, ev, v.derived))
    return AnswerCheck(seen, bad, out, factual, cited_n, uncited, invalid_n, missing, shared_n)


def strip_think(text: str) -> str:
    return re.sub(r"<think>.*?</think>", "", text, flags=re.DOTALL).strip()


@dataclass(frozen=True)
class DayPlan:
    top: list[str]  # task ids, most important first (max 3)
    reasons: dict[str, str]
    note: str


def parse_day_plan(text: str, allowed: set[str]) -> tuple[DayPlan, list[str]]:
    """Parse the model's plan; keep only task ids that were offered. Returns (plan, dropped ids)."""
    text = strip_think(text)
    m = re.search(r"\{.*\}", text, re.DOTALL)
    data: dict[str, object] = {}
    if m:
        try:
            loaded = json.loads(m.group(0))
            data = loaded if isinstance(loaded, dict) else {}
        except json.JSONDecodeError:
            data = {}
    top: list[str] = []
    reasons: dict[str, str] = {}
    dropped: list[str] = []
    raw_top = data.get("top")
    for item in raw_top if isinstance(raw_top, list) else []:
        tid = str(item.get("id") if isinstance(item, dict) else item)
        if tid in allowed and tid not in top and len(top) < 3:
            top.append(tid)
            if isinstance(item, dict) and item.get("why"):
                reasons[tid] = " ".join(str(item["why"]).split())[:240]
        elif tid not in allowed:
            dropped.append(tid)
    note = " ".join(str(data.get("note", "")).split())[:400]
    return DayPlan(top, reasons, note), dropped
