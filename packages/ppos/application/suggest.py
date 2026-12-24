"""Proposals of the local model before a conversation (B-180, step 4).

The model is shown the lines that stand on the preparation sheet and nothing else, what is locked
taken out of them. It answers with words only: every proposal names the lines it comes from, one
that cannot is dropped, and nothing here writes anything of the owner's. The answer is returned and
forgotten: it is in no table, export or log; the record says only that the model was asked."""

from __future__ import annotations

from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, tzinfo
from typing import ClassVar

from ppos.application.ask_veil import Veil, restore, veil_now
from ppos.application.brainstorm import RunTemplate
from ppos.application.dialogue_period import PeriodService
from ppos.application.dialogues import DialogueService, Opened
from ppos.application.ports import UnitOfWork, UnitOfWorkFactory
from ppos.application.preparation import Line, PreparationService, Sheet
from ppos.application.prompt_run import fenced
from ppos.domain import hidden
from ppos.domain.brainstorm import source_numbers
from ppos.domain.dialogues import ITEM_FIELDS, Item, two_versions
from ppos.domain.suggest import (
    MOST_ASKED_BACK,
    MOST_FORGOTTEN,
    MOST_QUESTIONS,
    UNTOUCHED_DAYS,
    doubts,
    judges,
    lost,
    proposals,
    read_answer,
)
from ppos.shared.clock import Clock
from ppos.shared.errors import ConflictError, ValidationError

SHEET_TEMPLATE = "16_prepare/sheet/v1.md"
SHORTER_TEMPLATE = "16_prepare/shorter/v1.md"
CHANGED_TEMPLATE = "16_prepare/changed/v1.md"
MISSING_TEMPLATE = "16_prepare/missing/v1.md"
MOST_PARTS = 30
LONG_FIELD = 1_500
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


@dataclass
class Shorter:
    field: str  # text | changed | learned | next
    was: str  # the owner's text it was made from: it replaces nothing else
    text: str
    flag: str = ""


@dataclass
class Question:
    text: str
    flag: str = ""


@dataclass(frozen=True)
class Part:
    """A project, goal or feedback of the period: the name is the record's, not the model's."""

    kind: str  # project | goal | note | document
    ref: str
    name: str


@dataclass
class DialogueSuggestion:
    model: str  # "": read from the records, no model was asked
    ask: int = 0  # not allowed yet: how many lines would go; nothing was sent
    shorter: list[Shorter] = field(default_factory=list)
    questions: list[Question] = field(default_factory=list)
    missing: list[Part] = field(default_factory=list)
    spoken: list[str] = field(default_factory=list)  # parts a line of the owner's speaks of
    note: str = ""


