"""Ask and prepare (B-140): the local model looks things up, and prepares steps to approve.

The model never touches anything. It writes which of the lookups below it wants; we run them
(read-only, few and short), give it the result as data, and in the end show its answer with what
was really looked up. For three jobs it writes steps; nothing happens until the person has read
them and says which to do, and one Undo takes them back. Locked notes and boards, the vault and
scratch pads are never read here."""

from __future__ import annotations

import threading
import time
import uuid
from collections.abc import Callable, Generator
from dataclasses import asdict, dataclass, replace
from datetime import date, timedelta, tzinfo
from typing import Any

from ppos.ai.provider import AIOutputError, AIUnavailableError, is_local
from ppos.ai.runtime import AIRuntime
from ppos.application.ask_veil import Veil
from ppos.application.assistant import MAX_SOURCE_CHARS, AssistantService, TemplateRunner
from ppos.application.meetings import MeetingService
from ppos.application.note_marks import NoteMarksService
from ppos.application.open_points import OpenPointsService
from ppos.application.planning import WeekService
from ppos.application.ports import NoteQuery, TaskQuery, UnitOfWorkFactory
from ppos.application.settings import SettingsService
from ppos.domain import hidden
from ppos.domain.ask import Look, Written, parse_day, parse_steps, parse_turn
from ppos.domain.assistant import Source, check_answer, keyword_terms, strip_think
from ppos.domain.dialogues import NOT_FOR_MODEL
from ppos.domain.grounding import split_sentences
from ppos.domain.meetings import Meeting
from ppos.domain.notes import Note
from ppos.domain.pictures import shown_name
from ppos.domain.tasks import Task, TaskStatus
from ppos.domain.text_format import words_only
from ppos.shared.clock import Clock
from ppos.shared.errors import NotFoundError, ValidationError

AGENT = "13_meta/agent/v1.md"
JOBS = {
    "week": "13_meta/agent/week_v1.md",
    "meeting": "13_meta/agent/meeting_v1.md",
    "notes": "13_meta/agent/notes_v1.md",
}
MAX_ROUNDS = 4
MAX_LOOKS = 6
MAX_ROWS = 10
MAX_RESULT = 1200
MAX_FOUND = 6000
MAX_SECONDS = 180.0
MAX_REPLY = 32_768  # characters of a reply that are read
MAX_ANSWER = 6_000  # ... and of an answer that is checked and shown
MAX_SENTENCES = 60  # each is compared with every source
NOTHING = "I found nothing about that in your tasks, notes, boards and meetings."
OPEN = (TaskStatus.BACKLOG, TaskStatus.PLANNED, TaskStatus.IN_PROGRESS, TaskStatus.BLOCKED)
_LAST = "You cannot look anything up any more. Write ANSWER now."
_LOOK_FIRST = "You have looked nothing up yet. Write one or two LOOK lines first."
_AGAIN = "Your last reply could not be read. Write only LOOK lines, or ANSWER and the answer."
_MOVED = (
    "a note or board was locked or deleted while the model was working: what it wrote was thrown "
    "away. Ask again"
)
_TOO_SLOW = "The question took too long. Nothing was changed."
_NOTE_ASKS = 3  # notes at a time for "make tasks from these notes"

Event = dict[str, Any]


@dataclass
class Row:
    """One line of a lookup: the thing it is about, and what the model is told of it."""

    kind: str
    id: str
    title: str
    link: str
    text: str


class _Seen:
    """What was really looked up: the only things an answer can name."""

    def __init__(self, veil: Veil) -> None:
        self.veil = veil
        self.semantic = False  # search by meaning took part
        self.sources: list[Source] = []
        self._by: dict[tuple[str, str], Source] = {}
        self.blocks: list[str] = []
        self.size = 0
        self.until = float("inf")  # the time limit of a question

    def in_time(self) -> None:
        if time.monotonic() > self.until:
            raise AIOutputError(_TOO_SLOW)

    def add(self, label: str, rows: list[Row], limit: int = MAX_RESULT) -> None:
        lines: list[str] = []
        used = 0
        room = min(limit, MAX_FOUND - self.size)
        for row in rows:
            self.in_time()
            title = self.veil.scrub(row.title)
            text = " ".join(self.veil.scrub(row.text).split())
            known = self._by.get((row.kind, row.id))
            n = known.n if known else len(self.sources) + 1
            line = f"[{n}] {row.kind}: {text}"[: max(0, room - used)]
            if len(line) < 12:
                break
            used += len(line) + 1
            lines.append(line)
            if known is None:
                source = Source(row.kind, row.id, title, text[:600], row.link)
                source.n = n
                self.sources.append(source)
                self._by[(row.kind, row.id)] = source
            elif len(text) > len(known.text):
                known.text = text[:600]
        more = f" ({len(rows)} found, {len(lines)} shown)" if len(lines) < len(rows) else ""
        block = f"{self.veil.scrub(label)}{more}:\n" + ("\n".join(lines) if lines else "nothing")
        self.size += len(block)
        self.blocks.append(block)

    def source(self, ref: str, kind: str) -> Source | None:
        """The source of that number (or of that title), if it was looked up."""
        word = ref.strip().strip("[]#")
        return next(
            (
                s
                for s in self.sources
                if s.kind == kind and (str(s.n) == word or s.title.lower() == word.lower())
            ),
            None,
        )


