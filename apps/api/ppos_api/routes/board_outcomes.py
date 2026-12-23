"""Ideas become work (B-059): what a board's items turn into, with an undo.

See docs/specs/board-outcomes.md. Every request carries a ``key`` the client makes up (a UUID):
sent again after a lost answer, it returns what the first request made.
"""

from __future__ import annotations

from dataclasses import asdict
from datetime import date
from typing import Annotated, Literal

from fastapi import APIRouter
from pydantic import BaseModel, Field, StringConstraints

from ppos.application.board_outcomes import ItemChoice, NewParent, Outcome
from ppos_api.deps import ContainerDep

router = APIRouter(prefix="/api/boards", tags=["boards"])

ItemId = Annotated[str, StringConstraints(min_length=1, max_length=64)]
Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
Tag = Annotated[str, StringConstraints(min_length=1, max_length=64)]
MAX_CHOSEN = 500


class _Request(BaseModel):
    key: str = Field(min_length=8, max_length=100, description="Made up once per user action")


class TaskItemIn(BaseModel):
    id: ItemId
    base: str | None = Field(default=None, max_length=40, description="The revision shown")
    title: Title | None = None
    day: date | None = Field(default=None, description="Plan the task on this day")
    minutes: int | None = Field(default=None, ge=1, le=1440, description="How long it takes")


class NewParentIn(BaseModel):
    kind: Literal["epic", "story"]
    title: Title
    parent_id: str | None = None


class ToTasksIn(_Request):
    items: list[TaskItemIn] = Field(min_length=1, max_length=MAX_CHOSEN)
    project_id: str | None = None
    new_project: Title | None = None
    parent_id: str | None = Field(default=None, description="An epic or story that exists")
    new_parent: NewParentIn | None = None
    tags: list[Tag] = Field(default_factory=list, max_length=20)
    allow_locked: bool = False


class MadeTask(BaseModel):
    item_id: str
    task_id: str
    title: str


class OutcomeOut(BaseModel):
    """``undo`` is the token for ``/outcomes/undo`` (null: it can no longer be undone)."""

    board_id: str
    undo: str | None
    repeated: bool


class TasksOut(OutcomeOut):
    tasks: list[MadeTask]
    project_id: str | None
    parent_id: str | None


class ToNoteIn(_Request):
    """A frame, or some items: exactly one of the two."""

    frame_id: ItemId | None = None
    item_ids: list[ItemId] = Field(default_factory=list, max_length=MAX_CHOSEN)
    title: Title | None = None
    project_id: str | None = None
    tags: list[Tag] = Field(default_factory=list, max_length=20)
    link_board: bool = True
    allow_locked: bool = False


class NoteMadeOut(OutcomeOut):
    note_id: str
    title: str
    left_out: dict[str, int] = Field(description="image, drawing, arrow: how many had no words")


class ToMindMapIn(_Request):
    note_id: str = Field(min_length=1, max_length=64)
    x: float | None = Field(default=None, ge=-900_000, le=900_000)
    y: float | None = Field(default=None, ge=-900_000, le=900_000)
    levels: int = Field(default=6, ge=1, le=12)
    headings_only: bool = False
    allow_locked: bool = False


class MindMapPlanIn(BaseModel):
    note_id: str = Field(min_length=1, max_length=64)
    levels: int = Field(default=6, ge=1, le=12)
    headings_only: bool = False


class BranchPointOut(BaseModel):
    text: str
    depth: int
    shortened: bool


class MindMapPlanOut(BaseModel):
    title: str
    locked: bool
    points: list[BranchPointOut]
    count: int
    left_out: int
    too_deep: int
    limit: int


class ItemsOut(OutcomeOut):
    item_ids: list[str] = Field(description="New items, the root or the frames first")
    moved: list[str]
    left_out: dict[str, int] = Field(description="text: lines outside headings and lists; deeper")


class ThemeIn(BaseModel):
    name: Title
    item_ids: list[ItemId] = Field(min_length=1, max_length=MAX_CHOSEN)


class ApplyThemesIn(_Request):
    themes: list[ThemeIn] = Field(min_length=1, max_length=30)


class ApplyIdeasIn(_Request):
    ideas: list[Annotated[str, StringConstraints(min_length=1, max_length=2000)]] = Field(
        min_length=1, max_length=50
    )


