"""`ppos serve`: a busy port fails clearly, and live pairing codes stay out of service logs."""

import json
import socket
from pathlib import Path

import pytest

from ppos import cli
from ppos.cli import main


def _busy_port() -> tuple[socket.socket, int]:
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.bind(("127.0.0.1", 0))
    s.listen()
    return s, s.getsockname()[1]


def test_a_second_serve_on_a_busy_port_fails_without_opening_a_browser_or_touching_server_json(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    data = tmp_path / "data"
    (data / "config").mkdir(parents=True)
    info = data / "config" / "server.json"
    info.write_text(json.dumps({"host": "127.0.0.1", "port": 1, "pid": 4242}), encoding="utf-8")
    opened: list[str] = []
    monkeypatch.setattr("webbrowser.open", lambda url, *a, **k: opened.append(url))
    s, port = _busy_port()
    try:
        code = main(["--data-dir", str(data), "serve", "--port", str(port), "--open"])
    finally:
        s.close()
    assert code == 1
    assert "already in use" in capsys.readouterr().err
    assert opened == []
    assert (
        json.loads(info.read_text(encoding="utf-8"))["pid"] == 4242
    )  # the running one's file stays
    assert not (data / "config" / "pairing_codes.json").exists()  # and no code was made


def test_port_check_sees_a_free_and_a_busy_port() -> None:
    s, port = _busy_port()
    try:
        assert not cli._port_free("127.0.0.1", port)
    finally:
        s.close()
    assert cli._port_free("127.0.0.1", port)


def test_no_open_serve_makes_and_prints_no_pairing_code(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    import uvicorn

    monkeypatch.setattr(uvicorn, "run", lambda *a, **k: None)
    data = tmp_path / "data"
    assert main(["--data-dir", str(data), "serve", "--port", "0", "--no-open"]) in (0, 1)
    out = capsys.readouterr()
    assert "?pair=" not in out.err + out.out
    assert not (data / "config" / "pairing_codes.json").exists()


# -- the background start (`ppos serve --service`, used by `ppos autostart`) ---------------------
def _keep_streams(monkeypatch: pytest.MonkeyPatch) -> None:
    import sys

    monkeypatch.setattr(sys, "stdout", sys.stdout)
    monkeypatch.setattr(sys, "stderr", sys.stderr)  # --log-file swaps them; restored afterwards


def test_a_service_start_on_a_busy_port_exits_with_the_do_not_retry_code(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _keep_streams(monkeypatch)
    s, port = _busy_port()
    try:
        code = main(["--data-dir", str(tmp_path / "d"), "serve", "--service", "--port", str(port)])
    finally:
        s.close()
    assert code == 3  # the unit lists 3 in RestartPreventExitStatus: no restart loop


def test_a_service_start_logs_to_a_private_file_and_never_makes_a_pairing_code(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import os

    import uvicorn

    _keep_streams(monkeypatch)
    opened: list[str] = []
    monkeypatch.setattr("webbrowser.open", lambda url, *a, **k: opened.append(url))
    monkeypatch.setattr(
        uvicorn, "run", lambda *a, **k: print("serving", file=__import__("sys").stderr)
    )
    data, log = tmp_path / "data", tmp_path / "logs" / "ppos.log"
    assert (
        main(["--data-dir", str(data), "serve", "--service", "--port", "0", "--log-file", str(log)])
        == 0
    )
    assert "serving" in log.read_text(encoding="utf-8")
    assert "data folder:" in log.read_text(encoding="utf-8")
    assert "http://" not in log.read_text(encoding="utf-8")  # no pairing link, only the hint
    assert not (data / "config" / "pairing_codes.json").exists()
    assert opened == []
    if os.name == "posix":
        assert log.stat().st_mode & 0o077 == 0


def test_the_log_file_stays_small(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _keep_streams(monkeypatch)
    stream = cli._RotatingStream(tmp_path / "x.log")
    for _ in range(40):
        stream.write("x" * 100_000 + "\n")
    stream.flush()
    sizes = [p.stat().st_size for p in tmp_path.glob("x.log*")]
    assert max(sizes) <= 1024 * 1024 + 100_001 and len(sizes) <= 4


def _old_database(data: Path) -> None:
    from ppos.infrastructure import migrations as mig
    from ppos.infrastructure.config import DEFAULT_MIGRATIONS_DIR
    from ppos.infrastructure.db import connect

    (data / "db").mkdir(parents=True)
    conn = connect(data / "db" / "ppos.sqlite3")
    migrations = mig.discover(DEFAULT_MIGRATIONS_DIR)
    mig.upgrade(conn, migrations, target=migrations[-1].version - 1)
    conn.execute(
        "INSERT INTO tasks (id, title, status, created_at, updated_at) VALUES"
        " ('t1', 'Keep me', 'backlog', '2026-01-01T00:00:00+00:00', '2026-01-01T00:00:00+00:00')"
    )
    conn.close()


def test_a_service_start_upgrades_the_database_with_a_backup(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import uvicorn

    from ppos.infrastructure import migrations as mig
    from ppos.infrastructure.config import DEFAULT_MIGRATIONS_DIR
    from ppos.infrastructure.db import connect

    _keep_streams(monkeypatch)
    monkeypatch.delenv("PPOS_NO_AUTO_MIGRATE", raising=False)
    monkeypatch.setattr(uvicorn, "run", lambda *a, **k: None)
    data = tmp_path / "data"
    _old_database(data)
    assert main(["--data-dir", str(data), "serve", "--service", "--port", "0"]) == 0
    conn = connect(data / "db" / "ppos.sqlite3")
    assert not mig.pending(conn, mig.discover(DEFAULT_MIGRATIONS_DIR))
    assert conn.execute("SELECT title FROM tasks").fetchone()[0] == "Keep me"
    conn.close()
    assert list((data / "backups").glob("*pre-migrate*"))  # written first


def test_a_service_start_with_no_auto_migrate_stops_with_the_do_not_retry_code(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    _keep_streams(monkeypatch)
    monkeypatch.setenv("PPOS_NO_AUTO_MIGRATE", "1")
    data = tmp_path / "data"
    _old_database(data)
    assert main(["--data-dir", str(data), "serve", "--service", "--port", "0"]) == 3
    assert "ppos migrate up" in capsys.readouterr().err