class AskService:
    def __init__(
        self,
        uow: UnitOfWorkFactory,
        clock: Clock,
        ai: AIRuntime,
        run_template: TemplateRunner,
        settings: SettingsService,
        assistant: AssistantService,
        weeks: WeekService,
        meetings: MeetingService,
        open_points: OpenPointsService,
        marks: NoteMarksService,
        tz: Callable[[], tzinfo],
    ) -> None:
        self._uow = uow
        self._clock = clock
        self._ai = ai
        self._run = run_template
        self._settings = settings
        self._assistant = assistant
        self._weeks = weeks
        self._meetings = meetings
        self._points = open_points
        self._marks = marks
        self._tz = tz
        self._busy = threading.BoundedSemaphore(2)  # a small computer: two at a time, no queue

    # -- is it there at all ---------------------------------------------------------------
    def status(self) -> tuple[bool, str]:
        """(shown at all, why it cannot be used). Off, or no local model: not shown."""
        if not self._settings.get().ask_ai or self._ai.name == "none":
            return False, ""
        address = self._ai.config.base_url
        if not is_local(address):
            return True, (
                "Ask and prepare only talks to a model on this computer, so that what you wrote "
                f"stays here. The model address is {address}. To use it, set Settings → Local AI "
                "to a model on this computer (for example http://127.0.0.1:8080/v1), or switch "
                "Ask and prepare off there."
            )
        return True, ""

    def require(self) -> None:
        on, why = self.status()
        if not on:
            raise AIUnavailableError("Ask and prepare is off (Settings → Local AI).")
        if why:
            raise AIUnavailableError(why)

    # -- a question ----------------------------------------------------------------------
    def ask(self, question: str) -> Generator[Event]:
        """Events as they happen. Stopping to read them stops the work: no further model call
        or lookup is made."""
        self.require()
        question = " ".join(question.split())
        if not 3 <= len(question) <= 2000:
            raise ValidationError("ask in a sentence or two (up to 2,000 characters)")
        return self._guarded(self._ask(question))

    def _guarded(self, events: Generator[Event]) -> Generator[Event]:
        try:
            yield from events
        except (AIOutputError, AIUnavailableError, ValidationError, NotFoundError) as exc:
            yield {"type": "error", "message": str(exc)}

    def _gate(self, seen: _Seen) -> None:
        """Before every model call and before anything comes out: still switched on and on this
        computer, and nothing locked since the work began."""
        self.require()
        with self._uow.read() as uow:
            now = Veil(uow)
        if now.has_more_than(seen.veil):
            raise ValidationError(_MOVED)
        self._still_open(seen.sources)

    def _model(
        self, template: str, values: dict[str, str], seen: _Seen
    ) -> tuple[str, str, str, int]:
        """One model call. The place is held only while the model works, never while a reader
        is waited for. A reply is read only so far."""
        self._gate(seen)
        if not self._busy.acquire(blocking=False):
            raise AIOutputError(
                "The model is still busy with earlier questions. Try again in a moment."
            )
        try:
            text, model, ref, ms = self._run(template, values)
            return seen.veil.read(text[:MAX_REPLY]), model, ref, ms
        finally:
            self._busy.release()

    def _ask(self, question: str) -> Generator[Event]:
        with self._uow.read() as uow:
            seen = _Seen(Veil(uow))
        seen.veil.note(question)
        looks_made: list[dict[str, Any]] = []
        done: set[Look] = set()
        seen.until = time.monotonic() + MAX_SECONDS
        note, bad, model, answer = "", 0, "", None
        nudged = False
        for round_ in range(1, MAX_ROUNDS + 2):
            final = round_ > MAX_ROUNDS or len(looks_made) >= MAX_LOOKS or seen.size >= MAX_FOUND
            seen.in_time()
            yield {"type": "thinking", "round": round_}
            text, model, _ref, _ms = self._model(
                AGENT,
                {
                    "today": self._today_words(),
                    "question": question,
                    "found": "\n\n".join(seen.blocks) or "nothing yet",
                    "last": _LAST if final else note,
                },
                seen,
            )
            looks, answer = parse_turn(strip_think(text))
            note = ""
            if looks and not final:
                for look in looks:
                    if look in done or len(looks_made) >= MAX_LOOKS:
                        continue
                    done.add(look)
                    seen.in_time()
                    label, rows = self._look(look, seen)
                    seen.add(label, rows)
                    label = hidden.shown(label)
                    looks_made.append({"label": label, "found": len(rows)})
                    yield {"type": "look", "label": label, "found": len(rows)}
                continue
            if answer is not None:
                if not looks_made and not nudged:
                    nudged, note, answer = True, _LOOK_FIRST, None
                    continue
                break
            bad += 1
            note = _AGAIN
            if bad > 1 or final:
                break
        if answer is None:
            raise AIOutputError(
                "The model did not answer in a form that can be read. Try again, or ask in other "
                "words."
            )
        answer = hidden.shown(_no_longer_than_checked(answer))
        if not seen.sources:
            answer = NOTHING
        self._gate(seen)
        with self._uow.read() as uow:
            people = frozenset(
                w.lower() for p in uow.people.find() for w in p.name.replace("-", " ").split()
            )
        sources = [_on_screen(s) for s in seen.sources]
        check = check_answer(
            answer if sources else "",
            len(sources),
            [f"{s.title}\n{s.text}" for s in sources],
            people,
            today=self._clock.today(),
        )
        self._record("answer", {"model": model, "lookups": len(looks_made)})
        yield {
            "type": "answer",
            "question": question,
            "text": answer,
            "sources": [asdict(s) for s in sources],
            "cited": check.cited,
            "invalid": check.invalid,
            "model": model,
            "semantic": seen.semantic,
            "sentences": [asdict(s) for s in check.sentences],
            "factual": check.factual,
            "cited_sentences": check.cited_sentences,
            "uncited": check.uncited,
            "invalid_citations": check.invalid_citations,
            "number_missing": check.number_missing,
            "attention": check.attention,
            "shared": check.shared,
            "lookups": looks_made,
        }

    def _still_open(self, sources: list[Source]) -> None:
        """The model may have worked for minutes: what was locked meanwhile does not come back."""
        with self._uow.read() as uow:
            for s in sources:
                if s.kind == "note":
                    n = uow.notes.get(s.id)
                    locked = n is None or n.locked
                elif s.kind == "board":
                    b = uow.boards.get(s.id.partition("~")[0])
                    locked = b is None or b.locked
                else:
                    continue
                if locked:
                    raise ValidationError(_MOVED)

    def _record(self, action: str, details: dict[str, Any]) -> None:
        with self._uow() as uow:
            uow.audit.record("assistant", "ask_everywhere", action, actor="ai", details=details)
            uow.commit()

    def _today_words(self) -> str:
        today = self._clock.today()
        return f"{today.strftime('%A')} {today.isoformat()}"

    # -- the lookups ---------------------------------------------------------------------
    def _look(self, look: Look, seen: _Seen) -> tuple[str, list[Row]]:
        words = look.words
        if look.what == "search":
            return f"search “{words}”", self._search(words, seen)
        if look.what == "tasks":
            return self._tasks(words, seen.veil)
        if look.what == "note":
            return self._note(words, seen)
        if look.what == "board":
            return self._board(words, seen)
        if look.what == "meetings":
            return self._meetings_of(words, seen.veil)
        if look.what == "week":
            return "this week", self._week(seen.veil)
        if look.what == "points":
            return self._open_points(words, seen.veil)
        return "marked lines", self._marked()

    def _search(self, words: str, seen: _Seen) -> list[Row]:
        if len(words) < 2 or not keyword_terms(words):
            return []
        sources, semantic = self._assistant.search(words, MAX_ROWS, model=True)
        seen.semantic |= semantic
        veil = seen.veil

        def shown(s: Source) -> str:
            text = veil.scrub(s.text, len(s.text) >= MAX_SOURCE_CHARS)
            return f"{veil.scrub(s.title)}: {text[:220]}"

        return [
            Row(
                s.kind,
                s.id,
                s.title,
                s.link,
                shown(s),
            )
            for s in sources
            if s.id.partition("~")[0] not in veil.ids
            and not (s.kind == "task" and veil.tied(s.text))
        ]

    def _task_row(self, t: Task) -> Row:
        bits = [t.title, t.status.value.replace("_", " ")]
        if t.scheduled_date:
            bits.append(f"planned {t.scheduled_date.isoformat()}")
        if t.due_date:
            bits.append(f"due {t.due_date.isoformat()}")
        bits.append(f"P{int(t.priority)}")
        return Row("task", t.id, t.title, f"task/{t.id}", ", ".join(bits))

    def _all_tasks(self, veil: Veil, statuses: tuple[TaskStatus, ...] = OPEN) -> list[Task]:
        with self._uow.read() as uow:
            found = uow.tasks.find(TaskQuery(statuses=statuses, limit=5000))
        return [t for t in found if not veil.tied(f"{t.title}\n{t.description}\n{t.notes}")]

    def _tasks(self, words: str, veil: Veil) -> tuple[str, list[Row]]:
        today = self._clock.today()
        first, _, rest = words.partition(" ")
        which = first.lower().strip(",.:")
        monday = today - timedelta(days=today.weekday())
        sunday = monday + timedelta(days=6)

        def late(t: Task) -> bool:
            day = t.scheduled_date or t.due_date
            return day is not None and day < today

        tests: dict[str, Callable[[Task], bool]] = {
            "today": lambda t: t.scheduled_date == today or t.due_date == today,
            "week": lambda t: any(
                d is not None and monday <= d <= sunday for d in (t.scheduled_date, t.due_date)
            ),
            "overdue": late,
            "blocked": lambda t: t.status == TaskStatus.BLOCKED,
            "open": lambda t: True,
            "due": lambda t: t.due_date is not None and t.due_date <= today + timedelta(days=7),
        }
        if which == "done":
            since = today - timedelta(days=7)
            tz = self._tz()
            found = [
                t
                for t in self._all_tasks(veil, (TaskStatus.DONE,))
                if t.completed_at and t.completed_at.astimezone(tz).date() >= since
            ]
        else:
            if which not in tests:
                which, rest = "open", words
            found = [t for t in self._all_tasks(veil) if tests[which](t)]
        wanted = rest.strip().lower()
        if wanted:
            found = [t for t in found if wanted in f"{t.title} {t.description}".lower()]
        found.sort(key=lambda t: (t.due_date or t.scheduled_date or date.max, int(t.priority)))
        label = {
            "today": "tasks today",
            "week": "tasks this week",
            "overdue": "overdue tasks",
            "blocked": "blocked tasks",
            "open": "open tasks",
            "due": "tasks due within a week",
            "done": "tasks done in the last week",
        }[which]
        return label + (f" with “{wanted}”" if wanted else ""), [self._task_row(t) for t in found]

    def _note(self, words: str, seen: _Seen) -> tuple[str, list[Row]]:
        known = seen.source(words, "note")
        found: list[Note | None] = []
        with self._uow.read() as uow:
            pages = uow.dialogues.pages()
            if known:
                found = [uow.notes.get(known.id)]
            else:
                named = uow.notes.find(NoteQuery(title_contains=words, limit=20)) if words else []
                found += [n for n in named if not n.locked and n.id not in pages][:1]
        rows = [
            Row(
                "note",
                n.id,
                n.title or "Untitled note",
                f"notes/{n.id}",
                f"{n.title}: {words_only(n.body)}",
            )
            for n in found
            if n is not None and not n.locked and n.id not in pages
        ]
        return f"the note “{rows[0].title if rows else words}”", rows

    def _board(self, words: str, seen: _Seen) -> tuple[str, list[Row]]:
        known = seen.source(words, "board")
        with self._uow.read() as uow:
            if known:
                ids = [known.id.partition("~")[0]]
            else:
                key = words.strip().lower()
                ids = [
                    b.id
                    for b, _ in uow.boards.all()
                    if key and not b.locked and key in b.title.lower()
                ][:1]
            texts = uow.boards.texts(ids) if ids else []
        rows = []
        if texts:
            title = texts[0].board_title
            body = " | ".join(t.text for t in sorted(texts, key=lambda t: (t.y, t.x)))
            rows = [Row("board", ids[0], title, f"boards/{ids[0]}", f"{title}: {body}")]
        return f"the board “{rows[0].title if rows else words}”", rows

    def _meeting_row(self, m: Meeting, names: dict[str, str], veil: Veil) -> Row:
        when = m.start_at.astimezone(self._tz()).strftime("%a %Y-%m-%d %H:%M")
        text = f"{m.title}, {when}, {m.duration_minutes} min"
        if who := [names[i] for i in m.people_ids if i in names]:
            text += f", with {', '.join(who)}"
        if m.note.strip():
            text += f". Note: {veil.scrub(m.note.strip())[:200]}"
        return Row("meeting", m.id, m.title, "meetings", text)

    def _names(self) -> dict[str, str]:
        with self._uow.read() as uow:
            return {p.id: p.name for p in uow.people.find()}

    def _meetings_of(self, words: str, veil: Veil) -> tuple[str, list[Row]]:
        today = self._clock.today()
        names = self._names()
        key = words.strip().lower()
        day = parse_day(key, today) if key else today
        person = None
        if key in ("", "today", "tomorrow") or (day and key != "week"):
            a = b = day or today
            label = f"meetings on {a.isoformat()}"
        elif key == "week":
            a = today - timedelta(days=today.weekday())
            b, label = a + timedelta(days=6), "meetings this week"
        else:
            person = {i for i, n in names.items() if key in n.lower()}
            a, b = today - timedelta(days=90), today + timedelta(days=30)
            label = f"meetings with “{words.strip()}”"
        found, _series = self._meetings.between(a, b)
        found = [m for m in found if not m.cancelled]
        if person is not None:
            found = [m for m in found if person & set(m.people_ids) or key in m.title.lower()]
            now = self._clock.now()
            found.sort(key=lambda m: abs((m.start_at - now).total_seconds()))  # nearest first
        return label, [self._meeting_row(m, names, veil) for m in found]

    def _week(self, veil: Veil) -> list[Row]:
        view = self._weeks.view(self._clock.today())
        rows = []
        for d in view.days:
            if not (d.capacity_minutes or d.planned_minutes or d.meetings):
                continue
            titles = veil.scrub(
                "; ".join(t.title for t in d.tasks if not veil.tied(t.description))
            )[:200]
            text = (
                f"{d.day.strftime('%A')} {d.day.isoformat()}: {d.planned_minutes} of "
                f"{d.capacity_minutes} minutes planned, {len(d.meetings)} meetings"
                + (f". Tasks: {titles}" if titles else "")
            )
            rows.append(Row("day", d.day.isoformat(), d.day.strftime("%A"), "week", text))
        return rows

    def _open_points(self, words: str, veil: Veil) -> tuple[str, list[Row]]:
        key = words.strip().lower()
        names = self._names()
        person = next((i for i, n in names.items() if key and key in n.lower()), None)
        label = f"open points about {names[person]}" if person else "open points"
        if key and person is None:
            label = f"open points with “{words.strip()}”"
        got = self._points.list(person)
        pages = self._pages()
        rows = []
        for note in got.notes:
            if note.note_id in veil.ids or note.note_id in pages:
                continue
            lines = [p.text for p in note.points if person or key in p.text.lower() or not key]
            if lines:
                rows.append(
                    Row(
                        "note",
                        note.note_id,
                        note.title,
                        f"notes/{note.note_id}",
                        f"{note.title}: " + "; ".join(lines),
                    )
                )
        return label, rows

    def _pages(self) -> set[str]:
        """Pages of reviews and dialogues: the model reads none of them."""
        with self._uow.read() as uow:
            return uow.dialogues.pages()

    def _marked(self) -> list[Row]:
        rows = []
        pages = self._pages()
        for note in self._marks.list().notes:
            if note.note_id in pages:
                continue
            lines = [
                f"{' '.join(m.kind for m in line.marks if not m.done)} {line.text}".strip()
                for line in note.lines
                if any(not m.done for m in line.marks)
            ]
            if lines:
                rows.append(
                    Row(
                        "note",
                        note.note_id,
                        note.title,
                        f"notes/{note.note_id}",
                        f"{note.title}: " + "; ".join(lines),
                    )
                )
        return rows

    # -- what the pickers offer -----------------------------------------------------------
    def choices(self) -> dict[str, list[dict[str, Any]]]:
        """Coming meetings, and open notes to make tasks from."""
        self.require()
        today = self._clock.today()
        now = self._clock.now()
        found, _ = self._meetings.between(today, today + timedelta(days=14))
        with self._uow.read() as uow:
            pages = uow.dialogues.pages()
            notes = uow.notes.find(NoteQuery(limit=60, hide_archived=True))
        return {
            "meetings": [
                {"id": m.id, "title": m.title, "start_at": m.start_at.isoformat()}
                for m in sorted(found, key=lambda m: m.start_at)
                if not m.cancelled and m.end_at >= now
            ][:30],
            "notes": [
                {"id": n.id, "title": n.title or "Untitled note"}
                for n in notes
                if not n.locked and n.id not in pages
            ],
        }

    # -- the three jobs -------------------------------------------------------------------
    def prepare(
        self, job: str, meeting_id: str | None = None, note_ids: list[str] | None = None
    ) -> Generator[Event]:
        self.require()
        if job == "week":
            return self._guarded(self._prepare_week())
        if job == "meeting" and meeting_id:
            return self._guarded(self._prepare_meeting(meeting_id))
        if job == "notes" and note_ids and len(note_ids) <= _NOTE_ASKS:
            return self._guarded(self._prepare_notes(note_ids))
        raise ValidationError(f"choose a meeting, or one to {_NOTE_ASKS} notes")

    def _write(self, job: str, seen: _Seen, refs: list[str]) -> tuple[list[Written], int, str]:
        """Ask for the steps, once more when nothing could be read."""
        model, dropped = "", 0
        steps: list[Written] = []
        for attempt in (1, 2):
            text, model, _ref, _ms = self._model(
                JOBS[job],
                {"today": self._today_words(), "found": "\n\n".join(seen.blocks)},
                seen,
            )
            steps, dropped = parse_steps(strip_think(text), refs)
            if steps or attempt == 2:
                break
        self._record("prepare", {"model": model, "job": job, "steps": len(steps)})
        return steps, dropped, model

    def _week_days(self) -> tuple[list[dict[str, Any]], date]:
        """The workdays still ahead this week (next week when none is), with their load as the
        week view counts it. Weekends and days off are not planned on."""
        today = self._clock.today()
        workdays = self._settings.get().workdays
        start = today
        for _ in range(2):
            view = self._weeks.view(start)
            days = [
                {
                    "day": d.day.isoformat(),
                    "capacity": d.capacity_minutes,
                    "planned": d.planned_minutes,
                    "meetings": len(d.meetings),
                }
                for d in view.days
                if d.day >= today and d.day.weekday() in workdays
            ]
            if days:
                return days, date.fromisoformat(str(days[0]["day"]))
            start = view.week_start + timedelta(days=7)
        return [], today

    def _to_plan(self, veil: Veil, last: date) -> list[Task]:
        """Late, due soon and waiting tasks that are not already planned for a day to come."""
        today = self._clock.today()
        with self._uow.read() as uow:
            found = uow.tasks.find(
                TaskQuery(
                    statuses=(TaskStatus.BACKLOG, TaskStatus.PLANNED, TaskStatus.IN_PROGRESS),
                    plannable_only=True,
                    limit=5000,
                )
            )
        free = [
            t
            for t in found
            if (t.scheduled_date is None or t.scheduled_date < today)
            and not veil.tied(f"{t.title}\n{t.description}\n{t.notes}")
        ]
        free.sort(
            key=lambda t: (
                t.due_date if t.due_date and t.due_date <= last + timedelta(days=7) else date.max,
                int(t.priority),
                t.scheduled_date or date.max,
                t.created_at,
            )
        )
        return free[:16]

    def _minutes(self, t: Task) -> int:
        if t.estimate_minutes is None:
            return self._settings.get().default_task_minutes
        return t.estimate_minutes

    def _prepare_week(self) -> Generator[Event]:
        with self._uow.read() as uow:
            seen = _Seen(Veil(uow))
        days, first = self._week_days()
        if not days:
            raise ValidationError("there is no workday to plan (Settings → Working hours)")
        yield {"type": "look", "label": "the workdays ahead", "found": len(days)}
        tasks = self._to_plan(seen.veil, date.fromisoformat(days[-1]["day"]))
        yield {"type": "look", "label": "late, due and waiting tasks", "found": len(tasks)}
        if not tasks:
            yield _steps([], days, "app", "", 0, "Nothing is waiting to be planned.")
            return
        lines = [
            f"{date.fromisoformat(d['day']).strftime('%a').lower()} {d['day']}: "
            f"{max(0, d['capacity'] - d['planned'])} minutes free"
            for d in days
        ]
        refs = {f"T{i}": t for i, t in enumerate(tasks, 1)}
        for ref, t in refs.items():
            due = f", due {t.due_date.isoformat()}" if t.due_date else ""
            title = seen.veil.scrub(t.title)[:80]
            lines.append(f"{ref} {title}, {self._minutes(t)} min, P{int(t.priority)}{due}")
        seen.blocks = ["\n".join(lines)]
        yield {"type": "thinking", "round": 1}
        written, dropped, model = self._write("week", seen, list(refs))
        self._gate(seen)
        allowed = {d["day"] for d in days}
        steps: list[dict[str, Any]] = []
        for w in written:
            day = parse_day(w.day, first)
            if w.kind != "day" or day is None or day.isoformat() not in allowed:
                dropped += 1
                continue
            t = refs[w.ref]
            steps.append(self._day_step(t, day, hidden.shown(seen.veil.scrub(w.why))))
        by, message = "model", ""
        if not steps:
            by = "app"
            message = (
                "The model gave nothing usable. This is our own simple order instead: what is due "
                "first, then by priority, each on the first day with room."
            )
            load = {d["day"]: d["planned"] for d in days}
            for t in tasks:
                for d in days:
                    if load[d["day"]] + self._minutes(t) <= d["capacity"]:
                        load[d["day"]] += self._minutes(t)
                        steps.append(self._day_step(t, date.fromisoformat(d["day"]), ""))
                        break
                if len(steps) >= 12:
                    break
        yield _steps(steps, days, by, model, dropped, message)

    def _day_step(self, t: Task, day: date, why: str) -> dict[str, Any]:
        due = f"due {t.due_date.isoformat()}" if t.due_date else ""
        return {
            "kind": "day",
            "title": shown_name(t.title),
            "was": t.scheduled_date.isoformat() if t.scheduled_date else None,
            "task_id": t.id,
            "day": day.isoformat(),
            "minutes": self._minutes(t),
            "why": why or due,
        }

    def _prepare_meeting(self, meeting_id: str) -> Generator[Event]:
        with self._uow.read() as uow:
            seen = _Seen(Veil(uow))
        meeting, _series = self._meetings.get(meeting_id)
        names = self._names()
        seen.add("The meeting", [self._meeting_row(meeting, names, seen.veil)])
        yield {"type": "look", "label": "the meeting", "found": 1}
        who = [names[i] for i in meeting.people_ids if i in names]
        day = meeting.start_at.astimezone(self._tz()).date()
        earlier, _ = self._meetings.between(day - timedelta(days=120), day)
        past = [
            m
            for m in earlier
            if m.id != meeting.id
            and m.start_at < meeting.start_at
            and not m.cancelled
            and (m.title == meeting.title or set(m.people_ids) & set(meeting.people_ids))
        ]
        past.sort(key=lambda m: m.start_at, reverse=True)
        rows = [self._meeting_row(m, names, seen.veil) for m in past[:3]]
        seen.add("Earlier meetings like it", rows)
        yield {"type": "look", "label": "earlier meetings like it", "found": len(rows)}
        points: list[Row] = []
        for name in who[:3]:
            points += self._open_points(name, seen.veil)[1]
        seen.add("Open points about these people", points[:MAX_ROWS])
        yield {"type": "look", "label": "open points about these people", "found": len(points)}
        words = [n.split()[0].lower() for n in who if n.split()] + [meeting.title.lower()]
        tasks = [
            t
            for t in self._all_tasks(seen.veil)
            if any(w in f"{t.title} {t.description}".lower() for w in words)
        ]
        seen.add("Open tasks that name them", [self._task_row(t) for t in tasks[:MAX_ROWS]])
        yield {"type": "look", "label": "open tasks that name them", "found": len(tasks)}
        yield {"type": "thinking", "round": 1}
        written, dropped, model = self._write("meeting", seen, [])
        self._gate(seen)
        steps: list[dict[str, Any]] = []
        gone = 0  # lines and steps that name something locked
        for w in written:
            title = seen.veil.scrub(w.title)
            if hidden.holds(title):
                gone += 1
            elif w.kind == "note" and not any(s["kind"] == "note" for s in steps):
                said = [seen.veil.scrub(x) for x in w.body if x]
                gone += sum(hidden.holds(x) for x in said)
                body = "\n".join(f"- {shown_name(x)}" for x in said if not hidden.holds(x))
                steps.append(
                    {"kind": "note", "title": shown_name(title), "body": body, "day": None}
                )
            elif w.kind == "task":
                steps.append(self._task_step(title, w, day))
            else:
                dropped += 1
        yield _steps(steps, [], "model", model, dropped, _said(steps, gone), seen.sources)

    def _task_step(self, title: str, w: Written, last: date | None = None) -> dict[str, Any]:
        today = self._clock.today()
        day = parse_day(w.day, today) if w.day else None
        if day is not None and (day < today or (last and day > max(last, today))):
            day = None
        return {
            "kind": "task",
            "title": shown_name(title),
            "day": day.isoformat() if day else None,
            "priority": w.priority,
        }

    def _prepare_notes(self, note_ids: list[str]) -> Generator[Event]:
        with self._uow.read() as uow:
            seen = _Seen(Veil(uow))
            notes = [uow.notes.get(i) for i in dict.fromkeys(note_ids)]
        if any(n is None for n in notes):
            raise NotFoundError("note", ", ".join(note_ids))
        if any(n.locked for n in notes if n):
            raise ValidationError("a locked note is never given to the model")
        if self._pages() & set(note_ids):
            raise ValidationError(NOT_FOR_MODEL)
        chosen = [n for n in notes if n]
        got = self._points.list(only={n.id for n in chosen})
        lines: dict[str, tuple[Any, Any]] = {}
        for note in got.notes:
            for p in note.points:
                if p.task is None and len(lines) < 20:
                    lines[f"P{len(lines) + 1}"] = (note, p)
        room = 3600 // max(1, len(chosen))
        for n in chosen:
            row = Row(
                "note", n.id, n.title or "Untitled note", f"notes/{n.id}",
                f"{n.title}: {words_only(n.body)}",
            )  # fmt: skip
            seen.add("Note", [row], limit=room)
            named = hidden.shown(seen.veil.scrub(row.title))
            yield {"type": "look", "label": f"the note “{named}”", "found": 1}
        if lines:
            seen.blocks.append(
                "Open lines:\n"
                + "\n".join(f"{k} {seen.veil.scrub(p.text)[:160]}" for k, (_, p) in lines.items())
            )
        yield {"type": "look", "label": "open lines without a task", "found": len(lines)}
        yield {"type": "thinking", "round": 1}
        written, dropped, model = self._write("notes", seen, list(lines))
        self._gate(seen)
        one = chosen[0] if len(chosen) == 1 else None
        steps: list[dict[str, Any]] = []
        gone = 0
        for w in written:
            if w.kind != "task":
                dropped += 1
                continue
            if w.ref:
                note, p = lines[w.ref]
                step = self._task_step(p.text[:200], w)  # to the person: their own words
                step |= {
                    "note_id": note.note_id,
                    "position": p.position,
                    "digest": p.digest,
                    "rev": note.rev,
                    "from_note": note.title,
                }
            else:
                title = seen.veil.scrub(w.title)
                if hidden.holds(title):
                    gone += 1
                    continue
                step = self._task_step(title, w)
                if one:
                    step |= {"note_id": one.id, "from_note": one.title}
            steps.append(step)
        yield _steps(steps, [], "model", model, dropped, _said(steps, gone), seen.sources)


