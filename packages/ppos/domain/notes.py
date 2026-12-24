"""Notes, note versions and the generic cross-entity link."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from enum import Enum

from ppos.domain.md_links import WIKI, unwrap
from ppos.domain.md_links import Link as MdLink
from ppos.domain.tasks import blank_title, normalize_tags
from ppos.domain.text_format import words_of_start
from ppos.shared.errors import ValidationError

MAX_NOTE_BYTES = 2_000_000

_FRONT_BLOCK = re.compile(r"\A---\r?\n.*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|\Z)", re.DOTALL)
_CODE = re.compile(r"^[ \t]*(```|~~~).*?^[ \t]*\1|`[^`\n]+`", re.MULTILINE | re.DOTALL)
_LINKISH = re.compile(
    r"\[\[[^\[\]\n]*\]\]|\]\((?:[^()\n]|\([^()\n]*\))*\)|<?(?:https?|ftp)://[^\s<>)]+|\$\$.*?\$\$",
    re.DOTALL,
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


_MD_NOISE = re.compile(
    r"^[ \t]*(?:#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+(?:\[[ xX]\][ \t]*)?|\d+[.)][ \t]+"
    r"|(?:```|~~~).*$)|^(?:[ \t]*\t)?[-:| ]{3,}$",
    re.MULTILINE,
)
# a width behind the caption (`![caption|400](…)`) is not words; marked where the picture ended
_PICTURE_END = "\x00"
_MD_IMAGE_WIDTH = re.compile(r"(?:\\?\|(?:[4-9]\d|[1-9]\d\d|1\d{3}|2000))?\x00")
_MD_EMPHASIS = re.compile(r"(\*\*|__|~~|==|`|(?<!\w)[*_]|[*_](?!\w))")
_MD_ESCAPED = re.compile(r"\\([\\`*_{}\[\]()#+\-.!|<>~$&])")
PREVIEW_SOURCE = 1200  # how much of a note's text a list reads to show its first lines


_MD_TASK = re.compile(r"(?<![ \t])[ \t]*(?<!!)\[task\]\(#/task/[A-Za-z0-9_-]+\)")


def front_matter_end(text: str) -> int:
    """Where the text after the front matter begins (0 without front matter)."""
    m = _FRONT_BLOCK.match(text)
    return m.end() if m else 0


_MD_MARKS = re.compile(
    r"^((?:[ \t]*>)*[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?(?:\\?\[[ xX]\\?\][ \t]+)?"
    # sign by sign: with \*\* as a choice of its own a row of stars could be split in too many ways
    r"(?:~~|==|[*_])*)"
    r"(?:\{(?:important|decision|(?:question|follow up)(?: done)?)\}(?:[ \t]+|$|(?=\{)))+",
    re.MULTILINE,
)


_BRACED = re.compile(r"\{[^{}\n]{0,40}\}[ \t]?")
_BEFORE_MARK = re.compile(
    r"(?:.*…)?(?:[ \t]*>)*[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?(?:\[[ xX]\][ \t]+)?(?:\*\*|__)?"
)
_MARK_WORD = re.compile(r"\{(?:important|decision|(?:question|follow up)(?: done)?)\}[ \t]?")


def without_mark_words(text: str, lit: tuple[str, str]) -> str:
    """A search snippet without the words of the marks at the start of its lines (B-155); ``lit``
    are the signs around the words that were found."""
    if "{" not in text:
        return text

    def bare(part: str) -> str:
        return part.replace(lit[0], "").replace(lit[1], "")

    lines = text.split("\n")
    for i, line in enumerate(lines):
        at = 0
        while found := _BRACED.search(line, at):
            if _MARK_WORD.fullmatch(bare(found[0])) and _BEFORE_MARK.fullmatch(
                bare(line[: found.start()])
            ):
                line = line[: found.start()] + line[found.end() :]
                at = found.start()
            else:
                at = found.end()
        lines[i] = line
    return "\n".join(lines)


def _said_after(link: MdLink) -> str:
    if link.picture:
        return _PICTURE_END
    return link.address if link.first == link.last and not link.stored else ""


def preview(text: str, title: str = "", limit: int = 240) -> str:
    """The first words of a note as plain text (``text`` may be only its beginning)."""
    text = text.removeprefix("\ufeff")
    if _FRONT_BLOCK.match(text):
        text = _FRONT_BLOCK.sub("", text, count=1)
    elif re.match(r"---\r?\n[A-Za-z_][\w-]*[ \t]*:", text):
        return ""  # front matter longer than what was read
    text = _MD_TASK.sub("", text)  # the chip of a tied line is not words
    # nor are the marks at the start of a line (B-155), also inside a format tag
    text = _MD_MARKS.sub(r"\1", words_of_start(text))
    # pictures first: an escaped bracket in a caption must still be escaped to be read as part of it
    text = _MD_IMAGE_WIDTH.sub("", unwrap(text, after=_said_after))
    text = _MD_ESCAPED.sub(r"\1", text)
    text = WIKI.sub(lambda m: m.group(2) or m.group(1), text)
    lines = [
        " ".join(_MD_EMPHASIS.sub("", ln).split()) for ln in _MD_NOISE.sub("", text).split("\n")
    ]
    lines = [ln for ln in lines if ln]
    if lines and lines[0].casefold() == title.casefold():
        lines = lines[1:]  # a note that starts with its own title
    out = " ".join(lines)
    return out if len(out) <= limit else out[: limit - 1].rstrip() + "…"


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
    home: str = "inbox"  # a NoteHome (see domain.note_homes); changed by moving, not by editing
    area_id: str | None = None
    note_date: date | None = None
    tags: list[str] = field(default_factory=list)
    version: int = 1
    last_snapshot_at: datetime | None = None
    links_updated: int = 0  # set by a rename: other notes whose [[links]] were updated (not stored)
    links_why: str = ""  # set by a rename the links could not follow: "unlinkable" or "taken"
    links_locked: int = 0  # set by a rename: locked notes that may still link to the old title
    locked: bool = False  # body (and history) encrypted with the lock password
    sealed: bool = False  # locked and not unlocked right now: body is hidden (not stored)
    starred: bool = False  # shown at the top of the notes list (B-041)
    # the page of a review or dialogue, or made from one (B-180): nothing is made of it for the
    # model or for others to read
    dialogue_page: bool = False
    rev: int = 0  # bumped by every save; saves based on an older revision are refused
    inline_tags: list[str] = field(
        default_factory=list
    )  # #tags found in the text (not stored by the editor)

    def __post_init__(self) -> None:
        self.title = " ".join(self.title.split())
        if blank_title(self.title):
            self.title = "Untitled"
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
class NoteSummary:
    """A note as lists show it: never its whole text (a locked note: no preview)."""

    id: str
    title: str
    kind: NoteKind
    home: str
    project_id: str | None
    area_id: str | None
    note_date: date | None
    tags: list[str]
    inline_tags: list[str]
    version: int
    created_at: datetime
    updated_at: datetime
    locked: bool
    starred: bool
    preview: str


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
