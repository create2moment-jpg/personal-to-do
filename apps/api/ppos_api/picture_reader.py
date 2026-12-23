"""Reads pictures in the background (B-129): one at a time, only while nothing is being saved."""

from __future__ import annotations

import logging
import threading

from ppos.application.picture_text import PictureTextService
from ppos_api.maintenance import Maintenance

log = logging.getLogger("ppos.picture_text")

PAUSE_S = 5.0  # between two looks
QUIET_S = 3.0  # this long after the last save


def start(
    service: PictureTextService, maintenance: Maintenance, stop: threading.Event | None = None
) -> threading.Thread:
    stop = stop or threading.Event()

    def run() -> None:
        while not stop.wait(PAUSE_S):
            if maintenance.quiet_for() < QUIET_S:
                continue
            try:
                maintenance.write_later(lambda: void(service.step()))
            except Exception:
                log.warning("pictures are read at a later try", exc_info=True)

    thread = threading.Thread(target=run, name="ppos-picture-text", daemon=True)
    thread.start()
    return thread


def void(_: object) -> None:
    return None
