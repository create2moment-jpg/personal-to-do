"""Speech into words with whisper.cpp, when you have put it on this computer (B-141).

The program and its model are yours: the app neither bundles nor fetches them. The sound goes to
the program on standard input and is never written to a file; nothing of it, and none of the words,
is logged.
"""

from __future__ import annotations

import shutil
from collections.abc import Callable, Sequence
from pathlib import Path

from ppos.infrastructure.config import Settings
from ppos.infrastructure.piped import StoppedError, TooMuchOutputError, run_piped
from ppos.infrastructure.speech import common
from ppos.shared.errors import ReadingStoppedError, ValidationError

TIMEOUT_S = 180.0  # longer for a voice note: three times the sound
PROGRAMS = ("whisper-cli", "whisper-cpp")
_PREFERRED = ("ggml-small", "ggml-base", "ggml-medium", "ggml-tiny", "ggml-large")


def find_program(wanted: str = "") -> str | None:
    for name in (wanted,) if wanted else PROGRAMS:
        if found := shutil.which(str(Path(name).expanduser())):
            return found
    return None


def find_model(wanted: Path | None = None) -> Path | None:
    if wanted is not None:
        path = wanted.expanduser()
        return path if path.is_file() else None
    found = sorted(common.MODEL_FOLDER.expanduser().glob("ggml-*.bin"))
    for start in _PREFERRED:
        for path in found:
            if path.name.startswith(start):
                return path
    return found[0] if found else None


def transcribe(
    program: str, model: Path, wav: bytes, language: str, stop: Callable[[], bool] = lambda: False
) -> str:
    threads = common.threads()
    timeout = max(TIMEOUT_S, 3 * (len(wav) - 44) / (2 * common.RATE))
    args = [program, "-m", str(model), "-f", "-", "-l", language, "-t", str(threads), "-nt", "-np"]
    try:
        code, out, err = run_piped(args, wav, timeout=timeout, stop=stop)
    except StoppedError as exc:
        raise ReadingStoppedError("stopped: nothing was kept") from exc
    except TimeoutError as exc:
        raise ValidationError("the speech program took too long and was stopped") from exc
    except TooMuchOutputError as exc:
        raise ValidationError("the speech program wrote far too much and was stopped") from exc
    except OSError as exc:
        raise ValidationError(f"the speech program could not be run: {exc.strerror}") from exc
    # whisper-cli ends with 0 also when it could not read the sound. Its own words are not shown:
    # only what kind of failure it was.
    if code != 0 or (not out.strip() and "error:" in err):
        raise ValidationError(f"the speech program failed: {_why(err, code)}")
    return common.clean(out)


def _why(err: str, code: int) -> str:
    low = err.lower()
    if "failed to initialize" in low or "failed to load" in low:
        return "the model could not be loaded"
    if "failed to read" in low or "failed to open" in low:
        return "it could not read the sound"
    if "unknown argument" in low:
        return "it does not know an option the app uses (is it whisper-cli of whisper.cpp?)"
    return f"it ended with {code}"


class WhisperEngine:
    """The port ``SpeechEngine`` over whisper.cpp. Its words come all at once, at the end."""

    name = "whisper"

    def __init__(self, config: Settings) -> None:
        self._config = config

    def program(self) -> str:
        return find_program(self._config.speech_program) or ""

    def model(self) -> str:
        return str(find_model(self._config.speech_model) or "")

    def ready(self) -> bool:
        return bool(self.program() and self.model())

    def named(self) -> bool:
        """Was it named in the settings file? Then it is the owner's choice."""
        return bool(self._config.speech_program or self._config.speech_model)

    def transcribe(
        self,
        wav: bytes,
        language: str,
        stop: Callable[[], bool],
        on_part: Callable[[str, bool], None],
        words: Sequence[str] = (),  # not passed on: whisper.cpp runs as it always did
    ) -> str:
        program, model = self.program(), self.model()
        if not program or not model:
            raise ValidationError("the speech program or its model is not there (Settings → Notes)")
        heard = transcribe(program, Path(model), wav, language, stop)
        if heard:
            on_part(heard, False)
        return heard

    def close(self) -> None:
        """Nothing stays running between two recordings."""
