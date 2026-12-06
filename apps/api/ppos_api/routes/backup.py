"""Backups from Settings: back up now (optionally encrypted), list, download, automatic daily.

Uses the same code as ``ppos backup``; archives live in the data folder's ``backups``
directory, never in the source repository. A passphrase is used once and never stored.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from ppos.infrastructure.backup import (
    BackupError,
    auto_backup_if_due,
    auto_settings,
    backup_path,
    create_backup,
    list_backups,
    prune_auto_backups,
    set_auto_settings,
)
from ppos.infrastructure.backup_crypto import MIN_PASSPHRASE, BackupCryptoError
from ppos.shared.errors import NotFoundError
from ppos_api.deps import ContainerDep

router = APIRouter(prefix="/api/backup", tags=["backup"])


def _out(c: ContainerDep) -> dict[str, Any]:
    files = list_backups(c.settings)
    return {
        "folder": str(c.settings.backups_dir),
        "last": _file(files[0]) if files else None,
        "count": len(files),
        "backups": [_file(b) for b in files[:20]],
        "auto": auto_settings(c.settings),
        "restore_command": "ppos restore <backup file> --force",
    }


def _file(b: Any) -> dict[str, Any]:
    return {
        "name": b.name,
        "created_at": b.created_at.isoformat(),
        "size": b.size,
        "encrypted": b.encrypted,
        "automatic": b.automatic,
    }


class BackupIn(BaseModel):
    passphrase: str | None = Field(default=None, max_length=500)


class AutoIn(BaseModel):
    enabled: bool
    keep: int = Field(default=7, ge=1, le=60)


@router.get("")
def status(c: ContainerDep) -> dict[str, Any]:
    auto_backup_if_due(c.settings)  # a due daily backup is taken when you look
    return _out(c)


@router.post("", status_code=201)
def back_up_now(body: BackupIn, c: ContainerDep) -> dict[str, Any]:
    passphrase = body.passphrase or None
    if passphrase is not None and len(passphrase) < MIN_PASSPHRASE:
        raise BackupCryptoError(f"use a passphrase of at least {MIN_PASSPHRASE} characters")
    info = create_backup(c.settings, label="app", passphrase=passphrase)
    return {**_out(c), "created": info.path.name}


@router.put("/auto")
def set_auto(body: AutoIn, c: ContainerDep) -> dict[str, Any]:
    set_auto_settings(c.settings, body.enabled, body.keep)
    if body.enabled:
        prune_auto_backups(c.settings, body.keep)
        auto_backup_if_due(c.settings)
    return _out(c)


@router.get("/download/{name}")
def download(name: str, c: ContainerDep) -> FileResponse:
    try:
        path = backup_path(c.settings, name)
    except BackupError as exc:
        raise NotFoundError("backup", name) from exc
    return FileResponse(path, media_type="application/octet-stream", filename=name)
