"""Emptying the trash never takes a subtask that was not part of what was shown."""

from __future__ import annotations

import pytest

from ppos.bootstrap import Container


def _stamp(container: Container, task_id: str, at: str) -> None:
    with container.uow() as uow:
        uow.tasks._c.execute("UPDATE tasks SET deleted_at = ? WHERE id = ?", (at, task_id))  # type: ignore[attr-defined]
        uow.commit()


def _exists(container: Container, task_id: str) -> bool:
    with container.uow.read() as uow:
        return uow.tasks.get(task_id) is not None


@pytest.mark.parametrize("child_state", ["live", "deleted later"])
def test_empty_trash_keeps_a_subtask_it_did_not_show(
    container: Container, child_state: str
) -> None:
    parent = container.tasks.create("parent")
    child = container.tasks.create("child", parent_id=parent.id)
    _stamp(container, parent.id, "2026-01-01T00:00:00+00:00")
    if child_state == "deleted later":
        _stamp(container, child.id, "2026-03-01T00:00:00+00:00")
    assert container.tasks.empty_trash("2026-02-01T00:00:00+00:00", 1)["removed"] == 1
    assert not _exists(container, parent.id)
    assert _exists(container, child.id)


def test_delete_forever_keeps_a_live_subtask(container: Container) -> None:
    parent = container.tasks.create("parent")
    child = container.tasks.create("child", parent_id=parent.id)
    _stamp(container, parent.id, "2026-01-01T00:00:00+00:00")
    assert container.tasks.purge(parent.id) == 1
    assert _exists(container, child.id) and not _exists(container, parent.id)
    assert container.tasks.get(child.id).parent_id is None
