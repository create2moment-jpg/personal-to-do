"""Ideas become work (B-059): stickies into tasks, a frame into a note, a note into a mind map, and
the approved proposals of the brainstorm helper (B-060).

Every operation

* happens in one transaction: all of it or nothing;
* carries a ``key`` the client chose. Sending the same request again (the answer was lost)
  returns what the first one made. The ids of what is made are derived from the key, so this
  also holds after the app restarted;
* can be undone for as long as the app runs (the last ``MAX_KEPT`` operations). Undo looks at
  each thing it made: what is still as it was made goes, what was edited since stays and is
  reported. A task or note goes to the trash, never away for good.
"""

from __future__ import annotations

import hashlib
import json
import threading
from collections.abc import Callable, Sequence
from dataclasses import asdict, dataclass, field, replace
from datetime import date, datetime
from typing import Any

from ppos.application.boards import ITEM_FIELDS, BoardService, merge_style
from ppos.application.notes import NoteService
from ppos.application.ports import UnitOfWork, UnitOfWorkFactory
from ppos.application.tasks import TaskService
from ppos.application.undo import UndoBin
from ppos.domain import hidden
from ppos.domain.board_outcomes import (
    START,
    Outline,
    Point,
    card_size,
    comment_targets,
    free_corner,
    grid,
    inert,
    items_to_markdown,
    layout_mindmap,
    parse_outline,
    plain_line,
    plain_words,
)
from ppos.domain.boards import MADE_NOTE, MAX_ITEMS, Board, BoardItem, inside
from ppos.domain.notes import Note
from ppos.domain.projects import Project
from ppos.domain.tasks import Task, TaskKind
from ppos.domain.text_format import words_only
from ppos.domain.wikilinks import parse_links, title_key
from ppos.shared.clock import Clock
from ppos.shared.errors import ConflictError, NotFoundError, ValidationError

TASKABLE = ("sticky", "text", "shape")
AROUND = ("frame", "connector", "comment")  # what a card may lie on or under
MOVABLE = ("sticky", "text", "shape", "card")
MAX_NODES = 150  # more branches than this is no overview any more: the headings are offered instead
SHORT_TEXT = 200  # a longer point is shortened on its sticky, which then links to the note
FROM_NOTE = "from_note"  # in a sticky's style: its link goes to the note it comes from
# what a sticky's style says that a card shows too
CARD_KEEPS = ("votes", "pinned", MADE_NOTE)


@dataclass(frozen=True)
class ItemChoice:
    """An item to turn into a task: ``base`` is the revision the person looked at (refused when it
    changed since), ``title`` replaces the first words of the item as the task's title, ``day``
    plans the task and ``minutes`` is how long it takes."""

    id: str
    base: str | None = None
    title: str | None = None
    day: date | None = None
    minutes: int | None = None

    def asked(self) -> dict[str, Any]:
        """For the fingerprint of a request: the newer fields only when they are used, so a key
        from before they existed is still recognised."""
        new = ("day", "minutes")
        return {k: v for k, v in asdict(self).items() if v is not None or k not in new}


@dataclass(frozen=True)
class NewParent:
    kind: str  # epic | story
    title: str
    parent_id: str | None = None


@dataclass(frozen=True)
class Made:
    item_id: str
    task_id: str
    title: str


@dataclass(frozen=True)
class Outcome:
    """What an operation made. ``undo`` is None when the app restarted since."""

    board_id: str
    undo: str | None = None
    repeated: bool = False  # this key was used before: nothing new was made
    tasks: list[Made] = field(default_factory=list)
    project_id: str | None = None
    parent_id: str | None = None
    note_id: str | None = None
    title: str = ""
    item_ids: list[str] = field(default_factory=list)  # new items, the root or frames first
    moved: list[str] = field(default_factory=list)
    left_out: dict[str, int] = field(default_factory=dict)


@dataclass(frozen=True)
class Kept:
    kind: str  # task | note | item | project
    id: str
    title: str
    reason: str


@dataclass
class UndoResult:
    board_id: str
    undone: int = 0  # how many things were taken back
    kept: list[Kept] = field(default_factory=list)


@dataclass(frozen=True)
class BranchPoint:
    text: str
    depth: int
    shortened: bool


@dataclass(frozen=True)
class MindMapPlan:
    """What a mind map of a note would hold: the same reading that makes it."""

    title: str
    locked: bool
    points: list[BranchPoint]  # the note's title first, then in the note's order; at most ``limit``
    count: int
    left_out: int
    too_deep: int
    limit: int


def _not_a_page(note: Note) -> None:
    """What stands on a board is read by the model: nothing of a dialogue's page goes there."""
    if note.dialogue_page:
        raise ValidationError("the page of a review or dialogue does not become a mind map")


def _outline_of(note: Note, levels: int, headings_only: bool) -> tuple[Outline, set[int]]:
    """The note as a tree, long points shortened; the second value says which (by ``id``)."""
    outline = parse_outline(note.title, words_only(note.body), levels, headings_only)
    short: set[int] = set()
    for point in outline.root.walk():
        if len(point.text) > SHORT_TEXT:
            point.text = _short(point.text, SHORT_TEXT)
            short.add(id(point))
    return outline, short


