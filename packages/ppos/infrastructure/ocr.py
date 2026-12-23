"""OCR for scanned PDFs with Tesseract, when it is installed on this machine.

Optional: nothing is bundled and nothing leaves the machine. Pages are
rendered with ``pdftoppm`` (Poppler) and read with ``tesseract``; both are
called with argument lists (no shell), with a time limit per page. The pages lie
in a private folder under the data folder's cache while they are read; a picture
is handed to Tesseract on standard input and never written anywhere.
"""

from __future__ import annotations

import io
import os
import re
import shutil
import stat
import subprocess
import tempfile
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path

from PIL import Image

from ppos.domain.documents import ExtractedPage
from ppos.shared.errors import ReadingStoppedError, ValidationError

DPI = 300
PAGE_TIMEOUT_S = 120
MAX_OCR_PAGES = 300
MAX_PICTURE_PIXELS = 16_000_000  # a larger picture is scaled down before it is read
MAX_PICTURE_MEMORY = 2 * 1024**3
LEFTOVER_AGE_S = 3600.0  # an old temporary folder this young may still be in use
_OLD_FILES = re.compile(r"^(in\.pdf|picture|p-\d+\.png)$")  # all that was ever written there
_LANG = re.compile(r"^[a-z_]{3,8}(\+[a-z_]{3,8})*$")


def ocr_tools() -> tuple[str, str] | None:
    """Paths to (pdftoppm, tesseract), or None when either is missing."""
    pdftoppm, tesseract = shutil.which("pdftoppm"), shutil.which("tesseract")
    return (pdftoppm, tesseract) if pdftoppm and tesseract else None


def ocr_version() -> str:
    tools = ocr_tools()
    if tools is None:
        return ""
    try:
        out = subprocess.run(  # noqa: S603 - fixed argument list
            [tools[1], "--version"], capture_output=True, text=True, timeout=10, check=False
        )
    except (OSError, subprocess.TimeoutExpired):
        return "tesseract"
    first = (out.stdout or out.stderr).splitlines()[:1]
    return first[0].strip().replace(" ", "-") if first else "tesseract"


def ocr_pdf(data: bytes, work: Path, lang: str = "eng") -> list[ExtractedPage]:
    """Text of every page of a scanned PDF, page numbers kept. ``work``: the data folder's cache
    folder for the pages."""
    tools = ocr_tools()
    if tools is None:
        raise ValidationError("OCR needs Tesseract and Poppler (pdftoppm) on this machine")
    if not _LANG.match(lang):
        raise ValidationError(f"invalid OCR language {lang!r} (e.g. eng or eng+deu)")
    pdftoppm, tesseract = tools
    sweep_leftovers(work)
    with (
        _locked(work, exclusive=False),
        tempfile.TemporaryDirectory(prefix="job-", dir=work) as tmp,
    ):
        src = Path(tmp) / "in.pdf"
        src.write_bytes(data)
        _run(
            [pdftoppm, "-r", str(DPI), "-gray", "-png", "-l", str(MAX_OCR_PAGES), str(src),
             str(Path(tmp) / "p")],
            PAGE_TIMEOUT_S * 4,
        )  # fmt: skip
        images = sorted(Path(tmp).glob("p-*.png"), key=lambda p: int(p.stem.rsplit("-", 1)[1]))
        if not images:
            raise ValidationError("could not render the PDF pages for OCR")
        pages = []
        for i, img in enumerate(images, start=1):
            text = _run([tesseract, str(img), "stdout", "-l", lang, "--psm", "3"], PAGE_TIMEOUT_S)
            pages.append(ExtractedPage(i, text.replace("\r", "").replace("\f", "").strip()))
        return pages


def _env() -> dict[str, str]:
    """One thread per page unless the owner chose a number. Tesseract's threads mostly wait for each
    other: on a busy computer they took 13 times the processor time for the same text."""
    return {"OMP_THREAD_LIMIT": "1", **os.environ}


def _run(args: list[str], timeout: int) -> str:
    try:
        out = subprocess.run(  # noqa: S603 - fixed argument list, no shell
            args, capture_output=True, text=True, timeout=timeout, check=False, env=_env()
        )
    except subprocess.TimeoutExpired as exc:
        raise ValidationError("OCR took too long and was stopped") from exc
    except OSError as exc:
        raise ValidationError(f"could not run {Path(args[0]).name}: {exc}") from exc
    if out.returncode != 0:
        detail = (out.stderr or "").strip().splitlines()[-1:] or ["unknown error"]
        raise ValidationError(f"{Path(args[0]).name} failed: {detail[0][:200]}")
    return out.stdout


