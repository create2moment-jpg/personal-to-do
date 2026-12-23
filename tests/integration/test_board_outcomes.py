"""B-059: stickies into tasks, a frame into a note, a note into a mind map; retry and undo."""

import re
import sqlite3
import threading
from dataclasses import replace
from datetime import date
from typing import Any

import pytest
from fastapi.testclient import TestClient

from ppos.application.board_outcomes import ItemChoice, NewParent, Outcome
from ppos.application.ports import NoteQuery, TaskQuery
from ppos.bootstrap import Container, build_container
from ppos.domain.boards import BoardItem, inside
from ppos.domain.wikilinks import parse_links
from ppos.infrastructure.backup import create_backup
from ppos.infrastructure.config import Settings
from ppos.shared.clock import FixedClock
from ppos.shared.errors import ConflictError, LockedError, NotFoundError, ValidationError

KEY = "key-0001"
LONG = "Plan the offsite\nBook a room for twelve, ask about lunch"


def _sticky(iid: str, text: str, x: float = 0, y: float = 0, **kw: Any) -> dict[str, Any]:
    return {"id": iid, "kind": "sticky", "text": text, "x": x, "y": y, "w": 180, "h": 80} | kw


@pytest.fixture
def bid(container: Container) -> str:
    b = container.boards.create("Offsite")
    container.boards.apply_changes(
        b.id,
        [
            {"id": "f", "kind": "frame", "text": "Agenda", "w": 900, "h": 600},
            _sticky("a", LONG, 20, 20, color="green", style={"votes": 3, "size": "l"}),
            _sticky("b", "Invite Ana", 300, 20),
            _sticky("c", "Outside", 2000, 20),
            {"id": "ab", "kind": "connector", "from_id": "a", "to_id": "b"},
        ],
        [],
    )
    return b.id


def _items(c: Container, bid: str) -> dict[str, BoardItem]:
    return {i.id: i for i in c.boards.get(bid).items}


def _tasks(c: Container) -> dict[str, Any]:
    return {t.title: t for t in c.tasks.find(TaskQuery())}


def _all(c: Container, bid: str, **kw: Any) -> Outcome:
    choices = [ItemChoice("a"), ItemChoice("b")]
    return c.board_outcomes.to_tasks(bid, KEY, choices, **kw)


# ---------------------------------------------------------------------------- items -> tasks
def test_cards_do_not_grow_over_their_neighbours(container: Container) -> None:
    c = container
    b = c.boards.create("Close together")
    rows = [
        _sticky("a", "One", 0, 0, w=100, h=60),
        _sticky("b", "Two", 110, 0, w=100, h=60),  # beside a
        _sticky("c", "Three", 0, 70, w=100, h=60),  # below a
        _sticky("d", "Four", 1000, 0, w=100, h=60),  # room on all sides
        _sticky("e", "Five", 2000, 0, w=100, h=60),
        _sticky("f", "Six", 2050, 0, w=100, h=60),  # lies on e already
    ]
    c.boards.apply_changes(b.id, rows, [])
    o = c.board_outcomes.to_tasks(b.id, KEY, [ItemChoice(i) for i in "abcdef"])
    size = {i.id: (i.w, i.h) for i in c.boards.get(b.id).items}
    assert size["a"] == (100, 60)
    assert size["b"] == (220, 90) and size["c"] == (100, 90)
    assert size["d"] == size["e"] == size["f"] == (220, 90)
    c.board_outcomes.undo(o.undo or "")
    assert {(i.kind, i.w, i.h) for i in c.boards.get(b.id).items} == {("sticky", 100, 60)}


def test_items_become_filed_and_linked_tasks(container: Container, bid: str) -> None:
    c = container
    before = c.boards.revision(bid)[0]
    o = c.board_outcomes.to_tasks(
        bid,
        KEY,
        [ItemChoice("a", title="Plan it"), ItemChoice("b")],
        new_project="Offsite 2027",
        new_parent=NewParent("epic", "Run the offsite"),
        tags=["team"],
    )
    tasks = _tasks(c)
    epic = tasks["Run the offsite"]
    assert epic.kind.value == "epic" and epic.project_id == o.project_id and o.parent_id == epic.id
    assert [p.name for p in c.projects.find()] == ["Offsite 2027"]
    for title in ("Plan it", "Invite Ana"):
        t = tasks[title]
        assert (t.parent_id, t.project_id, t.tags) == (epic.id, o.project_id, ["board", "team"])
    assert tasks["Plan it"].description == LONG  # no word of the sticky is lost
    assert tasks["Invite Ana"].description == ""
    items = _items(c, bid)
    assert items["a"].kind == "card" and items["a"].ref_id == tasks["Plan it"].id
    assert items["a"].style == {"votes": 3} and items["a"].color == "green"
    assert "ab" in items and items["c"].kind == "sticky"
    assert c.boards.revision(bid)[0] == before + 1  # open editors fetch it


