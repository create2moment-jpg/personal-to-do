"""scripts/install.py says when `ppos` in the terminal is not this checkout, and changes nothing."""

from __future__ import annotations

import importlib.util
import os
import subprocess
import sys
from pathlib import Path
from types import ModuleType

import pytest

ROOT = Path(__file__).parents[2]
pytestmark = pytest.mark.skipif(os.name == "nt", reason="shell files")


@pytest.fixture
def install(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> ModuleType:
    spec = importlib.util.spec_from_file_location("ppos_install", ROOT / "scripts" / "install.py")
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("SHELL", "/usr/bin/zsh")
    monkeypatch.setenv("PATH", str(tmp_path / "bin"))
    return module


def installed(module: ModuleType, monkeypatch: pytest.MonkeyPatch) -> None:
    """A whole run, with nothing installed, built or started."""
    monkeypatch.setattr(module, "run", lambda *a, **k: None)
    monkeypatch.setattr(module.venv, "create", lambda *a, **k: None)
    monkeypatch.setattr(module, "web_built", lambda: True)
    monkeypatch.setattr(
        module.subprocess, "run", lambda *a, **k: subprocess.CompletedProcess(a, 0, stdout="")
    )
    monkeypatch.setattr(sys, "argv", ["install.py", "--no-env"])
    module.main()


@pytest.mark.parametrize(
    "line",
    [
        'ppos() { cd ~/old && ./run.sh "$@"; }',
        "alias ppos=/opt/other/ppos",
        "function ppos {\n  /elsewhere/commands/ppos.sh\n}",
    ],
)
def test_another_function_or_alias_is_said_and_left(
    install: ModuleType,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    line: str,
) -> None:
    rc = tmp_path / ".zshrc"
    rc.write_text(line + "\n")
    installed(install, monkeypatch)
    said = [x for x in capsys.readouterr().out.splitlines() if "install-shell.sh" in x]
    assert len(said) == 1 and "~/.zshrc" in said[0]
    assert str(ROOT / "commands/install-shell.sh") in said[0]
    assert rc.read_text() == line + "\n"


def test_another_program_on_the_path(
    install: ModuleType,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    program = tmp_path / "bin" / "ppos"
    program.parent.mkdir()
    program.write_text("#!/bin/sh\n")
    program.chmod(0o755)
    installed(install, monkeypatch)
    out = capsys.readouterr().out
    assert f"the program {program}" in out and "install-shell.sh" in out


def test_nothing_is_said_for_this_checkout_or_no_ppos(
    install: ModuleType,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    installed(install, monkeypatch)
    assert "install-shell.sh" not in capsys.readouterr().out
    command = ["bash", str(ROOT / "commands/install-shell.sh"), "--rc", str(tmp_path / ".zshrc")]
    env = {**os.environ, "PATH": "/usr/bin:/bin"}
    subprocess.check_call(command, env=env, stdout=subprocess.DEVNULL)
    installed(install, monkeypatch)
    assert "is not this copy" not in capsys.readouterr().out
