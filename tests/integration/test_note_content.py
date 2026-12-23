"""Moving text between notes: nothing is lost, a conflict changes nothing, Undo is exact (B-098)."""

import os
import random
import sqlite3
from typing import Any

import pytest
from fastapi.testclient import TestClient

from ppos.application.note_content import ContentMove, ContentMoved
from ppos.bootstrap import Container
from ppos.domain.note_content import insert, lost_words, words
from ppos.shared.errors import ConflictError, GoneError, LockedError, NotFoundError, ValidationError

PW = "correct horse"
BLOCKS = [
    "Plain {n} with **bold** and [a link](https://example.org/{n}).",
    "![picture {n}](/api/notes/files/pic{n}.png)",
    "- [ ] open {n}\n- [x] done {n}\n    - [ ] under {n}",
    "- point {n}\n- other {n}",
    "1. first {n}\n2. second {n}",
    "> [!tip]- Callout {n}\n> text {n}\n>\n> - in it {n}",
    "| a{n} | b |\n| --- | --- |\n| [[Other\\|x{n}]] | 2 |",
    "```sh\n# not a heading {n}\n\necho {n}\n```",
    "## Heading {n}\n\nunder it {n}",
    "<!-- comment {n} -->",
]


def _rows(c: Container) -> list[tuple[Any, ...]]:
    """Every note and version, as stored: a refused step must leave all of it alone."""
    with sqlite3.connect(c.settings.db_path) as db:
        return [
            *db.execute("SELECT * FROM notes ORDER BY id"),
            *db.execute("SELECT * FROM note_versions ORDER BY note_id, version"),
        ]


def _body(c: Container, note_id: str) -> str:
    return c.notes.get(note_id).body


def _ask(c: Container, source: str, piece: str, target: str | None, **more: Any) -> ContentMove:
    """What the editor sends: the source's text without the piece, and the revisions it saw."""
    note = c.notes.get(source)
    left = note.body.replace(piece, more.get("link", ""), 1)
    return ContentMove(**{
        "source_id": source, "source_rev": note.rev, "piece": piece, "left": left,
        "target_id": target, "target_rev": c.notes.get(target).rev if target else None, **more,
    })  # fmt: skip


def _move(c: Container, source: str, piece: str, target: str | None, **more: Any) -> ContentMoved:
    return c.note_content.move(_ask(c, source, piece, target, **more))


def test_random_moves_keep_every_word_in_exactly_one_note(container: Container) -> None:
    c = container
    for seed in range(int(os.environ.get("PPOS_RANDOM_RUNS", "3"))):
        rng = random.Random(seed)
        texts: list[list[str]] = [
            [rng.choice(BLOCKS).format(n=f"w{seed}x{i}x{k}") for k in range(8)] for i in range(2)
        ]
        notes = [
            c.notes.create(f"N{seed} {i}", "\n\n".join(t) + "\n").id for i, t in enumerate(texts)
        ]
        whole = words("\n\n".join(texts[0] + texts[1]))
        for _ in range(12):
            a = rng.choice([0, 1])
            if not texts[a]:
                continue
            block = texts[a][k := rng.randrange(len(texts[a]))]
            before = [_body(c, n) for n in notes]
            there = c.note_content.outline(notes[1 - a]).headings
            under = rng.choice([None, *range(len(there))])
            rest = texts[a][:k] + texts[a][k + 1 :]
            ask = _ask(c, notes[a], block, notes[1 - a], under=under, left="\n\n".join(rest))
            done = c.note_content.move(ask)
            after = [_body(c, n) for n in notes]
            assert block in after[1 - a] and block not in after[a]
            assert words(after[0]) + words(after[1]) == whole
            if rng.random() < 0.4:
                c.note_content.undo(done.undo)
                assert [_body(c, n) for n in notes] == before
            else:
                texts[a] = rest
                texts[1 - a].append(block)
    for note in notes:  # every text on the way is in the history
        assert _body(c, note) in [v.body for v in c.notes.versions(note)]


