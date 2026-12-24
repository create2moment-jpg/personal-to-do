"""The preparation sheet (B-180, step 2): every line with its source, nothing of a locked item,
and the chosen lines written into the note without a line lost or doubled."""

from __future__ import annotations

from datetime import date, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient

from ppos.application.preparation import Sheet
from ppos.bootstrap import Container
from ppos.domain.tasks import TaskStatus
from ppos.shared.errors import ConflictError, LockedError, NotFoundError, ValidationError
from tests.conftest import NOW

PASSWORD = "correct horse battery"


def meet(
    c: Container, days: float, title: str = "1:1", people: Any = ("Ana Lee",), **kw: Any
) -> str:
    start = NOW + timedelta(days=days)
    return c.meetings.log_call(title, start, 30, people=list(people), rating=None, **kw).id


def pid(c: Container, name: str = "Ana Lee") -> str:
    return next(p.id for p in c.meetings.people() if p.name == name)


def lines(sheet: Sheet, section: str | None = None) -> list[str]:
    return [x.text for s in sheet.sections if section in (None, s.key) for x in s.lines]


def keys(sheet: Sheet) -> list[str]:
    return [x.key for s in sheet.sections for x in s.lines]


def all_of_it(c: Container) -> tuple[str, str, str]:
    """A 1:1 that has something of every sort: last time, a next one, a person, a person's id."""
    last = meet(c, -7, note="box words")
    note = c.meeting_notes.open(last).note_id
    body = c.notes.get(note).body.replace("## Decisions\n", "## Decisions\n\n- ship on Friday\n")
    c.notes.update(
        note, {"body": body.replace("## Open points\n", "## Open points\n\n- [ ] budget\n")}
    )
    coming = meet(c, 2)
    ana = pid(c)
    c.people.update(ana, None, "- ask about the plan")
    handed = c.tasks.create("Draft the plan", with_person_id=ana)
    c.tasks.create("Send Ana Lee the slides")
    done = c.tasks.create("Old thing", with_person_id=ana)
    c.tasks.move(done.id, status=TaskStatus.DONE)
    c.notes.create(title="Minutes", body="- [ ] [[Ana Lee]] books the room\n")
    assert handed and coming
    return last, coming, ana


def opens(c: Container, kind: str, ident: str) -> bool:
    with c.people._uow.read() as uow:
        found = {
            "task": uow.tasks.get,
            "note": uow.notes.get,
            "meeting": uow.meetings.get,
            "person": uow.people.get,
            "project": uow.projects.get,
            "board": uow.boards.get,
        }[kind](ident)
    return found is not None


def test_a_one_to_one_has_its_parts_and_every_line_opens_its_source(container: Container) -> None:
    c = container
    last, coming, ana = all_of_it(c)
    sheet = c.preparation.sheet(person_id=ana)
    assert (sheet.kind, sheet.meeting and sheet.meeting.id) == ("one", coming)
    assert [s.key for s in sheet.sections] == ["last", "open", "since", "say"]
    assert lines(sheet, "last")[0] == "1:1" and sheet.last_day == date(2026, 11, 17)
    assert {"box words", "ship on Friday", "budget"} <= set(lines(sheet, "last"))
    assert lines(sheet, "open") == [
        "Draft the plan",
        "Send Ana Lee the slides",
        "Ana Lee books the room",
    ]
    assert lines(sheet, "since") == ["Old thing"]
    assert lines(sheet, "say") == ["ask about the plan"]
    for s in sheet.sections:
        for line in s.lines:
            assert line.id and opens(c, line.kind, line.id), line
    assert len(keys(sheet)) == len(set(keys(sheet)))
    assert c.preparation.sheet(meeting_id=coming).sections == sheet.sections and last


def test_a_first_meeting_ever_and_a_meeting_without_people(container: Container) -> None:
    c = container
    first = meet(c, 1)
    sheet = c.preparation.sheet(meeting_id=first)
    assert sheet.last_day is None and lines(sheet) == []
    assert sheet.sections[2].title == "In the last two weeks"
    nobody = meet(c, 2, "Focus", people=())
    empty = c.preparation.sheet(meeting_id=nobody)
    assert (empty.people, lines(empty), empty.kind) == ([], [], "one")
    with pytest.raises(ValidationError):
        c.preparation.put(nobody, None, [], [])
    written = c.preparation.put(nobody, None, [], ["  one   thing "])
    assert "## To say\n- one thing" in written.note.body
    with pytest.raises(ValidationError):
        c.preparation.sheet()


