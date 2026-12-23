"""The meeting page (B-119): one real note for a meeting."""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from ppos.application.ports import NoteQuery
from ppos.bootstrap import Container, build_container
from ppos.domain.meetings import MeetingKind
from ppos.domain.notes import NoteKind
from ppos.infrastructure import migrations as mig
from ppos.infrastructure.config import DEFAULT_MIGRATIONS_DIR, Settings
from ppos.infrastructure.db import connect
from ppos.shared.clock import FixedClock


def _meeting(c: Container, title: str = "Design review", days: int = 0, **kw: object) -> str:
    start = datetime(2026, 11, 24, 9, 0, tzinfo=timezone.utc) + timedelta(days=days)
    fields: dict = {"people": [], "note": "", "kind": MeetingKind.MEETING, "topic": None}
    fields.update(kw)
    return c.meetings.log_call(title=title, start_at=start, minutes=30, rating=None, **fields).id


def test_made_once_and_opened_after(container: Container) -> None:
    c = container
    mid = _meeting(c, note="agreed to try it\nsecond line")
    first = c.meeting_notes.open(mid)
    note = c.notes.get(first.note_id)
    assert note.title == "Design review, 2026-11-24"
    assert note.kind == NoteKind.MEETING
    assert note.body.startswith("agreed to try it\nsecond line\n\n## Notes")
    assert "## Decisions" in note.body and "## Open points" in note.body
    c.notes.update(note.id, {"body": "mine", "title": "Renamed"})
    assert c.meeting_notes.open(mid).note_id == first.note_id
    assert c.notes.get(note.id).body == "mine"
    assert c.meetings.get(mid)[0].note == "agreed to try it\nsecond line"  # it stays there too
    assert c.meeting_notes.noted() == {mid: note.id}


def test_two_windows_make_one_note(container: Container) -> None:
    from concurrent.futures import ThreadPoolExecutor

    c = container
    mid = _meeting(c)
    with ThreadPoolExecutor(8) as pool:
        ids = set(pool.map(lambda _: c.meeting_notes.open(mid).note_id, range(16)))
    assert len(ids) == 1
    titles = [n.title for n in c.notes.find(NoteQuery())]
    assert titles.count("Design review, 2026-11-24") == 1


def test_a_deleted_note_asks_and_comes_back_or_is_made_new(container: Container) -> None:
    c = container
    mid = _meeting(c)
    note_id = c.meeting_notes.open(mid).note_id
    c.notes.update(note_id, {"body": "written by me"})
    c.notes.delete(note_id)
    assert c.meeting_notes.noted() == {}
    asked = c.meeting_notes.open(mid)
    assert asked.deleted and asked.note_id == note_id
    back = c.meeting_notes.open(mid, "restore")
    assert not back.deleted and c.notes.get(note_id).body == "written by me"
    c.notes.delete(note_id)
    new = c.meeting_notes.open(mid, "new")
    assert new.note_id != note_id and not new.deleted
    c.notes.restore_deleted(note_id)  # the old one is still the owner's
    assert c.meeting_notes.open(mid).note_id == new.note_id


def test_the_series_template_and_the_meetings_folder(container: Container) -> None:
    c = container
    folder = c.note_homes.add_area("Meetings")
    from ppos.domain.meetings import Recurrence

    s = c.meetings.schedule(
        "Standup", c.clock.today(), "09:00", 15, recurrence=Recurrence("daily", 1, [])
    )
    ids = [m.id for m in c.meetings.between(c.clock.today(), c.clock.today())[0]]
    tpl = c.notes.create(
        title="Standup shape", body="## Yesterday\n{{date}}\n", kind=NoteKind.TEMPLATE
    )
    c.meeting_notes.set_template(s.series_key, tpl.id)
    note = c.notes.get(c.meeting_notes.open(ids[0]).note_id)
    assert note.body == f"## Yesterday\n{c.clock.today().isoformat()}\n"
    assert (note.home, note.area_id) == ("area", folder.id)
    c.notes.delete(tpl.id)  # a template that is gone: the short built-in one
    later = c.meetings.between(c.clock.today() + timedelta(1), c.clock.today() + timedelta(1))[0]
    assert "## Decisions" in c.notes.get(c.meeting_notes.open(later[0].id).note_id).body


