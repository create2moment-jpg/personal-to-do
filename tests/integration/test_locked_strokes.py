"""The points of drawn strokes are handwriting: encrypted on a locked board like its words."""

from __future__ import annotations

import multiprocessing
import os
import random
import re
import signal
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from ppos.application import boards as service
from ppos.bootstrap import Container, build_container
from ppos.domain.boards import (
    MAX_SEALED,
    MAX_TEXT,
    SEALABLE_KINDS,
    SEALED_STYLE,
    BoardItem,
)
from ppos.infrastructure.backup import create_backup, export_json, restore_backup
from ppos.infrastructure.config import Settings
from ppos.infrastructure.db import connect
from ppos.shared.clock import FixedClock
from ppos.shared.errors import LockedError, ValidationError
from ppos_api.main import create_app
from ppos_api.workspace import open_workspace
from tests.integration.test_lock_pictures import PW, finish

needs_kill = pytest.mark.skipif(not hasattr(signal, "SIGKILL"), reason="needs kill -9")


def stroke(n: int, points: int = 60) -> dict[str, Any]:
    """A stroke whose points (and pressure) are nowhere else."""
    r = random.Random(n)
    text = " ".join(f"{r.randint(0, 9999) / 10},{r.randint(0, 9999) / 10}" for _ in range(points))
    press = "".join(str(r.randint(0, 9)) for _ in range(points))
    style = {"vw": 90, "vh": 40, "stroke": 3, "smooth": 1, "press": press}
    box = {"x": n * 100, "y": 5, "w": 90, "h": 40, "z": n, "color": "#3b3b45"}
    return {"id": f"d{n}", "kind": "drawing", "text": text, "style": style, **box}


def parts(s: dict[str, Any]) -> list[bytes]:
    """Every three points in a row, and every twelve digits of the pressure."""
    p, press = s["text"].split(" "), s["style"]["press"]
    found = [" ".join(p[i : i + 3]) for i in range(0, len(p) - 2, 3)]
    return [x.encode() for x in found + [press[i : i + 12] for i in range(0, len(press) - 11, 12)]]


def left(settings: Settings, *strokes: dict[str, Any]) -> int:
    """How many pieces of them are readable in the whole data folder (backups apart)."""
    files = [p for p in settings.local_data_dir.rglob("*") if p.is_file()]
    raw = b"\0".join(p.read_bytes() for p in files if "backups" not in p.parts)
    # each number of a point once is enough to look for the few places it can be at
    seen = set(re.findall(rb"(?=(\d+\.\d+,\d+\.\d+ \d+\.\d+,\d+\.\d+ \d+\.\d+,\d+\.\d+))", raw))
    digits = b"\0".join(re.findall(rb"\d{12,}", raw))
    whole = b"\0".join(seen)
    return sum(p in (whole if b"," in p else digits) for s in strokes for p in parts(s))


def drawn(c: Container, *strokes: dict[str, Any], title: str = "Ink") -> str:
    board = c.boards.create(title).id
    c.boards.apply_changes(board, list(strokes), [])
    return board


def shown(c: Container, board: str) -> dict[str, tuple[Any, ...]]:
    return {
        i.id: (i.text, i.style, i.x, i.w, i.updated_at.isoformat())
        for i in c.boards.get(board).items
    }


@pytest.fixture
def as_before(monkeypatch: pytest.MonkeyPatch) -> Any:
    """The lock as an earlier version put it: strokes stay in the clear."""

    def lock(c: Container, *boards: str) -> None:
        with monkeypatch.context() as m:
            kinds = tuple(k for k in SEALABLE_KINDS if k != "drawing")
            m.setattr(service, "SEALABLE_KINDS", kinds)
            old = {k: v for k, v in SEALED_STYLE.items() if k != "press"}
            m.setattr(service, "SEALED_STYLE", old)
            for b in boards:
                c.boards.lock(b)

    return lock


