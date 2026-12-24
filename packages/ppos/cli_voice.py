"""``ppos voice``: the speech model of "speaking instead of typing" (B-178)."""

from __future__ import annotations

import argparse
import sys
from collections.abc import Callable
from pathlib import Path

from ppos.infrastructure.speech import engine_present, installed, parakeet
from ppos.infrastructure.speech.engine_package import can_install
from ppos.infrastructure.speech.fetch import Installer, why
from ppos.shared.errors import ValidationError


def _progress() -> Callable[[str, int, int], None]:
    """One line that changes on a terminal, else a line at every tenth."""
    last = [""]

    def told(state: str, done: int, total: int) -> None:
        live = sys.stderr.isatty()
        if state == "installing":
            now = "installing the speech engine"
        elif state == "checking":
            now = "checking and unpacking (about a minute)"
        elif live:
            now = f"fetching {done // 1_000_000} of {total // 1_000_000} MB"
        else:
            now = f"fetching {done * 10 // total * 10} %"
        if now != last[0]:
            last[0] = now
            print(f"{now:<40}", end="\r" if live else "\n", file=sys.stderr, flush=True)

    return told


def cmd_voice(args: argparse.Namespace) -> int:
    installer = Installer()
    if args.source and args.action != "install":
        raise ValidationError("--from goes with install")
    if args.action == "status":
        engine = "installed" if engine_present() else "not installed (ppos voice install)"
        model = str(parakeet.model_dir()) if installed() else "not set up (ppos voice install)"
        print(f"engine (sherpa-onnx): {engine}\nmodel: {model}")
        return 0
    if args.action == "remove":
        installer.remove()
        print("the speech model was removed")
        return 0
    if installed() and engine_present():
        print(f"already set up: {parakeet.model_dir()}")
        return 0
    if not can_install():
        raise ValidationError("this installation cannot add the engine (docs/speaking.md)")
    if not args.source and not installed():
        print(f"fetching about {installer.total // 1_000_000} MB from github.com, once")
    try:
        installer.run(source=Path(args.source) if args.source else None, told=_progress())
    except KeyboardInterrupt:
        print("\nstopped; run it again to go on from where it stopped", file=sys.stderr)
        return 130
    except Exception as exc:
        raise ValidationError(why(exc)) from exc
    print(f"\nset up: {parakeet.model_dir()}")
    print("switch it on in Settings → Notes → Speaking")
    return 0
