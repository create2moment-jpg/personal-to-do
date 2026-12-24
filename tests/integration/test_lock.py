import sqlite3

import pytest
from fastapi.testclient import TestClient

from ppos.application.locking import LockService
from ppos.application.ports import NoteQuery
from ppos.bootstrap import Container
from ppos.infrastructure.config import Settings
from ppos.infrastructure.lock_crypto import AesGcmLockCrypto
from ppos.shared.clock import FixedClock
from ppos.shared.errors import LockedError, TooManyAttemptsError, ValidationError

PW = "correct horse"


def _raw(container: Container, sql: str, *args: object) -> list[tuple[object, ...]]:
    with container.uow() as uow:
        return [tuple(r) for r in uow.conn.execute(sql, args).fetchall()]


def test_locked_note_is_encrypted_hidden_and_editable_only_when_unlocked(
    container: Container,
) -> None:
    notes, locks = container.notes, container.locks
    other = notes.create(title="Plan", body="See [[Salary talk]]")
    n = notes.create(title="Salary talk", body="Ask for 15% — links to [[Plan]]")
    notes.update(n.id, {"body": "Ask for 15% — links to [[Plan]] and bonus"}, force_snapshot=True)

    with pytest.raises(LockedError, match="lock password first"):
        notes.lock(n.id)
    recovery = locks.setup(PW)
    assert len(recovery) == 29 and locks.status()["unlocked"]
    locked = notes.lock(n.id)
    assert locked.locked and "15%" in locked.body

    # on disk: body and every version are ciphertext; search sees the title only
    body, flag = _raw(container, "SELECT body, locked FROM notes WHERE id = ?", n.id)[0]
    assert flag == 1 and str(body).startswith("enc1:") and "15%" not in str(body)
    versions = _raw(container, "SELECT body FROM note_versions WHERE note_id = ?", n.id)
    assert len(versions) == 2 and all(str(v[0]).startswith("enc1:") for v in versions)
    assert not container.search("bonus") and container.search("Salary")
    # no outgoing links from a locked note; backlinks to it from normal notes still work
    assert notes.connections(other.id)["backlinks"] == []

    # unlocked: readable, editable, history readable
    assert "bonus" in notes.get(n.id).body
    notes.update(n.id, {"body": "Ask for 20%"}, force_snapshot=True)
    assert notes.versions(n.id)[0].body == "Ask for 20%"

    # locked again: hidden everywhere
    locks.lock()
    hidden = notes.get(n.id)
    assert hidden.sealed and hidden.body == ""
    assert all(x.body == "" for x in notes.find(NoteQuery()) if x.id == n.id)
    for action in (
        lambda: notes.update(n.id, {"body": "x"}),
        lambda: notes.versions(n.id),
        lambda: notes.delete(n.id),
        lambda: notes.remove_lock(n.id),
    ):
        with pytest.raises(LockedError):
            action()
    assert "Salary" not in container.vault.export_zip().decode("latin-1")

    # recovery key works, and removing the lock restores normal storage
    locks.unlock(recovery_key=recovery.lower().replace("-", " "))
    plain = notes.remove_lock(n.id)
    assert plain.body == "Ask for 20%" and not plain.locked
    assert container.search("20") and notes.versions(n.id)[-1].body.startswith("Ask for 15%")


def test_locked_board_text_is_encrypted(container: Container) -> None:
    boards, locks = container.boards, container.locks
    b = boards.create(template="retro")
    boards.apply_changes(
        b.id, [{"id": "s1", "kind": "sticky", "text": "Layoffs in Q3", "x": 0, "y": 0}], []
    )
    locks.setup(PW)
    assert boards.lock(b.id).locked
    rows = _raw(container, "SELECT text FROM board_items WHERE board_id = ?", b.id)
    assert all(str(t[0]).startswith("enc1:") for t in rows if t[0])
    assert not container.search("Layoffs")
    boards.apply_changes(b.id, [{"id": "s1", "text": "Layoffs in Q4"}], [])
    assert any(i.text == "Layoffs in Q4" for i in boards.get(b.id).items)
    locks.lock()
    with pytest.raises(LockedError):
        boards.get(b.id)
    with pytest.raises(LockedError):
        boards.apply_changes(b.id, [{"id": "s1", "text": "x"}], [])
    locks.unlock(PW)
    boards.remove_lock(b.id)
    assert container.search("Layoffs")


