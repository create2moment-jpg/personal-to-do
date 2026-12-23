"""Whiteboards: an infinite canvas of stickies, text, shapes, frames, arrows and cards."""

from __future__ import annotations

import math
import re
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Protocol, TypeVar

from ppos.domain.book import clean_emoji
from ppos.domain.locks import SEALED_PREFIX
from ppos.domain.pictures import SEALED_PICTURE
from ppos.shared.errors import ValidationError

ITEM_KINDS = (
    "sticky",
    "text",
    "shape",
    "frame",
    "connector",
    "card",
    "drawing",
    "image",
    "comment",
    "table",
)
REF_TYPES = ("task", "note")
MAX_ITEMS = 5000
MAX_TEXT = 10_000
MAX_STYLE = 2000  # characters
MAX_SEALED = 60_000  # encrypted text (base64) of a locked board
# kinds whose text is encrypted on locked boards: words, and the points of a drawn stroke (they are
# the handwriting itself). An image has its own way (SEALED_PICTURE).
SEALABLE_KINDS = (
    "sticky", "text", "shape", "frame", "connector", "card", "comment", "table", "drawing",
)  # fmt: skip
MAX_TABLE_ROWS = 50
MAX_TABLE_COLS = 12
MAX_COORD = 1_000_000.0
MADE_NOTE = "made_note"  # in an item's style: the id of the note that was made from it
# In an item's style, words of the board all the same (a drawing made from words keeps the name of a
# box and its whole text; a frame keeps the speaker notes of its slide; the name of the icon an item
# shows says what it shows; "press", one digit for each point of a stroke, says how hard the pen
# pressed there): encrypted on locked boards like the item's own text. Longest allowed. The editor
# stops notes at 4000: the rest is for two people's notes written at once, and it fits MAX_SEALED
# even as ciphertext of 4-byte signs.
SEALED_STYLE = {"drawName": 200, "drawSrc": 6000, "notes": 10_000, "icon": 80, "press": 2500}
POINT = 12  # characters that a point of a stroke takes, about


def filled(text: str, unit: int) -> str:
    """The points of a stroke or its pressure, with spaces up to 64, 128, 256 … points' worth
    (``unit``: characters for each), so that the length of what is encrypted says little."""
    size = 64 * unit
    while size < len(text):
        size *= 2
    return text.ljust(min(size, MAX_TEXT))


def _own_limit(style: Mapping[str, Any]) -> list[str]:
    """What has a limit of its own: the words above, and the encrypted name of a picture."""
    return [k for k in (*SEALED_STYLE, SEALED_PICTURE) if isinstance(style.get(k), str)]


def style_size(style: Mapping[str, Any]) -> int:
    """What counts for MAX_STYLE."""
    own = _own_limit(style)
    return len(str({k: v for k, v in style.items() if k not in own}))


_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
_POINTS = re.compile(r"^-?\d+(\.\d+)?,-?\d+(\.\d+)?( -?\d+(\.\d+)?,-?\d+(\.\d+)?)*$")
IMAGE_NAME = re.compile(r"^[0-9a-f]{64}\.(png|jpg|gif|webp)$")
IMAGE_TYPES = {
    b"\x89PNG\r\n\x1a\n": ".png",
    b"\xff\xd8\xff": ".jpg",
    b"GIF87a": ".gif",
    b"GIF89a": ".gif",
}
MIME = {"png": "image/png", "jpg": "image/jpeg", "gif": "image/gif", "webp": "image/webp"}
MAX_IMAGE = 10 * 1024 * 1024


def image_ext(data: bytes) -> str:
    """Image type from the content (magic bytes), never from a file name."""
    for magic, ext in IMAGE_TYPES.items():
        if data.startswith(magic):
            return ext
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return ".webp"
    raise ValidationError("images must be PNG, JPEG, GIF or WebP")


