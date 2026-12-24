"""Setting up the speech model (B-178): fetched once, on a click, from one fixed address, checked
against a fixed SHA-256, and only the files that are needed are unpacked, under names of our own.

Nothing else is ever fetched. ``urllib`` honours the proxy settings of the environment. What a cut
connection leaves is gone on from; a cancelled set-up removes it. The model appears in its folder
in one step, so a half one never counts.
"""

from __future__ import annotations

import contextlib
import errno
import hashlib
import http.client
import logging
import os
import shutil
import sys
import tarfile
import threading
import urllib.error
import urllib.request
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import IO

from ppos.infrastructure import piped
from ppos.infrastructure.speech import common, engine_package, parakeet
from ppos.shared.errors import BusyError, PposError, ValidationError

log = logging.getLogger("ppos.speech")


@dataclass(frozen=True)
class Source:
    name: str  # as it is published, and as ``--from`` looks for it
    url: str
    sha256: str
    size: int


_RELEASE = "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/"
_TOP = "sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8"
ARCHIVE = Source(
    f"{_TOP}.tar.bz2",
    f"{_RELEASE}{_TOP}.tar.bz2",
    "a2bc508667e1016024d4a335627c1f3d866a0b9e70a2279fed299b18e756e3d1",
    488_251_891,
)
VAD = Source(
    parakeet.VAD_FILE,
    f"{_RELEASE}{parakeet.VAD_FILE}",
    "9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6",
    643_854,
)
UNPACKED = 672_000_000  # what the files of the model take
_MARGIN = 200_000_000
_TIMEOUT_S = 30.0  # of silence on the connection
_BLOCK = 256 * 1024
FETCH, UNPACK, LOCK = ".fetch", ".unpack", ".fetch.lock"


@dataclass(frozen=True)
class Progress:
    state: str  # idle | installing (the engine) | fetching | checking | failed
    done: int  # bytes fetched
    total: int
    why: str = ""  # of a failure


class _StoppedError(Exception):
    pass


class _Job:
    def __init__(self) -> None:
        self.cancelled = threading.Event()
        self.state = "fetching"
        self.done = 0
        self.why = ""
        self.thread: threading.Thread | None = None

    def stopping(self) -> None:
        if self.cancelled.is_set() or piped.SHUTTING_DOWN.is_set():
            raise _StoppedError


