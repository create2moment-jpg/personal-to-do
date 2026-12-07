"""Support tooling: a redacted diagnostics report, pairing from the CLI, uninstall."""

from pathlib import Path

import pytest

from ppos.cli import main
from ppos.infrastructure.pairing import Devices, redeem_pairing_code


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


def test_pair_prints_a_one_time_link_lists_revokes_and_resets(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    data = _data(tmp_path)
    from ppos.infrastructure.config import Settings

    settings = Settings(local_data_dir=Path(data))
    assert main(["--data-dir", data, "pair", "--base-url", "http://192.168.1.9:8765"]) == 0
    first = capsys.readouterr().out
    code = first.split("?pair=")[1].split()[0]
    assert redeem_pairing_code(settings, code)  # a real, unused code ...
    assert not redeem_pairing_code(settings, code)  # ... that works once
    assert main(["--data-dir", data, "pair", "--base-url", "http://x:1"]) == 0
    assert capsys.readouterr().out.split("?pair=")[1].split()[0] != code  # a new one every time
    Devices(settings).register(label="Firefox on Linux")
    key = Devices(settings).register()
    assert Devices(settings).count() == 2
    assert main(["--data-dir", data, "pair", "--list"]) == 0
    listed = capsys.readouterr().out
    first_id = Devices(settings).entries()[0]["id"]
    assert first_id in listed and "Firefox on Linux" in listed and key not in listed
    assert main(["--data-dir", data, "pair", "--revoke", first_id]) == 0
    assert Devices(settings).count() == 1
    assert main(["--data-dir", data, "pair", "--revoke", "nothere"]) == 1
    assert main(["--data-dir", data, "pair", "--reset", "--base-url", "http://x:1"]) == 0
    assert Devices(settings).count() == 0


def test_encrypted_restore_without_a_terminal_says_what_to_do(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    data = _data(tmp_path)
    pw = tmp_path / "pw.txt"
    pw.write_text("correct horse battery\n", encoding="utf-8")
    monkeypatch.delenv("PPOS_BACKUP_PASSPHRASE", raising=False)
    assert (
        main(
            [
                "--data-dir",
                data,
                "backup",
                "--encrypt",
                "--passphrase-file",
                str(pw),
                "--dest",
                str(tmp_path / "out"),
            ]
        )
        == 0
    )
    archive = next((tmp_path / "out").iterdir())
    monkeypatch.setattr("sys.stdin", open("/dev/null") if Path("/dev/null").exists() else None)  # noqa: SIM115
    with pytest.raises(SystemExit) as stop:
        main(["--data-dir", str(tmp_path / "other"), "restore", str(archive)])
    assert "--passphrase-file" in str(stop.value) and "PPOS_BACKUP_PASSPHRASE" in str(stop.value)
    assert (
        main(
            [
                "--data-dir",
                str(tmp_path / "other"),
                "restore",
                str(archive),
                "--passphrase-file",
                str(pw),
            ]
        )
        == 0
    )


def test_uninstall_lists_by_default_and_never_touches_data(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    data = _data(tmp_path)
    assert main(["--data-dir", data, "uninstall"]) == 0
    out = capsys.readouterr().out
    assert "your data stays where it is" in out and "--yes" in out
    assert (Path(data) / "db").exists()


def test_doctor_warns_about_dev_mode_and_extra_origins(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    """m-R2: a dev setting copied into a real install is not silent."""
    data = _data(tmp_path)
    capsys.readouterr()
    assert main(["--data-dir", data, "doctor"]) == 0
    assert "WARNING" not in capsys.readouterr().out
    monkeypatch.setenv("PPOS_DEV", "true")
    monkeypatch.setenv("PPOS_CORS_ORIGINS", '["http://localhost:9000"]')
    assert main(["--data-dir", data, "doctor"]) == 0
    out = capsys.readouterr().out
    assert "PPOS_DEV is on" in out and "http://localhost:9000" in out
    report = tmp_path / "r.txt"
    assert main(["--data-dir", data, "doctor", "--report", "--out", str(report)]) == 0
    assert "WARNING: PPOS_DEV is on" in report.read_text(encoding="utf-8")


def test_pair_list_shows_when_a_browser_was_last_seen(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    from ppos.infrastructure.config import Settings

    data = _data(tmp_path)
    devices = Devices(Settings(local_data_dir=Path(data)))
    key = devices.register(label="Chrome on Linux")
    capsys.readouterr()
    assert main(["--data-dir", data, "pair", "--list"]) == 0
    assert "last seen never" in capsys.readouterr().out
    assert devices.check(key)
    assert main(["--data-dir", data, "pair", "--list"]) == 0
    assert "last seen 20" in capsys.readouterr().out  # an ISO date