@pytest.mark.parametrize("crlf", [False, True])
def test_the_rest_of_the_other_note_stays_byte_for_byte(crlf: bool) -> None:
    body = "\ufeff---\ntags: [a]\n# no heading\n---\n# One\n\ntext  \n\n"
    body += "## Sub\n\n* odd  list\n\n# Two\n\nend\n"
    body = body.replace("\n", "\r\n") if crlf else body
    nl = "\r\n" if crlf else "\n"
    assert insert(body, "new") == body + nl + "new" + nl
    text = insert(body, "new", 0)  # with the text of One, before its sub-heading
    assert text == body.replace(f"text  {nl}", f"text  {nl}{nl}new{nl}")
    text = insert(body, "## Next\n\nx", 0)  # a section goes after the sub-headings
    assert text == body.replace(f"list{nl}", f"list{nl}{nl}## Next{nl}{nl}x{nl}")
    assert insert("---\na: b\n---\n", "x") == "---\na: b\n---\n\nx\n"
    assert insert("", "a\n") == "a"
    assert insert("- [ ] a\n", "- [x] b") == "- [ ] a\n- [x] b\n"
    assert insert("- a\n", "- [ ] b") == "- a\n\n- [ ] b\n"
    assert insert("a  \n \n\n# B\n\n\n", "x") == "a  \n \n\n# B\n\nx\n\n\n"
    assert insert("# A\n\na \n\n\n\n# B\n", "x", 0) == "# A\n\na \n\nx\n\n\n\n# B\n"
    assert insert("One\n===\na\nTwo\n---\nb", "x", 0) == "One\n===\n\nx\n\na\nTwo\n---\nb"
    for bad in ("```\nopen", "a\n\n<!-- open"):
        with pytest.raises(ValidationError, match="never closed"):
            insert(bad, "x")
    assert not insert("", "---\n\na\n\n---").startswith("---")


def test_a_conflict_or_a_lost_word_changes_nothing(container: Container) -> None:
    c = container
    a, b = c.notes.create("A", "keep\n\nmove me\n").id, c.notes.create("B", "there\n").id
    for changed in (a, b):
        ask = _ask(c, a, "move me", b)
        c.notes.update(changed, {"body": _body(c, changed) + "\nmore\n"})
        rows = _rows(c)
        with pytest.raises(ConflictError):
            c.note_content.move(ask)
        assert _rows(c) == rows
    rows = _rows(c)
    with pytest.raises(ValidationError, match="would be missing"):
        _move(c, a, "move me", b, left="keep\n")  # "more" is in neither
    with pytest.raises(NotFoundError):
        c.note_content.move(ContentMove(a, c.notes.get(a).rev, "x", target_id="gone"))
    with pytest.raises(ValidationError):
        _move(c, a, "move me", b, under=3)
    with pytest.raises(ValidationError):
        _move(c, a, "move me", a)
    assert _rows(c) == rows
    assert lost_words("a &amp; b\n1. c", "a & b", "2. c") == []


def test_undo_is_refused_once_a_note_was_changed(container: Container) -> None:
    c = container
    a, b = c.notes.create("A", "keep\n\nmove me\n").id, c.notes.create("B", "there\n").id
    for changed in (a, b):
        done = _move(c, a, "move me", b)
        c.notes.update(changed, {"body": _body(c, changed) + "\nlater\n"})
        rows = _rows(c)
        with pytest.raises(ConflictError, match="nothing was undone"):
            c.note_content.undo(done.undo)
        assert _rows(c) == rows
        assert "keep\n\nmove me\n" in [v.body for v in c.notes.versions(a)]
        c.notes.update(a, {"body": "keep\n\nmove me\n"})