def _nothing_there(headings_only: bool) -> ValidationError:
    what = "headings" if headings_only else "headings or lists"
    return ValidationError(f"this note has no {what} to make a mind map from")


@dataclass
class _Op:
    key: str
    print: str  # of the request, so a key is never taken for another request
    outcome: Outcome
    tasks: list[Task] = field(default_factory=list)  # as they were made
    parent: Task | None = None
    project: Project | None = None
    note: Note | None = None
    made: list[BoardItem] = field(default_factory=list)
    changed: list[tuple[BoardItem, BoardItem]] = field(default_factory=list)  # before, after
    comments: set[str] = field(default_factory=set)  # on the board when it was done
    private: bool = False  # made from a locked board: no titles in the history
    undone: UndoResult | None = None


class _Operations(UndoBin):
    """Recent operations, by undo token or by key (forgotten after a restore, like every undo)."""

    def by_token(self, token: str) -> _Op:
        with self._lock:
            op = self._items.get(token)
        if op is None:
            raise NotFoundError("undo", token)
        assert isinstance(op, _Op)
        return op

    def by_key(self, key: str) -> _Op | None:
        with self._lock:
            return next((op for op in self._items.values() if op.key == key), None)


def _same_item(a: BoardItem, b: BoardItem) -> bool:
    return all(getattr(a, f) == getattr(b, f) for f in ITEM_FIELDS)


def _short(text: str, limit: int = 80) -> str:
    text = " ".join(text.split())
    return text if len(text) <= limit else f"{text[: limit - 1].rstrip()}…"


