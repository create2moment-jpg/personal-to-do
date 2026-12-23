"""B-079: locks and encrypted backups made by the old code (scrypt 2^15) stay readable, and a lock
gets the stronger setting at the next unlock without ever being unreadable in between.

``tests/fixtures/old-scrypt-backup.enc`` was written by the code before the change: it is an
encrypted backup (old format) of a workspace whose lock uses the old setting. All made up.
"""

from __future__ import annotations

import json
import os
import signal
import subprocess
import sys
import textwrap
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ppos.application import locking
from ppos.bootstrap import Container, build_container
from ppos.infrastructure import kdf, migrations
from ppos.infrastructure.backup import create_backup, restore_backup
from ppos.infrastructure.backup_crypto import (
    HEADER,
    MAGIC,
    BackupCryptoError,
    decrypt_file,
    encrypt_file,
)
from ppos.infrastructure.config import DEFAULT_MIGRATIONS_DIR, REPO_ROOT, Settings
from ppos.infrastructure.db import connect
from ppos.shared.clock import FixedClock
from ppos.shared.errors import ConflictError, KdfError, ValidationError
from ppos_api.main import create_app
from tests import sample_workspace as sample

OLD_BACKUP = Path(__file__).parents[1] / "fixtures" / "old-scrypt-backup.enc"
PASSPHRASE = "synthetic backup phrase"
RECOVERY = "U7T9G-W35NW-SXNRU-422L6-VCZZJ"
OLD_KDF = {"n": 2**15, "r": 8, "p": 1}


@pytest.fixture
def old(settings: Settings) -> Settings:
    """A workspace restored from the old backup, brought to the current schema."""
    restore_backup(settings, OLD_BACKUP, passphrase=PASSPHRASE)
    conn = connect(settings.db_path)
    migrations.upgrade(conn, migrations.discover(DEFAULT_MIGRATIONS_DIR))
    conn.close()
    return settings


def _row(settings: Settings) -> dict[str, object]:
    conn = connect(settings.db_path)
    try:
        return dict(conn.execute("SELECT * FROM lock_keys").fetchone())
    finally:
        conn.close()


def _set_kdf(settings: Settings, value: object) -> None:
    conn = connect(settings.db_path)
    conn.execute("UPDATE lock_keys SET kdf = ?", (value,))
    conn.close()


def _all_ways_in(settings: Settings, clock: FixedClock) -> None:
    c = build_container(settings, clock)
    c.locks.unlock(sample.LOCK_PASSWORD)
    sample.check_locked(c)
    c.locks.lock()
    c.locks.unlock(recovery_key=RECOVERY)
    sample.check_locked(c)
    c.locks.lock()
    with pytest.raises(ValidationError, match="wrong password"):
        c.locks.unlock("not the password")


# --------------------------------------------------------------------------- the lock
def test_an_old_lock_opens_and_is_made_stronger_with_the_same_password(
    old: Settings, clock: FixedClock
) -> None:
    before = _row(old)
    assert json.loads(str(before["kdf"])) == OLD_KDF
    c = build_container(old, clock)
    sample.check(c)  # unlocks with the old password and reads everything

    after = _row(old)
    slots = json.loads(str(after["kdf"]))
    assert slots == {"password": kdf.LOCK_KDF, "recovery": OLD_KDF}
    assert after["salt"] != before["salt"] and after["wrapped"] != before["wrapped"]
    # the recovery key was not typed, so its half is exactly as it was
    assert after["recovery_salt"] == before["recovery_salt"]
    assert after["recovery_wrapped"] == before["recovery_wrapped"]
    assert after["changed_at"] == before["changed_at"]  # the password did not change

    c.locks.lock()
    c.locks.unlock(recovery_key=RECOVERY)
    assert json.loads(str(_row(old)["kdf"])) == {
        "password": kdf.LOCK_KDF,
        "recovery": kdf.LOCK_KDF,
    }
    done = _row(old)
    _all_ways_in(old, clock)
    assert _row(old) == done  # and it happens once


def test_a_wrong_password_changes_nothing(old: Settings, clock: FixedClock) -> None:
    before = _row(old)
    c = build_container(old, clock)
    with pytest.raises(ValidationError, match="wrong password"):
        c.locks.unlock("not the password")
    assert _row(old) == before


STEPS = ("before", "derived", "written", "committed")