def test_the_words_of_a_drawing_are_encrypted_with_the_board(container: Container) -> None:
    """A drawing made from words keeps its text in the items' style (B-smart drawing)."""
    boards, locks = container.boards, container.locks
    b = boards.create()
    source = "Layoffs -> Tell nobody?\n" + "Layoffs -> Severance plan: quietly\n" * 150
    style = {"draw": "d1", "drawName": "Layoffs", "drawSrc": source, "group": "g1"}
    box = {"id": "s1", "kind": "shape", "text": "Layoffs", "x": 0, "y": 0, "style": style}
    boards.apply_changes(b.id, [box], [])
    locks.setup(PW)
    boards.lock(b.id)

    def stored() -> str:
        return str(_raw(container, "SELECT style FROM board_items WHERE board_id = ?", b.id))

    assert "Layoffs" not in stored() and "Severance" not in stored() and '"draw"' in stored()
    assert boards.get(b.id).items[0].style == style
    boards.apply_changes(b.id, [{"id": "s1", "style": style | {"drawName": "Cuts"}}], [])
    assert "Cuts" not in stored()
    assert boards.get(b.id).items[0].style["drawName"] == "Cuts"
    locks.lock()
    with pytest.raises(LockedError):
        boards.get(b.id)
    locks.unlock(PW)
    boards.remove_lock(b.id)
    assert "Severance" in stored()
    assert boards.get(b.id).items[0].style["drawSrc"] == source
    too_long = box | {"id": "s2", "style": {"drawSrc": "x" * 6001}}
    for bad in (too_long, box | {"id": "s3", "style": {"drawName": 7}}):
        with pytest.raises(ValidationError, match="drawing"):
            boards.apply_changes(b.id, [bad], [])


def test_the_name_of_an_icon_is_encrypted_with_the_board(container: Container) -> None:
    """It says what the board shows, like the words do."""
    boards, locks = container.boards, container.locks
    b = boards.create()
    style = {"shape": "icon", "icon": "Skull"}
    boards.apply_changes(b.id, [{"id": "i1", "kind": "shape", "style": style}], [])
    locks.setup(PW)
    boards.lock(b.id)
    stored = str(_raw(container, "SELECT style FROM board_items WHERE board_id = ?", b.id))
    assert "Skull" not in stored and '"shape": "icon"' in stored
    assert boards.get(b.id).items[0].style == style
    with pytest.raises(ValidationError, match="icon"):
        boards.apply_changes(b.id, [{"id": "i1", "style": style | {"icon": "x" * 81}}], [])


def test_password_rules_change_attempts_and_idle_timeout(
    container: Container, clock: FixedClock
) -> None:
    t = [0.0]
    locks = LockService(
        container.uow, clock, AesGcmLockCrypto(), lambda: t[0],
        kdf={"n": 2**10, "r": 8, "p": 1},
    )  # fmt: skip
    with pytest.raises(ValidationError, match="at least 8"):
        locks.setup("short")
    recovery = locks.setup(PW)
    locks.set_idle_minutes(5)
    t[0] += 299
    assert locks.is_unlocked()
    locks.key()  # activity resets the idle timer
    t[0] += 299
    assert locks.is_unlocked()
    t[0] += 301
    assert not locks.is_unlocked()

    for _ in range(5):
        with pytest.raises(ValidationError, match="wrong password"):
            locks.unlock("nope nope")
    with pytest.raises(TooManyAttemptsError):
        locks.unlock(PW)
    t[0] += 3
    locks.unlock(PW)

    locks.change_password("new password 1", current=PW)
    locks.lock()
    with pytest.raises(ValidationError):
        locks.unlock(PW)
    locks.unlock("new password 1")
    locks.change_password("from recovery", recovery_key=recovery)
    locks.lock()
    locks.unlock("from recovery")


