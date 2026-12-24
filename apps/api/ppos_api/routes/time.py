"""Settings, meetings, calls, calendar import and time insights."""

from __future__ import annotations

from datetime import date, timedelta

from fastapi import APIRouter, Query, Response, status
from pydantic import BaseModel, ConfigDict

from ppos.application.meetings import annotated
from ppos.domain.meetings import Meeting, MeetingKind, Recurrence
from ppos_api.answers import declared
from ppos_api.answers.planning import (
    CalendarImportOut,
    ForgottenOut,
    ScheduledOut,
    SeriesEndedOut,
    SeriesPlanSavedOut,
    SeriesSavedOut,
)
from ppos_api.deps import ContainerDep
from ppos_api.schemas import (
    CallCreate,
    IcsImportIn,
    IcsImportOut,
    InsightsOut,
    MeetingNoteOpen,
    MeetingNoteOut,
    MeetingOut,
    MeetingUpdate,
    NamedOut,
    RankedOut,
    RemovableMeetingOut,
    ScheduleIn,
    SeriesOut,
    SeriesPlanPatch,
    SeriesRankOut,
    SeriesUpdate,
    TimezoneDetect,
    WorkspaceSettingsOut,
    WorkspaceSettingsUpdate,
)
from ppos_api.serializers import MeetingSerializer, day_time_out

router = APIRouter(tags=["time"])


def _settings_out(c: ContainerDep) -> WorkspaceSettingsOut:
    s = c.settings_service.get()
    return WorkspaceSettingsOut(
        **s.to_dict(),
        layouts_rev=s.layouts_rev,
        work_minutes=s.work_minutes,
        timezone_confirmed=c.settings_service.timezone_confirmed(),
    )


@router.get("/api/settings", response_model=WorkspaceSettingsOut)
def get_settings(c: ContainerDep) -> WorkspaceSettingsOut:
    return _settings_out(c)


@router.post("/api/settings/detect-timezone", response_model=WorkspaceSettingsOut)
def detect_timezone(body: TimezoneDetect, c: ContainerDep) -> WorkspaceSettingsOut:
    """First run: adopt the browser's time zone if none was chosen yet."""
    c.settings_service.detect_timezone(body.timezone)
    return _settings_out(c)


@router.patch("/api/settings", response_model=WorkspaceSettingsOut)
def update_settings(body: WorkspaceSettingsUpdate, c: ContainerDep) -> WorkspaceSettingsOut:
    changes = body.model_dump(
        exclude_none=True, exclude={"expected_layouts_rev", "shortcut_changes"}
    )
    c.settings_service.update(
        changes,
        expected_layouts_rev=body.expected_layouts_rev,
        shortcut_changes=body.shortcut_changes,
    )
    return _settings_out(c)


@router.get("/api/meetings", response_model=list[MeetingOut])
def list_meetings(c: ContainerDep, start: date, end: date) -> list[MeetingOut]:
    meetings, series = c.meetings.between(start, end)
    ser = MeetingSerializer(c)
    return [ser(m, series) for m in meetings]


@router.post("/api/meetings", response_model=MeetingOut, status_code=status.HTTP_201_CREATED)
def log_call(body: CallCreate, c: ContainerDep) -> MeetingOut:
    m = c.meetings.log_call(
        title=body.title,
        start_at=body.start_at,
        minutes=body.minutes,
        people=body.people,
        topic=body.topic,
        note=body.note,
        rating=body.rating,
        kind=MeetingKind(body.kind),
        project_id=body.project_id,
    )
    return MeetingSerializer(c)(m, {})


@router.get("/api/meetings/{meeting_id}", response_model=MeetingOut)
def get_meeting(meeting_id: str, c: ContainerDep) -> MeetingOut:
    m, series = c.meetings.get(meeting_id)
    return MeetingSerializer(c)(m, series)


@router.patch("/api/meetings/{meeting_id}", response_model=MeetingOut)
def update_meeting(meeting_id: str, body: MeetingUpdate, c: ContainerDep) -> MeetingOut:
    changes, base = body.parts()
    if changes.pop("clear_status", False):
        changes["status"] = None
    m = c.meetings.update(meeting_id, changes, base)
    series = {}
    if m.series_key:
        s = c.meetings.between(m.start_at.date(), m.start_at.date())[1].get(m.series_key)
        series = {m.series_key: s} if s else {}
    return MeetingSerializer(c)(m, series)


