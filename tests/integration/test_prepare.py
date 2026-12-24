"""The preparation sheet (B-180, step 2): every line with its source, nothing of a locked item,
and the chosen lines written into the note without a line lost or doubled."""

from __future__ import annotations

import random
from datetime import date, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient

from ppos.application.preparation import Sheet, _as_text, _raw, _read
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


def all_said(sheet: Sheet) -> str:
    return "\n".join(f"{s.title} {x.text}" for s in sheet.sections for x in s.lines)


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
    assert lines(sheet, f"person:{bo}") == ["Tidy the shed"]  # no talking points on a team sheet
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
    sheet = c.preparation.sheet(meeting_id=coming)
    gone = [x.key for s in sheet.sections for x in s.lines if x.gone]
    third = c.preparation.put(coming, None, keys(sheet), ["another"], again=gone)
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
    assert c.preparation.sheet(person_id=ana).draft_key == f"meeting:{coming}:{ana}"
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


# --- what may stand on which sheet -------------------------------------------------
def in_series(c: Container, meeting_id: str, key: str = "weekly") -> str:
    with c.people._uow() as uow:
        m = uow.meetings.get(meeting_id)
        assert m
        m.series_key = key
        uow.meetings.upsert_series(key, m.title, "weekly")
        uow.meetings.update(m)
        uow.commit()
    return meeting_id


def noted(sheet: Sheet) -> list[str]:
    return sorted(lines(sheet, "waiting"))


def kept(c: Container, meeting_id: str, text: str) -> None:
    c.preparation.keep_lines(f"meeting:{meeting_id}", text)


THREE = ("Ana Lee", "Ben Ode", "Cy Poe")


def test_what_was_noted_on_a_one_to_one_never_reaches_anybody_else(container: Container) -> None:
    c = container
    alone = meet(c, -6, "Catch up", note="her box")
    kept(c, alone, "Ana asked about pay")
    ana = pid(c)
    team = meet(c, 2, "Team", people=THREE)
    bens = meet(c, 3, "Catch up", people=("Ben Ode",))
    sheet = c.preparation.sheet(meeting_id=team)
    assert noted(sheet) == [] and "her box" not in lines(sheet) and not sheet.elsewhere
    assert noted(c.preparation.sheet(meeting_id=bens)) == []
    assert noted(c.preparation.sheet(person_id=pid(c, "Ben Ode"))) == []
    body = c.preparation.put(team, None, keys(sheet), ["x"]).note.body
    assert "pay" not in body and "her box" not in body
    hers = meet(c, 4, "Another name")
    for own in (c.preparation.sheet(meeting_id=hers), c.preparation.sheet(person_id=ana)):
        assert noted(own) == ["Ana asked about pay"]


def test_what_was_noted_on_a_group_reaches_only_the_same_people(container: Container) -> None:
    c = container
    first = meet(c, -6, "Team", people=THREE)
    kept(c, first, "budget")
    same = meet(c, 2, "Elsewhere", people=THREE)
    fewer = meet(c, 3, "Elsewhere", people=THREE[:2])
    more = meet(c, 4, "Elsewhere", people=(*THREE, "Di Fox"))
    one = meet(c, 5, people=THREE[:1])
    assert noted(c.preparation.sheet(meeting_id=same)) == ["budget"]
    for other in (fewer, more, one):
        sheet = c.preparation.sheet(meeting_id=other)
        assert noted(sheet) == [] and not sheet.elsewhere
    assert noted(c.preparation.sheet(person_id=pid(c))) == []


