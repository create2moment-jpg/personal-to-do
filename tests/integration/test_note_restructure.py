"""Moving, merging and converting folders never loses or changes a note; Undo is exact (B-097)."""

import contextlib
import os
import random
import sqlite3
from typing import Any

import pytest
from fastapi.testclient import TestClient

from ppos.application.note_restructure import Restructured
from ppos.bootstrap import Container
from ppos.domain.note_homes import MAX_AREA_DEPTH, AreaTree, NoteFilter, NoteHome, Placement
from ppos.shared.errors import NotFoundError, ValidationError

PW = "correct horse"
SAME = "id, title, body, kind, tags, version, rev, created_at, updated_at, locked, starred"


def _db(c: Container) -> sqlite3.Connection:
    conn = sqlite3.connect(c.settings.db_path)
    conn.row_factory = sqlite3.Row
    return conn


def _texts(c: Container) -> list[tuple[Any, ...]]:
    """Everything about the notes that a move must never touch."""
    with _db(c) as db:
        return [tuple(r) for r in db.execute(f"SELECT {SAME} FROM notes ORDER BY id")]


def _shape(c: Container) -> list[list[tuple[Any, ...]]]:
    """Folders, homes, projects and saved views, exactly as they are stored."""
    with _db(c) as db:
        return [
            [tuple(r) for r in db.execute(sql)]
            for sql in (
                "SELECT * FROM note_areas ORDER BY id",
                "SELECT id, home, project_id, area_id FROM notes ORDER BY id",
                "SELECT * FROM projects ORDER BY id",
                "SELECT * FROM note_views ORDER BY id",
            )
        ]


def _tree(c: Container) -> dict[str, int]:
    """Each folder's path with the number of notes directly in it."""
    o = c.note_homes.overview()
    tree = AreaTree(o.areas)
    return {"/".join(tree.path(a.id)): o.counts.by_area.get(a.id, 0) for a in o.areas}


def _area(c: Container, path: str) -> str:
    """Make the folders of a path as needed; the last one's id."""
    parent: str | None = None
    for name in path.split("/"):
        areas = c.note_homes.overview().areas
        found = next((a for a in areas if a.parent_id == parent and a.name == name), None)
        parent = (found or c.note_homes.add_area(name, parent)).id
    assert parent is not None
    return parent


def _note(c: Container, title: str, path: str) -> str:
    return c.notes.create(title, home=NoteHome.AREA, area_id=_area(c, path)).id


def _place(c: Container, note_id: str) -> Placement:
    with c.uow.read() as uow:
        return uow.note_homes.placements([note_id])[note_id]


def test_a_folder_moves_with_everything_in_it(container: Container) -> None:
    c = container
    n = _note(c, "n", "Career/Feedback/2026")
    team, feedback = _area(c, "Team"), _area(c, "Career/Feedback")
    before, texts = _shape(c), _texts(c)
    done = c.note_restructure.move_area(feedback, team)
    assert _tree(c) == {"Career": 0, "Team": 0, "Team/Feedback": 0, "Team/Feedback/2026": 1}
    assert c.note_homes.labels([n]) == {n: "Folders › Team › Feedback › 2026"}
    c.note_restructure.undo(done)
    assert _shape(c) == before and _texts(c) == texts


def test_order_and_top_level(container: Container) -> None:
    c = container
    a, b, d = _area(c, "A"), _area(c, "B"), _area(c, "D")
    kid = _area(c, "D/Kid")
    before = _shape(c)

    def order() -> list[str]:
        return [x.name for x in c.note_homes.overview().areas if x.parent_id is None]

    first = c.note_restructure.move_area(d, None, before=a)
    assert order() == ["D", "A", "B"]
    second = c.note_restructure.move_area(kid, None, before=b)
    assert order() == ["D", "A", "Kid", "B"]
    c.note_restructure.undo(second)
    c.note_restructure.undo(first)
    assert _shape(c) == before


