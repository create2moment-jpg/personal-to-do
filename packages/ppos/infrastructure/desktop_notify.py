"""Notifications of the Linux desktop, through its own ``notify-send``."""

from __future__ import annotations

import html
import os
import shutil
import subprocess
import sys
from pathlib import Path


class NotifySend:
    def __init__(self, icon: Path | None = None) -> None:
        self._icon = icon

    def problem(self) -> str:
        if not sys.platform.startswith("linux"):
            return "Notifications with the page closed work on Linux only."
        if shutil.which("notify-send") is None:
            return "notify-send is missing. On Ubuntu: sudo apt install libnotify-bin"
        bus = os.environ.get("DBUS_SESSION_BUS_ADDRESS")
        if not bus and not Path(f"/run/user/{os.getuid()}/bus").exists():
            return "There is no desktop session here, so nothing can be shown."
        return ""

    def show(self, title: str, text: str) -> bool:
        cmd = ["notify-send", "--app-name=Personal OS"]
        if self._icon is not None and self._icon.is_file():
            cmd.append(f"--icon={self._icon}")
        # the text may hold markup for the desktop: what is ours is plain
        cmd += ["--", title, html.escape(text, quote=False)]
        try:
            done = subprocess.run(  # noqa: S603 - our own words, no shell
                cmd, stdin=subprocess.DEVNULL, capture_output=True, timeout=5, check=False
            )
        except (OSError, subprocess.SubprocessError):
            return False
        return done.returncode == 0
