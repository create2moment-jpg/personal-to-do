"""Once a day, while nothing is being saved, the app looks by itself for pictures and files that
nothing uses (B-093), after the daily backup, so that "Free up space" has something to offer. It
removes nothing, and takes no write lock."""

from __future__ import annotations

import logging
import threading

from ppos.application.free_space import FreeSpace
from ppos.infrastructure.backup import AutoBackup
from ppos_api.maintenance import Maintenance

log = logging.getLogger("ppos.storage")

PAUSE_S = 300.0  # between two questions whether one is due
QUIET_S = 60.0  # this long after the last save


def step(service: FreeSpace, maintenance: Maintenance, backup: AutoBackup) -> bool:
    """Look, when nothing is being written and one is due; whether it looked."""
    if maintenance.quiet_for() < QUIET_S:
        return False
    with maintenance.reading():  # a restore waits, and is waited for
        backup.run_if_due()  # never raises
        return service.look_if_due()


def start(
    service: FreeSpace,
    maintenance: Maintenance,
    backup: AutoBackup,
    stop: threading.Event | None = None,
) -> threading.Thread:
    stop = stop or threading.Event()

    def run() -> None:
        while not stop.wait(PAUSE_S):
            try:
                step(service, maintenance, backup)
            except Exception:
                log.warning("unused files are looked for at a later try", exc_info=True)

    thread = threading.Thread(target=run, name="ppos-unused-look", daemon=True)
    thread.start()
    return thread
