"""`ppos serve` upgrades the database itself: with the lock, a backup first, all or nothing."""

from __future__ import annotations

import argparse
import json
import shutil
import sqlite3
from pathlib import Path

import pytest

from ppos import cli
from ppos.cli import main
from ppos.infrastructure import migrations as mig
from ppos.infrastructure.config import DEFAULT_MIGRATIONS_DIR, Settings
from ppos.infrastructure.db import connect
from tests.portkit import foreign, free_ports

LAST = len(mig.discover(DEFAULT_MIGRATIONS_DIR))


def old_database(data: Path, version: int = LAST - 2) -> Path:
    (data / "db").mkdir(parents=True)
    conn = connect(data / "db" / "ppos.sqlite3")
    mig.upgrade(conn, mig.discover(DEFAULT_MIGRATIONS_DIR), target=version)
    conn.close()
    return data


def layout(db: Path) -> list[tuple[str, str]]:
    conn = sqlite3.connect(db)
    try:
        rows = conn.execute("SELECT name, coalesce(sql, '') FROM sqlite_master ORDER BY name")
        done = conn.execute("SELECT version FROM schema_migrations ORDER BY version").fetchall()
        return [*rows.fetchall(), ("versions", str(done))]
    finally:
        conn.close()


def backups(data: Path) -> list[Path]:
    return sorted((data / "backups").glob("*pre-migrate-up.tar.gz"))


@pytest.fixture
def served(monkeypatch: pytest.MonkeyPatch) -> list[int]:
    import uvicorn

    ports: list[int] = []
    monkeypatch.setattr(uvicorn, "run", lambda *a, **k: ports.append(k["port"]))
    monkeypatch.delenv("PPOS_NO_AUTO_MIGRATE", raising=False)
    return ports


def serve(data: Path) -> int:
    return main(["--data-dir", str(data), "serve", "--port", str(free_ports()), "--no-open"])


def test_serve_backs_up_and_upgrades(
    tmp_path: Path, served: list[int], capsys: pytest.CaptureFixture[str]
) -> None:
    data = old_database(tmp_path / "data")
    assert serve(data) == 0 and len(served) == 1
    assert layout(data / "db/ppos.sqlite3")[-1] == (
        "versions",
        str([(n,) for n in range(1, LAST + 1)]),
    )
    assert len(backups(data)) == 1 and str(backups(data)[0]) in capsys.readouterr().err
    assert serve(data) == 0 and len(backups(data)) == 1  # nothing to do, no second backup


def test_the_switch_that_forbids_it(
    tmp_path: Path,
    served: list[int],
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    data = old_database(tmp_path / "data")
    before = layout(data / "db/ppos.sqlite3")
    monkeypatch.setenv("PPOS_NO_AUTO_MIGRATE", "1")
    assert serve(data) == 1 and served == []
    assert "migrate up" in capsys.readouterr().err
    assert layout(data / "db/ppos.sqlite3") == before and not backups(data)


def test_an_upgrade_that_fails_half_way_leaves_the_data_as_it_was(
    tmp_path: Path,
    served: list[int],
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    broken = tmp_path / "migrations"
    shutil.copytree(DEFAULT_MIGRATIONS_DIR, broken)
    (broken / f"{LAST + 1:04d}_broken.up.sql").write_text("CREATE TABLE half (x);\nnot sql;\n")
    monkeypatch.setenv("PPOS_MIGRATIONS_DIR", str(broken))
    data = old_database(tmp_path / "data")
    before = layout(data / "db/ppos.sqlite3")
    assert serve(data) == 1 and served == []
    said = capsys.readouterr().err
    assert "could not be upgraded" in said and "as it was" in said
    assert str(backups(data)[0]) in said
    assert layout(data / "db/ppos.sqlite3") == before  # the two good ones went back too


def test_a_backup_that_fails_stops_it(
    tmp_path: Path,
    served: list[int],
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    def no_room(*_: object, **__: object) -> None:
        raise OSError("no space left on device")

    data = old_database(tmp_path / "data")
    before = layout(data / "db/ppos.sqlite3")
    monkeypatch.setattr(cli, "create_backup", no_room)
    assert serve(data) == 1 and served == []
    said = capsys.readouterr().err
    assert "backup before the upgrade failed" in said and "as it was" in said
    assert layout(data / "db/ppos.sqlite3") == before


@pytest.mark.parametrize("start", [1, 20, 40])
def test_all_at_once_gives_the_same_layout_as_one_by_one(tmp_path: Path, start: int) -> None:
    every = mig.discover(DEFAULT_MIGRATIONS_DIR)
    one = old_database(tmp_path / "one", start) / "db/ppos.sqlite3"
    all_at_once = old_database(tmp_path / "all", start) / "db/ppos.sqlite3"
    conn = connect(one)
    mig.upgrade(conn, every)
    conn.close()
    conn = connect(all_at_once)
    mig.upgrade(conn, every, at_once=True)
    conn.close()
    assert layout(one) == layout(all_at_once)


def test_serve_sh_leaves_the_upgrade_to_the_program() -> None:
    script = Path(cli.__file__).parents[2] / "commands" / "serve.sh"
    assert "migrate_if_needed" not in script.read_text()


def test_an_earlier_version_that_started_meanwhile_is_seen_before_the_upgrade(
    tmp_path: Path,
    served: list[int],
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    """It takes no lock, so the record is looked at again once the lock is ours."""
    data = old_database(tmp_path / "data")
    before = layout(data / "db/ppos.sqlite3")
    with foreign(free_ports(2) + 1) as other:
        port = int(other.args[-1])  # type: ignore[index,arg-type]
        real = cli._settings

        def then_it_starts(args: argparse.Namespace) -> Settings:
            (data / "config").mkdir(exist_ok=True)
            record = {"pid": other.pid, "host": "127.0.0.1", "port": port}
            (data / "config/server.json").write_text(json.dumps(record))
            return real(args)

        monkeypatch.setattr(cli, "_settings", then_it_starts)
        assert serve(data) == 1 and served == []
    assert "already running" in capsys.readouterr().err
    assert layout(data / "db/ppos.sqlite3") == before and not backups(data)