def test_two_people_with_the_same_first_name_and_a_person_renamed_and_deleted(
    container: Container,
) -> None:
    c = container
    c.people.add("Sam Miller")
    c.people.add("Sam Lee")
    a, b = pid(c, "Sam Miller"), pid(c, "Sam Lee")
    c.tasks.create("Call Sam Lee")
    c.tasks.create("Report", with_person_id=a)
    assert lines(c.preparation.sheet(person_id=a), "open") == ["Report"]
    assert lines(c.preparation.sheet(person_id=b), "open") == ["Call Sam Lee"]
    c.people.update(a, None, None, "Samuel Miller")
    assert c.preparation.sheet(person_id=a).title == "1:1 with Samuel Miller"
    assert lines(c.preparation.sheet(person_id=a), "open") == ["Report"]
    meeting = meet(c, 1, people=("Samuel Miller",))
    c.meetings.forget_person(a)
    gone = c.preparation.sheet(meeting_id=meeting)
    assert gone.people == [] and lines(gone) == []


def test_a_team_meeting_goes_by_project_and_then_by_person(container: Container) -> None:
    c = container
    project = c.projects.create("Harbour")
    c.projects.update(project.id, {"next_step": "order the gravel"})
    c.people.add("Ana Lee")
    c.people.add("Bo Kim")
    ana, bo = pid(c), pid(c, "Bo Kim")
    team = meet(c, 1, "Team", people=("Ana Lee", "Bo Kim"))
    c.meetings.update(team, {"project_id": project.id})
    c.tasks.create("Draft the plan", with_person_id=ana, project_id=project.id)
    c.tasks.create("Tidy the shed", with_person_id=bo)
    c.people.update(bo, None, "- holidays")
    sheet = c.preparation.sheet(meeting_id=team)
    assert sheet.kind == "team"
    assert [s.title for s in sheet.sections] == ["Last time", "Harbour", "Ana Lee", "Bo Kim"]
    assert lines(sheet, f"project:{project.id}") == ["order the gravel", "Draft the plan"]
    assert lines(sheet, f"person:{ana}") == []
    assert lines(sheet, f"person:{bo}") == ["holidays", "Tidy the shed"]
    body = c.preparation.put(team, None, keys(sheet), []).note.body
    assert "## Harbour\n- order the gravel\n- Draft the plan (Ana Lee)" in body


def test_only_the_chosen_lines_are_written_and_only_new_ones_the_second_time(
    container: Container,
) -> None:
    c = container
    _, coming, _ana = all_of_it(c)
    sheet = c.preparation.sheet(meeting_id=coming)
    left_out = {
        x.key for s in sheet.sections for x in s.lines if x.text == "Send Ana Lee the slides"
    }
    chosen = [k for k in keys(sheet) if k not in left_out]
    first = c.preparation.put(coming, None, chosen, ["my own line"])
    body = first.note.body
    assert "Draft the plan" in body and "slides" not in body and "- my own line" in body
    assert not first.added and first.undo is None  # the note was made just now
    again = c.preparation.put(coming, None, chosen, ["my own line"])
    assert (again.note.body, again.added, again.note.rev) == (body, False, first.note.rev)
    # the owner writes in it, and takes a line out
    mine = body.replace("- budget\n", "") + "\ntyped by me\n"
    c.notes.update(first.note.id, {"body": mine})
    c.tasks.create("Book the hall for Ana Lee")
    sheet = c.preparation.sheet(meeting_id=coming)
    budget = {x.key for s in sheet.sections for x in s.lines if x.text == "budget"}
    without = c.preparation.put(coming, None, [k for k in keys(sheet) if k not in budget], [])
    assert "- budget\n" not in without.note.body  # left out: what the owner took out stays out
    c.preparation.undo(without.note.id, without.note.rev, without.undo or 0)
    third = c.preparation.put(coming, None, keys(sheet), ["another"])
    new = third.note.body
    assert all(line in new.split("\n") for line in mine.split("\n"))
    for text in ("- budget", "Book the hall", "slides", "another", "my own line", "Draft the plan"):
        assert new.count(text) == 1, text
    assert third.added and third.undo
    c.preparation.undo(third.note.id, third.note.rev, third.undo)
    assert c.notes.get(third.note.id).body == mine


