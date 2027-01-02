"""Mandala charts."""

from __future__ import annotations

from ppos_api.answers import Answer


class MandalaCellOut(Answer):
    text: str
    task_id: str | None
    done: bool


class MandalaOut(Answer):
    id: str
    topic: str
    created_at: str
    updated_at: str
    cells: dict[str, MandalaCellOut]
