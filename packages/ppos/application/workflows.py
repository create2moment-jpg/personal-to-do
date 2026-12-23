"""Agentic workflows (Phase 10): read your records, propose a checklist, apply what you keep.

Design (ADR-0004, "AI proposes, application decides"):
- A workflow only *reads* while proposing. Its output is a stored run with
  actions from a fixed allow-list (``ppos.domain.workflows.ACTION_KINDS``).
- Every action explains itself from your own records; nothing is invented.
  The local model is used only where a grounded helper already exists (the
  cited weekly-review draft) and the workflow works without it.
- Applying runs each kept action through the normal services, records its
  outcome on the run, and writes one audit entry for the approval.
"""

from __future__ import annotations

import re
from collections.abc import Callable
from datetime import date, datetime, timedelta
from typing import Any

from ppos.application.career import CareerService
from ppos.application.notes import PREPARED, NoteService
from ppos.application.planning import WeekService
from ppos.application.ports import NoteQuery, TaskQuery, UnitOfWorkFactory
from ppos.application.reviews import ReviewService
from ppos.application.tasks import TaskService
from ppos.domain import hidden
from ppos.domain.goals import period_of
from ppos.domain.meetings import union_minutes, working_window
from ppos.domain.note_refresh import write
from ppos.domain.planning import MAX_WEEKLY_OBJECTIVES, monday_of
from ppos.domain.reviews import strip_cites
from ppos.domain.settings import WorkspaceSettings
from ppos.domain.tasks import Task, TaskStatus
from ppos.domain.workflows import WORKFLOWS, Action, Candidate, WorkflowRun, fit_week
from ppos.shared.clock import Clock, new_id
from ppos.shared.errors import NotFoundError, PposError, ValidationError

MAX_ACTIONS = 40
# workflow -> default (weekday Mon=0, time); all off until the user turns them on
DEFAULT_SCHEDULES: dict[str, tuple[int, str]] = {
    "plan_week": (0, "08:30"),
    "week_review": (4, "16:00"),
}
_DAY = "%a %d %b"


def _fmt_day(d: date) -> str:
    return d.strftime(_DAY).replace(" 0", " ")


def _bullets(lines: list[str]) -> str:
    return "\n".join(f"- {line}" for line in lines)


