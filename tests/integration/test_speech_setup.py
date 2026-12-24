"""Setting up the speech model (B-178), from a small server on this computer: no real model, and
nothing from the internet."""

from __future__ import annotations

import hashlib
import io
import os
import shutil
import tarfile
import threading
import time
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, NamedTuple

import pytest
from fastapi.testclient import TestClient

from ppos import cli
from ppos.infrastructure.speech import fetch, installed, parakeet
from ppos.shared.errors import BusyError, ValidationError

from .speech_kit import stand_in

pytestmark = pytest.mark.skipif(os.name != "posix", reason="links and locks")

TOP = "model"
VAD = b"finds pauses" * 100


def archive(extra: tuple[tarfile.TarInfo, ...] = (), leave_out: str = "") -> bytes:
    out = io.BytesIO()
    with tarfile.open(fileobj=out, mode="w:bz2") as tar:
        for info in extra:
            tar.addfile(info, io.BytesIO(b"x" * info.size) if info.isreg() else None)
        for name in (*parakeet.MODEL_FILES, "README.md"):
            if name == leave_out:
                continue
            data = os.urandom(20_000)
            info = tarfile.TarInfo(f"{TOP}/{name}")
            info.size = len(data)
            tar.addfile(info, io.BytesIO(data))
    return out.getvalue()


def entry(name: str, kind: bytes = tarfile.REGTYPE, to: str = "") -> tarfile.TarInfo:
    info = tarfile.TarInfo(name)
    info.type, info.linkname = kind, to
    info.size = 3 if kind == tarfile.REGTYPE else 0
    return info


