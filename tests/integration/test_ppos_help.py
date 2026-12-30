"""Asking the `ppos` command and the scripts in commands/ for help."""

from __future__ import annotations

import os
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