def test_a_choice_of_lines_never_writes_an_untouched_note_again(container: Container) -> None:
    """A 1:1 with no meeting to come has a note of its own, all of it the app's: a second choice
    of lines adds to it, where "Prepare 1:1" would have written it again as a whole."""
    c = container
    c.people.add("Ana Lee")
    ana = pid(c)
    c.tasks.create("Draft the plan", with_person_id=ana)
    c.tasks.create("Send Ana Lee the slides")
    one, two = [x.key for x in c.preparation.sheet(person_id=ana).sections[1].lines]
    first = c.preparation.put(None, ana, [one], [])
    second = c.preparation.put(None, ana, [two], [])
    assert first.note.id == second.note.id
    assert "Draft the plan" in second.note.body and "Send Ana Lee the slides" in second.note.body


def test_two_windows_at_once_make_one_note_with_each_line_once(container: Container) -> None:
    c = container
    from concurrent.futures import ThreadPoolExecutor

    c.people.add("Ana Lee")
    ana = pid(c)
    c.tasks.create("Draft the plan", with_person_id=ana)
    chosen = keys(c.preparation.sheet(person_id=ana))
    with ThreadPoolExecutor(4) as pool:
        made = list(pool.map(lambda _: c.preparation.put(None, ana, chosen, ["hello"]), range(4)))
    assert len({m.note.id for m in made}) == 1
    body = c.notes.get(made[0].note.id).body
    assert body.count("Draft the plan") == 1 and body.count("hello") == 1
    assert body.startswith("Prep for a 1:1 with [[Ana Lee]] on 2026-11-24.")


def test_nothing_of_a_locked_item_is_on_the_sheet_or_in_the_note(container: Container) -> None:
    c = container
    last, coming, _ana = all_of_it(c)
    c.locks.setup(PASSWORD)
    last_note = c.meeting_notes.open(last).note_id
    c.notes.lock(last_note)
    secret = c.notes.create(title="Pay", body="- [ ] [[Ana Lee]] salary SECRET\n")
    c.notes.lock(secret.id)
    for unlocked in (True, False):
        if not unlocked:
            c.locks.lock()
        sheet = c.preparation.sheet(meeting_id=coming)
        said = repr(sheet.sections)
        for hidden in ("SECRET", "budget", "ship on Friday", "box words"):
            assert hidden not in said, hidden
        assert any(
            x.tag == "locked" and x.text.startswith("1:1, 2026-11-17")
            for x in sheet.sections[0].lines
        )
    body = c.preparation.put(coming, None, keys(sheet), []).note.body
    assert "SECRET" not in body and "budget" not in body


def test_a_locked_or_trashed_note_of_the_meeting(container: Container) -> None:
    c = container
    _, coming, ana = all_of_it(c)
    note = c.meeting_notes.open(coming).note_id
    c.locks.setup(PASSWORD)
    c.notes.lock(note)
    sheet = c.preparation.sheet(meeting_id=coming)
    assert sheet.note.state == "locked"
    with pytest.raises(LockedError):
        c.preparation.put(coming, None, keys(sheet), [])
    # from the person: a note of its own, as "Prepare 1:1" has it
    assert c.preparation.put(None, ana, keys(sheet), []).note.title == "1:1 Ana Lee 2026-11-24"
    c.notes.remove_lock(note)
    c.notes.delete(note)
    assert c.preparation.sheet(meeting_id=coming).note.state == "trash"
    with pytest.raises(ConflictError):
        c.preparation.put(coming, None, keys(sheet), [])
    back = c.preparation.put(coming, None, keys(sheet), [], deleted="restore")
    assert back.note.id == note and "Draft the plan" in back.note.body


def test_the_api(container: Container, client: TestClient) -> None:
    c = container
    _, coming, ana = all_of_it(c)
    got = client.get(f"/api/prepare?meeting={coming}")
    assert got.status_code == 200, got.text
    sheet = got.json()
    assert sheet["note"]["state"] == "none" and sheet["last_day"] == "2026-11-17"
    chosen = [x["key"] for s in sheet["sections"] for x in s["lines"]]
    body = {"meeting_id": coming, "keys": chosen, "lines": ["from me"]}
    out = client.post("/api/prepare/note", json=body).json()
    assert client.post("/api/prepare/note", json=body).json()["rev"] == out["rev"]
    assert client.get(f"/api/prepare?person={ana}").json()["note"]["id"] == out["id"]
    assert client.get("/api/prepare").status_code == 422
    assert client.get("/api/prepare?meeting=nothing").status_code == 404


