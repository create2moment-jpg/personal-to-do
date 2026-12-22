"""Assistant: answers and proposals grounded in your own records.

Retrieval fuses keyword search (always on) with search by meaning (when an
embedding model is configured) using reciprocal-rank fusion. Answers must cite
the numbered sources they were given; plans are proposals you approve.
"""

from __future__ import annotations

import hashlib
import logging
import re
from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, tzinfo
from typing import Any

from ppos.ai.output import clean_improved
from ppos.ai.runtime import AIRuntime
from ppos.application.daily import DayService
from ppos.application.documents import JobRunner
from ppos.application.ports import NoteQuery, TaskQuery, UnitOfWork, UnitOfWorkFactory
from ppos.domain.assistant import (
    DayPlan,
    Source,
    check_answer,
    cosine_top,
    keyword_terms,
    pack,
    parse_day_plan,
    rrf,
    strip_think,
)
from ppos.domain.career import EVIDENCE_KINDS
from ppos.domain.documents import DocStatus
from ppos.domain.grounding import Sentence
from ppos.domain.meetings import Attendance, Meeting, MeetingSeries
from ppos.domain.reviews import period_label
from ppos.domain.tasks import TaskKind, TaskStatus
from ppos.shared.clock import Clock
from ppos.shared.errors import ValidationError

log = logging.getLogger("ppos.assistant")
TemplateRunner = Callable[[str, dict[str, str]], tuple[str, str, str, int]]
ASK_TEMPLATE = "13_meta/ask/v1.md"
REWRITE_TEMPLATE = "02_writing/improve_note/v1.md"
CAPTURE_TEMPLATE = "01_capture/convert/v1.md"
REWRITE_STYLES: dict[str, str] = {
    "clearer": "Make it clearer and easier to read: shorter sentences, plain words, logical order.",
    "shorter": "Make it about half as long: keep every fact and decision, "
    "drop repetition and filler.",
    "structure": "Give it structure: short headings where useful, bullet points for "
    "lists of items, action items as a checklist.",
    "grammar": "Only fix spelling, grammar and punctuation. Change nothing else.",
    "professional": "Make the tone professional and concise, suitable to share with colleagues.",
}
MAX_REWRITE_CHARS = 12_000
PLAN_TEMPLATE = "03_daily/plan_day/v1.md"
MAX_SOURCE_CHARS = 1500
EMBED_BATCH = 16
SEARCHABLE = ("task", "note", "page", "chunk")
# words that say "look at my goals / meetings / reviews" rather than matching text
_GOAL_WORDS = frozenset({"goal", "goals", "objective", "objectives", "okr", "okrs"})
_MEETING_WORDS = frozenset(
    {"meet", "met", "meeting", "meetings", "call", "calls", "sync", "talk", "talked", "spoke"}
)
_REVIEW_WORDS = frozenset({"review", "reviews", "retro", "retrospective"})
_BLOCKED_WORDS = frozenset({"blocked", "blocker", "blockers", "stuck", "waiting"})
_OPEN_WORDS = frozenset({"progress", "overdue", "late", "doing", "ongoing"})
_SKILL_WORDS = frozenset(
    {"skill", "skills", "weakest", "strongest", "gap", "gaps", "level", "levels"}
)
_EVIDENCE_WORDS = frozenset({"evidence", "achievement", "achievements", "strength", "strengths"})
_WEEKDAYS = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")
# "when did I last …", "most recently": rank by date, not by how often a name appears
_LAST_Q = re.compile(
    r"\b(?:last|latest|most\s+recent(?:ly)?|recently|when\s+did\s+(?:i|we))\b", re.I
)
_GENERIC = (
    _GOAL_WORDS
    | _MEETING_WORDS
    | _REVIEW_WORDS
    | _BLOCKED_WORDS
    | _OPEN_WORDS
    | _SKILL_WORDS
    | _EVIDENCE_WORDS
    | {"last", "recent", "latest", "next", "week", "month", "today", "yesterday", "tasks", "task"}
    | {"tomorrow", "recently", "most", "earliest", "upcoming", "coming"}
    | frozenset(_WEEKDAYS)
)
# "what did I decide …": the question words themselves are dropped from the keyword query,
# so the decision notes are fetched on purpose
_DECISION_Q = re.compile(r"\bdecid\w*|\bdecision", re.I)
_DECISION_BODY = re.compile(r"\bdecid\w*|^\s*#{0,6}\s*decisions?\b|\bagreed\b", re.I | re.M)
_SYNC_TITLE = re.compile(r"\b(?:weekly|sync|stand-?up|retro\w*|1:1)\b", re.I)
MEETING_LOOKBACK_DAYS = 365
MEETING_LOOKAHEAD_DAYS = 60


MAX_PINNED = 40  # meetings of the asked day that always reach the answer
_SCHEDULE_LABELS = ("tomorrow", "today", "next week", *_WEEKDAYS)
_PAST_TENSE = re.compile(r"\b(?:did|had|was|were|attended|met|went|happened|discussed)\b")
_FUTURE_TENSE = re.compile(r"\b(?:will|going to|upcoming|coming|planned|scheduled|do i have)\b")
# "was scheduled for Friday", "were planned": the past of a plan, so not a future cue
_WAS_PLANNED = re.compile(
    r"\b(?:was|were|had been)\s+(?:\w+\s+)?(?:scheduled|planned|booked)\b|\bwhat\s+was\s+on\b"
)