def _on_screen(source: Source) -> Source:
    return replace(source, title=hidden.shown(source.title), text=hidden.shown(source.text))


def _said(steps: list[dict[str, Any]], gone: int) -> str:
    """What is told above the proposed steps."""
    out = [hidden.left_out(gone)] if gone else []
    if not steps:
        out.append("The model gave nothing usable. Nothing was prepared.")
    return " ".join(out)


def _no_longer_than_checked(answer: str) -> str:
    cut, at = answer[:MAX_ANSWER], 0
    for piece in split_sentences(cut)[:MAX_SENTENCES]:
        found = cut.find(piece, at)
        at = found + len(piece) if found >= 0 else at + len(piece)
    if at >= len(cut.rstrip()) and len(answer) <= MAX_ANSWER:
        return answer
    return f"{cut[:at].rstrip()} …"


def _steps(
    steps: list[dict[str, Any]],
    days: list[dict[str, Any]],
    by: str,
    model: str,
    dropped: int,
    message: str,
    sources: list[Source] | None = None,
) -> Event:
    return {
        "type": "steps",
        "key": uuid.uuid4().hex,  # the same list approved twice is done once
        "steps": steps,
        "days": days,
        "by": by,
        "model": model,
        "dropped": dropped,
        "message": message,
        "sources": [asdict(_on_screen(s)) for s in sources or []],
    }
