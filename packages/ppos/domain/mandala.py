"""A mandala chart (B-206): a topic in the middle, eight parts around it, eight details a part."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import datetime

from ppos.shared.errors import ValidationError

TOPIC = "0"
MAX_TEXT = 200
_PLACE = re.compile(r"0|[1-8](\.[1-8])?")


@dataclass
class Cell:
    text: str = ""
    task_id: str | None = None  # a task that is there, not one in the bin
    done: bool = False  # of a step; one that is a task is done when the task is


@dataclass
class Mandala:
    id: str
    created_at: datetime
    updated_at: datetime
    removed_at: datetime | None = None
    cells: dict[str, Cell] = field(default_factory=dict)  # by place; an untouched one is missing

    @property
    def topic(self) -> str:
        return self.cell(TOPIC).text

    def cell(self, place: str) -> Cell:
        return self.cells.get(place) or Cell()

    def above(self, place: str) -> list[str]:
        """What a cell is a part of, nearest first."""
        ways = [place.split(".")[0], TOPIC] if "." in place else [TOPIC]
        return [t for p in ways if p != place and (t := self.cell(p).text)]


def check_place(place: str) -> str:
    if not _PLACE.fullmatch(place):
        raise ValidationError("there is no such cell")
    return place