def time_window(question: str, today: date) -> tuple[date, date, str] | None:
    """ "last week", "this month", "yesterday" … → (first day, last day, label); None if absent."""
    q = question.lower()
    monday = today - timedelta(days=today.weekday())
    if "last week" in q or "past week" in q:
        if today.weekday() == 6:  # on Sunday the week that just ended is this one
            return monday, today, "last week"
        return monday - timedelta(days=7), monday - timedelta(days=1), "last week"
    if "this week" in q:
        return monday, monday + timedelta(days=6), "this week"
    if "next week" in q:
        return monday + timedelta(days=7), monday + timedelta(days=13), "next week"
    if "yesterday" in q:
        y = today - timedelta(days=1)
        return y, y, "yesterday"
    if "tomorrow" in q:
        t = today + timedelta(days=1)
        return t, t, "tomorrow"
    if "today" in q:
        return today, today, "today"
    named = re.search(r"\b(last\s+|next\s+|on\s+|this\s+)?(" + "|".join(_WEEKDAYS) + r")\b", q)
    if named:  # "on Friday" is the coming one (today counts), "last Friday" the one just gone
        wd = _WEEKDAYS.index(named.group(2))
        lead = (named.group(1) or "").strip()
        if lead == "last":
            d = today - timedelta(days=(today.weekday() - wd) % 7 or 7)
        elif (
            lead != "next"
            and _PAST_TENSE.search(q)
            and not _FUTURE_TENSE.search(_WAS_PLANNED.sub(" ", q))
        ):
            # "did I have on Friday": the Friday that has gone by (today, if today is that day)
            d = today - timedelta(days=(today.weekday() - wd) % 7)
        else:
            d = today + timedelta(days=(wd - today.weekday()) % 7)
        return d, d, named.group(2)
    first = today.replace(day=1)
    if "last month" in q or "past month" in q:
        end = first - timedelta(days=1)
        return end.replace(day=1), end, "last month"
    if "this month" in q:
        nxt = (first + timedelta(days=32)).replace(day=1)
        return first, nxt - timedelta(days=1), "this month"
    return None


@dataclass
class IndexStatus:
    model: str  # "" = search by meaning is off
    indexed: int
    total: int
    running: bool
    error: str | None = None


@dataclass
class Answer:
    question: str
    text: str
    sources: list[Source]
    cited: list[int]
    invalid: list[int]
    model: str
    semantic: bool
    sentences: list[Sentence] = field(default_factory=list)  # each sentence, flagged if needed
    factual: int = 0  # sentences that make a claim about your records
    cited_sentences: int = 0  # ... of which cite a valid source
    uncited: int = 0  # factual sentences without a valid citation
    invalid_citations: int = 0  # factual sentences citing a source that does not exist
    number_missing: int = 0  # a number or date is in none of the cited sources
    attention: int = 0  # sentences highlighted: uncited + invalid citation + number missing
    shared: int = 0  # plain sentences covered only by the citation ending their paragraph


@dataclass
class Rewrite:
    original: str
    text: str
    style: str
    model: str
    new_numbers: list[str]  # numbers in the rewrite that the original didn't contain
    changes: list[str] = field(default_factory=list)  # other risky changes, in plain words


_NUM_WORDS = re.compile(
    r"\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|twenty|thirty|forty|"
    r"fifty|hundred|thousand|million|once|twice|thrice|half|dozen|double|triple)\b",
    re.I,
)
_NEGATION = re.compile(
    r"\b(not|no|never|none|nothing|nobody|cannot|without|n't|isn't|aren't|wasn't|weren't|don't|"
    r"doesn't|didn't|won't|can't|couldn't|shouldn't|wouldn't|haven't|hasn't|hadn't)\b|n't\b",
    re.I,
)
_SENTENCE_END = re.compile(r"[.!?](?:\s|$)|\n\s*\n")
_CURRENCY = re.compile(r"[€$£¥]|\b(?:eur|euros?|usd|dollars?|gbp|pounds?|yen)\b", re.I)
_CURRENCY_SIGN = {
    "eur": "€",
    "euro": "€",
    "usd": "$",
    "dollar": "$",
    "gbp": "£",
    "pound": "£",
    "yen": "¥",
}
# A full name ("Wednesday", any case) or a CAPITALISED short form ("Wed", "Sat"): the
# lowercase words "sat", "sun", "wed" and "mon" are ordinary words ("I sat with Marcus").
_WEEKDAY = re.compile(
    r"\b(?:((?i:mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)day)s?\b"
    r"|(Mon|Tues?|Wed|Thu(?:rs?)?|Fri|Sat|Sun)\b(?!\.\w))"
)
_DIRECTION = re.compile(
    r"\b(before|after|earlier|later|until|till|since|prior to|following)\b", re.I
)
# words that say how sure or how exact a statement is: swapping one changes what is claimed
_HEDGE = re.compile(
    r"\b(about|around|roughly|approximately|approx|nearly|almost|exactly|precisely|maybe|perhaps|"
    r"probably|possibly|likely|might|could|think|thinks|thought|believe|believes|suspect|suspects|"
    r"know|knows|knew|certainly|definitely|always|usually|sometimes|must|should|only|at least|"
    r"at most|up to)\b",
    re.I,
)
_HEDGE_BASE = {
    "thinks": "think",
    "thought": "think",
    "believes": "believe",
    "suspects": "suspect",
    "knows": "know",
    "knew": "know",
    "approx": "about",
    "approximately": "about",  # these say the same thing: swapping one for another is not a change
    "around": "about",
    "roughly": "about",
}


