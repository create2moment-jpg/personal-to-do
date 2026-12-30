"""`ppos serve`: the port check, and live pairing codes stay out of service logs."""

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