class BoardOutcomeService:
    def __init__(
        self,
        uow: UnitOfWorkFactory,
        clock: Clock,
        boards: BoardService,
        tasks: TaskService,
        notes: NoteService,
    ) -> None:
        self._uow = uow
        self._clock = clock
        self._boards = boards
        self._tasks = tasks
        self._notes = notes
        self._ops = _Operations()
        self._gate = threading.Lock()  # one operation at a time: a retry waits for the first

    def data_replaced(self) -> None:
        """After a restore: earlier operations describe data that is gone."""
        self._ops.forget()

    # ------------------------------------------------------------------ the common frame
    def _run(
        self,
        board_id: str,
        key: str,
        request: dict[str, Any],
        repeat: Callable[[UnitOfWork, Callable[[str], str]], Outcome | None],
        make: Callable[[UnitOfWork, Board, list[BoardItem], Callable[[str], str]], _Op],
        allow_locked: bool,
    ) -> Outcome:
        # kept in the history (hashed, and with the key, which is not kept: nobody can guess the
        # words from it), so that a key is still recognised after the app was restarted
        asked = json.dumps([key, board_id, request], sort_keys=True, default=str)
        fingerprint = hashlib.sha256(asked.encode()).hexdigest()
        key_print = hashlib.sha256(f"key {key}".encode()).hexdigest()

        def made_id(part: str) -> str:
            raw = json.dumps([key, board_id, request["what"], part])
            return hashlib.sha256(raw.encode()).hexdigest()[:32]

        with self._gate:
            before = self._ops.by_key(key)
            if before is not None:
                if before.print != fingerprint:
                    raise _other_request()
                if before.undone is not None:
                    raise ConflictError("this was already done and undone; start again")
                return replace(before.outcome, repeated=True)
            with self._uow() as uow:
                done = uow.audit.request_print(key_print)  # before the app was restarted
                if done is not None and done != fingerprint:
                    raise _other_request()
                again = repeat(uow, made_id)
                if again is not None:
                    return replace(again, repeated=True)
                if done is not None:
                    raise ConflictError(
                        "this was already done, and what it made was removed since; start again"
                    )
                board, items = self._boards.open_in(uow, board_id)
                if board.locked and not allow_locked:
                    raise ValidationError(
                        "this board is locked: what is made from it is not. "
                        "Confirm that its text may be copied (allow_locked)"
                    )
                self._boards.versions.before_change(
                    uow, board, items, {"group": "tidy", "to_mindmap": "draw"}.get(request["what"])
                )
                op = make(uow, board, items, made_id)
                op.key, op.print, op.private = key, fingerprint, board.locked
                op.comments = {i.id for i in items if i.kind == "comment"}
                uow.audit.record(
                    "board",
                    board_id,
                    request["what"],
                    details={
                        "tasks": len(op.tasks),
                        "note_id": op.outcome.note_id,
                        "items": len(op.made),
                        "request": key_print,
                        "print": fingerprint,
                    },
                )
                uow.commit()
            op.outcome = replace(op.outcome, undo=self._ops.put(op))
        self._boards.on_change(board_id)
        return op.outcome

    # ------------------------------------------------------------------ items -> tasks
    def to_tasks(
        self,
        board_id: str,
        key: str,
        choices: Sequence[ItemChoice],
        *,
        project_id: str | None = None,
        new_project: str | None = None,
        parent_id: str | None = None,
        new_parent: NewParent | None = None,
        tags: Sequence[str] = (),
        allow_locked: bool = False,
    ) -> Outcome:
        """One task per item, all filed in the same project and under the same epic or story. Each
        item becomes the live card of its task, in its place."""
        if not choices:
            raise ValidationError("choose at least one item")
        if len({c.id for c in choices}) != len(choices):
            raise ValidationError("an item was chosen twice")
        if project_id and new_project:
            raise ValidationError("choose a project or make a new one, not both")
        if parent_id and new_parent:
            raise ValidationError("choose an epic or story or make a new one, not both")
        if new_parent and new_parent.kind not in (TaskKind.EPIC.value, TaskKind.STORY.value):
            raise ValidationError("the new parent must be an epic or a story")
        request = {
            "what": "to_tasks",
            "items": [c.asked() for c in choices],
            "project": [project_id, new_project],
            "parent": [parent_id, asdict(new_parent) if new_parent else None],
            "tags": list(tags),
        }

        def repeat(uow: UnitOfWork, made_id: Callable[[str], str]) -> Outcome | None:
            found = [uow.tasks.get(made_id(c.id)) for c in choices]
            if not any(found):
                return None
            here = [t for t in found if t is not None and t.deleted_at is None]
            if len(here) != len(choices):
                raise ConflictError(
                    "this was already done, and some of its tasks were deleted since; start again"
                )
            made = [Made(c.id, t.id, t.title) for c, t in zip(choices, here, strict=True)]
            return Outcome(
                board_id, tasks=made, project_id=here[0].project_id, parent_id=here[0].parent_id
            )

        def make(
            uow: UnitOfWork, board: Board, items: list[BoardItem], made_id: Callable[[str], str]
        ) -> _Op:
            now = self._clock.now()
            chosen = self._chosen(items, choices)
            project = None
            if new_project:
                if uow.projects.find_by_name(new_project):
                    raise ValidationError(f"project {new_project!r} already exists")
                project = Project(
                    id=made_id("project"), name=new_project, created_at=now, updated_at=now
                )
                uow.projects.add(project)
                uow.audit.record(
                    "project",
                    project.id,
                    "create",
                    details={} if board.locked else {"name": project.name},
                )
                project = uow.projects.get(project.id)
            pid = project.id if project else project_id
            parent = None
            if new_parent:
                made_parent = self._tasks.create_in(
                    uow,
                    new_parent.title,
                    task_id=made_id("parent"),
                    private=board.locked,
                    kind=new_parent.kind,
                    parent_id=new_parent.parent_id,
                    project_id=pid,
                )
                parent = uow.tasks.get(made_parent.id)
            under = parent.id if parent else parent_id
            made: list[Made] = []
            tasks: list[Task] = []
            changed: list[tuple[BoardItem, BoardItem]] = []
            taken = {i.id: i for i in items if i.kind not in AROUND}
            for choice, item in zip(choices, chosen, strict=True):
                words = plain_words(item.text).strip()
                title = " ".join((choice.title or START.sub("", words, count=1)).split())[:200]
                task = self._tasks.create_in(
                    uow,
                    title,
                    task_id=made_id(item.id),
                    private=board.locked,
                    # the sticky's own words stay with the task when the title is not all of them
                    description="" if START.sub("", words, count=1) == title else words,
                    scheduled_date=choice.day,
                    estimate_minutes=choice.minutes,
                    project_id=pid,
                    parent_id=under,
                    tags=["board", *tags],
                )
                w, h = card_size(item, [i for i in taken.values() if i.id != item.id])
                card = replace(
                    item,
                    kind="card",
                    updated_at=now,
                    w=w,
                    h=h,
                    text="",
                    style={k: v for k, v in item.style.items() if k in CARD_KEEPS},
                    ref_type="task",
                    ref_id=task.id,
                )
                changed.append((item, card))
                taken[item.id] = card
                made.append(Made(item.id, task.id, task.title))
                stored = uow.tasks.get(task.id)
                assert stored is not None
                tasks.append(stored)
            self._boards.save_in(uow, board, [after for _, after in changed])
            return _Op(
                "",
                "",
                Outcome(board_id, tasks=made, project_id=pid, parent_id=under),
                tasks=tasks,
                parent=parent,
                project=project,
                changed=changed,
            )

        return self._run(board_id, key, request, repeat, make, allow_locked)

    @staticmethod
    def _chosen(items: list[BoardItem], choices: Sequence[ItemChoice]) -> list[BoardItem]:
        by_id = {i.id: i for i in items}
        out = []
        for c in choices:
            item = by_id.get(c.id)
            if item is None:
                raise NotFoundError("board item", c.id)
            if item.kind not in TASKABLE:
                raise ValidationError(
                    f"only stickies, text and shapes become tasks, not a {item.kind}"
                )
            if not item.text.strip():
                raise ValidationError("one of the items has no text yet")
            if c.base is not None and not _instant(item.updated_at, c.base):
                raise ConflictError(f'"{_short(item.text, 40)}" changed since you looked')
            out.append(item)
        return out

    # ------------------------------------------------------------------ a frame -> a note
    def to_note(
        self,
        board_id: str,
        key: str,
        *,
        frame_id: str | None = None,
        item_ids: Sequence[str] = (),
        title: str | None = None,
        project_id: str | None = None,
        tags: Sequence[str] = (),
        link_board: bool = True,
        allow_locked: bool = False,
    ) -> Outcome:
        """The words of a frame (or of chosen items) as a new note. The board only gets a small
        link to it: on the frame, or on each chosen item."""
        request = {
            "what": "to_note",
            "from": [frame_id, list(item_ids)],
            "note": [title, project_id, list(tags), link_board],
        }

        def make(
            uow: UnitOfWork, board: Board, items: list[BoardItem], made_id: Callable[[str], str]
        ) -> _Op:
            frame, chosen = select_items(items, frame_id, item_ids)
            md = items_to_markdown(chosen, items, card_words(uow, chosen), frame)
            if not md.text:
                raise ValidationError("there is no text to put into a note")
            whole = " ".join(frame.text.split()) if frame else ""
            name = title or _short(whole, 200) or board.title
            # a frame's name that is too long for a title is not cut: all of it is in the note
            head = f"{plain_line(whole)}\n\n" if not title and name != whole and whole else ""
            body = head + md.text + (_board_line(board) if link_board else "")
            return self._new_note(
                uow, board, made_id("note"), name, body, project_id, tags, md.left_out,
                [frame] if frame else chosen,
            )  # fmt: skip

        return self._run(board_id, key, request, self._note_again(board_id), make, allow_locked)

    def summary_to_note(
        self,
        board_id: str,
        key: str,
        title: str,
        points: Sequence[tuple[str, Sequence[str]]],
        *,
        project_id: str | None = None,
        tags: Sequence[str] = (),
        link_board: bool = True,
    ) -> Outcome:
        """An approved summary as a note: every point with the stickies it is based on."""
        if not points:
            raise ValidationError("choose at least one point")
        hidden.refuse(title, *(text for text, _ in points))
        if any(not text.strip() or not ids for text, ids in points):
            raise ValidationError("every point needs text and at least one sticky it is based on")
        request = {
            "what": "summary_to_note",
            "points": [[t, list(i)] for t, i in points],
            "note": [title, project_id, list(tags), link_board],
        }

        def make(
            uow: UnitOfWork, board: Board, items: list[BoardItem], made_id: Callable[[str], str]
        ) -> _Op:
            by_id = {i.id: i for i in items}
            cards = card_words(uow, items)
            numbers: dict[str, int] = {}
            lines = []
            for text, ids in points:
                for iid in ids:
                    if iid not in by_id:
                        raise NotFoundError("board item", iid)
                    numbers.setdefault(iid, len(numbers) + 1)
                cites = "".join(f"\\[{numbers[i]}\\]" for i in dict.fromkeys(ids))
                lines.append(f"- {plain_line(inert(' '.join(text.split())))} {cites}")
            lines += ["", "## Based on", ""]
            for iid, n in numbers.items():
                words = " ".join((cards.get(iid) or inert(by_id[iid].text)).split())
                lines.append(f"{n}. {plain_line(words)}")
            body = "\n".join(lines) + (_board_line(board) if link_board else "")
            return self._new_note(
                uow, board, made_id("note"), title, body, project_id, tags, {},
                [by_id[i] for i in numbers],
            )  # fmt: skip

        return self._run(board_id, key, request, self._note_again(board_id), make, False)

    @staticmethod
    def _note_again(
        board_id: str,
    ) -> Callable[[UnitOfWork, Callable[[str], str]], Outcome | None]:
        def repeat(uow: UnitOfWork, made_id: Callable[[str], str]) -> Outcome | None:
            nid = made_id("note")
            note = uow.notes.get(nid)
            if note is not None:
                return Outcome(board_id, note_id=nid, title=note.title)
            if uow.notes.trashed(1, 0, [nid]):
                raise ConflictError("this was already done, and the note was deleted since")
            return None

        return repeat

    def _new_note(
        self,
        uow: UnitOfWork,
        board: Board,
        note_id: str,
        title: str,
        body: str,
        project_id: str | None,
        tags: Sequence[str],
        left_out: dict[str, int],
        sources: Sequence[BoardItem],
    ) -> _Op:
        self._notes.create_in(
            uow,
            title,
            body,
            note_id=note_id,
            private=board.locked,
            project_id=project_id,
            tags=["board", *tags],
        )
        note = uow.notes.get(note_id)
        assert note is not None
        out = Outcome(board.id, note_id=note_id, title=note.title, left_out=left_out)
        now = self._clock.now()
        changed = [
            (i, replace(i, style=i.style | {MADE_NOTE: note_id}, updated_at=now))
            for i in sources
            if i.kind not in ("connector", "comment")
        ]
        self._boards.save_in(uow, board, [after for _, after in changed])
        return _Op("", "", out, note=note, changed=changed)

    # ------------------------------------------------------------------ a note -> a mind map
    def mindmap_plan(
        self, note_id: str, *, levels: int = 6, headings_only: bool = False
    ) -> MindMapPlan:
        """The branches, to look at before anything is made. Changes nothing."""
        with self._uow() as uow:
            note = self._notes.readable(uow, note_id)
        _not_a_page(note)
        outline, short = _outline_of(note, levels, headings_only)
        points: list[BranchPoint] = []

        def walk(point: Point, depth: int) -> None:
            if len(points) < MAX_NODES:
                points.append(BranchPoint(point.text, depth, id(point) in short))
            for child in point.children:
                walk(child, depth + 1)

        walk(outline.root, 0)
        return MindMapPlan(
            note.title,
            bool(note.locked),
            points,
            outline.count,
            outline.left_out,
            outline.too_deep,
            MAX_NODES,
        )

    def to_mindmap(
        self,
        board_id: str,
        key: str,
        note_id: str,
        *,
        x: float | None = None,
        y: float | None = None,
        levels: int = 6,
        headings_only: bool = False,
        allow_locked: bool = False,
    ) -> Outcome:
        """A note's headings and lists as joined stickies, right of what is on the board."""
        request = {"what": "to_mindmap", "note": note_id, "at": [x, y], "levels": levels}
        if headings_only:
            request["headings_only"] = True

        def make(
            uow: UnitOfWork, board: Board, items: list[BoardItem], made_id: Callable[[str], str]
        ) -> _Op:
            note = self._notes.readable(uow, note_id)
            _not_a_page(note)
            if note.locked and not board.locked and not allow_locked:
                raise ValidationError(
                    "this note is locked and the board is not. "
                    "Confirm that its text may be copied (allow_locked)"
                )
            outline, short = _outline_of(note, levels, headings_only)
            if not outline.root.children:
                raise _nothing_there(headings_only)
            if outline.count > MAX_NODES:
                raise ValidationError(
                    f"this outline has {outline.count} points and a mind map holds {MAX_NODES}: "
                    "take the headings only, or fewer levels"
                )
            left, top = free_corner(items)
            nodes = layout_mindmap(outline.root, left if x is None else x, top if y is None else y)
            z = max((i.z for i in items), default=0.0) + 1
            now = self._clock.now()
            made: list[BoardItem] = []
            for n, node in enumerate(nodes):
                made.append(
                    BoardItem(
                        made_id(f"node {n}"), board_id, "sticky", now, now,
                        node.x, node.y, node.w, node.h, z, node.point.text,
                        "purple" if n == 0 else "blue" if node.depth == 1 else "yellow",
                        # the middle and every shortened point say where the words are
                        {MADE_NOTE: note_id, FROM_NOTE: True}
                        if n == 0 or id(node.point) in short
                        else {},
                    )
                )  # fmt: skip
            for n, node in enumerate(nodes):
                if node.parent is not None:
                    made.append(
                        BoardItem(
                            made_id(f"arrow {n}"), board_id, "connector", now, now, z=z + 1,
                            style={"end": "arrow"},
                            from_id=made[node.parent].id, to_id=made[n].id,
                        )
                    )  # fmt: skip
            skipped = {"text": outline.left_out, "deeper": outline.too_deep}
            return self._new_items(
                uow, board, items, made, [], {k: v for k, v in skipped.items() if v}
            )

        return self._run(
            board_id, key, request, self._items_again(board_id, ["node 0"]), make, True
        )

    def _items_again(
        self, board_id: str, parts: Sequence[str]
    ) -> Callable[[UnitOfWork, Callable[[str], str]], Outcome | None]:
        def repeat(uow: UnitOfWork, made_id: Callable[[str], str]) -> Outcome | None:
            wanted = [made_id(p) for p in parts]
            there = uow.boards.item_ids(board_id)
            if not there.intersection(wanted):
                return None
            return Outcome(board_id, item_ids=[i for i in wanted if i in there])

        return repeat

    def _new_items(
        self,
        uow: UnitOfWork,
        board: Board,
        items: list[BoardItem],
        made: list[BoardItem],
        changed: list[tuple[BoardItem, BoardItem]],
        left_out: dict[str, int],
    ) -> _Op:
        if len(items) + len(made) > MAX_ITEMS:
            raise ValidationError(f"a board holds at most {MAX_ITEMS} items")
        self._boards.save_in(uow, board, [*made, *(after for _, after in changed)])
        out = Outcome(
            board.id,
            item_ids=[i.id for i in made],
            moved=[after.id for _, after in changed],
            left_out=left_out,
        )
        return _Op("", "", out, made=made, changed=changed)

    # ------------------------------------------------------------------ approved proposals
    def group(
        self, board_id: str, key: str, themes: Sequence[tuple[str, Sequence[str]]]
    ) -> Outcome:
        """A frame for each approved theme, with its stickies moved into it."""
        hidden.refuse(*(name for name, _ in themes))
        ids = [i for _, members in themes for i in members]
        if not themes or any(not name.strip() or not members for name, members in themes):
            raise ValidationError("every theme needs a name and at least one item")
        if len(set(ids)) != len(ids):
            raise ValidationError("an item can be in one theme only")
        request = {"what": "group", "themes": [[n, list(m)] for n, m in themes]}

        def make(
            uow: UnitOfWork, board: Board, items: list[BoardItem], made_id: Callable[[str], str]
        ) -> _Op:
            by_id = {i.id: i for i in items}
            for iid in ids:
                if iid not in by_id:
                    raise NotFoundError("board item", iid)
                if by_id[iid].kind not in MOVABLE:
                    raise ValidationError(f"a {by_id[iid].kind} cannot be moved into a theme")
                if by_id[iid].style.get("pinned"):
                    raise ValidationError("one of the items is pinned: unpin it first")
            now = self._clock.now()
            left, top = free_corner(items)
            back = min((i.z for i in items), default=0.0) - 1
            frames: list[BoardItem] = []
            moved: list[tuple[BoardItem, BoardItem]] = []
            for n, (name, members) in enumerate(themes):
                mine = [by_id[i] for i in members]
                columns = 2 if len(mine) <= 6 else 3
                spots = grid([(i.w, i.h) for i in mine], columns)
                right = max(sx + i.w for (sx, _), i in zip(spots, mine, strict=True))
                low = max(sy + i.h for (_, sy), i in zip(spots, mine, strict=True))
                frame = BoardItem(
                    made_id(f"frame {n}"), board_id, "frame", now, now,
                    left, top, max(260.0, right + 60), low + 80, back, " ".join(name.split()),
                )  # fmt: skip
                frames.append(frame)
                for item, (sx, sy) in zip(mine, spots, strict=True):
                    moved.append(
                        (item, replace(item, x=left + 30 + sx, y=top + 50 + sy, updated_at=now))
                    )
                left += frame.w + 40
            return self._new_items(uow, board, items, frames, moved, {})

        parts = [f"frame {n}" for n in range(len(themes))]
        return self._run(board_id, key, request, self._items_again(board_id, parts), make, True)

    def add_ideas(self, board_id: str, key: str, ideas: Sequence[str]) -> Outcome:
        """A sticky for each approved idea, right of what is on the board."""
        hidden.refuse(*ideas)
        texts = [t.strip() for t in ideas]
        if not texts or not all(texts):
            raise ValidationError("choose at least one idea, each with some text")
        request = {"what": "add_ideas", "ideas": texts}

        def make(
            uow: UnitOfWork, board: Board, items: list[BoardItem], made_id: Callable[[str], str]
        ) -> _Op:
            now = self._clock.now()
            left, top = free_corner(items)
            z = max((i.z for i in items), default=0.0) + 1
            spots = grid([(180.0, 140.0)] * len(texts), 4)
            made = [
                BoardItem(
                    made_id(f"idea {n}"), board_id, "sticky", now, now,
                    left + sx, top + sy, 180.0, 140.0, z, text, "purple",
                )
                for n, (text, (sx, sy)) in enumerate(zip(texts, spots, strict=True))
            ]  # fmt: skip
            return self._new_items(uow, board, items, made, [], {})

        parts = [f"idea {n}" for n in range(len(texts))]
        return self._run(board_id, key, request, self._items_again(board_id, parts), make, True)

    # ------------------------------------------------------------------ undo
    def undo(self, token: str) -> UndoResult:
        """Take back what one operation made, except what was edited since. Asking again returns
        the same answer."""
        with self._gate:
            op = self._ops.by_token(token)
            if op.undone is not None:
                return op.undone
            result = UndoResult(op.outcome.board_id)
            with self._uow() as uow:
                board, items = self._boards.open_in(uow, op.outcome.board_id)
                self._boards.versions.before_change(uow, board, items)
                if op.note is not None:
                    self._undo_note(uow, op, op.note, board, items, result)
                elif op.tasks:
                    self._undo_tasks(uow, op, board, items, result)
                else:
                    self._undo_items(uow, op, board, items, result)
                uow.audit.record(
                    "board",
                    op.outcome.board_id,
                    "undo_outcome",
                    details={"undone": result.undone, "kept": len(result.kept)},
                )
                uow.commit()
            op.undone = result
        self._boards.on_change(op.outcome.board_id)
        return result

    def _undo_note(
        self,
        uow: UnitOfWork,
        op: _Op,
        made: Note,
        board: Board,
        items: list[BoardItem],
        result: UndoResult,
    ) -> None:
        now = uow.notes.get(made.id)
        if now is None:
            result.kept.append(Kept("note", made.id, made.title, "it was already deleted"))
            return
        # the small links this put on the items are no use of the note, their own words can be
        befores = {before.id: before for before, _ in op.changed}
        linked = [i for i in items if i.id in befores and i.style.get(MADE_NOTE) == made.id]
        ours = {
            ("board_items", f"{board.id}/{i.id}")
            for i in linked
            if not _mentions(replace(i, style=_without(i.style, MADE_NOTE)), made)
        }
        uses = uow.references.find({made.id: title_key(made.title)})[made.id] - ours
        reason = None
        if asdict(now) != asdict(made):
            reason = "it was changed since"
        elif uses - {("notes", made.id)}:
            reason = _used_by(uses - {("notes", made.id)})
        if reason is not None:
            result.kept.append(Kept("note", made.id, now.title, reason))
            return
        at = self._clock.now()
        uow.notes.trash(made.id, at)
        back = []
        for i in linked:
            style = _without(i.style, MADE_NOTE)
            if earlier := befores[i.id].style.get(MADE_NOTE):  # a note made from it before
                style[MADE_NOTE] = earlier
            back.append(replace(i, style=style, updated_at=at))
        if back:
            self._boards.save_in(uow, board, back)
        details = {} if op.private else {"title": made.title}
        uow.audit.record("note", made.id, "delete", details=details)
        result.undone += 1

    def _undo_tasks(
        self,
        uow: UnitOfWork,
        op: _Op,
        board: Board,
        items: list[BoardItem],
        result: UndoResult,
    ) -> None:
        at = self._clock.now()
        by_id = {i.id: i for i in items}
        commented = {
            on for c, on in comment_targets(items) if c.id not in op.comments and on in by_id
        }
        names = {t.id: title_key(t.title) for t in op.tasks}
        if op.parent is not None:
            names[op.parent.id] = title_key(op.parent.title)
        if op.project is not None:
            names[op.project.id] = ""
        uses = uow.references.find(names)
        gone: set[tuple[str, str]] = set()  # rows that go with this undo: they use nothing
        back: list[BoardItem] = []
        for made, (before, after) in zip(op.tasks, op.changed, strict=True):
            task = uow.tasks.get(made.id)
            card = by_id.get(after.id)
            mine = {("tasks", made.id), ("board_items", f"{board.id}/{after.id}")}
            reason = None
            if task is not None and not _as_made(task, made):
                reason = "it was changed since"
            elif task is not None and (others := uses[made.id] - mine):
                reason = _used_by(others)
            if task is not None and task.deleted_at is not None and card is not None:
                reason = None  # the owner deleted it already: only the sticky comes back
            if reason is None and card is None:
                reason = "its card was removed from the board"
            elif reason is None and card is not None and not _still_card(card, after):
                reason = "its card was changed since"
            elif reason is None and after.id in commented:
                reason = "a comment was added to its card"
            if reason is not None:
                title = task.title if task else made.title
                result.kept.append(Kept("task", made.id, title, reason))
                continue
            assert card is not None
            # a card moved, coloured or voted on since keeps that; the words and the kind come back
            size = (card.w, card.h) == (after.w, after.h)
            back.append(
                replace(
                    card,
                    kind=before.kind,
                    text=before.text,
                    ref_type=before.ref_type,
                    ref_id=before.ref_id,
                    w=before.w if size else card.w,
                    h=before.h if size else card.h,
                    style=merge_style(after.style, before.style, card.style),
                    updated_at=at,
                )
            )
            if task is None or _as_made(task, made):  # an edited one in the trash still counts
                gone.add(("tasks", made.id))
            if task is not None and task.deleted_at is None:
                _trash_task(uow, task, at, op.private)
            result.undone += 1
        if back:
            self._boards.save_in(uow, board, back)
        if op.parent is not None:
            parent = uow.tasks.get(op.parent.id)
            others = uses[op.parent.id] - gone - {("tasks", op.parent.id)}
            why = None
            if parent is not None and not _as_made(parent, op.parent):
                why = "it was changed since"
            elif others:
                why = _used_by(others)
            if why is None:
                gone.add(("tasks", op.parent.id))
            if parent is not None and parent.deleted_at is None:
                if why is None:
                    _trash_task(uow, parent, at, op.private)
                    result.undone += 1
                else:
                    result.kept.append(Kept("task", parent.id, parent.title, why))
        if op.project is not None:
            project = uow.projects.get(op.project.id)
            if project is not None:
                # there is no trash for projects, and deleting one takes its links along: it goes
                # only when nothing at all mentions it, what is in the trash included
                others = uses[project.id] - gone - {("projects", project.id)}
                if project == op.project and not others:
                    uow.projects.delete(project.id)
                    details = {} if op.private else {"name": project.name}
                    uow.audit.record("project", project.id, "delete", details=details)
                    result.undone += 1
                else:
                    why = _used_by(others) if others else "it was changed since"
                    result.kept.append(Kept("project", project.id, project.name, why))

    def _undo_items(
        self,
        uow: UnitOfWork,
        op: _Op,
        board: Board,
        items: list[BoardItem],
        result: UndoResult,
    ) -> None:
        by_id = {i.id: i for i in items}
        ours = {i.id for i in op.made}
        at = self._clock.now()
        away: dict[str, BoardItem] = {}  # moved items that go back where they were
        stays: dict[str, str] = {}  # ... and those that do not
        for before, after in op.changed:
            now = by_id.get(after.id)
            if now is None:
                continue  # deleted since: it stays deleted
            if (now.x, now.y) != (after.x, after.y):
                stays[now.id] = "it was moved since"
            elif now.style.get("pinned"):
                stays[now.id] = "it is pinned"
            elif not _same_item(now, after):
                stays[now.id] = "it was changed since"
            else:
                away[now.id] = replace(now, x=before.x, y=before.y, updated_at=at)
        keep: dict[str, str] = {}
        for made in op.made:
            now = by_id.get(made.id)
            if now is None:
                continue
            if not _same_item(now, made):
                keep[made.id] = "it was changed since"
            elif made.kind == "frame" and any(
                i.id not in ours and i.id not in away and inside(now, i)
                for i in items
                if i.kind not in ("connector", "comment")
            ):
                keep[made.id] = "it holds other items"
        for i in items:  # somebody's arrow or comment hangs on it
            if i.id not in ours and i.kind in ("connector", "comment"):
                for end in (i.from_id, i.to_id):
                    if end in ours:
                        keep.setdefault(str(end), "an arrow or comment was added to it")
        for made in op.made:  # a kept arrow needs both of its ends
            if made.kind == "connector" and made.id in keep:
                for end in (by_id[made.id].from_id, by_id[made.id].to_id):
                    if end in ours:
                        keep.setdefault(str(end), "a changed arrow ends on it")
        for made in op.made:  # an arrow between two kept items stays with them
            if made.kind == "connector" and {made.from_id, made.to_id} <= keep.keys():
                keep.setdefault(made.id, "it joins items that stay")
        for made in op.made:  # a frame that stays keeps what was put into it
            if made.kind == "frame" and made.id in keep:
                for _, after in op.changed:
                    if after.id in away and inside(made, after):
                        del away[after.id]
                        stays[after.id] = "its frame stays"
        moved_back = list(away.values())
        deletes = [i.id for i in op.made if i.id in by_id and i.id not in keep]
        for iid, why in [*stays.items(), *keep.items()]:
            result.kept.append(Kept("item", iid, _short(by_id[iid].text), why))
        result.undone += len(deletes) + len(moved_back)
        if deletes or moved_back:
            self._boards.save_in(uow, board, moved_back, deletes)


