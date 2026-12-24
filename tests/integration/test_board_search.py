"""B-061: board text in the Assistant and in search by meaning."""

import time
from collections.abc import Iterator
from contextlib import contextmanager
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi.testclient import TestClient

from ppos.ai.runtime import LLMConfig
from ppos.application.assistant import SEARCHABLE
from ppos.bootstrap import Container, build_container
from ppos.domain.assistant import pack
from ppos.infrastructure.backup import create_backup
from ppos.infrastructure.config import Settings
from ppos.infrastructure.jobs import InlineJobRunner
from ppos.infrastructure.sqlite_boards import SqliteBoardRepository
from ppos.shared.clock import FixedClock
from tests.integration.test_assistant import server  # noqa: F401 - the fake local model

PW = "correct horse"


@pytest.fixture
def c(settings: Settings, clock: FixedClock) -> Container:
    return build_container(settings, clock, jobs=InlineJobRunner())


@pytest.fixture
def ai(c: Container, server: str) -> Iterator[Container]:  # noqa: F811
    c.ai.apply(LLMConfig(enabled=True, base_url=server, embedding_model="fake-embed"))
    yield c
    c.assistant.board_changes.clear()


def _board(c: Container, title: str = "Launch plan") -> str:
    b = c.boards.create(title)
    c.boards.apply_changes(
        b.id,
        [
            {"id": "f1", "kind": "frame", "text": "Risks", "x": 0, "y": 0, "w": 500, "h": 400},
            {"id": "s1", "kind": "sticky", "text": "Mentoring the interns takes two days",
             "x": 20, "y": 20, "w": 100, "h": 100},
            {"id": "s2", "kind": "sticky", "text": "Venue deposit is 900 euros",
             "x": 900, "y": 20, "w": 100, "h": 100},
            {"id": "t1", "kind": "table", "text": "City\tCost\nLisbon\t1200", "x": 900, "y": 300},
            {"id": "d1", "kind": "drawing", "text": "1,2 3,4", "x": 0, "y": 900},
        ],
        [],
    )  # fmt: skip
    return b.id


def _keys(c: Container) -> set[str]:
    with c.uow.read() as uow:
        return {k for k in uow.embeddings.hashes("fake-embed") if k.startswith("board:")}


def _found(c: Container, q: str) -> list[str]:
    return [s.id for s in c.assistant.search(q)[0] if s.kind == "board"]


def test_word_search_cites_the_item_and_its_board(c: Container) -> None:
    bid = _board(c)
    src = c.assistant.search("venue deposit")[0][0]
    assert (src.kind, src.id) == ("board", f"{bid}~s2")
    assert src.link == f"boards/{bid}~s2"
    assert src.title == "Launch plan › Venue deposit is 900 euros"
    assert "900 euros" in src.text and src.via == ["keyword"]
    # the frame an item is in says what it is about
    assert 'in "Risks"' in c.assistant.search("interns")[0][0].text
    # words spread over several items still lead to those items
    assert set(_found(c, "interns venue")) == {f"{bid}~s1", f"{bid}~s2"}
    assert _found(c, "Lisbon") == [f"{bid}~t1"]
    # only the name matches: the board itself
    assert _found(c, "launch") == [bid]


def test_one_board_never_crowds_out_the_notes(c: Container) -> None:
    b = c.boards.create("Many")
    c.boards.apply_changes(
        b.id, [{"id": f"s{n}", "kind": "sticky", "text": f"budget {n}"} for n in range(30)], []
    )
    note = c.notes.create(title="Budget", body="The budget was approved")
    sources = c.assistant.search("budget")[0]
    assert sum(s.kind == "board" for s in sources) == 3
    assert note.id in {s.id for s in sources}


def test_meaning_search_and_answers_use_boards(ai: Container) -> None:
    bid = _board(ai)
    ai.assistant.board_changes.flush()
    assert _keys(ai) == {f"board:{bid}~{i}" for i in ("f1", "s1", "s2", "t1")}
    sources, semantic = ai.assistant.search("coaching")  # the word is nowhere on the board
    assert semantic and sources[0].id == f"{bid}~s1" and sources[0].via == ["meaning"]
    answer = ai.assistant.ask("How much is the venue deposit?")
    assert answer.sources[0].link == f"boards/{bid}~s2" and answer.cited == [1]
    assert ai.assistant.index() == 0  # the full update agrees with the quick one


