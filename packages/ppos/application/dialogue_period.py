"""What the period of a review or dialogue holds (B-180, step 3): read from the records, each line
with its source, nothing judged and nothing chosen. Borders are days in the owner's time zone. Of
notes only titles are read."""

from __future__ import annotations

import hashlib
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta, timezone, tzinfo
from typing import Any

from ppos.application.ports import UnitOfWork, UnitOfWorkFactory
from ppos.domain.career import EVIDENCE_KINDS
from ppos.domain.dialogues import Dialogue, typed_lines
from ppos.domain.reviews import SECTIONS, period_label
from ppos.domain.skills import LEVELS, rated_between
from ppos.shared.clock import Clock
from ppos.shared.errors import NotFoundError

SHOWN = 5  # finished tasks of a project before "show all"
ALL = 500
EVIDENCE_MOST, FEEDBACK_MOST = 100, 50
_REVIEW_HEADS = {
    "highlights": "Highlights",
    "challenges": "Challenges",
    "learnings": "Learnings",
    "next_focus": "Next focus",
}


@dataclass
class Line:
    kind: str  # task | evidence | skill | goal | document | note | review
    ref: str
    text: str
    target: str = ""  # what opens: an id for the kind (a document's for evidence)
    at: date | None = None  # finished, rated or recorded
    tag: str = ""  # starred | story | epic | initiative | open | done | reached
    detail: str = ""
    goals: list[str] = field(default_factory=list)

    @property
    def key(self) -> str:
        return f"{self.kind}:{self.ref}"


@dataclass
class ProjectPart:
    id: str  # "": work of no project
    name: str
    emoji: str | None
    done: int = 0
    lines: list[Line] = field(default_factory=list)
    stories: list[Line] = field(default_factory=list)
    weeks: list[int] = field(default_factory=list)  # tasks done, week by week
    meetings: list[int] = field(default_factory=list)


@dataclass
class GoalPart:
    goal: Line
    done: int = 0
    lines: list[Line] = field(default_factory=list)


@dataclass
class HandedPart:
    person_id: str
    name: str
    total: int
    open: int
    lines: list[Line] = field(default_factory=list)


@dataclass
class Holds:
    weeks: list[date]
    projects: list[ProjectPart]
    goals: list[GoalPart]
    evidence: list[Line]
    evidence_total: int
    skills: list[Line]
    feedback: list[Line]
    handed: list[HandedPart]
    review: list[Line]
    review_label: str
    recorded_since: str | None


def review_lines(uow: UnitOfWork, review_id: str | None) -> tuple[list[Line], str]:
    """What the owner wrote in the review the occasion started from, line by line."""
    review = uow.reviews.get(review_id) if review_id else None
    if review is None:
        return [], ""
    out = []
    for section in SECTIONS:
        for raw in typed_lines(str(getattr(review, section))):
            said = " ".join(raw.lstrip("-*+ ").split())
            if said:
                mark = hashlib.sha256(said.encode()).hexdigest()[:10]
                ref = f"{review.id}.{section}.{mark}"
                out.append(Line("review", ref, said, review.id, detail=_REVIEW_HEADS[section]))
    return out, period_label(review.kind, review.period)


