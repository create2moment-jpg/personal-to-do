"""Workspace settings: time zone, working hours, sprint defaults."""

from __future__ import annotations

import hashlib
import json
from dataclasses import asdict, dataclass, field
from datetime import time
from typing import Any
from zoneinfo import ZoneInfo, available_timezones

from ppos.shared.errors import ValidationError

DEFAULT_TIMEZONE = "Europe/Berlin"


MAX_WORDS = 200
MAX_WORD_LENGTH = 60


@dataclass(frozen=True)
class WorkspaceSettings:
    timezone: str = DEFAULT_TIMEZONE
    work_start: str = "08:00"
    work_end: str = "17:00"
    workdays: list[int] = field(default_factory=lambda: [0, 1, 2, 3, 4])  # Mon=0
    buffer_percent: int = 10
    sprint_length_days: int = 14
    default_task_minutes: int = 30  # what a task without an estimate counts as in capacity
    default_estimate_minutes: int = 30  # estimate given to a new task made in the app (0 = none)
    estimate_step_minutes: int = 15  # the step of the +/- buttons on a card
    picture_text: bool = False  # read words in pictures, on this computer, so search finds them
    ask_ai: bool = True  # "Ask and prepare": shown only while a local model is on
    speaking: bool = False  # a microphone button; the words are made on this computer
    speaking_language: str = "auto"  # auto | de | en
    speaking_engine: str = "auto"  # auto | parakeet | whisper
    speaking_words: str = ""  # "My words": one word or name a line, for the engine to prefer
    # Screen layouts (sidebar, right panel, Today widgets, Week sizes): one JSON document the app
    # owns and validates. Here it is only kept (and size-checked) so it is in backups and exports.
    layouts: dict[str, Any] = field(default_factory=dict)
    # The owner's own keyboard shortcuts, action id -> key ("" = none). The app owns the ids and
    # checks the keys; here only the shape is kept in bounds.
    shortcuts: dict[str, str] = field(default_factory=dict)

    def __post_init__(self) -> None:
        if self.timezone not in _zones():
            raise ValidationError(f"unknown time zone {self.timezone!r}")
        start, end = parse_hhmm(self.work_start), parse_hhmm(self.work_end)
        if end <= start:
            raise ValidationError("working hours must end after they start")
        if not self.workdays or any(d not in range(7) for d in self.workdays):
            raise ValidationError("workdays must be weekday numbers 0 (Mon) – 6 (Sun)")
        if not 0 <= self.buffer_percent <= 50:
            raise ValidationError("buffer must be between 0 and 50 percent")
        if not 7 <= self.sprint_length_days <= 28:
            raise ValidationError("sprint length must be between 7 and 28 days")
        if not 0 <= self.default_task_minutes <= 480:
            raise ValidationError("default task time must be between 0 and 480 minutes")
        if not 0 <= self.default_estimate_minutes <= 480:
            raise ValidationError("default estimate must be between 0 and 480 minutes")
        if self.estimate_step_minutes not in (5, 10, 15, 30):
            raise ValidationError("estimate step must be 5, 10, 15 or 30 minutes")
        words = self.spoken_words()
        if len(words) > MAX_WORDS or any(len(w) > MAX_WORD_LENGTH for w in words):
            raise ValidationError(
                f"My words: at most {MAX_WORDS}, one a line, none over {MAX_WORD_LENGTH} letters"
            )
        _check_layouts(self.layouts)
        # a damaged entry is dropped, never a reason for the other settings not to load
        object.__setattr__(self, "shortcuts", _kept_shortcuts(self.shortcuts))

    @property
    def layouts_rev(self) -> str:
        """A fingerprint of the layouts document. A save says which one it is based on, so two
        windows or devices saving at the same moment cannot overwrite each other unseen."""
        text = json.dumps(self.layouts, sort_keys=True, separators=(",", ":"))
        return hashlib.sha256(text.encode()).hexdigest()[:32]

    @property
    def tz(self) -> ZoneInfo:
        return ZoneInfo(self.timezone)

    @property
    def start_time(self) -> time:
        return parse_hhmm(self.work_start)

    @property
    def end_time(self) -> time:
        return parse_hhmm(self.work_end)

    @property
    def work_minutes(self) -> int:
        s, e = self.start_time, self.end_time
        return (e.hour * 60 + e.minute) - (s.hour * 60 + s.minute)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    def spoken_words(self) -> list[str]:
        """The lines of "My words", without the empty and the repeated ones."""
        lines = (" ".join(line.split()) for line in self.speaking_words.splitlines())
        return list(dict.fromkeys(line for line in lines if line))

    def merged(self, changes: dict[str, Any]) -> WorkspaceSettings:
        unknown = set(changes) - set(asdict(self))
        if unknown:
            raise ValidationError(f"unknown settings: {sorted(unknown)}")
        data = asdict(self) | changes
        data["workdays"] = sorted({int(d) for d in data["workdays"]})
        return WorkspaceSettings(**data)


# The web app checks the same limits before it adds a layout (apps/web/src/lib/layoutModel.ts).
MAX_LAYOUTS_BYTES = 600_000
MAX_OWN_LAYOUTS = 60
MAX_LAYOUTS_DEPTH = 64  # a layout needs about 8; much deeper than this cannot be copied or stored


# More than the app has actions; an id this version does not know is kept (a newer one wrote it).
MAX_SHORTCUTS = 400
MAX_SHORTCUT_TEXT = 60


def _kept_shortcuts(doc: Any) -> dict[str, str]:
    if not isinstance(doc, dict):
        return {}
    kept = {
        k: v
        for k, v in doc.items()
        if isinstance(k, str)
        and isinstance(v, str)
        and 0 < len(k) <= MAX_SHORTCUT_TEXT
        and len(v) <= MAX_SHORTCUT_TEXT
    }
    return dict(list(kept.items())[:MAX_SHORTCUTS])


def _check_layouts(doc: Any) -> None:
    if not isinstance(doc, dict):
        raise ValidationError("layouts must be an object")
    _check_depth(doc)
    own = doc.get("own", [])
    if not isinstance(own, list) or len(own) > MAX_OWN_LAYOUTS:
        raise ValidationError(f"at most {MAX_OWN_LAYOUTS} own layouts are kept")
    try:
        text = json.dumps(doc, separators=(",", ":"), ensure_ascii=False, allow_nan=False)
        size = len(text.encode("utf-8"))
    except UnicodeEncodeError as exc:
        raise ValidationError(
            "a name in the layouts has half an emoji: remove it and save again"
        ) from exc
    except (ValueError, TypeError) as exc:
        raise ValidationError("the layouts hold a value that cannot be stored") from exc
    if size > MAX_LAYOUTS_BYTES:
        raise ValidationError("the layouts are too large to store")


def _check_depth(doc: Any) -> None:
    """Level by level, not recursively: a document made to be deep must not exhaust the stack."""
    level = [doc]
    for _ in range(MAX_LAYOUTS_DEPTH):
        inner: list[Any] = []
        for v in level:
            children = v.values() if isinstance(v, dict) else v
            inner.extend(c for c in children if isinstance(c, dict | list))
        if not inner:
            return
        level = inner
    raise ValidationError("the layouts are nested too deeply to store")


def parse_hhmm(value: str) -> time:
    try:
        hh, mm = value.split(":")
        return time(int(hh), int(mm))
    except (ValueError, TypeError) as exc:
        raise ValidationError(f"invalid time {value!r}, expected HH:MM") from exc


_ZONES: set[str] | None = None


def _zones() -> set[str]:
    global _ZONES
    if _ZONES is None:
        _ZONES = available_timezones()
    return _ZONES
