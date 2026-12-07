"""Backups from Settings: back up now (optionally encrypted), list, download, automatic daily.

Uses the same code as ``ppos backup``; archives live in the data folder's ``backups``
directory, never in the source repository. A passphrase is used once and never stored.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi import APIRouter, Header, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from ppos.application.undo import UndoBin
from ppos.infrastructure.api_token import token_path
from ppos.infrastructure.backup import (
    MAX_KEEP,
    BackupError,
    auto_backup_problem,
    auto_backups_beyond,
    auto_settings,
    backup_path,
    checked_backup_for,
    create_backup,
    delete_backup,
    delete_previous_copy,
    dismiss_restore_notice,
    list_backups,
    previous_copies,
    prune_backups,
    put_back_previous_copy,
    restore_into_running_app,
    restore_notice,
    safety_backups_beyond,
    set_auto_settings,
    staging,
    try_auto_backup,
)
from ppos.infrastructure.backup_crypto import MIN_PASSPHRASE, BackupCryptoError
from ppos.shared.errors import ConflictError, NotFoundError, ValidationError
from ppos_api.deps import ContainerDep

router = APIRouter(prefix="/api/backup", tags=["backup"])


def _previous(c: ContainerDep) -> list[dict[str, Any]]:
    try:
        return [
            {"name": p.name, "path": str(p), "size": size}
            for p, size in previous_copies(c.settings)
        ]
    except OSError:  # a folder vanished while it was measured: the next look is right
        return []


def _out(c: ContainerDep) -> dict[str, Any]:
    files = list_backups(c.settings)
    newest = str(c.settings.backups_dir / files[0].name) if files else "<backup file>"
    return {
        "folder": str(c.settings.backups_dir),
        "last": _file(files[0]) if files else None,
        "count": len(files),
        "auto_count": sum(1 for b in files if b.automatic),
        "safety_count": sum(1 for b in files if b.safety),
        "backups": [_file(b) for b in files[:20]],
        "auto": auto_settings(c.settings),
        # a restore that a crash interrupted was finished or undone at start-up: say which
        "restore_notice": restore_notice(c.settings),
        # plaintext copies of replaced data kept because the safety backup could not be proven
        "previous_copies": _previous(c),
        # the last automatic backup failed (full disk, no permission): said plainly, not hidden
        "auto_error": auto_backup_problem(),
        # the data folder this app really uses, so the command restores into the same one
        "restore_command": (
            f'ppos --data-dir "{c.settings.local_data_dir}" restore "{newest}" --force'
        ),
    }


def _file(b: Any) -> dict[str, Any]:
    return {
        "name": b.name,
        "created_at": b.created_at.isoformat(),
        "size": b.size,
        "encrypted": b.encrypted,
        "automatic": b.automatic,
        "safety": b.safety,
    }


class BackupIn(BaseModel):
    passphrase: str | None = Field(default=None, max_length=500)


class AutoIn(BaseModel):
    enabled: bool
    keep: int = Field(default=7, ge=1, le=MAX_KEEP)
    confirm_prune: bool = False  # you agreed to delete the older automatic backups


class RestoreIn(BaseModel):
    name: str
    passphrase: str | None = Field(default=None, max_length=500)
    confirm: bool = False


class PutBackIn(BaseModel):
    confirm: bool = False


@router.get("")
def status(c: ContainerDep) -> dict[str, Any]:
    try_auto_backup(c.settings)  # a due daily backup is taken when you look; a failure is shown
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
    auto = auto_backups_beyond(c.settings, body.keep) if body.enabled else 0
    safety = safety_backups_beyond(c.settings, body.keep) if body.enabled else 0
    if (auto or safety) and not body.confirm_prune:
        parts = []
        if auto:
            parts.append(f"{auto} older automatic backup{'s' if auto != 1 else ''}")
        if safety:
            parts.append(f"{safety} older safety backup{'s' if safety != 1 else ''}")
        raise ConflictError(f"This will delete {' and '.join(parts)}. Confirm to continue.")
    set_auto_settings(c.settings, body.enabled, body.keep)
    if body.enabled:
        prune_backups(c.settings, body.keep)
        try_auto_backup(c.settings)
    return _out(c)


@router.delete("/file/{name}")
def delete_one(name: str, c: ContainerDep) -> dict[str, Any]:
    """Delete one backup (old ones, safety backups, your own): the person chose this file."""
    try:
        backup_path(c.settings, name)
    except BackupError as exc:
        raise NotFoundError("backup", name) from exc
    delete_backup(c.settings, name)
    return _out(c)


@router.get("/previous/{name}/check")
def check_previous(name: str, c: ContainerDep) -> dict[str, Any]:
    """Is there a backup, checked just now, of what this previous-data folder holds?"""
    try:
        return {"checked_backup": checked_backup_for(c.settings, name)}
    except BackupError as exc:
        raise NotFoundError("previous data", name) from exc


@router.delete("/previous/{name}")
def delete_previous(name: str, c: ContainerDep) -> dict[str, Any]:
    try:
        delete_previous_copy(c.settings, name)
    except BackupError as exc:
        raise NotFoundError("previous data", name) from exc
    return _out(c)


@router.post("/previous/{name}/put-back")
def put_back(name: str, body: PutBackIn, request: Request, c: ContainerDep) -> dict[str, Any]:
    """Make a kept previous-data folder the current data again (with a safety backup first)."""
    if not body.confirm:
        raise ValidationError("confirm that this replaces all current data")
    maintenance = request.app.state.maintenance
    with maintenance.exclusive():
        try:
            result = put_back_previous_copy(c.settings, name)
        except BackupError as exc:
            if "no such previous-data" in str(exc):
                raise NotFoundError("previous data", name) from exc
            raise  # a real reason (the folder could not be swapped, a full disk): say it as it is
        _reload(c)
    return {**result, **_out(c), "restore_epoch": maintenance.epoch}


@router.delete("/notice")
def dismiss_notice(c: ContainerDep) -> dict[str, Any]:
    dismiss_restore_notice(c.settings)
    return _out(c)


@router.get("/download/{name}")
def download(name: str, c: ContainerDep) -> FileResponse:
    try:
        path = backup_path(c.settings, name)
    except BackupError as exc:
        raise NotFoundError("backup", name) from exc
    return FileResponse(path, media_type="application/octet-stream", filename=name)


def _restore(
    c: ContainerDep, request: Request, archive: Path, passphrase: str | None
) -> dict[str, Any]:
    maintenance = request.app.state.maintenance
    with maintenance.exclusive():  # no writes from the safety backup until the swap is done
        result = _swap(c, request, archive, passphrase)
    return {**result, **_out(c), "restore_epoch": maintenance.epoch}


def _swap(
    c: ContainerDep, request: Request, archive: Path, passphrase: str | None
) -> dict[str, Any]:
    result = restore_into_running_app(c.settings, archive, passphrase or None)
    # this browser stays signed in: keep the token the running app uses, not the backup's
    token = getattr(request.app.state, "api_token", None)
    if token:
        path = token_path(c.settings)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(str(token), encoding="utf-8")
        path.chmod(0o600)
    _reload(c)
    return result


def _reload(c: ContainerDep) -> None:
    UndoBin.forget_all()  # an Undo from before the restore would write old rows into the new data
    c.settings_service.reload()  # the app now reads the restored settings and lock state
    c.locks.reload()


@router.post("/restore")
def restore(body: RestoreIn, request: Request, c: ContainerDep) -> dict[str, Any]:
    """Replace everything with a listed backup (a safety backup is made first)."""
    if not body.confirm:
        raise ValidationError("confirm that this replaces all current data")
    try:
        path = backup_path(c.settings, body.name)
    except BackupError as exc:
        raise NotFoundError("backup", body.name) from exc
    return _restore(c, request, path, body.passphrase)


MAX_UPLOAD_BYTES = 2 * 1024**3


@router.post("/restore-upload")
async def restore_upload(
    request: Request,
    c: ContainerDep,
    x_backup_passphrase: str | None = Header(default=None, max_length=500),
    x_confirm_restore: str | None = Header(default=None),
) -> dict[str, Any]:
    """Same as ``/restore`` for a backup file you pick from your computer (raw request body)."""
    if x_confirm_restore != "yes":
        raise ValidationError("confirm that this replaces all current data")
    if int(request.headers.get("content-length") or 0) > MAX_UPLOAD_BYTES:
        raise ValidationError("that file is too large to be a backup")
    with staging(c.settings, "upload") as tmp:  # beside the data folder, not the shared temp dir
        path = tmp / "upload.bin"
        size = 0
        with path.open("wb") as fh:
            async for chunk in request.stream():
                size += len(chunk)
                if size > MAX_UPLOAD_BYTES:
                    raise ValidationError("that file is too large to be a backup")
                fh.write(chunk)
        return _restore(c, request, path, x_backup_passphrase)
