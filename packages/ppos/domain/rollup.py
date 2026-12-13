"""Roadmap rollups: what the work below an item adds up to.

Counting is leaf-based: the work is the items that hold no further items, so a story with three
tasks counts three, not four. Minutes follow the planner's rule: an item with its own estimate
stands for everything below it (its children's estimates are not added on top).
"""

from __future__ import annotations

from dataclasses import dataclass, replace
from datetime import date

from ppos.domain.tasks import TaskKind, TaskStatus, TreeRow

MAX_DEPTH = 64  # a guard against a corrupt loop; real trees are a handful of levels deep


@dataclass(frozen=True)
class Rollup:
    total: int = 0  # leaf items below
    done: int = 0
    in_progress: int = 0
    blocked: int = 0
    open: int = 0  # not started: backlog or planned
    estimate_minutes: int = 0
    done_minutes: int = 0
    percent: int | None = None  # None when there is nothing below
    earliest: date | None = None  # scheduled dates of everything below
    latest: date | None = None
    overdue: int = 0  # open leaves past their deadline (or, without one, their day)
    children: int = 0
    descendants: int = 0


@dataclass(frozen=True)
class Crumb:
    id: str
    title: str
    kind: TaskKind


def _merge(a: Rollup, b: Rollup) -> Rollup:
    dates = [d for d in (a.earliest, b.earliest) if d]
    lates = [d for d in (a.latest, b.latest) if d]
    return Rollup(
        a.total + b.total,
        a.done + b.done,
        a.in_progress + b.in_progress,
        a.blocked + b.blocked,
        a.open + b.open,
        a.estimate_minutes + b.estimate_minutes,
        a.done_minutes + b.done_minutes,
        None,
        min(dates) if dates else None,
        max(lates) if lates else None,
        a.overdue + b.overdue,
        0,
        a.descendants + b.descendants,
    )


def _leaf(row: TreeRow, today: date) -> Rollup:
    done = row.status == TaskStatus.DONE
    minutes = row.estimate_minutes or 0
    due = row.due_date or row.scheduled_date
    return Rollup(
        total=1,
        done=int(done),
        in_progress=int(row.status == TaskStatus.IN_PROGRESS),
        blocked=int(row.status == TaskStatus.BLOCKED),
        open=int(row.status in (TaskStatus.BACKLOG, TaskStatus.PLANNED)),
        estimate_minutes=minutes,
        done_minutes=minutes if done else 0,
        earliest=row.scheduled_date,
        latest=row.scheduled_date,
        overdue=int(not done and due is not None and due < today),
        descendants=1,
    )


def compute_rollups(rows: list[TreeRow], today: date) -> dict[str, Rollup]:
    """A rollup for every item that has items below it (leaves have none)."""
    ids = {r.id for r in rows}
    kids: dict[str, list[TreeRow]] = {}
    roots: list[TreeRow] = []
    for r in rows:
        if r.parent_id in ids and r.parent_id != r.id:
            kids.setdefault(r.parent_id, []).append(r)
        else:
            roots.append(r)
    order: list[TreeRow] = []  # parents before children; walked backwards it is bottom-up
    stack = [(r, 0) for r in roots]
    while stack:
        row, depth = stack.pop()
        order.append(row)
        if depth < MAX_DEPTH:
            stack.extend((c, depth + 1) for c in kids.get(row.id, ()))
    acc: dict[str, Rollup] = {}  # per item: its rollup, plus its own day when it has one
    out: dict[str, Rollup] = {}
    for row in reversed(order):
        # a child cut off at MAX_DEPTH was never walked: this row then counts as a leaf
        below = [c for c in kids.get(row.id, ()) if c.id in acc]
        if not below:
            acc[row.id] = _leaf(row, today)
            continue
        merged = Rollup()
        for child in below:
            merged = _merge(merged, acc[child.id])
        minutes, done_minutes = merged.estimate_minutes, merged.done_minutes
        if row.estimate_minutes is not None:  # stands for what is below: never counted twice
            minutes = row.estimate_minutes
            done_minutes = minutes * merged.done // merged.total if merged.total else 0
        rollup = replace(
            merged,
            estimate_minutes=minutes,
            done_minutes=done_minutes,
            percent=round(100 * merged.done / merged.total) if merged.total else None,
            children=len(below),
        )
        out[row.id] = rollup
        own = [d for d in (row.scheduled_date,) if d]
        acc[row.id] = replace(
            rollup,
            earliest=min([*own, *([rollup.earliest] if rollup.earliest else [])], default=None),
            latest=max([*own, *([rollup.latest] if rollup.latest else [])], default=None),
            descendants=rollup.descendants + 1,
        )
    return out


def compute_trails(rows: list[TreeRow]) -> dict[str, list[Crumb]]:
    """For each item below an initiative, epic or story: those ancestors, outermost first."""
    by_id = {r.id: r for r in rows}
    out: dict[str, list[Crumb]] = {}
    for row in rows:
        trail: list[Crumb] = []
        current, hops = by_id.get(row.parent_id or ""), 0
        while current is not None and hops < MAX_DEPTH:
            if current.kind != TaskKind.TASK:
                trail.append(Crumb(current.id, current.title, current.kind))
            current, hops = by_id.get(current.parent_id or ""), hops + 1
        if trail:
            out[row.id] = trail[::-1]
    return out