def test_only_changed_items_are_embedded_and_removed_ones_forgotten(
    ai: Container, monkeypatch: pytest.MonkeyPatch
) -> None:
    bid = _board(ai)
    ai.assistant.board_changes.flush()
    sent: list[str] = []
    real = ai.ai.embed
    monkeypatch.setattr(ai.ai, "embed", lambda texts: sent.extend(texts) or real(texts))
    ai.boards.apply_changes(bid, [{"id": "s2", "text": "Venue is booked"}], ["t1"])
    ai.boards.apply_changes(bid, [{"id": "s1", "x": 25}], [])  # a small move: same words
    assert sent == []  # nothing happens while the board is being edited
    ai.assistant.board_changes.flush()
    assert sent == ["Launch plan\nVenue is booked"]
    ai.boards.apply_changes(bid, [], ["s2"])
    assert _found(ai, "booked") == []  # a removed item is never shown, still indexed or not
    assert f"board:{bid}~t1" not in _keys(ai)


def test_saving_only_leaves_a_mark_and_quiet_boards_are_indexed(ai: Container) -> None:
    ai.assistant.board_changes.quiet = 0.05
    bid = _board(ai)
    deadline = time.monotonic() + 10
    while len(_keys(ai)) < 4 and time.monotonic() < deadline:
        time.sleep(0.02)
    assert f"board:{bid}~s1" in _keys(ai)


def test_no_model_means_no_background_work(c: Container) -> None:
    _board(c)
    assert not c.assistant.board_changes._keys and c.assistant.board_changes._timer is None


def test_a_locked_board_disappears_at_once(ai: Container) -> None:
    ai.locks.setup(PW)
    bid = _board(ai)
    ai.assistant.board_changes.flush()
    ai.boards.lock(bid)
    assert _keys(ai) == set()
    for q in ("venue deposit", "coaching", "launch"):  # not even by its title
        assert _found(ai, q) == []
    ai.boards.apply_changes(bid, [{"id": "s2", "text": "Venue secret"}], [])
    ai.assistant.board_changes.flush()
    assert ai.assistant.index() == 0 and _keys(ai) == set()
    ai.boards.remove_lock(bid)
    ai.assistant.board_changes.flush()
    assert _found(ai, "secret") == [f"{bid}~s2"] and len(_keys(ai)) == 4


def test_a_board_or_note_locked_while_the_model_works_is_not_indexed(
    ai: Container, monkeypatch: pytest.MonkeyPatch
) -> None:
    ai.locks.setup(PW)
    bid = _board(ai)
    note = ai.notes.create(title="Pay", body="Ask for more")
    real = ai.ai.embed

    def lock_meanwhile(texts: list[str]) -> list[list[float]]:
        ai.boards.lock(bid)
        if not ai.notes.get(note.id).locked:
            ai.notes.lock(note.id)
        return real(texts)

    monkeypatch.setattr(ai.ai, "embed", lock_meanwhile)
    ai.assistant.index()
    with ai.uow.read() as uow:
        assert uow.embeddings.hashes("fake-embed") == {}


def test_a_deleted_board_disappears_and_comes_back_with_restore(ai: Container) -> None:
    bid = _board(ai)
    ai.assistant.board_changes.flush()
    ai.boards.delete(bid)
    assert _keys(ai) == set() and _found(ai, "venue") == [] == _found(ai, "coaching")
    ai.boards.restore_deleted(bid)
    ai.assistant.board_changes.flush()
    assert len(_keys(ai)) == 4 and _found(ai, "coaching")


def test_an_imported_board_is_indexed(ai: Container) -> None:
    b = ai.boards.import_board("From Miro", [{"kind": "sticky", "text": "Coached Ana"}], "test")
    ai.assistant.board_changes.flush()
    assert len(_keys(ai)) == 1 and _found(ai, "mentors")[0].startswith(b.id)


