"""Speaking instead of typing (B-141): the speech program is a stand-in here; no model, no sound."""

from __future__ import annotations

import io
import logging
import os
import wave
from collections.abc import Iterator
from pathlib import Path

import pytest

from ppos.bootstrap import Container
from ppos.infrastructure import piped, speech
from ppos.infrastructure.speech import whisper_cli
from ppos.shared.errors import LockedError, ReadingStoppedError, ValidationError

pytestmark = pytest.mark.skipif(os.name != "posix", reason="the stand-in is a script")

WAV = speech.silence(0.5)


def stand_in(tmp_path: Path, script: str) -> Path:
    path = tmp_path / "whisper-cli"
    path.write_text(f"#!/bin/sh\n{script}\n")
    path.chmod(0o755)
    return path


@pytest.fixture
def speaking(container: Container, tmp_path: Path) -> Iterator[Container]:
    model = tmp_path / "ggml-small.bin"
    model.write_bytes(b"model")
    config = container.speech._config
    config.speech_model = model
    config.speech_program = str(
        stand_in(tmp_path, f'echo "$@" > {tmp_path}/args; cat > /dev/null; echo " Hallo (music)"')
    )
    container.settings_service.update({"speaking": True, "speaking_language": "de"})
    yield container


def test_words_come_back_and_nothing_is_kept(
    speaking: Container, tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    before = {p for p in speaking.settings.local_data_dir.rglob("*") if p.is_file()}
    assert speaking.speech.text(WAV) == "Hallo"
    args = (tmp_path / "args").read_text()
    assert "-f - -l de" in args and "-nt -np" in args
    after = {p for p in speaking.settings.local_data_dir.rglob("*") if p.is_file()}
    assert {p.name for p in after - before} <= {"ppos.db-wal", "ppos.db-shm"}
    assert "Hallo" not in caplog.text


def test_off_missing_or_not_a_recording(speaking: Container, tmp_path: Path) -> None:
    for bad in (b"", b"RIFFnonsense", speech.silence(speech.MAX_SECONDS + 2)):
        with pytest.raises(ValidationError):
            speaking.speech.text(bad)
    stereo = io.BytesIO()
    with wave.open(stereo, "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(16_000)
        w.writeframes(bytes(400))
    with pytest.raises(ValidationError):
        speaking.speech.text(stereo.getvalue())
    speaking.speech._config.speech_model = tmp_path / "gone.bin"
    assert not speaking.speech.status().available
    with pytest.raises(ValidationError, match="not there"):
        speaking.speech.text(WAV)
    speaking.settings_service.update({"speaking": False})
    with pytest.raises(ValidationError, match="switched off"):
        speaking.speech.text(WAV)


def test_a_failure_that_ends_well_is_still_a_failure(speaking: Container, tmp_path: Path) -> None:
    stand_in(tmp_path, 'cat >/dev/null; echo "error: failed to read audio" >&2')
    with pytest.raises(ValidationError, match="could not read the sound"):
        speaking.speech.text(WAV)
    stand_in(tmp_path, "cat >/dev/null; exit 3")
    with pytest.raises(ValidationError, match="ended with 3"):
        speaking.speech.test()


def test_a_locked_note_only_while_the_lock_is_open(speaking: Container, tmp_path: Path) -> None:
    speaking.locks.setup("a long password")
    note = speaking.notes.create(title="Secret", body="x")
    speaking.notes.lock(note.id)
    assert speaking.speech.text(WAV, note.id) == "Hallo"
    speaking.locks.lock()
    with pytest.raises(LockedError):
        speaking.speech.text(WAV, note.id)


def test_the_lock_closing_stops_the_program(speaking: Container, tmp_path: Path) -> None:
    speaking.locks.setup("a long password")
    note = speaking.notes.create(title="Secret", body="x")
    speaking.notes.lock(note.id)
    stand_in(tmp_path, f"touch {tmp_path}/started; exec sleep 60")

    def restoring() -> bool:  # asked while it runs: close the lock once the program is there
        if (tmp_path / "started").exists():
            speaking.locks.lock()
        return False

    speaking.speech.should_stop = restoring
    with pytest.raises(LockedError, match="dropped"):
        speaking.speech.text(WAV, note.id)


def test_a_restore_stops_it(speaking: Container, tmp_path: Path) -> None:
    stand_in(tmp_path, "exec sleep 60")
    speaking.speech.should_stop = lambda: True
    with pytest.raises(ReadingStoppedError):
        speaking.speech.text(WAV)


def test_only_known_noises_and_nothing_unseen() -> None:
    said = (
        "[BLANK_AUDIO] Call (the office) [urgent] (Applaus) [Music]"
        "\u202e now\x07\u200b *yes*\n\tplease"
    )
    assert speech.clean(said) == "Call (the office) [urgent] now *yes* please"


def test_a_program_that_talks_without_end_is_stopped(speaking: Container, tmp_path: Path) -> None:
    stand_in(tmp_path, "cat >/dev/null; yes words")
    with pytest.raises(ValidationError, match="far too much"):
        speaking.speech.text(WAV)


def test_tools_see_no_secret(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv("PPOS_API_TOKEN", "secret-token")
    monkeypatch.setenv("SOME_API_KEY", "secret-key")
    monkeypatch.setenv("CUDA_VISIBLE_DEVICES", "0")
    program = str(stand_in(tmp_path, "env"))
    code, out, _ = piped.run_piped([program], b"", timeout=10, env={"OMP_THREAD_LIMIT": "1"})
    assert code == 0 and "secret" not in out and "PPOS_" not in out
    assert "PATH=" in out and "CUDA_VISIBLE_DEVICES=0" in out and "OMP_THREAD_LIMIT=1" in out
    code, out, _ = piped.run_piped([str(stand_in(tmp_path, "env"))], b"x" * 3_000_000, timeout=10)
    assert code == 0  # it never read what it was given


def test_a_note_locked_while_it_worked(
    speaking: Container, monkeypatch: pytest.MonkeyPatch
) -> None:
    speaking.locks.setup("a long password")
    note = speaking.notes.create(title="Open", body="x")

    def heard(*_: object) -> str:
        speaking.notes.lock(note.id)
        speaking.locks.lock()
        return "words"

    monkeypatch.setattr(whisper_cli, "transcribe", heard)
    with pytest.raises(LockedError, match="dropped"):
        speaking.speech.text(WAV, note.id)


def test_a_locked_board_only_while_the_lock_is_open(speaking: Container) -> None:
    speaking.locks.setup("a long password")
    board = speaking.boards.create("Secret")
    speaking.boards.lock(board.id)
    assert speaking.speech.text(WAV, board_id=board.id) == "Hallo"
    speaking.locks.lock()
    with pytest.raises(LockedError):
        speaking.speech.text(WAV, board_id=board.id)