def test_a_series_that_somebody_joined_only_says_that_lines_are_there(
    container: Container,
) -> None:
    c = container
    first = in_series(c, meet(c, -6, "Team", people=THREE))
    kept(c, first, "budget\nsecond")
    joined = in_series(c, meet(c, 2, "Team", people=(*THREE, "Di Fox")))
    sheet = c.preparation.sheet(meeting_id=joined)
    assert noted(sheet) == [] and "budget" not in lines(sheet)
    assert [(x.meeting_id, x.lines, x.day) for x in sheet.elsewhere] == [
        (first, 2, date(2026, 11, 18))
    ]
    assert "budget" not in c.preparation.put(joined, None, keys(sheet), ["x"]).note.body
    assert c.preparation.own_lines(f"meeting:{first}") == "budget\nsecond"
    # somebody left: nobody new is in it, whatever the series is called now
    left = in_series(c, meet(c, 9, "Renamed", people=THREE[:2]))
    assert noted(c.preparation.sheet(meeting_id=left)) == ["budget", "second"]
    # only one is left: a one-to-one never gets what was for the group
    one = in_series(c, meet(c, 16, people=THREE[:1]))
    sheet = c.preparation.sheet(meeting_id=one)
    assert noted(sheet) == [] and len(sheet.elsewhere) == 1
    # a one-to-one series that is somebody else's now
    hers = in_series(c, meet(c, -5, "1:1"), "pair")
    kept(c, hers, "about Ana")
    his = in_series(c, meet(c, 6, "1:1", people=("Ben Ode",)), "pair")
    sheet = c.preparation.sheet(meeting_id=his)
    assert noted(sheet) == [] and [x.meeting_id for x in sheet.elsewhere] == [hers]


def test_meetings_without_people_go_by_series_or_project_and_title(container: Container) -> None:
    c = container
    project = c.projects.create("Harbour")

    def of_project(days: float, title: str, people: Any = ()) -> str:
        made = meet(c, days, title, people=people)
        c.meetings.update(made, {"project_id": project.id})
        return made

    kept(c, of_project(-6, "Stand up"), "by title")
    kept(c, in_series(c, meet(c, -5, "Planning", people=())), "by series")
    kept(c, meet(c, -4, "Stand up", people=()), "no project")
    assert noted(c.preparation.sheet(meeting_id=of_project(2, "Stand up"))) == ["by title"]
    assert noted(c.preparation.sheet(meeting_id=of_project(3, "Review"))) == []
    later = in_series(c, meet(c, 4, "Planned", people=()))
    assert noted(c.preparation.sheet(meeting_id=later)) == ["by series"]
    # people have joined: not the same company any more
    withthem = of_project(5, "Stand up", ("Ana Lee",))
    assert noted(c.preparation.sheet(meeting_id=withthem)) == []


def test_a_team_sheet_has_nothing_that_is_about_one_person(container: Container) -> None:
    c = container
    project, other = c.projects.create("Harbour"), c.projects.create("Ben's plan")
    c.projects.update(other.id, {"next_step": "talk about his rating"})
    c.people.add("Ana Lee")
    c.people.add("Ben Ode")
    ana, ben = pid(c), pid(c, "Ben Ode")
    c.people.update(ben, None, "- his pay")
    hers = meet(c, -8, "Catch up")
    c.meetings.update(hers, {"project_id": project.id})
    note = c.meeting_notes.open(hers).note_id
    c.notes.update(note, {"body": "## Open points\n\n- [ ] [[Ben Ode]] is too slow\n"})
    c.notes.create(title="Feedback", body="- [ ] [[Ben Ode]] needs coaching\n")
    c.tasks.create("Plan Ben Ode's warning")
    meet(c, -9, "Team", people=("Ana Lee", "Ben Ode"), note="he seems unhappy")
    c.tasks.create(
        "Fix the pier", with_person_id=ben, project_id=other.id, due_date=date(2026, 11, 1)
    )
    team = meet(c, 2, "Team", people=("Ana Lee", "Ben Ode"))
    c.meetings.update(team, {"project_id": project.id})
    sheet = c.preparation.sheet(meeting_id=team)
    said = lines(sheet)
    assert "Fix the pier" in said
    for private in ("pay", "rating", "slow", "coaching", "warning", "Catch up", "unhappy"):
        assert not any(private in x for x in said), private
    assert all(x.due is None for s in sheet.sections for x in s.lines)
    # on his own sheet they are there, and late is said; what was said to Ana about him is not
    own = c.preparation.sheet(person_id=ben)
    assert {"his pay", "Plan Ben Ode's warning", "Ben Ode needs coaching"} <= set(lines(own))
    assert not any("slow" in x for x in lines(own))
    assert any(x.due for s in own.sections for x in s.lines)
    assert ana