def test_what_a_folder_may_not_do(container: Container) -> None:
    c = container
    career, deep = _area(c, "Career"), _area(c, "Career/One/Two")
    team = _area(c, "Team/Hiring")
    before = _shape(c)
    r, inside = c.note_restructure, Placement(NoteHome.AREA, area_id=career)
    for bad in (
        lambda: r.move_area(career, deep),
        lambda: r.move_area(career, career),
        lambda: r.move_area(career, team),  # its own sub-folders would be too deep there
        lambda: r.merge_area(career, deep),
        lambda: r.merge_area(career, career),
        lambda: r.move_all(inside, Placement(NoteHome.AREA, area_id=deep)),
        lambda: r.move_all(Placement(NoteHome.INBOX), Placement(NoteHome.INBOX)),
    ):  # fmt: skip
        with pytest.raises(ValidationError):
            bad()
    for gone in (
        lambda: r.move_area("nope", None),
        lambda: r.move_area(career, "nope"),
        lambda: r.merge_area(career, "nope"),
        lambda: r.area_to_project("nope"),
        lambda: r.project_to_area("nope"),
    ):
        with pytest.raises(NotFoundError):
            gone()
    assert _shape(c) == before


def test_the_same_name_is_refused_merged_or_kept_twice(container: Container) -> None:
    c = container
    _note(c, "a", "Career/Feedback")
    _note(c, "b", "Team/feedback")
    mine, team = _area(c, "Career/Feedback"), _area(c, "Team")
    before = _shape(c)
    with pytest.raises(ValidationError, match="already exists"):
        c.note_restructure.move_area(mine, team)
    both = c.note_restructure.move_area(mine, team, same_name="keep")
    assert both.name == "Feedback 2"
    assert _tree(c) == {"Career": 0, "Team": 0, "Team/feedback": 1, "Team/Feedback 2": 1}
    c.note_restructure.undo(both)
    assert _shape(c) == before
    merged = c.note_restructure.move_area(mine, team, same_name="merge")
    assert merged.name == "feedback" and merged.moved == 1
    assert _tree(c) == {"Career": 0, "Team": 0, "Team/feedback": 2}
    c.note_restructure.undo(merged)
    assert _shape(c) == before


def test_merging_joins_equal_sub_folders_and_everything_still_finds_its_place(
    container: Container,
) -> None:
    c = container
    _note(c, "a", "Old/Feedback")
    _note(c, "b", "New/Feedback")
    _note(c, "c", "Old/Plans/2026")
    archived = _note(c, "d", "Old/Feedback")
    c.note_homes.move([(archived, Placement(NoteHome.ARCHIVE))])
    view = c.note_homes.add_view("Mine", NoteFilter(area_id=_area(c, "Old/Feedback"), starred=True))
    before, texts = _shape(c), _texts(c)
    done = c.note_restructure.merge_area(_area(c, "Old"), _area(c, "New"))
    assert _tree(c) == {"New": 0, "New/Feedback": 2, "New/Plans": 0, "New/Plans/2026": 1}
    assert done.moved == 1  # the note of Plans did not move: its folder did
    kept = _area(c, "New/Feedback")
    assert _place(c, archived) == Placement(NoteHome.ARCHIVE, area_id=kept)
    after = next(v for v in c.note_homes.overview().views if v.id == view.id)
    assert after.filter == NoteFilter(area_id=kept, starred=True)
    c.note_restructure.undo(done)
    assert _shape(c) == before and _texts(c) == texts


def test_merging_into_the_parent_with_repeated_names(container: Container) -> None:
    """The names along the path repeat, so a sub-folder could be merged into the one that goes."""
    c = container
    for i, path in enumerate(("T", "T/X", "T/X/S", "T/X/S/X")):
        _note(c, f"n{i}", path)
    before = _shape(c)
    done = c.note_restructure.merge_area(_area(c, "T/X/S"), _area(c, "T"))
    assert _tree(c) == {"T": 2, "T/X": 2}
    c.note_restructure.undo(done)
    same = c.note_restructure.merge_area(_area(c, "T/X"), _area(c, "T"))
    assert _tree(c) == {"T": 2, "T/S": 1, "T/S/X": 1}
    c.note_restructure.undo(same)
    assert _shape(c) == before