def test_lock_api(client: TestClient) -> None:
    assert client.get("/api/lock").json()["configured"] is False
    r = client.post("/api/lock/setup", json={"password": PW})
    assert r.status_code == 201 and r.json()["recovery_key"]
    note = client.post("/api/notes", json={"title": "Private", "body": "secret words"}).json()
    r = client.post(f"/api/notes/{note['id']}/lock")
    assert r.status_code == 200 and r.json()["locked"] is True
    client.post("/api/lock/lock")
    got = client.get(f"/api/notes/{note['id']}").json()
    assert got["sealed"] is True and got["body"] == ""
    assert client.get("/api/notes").json()[0]["locked"] is True
    r = client.patch(f"/api/notes/{note['id']}", json={"body": "x"})
    assert r.status_code == 423
    assert client.post("/api/lock/unlock", json={"password": "wrong pass"}).status_code == 422
    assert client.post("/api/lock/unlock", json={"password": PW}).json()["unlocked"] is True
    assert client.get(f"/api/notes/{note['id']}").json()["body"] == "secret words"

    board = client.post("/api/boards", json={"template": "swot"}).json()
    assert client.post(f"/api/boards/{board['id']}/lock").json()["locked"] is True
    client.post("/api/lock/lock")
    assert client.get(f"/api/boards/{board['id']}").status_code == 423
    assert client.get("/api/boards").json()[0]["locked"] is True
    assert client.patch("/api/lock", json={"idle_minutes": 7}).status_code == 422
    assert client.patch("/api/lock", json={"idle_minutes": 30}).json()["idle_minutes"] == 30


def test_downgrade_refused_while_something_is_locked(
    container: Container, settings: Settings
) -> None:
    from ppos.infrastructure.migrations import discover, downgrade

    container.locks.setup(PW)
    container.notes.lock(container.notes.create(title="x", body="y").id)
    conn = sqlite3.connect(settings.db_path)
    try:
        mig = discover(settings.migrations_dir)
        steps = max(m.version for m in mig) - 24 + 1  # down to and including 0024_locks
        with pytest.raises(sqlite3.IntegrityError):
            downgrade(conn, mig, steps)
    finally:
        conn.close()


def test_a_note_created_locked_is_never_stored_unsealed(container: Container) -> None:
    notes, locks = container.notes, container.locks
    with pytest.raises(LockedError):
        notes.create(title="Copy", body="SECRETX", locked=True)
    locks.setup(PW)
    locks.lock()
    with pytest.raises(LockedError):
        notes.create(title="Copy", body="SECRETX", locked=True)
    locks.unlock(password=PW)
    n = notes.create(title="", body="SECRETX #tagx [[Plan]]", locked=True)
    copy = notes.create_copy("Copy", "my copy", "SECRETY", locked=True)
    assert n.locked and n.title == "Untitled" and "SECRETX" in notes.get(n.id).body
    for table in ("notes", "note_versions", "search_index", "audit_log"):
        rows = _raw(container, f"SELECT * FROM {table}")
        assert "SECRET" not in str(rows) and "tagx" not in str(rows)
    assert "SECRETY" in notes.get(copy.id).body
    assert not container.search("SECRETX")


def test_the_note_trash_says_which_notes_were_locked(container: Container) -> None:
    container.locks.setup(PW)
    n = container.notes.create(title="S", body="x", locked=True)
    plain = container.notes.create(title="P", body="y")
    container.notes.delete(n.id)
    container.notes.delete(plain.id)
    assert {t["id"]: t["locked"] for t in container.notes.trashed()} == {
        n.id: True,
        plain.id: False,
    }


