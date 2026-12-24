"""What every speech engine shares: the one kind of sound, its limits, and the cleaning of words."""

from __future__ import annotations

import io
import os
import re
import unicodedata
import wave
from pathlib import Path

from ppos.shared.errors import ValidationError

RATE = 16_000
MAX_SECONDS = 120  # anywhere in the app
NOTE_SECONDS = 600  # a voice note
MODEL_FOLDER = Path("~/.local/share/ppos-speech")
# What the model writes for sounds that are no words. Only these are taken out: anything else in
# brackets was said.
_NOISES = frozenset(
    """blank_audio|blank audio|music|music playing|soft music|applause|laughter|laughs|silence|noise
    |background noise|inaudible|cough|coughs|coughing|sighs|typing|musik|applaus|lachen|stille
    |rauschen|geräusch|geräusche|hintergrundgeräusche|unverständlich|husten|seufzen|tippen""".replace(
        "\n", ""
    )
    .replace("    ", "")
    .split("|")
)
_BRACKETED = re.compile(r"\[([^\]\n]*)\]|\(([^)\n]*)\)|\*([^*\n]*)\*")


def threads() -> int:
    """One core stays free for the app and the browser; more than four bring little."""
    return max(1, min(4, (os.cpu_count() or 1) - 1))


def max_wav_bytes(seconds: int = MAX_SECONDS) -> int:
    return 44 + RATE * 2 * (seconds + 1)


def too_long(seconds: int = MAX_SECONDS) -> str:
    return f"a recording holds {seconds // 60} minutes at most"


def check_wav(data: bytes, seconds: int = MAX_SECONDS) -> float:
    """Only what the app records: one channel, 16 kHz, 16 bit, at most ``seconds``. Its length."""
    if len(data) > max_wav_bytes(seconds):
        raise ValidationError(too_long(seconds))
    try:
        with wave.open(io.BytesIO(data)) as w:
            ok = (w.getnchannels(), w.getsampwidth(), w.getframerate()) == (1, 2, RATE)
            frames = w.getnframes()
    except (wave.Error, EOFError) as exc:
        raise ValidationError("this is not a recording the app can read") from exc
    if not ok or not frames:
        raise ValidationError("this is not a recording the app can read")
    return int(frames) / RATE


def silence(seconds: float = 1.0) -> bytes:
    out = io.BytesIO()
    with wave.open(out, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes(bytes(2 * int(RATE * seconds)))
    return out.getvalue()


def clean(heard: str) -> str:
    """One line of plain words: no noise words, nothing unseen and nothing that turns the direction
    of the text around."""
    text = "".join(
        c if not unicodedata.category(c).startswith(("C", "Z")) else " "
        for c in heard
        if c in "\n\t\r" or unicodedata.category(c) not in ("Cc", "Cf", "Cs", "Co", "Cn")
    )

    def noise(found: re.Match[str]) -> str:
        inner = next(g for g in found.groups() if g is not None)
        return " " if inner.strip(" .!").lower() in _NOISES else found.group()

    return " ".join(_BRACKETED.sub(noise, text).replace("♪", " ").split())