@dataclass
class _Request:
    template: str
    values: dict[str, str]
    lines: int  # how many the owner is told of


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
        "told": "told instead of asking",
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
        model_at: Callable[[], str],
        dialogues: DialogueService,
        periods: PeriodService,
    ) -> None:
        self._uow = uow
        self._clock = clock
        self._tz = tz
        self._run = run_template
        self.why_not = why_not  # "" when the model may be used
        self.model_name = model_name
        self._unlocked = unlocked
        self._preparation = preparation
        self._model_at = model_at  # which model: its address and name
        self._dialogues = dialogues
        self._periods = periods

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

    # --- a review or development dialogue ----------------------------------------
    def _occasion(self, ident: str) -> Opened:
        o = self._dialogues.get(ident)
        if o.content is None or o.dialogue.sealed or o.note.state == "locked":
            raise ValidationError("this dialogue is locked: nothing of it is given to the model")
        return o

    def _allowed(self, o: Opened) -> bool:
        return o.content is not None and o.content.allowed == self._model_at()

    def state(self, ident: str) -> tuple[bool, str, bool]:
        """(a model may be used, its name, this dialogue allows it)."""
        o = self._dialogues.get(ident)
        ready = not self.why_not()
        return ready, self.model_name() if ready else "", ready and self._allowed(o)

    def allow(self, ident: str, on: bool, model: str = "") -> None:
        """``model``: the name the owner was shown; another one set meanwhile is not allowed."""
        if on:
            self.require()
            self._occasion(ident)
            if model != self.model_name():
                raise ConflictError("The model was changed meanwhile: press Suggest again.")
        self._dialogues.allow_model(ident, self._model_at() if on else "")

    def _chosen(self, o: Opened) -> list[Item]:
        """The chosen lines that may be read: not a note that is locked or gone."""
        assert o.content
        out = []
        with self._uow.read() as uow:
            pages = uow.dialogues.pages()
            for item in o.content.items:
                if item.kind == "note":
                    note = uow.notes.get(item.ref)
                    if note is None or note.locked or note.id in pages:
                        continue
                out.append(item)
        return out

    @staticmethod
    def _typed(item: Item) -> list[tuple[str, str, str]]:
        """(field, what it is called, the owner's words) of a chosen line."""
        fields = [("text", "Your line")] if item.kind == "own" else []
        return [
            (name, label, value)
            for name, label in [*fields, *ITEM_FIELDS]
            if (value := str(getattr(item, name)).strip()) and not two_versions(value)
        ]

    def _as_line(self, veil: Veil, item: Item, most: int, between: str) -> str:
        said = [] if item.kind == "own" else [veil.scrub(" ".join(item.text.split()))]
        for name, label, value in self._typed(item):
            words = veil.scrub(" ".join(value.split())[:most])
            said.append(words if name == "text" else f"{label}: {words}")
        return between.join(said)

    def dialogue(self, ident: str, what: str, item: str = "") -> DialogueSuggestion:
        self.require()
        was_open = self._unlocked()
        veil = veil_now(self._uow)
        o = self._occasion(ident)
        if what == "missing":
            return self._missing(ident, o, veil, was_open)
        found = next((x for x in self._chosen(o) if x.id == item), None)
        if found is None:
            raise ValidationError("choose a line of What I bring first")
        if what == "shorter":
            return self._shorter(ident, o, veil, was_open, found)
        return self._changed(ident, o, veil, was_open, found)

    def _answer(
        self,
        ident: str,
        veil: Veil,
        was_open: bool,
        request: _Request,
        keys: str,
    ) -> tuple[dict[str, object], Opened, str]:
        """The model's answer and the occasion as it is after it."""
        raw, model, ref = self._ask(request.template, request.values)
        answer = read_answer(veil.read(raw), keys)
        if answer is None:
            raise unusable()
        self._still(veil, was_open)
        after = self._occasion(ident)
        if not self._allowed(after):
            raise ConflictError("The permission was taken back while the model worked.")
        self._record("dialogue", ident, model, ref, request.lines)
        return answer, after, model

    def _shorter(
        self, ident: str, o: Opened, veil: Veil, was_open: bool, item: Item
    ) -> DialogueSuggestion:
        typed = self._typed(item)
        if not typed:
            raise ValidationError("write something for this line first")
        held: dict[str, str] = {}
        # locked names are held back and put into the answer again: it stays the owner's text
        masked = [veil.mask(" ".join(v.split()), held, whole=True) for _, _, v in typed]
        if not self._allowed(o):
            return DialogueSuggestion(self.model_name(), ask=1)
        lines = "\n".join(f"[{n}] {x}" for n, x in enumerate(masked, 1))
        request = _Request(SHORTER_TEMPLATE, {"lines": lines}, 1)
        answer, after, model = self._answer(ident, veil, was_open, request, "shorter")
        now = next((x for x in self._chosen(after) if x.id == item.id), None)
        stands = {(name, value) for name, _, value in self._typed(now)} if now else set()
        out = DialogueSuggestion(model)
        dropped = Dropped()
        known, today = self._known(), self._clock.today()
        done: set[int] = set()
        for text, numbers in proposals(answer, "shorter", longest=4000):
            if len(numbers) != 1 or not 1 <= numbers[0] <= len(typed) or numbers[0] in done:
                dropped.add("source")
                continue
            n = numbers[0]
            done.add(n)
            name, _, value = typed[n - 1]
            back = restore(text, held)
            stand_ins = [Counter(w for w in held if w in x) for x in (masked[n - 1], text)]
            if stand_ins[0] != stand_ins[1] or hidden.holds(back):
                dropped.add("locked")
            elif judges(back, own=value):
                dropped.add("judging")
            elif len(back) < len(" ".join(value.split())) and (name, value) in stands:
                flags = [doubts(back, [value], known, today), lost(back, value, today)]
                out.shorter.append(Shorter(name, value, back, ". ".join(x for x in flags if x)))
        out.note = dropped.said()
        if not out.shorter and not out.note:
            out.note = "The model had no shorter wording."
        return out

    def _changed(
        self, ident: str, o: Opened, veil: Veil, was_open: bool, item: Item
    ) -> DialogueSuggestion:
        line = self._as_line(veil, item, LONG_FIELD, "\n")
        if not self._allowed(o):
            return DialogueSuggestion(self.model_name(), ask=1)
        request = _Request(CHANGED_TEMPLATE, {"lines": line}, 1)
        answer, _after, model = self._answer(ident, veil, was_open, request, "questions")
        out = DialogueSuggestion(model)
        dropped = Dropped()
        known, today = self._known(), self._clock.today()
        for text, _numbers in proposals(answer, "questions"):
            if len(out.questions) >= MOST_ASKED_BACK:
                break
            if not text.endswith("?"):
                dropped.add("told")
            elif judges(text):
                dropped.add("judging")
            elif hidden.holds(text):
                dropped.add("locked")
            else:
                out.questions.append(Question(text, doubts(text, [line], known, today)))
        out.note = dropped.said()
        return out

    def _uncovered(self, ident: str, items: list[Item]) -> list[Part]:
        """The projects, goals and feedback of the period that no chosen line is filed under."""
        holds = self._periods.holds(ident)
        chosen = {x.key for x in items}
        projects: set[str] = set()
        goals = {x.ref for x in items if x.kind == "goal"}
        for line in [*holds.evidence, *holds.skills]:
            if line.key in chosen:
                goals.update(line.goals)
        out: list[Part] = []
        with self._uow.read() as uow:
            linked = self._periods.project_goals(uow)
            for item in items:
                if item.kind == "task" and (task := uow.tasks.get(item.ref)):
                    projects.add(task.project_id or "")
                    goals.update(linked.get(task.project_id or "", []))
                    goals.update([task.goal_id] if task.goal_id else [])
            out += [
                Part("project", p.id, p.name)
                for p in holds.projects
                if p.id and (p.done or p.stories) and p.id not in projects
            ]
            out += [
                Part("goal", g.goal.ref, g.goal.text)
                for g in holds.goals
                if g.goal.ref not in goals
            ]
            pages = uow.dialogues.pages()
            for line in holds.feedback:
                note = uow.notes.get(line.ref) if line.kind == "note" else None
                if line.key in chosen or (note and (note.locked or note.id in pages)):
                    continue
                out.append(Part(line.kind, line.ref, line.text))
        return out

    def _missing(self, ident: str, o: Opened, veil: Veil, was_open: bool) -> DialogueSuggestion:
        items = self._chosen(o)
        parts = self._uncovered(ident, items)[:MOST_PARTS]
        if not parts:
            done = "Every project, goal and feedback of the period has a chosen line."
            return DialogueSuggestion("", note=done)
        # only what the owner wrote can speak of a part it is not filed under
        own = {n for n, x in enumerate(items, 1) if self._typed(x)}
        if not own:
            return DialogueSuggestion("", missing=parts)
        lines = [
            f"[{n}] {self._as_line(veil, x, LONG_LINE, ' | ')}" for n, x in enumerate(items, 1)
        ]
        said = [
            f"[{n}] {'feedback' if p.kind in ('note', 'document') else p.kind}: "
            f"{veil.scrub(_one(p.name))}"
            for n, p in enumerate(parts, 1)
        ]
        if not self._allowed(o):
            return DialogueSuggestion(self.model_name(), ask=len(lines) + len(said))
        values = {"lines": "\n".join(lines), "parts": "\n".join(said)}
        request = _Request(MISSING_TEMPLATE, values, len(lines) + len(said))
        answer, after, model = self._answer(ident, veil, was_open, request, "covered")
        covered: set[int] = set()
        entries = answer["covered"]
        assert isinstance(entries, list)
        for e in entries:
            if isinstance(e, dict) and own & set(source_numbers(e.get("by"))):
                covered.update(source_numbers(e.get("part")))
        still = set(self._uncovered(ident, self._chosen(after)))
        out = DialogueSuggestion(model)
        for n, part in enumerate(parts, 1):
            if part in still:
                if n in covered:
                    out.spoken.append(part.name)
                else:
                    out.missing.append(part)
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
