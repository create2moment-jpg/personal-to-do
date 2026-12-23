"""Speech into words with whisper.cpp, when you have put it on this computer (B-141).

Nothing is bundled, installed or downloaded. The sound goes to the program on standard input and
is never written to a file; nothing of it, and none of the words, is logged.
"""

from __future__ import annotations

import io
import os
import re
import shutil
import wave
from collections.abc import Callable
from pathlib import Path

from ppos.infrastructure.piped import StoppedError, run_piped
from ppos.shared.errors import ReadingStoppedError, ValidationError

RATE = 16_000
MAX_SECONDS = 120
MAX_WAV_BYTES = 44 + RATE * 2 * (MAX_SECONDS + 1)
TIMEOUT_S = 180.0
PROGRAMS = ("whisper-cli", "whisper-cpp")
MODEL_FOLDER = Path("~/.local/share/ppos-speech")
_PREFERRED = ("ggml-small", "ggml-base", "ggml-medium", "ggml-tiny", "ggml-large")
# what the model writes for sounds that are no words: [BLANK_AUDIO], (music), *cough*
_NOISE = re.compile(r"\[[^\]\n]*\]|\([^)\n]*\)|\*[^*\n]*\*")


def find_program(wanted: str = "") -> str | None:
    for name in (wanted,) if wanted else PROGRAMS:
        if found := shutil.which(str(Path(name).expanduser())):
            return found
    return None


def find_model(wanted: Path | None = None) -> Path | None:
    if wanted is not None:
        path = wanted.expanduser()
        return path if path.is_file() else None
    found = sorted(MODEL_FOLDER.expanduser().glob("ggml-*.bin"))
    for start in _PREFERRED:
        for path in found:
            if path.name.startswith(start):
                return path
    return found[0] if found else None


def check_wav(data: bytes) -> None:
    """Only what the app records: one channel, 16 kHz, 16 bit, at most two minutes."""
    if len(data) > MAX_WAV_BYTES:
        raise ValidationError(f"a recording holds {MAX_SECONDS // 60} minutes at most")
    try:
        with wave.open(io.BytesIO(data)) as w:
            ok = (w.getnchannels(), w.getsampwidth(), w.getframerate()) == (1, 2, RATE)
            frames = w.getnframes()
    except (wave.Error, EOFError) as exc:
        raise ValidationError("this is not a recording the app can read") from exc
    if not ok or not frames:
        raise ValidationError("this is not a recording the app can read")


def silence(seconds: float = 1.0) -> bytes:
    out = io.BytesIO()
    with wave.open(out, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes(bytes(2 * int(RATE * seconds)))
    return out.getvalue()


def transcribe(
    program: str, model: Path, wav: bytes, language: str, stop: Callable[[], bool] = lambda: False
) -> str:
    threads = min(4, os.cpu_count() or 1)
    args = [program, "-m", str(model), "-f", "-", "-l", language, "-t", str(threads), "-nt", "-np"]
    try:
        code, out, err = run_piped(args, wav, timeout=TIMEOUT_S, stop=stop)
    except StoppedError as exc:
        raise ReadingStoppedError("stopped: nothing was kept") from exc
    except TimeoutError as exc:
        raise ValidationError("the speech program took too long and was stopped") from exc
    except OSError as exc:
        raise ValidationError(f"the speech program could not be run: {exc.strerror}") from exc
    text = " ".join(_NOISE.sub(" ", out).split())
    # whisper-cli ends with 0 also when it could not read the sound
    if code != 0 or (not out.strip() and "error:" in err):
        errors = [line for line in err.splitlines() if "error" in line.lower()]
        detail = errors[0][:200] if errors else f"it ended with {code}"
        raise ValidationError(f"the speech program failed: {detail}")
    return text
