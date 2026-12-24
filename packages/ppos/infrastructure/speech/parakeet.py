"""Parakeet through sherpa-onnx, in a child process of its own (``worker.py``).

The child keeps the model loaded and is ended after ten minutes without use, with the app, and at
once when a recording is given up: a crash or a hang in the engine never takes the app along. It is
given a small environment and no key of the app. Frames are four bytes of length and that many
bytes: a recording goes in as it is, JSON comes out.
"""

from __future__ import annotations

import contextlib
import json
import queue
import struct
import subprocess
import sys
import threading
import time
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Any

from ppos.infrastructure import piped
from ppos.infrastructure.speech import common, engine_package
from ppos.shared.errors import ReadingStoppedError, ValidationError

MODEL_NAME = "parakeet-tdt-0.6b-v3-int8"
MODEL_FILES = (
    "encoder.int8.onnx",
    "decoder.int8.onnx",
    "joiner.int8.onnx",
    "tokens.txt",
    "bpe.vocab",  # for "My words"
)
VAD_FILE = "silero_vad.onnx"
IDLE_S = 600.0
LOAD_S = 120.0  # to say that the model is loaded
SILENT_S = 120.0  # at most between two answers while it works
MAX_FRAME = 256 * 1024
MAX_OUTPUT = 1024 * 1024  # of one recording
_PACKAGES = Path(__file__).resolve().parents[3]  # where ``ppos`` is imported from


def model_dir() -> Path:
    return common.MODEL_FOLDER.expanduser() / MODEL_NAME


def installed() -> bool:
    folder = model_dir()
    return all((folder / name).is_file() for name in (*MODEL_FILES, VAD_FILE))


_BAD = ValidationError("the speech engine answered something the app does not understand")


class _Child:
    def __init__(self, command: Sequence[str], with_words: bool) -> None:
        self.with_words = with_words
        self.ready = False
        self._got = 0
        self._answers: queue.Queue[dict[str, Any] | ValidationError] = queue.Queue()
        self.proc = subprocess.Popen(  # noqa: S603 - fixed argument list
            [*command, "words"] if with_words else list(command),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,  # nothing said may end up in a log
            env=piped.tool_env({"PYTHONPATH": str(_PACKAGES)}),
            cwd=_PACKAGES,
            start_new_session=sys.platform != "win32",
        )
        piped.watch(self.proc)  # ended with the app
        threading.Thread(target=self._read, daemon=True).start()

    def _read(self) -> None:
        out = self.proc.stdout
        assert out
        ended = ValidationError("the speech engine ended unexpectedly; try again")
        try:
            while len(head := out.read(4)) == 4:
                size = struct.unpack(">I", head)[0]
                self._got += size
                if size > MAX_FRAME or self._got > MAX_OUTPUT:
                    self._answers.put(_BAD)
                    return
                body = out.read(size)
                if len(body) < size:
                    break
                answer = json.loads(body)
                if not isinstance(answer, dict):
                    raise ValueError
                self._answers.put(answer)
        except ValueError:
            self._answers.put(_BAD)
            return
        except OSError:
            pass
        self._answers.put(ended)

    def send(self, words: Sequence[str], wav: bytes) -> None:
        """On a thread: a child that reads nothing must not hold the request."""
        self._got = 0
        pipe = self.proc.stdin
        assert pipe
        header = json.dumps({"words": list(words)}).encode()

        def write() -> None:
            with contextlib.suppress(OSError, ValueError):
                for frame in (header, wav):
                    pipe.write(struct.pack(">I", len(frame)))
                    pipe.write(frame)
                pipe.flush()

        threading.Thread(target=write, daemon=True).start()

    def answer(self, seconds: float, stop: Callable[[], bool]) -> dict[str, Any]:
        deadline = time.monotonic() + seconds
        while True:
            if piped.SHUTTING_DOWN.is_set() or stop():
                raise ReadingStoppedError("stopped: nothing was kept")
            try:
                got = self._answers.get(timeout=0.05)
            except queue.Empty:
                if time.monotonic() > deadline:
                    raise ValidationError(
                        "the speech engine took too long and was stopped"
                    ) from None
                continue
            if isinstance(got, ValidationError):
                raise ValidationError(str(got))
            if "error" in got:
                raise ValidationError(f"the speech engine failed: {str(got['error'])[:200]}")
            return got

    def kill(self) -> None:
        piped.kill(self.proc)
        with contextlib.suppress(OSError, ValueError, subprocess.TimeoutExpired):
            self.proc.wait(5)
        for pipe in (self.proc.stdin, self.proc.stdout):
            with contextlib.suppress(OSError, ValueError):
                if pipe:
                    pipe.close()
        piped.forget(self.proc)