def test_open_from_last_time(container: Container) -> None:
    c = container
    old = _meeting(c, "Catch up", days=-7, people=["Priya"])
    older_group = _meeting(c, "All hands", days=-6, people=["Priya", "Sam"])
    now = _meeting(c, "Chat", days=0, people=["Priya"])
    future = _meeting(c, "Later", days=7, people=["Priya"])
    for mid, text in ((old, "old line"), (older_group, "group line"), (future, "future line")):
        nid = c.meeting_notes.open(mid).note_id
        c.notes.update(nid, {"body": f"- [ ] {text}\n- [x] finished\n"})
    nid = c.meeting_notes.open(now).note_id
    page = c.meeting_notes.page(nid)
    assert page is not None and page.people == ["Priya"]
    assert [p.text for n in page.last_time.notes for p in n.points] == ["old line"]
    plain = c.notes.create(title="not a meeting")
    assert c.meeting_notes.page(plain.id) is None


def test_nothing_from_or_for_a_locked_note(container: Container) -> None:
    c = container
    a = _meeting(c, "One", days=-1, people=["Priya"])
    b = _meeting(c, "Two", people=["Priya"])
    first = c.meeting_notes.open(a).note_id
    c.notes.update(first, {"body": "- [ ] secret line\n"})
    second = c.meeting_notes.open(b).note_id
    c.locks.setup("correct horse battery")
    c.notes.lock(first)
    assert c.meeting_notes.page(second).last_time.notes == []  # type: ignore[union-attr]
    assert c.meeting_notes.open(a).note_id == first  # still the meeting's note


def test_a_meeting_with_a_note_is_never_removed_with_its_series(container: Container) -> None:
    c = container
    from ppos.domain.meetings import Recurrence

    s = c.meetings.schedule(
        "Weekly", c.clock.today() + timedelta(1), "10:00", 30, recurrence=Recurrence("daily", 1, [])
    )
    day = c.clock.today() + timedelta(3)
    mid = c.meetings.between(day, day)[0][0].id
    nid = c.meeting_notes.open(mid).note_id
    c.meetings.end_series(s.series_key)
    assert [m.id for m in c.meetings.between(day, day)[0]] == [mid]
    assert c.meeting_notes.noted() == {mid: nid}


def test_prepare_adds_to_the_page(container: Container) -> None:
    c = container
    mid = _meeting(c, "Catch up", days=1, people=["Priya"])
    nid = c.meeting_notes.open(mid).note_id
    c.notes.update(nid, {"body": c.notes.get(nid).body + "\nmy own line\n"})
    person = next(p for p in c.people.all() if p.person.name == "Priya")
    c.people.update(person.person.id, None, "- ask about the plan")
    made = c.people.prep_note(person.person.id)
    assert made.id == nid
    assert "my own line" in made.body and "ask about the plan" in made.body
    assert c.people.prep_note(person.person.id).body == made.body


def test_migration_0046_up_down_up_with_data(settings: Settings, clock: FixedClock) -> None:
    c = build_container(settings, clock)
    mid = _meeting(c)
    note_id = c.meeting_notes.open(mid).note_id
    migrations = mig.discover(DEFAULT_MIGRATIONS_DIR)
    conn = connect(settings.db_path)
    mig.downgrade(conn, migrations, steps=len(migrations) - 45)
    assert conn.execute("SELECT count(*) FROM notes WHERE id = ?", (note_id,)).fetchone()[0] == 1
    mig.upgrade(conn, migrations)
    conn.close()
    again = build_container(settings, clock)
    assert again.notes.get(note_id).title == "Design review, 2026-11-24"
    assert again.meeting_notes.noted() == {}  # only which meeting it belongs to is forgotten
    assert again.meeting_notes.open(mid).note_id != note_id


@pytest.mark.parametrize("bad", ["later", ""])
def test_only_restore_or_new(container: Container, bad: str) -> None:
    from ppos.shared.errors import ValidationError

    with pytest.raises(ValidationError):
        container.meeting_notes.open(_meeting(container), bad)