# --------------------------------------------------------------------------- locking and opening
def test_locking_leaves_no_point_anywhere_and_opens_the_same(
    container: Container, tmp_path: Path
) -> None:
    c, s = container, container.settings
    ink = [stroke(i, 60 if i % 5 else 400) for i in range(40)]  # short, and over several pages
    board = drawn(c, *ink)
    c.boards.versions.keep(board, "First")  # kept before the lock
    c.locks.setup(PW)
    before = shown(c, board)
    assert left(s, *ink) > 100
    c.boards.lock(board)
    assert left(s, *ink) == 0 and shown(c, board) == before

    new = stroke(77)
    c.boards.apply_changes(board, [new, {"id": "d1", "x": 7}], ["d2"])
    c.boards.apply_changes(board, [{"id": "d3", "text": stroke(88)["text"]}], [])
    c.boards.versions.keep(board, "Second")
    export_json(s, s.local_data_dir / "export.json")
    assert left(s, *ink, new, stroke(88)) == 0
    first = min(v.number for v in c.boards.versions.all(board))
    was = {i["id"]: i["text"] for i in c.boards.versions.get(board, first).items}
    assert was == {i["id"]: i["text"] for i in ink}

    c.boards.delete(board)  # to the trash
    assert left(s, *ink, new) == 0
    c.boards.restore_deleted(board)
    now = shown(c, board)
    c.boards.remove_lock(board)
    assert shown(c, board) == now and now["d77"][:2] == (new["text"], new["style"])
    with c.uow.read() as uow:
        assert all(not str(i.text).startswith("enc1:") for i in uow.boards.items(board))


def test_each_value_has_its_own_label(container: Container) -> None:
    c = container
    board = drawn(c, stroke(1))
    c.locks.setup(PW)
    c.boards.lock(board)
    with c.uow.read() as uow:
        (i,) = uow.boards.items(board)
    label = f"board:{board}:d1"
    assert c.locks.open(f"{label}:points", i.text).rstrip() == stroke(1)["text"]
    assert c.locks.open(f"{label}:press", i.style["press"]).rstrip() == stroke(1)["style"]["press"]
    for wrong in (label, f"{label}:press", f"board:{board}:d2:points"):
        with pytest.raises(LockedError):
            c.locks.open(wrong, i.text)
    assert "points" not in SEALED_STYLE and "picture" not in SEALED_STYLE
    assert {k: i.style[k] for k in ("vw", "vh", "stroke", "smooth")} == {
        "vw": 90, "vh": 40, "stroke": 3, "smooth": 1
    }  # fmt: skip


def test_the_longest_stroke_fits(container: Container) -> None:
    c = container
    text = "1,2 " * 2499 + "1,2"
    text += "3" * (MAX_TEXT - len(text))
    long = {**stroke(1), "text": text, "style": {"press": "5" * SEALED_STYLE["press"]}}
    board = drawn(c, long)
    c.locks.setup(PW)
    c.boards.lock(board)
    with c.uow.read() as uow:
        (i,) = uow.boards.items(board)
    assert len(i.text) < MAX_SEALED / 4 and len(i.style["press"]) < MAX_SEALED / 4
    assert c.boards.get(board).items[0].text == text
    for wrong in (
        {"text": text + "4"},
        {"style": {"press": "5" * 2501}},
        {"style": {"press": [5]}},
    ):
        with pytest.raises(ValidationError):
            c.boards.apply_changes(board, [{"id": "d1", **wrong}], [])


def test_a_drawing_is_still_checked_when_it_is_saved(container: Container) -> None:
    c = container
    board = drawn(c, stroke(1))
    c.locks.setup(PW)
    sealed = c.locks.seal("x", "1,2 3,4")
    for lock in (False, True):
        if lock:
            c.boards.lock(board)
        for text in (sealed, "enc1:", "enc1:<svg>", "hello", ""):
            for item in ({"id": "d1", "text": text}, {**stroke(2), "text": text}):
                with pytest.raises(ValidationError, match="points"):
                    c.boards.apply_changes(board, [item], [])
                base = c.boards.get(board).items[0].updated_at.isoformat()
                sent = item | ({"base": base} if item["id"] == "d1" else {})
                assert c.boards.save_changes(board, [sent], [], {}).rejected
    assert c.boards.get(board).items[0].text == stroke(1)["text"]
    now = c.clock.now()
    BoardItem("a", "b", "drawing", now, now, text=sealed)  # as it is stored


