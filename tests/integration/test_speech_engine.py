"""The Parakeet engine (B-178) with a stand-in worker, and the real worker with a stand-in library:
no model and no sound. ``test_speech_real.py`` runs the real one."""

from __future__ import annotations

import itertools
import json
import logging
import os
import signal
import subprocess
import sys
import threading
import time
from collections.abc import Callable, Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ppos.bootstrap import Container
from ppos.infrastructure import speech
from ppos.infrastructure.speech import parakeet, worker
from ppos.shared.errors import LockedError, ReadingStoppedError, ValidationError

from .speech_kit import alive, model_files, real_worker, stand_in

pytestmark = pytest.mark.skipif(os.name != "posix", reason="signals and /proc")

WAV = speech.silence(0.5)


def NOTHING(_words: str, _missed: bool) -> None:  # noqa: N802
    pass


def never() -> bool:
    return False


def wait(what: Callable[[], object], seconds: float = 10) -> None:
    end = time.monotonic() + seconds
    while not what():
        assert time.monotonic() < end, "it did not happen"
        time.sleep(0.05)


def pids(tmp_path: Path) -> list[int]:
    path = tmp_path / "mode.pids"
    return [int(p) for p in path.read_text().split()] if path.exists() else []


def keep(into: list[str]) -> Callable[[str, bool], None]:
    return lambda words, _: into.append(words)


def said(seconds: int) -> str:
    """What the stand-in library hears in this much sound."""
    return f"piece of {seconds * 16000}" + " la" * (3 * seconds)


@pytest.fixture
def home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    model_files(tmp_path / "home")
    return tmp_path / "home"


@pytest.fixture
def engine(home: Path, tmp_path: Path) -> Iterator[speech.ParakeetEngine]:
    engine = speech.ParakeetEngine(stand_in(tmp_path), load_s=10, silent_s=5)
    yield engine
    engine.close()
    wait(lambda: not any(map(alive, pids(tmp_path))), 3)  # no orphan, whatever happened


def test_pieces_are_told_and_the_child_is_kept(
    engine: speech.ParakeetEngine, tmp_path: Path
) -> None:
    told: list[str] = []
    assert engine.transcribe(WAV, "auto", never, keep(told)) == f"Hallo {len(WAV)} bytes."
    assert told == ["Hallo", f"{len(WAV)} bytes."]  # the noise words are gone
    first = engine.running()
    assert first and engine.transcribe(WAV, "auto", never, NOTHING)
    assert engine.running() == first and pids(tmp_path) == [first]
    engine.close()
    assert engine.running() is None


def test_the_child_ends_when_it_is_not_used(home: Path, tmp_path: Path) -> None:
    engine = speech.ParakeetEngine(stand_in(tmp_path), idle_s=0.2)
    engine.transcribe(WAV, "auto", never, NOTHING)
    wait(lambda: engine.running() is None, 5)
    assert engine.transcribe(WAV, "auto", never, NOTHING)  # and starts again
    engine.close()
    assert len(pids(tmp_path)) == 2


@pytest.mark.parametrize(
    ("mode", "says"),
    [
        ("die", "ended unexpectedly"),
        ("half-die", "ended unexpectedly"),
        ("hang", "took too long"),
        ("half-hang", "took too long"),
        ("load-hang", "took too long"),
        ("rubbish", "does not understand"),
        ("not-json", "does not understand"),
        ("flood", "does not understand"),
        ("error", "could not turn"),
    ],
)
def test_a_broken_worker_is_a_plain_message(
    home: Path, tmp_path: Path, mode: str, says: str
) -> None:
    engine = speech.ParakeetEngine(stand_in(tmp_path), load_s=1.5, silent_s=1.5)
    (tmp_path / "mode").write_text(mode)
    with pytest.raises(ValidationError, match=says):
        engine.transcribe(WAV, "auto", never, NOTHING)
    assert engine.running() is None
    wait(lambda: not any(map(alive, pids(tmp_path))), 3)
    (tmp_path / "mode").write_text("")
    assert engine.transcribe(WAV, "auto", never, NOTHING).startswith("Hallo")
    engine.close()