@pytest.mark.skipif(os.name != "posix", reason="kills the process with SIGKILL")
@pytest.mark.parametrize("secret", ["password", "recovery_key"])
@pytest.mark.parametrize("step", STEPS)
def test_killed_at_any_step_the_lock_still_opens(
    old: Settings, clock: FixedClock, step: str, secret: str
) -> None:
    value = sample.LOCK_PASSWORD if secret == "password" else RECOVERY
    child = textwrap.dedent(
        f"""
        import os, signal
        from ppos.application import locking
        from ppos.bootstrap import build_container
        from ppos.infrastructure.config import Settings
        def stop(step):
            if step == {step!r}:
                os.kill(os.getpid(), signal.SIGKILL)
        locking._checkpoint = stop
        build_container(Settings()).locks.unlock({secret}={value!r})
        """
    )
    env = {
        **os.environ,
        "PPOS_LOCAL_DATA_DIR": str(old.local_data_dir),
        "PYTHONPATH": f"{REPO_ROOT / 'packages'}{os.pathsep}{REPO_ROOT / 'apps' / 'api'}",
    }
    before = _row(old)
    done = subprocess.run([sys.executable, "-c", child], env=env, capture_output=True, timeout=60)
    assert done.returncode == -signal.SIGKILL, done.stderr.decode()
    after = _row(old)
    assert (after == before) is (step != "committed")
    _all_ways_in(old, clock)