def _person(c: Container, name: str = "Priya") -> str:
    return next(p for p in c.people.all() if p.person.name == name).person.id


def _ahead(c: Container, days: float, title: str = "Catch up", **kw: object) -> str:
    start = c.clock.now() + timedelta(days=days)
    fields: dict = {"people": ["Priya"], "note": "", "kind": MeetingKind.MEETING, "topic": None}
    fields.update(kw)
    return c.meetings.log_call(title=title, start_at=start, minutes=30, rating=None, **fields).id


def test_prepare_takes_the_next_one_that_is_still_to_come(container: Container) -> None:
    c = container
    over = _ahead(c, -0.1, "Over")
    skipped = _ahead(c, 1, "Skipped")
    c.meetings.update(skipped, {"status": "skipped"})
    group = _ahead(c, 1, "Group", people=["Priya", "Sam"])
    coming = _ahead(c, 2, "Coming", note="box words")
    later = _ahead(c, 9, "Later")
    later_note = c.meeting_notes.open(later).note_id
    pid = _person(c)
    c.people.update(pid, None, "- ask about the plan")
    made = c.people.prepare(pid)
    assert not made.added
    assert c.meeting_notes.noted() == {later: later_note, coming: made.note.id}
    body = made.note.body
    assert body.index("box words") < body.index("## Talking points") < body.index("## Notes")
    assert over and group
    # a second press: nothing new, nothing doubled
    again = c.people.prepare(pid)
    assert (again.note.id, again.note.body, again.added) == (made.note.id, body, False)


def test_what_prepare_added_can_be_taken_back(container: Container) -> None:
    from ppos.shared.errors import ConflictError

    c = container
    mid = _ahead(c, 1)
    nid = c.meeting_notes.open(mid).note_id
    before = c.notes.get(nid).body + "\nmine\n"
    c.notes.update(nid, {"body": before})
    pid = _person(c)
    c.people.update(pid, None, "- ask about the plan")
    assert c.people.prep_target(pid) == nid
    out = c.people.prepare(pid)
    assert out.added and out.undo
    c.people.undo_prep(nid, out.note.rev, out.undo)
    assert c.notes.get(nid).body == before
    with pytest.raises(ConflictError):
        c.people.undo_prep(nid, out.note.rev, out.undo)


@pytest.mark.parametrize(
    ("box", "end"), [("```\ncode", "```"), ("<!-- later", "-->"), ("~~~~\nx", "~~~~")]
)
def test_the_box_never_swallows_the_template(container: Container, box: str, end: str) -> None:
    c = container
    note = c.notes.get(c.meeting_notes.open(_meeting(c, note=box)).note_id)
    assert note.body.startswith(f"{box}\n{end}\n\n## Notes")


def test_the_box_of_a_locked_note_is_moved_in_only_when_asked(container: Container) -> None:
    c = container
    mid = _meeting(c, note="salary talk")
    nid = c.meeting_notes.open(mid).note_id
    c.notes.update(nid, {"body": "changed, without the words"})
    c.locks.setup("correct horse battery")
    c.notes.lock(nid)
    page = c.meeting_notes.page(nid)
    assert page is not None and page.box_unlocked
    assert c.meetings.get(mid)[0].note == "salary talk"
    c.meeting_notes.take_box(nid)
    assert c.meetings.get(mid)[0].note == ""
    assert c.notes.get(nid).body == "salary talk\n\nchanged, without the words"
    assert not c.meeting_notes.page(nid).box_unlocked  # type: ignore[union-attr]


def _ics(*events: tuple[str, str, str]) -> str:
    """(uid, start as YYYYMMDDTHHMMSSZ, extra line) per event."""
    body = "".join(
        f"BEGIN:VEVENT\nUID:{uid}\nSUMMARY:Sync {uid}\nDTSTART:{start}\n"
        f"DTEND:{start[:9]}235900Z\n{extra}END:VEVENT\n"
        for uid, start, extra in events
    )
    return f"BEGIN:VCALENDAR\nVERSION:2.0\n{body}END:VCALENDAR\n"


def _imported(c: Container, day: date) -> list[str]:
    return [m.id for m in c.meetings.between(day, day)[0]]


