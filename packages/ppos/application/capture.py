"""Global quick capture: text in, task / idea / note out."""

from __future__ import annotations

import threading
from collections.abc import Callable
from dataclasses import dataclass
from datetime import date, timedelta, timezone, tzinfo

from ppos.application.idempotency import Request
from ppos.application.meetings import MeetingService
from ppos.application.notes import NoteService
from ppos.application.ports import UnitOfWorkFactory
from ppos.application.tasks import TaskService
from ppos.domain.capture import CaptureKind, ParsedCapture, parse_capture
from ppos.domain.dategrammar import deadline_day, parse_when
from ppos.domain.meetings import Meeting, MeetingSeries
from ppos.domain.notes import Note, NoteKind
from ppos.domain.repeat import first_on_or_after, to_rule
from ppos.domain.settings import WorkspaceSettings
from ppos.domain.tasks import Task
from ppos.shared.clock import Clock
from ppos.shared.errors import ConflictError, GoneError, NotFoundError, ValidationError


@dataclass
class CaptureResult:
    parsed: ParsedCapture
    task: Task | None = None
    note: Note | None = None
    warnings: list[str] | None = None
    meeting: Meeting | None = None
    series: MeetingSeries | None = None


DEFAULT_MEETING_MINUTES = 30  # only when the capture gives no ~duration; shown in the preview


