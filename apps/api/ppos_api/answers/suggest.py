"""Proposals of the local model before a conversation."""

from __future__ import annotations

from typing import Literal

from ppos_api.answers import Answer


class SuggestReadyOut(Answer):
    ready: bool  # a local model is set up and switched on
    model: str


class SuggestSourceOut(Answer):
    key: str
    text: str


class SuggestProposalOut(Answer):
    text: str
    sources: list[SuggestSourceOut]
    flag: str


class SheetSuggestOut(Answer):
    model: str
    sent: int
    not_read: int
    questions: list[SuggestProposalOut]
    forgotten: list[SuggestProposalOut]
    note: str


class DialogueSuggestStateOut(Answer):
    ready: bool
    model: str
    allowed: bool  # this dialogue may be read by that model


class SuggestShorterOut(Answer):
    field: Literal["text", "changed", "learned", "next"]
    was: str
    text: str
    flag: str


class SuggestQuestionOut(Answer):
    text: str
    flag: str


class SuggestPartOut(Answer):
    kind: Literal["project", "goal", "note", "document"]
    ref: str
    name: str


class DialogueSuggestOut(Answer):
    model: str
    ask: int
    shorter: list[SuggestShorterOut]
    questions: list[SuggestQuestionOut]
    missing: list[SuggestPartOut]
    spoken: list[str]
    note: str
