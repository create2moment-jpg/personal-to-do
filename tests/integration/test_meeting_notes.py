"""The meeting page (B-119): one real note for a meeting."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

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
    assert c.meeting_notes.open(mid) == first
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


def test_migration_0045_up_down_up_with_data(settings: Settings, clock: FixedClock) -> None:
    c = build_container(settings, clock)
    mid = _meeting(c)
    note_id = c.meeting_notes.open(mid).note_id
    migrations = mig.discover(DEFAULT_MIGRATIONS_DIR)
    conn = connect(settings.db_path)
    mig.downgrade(conn, migrations, steps=len(migrations) - 44)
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
