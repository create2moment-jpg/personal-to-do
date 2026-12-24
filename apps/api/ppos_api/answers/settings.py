"""The lock, workflow settings, reindexing, the model server, and deletes that can be undone."""

from __future__ import annotations

from typing import Literal

from ppos.ai.runtime import LLMConfig
from ppos_api.answers import Answer, may_be_missing


class LockStateOut(Answer):
    """The lock as each call about it says; some calls add more."""

    configured: bool
    unlocked: bool
    seconds_left: int
    idle_minutes: int
    idle_choices: list[int]
    pictures_running: bool = may_be_missing()
    pictures_encrypted: int = may_be_missing()
    locked_notes: list[str] = may_be_missing()


class LockSetUpOut(LockStateOut):
    recovery_key: str


class WorkflowScheduleOut(Answer):
    enabled: bool
    weekday: int
    at_time: str
    last_run_on: str | None


class QueuedOut(Answer):
    queued: int


class AiActiveOut(Answer):
    provider: str
    model: str


class AiStateOut(Answer):
    config: LLMConfig
    source: Literal["app", "env"]
    key_source: Literal["session", "env", "none"]
    presets: dict[str, str]
    local_only: bool
    active: AiActiveOut
    reachable: bool = may_be_missing()


class AiStatusOut(Answer):
    enabled: bool
    provider: str
    model: str
    reachable: bool
    local_only: bool


class AiCheckOut(Answer):
    name: str
    ok: bool
    ms: int
    detail: str


class AiTestOut(Answer):
    ok: bool
    model: str
    latency_ms: int
    reply: str
    error: str
    models: list[str]
    checks: list[AiCheckOut]


class UndoTokenOut(Answer):
    undo: str


class EvidenceLinkedOut(Answer):
    origin: str


class ExpectationEvidenceOut(Answer):
    id: str
    origin: str