def test_what_was_taken_out_of_the_note_is_added_only_by_hand(container: Container) -> None:
    c = container
    mid = meet(c, 1)
    ana = pid(c)
    c.people.update(ana, None, "- the raise\n- the move")
    sheet = c.preparation.sheet(meeting_id=mid)
    first = c.preparation.put(mid, None, keys(sheet), [])
    body = first.note.body.replace("- the raise", "- the raise, gently").replace("- the move", "")
    c.notes.update(first.note.id, {"body": body})
    sheet = c.preparation.sheet(meeting_id=mid)
    gone = {x.text: x.key for s in sheet.sections for x in s.lines if x.gone}
    assert set(gone) == {"the raise", "the move"}
    # a page that had not seen the change sends the keys as before: nothing comes back
    after = c.preparation.put(mid, None, keys(sheet), ["the move too"])
    assert "- the move\n" not in after.note.body and "- the raise\n" not in after.note.body
    back = c.preparation.put(mid, None, [gone["the move"]], [], again=[gone["the move"]])
    assert "- the move\n" in back.note.body and "- the raise\n" not in back.note.body
    # a line of the owner's own always goes in
    assert c.preparation.put(mid, None, [], ["the raise"]).there == ["the raise"]


def test_a_note_locked_meanwhile_takes_no_new_line(container: Container) -> None:
    c = container
    mid = meet(c, 1)
    ana = pid(c)
    key = f"meeting:{mid}"
    c.preparation.keep_lines(key, "before")
    c.locks.setup(PASSWORD)
    c.notes.lock(c.meeting_notes.open(mid).note_id)
    for text in ("before\nafter", "before, edited"):
        with pytest.raises(LockedError, match="This note is locked now"):
            c.preparation.keep_lines(key, text)
    with pytest.raises(LockedError):
        c.preparation.change_lines(key, add="after")
    assert c.preparation.own_lines(key) == "before"
    c.preparation.change_lines(key, remove="before")
    c.preparation.change_lines(key, add="before")  # its Undo
    c.preparation.keep_lines(key, "")
    c.preparation.keep_lines(key, "before")
    assert c.preparation.own_lines(key) == "before"
    # from the person: a separate, open note, and the lines are kept with the person
    sheet = c.preparation.sheet(person_id=ana)
    assert sheet.note.apart and sheet.note.state != "locked"
    assert sheet.draft_key == f"person:{ana}"
    c.preparation.keep_lines(sheet.draft_key, "apart")
    assert c.preparation.put(None, ana, [], ["apart"]).there == ["apart"]


ODD_LINES = [
    "&nbsp;", "a\u2028b", "page\x0cbreak", "&amp;", "&copy", "a\\*b", "c:\\_x", "<b>", "x &lt; y",
    "```", "~~~ x", "[ ] box", "- [x] done", "1. one", "> q", "| a |", "---", "a\\", "\\",
]  # fmt: skip


def test_every_odd_line_goes_in_once_and_leaves_the_box(container: Container) -> None:
    c = container
    mid = meet(c, 1)
    nid = c.meeting_notes.open(mid).note_id
    # the same words, where no reader sees them
    c.notes.update(nid, {"body": "```\nin code\n```\n\n<!--\nhidden\n-->\n\n## To say\n"})
    own = [*ODD_LINES, "in code", "hidden"]
    out = c.preparation.put(mid, None, [], own)
    assert out.there == own
    again = c.preparation.put(mid, None, [], own)
    assert again.there == own and again.note.body == out.note.body and not again.added
    body = out.note.body.split("\n")
    for said in ("- a b", "- page break", "- &amp;nbsp;", "- in code", "- hidden"):
        assert body.count(said) == 1, said


