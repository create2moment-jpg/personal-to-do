"""Reading pictures and scans (B-129): no copy stays behind, limits, and who goes first."""

from __future__ import annotations

import io
import os
import shutil
import signal
import subprocess
import sys
import textwrap
import threading
import time
from pathlib import Path

import pytest
from PIL import Image

from ppos.bootstrap import Container
from ppos.infrastructure import ocr
from ppos.shared.errors import ReadingStoppedError

pytestmark = pytest.mark.skipif(os.name != "posix", reason="stand-ins for the tools are scripts")

MARK = b"MARK-OF-THE-PICTURE"


def tool(folder: Path, name: str, script: str) -> None:
    folder.mkdir(exist_ok=True)
    path = folder / name
    path.write_text(f"#!/bin/sh\n{script}\n")
    path.chmod(0o755)


def wait_for(what: object, seconds: float = 20) -> None:
    end = time.monotonic() + seconds
    while not what():  # type: ignore[operator]
        assert time.monotonic() < end, "nothing happened"
        time.sleep(0.05)


def holds_mark(folder: Path) -> list[Path]:
    return [p for p in folder.rglob("*") if p.is_file() and MARK in p.read_bytes()]


def killed_while(call: str, tmp_path: Path, started: Path) -> None:
    """Run ``call`` in another process and SIGKILL it once the tool has begun."""
    tmp = tmp_path / "tmp"
    tmp.mkdir(exist_ok=True)
    env = {
        **os.environ,
        "PATH": f"{tmp_path / 'bin'}{os.pathsep}{os.environ['PATH']}",
        "TMPDIR": str(tmp),
        "PYTHONPATH": os.pathsep.join(sys.path),
    }
    code = f"from pathlib import Path\nfrom ppos.infrastructure import ocr\n{textwrap.dedent(call)}"
    proc = subprocess.Popen([sys.executable, "-c", code], env=env, start_new_session=True)
    try:
        wait_for(lambda: started.exists() and started.read_text().strip())
        proc.send_signal(signal.SIGKILL)
        proc.wait(10)
    finally:
        proc.kill()
        if started.exists():  # the stand-in tool too: it has a process group of its own
            os.killpg(int(started.read_text()), signal.SIGKILL)


def test_killed_while_a_picture_is_read_nothing_was_written(tmp_path: Path) -> None:
    started = tmp_path / "started"
    tool(tmp_path / "bin", "tesseract", f"head -c 1 >/dev/null; echo $$ > {started}; sleep 60")
    picture = tmp_path / "picture.png"
    Image.new("L", (40, 40), 255).save(picture)
    with picture.open("ab") as fh:
        fh.write(MARK)
    killed_while(
        f"""
        data = Path({str(picture)!r}).read_bytes()
        ocr.ocr_image(data)
        """,
        tmp_path,
        started,
    )
    assert holds_mark(tmp_path / "tmp") == []
    assert list((tmp_path / "tmp").iterdir()) == []


def test_killed_while_a_scan_is_read_the_next_start_clears_it(tmp_path: Path) -> None:
    started, work = tmp_path / "started", tmp_path / "data" / "cache" / "ocr"
    tool(tmp_path / "bin", "pdftoppm", 'for last; do :; done; echo page > "$last-1.png"')
    tool(tmp_path / "bin", "tesseract", f"echo $$ > {started}; sleep 60")
    killed_while(f"ocr.ocr_pdf({MARK!r}, Path({str(work)!r}))\n", tmp_path, started)
    assert holds_mark(work)  # in the data folder's cache, and nowhere else
    assert list((tmp_path / "tmp").iterdir()) == []
    assert work.stat().st_mode & 0o777 == 0o700
    ocr.sweep_leftovers(work)
    assert list(work.iterdir()) == []


def test_a_clean_up_leaves_a_scan_that_is_being_read(tmp_path: Path) -> None:
    work = tmp_path / "ocr"
    with ocr._locked(work, exclusive=False):
        (work / "job-1").mkdir()
        ocr.sweep_leftovers(work)
        assert (work / "job-1").exists()
    ocr.sweep_leftovers(work)
    assert not (work / "job-1").exists()


