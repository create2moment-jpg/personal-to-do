"""Today / day plan / review / capture / search / projects."""

from __future__ import annotations

import re
from datetime import date
from typing import Any, Literal

from fastapi import APIRouter, Query, Response, status

from ppos.application.capture import CaptureResult
from ppos.domain.daily import CapacitySummary
from ppos_api.deps import ContainerDep
from ppos_api.schemas import (
    CapacityOut,
    CaptureOut,
    CapturePreviewOut,
    CaptureRequest,
    DailyPlanOut,
    DailyPlanUpdate,
    DailyReviewUpdate,
    DatesParseOut,
    DatesParseRequest,
    NoteOut,
    ParsedWhenOut,
    ProjectCreate,
    ProjectOut,
    ProjectUpdate,
    RollOverRequest,
    SearchFoundOut,
    SearchHitOut,
    SearchWordsOut,
    TaskOut,
    TodayOut,
)
from ppos_api.serializers import MeetingSerializer, day_time_out

router = APIRouter(tags=["planning"])


def _capacity(cap: CapacitySummary) -> CapacityOut:
    return CapacityOut(
        capacity_minutes=cap.capacity_minutes,
        planned_minutes=cap.planned_minutes,
        unestimated_count=cap.unestimated_count,
        done_minutes=cap.done_minutes,
        remaining_capacity=cap.remaining_capacity,
        load_ratio=round(cap.load_ratio, 3) if cap.capacity_minutes else 0.0,
        overcommitted=cap.overcommitted,
    )


@router.get("/api/calendar/month/{month}")
def calendar_month(month: str, c: ContainerDep) -> list[dict[str, Any]]:
    """Per-day counts for the calendar gadget (days with nothing are left out)."""
    from ppos.application.calendar import month_marks

    marks = month_marks(month, c.tasks, c.meetings, c.settings_service.tz)
    return [m.__dict__ | {"day": m.day.isoformat()} for m in marks]


@router.get("/api/today", response_model=TodayOut)
def today(c: ContainerDep, day: date | None = None) -> TodayOut:
    view = c.days.today_view(day)
    ser = MeetingSerializer(c)
    return TodayOut(
        day=view.day,
        plan=DailyPlanOut.model_validate(view.plan),
        tasks=[TaskOut.model_validate(t) for t in view.tasks],
        overdue=[TaskOut.model_validate(t) for t in view.overdue],
        due_today_unscheduled=[TaskOut.model_validate(t) for t in view.due_today_unscheduled],
        due_elsewhere=[TaskOut.model_validate(t) for t in view.due_elsewhere],
        capacity=_capacity(view.capacity),
        journal=NoteOut.model_validate(view.journal) if view.journal else None,
        time=day_time_out(view.time) if view.time else None,
        meetings=[ser(m, view.series) for m in view.meetings],
    )


@router.patch("/api/days/{day}", response_model=DailyPlanOut)
def update_day(day: date, body: DailyPlanUpdate, c: ContainerDep) -> DailyPlanOut:
    return DailyPlanOut.model_validate(c.days.update_plan(day, body.model_dump(exclude_unset=True)))


@router.put("/api/days/{day}/review", response_model=DailyPlanOut)
def save_review(day: date, body: DailyReviewUpdate, c: ContainerDep) -> DailyPlanOut:
    changes = body.model_dump(exclude_unset=True)
    complete = bool(changes.pop("complete", False))
    return DailyPlanOut.model_validate(c.days.save_review(day, changes, complete))


@router.get("/api/days/{day}/review-draft")
def review_draft(day: date, c: ContainerDep) -> dict[str, Any]:
    return c.days.review_draft(day)


