"""Support tooling: a redacted diagnostics report, pairing from the CLI, uninstall."""

from pathlib import Path

import pytest

from ppos.cli import main
from ppos.infrastructure.pairing import Devices, pairing_secret


def _data(tmp_path: Path) -> str:
    data = tmp_path / "data"
    assert main(["--data-dir", str(data), "migrate", "up", "--no-backup"]) == 0
    return str(data)


def test_doctor_report_has_no_content_and_no_secrets(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    data = _data(tmp_path)
    from ppos.bootstrap import build_container
    from ppos.infrastructure.config import Settings

    c = build_container(Settings(local_data_dir=Path(data)))
    c.tasks.create("Secret plan: call the lawyer about the divorce")
    out = tmp_path / "report.txt"
    assert main(["--data-dir", data, "doctor", "--report", "--out", str(out)]) == 0
    text = out.read_text(encoding="utf-8")
    assert "schema version:" in text and "integrity: ok" in text and "rows per table:" in text
    assert "tasks: 1" in text
    assert "divorce" not in text and "lawyer" not in text  # counts only, never content
    token = Path(data) / "config" / "api_token"
    if token.exists():
        assert token.read_text(encoding="utf-8").strip() not in text
    assert str(Path.home()) not in text.replace(data, "")  # the home folder is redacted
    assert "diagnostics written" in capsys.readouterr().out


def test_pair_prints_a_link_and_reset_revokes(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    data = _data(tmp_path)
    from ppos.infrastructure.config import Settings

    settings = Settings(local_data_dir=Path(data))
    assert main(["--data-dir", data, "pair", "--base-url", "http://192.168.1.9:8765"]) == 0
    first = capsys.readouterr().out
    secret = pairing_secret(settings)
    assert f"http://192.168.1.9:8765/?pair={secret}" in first
    Devices(settings).register()
    assert Devices(settings).count() == 1
    assert main(["--data-dir", data, "pair", "--reset", "--base-url", "http://x:1"]) == 0
    assert pairing_secret(settings) != secret and Devices(settings).count() == 0


def test_uninstall_lists_by_default_and_never_touches_data(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    data = _data(tmp_path)
    assert main(["--data-dir", data, "uninstall"]) == 0
    out = capsys.readouterr().out
    assert "your data stays where it is" in out and "--yes" in out
    assert (Path(data) / "db").exists()
