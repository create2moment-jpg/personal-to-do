"""Demo data goes to the demo folder, never into a folder with somebody's data."""

from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest

from ppos.cli import main


def tasks(data: Path) -> int:
    conn = sqlite3.connect(data / "db" / "ppos.sqlite3")
    try:
        return int(conn.execute("SELECT count(*) FROM tasks").fetchone()[0])
    finally:
        conn.close()


@pytest.fixture
def real(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """The owner's folder, exported as the shell setup does."""
    monkeypatch.setenv("HOME", str(tmp_path))
    data = tmp_path / "real"
    assert main(["--data-dir", str(data), "migrate", "up", "--no-backup"]) == 0
    monkeypatch.setenv("PPOS_LOCAL_DATA_DIR", str(data))
    return data


def test_the_demo_does_not_follow_the_exported_data_folder(real: Path, tmp_path: Path) -> None:
    assert main(["demo"]) == 0
    assert tasks(real) == 0 and not (real / "DEMO").exists()
    assert tasks(tmp_path / "PersonalProductivityDemo") > 0
    assert main(["demo"]) == 0  # again: it is ready already


def test_an_explicit_folder_must_be_empty_or_a_demo(
    real: Path, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    assert main(["--data-dir", str(real), "demo"]) == 1
    assert "Nothing was changed" in capsys.readouterr().err
    assert tasks(real) == 0 and not (real / "DEMO").exists()

    other = tmp_path / "papers"
    other.mkdir()
    (other / "letter.txt").write_text("mine")
    assert main(["--data-dir", str(other), "demo"]) == 1
    assert sorted(p.name for p in other.iterdir()) == ["letter.txt"]

    fresh = tmp_path / "fresh"
    fresh.mkdir()
    assert main(["--data-dir", str(fresh), "demo"]) == 0
    assert tasks(fresh) > 0 and main(["--data-dir", str(fresh), "demo"]) == 0
