"""B-165: with PPOS_STAGING_DIR, a crash during a copy, backup or restore leaves an unencrypted
archive in a folder that several installations may share. Each removes what it made, and only that:
everything else is left alone and named in Settings. Real files, and processes killed with -9."""

from __future__ import annotations

import json
import os
import shutil
import socket
import subprocess
import sys
import textwrap
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from ppos.infrastructure import backup, scratch
from ppos.infrastructure.backup import create_backup, recover_at_start, restore_backup, staging
from ppos.infrastructure.config import REPO_ROOT, Settings
from ppos_api.main import create_app
from tests.integration.test_restore_own_files import bound, mounts_below

pytestmark = pytest.mark.skipif(os.name != "posix", reason="kill -9, file locks and links")
PASS = "a long enough passphrase"
NOTE, LOCK = scratch.MARKER, scratch.LOCK
BOOKKEEPING = {NOTE, f"{NOTE}.tmp", LOCK}  # none of them holds anything of the data


def installation(where: Path) -> Settings:
    settings = Settings(local_data_dir=where / "data")  # all are called "data"
    create_app(settings)
    return settings


@pytest.fixture
def shared(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    folder = tmp_path / "shared-scratch"
    folder.mkdir()
    monkeypatch.setenv("PPOS_STAGING_DIR", str(folder))
    return folder


def child(settings: Settings, body: str) -> subprocess.Popen[str]:
    """A real process of this installation that runs ``body``."""
    head = textwrap.dedent(f"""
        import os, signal, sys, time
        from pathlib import Path
        from ppos.infrastructure import backup, scratch
        from ppos.infrastructure.config import Settings
        settings = Settings(local_data_dir=Path({str(settings.local_data_dir)!r}))
        def die(*a, **k):
            os.kill(os.getpid(), signal.SIGKILL)
    """)
    env = {**os.environ, "PYTHONPATH": os.pathsep.join(sys.path), "PYTHONDONTWRITEBYTECODE": "1"}
    return subprocess.Popen(
        [sys.executable, "-c", head + textwrap.dedent(body)],
        cwd=REPO_ROOT,
        env=env,
        stdout=subprocess.PIPE,
        text=True,
    )


def killed(settings: Settings, body: str) -> None:
    process = child(settings, body)
    process.communicate(timeout=60)
    assert process.returncode == -9


def leftover(settings: Settings) -> Path:
    """A process is killed while the finished, unencrypted archive is in the scratch folder."""
    folder = scratch.configured()
    assert folder is not None
    before = set(folder.glob(f"{scratch.PREFIX}*"))
    killed(
        settings,
        """
        with backup.staging(settings, "copy") as tmp:
            backup._create_backup(settings, "copy", tmp)
            die()
        """,
    )
    (made,) = set(folder.glob(f"{scratch.PREFIX}*")) - before
    assert list(made.glob("*.tar.gz"))
    return made


def tree(*folders: Path) -> dict[str, Any]:
    """Everything below, without following links: kind, content, owner."""
    out: dict[str, Any] = {}
    for folder in folders:
        for path in sorted([folder, *folder.rglob("*")]):
            info = path.lstat()
            if path.is_symlink():
                what: Any = ("link", os.readlink(path))
            elif path.is_file():
                what = path.read_bytes()
            else:
                what = "folder" if path.is_dir() else "special"
            out[str(path)] = (what, info.st_uid, info.st_mode)
    return out


def neighbours(shared: Path, outside: Path) -> list[Path]:
    """Things in the shared folder that are nobody's to remove, and a folder outside it."""
    outside.mkdir()
    (outside / "precious.txt").write_text("outside", encoding="utf-8")
    (shared / "holiday.jpg").write_bytes(b"not yours")
    (shared / "photos").mkdir()
    (shared / "photos" / "one.jpg").write_bytes(b"not yours either")
    old = shared / ".data.tmp-copy-99999999-1-old12345"  # from a version before the notes
    old.mkdir()
    (old / "ppos.sqlite3").write_bytes(b"whose?")
    bare = shared / f"{scratch.PREFIX}copy-99999999-1-nonote"
    bare.mkdir()
    (bare / "backup.tar.gz").write_bytes(b"whose?")
    return [shared / "holiday.jpg", shared / "photos", old, bare]


def note_of(folder: Path) -> dict[str, Any]:
    return json.loads((folder / NOTE).read_text(encoding="utf-8"))


def named(settings: Settings) -> dict[str, str]:
    return {item["path"]: item["why"] for item in scratch.leftovers(settings)[0]}


# ------------------------------------------------------------------- removed
@pytest.mark.parametrize("step", ["backup", "encrypted", "decrypt", "verify", "upload", "look"])
def test_what_a_killed_process_left_is_removed_at_the_next_start(
    tmp_path: Path, shared: Path, step: str
) -> None:
    mine, outside = installation(tmp_path / "a"), tmp_path / "outside"
    neighbours(shared, outside)
    plain = create_backup(mine).path
    secret = create_backup(mine, passphrase=PASS).path
    before = tree(shared, outside)
    body = {
        "backup": "import tarfile; tarfile.TarFile.add = die; backup.create_backup(settings)",
        "encrypted": f"""
            backup.encrypt_file = die; backup.create_backup(settings, passphrase={PASS!r})
        """,
        "decrypt": f"""
            with backup.plain_archive(Path({str(secret)!r}), {PASS!r}, settings) as p:
                die()
        """,
        "verify": f"backup._sha256 = die; backup._safety_is_good(Path({str(plain)!r}), settings)",
        "upload": """
            with backup.staging(settings, "upload") as tmp:
                (tmp / "upload.tar.gz").write_bytes(b"x" * 100); die()
        """,
        "look": """
            with backup.staging(settings, "look") as tmp:
                (tmp / "ppos.sqlite3").write_bytes(b"x" * 100); die()
        """,
    }[step]
    killed(mine, body)
    assert tree(shared, outside) != before
    recover_at_start(mine)
    assert tree(shared, outside) == before


# the file system calls of the scratch folder; the process is killed just before the n-th one
KILL_AT = """
    seen, stop, place = [0], {n}, {place!r}
    def hook(event, args):
        if event == "fcntl.flock":
            pass
        elif event in ("os.mkdir", "os.remove", "os.rmdir", "os.rename", "shutil.rmtree"):
            if not (str(args[0]).startswith(place) or args[-1] not in (-1, None)):
                return
        elif event == "open":
            ours = (scratch.LOCK, scratch.MARKER)
            if not (str(args[0]).startswith(place) or str(args[0]) in ours):
                return
        else:
            return
        seen[0] += 1
        if seen[0] == stop:
            die()
    sys.addaudithook(hook)
"""

WORK = {
    "backup": "backup.create_backup(settings)",
    "encrypted": f"backup.create_backup(settings, passphrase={PASS!r})",
    "decrypt": "with backup.plain_archive(Path({archive!r}), PASS, settings): pass",
    "cleaning": "scratch.clean(settings)",
}


@pytest.mark.parametrize("work", list(WORK))
def test_a_kill_at_every_step_leaves_nothing_that_cannot_go(
    tmp_path: Path, shared: Path, work: str
) -> None:
    """Whenever the process dies, the next start removes every byte of data; what may stay is a
    folder with nothing but its own bookkeeping, and that one is named."""
    mine, outside = installation(tmp_path / "a"), tmp_path / "outside"
    neighbours(shared, outside)
    secret = create_backup(mine, passphrase=PASS).path
    if work == "cleaning":
        made = leftover(mine)
        (made / "deeper").mkdir()
        (made / "deeper" / "more.bin").write_bytes(b"data")
        shutil.copytree(made, tmp_path / "kept-for-the-next-round")
    scratch.clean(mine)
    before = tree(shared, outside)
    body = WORK[work].replace("{archive!r}", repr(str(secret))).replace("PASS", repr(PASS))
    for n in range(1, 80):
        if work == "cleaning":
            shutil.copytree(tmp_path / "kept-for-the-next-round", made)
        process = child(mine, textwrap.dedent(KILL_AT.format(n=n, place=str(shared))) + body)
        process.communicate(timeout=60)
        if process.returncode == 0:
            break  # there is no n-th step
        assert process.returncode == -9
        recover_at_start(mine)
        now = tree(shared, outside)
        assert {k: now.get(k) for k in before} == before, f"step {n}: a neighbour changed"
        rest = [Path(p) for p in set(now) - set(before)]
        folders = [p for p in rest if p.is_dir()]
        assert all(p.name in BOOKKEEPING for p in rest if p not in folders), (n, rest)
        assert all(str(p) in named(mine) for p in folders), (n, rest)
        for p in folders:
            shutil.rmtree(p)
    else:
        pytest.fail("the work never finished")
    assert n > (5 if work == "cleaning" else 8), "the steps were not counted"
    recover_at_start(mine)
    assert tree(shared, outside) == before


def test_a_crash_during_a_restore(tmp_path: Path, shared: Path) -> None:
    mine = installation(tmp_path / "a")
    secret = create_backup(mine, passphrase=PASS).path
    for die_in in ("_read_manifest", "_create_backup"):  # decrypted; then the safety backup
        killed(
            mine,
            f"""
            backup.{die_in} = die
            backup.restore_into_running_app(settings, Path({str(secret)!r}), {PASS!r})
            """,
        )
        assert [p for p in shared.rglob("*") if ".tar.gz" in p.name], die_in
        recover_at_start(mine)
        assert list(shared.iterdir()) == []


def test_the_normal_end_leaves_nothing(tmp_path: Path, shared: Path) -> None:
    mine = installation(tmp_path / "a")
    archive = create_backup(mine, passphrase=PASS, check=True).path
    restore_backup(mine, archive, force=True, passphrase=PASS)
    assert list(shared.iterdir()) == [] and not scratch._ACTIVE


# ------------------------------------------------------------------- left alone
def test_only_its_own_is_removed_from_a_shared_folder(tmp_path: Path, shared: Path) -> None:
    a, b, outside = installation(tmp_path / "a"), installation(tmp_path / "b"), tmp_path / "out"
    others = neighbours(shared, outside)
    mine, theirs = leftover(a), leftover(b)
    before = tree(shared, outside)

    recover_at_start(b)
    now = tree(shared, outside)
    assert not theirs.exists()
    assert now == {k: v for k, v in before.items() if not k.startswith(str(theirs))}

    assert set(named(b)) == {str(mine), str(others[2]), str(others[3])}
    assert "Another installation" in named(b)[str(mine)]
    assert "Nothing says" in named(b)[str(others[2])]
    assert set(scratch.leftovers(b)[1]) == {str(others[0]), str(others[1])}
    assert tree(shared, outside) == now  # naming changes nothing

    recover_at_start(a)
    assert not mine.exists()
    assert tree(shared, outside) == {k: v for k, v in now.items() if not k.startswith(str(mine))}


def _rewrite(folder: Path, **change: Any) -> None:
    note = {**note_of(folder), **change}
    (folder / NOTE).write_text(json.dumps(note), encoding="utf-8")


def _replace_note(folder: Path, make: Any) -> None:
    (folder / NOTE).unlink()
    make(folder / NOTE)


DOUBTS: dict[str, tuple[Any, str]] = {
    "garbage": (lambda f, _: (f / NOTE).write_bytes(b"\xff\x00{"), "damaged"),
    "empty": (lambda f, _: (f / NOTE).write_bytes(b""), "damaged"),
    "a list": (lambda f, _: (f / NOTE).write_text("[1]"), "damaged"),
    "deeply nested": (lambda f, _: (f / NOTE).write_text("[" * 4000), "damaged"),
    "huge": (lambda f, _: _rewrite(f, extra="x" * 10_000), "damaged"),
    "newer format": (lambda f, _: _rewrite(f, version=2), "damaged"),
    "a number for a name": (lambda f, _: _rewrite(f, install=1), "damaged"),
    "of another folder": (lambda f, _: _rewrite(f, name="ppos-scratch-copy-1-1-x"), "damaged"),
    "other install": (lambda f, _: _rewrite(f, install="0" * 12), "Another installation"),
    "other data folder": (lambda f, _: _rewrite(f, data="/elsewhere/data"), "Another install"),
    "other computer": (lambda f, _: _rewrite(f, host="not-" + socket.gethostname()), "computer"),
    "no note": (lambda f, _: (f / NOTE).unlink(), "Nothing says"),
    "note is a folder": (lambda f, _: _replace_note(f, Path.mkdir), "damaged"),
    "note is a pipe": (lambda f, _: _replace_note(f, os.mkfifo), "damaged"),
    "note is a link": (
        lambda f, out: (
            (out / "note").write_text((f / NOTE).read_text()),
            _replace_note(f, lambda p: p.symlink_to(out / "note")),
        ),
        "damaged",
    ),
    "no lock": (lambda f, _: (f / LOCK).unlink(), "cannot tell"),
    "lock is a link": (
        lambda f, out: ((f / LOCK).unlink(), (f / LOCK).symlink_to(out / "precious.txt")),
        "cannot tell",
    ),
    "lock is a folder": (lambda f, _: ((f / LOCK).unlink(), (f / LOCK).mkdir()), "cannot tell"),
    "folder of another user": (lambda f, _: os.chown(f, 65534, -1), "another user"),
    "note of another user": (lambda f, _: os.chown(f / NOTE, 65534, -1), "another user"),
    "a file of another user": (
        lambda f, _: ((f / "theirs").write_text("x"), os.chown(f / "theirs", 65534, -1)),
        "another user",
    ),
    "a file of another user deeper": (
        lambda f, _: (
            (f / "sub").mkdir(),
            (f / "sub" / "theirs").write_text("x"),
            os.chown(f / "sub" / "theirs", 65534, -1),
        ),
        "another user",
    ),
    "renamed by the person": (lambda f, _: f.rename(f.with_name(f.name + "keep")), "damaged"),
}


@pytest.mark.parametrize("doubt", list(DOUBTS))
def test_in_doubt_nothing_is_removed(tmp_path: Path, shared: Path, doubt: str) -> None:
    if "another user" in DOUBTS[doubt][1] and os.getuid() != 0:
        pytest.skip("only root can give a file away")
    mine, outside = installation(tmp_path / "a"), tmp_path / "outside"
    neighbours(shared, outside)
    folder = leftover(mine)
    change, why = DOUBTS[doubt]
    change(folder, outside)
    folder = next(shared.glob(folder.name + "*"))
    before = tree(shared, outside)
    recover_at_start(mine)
    assert tree(shared, outside) == before
    assert why in named(mine)[str(folder)]


def test_a_link_is_never_followed(tmp_path: Path, shared: Path) -> None:
    mine, outside = installation(tmp_path / "a"), tmp_path / "outside"
    neighbours(shared, outside)
    folder = leftover(mine)
    moved = outside / folder.name  # a proven folder outside, and a link to it by its name
    folder.rename(moved)
    folder.symlink_to(moved)
    before = tree(shared, outside)
    recover_at_start(mine)
    assert tree(shared, outside) == before
    assert "link" in named(mine)[str(folder)]
    folder.unlink()
    moved.rename(folder)

    (folder / "to-a-file").symlink_to(outside / "precious.txt")
    (folder / "to-a-folder").symlink_to(outside)
    (folder / "deeper").mkdir()
    (folder / "deeper" / "up").symlink_to(shared)
    before = tree(outside, shared / "photos")
    recover_at_start(mine)
    assert not folder.exists() and tree(outside, shared / "photos") == before


def test_without_a_lock_to_ask_nothing_is_removed(
    tmp_path: Path, shared: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import fcntl

    mine = installation(tmp_path / "a")
    folder = leftover(mine)
    before = tree(shared)

    def no_locks(*args: object) -> None:
        raise OSError("no locks on this file system")

    monkeypatch.setattr(fcntl, "flock", no_locks)
    recover_at_start(mine)
    assert tree(shared) == before and str(folder) in named(mine)
    with staging(mine, "copy") as tmp:  # made without a lock: it gets no note ...
        assert not (tmp / NOTE).exists()
    assert list(shared.iterdir()) == [folder]  # ... and still goes at the normal end


def test_a_leftover_beside_the_data_in_a_shared_parent(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The shared folder is the data folder's parent: a name alone proves nothing there."""
    mine = installation(tmp_path / "a")
    parent = mine.local_data_dir.parent
    old = parent / ".data.tmp-copy-99999999-1-old12345"
    cut = parent / ".data.tmp-restore-new-99999999-1-abc12345"  # never made in PPOS_STAGING_DIR
    for folder in (old, cut):
        folder.mkdir()
        (folder / "x").write_text("x")
    monkeypatch.setenv("PPOS_STAGING_DIR", str(parent))
    recover_at_start(mine)
    assert old.exists() and not cut.exists()
    assert list(named(mine)) == [str(old)] and scratch.leftovers(mine)[1] == []
    with staging(mine, "copy"):
        pass
    monkeypatch.delenv("PPOS_STAGING_DIR")  # it was the shared one: still only named
    recover_at_start(mine)
    assert old.exists() and list(named(mine)) == [str(old)]


@pytest.mark.parametrize("where", ["inside", "deeper", "the folder itself", "between"])
def test_a_bind_mount_in_a_leftover_is_not_emptied(
    tmp_path: Path, shared: Path, where: str
) -> None:
    """A bind mount of the same disk: the same device number as everything around it."""
    mine, outside = installation(tmp_path / "a"), tmp_path / "outside"
    neighbours(shared, outside)
    folder = leftover(mine)
    theirs = tmp_path / "their share"
    theirs.mkdir()
    (theirs / "file.txt").write_text("on the share")
    if where == "the folder itself":  # a folder with a note of ours, mounted over the leftover
        shutil.copytree(folder, theirs, dirs_exist_ok=True)
        point = folder
    else:
        point = folder / "deeper" / "share" if where == "deeper" else folder / "share"
        point.mkdir(parents=True)
    before = tree(shared, outside, theirs)
    # "between": it is mounted after the look at all of it, just before going down
    patch = "scratch.folders.all_below = lambda *a: True" if where == "between" else ""
    out = bound(
        [(theirs, point)],
        f"""
        from pathlib import Path
        from ppos.infrastructure import backup, scratch
        from ppos.infrastructure.config import Settings
        settings = Settings(local_data_dir=Path({str(mine.local_data_dir)!r}))
        {patch}
        backup.recover_at_start(settings)
        print(dict((i["path"], i["why"]) for i in scratch.leftovers(settings)[0]))
        """,
    )
    assert (theirs / "file.txt").read_text() == "on the share"
    if where == "between":  # the rest of the leftover may go; nothing through the mount
        assert tree(shared, outside, theirs).keys() >= {str(point), str(folder / NOTE)}
    else:
        assert tree(shared, outside, theirs) == before
        assert "mounted" in out, out
    assert mounts_below(tmp_path) == []


def test_a_bind_mount_in_scratch_beside_the_data_is_not_emptied(tmp_path: Path) -> None:
    mine = installation(tmp_path / "a")
    cut = mine.local_data_dir.parent / ".data.tmp-verify-99999999-1-abc12345"
    theirs = tmp_path / "their share"
    theirs.mkdir()
    (theirs / "file.txt").write_text("on the share")
    (cut / "share").mkdir(parents=True)
    bound(
        [(theirs, cut / "share")],
        f"""
        from pathlib import Path
        from ppos.infrastructure import backup
        from ppos.infrastructure.config import Settings
        backup.recover_at_start(Settings(local_data_dir=Path({str(mine.local_data_dir)!r})))
        """,
    )
    assert (theirs / "file.txt").read_text() == "on the share" and cut.exists()
    assert mounts_below(tmp_path) == []


def test_asking_whether_a_place_is_shared_does_not_hang(
    tmp_path: Path, shared: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    mine = installation(tmp_path / "a")
    create_backup(mine)  # the place is noted
    cut = mine.local_data_dir.parent / ".data.tmp-copy-99999999-1-abc12345"
    cut.mkdir()
    real = os.path.realpath
    hangs = threading.Event()

    def realpath(path: Any, **kw: Any) -> str:
        if str(path) == str(shared):
            hangs.wait(20)
        return real(path, **kw)

    monkeypatch.setattr(scratch.os.path, "realpath", realpath)
    monkeypatch.setattr(scratch, "_WAIT", 0.3)
    start = time.monotonic()
    recover_at_start(mine)
    assert time.monotonic() - start < 5 and cut.exists()  # no answer: nothing uncertain goes
    hangs.set()


def test_our_backups_and_a_home_folder_are_not_listed_as_someone_elses(
    tmp_path: Path, shared: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    mine = installation(tmp_path / "a")
    ours = [
        "ppos-20260101T000000123456Z-manual.tar.gz",
        "ppos-20260101T000000123456Z-auto.tar.gz.enc.partial",
        "ppos-copy-20260101T000000123456Z-0123abcd-4567cdef.tar.gz.enc",
    ]
    for name in ours:
        (shared / name).write_text("x")
    old = shared / ".data.tmp-put-back-99999999-1-abc12345"
    old.mkdir()
    (shared / "letter.txt").write_text("mine")
    assert scratch.leftovers(mine)[1] == [str(shared / "letter.txt")]
    assert str(old) in named(mine)
    for home in (shared, shared / "me"):  # the place is the home folder, or above it
        monkeypatch.setenv("HOME", str(home))
        assert scratch.leftovers(mine)[1] == []


# ------------------------------------------------------------------- in use
SLEEPER = """
    with backup.staging(settings, "copy") as tmp:
        (tmp / "archive.tar.gz").write_bytes(b"x")
        print(tmp, flush=True)
        time.sleep(60)
"""


def test_a_folder_that_another_process_works_in_stays(
    tmp_path: Path, shared: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    mine = installation(tmp_path / "a")
    other = child(mine, SLEEPER)
    try:
        assert other.stdout is not None
        folder = Path(other.stdout.readline().strip())
        before = tree(shared)
        partial = mine.backups_dir / f"ppos-x-manual.tar.gz{backup.PARTIAL}"
        partial.write_bytes(b"being written")
        recover_at_start(mine)
        assert tree(shared) == before and named(mine) == {} and partial.exists()
        # its number says nothing from another container: the lock does
        monkeypatch.setattr(scratch, "process_alive", lambda pid: False)
        recover_at_start(mine)
        assert tree(shared) == before and named(mine) == {}
        monkeypatch.undo()
        monkeypatch.setenv("PPOS_STAGING_DIR", str(shared))
        import fcntl  # and where a lock does not keep others out, its process is asked

        monkeypatch.setattr(fcntl, "flock", lambda *a: None)
        recover_at_start(mine)
        assert tree(shared) == before
        monkeypatch.undo()
        monkeypatch.setenv("PPOS_STAGING_DIR", str(shared))
    finally:
        other.kill()
        other.wait()
    recover_at_start(mine)
    assert not folder.exists() and not partial.exists()


def test_what_this_process_works_in_stays(
    tmp_path: Path, shared: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import fcntl

    mine = installation(tmp_path / "a")
    with staging(mine, "copy") as tmp:
        (tmp / "archive.tar.gz").write_bytes(b"x")
        before = tree(shared)
        recover_at_start(mine)
        assert tree(shared) == before and named(mine) == {}
        with monkeypatch.context() as patch:  # where a process can take its own lock again
            patch.setattr(fcntl, "flock", lambda *a: None)
            recover_at_start(mine)
            assert tree(shared) == before
        scratch._ACTIVE.discard(tmp)  # even without the list, its own lock keeps it out
        recover_at_start(mine)
        assert tree(shared) == before
    assert list(shared.iterdir()) == []


@pytest.mark.parametrize("mtime", [0, 4_000_000_000])
def test_neither_a_reused_process_number_nor_the_clock_matters(
    tmp_path: Path, shared: Path, mtime: int
) -> None:
    mine = installation(tmp_path / "a")
    sleeper = subprocess.Popen(["sleep", "60"])
    try:
        folder = leftover(mine)
        _rewrite(folder, process=f"{sleeper.pid}-1")  # its number belongs to another program now
        renamed = folder.with_name(f"{scratch.PREFIX}copy-{sleeper.pid}-1-abcdefgh")
        folder.rename(renamed)
        _rewrite(renamed, name=renamed.name)
        for path in [renamed, *renamed.rglob("*")]:
            os.utime(path, (mtime, mtime))
        recover_at_start(mine)
        assert list(shared.iterdir()) == []
    finally:
        sleeper.kill()
        sleeper.wait()


def test_an_older_version_at_work_there_keeps_the_partial_backups(
    tmp_path: Path, shared: Path
) -> None:
    mine = installation(tmp_path / "a")
    sleeper = subprocess.Popen(["sleep", "60"])
    try:
        old = shared / f".data.tmp-copy-{scratch.process_tag(sleeper.pid)}-abc12345"
        old.mkdir()
        partial = mine.backups_dir / f"ppos-x-manual.tar.gz{backup.PARTIAL}"
        mine.backups_dir.mkdir(exist_ok=True)
        partial.write_bytes(b"being written")
        recover_at_start(mine)
        assert partial.exists() and old.exists() and named(mine) == {}
    finally:
        sleeper.kill()
        sleeper.wait()
    recover_at_start(mine)
    assert not partial.exists() and str(old) in named(mine)


def test_odd_names_and_a_data_folder_that_is_not_there(tmp_path: Path, shared: Path) -> None:
    mine = installation(tmp_path / "a")
    Path(os.fsdecode(os.fsencode(shared) + b"/odd-\xff")).write_bytes(b"x")
    app = create_app(mine)
    auth = {"Authorization": f"Bearer {app.state.api_token}"}
    with TestClient(app, base_url="http://127.0.0.1", headers=auth) as client:
        answer = client.get("/api/backup")
        assert answer.status_code == 200 and answer.json()["staging_other"]
    nowhere = Settings(local_data_dir=tmp_path / "nowhere")
    recover_at_start(nowhere)
    assert scratch.leftovers(nowhere) == ([], []) and not nowhere.local_data_dir.exists()


# ------------------------------------------------------------------- earlier places
@pytest.mark.parametrize("now", ["changed", "removed"])
def test_an_earlier_place_is_remembered(
    tmp_path: Path, shared: Path, monkeypatch: pytest.MonkeyPatch, now: str
) -> None:
    mine, outside = installation(tmp_path / "a"), tmp_path / "outside"
    neighbours(shared, outside)
    before = tree(shared, outside)
    leftover(mine)
    if now == "changed":
        monkeypatch.setenv("PPOS_STAGING_DIR", str(tmp_path / "second"))
    else:
        monkeypatch.delenv("PPOS_STAGING_DIR")
    recover_at_start(mine)
    assert tree(shared, outside) == before
    assert set(named(mine)) == {p for p in before if "99999999" in Path(p).name}
    assert scratch.leftovers(mine)[1] == []  # other things are only listed for the folder now set
    assert not (tmp_path / "second").exists()


def test_a_place_that_is_gone_or_hangs_does_not_hold_up_the_start(
    tmp_path: Path, shared: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    mine = installation(tmp_path / "a")
    folder = leftover(mine)
    away = tmp_path / "unplugged"
    shared.rename(away)
    monkeypatch.delenv("PPOS_STAGING_DIR")
    partial = mine.backups_dir / f"ppos-x-manual.tar.gz{backup.PARTIAL}"
    mine.backups_dir.mkdir(exist_ok=True)
    partial.write_bytes(b"cut")
    recover_at_start(mine)
    assert not shared.exists() and (away / folder.name).exists() and not partial.exists()

    away.rename(shared)  # a drive that does not answer: nothing is known, so nothing goes
    partial.write_bytes(b"cut")
    monkeypatch.setattr(scratch, "_clean_place", lambda *a: time.sleep(20))
    monkeypatch.setattr(scratch, "_WAIT", 0.3)
    start = time.monotonic()
    recover_at_start(mine)
    assert time.monotonic() - start < 5 and folder.exists() and partial.exists()


def test_the_list_of_places_stays_on_this_computer(
    tmp_path: Path, shared: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    mine = installation(tmp_path / "a")
    archive = create_backup(mine).path
    listing = mine.local_data_dir / scratch.PLACES_FILE
    assert str(shared) in listing.read_text()
    with backup.tarfile.open(archive) as tar:
        assert not [n for n in tar.getnames() if "staging" in n]
    monkeypatch.setenv("PPOS_STAGING_DIR", str(tmp_path / "second"))
    restore_backup(mine, archive, force=True)
    assert str(shared) in listing.read_text() and str(tmp_path / "second") in listing.read_text()

    listing.write_text("{broken")
    create_backup(mine)
    assert listing.with_name(listing.name + ".damaged").read_text() == "{broken"
    assert json.loads(listing.read_text())["places"] == [str(tmp_path / "second")]


# ------------------------------------------------------------------- Settings, mounts
@contextmanager
def mounted(folder: Path, options: str) -> Iterator[None]:
    done = subprocess.run(
        ["mount", "-t", "tmpfs", "-o", options, "tmpfs", str(folder)],
        capture_output=True,
        check=False,
    )
    if done.returncode:
        pytest.skip("cannot mount a small or read-only folder here")
    try:
        yield
    finally:
        subprocess.run(["umount", str(folder)], check=False)
        assert str(folder) not in Path("/proc/self/mounts").read_text()


def test_settings_names_what_is_left(tmp_path: Path, shared: Path) -> None:
    mine = installation(tmp_path / "a")
    with mounted(shared, "size=20m"):
        folder = leftover(mine)
        (shared / "notes.txt").write_text("someone's")
        subprocess.run(["mount", "-o", "remount,ro", str(shared)], check=True)
        app = create_app(mine)  # the start does not fail on it
        auth = {"Authorization": f"Bearer {app.state.api_token}"}
        with TestClient(app, base_url="http://127.0.0.1", headers=auth) as client:
            answer = client.get("/api/backup").json()
        (left,) = answer["staging_left"]
        assert left["path"] == str(folder) and "could not be removed" in left["why"]
        assert answer["staging_other"] == [str(shared / "notes.txt")]
        assert list(folder.glob("*.tar.gz"))


def test_a_full_disk_leaves_nothing_behind(tmp_path: Path, shared: Path) -> None:
    mine = installation(tmp_path / "a")
    (mine.local_data_dir / "documents").mkdir(exist_ok=True)
    (mine.local_data_dir / "documents" / "big.bin").write_bytes(os.urandom(3_000_000))
    with mounted(shared, "size=1m"):
        # as a copy does: the unencrypted archive is written into the scratch folder
        with pytest.raises(OSError, match="No space"), staging(mine, "copy") as tmp:
            backup._create_backup(mine, "copy", tmp)
        assert list(shared.iterdir()) == []
