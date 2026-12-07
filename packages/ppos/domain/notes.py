"""Notes, note versions and the generic cross-entity link."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from enum import Enum

from ppos.domain.tasks import normalize_tags
from ppos.shared.errors import ValidationError

MAX_NOTE_BYTES = 2_000_000

_FRONT_BLOCK = re.compile(r"\A---\r?\n.*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|\Z)", re.DOTALL)
_CODE = re.compile(r"^[ \t]*(```|~~~).*?^[ \t]*\1|`[^`\n]+`", re.MULTILINE | re.DOTALL)
_LINKISH = re.compile(
    r"\[\[.*?\]\]|\]\([^)\n]*\)|<?(?:https?|ftp)://[^\s<>)]+|\$\$.*?\$\$", re.DOTALL
)
_INLINE_TAG = re.compile(r"(?<![\w/#&\]\)\[(])#([\w][\w/-]{0,60})")


def inline_tags(body: str) -> list[str]:
    """``#tags`` written in the text, as Obsidian reads them: after a space or at a line start,
    with a letter in them; not in code, front matter, links, addresses, headings (``# Title``)
    or numbers."""
    text = _FRONT_BLOCK.sub("", body, count=1)
    text = _LINKISH.sub(" ", _CODE.sub(" ", text))
    found = (m.group(1).rstrip("/-").lower() for m in _INLINE_TAG.finditer(text))
    return list(dict.fromkeys(t for t in found if t and re.search(r"[^\W\d_]", t)))


class NoteKind(str, Enum):
    GENERAL = "general"
    JOURNAL = "journal"
    MEETING = "meeting"
    TECHNICAL = "technical"
    PROJECT = "project"
    IDEA = "idea"
    LEARNING = "learning"
    CAREER_EVIDENCE = "career_evidence"
    TEMPLATE = "template"  # a reusable starting point ({{date}}, {{title}} …)


@dataclass
class Note:
    id: str
    title: str
    created_at: datetime
    updated_at: datetime
    body: str = ""
    kind: NoteKind = NoteKind.GENERAL
    project_id: str | None = None
    note_date: date | None = None
    tags: list[str] = field(default_factory=list)
    version: int = 1
    last_snapshot_at: datetime | None = None
    links_updated: int = 0  # set by a rename: other notes whose [[links]] were updated (not stored)
    links_locked: int = 0  # set by a rename: locked notes that may still link to the old title
    locked: bool = False  # body (and history) encrypted with the lock password
    sealed: bool = False  # locked and not unlocked right now: body is hidden (not stored)
    starred: bool = False  # shown at the top of the notes list (B-041)
    rev: int = 0  # bumped by every save; saves based on an older revision are refused
    inline_tags: list[str] = field(
        default_factory=list
    )  # #tags found in the text (not stored by the editor)

    def __post_init__(self) -> None:
        self.title = " ".join(self.title.split()) or "Untitled"
        self.tags = normalize_tags(self.tags)
        if len(self.body.encode()) > MAX_NOTE_BYTES:
            raise ValidationError("note body is too large")

    def needs_snapshot(self, at: datetime, interval: timedelta) -> bool:
        """Autosave coalescing: snapshot at most once per ``interval``.

        The *current* content always lives on the note row; versions are the
        immutable history, so nothing is ever silently lost.
        """
        return self.last_snapshot_at is None or at - self.last_snapshot_at >= interval


@dataclass(frozen=True)
class NoteVersion:
    note_id: str
    version: int
    title: str
    body: str
    created_at: datetime
    reason: str = ""  # why it was kept: autosave, saved, before improve, before restore…


class EntityType(str, Enum):
    TASK = "task"
    NOTE = "note"
    PROJECT = "project"
    DAY = "day"
    PAGE = "page"
    CHUNK = "chunk"
    BOARD = "board"


@dataclass(frozen=True)
class Link:
    id: str
    source_type: EntityType
    source_id: str
    target_type: EntityType
    target_id: str
    created_at: datetime