@pytest.mark.parametrize("remove", [False, True])
def test_a_moved_series_takes_its_note_along(container: Container, remove: bool) -> None:
    c = container
    today = c.clock.today()
    first, moved = today + timedelta(2), today + timedelta(3)
    weekly = "RRULE:FREQ=WEEKLY;COUNT=3\n"
    c.meetings.import_ics("w.ics", _ics(("s1", f"{first:%Y%m%d}T100000Z", weekly)))
    old = _imported(c, first)[0]
    nid = c.meeting_notes.open(old).note_id
    c.meetings.import_ics(
        "w.ics", _ics(("s1", f"{moved:%Y%m%d}T100000Z", weekly)), remove_missing=remove
    )
    assert c.meeting_notes.noted() == {_imported(c, moved)[0]: nid}


def test_a_single_meeting_made_repeating_keeps_its_note(container: Container) -> None:
    c = container
    day = c.clock.today() + timedelta(2)
    c.meetings.import_ics("w.ics", _ics(("e1", f"{day:%Y%m%d}T100000Z", "")))
    nid = c.meeting_notes.open(_imported(c, day)[0]).note_id
    old = _imported(c, day)[0]
    c.meetings.import_ics(
        "w.ics", _ics(("e1", f"{day:%Y%m%d}T100000Z", "RRULE:FREQ=WEEKLY;COUNT=3\n"))
    )
    new = next(i for i in _imported(c, day) if i != old) if len(_imported(c, day)) > 1 else old
    assert c.meeting_notes.noted() == {new: nid}


def test_a_cancelled_one_whose_note_is_purged_lets_go(container: Container) -> None:
    c = container
    day = c.clock.today() + timedelta(2)
    c.meetings.import_ics("w.ics", _ics(("e1", f"{day:%Y%m%d}T100000Z", "")))
    old = _imported(c, day)[0]
    nid = c.meeting_notes.open(old).note_id
    moved = _ics(("x", f"{day + timedelta(20):%Y%m%d}T100000Z", ""))
    c.meetings.import_ics("w.ics", moved, remove_missing=True)
    assert c.meeting_notes.offers() == {}
    c.notes.delete(nid)
    c.notes.purge_deleted(nid)
    assert old in _imported(c, day)
    c.meetings.import_ics("w.ics", moved, remove_missing=True)
    assert old not in _imported(c, day)


def test_a_kept_meeting_of_a_changed_series_says_so(container: Container) -> None:
    from ppos.domain.meetings import Recurrence
    from ppos_api.serializers import MeetingSerializer

    c = container
    today = c.clock.today()
    s = c.meetings.schedule(
        "Sync", today + timedelta(1), "10:00", 30, recurrence=Recurrence("weekly")
    )
    mine = c.meetings.between(today, today + timedelta(9))[0][0]
    c.meetings.update(mine.id, {"note": "prepared"})
    c.meetings.edit_series(
        s.series_key, {"recurrence": Recurrence("weekly", weekdays=((today.weekday() + 3) % 7,))}
    )
    found, series = c.meetings.between(today, today + timedelta(20))
    out = MeetingSerializer(c)
    assert [out(m, series).off_pattern for m in found if m.id == mine.id] == [True]
    assert not any(out(m, series).off_pattern for m in found if m.id != mine.id)


def test_a_dropped_day_never_gives_its_note_to_one_that_was_there(container: Container) -> None:
    c = container
    day = c.clock.today() + timedelta(2)
    head = f"{day:%Y%m%d}T100000Z"
    c.meetings.import_ics("w.ics", _ics(("d1", head, "RRULE:FREQ=DAILY;COUNT=2\n")))
    first = _imported(c, day)[0]
    nid = c.meeting_notes.open(first).note_id
    c.meetings.import_ics("w.ics", _ics(("d1", head, f"RRULE:FREQ=DAILY;COUNT=2\nEXDATE:{head}\n")))
    assert c.meeting_notes.noted() == {first: nid}


def _monday(c: Container, weeks: int = 1) -> date:
    today = c.clock.today()
    return today + timedelta(days=7 * weeks - today.weekday())


