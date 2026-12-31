"""The terminal shows failed requests only; the file has all, without what was searched for."""

import logging
import logging.config
import os
import threading
from pathlib import Path
from typing import Any

import pytest

from ppos.cli import main
from ppos.infrastructure.request_log import FailedOnly, RequestFile, follow, older, request_log


def _config(monkeypatch: pytest.MonkeyPatch, data: Path, *more: str) -> dict[str, Any]:
    used: dict[str, Any] = {}
    monkeypatch.setattr("uvicorn.run", lambda *_, **kw: used.update(kw))
    monkeypatch.setattr("ppos.cli._port_free", lambda *_: True)
    assert main(["--data-dir", str(data), "serve", "--no-open", *more]) == 0
    config: dict[str, Any] = used["log_config"]
    return config


def _ask(path: str, status: int) -> None:
    logging.getLogger("uvicorn.access").info(
        '%s - "%s %s HTTP/%s" %d', "127.0.0.1:5", "GET", path, "1.1", status
    )


@pytest.mark.parametrize("verbose", [False, True])
def test_what_the_terminal_and_the_file_get(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    verbose: bool,
) -> None:
    data = tmp_path / "data"
    config = _config(monkeypatch, data, *(["--verbose"] if verbose else []))
    access = logging.getLogger("uvicorn.access")
    before = access.handlers[:], access.propagate, access.level
    try:
        logging.config.dictConfig({**config, "disable_existing_loggers": False})
        capsys.readouterr()
        _ask("/api/tasks?q=private-words", 200)
        _ask("/api/nothing", 404)
        _ask("/?pair=secret-code", 200)
    finally:
        access.handlers[:], access.propagate = before[0], before[1]
        access.setLevel(before[2])
    out = capsys.readouterr()
    shown = out.out + out.err
    assert "/api/nothing" in shown
    assert ("/api/tasks" in shown) is verbose
    path = request_log(data)
    kept = path.read_text(encoding="utf-8")
    assert "/api/tasks HTTP" in kept and "/api/nothing" in kept
    assert "private-words" not in kept and "secret-code" not in kept
    if os.name == "posix":
        assert path.stat().st_mode & 0o077 == 0
    assert main(["--data-dir", str(data), "logs", "-n", "2"]) == 0
    assert len(capsys.readouterr().out.splitlines()) == 2


def _line(text: str) -> logging.LogRecord:
    return logging.LogRecord("uvicorn.access", 20, "", 0, text, None, None)


def test_the_file_stays_small_and_is_never_in_the_way(tmp_path: Path) -> None:
    path = tmp_path / "log" / "requests.log"
    handler = RequestFile(str(path), max_bytes=100)
    for n in range(40):
        handler.emit(_line(f"request {n:03}"))
    assert older(path).stat().st_size <= 120
    assert sorted(p.name for p in path.parent.iterdir()) in (
        ["requests.log", "requests.log.1"],
        ["requests.log.1"],
    )
    path.parent.rename(tmp_path / "aside")  # a restore moves the folder
    handler.emit(_line("later"))
    assert not path.parent.exists()


def test_following_goes_on_after_the_file_was_replaced(tmp_path: Path) -> None:
    path = tmp_path / "requests.log"
    path.write_text("old\n", encoding="utf-8")
    stop = threading.Event()
    lines = follow(path, stop, wait=0.01)

    def write() -> None:
        with path.open("a", encoding="utf-8") as f:
            f.write("one\n")

    threading.Timer(0.1, write).start()
    assert next(lines) == "one"
    os.replace(path, older(path))
    path.write_text("two\n", encoding="utf-8")
    assert next(lines) == "two"
    stop.set()
    assert list(lines) == []


def test_a_line_without_a_status_is_shown() -> None:
    assert FailedOnly().filter(_line("Started"))