def test_old_temporary_folders_go_only_when_surely_ours(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(ocr.tempfile, "gettempdir", lambda: str(tmp_path))
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "picture").write_bytes(MARK)

    def folder(name: str, *files: str, age: float = 7200) -> Path:
        path = tmp_path / f"ppos-ocr-{name}"
        path.mkdir()
        for f in files:
            (path / f).write_bytes(MARK)
        for p in [*path.iterdir(), path]:
            os.utime(p, (time.time() - age,) * 2)
        return path

    old = folder("old", "in.pdf", "p-01.png")
    one = folder("one", "picture")
    young = folder("young", "picture", age=60)
    other = folder("other", "picture", "notes.txt")
    linked = folder("linked")
    (linked / "picture").symlink_to(outside / "picture")
    (tmp_path / "ppos-ocr-link").symlink_to(outside)
    ocr.sweep_leftovers(tmp_path / "work")
    assert not old.exists() and not one.exists()
    assert young.exists() and other.exists() and linked.exists()
    assert (outside / "picture").exists()


def test_a_large_picture_is_scaled_down(monkeypatch: pytest.MonkeyPatch) -> None:
    out = io.BytesIO()
    Image.new("L", (8000, 4000), 255).save(out, "PNG")
    with Image.open(io.BytesIO(ocr._not_too_large(out.getvalue()))) as small:
        assert small.width * small.height <= ocr.MAX_PICTURE_PIXELS
        assert abs(small.width / small.height - 2) < 0.01
    if shutil.which("tesseract"):  # the memory limit leaves room for the largest read
        assert ocr.ocr_image(out.getvalue()).strip() == ""


def test_a_stop_ends_the_tool(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    tool(tmp_path / "bin", "tesseract", "exec sleep 60")
    monkeypatch.setenv("PATH", f"{tmp_path / 'bin'}{os.pathsep}{os.environ['PATH']}")
    out = io.BytesIO()
    Image.new("L", (40, 40), 255).save(out, "PNG")
    begun = time.monotonic()
    with pytest.raises(ReadingStoppedError):
        ocr.ocr_image(out.getvalue(), stop=lambda: time.monotonic() - begun > 0.5)
    assert time.monotonic() - begun < 10


def _note(container: Container, word: str) -> None:
    name = container.notes.save_attachment(_png(word))
    container.notes.create(title=word, body=f"![](/api/notes/files/{name})")


def _png(word: str) -> bytes:
    out = io.BytesIO()
    Image.new("L", (40, 40), sum(word.encode()) % 256).save(out, "PNG")
    return out.getvalue()


def test_a_stopped_reading_keeps_nothing_and_is_read_later(container: Container) -> None:
    container.picture_text.available = lambda: True
    _note(container, "heron")
    container.settings_service.update({"picture_text": True})

    def stopped(_: bytes) -> str:
        raise ReadingStoppedError("stopped")

    container.picture_text._read = stopped
    assert not container.picture_text.step()
    assert container.picture_text.status()[2:] == (0, 1)
    container.picture_text.should_stop = lambda: True
    assert not container.picture_text.step()
    container.picture_text.should_stop = lambda: False
    container.picture_text._read = lambda _: "heron"
    assert container.picture_text.step()


def test_a_read_by_hand_goes_before_the_queue(container: Container) -> None:
    service = container.picture_text
    service.available = lambda: True
    _note(container, "ibis")
    _note(container, "stork")
    container.settings_service.update({"picture_text": True})
    reading, go = threading.Event(), threading.Event()
    read: list[bytes] = []

    def slow(data: bytes) -> str:
        read.append(data)
        reading.set()
        go.wait(10)
        return "word"

    service._read = slow
    with service._uow.read() as uow:
        by_hand = max(uow.picture_text.owners())
    hand = threading.Thread(target=lambda: service.read(by_hand))
    hand.start()
    assert reading.wait(10)
    assert not service.step()  # the queue waits while someone asked for one
    go.set()
    hand.join(10)
    assert len(read) == 1


def test_switched_off_while_the_queue_reads_nothing_is_kept(container: Container) -> None:
    service = container.picture_text
    service.available = lambda: True
    _note(container, "crane")
    container.settings_service.update({"picture_text": True})

    def read(_: bytes) -> str:
        container.settings_service.update({"picture_text": False})
        return "crane"

    service._read = read
    service.step()
    assert service.find("crane") == []
    assert service.status()[2] == 0
