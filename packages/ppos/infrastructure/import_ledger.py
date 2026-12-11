"""What `ppos import` already brought in: ``source + section + ref`` -> the id it created.

One small JSON file in the data folder (``import/ledger.json``, owner-only). It is what makes a
second run of the same (or an overlapping) file skip what is already there.
"""

from __future__ import annotations

import json
import os
from pathlib import Path

from ppos.infrastructure.config import Settings
from ppos.shared.errors import PposError


def ledger_path(settings: Settings) -> Path:
    return settings.local_data_dir / "import" / "ledger.json"


class ImportLedger:
    def __init__(self, path: Path) -> None:
        self._path = path
        self._entries: dict[str, dict[str, dict[str, str]]] = {}
        if path.exists():
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
                self._entries = data["entries"]
            except (OSError, ValueError, KeyError, TypeError) as exc:
                raise PposError(
                    f"the import ledger {path} cannot be read ({exc}); fix or move it away"
                ) from exc

    def get(self, source: str, section: str, ref: str) -> str | None:
        return self._entries.get(source, {}).get(section, {}).get(ref)

    def put(self, source: str, section: str, ref: str, item_id: str) -> None:
        self._entries.setdefault(source, {}).setdefault(section, {})[ref] = item_id

    def save(self) -> None:
        folder = self._path.parent
        folder.mkdir(parents=True, exist_ok=True)
        tmp = self._path.with_suffix(".tmp")
        payload = json.dumps({"version": 1, "entries": self._entries}, indent=1, sort_keys=True)
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(payload)
        tmp.replace(self._path)
        if os.name == "posix":
            self._path.chmod(0o600)
            folder.chmod(0o700)