def test_while_the_lock_is_closed_no_answer_has_a_point(settings: Settings, clock: Any) -> None:
    app = create_app(settings.model_copy(update={"require_pairing": False}))
    auth = {"Authorization": f"Bearer {app.state.api_token}"}
    http = TestClient(app, base_url="http://127.0.0.1", headers=auth, raise_server_exceptions=False)
    ink = [stroke(i) for i in range(3)]
    board = http.post("/api/boards", json={"title": "Ink"}).json()["id"]
    http.post(f"/api/boards/{board}/changes", json={"upserts": ink})
    http.post(f"/api/boards/{board}/versions", json={"name": "One"})
    http.post("/api/lock/setup", json={"password": PW})
    assert http.post(f"/api/boards/{board}/lock").status_code == 200
    assert ink[0]["text"] in http.get(f"/api/boards/{board}").text
    http.post("/api/lock/lock")
    asked = 0
    for path, methods in app.openapi()["paths"].items():
        if "get" not in methods or "stream" in path or "events" in path:
            continue
        url = re.sub(r"\{board_id\}", board, path)
        url = re.sub(r"\{(number|version)\}", "1", url)
        url = re.sub(r"\{[^}]*\}", board, url)
        body = http.get(url, params={"q": ink[0]["text"][:11]}).content
        asked += 1
        assert not any(p in body for s in ink for p in parts(s)), url
    assert asked > 50
    assert http.get(f"/api/boards/{board}").status_code == 423
    moved = {"upserts": [{"id": "d1", "x": 1}]}
    assert http.post(f"/api/boards/{board}/changes", json=moved).status_code == 423
    finish()


def test_another_window_a_stale_save_and_a_backup(settings: Settings, clock: FixedClock) -> None:
    c = build_container(settings, clock)
    board = drawn(c, stroke(1), stroke(2))
    c.locks.setup(PW)
    c.boards.lock(board)
    old = c.boards.get(board).items[0].updated_at.isoformat()
    clock.advance(minutes=1)
    c.boards.apply_changes(board, [{"id": "d1", "color": "#d93f3f"}], [])
    # a page that saw the stroke before that moves it: it sends and gets readable points
    move = {"id": "d1", "x": 900, "text": stroke(1)["text"], "base": old}
    move["base_values"] = {"x": 100, "text": stroke(1)["text"]}
    done = c.boards.save_changes(board, [move], [], {})
    assert done.merged[0]["text"] == stroke(1)["text"] and done.merged[0]["color"] == "#d93f3f"
    made = create_backup(settings)
    restore_backup(settings, made.path, force=True)
    c = build_container(settings, clock)
    with pytest.raises(LockedError):
        c.boards.get(board)
    c.locks.unlock(PW)
    assert [i.text for i in c.boards.get(board).items] == [stroke(1)["text"], stroke(2)["text"]]


# ----------------------------------------------------------------- boards that were locked earlier
def test_boards_locked_earlier_are_sealed_at_the_next_unlock(
    settings: Settings, clock: FixedClock, as_before: Any
) -> None:
    ink = [stroke(i, 60 if i % 5 else 400) for i in range(60)]
    c = build_container(settings, clock)
    one, two = drawn(c, *ink[:40]), drawn(c, *ink[40:], title="In the trash")
    open_ = drawn(c, stroke(99), title="Never locked")
    c.locks.setup(PW)
    as_before(c, one, two)
    c.boards.delete(two)
    assert left(settings, *ink) > 100
    before, version = shown(c, one), c.boards.get(one).board.version

    ws = open_workspace(settings, clock)  # the app starts: the lock is closed
    finish()
    c = ws.container
    c.boards.seal_what_is_open()
    assert left(settings, *ink) > 100
    with pytest.raises(LockedError):
        c.boards.get(one)
    c.locks.unlock(PW)
    finish()
    assert left(settings, *ink) == 0
    assert shown(c, one) == before and c.boards.get(one).board.version == version
    assert left(settings, stroke(99)) and c.boards.get(open_)
    c.boards.restore_deleted(two)
    assert [i.text for i in c.boards.get(two).items] == [s["text"] for s in ink[40:]]
    with c.uow.read() as uow:
        assert uow.boards.locked_with_open_words() == []
    assert not list(settings.backups_dir.glob("*lock*"))  # no new readable copy is made for it


