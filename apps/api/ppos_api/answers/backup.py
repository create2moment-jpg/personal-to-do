"""Backups, restoring, and the automatic copy in a second place."""

from __future__ import annotations

from typing import Literal

from ppos_api.answers import Answer, may_be_missing


class BackupFileOut(Answer):
    name: str
    created_at: str
    size: int
    encrypted: bool
    automatic: bool
    safety: bool
    kind: Literal["manual", "automatic", "before-restore", "before-put-back"]


class BackupAutoOut(Answer):
    enabled: bool
    keep: int


class BackupNoticeOut(Answer):
    """A restore a crash interrupted was finished or undone at start-up."""

    outcome: str
    message: str
    kept: str | None
    at: str | None = may_be_missing()  # not in a notice an earlier version wrote


class BackupProblemOut(Answer):
    message: str
    at: str


class PreviousCopyOut(Answer):
    name: str
    path: str
    size: int
    own_files: list[str]


class StagingLeftOut(Answer):
    """In PPOS_STAGING_DIR, may hold unencrypted data, and is not removed."""

    path: str
    why: str


class BackupStatusOut(Answer):
    folder: str
    last: BackupFileOut | None
    last_safety: BackupFileOut | None
    count: int
    auto_count: int
    safety_count: int
    safety_bytes: int
    safety_big: bool
    safety_old: list[BackupFileOut]
    safety_keep_days: int
    safety_keep_newest: int
    backups: list[BackupFileOut]
    foreign_entries: list[str]
    staging_left: list[StagingLeftOut]
    staging_other: list[str]
    auto: BackupAutoOut
    restore_notice: BackupNoticeOut | None
    previous_copies: list[PreviousCopyOut]
    auto_error: BackupProblemOut | None
    restore_command: str


class BackupMadeOut(BackupStatusOut):
    created: str


class BackupRestoredOut(BackupStatusOut):
    """After a restore or a put-back: what was done, and the backups as they are now."""

    restored_from: str | None
    safety_backup: str
    previous_data: str | None
    note: str | None = may_be_missing()  # these two: the backup held things that are not ours
    skipped: list[str] | None = may_be_missing()
    restore_epoch: int


class PreviousCheckOut(Answer):
    checked_backup: str | None


class CopyLastOut(Answer):
    at: str
    name: str
    size: int


class CopyStatusOut(Answer):
    configured: bool
    enabled: bool
    damaged: bool
    folder: str
    keep: int | None
    remind_days: int
    running: bool
    last: CopyLastOut | None
    copies: int
    used: int
    free: int | None
    same_disk: bool
    problem: str | None
    warning: str | None
    service: str | None
    service_sure: bool
    keep_min: int
    keep_note: str | None
    reminder: str | None


class CopyOpensOut(Answer):
    opens: bool
