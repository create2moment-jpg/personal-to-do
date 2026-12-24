from unittest.mock import ANY

import pytest
from fastapi.testclient import TestClient

from ppos.bootstrap import Container
from ppos.domain.notes import NoteKind


def test_backlinks_rename_and_graph(container: Container) -> None:
    n = container.notes
    target = n.create(title="Hybrid retrieval", body="# Decision\nUse RRF.\n## Risks\n")
    a = n.create(title="Standup", body="Discussed [[Hybrid retrieval]] and [[Ghost idea]].")
    b = n.create(title="Retro", body="Hybrid retrieval took longer than planned.")

    conn = n.connections(target.id)
    assert [x["title"] for x in conn["backlinks"]] == ["Standup"]
    assert "Discussed" in conn["backlinks"][0]["snippets"][0]
    assert [x["title"] for x in conn["unlinked"]] == ["Retro"]
    assert conn["outline"] == [{"level": 1, "text": "Decision"}, {"level": 2, "text": "Risks"}]
    out = n.connections(a.id)["outgoing"]
    assert [(o["title"], o["note_id"]) for o in out] == [
        ("Hybrid retrieval", target.id),
        ("Ghost idea", None),
    ]

    linked = n.link_mention(target.id, b.id)
    assert linked.body.startswith("[[Hybrid retrieval]] took longer")
    assert {x["title"] for x in n.connections(target.id)["backlinks"]} == {"Standup", "Retro"}

    renamed = n.update(target.id, {"title": "Hybrid search"})
    assert renamed.links_updated == 2
    assert n.get(a.id).body == "Discussed [[Hybrid search]] and [[Ghost idea]]."
    assert n.get(b.id).body.startswith("[[Hybrid search]]")
    assert len(n.versions(a.id)) >= 2  # the rewrite is a new, undoable version

    g = n.graph()
    ids = {node["id"] for node in g["nodes"]}
    assert {target.id, a.id, b.id, "ghost:ghost idea"} <= ids
    assert {"source": a.id, "target": target.id} in g["edges"]
    local = n.graph(target.id)
    assert {node["id"] for node in local["nodes"]} == {target.id, a.id, b.id}


def test_templates(container: Container) -> None:
    n = container.notes
    tpl = n.create(
        title="1:1 template",
        body="# {{title}}\nDate: {{date}} ({{weekday}})\n- [ ] Follow-ups",
        kind=NoteKind.TEMPLATE,
        tags=["template", "one-on-one"],
    )
    note = n.from_template(tpl.id, "1:1 with Priya")
    assert note.title == "1:1 with Priya" and note.kind == NoteKind.GENERAL
    assert note.body.startswith("# 1:1 with Priya\nDate: 2026-11-24 (Tuesday)")
    assert note.tags == ["one-on-one"]


def test_wikilink_api(client: TestClient) -> None:
    t = client.post("/api/notes", json={"title": "Eval harness", "body": "x"}).json()
    s = client.post("/api/notes", json={"title": "Plan", "body": "see [[Eval harness]]"}).json()
    titles = client.get("/api/notes/titles").json()
    assert {x["title"] for x in titles} >= {"Eval harness", "Plan"}
    conn = client.get(f"/api/notes/{t['id']}/connections").json()
    assert conn["backlinks"][0]["note_id"] == s["id"]
    graph = client.get("/api/notes/graph").json()
    assert {"source": s["id"], "target": t["id"]} in graph["edges"]
    r = client.patch(f"/api/notes/{t['id']}", json={"title": "Eval suite"}).json()
    assert r["links_updated"] == 1
    assert client.get(f"/api/notes/{s['id']}").json()["body"] == "see [[Eval suite]]"


def test_board_embeds_are_not_note_links(container: Container) -> None:
    n = container.notes
    note = n.create(title="Retro notes", body="See [[board:Sprint 12 retro]] and [[Ideas]].")
    out = n.connections(note.id)["outgoing"]
    assert [o["title"] for o in out] == ["Ideas"]
    assert not any(str(x["id"]).startswith("ghost:board") for x in n.graph()["nodes"])


def test_a_title_no_link_can_hold_leaves_the_links_and_the_next_rename_takes_them(
    container: Container,
) -> None:
    n = container.notes
    target = n.create(title="New page", body="x")
    source = n.create(title="Index", body="See [[New page]] and [[new page#Top|here]].")
    for title in ("New [name] page", "New [name] page 2", "a|b"):
        saved = n.update(target.id, {"title": title})
        assert (saved.links_updated, saved.links_why) == (0, "unlinkable"), title
        assert n.get(source.id).body == "See [[New page]] and [[new page#Top|here]]."
    saved = n.update(target.id, {"title": "Kitchen"})
    assert (saved.links_updated, saved.links_why) == (1, "")
    assert n.get(source.id).body == "See [[Kitchen]] and [[Kitchen#Top|here]]."
    # and the old name is forgotten: a later note of that name keeps its links
    n.create(title="New page", body="y")
    other = n.create(title="Other", body="[[New page]]")
    n.update(target.id, {"title": "Bathroom"})
    assert n.get(other.id).body == "[[New page]]"


