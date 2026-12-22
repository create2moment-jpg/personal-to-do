from __future__ import annotations

from typing import Annotated

from fastapi import Depends, Request

from ppos.bootstrap import Container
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