_COLOR = re.compile(r"^#[0-9a-fA-F]{6}$|^[a-z]{3,12}$")


# How an arrow looks, kept in its style. An end that is on no item has its place in ``fromAt`` or
# ``toAt``, as [x, y] from the arrow's own x and y (so moving the arrow moves its loose ends).
_ARROW_WORDS = {
    "route": ("straight", "elbow", "curved"),
    "start": ("none", "arrow"),
    "end": ("none", "arrow"),
    "line": ("solid", "dashed"),
}


def _is_point(value: object) -> bool:
    return (
        isinstance(value, (list, tuple))
        and len(value) == 2
        and all(
            isinstance(v, (int, float))
            and not isinstance(v, bool)
            and math.isfinite(v)
            and abs(v) <= 2 * MAX_COORD
            for v in value
        )
    )


def check_style(item: BoardItem, before: Mapping[str, Any] | None = None) -> None:
    """Refuse a wrong group for an item, or a wrong look for an arrow. Only for what a save sets or
    changes: what is stored already must never keep a board from opening, and words this version
    does not know are kept."""
    for key, most in SEALED_STYLE.items():
        words = item.style.get(key)
        if words is None or (before is not None and before.get(key) == words):
            continue
        if not isinstance(words, str) or len(words) > most:
            whose = {"notes": "a slide's", "icon": "an item's"}.get(key, "a drawing's")
            raise ValidationError(f"{whose} {key} is at most {most} characters of text")
    if item.kind == "drawing" and not _POINTS.match(item.text):  # nor one that looks encrypted
        raise ValidationError("a drawing is a list of x,y points")
    press = item.style.get("press")
    if press and not re.fullmatch(r"[0-9]+", press):
        raise ValidationError("a drawing's press is one digit for each point")
    group = item.style.get("group")
    is_new = group is not None and (before is None or before.get("group") != group)
    if is_new and not (isinstance(group, str) and _ID.match(group)):
        raise ValidationError("a group is named by 1–64 letters, digits, - or _")
    if item.kind != "connector":
        return
    for end, at in ((item.from_id, "fromAt"), (item.to_id, "toAt")):
        if not end and not _is_point(item.style.get(at)):
            raise ValidationError("each end of an arrow is on an item or has a place")
    changed = {k: v for k, v in item.style.items() if before is None or before.get(k) != v}
    for key, words in _ARROW_WORDS.items():
        if key in changed and changed[key] not in words:
            raise ValidationError(f"an arrow's {key} is one of {', '.join(words)}")
    width = changed.get("stroke", 2)
    if isinstance(width, bool) or not isinstance(width, (int, float)) or not 1 <= width <= 20:
        raise ValidationError("an arrow's thickness is a number from 1 to 20")
    color = changed.get("lineColor", "gray")
    if not isinstance(color, str) or not _COLOR.match(color):
        raise ValidationError("an arrow's colour must be #rrggbb or a colour name")
    for key in ("fromAt", "toAt"):
        if key in changed and not _is_point(changed[key]):
            raise ValidationError("the loose end of an arrow is a point [x, y]")


def board_title(text: str) -> str:
    return " ".join(text.split())[:200] or "Untitled board"


@dataclass
class Board:
    id: str
    title: str
    created_at: datetime
    updated_at: datetime
    emoji: str | None = None
    viewport: dict[str, float] = field(default_factory=dict)
    version: int = 1
    locked: bool = False  # item text encrypted with the lock password
    deleted_at: datetime | None = None  # in the trash since (restorable for 30 days)
    starred: bool = False  # shown first on the boards home
    is_template: bool = False  # offered when a board is started, not listed with the others
    project_id: str | None = None  # filed under a project, or under an area folder, or neither
    area_id: str | None = None
    links_name: str | None = None  # the name links still have, when they could not follow
    links_left: int = 0  # not stored: after a rename, notes whose link could not follow
    links_why: str = ""  # not stored: "locked", "taken" or "unlinkable"
    note_locked: str = ""  # not stored: restored, and its note is locked: "locked" or "open"

    def __post_init__(self) -> None:
        self.title = board_title(self.title)
        self.emoji = clean_emoji(self.emoji)
        vp = {k: float(v) for k, v in (self.viewport or {}).items() if k in ("x", "y", "zoom")}
        if any(not math.isfinite(v) or abs(v) > MAX_COORD for v in vp.values()):
            raise ValidationError("invalid viewport")
        self.viewport = vp


