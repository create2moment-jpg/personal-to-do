from __future__ import annotations

from typing import Annotated

from fastapi import Depends, Request

from ppos.bootstrap import Container
from ppos.infrastructure.updater import Updater
from ppos_api.workspace import Workspace


def current_workspace(request: Request) -> Workspace:
    """The workspace this request is for: the one place that decides it (ADR-0007).

    Today the app opens one. Routes, middleware and the sign-in all ask here."""
    workspace: Workspace = request.app.state.workspace
    return workspace


WorkspaceDep = Annotated[Workspace, Depends(current_workspace)]


def get_container(workspace: WorkspaceDep) -> Container:
    return workspace.container


ContainerDep = Annotated[Container, Depends(get_container)]


def program_updater(request: Request) -> Updater:
    """The updater of the program itself: one for the whole server, whatever workspace is open."""
    updater: Updater = request.app.state.updater
    return updater


def started_by_command(request: Request) -> bool:
    """Was this server started by ``ppos``, which can also start it again?"""
    return bool(getattr(request.app.state, "served_by_cli", False))
