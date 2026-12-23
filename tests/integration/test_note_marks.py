"""Marks on lines (B-155): read from the text, listed, said done, and gone while locked."""

from __future__ import annotations

from datetime import timedelta

import pytest

from ppos.bootstrap import Container
from ppos.domain.meetings import MeetingKind
from ppos.domain.note_marks import marked
from ppos.domain.notes import preview, without_mark_words
from ppos.shared.errors import ConflictError, ValidationError

BODY = """---
tags: [x]
---
# Plan

{important} Ship it on [[Priya]]
- {question} Who owns the index?
  1. {decision} Keep SQLite
- [ ] {follow up} ask [[Sam]]
- [x] {follow up done} old one
> {question} quoted

```
{important} in code
```

a {important} in the middle, {urgent} unknown
{important}
"""


def test_marks_are_read_from_the_start_of_lines_only() -> None:
    found = marked(BODY)
    assert [(m.text, m.marks) for m in found] == [
        ("Ship it on Priya", ("important",)),
        ("Who owns the index?", ("question",)),
        ("Keep SQLite", ("decision",)),
        ("ask Sam", ("follow up",)),
        ("old one", ("follow up done",)),
        ("quoted", ("question",)),
    ]
    assert [m.checklist for m in found] == [False, False, False, True, True, False]
    assert found[0].heading == "Plan"
    assert marked("- [ ] {question}{important} two")[0].marks == ("question", "important")


def test_marks_are_not_words_in_previews_or_open_points(container: Container) -> None:
    assert preview("- [ ] {question} why\n{important} now") == "why now"
    c = container
    c.notes.create(title="N", body="- [ ] {follow up} call\n{decision} no box\n")
    points = c.open_points.list()
    assert [p.text for n in points.notes for p in n.points] == ["call"]
    assert [x.text for n in c.note_marks.list().notes for x in n.lines] == ["call", "no box"]


def test_the_list_has_people_and_the_meeting(container: Container) -> None:
    c = container
    start = c.clock.now() + timedelta(days=1)
    m = c.meetings.log_call(
        title="Sync",
        start_at=start,
        minutes=30,
        people=["Priya", "Sam"],
        note="",
        kind=MeetingKind.MEETING,
        topic=None,
        rating=None,
    )
    nid = c.meeting_notes.open(m.id).note_id
    c.notes.update(nid, {"body": "{decision} go\n"})
    other = c.notes.create(title="Free", body="{important} tell [[Priya]]\n{important} alone\n")
    out = c.note_marks.list()
    by_note = {n.note_id: n for n in out.notes}
    assert by_note[nid].meeting == "Sync" and by_note[nid].date == start.date().isoformat()
    assert sorted(out.people[p] for p in by_note[nid].lines[0].people) == ["Priya", "Sam"]
    assert by_note[other.id].meeting is None
    assert [[out.people[p] for p in x.people] for x in by_note[other.id].lines] == [["Priya"], []]


def test_done_changes_one_word_on_the_text_the_list_read(container: Container) -> None:
    c = container
    body = "- {question}{follow up} both  \r\n- {question} second\r\n"
    note = c.notes.create(title="N", body=body)
    line = c.note_marks.list().notes[0].lines[0]
    args = (note.id, line.position, line.digest, note.rev)
    with pytest.raises(ValidationError):
        c.note_marks.done(*args, "decision", True)
    rev = c.note_marks.done(*args, "follow up", True)
    assert c.notes.get(note.id).body == body.replace("{follow up}", "{follow up done}")
    with pytest.raises(ConflictError):  # read before that save
        c.note_marks.done(*args, "question", True)
    line = c.note_marks.list().notes[0].lines[0]
    assert [(m.kind, m.done) for m in line.marks] == [("question", False), ("follow up", True)]
    c.note_marks.done(note.id, line.position, line.digest, rev, "follow up", False)
    assert c.notes.get(note.id).body == body


def test_locked_notes_leave_nothing_readable(container: Container) -> None:
    c = container
    note = c.notes.create(title="N", body="{important} zebrafish salary\n")
    assert c.note_marks.list().notes
    c.locks.setup("correct horse battery")
    c.notes.lock(note.id)
    assert c.note_marks.list().notes == []  # also while the lock is open: never indexed
    c.locks.lock()
    assert c.note_marks.list().notes == []


def test_a_mark_inside_a_format_tag_or_bold_is_read(container: Container) -> None:
    c = container
    body = (
        '<span style="display: block; text-align: center">{question} mitte</span>\n\n'
        "- **{follow up} bold**\n"
    )
    note = c.notes.create(title="N", body=body)
    listed = c.note_marks.list().notes[0]
    assert [x.text for x in listed.lines] == ["mitte", "bold"]
    assert preview(body) == "mitte bold"
    line = listed.lines[0]
    c.note_marks.done(note.id, line.position, line.digest, note.rev, "question", True)
    assert c.notes.get(note.id).body == body.replace("{question}", "{question done}")


def test_marks_not_yet_listed_are_read_at_start(container: Container) -> None:
    c = container
    c.notes.create(title="N", body="{important} old one\n")
    c.notes.create(title="M", body="`{important}` only in code\n")
    with c.uow() as uow:  # as an older version leaves it after a save
        uow.conn.execute("DELETE FROM note_points WHERE position < 0")
        uow.commit()
    assert c.note_marks.list().notes == []
    assert c.notes.ensure_note_points() == 1
    assert [n.title for n in c.note_marks.list().notes] == ["N"]
    assert c.notes.ensure_note_points() == 0


def test_search_snippets_leave_the_word_out() -> None:
    lit = ("<", ">")
    assert without_mark_words("- [ ] {<question>} who\n{important} a {decision} b", lit) == (
        "- [ ] who\na {decision} b"
    )
    assert without_mark_words("…\n> {follow up done} <ask>", lit) == "…\n> <ask>"