@dataclass
class BoardItem:
    id: str
    board_id: str
    kind: str
    created_at: datetime
    updated_at: datetime
    x: float = 0.0
    y: float = 0.0
    w: float = 0.0
    h: float = 0.0
    z: float = 0.0
    text: str = ""
    color: str | None = None
    style: dict[str, Any] = field(default_factory=dict)
    ref_type: str | None = None
    ref_id: str | None = None
    from_id: str | None = None
    to_id: str | None = None

    def __post_init__(self) -> None:
        if not _ID.match(self.id):
            raise ValidationError("item ids are 1–64 letters, digits, - or _")
        if self.kind not in ITEM_KINDS:
            raise ValidationError(f"item kind must be one of {', '.join(ITEM_KINDS)}")
        for name in ("x", "y", "w", "h", "z"):
            v = float(getattr(self, name))
            if not math.isfinite(v) or abs(v) > MAX_COORD:
                raise ValidationError(f"{name} is out of range")
            setattr(self, name, v)
        if self.w < 0 or self.h < 0:
            raise ValidationError("width and height cannot be negative")
        if len(self.text) > (MAX_SEALED if self.text.startswith(SEALED_PREFIX) else MAX_TEXT):
            raise ValidationError("item text is too long")
        if self.kind == "table" and not self.text.startswith(SEALED_PREFIX):
            rows = self.text.split("\n")
            if len(rows) > MAX_TABLE_ROWS:
                raise ValidationError(f"a table has at most {MAX_TABLE_ROWS} rows")
            if any(len(r.split("\t")) > MAX_TABLE_COLS for r in rows):
                raise ValidationError(f"a table has at most {MAX_TABLE_COLS} columns")
        if self.color is not None and not _COLOR.match(self.color):
            raise ValidationError("color must be #rrggbb or a colour name")
        if not isinstance(self.style, dict):
            raise ValidationError("item style must be an object")
        if any(len(self.style[k]) > MAX_SEALED for k in _own_limit(self.style)):
            raise ValidationError("item style is too large")
        if style_size(self.style) > MAX_STYLE:
            raise ValidationError("item style is too large")
        votes = self.style.get("votes")
        if votes is not None and (
            isinstance(votes, bool) or not isinstance(votes, int) or not 0 <= votes <= 100_000
        ):
            raise ValidationError("votes must be a whole number")
        if self.kind == "card":
            if self.ref_type not in REF_TYPES or not self.ref_id:
                raise ValidationError("a card refers to a task or a note")
        elif self.ref_type is not None or self.ref_id is not None:
            raise ValidationError("only cards refer to tasks or notes")
        # (encrypted ones are looked at when they are opened)
        encrypted = self.text.startswith(SEALED_PREFIX)
        if self.kind == "drawing" and not encrypted and not _POINTS.match(self.text):
            raise ValidationError("a drawing is a list of x,y points")
        if self.kind == "image" and not IMAGE_NAME.match(self.text):
            raise ValidationError("an image refers to an uploaded file")
        if self.kind == "connector":
            # an end without a place is refused when it is saved (check_style), not here: a
            # stored one must not keep the whole board from opening
            if self.from_id and self.from_id == self.to_id:
                raise ValidationError("an arrow joins two different items")
        elif self.kind == "comment":
            if self.from_id or self.to_id == self.id:
                raise ValidationError("a comment is attached to another item or to nothing")
        elif self.from_id or self.to_id:
            raise ValidationError("only arrows join items")