def _series(uid: str, days: list[date]) -> str:
    """A repeating entry with exactly these dates."""
    span = [days[0] + timedelta(i) for i in range((days[-1] - days[0]).days + 1)]
    rule = f"RRULE:FREQ=DAILY;UNTIL={days[-1]:%Y%m%d}T100000Z\n"
    skip = ",".join(f"{d:%Y%m%d}T100000Z" for d in span if d not in days)
    return _ics((uid, f"{days[0]:%Y%m%d}T100000Z", rule + (f"EXDATE:{skip}\n" if skip else "")))


def _notes_by_day(c: Container, days: list[date]) -> dict[date, str]:
    noted = c.meeting_notes.noted()
    return {d: noted[i] for d in days for i in _imported(c, d) if i in noted}


@pytest.mark.parametrize("shift", [4, 5, 6])
def test_a_series_moved_late_in_the_week_keeps_each_week(container: Container, shift: int) -> None:
    c = container
    old = [_monday(c) + timedelta(7 * i) for i in range(4)]
    c.meetings.import_ics("w.ics", _series("s", old))
    made = {d: c.meeting_notes.open(_imported(c, d)[0]).note_id for d in old}
    # the calendar now starts the Friday before, too
    new = [d + timedelta(shift) for d in old]
    c.meetings.import_ics("w.ics", _series("s", [old[0] + timedelta(shift - 7), *new]), True)
    assert _notes_by_day(c, new) == {d + timedelta(shift): made[d] for d in old}


def test_a_daily_series_that_loses_the_day_and_grows_moves_nothing(container: Container) -> None:
    c = container
    days = [_monday(c) + timedelta(i) for i in range(3)]
    c.meetings.import_ics("w.ics", _series("d", days))
    first = _imported(c, days[0])[0]
    nid = c.meeting_notes.open(first).note_id
    longer = [*days[1:], days[-1] + timedelta(1)]
    c.meetings.import_ics("w.ics", _series("d", longer), True)
    assert c.meeting_notes.noted() == {first: nid}
    # it may be offered: one day of that week was cancelled and one made by the same import
    made = _imported(c, longer[-1])[0]
    assert list(c.meeting_notes.offers()) == [made]


@pytest.mark.parametrize("seed", range(40))
def test_random_series_changes_never_misplace_a_note(container: Container, seed: int) -> None:
    import random

    c = container
    rng = random.Random(seed)
    weekdays = sorted(rng.sample(range(5), rng.choice([1, 1, 2])))
    weeks = 5

    def dates(days: list[int], first: int = 0) -> list[date]:
        return [_monday(c) + timedelta(7 * w + d) for w in range(first, weeks) for d in days]

    def place(d: date, all_: list[date]) -> tuple[tuple[int, int], int]:
        week = d.isocalendar()[:2]
        return week, sorted(x for x in all_ if x.isocalendar()[:2] == week).index(d)

    now = dates(weekdays)
    c.meetings.import_ics("w.ics", _series("r", now))
    at: dict[str, tuple[str, tuple[tuple[int, int], int]]] = {}  # note -> meeting, its place
    for d in rng.sample(now, rng.randint(1, len(now))):
        mid = _imported(c, d)[0]
        at[c.meeting_notes.open(mid).note_id] = (mid, place(d, now))
    for _ in range(3):
        what = rng.choice(["shift", "drop", "longer", "back", "twice"])
        nxt = list(now)
        if what == "shift":
            shift = rng.choice([-2, -1, 1, 2, 3, 4, 5])
            nxt = [d + timedelta(shift) for d in now if d + timedelta(shift) >= _monday(c)]
        elif what == "drop" and len(nxt) > 1:
            nxt.remove(rng.choice(nxt))
        elif what == "longer":
            nxt.append(max(nxt) + timedelta(rng.choice([1, 7])))
        elif what == "back":
            nxt = dates(weekdays)
        else:
            nxt = dates(sorted(rng.sample(range(7), 2)))
        now = sorted(set(nxt))
        c.meetings.import_ics("w.ics", _series("r", now), rng.random() < 0.5)
        noted = {v: k for k, v in c.meeting_notes.noted().items()}
        assert set(noted) == set(at), "a note lost its meeting"
        for note, (mid, spot) in list(at.items()):
            if noted[note] == mid:
                continue
            m = c.meetings.get(noted[note])[0]
            day = m.start_at.date()
            assert place(day, now) == spot, f"{what}: moved to another meeting"
            at[note] = (noted[note], spot)