class Installer:
    def __init__(
        self,
        archive: Source = ARCHIVE,
        vad: Source = VAD,
        top: str = _TOP,
        unpacked: int = UNPACKED,
        engine: Callable[[Callable[[], None], Path | None], None] | None = None,
    ) -> None:
        self.archive, self.vad = archive, vad
        self._engine = engine  # installs the engine's package; a stand-in in tests
        self._top, self._unpacked = top, unpacked
        self._lock = threading.Lock()
        self._job: _Job | None = None

    @property
    def total(self) -> int:
        return self.archive.size + self.vad.size

    @staticmethod
    def folder() -> Path:
        return common.MODEL_FOLDER.expanduser()

    def status(self) -> Progress:
        job = self._job
        if job and job.state != "idle" and not job.cancelled.is_set():
            return Progress(job.state, job.done, self.total, job.why)
        kept = sum(_size(self._part(s)) for s in (self.archive, self.vad))  # to go on from
        return Progress("idle", min(kept, self.total), self.total)

    def start(self, done: Callable[[], None] = lambda: None) -> None:
        """Set it up on a thread of its own; asked again while it runs, nothing happens."""
        with self._lock:
            old = self._job
            if old and old.thread and old.thread.is_alive():
                if old.cancelled.is_set():
                    raise BusyError("the last set-up is still stopping; try again in a moment")
                return
            job = self._job = _Job()

            def work() -> None:
                try:
                    self.run(job)
                    done()
                    job.state = "idle"
                except _StoppedError:
                    job.state = "idle"
                except Exception as exc:
                    job.why = why(exc)
                    job.state = "failed"
                    log.warning("speech was not set up: %s", job.why)

            job.thread = threading.Thread(target=work, name="ppos-speech-fetch", daemon=True)
            job.thread.start()

    def cancel(self) -> None:
        """Stop, and remove what was fetched."""
        with self._lock:
            job = self._job
        if job:
            job.cancelled.set()
            if job.thread:
                job.thread.join(2)
            if job.thread and job.thread.is_alive():
                return  # it removes them itself
            self._job = None
        with contextlib.suppress(BusyError, OSError), _alone(self.folder()):
            self._drop_fetched()

    def remove(self) -> None:
        """The model and whatever was left of setting it up."""
        with _alone(self.folder()):
            shutil.rmtree(parakeet.model_dir(), ignore_errors=True)
            self._drop_fetched()

    def run(
        self,
        job: _Job | None = None,
        source: Path | None = None,
        told: Callable[[str, int, int], None] = lambda *_: None,
    ) -> None:
        """``source``: for a computer without internet, the archive (with silero_vad.onnx beside
        it) or a folder that holds both; they are checked the same way and left where they are."""
        job = job or _Job()
        with _alone(self.folder()):
            try:
                # the engine first: where there is none for this computer, nothing is fetched
                job.state = "installing"
                told("installing", 0, self.total)
                install = self._engine or engine_package.install
                wheels = source.expanduser() if source else None
                install(job.stopping, wheels if not wheels or wheels.is_dir() else wheels.parent)
                if parakeet.installed():
                    return
                files = None if source is None else self._given(source)
                job.state = "fetching"
                self._room(files is not None)
                if files is None:
                    files = self._fetch(job, told)
                job.state = "checking"
                told("checking", job.done, self.total)
                for path, wanted in zip(files, (self.archive, self.vad), strict=True):
                    if self._sum(job, path) != wanted.sha256:
                        if source is None:
                            path.unlink(missing_ok=True)
                            raise ValidationError(
                                "what was fetched is not the expected file; it was removed"
                            )
                        raise ValidationError(f"{path.name} is not the expected file")
                self._unpack(job, *files)
                shutil.rmtree(self.folder() / FETCH, ignore_errors=True)
            except _StoppedError:
                if job.cancelled.is_set():
                    self._drop_fetched()
                raise
            finally:
                shutil.rmtree(self.folder() / UNPACK, ignore_errors=True)

    # -- the steps --------------------------------------------------------------------
    def _part(self, source: Source) -> Path:
        return self.folder() / FETCH / f"{source.name}.part"

    def _drop_fetched(self) -> None:
        shutil.rmtree(self.folder() / FETCH, ignore_errors=True)
        shutil.rmtree(self.folder() / UNPACK, ignore_errors=True)

    def _given(self, source: Path) -> tuple[Path, Path]:
        source = source.expanduser()
        archive = source / self.archive.name if source.is_dir() else source
        vad = archive.parent / self.vad.name
        for path in (archive, vad):
            if not path.is_file():
                raise ValidationError(f"{path} is not there (fetch it from {_RELEASE}{path.name})")
        return archive, vad

    def _room(self, fetched: bool) -> None:
        need = self._unpacked + _MARGIN
        if not fetched:
            need += self.total - sum(_size(self._part(s)) for s in (self.archive, self.vad))
        free = shutil.disk_usage(self.folder()).free
        if free < need:
            raise ValidationError(
                f"not enough room: {need // 1_000_000} MB are needed in {self.folder()}, "
                f"{free // 1_000_000} MB are free"
            )

    def _fetch(self, job: _Job, told: Callable[[str, int, int], None]) -> tuple[Path, Path]:
        (self.folder() / FETCH).mkdir(exist_ok=True)
        before = 0
        parts = []
        for source in (self.archive, self.vad):
            part = self._part(source)
            self._download(job, source, part, before, told)
            before += source.size
            job.done = before
            parts.append(part)
        return parts[0], parts[1]

    def _download(
        self,
        job: _Job,
        source: Source,
        part: Path,
        before: int,
        told: Callable[[str, int, int], None],
    ) -> None:
        have = _size(part)
        if have > source.size:
            part.unlink()
            have = 0
        job.done = before + have
        if have == source.size:
            return
        job.stopping()
        request = urllib.request.Request(source.url, headers={"User-Agent": "ppos"})  # noqa: S310
        if have:
            request.add_header("Range", f"bytes={have}-")
        try:
            opener = urllib.request.build_opener()  # reads the proxy settings of now
            answer = opener.open(request, timeout=_TIMEOUT_S)
        except urllib.error.HTTPError as exc:
            if exc.code == 416:  # what is kept does not fit any more: from the start next time
                part.unlink(missing_ok=True)
            raise
        with answer:
            goes_on = answer.status == 206 and answer.headers.get("Content-Range", "").startswith(
                f"bytes {have}-"
            )
            if not goes_on:
                have = 0
            with part.open("ab" if goes_on else "wb") as out:
                while chunk := answer.read1(_BLOCK):
                    job.stopping()
                    have += len(chunk)
                    if have > source.size:
                        out.close()
                        part.unlink()
                        raise ValidationError("the server sent something else; it was removed")
                    out.write(chunk)
                    job.done = before + have
                    told("fetching", job.done, self.total)
        if have < source.size:
            raise ConnectionError("cut off")

    def _sum(self, job: _Job, path: Path) -> str:
        digest = hashlib.sha256()
        with path.open("rb") as data:
            while chunk := data.read(_BLOCK):
                job.stopping()
                digest.update(chunk)
        return digest.hexdigest()

    def _unpack(self, job: _Job, archive: Path, vad: Path) -> None:
        into = self.folder() / UNPACK
        shutil.rmtree(into, ignore_errors=True)
        into.mkdir()
        wanted = {f"{self._top}/{name}": name for name in parakeet.MODEL_FILES}
        with tarfile.open(archive, mode="r|bz2") as tar:
            for member in tar:
                job.stopping()
                name = wanted.pop(member.name, None)
                if name is None:
                    continue  # no other name of the archive is ever used
                held = tar.extractfile(member) if member.isreg() else None
                if held is None:
                    raise ValidationError(f"{name} in the archive is not a plain file")
                with (into / name).open("wb") as out:
                    _copy(job, held, out)
                if not wanted:
                    break
        if wanted:
            raise ValidationError("the archive does not hold the whole model")
        with vad.open("rb") as held, (into / self.vad.name).open("wb") as out:
            _copy(job, held, out)
        job.stopping()
        final = parakeet.model_dir()
        shutil.rmtree(final, ignore_errors=True)  # an incomplete one: `installed` said no
        into.rename(final)


