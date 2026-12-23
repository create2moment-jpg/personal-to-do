"""Speaking instead of typing (B-141): sound in, words back. Neither is kept or logged.

The words are only proposed; the page puts them in when you accept them, as if typed.
"""

from __future__ import annotations

import threading
import time
from collections.abc import Callable
from dataclasses import dataclass

from ppos.application.locking import LockService
from ppos.application.notes import NoteService
from ppos.application.settings import SettingsService
from ppos.infrastructure import speech
from ppos.infrastructure.config import Settings
from ppos.shared.errors import BusyError, LockedError, ReadingStoppedError, ValidationError

BUSY = "Another recording is being turned into words; try again in a moment"


@dataclass(frozen=True)
class SpeechStatus:
    enabled: bool
    available: bool
    program: str  # its path, empty when not found
    model: str  # the model's path, empty when not found
    folder: str  # where a model file is looked for


class SpeechService:
    def __init__(
        self, config: Settings, settings: SettingsService, locks: LockService, notes: NoteService
    ) -> None:
        self._config = config
        self._settings = settings
        self._locks = locks
        self._notes = notes
        self._one = threading.Lock()  # one recording at a time: it takes every core it gets
        self.should_stop: Callable[[], bool] = lambda: False  # a restore is waiting

    def status(self) -> SpeechStatus:
        program = speech.find_program(self._config.speech_program)
        model = speech.find_model(self._config.speech_model)
        return SpeechStatus(
            enabled=self._settings.get().speaking,
            available=bool(program and model),
            program=program or "",
            model=str(model or ""),
            folder=str(speech.MODEL_FOLDER),
        )

    def busy(self) -> bool:
        return self._one.locked()

    def text(
        self, wav: bytes, note_id: str | None = None, given_up: Callable[[], bool] = lambda: False
    ) -> str:
        """The words of a recording. For a locked note only while the lock is open; the lock
        closing while it works stops the program and drops everything."""
        if not self._settings.get().speaking:
            raise ValidationError("speaking is switched off (Settings → Notes)")
        speech.check_wav(wav)
        locked = bool(note_id) and self._notes.get(note_id or "").locked

        def closed() -> bool:
            return locked and not self._locks.is_unlocked()

        def stop() -> bool:
            return given_up() or closed() or self.should_stop()

        if closed():
            raise LockedError("locked — enter your password to open it")
        try:
            words = self._run(wav, stop)
        except ReadingStoppedError:
            if closed():
                raise LockedError("the note was locked: the recording was dropped") from None
            raise
        # the note may have been locked while the program worked
        locked = bool(note_id) and self._notes.get(note_id or "").locked
        if closed():
            raise LockedError("the note was locked: the recording was dropped")
        return words

    def test(self, given_up: Callable[[], bool] = lambda: False) -> float:
        """Run the program once on a second of silence; how long it took."""
        begun = time.monotonic()
        self._run(speech.silence(), lambda: given_up() or self.should_stop())
        return time.monotonic() - begun

    def _run(self, wav: bytes, stop: Callable[[], bool]) -> str:
        program = speech.find_program(self._config.speech_program)
        model = speech.find_model(self._config.speech_model)
        if not program or not model:
            raise ValidationError("the speech program or its model is not there (Settings → Notes)")
        language = self._settings.get().speaking_language
        if not self._one.acquire(blocking=False):  # refused, never queued
            raise BusyError(BUSY)
        try:
            if stop():
                raise ReadingStoppedError("stopped: nothing was kept")
            return speech.transcribe(program, model, wav, language, stop)
        finally:
            self._one.release()
