"""The rules of writing a preparation into a note. They were those of "Prepare 1:1", and are kept
for the sheet's "Put into the note": one note, what the owner did with it stays, only news is added,
every earlier text is kept, Undo."""

from __future__ import annotations

from datetime import timedelta

import pytest
from fastapi.testclient import TestClient

from ppos.application.ports import NoteQuery
from ppos.application.preparation import Prepared
from ppos.bootstrap import Container
from ppos.shared.errors import ConflictError
from tests.conftest import NOW


def person(c: Container, name: str = "Ana Lee") -> str:
    c.people.add(name)
    return next(p.id for p in c.meetings.people() if p.name == name)


def ahead(c: Container, days: float, title: str = "1:1", **kw: object) -> str:
    fields: dict[str, object] = {"people": ["Ana Lee"]} | kw
    start = NOW + timedelta(days=days)
    return c.meetings.log_call(
        title=title,
        start_at=start,
        minutes=30,
        rating=None,
        **fields,  # type: ignore[arg-type]
    ).id


def put(c: Container, pid: str, *own: str) -> Prepared:
    """Everything on the person's sheet, as when nothing is left out."""
    sheet = c.preparation.sheet(person_id=pid)
    keys = [x.key for s in sheet.sections for x in s.lines]
    return c.preparation.put(None, pid, keys, list(own))


def points(c: Container, pid: str, text: str) -> None:
    c.people.update(pid, "", text)


def every_line(before: str, after: str) -> bool:
    there = iter(after.split("\n"))
    return all(line in there for line in before.split("\n"))


def test_the_note_has_the_person_their_points_the_tasks_and_the_last_time(
    container: Container,
) -> None:
    c = container
    ahead(c, -2, "Sync", note="Agreed on RRF.")
    ana = c.meetings.people()[0].id
    points(c, ana, "- Promotion packet")
    c.tasks.create("Send Ana Lee the eval numbers")
    body = put(c, ana).note.body
    assert "[[Ana Lee]]" in body and "- Promotion packet" in body
    assert "- Send Ana Lee the eval numbers" in body and "Agreed on RRF." in body


def test_over_the_api_a_person_without_a_meeting_gets_a_note_of_their_own(
    client: TestClient,
) -> None:
    pid = client.post("/api/people-overview", json={"name": "Lee Chen"}).json()["id"]
    body = {"person_id": pid, "lines": ["Roadmap"]}
    assert client.post("/api/prepare/note", json=body).json()["title"].startswith("1:1 Lee Chen")


def test_written_again_it_is_the_same_note_and_every_line_of_the_owners_stays(
    container: Container,
) -> None:
    c = container
    ahead(c, -2, "Chat", note="Went well.")
    ana = c.meetings.people()[0].id
    first = put(c, ana).note
    assert put(c, ana).note.version == first.version  # no news: no new version
    points(c, ana, "- Roadmap")
    second = put(c, ana).note
    assert every_line(first.body, second.body) and "- Roadmap" in second.body
    mine = second.body.replace("## To say", "## **To say**") + "\nmy own words\n"
    c.notes.update(first.id, {"body": mine})
    c.tasks.create("Send Ana Lee the slides")
    points(c, ana, "- Roadmap\n- Budget")
    third = put(c, ana).note
    assert third.id == first.id and every_line(mine, third.body)
    assert third.body.count("- Budget") == 1 and "- Send Ana Lee the slides" in third.body
    assert third.body.count("## ") == mine.count("## ") + 1  # the one part that was not there
    kept = {v.body for v in c.notes.versions(first.id)}
    assert {first.body, second.body, mine, third.body} <= kept
    # typed right after it was written again: still the owner's text, not the app's
    typed = third.body.replace("- Send Ana Lee", "- done: Send Ana Lee") + "more\n"
    c.notes.update(first.id, {"body": typed})
    again = put(c, ana).note
    assert every_line(typed, again.body) and "- done: Send Ana Lee" in again.body
    titles = [n.title for n in c.notes.find(NoteQuery(limit=50)) if n.title.startswith("1:1 ")]
    assert len(titles) == 1


def test_save_a_version_keeps_the_label_of_the_apps_text(container: Container) -> None:
    c = container
    ana = person(c)
    note = put(c, ana, "one").note
    for _ in range(2):  # within the editing window, and after it was closed
        c.notes.update(note.id, {}, force_snapshot=True, reason="saved")
    assert [v.reason for v in c.notes.versions(note.id)].count("prepared") == 1
    again = put(c, ana, "two").note
    assert again.version > note.version and "- one" in again.body and "- two" in again.body


