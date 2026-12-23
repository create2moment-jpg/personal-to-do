"""Agentic workflows: propose a checklist, apply what you keep."""

from __future__ import annotations

from dataclasses import asdict
from datetime import datetime
from typing import Any, Literal

from fastapi import APIRouter
from pydantic import BaseModel, Field

from ppos.domain.workflows import WorkflowRun
from ppos_api.answers import declared
from ppos_api.answers.settings import (
    WorkflowScheduleOut,
)
from ppos_api.deps import ContainerDep, WorkspaceDep

router = APIRouter(prefix="/api/workflows", tags=["workflows"])


class ActionOut(BaseModel):
    id: str
    kind: str
    label: str
    detail: str
    selected: bool
    outcome: str | None
    params: dict[str, Any]


class RunOut(BaseModel):
    id: str
    workflow: str
    created_at: datetime
    title: str
    summary: str
    actions: list[ActionOut]
    notes: list[str]
    status: Literal["proposed", "applied", "dismissed"]
    applied_at: datetime | None


def run_out(r: WorkflowRun) -> RunOut:
    return RunOut.model_validate(asdict(r))


@router.get("")
def catalog(c: ContainerDep) -> dict[str, str]:
    return c.workflows.catalog()


@router.get("/schedules", responses=declared(dict[str, WorkflowScheduleOut]))
def schedules(c: ContainerDep) -> dict[str, dict[str, Any]]:
    return c.workflows.schedules()


class ScheduleIn(BaseModel):
    enabled: bool
    weekday: int = Field(ge=0, le=6)
    at_time: str = Field(pattern=r"^([01]\d|2[0-3]):[0-5]\d$")


@router.put("/schedules/{workflow}", status_code=204)
def set_schedule(workflow: str, body: ScheduleIn, c: ContainerDep) -> None:
    c.workflows.set_schedule(workflow, body.enabled, body.weekday, body.at_time)


@router.post("/schedules/run-due", response_model=list[RunOut])
def run_due(c: ContainerDep, ws: WorkspaceDep) -> list[RunOut]:
    """Called by the open app every few minutes; prepares due proposals, applies nothing."""
    now = c.clock.now().astimezone(c.settings_service.tz())
    ws.auto_backup.run_if_due()  # the daily automatic backup rides on this poll; never raises
    return [run_out(r) for r in c.workflows.run_due(now)]


@router.get("/runs", response_model=list[RunOut])
def runs(c: ContainerDep, limit: int = 20) -> list[RunOut]:
    return [run_out(r) for r in c.workflows.recent(min(max(limit, 1), 100))]


class RunIn(BaseModel):
    day: str | None = Field(default=None, max_length=10)
    level: str | None = Field(default=None, max_length=40)


@router.post("/{workflow}/run", response_model=RunOut)
def start(workflow: str, body: RunIn, c: ContainerDep) -> RunOut:
    return run_out(c.workflows.run(workflow, body.model_dump(exclude_none=True)))


@router.get("/runs/{run_id}", response_model=RunOut)
def get_run(run_id: str, c: ContainerDep) -> RunOut:
    return run_out(c.workflows.get(run_id))


class ApplyIn(BaseModel):
    action_ids: list[str] = Field(max_length=100)


@router.post("/runs/{run_id}/apply", response_model=RunOut)
def apply(run_id: str, body: ApplyIn, c: ContainerDep) -> RunOut:
    return run_out(c.workflows.apply(run_id, body.action_ids))


@router.post("/runs/{run_id}/dismiss", response_model=RunOut)
def dismiss(run_id: str, c: ContainerDep) -> RunOut:
    return run_out(c.workflows.dismiss(run_id))
