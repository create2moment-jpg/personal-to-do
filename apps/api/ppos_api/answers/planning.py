"""Tasks in bulk, rolling days and weeks over, the calendar, meetings, projects."""

from __future__ import annotations

from typing import Literal

from ppos.domain.tasks import TaskStatus
from ppos_api.answers import Answer, may_be_missing
from ppos_api.schemas import CapturePreviewOut, MeetingOut, TaskOut


class TaskCountOut(Answer):
    total: int


class WithoutEstimateOut(Answer):
    count: int


class EstimateStampOut(Answer):
    id: str
    stamp: str


class EstimatesGivenOut(Answer):
    minutes: int
    ids: list[str]
    items: list[EstimateStampOut]


class EstimatesUndoneOut(Answer):
    restored: int


class TasksEmptiedOut(Answer):
    removed: int
    skipped: int


class UndoRecordOut(Answer):
    """A task as a roll-over found it; sent back as it is to undo."""

    id: str
    status: TaskStatus
    scheduled_date: str | None
    timebox_start: str | None
    repeat_anchor: str | None
    position: float
    stamp: str


class WeekRolledOut(Answer):
    moved: int
    kept_times: int
    cleared_times: int
    past_due: int
    spread: int
    held: int
    kept_routines: list[str]
    target: Literal["this_week", "next_week"]
    undo: list[UndoRecordOut]


class RollOverUndoneOut(Answer):
    restored: int
    skipped: int


class DayRolledOut(Answer):
    target: str
    tasks: list[TaskOut]
    moved: int
    held: int
    past_due: int
    undo: list[UndoRecordOut]


class DayReviewDraftOut(Answer):
    completed: list[str]
    unfinished: str
    blockers: str
    tomorrow_first_task: str


class DayMarksOut(Answer):
    day: str
    meetings: int
    planned: int
    due: int
    done: int


class CaptureReadByAiOut(Answer):
    line: str
    model: str
    preview: CapturePreviewOut
    warning: str | None = may_be_missing()


class ProjectCountsOut(Answer):
    open: int
    done: int


class ScheduledOut(Answer):
    """One meeting, or the series that was made."""

    meeting: MeetingOut | None = may_be_missing()
    series_key: str | None = may_be_missing()
    cadence: str | None = may_be_missing()
    title: str | None = may_be_missing()


class SeriesPlanSavedOut(Answer):
    series_key: str
    cadence: str
    title: str
    kept: int


class SeriesEndedOut(Answer):
    removed: int
    kept: int


class SeriesSavedOut(Answer):
    series_key: str
    default_status: str


class CalendarImportOut(Answer):
    id: str
    filename: str
    imported_at: str
    window_start: str
    window_end: str
    events: int
    series: int


class ForgottenOut(Answer):
    undo: str