def _copy(job: _Job, held: IO[bytes], out: IO[bytes]) -> None:
    while chunk := held.read(_BLOCK):
        job.stopping()
        out.write(chunk)


def _size(path: Path) -> int:
    try:
        return path.stat().st_size
    except OSError:
        return 0


@contextlib.contextmanager
def _alone(folder: Path) -> Iterator[None]:
    """One set-up at a time, also between the app and ``ppos voice``."""
    folder.mkdir(parents=True, exist_ok=True)
    with (folder / LOCK).open("a+b") as held:
        try:
            if sys.platform == "win32":
                import msvcrt

                held.seek(0)
                msvcrt.locking(held.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl

                fcntl.flock(held.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            raise BusyError("the speech model is being set up elsewhere right now") from exc
        yield  # closing the file gives the lock back


def why(exc: Exception) -> str:
    """For the owner: what happened and what to do."""
    again = "try again: it goes on from where it stopped"
    if isinstance(exc, PposError):
        return str(exc)
    if isinstance(exc, urllib.error.HTTPError):
        return f"the server answered {exc.code}; try again later"
    if isinstance(exc, urllib.error.URLError):
        return f"github.com could not be reached ({exc.reason}); {again}"
    if isinstance(exc, (ConnectionError, TimeoutError, http.client.HTTPException)):
        return f"the connection was cut; {again}"
    if isinstance(exc, (tarfile.TarError, EOFError)):
        return "the archive could not be unpacked"
    if isinstance(exc, OSError):
        if exc.errno in (errno.ENOSPC, errno.EDQUOT):
            return "the disk is full"
        return f"it could not be written: {os.strerror(exc.errno) if exc.errno else exc}"
    return "it failed unexpectedly"