def test_a_kept_link_name_that_another_note_has_by_now_is_that_notes(
    container: Container,
) -> None:
    n = container.notes
    target = n.create(title="Plan", body="x")
    source = n.create(title="Index", body="[[Plan]]")
    n.update(target.id, {"title": "Plan [old]"})
    n.create(title="Plan", body="the new one")
    saved = n.update(target.id, {"title": "Archive"})
    assert saved.links_updated == 0
    assert n.get(source.id).body == "[[Plan]]"


def test_a_locked_note_keeps_no_earlier_title_for_its_links(container: Container) -> None:
    n = container.notes
    container.locks.setup("correct horse")
    target = n.create(title="Quillfeather", body="x")
    n.create(title="Index", body="[[Quillfeather]]")
    n.update(target.id, {"title": "[1]"})
    with container.uow.read() as uow:
        assert uow.settings.kept_links()["of"] == {target.id: {"Quillfeather": [ANY]}}
    n.lock(target.id)
    with container.uow.read() as uow:
        assert "uillfeather" not in str(uow.settings.kept_links())


# the earlier name follows only into notes whose link meant this one when the rename went wrong


def _rename(c: Container, note_id: str, title: str) -> None:
    c.notes.update(note_id, {"title": title})


@pytest.mark.parametrize("how", ["made", "renamed", "restored", "copied"])
def test_the_earlier_name_is_forgotten_when_another_note_gets_it(
    container: Container, how: str
) -> None:
    c = container
    other = c.notes.create(title="Alpha" if how == "restored" else "Other", body="b").id
    if how == "restored":
        c.notes.delete(other)
    a = c.notes.create(title="Alpha", body="a").id
    source = c.notes.create(title="S", body="[[Alpha]]").id
    _rename(c, a, "Alpha [x]")
    if how == "made":
        other = c.notes.create(title="alpha", body="b").id
    elif how == "renamed":
        _rename(c, other, "Alpha")
    elif how == "copied":
        other = c.notes.create_once("k", "Alpha", "b").id
    else:
        c.notes.restore_deleted(other)
    c.notes.delete(other)  # even when it is gone again
    _rename(c, a, "Gamma")
    assert c.notes.get(source).body == "[[Alpha]]"


def test_a_link_written_after_the_rename_is_not_taken_along(container: Container) -> None:
    c = container
    a = c.notes.create(title="Alpha", body="a").id
    stays = c.notes.create(title="Stays", body="[[Alpha]]").id
    edited = c.notes.create(title="Edited", body="[[Alpha]]").id
    _rename(c, a, "Alpha [x]")
    c.notes.update(edited, {"body": "no link any more"})
    c.notes.update(edited, {"body": "to write one day: [[Alpha]]"})
    later = c.notes.create(title="Plan", body="one day: [[Alpha]]").id
    _rename(c, a, "Alpha | two")  # a second bad one adds nobody
    _rename(c, a, "Gamma")
    assert c.notes.get(stays).body == "[[Gamma]]"
    assert c.notes.get(edited).body == "to write one day: [[Alpha]]"
    assert c.notes.get(later).body == "one day: [[Alpha]]"


@pytest.mark.parametrize("first", ["a", "b"])
def test_two_notes_that_left_one_name_badly(container: Container, first: str) -> None:
    c = container
    a = c.notes.create(title="Alpha", body="a").id
    for_a = c.notes.create(title="S", body="for A: [[Alpha]]").id
    _rename(c, a, "Alpha [x]")
    b = c.notes.create(title="Alpha", body="b").id
    for_b = c.notes.create(title="S2", body="for B: [[Alpha]]").id
    _rename(c, b, "Alpha [y]")
    for which in (first, "b" if first == "a" else "a"):
        _rename(c, a if which == "a" else b, "Gamma" if which == "a" else "Bravo")
    assert c.notes.get(for_a).body == "for A: [[Alpha]]"
    assert c.notes.get(for_b).body == "for B: [[Bravo]]"


def test_the_note_back_from_the_trash_still_takes_its_links(container: Container) -> None:
    c = container
    a = c.notes.create(title="Alpha", body="a").id
    source = c.notes.create(title="S", body="[[Alpha]]").id
    _rename(c, a, "Alpha [x]")
    c.notes.delete(a)
    c.notes.restore_deleted(a)
    _rename(c, a, "Gamma")
    assert c.notes.get(source).body == "[[Gamma]]"


def test_a_note_locked_and_opened_again_without_the_link_is_left(container: Container) -> None:
    c = container
    c.locks.setup("correct horse")
    a = c.notes.create(title="Alpha", body="a").id
    source = c.notes.create(title="S", body="[[Alpha]]").id
    _rename(c, a, "Alpha [x]")
    c.notes.lock(source)
    c.notes.update(source, {"body": "gone"})
    c.notes.remove_lock(source)
    c.notes.update(source, {"body": "new: [[Alpha]]"})
    _rename(c, a, "Gamma")
    assert c.notes.get(source).body == "new: [[Alpha]]"