# ---------------------------------------------------------------------- helpers
def select_items(
    items: list[BoardItem], frame_id: str | None, item_ids: Sequence[str]
) -> tuple[BoardItem | None, list[BoardItem]]:
    """What a request is about: everything in a frame, or the chosen items (one of the two)."""
    if bool(frame_id) == bool(item_ids):
        raise ValidationError("choose a frame or some items")
    by_id = {i.id: i for i in items}
    if frame_id:
        frame = by_id.get(frame_id)
        if frame is None:
            raise NotFoundError("board item", frame_id)
        if frame.kind != "frame":
            raise ValidationError("that item is not a frame")
        area = frame.w * frame.h
        return frame, [
            i
            for i in items
            if i is not frame
            and i.kind != "connector"
            and inside(frame, i)
            and (i.kind != "frame" or i.w * i.h < area)
        ]
    missing = [i for i in item_ids if i not in by_id]
    if missing:
        raise NotFoundError("board item", missing[0])
    wanted = set(item_ids)
    return None, [i for i in items if i.id in wanted]


def card_words(uow: UnitOfWork, items: Sequence[BoardItem]) -> dict[str, str]:
    """What each card says: a task's title, a link to a note."""
    out = {}
    for i in items:
        if i.kind != "card" or not i.ref_id:
            continue
        if i.ref_type == "task":
            t = uow.tasks.get(i.ref_id)
            out[i.id] = f"Task: {t.title}" if t and t.deleted_at is None else "Task (deleted)"
        else:
            n = uow.notes.get(i.ref_id)
            plain = n is None or any(ch in n.title for ch in "[]|#")
            out[i.id] = (
                "Note (deleted)" if n is None else f"Note: {n.title}" if plain else f"[[{n.title}]]"
            )
    return out