def test_move_everything_with_or_without_the_sub_folders(container: Container) -> None:
    c, r = container, container.note_restructure
    _note(c, "a", "Career")
    _note(c, "b", "Career/Feedback")
    _note(c, "c", "Team/Feedback")
    career = Placement(NoteHome.AREA, area_id=_area(c, "Career"))
    team = Placement(NoteHome.AREA, area_id=_area(c, "Team"))
    before = _shape(c)
    one = r.move_all(career, team, sub_folders=False)
    assert one.moved == 1
    assert _tree(c) == {"Career": 0, "Career/Feedback": 1, "Team": 1, "Team/Feedback": 1}
    r.undo(one)
    all_of_it = r.move_all(career, team)
    assert all_of_it.moved == 2 and _tree(c) == {"Career": 0, "Team": 1, "Team/Feedback": 2}
    r.undo(all_of_it)
    library = r.move_all(career, Placement(NoteHome.LIBRARY))
    assert library.moved == 2  # the notes only: the Library has no folders, and none is deleted
    assert _tree(c) == {"Career": 0, "Career/Feedback": 0, "Team": 0, "Team/Feedback": 1}
    r.undo(library)
    away = r.move_all(career, Placement(NoteHome.ARCHIVE))
    assert away.moved == 2
    with c.uow.read() as uow:
        assert len(uow.note_homes.notes_in(area_ids=[career.area_id or ""])) == 1  # remembered
    r.undo(away)
    assert _shape(c) == before

    # the folder that is left behind keeps its name, also when a sub-folder has the same one
    _note(c, "d", "Career/Feedback/Feedback")
    sub = Placement(NoteHome.AREA, area_id=_area(c, "Career/Feedback"))
    before = _shape(c)
    done = r.move_all(sub, career)
    assert _tree(c) == {
        "Career": 2, "Career/Feedback": 0, "Career/Feedback 2": 1, "Team": 0, "Team/Feedback": 1,
    }  # fmt: skip
    r.undo(done)
    assert _shape(c) == before


def test_inbox_and_project_can_be_emptied(container: Container) -> None:
    c, r = container, container.note_restructure
    p = c.projects.create("Launch")
    for i in range(3):
        c.notes.create(f"i{i}")
    c.notes.create("p", home=NoteHome.PROJECT, project_id=p.id)
    before = _shape(c)
    here = Placement(NoteHome.PROJECT, project_id=p.id)
    first = r.move_all(Placement(NoteHome.INBOX), here)
    second = r.move_all(here, Placement(NoteHome.LIBRARY))
    assert (first.moved, second.moved) == (3, 4)
    r.undo(second)
    r.undo(first)
    assert _shape(c) == before


def test_a_folder_becomes_a_project_and_a_projects_notes_a_folder(container: Container) -> None:
    c, r = container, container.note_restructure
    a, b = _note(c, "a", "Launch"), _note(c, "b", "Launch/Ideas")
    old = _note(c, "old", "Launch/Ideas")
    c.note_homes.move([(old, Placement(NoteHome.ARCHIVE))])
    c.note_homes.add_view("V", NoteFilter(home=NoteHome.AREA, area_id=_area(c, "Launch")))
    c.projects.create("Launch")  # the name is taken
    before, texts = _shape(c), _texts(c)
    done = r.area_to_project(_area(c, "Launch"))
    pid = done.new_project
    assert done.name == "Launch 2" and done.moved == 2 and _tree(c) == {}
    assert _place(c, a) == _place(c, b) == Placement(NoteHome.PROJECT, project_id=pid)
    assert _place(c, old) == Placement(NoteHome.ARCHIVE, project_id=pid)
    view = c.note_homes.overview().views[0]
    assert view.filter == NoteFilter(home=NoteHome.PROJECT, project_id=pid)

    back = r.project_to_area(pid or "")
    assert _tree(c) == {"Launch 2": 2} and c.projects.find()  # the project stays
    assert r.undo(back).kept == []
    assert r.undo(done).kept == []
    assert _shape(c) == before and _texts(c) == texts


def test_undo_never_throws_away_what_is_in_use_by_now(container: Container) -> None:
    c, r = container, container.note_restructure
    n = _note(c, "a", "Launch")
    done = r.area_to_project(_area(c, "Launch"))
    c.tasks.create("Call", project_id=done.new_project)
    assert r.undo(done).kept == ["Launch"]
    assert _tree(c) == {"Launch": 1} and len(c.projects.find()) == 1

    back = r.project_to_area(done.new_project or "")
    late = c.notes.create("late", home=NoteHome.AREA, area_id=back.new_areas[0]).id
    assert r.undo(back).kept == ["Launch 2"]
    assert _place(c, late).area_id == back.new_areas[0]
    assert _place(c, n).home == NoteHome.AREA


def test_undo_after_the_folders_were_changed_again(container: Container) -> None:
    c, r = container, container.note_restructure
    n = _note(c, "n", "A/Kid")
    a, kid, b = _area(c, "A"), _area(c, "A/Kid"), _area(c, "B")
    done = r.move_area(kid, b)
    c.note_homes.update_area(kid, {"name": "Mine"})
    r.move_area(a, kid)  # where Kid came from is inside Kid now
    r.undo(done)
    assert _tree(c) == {"Mine": 1, "Mine/A": 0, "B": 0}  # to the top, with its new name
    gone = r.merge_area(b, a)
    c.notes.delete(n)
    assert r.undo(gone).missing == []


