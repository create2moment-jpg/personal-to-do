"""HTTP request/response models (presentation layer only)."""

from __future__ import annotations

from datetime import date, datetime
from typing import Annotated, Any, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field

from ppos.application.bases import Base
from ppos.domain.capture import CaptureKind
from ppos.domain.meetings import Attendance, MeetingKind
from ppos.domain.note_homes import NoteHome
from ppos.domain.notes import EntityType, NoteKind
from ppos.domain.planning import SprintStatus
from ppos.domain.projects import NEXT_STEP_MAX, ProjectKind, ProjectStatus
from ppos.domain.tasks import TaskKind, TaskStatus


def _plausible_year(v: date | None) -> date | None:
    """A half-typed year (0002) or a typo (20277) is never a date anyone meant."""
    if v is not None and not 2000 <= v.year <= 2100:
        raise ValueError("Dates must fall between the years 2000 and 2100. Check the year.")
    return v


PlanDate = Annotated[date | None, AfterValidator(_plausible_year)]
PlanDay = Annotated[date, AfterValidator(_plausible_year)]


class Out(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class TaskOut(Out):
    id: str
    title: str
    description: str
    notes: str
    status: TaskStatus
    priority: int
    estimate_minutes: int | None
    actual_minutes: int
    project_id: str | None
    area: str | None
    parent_id: str | None
    tags: list[str]
    due_date: date | None
    scheduled_date: date | None
    recurrence: str | None
    position: float
    outline_position: float = 0.0  # the order in the roadmap outline (``position`` is the columns')
    created_at: datetime
    updated_at: datetime
    completed_at: datetime | None
    sprint_id: str | None = None
    commitment: Literal["committed", "stretch"] | None = None
    goal_id: str | None = None
    deleted_at: datetime | None = None
    timebox_start: str | None = None
    repeat_anchor: date | None = None
    kind: TaskKind = TaskKind.TASK
    parent_kind: TaskKind | None = None  # a task under a task is a subtask; under a story it is not
    with_person_id: str | None = None  # handed to this person
    with_since: datetime | None = None  # since when (only meant while somebody has it)


class TaskCreate(BaseModel):
    title: str = Field(min_length=1, max_length=500)
    description: str = ""
    notes: str = ""
    status: TaskStatus = TaskStatus.BACKLOG
    priority: int = Field(default=4, ge=1, le=4)
    estimate_minutes: int | None = Field(default=None, ge=0)
    project_id: str | None = None
    goal_id: str | None = None
    area: str | None = None
    parent_id: str | None = None
    tags: list[str] = []
    due_date: PlanDate = None
    scheduled_date: PlanDate = None
    recurrence: str | None = None
    kind: TaskKind = TaskKind.TASK
    with_person_id: str | None = None
    position: float | None = None  # its place in the Today / Week / Backlog column
    outline_position: float | None = None  # its place among its siblings in the roadmap outline


SaveKey = Annotated[str, Field(min_length=8, max_length=80)]


class BasedOn(BaseModel):
    """A change of fields that people type into."""

    base: dict[str, Any] | None = Field(
        default=None,
        max_length=20,
        description="for a field that is sent: what was in it when the typing began. The save is "
        "refused (409) when another window has changed it since",
    )

    save_key: str | None = Field(
        default=None,
        min_length=8,
        max_length=80,
        description="this save's own key: sent again after it arrived, it is answered with 409 "
        "(AlreadySavedError) and writes nothing",
    )
    earlier_keys: list[SaveKey] = Field(
        default=[],
        max_length=50,
        description="saves of the same typing whose answer never came, oldest first",
    )

    def parts(self) -> tuple[dict[str, Any], Base]:
        """(what was sent, its base)."""
        changes = self.model_dump(exclude_unset=True)
        base = Base(changes.pop("base", None), self.save_key, self.earlier_keys)
        for name in ("save_key", "earlier_keys"):
            changes.pop(name, None)
        return changes, base


class TaskUpdate(BasedOn):
    title: str | None = Field(default=None, min_length=1, max_length=500)
    description: str | None = None
    notes: str | None = None
    priority: int | None = Field(default=None, ge=1, le=4)
    estimate_minutes: int | None = Field(default=None, ge=0)
    actual_minutes: int | None = Field(default=None, ge=0)
    project_id: str | None = None
    with_person_id: str | None = None
    with_since: datetime | None = None  # only with with_person_id: Undo gives the old date back
    goal_id: str | None = None
    area: str | None = None
    parent_id: str | None = None
    tags: list[str] | None = None
    due_date: PlanDate = None
    recurrence: str | None = None
    position: float | None = None
    outline_position: float | None = None
    # Planning fields: sent together with ``due_date`` they change in the same transaction (⌘K "due"
    # and its Undo). They cannot be combined with other fields.
    status: TaskStatus | None = None
    scheduled_date: PlanDate = None
    unschedule: bool = False
    timebox_start: str | None = None
    kind: TaskKind | None = None


class RollupOut(BaseModel):
    total: int
    done: int
    in_progress: int
    blocked: int
    open: int
    estimate_minutes: int
    done_minutes: int
    percent: int | None
    earliest: date | None
    latest: date | None
    overdue: int
    children: int
    descendants: int


class CrumbOut(BaseModel):
    id: str
    title: str
    kind: TaskKind


class TaskMove(BaseModel):
    status: TaskStatus | None = None
    scheduled_date: PlanDate = None
    unschedule: bool = False
    position: float | None = None


class ProjectOut(Out):
    id: str
    name: str
    description: str
    area: str | None
    status: ProjectStatus
    color: str | None
    created_at: datetime
    updated_at: datetime
    emoji: str | None = None
    kind: ProjectKind
    next_step: str


class BlockedTaskOut(Out):
    task: TaskOut
    waits_for: list[str]  # titles of the unfinished tasks it depends on


class TouchedOut(Out):
    kind: Literal["task", "note", "board"]
    id: str
    title: str
    at: datetime
    what: Literal["added", "edited", "done"]
    locked: bool


class PageItemOut(Out):
    id: str
    title: str
    updated_at: datetime
    locked: bool
    emoji: str | None = None


class ColumnTaskOut(Out):
    id: str
    title: str
    priority: int
    waits_for: list[str]


class ProjectColumnOut(Out):
    project: ProjectOut
    in_progress: list[ColumnTaskOut]
    in_progress_total: int
    blocked: list[ColumnTaskOut]
    blocked_total: int
    last_activity: datetime | None


class PageMeetingOut(Out):
    id: str
    title: str
    kind: str
    start_at: datetime
    all_day: bool
    series: bool
    note_id: str | None
    note_locked: bool
    open_points: list[str]  # of its note; none of a locked one
    open_total: int


class MetOut(Out):
    id: str
    name: str
    meetings: int
    last_at: datetime


class WeekCountOut(BaseModel):
    week: date  # its Monday
    tasks: int  # done
    files: int  # notes and boards worked on
    meetings: int  # held
    logged_minutes: int  # time entered on tasks


class DoneTaskOut(Out):
    id: str
    title: str
    at: datetime


class WorkedOnOut(Out):
    kind: Literal["note", "board"]
    id: str
    title: str
    locked: bool


class HeldMeetingOut(Out):
    id: str
    title: str
    start_at: datetime
    all_day: bool
    minutes: int
    people: list[str]


class LoggedTimeOut(Out):
    id: str
    title: str
    minutes: int


class ActivityWeekOut(Out):
    week: date
    tasks: list[DoneTaskOut]
    files: list[WorkedOnOut]
    meetings: list[HeldMeetingOut]
    logged: list[LoggedTimeOut]


class ActivityOut(Out):
    """What happened in a project, week by week, oldest first."""

    weeks: list[ActivityWeekOut]
    boards_from: date | None  # changes to boards are recorded from this day on


class ProjectPageOut(Out):
    """A project's page. Notes and boards come with their titles only, never their text."""

    project: ProjectOut
    open: int
    done: int
    done_latest: list[TaskOut]
    done_week: int
    in_progress: list[TaskOut]
    in_progress_total: int
    blocked: list[BlockedTaskOut]
    blocked_total: int
    next: list[TaskOut]
    next_total: int
    recent: list[TouchedOut]
    notes: list[PageItemOut]
    notes_total: int
    boards: list[PageItemOut]
    boards_total: int
    meetings_next: list[PageMeetingOut]
    meetings_last: list[PageMeetingOut]
    people: list[MetOut]  # met in its meetings, the latest first
    people_total: int
    weeks: list[WeekCountOut]  # the last twelve, this one last
    boards_from: date | None  # set when some of them are older than the record of board changes


class ProjectCreate(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    description: str = ""
    area: str | None = None
    color: str | None = None
    emoji: str | None = Field(default=None, max_length=16)
    kind: ProjectKind = ProjectKind.OUTCOME
    next_step: str = Field(default="", max_length=NEXT_STEP_MAX)


class ProjectUpdate(BasedOn):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = None
    area: str | None = None
    status: ProjectStatus | None = None
    color: str | None = None
    emoji: str | None = Field(default=None, max_length=16)
    kind: ProjectKind | None = None
    next_step: str | None = Field(default=None, max_length=NEXT_STEP_MAX)


class NoteOut(Out):
    pictures_open: int = 0  # just locked: pictures that stay readable, something open uses them
    id: str
    title: str
    body: str
    kind: NoteKind
    project_id: str | None
    home: NoteHome  # moved with POST /api/notes/move
    area_id: str | None
    note_date: date | None
    tags: list[str]
    version: int
    created_at: datetime
    updated_at: datetime
    links_updated: int = 0  # after a rename: other notes whose [[links]] were updated
    links_why: str = ""  # ... and why they could not follow: unlinkable or taken
    links_locked: int = 0  # ... and locked notes that still link to the old title
    rev: int = 0  # revision to send back as base_rev when saving
    locked: bool = False  # encrypted with the lock password
    sealed: bool = False  # locked and not unlocked now: body is not sent
    starred: bool = False
    dialogue_page: bool = False  # the page of a review or dialogue, or made from one
    inline_tags: list[str] = []  # #tags written in the text (the explicit ones are in ``tags``)


class NoteSummaryOut(Out):
    id: str
    title: str
    kind: NoteKind
    home: NoteHome
    project_id: str | None
    area_id: str | None
    note_date: date | None
    tags: list[str]
    inline_tags: list[str] = []
    version: int
    created_at: datetime
    updated_at: datetime
    locked: bool = False
    starred: bool = False
    preview: str = ""  # the first words as plain text; empty for a locked note


class NoteCreate(BaseModel):
    title: str = ""
    body: str = ""
    kind: NoteKind = NoteKind.GENERAL
    home: NoteHome | None = None  # left out: the project if one is given, else the Inbox
    project_id: str | None = None
    area_id: str | None = None
    note_date: date | None = None
    tags: list[str] = []
    # "my copy": the title is a base; the server numbers it ("Title (my copy 2)")
    copy_label: str | None = Field(default=None, min_length=1, max_length=40)
    client_key: str | None = Field(default=None, min_length=8, max_length=80)  # retry-safe copy
    locked: bool = False  # encrypted from the start (needs the lock open; 423 otherwise)
    # the note this text comes from (a copy, a draft made of it): what holds for it holds for this
    copy_of: str | None = Field(default=None, max_length=64)


NoteVersionReason = Literal[
    "autosave",
    "saved",
    "before improve",
    "before restore",
    "before raw delete",
    "before raw convert",
    "before rewrite",
    "improved",
]


class NoteUpdate(BaseModel):
    title: str | None = None
    body: str | None = None
    kind: NoteKind | None = None
    project_id: str | None = None
    note_date: date | None = None
    tags: list[str] | None = None
    snapshot: bool = False  # close the editing window: the next change starts a new version
    base_rev: int | None = None  # the revision this edit was based on; stale -> 409
    propagate_links: bool = True  # a rename rewrites [[links]] in other notes
    reason: NoteVersionReason | None = None  # why a version is kept (History shows it)
    keep_stored: bool = False  # written over unseen text: that text goes into History first


class NoteVersionOut(Out):
    note_id: str
    version: int
    title: str
    body: str
    created_at: datetime
    reason: str = ""


class LinkCreate(BaseModel):
    source_type: EntityType
    source_id: str
    target_type: EntityType
    target_id: str


class LinkOut(Out):
    id: str
    source_type: EntityType
    source_id: str
    target_type: EntityType
    target_id: str
    created_at: datetime


class DailyReviewOut(Out):
    unfinished: str
    blockers: str
    learning: str
    wins: str
    tomorrow_first_task: str
    completed_at: datetime | None


class DailyPlanOut(Out):
    day: date
    capacity_minutes: int
    objective: str
    top_priority_ids: list[str]
    review: DailyReviewOut
    updated_at: datetime | None
    capacity_mode: Literal["auto", "manual"] = "auto"


class DailyPlanUpdate(BasedOn):
    objective: str | None = Field(default=None, max_length=1000)
    capacity_minutes: int | None = Field(default=None, ge=0, le=1440)
    top_priority_ids: list[str] | None = Field(default=None, max_length=3)
    capacity_mode: str | None = Field(default=None, pattern="^(auto|manual)$")


class DailyReviewUpdate(BasedOn):
    unfinished: str | None = None
    blockers: str | None = None
    learning: str | None = None
    wins: str | None = None
    tomorrow_first_task: str | None = None
    complete: bool = False


class CapacityOut(BaseModel):
    capacity_minutes: int
    planned_minutes: int
    unestimated_count: int
    done_minutes: int
    remaining_capacity: int
    load_ratio: float
    overcommitted: bool


class TodayOut(BaseModel):
    day: date
    plan: DailyPlanOut
    tasks: list[TaskOut]
    overdue: list[TaskOut]
    due_today_unscheduled: list[TaskOut]
    due_elsewhere: list[TaskOut] = []  # due this day (or past due) but planned for another day
    capacity: CapacityOut
    journal: NoteOut | None
    time: DayTimeOut | None = None
    meetings: list[MeetingOut] = []


class RollOverRequest(BaseModel):
    to: PlanDate = None


class CaptureRequest(BaseModel):
    text: str = Field(min_length=1, max_length=10_000)
    # what you typed before AI rewrote it into ``text``: kept as the task's description, the
    # meeting's note or the note's text, so the words you wrote are never thrown away
    original: str | None = Field(default=None, max_length=10_000)
    # the list it was typed into: fills what the text leaves out, in the same step
    scheduled_date: PlanDate = None
    project_id: str | None = None
    client_key: str | None = Field(  # sent again with the same key, nothing is made twice
        default=None, min_length=8, max_length=80
    )


class DatesParseRequest(BaseModel):
    texts: list[str] = Field(max_length=12)


class ParsedWhenOut(BaseModel):
    day: date | None
    start_time: str | None
    deadline: bool = False  # eod / eow: due that day, not a time block


class DatesParseOut(BaseModel):
    results: list[ParsedWhenOut | None]


class CapturePreviewOut(BaseModel):
    kind: CaptureKind
    title: str
    tags: list[str]
    priority: int
    estimate_minutes: int | None
    scheduled_date: date | None
    due_date: date | None
    project_hint: str | None
    project_name: str | None
    with_token: str | None = None  # "with:Sam" as typed (a task only)
    with_name: str | None = None  # who it is, when it names one person
    with_choices: list[str] = []  # who it could be, when it names several
    people: list[str] = []
    start_time: str | None = None
    repeat: str | None = None  # human-readable, meetings only
    unparsed: list[str] = []  # @tokens a task capture did not understand
    warnings: list[str] = []  # understood, but worth a second look (planned after its deadline)


class CaptureOut(BaseModel):
    kind: str
    task: TaskOut | None
    note: NoteOut | None
    warnings: list[str]
    meeting: MeetingOut | None = None
    series: dict[str, str] | None = None  # {series_key, title, cadence} for a recurring meeting


class SearchHitOut(Out):
    entity_type: EntityType
    entity_id: str
    title: str
    snippet: str
    score: float
    home: str | None = None  # where a note lives, in words


class SearchPassageOut(Out):
    document_id: str
    document_title: str
    chunk_id: str
    page_start: int | None
    page_end: int | None
    section: str | None
    snippet: str


class PictureHitOut(Out):
    entity_type: str
    entity_id: str
    title: str
    snippet: str
    picture: str


class SearchFoundOut(Out):
    hits: list[SearchHitOut]
    documents: list[SearchPassageOut]
    similar: list[SearchHitOut]
    similar_documents: list[SearchPassageOut]
    pictures: list[PictureHitOut] = Field(default_factory=list)
    notices: list[str]


class SearchWordsOut(Out):
    tags: list[str]
    people: list[str]
    places: list[str]


class HealthOut(BaseModel):
    status: str
    version: str
    schema_version: int
    data_dir: str
    demo: bool
    ai: dict[str, Any]
    restore_epoch: int = 0  # bumped by every in-app restore; other tabs compare and reload
    restoring: bool = False
    workspace: str = ""  # which data this is: what a browser keeps is offered only there
    restore_notice: str | None = None  # an interrupted restore was finished/undone at start
    backup_problem: str | None = None  # the last automatic backup failed (full disk, permissions)
    copy_reminder: str | None = None  # the encrypted copy in a second place is overdue
    build: str = ""  # the version this server runs; a page that sees another one asks to reload
    disk_full: str | None = None  # nothing can be saved now, perhaps not even read
    disk_low: str | None = None  # little space is left
    disk_help: str | None = None  # what helps against either


# --------------------------------------------------------------------------- Phase 2/3


class WorkspaceSettingsOut(BaseModel):
    timezone: str
    work_start: str
    work_end: str
    workdays: list[int]
    buffer_percent: int
    sprint_length_days: int
    default_task_minutes: int
    default_estimate_minutes: int = 30
    estimate_step_minutes: int = 15
    picture_text: bool = False
    ask_ai: bool = True
    speaking: bool = False
    speaking_language: str = "auto"
    speaking_engine: str = "auto"
    speaking_words: str = ""
    layouts: dict[str, Any] = Field(default_factory=dict)
    shortcuts: dict[str, str] = Field(default_factory=dict)
    layouts_rev: str = ""  # fingerprint of `layouts`; a save sends it back
    work_minutes: int
    timezone_confirmed: bool = True


class TimezoneDetect(BaseModel):
    timezone: str


class WorkspaceSettingsUpdate(BaseModel):
    timezone: str | None = None
    work_start: str | None = Field(default=None, pattern=r"^\d{1,2}:\d{2}$")
    work_end: str | None = Field(default=None, pattern=r"^\d{1,2}:\d{2}$")
    workdays: list[int] | None = None
    buffer_percent: int | None = Field(default=None, ge=0, le=50)
    sprint_length_days: int | None = Field(default=None, ge=7, le=28)
    default_task_minutes: int | None = Field(default=None, ge=0, le=480)
    default_estimate_minutes: int | None = Field(default=None, ge=0, le=480)
    estimate_step_minutes: int | None = Field(default=None, ge=5, le=30)
    picture_text: bool | None = None
    ask_ai: bool | None = None
    speaking: bool | None = None
    speaking_language: Literal["auto", "de", "en"] | None = None
    speaking_engine: Literal["auto", "parakeet", "whisper"] | None = None
    speaking_words: str | None = Field(default=None, max_length=15_000)
    layouts: dict[str, Any] | None = None
    # the whole map ({} puts every key back), or only what changed (null: back to the default)
    shortcuts: dict[str, str] | None = None
    shortcut_changes: dict[str, str | None] | None = None
    # the `layouts_rev` this change is based on: 409 when the stored one is another by now
    expected_layouts_rev: str | None = None


class SprintOut(Out):
    id: str
    name: str
    goal: str
    start_date: date
    end_date: date
    status: SprintStatus
    review_summary: str
    review_lessons: str
    completed_at: datetime | None


class SprintCreate(BaseModel):
    name: str = ""
    goal: str = ""
    start_date: date | None = None
    end_date: date | None = None


class SprintUpdate(BasedOn):
    name: str | None = None
    goal: str | None = None
    start_date: date | None = None
    end_date: date | None = None
    review_summary: str | None = None
    review_lessons: str | None = None


class SprintTasksAdd(BaseModel):
    task_ids: list[str] = Field(min_length=1, max_length=500)
    commitment: str = Field(default="committed", pattern="^(committed|stretch)$")


class SprintComplete(BaseModel):
    rollover: str = Field(default="next", pattern="^(next|backlog)$")
    summary: str = ""
    lessons: str = ""


class BurndownPointOut(BaseModel):
    day: date
    remaining_minutes: int
    ideal_minutes: float
    scope_minutes: int


class SprintSummaryOut(BaseModel):
    sprint: SprintOut
    tasks: list[TaskOut]
    committed_total: int
    committed_done: int
    stretch_total: int
    stretch_done: int
    committed_minutes: int
    remaining_minutes: int
    added_after_start: list[str]
    removed_after_start: list[str]
    burndown: list[BurndownPointOut]
    days_total: int
    days_elapsed: int
    completion_rate: float


class SprintCompleteOut(BaseModel):
    sprint: SprintOut
    next_sprint: SprintOut | None
    rolled_over: int


class OldNoteOut(Out):
    meeting_id: str
    title: str
    start_at: datetime


class MeetingOut(BaseModel):
    id: str
    source: Literal["ics", "manual"]
    kind: MeetingKind
    title: str
    start_at: datetime
    end_at: datetime
    all_day: bool
    location: str | None
    organizer: str | None
    series_key: str | None
    status: Attendance | None  # explicit override
    effective_status: Attendance
    counted_minutes: int
    duration_minutes: int
    attended_minutes: int | None
    rating: int | None
    note: str
    topic: str | None
    people: list[str]
    project_id: str | None = None  # its own, or else the series'
    series_default_status: Literal["attending", "skipped"] | None
    cadence: str | None
    source_cancelled: bool = False  # cancelled in the calendar file; kept with your notes
    upcoming: bool = False  # has not started: never shown as "attended" unless you said so
    note_id: str | None = None  # its meeting page (B-119), when it has one
    note_from: OldNoteOut | None = None  # an old meeting of the same entry whose note it may take
    off_pattern: bool = False  # kept on a day its series no longer has


class MeetingNoteOpen(BaseModel):
    deleted: Literal["restore", "new"] | None = None  # the note is in the trash: which
    use: str | None = Field(default=None, max_length=64)  # take over this old meeting's note


class MeetingNoteOut(BaseModel):
    note_id: str
    deleted: bool


class MeetingUpdate(BasedOn):
    status: str | None = Field(default=None, pattern="^(attended|skipped|partial)$")
    attended_minutes: int | None = Field(default=None, ge=0, le=1440)
    rating: int | None = Field(default=None, ge=1, le=5)
    note: str | None = None
    topic: str | None = None
    people: list[str] | None = None
    title: str | None = None
    start_at: datetime | None = None
    minutes: int | None = Field(default=None, ge=1, le=720)
    kind: str | None = Field(default=None, pattern="^(meeting|call)$")
    project_id: str | None = None
    clear_status: bool = False


class CallCreate(BaseModel):
    title: str = ""
    people: list[str] = []
    topic: str | None = None
    start_at: datetime
    minutes: int = Field(ge=1, le=720)
    note: str = ""
    rating: int | None = Field(default=None, ge=1, le=5)
    kind: str = Field(default="call", pattern="^(meeting|call)$")
    project_id: str | None = None


class RecurrenceIn(BaseModel):
    freq: str = Field(pattern="^(daily|weekly|monthly)$")
    interval: int = Field(default=1, ge=1, le=52)
    weekdays: list[int] = []
    until: date | None = None
    count: int | None = Field(default=None, ge=1, le=1000)


class ScheduleIn(BaseModel):
    title: str = Field(min_length=1, max_length=300)
    day: date
    start_time: str = Field(pattern=r"^\d{1,2}:\d{2}$")
    minutes: int = Field(ge=1, le=720)
    people: list[str] = []
    topic: str | None = None
    location: str | None = Field(default=None, max_length=300)
    note: str = ""
    kind: str = Field(default="meeting", pattern="^(meeting|call)$")
    recurrence: RecurrenceIn | None = None
    project_id: str | None = None


class SeriesPlanPatch(BaseModel):
    title: str | None = Field(default=None, max_length=300)
    start_time: str | None = Field(default=None, pattern=r"^\d{1,2}:\d{2}$")
    minutes: int | None = Field(default=None, ge=1, le=720)
    recurrence: RecurrenceIn | None = None
    people: list[str] | None = None
    topic: str | None = None
    location: str | None = None
    kind: str | None = Field(default=None, pattern="^(meeting|call)$")
    project_id: str | None = None


class SeriesUpdate(BasedOn):
    default_status: str | None = Field(default=None, pattern="^(attending|skipped)$")
    rating: int | None = Field(default=None, ge=1, le=5)
    topic: str | None = None
    notes: str | None = None
    people: list[str] | None = None  # linked to every occurrence
    project_id: str | None = None  # of every occurrence not changed itself
    template_id: str | None = None  # of its meeting notes; null: the short built-in one


class SeriesOut(BaseModel):
    series_key: str
    title: str
    cadence: str | None
    default_status: Literal["attending", "skipped"]
    rating: int | None
    notes: str
    topic: str | None
    occurrences_4w: int
    avg_minutes: int
    minutes_per_month: int
    next_start: datetime | None
    last_start: datetime | None
    project_id: str | None = None
    source: Literal["ics", "app"] = "ics"
    plan: dict[str, Any] | None = None
    people: list[str] = []
    template_id: str | None = None


class IcsImportIn(BaseModel):
    filename: str = Field(default="calendar.ics", max_length=255)
    content: str = Field(min_length=10, max_length=10 * 1024 * 1024)
    remove_missing: bool = False  # confirm: remove future, untouched meetings the file dropped


class RemovableMeetingOut(BaseModel):
    id: str
    title: str
    start_at: datetime
    keeps_notes: bool = False  # you annotated it: it is marked cancelled, not removed


class IcsImportOut(BaseModel):
    events: int
    created: int
    updated: int
    cancelled: int
    series: int
    window_start: datetime
    window_end: datetime
    removable: list[RemovableMeetingOut] = []
    marked_cancelled: int = 0


class NamedOut(Out):
    id: str
    name: str


class DayTimeOut(BaseModel):
    day: date
    work_minutes: int
    meeting_minutes: int
    meeting_minutes_total: int
    available_minutes: int
    capacity_minutes: int


class WeekDayOut(BaseModel):
    day: date
    tasks: list[TaskOut]
    time: DayTimeOut
    capacity_minutes: int
    planned_minutes: int
    meetings: list[MeetingOut]
    due: list[TaskOut] = []  # open tasks due this day that are planned for another day


class WeeklyObjectiveOut(BaseModel):
    text: str
    done: bool = False
    emoji: str | None = Field(default=None, max_length=16)


class WeeklyPlanOut(BaseModel):
    week_start: date
    objectives: list[WeeklyObjectiveOut]
    notes: str
    review_wins: str
    review_lessons: str
    review_risks: str
    review_next_focus: str
    review_completed_at: datetime | None


class WeeklyPlanUpdate(BasedOn):
    objectives: list[WeeklyObjectiveOut] | None = Field(default=None, max_length=3)
    notes: str | None = None
    review_wins: str | None = None
    review_lessons: str | None = None
    review_risks: str | None = None
    review_next_focus: str | None = None
    complete_review: bool = False


class WeekOut(BaseModel):
    week_start: date
    plan: WeeklyPlanOut
    days: list[WeekDayOut]
    sprint: SprintOut | None
    sprint_backlog: list[TaskOut]


class WeekReviewOut(BaseModel):
    week_start: date
    planned: int
    done: int
    open: int
    done_titles: list[str]
    open_titles: list[str]
    estimate_minutes: int
    actual_minutes: int
    meeting_minutes: int
    available_minutes: int
    work_minutes: int
    objectives: list[WeeklyObjectiveOut]
    missed_deadlines: list[TaskOut] = []


class RankedOut(BaseModel):
    name: str
    minutes: int
    count: int


class SeriesRankOut(BaseModel):
    series_key: str
    title: str
    minutes: int
    count: int
    rating: float | None


class InsightsOut(BaseModel):
    start: date
    end: date
    days: list[DayTimeOut]
    meeting_minutes: int
    work_minutes: int
    available_minutes: int
    meetings_count: int
    calls_count: int
    by_person: list[RankedOut]
    by_topic: list[RankedOut]
    by_series: list[SeriesRankOut]
    rated_minutes: int
    avg_rating: float | None
    reconsider: list[dict[str, Any]]


TodayOut.model_rebuild()
CaptureOut.model_rebuild()