def test_any_typed_line_is_read_back_as_it_was_typed() -> None:
    r = random.Random(1)
    parts = [
        "a",
        " ",
        "\\",
        "*",
        "_",
        "`",
        "&",
        "#",
        ";",
        "<",
        ">",
        "!",
        "-",
        "[",
        "]",
        "x",
        "1",
        ".",
    ]
    parts += ["|", "~", "$", "+", "amp", "lt", "nbsp", "\u2028", "\xa0", "/", "?"]
    for _ in range(20000):
        line = "".join(r.choice(parts) for _ in range(r.randint(1, 9))).strip()
        if line:
            assert _read(_as_text(" ".join(line.split()))) == _raw(line), repr(line)


def test_lines_typed_on_a_one_to_one_stand_apart_when_somebody_joins(container: Container) -> None:
    c = container
    mid = meet(c, 1, "Catch up")
    ana = pid(c)
    was = c.preparation.sheet(meeting_id=mid)
    c.preparation.keep_lines(was.draft_key, "about her pay")
    c.meetings.update(mid, {"people": ["Ana Lee", "Ben Ode"]})
    sheet = c.preparation.sheet(meeting_id=mid)
    assert sheet.kind == "team" and sheet.own == "" and "about her pay" not in lines(sheet)
    assert [(x.names, x.lines) for x in sheet.stood] == [(("Ana Lee",), 1)]
    body = c.preparation.put(mid, None, keys(sheet), ["for both"]).note.body
    assert "pay" not in body
    # a page that had not seen it yet saves to the company it showed
    c.preparation.keep_lines(was.draft_key, "about her pay\nand her leave", "about her pay")
    sheet = c.preparation.sheet(meeting_id=mid)
    assert sheet.own == "" and [x.lines for x in sheet.stood] == [2]
    # the same once it is over: only for her
    c.meetings.update(mid, {"start_at": NOW - timedelta(days=2)})
    later = meet(c, 3, "Catch up", people=("Ana Lee", "Ben Ode"))
    assert noted(c.preparation.sheet(meeting_id=later)) == []
    assert noted(c.preparation.sheet(person_id=ana)) == ["about her pay", "and her leave"]


def test_use_here_and_back_to_the_same_people(container: Container) -> None:
    c = container
    mid = meet(c, 1, "Catch up")
    c.preparation.keep_lines(c.preparation.sheet(meeting_id=mid).draft_key, "one")
    c.meetings.update(mid, {"people": ["Ana Lee", "Ben Ode"]})
    sheet = c.preparation.sheet(meeting_id=mid)
    c.preparation.keep_lines(sheet.draft_key, "two")
    c.meetings.update(mid, {"people": ["Ana Lee"]})
    alone = c.preparation.sheet(meeting_id=mid)
    assert alone.own == "one" and [x.names for x in alone.stood] == [("Ana Lee", "Ben Ode")]
    c.preparation.use_lines(alone.stood[0].key, alone.draft_key)
    alone = c.preparation.sheet(meeting_id=mid)
    assert alone.own == "one\ntwo" and not alone.stood


def test_a_person_deleted_leaves_a_group_a_group(container: Container) -> None:
    c = container
    before = meet(c, -6, "Team", people=("Ana Lee", "Ben Ode"))
    coming = meet(c, 1, "Team", people=("Ana Lee", "Ben Ode"))
    for mid, text in ((before, "from before"), (coming, "for the two")):
        c.preparation.keep_lines(c.preparation.sheet(meeting_id=mid).draft_key, text)
    c.meetings.forget_person(pid(c, "Ben Ode"))
    hers = meet(c, 3, "Catch up")
    for mid in (coming, hers):
        sheet = c.preparation.sheet(meeting_id=mid)
        assert sheet.own == "" and noted(sheet) == []
    stood = c.preparation.sheet(meeting_id=coming).stood
    assert [x.names for x in stood] == [("Ana Lee", "Ben Ode")]


def test_fewer_of_a_group_keep_the_box(container: Container) -> None:
    c = container
    mid = meet(c, 1, "Team", people=THREE)
    c.preparation.keep_lines(c.preparation.sheet(meeting_id=mid).draft_key, "plan")
    c.meetings.update(mid, {"people": list(THREE[:2])})
    sheet = c.preparation.sheet(meeting_id=mid)
    assert sheet.own == "plan" and not sheet.stood
    c.preparation.keep_lines(sheet.draft_key, "plan\nafter", "plan")
    c.meetings.update(mid, {"people": list(THREE)})  # back again: what came after is apart
    sheet = c.preparation.sheet(meeting_id=mid)
    assert sheet.own == "" and [x.lines for x in sheet.stood] == [2]