def test_a_retried_copy_is_locked_when_the_note_was_locked_in_between(container: Container) -> None:
    notes, locks = container.notes, container.locks
    locks.setup(PW)
    first = notes.create_copy("N", "unsaved copy", "SECRET1", client_key="key-12345678")
    locks.lock()
    with pytest.raises(LockedError):
        notes.create_copy("N", "unsaved copy", "SECRET1", client_key="key-12345678", locked=True)
    locks.unlock(password=PW)
    again = notes.create_copy(
        "N", "unsaved copy", "SECRET1", client_key="key-12345678", locked=True
    )
    assert again.id == first.id and again.locked
    assert "SECRET1" not in str(_raw(container, "SELECT * FROM notes"))
    assert "SECRET1" not in str(_raw(container, "SELECT * FROM note_versions"))


def test_speaker_notes_are_encrypted_and_two_writers_both_keep_theirs(
    container: Container, clock: FixedClock
) -> None:
    """A frame's speaker notes are words of the board (B-122)."""
    boards, locks = container.boards, container.locks
    b = boards.create()
    frame = {"id": "f1", "kind": "frame", "text": "Plan", "x": 0, "y": 0, "w": 400, "h": 300}
    boards.apply_changes(b.id, [frame | {"style": {"notes": "Say the number: 40 layoffs"}}], [])
    assert not container.search("layoffs")  # notes are for the speaker: search does not read them
    locks.setup(PW)
    boards.lock(b.id)

    def stored() -> str:
        return str(_raw(container, "SELECT style FROM board_items WHERE board_id = ?", b.id))

    assert "layoffs" not in stored() and '"notes"' in stored()
    seen = boards.get(b.id).items[0]
    assert seen.style["notes"] == "Say the number: 40 layoffs"

    def write(notes: str) -> None:
        patch = {"id": "f1", "base": seen.updated_at.isoformat(), "style": {"notes": notes}}
        boards.save_changes(b.id, [patch | {"base_values": {"style": seen.style}}], [])

    clock.advance(seconds=1)
    write("Start with the why")
    clock.advance(seconds=1)
    write("Then the plan")  # written from the same starting point as the one before
    assert boards.get(b.id).items[0].style["notes"] == "Start with the why\n\nThen the plan"
    assert "why" not in stored() and "plan" not in stored()
    longest = {"id": "f1", "style": {"notes": "\U0001f600" * 10_000}}
    boards.apply_changes(b.id, [longest], [])  # fits even as ciphertext
    assert len(boards.get(b.id).items[0].style["notes"]) == 10_000
    with pytest.raises(ValidationError, match="notes"):
        boards.apply_changes(
            b.id, [{"id": "f2", "kind": "frame", "style": {"notes": "x" * 10_001}}], []
        )


def test_use_while_presenting_restarts_the_idle_time_and_never_reopens(
    container: Container, clock: FixedClock
) -> None:
    t = [0.0]
    locks = LockService(
        container.uow, clock, AesGcmLockCrypto(), lambda: t[0],
        kdf={"n": 2**10, "r": 8, "p": 1},
    )  # fmt: skip
    locks.setup(PW)
    idle = locks.status()["seconds_left"]
    t[0] += idle - 30
    assert locks.status()["seconds_left"] == 30  # asking is not using
    locks.used()
    assert locks.status()["seconds_left"] == idle
    t[0] += idle + 1
    locks.used()
    assert not locks.is_unlocked()


def test_a_board_created_locked_is_never_there_unlocked(container: Container) -> None:
    boards, locks = container.boards, container.locks
    with pytest.raises(LockedError):  # no password yet, or the lock is closed: nothing is made
        boards.create("Secret", locked=True)
    assert "Secret" not in [b.title for b, _ in boards.all()]
    locks.setup("office secret 42")
    b = boards.create("Secret", "retro", locked=True)
    assert b.locked
    assert all(
        "enc" in str(t[0])[:8] for t in _raw(container, "SELECT text FROM board_items") if t[0]
    )
    assert any(i.text for i in boards.get(b.id).items)
    locks.lock()
    with pytest.raises(LockedError):
        boards.get(b.id)
    with pytest.raises(LockedError):
        boards.create("Second", locked=True)
    assert "Second" not in [b.title for b, _ in boards.all()]