def test_a_new_note_and_a_copy(container: Container) -> None:
    c = container
    a = c.notes.create("A", "keep\n\n## Part\n\ntext\n").id
    done = _move(c, a, "## Part\n\ntext", None, title="Part", link="[[Part]]")
    assert (_body(c, a), done.target.title) == ("keep\n\n[[Part]]\n", "Part")
    assert done.target.body == "## Part\n\ntext"
    with pytest.raises(ConflictError, match="already"):
        _move(c, a, "keep", None, title="part")
    c.note_content.undo(done.undo)
    assert _body(c, a) == "keep\n\n## Part\n\ntext\n"
    with pytest.raises(NotFoundError):
        c.notes.get(done.target.id)
    assert [n["id"] for n in c.notes.trashed()] == [done.target.id]
    b, rev = c.notes.create("B").id, c.notes.get(a).rev
    copied = _move(c, a, "keep", b, left=None)
    assert (_body(c, b), c.notes.get(a).rev) == ("keep", rev)
    c.note_content.undo(copied.undo)
    assert (_body(c, b), c.notes.get(a).rev) == ("", rev)


def test_links_to_a_moved_heading_follow_it_and_come_back(container: Container) -> None:
    c = container
    a = c.notes.create("A", "[[A#Plan B]]\n\n## Plan B\n\ntext\n\n## Stays\n").id
    b = c.notes.create("B", "see [[A#plan b|there]]\n\n## Stays\n").id
    text = "[[a#Plan B|it]] [[A#Stays]] [[A]] `[[A#Plan B]]`\n\n| [[A#Plan B\\|x]] |\n"
    other = c.notes.create("Other", text).id
    c.locks.setup(PW)
    c.notes.lock(c.notes.create("Secret", "[[A#Plan B]]").id)
    done = _move(c, a, "## Plan B\n\ntext", b)
    assert (done.links_updated, done.links_kept, done.links_locked) == (1, 0, 1)
    assert _body(c, other) == (
        "[[B#Plan B|it]] [[A#Stays]] [[A]] `[[A#Plan B]]`\n\n| [[B#Plan B\\|x]] |\n"
    )
    assert _body(c, a).startswith("[[B#Plan B]]")
    assert _body(c, b).startswith("see [[B#plan b|there]]")
    c.note_content.undo(done.undo)
    assert _body(c, other) == text
    assert _body(c, a).startswith("[[A#Plan B]]")
    # B has that heading by now: which one a link means would change, so it is left and counted
    c.notes.update(b, {"body": "## Plan B\n"})
    done = _move(c, a, "## Plan B\n\ntext", b)
    assert (done.links_updated, done.links_kept, _body(c, other)) == (0, 1, text)


def test_locked_notes(container: Container) -> None:
    c = container
    c.locks.setup(PW)
    secret = c.notes.create("S", "keep\n\nhushhush\n", locked=True).id
    b = c.notes.create("B", "open text\n").id
    ask = _ask(c, secret, "hushhush", b)
    rows = _rows(c)
    with pytest.raises(ValidationError, match="allow_locked"):
        c.note_content.move(ask)
    with pytest.raises(ValidationError, match="would be missing") as told:
        _move(c, secret, "keep", b, left="keep", allow_locked=True)
    assert "hush" not in str(told.value)
    c.locks.lock()
    into = ContentMove(
        b, c.notes.get(b).rev, "open text", "", target_id=secret, target_rev=ask.source_rev
    )
    for closed in (ask, into):
        with pytest.raises(LockedError):
            c.note_content.move(closed)
    assert _rows(c) == rows
    c.locks.unlock(PW)
    done = _move(c, secret, "hushhush", None, title="T")  # a new note from it is locked too
    into = _move(c, b, "open text", secret)
    assert done.target.locked and into.target.locked
    assert _body(c, secret) == "keep\n\nopen text\n\n\n"
    assert _body(c, done.target.id) == "hushhush"
    assert "hushhush" not in str(_rows(c))
    with sqlite3.connect(c.settings.db_path) as db:
        assert "hushhush" not in "\n".join(db.iterdump())
    c.locks.lock()
    with pytest.raises(LockedError):
        c.note_content.undo(into.undo)
    c.locks.unlock(PW)
    c.note_content.undo(into.undo)
    assert (_body(c, b), _body(c, secret)) == ("open text\n", "keep\n\n\n")
    done = _move(c, secret, "keep", b, allow_locked=True)
    assert _body(c, b) == "open text\n\nkeep\n"