class Site:
    """Serves the two files. ``how``: "" | cut | slow | no-ranges | 500."""

    def __init__(self) -> None:
        self.files = {"a": archive(), "v": VAD}
        self.how = ""
        self.asked: list[tuple[str, str]] = []
        site = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_: Any) -> None:
                pass

            def do_GET(self) -> None:
                wanted = self.headers.get("Range", "")
                site.asked.append((self.path, wanted))
                if site.how == "500":
                    self.send_error(500)
                    return
                data = site.files[self.path.rsplit("/", 1)[-1]]
                start = 0
                if wanted and site.how != "no-ranges":
                    start = int(wanted[6:-1])
                    self.send_response(206)
                    self.send_header("Content-Range", f"bytes {start}-{len(data) - 1}/{len(data)}")
                else:
                    self.send_response(200)
                body = data[start:]
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                if site.how == "cut":
                    body = body[: len(body) // 2]
                if site.how == "slow":
                    for i in range(0, len(body), 1000):
                        self.wfile.write(body[i : i + 1000])
                        self.wfile.flush()
                        time.sleep(0.05)
                        if site.how != "slow":
                            self.wfile.write(body[i + 1000 :])
                            break
                    return
                self.wfile.write(body)

        class Quiet(ThreadingHTTPServer):
            def handle_error(self, *_: Any) -> None:
                pass

        self.server = Quiet(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def installer(self) -> fetch.Installer:
        def source(name: str, key: str) -> fetch.Source:
            data = self.files[key]
            return fetch.Source(
                name, f"{self.url}/{key}", hashlib.sha256(data).hexdigest(), len(data)
            )

        return fetch.Installer(
            source("model.tar.bz2", "a"),
            source(parakeet.VAD_FILE, "v"),
            TOP,
            100_000,
            engine=lambda *_: None,  # no pip in these tests
        )


class Set(NamedTuple):
    site: Site
    folder: Path


@pytest.fixture
def setup(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Set]:
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    for name in ("http_proxy", "HTTP_PROXY", "all_proxy", "ALL_PROXY"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("no_proxy", "127.0.0.1")
    site = Site()
    yield Set(site, tmp_path / "home" / ".local" / "share" / "ppos-speech")
    site.how = ""
    site.server.shutdown()
    site.server.server_close()


def until(installer: fetch.Installer, state: str, seconds: float = 10) -> fetch.Progress:
    end = time.monotonic() + seconds
    while (now := installer.status()).state != state or (state == "idle" and _busy(installer)):
        assert time.monotonic() < end, f"still {now}"
        time.sleep(0.02)
    return now


def _busy(installer: fetch.Installer) -> bool:
    job = installer._job
    return bool(job and job.thread and job.thread.is_alive())


def left(folder: Path) -> set[str]:
    return {p.name for p in folder.iterdir()} - {fetch.LOCK} if folder.exists() else set()


def test_fetched_checked_unpacked_and_said(setup: Set) -> None:
    installer = setup.site.installer()
    done: list[bool] = []
    installer.start(lambda: done.append(installed()))
    until(installer, "idle")
    assert done == [True] and left(setup.folder) == {parakeet.MODEL_NAME}
    model = setup.folder / parakeet.MODEL_NAME
    assert {p.name for p in model.iterdir()} == {*parakeet.MODEL_FILES, parakeet.VAD_FILE}
    assert (model / parakeet.VAD_FILE).read_bytes() == VAD
    installer.remove()
    assert not installed() and not left(setup.folder)


def test_a_cut_connection_is_gone_on_from(setup: Set) -> None:
    installer = setup.site.installer()
    setup.site.how = "cut"
    installer.start()
    failed = until(installer, "failed")
    assert "goes on from where it stopped" in failed.why and not installed()
    setup.site.how = ""
    kept = installer.status()
    assert kept.state == "failed"
    installer.start()
    until(installer, "idle")
    assert installed() and setup.site.asked[1][1].startswith("bytes=")


def test_a_server_without_ranges_starts_again(setup: Set) -> None:
    installer = setup.site.installer()
    setup.site.how = "cut"
    installer.start()
    until(installer, "failed")
    setup.site.how = "no-ranges"
    installer.start()
    until(installer, "idle")
    assert installed()


def test_cancel_removes_what_was_fetched(setup: Set) -> None:
    installer = setup.site.installer()
    setup.site.how = "slow"
    installer.start()
    installer.start()  # twice: one set-up
    end = time.monotonic() + 10
    while not installer.status().done:
        assert time.monotonic() < end
        time.sleep(0.02)
    with pytest.raises(BusyError):  # another program asks for it meanwhile
        setup.site.installer().remove()
    assert [path for path, _ in setup.site.asked] == ["/a"]
    installer.cancel()
    assert installer.status() == fetch.Progress("idle", 0, installer.total)
    assert not left(setup.folder) and not installed()


def test_a_wrong_file_is_removed_and_nothing_else(setup: Set) -> None:
    installer = setup.site.installer()
    (setup.folder / "ggml-small.bin").parent.mkdir(parents=True)
    (setup.folder / "ggml-small.bin").write_bytes(b"the owner's")
    setup.site.files["a"] = bytes(len(setup.site.files["a"]))  # as long, but not the same
    installer.start()
    assert "not the expected file" in until(installer, "failed").why
    assert left(setup.folder) == {"ggml-small.bin", fetch.FETCH} and not installed()
    assert not list((setup.folder / fetch.FETCH).glob("model*"))


def test_no_room_and_a_server_that_says_no(setup: Set, monkeypatch: pytest.MonkeyPatch) -> None:
    installer = setup.site.installer()
    setup.site.how = "500"
    installer.start()
    assert "answered 500" in until(installer, "failed").why
    usage = shutil.disk_usage(setup.folder)
    monkeypatch.setattr(shutil, "disk_usage", lambda _: usage._replace(free=1000))
    installer.start()
    assert "not enough room" in until(installer, "failed").why
    assert len(setup.site.asked) == 1


@pytest.mark.parametrize(
    "bad",
    [
        {"extra": (entry(f"{TOP}/tokens.txt", tarfile.SYMTYPE, "/etc/passwd"),)},
        {"extra": (entry(f"{TOP}/tokens.txt", tarfile.LNKTYPE, f"{TOP}/README.md"),)},
        {"leave_out": "tokens.txt", "extra": (entry("../../../tokens.txt"),)},
    ],
)
def test_links_and_paths_of_an_archive_are_not_followed(setup: Set, bad: dict[str, Any]) -> None:
    setup.site.files["a"] = archive(**bad)
    installer = setup.site.installer()
    installer.start()
    until(installer, "failed")
    assert not installed() and not (setup.folder / fetch.UNPACK).exists()
    assert not list(setup.folder.parent.parent.parent.rglob("tokens.txt"))


def test_paths_beside_the_wanted_ones_write_nothing(setup: Set) -> None:
    setup.site.files["a"] = archive((entry("../outside"), entry("/tmp/absolute-ppos-test")))
    installer = setup.site.installer()
    installer.start()
    until(installer, "idle")
    assert installed() and not list(setup.folder.parent.rglob("outside"))
    assert not Path("/tmp/absolute-ppos-test").exists()


def test_from_a_file_without_internet(setup: Set, tmp_path: Path) -> None:
    installer = setup.site.installer()
    given = tmp_path / "usb"
    given.mkdir()
    (given / "model.tar.bz2").write_bytes(setup.site.files["a"])
    with pytest.raises(ValidationError, match=r"silero_vad\.onnx is not there"):
        installer.run(source=given)
    (given / parakeet.VAD_FILE).write_bytes(b"something else")
    with pytest.raises(ValidationError, match="not the expected file"):
        installer.run(source=given / "model.tar.bz2")
    (given / parakeet.VAD_FILE).write_bytes(VAD)
    installer.run(source=given)
    assert installed() and not setup.site.asked
    assert {p.name for p in given.iterdir()} == {"model.tar.bz2", parakeet.VAD_FILE}


def test_the_proxy_of_the_environment_is_used(setup: Set, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("http_proxy", setup.site.url)
    installer = setup.site.installer()
    installer.archive = fetch.Source(
        "model.tar.bz2",
        "http://example.invalid/a",
        installer.archive.sha256,
        installer.archive.size,
    )
    installer.run()
    assert installed() and setup.site.asked[0][0] == "http://example.invalid/a"


def test_the_command(setup: Set, capsys: pytest.CaptureFixture[str]) -> None:
    assert cli.main(["voice", "status"]) == 0
    assert "not set up" in capsys.readouterr().out
    assert cli.main(["voice", "install", "--from", str(setup.folder / "none")]) == 1
    assert "is not there" in capsys.readouterr().err
    assert cli.main(["voice", "remove"]) == 0


def test_the_button(client: TestClient, setup: Set, tmp_path: Path) -> None:
    speech = client.app.state.container.speech  # type: ignore[attr-defined]
    speech.installer = setup.site.installer()
    speech.parakeet.command = stand_in(tmp_path)
    before = client.get("/api/speech").json()
    assert not before["installed"] and not before["enabled"] and before["can_install"]
    setup.site.how = "slow"
    assert client.post("/api/speech/install").json()["install"]["state"] == "fetching"
    assert client.delete("/api/speech/install").json()["install"]["state"] == "idle"
    assert not client.get("/api/speech").json()["installed"]
    setup.site.how = ""
    client.post("/api/speech/install")
    until(speech.installer, "idle")
    after = client.get("/api/speech").json()
    assert after["installed"] and after["enabled"] and after["engine"] == "parakeet"
    speech.close()