@router.post("/api/meetings/{meeting_id}/note", response_model=MeetingNoteOut)
def open_meeting_note(meeting_id: str, body: MeetingNoteOpen, c: ContainerDep) -> MeetingNoteOut:
    """The meeting's note, made on the first call (B-119)."""
    if body.use:
        opened = c.meeting_notes.use(meeting_id, body.use)
    else:
        opened = c.meeting_notes.open(meeting_id, body.deleted)
    return MeetingNoteOut(note_id=opened.note_id, deleted=opened.deleted)


@router.delete("/api/meetings/{meeting_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_meeting(meeting_id: str, c: ContainerDep) -> Response:
    c.meetings.delete(meeting_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/api/meetings/{meeting_id}/restore", response_model=MeetingOut)
def restore_meeting(meeting_id: str, c: ContainerDep) -> MeetingOut:
    """Undo a delete: the same meeting comes back with its notes, people and status."""
    c.meetings.restore(meeting_id)
    m, series = c.meetings.get(meeting_id)
    return MeetingSerializer(c)(m, series)


@router.get("/api/meeting-series", response_model=list[SeriesOut])
def list_series(c: ContainerDep) -> list[SeriesOut]:
    templates = c.meeting_notes.templates()
    return [
        SeriesOut(
            series_key=o.series.series_key,
            title=o.series.title,
            cadence=o.series.cadence,
            default_status=o.series.default_status,
            rating=o.series.rating,
            notes=o.series.notes,
            topic=o.topic_name,
            occurrences_4w=o.occurrences_4w,
            avg_minutes=o.avg_minutes,
            minutes_per_month=o.minutes_per_month,
            project_id=o.series.project_id,
            next_start=o.next_start,
            last_start=o.last_start,
            source=o.series.source,
            plan=o.series.plan,
            people=o.people,
            template_id=templates.get(o.series.series_key),
        )
        for o in c.meetings.series_overview()
    ]


@router.post(
    "/api/meetings/schedule",
    status_code=status.HTTP_201_CREATED,
    responses=declared(ScheduledOut, 201),
)
def schedule_meeting(body: ScheduleIn, c: ContainerDep) -> dict[str, object]:
    """Add a meeting you organise or attend — once or recurring."""
    rec = Recurrence(**body.recurrence.model_dump()) if body.recurrence else None
    result = c.meetings.schedule(
        body.title, body.day, body.start_time, body.minutes,
        people=body.people, topic=body.topic, location=body.location,
        note=body.note, kind=body.kind, recurrence=rec, project_id=body.project_id,
    )  # fmt: skip
    if isinstance(result, Meeting):
        return {"meeting": MeetingSerializer(c)(result, {}).model_dump(mode="json")}
    return {"series_key": result.series_key, "cadence": result.cadence, "title": result.title}


@router.patch("/api/meeting-series/{series_key}/plan", responses=declared(SeriesPlanSavedOut))
def edit_series_plan(series_key: str, body: SeriesPlanPatch, c: ContainerDep) -> dict[str, object]:
    changes = body.model_dump(exclude_unset=True)
    if body.recurrence is not None:
        changes["recurrence"] = Recurrence(**body.recurrence.model_dump())
    s = c.meetings.edit_series(series_key, changes)
    return {"series_key": s.series_key, "cadence": s.cadence, "title": s.title, "kept": s.kept}


@router.delete(
    "/api/meeting-series/{series_key}",
    status_code=status.HTTP_200_OK,
    responses=declared(SeriesEndedOut),
)
def end_series(series_key: str, c: ContainerDep) -> dict[str, int]:
    removed, kept = c.meetings.end_series(series_key)
    return {"removed": removed, "kept": kept}


@router.patch(
    "/api/meeting-series/{series_key:path}", response_model=dict, responses=declared(SeriesSavedOut)
)
def update_series(series_key: str, body: SeriesUpdate, c: ContainerDep) -> dict[str, str]:
    changes, base = body.parts()
    if "template_id" in changes:
        c.meeting_notes.set_template(series_key, changes.pop("template_id"))
        if not changes:
            found = c.meetings.series_of(series_key)
            return {"series_key": found.series_key, "default_status": found.default_status}
    s = c.meetings.update_series(series_key, changes, base)
    return {"series_key": s.series_key, "default_status": s.default_status}


@router.post("/api/calendar/import", response_model=IcsImportOut)
def import_calendar(body: IcsImportIn, c: ContainerDep) -> IcsImportOut:
    r = c.meetings.import_ics(body.filename, body.content, remove_missing=body.remove_missing)
    return IcsImportOut(
        **{k: v for k, v in r.__dict__.items() if k != "removable"},
        removable=[
            RemovableMeetingOut(
                id=m.id, title=m.title, start_at=m.start_at, keeps_notes=annotated(m)
            )
            for m in r.removable
        ],
    )


@router.get("/api/calendar/last-import", responses=declared(CalendarImportOut | None))
def last_import(c: ContainerDep) -> dict[str, object] | None:
    return c.meetings.last_import()


@router.get("/api/people", response_model=list[NamedOut])
def people(c: ContainerDep) -> list[NamedOut]:
    return [NamedOut.model_validate(p) for p in c.meetings.people()]


@router.delete("/api/people/{person_id}", responses=declared(ForgottenOut))
def forget_person(person_id: str, c: ContainerDep) -> dict[str, str]:
    """Delete a person; the token undoes it (same person, talking points and links)."""
    return {"undo": c.meetings.forget_person(person_id)}


@router.post("/api/people/undo-delete/{token}", response_model=NamedOut)
def undo_forget_person(token: str, c: ContainerDep) -> NamedOut:
    person, _skipped = c.meetings.undo_forget_person(token)
    return NamedOut.model_validate(person)


@router.get("/api/topics", response_model=list[NamedOut])
def topics(c: ContainerDep) -> list[NamedOut]:
    return [NamedOut.model_validate(t) for t in c.meetings.topics()]


@router.get("/api/insights/time", response_model=InsightsOut)
def time_insights(
    c: ContainerDep,
    start: date | None = None,
    end: date | None = None,
    days: int = Query(default=7, ge=1, le=366),
) -> InsightsOut:
    end = end or c.clock.today()
    start = start or end - timedelta(days=days - 1)
    r = c.meetings.insights(start, end)
    return InsightsOut(
        start=r.start,
        end=r.end,
        days=[day_time_out(d) for d in r.days],
        meeting_minutes=r.meeting_minutes,
        work_minutes=r.work_minutes,
        available_minutes=r.available_minutes,
        meetings_count=r.meetings_count,
        calls_count=r.calls_count,
        by_person=[RankedOut(name=n, minutes=m, count=k) for n, m, k in r.by_person],
        by_topic=[RankedOut(name=n, minutes=m, count=k) for n, m, k in r.by_topic],
        by_series=[
            SeriesRankOut(series_key=s, title=t, minutes=m, count=k, rating=rt)
            for s, t, m, k, rt in r.by_series
        ],
        rated_minutes=r.rated_minutes,
        avg_rating=r.avg_rating,
        reconsider=r.reconsider,
    )


class WeekStatOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    week_start: date
    tasks_done: int
    done_estimate: int
    actual_minutes: int
    accuracy: float | None
    planned: int
    planned_done: int
    reliability: float | None
    meeting_minutes: int
    work_minutes: int
    available_minutes: int


class TrendsOut(BaseModel):
    weeks: list[WeekStatOut]
    by_project: list[tuple[str, int, int]]
    by_topic: list[tuple[str, int, int]]
    by_person: list[tuple[str, int, int]]


@router.get("/api/insights/trends", response_model=TrendsOut)
def trends(c: ContainerDep, weeks: int = Query(default=12, ge=2, le=52)) -> TrendsOut:
    t = c.insights.trends(weeks)
    return TrendsOut(
        weeks=[WeekStatOut.model_validate(w) for w in t.weeks],
        by_project=t.by_project,
        by_topic=t.by_topic,
        by_person=t.by_person,
    )
