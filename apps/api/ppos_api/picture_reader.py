"""Reads pictures in the background (B-129): one at a time, only while nothing is being saved."""

from __future__ import annotations

import logging
import threading

from ppos.application.picture_text import PictureTextService
from ppos_api.maintenance import Maintenance

log = logging.getLogger("ppos.picture_text")

PAUSE_S = 5.0  # between two looks
NEXT_S = 1.0  # between two pictures, while some are waiting
QUIET_S = 3.0  # this long after the last save


def start(
    service: PictureTextService, maintenance: Maintenance, stop: threading.Event | None = None
) -> threading.Thread:
    stop = stop or threading.Event()
    service.should_stop = lambda: maintenance.restoring  # a restore does not wait for a reading

    try:
        service.step()  # before any request: switched off and nothing kept, it then rests
    except Exception:
        log.warning("pictures are read at a later try", exc_info=True)

    def run() -> None:
        read: list[bool] = [False]
        while not stop.wait(NEXT_S if read[0] else PAUSE_S):
            read[0] = False
            if maintenance.quiet_for() < QUIET_S:
                continue
            try:
                maintenance.write_later(lambda: read.__setitem__(0, service.step()))
            except Exception:
                log.warning("pictures are read at a later try", exc_info=True)

    thread = threading.Thread(target=run, name="ppos-picture-text", daemon=True)
    thread.start()
    return thread