class WorkflowService:
    def __init__(
        self,
        uow: UnitOfWorkFactory,
        clock: Clock,
        tasks: TaskService,
        weeks: WeekService,
        reviews: ReviewService,
        career: CareerService,
        notes: NoteService,
        default_task_minutes: Callable[[], int],
        workspace: Callable[[], WorkspaceSettings] | None = None,
    ) -> None:
        self._workspace = workspace
        self._uow = uow
        self._clock = clock
        self._tasks = tasks
        self._weeks = weeks
        self._reviews = reviews
        self._career = career
        self._notes = notes
        self._default_minutes = default_task_minutes

    # ------------------------------------------------------------------ runs
    def catalog(self) -> dict[str, str]:
        return dict(WORKFLOWS)

    def recent(self, limit: int = 20) -> list[WorkflowRun]:
        with self._uow.read() as uow:
            return uow.workflows.recent(limit)

    def get(self, run_id: str) -> WorkflowRun:
        with self._uow.read() as uow:
            run = uow.workflows.get(run_id)
        if run is None:
            raise NotFoundError("workflow run", run_id)
        return run

    def run(self, workflow: str, params: dict[str, Any] | None = None) -> WorkflowRun:
        params = params or {}
        builders = {
            "plan_week": self._plan_week,
            "week_review": self._week_review,
            "evidence_pack": self._evidence_pack,
        }
        if workflow not in builders:
            raise ValidationError(f"unknown workflow {workflow!r}")
        run = builders[workflow](params)
        run.actions = run.actions[:MAX_ACTIONS]
        with self._uow() as uow:
            uow.workflows.add(run)
            uow.audit.record(
                "workflow_run",
                run.id,
                "propose",
                actor="system",
                details={"workflow": workflow, "actions": len(run.actions)},
            )
            uow.commit()
        return run

    # ------------------------------------------------- schedules (propose-only)
    def schedules(self) -> dict[str, dict[str, Any]]:
        with self._uow.read() as uow:
            stored = uow.workflows.schedules()
        out = {}
        for wf, (weekday, at) in DEFAULT_SCHEDULES.items():
            enabled, wd, t, last = stored.get(wf, (False, weekday, at, None))
            out[wf] = {"enabled": enabled, "weekday": wd, "at_time": t, "last_run_on": last}
        return out

    def set_schedule(self, workflow: str, enabled: bool, weekday: int, at_time: str) -> None:
        if workflow not in DEFAULT_SCHEDULES:
            raise ValidationError(f"{workflow!r} cannot be scheduled")
        if not 0 <= weekday <= 6:
            raise ValidationError("weekday is 0 (Monday) to 6 (Sunday)")
        if not re.fullmatch(r"([01]\d|2[0-3]):[0-5]\d", at_time):
            raise ValidationError("time must look like 08:30")
        today = self._clock.today()
        slot = monday_of(today) + timedelta(days=weekday)
        with self._uow() as uow:
            uow.workflows.set_schedule(workflow, enabled, weekday, at_time)
            if enabled:
                # turning it on never runs a slot that passed before you turned it on: mark the
                # latest slot that is already behind us (not today), so a later one still runs,
                # and one you miss afterwards is caught up on the next open
                behind = slot if slot < today else slot - timedelta(days=7)
                uow.workflows.mark_scheduled_run(workflow, behind.isoformat())
            uow.audit.record("workflow_schedule", workflow, "set", details={"enabled": enabled})
            uow.commit()

    def run_due(self, now_local: datetime) -> list[WorkflowRun]:
        """Prepare scheduled proposals that are due (once per week each). Never applies.

        A slot missed because the app was closed is caught up the next time it opens,
        also in a later week ("prepared late"), once per missed slot at most. A run that
        proposes nothing is kept in the history but not announced.
        """
        prepared = []
        today = now_local.date()
        for wf, s in self.schedules().items():
            if not s["enabled"]:
                continue
            slot = monday_of(today) + timedelta(days=s["weekday"])
            if today < slot or (today == slot and now_local.strftime("%H:%M") < s["at_time"]):
                slot -= timedelta(
                    days=7
                )  # this week's slot is still ahead: last week's may be owed
                if not s["last_run_on"]:
                    continue  # never ran or enabled before: nothing was missed
            if s["last_run_on"] and s["last_run_on"] >= slot.isoformat():
                continue
            # a missed weekly review is the review of the week it was due, not the new one
            run = self.run(
                wf,
                {"day": slot.isoformat(), "today": today.isoformat()}
                if wf == "week_review"
                else None,
            )
            late = today > slot
            run.notes.insert(
                0,
                "Prepared on schedule"
                + (f" (late: it was due {_fmt_day(slot)} and the app was closed)" if late else "")
                + " — nothing changes until you review and apply it.",
            )
            if not run.actions:
                run.status = "dismissed"
                run.notes.append("Nothing to propose, so this was not announced.")
            with self._uow() as uow:
                uow.workflows.update(run)
                uow.workflows.mark_scheduled_run(wf, today.isoformat())
                uow.commit()
            if run.actions:
                prepared.append(run)
        return prepared

    def dismiss(self, run_id: str) -> WorkflowRun:
        run = self._proposed(run_id)
        run.status = "dismissed"
        with self._uow() as uow:
            uow.workflows.update(run)
            uow.audit.record("workflow_run", run.id, "dismiss")
            uow.commit()
        return run

    def apply(self, run_id: str, action_ids: list[str]) -> WorkflowRun:
        """Apply the kept actions in order; each records its own outcome."""
        run = self._proposed(run_id)
        keep = set(action_ids)
        unknown = keep - {a.id for a in run.actions}
        if unknown:
            raise ValidationError(f"actions not in this run: {sorted(unknown)}")
        for a in run.actions:
            if a.id not in keep:
                a.outcome = "skipped"
                continue
            try:
                if said := self._execute(a):
                    run.notes.append(said)
                a.outcome = "applied"
            except PposError as exc:
                a.outcome = f"failed: {exc}"[:300]
        run.status = "applied"
        run.applied_at = self._clock.now()
        with self._uow() as uow:
            uow.workflows.update(run)
            uow.audit.record(
                "workflow_run",
                run.id,
                "apply",
                details={
                    "workflow": run.workflow,
                    "applied": [a.id for a in run.actions if a.outcome == "applied"],
                    "failed": [a.id for a in run.actions if (a.outcome or "").startswith("failed")],
                },
            )
            uow.commit()
        return run

    def _proposed(self, run_id: str) -> WorkflowRun:
        run = self.get(run_id)
        if run.status != "proposed":
            raise ValidationError(f"this run was already {run.status}")
        return run

    def _new(self, workflow: str, title: str) -> WorkflowRun:
        return WorkflowRun(new_id(), workflow, self._clock.now(), title, "")

    # ------------------------------------------------------------ executors
    def _execute(self, a: Action) -> str | None:
        """Returns what the person has to know about it, if anything."""
        p = a.params
        if a.kind == "schedule_task":
            self._tasks.move(p["task_id"], scheduled_date=date.fromisoformat(p["day"]))
        elif a.kind == "set_objectives":
            week_start = date.fromisoformat(p["week_start"])
            # yours stay, also those typed after this plan was made; the week holds only a few
            mine = self._weeks.view(week_start).plan.objectives
            named = {o.text.strip().casefold() for o in mine}
            more = [t for t in p["objectives"] if t.strip().casefold() not in named]
            room = max(0, MAX_WEEKLY_OBJECTIVES - len(mine))
            if more and not room:
                raise ValidationError(
                    f"the week already has {len(mine)} objectives, the most it holds. "
                    "Yours stay, none was added"
                )
            if more:
                self._weeks.update_plan(
                    week_start,
                    {
                        "objectives": [
                            *({"text": o.text, "done": o.done, "emoji": o.emoji} for o in mine),
                            *({"text": t} for t in more[:room]),
                        ]
                    },
                )
            if more[room:]:
                left = "; ".join(more[room:])
                return f"A week holds {MAX_WEEKLY_OBJECTIVES} objectives. This was left out: {left}"
        elif a.kind == "set_week_review":
            week_start = date.fromisoformat(p["week_start"])
            plan = self._weeks.view(week_start).plan
            changes = {}
            for key, text in p["fields"].items():
                current = str(getattr(plan, key, "") or "").strip()
                changes[key] = f"{current}\n{text}".strip() if current else text  # never overwrite
            self._weeks.update_plan(week_start, changes)
        elif a.kind == "link_evidence":
            self._career.link(p["expectation_id"], p["fact_id"])
        elif a.kind == "gap_task":
            self._career.gap_task(p["expectation_id"])
        elif a.kind == "evidence_note":
            title, pack = self._evidence_text(p["level"])
            existing = next(
                (n for n in self._notes.find(NoteQuery(limit=5000)) if n.title == title), None
            )
            if existing is not None:  # same level, same day: add what is new, not another note
                self._notes.bring_up_to_date(existing, pack, ["- No evidence yet."])
            else:
                self._notes.create(title=title, body=write(pack), reason=PREPARED)
        return None

    # ------------------------------------------------------- 1. plan my week
    def _plan_week(self, params: dict[str, Any]) -> WorkflowRun:
        today = self._clock.today()
        anchor = date.fromisoformat(params["day"]) if params.get("day") else today
        week = self._weeks.view(anchor)
        rolled = False

        def free_days(w: Any) -> dict[date, int]:
            days = {
                d.day: max(0, self._room_today(d, today) - d.planned_minutes)
                if d.day == today
                else max(0, d.capacity_minutes - d.planned_minutes)
                for d in w.days
                if d.day >= today and d.time.work_minutes > 0
            }
            # today is no day "left" once its working hours are over: Friday evening plans next week
            if days.get(today) == 0 and self._workday_over(today):
                del days[today]
            return days

        free = free_days(week)
        if not free and not params.get("day"):
            # no working days left (the weekend, or after the last workday): plan the next week
            week = self._weeks.view(week.week_start + timedelta(days=7))
            free, rolled = free_days(week), True
        monday, sunday = week.week_start, week.week_start + timedelta(days=6)
        run = self._new("plan_week", f"Plan for the week of {_fmt_day(monday)}")
        # words for the week being planned, not for today's week
        if rolled:
            when = "next week"
        elif monday == monday_of(today):
            when = "this week"
        else:
            when = f"the week of {_fmt_day(monday)}"
        if rolled:
            run.notes.append("No working days are left this week, so this plans next week.")
        if not free:
            run.notes.append("No working days in this week to plan.")

        default = self._default_minutes()
        open_statuses = (TaskStatus.PLANNED, TaskStatus.IN_PROGRESS)
        pool: dict[str, tuple[Task, str]] = {}
        for t in self._tasks.find(
            TaskQuery(statuses=open_statuses, scheduled_before=max(monday, today), limit=300)
        ):
            pool[t.id] = (
                t,
                (
                    f"overdue since {_fmt_day(t.scheduled_date)}"
                    if t.scheduled_date < today
                    else f"scheduled for {_fmt_day(t.scheduled_date)}"
                )
                if t.scheduled_date
                else "",
            )
        for t in self._tasks.find(
            TaskQuery(
                statuses=(TaskStatus.BACKLOG,),
                unscheduled_only=True,
                plannable_only=True,
                limit=500,
            )
        ):
            if t.due_date is not None and t.due_date <= sunday:
                pool.setdefault(t.id, (t, f"due {_fmt_day(t.due_date)}"))
        for t in week.sprint_backlog:
            if t.status != TaskStatus.DONE and t.scheduled_date is None:
                pool.setdefault(t.id, (t, "in the current sprint, not scheduled yet"))

        ordered = sorted(
            pool.values(),
            key=lambda tw: (
                tw[0].due_date or date.max,
                tw[0].status != TaskStatus.IN_PROGRESS,
                int(tw[0].priority),
                tw[0].position,
            ),
        )
        candidates = [
            Candidate(
                t.id,
                t.estimate_minutes or default,
                t.due_date if t.due_date and t.due_date >= min(free, default=today) else None,
            )
            for t, _ in ordered
        ]
        placed, unplaced = fit_week(candidates, free)
        by_id = {t.id: (t, why) for t, why in ordered}
        for task_id, day in placed:
            t, why = by_id[task_id]
            minutes = t.estimate_minutes or default
            run.actions.append(
                Action(
                    id=f"a{len(run.actions) + 1}",
                    kind="schedule_task",
                    label=f"Plan “{t.title}” on {_fmt_day(day)}",
                    params={"task_id": t.id, "day": day.isoformat()},
                    detail=f"{why} · {minutes} min · P{int(t.priority)}".lstrip(" ·"),
                )
            )
        if unplaced:
            names = ", ".join(f"“{by_id[i][0].title}”" for i in unplaced[:6])
            run.notes.append(
                f"Not enough free capacity {when} for {len(unplaced)} task(s): {names}"
                + ("…" if len(unplaced) > 6 else "")
                + " — consider moving them to a later week or dropping scope."
            )

        if not week.plan.objectives:
            objectives, source = self._goal_objectives(monday)
            if objectives:
                run.actions.append(
                    Action(
                        id=f"a{len(run.actions) + 1}",
                        kind="set_objectives",
                        label=f"Set the objectives for {when}: " + "; ".join(objectives),
                        params={"week_start": monday.isoformat(), "objectives": objectives},
                        detail=f"from your {source} goals",
                    )
                )
            else:
                run.notes.append(
                    "No weekly objectives set, and no active goals to suggest them from."
                )
        run.summary = (
            f"{len(placed)} task(s) fitted into the free capacity of {when}"
            + (f", {len(unplaced)} did not fit" if unplaced else "")
            + "."
        )
        return run

    def _workday_over(self, today: date) -> bool:
        """True once today's working hours have ended (so today is no longer a day to plan)."""
        if self._workspace is None:
            return False
        settings = self._workspace()
        window = working_window(today, settings)
        return window is not None and self._clock.now().astimezone(settings.tz) >= window[1]

    def _room_today(self, day: Any, today: date) -> int:
        """Capacity still ahead today: the working hours left (minus meetings still to come and the
        buffer), never more than the day's capacity. Time already gone cannot be planned."""
        cap = int(day.capacity_minutes)
        if self._workspace is None:
            return cap
        settings = self._workspace()
        window = working_window(today, settings)
        if window is None:
            return cap
        now = self._clock.now().astimezone(settings.tz)
        start = max(now, window[0])
        if start >= window[1]:
            return 0
        busy = [
            (max(m.start_at, start), min(m.end_at, window[1]))
            for m in day.meetings
            if not (m.cancelled or m.source_cancelled)
            and min(m.end_at, window[1]) > max(m.start_at, start)
        ]
        left = (window[1] - start).total_seconds() / 60 - union_minutes(busy)
        ahead = int(max(0.0, left) * (1 - settings.buffer_percent / 100))
        return min(cap, ahead)

    def _goal_objectives(self, monday: date) -> tuple[list[str], str]:
        with self._uow.read() as uow:
            goals = [g for g in uow.goals.find(monday.year) if g.status == "active"]
        for horizon, label in (("month", "monthly"), ("quarter", "quarterly")):
            period = period_of(horizon, monday)
            picked = [g.title for g in goals if g.horizon == horizon and g.period == period]
            if picked:
                return picked[:3], label
        return [], ""

    # ------------------------------------------------ 2. weekly review prep
    def _week_review(self, params: dict[str, Any]) -> WorkflowRun:
        today = date.fromisoformat(params["today"]) if params.get("today") else self._clock.today()
        previous = False
        if params.get("day"):
            anchor = date.fromisoformat(params["day"])
        else:
            anchor = today
            # the start of a week reviews the week that just ended, until the review day comes round
            review_day = monday_of(today) + timedelta(
                days=self.schedules()["week_review"]["weekday"]
            )
            if today.weekday() <= 1 and today < review_day:
                anchor, previous = today - timedelta(days=7), True
        monday = monday_of(anchor)
        next_monday = monday + timedelta(days=7)
        review = self._weeks.review(anchor)
        plan = self._weeks.view(anchor).plan
        run = self._new("week_review", f"Weekly review for the week of {_fmt_day(monday)}")
        if previous:
            run.notes.append(
                f"This week has only just started, so this reviews last week ({_fmt_day(monday)}). "
                "To review another week, choose it first."
            )

        # only what was planned for a day that has passed is unfinished; later days are not
        unfinished = [
            t
            for t in self._tasks.find(
                TaskQuery(scheduled_from=monday, scheduled_to=monday + timedelta(days=6), limit=500)
            )
            if t.status != TaskStatus.DONE
            and (t.scheduled_date is None or t.scheduled_date < today)
        ]
        for t in unfinished:
            run.actions.append(
                Action(
                    id=f"a{len(run.actions) + 1}",
                    kind="schedule_task",
                    label=f"Move “{t.title}” to {_fmt_day(next_monday)}",
                    params={"task_id": t.id, "day": next_monday.isoformat()},
                    detail=f"unfinished · was planned for {_fmt_day(t.scheduled_date)}"
                    if t.scheduled_date
                    else "unfinished",
                    selected=t.status != TaskStatus.BLOCKED,
                )
            )

        fields: dict[str, str] = {}
        if not plan.review_wins.strip() and review.done_titles:
            fields["review_wins"] = _bullets(review.done_titles[:8])
        model_note = ""
        try:
            draft = self._reviews.draft_week(monday)
            mapping = {
                "review_lessons": "learnings",
                "review_risks": "challenges",
                "review_next_focus": "next_focus",
            }
            for key, section in mapping.items():
                bullets = draft.sections.get(section) or []
                if bullets and not str(getattr(plan, key, "")).strip():
                    fields[key] = _bullets([strip_cites(b) for b in bullets])  # codes go stale
            model_note = (
                f" Lessons, risks and focus drafted by {draft.model}; each cites your records, but "
                "check them yourself."
            )
            if draft.locked:
                run.notes.append(hidden.left_out(draft.locked, "drafted point"))
            if draft.dropped:
                listed = "; ".join(f"“{strip_cites(b)}” ({why})" for b, why in draft.dropped[:4])
                run.notes.append(
                    f"{len(draft.dropped)} drafted point(s) were left out because they cite no "
                    f"valid item: {listed}" + ("…" if len(draft.dropped) > 4 else "")
                )
            if draft.flags:
                run.notes.append(
                    f"{len(draft.flags)} drafted point(s) have a number that was not found in "
                    "the cited item — check them before applying: "
                    + "; ".join(
                        f"“{strip_cites(b)}” ({w})" for b, w in list(draft.flags.items())[:4]
                    )
                )
        except PposError as exc:
            run.notes.append(f"No AI draft ({exc}) — wins come from your finished tasks only.")
        if fields:
            run.actions.append(
                Action(
                    id=f"a{len(run.actions) + 1}",
                    kind="set_week_review",
                    label="Fill in the weekly review: "
                    + ", ".join(k.removeprefix("review_").replace("_", " ") for k in fields),
                    params={"week_start": monday.isoformat(), "fields": fields},
                    detail="added below anything you already wrote." + model_note,
                )
            )
        run.summary = (
            f"{review.done} done, {review.open} open {'last' if previous else 'this'} week; "
            f"{len(unfinished)} unfinished task(s) can move to next week."
        )
        return run

    # ------------------------------------------- 3. promotion evidence pack
    def _evidence_pack(self, params: dict[str, Any]) -> WorkflowRun:
        matrix = self._career.matrix()
        if not matrix.levels:
            raise ValidationError(
                "no level expectations yet — add your level framework in Knowledge or Career"
            )
        wanted = params.get("level")
        if wanted:
            group = next((g for g in matrix.levels if g.level == wanted), None)
            if group is None:
                raise NotFoundError("level", str(wanted))
        else:  # the first level that is not fully covered
            group = next((g for g in matrix.levels if g.covered < g.total), matrix.levels[-1])
        run = self._new("evidence_pack", f"Promotion evidence pack — {group.level}")
        for row in group.rows:
            if row.evidence:
                continue
            e = row.expectation
            suggestions = self._career.suggestions(e.id)
            if suggestions:
                s = suggestions[0]
                why = (
                    f"shares: {', '.join(s.shared)}"
                    if s.shared
                    else f"similar in meaning ({round((s.similarity or 0) * 100)}%)"
                )
                run.actions.append(
                    Action(
                        id=f"a{len(run.actions) + 1}",
                        kind="link_evidence",
                        label=f"Use “{s.fact.statement}” as evidence for “{e.text}”",
                        params={"expectation_id": e.id, "fact_id": s.fact.id},
                        detail=f"from {s.document_title} · {why}",
                    )
                )
            else:
                run.actions.append(
                    Action(
                        id=f"a{len(run.actions) + 1}",
                        kind="gap_task",
                        label=f"Create a task to build evidence for “{e.text}”",
                        params={"expectation_id": e.id},
                        detail="no accepted evidence matches it yet",
                    )
                )
        run.actions.append(
            Action(
                id=f"a{len(run.actions) + 1}",
                kind="evidence_note",
                label=f"Write the {group.level} evidence pack as a note",
                params={"level": group.level},
                detail="built after the links above, from accepted evidence only, with quotes",
            )
        )
        gaps = group.total - group.covered
        run.summary = (
            f"{group.level}: {group.covered} of {group.total} expectations have evidence; "
            f"{gaps} to cover."
        )
        run.notes.append(matrix.disclaimer)
        return run

    def _evidence_text(self, level: str) -> tuple[str, list[tuple[str, str]]]:
        matrix = self._career.matrix()
        group = next((g for g in matrix.levels if g.level == level), None)
        if group is None:
            raise NotFoundError("level", level)
        today = self._clock.today()
        pack = [
            (
                "",
                f"Evidence on file for **{level}**, {today.isoformat()}: "
                f"{group.covered} of {group.total} expectations covered.\n\n"
                f"_{matrix.disclaimer}_",
            )
        ]
        for row in group.rows:
            e = row.expectation
            lines = [f"_Competency: {e.competency}_"] if e.competency else []
            if not row.evidence:
                lines.append("- *No evidence yet.*")
            for ev in row.evidence:
                lines.append(f"- {ev.fact.statement} — *{ev.document_title}*")
                if ev.fact.quote and ev.fact.quote != ev.fact.statement:
                    lines.append(f"  > {ev.fact.quote}")
            pack.append((e.text, "\n".join(lines)))
        return f"Evidence pack — {level} ({today.isoformat()})", pack
