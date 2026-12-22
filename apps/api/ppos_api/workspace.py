"""One open workspace: a data folder and everything the running app keeps in memory for it.

ADR-0007: several people or profiles mean several workspaces, each with its own data folder. So
nothing that belongs to one is kept in a module or in a closure of the app: it is here, or in the
container. ``deps.current_workspace`` is the only place that says which one a request is for.
"""

from __future__ import annotations

from dataclasses import dataclass

from ppos.bootstrap import Container, build_container
from ppos.infrastructure.api_token import load_or_create_token
from ppos.infrastructure.backup import AutoBackup, recover_at_start
from ppos.infrastructure.backup_copy import BackupCopier
from ppos.infrastructure.config import Settings
from ppos.infrastructure.pairing import Devices, install_id
from ppos.shared.clock import Clock
from ppos_api.maintenance import Maintenance


@dataclass(frozen=True)
class Workspace:
    container: Container
    maintenance: Maintenance  # is a restore of this data folder running?
    auto_backup: AutoBackup
    copier: BackupCopier  # the encrypted copies in a second place
    api_token: str  # for scripts
    install_id: str  # names this workspace's device cookie
    devices: Devices  # the browsers paired with it

    @property
    def settings(self) -> Settings:
        return self.container.settings


def open_workspace(settings: Settings, clock: Clock | None = None) -> Workspace:
    recover_at_start(settings)  # before anything opens (or creates) the data folder
    container = build_container(settings, clock)
    maintenance = Maintenance(settings.local_data_dir)
    container.secrets_vault.from_the_timer = maintenance.write_later
    container.vault_sync.hold = maintenance.reading
    return Workspace(
        container=container,
        maintenance=maintenance,
        auto_backup=AutoBackup(settings),
        copier=BackupCopier(settings, maintenance.reading),
        api_token=load_or_create_token(settings),
        install_id=install_id(settings),
        devices=Devices(settings),
    )