def _words_left(c: Container, word: str) -> list[str]:
    from pathlib import Path

    with c.uow.read() as uow:
        path = Path(uow.conn.execute("PRAGMA database_list").fetchone()[2])  # type: ignore[attr-defined]
    return [f.name for f in path.parent.glob(f"{path.name}*") if word.encode() in f.read_bytes()]


def _locked_with_box(c: Container, box: str, body: str, *before: str) -> tuple[str, str]:
    mid = _meeting(c)
    for text in (*before, box):
        c.meetings.update(mid, {"note": text})
    nid = c.meeting_notes.open(mid).note_id
    c.notes.update(nid, {"body": body})
    c.locks.setup("correct horse battery")
    c.notes.lock(nid)
    return mid, nid


@pytest.mark.parametrize(
    ("box", "body"),
    [("ok", "a book"), ("- [ ] call", "- [ ] call Priya later"), ("a\nb", "a\n\nb")],
)
def test_the_box_is_added_unless_it_stands_there_as_lines(
    container: Container, box: str, body: str
) -> None:
    c = container
    _mid, nid = _locked_with_box(c, box, body)
    c.meeting_notes.take_box(nid)
    assert c.notes.get(nid).body == f"{box}\n\n{body}"


def test_moving_the_box_leaves_no_words_behind_and_loses_none(
    container: Container, monkeypatch: pytest.MonkeyPatch
) -> None:
    c = container
    mid, nid = _locked_with_box(
        c, "quokkawage is final", "other text\n", "wombatbonus first", "okapiraise next"
    )
    words = ("quokkawage", "wombatbonus", "okapiraise")
    # locking took the earlier texts out of the history; the box itself is not locked
    assert [w for w in words if _words_left(c, w)] == ["quokkawage"]
    # a failure in the middle: everything stays as it was
    from ppos.infrastructure.sqlite_repos import SqliteAuditLog

    def broken(self: object, meeting_id: str) -> None:
        raise RuntimeError("disk")

    with monkeypatch.context() as patch:
        patch.setattr(SqliteAuditLog, "forget_meeting_texts", broken)
        with pytest.raises(RuntimeError):
            c.meeting_notes.take_box(nid)
    assert c.meetings.get(mid)[0].note == "quokkawage is final"
    assert c.notes.get(nid).body == "other text\n"
    c.meeting_notes.take_box(nid)
    assert [w for w in words if _words_left(c, w)] == []
    assert c.notes.get(nid).body == "quokkawage is final\n\nother text\n"
    history = "\n".join(v.body for v in c.notes.versions(nid))
    assert "wombatbonus first" in history and "okapiraise next" in history


def _twice(c: Container) -> tuple[list[date], list[date]]:
    """A Monday and Thursday series, and the Tuesday and Friday it moves to."""
    monday = _monday(c)
    return (
        [monday, monday + timedelta(3)],
        [monday + timedelta(1), monday + timedelta(4)],
    )


def test_offers_only_between_what_one_import_cancelled_and_made(container: Container) -> None:
    c = container
    old, new = _twice(c)
    c.meetings.import_ics("w.ics", _series("s", old))
    mid = _imported(c, old[1])[0]
    nid = c.meeting_notes.open(mid).note_id
    c.meetings.import_ics("w.ics", _series("s", [old[0]]), True)  # Thursday out
    assert c.meeting_notes.offers() == {}  # Monday was there all along
    c.meetings.import_ics("w.ics", _series("s", new), True)
    assert c.meeting_notes.offers() == {}  # Thursday was cancelled by an earlier import
    c.meetings.import_ics("w.ics", _series("s", old), True)
    later = [old[0] + timedelta(2), old[0] + timedelta(5)]
    c.meetings.import_ics("w.ics", _series("s", later), True)  # both moved at once
    friday = _imported(c, later[1])[0]
    assert {k: v.meeting_id for k, v in c.meeting_notes.offers().items()} == {friday: mid}
    c.meeting_notes.use(friday, mid)
    assert c.meeting_notes.noted() == {friday: nid}


