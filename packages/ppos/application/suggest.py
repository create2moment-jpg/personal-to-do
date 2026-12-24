"""Proposals of the local model before a conversation (B-180, step 4).

The model is shown the lines that stand on the preparation sheet and nothing else, what is locked
taken out of them. It answers with words only: every proposal names the lines it comes from, one
that cannot is dropped, and nothing here writes anything of the owner's. The answer is returned and
forgotten: it is in no table, export or log; the record says only that the model was asked."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, tzinfo
from typing import ClassVar

from ppos.application.ask_veil import Veil, veil_now
from ppos.application.brainstorm import RunTemplate
from ppos.application.ports import UnitOfWork, UnitOfWorkFactory
from ppos.application.preparation import Line, PreparationService, Sheet
from ppos.application.prompt_run import fenced
from ppos.domain import hidden
from ppos.domain.suggest import (
    MOST_FORGOTTEN,
    MOST_QUESTIONS,
    UNTOUCHED_DAYS,
    doubts,
    judges,
    proposals,
    read_answer,
)
from ppos.shared.clock import Clock
from ppos.shared.errors import ConflictError, ValidationError

SHEET_TEMPLATE = "16_prepare/sheet/v1.md"
MOST_LINES = 80  # what a small local model can still keep apart
MOST_CHARS = 9_000
LONG_LINE = 300
_ABOUT = {
    "naming": "names them",
    "point": "open point",
    "agreed": "agreed",
    "box": "meeting notes",
    "blocked": "blocked",
    "next": "next step",
    "talking": "talking point",
    "changed": "changed",
}


@dataclass(frozen=True)
class Source:
    """A line a proposal comes from, as it stands on the screen."""

    key: str  # "": a line of the owner's own
    text: str


@dataclass
class Proposal:
    text: str
    sources: list[Source]
    flag: str = ""  # a number, date or name that its lines do not have


@dataclass
class SheetSuggestion:
    model: str
    sent: int  # lines the model was shown
    not_read: int  # too many to show
    questions: list[Proposal] = field(default_factory=list)
    forgotten: list[Proposal] = field(default_factory=list)
    note: str = ""  # what was left out, and why


@dataclass(frozen=True)
class _Shown:
    said: str  # as the model gets it, without its number
    source: Source
    untouched: bool = False


class Dropped:
    """Why proposals were left out, said in one sentence."""

    WHY: ClassVar[dict[str, str]] = {
        "source": "named no line it comes from",
        "judging": "judged or guessed about a person",
        "locked": "named something locked",
    }

    def __init__(self) -> None:
        self.counts: dict[str, int] = {}

    def add(self, why: str) -> None:
        self.counts[why] = self.counts.get(why, 0) + 1

    def said(self) -> str:
        parts = [f"{n} that {self.WHY[why]}" for why, n in self.counts.items()]
        return f"Left out: {', '.join(parts)}." if parts else ""


def unusable() -> Exception:
    from ppos.ai.provider import AIOutputError

    return AIOutputError("The model's answer could not be used. Nothing was changed: try again.")


class SuggestService:
    def __init__(
        self,
        uow: UnitOfWorkFactory,
        clock: Clock,
        tz: Callable[[], tzinfo],
        run_template: RunTemplate,
        why_not: Callable[[], str],
        model_name: Callable[[], str],
        unlocked: Callable[[], bool],
        preparation: PreparationService,
    ) -> None:
        self._uow = uow
        self._clock = clock
        self._tz = tz
        self._run = run_template
        self.why_not = why_not  # "" when the model may be used
        self.model_name = model_name
        self._unlocked = unlocked
        self._preparation = preparation

    def require(self) -> None:
        if why := self.why_not():
            from ppos.ai.provider import AIUnavailableError

            raise AIUnavailableError(why)

    def _ask(self, template: str, values: dict[str, str]) -> tuple[str, str, str]:
        text, model, ref, _ms = self._run(template, {k: fenced(v) for k, v in values.items()})
        return text, model, ref

    def _record(self, kind: str, ident: str, model: str, ref: str, lines: int) -> None:
        with self._uow() as uow:
            uow.audit.record(
                kind, ident, "ai_propose", actor="ai",
                details={"model": model, "template": ref, "lines": lines},
            )  # fmt: skip
            uow.commit()

    def _still(self, veil: Veil, was_open: bool) -> None:
        """The model may have worked for minutes: what was locked meanwhile must not come back."""
        if was_open and not self._unlocked():
            raise ConflictError("The lock closed while the model worked: ask again.")
        if veil_now(self._uow).has_more_than(veil):
            raise ConflictError("Something was locked while the model worked: ask again.")

    # --- the preparation sheet -------------------------------------------------
    def _day(self, at: datetime) -> date:
        return at.astimezone(self._tz()).date()

    def _touched(self, uow: UnitOfWork, sheet: Sheet, section: str, line: Line) -> date | None:
        """When a line that is still open was last touched; None: done, or not known."""
        if line.done_at or line.tag in ("locked", "changed", "next", "talking", "box"):
            return None
        if line.tag == "own":
            return self._day(line.since) if line.since else None
        if section == "last":
            return sheet.last_day
        if line.kind == "task":
            task = uow.tasks.get(line.id)
            return self._day(task.updated_at) if task else None
        if line.kind == "note":
            note = uow.notes.get(line.id)
            return self._day(note.updated_at) if note else None
        return None

    def _said(self, veil: Veil, heading: str, line: Line, untouched: date | None) -> str:
        about = [veil.scrub(heading)]
        if line.tag == "handed":
            since = f" since {self._day(line.since).isoformat()}" if line.since else ""
            about.append(f"with {veil.scrub(line.who)}{since}")
        elif line.tag == "done" and line.done_at:
            about.append(f"done {self._day(line.done_at).isoformat()}")
        elif line.tag == "own" and line.since:
            about.append(f"noted {self._day(line.since).isoformat()}")
        elif line.tag in _ABOUT:
            about.append(_ABOUT[line.tag])
        if line.due and not line.done_at:
            about.append(f"due {line.due.isoformat()}")
        if untouched:
            about.append(f"untouched since {untouched.isoformat()}")
        return f"({'; '.join(about)}) {veil.scrub(_one(line.text))}"

    def _lines(self, veil: Veil, sheet: Sheet, keys: set[str]) -> list[_Shown]:
        """The lines standing on the sheet: those not left out, and the owner's own of its box.
        Never a locked title's line, and nothing typed for a meeting whose note is locked."""
        out = []
        old = self._clock.today() - timedelta(days=UNTOUCHED_DAYS)
        with self._uow.read() as uow:
            for s in sheet.sections:
                for line in s.lines:
                    if line.key not in keys or line.tag == "locked":
                        continue
                    at = self._touched(uow, sheet, s.key, line)
                    at = at if at and at <= old else None
                    said = self._said(veil, s.title, line, at)
                    out.append(_Shown(said, Source(line.key, line.text), at is not None))
        if sheet.note.state != "locked":
            for raw in sheet.own.split("\n"):
                if text := _one(raw):
                    out.append(_Shown(f"(my own line) {veil.scrub(text)}", Source("", raw.strip())))
        return out

    def sheet(
        self, meeting_id: str | None, person_id: str | None, keys: list[str]
    ) -> SheetSuggestion:
        """Questions and easily forgotten lines, from the lines of ``keys`` as they stand now."""
        self.require()
        was_open = self._unlocked()
        veil = veil_now(self._uow)
        found = self._lines(veil, self._preparation.sheet(meeting_id, person_id), set(keys))
        shown: list[_Shown] = []
        size = 0
        for x in found:
            if len(shown) >= MOST_LINES or size + len(x.said) > MOST_CHARS:
                break
            size += len(x.said)
            shown.append(x)
        if not shown:
            raise ValidationError("there are no lines on the sheet to work from")
        lines = "\n".join(f"[{n}] {x.said}" for n, x in enumerate(shown, 1))
        raw, model, ref = self._ask(SHEET_TEMPLATE, {"lines": lines})
        answer = read_answer(veil.read(raw), "questions", "forgotten")
        if answer is None:
            raise unusable()
        self._still(veil, was_open)
        # what left the sheet meanwhile takes its proposals with it
        now = self._lines(veil, self._preparation.sheet(meeting_id, person_id), set(keys))
        stands = {x.source for x in now}
        known, today = self._known(), self._clock.today()
        dropped = Dropped()
        out = SheetSuggestion(model, len(shown), len(found) - len(shown))
        seen: set[str] = set()
        for key, target, most in (
            ("questions", out.questions, MOST_QUESTIONS),
            ("forgotten", out.forgotten, MOST_FORGOTTEN),
        ):
            for text, numbers in proposals(answer, key):
                if text.casefold() in seen or len(target) >= most:
                    continue
                cited = [shown[n - 1] for n in numbers if 1 <= n <= len(shown)]
                unnamed = not cited or len(cited) != len(numbers)
                if unnamed or (key == "forgotten" and not any(x.untouched for x in cited)):
                    dropped.add("source")
                elif judges(text):
                    dropped.add("judging")
                elif hidden.holds(text):
                    dropped.add("locked")
                elif all(x.source in stands for x in cited):
                    seen.add(text.casefold())
                    flag = doubts(text, [x.said for x in cited], known, today)
                    target.append(Proposal(text, [x.source for x in cited], flag))
        out.note = dropped.said()
        kind, ident = ("meeting", meeting_id) if meeting_id else ("person", person_id)
        self._record(kind, ident or "", model, ref, len(shown))
        return out

    def _known(self) -> list[str]:
        """Names of people and projects on record: one that no cited line has is doubted."""
        with self._uow.read() as uow:
            return [p.name for p in uow.people.find()] + [
                p.name for p in uow.projects.find(include_archived=True)
            ]


def _one(text: str) -> str:
    said = " ".join(text.split())
    return said if len(said) <= LONG_LINE else f"{said[: LONG_LINE - 1]}…"