def test_cancel_ends_the_child_at_once(engine: speech.ParakeetEngine, tmp_path: Path) -> None:
    (tmp_path / "mode").write_text("hang")
    gone = threading.Event()
    timer = threading.Timer(0.5, gone.set)
    timer.start()
    begun = time.monotonic()
    with pytest.raises(ReadingStoppedError):
        engine.transcribe(WAV, "auto", gone.is_set, NOTHING)
    assert time.monotonic() - begun < 2
    assert engine.running() is None
    wait(lambda: not any(map(alive, pids(tmp_path))), 2)  # also what it had started


def test_the_real_worker_cuts_a_long_recording_and_keeps_its_frames(
    home: Path, tmp_path: Path
) -> None:
    engine = speech.ParakeetEngine(real_worker(tmp_path, parakeet.model_dir()), silent_s=20)
    short = speech.silence(3)
    assert engine.transcribe(short, "auto", never, NOTHING) == said(3)
    told: list[str] = []
    engine.transcribe(speech.silence(31), "auto", never, keep(told))
    # one cut, in the middle of the pause from second 15 to 17
    assert told == [said(16), said(15)]
    engine.close()


def test_speech_without_words_is_said_not_dropped(
    home: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    mute = tmp_path / "mute=1"  # the stand-in library hears nothing
    model_files(mute)
    monkeypatch.setenv("HOME", str(mute))
    engine = speech.ParakeetEngine(real_worker(tmp_path, parakeet.model_dir()))
    told: list[tuple[str, bool]] = []
    engine.transcribe(speech.silence(31), "auto", never, lambda *part: told.append(part))
    assert told == [("", True), ("", True)]
    told.clear()
    engine.transcribe(speech.silence(3), "auto", never, lambda *part: told.append(part))
    assert told == []  # silence is no missed speech
    engine.close()


def test_small_overlapping_cuts_and_their_words() -> None:
    second = worker.RATE
    spoken = [(0, 3 * second), (4 * second, 15 * second)]
    small = worker.small_cuts(spoken, 0, 16 * second, lambda lo, hi: hi - second // 2)
    assert small[0] == (0, 3 * second + second // 5)
    assert all(b - a <= worker.SMALL for a, b in small) and small[-1][1] > 15 * second
    assert all(y[0] < x[1] for x, y in itertools.pairwise(small[1:]))  # they overlap
    assert worker.joined(["the radar labels", "Radar labels, by Friday"]) == (
        "the radar labels by Friday"
    )
    assert worker.thin(0, 1, 2.0) and not worker.thin(0, 0.3, 2.0)
    assert worker.thin(13, 7, 2.0) and not worker.thin(13, 7, 0.5)


@pytest.mark.parametrize(
    ("total", "heard"),
    [
        (100, []),
        (1000, [(0, 1000)]),  # without a pause
        (1000, [(0, 90), (110, 190), (210, 500), (520, 600)]),
        (950, [(400, 420)]),
        (400, [(0, 10), (300, 400)]),
    ],
)
def test_pieces_cover_all_and_are_never_too_long(total: int, heard: list[tuple[int, int]]) -> None:
    pieces = list(worker.cuts(total, heard, lambda lo, hi: hi - 1, piece=200, least=40))
    assert pieces[0][0] == 0 and pieces[-1][1] == total
    assert all(a[1] == b[0] for a, b in itertools.pairwise(pieces))
    assert all(0 < last - first <= 200 for first, last in pieces)


def test_the_app_killed_leaves_no_child(home: Path, tmp_path: Path) -> None:
    """The real worker, in the middle of its work, when the process that started it is killed."""
    command = real_worker(tmp_path, parakeet.model_dir())
    app = tmp_path / "app.py"
    app.write_text(
        "import json, sys\n"
        "from ppos.infrastructure import speech\n"
        "e = speech.ParakeetEngine(json.loads(sys.argv[1]))\n"
        "e.transcribe(speech.silence(1), 'auto', lambda: False, lambda *_: None)\n"
        "print(e.running(), flush=True)\n"
        "e.transcribe(speech.silence(31), 'auto', lambda: False, lambda *_: None)\n"
    )
    slow = tmp_path / "slow=1"  # the stand-in library takes a second a piece
    model_files(slow)
    proc = subprocess.Popen(
        [sys.executable, str(app), json.dumps(command)],
        stdout=subprocess.PIPE,
        env={**os.environ, "HOME": str(slow), "PYTHONPATH": os.pathsep.join(sys.path)},
    )
    assert proc.stdout
    child = int(proc.stdout.readline())
    time.sleep(0.2)
    assert alive(child)
    proc.send_signal(signal.SIGKILL)
    proc.wait(5)
    wait(lambda: not alive(child), 3)
    proc.stdout.close()


@pytest.fixture
def speaking(container: Container, home: Path, tmp_path: Path) -> Iterator[Container]:
    container.speech.parakeet.command = stand_in(tmp_path)
    container.settings_service.update({"speaking": True})
    yield container
    container.speech.close()


def test_a_voice_note_may_be_longer(speaking: Container, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    long = speech.silence(speech.MAX_SECONDS + 5)
    with pytest.raises(ValidationError, match="2 minutes"):
        speaking.speech.text(long)
    assert speaking.speech.text(long, voice_note=True).startswith("Hallo")
    with pytest.raises(ValidationError, match="10 minutes"):
        speaking.speech.text(speech.silence(speech.NOTE_SECONDS + 2), voice_note=True)
    assert "Hallo" not in caplog.text


def test_which_engine(speaking: Container, tmp_path: Path) -> None:
    assert speaking.speech.status().engine == "parakeet"
    program = tmp_path / "whisper-cli"
    program.write_text("#!/bin/sh\ncat >/dev/null; echo from whisper\n")
    program.chmod(0o755)
    speaking.speech._config.speech_program = str(program)
    speaking.speech._config.speech_model = program
    status = speaking.speech.status()
    assert status.engine == "whisper" and status.engines == ("parakeet", "whisper")  # named
    assert speaking.speech.text(WAV) == "from whisper"
    speaking.settings_service.update({"speaking_engine": "parakeet"})
    assert speaking.speech.text(WAV).startswith("Hallo")
    speaking.settings_service.update({"speaking_engine": "whisper"})
    assert speaking.speech.text(WAV) == "from whisper"
    assert speaking.speech.parakeet.running() is None  # not both in memory


def test_nothing_of_a_piece_after_the_lock_closed(speaking: Container, tmp_path: Path) -> None:
    speaking.locks.setup("a long password")
    note = speaking.notes.create(title="Secret", body="x")
    speaking.notes.lock(note.id)
    (tmp_path / "mode").write_text("half-hang")
    told: list[str] = []

    def heard(part: str, _: bool) -> None:
        told.append(part)
        speaking.locks.lock()

    with pytest.raises(LockedError, match="dropped"):
        speaking.speech.text(WAV, note.id, on_part=heard)
    assert told == ["Hallo"] and speaking.speech.parakeet.running() is None


def lines(answer: str) -> list[dict[str, str]]:
    return [json.loads(line) for line in answer.splitlines()]


def test_the_stream(client: TestClient, home: Path, tmp_path: Path) -> None:
    container: Container = client.app.state.container  # type: ignore[attr-defined]
    container.speech.parakeet.command = stand_in(tmp_path)
    post = lambda url, body=WAV: client.post(url, content=body)  # noqa: E731
    off = post("/api/speech/text?stream=true")
    assert off.status_code == 422 and "switched off" in off.json()["detail"]
    client.patch("/api/settings", json={"speaking": True})
    got = post("/api/speech/text?stream=true")
    assert got.headers["content-type"].startswith("application/x-ndjson")
    assert lines(got.text) == [
        {"part": "Hallo"},
        {"part": f"{len(WAV)} bytes."},
        {"text": f"Hallo {len(WAV)} bytes."},
    ]
    assert post("/api/speech/text").json() == {
        "text": f"Hallo {len(WAV)} bytes.",
        "missed": False,
    }
    (tmp_path / "mode").write_text("missed")
    assert lines(post("/api/speech/text?stream=true").text) == [
        {"part": "Hallo"},
        {"part": "", "missed": True},
        {"text": "Hallo", "missed": True},
    ]
    assert post("/api/speech/text").json() == {"text": "Hallo", "missed": True}
    (tmp_path / "mode").write_text("half-die")
    assert lines(post("/api/speech/text?stream=true").text) == [
        {"part": "Hallo"},
        {"error": "ValidationError", "detail": "the speech engine ended unexpectedly; try again"},
    ]
    (tmp_path / "mode").write_text("")
    long = speech.silence(speech.MAX_SECONDS + 5)
    assert post("/api/speech/text?stream=true", long).status_code == 422
    assert "text" in lines(post("/api/speech/text?stream=true&kind=voice-note", long).text)[-1]
    container.speech.close()


def test_my_words_go_to_the_engine(speaking: Container, tmp_path: Path) -> None:
    speaking.speech.text(WAV)
    plain = speaking.speech.parakeet.running()
    speaking.settings_service.update({"speaking_words": "Lidar\n\n  Lidar \nPriya Meyer\n"})
    speaking.speech.text(WAV)
    assert speaking.speech.parakeet.running() != plain  # the model is loaded for preferring
    seen = [json.loads(line) for line in (tmp_path / "mode.words").read_text().splitlines()]
    assert seen == [[[], []], [["Lidar", "Priya Meyer"], ["words"]]]
    for bad in ("x\n" + "a" * 61, "\n".join(map(str, range(201)))):
        with pytest.raises(ValidationError, match="My words"):
            speaking.settings_service.update({"speaking_words": bad})


def test_words_as_the_library_takes_them(home: Path, tmp_path: Path) -> None:
    letters = set("Lidarlpunkt ")
    assert worker.hotwords(["lidar", "a/b", "\u4f60", ""], letters) == "lidar/Lidar"
    engine = speech.ParakeetEngine(real_worker(tmp_path, parakeet.model_dir()))
    said_: list[str] = []
    engine.transcribe(speech.silence(1), "auto", never, keep(said_), ["Li", "\u4f60"])
    assert said_[0].endswith("preferring Li")
    engine.close()


@pytest.mark.skipif(sys.platform == "win32", reason="no resource limits on Windows")
def test_the_child_writes_no_core_dump(tmp_path: Path) -> None:
    """What was said is in its memory: a crash must not put it on disk."""
    code = (
        "import resource, sys\n"
        "from ppos.infrastructure.speech import worker\n"
        "hard = resource.getrlimit(resource.RLIMIT_CORE)[1]\n"
        "resource.setrlimit(resource.RLIMIT_CORE, (hard, hard))\n"
        f"worker.main([{str(tmp_path)!r}, '1'])\n"  # no model there: it says so and returns
        "print('core', resource.getrlimit(resource.RLIMIT_CORE)[0], file=sys.stderr)\n"
    )
    child = subprocess.Popen(
        [sys.executable, "-c", code],
        stdin=subprocess.PIPE,  # held open: the end of the input ends the worker
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        env={**os.environ, "PYTHONPATH": os.pathsep.join(sys.path)},
    )
    assert child.stderr and child.stdin
    said = child.stderr.read().decode()
    child.stdin.close()
    child.wait(30)
    assert "core 0" in said, said


def test_busy_is_said_before_the_sound_is_read(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    container: Container = client.app.state.container  # type: ignore[attr-defined]
    monkeypatch.setattr(container.speech, "busy", lambda: True)
    too_long = speech.silence(speech.MAX_SECONDS + 2)  # refused as too long, once it is read
    for stream in ("false", "true"):
        answer = client.post(f"/api/speech/text?stream={stream}", content=too_long)
        assert answer.json()["error"] == "BusyError", answer.text
