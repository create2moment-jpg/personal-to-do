"""Mandala charts: a topic, its eight parts, and eight details for each."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, status
from pydantic import BaseModel, Field

from ppos.domain.mandala import MAX_TEXT, Mandala
from ppos_api.answers import declared
from ppos_api.answers.mandala import MandalaOut
from ppos_api.deps import ContainerDep
from ppos_api.schemas import BasedOn

router = APIRouter(prefix="/api/mandalas", tags=["mandala charts"])


def _out(m: Mandala) -> dict[str, Any]:
    return {
        "id": m.id,
        "topic": m.topic,
        "created_at": m.created_at.isoformat(),
        "updated_at": m.updated_at.isoformat(),
        "cells": {
            p: {"text": c.text, "task_id": c.task_id, "done": c.done}
            for p, c in sorted(m.cells.items())
        },
    }


@router.get("", responses=declared(list[MandalaOut]))
def charts(c: ContainerDep) -> list[dict[str, Any]]:
    """The last changed first."""
    return [_out(m) for m in c.mandalas.all()]


class MandalaIn(BaseModel):
    topic: str = Field(default="", max_length=MAX_TEXT)


@router.post("", status_code=status.HTTP_201_CREATED, responses=declared(MandalaOut, 201))
def add(body: MandalaIn, c: ContainerDep) -> dict[str, Any]:
    return _out(c.mandalas.add(body.topic))


@router.get("/{chart_id}", responses=declared(MandalaOut))
def chart(chart_id: str, c: ContainerDep) -> dict[str, Any]:
    return _out(c.mandalas.get(chart_id))


class MandalaCellIn(BasedOn):
    text: str = Field(max_length=MAX_TEXT)


@router.put("/{chart_id}/cells/{place}", responses=declared(MandalaOut))
def write(chart_id: str, place: str, body: MandalaCellIn, c: ContainerDep) -> dict[str, Any]:
    """``place``: "0" the topic, "3" a part, "3.5" a detail of it."""
    changes, base = body.parts()
    return _out(c.mandalas.write(chart_id, place, changes["text"], base))


@router.post("/{chart_id}/cells/{place}/task", responses=declared(MandalaOut))
def make_task(chart_id: str, place: str, c: ContainerDep) -> dict[str, Any]:
    return _out(c.mandalas.make_task(chart_id, place))


class MandalaDoneIn(BaseModel):
    done: bool


@router.put("/{chart_id}/cells/{place}/done", responses=declared(MandalaOut))
def tick(chart_id: str, place: str, body: MandalaDoneIn, c: ContainerDep) -> dict[str, Any]:
    return _out(c.mandalas.tick(chart_id, place, body.done))


@router.delete("/{chart_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove(chart_id: str, c: ContainerDep) -> None:
    c.mandalas.remove(chart_id)


@router.post("/{chart_id}/restore", responses=declared(MandalaOut))
def restore(chart_id: str, c: ContainerDep) -> dict[str, Any]:
    return _out(c.mandalas.restore(chart_id))
