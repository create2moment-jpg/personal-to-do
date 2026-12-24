"""Backups from Settings: back up now (optionally encrypted), list, download, automatic daily.

Uses the same code as ``ppos backup``; archives live in the data folder's ``backups``
directory, never in the source repository. A passphrase is used once and never stored.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any
from urllib.parse import unquote

from fastapi import APIRouter, Header, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from ppos.infrastructure.api_token import token_path
from ppos.infrastructure.backup import (
    MAX_KEEP,
    SAFETY_KEEP_DAYS,
    SAFETY_KEEP_NEWEST,
    SAFETY_WARN_BYTES,
    BackupError,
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
    only_there,
    previous_copies,
    prune_backups,
    prune_safety_backups,
    put_back_previous_copy,
    restore_into_running_app,
    restore_notice,
    set_auto_settings,
    staging,
)
from ppos.infrastructure.backup_crypto import MIN_PASSPHRASE, BackupCryptoError
from ppos.infrastructure.scratch import leftovers
from ppos.infrastructure.synced_folders import look
from ppos.shared.errors import ConflictError, NotFoundError, ValidationError
from ppos_api.answers import declared
from ppos_api.answers.backup import (
    BackupMadeOut,
    BackupRestoredOut,
    BackupStatusOut,
    CopyOpensOut,
    CopyStatusOut,
    PreviousCheckOut,
)
from ppos_api.deps import WorkspaceDep
from ppos_api.workspace import Workspace

router = APIRouter(prefix="/api/backup", tags=["backup"])
_LIST_CAP = 1000


def _previous(ws: Workspace) -> list[dict[str, Any]]:
    try:
        return [
            {
                "name": p.name,
                "path": f"{p} (a link to {p.resolve()})" if p.is_symlink() else str(p),
                "size": size,
                # files that only this folder has: said before it is deleted
                "own_files": [
                    n.encode("utf-8", "replace").decode("utf-8")
                    for n in only_there(p, ws.settings.local_data_dir)[:5]
                ],
            }
            for p, size in previous_copies(ws.settings)
        ]
    except OSError:  # a folder vanished while it was measured: the next look is right
        return []


def _out(ws: Workspace) -> dict[str, Any]:
    files = list_backups(ws.settings)
    own = [b for b in files if not b.safety]
    safety = [b for b in files if b.safety]
    safety_bytes = sum(b.size for b in safety)
    newest = str(ws.settings.backups_dir / files[0].name) if files else "<backup file>"
    staging_left, staging_other = leftovers(ws.settings)
    return {
        "folder": str(ws.settings.backups_dir),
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
        "safety_old": [_file(b) for b in old_safety_backups(ws.settings)],
        "safety_keep_days": SAFETY_KEEP_DAYS,
        "safety_keep_newest": SAFETY_KEEP_NEWEST,
        # every backup is listed (the page shows the newest and offers "Show all")
        "backups": [_file(b) for b in files[:_LIST_CAP]],
        # entries in the data folder that are not this app's: left out of backups on purpose
        "foreign_entries": foreign_entries(ws.settings.local_data_dir)[:20],
        # unencrypted scratch in PPOS_STAGING_DIR that is left alone, and what else is there
        "staging_left": staging_left[:20],
        "staging_other": staging_other[:20],
        "auto": auto_settings(ws.settings),
        # a restore that a crash interrupted was finished or undone at start-up: say which
        "restore_notice": restore_notice(ws.settings),
        # plaintext copies of replaced data kept because the safety backup could not be proven
        "previous_copies": _previous(ws),
        # the last automatic backup failed (full disk, no permission): said plainly, not hidden
        "auto_error": ws.auto_backup.problem,
        # the data folder this app really uses, so the command restores into the same one
        "restore_command": (
            f'ppos --data-dir "{ws.settings.local_data_dir}" restore "{newest}" --force'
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


@router.get("", responses=declared(BackupStatusOut))
def status(ws: WorkspaceDep) -> dict[str, Any]:
    ws.auto_backup.run_if_due()  # a due daily backup is taken when you look; a failure is shown
    return _out(ws)


@router.post("", status_code=201, responses=declared(BackupMadeOut, 201))
def back_up_now(body: BackupIn, ws: WorkspaceDep) -> dict[str, Any]:
    passphrase = body.passphrase or None
    if passphrase is not None and len(passphrase) < MIN_PASSPHRASE:
        raise BackupCryptoError(f"use a passphrase of at least {MIN_PASSPHRASE} characters")
    info = create_backup(
        ws.settings, label="app", passphrase=passphrase, damaged="refuse", check=True
    )
    ws.auto_backup.clear()
    return {**_out(ws), "created": info.path.name}


@router.put("/auto", responses=declared(BackupStatusOut))
def set_auto(body: AutoIn, ws: WorkspaceDep) -> dict[str, Any]:
    auto = auto_backups_beyond(ws.settings, body.keep) if body.enabled else 0
    if auto and not body.confirm_prune:
        raise ConflictError(
            f"This will delete {auto} older automatic backup{'s' if auto != 1 else ''}. "
            "Backups you made yourself and safety backups made before a restore are not touched. "
            "Confirm to continue."
        )
    set_auto_settings(ws.settings, body.enabled, body.keep)
    if body.enabled:
        prune_backups(ws.settings, body.keep)
        ws.auto_backup.run_if_due()
    return _out(ws)


class CleanSafetyIn(BaseModel):
    confirm: bool = False
    # exactly the ones the person saw listed
    names: list[str] = Field(default_factory=list, max_length=1000)


@router.post("/safety/clean", responses=declared(BackupStatusOut))
def clean_safety(body: CleanSafetyIn, ws: WorkspaceDep) -> dict[str, Any]:
    """Delete the old safety backups listed in Settings: only when the person asked, only the ones
    they were shown (a newer list than the one they saw is refused)."""
    if not body.confirm:
        raise ValidationError("confirm that these safety backups are deleted for good")
    shown = {b.name for b in old_safety_backups(ws.settings)}
    if set(body.names) != shown:
        raise ConflictError(
            "the list of old safety backups changed — look at it again before deleting"
        )
    if prune_safety_backups(ws.settings):
        ws.auto_backup.clear()  # space was freed: the next look tries again
    return _out(ws)


@router.delete("/file/{name}", responses=declared(BackupStatusOut))
def delete_one(name: str, ws: WorkspaceDep) -> dict[str, Any]:
    """Delete one backup (old ones, safety backups, your own): the person chose this file."""
    try:
        backup_path(ws.settings, name)
    except BackupError as exc:
        raise NotFoundError("backup", name) from exc
    delete_backup(ws.settings, name)
    ws.auto_backup.clear()  # space was freed: the next look tries again
    return _out(ws)


@router.get("/previous/{name}/check", responses=declared(PreviousCheckOut))
def check_previous(name: str, ws: WorkspaceDep) -> dict[str, Any]:
    """Is there a backup, checked just now, of what this previous-data folder holds?"""
    try:
        return {"checked_backup": checked_backup_for(ws.settings, name)}
    except BackupError as exc:
        raise NotFoundError("previous data", name) from exc


@router.delete("/previous/{name}", responses=declared(BackupStatusOut))
def delete_previous(name: str, ws: WorkspaceDep) -> dict[str, Any]:
    try:
        delete_previous_copy(ws.settings, name)
    except BackupError as exc:
        if "no such previous-data" in str(exc):
            raise NotFoundError("previous data", name) from exc
        raise
    return _out(ws)


@router.post("/previous/{name}/put-back", responses=declared(BackupRestoredOut))
def put_back(name: str, body: PutBackIn, ws: WorkspaceDep) -> dict[str, Any]:
    """Make a kept previous-data folder the current data again (with a safety backup first)."""
    if not body.confirm:
        raise ValidationError("confirm that this replaces all current data")
    maintenance = ws.maintenance
    with maintenance.exclusive(), ws.container.assistant.index_held():
        try:
            result = put_back_previous_copy(ws.settings, name)
        except BackupError as exc:
            if "no such previous-data" in str(exc):
                raise NotFoundError("previous data", name) from exc
            raise  # a real reason (the folder could not be swapped, a full disk): say it as it is
        ws.reload()
    ws.leftovers.start()  # the restored data can be from before it was cleaned
    return {**result, **_out(ws), "restore_epoch": maintenance.epoch}


# ------------------------------------------------------- encrypted copies in a second place (B-084)
class CopySetUpIn(BaseModel):
    folder: str = Field(max_length=4000)
    passphrase: str = Field(max_length=500)
    create: bool = False  # make the folder if only its last part is missing


class CopyChangeIn(BaseModel):
    enabled: bool
    folder: str = Field(max_length=4000)
    keep: int | None = None  # None: keep every copy
    remind_days: int
    confirm_delete: bool = False  # you agreed that the oldest copies beyond ``keep`` go
    create: bool = False


class OneDriveFolderOut(BaseModel):
    path: str
    suggested: str  # a folder of its own for the copies, inside it
    how: str
    note: str


class SyncedRiskOut(BaseModel):
    title: str
    service: str
    message: str
    steps: list[str]


class SyncedFoldersOut(BaseModel):
    onedrive: list[OneDriveFolderOut]
    # the live data, or backups that are not encrypted, lie in a synced folder
    risks: list[SyncedRiskOut]


class CopyCheckIn(BaseModel):
    passphrase: str = Field(max_length=500)


@router.get("/copy", responses=declared(CopyStatusOut))
def copy_status(ws: WorkspaceDep) -> dict[str, Any]:
    ws.copier.tick()
    return ws.copier.status()


@router.get("/synced-folders")
def synced_folders(ws: WorkspaceDep) -> SyncedFoldersOut:
    """What sync programs keep in step on this computer. Looks at local files only."""
    found, risks = look(ws.settings)
    return SyncedFoldersOut(
        onedrive=[
            OneDriveFolderOut(path=str(f.path), suggested=str(f.suggested), how=f.how, note=f.note)
            for f in found
        ],
        risks=[
            SyncedRiskOut(title=r.title, service=r.service, message=r.message, steps=list(r.steps))
            for r in risks
        ],
    )


@router.post("/copy", status_code=201, responses=declared(CopyStatusOut, 201))
def set_up_copy(body: CopySetUpIn, ws: WorkspaceDep) -> dict[str, Any]:
    """Switch the copies on (or start again with another passphrase) and make the first one."""
    ws.copier.set_up(body.folder, body.passphrase, create=body.create)
    ws.copier.start()
    return ws.copier.status()


@router.put("/copy", responses=declared(CopyStatusOut))
def change_copy(body: CopyChangeIn, ws: WorkspaceDep) -> dict[str, Any]:
    ws.copier.change(
        enabled=body.enabled,
        folder=body.folder,
        keep=body.keep,
        remind_days=body.remind_days,
        confirm_delete=body.confirm_delete,
        create=body.create,
    )
    ws.copier.tick()
    return ws.copier.status()


@router.post("/copy/run", status_code=202, responses=declared(CopyStatusOut, 202))
def run_copy(ws: WorkspaceDep) -> dict[str, Any]:
    ws.copier.start()
    return ws.copier.status()


@router.post("/copy/check", responses=declared(CopyOpensOut))
def check_copy_passphrase(body: CopyCheckIn, ws: WorkspaceDep) -> dict[str, bool]:
    return {"opens": ws.copier.passphrase_opens(body.passphrase)}


@router.delete("/notice", responses=declared(BackupStatusOut))
def dismiss_notice(ws: WorkspaceDep) -> dict[str, Any]:
    dismiss_restore_notice(ws.settings)
    return _out(ws)


@router.get("/download/{name}")
def download(name: str, ws: WorkspaceDep) -> FileResponse:
    try:
        path = backup_path(ws.settings, name)
    except BackupError as exc:
        raise NotFoundError("backup", name) from exc
    return FileResponse(path, media_type="application/octet-stream", filename=name)


def _restore(ws: Workspace, archive: Path, passphrase: str | None) -> dict[str, Any]:
    maintenance = ws.maintenance
    # no writes from the safety backup until the swap is done, the search index included
    with maintenance.exclusive(), ws.container.assistant.index_held():
        result = _swap(ws, archive, passphrase)
    ws.leftovers.start()  # the restored data can be from before it was cleaned
    return {**result, **_out(ws), "restore_epoch": maintenance.epoch}


def _swap(ws: Workspace, archive: Path, passphrase: str | None) -> dict[str, Any]:
    result = restore_into_running_app(ws.settings, archive, passphrase or None)
    # this browser stays signed in: keep the token the running app uses, not the backup's
    path = token_path(ws.settings)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(ws.api_token, encoding="utf-8")
    path.chmod(0o600)
    ws.reload()
    return result


@router.post("/restore", responses=declared(BackupRestoredOut))
def restore(body: RestoreIn, ws: WorkspaceDep) -> dict[str, Any]:
    """Replace everything with a listed backup (a safety backup is made first)."""
    if not body.confirm:
        raise ValidationError("confirm that this replaces all current data")
    try:
        path = backup_path(ws.settings, body.name)
    except BackupError as exc:
        raise NotFoundError("backup", body.name) from exc
    return _restore(ws, path, body.passphrase)


MAX_UPLOAD_BYTES = 2 * 1024**3
_TOO_LARGE = (
    "that file is too large to restore in the browser (2 GB at most): close the app and run "
    "`ppos restore <file> --force` in a terminal"
)


@router.post("/restore-upload", responses=declared(BackupRestoredOut))
async def restore_upload(
    request: Request,
    ws: WorkspaceDep,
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
    with staging(ws.settings, "upload") as tmp:  # beside the data folder, not the shared temp dir
        path = tmp / "upload.bin"
        size = 0
        with path.open("wb") as fh:
            async for chunk in request.stream():
                size += len(chunk)
                if size > MAX_UPLOAD_BYTES:
                    raise ValidationError(_TOO_LARGE)
                fh.write(chunk)
        return _restore(ws, path, passphrase)