def test_sent_again_after_a_lost_answer_it_is_done_once(container: Container) -> None:
    c = container
    a, b = c.notes.create("A", "keep\n\nmove me\n").id, c.notes.create("B", "there\n").id
    for target in (b, None):
        ask = _ask(c, a, "move me", target, key=f"k{target}", title="New")
        done = c.note_content.move(ask)
        rows = _rows(c)
        again = c.note_content.move(ask)
        assert (again, _rows(c)) == (done, rows)
        c.note_content.undo(again.undo)
        rows = _rows(c)
        assert c.note_content.undo(again.undo) == 0
        assert _rows(c) == rows
        assert _body(c, a) == "keep\n\nmove me\n"
    copy = _ask(c, a, "keep", b, left=None, key="c")
    c.note_content.move(copy)
    c.note_content.move(copy)
    assert _body(c, b) == "there\n\nkeep\n"
    c.notes.delete(b)
    with pytest.raises(GoneError, match="deleted note"):  # it was done: never "nothing was moved"
        c.note_content.move(copy)


def test_over_the_api(client: TestClient) -> None:
    a = client.post("/api/notes", json={"title": "A", "body": "one\n\ntwo\n"}).json()
    b = client.post("/api/notes", json={"title": "B", "body": "# H\n\nx\n\n# I\n"}).json()
    o = client.get(f"/api/notes/{b['id']}/outline").json()
    assert o["headings"] == [{"level": 1, "text": "H"}, {"level": 1, "text": "I"}]
    ask = {
        "source_id": a["id"], "source_rev": a["rev"], "piece": "two", "left": "one\n",
        "target_id": b["id"], "target_rev": o["rev"], "under": 0,
    }  # fmt: skip
    done = client.post("/api/notes/content/move", json=ask).json()
    assert done["target"]["body"] == "# H\n\nx\n\ntwo\n\n# I\n"
    assert client.post("/api/notes/content/move", json=ask).status_code == 409
    assert client.post("/api/notes/content/undo", json=done["undo"]).status_code == 200
    assert client.get(f"/api/notes/{b['id']}").json()["body"] == b["body"]
    assert client.post("/api/notes/content/undo", json=done["undo"]).status_code == 409


def test_text_from_outside_goes_at_the_end_once_and_can_be_undone(container: Container) -> None:
    c = container
    target = c.notes.create(title="Log", body="first\n")
    done = c.note_content.add(target.id, target.rev, "from the pad\n", "k1")
    assert done.target.body.startswith("first\n\nfrom the pad")
    again = c.note_content.add(target.id, target.rev, "from the pad\n", "k1")  # answer was lost
    assert again.target.body == done.target.body and again.undo == done.undo
    with pytest.raises(ConflictError):
        c.note_content.add(target.id, target.rev, "more", "k2")  # an old revision
    with pytest.raises(ValidationError):
        c.note_content.add(target.id, done.target.rev, "  \n")
    c.note_content.undo(done.undo)
    assert c.notes.get(target.id).body == "first\n"


def test_a_lost_answer_for_a_note_deleted_since_says_so(container: Container) -> None:
    c = container
    target = c.notes.create("Gone soon", "first\n")
    c.note_content.add(target.id, target.rev, "text", "k")
    c.notes.delete(target.id)
    with pytest.raises(GoneError, match="deleted since"):
        c.note_content.add(target.id, target.rev, "text", "k")
