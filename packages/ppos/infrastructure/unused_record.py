"""Since when nothing has used a stored file (B-093): names (hashes only) and times, in one small
file of the data folder, so that it survives a restart. Only the look for unused files writes it;
losing it only means that nothing is offered for another day. A restore never brings one back:
other data may point to other files."""

from __future__ import annotations

import json
import math
import os
import re
from pathlib import Path

from ppos.domain.pictures import Seen

RECORD = "config/unused-since.json"  # in the data folder

# folder/name, or folder/locked/hidden-name for a file that is only there encrypted
_ENTRY = re.compile(r"(note-files|boards)/([0-9a-f]{64}\.[a-z0-9]{1,10}|locked/[0-9a-f]{64})")


class UnusedRecord:
    def __init__(self, data_dir: Path) -> None:
        self._path = data_dir / RECORD

    def read(self) -> tuple[float, dict[str, Seen]]:
        """(when the last look was, since when each file is unused); all empty when there is no
        record or it cannot be trusted."""
        try:
            data = json.loads(self._path.read_bytes())
            seen = {
                str(k): Seen(float(a), str(b), float(c)) for k, (a, b, c) in data["seen"].items()
            }
            if data["version"] != 1 or not all(
                _ENTRY.fullmatch(k) and math.isfinite(v.since) and math.isfinite(v.mono)
                for k, v in seen.items()
            ):
                return 0.0, {}
            return float(data["looked"]), seen
        except (OSError, ValueError, KeyError, TypeError, AttributeError, RecursionError):
            return 0.0, {}

    def write(self, looked: float, seen: dict[str, Seen]) -> None:
        self._path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        tmp = self._path.with_name(self._path.name + ".part")
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump({"version": 1, "looked": looked, "seen": seen}, f)
            f.flush()
            os.fsync(f.fileno())
        tmp.replace(self._path)  # whole, or the one before
