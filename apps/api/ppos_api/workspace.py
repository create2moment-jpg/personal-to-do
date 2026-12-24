"""One open workspace: a data folder and everything the running app keeps in memory for it.

ADR-0007: several people or profiles mean several workspaces, each with its own data folder. So
nothing that belongs to one is kept in a module or in a closure of the app: it is here, or in the
container. ``deps.current_workspace`` is the only place that says which one a request is for.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from ppos.bootstrap import Container, build_container
from ppos.infrastructure.api_token import load_or_create_token
from ppos.infrastructure.backup import (
    AutoBackup,
    create_backup,
    list_backups,
    recover_at_start,
    space_for_backup,
    swap_state,
)
from ppos.infrastructure.backup_copy import BackupCopier
from ppos.infrastructure.config import Settings
from ppos.infrastructure.disk_space import DiskSpace
from ppos.infrastructure.leftovers import LeftoverCleaner
from ppos.infrastructure.pairing import Devices, install_id
from ppos.shared.clock import Clock
from ppos_api.maintenance import Maintenance


@dataclass(frozen=True)
class Workspace:
    container: Container
    maintenance: Maintenance  # is a restore of this data folder running?
    auto_backup: AutoBackup
    leftovers: LeftoverCleaner  # of text locked by an older version, in the database file
    copier: BackupCopier  # the encrypted copies in a second place
    disk: DiskSpace  # is there room to save?
    api_token: str  # for scripts
    install_id: str  # names this workspace's device cookie
    devices: Devices  # the browsers paired with it
    reload: Callable[[], None]  # the data was replaced: forget what was kept about it

    @property
    def settings(self) -> Settings:
        return self.container.settings


def _last_backup(settings: Settings, label: str) -> datetime | None:
    names = (b for b in list_backups(settings) if f"-{label}.tar.gz" in b.name)
    return next((b.created_at for b in names), None)


def open_workspace(settings: Settings, clock: Clock | None = None) -> Workspace:
    recover_at_start(settings)  # before anything opens (or creates) the data folder
    container = build_container(settings, clock)
    folder = install_id(settings)
    auto_backup = AutoBackup(settings)

    def reload() -> None:
        auto_backup.clear()  # "Automatic backup failed" was about the data before
        container.data_replaced()

    def forget() -> None:  # after a restore from outside: what the restore in the app does
        container.locks.lock()  # the key first: nothing after it may leave it held
        with container.assistant.index_held():
            reload()
        leftovers.start()  # the restored data can be from before it was cleaned

    maintenance = Maintenance(
        settings.local_data_dir, folder, forget, swap=lambda: swap_state(settings)
    )
    container.secrets_vault.from_the_timer = maintenance.write_later
    container.vault_sync.hold = maintenance.reading
    leftovers = LeftoverCleaner(
        settings.db_path,
        # "refuse": a damaged database is never rewritten
        backup=lambda: create_backup(settings, label="pre-clean-up", damaged="refuse"),
        last_backup=lambda: _last_backup(settings, "pre-clean-up"),
        space_for_backup=lambda: space_for_backup(settings),
        folders=lambda: [settings.db_path.parent, settings.local_data_dir, settings.backups_dir],
        write_later=maintenance.write_later,
        alone=container.uow.alone,
    )
    pictures = container.pictures
    pictures.write_later = maintenance.write_later

    def backup_for_pictures() -> None:
        made = _last_backup(settings, "pre-lock-pictures")
        # after a failure it is used again: every picture that is there now stays until its copy is
        # read back, and a new backup at each unlock would fill the disk
        if made is None or datetime.now(timezone.utc) - made > timedelta(days=1):
            create_backup(settings, label="pre-lock-pictures", damaged="refuse")

    pictures.backup = backup_for_pictures
    pictures.titles = container.notes.seal_old_titles
    pictures.words = container.boards.seal_what_is_open
    container.locks.on_unlocked = pictures.start

    def wiped() -> None:  # something was locked or deleted for good
        leftovers.start()  # the first lock in an older database
        pictures.start()  # it may have been the last readable use of a picture

    container.uow.on_wiped = wiped
    leftovers.start()
    return Workspace(
        container=container,
        maintenance=maintenance,
        auto_backup=auto_backup,
        leftovers=leftovers,
        copier=BackupCopier(settings, maintenance.reading),
        disk=DiskSpace(settings),
        api_token=load_or_create_token(settings),
        install_id=folder,
        devices=Devices(settings),
        reload=reload,
    )