def test_an_existing_project_and_story(container: Container, bid: str) -> None:
    p = container.projects.create("Team")
    story = container.tasks.create("Story", kind="story")
    o = _all(container, bid, project_id=p.id, parent_id=story.id)
    assert (o.project_id, o.parent_id) == (p.id, story.id)
    assert container.tasks.get(o.tasks[0].task_id).parent_id == story.id


@pytest.mark.parametrize(
    ("choices", "kw", "error"),
    [
        (["a", "f"], {}, ValidationError),  # a frame
        (["a", "gone"], {}, NotFoundError),
        (["a", "a"], {}, ValidationError),
        (["a", "empty"], {}, ValidationError),
        (["a", "b"], {"parent_id": "gone"}, NotFoundError),
        (["a", "b"], {"new_project": "New", "parent_id": "gone"}, NotFoundError),
        (["a", "b"], {"new_project": "Team"}, ValidationError),  # the name is taken
        (["a", "b"], {"new_project": "New", "project_id": "x"}, ValidationError),
        (["a", "b"], {"new_parent": NewParent("task", "T")}, ValidationError),
        (["a", "b"], {"new_parent": NewParent("epic", "E", "gone")}, NotFoundError),
    ],
)
def test_all_or_nothing(
    container: Container, bid: str, choices: list[str], kw: dict[str, Any], error: type[Exception]
) -> None:
    c = container
    c.projects.create("Team")
    c.boards.apply_changes(bid, [_sticky("empty", " ")], [])
    before = _items(c, bid)
    with pytest.raises(error):
        c.board_outcomes.to_tasks(bid, KEY, [ItemChoice(i) for i in choices], **kw)
    assert _items(c, bid) == before and _tasks(c) == {}
    assert [p.name for p in c.projects.find()] == ["Team"]


def test_an_item_changed_since_it_was_shown_is_refused(
    container: Container, bid: str, clock: FixedClock
) -> None:
    seen = _items(container, bid)["b"].updated_at.isoformat()
    clock.advance(seconds=5)
    container.boards.apply_changes(bid, [{"id": "b", "text": "Do not invite Ana"}], [])
    with pytest.raises(ConflictError, match="changed since"):
        container.board_outcomes.to_tasks(bid, KEY, [ItemChoice("b", base=seen)])
    assert _tasks(container) == {}


def test_a_repeated_request_makes_nothing_new(
    container: Container, bid: str, settings: Settings, clock: FixedClock
) -> None:
    c = container
    first = _all(c, bid, new_project="P", new_parent=NewParent("epic", "E"))
    again = _all(c, bid, new_project="P", new_parent=NewParent("epic", "E"))
    assert again.repeated and again.undo == first.undo and again.tasks == first.tasks
    with pytest.raises(ConflictError, match="another request"):
        _all(c, bid)
    # the app restarted before the retry arrived
    late = build_container(settings, clock)
    again = _all(late, bid, new_project="P", new_parent=NewParent("epic", "E"))
    assert again.repeated and again.undo is None and again.tasks == first.tasks
    assert (again.project_id, again.parent_id) == (first.project_id, first.parent_id)
    assert len(_tasks(c)) == 3
    # ... or after some of it was deleted: never made a second time
    c.tasks.delete(first.tasks[0].task_id)
    with pytest.raises(ConflictError, match="deleted since"):
        _all(late, bid, new_project="P", new_parent=NewParent("epic", "E"))