def _currencies(text: str) -> set[str]:
    out = set()
    for m in _CURRENCY.findall(text):
        w = m.lower().rstrip("s") if len(m) > 1 else m
        out.add(_CURRENCY_SIGN.get(w, m))
    return out


def _weekdays(text: str) -> set[str]:
    return {(m.group(1) or m.group(2)).lower()[:3] for m in _WEEKDAY.finditer(text)}


def _changed(words_a: list[str], words_b: list[str]) -> list[str]:
    a, b = Counter(words_a), Counter(words_b)
    return sorted(((a - b) + (b - a)).keys())


def rewrite_changes(original: str, out: str, style: str) -> list[str]:
    """Risky changes a rewrite made that are easy to miss; structural, never a judgement."""
    from ppos.domain.grounding import name_candidates

    notes: list[str] = []
    a = {w.lower() for w in _NUM_WORDS.findall(original)}
    b = {w.lower() for w in _NUM_WORDS.findall(out)}
    if a != b:
        notes.append("number words changed (" + ", ".join(sorted(a ^ b)) + ")")
    new_names = sorted(name_candidates(out, mid=True) - name_candidates(original, mid=True))
    lost_names = sorted(name_candidates(original, mid=True) - name_candidates(out, mid=True))
    if new_names or lost_names:
        notes.append("names changed (" + ", ".join(new_names + lost_names) + ")")
    if len(_NEGATION.findall(original)) != len(_NEGATION.findall(out)):
        notes.append("a negation (not, no, never) was added or removed")
    cur_a, cur_b = _currencies(original), _currencies(out)
    if cur_a != cur_b:
        notes.append("a currency changed (" + ", ".join(sorted(cur_a ^ cur_b)) + ")")
    day_a, day_b = _weekdays(original), _weekdays(out)
    if day_a != day_b:
        notes.append("a weekday changed (" + ", ".join(sorted(day_a ^ day_b)) + ")")
    dir_diff = _changed(
        [w.lower() for w in _DIRECTION.findall(original)],
        [w.lower() for w in _DIRECTION.findall(out)],
    )
    if dir_diff:
        notes.append("before / after wording changed (" + ", ".join(dir_diff) + ")")
    hedge_diff = _changed(
        [_HEDGE_BASE.get(w.lower(), w.lower()) for w in _HEDGE.findall(original)],
        [_HEDGE_BASE.get(w.lower(), w.lower()) for w in _HEDGE.findall(out)],
    )
    if hedge_diff:
        notes.append("how sure or exact it sounds changed (" + ", ".join(hedge_diff) + ")")
    before, after = len(_SENTENCE_END.findall(original)), len(_SENTENCE_END.findall(out))
    if after < before and style != "shorter":
        notes.append(f"{before - after} sentence(s) were dropped")
    if style == "grammar":
        ow, nw = original.lower().split(), out.lower().split()
        kept = sum(1 for w in nw if w in set(ow))
        if nw and (len(nw) - kept) / len(nw) > 0.1:
            notes.append("more than a tenth of the words changed")
    return notes


def _numbers(text: str) -> list[str]:
    import re

    return [n.replace(",", ".") for n in re.findall(r"\d+(?:[.,]\d+)?", text)]


@dataclass
class PlanProposal:
    day: date
    plan: DayPlan
    dropped: list[str]
    candidates: dict[str, str]  # id -> title, for display
    model: str
    capacity_minutes: int = 0
    meeting_minutes: int = 0
    current_top: list[str] = field(default_factory=list)


@dataclass
class _Record:
    key: str
    source: Source
    pinned: bool = False  # a schedule question's own day: always among the sources


def _record(kind: str, oid: str, title: str, text: str, link: str) -> _Record:
    src = Source(kind, oid, title, " ".join(text.split())[:MAX_SOURCE_CHARS], link)
    return _Record(f"{kind}:{oid}", src)


def _word_set(text: str) -> set[str]:
    return set(re.findall(r"[\w#@+-]{2,}", text.lower()))


def _same(term: str, word: str) -> bool:
    """A question word matches a word in a record: equal, or a shared stem of 4+ letters."""
    if term == word:
        return True
    n = min(len(term), len(word))
    return n >= 4 and term[: n - 1] == word[: n - 1] and abs(len(term) - len(word)) <= 3


def _name_asked(name: str, words: list[str]) -> bool:
    parts = _word_set(name)
    return any(w in parts for w in words)


def _attended(m: Meeting, series: dict[str, MeetingSeries]) -> bool:
    return m.effective_status(series.get(m.series_key or "")) != Attendance.SKIPPED


def _attended_word(m: Meeting, series: dict[str, MeetingSeries]) -> str:
    st = m.effective_status(series.get(m.series_key or ""))
    return {"skipped": "skipped", "partial": "attended part"}.get(st.value, "attended")


