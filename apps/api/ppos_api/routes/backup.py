"""Backups from Settings: back up now (optionally encrypted), list, download, automatic daily.

Uses the same code as ``ppos backup``; archives live in the data folder's ``backups``
directory, never in the source repository. A passphrase is used once and never stored.
"""

from __future__ import annotations

from pathlib import Path
from typing import Annotated, Any
from urllib.parse import unquote

from fastapi import APIRouter, Depends, Header, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from ppos.application.undo import UndoBin
from ppos.infrastructure.api_token import token_path
from ppos.infrastructure.backup import (
    MAX_KEEP,
    SAFETY_KEEP_DAYS,
    SAFETY_KEEP_NEWEST,
    SAFETY_WARN_BYTES,
    BackupError,
    auto_backup_problem,
    auto_backups_beyond,
    auto_settings,
    backup_kind,
    backup_path,
    checked_backup_for,
    create_backup,
    delete_backup,
    delete_previous_copy,
    dismiss_restore_notice,
    foreign_entries,
    list_backups,
    old_safety_backups,
    previous_copies,
    prune_backups,
    prune_safety_backups,
    put_back_previous_copy,
    restore_into_running_app,
    restore_notice,
    set_auto_settings,
    staging,
    try_auto_backup,
)
from ppos.infrastructure.backup_copy import BackupCopier
from ppos.infrastructure.backup_crypto import MIN_PASSPHRASE, BackupCryptoError
from ppos.shared.errors import ConflictError, NotFoundError, ValidationError
from ppos_api.deps import ContainerDep

router = APIRouter(prefix="/api/backup", tags=["backup"])
_LIST_CAP = 1000


def _copier(request: Request) -> BackupCopier:
    copier: BackupCopier = request.app.state.copier
    return copier


CopierDep = Annotated[BackupCopier, Depends(_copier)]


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
    own = [b for b in files if not b.safety]
    safety = [b for b in files if b.safety]
    safety_bytes = sum(b.size for b in safety)
    newest = str(c.settings.backups_dir / files[0].name) if files else "<backup file>"
    return {
        "folder": str(c.settings.backups_dir),
        # the newest backup OF YOUR DATA: a safety backup made before a restore holds the data
        # that was replaced, so it must not read as "your current data is backed up"
        "last": _file(own[0]) if own else None,
        "last_safety": _file(safety[0]) if safety else None,
        "count": len(files),
        "auto_count": sum(1 for b in files if b.automatic),
        "safety_count": sum(1 for b in files if b.safety),
        "safety_bytes": safety_bytes,
        # together bigger than SAFETY_WARN_BYTES: they are never deleted by themselves, so say it
        "safety_big": safety_bytes > SAFETY_WARN_BYTES,
        # old safety backups the person may choose to clean up (nothing deletes them automatically)
        "safety_old": [_file(b) for b in old_safety_backups(c.settings)],
        "safety_keep_days": SAFETY_KEEP_DAYS,
        "safety_keep_newest": SAFETY_KEEP_NEWEST,
        # every backup is listed (the page shows the newest and offers "Show all")
        "backups": [_file(b) for b in files[:_LIST_CAP]],
        # entries in the data folder that are not this app's: left out of backups on purpose
        "foreign_entries": foreign_entries(c.settings.local_data_dir)[:20],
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
        "kind": backup_kind(b.name),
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
    if auto and not body.confirm_prune:
        raise ConflictError(
            f"This will delete {auto} older automatic backup{'s' if auto != 1 else ''}. "
            "Backups you made yourself and safety backups made before a restore are not touched. "
            "Confirm to continue."
        )
    set_auto_settings(c.settings, body.enabled, body.keep)
    if body.enabled:
        prune_backups(c.settings, body.keep)
        try_auto_backup(c.settings)
    return _out(c)


class CleanSafetyIn(BaseModel):
    confirm: bool = False
    # exactly the ones the person saw listed
    names: list[str] = Field(default_factory=list, max_length=1000)


@router.post("/safety/clean")
def clean_safety(body: CleanSafetyIn, c: ContainerDep) -> dict[str, Any]:
    """Delete the old safety backups listed in Settings: only when the person asked, only the ones
    they were shown (a newer list than the one they saw is refused)."""
    if not body.confirm:
        raise ValidationError("confirm that these safety backups are deleted for good")
    shown = {b.name for b in old_safety_backups(c.settings)}
    if set(body.names) != shown:
        raise ConflictError(
            "the list of old safety backups changed — look at it again before deleting"
        )
    prune_safety_backups(c.settings)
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


# ------------------------------------------------------- encrypted copies in a second place (B-084)
class CopySetUpIn(BaseModel):
    folder: str = Field(max_length=4000)
    passphrase: str = Field(max_length=500)


class CopyChangeIn(BaseModel):
    enabled: bool
    folder: str = Field(max_length=4000)
    keep: int | None = None  # None: keep every copy
    remind_days: int
    confirm_delete: bool = False  # you agreed that the oldest copies beyond ``keep`` go


class CopyCheckIn(BaseModel):
    passphrase: str = Field(max_length=500)


@router.get("/copy")
def copy_status(copier: CopierDep) -> dict[str, Any]:
    copier.tick()
    return copier.status()


@router.post("/copy", status_code=201)
def set_up_copy(body: CopySetUpIn, copier: CopierDep) -> dict[str, Any]:
    """Switch the copies on (or start again with another passphrase) and make the first one."""
    copier.set_up(body.folder, body.passphrase)
    copier.start()
    return copier.status()


@router.put("/copy")
def change_copy(body: CopyChangeIn, copier: CopierDep) -> dict[str, Any]:
    copier.change(
        enabled=body.enabled,
        folder=body.folder,
        keep=body.keep,
        remind_days=body.remind_days,
        confirm_delete=body.confirm_delete,
    )
    copier.tick()
    return copier.status()


@router.post("/copy/run", status_code=202)
def run_copy(copier: CopierDep) -> dict[str, Any]:
    copier.start()
    return copier.status()


@router.post("/copy/check")
def check_copy_passphrase(body: CopyCheckIn, copier: CopierDep) -> dict[str, bool]:
    return {"opens": copier.passphrase_opens(body.passphrase)}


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
_TOO_LARGE = (
    "that file is too large to restore in the browser (2 GB at most): close the app and run "
    "`ppos restore <file> --force` in a terminal"
)


@router.post("/restore-upload")
async def restore_upload(
    request: Request,
    c: ContainerDep,
    x_backup_passphrase: str | None = Header(default=None, max_length=500),
    # percent-encoded UTF-8: a header cannot carry most letters outside English as they are
    x_backup_passphrase_encoded: str | None = Header(default=None, max_length=6000),
    x_confirm_restore: str | None = Header(default=None),
) -> dict[str, Any]:
    """Same as ``/restore`` for a backup file you pick from your computer (raw request body)."""
    if x_confirm_restore != "yes":
        raise ValidationError("confirm that this replaces all current data")
    if int(request.headers.get("content-length") or 0) > MAX_UPLOAD_BYTES:
        raise ValidationError(_TOO_LARGE)
    passphrase = x_backup_passphrase
    if x_backup_passphrase_encoded:
        passphrase = unquote(x_backup_passphrase_encoded)
    with staging(c.settings, "upload") as tmp:  # beside the data folder, not the shared temp dir
        path = tmp / "upload.bin"
        size = 0
        with path.open("wb") as fh:
            async for chunk in request.stream():
                size += len(chunk)
                if size > MAX_UPLOAD_BYTES:
                    raise ValidationError(_TOO_LARGE)
                fh.write(chunk)
        return _restore(c, request, path, passphrase)