class PeriodService:
    def __init__(self, uow: UnitOfWorkFactory, clock: Clock, tz: Callable[[], tzinfo]) -> None:
        self._uow = uow
        self._clock = clock
        self._tz = tz

    def _moment(self, day: date) -> datetime:
        """The first moment of a day of the owner's, as it is stored."""
        return datetime.combine(day, time.min, self._tz()).astimezone(timezone.utc)

    def _day(self, stored: str | datetime | None) -> date | None:
        if not stored:
            return None
        if isinstance(stored, str):
            if len(stored) == 10:
                return date.fromisoformat(stored)
            stored = datetime.fromisoformat(stored)
        return stored.astimezone(self._tz()).date()

    def _args(self, d: Dialogue) -> dict[str, Any]:
        return {
            "a": self._moment(d.period_from).isoformat(),
            "b": self._moment(d.period_to + timedelta(days=1)).isoformat(),
            "first": d.period_from.isoformat(),
            "last": d.period_to.isoformat(),
        }

    def _dialogue(self, uow: UnitOfWork, ident: str) -> Dialogue:
        d = uow.dialogues.get(ident)
        if d is None:
            raise NotFoundError("occasion", ident)
        return d

    def _task(self, row: Any, project_goals: dict[str, list[str]]) -> Line:
        goals = list(project_goals.get(row["project_id"] or "", []))
        if row["goal_id"] and row["goal_id"] not in goals:
            goals.append(row["goal_id"])
        keys = row.keys()
        return Line(
            "task",
            row["id"],
            row["title"],
            row["id"],
            self._day(row["completed_at"]),
            "starred" if "star" in keys and row["star"] else "",
            goals=goals,
        )

    @staticmethod
    def _project_goals(uow: UnitOfWork) -> dict[str, list[str]]:
        out: dict[str, list[str]] = {}
        for goal, project in uow.goals.links("goal_projects"):
            out.setdefault(project, []).append(goal)
        return out

    def holds(self, ident: str) -> Holds:
        with self._uow.read() as uow:
            d = self._dialogue(uow, ident)
            args = self._args(d)
            a, b = args["a"], args["b"]
            mondays = [d.period_from - timedelta(days=d.period_from.weekday())]
            while mondays[-1] + timedelta(days=7) <= d.period_to:
                mondays.append(mondays[-1] + timedelta(days=7))
            edges = [a, *(self._moment(m).isoformat() for m in mondays[1:]), b]
            linked = self._project_goals(uow)

            names = {p.id: p for p in uow.projects.find(include_archived=True)}
            parts: dict[str, ProjectPart] = {}

            def part(ident: str) -> ProjectPart:
                if ident not in parts:
                    p = names.get(ident)
                    parts[ident] = ProjectPart(
                        ident,
                        p.name if p else "No project",
                        p.emoji if p else None,
                        weeks=[0] * len(mondays),
                        meetings=[0] * len(mondays),
                    )
                return parts[ident]

            for row in uow.dialogues.done_tasks(args, "project", SHOWN):
                found = part(row["grp"])
                found.done = row["n"]
                found.lines.append(self._task(row, linked))
            for row in uow.dialogues.finished_stories(a, b, SHOWN):
                line = self._task(row, linked)
                line.tag = row["kind"]
                part(row["grp"]).stories.append(line)
            now = self._clock.now().isoformat()
            for what, project, week, n in uow.dialogues.weeks(edges, now):
                weeks = part(project)
                (weeks.weeks if what == "tasks" else weeks.meetings)[week] = n

            goals: dict[str, GoalPart] = {}
            for g in uow.goals.find():
                start, end = g.bounds
                if end < d.period_from or start > d.period_to:
                    continue
                reached = self._day(g.achieved_at)
                if reached and d.period_from <= reached <= d.period_to:
                    tag = "reached"
                elif g.status == "active":
                    tag = "open"
                else:
                    continue
                line = Line("goal", g.id, g.title, g.id, reached, tag, g.period, [g.id])
                goals[g.id] = GoalPart(line)
            if goals:
                for row in uow.dialogues.done_tasks(args, "goal", SHOWN):
                    if goal := goals.get(row["grp"]):
                        goal.done = row["n"]
                        goal.lines.append(self._task(row, linked))

            rows, evidence_total = uow.dialogues.evidence(EVIDENCE_KINDS, a, b, EVIDENCE_MOST)
            of_fact: dict[str, list[str]] = {}
            if rows:
                for goal_id, fact in uow.dialogues.evidence_goals():
                    of_fact.setdefault(fact, []).append(goal_id)
            evidence = [
                Line(
                    "evidence",
                    r["id"],
                    r["statement"],
                    r["document_id"],
                    self._day(r["updated_at"]),
                    detail=r["document"],
                    goals=of_fact.get(r["id"], []),
                )
                for r in rows
            ]

            skills = self._skills(uow, a, b)
            feedback = [
                Line(r["kind"], r["id"], r["title"], r["id"], self._day(r["at"]))
                for r in uow.dialogues.feedback(a, b, args["first"], args["last"], FEEDBACK_MOST)
            ]

            handed: dict[str, HandedPart] = {}
            for row in uow.dialogues.handed(a, b, SHOWN):
                who = handed.setdefault(
                    row["grp"], HandedPart(row["grp"], row["name"], row["n"], row["still"])
                )
                who.lines.append(self._handed(row, linked))

            review, label = review_lines(uow, d.review_id)
            since = uow.reviews.first_activity()

        ordered = sorted(parts.values(), key=lambda p: (not p.id, -p.done, p.name.lower()))
        return Holds(
            mondays,
            ordered,
            sorted(goals.values(), key=lambda g: (g.goal.tag != "reached", g.goal.text.lower())),
            evidence,
            evidence_total,
            skills,
            feedback,
            list(handed.values()),
            review,
            label,
            since,
        )

    def _handed(self, row: Any, linked: dict[str, list[str]]) -> Line:
        line = self._task(row, linked)
        done = row["status"] == "done"
        line.tag = "done" if done else "open"
        line.at = self._day(row["completed_at"] if done else row["with_since"])
        return line

    def _skills(self, uow: UnitOfWork, a: str, b: str) -> list[Line]:
        ratings = uow.dialogues.ratings_for(a, b)
        if not ratings:
            return []
        names = {s.id: s.name for s in uow.skills.all()}
        of_skill: dict[str, list[str]] = {}
        for goal, skill in uow.goals.links("goal_skills"):
            of_skill.setdefault(skill, []).append(goal)
        out = []
        start, end = datetime.fromisoformat(a), datetime.fromisoformat(b)
        for sid, (earlier, inside) in rated_between(ratings, start, end).items():
            last = inside[-1]
            now = f"{LEVELS[last.level][0]} ({last.level})"
            was = f"{LEVELS[earlier.level][0]} ({earlier.level})" if earlier else "not rated"
            out.append(
                Line(
                    "skill",
                    sid,
                    f"{names.get(sid, '?')}: {was} → {now}",
                    sid,
                    self._day(last.rated_at),
                    detail=last.note,
                    goals=of_skill.get(sid, []),
                )
            )
        return sorted(out, key=lambda x: x.text.lower())

    def all_of(
        self, ident: str, project: str | None = None, goal: str | None = None,
        person: str | None = None,
    ) -> tuple[list[Line], int]:  # fmt: skip
        """ "Show all": the tasks of one project ("" : of none), goal or person."""
        with self._uow.read() as uow:
            args = self._args(self._dialogue(uow, ident))
            linked = self._project_goals(uow)
            if person is not None:
                rows = uow.dialogues.handed(args["a"], args["b"], ALL, person)
                lines = [self._handed(r, linked) for r in rows]
            else:
                by, only = ("goal", goal) if goal is not None else ("project", project)
                rows = uow.dialogues.done_tasks(args, by, ALL, only)
                lines = [self._task(r, linked) for r in rows]
        return lines, rows[0]["n"] if rows else 0

    def words(self, uow: UnitOfWork, d: Dialogue, kind: str, ref: str) -> str:
        """The words of one line, from its source as it is now."""
        args = self._args(d)
        if kind == "task":
            task = uow.tasks.get(ref)
            if task and task.deleted_at is None:
                return task.title
        elif kind == "evidence":
            fact = uow.facts.get(ref)
            if fact and fact.status == "accepted":
                return fact.statement
        elif kind == "skill":
            rated = self._skills(uow, args["a"], args["b"])
            if found := next((x for x in rated if x.ref == ref), None):
                return found.text
        elif kind == "goal":
            if goal := uow.goals.get(ref):
                return goal.title
        elif kind == "document":
            if doc := uow.documents.get(ref):
                return doc.title
        elif kind == "note":
            if note := uow.notes.get(ref):
                return note.title
        elif kind == "review":
            lines, _label = review_lines(uow, d.review_id)
            if found := next((x for x in lines if x.ref == ref), None):
                return found.text
        raise NotFoundError(kind, ref)