def test_the_same_request_twice_at_once(container: Container, bid: str) -> None:
    got: list[Outcome] = []
    threads = [threading.Thread(target=lambda: got.append(_all(container, bid))) for _ in range(6)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert len(_tasks(container)) == 2 and sum(not o.repeated for o in got) == 1


def test_undo_puts_everything_back(container: Container, bid: str, clock: FixedClock) -> None:
    c = container
    before = _items(c, bid)
    o = _all(c, bid, new_project="P", new_parent=NewParent("epic", "E"))
    clock.advance(minutes=1)
    r = c.board_outcomes.undo(o.undo or "")
    assert (r.undone, r.kept) == (4, [])
    after = _items(c, bid)
    for iid, item in before.items():
        for f in ("kind", "text", "x", "y", "w", "h", "z", "color", "style", "ref_id"):
            assert getattr(after[iid], f) == getattr(item, f), (iid, f)
    assert _tasks(c) == {} and c.projects.find() == []
    # in the trash, not gone: the epic comes back with its tasks
    assert [t.title for t in c.tasks.trash()] == ["E"]
    c.tasks.restore(o.parent_id or "")
    assert set(_tasks(c)) == {
        "E",
        "Plan the offsite Book a room for twelve, ask about lunch",
        "Invite Ana",
    }
    assert c.board_outcomes.undo(o.undo or "") is r  # asked twice: the same answer
    with pytest.raises(ConflictError, match="undone"):
        _all(c, bid, new_project="P", new_parent=NewParent("epic", "E"))


def test_undo_leaves_what_was_edited_since(
    container: Container, bid: str, clock: FixedClock
) -> None:
    c = container
    o = _all(c, bid, new_project="P", new_parent=NewParent("epic", "E"))
    clock.advance(minutes=1)
    c.tasks.update(o.tasks[1].task_id, {"title": "Invite Ana and Ben"})
    # the other card was moved and voted on: that stays, its words come back
    card = _items(c, bid)["a"]
    c.boards.apply_changes(bid, [{"id": "a", "x": 50, "style": card.style | {"votes": 5}}], [])
    r = c.board_outcomes.undo(o.undo or "")
    assert r.undone == 1
    assert [(k.kind, k.title) for k in r.kept] == [
        ("task", "Invite Ana and Ben"),
        ("task", "E"),
        ("project", "P"),
    ]
    items = _items(c, bid)
    assert items["b"].kind == "card" and items["b"].ref_id == o.tasks[1].task_id
    assert (items["a"].kind, items["a"].text, items["a"].x) == ("sticky", LONG, 50)
    assert items["a"].style == {"votes": 5, "size": "l"}
    assert set(_tasks(c)) == {"Invite Ana and Ben", "E"}


@pytest.mark.parametrize("use", ["subtask", "dependency", "planned", "card gone", "card changed"])
def test_undo_keeps_a_task_that_is_in_use(container: Container, bid: str, use: str) -> None:
    c = container
    o = _all(c, bid)
    tid = o.tasks[0].task_id
    if use == "subtask":
        c.tasks.create("Step", parent_id=tid)
    elif use == "dependency":
        c.tasks.add_dependency(c.tasks.create("Later").id, tid)
    elif use == "planned":
        c.tasks.move(tid, scheduled_date=c.clock.today())
    elif use == "card gone":
        c.boards.apply_changes(bid, [], ["a"])
    else:
        c.boards.apply_changes(
            bid, [_sticky("a", "typed over") | {"ref_type": None, "ref_id": None}], []
        )
    before = _items(c, bid).get("a")
    r = c.board_outcomes.undo(o.undo or "")
    assert r.undone == 1 and [k.id for k in r.kept] == [tid]
    assert c.tasks.get(tid).deleted_at is None
    assert _items(c, bid).get("a") == before


def test_undo_after_the_task_was_deleted_brings_the_sticky_back(
    container: Container, bid: str
) -> None:
    o = _all(container, bid)
    container.tasks.delete(o.tasks[0].task_id)
    assert container.board_outcomes.undo(o.undo or "").kept == []
    assert _items(container, bid)["a"].text == LONG


def test_undo_waits_for_a_board_in_the_trash(container: Container, bid: str) -> None:
    o = _all(container, bid)
    container.boards.delete(bid)
    with pytest.raises(NotFoundError):
        container.board_outcomes.undo(o.undo or "")
    assert len(_tasks(container)) == 2
    container.boards.restore_deleted(bid)
    assert container.board_outcomes.undo(o.undo or "").undone == 2


def test_locked_boards_need_the_password_and_a_yes(container: Container, bid: str) -> None:
    c = container
    c.locks.setup("correct horse")
    c.boards.lock(bid)
    with pytest.raises(ValidationError, match="locked"):
        _all(c, bid)
    o = _all(c, bid, allow_locked=True)
    c.locks.lock()
    with pytest.raises(LockedError):
        c.board_outcomes.undo(o.undo or "")
    c.locks.unlock("correct horse")
    assert c.board_outcomes.undo(o.undo or "").undone == 2
    with c.uow.read() as uow:
        assert all(i.text.startswith("enc1:") for i in uow.boards.items(bid) if i.text)


def test_a_restore_forgets_operations(
    client: TestClient, settings: Settings, clock: FixedClock
) -> None:
    c: Container = client.app.state.container  # type: ignore[attr-defined]
    b = c.boards.create("B")
    c.boards.apply_changes(b.id, [_sticky("a", "A")], [])
    base = create_backup(settings, label="base")
    o = c.board_outcomes.to_tasks(b.id, KEY, [ItemChoice("a")])
    client.post("/api/backup/restore", json={"name": base.path.name, "confirm": True})
    with pytest.raises(NotFoundError):
        c.board_outcomes.undo(o.undo or "")
    assert not c.board_outcomes.to_tasks(b.id, KEY, [ItemChoice("a")]).repeated


# ---------------------------------------------------------------------------- a frame -> a note
def test_a_frame_becomes_a_note(container: Container, bid: str, clock: FixedClock) -> None:
    c = container
    task = c.tasks.create("Order lunch")
    c.boards.apply_changes(
        bid,
        [
            {"id": "k", "kind": "card", "x": 20, "y": 300, "w": 200, "h": 80, "ref_type": "task",
             "ref_id": task.id},
            {"id": "m", "kind": "comment", "to_id": "b", "text": "and Ben?"},
        ],
        [],
    )  # fmt: skip
    before = _items(c, bid)
    o = c.board_outcomes.to_note(bid, KEY, frame_id="f", tags=["team"])
    note = c.notes.get(o.note_id or "")
    assert note.title == "Agenda" and note.tags == ["board", "team"] and o.left_out == {}
    assert note.body == (
        "- Plan the offsite  \n  Book a room for twelve, ask about lunch\n"
        "  - Invite Ana\n    - Comment: and Ben?\n- Task: Order lunch\n\nFrom [[board:Offsite]]\n"
    )
    after = _items(c, bid)
    assert after["f"].style == {"made_note": note.id}  # the frame shows a link, nothing else moves
    f = replace(after["f"], style={}, updated_at=before["f"].updated_at)
    assert after | {"f": f} == before
    assert c.boards.get(bid).refs[f"note:{note.id}"]["title"] == "Agenda"
    assert c.board_outcomes.to_note(bid, KEY, frame_id="f", tags=["team"]).note_id == note.id
    assert c.notes.count(NoteQuery()) == 1
    assert c.board_outcomes.undo(o.undo or "").undone == 1
    assert c.notes.trash_count() == 1 and c.notes.count(NoteQuery()) == 0
    assert _items(c, bid)["f"].style == {}


def test_the_link_to_a_note_is_no_use_of_it_but_words_on_the_item_are(
    container: Container, bid: str
) -> None:
    c = container
    first = c.board_outcomes.to_note(bid, "key-note1", item_ids=["b"], title="First")
    second = c.board_outcomes.to_note(bid, "key-note2", item_ids=["b", "c"], title="Second")
    c.boards.apply_changes(bid, [{"id": "b", "color": "blue"}], [])
    assert c.board_outcomes.undo(second.undo or "").undone == 1
    b, other = (_items(c, bid)[i] for i in ("b", "c"))
    assert (b.style, b.color, other.style) == ({"made_note": first.note_id}, "blue", {})
    c.boards.apply_changes(bid, [{"id": "b", "text": "Invite Ana, see [[First]]"}], [])
    r = c.board_outcomes.undo(first.undo or "")
    assert [k.reason for k in r.kept] == ["another board item shows it"]
    assert _items(c, bid)["b"].style == {"made_note": first.note_id}


def test_tasks_get_a_day_and_a_duration_and_undo_sees_a_change(
    container: Container, bid: str
) -> None:
    c = container
    day = date(2026, 3, 2)
    choices = [ItemChoice("a", day=day, minutes=45), ItemChoice("b", minutes=30)]
    o = c.board_outcomes.to_tasks(bid, KEY, choices)
    a, b = (c.tasks.get(t.task_id) for t in o.tasks)
    assert (a.scheduled_date, a.estimate_minutes, a.status) == (day, 45, "planned")
    assert (b.scheduled_date, b.estimate_minutes, b.status) == (None, 30, "backlog")
    assert c.board_outcomes.to_tasks(bid, KEY, choices).repeated
    with pytest.raises(ConflictError):  # another day is another request
        c.board_outcomes.to_tasks(bid, KEY, [ItemChoice("a", minutes=45), choices[1]])
    c.tasks.update(b.id, {"estimate_minutes": 60})
    r = c.board_outcomes.undo(o.undo or "")
    assert r.undone == 1 and [k.id for k in r.kept] == [b.id]
    assert _items(c, bid)["a"].text == LONG


def test_chosen_items_become_a_note_and_an_edited_note_stays(
    container: Container, bid: str
) -> None:
    c = container
    o = c.board_outcomes.to_note(bid, KEY, item_ids=["c", "b"], title="Mine", link_board=False)
    assert c.notes.get(o.note_id or "").body == "- Invite Ana\n- Outside"
    c.notes.update(o.note_id or "", {"body": "Mine now"})
    r = c.board_outcomes.undo(o.undo or "")
    assert r.undone == 0 and r.kept[0].reason == "it was changed since"
    assert c.notes.get(o.note_id or "").body == "Mine now"


def test_note_requests_that_make_no_sense(container: Container, bid: str) -> None:
    make = container.board_outcomes.to_note
    container.boards.apply_changes(bid, [{"id": "e", "kind": "frame", "x": 9000, "w": 9}], [])
    for kw in ({}, {"frame_id": "f", "item_ids": ["a"]}, {"frame_id": "a"}, {"frame_id": "e"}):
        with pytest.raises(ValidationError):
            make(bid, KEY, **kw)  # type: ignore[arg-type]
    with pytest.raises(NotFoundError):
        make(bid, KEY, item_ids=["a", "gone"])
    assert container.notes.count(NoteQuery()) == 0


def test_a_note_retry_after_a_restart(
    container: Container, bid: str, settings: Settings, clock: FixedClock
) -> None:
    o = container.board_outcomes.to_note(bid, KEY, frame_id="f")
    late = build_container(settings, clock)
    again = late.board_outcomes.to_note(bid, KEY, frame_id="f")
    assert again.repeated and again.note_id == o.note_id
    container.notes.delete(o.note_id or "")
    with pytest.raises(ConflictError):
        late.board_outcomes.to_note(bid, KEY, frame_id="f")


# ---------------------------------------------------------------------------- a note -> a mind map
def _outline_note(c: Container) -> str:
    return c.notes.create("Trip", "# Where\n- Lisbon\n- Porto\n\n# When\nMaybe in May\n").id


def test_a_note_becomes_a_mind_map(
    container: Container, bid: str, settings: Settings, clock: FixedClock
) -> None:
    c = container
    nid = _outline_note(c)
    before = _items(c, bid)
    o = c.board_outcomes.to_mindmap(bid, KEY, nid)
    items = _items(c, bid)
    new = [items[i] for i in o.item_ids]
    nodes = {i.text: i for i in new if i.kind == "sticky"}
    assert list(nodes) == ["Trip", "Where", "Lisbon", "Porto", "When"]
    arrows = {(i.from_id, i.to_id) for i in new if i.kind == "connector"}
    tree = [("Trip", "Where"), ("Where", "Lisbon"), ("Where", "Porto"), ("Trip", "When")]
    assert arrows == {(nodes[a].id, nodes[b].id) for a, b in tree}
    assert min(i.x for i in nodes.values()) > 2180  # right of everything that was there
    assert o.left_out == {"text": 1}
    late = build_container(settings, clock).board_outcomes.to_mindmap(bid, KEY, nid)
    assert late.repeated and len(_items(c, bid)) == len(items)
    assert c.board_outcomes.undo(o.undo or "").undone == 9
    assert _items(c, bid) == before


def test_undo_of_a_mind_map_keeps_the_parts_worked_on(container: Container, bid: str) -> None:
    c = container
    o = c.board_outcomes.to_mindmap(bid, KEY, _outline_note(c))
    nodes = {i.text: i for i in _items(c, bid).values() if i.id in o.item_ids}
    c.boards.apply_changes(
        bid,
        [
            {"id": nodes["Lisbon"].id, "text": "Lisbon in May"},
            {"id": "mine", "kind": "connector", "from_id": "c", "to_id": nodes["Porto"].id},
        ],
        [],
    )
    r = c.board_outcomes.undo(o.undo or "")
    assert {k.title for k in r.kept} == {"Lisbon in May", "Porto"} and r.undone == 7
    assert {i.text for i in _items(c, bid).values() if i.id in o.item_ids} == {
        "Lisbon in May",
        "Porto",
    }
    assert "mine" in _items(c, bid)


def test_mind_map_refusals(container: Container, bid: str) -> None:
    c = container
    make = c.board_outcomes.to_mindmap
    before = _items(c, bid)
    with pytest.raises(ValidationError, match="no headings"):
        make(bid, KEY, c.notes.create("Plain", "Just text").id)
    big = c.notes.create("Big", "\n".join(f"- {n}" for n in range(400))).id
    with pytest.raises(ValidationError, match="401 points"):
        make(bid, KEY, big)
    with pytest.raises(NotFoundError):
        make(bid, KEY, "gone")
    c.locks.setup("correct horse")
    secret = _outline_note(c)
    c.notes.lock(secret)
    with pytest.raises(ValidationError, match="locked"):
        make(bid, KEY, secret)
    c.locks.lock()
    with pytest.raises(LockedError):
        make(bid, KEY, secret, allow_locked=True)
    assert _items(c, bid) == before


def test_a_mind_map_is_shown_before_it_is_made(container: Container, bid: str) -> None:
    c = container
    body = (
        "# Plan\n- [ ] Send figures [task](#/task/a1)\n- ![[p.png]]\n- ![x](/x.png)\n"
        "## Later\n- " + "word " * 60
    )
    note = c.notes.create("Trip", body)
    before = _items(c, bid)
    plan = c.board_outcomes.mindmap_plan(note.id)
    assert [(p.text, p.depth) for p in plan.points[:4]] == [
        ("Trip", 0),
        ("Plan", 1),
        ("Send figures", 2),
        ("Later", 2),
    ]
    assert plan.count == 5 and plan.points[4].shortened and not plan.locked
    only = c.board_outcomes.mindmap_plan(note.id, headings_only=True)
    assert [p.text for p in only.points] == ["Trip", "Plan", "Later"]
    assert _items(c, bid) == before and c.notes.get(note.id).body == note.body
    big = c.notes.create("Big", "# A\n" + "\n".join(f"- {n}" for n in range(200))).id
    plan = c.board_outcomes.mindmap_plan(big)
    assert plan.count == 202 and len(plan.points) == plan.limit == 150
    with pytest.raises(ValidationError, match="headings only"):
        c.board_outcomes.to_mindmap(bid, KEY, big)
    o = c.board_outcomes.to_mindmap(bid, "key-map-2", big, headings_only=True)
    assert len(o.item_ids) == 3  # two points and the arrow between them
    c.locks.setup("correct horse")
    c.notes.lock(note.id)
    assert c.board_outcomes.mindmap_plan(note.id).locked
    c.locks.lock()
    with pytest.raises(LockedError):
        c.board_outcomes.mindmap_plan(note.id)


# ---------------------------------------------------------------------------- approved proposals
def test_themes_move_the_stickies_into_frames_and_back(container: Container, bid: str) -> None:
    c = container
    before = _items(c, bid)
    o = c.board_outcomes.group(bid, KEY, [("People", ["b", "c"]), ("Place", ["a"])])
    after = _items(c, bid)
    frames = [after[i] for i in o.item_ids]
    assert [f.text for f in frames] == ["People", "Place"] and o.moved == ["b", "c", "a"]
    assert inside(frames[0], after["b"]) and inside(frames[0], after["c"])
    assert inside(frames[1], after["a"]) and not inside(frames[1], after["b"])
    c.boards.apply_changes(bid, [{"id": "c", "y": after["c"].y + 5}], [])
    r = c.board_outcomes.undo(o.undo or "")
    assert [(k.kind, k.title, k.reason) for k in r.kept] == [
        ("item", "Outside", "it was moved since"),
        ("item", "Invite Ana", "its frame stays"),  # not torn out of a frame that is kept
        ("item", "People", "it holds other items"),
    ]
    now = _items(c, bid)
    assert (now["a"].x, now["a"].y) == (before["a"].x, before["a"].y)
    assert inside(now[frames[0].id], now["b"])
    assert frames[1].id not in now


def test_themes_refuse_what_cannot_move(container: Container, bid: str) -> None:
    c = container
    c.boards.apply_changes(bid, [_sticky("p", "Pinned", style={"pinned": True})], [])
    before = _items(c, bid)
    for themes in ([("T", ["p"])], [("T", ["f"])], [("T", ["a"]), ("U", ["a"])], [("", ["a"])]):
        with pytest.raises(ValidationError):
            c.board_outcomes.group(bid, KEY, themes)
    assert _items(c, bid) == before


def test_ideas_and_summary(container: Container, bid: str) -> None:
    c = container
    ideas = c.board_outcomes.add_ideas(bid, "key-ideas", ["Hire a van", "Ask Ben"])
    assert [_items(c, bid)[i].text for i in ideas.item_ids] == ["Hire a van", "Ask Ben"]
    o = c.board_outcomes.summary_to_note(
        bid, KEY, "Summary", [("Ana is invited", ["b"]), ("It needs a room", ["a", "b"])]
    )
    assert c.notes.get(o.note_id or "").body == (
        "- Ana is invited \\[1\\]\n- It needs a room \\[2\\]\\[1\\]\n\n## Based on\n\n"
        "1. Invite Ana\n2. Plan the offsite Book a room for twelve, ask about lunch\n\n"
        "From [[board:Offsite]]\n"
    )
    with pytest.raises(ValidationError, match="based on"):
        c.board_outcomes.summary_to_note(bid, "key-other", "S", [("Invented", [])])
    with pytest.raises(NotFoundError):
        c.board_outcomes.summary_to_note(bid, "key-other", "S", [("Invented", ["zzz"])])


# ---------------------------------------------------------------------------- the API
def test_api(client: TestClient) -> None:
    bid = client.post("/api/boards", json={"title": "B"}).json()["id"]
    client.post(
        f"/api/boards/{bid}/changes",
        json={"upserts": [_sticky("a", "Alpha"), _sticky("b", "Beta", 300)], "deletes": []},
    )
    url = f"/api/boards/{bid}/outcomes"
    body = {
        "key": "k-tasks-1",
        "items": [{"id": "a"}],
        "new_parent": {"kind": "story", "title": "S"},
    }
    r = client.post(f"{url}/tasks", json=body)
    assert r.status_code == 200, r.text
    made = r.json()
    assert set(made) == {"board_id", "undo", "repeated", "tasks", "project_id", "parent_id"}
    assert client.post(f"{url}/tasks", json=body).json() == made | {"repeated": True}
    assert client.get(f"/api/tasks/{made['tasks'][0]['task_id']}").json()["title"] == "Alpha"
    refs = client.get(f"/api/boards/{bid}").json()["refs"]
    assert refs[f"task:{made['tasks'][0]['task_id']}"]["title"] == "Alpha"
    r = client.post("/api/boards/outcomes/undo", json={"undo": made["undo"]})
    assert r.json() == {"board_id": bid, "undone": 2, "kept": []}

    note = client.post(f"{url}/note", json={"key": "k-note-01", "item_ids": ["a", "b"]}).json()
    assert note["title"] == "B" and note["left_out"] == {}
    n = client.post("/api/notes", json={"title": "N", "body": "- one\n- two"}).json()["id"]
    made = client.post(f"{url}/mindmap", json={"key": "k-map-001", "note_id": n}).json()
    assert len(made["item_ids"]) == 5 and made["moved"] == []
    themes = {"key": "k-themes", "themes": [{"name": "T", "item_ids": ["a"]}]}
    assert client.post(f"{url}/themes", json=themes).json()["moved"] == ["a"]
    assert client.post(f"{url}/ideas", json={"key": "k-ideas1", "ideas": ["x"]}).status_code == 200
    summary = {"key": "k-summary", "title": "S", "points": [{"text": "p", "item_ids": ["b"]}]}
    assert client.post(f"{url}/summary", json=summary).status_code == 200

    # refused with a clear status, never a server error
    assert client.post(f"{url}/tasks", json=body | {"key": "short"}).status_code == 422
    unknown = body | {"items": [{"id": "zz"}], "key": "k-other-1"}
    assert client.post(f"{url}/tasks", json=unknown).status_code == 404
    assert client.post(f"{url}/tasks", json=body).status_code == 409  # undone meanwhile
    assert client.post("/api/boards/outcomes/undo", json={"undo": "nope"}).status_code == 404
    gone = client.post("/api/boards/gone/outcomes/note", json={"key": KEY, "frame_id": "f"})
    assert gone.status_code == 404


def test_undo_of_themes_leaves_pinned_edited_and_framed_stickies_alone(
    container: Container, bid: str
) -> None:
    c = container
    o = c.board_outcomes.group(bid, KEY, [("One", ["a"]), ("Two", ["b"]), ("Three", ["c"])])
    after = _items(c, bid)
    c.boards.apply_changes(
        bid,
        [
            {"id": "a", "style": after["a"].style | {"pinned": True}},
            {"id": "b", "text": "Invite Ana and Ben"},
            {"id": o.item_ids[2], "text": "My own name"},
        ],
        [],
    )
    r = c.board_outcomes.undo(o.undo or "")
    assert r.undone == 0
    assert {(k.title.split()[0], k.reason) for k in r.kept} == {
        ("Plan", "it is pinned"),
        ("Invite", "it was changed since"),
        ("Outside", "its frame stays"),
        ("One", "it holds other items"),
        ("Two", "it holds other items"),
        ("My", "it was changed since"),
    }
    now = _items(c, bid)
    assert all((now[i].x, now[i].y) == (after[i].x, after[i].y) for i in "abc")


# ---------------------------------------------------------------------------- keys after a restart
def test_a_key_is_remembered_after_a_restart(
    container: Container, bid: str, settings: Settings, clock: FixedClock
) -> None:
    c = container
    c.board_outcomes.to_note(bid, "key-note1", item_ids=["b"], title="First")
    ideas = c.board_outcomes.add_ideas(bid, "key-idea1", ["One", "Two"])
    late = build_container(settings, clock).board_outcomes
    with pytest.raises(ConflictError, match="another request"):
        late.to_note(bid, "key-note1", item_ids=["c"], title="Second")
    with pytest.raises(ConflictError, match="another request"):
        late.add_ideas(bid, "key-idea1", ["Something", "else"])
    with pytest.raises(ConflictError, match="another request"):
        late.add_ideas(c.boards.create("Other").id, "key-idea1", ["One", "Two"])
    assert late.add_ideas(bid, "key-idea1", ["One", "Two"]).repeated
    # all of it deleted since: not made a second time
    c.boards.apply_changes(bid, [], ideas.item_ids)
    with pytest.raises(ConflictError, match="removed since"):
        late.add_ideas(bid, "key-idea1", ["One", "Two"])


def test_the_history_never_repeats_locked_words(container: Container, bid: str) -> None:
    c = container
    c.locks.setup("correct horse")
    c.boards.lock(bid)
    o = _all(c, bid, allow_locked=True, new_project="Offsite project")
    n = c.board_outcomes.to_note(bid, "key-note1", frame_id="f", allow_locked=True)
    c.board_outcomes.undo(o.undo or "")
    c.board_outcomes.undo(n.undo or "")
    with sqlite3.connect(c.settings.db_path) as con:
        history = " ".join(r[0] for r in con.execute("SELECT details FROM audit_log"))
    for word in ("Invite", "offsite", "Agenda", "Offsite project", KEY):
        assert word not in history.replace('"Offsite"', "")  # the board's own name is not locked


# ---------------------------------------------------------------------------- no silent cuts
def test_nothing_is_cut_without_saying_so(container: Container, bid: str) -> None:
    c = container
    name = "A very long frame name " * 20 + "END"
    c.boards.apply_changes(
        bid,
        [
            {"id": "f", "text": name},
            {"id": "m", "kind": "comment", "to_id": "ab", "text": "said on the arrow"},
        ],
        [],
    )
    note = c.notes.get(c.board_outcomes.to_note(bid, KEY, frame_id="f").note_id or "")
    assert note.title.endswith("…") and note.body.startswith(name) and "said on the" in note.body
    long = c.notes.create("Long", "- ok\n- " + "w" * 10_001)
    before = _items(c, bid)
    o = c.board_outcomes.to_mindmap(bid, "key-map-1", long.id)
    short = next(i for i in _items(c, bid).values() if i.id in o.item_ids and "www" in i.text)
    assert len(short.text) <= 200 and short.text.endswith("…")
    assert short.style == {"made_note": long.id, "from_note": True}
    assert c.board_outcomes.undo(o.undo or "").undone == 5
    assert _items(c, bid) == before


def test_points_cannot_bring_pictures_or_links(container: Container, bid: str) -> None:
    c = container
    text = "See ![x](http://example.invalid/p.png) and [[Other]] and \\[\\[Third\\]\\] ![[Fourth]]"
    c.boards.apply_changes(bid, [{"id": "b", "text": "Ask [[Fifth]] ![y](http://z)"}], [])
    o = c.board_outcomes.summary_to_note(bid, KEY, "S", [(text, ["b"])], link_board=False)
    body = c.notes.get(o.note_id or "").body
    assert parse_links(body) == [] and re.search(r"(?<!\\)!\[", body) is None
    assert "Other" in body and "example.invalid" in body  # the words are still there