class ParakeetEngine:
    """The port ``SpeechEngine``. It hears the language itself, so none is passed on."""

    name = "parakeet"

    def __init__(
        self,
        command: Sequence[str] | None = None,
        idle_s: float = IDLE_S,
        load_s: float = LOAD_S,
        silent_s: float = SILENT_S,
    ) -> None:
        self.command = command  # a stand-in, in tests
        self.idle_s, self.load_s, self.silent_s = idle_s, load_s, silent_s
        self._lock = threading.Lock()
        self._child: _Child | None = None
        self._timer: threading.Timer | None = None

    def ready(self) -> bool:
        return installed() and (self.command is not None or engine_package.present())

    def running(self) -> int | None:
        """The process id of the child that holds the model, if one is there."""
        child = self._child
        return child.proc.pid if child and child.proc.poll() is None else None

    def transcribe(
        self,
        wav: bytes,
        language: str,
        stop: Callable[[], bool],
        on_part: Callable[[str, bool], None],
        words: Sequence[str] = (),
    ) -> str:
        if not self.ready():
            raise ValidationError("the speech model is not set up (Settings → Notes)")
        with self._lock:
            if self._timer:
                self._timer.cancel()
            done = False
            try:
                heard = self._work(wav, stop, on_part, words)
                done = True
                return heard
            finally:
                if done:
                    self._timer = threading.Timer(self.idle_s, self._idle)
                    self._timer.daemon = True
                    self._timer.start()
                else:
                    self._end()  # given up or broken: the next recording starts afresh

    def _work(
        self,
        wav: bytes,
        stop: Callable[[], bool],
        on_part: Callable[[str, bool], None],
        mine: Sequence[str],
    ) -> str:
        # preferring words needs another kind of model in the child: it is loaded anew then
        if self._child and (
            self._child.proc.poll() is not None or self._child.with_words != bool(mine)
        ):
            self._end()
        if piped.SHUTTING_DOWN.is_set() or stop():
            raise ReadingStoppedError("stopped: nothing was kept")
        if not self._child:
            command = self.command or [
                sys.executable,
                "-m",
                "ppos.infrastructure.speech.worker",
                str(model_dir()),
                str(common.threads()),
            ]
            try:
                self._child = _Child(command, bool(mine))
            except OSError as exc:
                raise ValidationError(
                    f"the speech engine could not be started: {exc.strerror}"
                ) from exc
        child = self._child
        if not child.ready:
            if child.answer(self.load_s, stop).get("ready") is not True:
                raise ValidationError(str(_BAD))
            child.ready = True
        child.send(mine, wav)
        heard: list[str] = []
        while True:
            answer = child.answer(self.silent_s, stop)
            if answer.get("done") is True:
                return " ".join(heard)
            part = answer.get("part")
            if not isinstance(part, str):
                raise ValidationError(str(_BAD))
            words = common.clean(part)
            missed = answer.get("missed") is True
            if words:
                heard.append(words)
            if words or missed:  # never silently nothing
                on_part(words, missed)

    def _idle(self) -> None:
        if self._lock.acquire(blocking=False):  # else it is in use again
            try:
                self._end()
            finally:
                self._lock.release()

    def _end(self) -> None:
        child, self._child = self._child, None
        if child:
            child.kill()

    def close(self) -> None:
        if self._timer:
            self._timer.cancel()
        self._end()