def test_own_lines_are_kept_and_go_with_their_meeting_or_person(container: Container) -> None:
    c = container
    _, coming, ana = all_of_it(c)
    assert c.preparation.sheet(person_id=ana).draft_key == f"meeting:{coming}"
    c.preparation.keep_lines(f"meeting:{coming}", "first\nsecond", "")
    with pytest.raises(ConflictError):
        c.preparation.keep_lines(f"meeting:{coming}", "other", "")  # typed over an older text
    assert c.preparation.sheet(meeting_id=coming).own == "first\nsecond"
    with pytest.raises(NotFoundError):
        c.preparation.keep_lines("person:nobody", "x")
    c.preparation.keep_lines(f"person:{ana}", "for Ana")
    token = c.meetings.forget_person(ana)
    assert c.preparation.own_lines(f"person:{ana}") == ""
    c.meetings.undo_forget_person(token)
    assert c.preparation.own_lines(f"person:{ana}") == "for Ana"


def test_one_listed_person_is_a_one_to_one_with_one_part_for_its_project(
    container: Container,
) -> None:
    c = container
    project = c.projects.create("Harbour migration")
    c.projects.update(project.id, {"next_step": "order the gravel"})
    last = meet(c, -7)
    coming = meet(c, 2)
    c.meetings.update(coming, {"project_id": project.id})
    ana = pid(c)
    c.people.update(ana, None, "- holidays")
    theirs = c.tasks.create("Draft the plan", with_person_id=ana, project_id=project.id)
    c.tasks.move(theirs.id, status=TaskStatus.BLOCKED)
    stuck = c.tasks.create("Wait for the crane", project_id=project.id)
    c.tasks.move(stuck.id, status=TaskStatus.BLOCKED)
    for title, who in (("Poured the base", None), ("Ana measured", ana)):
        t = c.tasks.create(title, with_person_id=who, project_id=project.id)
        c.tasks.move(t.id, status=TaskStatus.DONE)
    c.notes.create(title="Runbook", body="steps", home="project", project_id=project.id)
    sheet = c.preparation.sheet(meeting_id=coming)
    assert sheet.kind == "one" and last
    assert [s.key for s in sheet.sections] == [
        "last", "open", f"project:{project.id}", "since", "say",
    ]  # fmt: skip
    assert lines(sheet, "open") == ["Draft the plan"]
    assert lines(sheet, f"project:{project.id}") == [
        "order the gravel", "Wait for the crane", "Poured the base", "Runbook",
    ]  # fmt: skip
    assert lines(sheet, "since") == ["Ana measured"]
    assert lines(sheet, "say") == ["holidays"]
    ids = [(x.kind, x.id) for s in sheet.sections for x in s.lines if x.kind == "task"]
    assert len(ids) == len(set(ids))  # nothing twice


def test_only_the_tasks_that_may_name_somebody_are_read(container: Container) -> None:
    """The sheet's speed: of all open tasks the database hands over those with a name's longest
    word in them; a name it cannot fold (not ASCII) is not narrowed, so nothing is missed."""
    c = container
    for title in ("Call ANA Li about it", "Unrelated", "Ask Jürgen Öz", "Frag JÜRGEN ÖZ"):
        c.tasks.create(title)
    with c.people._uow.read() as uow:
        assert [t.title for t in uow.tasks.open_texts(["Ana Li"])] == ["Call ANA Li about it"]
        assert len(uow.tasks.open_texts(["Jürgen Öz"])) == 4
    c.people.add("Jürgen Öz")
    said = lines(c.preparation.sheet(person_id=pid(c, "Jürgen Öz")), "open")
    assert sorted(said) == ["Ask Jürgen Öz", "Frag JÜRGEN ÖZ"]


def test_put_undo_put_again_the_line_is_in_the_note_and_the_answer_says_so(
    container: Container,
) -> None:
    c = container
    mid = meet(c, 1)
    nid = c.meeting_notes.open(mid).note_id
    first = c.preparation.put(mid, None, [], ["ask about leave"])
    assert first.there == ["ask about leave"] and first.undo
    c.preparation.undo(nid, first.note.rev, first.undo)
    again = c.preparation.put(mid, None, [], ["ask about leave"])
    assert again.added and again.there == ["ask about leave"]
    assert "- ask about leave" in c.notes.get(nid).body
    # deleted from the note and typed again on purpose: it goes in
    body = c.notes.get(nid).body.replace("- ask about leave", "")
    c.notes.update(nid, {"body": body})
    third = c.preparation.put(mid, None, [], ["ask about leave"])
    assert third.there == ["ask about leave"] and "- ask about leave" in third.note.body