# Kinds whose text is worth finding (a card's words belong to its task or note)
TEXT_KINDS = ("sticky", "text", "shape", "frame", "connector", "comment", "table")
KIND_NAMES = {
    "sticky": "Sticky note",
    "text": "Text",
    "shape": "Shape",
    "frame": "Frame",
    "connector": "Arrow",
    "comment": "Comment",
    "table": "Table",
    "card": "Card",
}


class Placed(Protocol):
    """Anything with a place on a board."""

    @property
    def kind(self) -> str: ...
    @property
    def x(self) -> float: ...
    @property
    def y(self) -> float: ...
    @property
    def w(self) -> float: ...
    @property
    def h(self) -> float: ...


P = TypeVar("P", bound=Placed)


def inside(frame: Placed, item: Placed) -> bool:
    """An item belongs to a frame when its middle is in it (the rule the editor uses)."""
    cx, cy = item.x + item.w / 2, item.y + item.h / 2
    return frame.x <= cx <= frame.x + frame.w and frame.y <= cy <= frame.y + frame.h


def frame_around(item: Placed, frames: Sequence[P]) -> P | None:
    """The smallest frame an item is in; a frame can sit in a larger one."""
    # written out (the rule of ``inside``), because a board can have many frames and items
    cx, cy = item.x + item.w / 2, item.y + item.h / 2
    least = item.w * item.h if item.kind == "frame" else -1.0
    best, best_area = None, 0.0
    for f in frames:
        if f.x <= cx <= f.x + f.w and f.y <= cy <= f.y + f.h and f is not item:
            area = f.w * f.h
            if area > least and (best is None or area < best_area):
                best, best_area = f, area
    return best


def reading_order(items: Iterable[P]) -> list[P]:
    """Top to bottom, then left to right; items that start at about the same height are a row."""
    rows: list[list[P]] = []
    for i in sorted(items, key=lambda i: (i.y, i.x)):
        if rows and i.y - rows[-1][0].y <= rows[-1][0].h / 2:
            rows[-1].append(i)
        else:
            rows.append([i])
    return [i for row in rows for i in sorted(row, key=lambda i: (i.x, i.y))]


@dataclass(frozen=True)
class BoardText:
    """The words of one item of a live, unlocked board (what search and the Assistant may read)."""

    board_id: str
    board_title: str
    item_id: str
    kind: str
    text: str
    x: float
    y: float
    w: float
    h: float

    @property
    def words(self) -> str:
        """The text on one line; a table's cells are separated."""
        text = self.text
        if self.kind == "table":
            text = "; ".join(
                " | ".join(c for c in row.split("\t") if c.strip()) for row in text.split("\n")
            )
        return " ".join(text.split())


# Templates: (kind, x, y, w, h, text, color, style)
_T = tuple[str, float, float, float, float, str, str | None, dict[str, Any]]


def _line(x: float, y: float, dx: float, dy: float) -> _T:
    """A plain line in a template: an arrow with both ends loose and no head."""
    style = {"fromAt": [0, 0], "toAt": [dx, dy], "end": "none", "route": "straight"}
    return ("connector", x, y, 0, 0, "", None, style)