def test_a_note_the_owner_made_or_imported_is_only_added_to(container: Container) -> None:
    c = container
    ana = person(c)
    made = put(c, ana, "one").note
    c.notes.delete(made.id)
    # the same title, with the owner's text from its first moment (also what an import makes)
    mine = made.body + "\nmy own words\n"
    own = c.notes.create(title=made.title, body=mine, kind=made.kind)
    points(c, ana, "- Roadmap")
    after = put(c, ana).note
    assert after.id == own.id and every_line(mine, after.body) and "- Roadmap" in after.body
    assert mine in {v.body for v in c.notes.versions(own.id)}


def test_typing_never_goes_into_a_version_the_app_wrote(container: Container) -> None:
    c = container
    ana = person(c)
    put(c, ana, "start")
    for text in ("- Roadmap", "- Roadmap\n- Budget"):
        points(c, ana, text)
        note = put(c, ana).note  # each time the first save after it, in the same moment
        typed = note.body + f"\nmine {len(text)}\n"
        c.notes.update(note.id, {"body": typed})
        versions = {v.body: v.reason for v in c.notes.versions(note.id)}
        assert note.body in versions and versions[typed] == "autosave"
    points(c, ana, "- Roadmap\n- Budget\n- May")
    body = put(c, ana).note.body
    assert "mine 9" in body and "mine 18" in body and "- May" in body


def test_a_line_typed_while_the_note_was_locked_stays(container: Container) -> None:
    c = container
    ana = person(c)
    note = put(c, ana, "start").note
    c.locks.setup("correct horse battery")
    c.notes.lock(note.id)
    c.notes.update(note.id, {"body": note.body + "\nmine\n"})
    c.notes.remove_lock(note.id)
    assert {note.body, note.body + "\nmine\n"} <= {v.body for v in c.notes.versions(note.id)}
    points(c, ana, "- Roadmap")
    after = put(c, ana).note
    assert after.id == note.id and "\nmine\n" in after.body and "- Roadmap" in after.body


def test_it_goes_to_the_meetings_own_page_and_stays_there(container: Container) -> None:
    c = container
    mid = ahead(c, 1, "Catch up")
    nid = c.meeting_notes.open(mid).note_id
    c.notes.update(nid, {"body": c.notes.get(nid).body + "\nmy own line\n"})
    ana = c.meetings.people()[0].id
    points(c, ana, "- ask about the plan")
    made = put(c, ana).note
    assert made.id == nid
    assert "my own line" in made.body and "ask about the plan" in made.body
    assert put(c, ana).note.body == made.body


def test_it_takes_the_next_one_that_is_still_to_come(container: Container) -> None:
    c = container
    ahead(c, -0.1, "Over")
    skipped = ahead(c, 1, "Skipped")
    c.meetings.update(skipped, {"status": "skipped"})
    ahead(c, 1, "Group", people=["Ana Lee", "Sam"])
    coming = ahead(c, 2, "Coming", note="box words")
    later_note = c.meeting_notes.open(ahead(c, 9, "Later")).note_id
    ana = next(p.id for p in c.meetings.people() if p.name == "Ana Lee")
    points(c, ana, "- ask about the plan")
    made = put(c, ana)
    assert not made.added
    assert c.meeting_notes.noted()[coming] == made.note.id != later_note
    assert len(c.meeting_notes.noted()) == 2
    body = made.note.body
    assert body.index("box words") < body.index("## To say") < body.index("## Notes")
    again = put(c, ana)  # nothing new, nothing doubled
    assert (again.note.id, again.note.body, again.added) == (made.note.id, body, False)


def test_what_was_added_can_be_taken_back(container: Container) -> None:
    c = container
    mid = ahead(c, 1)
    nid = c.meeting_notes.open(mid).note_id
    before = c.notes.get(nid).body + "\nmine\n"
    c.notes.update(nid, {"body": before})
    ana = c.meetings.people()[0].id
    points(c, ana, "- ask about the plan")
    assert c.preparation.sheet(person_id=ana).note.id == nid
    out = put(c, ana)
    assert out.added and out.undo
    c.preparation.undo(nid, out.note.rev, out.undo)
    assert c.notes.get(nid).body == before
    with pytest.raises(ConflictError):
        c.preparation.undo(nid, out.note.rev, out.undo)