@router.post("/api/days/{day}/roll-over")
def roll_over(day: date, body: RollOverRequest, c: ContainerDep) -> dict[str, Any]:
    """Move a day's unfinished tasks on. ``undo`` goes to ``POST /api/weeks/roll-over/undo``,
    which leaves anything changed since as it is."""
    r = c.days.roll_over_day(day, body.to)
    return {
        "target": r.target.isoformat(),
        "tasks": [TaskOut.model_validate(t).model_dump(mode="json") for t in r.tasks],
        "moved": r.moved,
        "held": r.held,
        "past_due": r.past_due,
        "undo": r.undo,
    }


@router.post("/api/days/{day}/journal", response_model=NoteOut)
def journal(day: date, c: ContainerDep) -> NoteOut:
    note = c.notes.journal_for(day, create=True)
    assert note is not None
    return NoteOut.model_validate(note)


@router.post("/api/capture/preview", response_model=CapturePreviewOut)
def capture_preview(body: CaptureRequest, c: ContainerDep) -> CapturePreviewOut:
    parsed, project_name = c.capture.preview(body.text)
    return CapturePreviewOut(
        kind=parsed.kind,
        title=parsed.title,
        tags=parsed.tags,
        priority=int(parsed.priority),
        estimate_minutes=parsed.estimate_minutes,
        scheduled_date=parsed.scheduled_date,
        due_date=parsed.due_date,
        project_hint=parsed.project_hint,
        project_name=project_name,
        people=parsed.people,
        start_time=parsed.start_time,
        repeat=(
            parsed.recurrence.describe()
            + (", counted from completion" if parsed.from_completion else "")
            if parsed.recurrence
            else None
        ),
        unparsed=parsed.unparsed,
        warnings=parsed.warnings,
    )


@router.post("/api/dates/parse", response_model=DatesParseOut)
def dates_parse(body: DatesParseRequest, c: ContainerDep) -> DatesParseOut:
    """Read day/time phrases with the capture grammar (one answer per text; null if not a date)."""
    out: list[ParsedWhenOut | None] = []
    for text in body.texts:
        w = c.capture.parse_when(text)
        out.append(
            ParsedWhenOut(day=w[0], start_time=w[1], deadline=c.capture.is_deadline_phrase(text))
            if w
            else None
        )
    return DatesParseOut(results=out)


@router.post("/api/capture/ai")
def capture_ai(body: CaptureRequest, c: ContainerDep) -> dict[str, object]:
    """AI capture: free text -> a capture line plus its deterministic preview. Nothing is saved."""
    line, model = c.assistant.capture_line(body.text)
    preview = capture_preview(CaptureRequest(text=line), c)
    out: dict[str, object] = {
        "line": line,
        "model": model,
        "preview": preview.model_dump(mode="json"),
    }
    if (
        preview.kind == "task"
        and preview.scheduled_date is None
        and preview.due_date is None
        and preview.start_time is None
        and _NAMES_A_TIME.search(body.text)
    ):
        in_line = _TIME_PHRASE.search(line)
        if in_line:  # the line has the words, just not as a date the app reads
            phrase = in_line.group(0).strip()
            out["warning"] = (
                f"The line says “{phrase}” but not as a day or time the app reads, so it would go "
                f"to the Backlog. Write it as @{phrase} (for example “@tomorrow 15:00”) or keep "
                "your words."
            )
        else:
            out["warning"] = (
                "Your words name a day or a time, but the line lost it, so it would go to the "
                "Backlog. Add the day (for example “@tomorrow” or “@today 15:00”) or keep your "
                "words."
            )
    return out


_NAMES_A_TIME = re.compile(
    r"\b(?:today|tonight|tomorrow|next (?:week|month)|(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|"
    r"sat(?:ur)?|sun)(?:day)?|\d{1,2}(?::\d{2})?\s*[ap]\.?m|at \d{1,2}(?::\d{2})?|"
    r"\d{1,2}[/.]\d{1,2}|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? \d{1,2})\b",
    re.I,
)


_TIME_PHRASE = re.compile(
    _NAMES_A_TIME.pattern + r"(?:\s+(?:at\s+)?\d{1,2}(?::\d{2})?(?:\s*[ap]\.?m)?)?", re.I
)