def test_an_own_note_in_the_trash_is_not_replaced_by_an_offer(container: Container) -> None:
    c = container
    old, new = _twice(c)
    c.meetings.import_ics("w.ics", _series("s", old))
    c.meeting_notes.open(_imported(c, old[1])[0])
    c.meetings.import_ics("w.ics", _series("s", new), True)
    friday = _imported(c, new[1])[0]
    assert friday in c.meeting_notes.offers()
    own = c.meeting_notes.open(friday).note_id
    c.notes.delete(own)
    assert friday not in c.meeting_notes.offers()
    assert c.meeting_notes.open(friday).deleted


@pytest.mark.parametrize("seed", range(30))
def test_random_offers_only_within_one_import(container: Container, seed: int) -> None:
    import random

    c = container
    rng = random.Random(seed)
    monday = _monday(c)

    def pick() -> list[date]:
        days = rng.sample(range(7), rng.choice([1, 2, 2, 3]))
        out = sorted(monday + timedelta(7 * w + d) for w in range(3) for d in days)
        return [d for d in out if rng.random() < 0.85] or out[:1]

    def all_meetings() -> dict[str, tuple[date, bool]]:
        with c.uow.read() as uow:
            gone = uow.meetings.cancelled_ids()
            every = uow.meetings.same_event("r")
        return {m.id: (m.start_at.date(), m.id in gone) for m in every}

    c.meetings.import_ics("w.ics", _series("r", pick()))
    allowed: set[tuple[str, str]] = set()  # (new, old)
    for _ in range(5):
        before = all_meetings()
        for mid, (_day, cancelled) in before.items():
            if not cancelled and rng.random() < 0.6 and mid not in c.meeting_notes.noted():
                c.meeting_notes.open(mid)
        c.meetings.import_ics("w.ics", _series("r", pick()), rng.random() < 0.8)
        after = all_meetings()
        cancelled_now = [
            i for i, (_d, x) in after.items() if x and i in before and not before[i][1]
        ]
        made = [i for i, (_d, x) in after.items() if i not in before and not x]
        weeks: dict[tuple[int, int], tuple[list, list]] = {}
        for side, ids in enumerate((cancelled_now, made)):
            for i in sorted(ids, key=lambda i: after[i][0]):
                weeks.setdefault(after[i][0].isocalendar()[:2], ([], []))[side].append(i)
        for olds, news in weeks.values():
            if len(olds) == len(news):
                allowed |= set(zip(news, olds, strict=True))
        offered = {(new, old.meeting_id) for new, old in c.meeting_notes.offers().items()}
        assert offered <= allowed, offered - allowed


def test_the_box_in_edit_meeting_never_overwrites_a_newer_one(client: TestClient) -> None:
    made = client.post(
        "/api/meetings",
        json={"title": "T", "start_at": "2026-11-24T09:00:00Z", "minutes": 30, "note": "first"},
    ).json()
    url = f"/api/meetings/{made['id']}"
    assert (
        client.patch(url, json={"note": "other window", "base": {"note": "first"}}).status_code
        == 200
    )
    r = client.patch(url, json={"note": "mine", "base": {"note": "first"}})
    assert r.status_code == 409 and client.get(url).json()["note"] == "other window"
    assert client.patch(url, json={"rating": 4}).status_code == 200  # the box is not sent


def test_locking_the_note_takes_the_old_box_texts_along(container: Container) -> None:
    c = container
    mid = _meeting(c)
    c.meetings.update(mid, {"note": "pangolin raise"})
    c.meetings.update(mid, {"note": ""})  # deleted by hand: only the history has it
    nid = c.meeting_notes.open(mid).note_id
    body = c.notes.get(nid).body
    assert _words_left(c, "pangolin")
    c.locks.setup("correct horse battery")
    c.notes.lock(nid)
    assert not _words_left(c, "pangolin")
    assert c.notes.get(nid).body == body
    assert any("pangolin raise" in v.body for v in c.notes.versions(nid))