def test_undo_puts_a_note_in_the_inbox_when_its_place_is_gone(container: Container) -> None:
    c, r = container, container.note_restructure
    p = c.projects.create("P")
    n = c.notes.create("n", home=NoteHome.PROJECT, project_id=p.id).id
    done = r.move_all(Placement(NoteHome.PROJECT, project_id=p.id), Placement(NoteHome.LIBRARY))
    c.projects.delete(p.id)
    assert r.undo(done).inbox == [n]
    assert _place(c, n) == Placement(NoteHome.INBOX)


def test_conversions_undone_in_the_other_order(container: Container) -> None:
    c, r = container, container.note_restructure
    n, old = _note(c, "n", "Launch"), _note(c, "old", "Launch")
    c.note_homes.move([(old, Placement(NoteHome.ARCHIVE))])
    launch = _area(c, "Launch")
    first = r.area_to_project(launch)
    second = r.project_to_area(first.new_project or "")
    r.undo(first)  # beside the second "Launch", so it has a number
    assert _tree(c) == {"Launch": 0, "Launch 2": 1}
    back = r.undo(second)
    assert (back.inbox, back.kept, _tree(c)) == ([], [], {"Launch": 1})  # and its own name again
    assert _place(c, n) == Placement(NoteHome.AREA, area_id=launch)
    assert _place(c, old) == Placement(NoteHome.ARCHIVE, area_id=launch)


def test_a_folder_that_comes_back_beside_its_name_gets_a_number(container: Container) -> None:
    c, r = container, container.note_restructure
    n = _note(c, "n", "Top/Plan")
    top = _area(c, "Top")
    done = r.merge_area(_area(c, "Top/Plan"), _area(c, "Other"))
    c.note_homes.add_area("plan", top)
    r.undo(done)
    assert _tree(c) == {"Top": 0, "Top/plan": 0, "Top/Plan 2": 1, "Other": 0}
    assert c.note_homes.labels([n]) == {n: "Folders › Top › Plan 2"}
    gone, moved = c.note_homes.delete_area(_area(c, "Other"), None)
    _area(c, "Other")
    r.undo(Restructured(areas=gone, before=moved.before))  # Undo of deleting a folder
    assert sorted(a.name for a in c.note_homes.overview().areas if not a.parent_id) == [
        "Other", "Other 2", "Top",
    ]  # fmt: skip


def test_locked_notes_move_sealed_and_an_open_editor_still_saves(client: TestClient) -> None:
    c: Container = client.app.state.container  # type: ignore[attr-defined]
    locked, typing = _note(c, "secret", "Old"), _note(c, "typing", "Old")
    client.post(f"/api/notes/{locked}/lock", json={"password": PW})
    rev = client.get(f"/api/notes/{typing}").json()["rev"]
    texts = _texts(c)
    old, new = _area(c, "Old"), _area(c, "New")
    done = client.post(f"/api/notes/areas/{old}/merge", json={"into": new}).json()
    assert done["moved"] == 2 and _texts(c) == texts
    r = client.patch(f"/api/notes/{typing}", json={"body": "typed meanwhile", "expected_rev": rev})
    assert r.status_code == 200, r.text
    r = client.post("/api/notes/restructure/undo", json=done)
    assert r.json() == {"moved": 2, "missing": [], "kept": [], "inbox": []}
    assert client.get(f"/api/notes/{typing}").json()["body"] == "typed meanwhile"
    assert _tree(c) == {"Old": 2, "New": 0}


def test_the_api_of_every_step(client: TestClient) -> None:
    c: Container = client.app.state.container  # type: ignore[attr-defined]
    _note(c, "a", "A/Sub")
    c.note_homes.add_view("V", NoteFilter(area_id=_area(c, "A"), tags=("x",)))
    a, sub, b = _area(c, "A"), _area(c, "A/Sub"), _area(c, "B")
    p = c.projects.create("P")
    before = _shape(c)
    inside = {"home": "area", "area_id": a}
    for path, body in (
        (f"areas/{sub}/move", {"parent_id": None, "before": a}),
        (f"areas/{a}/merge", {"into": b}),
        ("move-all", {"source": inside, "to": {"home": "project", "project_id": p.id}}),
        (f"areas/{a}/project", None),
        (f"projects/{p.id}/area", {"parent_id": b}),
    ):
        r = client.post(f"/api/notes/{path}", json=body)
        assert r.status_code == 200, r.text
        assert _shape(c) != before, path
        r = client.post("/api/notes/restructure/undo", json=r.json())
        assert r.status_code == 200, r.text
        assert _shape(c) == before, path
    r = client.post(f"/api/notes/areas/{a}/move", json={"parent_id": sub})
    assert r.status_code == 422 and "itself" in r.text


