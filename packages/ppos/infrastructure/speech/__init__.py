"""Speech into words on this computer (B-141, B-178): two engines behind one port.

``parakeet`` is set up with one click and runs in a child process that keeps its model loaded;
``whisper_cli`` runs the owner's own whisper.cpp.
"""

from __future__ import annotations

from ppos.infrastructure.speech.common import (
    MAX_SECONDS,
    MODEL_FOLDER,
    NOTE_SECONDS,
    RATE,
    check_wav,
    clean,
    max_wav_bytes,
    silence,
    threads,
    too_long,
)
from ppos.infrastructure.speech.engine_package import can_install
from ppos.infrastructure.speech.engine_package import present as engine_present
from ppos.infrastructure.speech.parakeet import ParakeetEngine, installed
from ppos.infrastructure.speech.whisper_cli import WhisperEngine

__all__ = [
    "MAX_SECONDS",
    "MODEL_FOLDER",
    "NOTE_SECONDS",
    "RATE",
    "ParakeetEngine",
    "WhisperEngine",
    "can_install",
    "check_wav",
    "clean",
    "engine_present",
    "installed",
    "max_wav_bytes",
    "pick",
    "silence",
    "threads",
    "too_long",
]


def pick(wanted: str, parakeet: ParakeetEngine, whisper: WhisperEngine) -> str:
    """The name of the engine to use, empty when none is ready: the one chosen in Settings, else a
    whisper.cpp named in the settings file, else the first that is ready, Parakeet first."""
    ready = {e.name: e.ready() for e in (parakeet, whisper)}
    if ready.get(wanted):
        return wanted
    if whisper.named() and ready[whisper.name]:
        return whisper.name
    return next((name for name, is_ready in ready.items() if is_ready), "")