class PointIn(BaseModel):
    text: str = Field(min_length=1, max_length=2000)
    item_ids: list[ItemId] = Field(min_length=1, max_length=50)


class ApplySummaryIn(_Request):
    title: Title
    points: list[PointIn] = Field(min_length=1, max_length=100)
    project_id: str | None = None
    tags: list[Tag] = Field(default_factory=list, max_length=20)
    link_board: bool = True


class UndoIn(BaseModel):
    undo: str = Field(min_length=1, max_length=64)


class KeptOut(BaseModel):
    kind: Literal["task", "note", "item", "project"]
    id: str
    title: str
    reason: str


class UndoOut(BaseModel):
    board_id: str
    undone: int
    kept: list[KeptOut]


def _note(o: Outcome) -> NoteMadeOut:
    return NoteMadeOut.model_validate(asdict(o))


def _items(o: Outcome) -> ItemsOut:
    return ItemsOut.model_validate(asdict(o))


@router.post("/{board_id}/outcomes/tasks", response_model=TasksOut)
def to_tasks(board_id: str, body: ToTasksIn, c: ContainerDep) -> TasksOut:
    """One task per item; each item becomes the live card of its task."""
    o = c.board_outcomes.to_tasks(
        board_id,
        body.key,
        [ItemChoice(i.id, i.base, i.title, i.day, i.minutes) for i in body.items],
        project_id=body.project_id,
        new_project=body.new_project,
        parent_id=body.parent_id,
        new_parent=NewParent(**body.new_parent.model_dump()) if body.new_parent else None,
        tags=body.tags,
        allow_locked=body.allow_locked,
    )
    return TasksOut.model_validate(asdict(o))


@router.post("/{board_id}/outcomes/note", response_model=NoteMadeOut)
def to_note(board_id: str, body: ToNoteIn, c: ContainerDep) -> NoteMadeOut:
    """The words of a frame (or of some items) as a new note; they get a small link to it."""
    return _note(c.board_outcomes.to_note(board_id, **body.model_dump()))


@router.post("/{board_id}/outcomes/mindmap", response_model=ItemsOut)
def to_mindmap(board_id: str, body: ToMindMapIn, c: ContainerDep) -> ItemsOut:
    """A note's headings and lists as a mind map on this board."""
    return _items(c.board_outcomes.to_mindmap(board_id, **body.model_dump()))


@router.post("/outcomes/mindmap-plan", response_model=MindMapPlanOut)
def mindmap_plan(body: MindMapPlanIn, c: ContainerDep) -> MindMapPlanOut:
    """What a mind map of a note would hold. A POST because a locked note must be open first."""
    plan = c.board_outcomes.mindmap_plan(**body.model_dump())
    return MindMapPlanOut.model_validate(asdict(plan))


@router.post("/{board_id}/outcomes/themes", response_model=ItemsOut)
def apply_themes(board_id: str, body: ApplyThemesIn, c: ContainerDep) -> ItemsOut:
    """The themes the person approved: a frame each, with its stickies moved into it."""
    themes = [(t.name, t.item_ids) for t in body.themes]
    return _items(c.board_outcomes.group(board_id, body.key, themes))


@router.post("/{board_id}/outcomes/ideas", response_model=ItemsOut)
def apply_ideas(board_id: str, body: ApplyIdeasIn, c: ContainerDep) -> ItemsOut:
    """The ideas the person approved, as new stickies."""
    return _items(c.board_outcomes.add_ideas(board_id, body.key, body.ideas))


@router.post("/{board_id}/outcomes/summary", response_model=NoteMadeOut)
def apply_summary(board_id: str, body: ApplySummaryIn, c: ContainerDep) -> NoteMadeOut:
    """The summary the person approved, as a note that names the stickies behind each point."""
    return _note(
        c.board_outcomes.summary_to_note(
            board_id,
            body.key,
            body.title,
            [(p.text, p.item_ids) for p in body.points],
            project_id=body.project_id,
            tags=body.tags,
            link_board=body.link_board,
        )
    )


@router.post("/outcomes/undo", response_model=UndoOut)
def undo(body: UndoIn, c: ContainerDep) -> UndoOut:
    """Take back what one request made, except what was edited since (listed in ``kept``)."""
    return UndoOut.model_validate(asdict(c.board_outcomes.undo(body.undo)))