def test_a_failing_model_is_reported_and_tried_again(
    ai: Container, monkeypatch: pytest.MonkeyPatch
) -> None:
    def down(texts: list[str]) -> list[list[float]]:
        raise RuntimeError("model down")

    with monkeypatch.context() as m:
        m.setattr(ai.ai, "embed", down)
        bid = _board(ai)
        ai.assistant.board_changes.flush()
        assert ai.assistant.status().error == "model down" and _keys(ai) == set()
    ai.boards.apply_changes(bid, [{"id": "s1", "x": 1}], [])
    ai.assistant.board_changes.flush()
    assert ai.assistant.status().error is None and len(_keys(ai)) == 4


def test_after_a_restore_the_index_matches_the_restored_boards(
    client: TestClient,
    settings: Settings,
    server: str,  # noqa: F811
) -> None:
    c: Container = client.app.state.container  # type: ignore[attr-defined]
    c.ai.apply(LLMConfig(enabled=True, base_url=server, embedding_model="fake-embed"))
    old = _board(c, "Old plan")  # not indexed yet when the backup is made
    base = create_backup(settings, label="base")
    c.boards.delete(old)
    new = _board(c, "New plan")
    c.assistant.board_changes.flush()
    c.assistant._jobs.wait_idle()  # type: ignore[attr-defined]
    assert {k.split("~")[0] for k in _keys(c)} == {f"board:{new}"}
    r = client.post("/api/backup/restore", json={"name": base.path.name, "confirm": True})
    assert r.status_code == 200
    c.assistant._jobs.wait_idle()  # type: ignore[attr-defined]
    assert {k.split("~")[0] for k in _keys(c)} == {f"board:{old}"}


def test_the_scratchpad_is_not_a_source(ai: Container) -> None:
    ai.scratch.create(title="Pad", body="zanzibar password hunter2")
    ai.assistant.index()
    assert ai.assistant.search("zanzibar")[0] == []
    with ai.uow.read() as uow:
        assert uow.embeddings.hashes("fake-embed") == {}


# ---------------------------------------------------------------------- the write lock
@pytest.fixture
def board_reads(monkeypatch: pytest.MonkeyPatch) -> list[bool]:
    """For every time a whole board is read: was the write lock held?"""
    seen: list[bool] = []
    for name in ("texts", "items"):
        real = getattr(SqliteBoardRepository, name)

        def spy(self: Any, *a: Any, real: Any = real) -> Any:
            seen.append(not self._c.execute("PRAGMA query_only").fetchone()[0])
            return real(self, *a)

        monkeypatch.setattr(SqliteBoardRepository, name, spy)
    return seen


def test_a_big_board_is_worked_out_before_the_write_lock(
    ai: Container, board_reads: list[bool]
) -> None:
    bid = ai.boards.create("Big").id
    sticky = {"kind": "sticky", "w": 100, "h": 100}
    ai.boards.apply_changes(
        bid, [sticky | {"id": f"s{n}", "text": f"sticky {n}", "x": n * 200} for n in range(100)], []
    )
    for index in (lambda: ai.assistant.index_boards({bid}), ai.assistant.index):
        board_reads.clear()
        with ai.uow() as uow:
            uow.embeddings.delete_board(bid)
            uow.commit()
        assert index() == 100
        assert board_reads == [False]  # read once for all seven batches, never under the lock


def test_a_board_saved_while_the_model_works(
    ai: Container, monkeypatch: pytest.MonkeyPatch, board_reads: list[bool]
) -> None:
    bid = _board(ai)
    real = ai.ai.embed

    def edit_meanwhile(texts: list[str]) -> list[list[float]]:
        ai.boards.apply_changes(bid, [{"id": "s1", "text": "Something else"}], [])
        board_reads.clear()
        return real(texts)

    monkeypatch.setattr(ai.ai, "embed", edit_meanwhile)
    ai.assistant.index_boards({bid})
    assert _keys(ai) == {f"board:{bid}~{i}" for i in ("f1", "s2", "t1")}  # s1 is out of date
    assert board_reads == [False]
    ai.assistant.board_changes.flush()  # ... and indexed after it was quiet
    assert f"board:{bid}~s1" in _keys(ai)


