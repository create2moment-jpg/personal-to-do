"""The page of a review or dialogue (B-180) is for that conversation: nothing that collects notes
by a person, a project or a mention lists it, and the local model reads none of it. The owner's
own search finds it."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import suppress
from datetime import date
from typing import Any

import pytest

from ppos.ai.provider import AIOutputError
from ppos.ai.runtime import LLMConfig
from ppos.application.ask import _Seen
from ppos.application.ask_veil import Veil
from ppos.application.ports import NoteQuery
from ppos.bootstrap import Container, build_container
from ppos.domain.ask import Look
from ppos.domain.book import NodeKind
from ppos.domain.note_homes import NoteHome, Placement
from ppos.infrastructure.config import Settings
from ppos.infrastructure.jobs import InlineJobRunner
from ppos.shared.clock import FixedClock
from ppos.shared.errors import ValidationError
from tests.conftest import NOW
from tests.integration.test_assistant import server  # noqa: F401 - the fake local model
from tests.integration.test_dialogues import bring, occasion, person


@pytest.fixture
def c(settings: Settings, clock: FixedClock) -> Container:
    return build_container(settings, clock, jobs=InlineJobRunner())


class Sent(list[str]):
    """Everything any way of asking the model was given."""

    def holds(self, word: str) -> bool:
        return any(word.lower() in x.lower() for x in self)


@pytest.fixture
def sent(c: Container, server: str, monkeypatch: pytest.MonkeyPatch) -> Iterator[Sent]:  # noqa: F811
    c.ai.apply(LLMConfig(enabled=True, base_url=server, embedding_model="fake-embed"))
    out = Sent()
    generate, stream, embed = c.ai.generate, c.ai.stream, c.ai.embed

    def spy_generate(system: str, user: str, **kw: Any) -> Any:
        out.append(user)
        return generate(system, user, **kw)

    def spy_stream(system: str, user: str, **kw: Any) -> Any:
        out.append(user)
        return stream(system, user, **kw)

    def spy_embed(texts: list[str]) -> Any:
        out.extend(texts)
        return embed(texts)

    monkeypatch.setattr(c.ai, "generate", spy_generate)
    monkeypatch.setattr(c.ai, "stream", spy_stream)
    monkeypatch.setattr(c.ai, "embed", spy_embed)
    yield out


def made_page(c: Container) -> tuple[str, str, str]:
    """A page that names Ana, links to her note and holds agreements. (person, occasion, note)"""
    pid = person(c, "Ana")
    c.notes.create(title="Ana", body="About Ana.")
    ident = occasion(c, date(2026, 12, 1), title="Zqxtitle talk", person_id=pid)
    bring(c, ident, "Mentoring [[Ana]] zqxbody", changed="I decided to mentor Ana")
    c.dialogues.keep_field(ident, "agree", "[ ] Ana pairs with me on zqxbody {important}")
    note = c.dialogues.make_page(ident).note
    added = "\n## Decisions\n\n- [ ] {important} Ana: mentoring zqxbody\n"
    c.notes.update(note.id, {"body": note.body + added})
    return pid, ident, note.id


def plain_page(c: Container, pid: str) -> str:
    """Another page: it names Ana in plain words only, and lies in the Inbox."""
    ident = occasion(c, date(2026, 12, 2), title="Zqxtitle second", person_id=pid)
    bring(c, ident, "Ana zqxbody")
    return c.dialogues.make_page(ident).note.id


def test_nothing_that_collects_by_person_project_or_mention_lists_the_page(c: Container) -> None:
    pid, ident, note = made_page(c)
    plain = plain_page(c, pid)
    project = c.projects.create("Research")
    c.note_homes.move([(note, Placement(NoteHome.PROJECT, project.id))])
    ana = next(n for n in c.notes.find(NoteQuery()) if n.title == "Ana")

    def check() -> None:
        assert [n["id"] for n in c.people.detail(pid).notes if n["id"] in (note, plain)] == []
        found = c.notes.connections(ana.id)
        listed = [x["note_id"] for x in [*found["backlinks"], *found["unlinked"]]]
        assert note not in listed and plain not in listed
        assert not [e for e in c.notes.graph()["edges"] if note in (e["source"], e["target"])]
        assert c.open_points.list(pid).notes == []
        mine = next(n for n in c.open_points.list().notes if n.note_id == note)
        assert mine.project_id is None and all(not p.people for p in mine.points)
        marked = [n for n in c.note_marks.list().notes if n.note_id == note]
        assert marked and all(not line.people for line in marked[0].lines)
        shown = c.project_page.page(project.id)
        assert shown.notes_total == 0 and shown.notes == []
        assert "zqx" not in str(c.project_page.activity(project.id)).lower()
        offered = [i.id for i in c.note_tidy.queue().items]
        assert note not in offered and plain not in offered

    check()
    c.notes.update(plain, {"tags": []})
    c.dialogues.delete(ident)  # the page stays a note; what it is does not change
    c.notes.update(note, {"tags": []})
    check()


def test_the_model_is_given_nothing_of_the_page(c: Container, sent: Sent) -> None:
    _pid, _ident, note = made_page(c)
    control = c.notes.create(title="Plan", body="I decided on mentoring ordinarily. Ana.").id
    meeting = c.meetings.log_call("Zq one to one", NOW, 30, ["Ana"])
    board = c.boards.create("Party")
    c.boards.apply_changes(
        board.id,
        [
            {"id": "a", "kind": "sticky", "text": "tacos", "x": 0, "y": 0, "w": 90, "h": 90},
            {"id": "b", "kind": "sticky", "text": "cakes", "x": 0, "y": 99, "w": 90, "h": 90},
            {"id": "c", "kind": "sticky", "text": "music", "x": 0, "y": 200, "w": 90, "h": 90},
            {"id": "n", "kind": "card", "ref_type": "note", "ref_id": note, "x": 0, "y": 300},
        ],
        [],
    )

    # search by meaning: what is embedded, at once and after a change
    c.assistant.index()
    with c.uow() as uow:
        assert f"note:{note}" not in c.assistant._current(uow, [f"note:{note}"])
    assert sent.holds("ordinarily")
    # ask: the sources, the decisions, the notes of today
    for question in (
        "what did I decide about mentoring",
        "what did I write today about mentoring",
    ):
        answer = c.assistant.ask(question)
        assert note not in [s.id for s in answer.sources]
        assert control in [s.id for s in answer.sources]
    # ask's lookups
    with c.uow.read() as uow:
        seen = _Seen(Veil(uow))
    for look in (Look("search", "mentoring"), Look("note", "Zqxtitle"), Look("open", "Ana")):
        _label, rows = c.ask._look(look, seen)
        assert note not in [r.id for r in rows], look
    assert note not in [r.id for r in c.ask._open_points("", seen.veil)[1]]
    assert note not in [r.id for r in c.ask._marked()]
    # prepare: not offered, not taken, not in a meeting's
    assert note not in [n["id"] for n in c.ask.choices()["notes"]]
    assert "not given to the model" in str(list(c.ask.prepare("notes", note_ids=[note])))
    list(c.ask.prepare("meeting", meeting_id=meeting.id))
    list(c.ask.prepare("week"))
    # writing help, on the page or from a card of it
    with pytest.raises(ValidationError, match="not given to the model"):
        c.assistant.rewrite("zqxbody text", "shorter", note)
    book = c.book.create_book("Prompts").id
    prompt = c.book.create_node(book, NodeKind.PAGE, "Sum up", body="Sum this up")
    with pytest.raises(ValidationError, match="not given to the model"):
        list(c.prompt_run.run(note, prompt.id, {}, "zqxbody text"))
    # minutes of the meeting it was linked to
    with c.uow() as uow:
        uow.meetings.link_note(meeting.id, note)
        uow.commit()
    draft = c.minutes.draft(note)
    assert draft is not None and draft.model is False
    with pytest.raises(ValidationError, match="not given to the model"):
        c.minutes.summary(note)
    with suppress(AIOutputError):  # the stand-in's answer: what was sent is what counts
        c.brainstorm.themes(board.id, None, ["a", "b", "c", "n"])
    assert sent.holds("tacos")
    assert not sent.holds("zqxbody") and not sent.holds("zqxtitle"), [
        x for x in sent if "zqx" in x.lower()
    ]
    # the owner's own search finds it
    assert note in [s.id for s in c.assistant.search("zqxbody", 8)[0]]