TEMPLATES: dict[str, tuple[str, list[_T]]] = {
    "blank": ("Blank board", []),
    "retro": (
        "Retrospective",
        [
            ("frame", 0, 0, 380, 520, "Went well", "green", {}),
            ("frame", 420, 0, 380, 520, "To improve", "orange", {}),
            ("frame", 840, 0, 380, 520, "Actions", "blue", {}),
            ("sticky", 30, 60, 160, 120, "Double-click to edit", "yellow", {}),
        ],
    ),
    "swot": (
        "SWOT",
        [
            ("frame", 0, 0, 460, 360, "Strengths", "green", {}),
            ("frame", 500, 0, 460, 360, "Weaknesses", "red", {}),
            ("frame", 0, 400, 460, 360, "Opportunities", "blue", {}),
            ("frame", 500, 400, 460, 360, "Threats", "orange", {}),
        ],
    ),
    "week": (
        "Weekly planning",
        [
            ("frame", i * 300.0, 0, 280, 600, d, "gray", {})
            for i, d in enumerate(("Monday", "Tuesday", "Wednesday", "Thursday", "Friday"))
        ],
    ),
    "mindmap": (
        "Mind map",
        [
            ("shape", 0, 0, 220, 90, "Central idea", "purple", {"shape": "ellipse"}),
        ],
    ),
    "eisenhower": (
        "Eisenhower matrix",
        [
            ("frame", 0, 0, 460, 340, "Do: urgent and important", "red", {}),
            ("frame", 500, 0, 460, 340, "Plan: important, not urgent", "blue", {}),
            ("frame", 0, 380, 460, 340, "Delegate: urgent, not important", "orange", {}),
            ("frame", 500, 380, 460, 340, "Drop: neither", "gray", {}),
        ],
    ),
    "five_whys": (
        "5 whys",
        [
            ("shape", 0, 0, 360, 70, "Problem: what happened?", "red", {"shape": "rect"}),
            *[
                ("sticky", 40.0 * n, 100.0 * n, 320, 70, f"Why {n}?", "yellow", {})
                for n in range(1, 6)
            ],
            ("shape", 240, 620, 360, 70, "Root cause and next step", "green", {"shape": "rect"}),
        ],
    ),
    "fishbone": (
        "Fishbone (causes)",
        [
            _line(0, 300, 860, 0),
            ("shape", 880, 250, 220, 100, "Problem", "red", {"shape": "rect"}),
            *[_line(120 + 270 * n, 90, 130, 210) for n in range(3)],
            *[_line(120 + 270 * n, 510, 130, -210) for n in range(3)],
            *[
                ("text", 40.0 + 270 * n, y, 180, 40, name, None, {})
                for y, names in (
                    (40.0, ("People", "Process", "Tools")),
                    (520.0, ("Materials", "Environment", "Measures")),
                )
                for n, name in enumerate(names)
            ],
        ],
    ),
    "lean_canvas": (
        "Lean canvas",
        [
            ("frame", 0, 0, 260, 520, "Problem", "red", {}),
            ("frame", 270, 0, 260, 255, "Solution", "blue", {}),
            ("frame", 270, 265, 260, 255, "Key metrics", "gray", {}),
            ("frame", 540, 0, 260, 520, "Unique value proposition", "purple", {}),
            ("frame", 810, 0, 260, 255, "Unfair advantage", "orange", {}),
            ("frame", 810, 265, 260, 255, "Channels", "blue", {}),
            ("frame", 1080, 0, 260, 520, "Customer segments", "green", {}),
            ("frame", 0, 530, 665, 220, "Cost structure", "gray", {}),
            ("frame", 675, 530, 665, 220, "Revenue streams", "green", {}),
        ],
    ),
    "pros_cons": (
        "Pros and cons",
        [
            ("shape", 0, 0, 760, 70, "The decision", "purple", {"shape": "rect"}),
            ("frame", 0, 90, 370, 460, "Pros", "green", {}),
            ("frame", 390, 90, 370, 460, "Cons", "red", {}),
        ],
    ),
    "user_journey": (
        "User journey",
        [
            *[
                ("shape", 240.0 * n, 0, 220, 60, name, "blue", {"shape": "rect"})
                for n, name in enumerate(("Discover", "Consider", "Start", "Use", "Recommend"))
            ],
            *[
                ("frame", 0, 80 + 190.0 * n, 1180, 175, name, "gray", {})
                for n, name in enumerate(("Actions", "Feelings", "Pains and ideas"))
            ],
        ],
    ),
}