def test_before_that_they_are_shown_and_can_be_saved(
    container: Container, as_before: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    c, s = container, container.settings
    ink = [stroke(1), stroke(2)]
    board = drawn(c, *ink)
    c.locks.setup(PW)
    as_before(c, board)
    assert [i.text for i in c.boards.get(board).items] == [i["text"] for i in ink]
    c.boards.apply_changes(board, [{"id": "d1", "x": 3}], [])  # this one is sealed by it
    assert left(s, ink[1]) and not left(s, ink[0])
    # the lock closes in between: nothing half done
    real = service._checkpoint

    def closed(step: str) -> None:
        raise LockedError("closed")

    monkeypatch.setattr(service, "_checkpoint", closed)
    c.boards.seal_what_is_open()
    assert left(s, ink[1])
    monkeypatch.setattr(service, "_checkpoint", real)
    c.boards.seal_what_is_open()
    assert left(s, *ink) == 0 and [i.text for i in c.boards.get(board).items] == [
        i["text"] for i in ink
    ]


def test_a_damaged_board_does_not_keep_the_others_open(
    container: Container, as_before: Any
) -> None:
    c, s = container, container.settings
    bad, good = drawn(c, stroke(1)), drawn(c, stroke(2))
    c.locks.setup(PW)
    as_before(c, bad, good)
    conn = connect(s.db_path)
    conn.execute("UPDATE board_items SET text = 'broken' WHERE board_id = ?", (bad,))
    conn.close()
    c.boards.seal_what_is_open()
    assert left(s, stroke(2)) == 0 and c.boards.get(good).items[0].text == stroke(2)["text"]


def killed_at(at: int, settings: Settings) -> None:
    seen = 0

    def step(name: str) -> None:
        nonlocal seen
        seen += 1
        if seen == at:
            os.kill(os.getpid(), signal.SIGKILL)

    service._checkpoint = step
    c = build_container(settings)
    c.locks.unlock(PW)
    c.boards.seal_what_is_open()


@needs_kill
def test_killed_at_every_step_a_board_is_all_sealed_or_not_at_all(
    settings: Settings, clock: FixedClock, as_before: Any
) -> None:
    ink = [stroke(i) for i in range(6)]
    c = build_container(settings, clock)
    boards = [drawn(c, *ink[:3]), drawn(c, *ink[3:])]
    c.locks.setup(PW)
    as_before(c, *boards)
    before = [shown(c, b) for b in boards]
    own = multiprocessing.get_context("forkserver")
    own.set_forkserver_preload(["ppos.bootstrap", "ppos_api.main", "pytest"])
    kills, states = 0, set()
    for at in range(1, 50):
        p = own.Process(target=killed_at, args=(at, settings))
        p.start()
        p.join(60)
        with c.uow.read() as uow:
            sealed = [{i.text.startswith("enc1:") for i in uow.boards.items(b)} for b in boards]
        assert all(len(x) == 1 for x in sealed), at
        states.add(sum(x == {True} for x in sealed))
        assert [shown(c, b) for b in boards] == before, at
        if p.exitcode == 0:
            break
        assert p.exitcode == -signal.SIGKILL
        kills += 1
        for b in boards:  # as it was, for the next one
            c.boards.remove_lock(b)
        as_before(c, *boards)
    else:
        pytest.fail("it never finished")
    assert kills == 10 and states == {0, 1, 2}
    assert left(settings, *ink) == 0


def test_the_length_says_little_and_what_was_sealed_before_opens(container: Container) -> None:
    c = container
    ink = [stroke(1, 5), stroke(2, 60), stroke(3, 100), stroke(4, 240)]
    board = drawn(c, *ink)
    c.locks.setup(PW)
    c.boards.lock(board)

    def lengths() -> dict[str, tuple[int, int]]:
        with c.uow.read() as uow:
            return {i.id: (len(i.text), len(i.style["press"])) for i in uow.boards.items(board)}

    got = lengths()
    assert got["d1"] == got["d2"] and got["d3"] != got["d1"] and len(set(got.values())) == 3
    # sealed without it (the version before)
    label = f"board:{board}:d1"
    text, press = ink[0]["text"], ink[0]["style"]["press"]
    conn = connect(c.settings.db_path)
    conn.execute(
        "UPDATE board_items SET text = ?, style = json_set(style, '$.press', ?) WHERE id = 'd1'",
        (c.locks.seal(f"{label}:points", text), c.locks.seal(f"{label}:press", press)),
    )
    conn.close()
    assert lengths()["d1"] < got["d1"]
    shown_ = c.boards.get(board).items
    assert [(i.text, i.style["press"]) for i in shown_] == [
        (i["text"], i["style"]["press"]) for i in ink
    ]
    c.boards.apply_changes(board, [{"id": "d1", "x": 3}], [])
    assert lengths()["d1"] == got["d1"]
    for wrong in ("12 ", "1a", " "):
        with pytest.raises(ValidationError, match="digit"):
            c.boards.apply_changes(board, [{"id": "d1", "style": {"press": wrong}}], [])