def test_what_undo_took_back_is_chosen_again(container: Container) -> None:
    c = container
    mid = meet(c, 1)
    ana = pid(c)
    c.people.update(ana, None, "- the raise")
    nid = c.meeting_notes.open(mid).note_id
    first = c.preparation.put(mid, None, keys(c.preparation.sheet(meeting_id=mid)), [])
    c.preparation.undo(nid, first.note.rev, first.undo or 0)

    def gone() -> list[str]:
        sheet = c.preparation.sheet(meeting_id=mid)
        return [x.text for s in sheet.sections for x in s.lines if x.gone]

    assert gone() == []
    c.notes.update(nid, {}, force_snapshot=True, reason="saved")
    c.notes.update(nid, {"body": c.notes.get(nid).body + "typed\n"})
    assert gone() == []
    # put again, and this time the owner takes it out: that is remembered, also past an Undo
    second = c.preparation.put(mid, None, keys(c.preparation.sheet(meeting_id=mid)), [])
    c.notes.update(nid, {"body": second.note.body.replace("- the raise", "")})
    assert gone() == ["the raise"]
    third = c.preparation.put(mid, None, [], ["x"])
    c.preparation.undo(nid, third.note.rev, third.undo or 0)
    assert gone() == ["the raise"]


def test_a_deleted_persons_one_to_one_never_stands_on_a_meeting_with_nobody(
    container: Container,
) -> None:
    c = container
    harbour = c.projects.create("Harbour")
    hers = meet(c, -6, "Pay talk")
    c.meetings.update(hers, {"project_id": harbour.id})
    nid = c.meeting_notes.open(hers).note_id
    c.notes.update(nid, {"body": "## Decisions\n- a raise in May\n\n- [ ] tell payroll\n"})
    team = meet(c, 2, "Harbour weekly", people=())
    c.meetings.update(team, {"project_id": harbour.id})
    c.meetings.forget_person(pid(c))
    said = all_said(c.preparation.sheet(meeting_id=team))
    assert "Pay talk" not in said and "raise" not in said and "payroll" not in said
    # the same project under the same title is the same work
    before = meet(c, -3, "Harbour weekly", people=())
    c.meetings.update(before, {"project_id": harbour.id})
    assert "Harbour weekly" in all_said(c.preparation.sheet(meeting_id=team))


def test_no_new_line_while_the_locked_note_is_in_the_trash(container: Container) -> None:
    c = container
    c.locks.setup(PASSWORD)
    mid = meet(c, 1)
    key = c.preparation.sheet(meeting_id=mid).draft_key
    nid = c.meeting_notes.open(mid).note_id
    c.notes.lock(nid)
    c.locks.unlock(PASSWORD)
    c.notes.delete(nid)
    with pytest.raises(LockedError):
        c.preparation.keep_lines(key, "in the open")
    with pytest.raises(LockedError):
        c.preparation.change_lines(key, add="in the open")
    assert c.preparation.own_lines(key) == ""


def test_a_deleted_persons_one_to_one_never_stands_on_another_persons(container: Container) -> None:
    c = container
    harbour = c.projects.create("Harbour")
    hers = meet(c, -6, "Pay talk")
    c.meetings.update(hers, {"project_id": harbour.id})
    nid = c.meeting_notes.open(hers).note_id
    c.notes.update(
        nid,
        {
            "body": "## Decisions\n- a raise in May\n\n- [ ] tell payroll\n",
            "project_id": harbour.id,
        },
    )
    his = meet(c, 2, "Ben / me", people=("Ben Cole",))
    c.meetings.update(his, {"project_id": harbour.id})
    c.meetings.forget_person(pid(c))
    said = all_said(c.preparation.sheet(meeting_id=his))
    assert "Pay talk" not in said and "raise" not in said and "payroll" not in said
