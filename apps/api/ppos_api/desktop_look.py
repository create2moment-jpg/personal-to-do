"""Twice a minute: is there something to point at on the desktop while no page can (B-205)?"""

from __future__ import annotations

import logging
import threading

from ppos.application.desktop_reminders import DesktopReminders
from ppos.infrastructure import piped
from ppos_api.maintenance import Maintenance

log = logging.getLogger("ppos.reminders")

PAUSE_S = 30.0


def step(reminders: DesktopReminders, maintenance: Maintenance) -> int:
    if piped.SHUTTING_DOWN.is_set() or not reminders.is_due():
        return 0
    with maintenance.reading():  # a restore waits, and is waited for
        return reminders.step()


def start(
    reminders: DesktopReminders, maintenance: Maintenance, stop: threading.Event | None = None
) -> threading.Thread:
    stop = stop or threading.Event()

    def run() -> None:
        failed = False
        while not stop.wait(PAUSE_S):
            try:
                step(reminders, maintenance)
                failed = False
            except Exception:
                if not failed:  # once, not twice a minute
                    log.warning("reminders are looked for at a later try", exc_info=True)
                failed = True

    thread = threading.Thread(target=run, name="ppos-reminders", daemon=True)
    thread.start()
    return thread
