"""Workspace settings use cases (cached; settings change rarely)."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any
from zoneinfo import ZoneInfo

from ppos.application.ports import UnitOfWorkFactory
from ppos.domain.settings import DEFAULT_TIMEZONE, WorkspaceSettings
from ppos.shared.errors import ConflictError

# Marker kept next to the settings once a time zone was chosen or detected.
_TZ_MARKER = "timezone_confirmed"


class SettingsService:
    def __init__(self, uow_factory: UnitOfWorkFactory) -> None:
        self._uow = uow_factory
        self._cache: WorkspaceSettings | None = None
        self._confirmed = False
        self._changes = 0

    def get(self) -> WorkspaceSettings:
        cached = self._cache
        if cached is not None:
            return cached
        seen = self._changes
        with self._uow.read() as uow:
            stored = uow.settings.all()
        confirmed = bool(stored.pop(_TZ_MARKER, False))
        fresh = WorkspaceSettings().merged(stored) if stored else WorkspaceSettings()
        if self._changes == seen:  # else a save finished meanwhile and is newer than what was read
            self._confirmed = confirmed
            self._cache = fresh
        return fresh

    def reload(self) -> None:
        """Forget the cached settings (after the data was replaced by a restore)."""
        self._changes += 1  # a read that began before the restore must not fill the cache
        self._cache = None
        self.get()

    def update(
        self,
        changes: Mapping[str, Any],
        expected_layouts_rev: str | None = None,
        shortcut_changes: Mapping[str, str | None] | None = None,
    ) -> WorkspaceSettings:
        """Change some settings. ``expected_layouts_rev`` is the ``layouts_rev`` the caller's copy
        is based on: if the stored layouts are another version by now, nothing is changed."""
        with self._uow() as uow:
            # what is stored now, read under the write lock: a change made meanwhile is kept
            stored = uow.settings.all()
            self._confirmed = bool(stored.pop(_TZ_MARKER, False))
            current = WorkspaceSettings().merged(stored)
            if expected_layouts_rev is not None and expected_layouts_rev != current.layouts_rev:
                # the copy kept here may be the old one (another process saved): read it again,
                # or the caller would be given the same outdated revision for ever
                self._changes += 1
                self._cache = None
                raise ConflictError("The layouts were changed somewhere else in the meantime.")
            changes = dict(changes)
            if shortcut_changes:
                # laid over what is stored now, so two windows do not undo each other's keys
                keys: dict[str, str | None] = dict(changes.get("shortcuts", current.shortcuts))
                keys.update(shortcut_changes)
                changes["shortcuts"] = {k: v for k, v in keys.items() if v is not None}
            updated = current.merged(changes)  # validates
            uow.settings.set_many(updated.to_dict())
            off = "picture_text" in changes and not updated.picture_text
            if off and uow.picture_text.forget_all():  # switched off: what was read is not kept
                uow.wipe()
            if "timezone" in changes:
                uow.settings.set_many({_TZ_MARKER: True})
            # the layouts document is large and not a decision worth auditing in full
            logged = {k: ("(layouts)" if k == "layouts" else v) for k, v in changes.items()}
            uow.audit.record("settings", "workspace", "update", details=logged)
            # set while the write lock is held, so the last writer in the database is also the last
            # one here; if the commit fails the cache is read again
            self._changes += 1
            self._cache = updated
            try:
                uow.commit()
            except BaseException:
                self._cache = None
                raise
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
