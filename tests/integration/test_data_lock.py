"""One OS lock per data folder, held for the life of the server (real processes)."""

from __future__ import annotations

import errno
import os
import subprocess
import sys
import tarfile
import time
from collections.abc import Iterator
from pathlib import Path

import pytest

from ppos.cli import main
from ppos.infrastructure.backup import app_is_running, create_backup, restore_backup
from ppos.infrastructure.config import Settings
from tests.portkit import PPOS, App, answers, free_ports

pytestmark = pytest.mark.skipif(os.name != "posix", reason="flock")

LOCK = "config/server.lock"


@pytest.fixture
def port() -> int:
    return free_ports(4)


@pytest.fixture
def app(tmp_path: Path, port: int) -> Iterator[App]:
    made = App(tmp_path / "data", port)
    yield made
    made.end()


def locked(data: Path) -> bool:
    """As another process sees it."""
    code = (
        "import fcntl, sys\n"
        "with open(sys.argv[1]) as f:\n"
        "    fcntl.flock(f, fcntl.LOCK_SH | fcntl.LOCK_NB)\n"
    )
    done = subprocess.run([sys.executable, "-c", code, str(data / LOCK)], capture_output=True)
    return done.returncode != 0


def run(data: Path, *args: str) -> int:
    return main(["--data-dir", str(data), *args])


def test_two_starts_at_once_make_one_server(app: App, port: int) -> None:
    command = [*PPOS, "--data-dir", str(app.data), "serve", "--no-open", "--port", str(port)]
    both = [subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE) for _ in "12"]
    try:
        end = time.monotonic() + 40
        while time.monotonic() < end and all(p.poll() is None for p in both):
            time.sleep(0.1)
        ended = [p for p in both if p.poll() is not None]
        assert len(ended) == 1 and ended[0].returncode == 0
        assert answers(port) and not answers(port + 1)
    finally:
        for p in both:
            p.kill()
            p.communicate()


@pytest.mark.parametrize("record", [None, '{"pid": 999999999, "host": "127.0.0.1", "port": 1}'])
def test_the_lock_holds_when_the_record_is_gone_or_overwritten(
    app: App, capsys: pytest.CaptureFixture[str], record: str | None
) -> None:
    app.start()
    info = app.data / "config/server.json"
    info.unlink() if record is None else info.write_text(record)  # as a second server did
    assert app_is_running(Settings(local_data_dir=app.data))
    assert run(app.data, "status") == 0 and app.address in capsys.readouterr().out
    assert run(app.data, "migrate", "up") == 1
    assert "is running" in capsys.readouterr().err
    assert run(app.data, "stop") == 0 and app.ended()


def test_the_lock_goes_with_a_crash(app: App) -> None:
    app.start()
    assert locked(app.data)
    assert app.process is not None
    app.process.kill()
    app.process.wait()
    assert not locked(app.data) and not app_is_running(Settings(local_data_dir=app.data))
    app.start()  # as after an update: the next one takes it again
    assert locked(app.data)


@pytest.fixture
def held(tmp_path: Path) -> Iterator[Path]:
    """A data folder whose lock another process holds, with no record at all."""
    data = tmp_path / "data"
    assert run(data, "migrate", "up", "--no-backup") == 0
    code = (
        "import sys, time\n"
        "from pathlib import Path\n"
        "from ppos.infrastructure.data_lock import holding\n"
        "with holding(Path(sys.argv[1]), 'serve'):\n"
        "    print('held', flush=True)\n"
        "    time.sleep(120)\n"
    )
    other = subprocess.Popen([sys.executable, "-c", code, str(data)], stdout=subprocess.PIPE)
    assert other.stdout is not None and other.stdout.readline() == b"held\n"
    yield data
    other.kill()
    other.communicate()


@pytest.mark.parametrize("command", [["migrate", "up"], ["restore", "--undo", "--force"], ["demo"]])
def test_commands_go_by_the_lock(
    held: Path, capsys: pytest.CaptureFixture[str], command: list[str]
) -> None:
    assert run(held, *command) == 1
    assert "Nothing was changed" in capsys.readouterr().err


def test_the_lock_file_stays_out_of_backups_and_survives_a_restore(tmp_path: Path) -> None:
    from ppos.infrastructure.data_lock import holding

    settings = Settings(local_data_dir=tmp_path / "data")
    assert run(settings.local_data_dir, "migrate", "up", "--no-backup") == 0
    with holding(settings.local_data_dir, "serve"):
        archive = create_backup(settings).path
        with tarfile.open(archive) as tar:
            assert not [n for n in tar.getnames() if "server.lock" in n]
        aside = restore_backup(settings, archive, force=True)
        assert aside is not None
        assert locked(settings.local_data_dir), "the new folder is not held"
        assert not (aside / LOCK).exists()
    assert not locked(settings.local_data_dir)


def test_a_file_system_without_locks_never_stops_a_start(
    tmp_path: Path, port: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    import fcntl

    import uvicorn

    def no_locks(*_: object) -> None:
        raise OSError(errno.ENOLCK, "No locks available")

    served: list[int] = []
    monkeypatch.setattr(fcntl, "flock", no_locks)
    monkeypatch.setattr(uvicorn, "run", lambda *a, **k: served.append(k["port"]))
    assert run(tmp_path / "data", "serve", "--port", str(port), "--no-open") == 0
    assert served == [port]