@pytest.mark.parametrize("seed", range(int(os.environ.get("PPOS_RANDOM_RUNS", "2"))))
def test_no_random_sequence_loses_a_note(container: Container, seed: int) -> None:
    """Moves, merges, conversions and undos in any order: every note is there, unchanged, in
    exactly one home that exists; and undoing them all brings back exactly the start.
    A short run by day; set PPOS_RANDOM_RUNS=50 for a long one."""
    c, r, rnd = container, container.note_restructure, random.Random(seed)
    names = ["A", "B", "a", "C"]  # few names, so they often meet
    for _ in range(14):
        areas = c.note_homes.overview().areas
        parent = rnd.choice([None, *(x.id for x in areas)])
        with contextlib.suppress(ValidationError):
            c.note_homes.add_area(rnd.choice(names), parent)
    for name in ("A", "P"):
        c.projects.create(name)

    def spot() -> Placement:
        o = c.note_homes.overview()
        places = [Placement(NoteHome.INBOX), Placement(NoteHome.LIBRARY)]
        places += [Placement(NoteHome.AREA, area_id=x.id) for x in o.areas] * 2
        places += [Placement(NoteHome.PROJECT, project_id=x.id) for x in o.projects]
        return rnd.choice(places)

    for i in range(30):
        w = spot()
        n = c.notes.create(f"n{i}", home=w.home, project_id=w.project_id, area_id=w.area_id)
        if i % 5 == 0:
            c.note_homes.move([(n.id, Placement(NoteHome.ARCHIVE))])
    for _ in range(3):
        c.note_homes.add_view("v", NoteFilter(area_id=spot().area_id))
    texts, shapes, done = _texts(c), [_shape(c)], []

    def check() -> None:
        assert _texts(c) == texts
        o = c.note_homes.overview()
        tree, projects = AreaTree(o.areas), {p.id for p in c.projects.find(include_archived=True)}
        assert all(len(tree.trail(x.id)) <= MAX_AREA_DEPTH for x in o.areas)
        assert all(x.parent_id is None or x.parent_id in tree.by_id for x in o.areas)
        for _id, home, project, area in _shape(c)[1]:
            assert (home == "project") <= (project in projects)
            assert (home == "area") <= (area in tree.by_id)
            assert project is None or project in projects
            assert area is None or area in tree.by_id
            assert home in ("project", "archive") or project is None
            assert home in ("area", "archive") or area is None
        assert sum(o.counts.by_home.values()) == len(texts)

    steps = 0
    for _ in range(70):
        o = c.note_homes.overview()
        pick = lambda: rnd.choice([x.id for x in o.areas] or ["none"])  # noqa: E731, B023
        order = rnd.choice([None, pick()])
        try:
            match rnd.randrange(7):
                case 0 | 1:
                    how = rnd.choice(["refuse", "merge", "keep"])
                    to = rnd.choice([None, pick(), pick()])
                    step = r.move_area(pick(), to, order, how)  # type: ignore[arg-type]
                case 2:
                    step = r.merge_area(pick(), pick())
                case 3:
                    step = r.move_all(spot(), spot(), rnd.random() < 0.7)
                case 4 if rnd.random() < 0.4:
                    step = r.area_to_project(pick())
                case 5 if o.projects:
                    step = r.project_to_area(rnd.choice(o.projects).id, rnd.choice([None, pick()]))
                case _ if done:
                    r.undo(done.pop())
                    shapes.pop()
                    assert _shape(c) == shapes[-1]
                    continue
                case _:
                    continue
        except (ValidationError, NotFoundError):
            assert _shape(c) == shapes[-1]  # refused: nothing happened
            continue
        done.append(step)
        shapes.append(_shape(c))
        steps += 1
        check()
    assert steps > 10
    while done:
        r.undo(done.pop())
        shapes.pop()
        assert _shape(c) == shapes[-1]
    check()
