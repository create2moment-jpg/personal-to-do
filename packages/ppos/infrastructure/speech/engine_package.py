"""Installing sherpa-onnx into the app's own environment, only when the owner sets up voice.

It is no dependency of the app: where there is no ready-made package (musl, odd machines) an
installation or an update must still succeed. ``requirements-voice.lock`` pins it with hashes;
pip is told never to compile anything and never to touch another package.
"""

from __future__ import annotations

import csv
import importlib
import importlib.metadata
import importlib.util
import os
import re
import shutil
import subprocess
import sys
import sysconfig
import tempfile
import time
from collections.abc import Callable
from pathlib import Path

from ppos.infrastructure import piped
from ppos.infrastructure.config import REPO_ROOT
from ppos.shared.errors import ValidationError

REQUIREMENTS = REPO_ROOT / "requirements-voice.lock"
TIMEOUT_S = 900.0
_NOT_FOR_PIP = re.compile(r"^PPOS_|KEY|TOKEN|SECRET|PASSWORD|PASSPHRASE", re.IGNORECASE)
# what the two packages put into site-packages, by exact name; "~": pip's name while it replaces one
_OURS = (
    "sherpa_onnx",
    "sherpa_onnx.libs",
    "sherpa_onnx-*.dist-info",
    "sherpa_onnx_core.libs",
    "sherpa_onnx_core-*.dist-info",
    "~herpa_onnx",
    "~herpa_onnx-*",
    "~herpa_onnx_core-*",
)
NO_PACKAGE = (
    "there is no ready-made package of the speech engine for this computer; "
    "whisper.cpp works here (docs/speaking.md)"
)


def _whole(name: str, version: str) -> bool:
    """Every file pip wrote for this package is there: a set-up broken off leaves some out."""
    try:
        dist = importlib.metadata.distribution(name)
        # RECORD read by hand: ``dist.files`` leaves out what is missing. pip writes it last.
        files = [row[0] for row in csv.reader((dist.read_text("RECORD") or "").splitlines()) if row]
        return (
            dist.metadata.get_all("Version") == [version]
            and bool(files)
            and all(
                Path(str(dist.locate_file(f))).exists()
                for f in files
                if not f.endswith(".pyc") and not f.startswith("..")
            )
        )
    # ValueError: bytes that are no text. A damaged list means "not whole", so: install again.
    except (ImportError, KeyError, OSError, AttributeError, ValueError, csv.Error):
        return False


def present() -> bool:
    """Is the pinned sherpa-onnx installed, all of it? Not imported here: that happens in the
    speech child only."""
    spec = importlib.util.find_spec("sherpa_onnx")
    if not spec or not (spec.origin or "").endswith("__init__.py"):  # a bare folder imports too
        return False
    try:
        pinned = re.findall(r"^(sherpa\S*?)==([^\s;\\]+)", REQUIREMENTS.read_text("utf-8"), re.M)
    except OSError:
        return False
    return bool(pinned) and all(_whole(name, version) for name, version in pinned)


def _clear() -> None:
    """Both packages off the app's environment, whatever half of them is there. By hand: pip
    cannot remove what it has not finished writing, and calls a half package installed."""
    for site in {sysconfig.get_path("purelib"), sysconfig.get_path("platlib")}:
        for pattern in _OURS:
            for path in Path(site).glob(pattern):
                shutil.rmtree(path, ignore_errors=True)
    importlib.invalidate_caches()


def can_install() -> bool:
    return present() or (REQUIREMENTS.is_file() and importlib.util.find_spec("pip") is not None)


def _pip(args: list[str], stopping: Callable[[], None]) -> tuple[int, str]:
    env = {k: v for k, v in os.environ.items() if not _NOT_FOR_PIP.search(k)}
    with tempfile.TemporaryFile() as said:
        proc = subprocess.Popen(  # noqa: S603 - fixed argument list
            [sys.executable, "-m", "pip", *args, "--disable-pip-version-check", "--no-input"],
            stdin=subprocess.DEVNULL,
            stdout=said,
            stderr=subprocess.STDOUT,
            env=env,
            start_new_session=os.name == "posix",
        )
        piped.watch(proc)
        try:
            end = time.monotonic() + TIMEOUT_S
            while proc.poll() is None:
                stopping()  # raises when it was cancelled
                if time.monotonic() > end:
                    raise ValidationError("installing the speech engine took too long")
                time.sleep(0.1)
        finally:
            piped.kill(proc)
            proc.wait()
            piped.forget(proc)
        said.seek(0)
        return proc.returncode, said.read().decode("utf-8", "replace")


def _loads() -> bool:
    try:
        return (
            subprocess.run(
                [sys.executable, "-c", "from sherpa_onnx import OfflineRecognizer"],
                capture_output=True,
                timeout=120,
                check=False,
            ).returncode
            == 0
        )
    except (OSError, subprocess.TimeoutExpired):
        return False


def install(stopping: Callable[[], None], wheels: Path | None = None) -> None:
    """Nothing when it is there and loads; a broken or older one is installed again. ``wheels``: a
    folder with the two packages, for no internet."""
    if present() and _loads():
        return
    if not can_install():
        raise ValidationError("this installation cannot add packages (no pip); docs/speaking.md")
    args = ["install", "--require-hashes", "--only-binary", ":all:", "--no-deps"]
    if wheels and any(wheels.glob("sherpa_onnx*.whl")):
        args += ["--no-index", "--find-links", str(wheels)]
    _clear()
    try:
        _install([*args, "-r", str(REQUIREMENTS)], stopping)
    except BaseException:  # cancelled, the app ending or failed: nothing half stays
        _clear()
        raise


def _install(args: list[str], stopping: Callable[[], None]) -> None:
    code, out = _pip(args, stopping)
    importlib.invalidate_caches()
    if code != 0:
        if re.search(r"Retrying|ConnectionError|ProxyError|NewConnectionError|SSLError", out):
            raise ValidationError(
                "the speech engine could not be fetched from PyPI (no connection); try again"
            )
        if "No matching distribution" in out or "from versions: none" in out:
            raise ValidationError(NO_PACKAGE)
        errors = [line for line in out.splitlines() if line.startswith("ERROR:")]
        why = errors[-1][7:200] if errors else f"pip ended with {code}"
        raise ValidationError(f"the speech engine could not be installed: {why}")
    if not _loads():  # a package that does not start here is of no use
        raise ValidationError(NO_PACKAGE)
