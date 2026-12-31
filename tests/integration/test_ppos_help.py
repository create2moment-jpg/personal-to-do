"""Asking the `ppos` command and the scripts in commands/ for help."""

from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

import pytest

import ppos

SOURCE = Path(ppos.__file__).resolve().parents[2]
pytestmark = pytest.mark.skipif(os.name != "posix", reason="the scripts are bash")


@pytest.mark.parametrize("ask", ["-h", "--help", "help"])
def test_help_shows_the_whole_list(tmp_path: Path, ask: str) -> None:
    (tmp_path / "commands").mkdir()
    for name in ("_lib.sh", "ppos.sh"):
        (tmp_path / "commands" / name).write_bytes((SOURCE / "commands" / name).read_bytes())
    program = tmp_path / ".venv/bin/ppos"
    program.parent.mkdir(parents=True)
    program.write_text('#!/usr/bin/env bash\necho "usage: ppos $*"\n')
    program.chmod(0o755)
    done = subprocess.run(
        ["bash", str(tmp_path / "commands/ppos.sh"), ask],
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert done.returncode == 0, done.stderr
    listed = done.stdout.split("Program commands")[0]
    for line in ("ppos serve [opts]", "ppos stop", "ppos help", "ppos <anything else>"):
        assert line in listed
    assert "pair…" in listed  # the last line of the list
    assert "usage: ppos --help" in done.stdout


# ------------------------------------------------------------- help never does anything
SCRIPTS = sorted(p.name for p in (SOURCE / "commands").glob("*.sh") if p.name != "_lib.sh")
THROUGH_PPOS = [
    *("serve", "start", "update", "refresh", "build", "setup", "stop", "demo", "migrate", "voice"),
    *("status", "backup", "restore", "export", "import", "doctor", "token", "pair", "uninstall"),
    "vault",
    "debug",
]
WOULD_ACT = ("git", "npm", "node", "lsof", "curl", "open", "xdg-open", "ps", "pip", "kill")
PYTHONS = ("python3", "python3.10", "python3.11", "python3.12", "python3.13")


class Sandbox:
    """A copy of commands/ where everything that could act only writes down that it was called."""

    def __init__(self, tmp: Path, *, venv: bool) -> None:
        self.root = tmp / "app"
        self.log = tmp / "called"
        shutil.copytree(SOURCE / "commands", self.root / "commands")
        stubs = [tmp / "bin" / name for name in (*WOULD_ACT, *PYTHONS)]
        if venv:
            stubs += [self.root / ".venv/bin/python", self.root / ".venv/bin/ppos"]
        for stub in stubs:
            stub.parent.mkdir(parents=True, exist_ok=True)
            stub.write_text(f'#!/bin/sh\necho "${{0##*/}} $*" | tee -a "{self.log}"\n')
            stub.chmod(0o755)
        self.tmp = tmp

    def files(self) -> dict[str, int]:
        return {
            str(p.relative_to(self.tmp)): p.stat().st_mtime_ns
            for p in self.tmp.rglob("*")
            if p != self.log
        }

    def run(self, script: str, *args: str) -> subprocess.CompletedProcess[str]:
        env = {
            "PATH": f"{self.tmp / 'bin'}:{os.environ['PATH']}",
            "HOME": str(self.tmp / "home"),
            "SHELL": "/bin/zsh",
        }
        return subprocess.run(
            ["bash", str(self.root / "commands" / script), *args],
            env=env,
            capture_output=True,
            text=True,
            timeout=30,
        )

    def called(self) -> list[str]:
        return self.log.read_text().splitlines() if self.log.exists() else []


ASKED = [(name, ()) for name in SCRIPTS] + [("ppos.sh", (word,)) for word in THROUGH_PPOS]


@pytest.mark.parametrize("venv", [True, False], ids=["installed", "not-installed"])
@pytest.mark.parametrize("flag", ["-h", "--help"])
@pytest.mark.parametrize(("name", "words"), ASKED, ids=[" ".join((n, *w)) for n, w in ASKED])
def test_help_does_nothing(
    tmp_path: Path, name: str, words: tuple[str, ...], flag: str, venv: bool
) -> None:
    box = Sandbox(tmp_path, venv=venv)
    before = box.files()
    done = box.run(name, *words, flag)
    assert done.returncode == 0, done.stderr
    assert done.stdout.strip()
    # the program itself may be asked for its own help, nothing else is run
    helps = ("-h", "--help")
    assert [c for c in box.called() if not (c.startswith("ppos ") and c.endswith(helps))] == []
    assert box.files() == before


UNKNOWN = [(name, ()) for name in SCRIPTS if name != "ppos.sh"] + [
    ("ppos.sh", (word,))
    for word in ("serve", "update", "refresh", "build", "setup", "stop", "demo")
]


@pytest.mark.parametrize(("name", "words"), UNKNOWN, ids=[" ".join((n, *w)) for n, w in UNKNOWN])
def test_an_unknown_option_is_refused_before_anything(
    tmp_path: Path, name: str, words: tuple[str, ...]
) -> None:
    box = Sandbox(tmp_path, venv=True)
    before = box.files()
    done = box.run(name, *words, "--no-such-option")
    assert done.returncode == 2, (done.returncode, done.stderr)
    assert "--no-such-option" in done.stderr
    assert box.called() == [] and box.files() == before


def test_version_and_stop_by_port(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    from ppos.cli import main

    with pytest.raises(SystemExit) as ended:
        main(["-V"])
    assert ended.value.code == 0 and ppos.__version__ in capsys.readouterr().out
    box = Sandbox(tmp_path, venv=True)
    done = box.run("ppos.sh", "stop", "--port=9999")
    assert done.returncode == 0 and "port 9999" in done.stderr, done.stderr
    assert not [c for c in box.called() if c.startswith("ppos ")]  # not the default server
