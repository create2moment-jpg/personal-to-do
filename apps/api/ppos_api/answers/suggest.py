"""Proposals of the local model before a conversation."""

from __future__ import annotations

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
