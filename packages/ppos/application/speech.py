"""Speaking instead of typing (B-141): sound in, words back. Neither is kept or logged.

The words are only proposed; the page puts them in when you accept them, as if typed.
"""

from __future__ import annotations

import threading
import time
from collections.abc import Callable
from dataclasses import dataclass

from ppos.application.boards import BoardService
from ppos.application.locking import LockService
from ppos.application.notes import NoteService
from ppos.application.ports import SpeechEngine
from ppos.application.settings import SettingsService
from ppos.infrastructure import speech
from ppos.infrastructure.config import Settings
from ppos.infrastructure.speech.fetch import Installer, Progress
from ppos.shared.errors import BusyError, LockedError, ReadingStoppedError, ValidationError

BUSY = "Another recording is being turned into words; try again in a moment"


@dataclass(frozen=True)
class SpeechStatus:
    enabled: bool
    available: bool
    program: str  # its path, empty when not found
    model: str  # the model's path, empty when not found
    folder: str  # where a model file is looked for
    engine: str  # the one that would be used, empty when none is ready
    engines: tuple[str, ...]  # those that are ready
    can_install: bool  # the engine is there or can be added with pip
    engine_installed: bool  # sherpa-onnx
    installed: bool  # the Parakeet model is there
    install: Progress


class SpeechService:
    def __init__(
        self,
        config: Settings,
        settings: SettingsService,
        locks: LockService,
        notes: NoteService,
        boards: BoardService,
    ) -> None:
        self._config = config
        self._settings = settings
        self._locks = locks
        self._notes = notes
        self._boards = boards
        self.parakeet = speech.ParakeetEngine()
        self.whisper = speech.WhisperEngine(config)
        self.installer = Installer()
        # how a write from the fetching thread is made: it waits for a restore
        self.write_later: Callable[[Callable[[], None]], None] = lambda write: write()
        self._one = threading.Lock()  # one recording at a time: it takes every core it gets
        self.should_stop: Callable[[], bool] = lambda: False  # a restore is waiting

    def _pick(self) -> str:
        return speech.pick(self._settings.get().speaking_engine, self.parakeet, self.whisper)

    def status(self) -> SpeechStatus:
        engine = self._pick()
        engines: tuple[SpeechEngine, ...] = (self.parakeet, self.whisper)
        return SpeechStatus(
            enabled=self._settings.get().speaking,
            available=bool(engine),
            program=self.whisper.program(),
            model=self.whisper.model(),
            folder=str(speech.MODEL_FOLDER),
            engine=engine,
            engines=tuple(e.name for e in engines if e.ready()),
            can_install=speech.can_install(),
            engine_installed=speech.engine_present(),
            installed=speech.installed(),
            install=self.installer.status(),
        )

    def install(self) -> None:
        """Install the engine's package and fetch the model; then speaking is switched on."""
        if not speech.can_install():
            raise ValidationError("this installation cannot add the engine (docs/speaking.md)")
        if not (speech.installed() and speech.engine_present()):
            self.installer.start(lambda: self.write_later(self._switch_on))

    def cancel_install(self) -> None:
        self.installer.cancel()

    def _switch_on(self) -> None:
        self._settings.update({"speaking": True, "speaking_engine": self.parakeet.name})

    def close(self) -> None:
        self.parakeet.close()
        self.whisper.close()

    def busy(self) -> bool:
        return self._one.locked()

    def _is_locked(self, note_id: str | None, board_id: str | None) -> bool:
        if note_id:
            return self._notes.get(note_id).locked
        return self._boards.is_locked(board_id) if board_id else False

    def text(
        self,
        wav: bytes,
        note_id: str | None = None,
        given_up: Callable[[], bool] = lambda: False,
        board_id: str | None = None,
        voice_note: bool = False,
        on_part: Callable[[str, bool], None] | None = None,
    ) -> str:
        """The words of a recording. For a locked note or board only while the lock is open; the
        lock closing while it works stops the engine and drops everything. ``on_part`` is told
        the words of each finished piece, and whether something said was not understood."""
        if not self._settings.get().speaking:
            raise ValidationError("speaking is switched off (Settings → Notes)")
        speech.check_wav(wav, speech.NOTE_SECONDS if voice_note else speech.MAX_SECONDS)
        locked = self._is_locked(note_id, board_id)

        def closed() -> bool:
            return locked and not self._locks.is_unlocked()

        def stop() -> bool:
            return given_up() or closed() or self.should_stop()

        def heard(part: str, missed: bool) -> None:
            nonlocal locked
            locked = self._is_locked(note_id, board_id)
            if on_part and not stop():
                on_part(part, missed)

        if closed():
            raise LockedError("locked — enter your password to open it")
        try:
            words = self._run(wav, stop, heard)
        except ReadingStoppedError:
            if closed():
                raise LockedError("it was locked: the recording was dropped") from None
            raise
        # the note or board may have been locked while the engine worked
        locked = self._is_locked(note_id, board_id)
        if closed():
            raise LockedError("it was locked: the recording was dropped")
        return words

    def test(self, given_up: Callable[[], bool] = lambda: False) -> float:
        """Run the engine once on a second of silence; how long it took."""
        begun = time.monotonic()
        self._run(
            speech.silence(), lambda: given_up() or self.should_stop(), lambda _words, _missed: None
        )
        return time.monotonic() - begun

    def _run(
        self, wav: bytes, stop: Callable[[], bool], on_part: Callable[[str, bool], None]
    ) -> str:
        name = self._pick()
        if not name:
            raise ValidationError("the speech program or its model is not there (Settings → Notes)")
        engine: SpeechEngine = self.parakeet if name == self.parakeet.name else self.whisper
        kept = self._settings.get()
        language, words = kept.speaking_language, kept.spoken_words()
        if not self._one.acquire(blocking=False):  # refused, never queued
            raise BusyError(BUSY)
        try:
            if stop():
                raise ReadingStoppedError("stopped: nothing was kept")
            if engine is self.whisper:
                self.parakeet.close()  # not both in memory
            return engine.transcribe(wav, language, stop, on_part, words)
        finally:
            self._one.release()
