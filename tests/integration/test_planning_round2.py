"""Second QA pass on planning and tasks: repeats from the past, week load, capture dates."""

from datetime import date

from ppos.application.ports import TaskQuery
from ppos.bootstrap import Container
from ppos.domain.tasks import TaskStatus

TUE = date(2026, 11, 24)  # the fixed "today"


def _follow(c: Container, title: str, not_id: str) -> object:
    [n] = [t for t in c.tasks.find(TaskQuery(limit=100)) if t.title == title and t.id != not_id]
    return n


def test_completing_an_overdue_repeat_schedules_the_next_one_after_today(
    container: Container,
) -> None:
    c = container
    t = c.tasks.create(
        "Water plants", scheduled_date=date(2026, 11, 18), due_date=date(2026, 11, 19),
        recurrence="FREQ=DAILY",
    )  # fmt: skip
    c.tasks.move(t.id, status=TaskStatus.DONE)
    n = _follow(c, "Water plants", t.id)
    assert n.scheduled_date == date(2026, 11, 25)  # type: ignore[attr-defined]
    assert n.due_date == date(2026, 11, 26)  # type: ignore[attr-defined]  # the due offset is kept


def test_a_weekly_repeat_stays_on_its_weekday_when_late(container: Container) -> None:
    c = container
    t = c.tasks.create("Report", scheduled_date=date(2026, 11, 10), recurrence="FREQ=WEEKLY")
    c.tasks.move(t.id, status=TaskStatus.DONE)
    assert _follow(c, "Report", t.id).scheduled_date == date(2026, 12, 1)  # type: ignore[attr-defined]


def test_repeat_from_completion_counts_from_today(container: Container) -> None:
    c = container
    rule = "FREQ=WEEKLY;INTERVAL=2;FROM=COMPLETION"
    t = c.tasks.create("Haircut", scheduled_date=date(2026, 11, 10), recurrence=rule)
    assert t.recurrence == "FREQ=WEEKLY;INTERVAL=2;FROM=COMPLETION"
    c.tasks.move(t.id, status=TaskStatus.DONE)
    n = _follow(c, "Haircut", t.id)
    assert n.scheduled_date == date(2026, 12, 8)  # type: ignore[attr-defined]  # today + 2 weeks
    assert n.recurrence == "FREQ=WEEKLY;INTERVAL=2;FROM=COMPLETION"  # type: ignore[attr-defined]


def test_week_load_counts_checklist_steps_like_the_day_view(container: Container) -> None:
    c = container
    day = date(2026, 11, 26)
    parent = c.tasks.create("Release checklist", scheduled_date=day)
    for i, minutes in enumerate((30, 45, 15)):
        c.tasks.create(
            f"Step {i}", scheduled_date=day, parent_id=parent.id, estimate_minutes=minutes
        )
    c.tasks.create("Standalone", scheduled_date=day, estimate_minutes=20)
    week = c.weeks.view(day)
    [d] = [x for x in week.days if x.day == day]
    assert d.planned_minutes == c.days.today_view(day).capacity.planned_minutes == 110
    assert [t.title for t in d.tasks if t.parent_id] == []  # the cards stay top-level


def test_dependents_lists_everything_that_would_loop(container: Container) -> None:
    c = container
    a, b, d, other = (c.tasks.create(n) for n in ("A", "B", "D", "Other"))
    c.tasks.add_dependency(a.id, b.id)  # A waits on B
    c.tasks.add_dependency(b.id, d.id)  # B waits on D
    assert c.tasks.dependents_of(d.id) == sorted(
        [a.id, b.id]
    )  # both would loop if made blockers of D
    assert c.tasks.dependents_of(a.id) == []
    assert other.id not in c.tasks.dependents_of(d.id)
