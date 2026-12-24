"""Reviews and development dialogues."""

from __future__ import annotations

from typing import Literal

from ppos_api.answers import Answer

Kind = Literal["review", "development", "other"]


class DialogueRowOut(Answer):
    id: str
    title: str
    kind: Kind
    day: str
    period_from: str
    period_to: str
    person_id: str | None
    person: str


class DialogueItemOut(Answer):
    id: str
    kind: Literal["task", "evidence", "skill", "goal", "document", "note", "review", "own"]
    ref: str
    text: str
    changed: str
    learned: str
    next: str
    source: str


class DialogueContentOut(Answer):
    items: list[DialogueItemOut]
    ask: str
    agree: str


class DialogueNoteOut(Answer):
    id: str | None
    title: str
    state: Literal["none", "live", "locked", "trash"]


class AgreementOut(Answer):
    text: str
    state: Literal["done", "open", "task done", "task open"]


class DialogueBeforeOut(Answer):
    id: str
    title: str
    day: str
    note: DialogueNoteOut
    agreements: list[AgreementOut]


class DialogueGoneOut(Answer):
    id: str
    item: str | None
    head: bool
    text: str
    again: bool


class DialogueOut(Answer):
    id: str
    title: str
    kind: Kind
    day: str
    period_from: str
    period_to: str
    person_id: str | None
    person: str
    review_id: str | None
    note: DialogueNoteOut
    sealed: bool
    content: DialogueContentOut | None  # None: locked with its note
    before: DialogueBeforeOut | None
    gone: list[DialogueGoneOut]
    older: int


class HoldsLineOut(Answer):
    key: str
    kind: Literal["task", "evidence", "skill", "goal", "document", "note", "review"]
    ref: str
    text: str
    target: str
    at: str | None
    tag: str
    detail: str
    goals: list[str]


class HoldsProjectOut(Answer):
    id: str
    name: str
    emoji: str | None
    done: int
    lines: list[HoldsLineOut]
    stories: list[HoldsLineOut]
    weeks: list[int]
    meetings: list[int]


class HoldsGoalOut(Answer):
    goal: HoldsLineOut
    done: int
    lines: list[HoldsLineOut]


class HoldsHandedOut(Answer):
    person_id: str
    name: str
    total: int
    lines: list[HoldsLineOut]


class HoldsOut(Answer):
    weeks: list[str]
    projects: list[HoldsProjectOut]
    goals: list[HoldsGoalOut]
    evidence: list[HoldsLineOut]
    evidence_total: int
    skills: list[HoldsLineOut]
    feedback: list[HoldsLineOut]
    handed: list[HoldsHandedOut]
    review: list[HoldsLineOut]
    review_label: str
    recorded_since: str | None


class HoldsMoreOut(Answer):
    lines: list[HoldsLineOut]
    total: int


class DialogueIdOut(Answer):
    id: str


class DialogueDeletedOut(Answer):
    undo_token: str


class DialogueFieldOut(Answer):
    text: str


class DialoguePageOut(Answer):
    id: str
    title: str
    added: bool
    rev: int
    undo: int | None
    left_out: list[str]
