"""The real engine on made speech (B-178). Run when the model is set up on this computer (or
``PPOS_TEST_SPEECH_MODEL`` names its folder), skipped with the reason when not."""

from __future__ import annotations

import io
import os
import time
import wave
from collections.abc import Iterator
from pathlib import Path

import pytest

from ppos.infrastructure import speech
from ppos.infrastructure.speech import engine_package, parakeet, worker

# the home of whoever runs the tests, read before any test changes it
_MODEL = Path(os.environ.get("PPOS_TEST_SPEECH_MODEL") or parakeet.model_dir())
_SOUNDS = Path(__file__).resolve().parents[1] / "fixtures" / "speech"
_MISSING = [n for n in (*parakeet.MODEL_FILES, parakeet.VAD_FILE) if not (_MODEL / n).is_file()]

pytestmark = [
    pytest.mark.skipif(not engine_package.present(), reason="sherpa-onnx is not installed here"),
    pytest.mark.skipif(bool(_MISSING), reason=f"the speech model is not in {_MODEL}"),
]


@pytest.fixture(scope="module")
def engine(tmp_path_factory: pytest.TempPathFactory) -> Iterator[speech.ParakeetEngine]:
    home = tmp_path_factory.mktemp("home")
    folder = home / ".local" / "share" / "ppos-speech"
    folder.mkdir(parents=True)
    (folder / parakeet.MODEL_NAME).symlink_to(_MODEL.resolve(), target_is_directory=True)
    before = os.environ.get("HOME")
    os.environ["HOME"] = str(home)
    engine = speech.ParakeetEngine()
    yield engine
    engine.close()
    if before is not None:
        os.environ["HOME"] = before


def heard(engine: speech.ParakeetEngine, wav: bytes) -> tuple[str, list[str], float]:
    parts: list[str] = []
    begun = time.monotonic()
    words = engine.transcribe(wav, "auto", lambda: False, lambda part, _: parts.append(part))
    took = time.monotonic() - begun
    print(f"{speech.check_wav(wav, speech.NOTE_SECONDS):5.1f} s in {took:5.2f} s: {words}")
    return words, parts, took


@pytest.mark.parametrize(
    ("name", "words"),
    [("radar-en", ("radar labels", "friday")), ("radar-de", ("daten", "anna"))],
)
def test_made_speech(engine: speech.ParakeetEngine, name: str, words: tuple[str, ...]) -> None:
    said, _, _ = heard(engine, (_SOUNDS / f"{name}.wav").read_bytes())
    assert all(word in said.lower() for word in words), said


def test_silence_is_no_words(engine: speech.ParakeetEngine) -> None:
    assert heard(engine, speech.silence(3))[0] == ""


def test_two_languages_in_one_long_recording_come_in_pieces(engine: speech.ParakeetEngine) -> None:
    frames = b""
    for name in ("radar-en", "radar-de") * 4:
        with wave.open(str(_SOUNDS / f"{name}.wav")) as w:
            frames += w.readframes(w.getnframes()) + bytes(speech.RATE)  # half a second
    out = io.BytesIO()
    with wave.open(out, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(speech.RATE)
        w.writeframes(frames)
    said, parts, _ = heard(engine, out.getvalue())
    assert len(parts) == 8 and said.lower().count("friday") == 4, said
    assert said.lower().count("anna") == 4, said


def test_words_a_long_piece_loses_are_heard_again() -> None:
    """Without the cut at pauses, a piece with two languages gives only one of them."""
    recogniser = worker.Recogniser(_MODEL, speech.threads())
    recogniser.least = worker.PIECE
    frames = b""
    for name in ("radar-en", "radar-de"):
        with wave.open(str(_SOUNDS / f"{name}.wav")) as w:
            frames += w.readframes(w.getnframes()) + bytes(2 * speech.RATE)
    out = io.BytesIO()
    with wave.open(out, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(speech.RATE)
        w.writeframes(frames)
    ((text, missed),) = recogniser.pieces(out.getvalue())
    print(text)
    assert "friday" in text.lower() and "anna" in text.lower() and not missed, text