class CaptureService:
    def __init__(
        self,
        uow_factory: UnitOfWorkFactory,
        clock: Clock,
        tasks: TaskService,
        notes: NoteService,
        meetings: MeetingService | None = None,
        tz: Callable[[], tzinfo] | None = None,
        workspace: Callable[[], WorkspaceSettings] | None = None,
    ) -> None:
        self._workspace = workspace
        self._uow = uow_factory
        self._clock = clock
        self._tasks = tasks
        self._notes = notes
        self._meetings = meetings
        self._tz = tz
        self._one_at_a_time = threading.Lock()

    def preview(self, text: str) -> tuple[ParsedCapture, str | None]:
        """Parse without saving (live preview in the capture bar).

        Returns the parsed capture and the resolved project name, if any.
        """
        parsed = self.meeting_defaults(self._parse(text))
        if parsed.kind == CaptureKind.TASK:
            parsed.scheduled_date = self.task_day(parsed)
            parsed.warnings.extend(self.deadline_warnings(parsed.scheduled_date, parsed.due_date))
        project_name = None
        if parsed.project_hint:
            with self._uow.read() as uow:
                project = uow.projects.find_by_name(parsed.project_hint)
            project_name = project.name if project else None
        return parsed, project_name

    def _parse(self, text: str) -> ParsedCapture:
        return parse_capture(
            text,
            self._clock.today(),
            self._last_workday(),
            self._known_project,
            self._people_names,
        )

    def _people_names(self) -> list[str]:
        with self._uow.read() as uow:
            return [p.name for p in uow.people.find()]

    def _person_id(self, name: str) -> str | None:
        with self._uow.read() as uow:
            return next((p.id for p in uow.people.find() if p.name == name), None)

    def task_day(self, parsed: ParsedCapture) -> date | None:
        """The day a captured task is planned for (the preview shows exactly this). A time, or a
        repeat with no day, starts on the first day the repeat rule allows from today: a task
        left in the backlog would never show up, and "every monday" must not start on a Saturday."""
        if parsed.scheduled_date:
            return parsed.scheduled_date
        today = self._clock.today()
        if parsed.recurrence:
            return first_on_or_after(to_rule(parsed.recurrence), today)
        return today if parsed.start_time else None

    @staticmethod
    def deadline_warnings(day: date | None, due: date | None) -> list[str]:
        """A task planned after its own deadline: allowed, but never silently."""
        if day is not None and due is not None and day > due:
            return [f"planned after its deadline ({due:%a} {due.day} {due:%b})"]
        return []

    @staticmethod
    def with_warnings(parsed: ParsedCapture) -> list[str]:
        """``with:`` that did not name one person: said, and it stays in the title."""
        if not parsed.with_token or parsed.with_name:
            return []
        who = parsed.with_token[5:].replace("_", " ")
        why = (
            f"{len(parsed.with_choices)} people can be meant by “{who}”"
            if parsed.with_choices
            else f"there is nobody called “{who}” in People"
        )
        return [f"{why}: “{parsed.with_token}” stays in the title"]

    @staticmethod
    def is_deadline_phrase(text: str) -> bool:
        """ "eod" / "eow" name a deadline (due, not a time block)."""
        return " ".join(text.lower().split()) in (
            "eod", "end of day", "end of the day", "eow", "end of week", "end of the week",
        )  # fmt: skip

    def _last_workday(self) -> int:
        ws = self._workspace() if self._workspace else WorkspaceSettings()
        return max(ws.workdays) if ws.workdays else 4

    def parse_when(self, text: str) -> tuple[date | None, str | None] | None:
        """A day and/or start time written the way capture reads them (for the command menu).

        eod / eow are read by the same grammar (a deadline, never a time block)."""
        today = self._clock.today()
        phrase = " ".join(text.lower().split())
        if (day := deadline_day(phrase, today, self._last_workday())) is not None:
            return day, None
        return parse_when(text, today, self._last_workday())

    def meeting_defaults(self, parsed: ParsedCapture) -> ParsedCapture:
        """Fill the day, start and duration a meeting capture left out (shown in the preview)."""
        if parsed.kind != CaptureKind.MEETING or self._meetings is None:
            return parsed
        parsed.scheduled_date = parsed.scheduled_date or self._clock.today()
        parsed.start_time = parsed.start_time or self._meetings.default_start(parsed.scheduled_date)
        parsed.estimate_minutes = parsed.estimate_minutes or DEFAULT_MEETING_MINUTES
        return parsed

    def _capture_meeting(
        self, parsed: ParsedCapture, note: str, request: Request | None, project_id: str | None
    ) -> CaptureResult:
        if self._meetings is None:
            raise ValidationError("meetings are not available")
        if not parsed.title:
            raise ValidationError(
                "give the meeting a title, e.g. meeting: Sprint planning @mon @10:00 ~1h weekly"
            )
        parsed = self.meeting_defaults(parsed)
        assert parsed.scheduled_date and parsed.start_time and parsed.estimate_minutes
        out = self._meetings.schedule(
            parsed.title,
            parsed.scheduled_date,
            parsed.start_time,
            parsed.estimate_minutes,
            people=parsed.people,
            topic=parsed.tags[0] if parsed.tags else None,
            note=note,
            recurrence=parsed.recurrence,
            request=request,
            project_id=project_id,
        )
        if isinstance(out, Meeting):
            return CaptureResult(parsed, meeting=out, warnings=[])
        return CaptureResult(parsed, series=out, warnings=[])

    def capture(
        self,
        text: str,
        *,
        original: str = "",
        scheduled_date: date | None = None,
        project_id: str | None = None,
        key: str | None = None,
    ) -> CaptureResult:
        """All of it in one step, or nothing. ``original``: your own words, when AI rewrote them.
        ``scheduled_date`` and ``project_id``: for a task whose text names none (the list it was
        typed into). ``key``: sent again with the same one, nothing is made twice, however much
        later; what it made and was deleted since is not made anew."""
        if not text.strip():
            raise ValidationError("nothing to capture")
        request = Request.of("capture", key, text, original, scheduled_date, project_id)
        with self._one_at_a_time:  # a repeat waits for the first
            return (request and self._made_before(text, request)) or self._capture(
                text, original, scheduled_date, project_id, request
            )

    def _made_before(self, text: str, request: Request) -> CaptureResult | None:
        """What the first request with this key made; None: this is the first."""
        with self._uow.read() as uow:
            made = uow.audit.made_by(request.id)
        if made is None:
            return None
        what, asked = made
        if asked != request.print:
            raise ConflictError("this key was used for another text")
        out = CaptureResult(
            parse_capture(text, self._clock.today(), self._last_workday()), warnings=[]
        )
        try:
            if what == "task":
                out.task = self._tasks.get(request.id)
            elif what == "note":
                out.note = self._notes.get(request.id)
            elif self._meetings is not None and what == "meeting":
                out.meeting = self._meetings.get(request.id)[0]
                if out.meeting.cancelled:  # deleted, and kept for Undo
                    raise NotFoundError("meeting", request.id)
            else:
                with self._uow.read() as uow:
                    out.series = uow.meetings.get_series(f"app:{request.id}")
                if out.series is None:
                    raise NotFoundError("meeting series", request.id)
        except NotFoundError:
            raise GoneError("this was added before, and deleted since") from None
        return out

    def _capture(
        self,
        text: str,
        original: str,
        list_day: date | None,
        list_project: str | None,
        request: Request | None,
    ) -> CaptureResult:
        parsed = self._parse(text)
        warnings: list[str] = []
        if parsed.kind in (CaptureKind.CALL, CaptureKind.MEETING):
            project_id = self._hinted(parsed, warnings) or list_project
            take = self._capture_call if parsed.kind == CaptureKind.CALL else self._capture_meeting
            out = take(parsed, original, request, project_id)
            out.warnings = warnings
            return out
        if parsed.kind in (CaptureKind.IDEA, CaptureKind.NOTE):
            kind = NoteKind.IDEA if parsed.kind == CaptureKind.IDEA else NoteKind.GENERAL
            body = f"{parsed.title}\n\nMy words: {original}" if original else parsed.title
            note = self._notes.create(body=body, kind=kind, tags=parsed.tags, request=request)
            return CaptureResult(parsed, note=note, warnings=warnings)

        if not parsed.title:
            raise ValidationError("a task needs a title")
        project_id = self._hinted(parsed, warnings)
        for token in parsed.unparsed:
            warnings.append(f"didn't understand {token!r}; it stays in the title")
        day = self.task_day(parsed) or list_day
        warnings.extend(self.with_warnings(parsed))
        warnings.extend(self.deadline_warnings(day, parsed.due_date))
        task = self._tasks.create(
            parsed.title,
            scheduled_date=day,
            tags=parsed.tags,
            priority=parsed.priority,
            estimate_minutes=self._estimate_for(parsed.estimate_minutes),
            due_date=parsed.due_date,
            recurrence=(
                to_rule(parsed.recurrence) + (";FROM=COMPLETION" if parsed.from_completion else "")
                if parsed.recurrence
                else None
            ),
            project_id=project_id or list_project,
            description=original,
            with_person_id=self._person_id(parsed.with_name) if parsed.with_name else None,
            timebox_start=parsed.start_time if day is not None else None,
            request=request,
        )
        return CaptureResult(parsed, task=task, warnings=warnings)

    def _known_project(self, name: str) -> bool:
        with self._uow.read() as uow:
            return uow.projects.find_by_name(name) is not None

    def _hinted(self, parsed: ParsedCapture, warnings: list[str]) -> str | None:
        """The project ``+name`` means, if there is one; else it is said."""
        if not parsed.project_hint:
            return None
        with self._uow.read() as uow:
            project = uow.projects.find_by_name(parsed.project_hint)
        if project is None:
            kept = parsed.kind in (CaptureKind.CALL, CaptureKind.MEETING)
            said = "it stays in the text" if kept else "captured without it"
            warnings.append(f"unknown project {parsed.project_hint!r}; {said}")
            return None
        return project.id

    def _estimate_for(self, given: int | None) -> int | None:
        """A typed estimate (~45m) wins; otherwise a new task gets the workspace default."""
        if given is not None or self._workspace is None:
            return given
        return self._workspace().default_estimate_minutes or None

    def _capture_call(
        self, parsed: ParsedCapture, note: str, request: Request | None, project_id: str | None
    ) -> CaptureResult:
        if self._meetings is None:
            raise ValidationError("call logging is not available")
        if not parsed.people and not parsed.title:
            raise ValidationError("say who the call was with, e.g. call: Priya / ADR review ~30m")
        minutes = parsed.estimate_minutes or 30
        tz = self._tz() if self._tz else timezone.utc
        now = self._clock.now().astimezone(tz)
        if parsed.start_time:
            hh, mm = (int(x) for x in parsed.start_time.split(":"))
            start = now.replace(hour=hh, minute=mm, second=0, microsecond=0)
        else:
            start = (now - timedelta(minutes=minutes)).replace(second=0, microsecond=0)
        meeting = self._meetings.log_call(
            title=parsed.title,
            start_at=start,
            minutes=minutes,
            people=parsed.people,
            topic=parsed.tags[0] if parsed.tags else None,
            note=note,
            request=request,
            project_id=project_id,
        )
        return CaptureResult(parsed, meeting=meeting, warnings=[])