def ocr_image(data: bytes, lang: str = "eng", stop: Callable[[], bool] = lambda: False) -> str:
    """The words of one picture, read by Tesseract at low priority; nothing is written or
    downloaded. ``stop`` is asked while it reads."""
    tesseract = shutil.which("tesseract")
    if tesseract is None:
        raise ValidationError("reading pictures needs Tesseract on this computer")
    if not _LANG.match(lang):
        raise ValidationError(f"invalid OCR language {lang!r} (e.g. eng or eng+deu)")
    args = [tesseract, "stdin", "stdout", "-l", lang, "--psm", "3"]
    if nice := shutil.which("nice"):
        args = [nice, "-n", "10", *args]
    if prlimit := shutil.which("prlimit"):
        args = [prlimit, f"--as={MAX_PICTURE_MEMORY}", "--", *args]
    return _pipe(args, _not_too_large(data), stop)


def _not_too_large(data: bytes) -> bytes:
    try:
        with Image.open(io.BytesIO(data)) as img:
            pixels = img.width * img.height
            if pixels <= MAX_PICTURE_PIXELS:
                return data
            scale = (MAX_PICTURE_PIXELS / pixels) ** 0.5
            small = img.convert("L").resize(
                (max(1, int(img.width * scale)), max(1, int(img.height * scale)))
            )
        out = io.BytesIO()
        small.save(out, "PNG")
        return out.getvalue()
    except (OSError, ValueError, MemoryError, Image.DecompressionBombError) as exc:
        raise ValidationError("this picture cannot be opened for reading") from exc


def _pipe(args: list[str], data: bytes, stop: Callable[[], bool]) -> str:
    deadline = time.monotonic() + PAGE_TIMEOUT_S
    try:
        proc = subprocess.Popen(  # noqa: S603 - fixed argument list, no shell
            args,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env=_env(),
        )
    except OSError as exc:
        raise ValidationError(f"could not run tesseract: {exc}") from exc
    first: bytes | None = data
    with proc:
        try:
            while True:
                if stop():
                    raise ReadingStoppedError("the reading was stopped; try again in a moment")
                if time.monotonic() > deadline:
                    raise ValidationError("OCR took too long and was stopped")
                try:
                    out, err = proc.communicate(first, timeout=0.2)
                    break
                except subprocess.TimeoutExpired:
                    first = None  # the rest of the picture is still being handed over
        finally:
            proc.kill()  # nothing to do when it has ended
    if proc.returncode != 0:
        detail = err.decode("utf-8", "replace").strip().splitlines()[-1:] or ["unknown error"]
        raise ValidationError(f"tesseract failed: {detail[0][:200]}")
    return out.decode("utf-8", "replace")


@contextmanager
def _locked(work: Path, exclusive: bool) -> Iterator[bool | None]:
    """Readings hold the work folder shared, the clean-up alone: True when held, False when
    someone else has it, None where folders cannot be locked. A killed process lets go."""
    work.mkdir(parents=True, exist_ok=True)
    work.chmod(0o700)
    fd = None
    held: bool | None = True
    try:
        try:
            import fcntl

            fd = os.open(work, os.O_RDONLY)
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB if exclusive else fcntl.LOCK_SH)
        except BlockingIOError:
            held = False
        except (ImportError, OSError):
            held = None
        yield held
    finally:
        if fd is not None:
            os.close(fd)


def sweep_leftovers(work: Path) -> None:
    """Removes what a killed app left of a reading: the folders in ``work`` when nothing is being
    read, and the ``ppos-ocr-*`` folders earlier versions made in the system's temporary folder."""
    now = time.time()
    with _locked(work, exclusive=True) as alone:
        if alone is not False:
            for job in work.glob("job-*"):
                if alone or now - job.lstat().st_mtime > 24 * LEFTOVER_AGE_S:
                    shutil.rmtree(job, ignore_errors=True)
    for old in Path(tempfile.gettempdir()).glob("ppos-ocr-*"):
        try:
            _remove_old(old, now)
        except OSError:
            continue  # gone meanwhile, or not ours to remove


def _remove_old(folder: Path, now: float) -> None:
    """Only a real folder of this user's, holding nothing but plain files named as we named them,
    all untouched for an hour."""
    me = os.getuid() if hasattr(os, "getuid") else None
    found = folder.lstat()
    if not stat.S_ISDIR(found.st_mode) or (me is not None and found.st_uid != me):
        return
    files = list(folder.iterdir())
    states = [f.lstat() for f in files]
    if not all(
        _OLD_FILES.match(f.name) and stat.S_ISREG(s.st_mode) and (me is None or s.st_uid == me)
        for f, s in zip(files, states, strict=True)
    ):
        return
    if now - max(s.st_mtime for s in [found, *states]) < LEFTOVER_AGE_S:
        return
    for f in files:
        f.unlink()
    folder.rmdir()
