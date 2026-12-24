"""Brainstorm helper on the local model (B-060): themes, more ideas and a summary for a board.

It only proposes. Nothing is written until the person approves; then the board outcomes service
does it, with its undo. The model sees the words of the chosen items, numbered, and nothing else.
Text that is locked is never shown to it.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass, field

from ppos.application.ask_veil import veil_now
from ppos.application.board_outcomes import MOVABLE, card_words, select_items
from ppos.application.boards import BoardService
from ppos.application.ports import UnitOfWork, UnitOfWorkFactory
from ppos.domain import hidden
from ppos.domain.board_outcomes import comment_targets
from ppos.domain.boards import BoardItem, reading_order
from ppos.domain.brainstorm import parse_ideas, parse_summary, parse_themes
from ppos.shared.clock import Clock
from ppos.shared.errors import NotFoundError, ValidationError

GROUP_TEMPLATE = "15_boards/group/v1.md"
IDEAS_TEMPLATE = "15_boards/ideas/v1.md"
SUMMARY_TEMPLATE = "15_boards/summary/v1.md"
MAX_NOTES = 150  # what a small local model can still keep apart
MAX_CHARS = 12_000
MAX_LINE = 400

RunTemplate = Callable[[str, dict[str, str]], tuple[str, str, str, int]]


@dataclass(frozen=True)
class Source:
    """An item the model was shown, with its number and the words it saw."""

    number: int
    item_id: str
    text: str


@dataclass
class Proposal:
    board_id: str
    model: str
    sources: list[Source]  # the ones the proposal refers to
    read: int  # how many items the model was shown
    not_read: int  # too many or too long to show, or their text is locked
    shortened: int  # shown without their end
    locked: int = field(default=0, kw_only=True)  # proposals left out: they name something locked


@dataclass
class ThemeProposal(Proposal):
    themes: list[tuple[str, list[str]]] = field(default_factory=list)
    ungrouped: list[str] = field(default_factory=list)


@dataclass
class IdeaProposal(Proposal):
    ideas: list[tuple[str, list[str]]] = field(default_factory=list)


@dataclass(frozen=True)
class Point:
    text: str
    item_ids: list[str]
    flag: str | None


@dataclass
class SummaryProposal(Proposal):
    title: str = ""
    points: list[Point] = field(default_factory=list)
    dropped: list[tuple[str, str]] = field(default_factory=list)


@dataclass
class _Shown:
    topic: str
    sources: list[Source]
    not_read: int
    shortened: int
    cards: list[BoardItem]  # among the sources

    @property
    def texts(self) -> dict[int, str]:
        return {s.number: s.text for s in self.sources}

    @property
    def lines(self) -> str:
        return "\n".join(f"[{s.number}] {s.text}" for s in self.sources)

    def ids(self, numbers: Sequence[int]) -> list[str]:
        by_number = {s.number: s.item_id for s in self.sources}
        return [by_number[n] for n in numbers]


class BrainstormService:
    def __init__(
        self,
        uow: UnitOfWorkFactory,
        clock: Clock,
        boards: BoardService,
        run_template: RunTemplate,
        enabled: Callable[[], bool],
    ) -> None:
        self._uow = uow
        self._clock = clock
        self._boards = boards
        self._run = run_template
        self._enabled = enabled

    def themes(
        self, board_id: str, frame_id: str | None = None, item_ids: Sequence[str] = ()
    ) -> ThemeProposal:
        shown = self._show(
            board_id, frame_id, item_ids, 3, lambda i: i.kind in MOVABLE and not _pinned(i)
        )
        text, model = self._ask(board_id, GROUP_TEMPLATE, shown, {})
        got = parse_themes(text, set(shown.texts))
        if got is None or not got.themes:
            raise _unusable()
        themes = [(t.name, shown.ids(t.numbers)) for t in got.themes if not hidden.holds(t.name)]
        gone = len(got.themes) - len(themes)
        if not themes:
            raise _nothing_left(gone, "theme")
        placed = {i for _, ids in themes for i in ids}
        return ThemeProposal(
            board_id, model, shown.sources, len(shown.sources), shown.not_read, shown.shortened,
            themes, [s.item_id for s in shown.sources if s.item_id not in placed], locked=gone,
        )  # fmt: skip

    def ideas(
        self,
        board_id: str,
        frame_id: str | None = None,
        item_ids: Sequence[str] = (),
        count: int = 6,
    ) -> IdeaProposal:
        shown = self._show(board_id, frame_id, item_ids, 1, lambda i: True)
        text, model = self._ask(board_id, IDEAS_TEMPLATE, shown, {"count": str(count)})
        got = parse_ideas(text, shown.texts, count)
        if not got:
            raise _unusable()
        kept = [idea for idea in got if not hidden.holds(idea.text)]
        gone, got = len(got) - len(kept), kept
        if not got:
            raise _nothing_left(gone, "idea")
        used = {n for idea in got for n in idea.numbers}
        return IdeaProposal(
            board_id, model, [s for s in shown.sources if s.number in used],
            len(shown.sources), shown.not_read, shown.shortened,
            [(idea.text, shown.ids(idea.numbers)) for idea in got], locked=gone,
        )  # fmt: skip

    def summary(
        self, board_id: str, frame_id: str | None = None, item_ids: Sequence[str] = ()
    ) -> SummaryProposal:
        shown = self._show(board_id, frame_id, item_ids, 1, lambda i: True)
        text, model = self._ask(board_id, SUMMARY_TEMPLATE, shown, {})
        got = parse_summary(text, shown.texts, shown.topic, self._clock.today())
        if got is None or not (got.points or got.dropped):
            raise _unusable()
        # a point, kept or already dropped, is not passed on while it holds a placeholder
        points = [p for p in got.points if not hidden.holds(p.text)]
        dropped = [(t, why) for t, why in got.dropped if not hidden.holds(t)]
        gone = len(got.points) + len(got.dropped) - len(points) - len(dropped)
        got.points, got.dropped = points, dropped
        if gone and not (points or dropped):
            raise _nothing_left(gone, "point")
        used = {n for p in got.points for n in p.numbers}
        return SummaryProposal(
            board_id, model, [s for s in shown.sources if s.number in used],
            len(shown.sources), shown.not_read, shown.shortened,
            _title(f"Summary: {shown.topic}"),
            [Point(p.text, shown.ids(p.numbers), hidden.shown(p.flag) if p.flag else None)
             for p in got.points],
            got.dropped, locked=gone,
        )  # fmt: skip

    # -- what the model gets to see -----------------------------------------------------
    def _show(
        self,
        board_id: str,
        frame_id: str | None,
        item_ids: Sequence[str],
        least: int,
        wanted: Callable[[BoardItem], bool],
    ) -> _Shown:
        if not self._enabled():
            from ppos.ai.provider import AIUnavailableError

            raise AIUnavailableError("Local AI is off — turn it on in Settings → Local AI.")
        with self._uow.read() as uow:
            board, items = self._boards.open_in(uow, board_id)
            if board.locked:
                raise ValidationError("this board is locked: its text is never given to the model")
            frame = None
            chosen = items
            if frame_id or item_ids:
                frame, chosen = select_items(items, frame_id, item_ids)
            topic = " ".join((frame.text if frame else "").split()) or board.title
            hidden = _hidden_cards(uow, chosen)
            words = card_words(uow, chosen)
        # each item in reading order, followed by the comments on it
        ids = {i.id for i in chosen}
        ids |= {i.id for i in items if i.kind == "connector" and {i.from_id, i.to_id} <= ids}
        about: dict[str | None, list[BoardItem]] = {}
        for c, on in comment_targets(items):
            if on in ids or c.id in ids:
                about.setdefault(on if on in ids else None, []).append(c)
        order: list[BoardItem] = []
        for i in reading_order([i for i in chosen if i.kind != "comment"]):
            order += [i, *about.get(i.id, [])]
        placed = {i.id for i in order}
        order += [c for cs in about.values() for c in cs if c.id not in placed]
        usable = []
        for i in order:
            if i.kind not in ("connector", "image", "drawing") and wanted(i) and i.id not in hidden:
                text = " ".join(words.get(i.id, i.text).split())
                if text:
                    usable.append((i, f"Comment: {text}" if i.kind == "comment" else text))
        sources: list[Source] = []
        size = shortened = 0
        for i, text in usable:
            cut = f"{text[: MAX_LINE - 1]}…" if len(text) > MAX_LINE else text
            if len(sources) >= MAX_NOTES or size + len(cut) > MAX_CHARS:
                break
            size += len(cut)
            shortened += cut != text
            sources.append(Source(len(sources) + 1, i.id, cut))
        if len(sources) < least:
            few = "at least three items" if least > 1 else "at least one item"
            raise ValidationError(f"this needs {few} with text")
        cards = [i for i, _ in usable[: len(sources)] if i.kind == "card"]
        return _Shown(topic, sources, len(usable) - len(sources) + len(hidden), shortened, cards)

    def _ask(
        self, board_id: str, template: str, shown: _Shown, extra: dict[str, str]
    ) -> tuple[str, str]:
        veil = veil_now(self._uow)  # locked names do not go along
        lines = "\n".join(f"[{s.number}] {veil.scrub(s.text)}" for s in shown.sources)
        text, model, ref, _ = self._run(
            template, {"topic": veil.scrub(shown.topic), "items": lines, **extra}
        )
        text = veil.read(text)
        with self._uow() as uow:
            # the model may have worked for minutes: what was locked or deleted meanwhile must not
            # come back in its words
            board = uow.boards.get(board_id)
            if board is None:
                raise NotFoundError("board", board_id)
            if board.locked:
                raise ValidationError(
                    "this board was locked while the model was working: its answer was thrown away"
                )
            if _hidden_cards(uow, shown.cards):
                raise ValidationError(
                    "a note or task shown on this board was locked or deleted while the model was "
                    "working: its answer was thrown away. Try again"
                )
            uow.audit.record(
                "board",
                board_id,
                "ai_propose",
                actor="ai",
                details={"model": model, "template": ref, "items": len(shown.sources)},
            )
            uow.commit()
        return text, model


def _title(text: str) -> str:
    return text if len(text) <= 200 else f"{text[:199].rstrip()}…"


def _pinned(item: BoardItem) -> bool:
    return bool(item.style.get("pinned"))


def _hidden_cards(uow: UnitOfWork, items: Sequence[BoardItem]) -> set[str]:
    """Cards of locked notes, and of work that was deleted: not for the model."""
    out = set()
    pages = uow.dialogues.pages()
    for i in items:
        if i.kind != "card" or not i.ref_id:
            continue
        if i.ref_type == "task":
            task = uow.tasks.get(i.ref_id)
            if task is None or task.deleted_at is not None:
                out.add(i.id)
        else:
            note = uow.notes.get(i.ref_id)
            if note is None or note.locked or note.id in pages:
                out.add(i.id)
    return out


def _nothing_left(n: int, what: str) -> Exception:
    from ppos.ai.provider import AIOutputError

    return AIOutputError(f"{hidden.left_out(n, what)} Nothing else was proposed.")


def _unusable() -> Exception:
    from ppos.ai.provider import AIOutputError

    return AIOutputError("The model's answer could not be used. Nothing was changed: try again.")