@pytest.mark.parametrize("step", STEPS)
def test_a_failure_at_any_step_does_not_stop_the_unlock(
    old: Settings, clock: FixedClock, step: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    def fail(at: str) -> None:
        if at == step:
            raise OSError(28, "No space left on device")

    monkeypatch.setattr(locking, "_checkpoint", fail)
    c = build_container(old, clock)
    c.locks.unlock(sample.LOCK_PASSWORD)
    sample.check_locked(c)
    monkeypatch.undo()
    _all_ways_in(old, clock)
    assert json.loads(str(_row(old)["kdf"]))["password"] == kdf.LOCK_KDF


def test_an_upgrade_never_undoes_a_password_change_made_meanwhile(
    old: Settings, clock: FixedClock, monkeypatch: pytest.MonkeyPatch
) -> None:
    slow, other = build_container(old, clock), build_container(old, clock)

    def change_first(step: str) -> None:
        if step == "derived":
            monkeypatch.undo()
            other.locks.change_password("a new password", current=sample.LOCK_PASSWORD)

    monkeypatch.setattr(locking, "_checkpoint", change_first)
    slow.locks.unlock(sample.LOCK_PASSWORD)
    c = build_container(old, clock)
    with pytest.raises(ValidationError, match="wrong password"):
        c.locks.unlock(sample.LOCK_PASSWORD)
    c.locks.unlock("a new password")
    sample.check_locked(c)


def test_a_second_lock_is_never_written_over_the_first(
    container: Container, settings: Settings, clock: FixedClock
) -> None:
    late = build_container(settings, clock)
    container.locks.setup("the first password")
    late.locks._keys = lambda: None  # type: ignore[method-assign]  # it looked a moment too early
    with pytest.raises(ConflictError):
        late.locks.setup("the second password")
    container.locks.lock()
    container.locks.unlock("the first password")


@pytest.mark.parametrize(
    "bad",
    [
        "",
        "not json",
        "[]",
        "null",
        "{}",
        '{"n": 1073741824, "r": 8, "p": 1}',
        '{"n": 32768, "r": 8}',
        '{"password": 5, "recovery": 5}',
        '{"password": {"alg": "argon2id", "memory_kib": 4294967295, "iterations": 3, "lanes": 4}}',
    ],
)
def test_damaged_lock_settings_give_a_clear_error_and_the_app_still_starts(
    old: Settings, clock: FixedClock, bad: str
) -> None:
    _set_kdf(old, bad)
    before = _row(old)
    with TestClient(create_app(old, clock), base_url="http://127.0.0.1") as client:
        client.headers["Authorization"] = f"Bearer {client.app.state.api_token}"  # type: ignore[attr-defined]
        assert client.get("/api/lock").json()["configured"] is True
        r = client.post("/api/lock/unlock", json={"password": sample.LOCK_PASSWORD})
        assert r.status_code == 422 and "damaged" in r.json()["detail"]
        # changing the idle time does not touch the key settings
        assert client.patch("/api/lock", json={"idle_minutes": 5}).status_code == 200
    assert _row(old) == {**before, "idle_minutes": 5}


def test_a_damaged_password_half_can_be_repaired_with_the_recovery_key(
    old: Settings, clock: FixedClock
) -> None:
    _set_kdf(old, json.dumps({"password": {"alg": "x"}, "recovery": OLD_KDF}))
    c = build_container(old, clock)
    with pytest.raises(KdfError, match="recovery key"):
        c.locks.unlock(sample.LOCK_PASSWORD)
    c.locks.change_password("a new password", recovery_key=RECOVERY)
    c.locks.lock()
    c.locks.unlock("a new password")
    sample.check_locked(c)


def test_stronger_settings_from_a_newer_version_are_kept(
    container: Container, settings: Settings, clock: FixedClock
) -> None:
    strong = {**kdf.LOCK_KDF, "iterations": kdf.LOCK_KDF["iterations"] + 1}
    locks = locking.LockService(container.uow, clock, container.locks._crypto, kdf=strong)
    locks.setup("made elsewhere")
    before = _row(settings)
    build_container(settings, clock).locks.unlock("made elsewhere")
    assert _row(settings) == before


# --------------------------------------------------------------------------- encrypted backups
def test_an_old_encrypted_backup_is_readable_and_new_ones_use_the_new_setting(
    old: Settings, clock: FixedClock, tmp_path: Path
) -> None:
    assert OLD_BACKUP.read_bytes().startswith(b"PPOSENC1")
    info = create_backup(old, passphrase=PASSPHRASE)
    head = info.path.read_bytes()[:HEADER]
    want = [kdf.BACKUP_KDF[k] for k in ("memory_kib", "iterations", "lanes")]
    assert head.startswith(b"PPOSENC2")
    assert [int.from_bytes(head[i : i + 4], "big") for i in (24, 28, 32)] == want
    again = Settings(local_data_dir=tmp_path / "again", web_dist_dir=tmp_path / "x")
    restore_backup(again, info.path, passphrase=PASSPHRASE)
    sample.check(build_container(again, clock))


def _with(blob: bytes, at: int, value: int) -> bytes:
    return blob[:at] + value.to_bytes(4, "big") + blob[at + 4 :]


def test_a_manipulated_header_gives_an_error_and_never_takes_the_memory(tmp_path: Path) -> None:
    resource = pytest.importorskip("resource")  # not on Windows

    src, enc, out = tmp_path / "a", tmp_path / "a.enc", tmp_path / "out"
    src.write_bytes(b"x" * 5000)
    encrypt_file(src, enc, PASSPHRASE)
    decrypt_file(enc, out, PASSPHRASE)
    new, old_file = enc.read_bytes(), OLD_BACKUP.read_bytes()
    huge = 2**32 - 1
    peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    cases = [_with(b, at, v) for b in (new, old_file) for at in (24, 28, 32) for v in (0, huge)]
    cases += [_with(new, HEADER, v) for v in (0, 15, 2**20 + 17, huge)]  # a chunk's length
    cases += [new[:n] for n in (8, 20, HEADER - 1, HEADER, HEADER + 2, HEADER + 40, len(new) - 1)]
    salt = new[:8] + bytes([new[8] ^ 1]) + new[9:]
    cases += [salt, new + b"\0", _with(new, 28, 2), b"PPOSENC1" + new[8:]]
    for i, blob in enumerate(cases):
        bad = tmp_path / f"bad{i}.enc"
        bad.write_bytes(blob)
        with pytest.raises(BackupCryptoError):
            decrypt_file(bad, out, PASSPHRASE)
    grown = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss - peak
    assert grown < 300 * 1024 or sys.platform == "darwin"  # KiB on Linux; the old limit is 256 MiB
    (tmp_path / "newer.enc").write_bytes(MAGIC[:-1] + b"9" + new[8:])
    with pytest.raises(BackupCryptoError, match="newer version"):
        decrypt_file(tmp_path / "newer.enc", out, PASSPHRASE)


def test_a_passphrase_opens_the_backup_however_the_keyboard_builds_its_letters(
    tmp_path: Path,
) -> None:
    (tmp_path / "a").write_bytes(b"data")
    encrypt_file(tmp_path / "a", tmp_path / "e", "caf\u00e9 synthetic words")
    decrypt_file(tmp_path / "e", tmp_path / "o", "cafe\u0301 synthetic words")
    assert (tmp_path / "o").read_bytes() == b"data"
