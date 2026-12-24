"""Installing sherpa-onnx into the app's own environment, only when the owner sets up voice.

It is no dependency of the app: where there is no ready-made package (musl, odd machines) an
installation or an update must still succeed. ``requirements-voice.lock`` pins it with hashes;
pip is told never to compile anything and never to touch another package.
"""

from __future__ import annotations

import contextlib
import importlib
import importlib.util
import os
import re
import subprocess
import sys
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
NO_PACKAGE = (
    "there is no ready-made package of the speech engine for this computer; "
    "whisper.cpp works here (docs/speaking.md)"
)


def present() -> bool:
    """Is sherpa-onnx installed? Not imported here: that happens in the speech child only."""
    return importlib.util.find_spec("sherpa_onnx") is not None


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
                [sys.executable, "-c", "import sherpa_onnx"],
                capture_output=True,
                timeout=120,
                check=False,
            ).returncode
            == 0
        )
    except (OSError, subprocess.TimeoutExpired):
        return False


def install(stopping: Callable[[], None], wheels: Path | None = None) -> None:
    """Nothing when it is there. ``wheels``: a folder with the two packages, for no internet."""
    if present():
        return
    if not can_install():
        raise ValidationError("this installation cannot add packages (no pip); docs/speaking.md")
    args = ["install", "--require-hashes", "--only-binary", ":all:", "--no-deps"]
    if wheels and any(wheels.glob("sherpa_onnx*.whl")):
        args += ["--no-index", "--find-links", str(wheels)]
    code, out = _pip([*args, "-r", str(REQUIREMENTS)], stopping)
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
        with contextlib.suppress(OSError, ValidationError):
            _pip(["uninstall", "-y", "sherpa-onnx", "sherpa-onnx-core"], lambda: None)
        importlib.invalidate_caches()
        raise ValidationError(NO_PACKAGE)