def test_an_own_line_stays_the_text_that_was_typed(container: Container) -> None:
    c = container
    mid = meet(c, 1)
    copy = "--- Conflict copy: what you typed here at 10:00, kept because this was changed ---"
    own = ["```", "<!-- x", "~~~ y", "# 1", "- dash", "-", "ask <b> about a_b", "ask about", copy]
    c.people.update(pid(c), None, f"{copy}\n- after it")
    sheet = c.preparation.sheet(meeting_id=mid)
    assert not any("Conflict copy" in x for x in lines(sheet))
    c.preparation.put(mid, None, keys(sheet), ["last"])
    out = c.preparation.put(mid, None, [], own)
    body = out.note.body
    assert out.there == own  # every one is found again (the copy line only goes with them)
    assert "Conflict copy" not in body
    for said in ("- \\```", "- &lt;!-- x", "- \\~~~ y", "- \\# 1", "- dash", "- \\-"):
        assert said in body.split("\n"), said
    assert "&lt;b> about a_b" in body and "- after it" in body
    # nothing of it swallows what is written afterwards
    later = c.preparation.put(mid, None, [], ["still a line"])
    assert later.there == ["still a line"] and "\n- still a line" in later.note.body
    # a line that only looks like one of the note's is not confirmed by it
    assert c.preparation.put(mid, None, [], ["ask about <c>"]).there == ["ask about <c>"]
    assert "- ask about &lt;c>" in c.notes.get(out.note.id).body


def test_lines_noted_for_a_person_or_on_a_passed_meeting_show_on_the_next_one(
    container: Container,
) -> None:
    c = container
    c.people.add("Ana Lee")
    ana = pid(c)
    c.preparation.keep_lines(f"person:{ana}", "from the person page")
    gone = meet(c, -6, "Catch up")
    c.preparation.keep_lines(f"meeting:{gone}", "left over")
    other = meet(c, -6, "Elsewhere", people=["Sam Roy"])
    c.preparation.keep_lines(f"meeting:{other}", "not hers")
    coming = meet(c, 2, "Catch up")
    for sheet in (c.preparation.sheet(meeting_id=coming), c.preparation.sheet(person_id=ana)):
        noted = [x for s in sheet.sections if s.key == "waiting" for x in s.lines]
        assert {x.text for x in noted} == {"from the person page", "left over"}
        assert {x.text: x.since is not None for x in noted}["left over"]
    assert "waiting" not in [s.key for s in c.preparation.sheet(meeting_id=gone).sections]
    out = c.preparation.put(coming, None, keys(c.preparation.sheet(meeting_id=coming)), [])
    assert sorted(out.cleared) == ["from the person page", "left over"]
    assert "- left over" in out.note.body and "- from the person page" in out.note.body
    assert c.preparation.own_lines(f"person:{ana}") == ""
    assert c.preparation.own_lines(f"meeting:{gone}") == ""
    assert c.preparation.own_lines(f"meeting:{other}") == "not hers"


def test_a_line_noted_earlier_is_deleted_only_by_the_owner(
    container: Container, client: TestClient
) -> None:
    c = container
    mid = meet(c, -6)
    key = f"meeting:{mid}"
    c.preparation.keep_lines(key, "one\ntwo")
    body = {"key": key, "remove": "one"}
    assert client.post("/api/prepare/lines/change", json=body).status_code == 204
    assert c.preparation.own_lines(key) == "two"
    client.post("/api/prepare/lines/change", json={"key": key, "add": "one"})
    client.post("/api/prepare/lines/change", json={"key": key, "add": "one"})
    assert c.preparation.own_lines(key) == "two\none"


def test_a_person_deleted_and_brought_back_keeps_their_lines(container: Container) -> None:
    c = container
    c.people.add("Ana Lee")
    ana = pid(c)
    c.preparation.keep_lines(f"person:{ana}", "keep me")
    c.meetings.undo_forget_person(c.meetings.forget_person(ana))
    assert c.preparation.own_lines(f"person:{ana}") == "keep me"