def _board_line(board: Board) -> str:
    if any(ch in board.title for ch in "[]|#"):  # not possible inside a [[link]]
        return f"\n\nFrom the board {board.title}\n"
    return f"\n\nFrom [[board:{board.title}]]\n"


def _instant(a: datetime, b: str) -> bool:
    try:
        return a == datetime.fromisoformat(b)
    except ValueError:
        return False


def _without(style: dict[str, Any], key: str) -> dict[str, Any]:
    return {k: v for k, v in style.items() if k != key}


def _mentions(item: BoardItem, note: Note) -> bool:
    if item.ref_id == note.id or note.id in item.text or note.id in json.dumps(item.style):
        return True
    return title_key(note.title) in {link.key for link in parse_links(item.text)}


def _still_card(card: BoardItem, after: BoardItem) -> bool:
    return all(
        getattr(card, f) == getattr(after, f) for f in ("kind", "text", "ref_type", "ref_id")
    )


def _as_made(task: Task, made: Task) -> bool:
    """Still just what was made; being in the trash is no edit."""
    skip = {"deleted_at"} if task.deleted_at is None else {"deleted_at", "updated_at"}
    now, then = asdict(task), asdict(made)
    return all(now[k] == then[k] for k in now if k not in skip)


_USES = {
    "tasks": "a task uses it",
    "notes": "a note mentions it",
    "note_links": "a note links to it",
    "note_trash": "a note in the trash mentions it",
    "board_items": "another board item shows it",
    "boards": "a board mentions it",
    "goal_projects": "a goal uses it",
    "goals": "a goal uses it",
    "task_dependencies": "another task depends on it, or it on another",
    "daily_plans": "it is in a day's plan",
    "weekly_plans": "it is in a week's plan",
    "sprint_scope_events": "it was in a sprint",
    "links": "other work is linked to it",
    "mandala_cells": "a mandala chart uses it",
}


def _used_by(rows: set[tuple[str, str]]) -> str:
    return _USES.get(min(rows)[0], "it is used elsewhere")


def _other_request() -> ConflictError:
    return ConflictError("this key was already used for another request")


def _trash_task(uow: UnitOfWork, task: Task, at: datetime, private: bool) -> None:
    task.deleted_at, task.updated_at = at, at
    uow.tasks.update(task)
    details = {"count": 1} if private else {"title": task.title, "count": 1}
    uow.audit.record("task", task.id, "delete", details=details)
