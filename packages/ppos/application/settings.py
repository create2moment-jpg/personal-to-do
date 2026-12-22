"""Workspace settings use cases (cached; settings change rarely)."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any
from zoneinfo import ZoneInfo

from ppos.application.ports import UnitOfWorkFactory
from ppos.domain.settings import DEFAULT_TIMEZONE, WorkspaceSettings

# Marker kept next to the settings once a time zone was chosen or detected.
_TZ_MARKER = "timezone_confirmed"


class SettingsService:
    def __init__(self, uow_factory: UnitOfWorkFactory) -> None:
        self._uow = uow_factory
        self._cache: WorkspaceSettings | None = None
        self._confirmed = False

    def get(self) -> WorkspaceSettings:
        if self._cache is None:
            with self._uow.read() as uow:
                stored = uow.settings.all()
            self._confirmed = bool(stored.pop(_TZ_MARKER, False))
            self._cache = WorkspaceSettings().merged(stored) if stored else WorkspaceSettings()
        return self._cache

    def reload(self) -> None:
        """Forget the cached settings (after the data was replaced by a restore)."""
        self._cache = None
        self.get()

    def update(self, changes: Mapping[str, Any]) -> WorkspaceSettings:
        updated = self.get().merged(dict(changes))  # validates
        with self._uow() as uow:
            uow.settings.set_many(updated.to_dict())
            if "timezone" in changes:
                uow.settings.set_many({_TZ_MARKER: True})
            # the layouts document is large and not a decision worth auditing in full
            logged = {k: ("(layouts)" if k == "layouts" else v) for k, v in changes.items()}
            uow.audit.record("settings", "workspace", "update", details=logged)
            uow.commit()
        self._cache = updated
        if "timezone" in changes:
            self._confirmed = True
        return updated

    def timezone_confirmed(self) -> bool:
        """True once someone picked a zone (or one was detected); a stored non-default zone
        also counts, as it can only have been chosen."""
        settings = self.get()
        return self._confirmed or settings.timezone != DEFAULT_TIMEZONE

    def detect_timezone(self, zone: str) -> WorkspaceSettings:
        """First run: adopt the device's zone, unless a zone was already chosen."""
        if self.timezone_confirmed():
            return self.get()
        return self.update({"timezone": zone})

    def tz(self) -> ZoneInfo:
        return self.get().tz