def test_a_big_board_being_edited_waits_until_it_is_quiet(
    ai: Container, monkeypatch: pytest.MonkeyPatch
) -> None:
    bid = ai.boards.create("Big").id
    sticky = {"kind": "sticky", "w": 100, "h": 100}
    ai.boards.apply_changes(
        bid, [sticky | {"id": f"s{n}", "text": f"sticky {n}", "x": n * 200} for n in range(100)], []
    )
    ai.assistant.board_changes.clear()
    asked: list[int] = []
    real_embed, real_read = ai.ai.embed, ai.assistant._boards_now

    def edit() -> None:
        ai.boards.apply_changes(bid, [{"id": "s99", "x": len(asked)}], [])

    def embed(texts: list[str]) -> list[list[float]]:
        asked.append(len(texts))
        edit()
        return real_embed(texts)

    def read(*a: Any) -> Any:
        out = real_read(*a)
        ai.assistant._db_gate.release()  # saved again right after it was read
        try:
            edit()
        finally:
            ai.assistant._db_gate.acquire()
        return out

    with monkeypatch.context() as m:
        m.setattr(ai.ai, "embed", embed)
        m.setattr(ai.assistant, "_boards_now", read)
        ai.assistant.index_boards({bid})
    assert asked == [16] and _keys(ai) == set()  # the model did not do the other 84 for nothing
    ai.assistant.board_changes.flush()
    assert len(_keys(ai)) == 100


# ---------------------------------------------------------------------- the list of sources
# What the Assistant may read. A new kind of private text (the password vault) reaches it only when
# somebody adds it here and in the service on purpose.
MAY_READ = {
    "audit", "boards", "books", "career", "days", "documents", "embeddings", "facts", "goals",
    "meetings", "notes", "people", "projects", "reviews", "search", "settings", "skills",
    "sprints", "tasks", "topics",
}  # fmt: skip


def test_a_new_kind_of_private_text_is_not_a_source(
    ai: Container, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert SEARCHABLE == ("task", "note", "page", "chunk", "board")
    secret = "zanzibar hunter2"
    ai.notes.create(title="Trip", body="Zanzibar is warm in June")
    ai.scratch.create(title="Pad", body=secret)
    with ai.uow() as uow:
        con = uow.conn  # type: ignore[attr-defined]
        con.execute("CREATE TABLE vault_entries (id TEXT PRIMARY KEY, title TEXT, secret TEXT)")
        con.execute("INSERT INTO vault_entries VALUES ('v1', ?, ?)", (secret, secret))
        # even when it gets into the word index and the index of meaning by mistake
        for kind in ("day", "project"):
            con.execute(
                "INSERT INTO search_index (entity_type, entity_id, title, body) VALUES (?,?,?,?)",
                (kind, "v1", secret, secret),
            )
        vec = ai.ai.embed([secret])[0]
        for kind in ("vault", "scratch"):
            uow.embeddings.put(f"{kind}:v1", "fake-embed", "h", len(vec), pack(vec))
        uow.commit()

    used: set[str] = set()
    prompts: list[str] = []
    service, factory, run = ai.assistant, ai.assistant._uow, ai.assistant._run

    class Watched:
        def __init__(self, uow: Any) -> None:
            self._real = uow

        def __getattr__(self, name: str) -> Any:
            if (
                name == "dialogues"
            ):  # which notes are their pages, to leave them out: no word of them
                return SimpleNamespace(pages=self._real.dialogues.pages)
            if name not in ("commit", "rollback"):
                used.add(name)
            return getattr(self._real, name)

    class Factory:
        @contextmanager
        def __call__(self) -> Iterator[Any]:
            with factory() as uow:
                yield Watched(uow)

        @contextmanager
        def read(self) -> Iterator[Any]:
            with factory.read() as uow:
                yield Watched(uow)

    def spy(rel: str, values: dict[str, str]) -> Any:
        prompts.append(" ".join(values.values()))
        return run(rel, values)

    monkeypatch.setattr(service, "_uow", Factory())
    monkeypatch.setattr(service, "_run", spy)
    question = "What do I know about zanzibar hunter2 goals meetings reviews skills evidence?"
    for text in (question, "zanzibar", "hunter2", secret):
        assert not [s for s in service.search(text)[0] if "hunter2" in f"{s.title} {s.text}"]
    service.ask(question)
    assert prompts and "hunter2" not in prompts[0].replace(question, "")
    service.index()
    service.status()
    with ai.uow.read() as uow:
        assert {k.split(":")[0] for k in uow.embeddings.hashes("fake-embed")} <= set(SEARCHABLE)
    assert used <= MAY_READ, used - MAY_READ
    assert not used & {"scratch", "lock_keys"}