def _keep_words(c: ContainerDep, result: CaptureResult, original: str) -> None:
    """The words you typed before AI rewrote them stay with what was created from them."""
    if result.task is not None and not result.task.description.strip():
        c.tasks.update(result.task.id, {"description": original})
        result.task = c.tasks.get(result.task.id)
    elif result.meeting is not None:
        note = f"{result.meeting.note}\n\n{original}".strip()
        result.meeting = c.meetings.update(result.meeting.id, {"note": note})
    elif result.note is not None:
        body = f"{result.note.body}\n\nMy words: {original}".strip()
        result.note = c.notes.update(result.note.id, {"body": body})


@router.post("/api/capture", response_model=CaptureOut, status_code=status.HTTP_201_CREATED)
def capture(body: CaptureRequest, c: ContainerDep) -> CaptureOut:
    result = c.capture.capture(body.text)
    original = (body.original or "").strip()
    if original and " ".join(original.split()) != " ".join(body.text.split()):
        _keep_words(c, result, original)
    return CaptureOut(
        kind=result.parsed.kind.value,
        task=TaskOut.model_validate(result.task) if result.task else None,
        note=NoteOut.model_validate(result.note) if result.note else None,
        warnings=result.warnings or [],
        meeting=MeetingSerializer(c)(result.meeting, {}) if result.meeting else None,
        series={
            "series_key": result.series.series_key,
            "title": result.series.title,
            "cadence": result.series.cadence or "",
        }
        if result.series
        else None,
    )


@router.get("/api/search", response_model=list[SearchHitOut])
def search(c: ContainerDep, q: str = Query(min_length=1, max_length=200),
           limit: int = Query(default=20, ge=1, le=100)) -> list[SearchHitOut]:  # fmt: skip
    return [SearchHitOut.model_validate(h) for h in c.search(q, limit)]


@router.get("/api/search/find", response_model=SearchFoundOut)
def find(c: ContainerDep, q: str = Query(min_length=1, max_length=200),
         limit: int = Query(default=20, ge=1, le=100),
         only: Literal["note"] | None = None) -> SearchFoundOut:  # fmt: skip
    """What the search boxes show: matches, words spelled a bit like them, and what was left out."""
    return SearchFoundOut.model_validate(c.find(q, limit, only))


@router.get("/api/search/words", response_model=SearchWordsOut)
def search_words(c: ContainerDep) -> SearchWordsOut:
    """Known tags, people and places, to suggest after ``tag:``, ``person:`` and ``in:``."""
    return SearchWordsOut.model_validate(c.search_words())


@router.get("/api/projects", response_model=list[ProjectOut])
def list_projects(c: ContainerDep, include_archived: bool = False) -> list[ProjectOut]:
    return [ProjectOut.model_validate(p) for p in c.projects.find(include_archived)]


@router.post("/api/projects", response_model=ProjectOut, status_code=status.HTTP_201_CREATED)
def create_project(body: ProjectCreate, c: ContainerDep) -> ProjectOut:
    data = body.model_dump()
    return ProjectOut.model_validate(c.projects.create(data.pop("name"), **data))


@router.get("/api/projects/stats")
def project_stats(c: ContainerDep) -> dict[str, dict[str, int]]:
    """Open and done top-level task counts per project (true totals, not a page)."""
    return {pid: {"open": o, "done": d} for pid, (o, d) in c.projects.stats().items()}


@router.delete("/api/projects/{project_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_project(project_id: str, c: ContainerDep) -> Response:
    c.projects.delete(project_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.patch("/api/projects/{project_id}", response_model=ProjectOut)
def update_project(project_id: str, body: ProjectUpdate, c: ContainerDep) -> ProjectOut:
    return ProjectOut.model_validate(
        c.projects.update(project_id, body.model_dump(exclude_unset=True))
    )