class AssistantService:
    def __init__(
        self,
        uow: UnitOfWorkFactory,
        clock: Clock,
        ai: AIRuntime,
        run_template: TemplateRunner,
        jobs: JobRunner,
        days: DayService,
        tz: Callable[[], tzinfo],
    ) -> None:
        self._uow = uow
        self._clock = clock
        self._ai = ai
        self._run = run_template
        self._jobs = jobs
        self._days = days
        self._tz = tz
        self._indexing = False
        self._index_error: str | None = None

    # -- corpus -------------------------------------------------------------------
    def _corpus(self, uow: UnitOfWork) -> dict[str, tuple[str, str]]:
        """key -> (title, text) for everything worth searching by meaning."""
        out: dict[str, tuple[str, str]] = {}
        for n in uow.notes.find(NoteQuery(limit=5000)):
            if not n.locked:  # locked notes are never read by the AI
                out[f"note:{n.id}"] = (n.title, n.body)
        for b in uow.books.books():
            for node in uow.books.nodes(b.id):
                if node.body.strip():
                    out[f"page:{node.id}"] = (node.title, node.body)
        for d in uow.documents.find((DocStatus.READY,)):
            for ch in uow.documents.chunks(d.id):
                out[f"chunk:{ch['id']}"] = (d.title, str(ch["text"]))
        for t in uow.tasks.find(TaskQuery(top_level_only=True, limit=5000)):
            out[f"task:{t.id}"] = (t.title, f"{t.description}\n{t.notes}".strip())
        return out

    # -- index (search by meaning) -------------------------------------------------
    def status(self) -> IndexStatus:
        model = self._ai.embedding_model
        with self._uow.read() as uow:
            total = len(self._corpus(uow))
            indexed = uow.embeddings.count(model) if model else 0
        return IndexStatus(model, min(indexed, total), total, self._indexing, self._index_error)

    def start_index(self) -> IndexStatus:
        if not self._ai.embedding_model:
            raise ValidationError("set an embedding model in Settings → Local AI first")
        if not self._indexing:
            self._indexing = True
            self._jobs.submit("embed-index", self._index_job)
        return self.status()

    def _index_job(self) -> None:
        self.index()

    def index(self) -> int:
        """Embed new or changed items; drop vectors for things that no longer exist."""
        model = self._ai.embedding_model
        self._indexing, self._index_error = True, None
        done = 0
        try:
            if not model:
                return 0
            with self._uow() as uow:
                corpus = self._corpus(uow)
                known = uow.embeddings.hashes(model)
                uow.embeddings.prune(set(corpus))
                uow.commit()
            todo = []
            for key, (title, text) in corpus.items():
                body = f"{title}\n{text}"[:2000]
                h = hashlib.sha256(body.encode()).hexdigest()[:16]
                if known.get(key) != h:
                    todo.append((key, h, body))
            for i in range(0, len(todo), EMBED_BATCH):
                batch = todo[i : i + EMBED_BATCH]
                vectors = self._ai.embed([b for _, _, b in batch])
                with self._uow() as uow:
                    for (key, h, _), vec in zip(batch, vectors, strict=True):
                        uow.embeddings.put(key, model, h, len(vec), pack(vec))
                    uow.commit()
                done += len(batch)
            return done
        except Exception as exc:  # model down, endpoint not enabled …
            log.warning("embedding index stopped: %s", exc)
            self._index_error = str(exc)[:300]
            return done
        finally:
            self._indexing = False

    # -- retrieval -------------------------------------------------------------------
    def search(self, query: str, k: int = 8) -> tuple[list[Source], bool]:
        """Hybrid retrieval. Returns sources and whether search by meaning took part."""
        query = " ".join(query.split())
        if len(query) < 2:
            raise ValidationError("type at least two characters")
        terms = keyword_terms(query)
        with self._uow.read() as uow:
            hits = uow.search.search(" ".join(terms), 30) if terms else []
            if not hits and len(terms) > 1:  # no passage has every word: rank by any of them
                per_term = [
                    [f"{h.entity_type.value}:{h.entity_id}" for h in uow.search.search(t, 15)]
                    for t in terms
                ]
                keyword = [key for key, _ in rrf(per_term)][:30]
            else:
                keyword = [f"{h.entity_type.value}:{h.entity_id}" for h in hits]
            vectors = (
                uow.embeddings.vectors(self._ai.embedding_model) if self._ai.embedding_model else []
            )
        keyword = [kk for kk in keyword if kk.split(":")[0] in SEARCHABLE]
        records = self._records(terms, query)
        extra = [x.key for x in records]
        decisions = self._decision_notes(terms) if _DECISION_Q.search(query) else []
        meaning: list[str] = []
        if vectors:
            try:
                qv = self._ai.embed([query])[0]
                top = cosine_top(qv, vectors, 30)
                best = top[0][1] if top else 0.0
                # scores differ between embedding models: keep what is close to the best match
                cutoff = max(0.1, best * 0.6)
                meaning = [key for key, score in top if score >= cutoff]
            except Exception as exc:  # fall back to keywords only
                log.info("search by meaning unavailable: %s", exc)
        fused = [key for key, _ in rrf([decisions, decisions, keyword, meaning, extra])][:k]
        pinned = [x.key for x in records if x.pinned][
            :MAX_PINNED
        ]  # "today", "on Friday": that day's meetings
        if pinned:
            fused = pinned + [f for f in fused if f not in pinned][: max(0, k - len(pinned))]
        by_key = {x.key: x.source for x in records}
        loaded = {f"{x.kind}:{x.id}": x for x in self._load([f for f in fused if f not in by_key])}
        sources = [
            by_key.get(key) or loaded[key] for key in fused if key in by_key or key in loaded
        ]
        for s in sources:
            key = f"{s.kind}:{s.id}"
            s.via = [
                name
                for name, lst in (("keyword", keyword + extra), ("meaning", meaning))
                if key in lst
            ]
        return sources, bool(meaning)

    def _decision_notes(self, terms: list[str]) -> list[str]:
        """Notes that record decisions, for "what did I decide …": a note with "decided" or a
        Decisions heading in its body, or a recent weekly sync, ranked by how many of the
        question's words it contains (then by how recently it changed)."""
        words = [t for t in terms if t not in _GENERIC]
        now = self._clock.now()
        scored: list[tuple[float, str]] = []
        with self._uow.read() as uow:
            for n in uow.notes.find(NoteQuery(limit=2000)):
                if n.locked or not n.body.strip():
                    continue
                body_words = _word_set(n.body) | _word_set(n.title)
                hits = sum(1 for w in words if any(_same(w, x) for x in body_words))
                records_decisions = bool(_DECISION_BODY.search(n.body))
                recent_sync = bool(_SYNC_TITLE.search(n.title)) and (now - n.updated_at) <= (
                    timedelta(days=60)
                )
                if not (records_decisions or recent_sync) or (words and hits == 0):
                    continue
                age_days = max(0.0, (now - n.updated_at).total_seconds() / 86400)
                scored.append(
                    (hits * 2.0 + (1.5 if records_decisions else 0.5) - min(age_days, 365) / 400,
                     f"note:{n.id}")
                )  # fmt: skip
        return [key for _, key in sorted(scored, key=lambda x: -x[0])[:5]]

    # -- your meetings, people, goals and reviews ----------------------------------------
    def _records(self, terms: list[str], question: str = "") -> list[_Record]:
        """Meetings, people, goals and reviews that match the question, as citeable sources."""
        words = [t for t in terms if t not in _GENERIC]
        want_goals = bool(_GOAL_WORDS & set(terms))
        want_meetings = bool(_MEETING_WORDS & set(terms))
        want_reviews = bool(_REVIEW_WORDS & set(terms))
        want_next = bool({"next", "upcoming", "coming"} & set(terms))

        def score(title: str, body: str, bonus: float = 0.0) -> float:
            t_words, b_words = _word_set(title), _word_set(body)
            pts = 0.0
            for w in words:
                if any(_same(w, x) for x in t_words):
                    pts += 2.0
                elif any(_same(w, x) for x in b_words):
                    pts += 1.0
            return pts + (bonus if pts or bonus >= 1 else 0.0)

        tz = self._tz()
        now = self._clock.now()
        window = time_window(question, self._clock.today())
        found: list[tuple[float, _Record]] = []
        with self._uow.read() as uow:
            people = {p.id: p for p in uow.people.find()}
            meetings = [
                m
                for m in uow.meetings.find(
                    now - timedelta(days=MEETING_LOOKBACK_DAYS),
                    now + timedelta(days=MEETING_LOOKAHEAD_DAYS),
                )
                if not m.cancelled
            ]
            series = uow.meetings.series()
            profiles = {pid: uow.people.profile(pid) for pid in people}
            goals = uow.goals.find()
            reviews = uow.reviews.all()

        def day(d: datetime) -> str:
            return d.astimezone(tz).strftime("%Y-%m-%d %H:%M")

        # people (and what they imply for meetings)
        want_last = bool(_LAST_Q.search(question))
        asked: set[str] = set()
        for pid, p in people.items():
            role, points = profiles[pid]
            mine = sorted((m for m in meetings if pid in m.people_ids), key=lambda m: m.start_at)
            past = [m for m in mine if m.start_at <= now and _attended(m, series)]
            ahead = [m for m in mine if m.start_at > now and not m.source_cancelled]
            sc = score(p.name, f"{role} {points}")
            if sc <= 0:
                continue
            if _name_asked(p.name, words):
                asked.add(pid)
            bits = [f"Person: {p.name}" + (f" ({role})" if role else "") + "."]
            if past:
                bits.append(
                    f"Last met {day(past[-1].start_at)[:10]} ({past[-1].title}); "
                    f"{len(past)} meeting{'s' if len(past) != 1 else ''} or "
                    f"call{'s' if len(past) != 1 else ''} with them in the last year."
                )
            else:
                bits.append("No meetings or calls with them on record.")
            if ahead:
                bits.append(f"Next: {day(ahead[0].start_at)[:10]} ({ahead[0].title}).")
            if points.strip():
                bits.append(f"Talking points: {points.strip()}")
            # a named person's own record always comes along: it says "Last met …" in one line
            boost = (40.0 if want_last else 4.0) if pid in asked else 1.0
            found.append(
                (sc + boost, _record("person", p.id, p.name, " ".join(bits), f"people/{p.id}"))
            )

        # meetings
        last_with_asked: list[tuple[datetime, int]] = []  # "when did I last meet X": by date
        for m in meetings:
            names = [people[i].name for i in m.people_ids if i in people]
            body = f"{m.note} {' '.join(names)}"
            sc = score(m.title, body)
            if any(i in asked for i in m.people_ids):
                sc += 2.0
            in_window = False
            if window is not None:
                d = m.start_at.astimezone(tz).date()
                schedule_q = window[2] in _SCHEDULE_LABELS
                in_window = window[0] <= d <= window[1] and bool(
                    m.note.strip() or want_meetings or schedule_q
                )
                if in_window:
                    # a schedule question ("today", "on Friday") is about that day's meetings:
                    # they outrank the notes that happen to have been touched that day
                    sc += 4.0 if schedule_q else 1.5
            if sc <= 0 and not want_meetings and not in_window:
                continue
            if sc <= 0 and window is not None and not in_window:
                continue  # "tomorrow", "on Friday": that day's meetings, not all of them
            if sc <= 0 and words and not in_window:
                continue  # a specific name/topic was asked for; don't list unrelated meetings
            with_asked = bool(asked) and (
                any(i in asked for i in m.people_ids)
                or any(_name_asked(people[a].name, list(_word_set(m.title))) for a in asked)
            )
            when = "upcoming" if m.start_at > now else _attended_word(m, series)
            text = f"Meeting ({when}) on {day(m.start_at)}, {m.duration_minutes} min: {m.title}."
            if names:
                text += f" With {', '.join(names)}."
            if m.note.strip():
                text += f" Note: {m.note.strip()}"
            # newest first among equal scores — but "next …" wants the soonest one still ahead
            tie = m.start_at.timestamp() / 1e12
            if want_next:
                sc += 1.0 if m.start_at > now and not m.source_cancelled else 0.0
                tie = -tie if m.start_at > now else tie
            elif m.start_at > now and not (window and in_window):
                sc -= 1.5  # "last met", "what did we discuss": what happened, not what is booked
            if want_last and m.start_at > now and not in_window:
                sc -= 4.0  # a booked meeting is not "the last one"
            if want_last and with_asked and m.start_at <= now and _attended(m, series):
                last_with_asked.append((m.start_at, len(found)))
            rec = _record("meeting", m.id, m.title, text, "meetings")
            rec.pinned = in_window and window is not None and window[2] in _SCHEDULE_LABELS
            found.append((sc + tie, rec))
        for rank, (_, idx) in enumerate(sorted(last_with_asked, reverse=True)[:5]):
            found[idx] = (found[idx][0] + 30.0 - rank, found[idx][1])  # newest first, above all

        # goals
        for g in goals:
            sc = score(g.title, g.description, 1.0 if want_goals and g.status == "active" else 0.0)
            if sc <= 0:
                continue
            text = f"Goal ({g.status}, {g.horizon} {g.period}): {g.title}."
            if g.description.strip():
                text += f" {g.description.strip()}"
            found.append((sc, _record("goal", g.id, g.title, text, "goals")))

        # reviews
        for r in reviews:
            label = f"{period_label(r.kind, r.period)} review"
            body = " ".join((r.highlights, r.challenges, r.learnings, r.next_focus))
            sc = score(label, body, 1.0 if want_reviews else 0.0)
            if sc <= 0:
                continue
            text = f"Review {label} ({r.status})."
            for name, val in (
                ("Highlights", r.highlights),
                ("Challenges", r.challenges),
                ("Learnings", r.learnings),
                ("Next focus", r.next_focus),
            ):
                if val.strip():
                    text += f" {name}: {val.strip()}"
            found.append((sc, _record("review", r.id, label, text, f"reviews/{r.id}")))

        self._structured_records(found, words, terms, window, question, tz, score)
        found.sort(key=lambda x: -x[0])
        # a schedule question's own day: every meeting of that day, never cut to five
        out: list[_Record] = [rec for _, rec in found if rec.pinned][:MAX_PINNED]
        per_kind: dict[str, int] = {}
        rest: list[_Record] = []
        for _, rec in found:
            if rec.pinned:
                continue
            if per_kind.get(rec.source.kind, 0) >= 5:
                continue
            per_kind[rec.source.kind] = per_kind.get(rec.source.kind, 0) + 1
            rest.append(rec)
        return out + rest[:12]

    def _structured_records(
        self,
        found: list[tuple[float, _Record]],
        words: list[str],
        terms: list[str],
        window: tuple[date, date, str] | None,
        question: str,
        tz: Any,
        score: Callable[[str, str, float], float],
    ) -> None:
        """Task status (blocked, in progress, overdue), skills, career evidence and notes
        written in a time window — so questions about them have something to cite."""
        tset = set(terms)
        want_blocked = bool(_BLOCKED_WORDS & tset)
        want_skills = bool(_SKILL_WORDS & tset)
        want_evidence = bool(_EVIDENCE_WORDS & tset)
        today = self._clock.today()
        with self._uow.read() as uow:
            tasks = []
            want_late = bool({"overdue", "late"} & tset)
            want_doing = bool({"progress", "doing", "ongoing"} & tset)
            if want_blocked or want_doing:
                wanted = ((TaskStatus.BLOCKED,) if want_blocked else ()) + (
                    (TaskStatus.IN_PROGRESS,) if want_doing else ()
                )
                tasks = uow.tasks.find(TaskQuery(statuses=wanted, limit=40))
            if want_late:
                # the same meaning as Today and Plan my week: planned for a day that has passed;
                # a task that was never scheduled is late when its deadline has passed
                open_statuses = (TaskStatus.PLANNED, TaskStatus.IN_PROGRESS, TaskStatus.BLOCKED)
                tasks += uow.tasks.find(
                    TaskQuery(statuses=open_statuses, scheduled_before=today, limit=200)
                )
                tasks += [
                    t
                    for t in uow.tasks.find(
                        TaskQuery(
                            statuses=(TaskStatus.BACKLOG,),
                            unscheduled_only=True,
                            plannable_only=True,
                            limit=500,
                        )
                    )
                    if t.due_date is not None and t.due_date < today
                ]
            skills = uow.skills.all() if want_skills else []
            ratings = uow.skills.ratings() if want_skills else []
            facts = (
                [f for k in EVIDENCE_KINDS for f in uow.facts.find(kind=k, status="accepted")]
                if want_evidence
                else []
            )
            notes = (
                [
                    n
                    for n in uow.notes.find(NoteQuery(limit=300))
                    if not n.locked and window[0] <= n.updated_at.astimezone(tz).date() <= window[1]
                ]
                if window is not None
                else []
            )
        seen: set[str] = set()
        for t in tasks:
            if t.id in seen:
                continue
            seen.add(t.id)
            text = f"Task ({t.status.value}): {t.title}."
            if t.scheduled_date:
                text += f" Scheduled for {t.scheduled_date.isoformat()}."
            if t.due_date:
                text += f" Due {t.due_date.isoformat()}."
            for extra in (t.description, t.notes):
                if extra.strip():
                    text += f" {extra.strip()}"
            found.append(
                (
                    3.0 + score(t.title, text, 0.0),
                    _record("task", t.id, t.title, text, f"task/{t.id}"),
                )
            )
        latest: dict[str, int] = {}
        for r in sorted(ratings, key=lambda r: r.rated_at):
            latest[r.skill_id] = r.level
        for s in skills:
            lvl = latest.get(s.id)
            text = (
                f"Skill {s.name} ({s.category}): "
                + (f"level {lvl}" if lvl else "not rated yet")
                + (f", target level {s.target_level}" if s.target_level else "")
                + "."
            )
            gap = (s.target_level - lvl) if lvl and s.target_level else 0
            if gap > 0:
                text += f" {gap} level{'s' if gap != 1 else ''} below target."
            found.append(
                (
                    2.0 + gap + score(s.name, text, 0.0),
                    _record("skill", s.id, s.name, text, "skills"),
                )
            )
        for f in facts:
            found.append(
                (
                    2.0 + score(f.statement, f.note, 0.0),
                    _record(
                        "evidence",
                        f.id,
                        f.statement[:80],
                        f"Accepted {f.kind}: {f.statement}",
                        "career",
                    ),
                )
            )
        for n in notes:
            when = n.updated_at.astimezone(tz).date().isoformat()
            text = f"Note updated {when}: {n.title or 'Untitled'}. {n.body}"
            found.append(
                (
                    2.0 + score(n.title, n.body, 0.0),
                    _record("note", n.id, n.title or "Untitled note", text, f"notes/{n.id}"),
                )
            )

    def _load(self, keys: list[str]) -> list[Source]:
        out: list[Source] = []
        with self._uow.read() as uow:
            chunk_ids = [k.split(":", 1)[1] for k in keys if k.startswith("chunk:")]
            chunks = uow.documents.chunk_context(chunk_ids)
            for key in keys:
                kind, _, oid = key.partition(":")
                src: Source | None = None
                if kind == "note" and (n := uow.notes.get(oid)) and not n.locked:
                    src = Source("note", oid, n.title or "Untitled note", n.body, f"notes/{oid}")
                elif kind == "page" and (p := uow.books.get_node(oid)):
                    src = Source("page", oid, p.title or "Prompt", p.body, f"book/{oid}")
                elif kind == "task" and (t := uow.tasks.get(oid)):
                    text = f"Task ({t.status.value}): {t.title}. {t.description} {t.notes}".strip()
                    src = Source("task", oid, t.title, text, f"task/{oid}")
                elif kind == "chunk" and (c := chunks.get(oid)):
                    page = f", p. {c['page_start']}" if c.get("page_start") else ""
                    src = Source(
                        "chunk",
                        oid,
                        f"{c['title']}{page}",
                        str(c.get("text", "")),
                        f"knowledge/{c['document_id']}~{oid}",
                    )
                if src is not None:
                    src.text = " ".join(src.text.split())[:MAX_SOURCE_CHARS]
                    out.append(src)
        return out

    # -- ask -----------------------------------------------------------------------------
    def ask(self, question: str) -> Answer:
        question = " ".join(question.split())
        if len(question) < 3:
            raise ValidationError("ask a question")
        if self._ai.name == "none":
            from ppos.ai.provider import AIUnavailableError

            raise AIUnavailableError(
                "Local AI is off — turn it on in Settings → Local AI. Search below still works."
            )
        sources, semantic = self.search(question, 8)
        if not sources:
            return Answer(
                question,
                "I couldn't find anything about that in your notes, documents, tasks, meetings, "
                "people, goals or prompts.",
                [],
                [],
                [],
                "",
                semantic,
            )
        for i, s in enumerate(sources, start=1):
            s.n = i
        block = "\n\n".join(f"[{s.n}] ({s.kind}) {s.title}\n{s.text}" for s in sources)
        text, model, template, _ = self._run(
            ASK_TEMPLATE,
            {"question": question, "sources": block, "today": self._clock.today().isoformat()},
        )
        answer = strip_think(text)
        with self._uow.read() as uow:
            people = frozenset(
                w.lower() for p in uow.people.find() for w in p.name.replace("-", " ").split()
            )
        check = check_answer(
            answer,
            len(sources),
            [f"{s.title}\n{s.text}" for s in sources],
            people,
            today=self._clock.today(),
        )
        with self._uow() as uow:
            uow.audit.record(
                "assistant",
                "ask",
                "answer",
                actor="ai",
                details={
                    "model": model,
                    "template": template,
                    "sources": len(sources),
                    "uncited": check.uncited,
                    "invalid_citations": check.invalid_citations,
                    "number_missing": check.number_missing,
                },
            )
            uow.commit()
        return Answer(
            question,
            answer,
            sources,
            check.cited,
            check.invalid,
            model,
            semantic,
            check.sentences,
            check.factual,
            check.cited_sentences,
            check.uncited,
            check.invalid_citations,
            check.number_missing,
            check.attention,
            check.shared,
        )

    # -- writing assistant ---------------------------------------------------------------
    def rewrite(self, text: str, style: str) -> Rewrite:
        """Rewrite note text in a style; flags numbers that were not in the original."""
        if style not in REWRITE_STYLES:
            raise ValidationError(f"style must be one of {', '.join(REWRITE_STYLES)}")
        if not text.strip():
            raise ValidationError("select some text or write something first")
        if len(text) > MAX_REWRITE_CHARS:
            raise ValidationError(
                "that's long for one rewrite — select a section (up to 12,000 characters)"
            )
        if self._ai.name == "none":
            from ppos.ai.provider import AIUnavailableError

            raise AIUnavailableError("Local AI is off — turn it on in Settings → Local AI.")
        raw, model, template, _ = self._run(
            REWRITE_TEMPLATE, {"style_instruction": REWRITE_STYLES[style], "text": text}
        )
        out = clean_improved(raw)
        new_numbers = sorted(set(_numbers(out)) - set(_numbers(text)))
        with self._uow() as uow:
            uow.audit.record(
                "note",
                "rewrite",
                style,
                actor="ai",
                details={"model": model, "template": template, "new_numbers": len(new_numbers)},
            )
            uow.commit()
        return Rewrite(text, out, style, model, new_numbers, rewrite_changes(text, out, style))

    # -- AI capture ------------------------------------------------------------------------
    def capture_line(self, text: str) -> tuple[str, str]:
        """Free text -> one capture line (a proposal; the deterministic parser decides)."""
        text = " ".join(text.split())
        if len(text) < 3:
            raise ValidationError("write a few words first")
        if len(text) > 2000:
            raise ValidationError("keep it under 2,000 characters")
        if self._ai.name == "none":
            from ppos.ai.provider import AIUnavailableError

            raise AIUnavailableError("Local AI is off — turn it on in Settings → Local AI.")
        today = self._clock.today()
        raw, model, template, _ = self._run(
            CAPTURE_TEMPLATE,
            {"text": text, "today": today.isoformat(), "weekday": today.strftime("%A")},
        )
        lines = [ln.strip().strip("`").strip('"').strip() for ln in strip_think(raw).splitlines()]
        line = next((ln for ln in lines if ln), "")
        if not line:
            raise ValidationError("the model returned nothing usable — try rephrasing")
        with self._uow() as uow:
            uow.audit.record(
                "capture",
                "ai",
                "convert",
                actor="ai",
                details={"model": model, "template": template},
            )
            uow.commit()
        return line[:500], model

    # -- plan my day -------------------------------------------------------------------
    def plan_day(self, day: date | None = None) -> PlanProposal:
        if self._ai.name == "none":
            from ppos.ai.provider import AIUnavailableError

            raise AIUnavailableError("Local AI is off — turn it on in Settings → Local AI.")
        day = day or self._clock.today()
        view = self._days.today_view(day)
        tz = self._tz()
        open_today = [t for t in view.tasks if not t.is_subtask and t.status != TaskStatus.DONE]
        # only tasks get a time slot: an initiative, epic or story is not a block of work
        candidates = {
            t.id: t
            for t in [*open_today, *view.overdue, *view.due_today_unscheduled]
            if t.kind == TaskKind.TASK
        }
        if not candidates:
            raise ValidationError("nothing open for this day — plan some tasks first")
        lines = []
        for t in candidates.values():
            due = f", due {t.due_date.isoformat()}" if t.due_date else ""
            est = f", {t.estimate_minutes} min" if t.estimate_minutes else ", no estimate"
            late = " (overdue)" if t in view.overdue else ""
            lines.append(
                f"{t.id} | {t.title} | P{int(t.priority)}{est}{due}{late} | {t.status.value}"
            )
        meetings = (
            "\n".join(
                f"- {m.start_at.astimezone(tz).strftime('%H:%M')} {m.title}"
                f" ({m.duration_minutes} min)"
                for m in view.meetings
            )
            or "- none"
        )
        text, model, _template, _ = self._run(
            PLAN_TEMPLATE,
            {
                "day": day.isoformat(),
                "capacity": str(view.capacity.capacity_minutes),
                "objective": view.plan.objective or "(none set)",
                "tasks": "\n".join(lines),
                "meetings": meetings,
            },
        )
        plan, dropped = parse_day_plan(text, set(candidates))
        return PlanProposal(
            day, plan, dropped, {k: v.title for k, v in candidates.items()}, model,
            view.capacity.capacity_minutes, view.time.meeting_minutes if view.time else 0,
            list(view.plan.top_priority_ids),
        )  # fmt: skip

    def apply_plan(self, day: date, top: list[str]) -> list[str]:
        """You approved the proposal: set the day's top priorities (and plan them for that day)."""
        if len(top) > 3:
            raise ValidationError("at most three top priorities")
        with self._uow.read() as uow:
            for tid in top:
                t = uow.tasks.get(tid)
                if t is None:
                    raise ValidationError("a proposed task no longer exists")
        from ppos.application.tasks import TaskService

        tasks = TaskService(self._uow, self._clock)
        for tid in top:
            t = tasks.get(tid)
            if t.scheduled_date != day and t.status != TaskStatus.DONE:
                tasks.move(tid, scheduled_date=day)
        self._days.update_plan(day, {"top_priority_ids": top})
        with self._uow() as uow:
            uow.audit.record("day", day.isoformat(), "apply_ai_plan", details={"top": top})
            uow.commit()
        return top
