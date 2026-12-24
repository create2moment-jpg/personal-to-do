"""Only ``LOCAL_DATA_DIR`` is set: it is not read, so going on would use another folder than the
person meant. Every command and the installer say so and do nothing."""

import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from ppos import cli
from ppos.infrastructure.config import Settings

REPO = Path(__file__).resolve().parents[2]


@pytest.fixture
def env_file(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    for name in list(os.environ):
        if name.upper().endswith("LOCAL_DATA_DIR"):
            monkeypatch.delenv(name)
    path = tmp_path / "the.env"
    monkeypatch.setitem(Settings.model_config, "env_file", (path,))
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    return path


@pytest.mark.parametrize("where", ["environment", "file"])
@pytest.mark.parametrize(
    "command",
    [["doctor"], ["backup"], ["restore", "--undo"], ["serve"], ["--data-dir", "x", "token"]],
)
def test_only_the_old_name_stops_every_command(
    tmp_path: Path,
    env_file: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    where: str,
    command: list[str],
) -> None:
    monkeypatch.chdir(tmp_path)
    if where == "file":
        env_file.write_text(f"export Local_Data_Dir={tmp_path / 'mine'}\n", encoding="utf-8")
    else:
        monkeypatch.setenv("local_data_dir", str(tmp_path / "mine"))
    assert cli.main(command) == 1
    said = capsys.readouterr().err.strip()
    assert "PPOS_LOCAL_DATA_DIR" in said and "\n" not in said
    assert not any((tmp_path / name).exists() for name in ("home", "mine", "x"))


@pytest.mark.parametrize("new", ["environment", "file"])
def test_with_the_full_name_too_the_old_one_is_no_concern(
    tmp_path: Path, env_file: Path, monkeypatch: pytest.MonkeyPatch, new: str
) -> None:
    monkeypatch.setenv("LOCAL_DATA_DIR", str(tmp_path / "other"))
    if new == "file":
        env_file.write_text(f"ppos_local_data_dir={tmp_path / 'data'}\n", encoding="utf-8")
    else:
        monkeypatch.setenv("ppos_local_data_dir", str(tmp_path / "data"))
    assert cli.main(["doctor"]) == 0


def _install(tmp_path: Path, env_text: str) -> subprocess.CompletedProcess[str]:
    copy = tmp_path / "app"
    (copy / "scripts").mkdir(parents=True)
    shutil.copy(REPO / "scripts" / "install.py", copy / "scripts")
    (copy / ".env").write_text(env_text, encoding="utf-8")
    env = {k: v for k, v in os.environ.items() if not k.upper().endswith("LOCAL_DATA_DIR")}
    env |= {"HOME": str(tmp_path / "home"), "XDG_CONFIG_HOME": str(tmp_path / "home")}
    return subprocess.run(
        [sys.executable, str(copy / "scripts" / "install.py"), "--venv", str(tmp_path / "venv")],
        capture_output=True,
        text=True,
        env=env,
        timeout=60,
        check=False,
    )


def test_the_installer_stops_on_an_env_with_only_the_old_name(tmp_path: Path) -> None:
    r = _install(tmp_path, "local_data_dir=/somewhere\n")
    assert r.returncode == 1 and "PPOS_LOCAL_DATA_DIR" in r.stderr, r.stdout + r.stderr
    assert not (tmp_path / "venv").exists()
    assert (tmp_path / "app" / ".env").read_text(encoding="utf-8") == "local_data_dir=/somewhere\n"


@pytest.mark.parametrize(
    "line", ["export PPOS_LOCAL_DATA_DIR=/kept", "ppos_local_data_dir = /kept"]
)
def test_the_installer_keeps_a_folder_written_in_another_way(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, line: str
) -> None:
    import importlib.util

    spec = importlib.util.spec_from_file_location("install", REPO / "scripts" / "install.py")
    assert spec and spec.loader
    install = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(install)
    monkeypatch.setattr(install, "ROOT", tmp_path)
    (tmp_path / ".env").write_text(f"{line}\n", encoding="utf-8")
    assert install.write_env(tmp_path / "another") is False  # a second line would win
